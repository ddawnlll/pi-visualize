/**
 * Session-scoped local storage for visualization artifacts and the safe platform browser launcher.
 * Each artifact keeps its manifest, original source, native text rendering, self-contained HTML,
 * and (for image artifacts) the original image bytes side by side under
 * `<agentDir>/visualizations/<session>/<artifact-id>/`.
 */

import { spawn } from "node:child_process";
import { type Dirent, existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { sha256Hex } from "./hash.ts";
import {
	type ArtifactFiles,
	type ArtifactStats,
	type BrowserRenderResult,
	isVisualizationKind,
	type NativeRenderResult,
	normalizeTitle,
	type ResolvedImage,
	VISUALIZATION_LIMITS,
	VISUALIZATION_SCHEMA_VERSION,
	type VisualizationArtifact,
	type VisualizationArtifactSummary,
	type VisualizationInput,
} from "./types.ts";

export interface SaveArtifactOptions {
	root: string;
	sessionId: string;
	cwd: string;
	input: VisualizationInput;
	native: NativeRenderResult;
	browser: BrowserRenderResult;
	image?: ResolvedImage;
	now?: () => Date;
	maxArtifacts?: number;
	maxTotalBytes?: number;
}

export interface SavedArtifact {
	artifact: VisualizationArtifact;
	summary: VisualizationArtifactSummary;
}

export interface ArtifactStoreLimits {
	maxArtifacts?: number;
	maxTotalBytes?: number;
}

const SAFE_SESSION_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const ARTIFACT_ID_PATTERN = /^[a-z][a-z0-9-]{1,32}-[a-f0-9]{12}$/;

function sha256(data: string | Uint8Array): string {
	return sha256Hex(data);
}

export function safeSessionId(sessionId: string): string {
	if (SAFE_SESSION_PATTERN.test(sessionId)) return sessionId;
	const cleaned = sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "session";
	return `${cleaned}-${sha256(sessionId).slice(0, 8)}`;
}

export function sessionArtifactDir(root: string, sessionId: string): string {
	return join(resolve(root), safeSessionId(sessionId));
}

export function artifactDirectory(root: string, sessionId: string, artifactId: string): string {
	if (!ARTIFACT_ID_PATTERN.test(artifactId)) throw new Error(`Invalid artifact id "${artifactId}".`);
	const rootDir = resolve(root);
	const sessionDir = sessionArtifactDir(rootDir, sessionId);
	const dir = join(sessionDir, artifactId);
	const rel = relative(sessionDir, dir);
	if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("Artifact path escapes the session directory.");
	return dir;
}

export function artifactIdFor(kind: string, title: string, source: string, options: unknown): string {
	const hash = sha256(`${kind}\0${title}\0${JSON.stringify(options ?? {})}\0${source}`).slice(0, 12);
	return `${kind}-${hash}`;
}

function sourceExtension(kind: VisualizationInput["kind"]): string {
	switch (kind) {
		case "mermaid":
			return "mmd";
		case "d2":
			return "d2";
		case "latex":
			return "tex";
		case "svg":
			return "svg";
		case "html":
			return "html";
		default:
			return "txt";
	}
}

function imageExtension(mimeType: string): string {
	switch (mimeType) {
		case "image/png":
			return "png";
		case "image/jpeg":
			return "jpg";
		case "image/gif":
			return "gif";
		case "image/webp":
			return "webp";
		default:
			return "img";
	}
}

function summaryOf(artifact: VisualizationArtifact, directory: string): VisualizationArtifactSummary {
	const absolute = (name: string) => join(directory, name);
	return {
		id: artifact.id,
		kind: artifact.kind,
		title: artifact.title,
		createdAt: artifact.createdAt,
		sourceHash: artifact.sourceHash,
		files: artifact.files,
		warnings: artifact.warnings,
		stats: artifact.stats,
		directory,
		manifestPath: absolute(artifact.files.manifest),
		sourcePath: absolute(artifact.files.source),
		htmlPath: absolute(artifact.files.html),
		textPath: absolute(artifact.files.text),
		...(artifact.files.image ? { imagePath: absolute(artifact.files.image) } : {}),
	};
}

function validateManifest(value: unknown): VisualizationArtifact | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Record<string, unknown>;
	if (record.schemaVersion !== VISUALIZATION_SCHEMA_VERSION) return undefined;
	if (typeof record.id !== "string" || !ARTIFACT_ID_PATTERN.test(record.id)) return undefined;
	if (typeof record.kind !== "string" || !isVisualizationKind(record.kind)) return undefined;
	if (typeof record.title !== "string" || typeof record.source !== "string") return undefined;
	if (typeof record.createdAt !== "string" || typeof record.sourceHash !== "string") return undefined;
	if (typeof record.options !== "object" || record.options === null) return undefined;
	if (typeof record.files !== "object" || record.files === null) return undefined;
	if (!Array.isArray(record.warnings) || !record.warnings.every((entry) => typeof entry === "string"))
		return undefined;
	if (typeof record.stats !== "object" || record.stats === null) return undefined;
	const files = record.files as Record<string, unknown>;
	if (
		typeof files.manifest !== "string" ||
		typeof files.source !== "string" ||
		typeof files.html !== "string" ||
		typeof files.text !== "string"
	) {
		return undefined;
	}
	return record as unknown as VisualizationArtifact;
}

