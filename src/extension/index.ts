/**
 * Pi extension entry: a dedicated LLM tool, streaming Markdown rendering for visualization
 * fences, automatic detection/persistence of visualization-worthy assistant output, artifact
 * entries in the transcript, and the `/viz` command for opening saved HTML artifacts.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	type ExtensionFactory,
	getAgentDir,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	createArtifact,
	detectVisualizations,
	listArtifacts,
	openArtifactInBrowser,
	resolveArtifactArgument,
	truncatePreview,
} from "../visualization/index.ts";
import { createVisualizationMarkdownTransformer } from "../visualization/markdown-transform.ts";
import {
	isChartType,
	isVisualizationKind,
	VISUALIZATION_KINDS,
	VISUALIZATION_LIMITS,
	type VisualizationInput,
	type VisualizationKind,
} from "../visualization/types.ts";
import { renderVisualizeCall, renderVisualizeEntry, renderVisualizeResult } from "./renderer.ts";
import {
	VISUALIZE_COMMAND_NAME,
	VISUALIZE_ENTRY_TYPE,
	VISUALIZE_TOOL_NAME,
	type VisualizationEntryData,
	type VisualizationToolDetails,
} from "./types.ts";

export interface VisualizeExtensionOptions {
	/** Override `<agentDir>/visualizations` (used by tests and embedding). */
	artifactsRoot?: string;
	maxArtifacts?: number;
	maxTotalBytes?: number;
	now?: () => Date;
	openBrowser?: (htmlPath: string) => void | Promise<void>;
}

const visualizeSchema = Type.Object({
	kind: StringEnum(VISUALIZATION_KINDS, {
		description:
			"Visualization kind: table (Markdown/CSV/JSON), chart (JSON labels/values/series or CSV), progress (JSON or lines with 75% or 3/10), mermaid, d2, latex, svg, html, or image (local path or base64 data URL).",
	}),
	source: Type.String({
		description:
			"Original source. Text/Markdown/CSV/JSON/source code for text kinds; a local file path or data:image/...;base64 URL for image.",
	}),
	title: Type.Optional(Type.String({ description: "Short title shown in the UI and saved HTML." })),
	chartType: Type.Optional(StringEnum(["bar", "line"], { description: "Chart style override for kind=chart." })),
	open: Type.Optional(
		Type.Boolean({
			description: "Open the saved HTML artifact in the default browser after rendering. Default false.",
		}),
	),
});

const TOOL_DESCRIPTION = `Render a rich visualization in the terminal and save a self-contained HTML artifact.
Kinds:
- table: Markdown table, CSV/TSV, or JSON rows.
- chart: JSON {"labels":[...],"values":[...]} or {"labels":[...],"series":[{"name":"...","values":[...]}]}, CSV with labels in the first column, or "Label: value" lines. Set chartType "bar" (default) or "line".
- progress: JSON items [{label,value,max}] or lines like "Build: 75%" or "Tests: 3/10".
- mermaid: Mermaid source (flowchart, sequence, state, class, ER, pie, timeline, gitGraph, etc.).
- d2: D2 graph source (nodes, labels, edges, direction).
- latex: LaTeX math expression.
- svg or html: self-contained markup; sanitized and displayed with scripts and external resources blocked.
- image: local image path or base64 image data URL.
Every call saves the original source, terminal rendering, and browser HTML under the local session artifact store.
For progressive updates in Markdown, use fenced blocks such as \`\`\`chart, \`\`\`progress, \`\`\`d2, \`\`\`latex, or \`\`\`viz <kind> [title]; never use html or scripts for untrusted content.`;

const PROMPT_GUIDELINES = [
	"Use visualize for charts, compact tables, progress bars, diagrams (Mermaid or D2), LaTeX formulas, SVG/HTML graphics, or local images when a structured visual answer is clearer than prose.",
	"Call visualize again with the full updated source to produce a revised artifact; each artifact is saved locally and remains accessible by its id through /viz open.",
	"Use fenced ```chart, ```progress, ```d2, ```latex, or ```viz <kind> blocks in assistant Markdown when you want streaming native terminal output; set visualize's open argument only when the user asked to open a browser.",
].join(" ");

function defaultRoot(options: VisualizeExtensionOptions): string {
	return options.artifactsRoot ?? join(getAgentDir(), "visualizations");
}

function sessionId(ctx: ExtensionContext): string {
	return ctx.sessionManager.getSessionId();
}

function toolInputFromParams(params: {
	kind: VisualizationKind;
	source: string;
	title?: string;
	chartType?: "bar" | "line";
}): VisualizationInput {
	const options: VisualizationInput["options"] = {};
	if (params.chartType && params.kind === "chart") options.chartType = params.chartType;
	return {
		kind: params.kind,
		source: params.source,
		...(params.title !== undefined ? { title: params.title } : {}),
		options,
	};
}

function modelFacingPreview(preview: string): string {
	const lines = preview.split("\n");
	const shown = lines.slice(0, 24).join("\n");
	const clipped = shown.length > 2400 ? `${shown.slice(0, 2399)}…` : shown;
	return lines.length > 24 ? `${clipped}\n… (${lines.length - 24} more lines in the saved artifact)` : clipped;
}

