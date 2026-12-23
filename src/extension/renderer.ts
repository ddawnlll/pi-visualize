/**
 * TUI presentation for the visualize tool and auto-detected artifact entries.
 * Conversation rendering stays here; parsing and layout live in src/visualization.
 */

import { pathToFileURL } from "node:url";
import { Box, type Component, getCapabilities, hyperlink, Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { CustomEntry, EntryRenderOptions, Theme, ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import { loadArtifactInputSync } from "../visualization/engine.ts";
import { renderNative } from "../visualization/render-text.ts";
import { truncatePlainToWidth } from "../visualization/terminal-text.ts";
import {
	normalizeTitle,
	type VisualizationArtifactSummary,
	type VisualizationInput,
} from "../visualization/types.ts";
import type { VisualizationEntryData, VisualizationToolDetails } from "./types.ts";

const COLLAPSED_TOOL_PREVIEW_LINES = 10;
const EXPANDED_ENTRY_PREVIEW_LINES = 24;
const MAX_WARNINGS_SHOWN = 5;

/** The subset of the host tool-render context this renderer uses. */
export interface ToolRendererContext {
	lastComponent?: Component;
	keyHint(keybinding: string, description?: string): string;
	isError: boolean;
}

interface CardOptions {
	mode: "tool" | "entry";
	expanded: boolean;
	isPartial: boolean;
	isError: boolean;
	expandHint: string;
	fallbackText: string;
}

function truncateLine(line: string, width: number): string {
	return truncateToWidth(line, Math.max(1, width), "…");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readEntryData(value: unknown): VisualizationEntryData | undefined {
	if (!isRecord(value) || value.schemaVersion !== 1 || !isRecord(value.artifact)) return undefined;
	const artifact = value.artifact as unknown as VisualizationArtifactSummary;
	if (
		typeof artifact.id !== "string" ||
		typeof artifact.title !== "string" ||
		typeof artifact.kind !== "string" ||
		typeof artifact.htmlPath !== "string" ||
		typeof artifact.manifestPath !== "string" ||
		typeof artifact.sourcePath !== "string" ||
		typeof artifact.textPath !== "string"
	) {
		return undefined;
	}
	return {
		schemaVersion: 1,
		artifact,
		...(typeof value.preview === "string" ? { preview: value.preview } : {}),
		...(Array.isArray(value.warnings)
			? { warnings: value.warnings.filter((entry): entry is string => typeof entry === "string") }
			: {}),
	};
}

function safeFormatHint(theme: Theme, expandHint: string): string {
	return theme.fg("muted", `... (${expandHint})`);
}

/** A width-aware, expandable card that can re-render a stored artifact at the terminal width. */
export class VisualizationCardComponent implements Component {
	private theme: Theme;
	private details: VisualizationToolDetails;
	private options: CardOptions;
	private sourceLoaded = false;
	private sourceInput: VisualizationInput | undefined;
	private cachedWidth: number | undefined;
	private cachedLines: string[] | undefined;

	constructor(theme: Theme, details: VisualizationToolDetails, options: CardOptions) {
		this.theme = theme;
		this.details = details;
		this.options = options;
	}

	update(theme: Theme, details: VisualizationToolDetails, options: CardOptions): void {
		this.theme = theme;
		this.details = details;
		this.options = options;
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	private loadSource(summary: VisualizationArtifactSummary): void {
		if (this.sourceLoaded) return;
		this.sourceLoaded = true;
		if (!summary.manifestPath || summary.kind === "image") return;
		const loaded = loadArtifactInputSync(summary.manifestPath);
		if (!loaded || loaded.id !== summary.id || loaded.input.kind !== summary.kind) return;
		this.sourceInput = loaded.input;
	}

	private previewLines(summary: VisualizationArtifactSummary, width: number): { lines: string[]; warnings: string[] } {
		const warnings = new Set<string>([...(summary.warnings ?? [])]);
		this.loadSource(summary);
		if (this.sourceInput) {
			try {
				const native = renderNative(this.sourceInput, { width: Math.max(16, width) });
				for (const warning of native.warnings) warnings.add(warning);
				if (native.fits) return { lines: native.text.split("\n"), warnings: [...warnings] };
				return {
					lines: [...native.warnings, `Open the HTML artifact: ${summary.htmlPath}`],
					warnings: [...warnings],
				};
			} catch (error) {
				warnings.add(error instanceof Error ? error.message : String(error));
			}
		}
		const preview = this.details.preview ?? "";
		return { lines: preview ? preview.split("\n") : [], warnings: [...warnings] };
	}

	private build(width: number): string[] {
		const theme = this.theme;
		const details = this.details;
		const summary = details.artifact;
		if (details.status === "rendering" || this.options.isPartial) {
			const title = summary ? `${summary.title} ` : "";
			return [truncateLine(`${theme.fg("warning", "Rendering")} ${theme.fg("muted", title)}visualization…`, width)];
		}
		if (details.status === "error" || this.options.isError) {
			const message = details.error || this.options.fallbackText || "Visualization failed.";
			const lines = message.split("\n").map((line) => truncateLine(theme.fg("error", line), width));
			if (summary) lines.push(truncateLine(theme.fg("dim", `Artifact: ${summary.id}`), width));
			return lines;
		}
		if (!summary) {
			const lines = (details.preview ?? this.options.fallbackText ?? "Visualization ready.")
				.split("\n")
				.map((line) => truncateLine(line, width));
			return lines.length > 0 ? lines : [truncateLine(theme.fg("success", "Visualization ready."), width)];
		}

		const lines: string[] = [];
		const title = normalizeTitle(summary.title, summary.kind);
		if (this.options.mode === "entry") {
			const hint = theme.fg("dim", `/viz open ${summary.id}`);
			lines.push(
				truncateLine(
					`${theme.fg("accent", "[viz]")} ${theme.fg("toolTitle", theme.bold(title))} ${theme.fg("muted", `· ${summary.kind}`)} ${hint}`,
					width,
				),
			);
			if (!this.options.expanded) return lines;
		} else {
			lines.push(
				truncateLine(
					`${theme.fg("toolTitle", theme.bold(title))} ${theme.fg("muted", `[${summary.kind}]`)}`,
					width,
				),
			);
		}

		const preview = this.previewLines(summary, width);
		const shownWarnings = preview.warnings.slice(0, MAX_WARNINGS_SHOWN);
		for (const warning of shownWarnings) {
			lines.push(truncateLine(theme.fg("warning", `! ${warning}`), width));
		}
		if (preview.warnings.length > shownWarnings.length) {
			lines.push(
				truncateLine(theme.fg("dim", `… ${preview.warnings.length - shownWarnings.length} more notes`), width),
			);
		}
		const maxPreview =
			this.options.mode === "entry"
				? EXPANDED_ENTRY_PREVIEW_LINES
				: this.options.expanded
					? Number.POSITIVE_INFINITY
					: COLLAPSED_TOOL_PREVIEW_LINES;
		const previewLines = preview.lines.filter((line) => line.length > 0 || preview.lines.length <= 1);
		const shown = previewLines.slice(0, maxPreview);
		for (const line of shown) {
			const clean = line.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
			lines.push(truncateLine(theme.fg("text", clean), width));
		}
		if (previewLines.length > shown.length) {
			const hidden = previewLines.length - shown.length;
			lines.push(
				truncateLine(
					this.options.mode === "tool"
						? `${theme.fg("muted", `... (${hidden} more lines, ${this.options.expandHint})`)}`
						: `${theme.fg("muted", `... (${hidden} more lines)`)}`,
					width,
				),
			);
		}

		const htmlPath = summary.htmlPath;
		const linkEnabled = getCapabilities().hyperlinks;
		const htmlText = theme.fg("accent", htmlPath);
		const linked = linkEnabled ? hyperlink(htmlText, pathToFileURL(htmlPath).href) : htmlText;
		lines.push(truncateLine(`${theme.fg("dim", "HTML: ")}${linked}`, width));
		if (this.options.expanded) {
			lines.push(truncateLine(theme.fg("dim", `Source: ${summary.sourcePath}`), width));
			lines.push(truncateLine(theme.fg("dim", `Text: ${summary.textPath}`), width));
			lines.push(truncateLine(theme.fg("dim", `Artifact: ${summary.id}`), width));
		} else if (this.options.mode === "tool") {
			// Keep the row compact: the stored source path is one expansion away.
			lines.push(
				truncateLine(
					theme.fg(
						"dim",
						`Artifact: ${summary.id} · ${summary.stats.rows ? `${summary.stats.rows} rows · ` : ""}${summary.stats.points ? `${summary.stats.points} points · ` : ""}${summary.stats.items ? `${summary.stats.items} items · ` : ""}${summary.stats.nodes ? `${summary.stats.nodes} nodes · ` : ""}text: ${truncatePlainToWidth(summary.textPath, 80)}`,
					),
					width,
				),
			);
		}
		// Ensure there is never an empty result; an entry with no preview still shows its header.
		return lines.length > 0 ? lines : [truncateLine(theme.fg("dim", `Artifact: ${summary.id}`), width)];
	}

	render(width: number): readonly string[] {
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		const lines = this.build(width);
		this.cachedWidth = width;
		this.cachedLines = lines;
		return lines;
	}
}

export function renderVisualizeCall(
	args: { kind?: unknown; title?: unknown },
	theme: Theme,
	context: ToolRendererContext,
): Component {
	const kind = typeof args.kind === "string" ? args.kind.replace(/[^a-z]/g, "") : "";
	const rawTitle = typeof args.title === "string" ? args.title : "";
	const title = rawTitle.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
	const line = `${theme.fg("toolTitle", theme.bold("visualize"))} ${theme.fg("muted", kind || "…")}${title ? ` ${theme.fg("dim", `"${title.length > 60 ? `${title.slice(0, 59)}…` : title}"`)}` : ""}`;
	const existing = context.lastComponent;
	if (existing instanceof Text) {
		existing.setText(line);
		return existing;
	}
	return new Text(line, 0, 0);
}

export function renderVisualizeResult(
	result: {
		content: Array<{ type: string; text?: string }>;
		details?: VisualizationToolDetails;
	},
	options: ToolRenderResultOptions,
	theme: Theme,
	context: ToolRendererContext,
): Component {
	const details: VisualizationToolDetails = result.details ?? {
		schemaVersion: 1,
		status: options.isPartial ? "rendering" : context.isError ? "error" : "ready",
		...(result.content.some((block) => block.type === "text" && block.text)
			? {
					preview: result.content
						.filter((block) => block.type === "text")
						.map((block) => block.text)
						.join("\n"),
				}
			: {}),
	};
	const fallbackText = result.content
		.filter((block) => block.type === "text")
		.map((block) => block.text ?? "")
		.join("\n");
	const cardOptions: CardOptions = {
		mode: "tool",
		expanded: options.expanded,
		isPartial: options.isPartial,
		isError: context.isError,
		expandHint: context.keyHint("app.tools.expand", "to expand"),
		fallbackText,
	};
	const existing = context.lastComponent;
	if (existing instanceof VisualizationCardComponent) {
		existing.update(theme, details, cardOptions);
		return existing;
	}
	return new VisualizationCardComponent(theme, details, cardOptions);
}

export function renderVisualizeEntry(
	entry: CustomEntry<unknown>,
	options: EntryRenderOptions,
	theme: Theme,
): Component {
	const data = readEntryData(entry.data);
	if (!data) {
		return new Text(theme.fg("warning", `[viz] Invalid visualization entry data.`), 0, 0);
	}
	const details: VisualizationToolDetails = {
		schemaVersion: 1,
		status: "ready",
		artifact: data.artifact,
		...(data.preview ? { preview: data.preview } : {}),
		...(data.warnings ? { warnings: data.warnings } : {}),
	};
	const cardOptions: CardOptions = {
		mode: "entry",
		expanded: options.expanded,
		isPartial: false,
		isError: false,
		expandHint: options.keyHint("app.tools.expand", "to expand"),
		fallbackText: "",
	};
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	box.addChild(new VisualizationCardComponent(theme, details, cardOptions));
	return box;
}

export { safeFormatHint };