async function sessionSize(directory: string): Promise<{ artifacts: number; bytes: number }> {
	let artifacts = 0;
	let bytes = 0;
	let entries: Dirent[];
	try {
		entries = await readdir(directory, { withFileTypes: true });
	} catch {
		return { artifacts: 0, bytes: 0 };
	}
	for (const entry of entries) {
		if (!entry.isDirectory() || !ARTIFACT_ID_PATTERN.test(entry.name)) continue;
		const artifactDir = join(directory, entry.name);
		let files: string[];
		try {
			files = await readdir(artifactDir);
		} catch {
			continue;
		}
		artifacts++;
		for (const file of files) {
			try {
				bytes += (await stat(join(artifactDir, file))).size;
			} catch {
				// A file removed concurrently contributes nothing.
			}
		}
	}
	return { artifacts, bytes };
}

/**
 * Persist a rendered artifact. Returns the manifest plus a summary with absolute paths. The
 * same input yields the same id and returns the existing manifest when it is already stored.
 */
export async function saveArtifact(options: SaveArtifactOptions): Promise<SavedArtifact> {
	const title = normalizeTitle(options.input.title, options.input.kind);
	const input: VisualizationInput = {
		...options.input,
		title,
		options: { ...(options.input.options ?? {}) },
	};
	const sourceHash = sha256(input.source);
	const id = artifactIdFor(input.kind, title, input.source, input.options);
	const root = resolve(options.root);
	const directory = artifactDirectory(root, options.sessionId, id);
	const manifestPath = join(directory, "manifest.json");
	const files: ArtifactFiles = {
		manifest: "manifest.json",
		source: `source.${sourceExtension(input.kind)}`,
		html: "render.html",
		text: "render.txt",
	};
	if (options.image) files.image = `image.${imageExtension(options.image.mimeType)}`;

	// Idempotent save: the same title/options/source keeps the originally stored artifact.
	if (existsSync(manifestPath)) {
		try {
			const existing = validateManifest(JSON.parse(await readFile(manifestPath, "utf8")));
			if (existing && existing.sourceHash === sourceHash && existing.kind === input.kind) {
				return { artifact: existing, summary: summaryOf(existing, directory) };
			}
		} catch {
			// Corrupt manifest: overwrite with the fresh artifact below.
		}
	}

	const stats: ArtifactStats = {
		...options.native.stats,
		...(options.browser.stats.width !== undefined ? { width: options.browser.stats.width } : {}),
		...(options.browser.stats.height !== undefined ? { height: options.browser.stats.height } : {}),
	};
	const warnings = [...new Set([...options.native.warnings, ...options.browser.warnings])];
	const artifact: VisualizationArtifact = {
		schemaVersion: VISUALIZATION_SCHEMA_VERSION,
		id,
		kind: input.kind,
		title,
		source: input.source,
		options: input.options ?? {},
		sessionId: options.sessionId,
		cwd: options.cwd,
		createdAt: (options.now ?? (() => new Date()))().toISOString(),
		sourceHash,
		files,
		warnings,
		stats,
	};
	const manifestText = `${JSON.stringify(artifact, null, 2)}\n`;
	const sourceText = input.kind === "image" && options.image ? options.image.source : input.source;
	const imageBytes = options.image ? Buffer.from(options.image.data, "base64") : undefined;
	const payloads: Array<{ path: string; data: Buffer }> = [
		{ path: join(directory, files.source), data: Buffer.from(sourceText, "utf8") },
		{ path: join(directory, files.text), data: Buffer.from(options.native.text, "utf8") },
		{ path: join(directory, files.html), data: Buffer.from(options.browser.html, "utf8") },
		{ path: manifestPath, data: Buffer.from(manifestText, "utf8") },
	];
	if (files.image && imageBytes) payloads.splice(1, 0, { path: join(directory, files.image), data: imageBytes });
	for (const payload of payloads) {
		if (payload.data.byteLength > VISUALIZATION_LIMITS.maxStoredFileBytes) {
			throw new Error(
				`Artifact file ${payload.path} exceeds the ${VISUALIZATION_LIMITS.maxStoredFileBytes}-byte limit.`,
			);
		}
	}
	const totalPayloadBytes = payloads.reduce((sum, payload) => sum + payload.data.byteLength, 0);
	const sessionDir = sessionArtifactDir(root, options.sessionId);
	const limits = await sessionSize(sessionDir);
	const maxArtifacts = options.maxArtifacts ?? VISUALIZATION_LIMITS.maxArtifactsPerSession;
	const maxTotalBytes = options.maxTotalBytes ?? VISUALIZATION_LIMITS.maxSessionStoreBytes;
	if (limits.artifacts >= maxArtifacts) {
		throw new Error(
			`Artifact limit reached for this session (${maxArtifacts}). Remove old files under ${sessionDir} to free space.`,
		);
	}
	if (limits.bytes + totalPayloadBytes > maxTotalBytes) {
		throw new Error(
			`Session visualization storage limit reached (${maxTotalBytes} bytes). Remove old files under ${sessionDir} to free space.`,
		);
	}

	const createdDirectory = !existsSync(directory);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	try {
		for (const payload of payloads) {
			await writeFile(payload.path, payload.data, { mode: 0o600 });
		}
	} catch (error) {
		if (createdDirectory) await rm(directory, { recursive: true, force: true }).catch(() => {});
		throw error;
	}
	return { artifact, summary: summaryOf(artifact, directory) };
}

