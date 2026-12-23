/**
 * Native terminal renderers for every visualization kind. The output uses only Unicode box,
 * block, and line-drawing characters plus plain ASCII labels, so it works in Windows Terminal,
 * conhost, SSH sessions, and other terminals without graphics protocol support.
 */

import { renderLatex, visibleWidth } from "@earendil-works/pi-tui";
import { d2ToMermaid, parseD2 } from "./d2.ts";
import { renderMermaidArt } from "./mermaid.ts";
import { sanitizeTerminalText, truncatePlainToWidth } from "./terminal-text.ts";
import { parseChartSource, parseProgressSource, parseTableSource } from "./parse.ts";
import {
	type ArtifactStats,
	type NativeRenderResult,
	type ResolvedImage,
	VISUALIZATION_LIMITS,
	type VisualizationInput,
} from "./types.ts";

export interface NativeRenderContext {
	width?: number;
	image?: ResolvedImage;
}

const DEFAULT_WIDTH = 100;
const MAX_WIDTH = 160;
const MAX_NATIVE_CHART_ROWS = 40;

function clampWidth(width: number | undefined): number {
	const value = width === undefined || !Number.isFinite(width) ? DEFAULT_WIDTH : Math.floor(width);
	return Math.max(16, Math.min(MAX_WIDTH, value));
}

function cleanLine(value: string): string {
	return sanitizeTerminalText(value.replace(/\r?\n/g, " ").replace(/\t/g, "  "));
}

function fitLine(line: string, width: number): string {
	return truncatePlainToWidth(line, width, "…");
}

function padToWidth(text: string, width: number, align: "left" | "right" = "left"): string {
	const clipped = truncatePlainToWidth(text, width, "…");
	const padding = Math.max(0, width - visibleWidth(clipped));
	return align === "right" ? `${" ".repeat(padding)}${clipped}` : `${clipped}${" ".repeat(padding)}`;
}

function formatNumber(value: number): string {
	if (!Number.isFinite(value)) return "n/a";
	if (value === 0) return "0";
	const abs = Math.abs(value);
	if (abs >= 1_000_000_000 || abs < 0.001) return value.toExponential(2);
	const rounded = Number(value.toFixed(2));
	return String(rounded);
}

function isNumericColumn(rows: string[][], column: number): boolean {
	let seen = 0;
	let numeric = 0;
	for (const row of rows) {
		const value = row[column]?.trim() ?? "";
		if (!value || value === "-" || value === "—" || value.toLowerCase() === "n/a") continue;
		seen++;
		if (/^[-+]?[\d,]+(?:\.\d+)?%?$/.test(value)) numeric++;
	}
	return seen > 0 && numeric > 0 && numeric >= Math.ceil(seen * 0.8);
}

