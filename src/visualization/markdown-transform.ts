/**
 * Streaming Markdown transformer for explicit visualization fences (`viz`, `chart`, `progress`,
 * `d2`, `latex`, `table`). It replaces top-level blocks with native Unicode diagrams, updating
 * as source arrives. Plain ```mermaid is left to Pi-Bolt's built-in Mermaid transformer; the
 * extension's message handler still saves Mermaid blocks as browser artifacts.
 */

import { visibleWidth } from "@earendil-works/pi-tui";
import { isInlineVisualizationFence, parseFenceInfo, scanFences } from "./detect.ts";
import { renderNative } from "./render-text.ts";
import { startsWithText } from "./terminal-text.ts";
import { VISUALIZATION_LIMITS, type VisualizationInput } from "./types.ts";

const FENCE_TAG = /(?:^|[\n\r]) {0,3}(?:`{3,}|~{3,})[^\S\n\r]*(?:viz|chart|progress|d2|latex|table)(?=\s|$)/i;
const MAX_CACHED_RENDERS = 64;
const MAX_TRANSFORM_INPUT = 256 * 1024;

function codeSpan(line: string): string {
	const content = line || "\u00a0";
	const longestBacktickRun = Math.max(0, ...Array.from(content.matchAll(/`+/g), (match) => match[0].length));
	const fence = "`".repeat(longestBacktickRun + 1);
	const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
	return `${fence}${padding}${content}${padding}${fence}`;
}

function titleLine(title: string): string {
	const clean = title.replace(/[*_`~[\]()#]/g, "").trim();
	return clean ? `**${clean}**  \n` : "";
}

function warningBlock(raw: string, message: string): string {
	return `${raw}\n${codeSpan(`Visualization not rendered: ${message}`)}  \n`;
}

interface TagSearch {
	text: string;
	found: boolean;
	tail: string;
}

export type VisualizationMarkdownTransformer = (
	markdown: string,
	context: { messageType: string; isStreaming: boolean; availableWidth: number },
) => string;

/** Create a Markdown transformer. Each extension registration gets one independent instance/cache. */
export function createVisualizationMarkdownTransformer(): VisualizationMarkdownTransformer {
	let search: TagSearch | undefined;
	const renderCache = new Map<string, { text: string; fits: boolean; warnings: string[] }>();

	const mayContainTag = (markdown: string): boolean => {
		const known = search !== undefined && startsWithText(markdown, search.text) ? search : undefined;
		if (known?.found) {
			known.text = markdown;
			return true;
		}
		const text = known === undefined ? markdown : known.tail + markdown.slice(known.text.length);
		const match = FENCE_TAG.exec(text);
		const lineStart = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1;
		const line = text.slice(lineStart);
		search = {
			text: markdown,
			found: match !== null && match.index + match[0].length < text.length,
			// Re-scan the last (possibly unfinished) line with the next chunk; the tag regex needs a line start.
			tail: lineStart > 0 ? `\n${line}` : line,
		};
		return match !== null;
	};

	const renderFence = (
		input: VisualizationInput,
		availableWidth: number,
	): { result?: { text: string; fits: boolean; warnings: string[] }; error?: string } => {
		const cacheKey = `${availableWidth}\0${input.kind}\0${JSON.stringify(input.options ?? {})}\0${input.source}`;
		const cached = renderCache.get(cacheKey);
		if (cached) return { result: cached };
		try {
			const native = renderNative(input, { width: Math.max(16, availableWidth) });
			const maxLine = Math.max(0, ...native.text.split("\n").map((line) => visibleWidth(line)));
			const result = {
				text: native.text,
				fits: native.fits && maxLine <= availableWidth && native.text.length > 0,
				warnings: native.warnings,
			};
			if (renderCache.size >= MAX_CACHED_RENDERS) renderCache.delete(renderCache.keys().next().value!);
			renderCache.set(cacheKey, result);
			return { result };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	};

	return (markdown, context) => {
		if (
			(context.messageType !== "user" &&
				context.messageType !== "assistant" &&
				context.messageType !== "summary" &&
				context.messageType !== "custom") ||
			markdown.length > MAX_TRANSFORM_INPUT ||
			!mayContainTag(markdown)
		) {
			return markdown;
		}
		const fences = scanFences(markdown, { includeUnclosed: true });
		if (fences.length === 0) return markdown;
		let output = "";
		let cursor = 0;
		let changed = false;
		for (const fence of fences) {
			if (!isInlineVisualizationFence(fence)) continue;
			const meta = parseFenceInfo(fence.info);
			if (!meta || !fence.body.trim()) continue;
			const input: VisualizationInput = {
				kind: meta.kind,
				source: fence.body,
				...(meta.title ? { title: meta.title } : {}),
				options: meta.options,
			};
			const rendered = renderFence(input, context.availableWidth);
			if (!rendered.result || !rendered.result.fits) {
				if (context.isStreaming) continue;
				const reason =
					rendered.error ??
					rendered.result?.warnings.at(-1) ??
					`needs more than ${context.availableWidth} columns`;
				output += markdown.slice(cursor, fence.start);
				output += warningBlock(fence.raw, reason);
				cursor = fence.end;
				changed = true;
				continue;
			}
			const lines = rendered.result.text.split("\n");
			const rows = lines.map(codeSpan).join("  \n");
			const warnings = rendered.result.warnings.map((warning) => `${codeSpan(`Note: ${warning}`)}  \n`).join("");
			output += markdown.slice(cursor, fence.start);
			output += `${meta.title ? titleLine(meta.title) : ""}${rows}  \n${warnings}`;
			if (!fence.raw.endsWith("\n")) output += "\n";
			// Preserve paragraph separation after the replaced block.
			if (!markdown.slice(fence.end).startsWith("\n") && fence.end < markdown.length) output += "\n";
			cursor = fence.end;
			changed = true;
		}
		if (!changed) return markdown;
		output += markdown.slice(cursor);
		return output;
	};
}

/** Maximum source bytes a Markdown fence may contribute to inline rendering. */
export const MAX_INLINE_VISUALIZATION_BYTES = VISUALIZATION_LIMITS.maxSourceBytes;