/** Read and validate a stored manifest. Returns undefined when the file is missing or invalid. */
export function loadArtifactManifestSync(manifestPath: string): VisualizationArtifact | undefined {
	try {
		return validateManifest(JSON.parse(readFileSync(manifestPath, "utf8")));
	} catch {
		return undefined;
	}
}

/** Load one artifact from the session store by validated id. */
export async function loadArtifact(
	root: string,
	sessionId: string,
	artifactId: string,
): Promise<{ artifact: VisualizationArtifact; summary: VisualizationArtifactSummary } | undefined> {
	const directory = artifactDirectory(root, sessionId, artifactId);
	const manifestPath = join(directory, "manifest.json");
	try {
		const artifact = validateManifest(JSON.parse(await readFile(manifestPath, "utf8")));
		if (!artifact || artifact.id !== artifactId) return undefined;
		return { artifact, summary: summaryOf(artifact, directory) };
	} catch {
		return undefined;
	}
}

/** List stored artifacts for a session, newest first. */
export async function listArtifacts(root: string, sessionId: string): Promise<VisualizationArtifactSummary[]> {
	const sessionDir = sessionArtifactDir(root, sessionId);
	let entries: Dirent[];
	try {
		entries = await readdir(sessionDir, { withFileTypes: true });
	} catch {
		return [];
	}
	const result: VisualizationArtifactSummary[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !ARTIFACT_ID_PATTERN.test(entry.name)) continue;
		const directory = join(sessionDir, entry.name);
		try {
			const artifact = validateManifest(JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")));
			if (artifact && artifact.id === entry.name) result.push(summaryOf(artifact, directory));
		} catch {
			// Ignore an unreadable artifact instead of hiding the rest.
		}
	}
	result.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id.localeCompare(b.id)));
	return result;
}