function renderTable(source: string, width: number, stats: ArtifactStats): NativeRenderResult {
	const parsed = parseTableSource(source);
	const warnings: string[] = [];
	if (parsed.truncated) {
		warnings.push(
			`Table truncated to ${VISUALIZATION_LIMITS.maxTableRows} rows and ${VISUALIZATION_LIMITS.maxTableColumns} columns.`,
		);
	}
	const tableWidth = Math.max(12, width);
	const headers = parsed.headers.map((header) => cleanLine(header));
	const rows = parsed.rows.map((row) => row.map((cell) => cleanLine(cell)));
	stats.rows = parsed.rows.length;
	stats.columns = parsed.headers.length;

	let columnCount = headers.length;
	if (columnCount === 0) throw new Error("Table has no columns.");
	let widths = Array.from({ length: columnCount }, (_, column) => {
		let max = visibleWidth(headers[column] ?? "");
		for (const row of rows) max = Math.max(max, visibleWidth(row[column] ?? ""));
		return Math.max(3, Math.min(28, max));
	});
	const tableWidthFor = (count: number): number => 1 + widths.slice(0, count).reduce((sum, size) => sum + size + 3, 0);
	while (columnCount > 1 && tableWidthFor(columnCount) > tableWidth) {
		// Drop trailing columns first so narrow terminals keep the leading identifiers.
		columnCount--;
	}
	widths = widths.slice(0, columnCount);
	while (tableWidthFor(columnCount) > tableWidth) {
		let widest = -1;
		for (let i = 0; i < widths.length; i++) {
			if (widths[i]! > 3 && (widest === -1 || widths[i]! > widths[widest]!)) widest = i;
		}
		if (widest === -1) break;
		widths[widest]!--;
	}
	if (columnCount < headers.length) {
		warnings.push(`${headers.length - columnCount} columns hidden by the terminal width.`);
	}
	const hiddenColumns = headers.length - columnCount;
	const fitCell = (text: string, column: number): string => fitLine(text, widths[column]!);
	const numeric = Array.from({ length: columnCount }, (_, column) => isNumericColumn(rows, column));
	const top = `┌${widths.map((size) => "─".repeat(size + 2)).join("┬")}┐`;
	const separator = `├${widths.map((size) => "─".repeat(size + 2)).join("┼")}┤`;
	const bottom = `└${widths.map((size) => "─".repeat(size + 2)).join("┴")}┘`;
	const lines: string[] = [top];
	lines.push(
		`│${widths
			.map((size, column) => ` ${padToWidth(fitCell(headers[column] ?? "", column), size, "left")} `)
			.join("│")}│`,
	);
	lines.push(separator);
	// Cap displayed rows so a 200-row table cannot make the collapsed tool row huge; the full data
	// remains in render.html and render.txt.
	const displayRowLimit = 40;
	const displayedRows = rows.slice(0, displayRowLimit);
	for (const row of displayedRows) {
		lines.push(
			`│${widths
				.map((size, column) => {
					const cell = fitCell(row[column] ?? "", column);
					// Truncation may add an ellipsis after slicing; measure after truncating.
					return ` ${padToWidth(cell, size, numeric[column] ? "right" : "left")} `;
				})
				.join("│")}│`,
		);
	}
	lines.push(bottom);
	if (rows.length > displayedRows.length) {
		lines.push(`… ${rows.length - displayedRows.length} more rows (see HTML or text artifact)`);
		warnings.push(`Terminal preview shows the first ${displayedRows.length} of ${rows.length} rows.`);
	}
	if (hiddenColumns > 0) {
		lines.push(`… ${hiddenColumns} more columns hidden by width`);
	}
	// Avoid trailing spaces before the right border padding when using numeric alignment.
	return {
		text: lines.map((line) => (visibleWidth(line) > width ? fitLine(line, width) : line)).join("\n"),
		warnings,
		stats,
		fits: true,
	};
}

const BAR_CHARS = ["█", "▓", "▒", "░", "■", "□", "▣", "▤"];

function renderBarChart(
	parsed: ReturnType<typeof parseChartSource>,
	width: number,
	stats: ArtifactStats,
	warnings: string[],
): string[] {
	const labels = parsed.labels.slice(0, MAX_NATIVE_CHART_ROWS);
	if (parsed.labels.length > labels.length) {
		warnings.push(`Terminal preview shows the first ${labels.length} of ${parsed.labels.length} points.`);
	}
	const series = parsed.series;
	const values = series.flatMap((entry) => entry.values.slice(0, labels.length));
	let maxAbs = Math.max(0, ...values.map((value) => (value === null ? 0 : Math.abs(value))));
	if (maxAbs === 0) maxAbs = 1;
	const labelWidth = Math.max(
		3,
		Math.min(20, Math.max(0, ...labels.map((label) => visibleWidth(cleanLine(label))))),
	);
	const valueWidth = Math.max(3, ...values.map((value) => (value === null ? 1 : formatNumber(value).length)));
	const chartWidth = Math.max(4, width - labelWidth - valueWidth - 7);
	const lines: string[] = [];
	if (series.length > 1) {
		lines.push(
			series.map((entry, index) => `${BAR_CHARS[index % BAR_CHARS.length]} ${cleanLine(entry.name)}`).join("  "),
		);
	}
	for (let rowIndex = 0; rowIndex < labels.length; rowIndex++) {
		const label = fitLine(cleanLine(labels[rowIndex] ?? ""), labelWidth);
		const labelCell = padToWidth(label, labelWidth);
		series.forEach((entry, seriesIndex) => {
			const value = entry.values[rowIndex] ?? null;
			const prefix = seriesIndex === 0 ? labelCell : " ".repeat(labelWidth);
			if (value === null || !Number.isFinite(value)) {
				lines.push(`${prefix}  ${"·".repeat(Math.min(6, chartWidth))} ${padToWidth("n/a", valueWidth, "right")}`);
				return;
			}
			const length = Math.max(value === 0 ? 0 : 1, Math.round((Math.abs(value) / maxAbs) * chartWidth));
			const bar = `${value < 0 ? "-" : " "}${BAR_CHARS[seriesIndex % BAR_CHARS.length]!.repeat(length)}`;
			lines.push(
				`${prefix}  ${padToWidth(bar, chartWidth + 1)} ${padToWidth(formatNumber(value), valueWidth, "right")}`,
			);
		});
	}
	stats.points = parsed.labels.length;
	stats.series = series.length;
	return lines;
}