function appendEntryIdsFromBranch(ctx: ExtensionContext, ids: Set<string>): void {
	ids.clear();
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "custom" || entry.customType !== VISUALIZE_ENTRY_TYPE) continue;
		const data = entry.data as { artifact?: { id?: unknown } } | undefined;
		if (data && typeof data.artifact?.id === "string") ids.add(data.artifact.id);
	}
}

function helpText(): string {
	return [
		"Usage: /viz [list | open [id] | show [id] | help]",
		"  list       List saved artifacts for this session",
		"  open [id]  Open an artifact's HTML in the default browser (default: latest)",
		"  show [id]  Show an artifact preview and local paths (default: latest)",
		"  Artifacts are stored under ~/.pi/agent/visualizations/<session>/ by default.",
	].join("\n");
}

async function runVizCommand(
	args: string,
	ctx: ExtensionCommandContext,
	root: string,
	open: (htmlPath: string) => void | Promise<void>,
): Promise<void> {
	const parts = args
		.trim()
		.split(/\s+/)
		.filter((part) => part.length > 0);
	const command = (parts[0] ?? "list").toLowerCase();
	const argument = parts[1];
	const sid = sessionId(ctx);
	if (command === "help" || command === "--help") {
		ctx.ui.notify(helpText(), "info");
		return;
	}
	if (command === "list") {
		const artifacts = await listArtifacts(root, sid);
		if (artifacts.length === 0) {
			ctx.ui.notify("No visualization artifacts saved in this session.", "info");
			return;
		}
		const shown = artifacts.slice(0, 20);
		const lines = shown.map((artifact) => `${artifact.id}  ${artifact.kind}  ${artifact.title}`);
		if (artifacts.length > shown.length) lines.push(`… ${artifacts.length - shown.length} more artifacts`);
		lines.push("", "Use /viz open [id] or /viz show [id].");
		ctx.ui.notify(lines.join("\n"), "info");
		return;
	}
	if (command === "open" || command === "show") {
		const summary = await resolveArtifactArgument(root, sid, argument);
		if (!summary) {
			ctx.ui.notify(
				argument
					? `Visualization artifact "${argument}" was not found in this session.`
					: "No visualization artifacts saved in this session.",
				"warning",
			);
			return;
		}
		if (command === "open") {
			try {
				await open(summary.htmlPath);
				ctx.ui.notify(`Opened ${summary.htmlPath}`, "info");
			} catch (error) {
				ctx.ui.notify(
					`Could not open visualization: ${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
			}
			return;
		}
		let text = "";
		try {
			text = await readFile(summary.textPath, "utf8");
		} catch {
			text = "(terminal preview file is missing)";
		}
		const preview = truncatePreview(text, 5000);
		ctx.ui.notify(
			[
				`${summary.kind}: ${summary.title} (${summary.id})`,
				preview,
				"",
				`HTML: ${summary.htmlPath}`,
				`Source: ${summary.sourcePath}`,
				...(summary.warnings.length ? [`Notes: ${summary.warnings.join("; ")}`] : []),
			].join("\n"),
			"info",
		);
		return;
	}
	ctx.ui.notify(`Unknown /viz command "${command}".\n${helpText()}`, "warning");
}

export function createVisualizeExtension(options: VisualizeExtensionOptions = {}): ExtensionFactory {
	return (pi: ExtensionAPI) => {
		const root = defaultRoot(options);
		const opener =
			options.openBrowser ??
			(async (htmlPath: string): Promise<void> => {
				await openArtifactInBrowser(htmlPath);
			});
		const autoSavedIds = new Set<string>();

		const definitions: ToolDefinition<typeof visualizeSchema, VisualizationToolDetails> = {
			name: VISUALIZE_TOOL_NAME,
			label: "Visualize",
			description: TOOL_DESCRIPTION,
			promptSnippet:
				"Render charts, tables, progress bars, Mermaid/D2 diagrams, LaTeX, SVG/HTML, or images and save local artifacts",
			promptGuidelines: [PROMPT_GUIDELINES],
			parameters: visualizeSchema,
			async execute(_toolCallId, params, signal, onUpdate, ctx) {
				// TypeBox's StringEnum returns a pi-schema Schema whose inferred type is wider than the
				// literal union; re-check the schema-validated values at this boundary.
				const raw = params as unknown as Record<string, unknown>;
				if (typeof raw.kind !== "string" || !isVisualizationKind(raw.kind) || typeof raw.source !== "string") {
					const error = "Invalid visualization parameters.";
					return {
						isError: true,
						content: [{ type: "text", text: error }],
						details: { schemaVersion: 1, status: "error", error },
					};
				}
				const chartType =
					typeof raw.chartType === "string" && isChartType(raw.chartType) ? raw.chartType : undefined;
				const input = toolInputFromParams({
					kind: raw.kind,
					source: raw.source,
					...(typeof raw.title === "string" ? { title: raw.title } : {}),
					...(chartType ? { chartType } : {}),
				});
				if (signal?.aborted) {
					const error = "Visualization cancelled.";
					return {
						isError: true,
						content: [{ type: "text", text: error }],
						details: { schemaVersion: 1, status: "error", error },
					};
				}
				onUpdate?.({
					content: [{ type: "text", text: `Rendering ${input.kind}…` }],
					details: { schemaVersion: 1, status: "rendering" },
				});
				try {
					const saved = await createArtifact({
						root,
						sessionId: sessionId(ctx),
						cwd: ctx.cwd,
						input,
						...(options.maxArtifacts !== undefined ? { maxArtifacts: options.maxArtifacts } : {}),
						...(options.maxTotalBytes !== undefined ? { maxTotalBytes: options.maxTotalBytes } : {}),
						...(options.now ? { now: options.now } : {}),
					});
					const summary = saved.summary;
					const preview = truncatePreview(saved.prepared.native.text);
					const warnings = [...summary.warnings];
					if (raw.open === true) {
						try {
							await opener(summary.htmlPath);
						} catch (error) {
							warnings.push(`Could not open browser: ${error instanceof Error ? error.message : String(error)}`);
						}
					}
					const content: Array<
						{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
					> = [];
					const lines = [
						`Visualization ready: ${summary.kind} "${summary.title}" (id: ${summary.id})`,
						`HTML: ${summary.htmlPath}`,
						`Source: ${summary.sourcePath}`,
						`Text: ${summary.textPath}`,
					];
					if (warnings.length > 0) lines.push(`Notes: ${warnings.join(" | ")}`);
					const shown = modelFacingPreview(saved.prepared.native.text);
					if (shown) lines.push("Preview:", shown);
					content.push({ type: "text", text: lines.join("\n") });
					if (saved.prepared.image) {
						content.push({
							type: "image",
							data: saved.prepared.image.data,
							mimeType: saved.prepared.image.mimeType,
						});
					}
					return {
						content,
						details: {
							schemaVersion: 1,
							status: "ready",
							artifact: summary,
							preview,
							warnings,
						},
					};
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return {
						isError: true,
						content: [{ type: "text", text: `Visualization failed: ${message}` }],
						details: { schemaVersion: 1, status: "error", error: message },
					};
				}
			},
			renderCall(args, theme, context) {
				return renderVisualizeCall(args, theme, context);
			},
			renderResult(result, renderOptions, theme, context) {
				return renderVisualizeResult(result, renderOptions, theme, context);
			},
		};
		pi.registerTool(definitions);

		pi.registerEntryRenderer<VisualizationEntryData>(VISUALIZE_ENTRY_TYPE, (entry, renderOptions, theme) =>
			renderVisualizeEntry(entry, renderOptions, theme),
		);
		pi.registerMarkdownTransformer(createVisualizationMarkdownTransformer(), {
			messageTypes: ["user", "assistant", "summary", "custom"],
		});
		pi.registerCommand(VISUALIZE_COMMAND_NAME, {
			description: "List, show, or open saved visualization artifacts",
			handler: async (args, ctx) => runVizCommand(args, ctx, root, opener),
		});

		pi.on("session_start", async (_event, ctx) => {
			appendEntryIdsFromBranch(ctx, autoSavedIds);
		});
		pi.on("session_tree", async (_event, ctx) => {
			appendEntryIdsFromBranch(ctx, autoSavedIds);
		});
		pi.on("message_end", async (event, ctx) => {
			if (event.message.role !== "assistant") return;
			// Print and JSON modes have no conversation transcript to revisit; avoid filesystem side effects there.
			if (ctx.mode !== "tui" && ctx.mode !== "rpc") return;
			const text = event.message.content
				.filter((block) => block.type === "text")
				.map((block) => block.text)
				.join("\n");
			if (!text) return;
			const detected = detectVisualizations(text);
			for (const candidate of detected.candidates) {
				const input: VisualizationInput = {
					kind: candidate.kind,
					source: candidate.source,
					...(candidate.title ? { title: candidate.title } : {}),
					options: candidate.options,
				};
				try {
					const saved = await createArtifact({
						root,
						sessionId: sessionId(ctx),
						cwd: ctx.cwd,
						input,
						...(options.maxArtifacts !== undefined ? { maxArtifacts: options.maxArtifacts } : {}),
						...(options.maxTotalBytes !== undefined ? { maxTotalBytes: options.maxTotalBytes } : {}),
						...(options.now ? { now: options.now } : {}),
					});
					if (autoSavedIds.has(saved.artifact.id)) continue;
					autoSavedIds.add(saved.artifact.id);
					pi.appendEntry<VisualizationEntryData>(VISUALIZE_ENTRY_TYPE, {
						schemaVersion: 1,
						artifact: saved.summary,
						preview: truncatePreview(
							saved.prepared.native.text,
							Math.min(VISUALIZATION_LIMITS.maxPreviewChars, 8000),
						),
						warnings: saved.artifact.warnings,
					});
				} catch {
					// Auto-saving must never break the assistant reply; the visualization remains in Markdown.
				}
			}
		});
	};
}

export default createVisualizeExtension();