export async function latestArtifact(
	root: string,
	sessionId: string,
): Promise<VisualizationArtifactSummary | undefined> {
	return (await listArtifacts(root, sessionId))[0];
}

/** Resolve a `/viz open <id>` argument; "latest" or empty picks the newest artifact. */
export async function resolveArtifactArgument(
	root: string,
	sessionId: string,
	argument: string | undefined,
): Promise<VisualizationArtifactSummary | undefined> {
	const trimmed = (argument ?? "").trim();
	if (!trimmed || trimmed === "latest") return latestArtifact(root, sessionId);
	if (!ARTIFACT_ID_PATTERN.test(trimmed)) return undefined;
	const found = await loadArtifact(root, sessionId, trimmed);
	return found?.summary;
}

export interface BrowserLaunch {
	command: string;
	args: string[];
}

/** Build a shell-free browser launch command for a verified artifact HTML path. */
export function browserLaunchCommand(
	htmlPath: string,
	platform: NodeJS.Platform = process.platform,
): BrowserLaunch | undefined {
	const pathApi = platform === "win32" ? win32 : posix;
	if (!pathApi.isAbsolute(htmlPath) || /[\u0000-\u001f\u007f-\u009f]/.test(htmlPath)) return undefined;
	if (pathApi.extname(htmlPath).toLowerCase() !== ".html") return undefined;
	if (platform === "win32") {
		if (htmlPath.includes('"')) return undefined;
		const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
		return {
			command: win32.join(systemRoot, "System32", "rundll32.exe"),
			args: ["url.dll,FileProtocolHandler", htmlPath],
		};
	}
	if (platform === "darwin") return { command: "open", args: [htmlPath] };
	return { command: "xdg-open", args: [htmlPath] };
}

/** Verify that htmlPath is an existing .html file inside the verified artifact directory. */
async function verifyArtifactHtml(htmlPath: string): Promise<string> {
	const resolved = resolve(htmlPath);
	if (!isAbsolute(htmlPath) || extname(resolved).toLowerCase() !== ".html") {
		throw new Error("Artifact HTML path is not a valid .html file.");
	}
	const info = await stat(resolved);
	if (!info.isFile() || info.size > VISUALIZATION_LIMITS.maxStoredFileBytes) {
		throw new Error("Artifact HTML file is missing or exceeds the stored size limit.");
	}
	const real = await realpath(resolved);
	if (extname(real).toLowerCase() !== ".html") throw new Error("Artifact HTML target is not an HTML file.");
	return real;
}

/**
 * Open a generated artifact page in the default browser. Never invokes a shell; Windows uses
 * rundll32's file protocol handler directly, macOS uses `open`, and Linux uses `xdg-open`.
 */
export async function openArtifactInBrowser(
	htmlPath: string,
	launch: (launch: BrowserLaunch) => void = defaultLaunch,
): Promise<BrowserLaunch> {
	const real = await verifyArtifactHtml(htmlPath);
	const command = browserLaunchCommand(real);
	if (!command) throw new Error("This platform does not have a supported browser launcher for artifacts.");
	launch(command);
	return command;
}

function defaultLaunch(launch: BrowserLaunch): void {
	spawn(launch.command, launch.args, {
		stdio: "ignore",
		detached: true,
		cwd: dirname(launch.command),
	})
		.on("error", () => {})
		.unref();
}

/** Whether a path is inside a directory (used by tests and defensive path checks). */
export function isInsideDirectory(parent: string, child: string): boolean {
	const rel = relative(resolve(parent), resolve(child));
	return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}