function renderLineChart(parsed: ReturnType<typeof parseChartSource>, width: number, stats: ArtifactStats): string[] {
	const values = parsed.series.flatMap((entry) => entry.values).filter((value): value is number => value !== null);
	if (values.length === 0) throw new Error("Chart has no numeric values.");
	let min = Math.min(...values);
	let max = Math.max(...values);
	if (min === max) {
		min -= 1;
		max += 1;
	}
	const series = parsed.series;
	const markers = ["●", "◆", "■", "▲", "○", "◇", "□", "△"];
	const axisWidth = Math.max(formatNumber(min).length, formatNumber(max).length, formatNumber((min + max) / 2).length);
	const plotWidth = Math.max(8, Math.min(72, width - axisWidth - 4));
	const plotHeight = Math.max(4, Math.min(10, Math.floor((width - axisWidth - 4) / 3)));
	const grid: string[][] = Array.from({ length: plotHeight }, () => Array.from({ length: plotWidth }, () => " "));
	const place = (column: number, row: number, char: string): void => {
		if (column < 0 || column >= plotWidth || row < 0 || row >= plotHeight) return;
		grid[row]![column] = char;
	};
	series.forEach((entry, seriesIndex) => {
		const marker = markers[seriesIndex % markers.length]!;
		const points: Array<{ x: number; y: number }> = [];
		entry.values.forEach((value, index) => {
			if (value === null || !Number.isFinite(value)) return;
			const x =
				entry.values.length === 1
					? Math.floor((plotWidth - 1) / 2)
					: Math.round((index * (plotWidth - 1)) / (entry.values.length - 1));
			const y = Math.round(((max - value) / (max - min)) * (plotHeight - 1));
			points.push({ x, y });
		});
		for (let i = 1; i < points.length; i++) {
			const previous = points[i - 1]!;
			const current = points[i]!;
			const steps = Math.max(Math.abs(current.x - previous.x), Math.abs(current.y - previous.y));
			for (let step = 1; step < steps; step++) {
				const ratio = step / steps;
				place(
					Math.round(previous.x + (current.x - previous.x) * ratio),
					Math.round(previous.y + (current.y - previous.y) * ratio),
					"·",
				);
			}
		}
		for (const point of points) place(point.x, point.y, marker);
	});
	const lines: string[] = [];
	if (series.length > 1) {
		lines.push(
			series.map((entry, index) => `${markers[index % markers.length]} ${cleanLine(entry.name)}`).join("  "),
		);
	}
	for (let row = 0; row < plotHeight; row++) {
		let axisLabel = "";
		if (row === 0) axisLabel = formatNumber(max);
		else if (row === plotHeight - 1) axisLabel = formatNumber(min);
		else if (row === Math.floor((plotHeight - 1) / 2)) axisLabel = formatNumber((min + max) / 2);
		lines.push(
			`${padToWidth(axisLabel, axisWidth, "right")} ${row === plotHeight - 1 ? "└" : "┤"} ${grid[row]!.join("").trimEnd()}`,
		);
	}
	const xAxisWidth = Math.min(plotWidth, Math.max(1, width - axisWidth - 2));
	lines.push(`${" ".repeat(axisWidth)}  └${"─".repeat(xAxisWidth)}`);
	const firstLabel = fitLine(cleanLine(parsed.labels[0] ?? ""), Math.max(4, Math.floor(plotWidth / 2)));
	const lastLabel = fitLine(
		cleanLine(parsed.labels[parsed.labels.length - 1] ?? ""),
		Math.max(4, Math.floor(plotWidth / 2)),
	);
	const labelLine = `${" ".repeat(axisWidth + 3)}${firstLabel}`;
	const lastStart = axisWidth + 3 + Math.max(0, plotWidth - visibleWidth(lastLabel));
	const padded = padToWidth(labelLine, lastStart) + lastLabel;
	lines.push(fitLine(padded, width));
	stats.points = parsed.labels.length;
	stats.series = series.length;
	return lines;
}

function renderChart(
	source: string,
	chartType: string | undefined,
	width: number,
	stats: ArtifactStats,
): NativeRenderResult {
	const forced = chartType === "bar" || chartType === "line" ? chartType : undefined;
	const parsed = parseChartSource(source, forced);
	const warnings: string[] = [];
	if (parsed.truncated) {
		warnings.push(
			`Chart truncated to ${VISUALIZATION_LIMITS.maxChartPoints} points and ${VISUALIZATION_LIMITS.maxChartSeries} series.`,
		);
	}
	const lines =
		parsed.chartType === "line"
			? renderLineChart(parsed, width, stats)
			: renderBarChart(parsed, width, stats, warnings);
	return { text: lines.map((line) => fitLine(line, width)).join("\n"), warnings, stats, fits: true };
}

