/**
 * Automatic detection of visualization-worthy assistant output and shared Markdown fence parsing.
 * Detection is value-based: explicit visualization fences, CSV fences, and GFM tables. It never
 * runs on a timer and never evaluates model text.
 */

import {
	type ChartType,
	isChartType,
	isVisualizationKind,
	VISUALIZATION_LIMITS,
	type VisualizationInput,
	type VisualizationKind,
	type VisualizationOptions,
} from "./types.ts";

export interface MarkdownFence {
	info: string;
	lang: string;
	body: string;
	raw: string;
	start: number;
	end: number;
	closed: boolean;
}

export interface FenceMeta {
	kind: VisualizationKind;
	title?: string;
	options: VisualizationOptions;
}

export interface DetectedVisualization extends VisualizationInput {
	origin: "fence" | "table";
}

export interface DetectResult {
	candidates: DetectedVisualization[];
	truncated: boolean;
	skipped: number;
}

export interface ScanFenceOptions {
	/** Include fences that have not been closed yet (streaming). Default: true. */
	includeUnclosed?: boolean;
}

function stripCarriageReturn(line: string): string {
	return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function cleanTitle(value: string): string | undefined {
	const title = value
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return title ? title.slice(0, VISUALIZATION_LIMITS.maxTitleChars) : undefined;
}

export function scanFences(markdown: string, options: ScanFenceOptions = {}): MarkdownFence[] {
	const includeUnclosed = options.includeUnclosed ?? true;
	const fences: MarkdownFence[] = [];
	const length = markdown.length;
	let cursor = 0;
	while (cursor < length) {
		const newline = markdown.indexOf("\n", cursor);
		const lineEnd = newline === -1 ? length : newline;
		const line = stripCarriageReturn(markdown.slice(cursor, lineEnd));
		const open = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\r\n]*)$/.exec(line);
		if (!open) {
			cursor = newline === -1 ? length : newline + 1;
			continue;
		}
		const fenceChar = open[2]![0]!;
		const fenceLength = open[2]!.length;
		const info = open[3]!.trim();
		const lang = info.split(/\s+/, 1)[0]?.toLowerCase() ?? "";
		const bodyStart = newline === -1 ? length : newline + 1;
		let closingStart = length;
		let closingEnd = length;
		let closed = false;
		let scan = bodyStart;
		while (scan < length) {
			const scanNewline = markdown.indexOf("\n", scan);
			const scanEnd = scanNewline === -1 ? length : scanNewline;
			const scanLine = stripCarriageReturn(markdown.slice(scan, scanEnd));
			const closePattern =
				fenceChar === "`"
					? new RegExp(`^ {0,3}\`{${fenceLength},}[ \\t]*$`)
					: new RegExp(`^ {0,3}~{${fenceLength},}[ \\t]*$`);
			if (closePattern.test(scanLine)) {
				closingStart = scan;
				closingEnd = scanNewline === -1 ? length : scanNewline + 1;
				closed = true;
				break;
			}
			scan = scanNewline === -1 ? length : scanNewline + 1;
		}
		if (!closed && !includeUnclosed) {
			cursor = length;
			break;
		}
		const rawBody = markdown.slice(bodyStart, closingStart);
		const body = rawBody.endsWith("\r\n")
			? rawBody.slice(0, -2)
			: rawBody.endsWith("\n")
				? rawBody.slice(0, -1)
				: rawBody;
		const end = closed ? closingEnd : length;
		fences.push({
			info,
			lang,
			body,
			raw: markdown.slice(cursor, end),
			start: cursor,
			end,
			closed,
		});
		cursor = end;
	}
	return fences;
}

/** Parse the info string of a visualization fence. Returns undefined for ordinary code fences. */
export function parseFenceInfo(info: string): FenceMeta | undefined {
	const trimmed = info.trim();
	if (!trimmed) return undefined;
	const firstSpace = trimmed.search(/\s/);
	const first = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
	const restRaw = firstSpace === -1 ? "" : trimmed.slice(firstSpace + 1).trim();
	let kind: VisualizationKind | undefined;
	let titleText = restRaw;
	const options: VisualizationOptions = {};

	switch (first) {
		case "mermaid":
			kind = "mermaid";
			break;
		case "d2":
			kind = "d2";
			break;
		case "latex":
		case "math":
			kind = "latex";
			break;
		case "progress":
			kind = "progress";
			break;
		case "table":
			kind = "table";
			break;
		case "chart": {
			kind = "chart";
			const chartMatch = /^(bar|line)(?:\s+|$)(.*)$/i.exec(titleText);
			if (chartMatch) {
				options.chartType = chartMatch[1]!.toLowerCase() as ChartType;
				titleText = chartMatch[2] ?? "";
			}
			break;
		}
		case "viz": {
			if (!restRaw) return undefined;
			const space = restRaw.search(/\s/);
			const requested = (space === -1 ? restRaw : restRaw.slice(0, space)).toLowerCase();
			if (!isVisualizationKind(requested)) return undefined;
			kind = requested;
			titleText = space === -1 ? "" : restRaw.slice(space + 1).trim();
			if (kind === "chart") {
				const chartMatch = /^(bar|line)(?:\s+|$)(.*)$/i.exec(titleText);
				if (chartMatch) {
					options.chartType = chartMatch[1]!.toLowerCase() as ChartType;
					titleText = chartMatch[2] ?? "";
				}
			}
			break;
		}
		default:
			return undefined;
	}
	return {
		kind,
		title: cleanTitle(titleText),
		options,
	};
}

