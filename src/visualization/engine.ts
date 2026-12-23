/**
 * Visualization engine entry points. Keeps rendering and validation independent from the TUI,
 * extension tool, and Markdown transformer: callers pass a typed input, the engine resolves
 * images, renders both terminal text and safe HTML, and persists the artifact.
 */

import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { detectImageMimeType, imageDimensionsFromBase64 } from "./image.ts";
import { renderHtml } from "./render-html.ts";
import { renderNative } from "./render-text.ts";
import {
	type ArtifactStoreLimits,
	loadArtifactManifestSync,
	type SaveArtifactOptions,
	type SavedArtifact,
	saveArtifact,
} from "./store.ts";
import {
	type BrowserRenderResult,
	type NativeRenderResult,
	normalizeTitle,
	type ResolvedImage,
	VISUALIZATION_LIMITS,
	type VisualizationInput,
} from "./types.ts";

export interface PrepareVisualizationOptions {
	cwd: string;
	width?: number;
}

export interface PreparedVisualization {
	/** Source normalized for persistence: for images this references the embedded copy, not the data URL. */
	input: VisualizationInput;
	native: NativeRenderResult;
	browser: BrowserRenderResult;
	image?: ResolvedImage;
}

export interface CreateArtifactOptions extends PrepareVisualizationOptions, ArtifactStoreLimits {
	root: string;
	sessionId: string;
	input: VisualizationInput;
	now?: () => Date;
}

function normalizedOptions(input: VisualizationInput): VisualizationInput {
	const options = { ...(input.options ?? {}) };
	if (input.kind !== "chart") delete options.chartType;
	if (input.kind !== "progress") delete options.max;
	if (input.kind === "progress" && options.max !== undefined) {
		if (!Number.isFinite(options.max) || options.max <= 0) throw new Error("Progress max must be a positive number.");
	}
	if (input.kind === "image") {
		if (input.options?.imageAlt) {
			options.imageAlt = input.options.imageAlt.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, 300);
		} else {
			delete options.imageAlt;
		}
	} else {
		delete options.imageAlt;
	}
	return {
		kind: input.kind,
		source: input.source,
		title: normalizeTitle(input.title, input.kind),
		options,
	};
}

function validateSource(input: VisualizationInput): void {
	if (input.kind === "image") {
		if (!input.source.trim()) throw new Error("Image source is empty; provide a local path or image data URL.");
		if (
			Buffer.byteLength(input.source, "utf8") > VISUALIZATION_LIMITS.maxImageSourceBytes &&
			!input.source.startsWith("data:")
		) {
			throw new Error(`Image path is too long (limit ${VISUALIZATION_LIMITS.maxImageSourceBytes} bytes).`);
		}
		return;
	}
	if (!input.source.trim()) throw new Error(`${normalizeTitle(input.title, input.kind)} source is empty.`);
	const bytes = Buffer.byteLength(input.source, "utf8");
	if (bytes > VISUALIZATION_LIMITS.maxSourceBytes) {
		throw new Error(
			`${normalizeTitle(input.title, input.kind)} source is ${bytes} bytes; the limit is ${VISUALIZATION_LIMITS.maxSourceBytes} bytes.`,
		);
	}
}

async function imageFromBytes(
	bytes: Uint8Array,
	declaredMimeType: string | undefined,
	source: string,
): Promise<ResolvedImage> {
	if (bytes.byteLength === 0) throw new Error("Image source is empty.");
	if (bytes.byteLength > VISUALIZATION_LIMITS.maxImageBytes) {
		throw new Error(`Image is ${bytes.byteLength} bytes; the limit is ${VISUALIZATION_LIMITS.maxImageBytes} bytes.`);
	}
	const detected = detectImageMimeType(bytes);
	if (!detected) {
		const declared = declaredMimeType?.toLowerCase() ?? "unknown";
		throw new Error(
			`Unsupported image type "${declared}". Use PNG, JPEG, GIF, or WebP (BMP conversion requires Pi-Bolt's bundled Photon module and is not part of the standalone extension).`,
		);
	}
	const data = Buffer.from(bytes).toString("base64");
	const dimensions = imageDimensionsFromBase64(data, detected);
	return {
		data,
		mimeType: detected,
		widthPx: dimensions?.widthPx,
		heightPx: dimensions?.heightPx,
		source,
	};
}