function renderProgress(
	source: string,
	defaultMax: number | undefined,
	width: number,
	stats: ArtifactStats,
): NativeRenderResult {
	const parsed = parseProgressSource(source, defaultMax);
	const warnings: string[] = [];
	if (parsed.truncated) warnings.push(`Progress list truncated to ${VISUALIZATION_LIMITS.maxProgressItems} items.`);
	const labelWidth = Math.max(
		3,
		Math.min(
			Math.floor(width * 0.4),
			Math.max(0, ...parsed.items.map((item) => visibleWidth(cleanLine(item.label)))),
		),
	);
	const valueText = (item: { value: number; max: number }): string => {
		const percent = Math.round((item.value / item.max) * 100);
		if (item.max === 1) return `${percent}%`;
		if (item.max === 100) return `${percent}%`;
		return `${formatNumber(item.value)}/${formatNumber(item.max)} ${percent}%`;
	};
	const valueWidth = Math.max(...parsed.items.map((item) => valueText(item).length));
	const barWidth = Math.max(
		4,
		Math.min(VISUALIZATION_LIMITS.maxProgressBarWidth, width - labelWidth - valueWidth - 4),
	);
	const lines: string[] = [];
	for (const item of parsed.items) {
		const label = padToWidth(fitLine(cleanLine(item.label), labelWidth), labelWidth);
		const ratio = item.max > 0 ? Math.max(0, Math.min(1, item.value / item.max)) : 0;
		const filled = Math.round(ratio * barWidth);
		const bar = `${"█".repeat(filled)}${"░".repeat(barWidth - filled)}`;
		const numeric = padToWidth(valueText(item), valueWidth, "right");
		lines.push(fitLine(`${label}  ${bar}  ${numeric}`, width));
	}
	stats.items = parsed.items.length;
	return { text: lines.join("\n"), warnings, stats, fits: true };
}

function renderDiagram(
	kind: "mermaid" | "d2",
	source: string,
	width: number,
	stats: ArtifactStats,
): NativeRenderResult {
	const warnings: string[] = [];
	let mermaidSource = source;
	if (kind === "d2") {
		const graph = parseD2(source);
		stats.nodes = graph.nodes.length;
		stats.edges = graph.edges.length;
		warnings.push(...graph.warnings);
		mermaidSource = d2ToMermaid(graph);
	}
	try {
		const art = renderMermaidArt(mermaidSource);
		stats.width = art.width;
		stats.height = art.height;
		warnings.push(...art.warnings);
		const fits = art.width <= width;
		if (!fits) {
			warnings.push(
				`${kind === "mermaid" ? "Mermaid" : "D2"} diagram needs ${art.width} columns, ${width} available. Open the HTML artifact for the full diagram.`,
			);
		}
		return { text: art.text, warnings, stats, fits };
	} catch (error) {
		if (kind === "d2") {
			const graph = parseD2(source);
			const fallback = graph.edges
				.map((edge) => {
					const arrow = edge.arrow === "none" ? "--" : edge.arrow === "both" ? "<->" : "->";
					return `${edge.from} ${arrow}${edge.label ? ` ${edge.label}` : ""} ${edge.to}`;
				})
				.join("\n");
			warnings.push(
				`D2 native preview fell back to an edge list: ${error instanceof Error ? error.message : String(error)}`,
			);
			return {
				text: fallback || graph.nodes.map((node) => node.label).join("\n"),
				warnings,
				stats,
				fits: true,
			};
		}
		throw error;
	}
}

function stripLatexDelimiters(source: string): string {
	let text = source.trim();
	while (
		(text.startsWith("$$") && text.endsWith("$$") && text.length >= 4) ||
		(text.startsWith("\\[") && text.endsWith("\\]")) ||
		(text.startsWith("\\(") && text.endsWith("\\)")) ||
		(text.startsWith("$") && text.endsWith("$") && text.length >= 2)
	) {
		if (text.startsWith("$$")) text = text.slice(2, -2).trim();
		else if (text.startsWith("\\[")) text = text.slice(2, -2).trim();
		else if (text.startsWith("\\(")) text = text.slice(2, -2).trim();
		else text = text.slice(1, -1).trim();
	}
	return text;
}