/** Fence languages rendered inline by the Markdown transformer. */
export function isInlineVisualizationFence(fence: MarkdownFence): boolean {
	if (!["viz", "chart", "progress", "d2", "latex", "table"].includes(fence.lang)) return false;
	return parseFenceInfo(fence.info) !== undefined;
}

function isMarkdownTableSeparator(line: string): boolean {
	const text = line.trim();
	if (!text.includes("-") || !text.includes("|")) return false;
	const cells = text
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split("|")
		.map((cell) => cell.trim());
	return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function isTableRow(line: string): boolean {
	return line.trim().length > 0 && line.includes("|");
}

function tableCandidate(source: string): VisualizationInput | undefined {
	const lines = source.split(/\r?\n/);
	if (lines.length < 3) return undefined;
	if (!isTableRow(lines[0]!) || !isMarkdownTableSeparator(lines[1]!)) return undefined;
	if (!lines.slice(2).some((line) => isTableRow(line))) return undefined;
	return { kind: "table", source };
}

function hasCsvShape(source: string): boolean {
	const lines = source.split(/\r?\n/).filter((line) => line.trim().length > 0);
	if (lines.length < 2) return false;
	const first = lines[0]!;
	const delimiter = first.includes(",") ? "," : first.includes("\t") ? "\t" : first.includes(";") ? ";" : undefined;
	if (!delimiter) return false;
	return first.split(delimiter).length >= 2;
}

/**
 * Find explicit visualization fences and GFM tables in Markdown.
 * Results are bounded by `maxCandidates`; `truncated` reports dropped candidates.
 */
export function detectVisualizations(
	markdown: string,
	maxCandidates: number = VISUALIZATION_LIMITS.maxArtifactsPerMessage,
): DetectResult {
	const candidates: DetectedVisualization[] = [];
	const seen = new Set<string>();
	const fences = scanFences(markdown, { includeUnclosed: true });
	let truncated = false;
	let skipped = 0;
	const add = (candidate: DetectedVisualization): void => {
		const key = `${candidate.kind}\0${candidate.source}`;
		if (seen.has(key)) return;
		seen.add(key);
		if (candidates.length >= maxCandidates) {
			truncated = true;
			return;
		}
		candidates.push(candidate);
	};

	for (const fence of fences) {
		if (!fence.body.trim()) continue;
		if (fence.lang === "csv") {
			if (!hasCsvShape(fence.body)) continue;
			if (Buffer.byteLength(fence.body, "utf8") > VISUALIZATION_LIMITS.maxSourceBytes) {
				skipped++;
				continue;
			}
			add({ kind: "table", source: fence.body, origin: "fence" });
			continue;
		}
		const meta = parseFenceInfo(fence.info);
		if (!meta) continue;
		if (Buffer.byteLength(fence.body, "utf8") > VISUALIZATION_LIMITS.maxSourceBytes) {
			skipped++;
			continue;
		}
		add({
			kind: meta.kind,
			source: fence.body,
			...(meta.title ? { title: meta.title } : {}),
			options: meta.options,
			origin: "fence",
		});
	}

	// GFM tables outside fenced blocks.
	const lines: Array<{ text: string; start: number; end: number }> = [];
	let offset = 0;
	while (offset < markdown.length) {
		const newline = markdown.indexOf("\n", offset);
		const end = newline === -1 ? markdown.length : newline + 1;
		const text = stripCarriageReturn(markdown.slice(offset, newline === -1 ? markdown.length : newline));
		lines.push({ text, start: offset, end });
		offset = end;
	}
	let fenceIndex = 0;
	const insideFence = (position: number): boolean => {
		while (fenceIndex < fences.length && fences[fenceIndex]!.end <= position) fenceIndex++;
		const fence = fences[fenceIndex];
		return fence !== undefined && fence.start <= position && position < fence.end;
	};
	let lineIndex = 0;
	while (lineIndex < lines.length) {
		const line = lines[lineIndex]!;
		if (insideFence(line.start) || !isTableRow(line.text)) {
			lineIndex++;
			continue;
		}
		const separator = lines[lineIndex + 1];
		if (!separator || insideFence(separator.start) || !isMarkdownTableSeparator(separator.text)) {
			lineIndex++;
			continue;
		}
		const tableLines = [line.text, separator.text];
		let next = lineIndex + 2;
		while (next < lines.length && !insideFence(lines[next]!.start) && isTableRow(lines[next]!.text)) {
			tableLines.push(lines[next]!.text);
			next++;
		}
		const source = tableLines.join("\n");
		if (Buffer.byteLength(source, "utf8") > VISUALIZATION_LIMITS.maxSourceBytes) {
			skipped++;
		} else {
			const candidate = tableCandidate(source);
			if (candidate) add({ ...candidate, origin: "table" });
		}
		lineIndex = next;
	}

	return { candidates, truncated, skipped };
}

/** Parse an inline info string's chart type, returning undefined when not specified. */
export function fenceChartType(meta: FenceMeta): ChartType | undefined {
	return meta.options.chartType && isChartType(meta.options.chartType) ? meta.options.chartType : undefined;
}