export async function resolveImageSource(source: string, cwd: string): Promise<ResolvedImage> {
	const trimmed = source.trim();
	const dataUrl = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(trimmed);
	if (dataUrl) {
		if (trimmed.length > VISUALIZATION_LIMITS.maxImageSourceBytes) {
			throw new Error(`Image data URL exceeds the ${VISUALIZATION_LIMITS.maxImageSourceBytes}-byte limit.`);
		}
		const mimeType = dataUrl[1]!.trim().toLowerCase();
		if (!mimeType.startsWith("image/")) throw new Error(`Data URL is not an image (${mimeType}).`);
		const encoded = dataUrl[2]!.replace(/\s+/g, "");
		if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error("Image data URL has invalid base64 data.");
		const bytes = Buffer.from(encoded, "base64");
		return imageFromBytes(bytes, mimeType, `embedded image data URL (${mimeType}, ${bytes.byteLength} bytes)`);
	}
	if (!isAbsolute(trimmed) && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
		throw new Error("Image source must be a local file path or a base64 image data URL.");
	}
	const absolutePath = isAbsolute(trimmed) ? trimmed : resolve(cwd, trimmed);
	let info: Awaited<ReturnType<typeof stat>>;
	try {
		info = await stat(absolutePath);
	} catch {
		throw new Error(`Image file not found: ${trimmed}`);
	}
	if (!info.isFile()) throw new Error(`Image path is not a regular file: ${trimmed}`);
	if (info.size > VISUALIZATION_LIMITS.maxImageBytes) {
		throw new Error(`Image is ${info.size} bytes; the limit is ${VISUALIZATION_LIMITS.maxImageBytes} bytes.`);
	}
	const bytes = await readFile(absolutePath);
	return imageFromBytes(bytes, undefined, absolutePath);
}

/** Validate, render in both targets, and prepare paths for storage. */
export async function prepareVisualization(
	input: VisualizationInput,
	options: PrepareVisualizationOptions,
): Promise<PreparedVisualization> {
	validateSource(input);
	let normalized = normalizedOptions(input);
	let image: ResolvedImage | undefined;
	if (normalized.kind === "image") {
		image = await resolveImageSource(normalized.source, options.cwd);
		normalized = { ...normalized, source: image.source };
	}
	const native = renderNative(normalized, { width: options.width, image });
	if (image) native.stats.bytes = Buffer.byteLength(image.data, "base64");
	const browser = renderHtml(normalized, { image });
	const warnings = [...new Set([...native.warnings, ...browser.warnings])];
	native.warnings = warnings;
	browser.warnings = warnings;
	return { input: normalized, native, browser, ...(image ? { image } : {}) };
}

/** Render and persist a visualization artifact. */
export async function createArtifact(
	options: CreateArtifactOptions,
): Promise<SavedArtifact & { prepared: PreparedVisualization }> {
	const prepared = await prepareVisualization(options.input, {
		cwd: options.cwd,
		...(options.width !== undefined ? { width: options.width } : {}),
	});
	const saveOptions: SaveArtifactOptions = {
		root: options.root,
		sessionId: options.sessionId,
		cwd: options.cwd,
		input: prepared.input,
		native: prepared.native,
		browser: prepared.browser,
		...(prepared.image ? { image: prepared.image } : {}),
		...(options.now ? { now: options.now } : {}),
		...(options.maxArtifacts !== undefined ? { maxArtifacts: options.maxArtifacts } : {}),
		...(options.maxTotalBytes !== undefined ? { maxTotalBytes: options.maxTotalBytes } : {}),
	};
	const saved = await saveArtifact(saveOptions);
	return { ...saved, prepared };
}

/** Read and validate a stored artifact input for re-rendering at a different terminal width. */
export function loadArtifactInputSync(manifestPath: string): { id: string; input: VisualizationInput } | undefined {
	const manifest = loadArtifactManifestSync(manifestPath);
	if (!manifest) return undefined;
	const options: VisualizationInput["options"] = {};
	if (manifest.options.chartType === "bar" || manifest.options.chartType === "line") {
		options.chartType = manifest.options.chartType;
	}
	if (typeof manifest.options.max === "number" && Number.isFinite(manifest.options.max) && manifest.options.max > 0) {
		options.max = manifest.options.max;
	}
	if (typeof manifest.options.imageAlt === "string") options.imageAlt = manifest.options.imageAlt;
	return {
		id: manifest.id,
		input: { kind: manifest.kind, title: manifest.title, source: manifest.source, options },
	};
}

export function truncatePreview(text: string, maxChars: number = VISUALIZATION_LIMITS.maxPreviewChars): string {
	if (text.length <= maxChars) return text;
	return `${text.slice(0, Math.max(0, maxChars - 24)).trimEnd()}\n… preview truncated`;
}

/** Re-export store helpers that callers naturally use alongside the engine. */
export { latestArtifact, listArtifacts, loadArtifact, resolveArtifactArgument, saveArtifact } from "./store.ts";