function renderLatexNative(source: string, width: number, stats: ArtifactStats): NativeRenderResult {
	const expression = stripLatexDelimiters(source);
	if (!expression) throw new Error("LaTeX source is empty.");
	const rendered = renderLatex(expression, { display: true });
	const warnings: string[] = [];
	const text = rendered ?? source.trim();
	if (!rendered) warnings.push("LaTeX contains unsupported syntax; showing the original source.");
	const lineWidth = Math.max(0, ...text.split("\n").map((line) => visibleWidth(cleanLine(line))));
	const fits = lineWidth <= width;
	if (!fits) warnings.push(`LaTeX formula needs ${lineWidth} columns, ${width} available.`);
	return {
		text: text
			.split("\n")
			.map((line) => cleanLine(line).trimEnd())
			.join("\n"),
		warnings,
		stats,
		fits,
	};
}

function decodeEntities(text: string): string {
	return text
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'");
}

function textLinesFromMarkup(source: string): string[] {
	return decodeEntities(source.replace(/<[^>]*>/g, "\n"))
		.split(/\r?\n/)
		.map((line) => cleanLine(line).trim())
		.filter((line) => line.length > 0);
}

function renderMarkupFallback(
	kind: "svg" | "html",
	source: string,
	width: number,
	stats: ArtifactStats,
): NativeRenderResult {
	const warnings: string[] = [];
	let lines: string[];
	if (kind === "svg") {
		const labels = Array.from(source.matchAll(/<(?:text|title)\b[^>]*>([\s\S]*?)<\/(?:text|title)>/gi), (match) =>
			cleanLine(decodeEntities(match[1]!.replace(/<[^>]*>/g, " "))).trim(),
		).filter((line) => line.length > 0);
		lines = labels.length > 0 ? labels : [`[SVG graphic: ${stats.bytes} bytes; open the HTML artifact]`];
	} else {
		const withoutHidden = source
			.replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1>/gi, " ")
			.replace(/<!--[\s\S]*?-->/g, " ");
		const text = textLinesFromMarkup(withoutHidden);
		lines = text.length > 0 ? text : [`[HTML graphic: ${stats.bytes} bytes; open the HTML artifact]`];
	}
	if (lines.length > 12) {
		lines = [...lines.slice(0, 12), `… ${lines.length - 12} more lines`];
	}
	return {
		text: lines.map((line) => fitLine(line, width)).join("\n"),
		warnings,
		stats,
		fits: true,
	};
}

function renderImageFallback(image: ResolvedImage | undefined, stats: ArtifactStats): NativeRenderResult {
	if (!image) {
		return {
			text: "[Image artifact: open the HTML file or use the returned image attachment]",
			warnings: [],
			stats,
			fits: true,
		};
	}
	const dimensions = image.widthPx && image.heightPx ? `${image.widthPx}x${image.heightPx}` : "unknown size";
	const text = `[Image: ${image.mimeType}, ${dimensions}, ${stats.bytes} bytes]\n${image.source}`;
	return { text, warnings: [], stats, fits: true };
}

/**
 * Render a visualization for the terminal. Pure and synchronous for every kind; image metadata is
 * resolved by the async engine and passed in through `context.image`.
 */
export function renderNative(input: VisualizationInput, context: NativeRenderContext = {}): NativeRenderResult {
	const width = clampWidth(context.width);
	const stats: ArtifactStats = { bytes: Buffer.byteLength(input.source, "utf8") };
	let result: NativeRenderResult;
	switch (input.kind) {
		case "table":
			result = renderTable(input.source, width, stats);
			break;
		case "chart":
			result = renderChart(input.source, input.options?.chartType, width, stats);
			break;
		case "progress":
			result = renderProgress(input.source, input.options?.max, width, stats);
			break;
		case "mermaid":
		case "d2":
			result = renderDiagram(input.kind, input.source, width, stats);
			break;
		case "latex":
			result = renderLatexNative(input.source, width, stats);
			break;
		case "svg":
		case "html":
			result = renderMarkupFallback(input.kind, input.source, width, stats);
			break;
		case "image":
			result = renderImageFallback(context.image, stats);
			break;
	}
	if (result.text.length > VISUALIZATION_LIMITS.maxNativeTextChars) {
		result = {
			...result,
			text: `${result.text.slice(0, VISUALIZATION_LIMITS.maxNativeTextChars - 40).trimEnd()}\n… preview truncated`,
			warnings: [...result.warnings, "Native preview truncated by the size limit."],
		};
	}
	return result;
}

/** The line width a native renderer needs, for checking overflow without parsing twice. */
export function nativeTextWidth(text: string): number {
	return Math.max(0, ...text.split("\n").map((line) => visibleWidth(line)));
}
