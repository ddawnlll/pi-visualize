/**
 * Browser renderer for visualization artifacts. Produces one self-contained HTML file per
 * artifact: no external requests, no scripts, strict CSP, and sanitized untrusted HTML/SVG.
 * Charts and D2 graphs are emitted as inline SVG; tables and progress bars use semantic HTML.
 */

import { renderLatex } from "@earendil-works/pi-tui";
import { type D2Graph, d2ToMermaid, parseD2 } from "./d2.ts";
import { renderMermaidArt } from "./mermaid.ts";
import { parseChartSource, parseProgressSource, parseTableSource } from "./parse.ts";
import { escapeHtml, sanitizeHtml, sanitizeSvg, svgDimensions } from "./sanitize.ts";
import { sanitizeTerminalText } from "./terminal-text.ts";
import {
	type ArtifactStats,
	type BrowserRenderResult,
	normalizeTitle,
	type ResolvedImage,
	VISUALIZATION_LIMITS,
	type VisualizationInput,
} from "./types.ts";

export interface BrowserRenderContext {
	image?: ResolvedImage;
}

export const ARTIFACT_CSP =
	"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'";

const PALETTE = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#0891b2", "#be185d", "#4d7c0f"];

const PAGE_STYLE = `
:root { color-scheme: light dark; --bg: #ffffff; --panel: #f8fafc; --text: #0f172a; --muted: #64748b; --border: #cbd5e1; --grid: #e2e8f0; }
@media (prefers-color-scheme: dark) { :root { --bg: #0f172a; --panel: #111827; --text: #e2e8f0; --muted: #94a3b8; --border: #334155; --grid: #1e293b; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1080px; margin: 0 auto; padding: 28px 24px 44px; }
header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px 14px; margin-bottom: 18px; padding-bottom: 12px; border-bottom: 1px solid var(--grid); }
header .kind { font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 2px 8px; }
h1 { font-size: 22px; margin: 0; font-weight: 650; }
.card { background: var(--panel); border: 1px solid var(--grid); border-radius: 12px; padding: 18px; overflow-x: auto; }
.table-wrap table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { padding: 7px 10px; border-bottom: 1px solid var(--grid); text-align: left; vertical-align: top; }
th { font-weight: 650; color: var(--text); border-bottom-color: var(--border); white-space: nowrap; }
tbody tr:hover { background: color-mix(in srgb, var(--panel) 80%, var(--border)); }
caption { text-align: left; font-weight: 650; padding-bottom: 8px; }
.svg-wrap { display: flex; justify-content: center; overflow-x: auto; }
.svg-wrap svg { max-width: 100%; height: auto; }
.legend { display: flex; flex-wrap: wrap; gap: 8px 16px; margin: 0 0 12px; color: var(--muted); font-size: 13px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.swatch { width: 11px; height: 11px; border-radius: 3px; display: inline-block; }
.diagram { margin: 0; overflow-x: auto; font: 14px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }
.math { font: 17px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; }
.progress-row { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(120px, 2fr) auto; gap: 12px; align-items: center; padding: 7px 0; }
.progress-track { height: 16px; border-radius: 999px; background: var(--grid); overflow: hidden; border: 1px solid var(--grid); }
.progress-fill { height: 100%; background: linear-gradient(90deg, #2563eb, #0891b2); border-radius: 999px; }
.progress-value { color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
img.artifact-image { max-width: 100%; height: auto; display: block; margin: 0 auto; border-radius: 8px; }
.source { margin-top: 18px; }
.source pre, pre.source { margin: 8px 0 0; padding: 12px; background: var(--panel); border: 1px solid var(--grid); border-radius: 8px; overflow-x: auto; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; word-break: break-word; }
.source summary { cursor: pointer; color: var(--muted); }
.warnings { margin: 0 0 16px; padding: 10px 12px; border-left: 3px solid #d97706; background: color-mix(in srgb, #d97706 10%, transparent); border-radius: 4px; color: var(--text); }
.warnings ul { margin: 4px 0 0; padding-left: 18px; }
.note { color: var(--muted); font-size: 13px; margin-top: 10px; }
footer { margin-top: 22px; color: var(--muted); font-size: 12px; }
.html-artifact { line-height: 1.5; }
.html-artifact table { border-collapse: collapse; }
.html-artifact th, .html-artifact td { border: 1px solid var(--border); padding: 5px 8px; }
pre { white-space: pre; }
`.trim();

function page(
	title: string,
	kind: string,
	body: string,
	warnings: string[],
	sourceDetails: string,
	statsLine: string,
): string {
	const warningsHtml =
		warnings.length > 0
			? `<aside class="warnings" role="note"><strong>Renderer notes</strong><ul>${warnings
					.map((warning) => `<li>${escapeHtml(warning)}</li>`)
					.join("")}</ul></aside>`
			: "";
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="pi-visualize">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
<header><span class="kind">${escapeHtml(kind)}</span><h1>${escapeHtml(title)}</h1></header>
${warningsHtml}
${body}
${sourceDetails}
<footer>Self-contained pi-visualize artifact. Scripts and external resources are disabled. ${escapeHtml(statsLine)}</footer>
</main>
</body>
</html>
`;
}

function sourceDetails(source: string, title = "Original source", maxChars = 131072): string {
	const clipped = source.length > maxChars ? `${source.slice(0, maxChars)}\n… source truncated` : source;
	return `<details class="source"><summary>${escapeHtml(title)}</summary><pre>${escapeHtml(clipped)}</pre></details>`;
}

function truncatedNote(truncated: boolean, label: string): string {
	return truncated ? `<p class="note">${escapeHtml(label)}</p>` : "";
}

function numberLabel(value: number): string {
	if (!Number.isFinite(value)) return "n/a";
	if (value === 0) return "0";
	const abs = Math.abs(value);
	if (abs >= 1_000_000 || abs < 0.001) return value.toExponential(1);
	return String(Number(value.toFixed(2)));
}

function renderTableHtml(
	input: VisualizationInput,
	title: string,
	stats: ArtifactStats,
): { body: string; warnings: string[]; truncated: boolean } {
	const parsed = parseTableSource(input.source);
	const warnings: string[] = [];
	if (parsed.truncated) {
		warnings.push(
			`Table truncated to ${VISUALIZATION_LIMITS.maxTableRows} rows and ${VISUALIZATION_LIMITS.maxTableColumns} columns.`,
		);
	}
	const header = parsed.headers.map((cell) => `<th scope="col">${escapeHtml(cell)}</th>`).join("");
	const bodyRows = parsed.rows
		.map((row) => `<tr>${parsed.headers.map((_, index) => `<td>${escapeHtml(row[index] ?? "")}</td>`).join("")}</tr>`)
		.join("\n");
	const body = `<div class="card table-wrap"><table><caption>${escapeHtml(title)}</caption><thead><tr>${header}</tr></thead><tbody>${bodyRows}</tbody></table>${truncatedNote(parsed.truncated, `Showing up to ${VISUALIZATION_LIMITS.maxTableRows} rows and ${VISUALIZATION_LIMITS.maxTableColumns} columns.`)}</div>`;
	stats.rows = parsed.rows.length;
	stats.columns = parsed.headers.length;
	return { body, warnings, truncated: parsed.truncated };
}

interface ChartTick {
	value: number;
	y: number;
	label: string;
}

function chartBounds(values: number[], includeZero: boolean): { min: number; max: number } {
	let min = Math.min(...values);
	let max = Math.max(...values);
	if (includeZero) {
		min = Math.min(min, 0);
		max = Math.max(max, 0);
	}
	if (min === max) {
		const delta = Math.abs(min) > 1 ? Math.abs(min) * 0.1 : 1;
		min -= delta;
		max += delta;
	} else {
		const padding = (max - min) * 0.08;
		if (!includeZero || min > 0) min -= min === 0 ? 0 : padding;
		if (!includeZero || max < 0) max += max === 0 ? 0 : padding;
	}
	return { min, max };
}

function chartSvg(
	parsed: ReturnType<typeof parseChartSource>,
	title: string,
	stats: ArtifactStats,
): { svg: string; warnings: string[] } {
	const warnings: string[] = [];
	if (parsed.truncated) {
		warnings.push(
			`Chart truncated to ${VISUALIZATION_LIMITS.maxChartPoints} points and ${VISUALIZATION_LIMITS.maxChartSeries} series.`,
		);
	}
	const width = 760;
	const height = 440;
	const margin = { left: 64, right: 24, top: 28, bottom: 64 };
	const plotW = width - margin.left - margin.right;
	const plotH = height - margin.top - margin.bottom;
	const allValues = parsed.series
		.flatMap((series) => series.values)
		.filter((value): value is number => value !== null);
	const bounds = chartBounds(allValues, parsed.chartType === "bar");
	const { min, max } = bounds;
	const yOf = (value: number): number => margin.top + ((max - value) / (max - min)) * plotH;
	const ticks: ChartTick[] = [];
	const tickCount = 4;
	for (let i = 0; i <= tickCount; i++) {
		const value = min + (max - min) * (i / tickCount);
		ticks.push({ value, y: yOf(value), label: numberLabel(value) });
	}
	const count = parsed.labels.length;
	const parts: string[] = [];
	parts.push(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}">`,
	);
	parts.push(`<title>${escapeHtml(title)}</title>`);
	// Grid and y-axis ticks.
	for (const tick of ticks) {
		parts.push(
			`<line x1="${margin.left}" y1="${tick.y.toFixed(1)}" x2="${width - margin.right}" y2="${tick.y.toFixed(1)}" stroke="var(--grid)" stroke-width="1"/>`,
		);
		parts.push(
			`<text x="${margin.left - 10}" y="${(tick.y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--muted)">${escapeHtml(tick.label)}</text>`,
		);
	}
	// Axis lines.
	parts.push(
		`<line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top + plotH}" stroke="var(--border)" stroke-width="1"/>`,
	);
	parts.push(
		`<line x1="${margin.left}" y1="${margin.top + plotH}" x2="${width - margin.right}" y2="${margin.top + plotH}" stroke="var(--border)" stroke-width="1"/>`,
	);
	const labelEvery = Math.max(1, Math.ceil(count / 14));
	if (parsed.chartType === "bar") {
		const zeroY = yOf(0);
		const groupWidth = plotW / Math.max(1, count);
		const seriesCount = parsed.series.length;
		const barWidth = Math.max(2, Math.min(42, (groupWidth * 0.78) / seriesCount));
		for (let pointIndex = 0; pointIndex < count; pointIndex++) {
			const center = margin.left + groupWidth * (pointIndex + 0.5);
			parsed.series.forEach((series, seriesIndex) => {
				const value = series.values[pointIndex];
				if (value === null || !Number.isFinite(value)) return;
				const x = center - (seriesCount * barWidth) / 2 + seriesIndex * barWidth;
				const y = Math.min(yOf(value), zeroY);
				const barHeight = Math.max(1, Math.abs(yOf(value) - zeroY));
				parts.push(
					`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="2" fill="${PALETTE[seriesIndex % PALETTE.length]}"><title>${escapeHtml(`${parsed.labels[pointIndex] ?? ""}: ${series.name} = ${numberLabel(value)}`)}</title></rect>`,
				);
			});
			if (pointIndex % labelEvery === 0) {
				const label = parsed.labels[pointIndex] ?? "";
				const clipped = label.length > 16 ? `${label.slice(0, 15)}…` : label;
				parts.push(
					`<text x="${center.toFixed(1)}" y="${margin.top + plotH + 20}" text-anchor="middle" font-size="11" fill="var(--muted)">${escapeHtml(clipped)}</text>`,
				);
			}
		}
		parts.push(
			`<line x1="${margin.left}" y1="${zeroY.toFixed(1)}" x2="${width - margin.right}" y2="${zeroY.toFixed(1)}" stroke="var(--muted)" stroke-width="1.2"/>`,
		);
	} else {
		const stepX = count <= 1 ? 0 : plotW / (count - 1);
		const xOf = (index: number): number => margin.left + (count <= 1 ? plotW / 2 : index * stepX);
		parsed.series.forEach((series, seriesIndex) => {
			const color = PALETTE[seriesIndex % PALETTE.length];
			let segment: Array<{ x: number; y: number; index: number; value: number }> = [];
			const flush = () => {
				if (segment.length >= 2) {
					parts.push(
						`<polyline fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="${segment
							.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
							.join(" ")}"/>`,
					);
				}
				segment = [];
			};
			series.values.forEach((value, index) => {
				if (value === null || !Number.isFinite(value)) {
					flush();
					return;
				}
				const point = { x: xOf(index), y: yOf(value), index, value };
				segment.push(point);
				parts.push(
					`<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.5" fill="${color}"><title>${escapeHtml(`${parsed.labels[index] ?? ""}: ${series.name} = ${numberLabel(value)}`)}</title></circle>`,
				);
			});
			flush();
		});
		for (let index = 0; index < count; index += labelEvery) {
			const label = parsed.labels[index] ?? "";
			const clipped = label.length > 16 ? `${label.slice(0, 15)}…` : label;
			parts.push(
				`<text x="${xOf(index).toFixed(1)}" y="${margin.top + plotH + 20}" text-anchor="middle" font-size="11" fill="var(--muted)">${escapeHtml(clipped)}</text>`,
			);
		}
	}
	parts.push("</svg>");
	stats.points = count;
	stats.series = parsed.series.length;
	return { svg: parts.join(""), warnings };
}

function renderChartHtml(
	input: VisualizationInput,
	title: string,
	stats: ArtifactStats,
): { body: string; warnings: string[]; truncated: boolean } {
	const forced = input.options?.chartType;
	const parsed = parseChartSource(input.source, forced);
	const rendered = chartSvg(parsed, title, stats);
	const legend =
		parsed.series.length > 1
			? `<div class="legend">${parsed.series
					.map(
						(series, index) =>
							`<span><i class="swatch" style="background:${PALETTE[index % PALETTE.length]}"></i>${escapeHtml(series.name)}</span>`,
					)
					.join("")}</div>`
			: "";
	const body = `<div class="card">${legend}<div class="svg-wrap">${rendered.svg}</div>${truncatedNote(parsed.truncated, "Chart data was truncated by the visualization limits.")}</div>`;
	return { body, warnings: rendered.warnings, truncated: parsed.truncated };
}

function renderProgressHtml(
	input: VisualizationInput,
	title: string,
	stats: ArtifactStats,
): { body: string; warnings: string[]; truncated: boolean } {
	const parsed = parseProgressSource(input.source, input.options?.max);
	const warnings: string[] = [];
	if (parsed.truncated) warnings.push(`Progress list truncated to ${VISUALIZATION_LIMITS.maxProgressItems} items.`);
	const rows = parsed.items
		.map((item) => {
			const percent = Math.max(0, Math.min(100, Math.round((item.value / item.max) * 100)));
			const valueLabel =
				item.max === 1 || item.max === 100
					? `${percent}%`
					: `${numberLabel(item.value)} / ${numberLabel(item.max)} (${percent}%)`;
			return `<div class="progress-row"><span>${escapeHtml(item.label)}</span><div class="progress-track" role="progressbar" aria-label="${escapeHtml(item.label)}" aria-valuemin="0" aria-valuemax="${item.max}" aria-valuenow="${item.value}"><div class="progress-fill" style="width:${percent}%"></div></div><span class="progress-value">${escapeHtml(valueLabel)}</span></div>`;
		})
		.join("\n");
	const body = `<div class="card"><div class="progress-list" aria-label="${escapeHtml(title)}">${rows}</div>${truncatedNote(parsed.truncated, "Progress list was truncated.")}</div>`;
	stats.items = parsed.items.length;
	return { body, warnings, truncated: parsed.truncated };
}

interface LayoutNode {
	id: string;
	label: string;
	layer: number;
	x: number;
	y: number;
	width: number;
	height: number;
}

function d2Layout(graph: D2Graph): {
	width: number;
	height: number;
	nodes: Map<string, LayoutNode>;
	nodeList: LayoutNode[];
} {
	const boxW = 156;
	const boxH = 42;
	const gapX = 58;
	const gapY = 30;
	const margin = 28;
	const indegree = new Map<string, number>();
	const adjacency = new Map<string, string[]>();
	for (const node of graph.nodes) {
		indegree.set(node.id, 0);
		adjacency.set(node.id, []);
	}
	// DFS ignores back edges so cycles still produce a readable layered layout.
	const outgoing = new Map<string, D2Graph["edges"]>();
	for (const node of graph.nodes) outgoing.set(node.id, []);
	for (const edge of graph.edges) {
		if (!outgoing.has(edge.from) || !outgoing.has(edge.to)) continue;
		outgoing.get(edge.from)!.push(edge);
	}
	const visitState = new Map<string, 0 | 1 | 2>();
	const dagEdges: D2Graph["edges"] = [];
	const visit = (id: string): void => {
		visitState.set(id, 1);
		for (const edge of outgoing.get(id) ?? []) {
			const state = visitState.get(edge.to) ?? 0;
			if (state === 1) continue;
			dagEdges.push(edge);
			if (state === 0) visit(edge.to);
		}
		visitState.set(id, 2);
	};
	for (const node of graph.nodes) if ((visitState.get(node.id) ?? 0) === 0) visit(node.id);
	for (const edge of dagEdges) {
		indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
		adjacency.get(edge.from)!.push(edge.to);
	}
	const queue = graph.nodes.filter((node) => (indegree.get(node.id) ?? 0) === 0).map((node) => node.id);
	const order: string[] = [];
	while (queue.length > 0) {
		const id = queue.shift()!;
		order.push(id);
		for (const next of adjacency.get(id) ?? []) {
			const remaining = (indegree.get(next) ?? 1) - 1;
			indegree.set(next, remaining);
			if (remaining === 0) queue.push(next);
		}
	}
	for (const node of graph.nodes) if (!order.includes(node.id)) order.push(node.id);
	const layers = new Map<string, number>();
	for (const id of order) layers.set(id, 0);
	for (const id of order) {
		for (const next of adjacency.get(id) ?? []) {
			const nextLayer = layers.get(next) ?? 0;
			const candidate = (layers.get(id) ?? 0) + 1;
			if (candidate > nextLayer) layers.set(next, candidate);
		}
	}
	const byLayer = new Map<number, string[]>();
	for (const node of graph.nodes) {
		const layer = layers.get(node.id) ?? 0;
		const entries = byLayer.get(layer) ?? [];
		entries.push(node.id);
		byLayer.set(layer, entries);
	}
	const direction = graph.direction;
	const horizontal = direction === "right" || direction === "left";
	const layerNumbers = [...byLayer.keys()].sort((a, b) => a - b);
	const maxPerLayer = Math.max(1, ...layerNumbers.map((layer) => byLayer.get(layer)!.length));
	const maxLayer = layerNumbers.length;
	const labelById = new Map(graph.nodes.map((node) => [node.id, node.label]));
	const nodes = new Map<string, LayoutNode>();
	const nodeList: LayoutNode[] = [];
	for (const layer of layerNumbers) {
		const entries = byLayer.get(layer) ?? [];
		const layerIndex =
			direction === "left" || direction === "up"
				? maxLayer - 1 - layerNumbers.indexOf(layer)
				: layerNumbers.indexOf(layer);
		entries.forEach((id, index) => {
			let x: number;
			let y: number;
			if (horizontal) {
				x = margin + layerIndex * (boxW + gapX);
				const layerOffset = ((maxPerLayer - entries.length) * (boxH + gapY)) / 2;
				y = margin + index * (boxH + gapY) + layerOffset;
			} else {
				y = margin + layerIndex * (boxH + gapY);
				const layerOffset = ((maxPerLayer - entries.length) * (boxW + gapX)) / 2;
				x = margin + index * (boxW + gapX) + layerOffset;
			}
			const node: LayoutNode = { id, label: labelById.get(id) ?? id, layer, x, y, width: boxW, height: boxH };
			nodes.set(id, node);
			nodeList.push(node);
		});
	}
	const width = horizontal
		? margin * 2 + maxLayer * boxW + Math.max(0, maxLayer - 1) * gapX
		: margin * 2 + maxPerLayer * boxW + Math.max(0, maxPerLayer - 1) * gapX;
	const height = horizontal
		? margin * 2 + maxPerLayer * boxH + Math.max(0, maxPerLayer - 1) * gapY
		: margin * 2 + maxLayer * boxH + Math.max(0, maxLayer - 1) * gapY;
	return { width, height, nodes, nodeList };
}

function d2Svg(graph: D2Graph, title: string): { svg: string; width: number; height: number } {
	const layout = d2Layout(graph);
	const horizontal = graph.direction === "right" || graph.direction === "left";
	const reverse = graph.direction === "left" || graph.direction === "up";
	const parts: string[] = [];
	parts.push(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label="${escapeHtml(title)}">`,
	);
	parts.push(`<title>${escapeHtml(title)}</title>`);
	parts.push(
		`<defs><marker id="viz-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="var(--accent, #2563eb)"/></marker></defs>`,
	);
	const edgeSvg: string[] = [];
	for (const edge of graph.edges) {
		const from = layout.nodes.get(edge.from);
		const to = layout.nodes.get(edge.to);
		if (!from || !to) continue;
		let startX: number;
		let startY: number;
		let endX: number;
		let endY: number;
		const normalDirection = horizontal
			? reverse
				? from.x >= to.x
				: from.x <= to.x
			: reverse
				? from.y >= to.y
				: from.y <= to.y;
		let control1X: number;
		let control1Y: number;
		let control2X: number;
		let control2Y: number;
		let labelX: number;
		let labelY: number;
		if (!normalDirection && horizontal) {
			// Back edges arc below the boxes instead of crossing them or leaving the viewBox.
			startX = from.x + from.width / 2;
			startY = from.y + from.height;
			endX = to.x + to.width / 2;
			endY = to.y + to.height;
			const arcY = layout.height - 10;
			control1X = startX;
			control1Y = arcY;
			control2X = endX;
			control2Y = arcY;
			labelX = (startX + endX) / 2;
			labelY = (Math.max(startY, endY) + arcY) / 2 + 2;
		} else if (!normalDirection) {
			// Vertical back edges arc along the right side.
			startX = from.x + from.width;
			startY = from.y + from.height / 2;
			endX = to.x + to.width;
			endY = to.y + to.height / 2;
			const arcX = layout.width - 10;
			control1X = arcX;
			control1Y = startY;
			control2X = arcX;
			control2Y = endY;
			labelX = (Math.max(startX, endX) + arcX) / 2;
			labelY = (startY + endY) / 2 + 4;
		} else {
			if (horizontal) {
				startX = reverse ? from.x : from.x + from.width;
				startY = from.y + from.height / 2;
				endX = reverse ? to.x + to.width : to.x;
				endY = to.y + to.height / 2;
			} else {
				startX = from.x + from.width / 2;
				startY = reverse ? from.y : from.y + from.height;
				endX = to.x + to.width / 2;
				endY = reverse ? to.y + to.height : to.y;
			}
			const bend = Math.max(24, Math.abs(horizontal ? endX - startX : endY - startY) * 0.4);
			control1X = horizontal ? startX + (reverse ? -bend : bend) : startX;
			control1Y = horizontal ? startY : startY + (reverse ? -bend : bend);
			control2X = horizontal ? endX - (reverse ? -bend : bend) : endX;
			control2Y = horizontal ? endY : endY - (reverse ? -bend : bend);
			labelX = (startX + endX) / 2;
			labelY = (startY + endY) / 2 - 4;
		}
		const markerEnd = edge.arrow === "none" ? "" : ` marker-end="url(#viz-arrow)"`;
		const markerStart = edge.arrow === "both" ? ` marker-start="url(#viz-arrow)"` : "";
		edgeSvg.push(
			`<path d="M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${control1X.toFixed(1)} ${control1Y.toFixed(1)}, ${control2X.toFixed(1)} ${control2Y.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}" fill="none" stroke="var(--accent, #2563eb)" stroke-width="1.8"${markerEnd}${markerStart}/>`,
		);
		if (edge.label) {
			edgeSvg.push(
				`<text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-size="11" fill="var(--muted)" stroke="var(--panel)" stroke-width="4" paint-order="stroke">${escapeHtml(edge.label.length > 24 ? `${edge.label.slice(0, 23)}…` : edge.label)}</text>`,
			);
		}
	}
	parts.push(...edgeSvg);
	for (const node of layout.nodeList) {
		const label = node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label;
		parts.push(
			`<g><title>${escapeHtml(node.label)}</title><rect x="${node.x.toFixed(1)}" y="${node.y.toFixed(1)}" width="${node.width}" height="${node.height}" rx="8" fill="var(--panel)" stroke="var(--accent, #2563eb)" stroke-width="1.6"/><text x="${(node.x + node.width / 2).toFixed(1)}" y="${(node.y + node.height / 2 + 4).toFixed(1)}" text-anchor="middle" font-size="12" fill="var(--text)">${escapeHtml(label)}</text></g>`,
		);
	}
	parts.push("</svg>");
	return { svg: parts.join(""), width: layout.width, height: layout.height };
}

function renderDiagramHtml(
	input: VisualizationInput,
	title: string,
	stats: ArtifactStats,
): { body: string; warnings: string[]; truncated: boolean } {
	const warnings: string[] = [];
	if (input.kind === "mermaid") {
		try {
			const art = renderMermaidArt(input.source);
			warnings.push(...art.warnings);
			stats.width = art.width;
			stats.height = art.height;
			return {
				body: `<div class="card"><pre class="diagram" aria-label="${escapeHtml(title)}">${escapeHtml(art.text)}</pre></div>`,
				warnings,
				truncated: false,
			};
		} catch (error) {
			warnings.push(error instanceof Error ? error.message : String(error));
			return {
				body: `<div class="card"><pre class="diagram">${escapeHtml(input.source)}</pre></div>`,
				warnings,
				truncated: false,
			};
		}
	}
	try {
		const graph = parseD2(input.source);
		warnings.push(...graph.warnings);
		stats.nodes = graph.nodes.length;
		stats.edges = graph.edges.length;
		const rendered = d2Svg(graph, title);
		stats.width = rendered.width;
		stats.height = rendered.height;
		// Keep the native terminal rendering available in the artifact too.
		let terminal = "";
		try {
			terminal = renderMermaidArt(d2ToMermaid(graph)).text;
		} catch {
			terminal = "";
		}
		const nativeDetails = terminal
			? `<details class="source"><summary>Terminal diagram</summary><pre class="diagram">${escapeHtml(terminal)}</pre></details>`
			: "";
		return {
			body: `<div class="card"><div class="svg-wrap">${rendered.svg}</div>${truncatedNote(graph.warnings.length > 0, "D2 graph was truncated or simplified by the limits.")}</div>${nativeDetails}`,
			warnings,
			truncated: graph.warnings.length > 0,
		};
	} catch (error) {
		warnings.push(error instanceof Error ? error.message : String(error));
		return {
			body: `<div class="card"><pre class="diagram">${escapeHtml(input.source)}</pre></div>`,
			warnings,
			truncated: false,
		};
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

function renderLatexHtml(input: VisualizationInput): { body: string; warnings: string[]; truncated: boolean } {
	const expression = stripLatexDelimiters(input.source);
	const rendered = expression ? renderLatex(expression, { display: true }) : undefined;
	const warnings = rendered ? [] : ["LaTeX contains unsupported syntax; showing the original source."];
	const text = rendered ?? input.source;
	return {
		body: `<div class="card"><pre class="math">${escapeHtml(sanitizeTerminalText(text))}</pre></div>`,
		warnings,
		truncated: false,
	};
}

function renderImageHtml(
	input: VisualizationInput,
	title: string,
	image: ResolvedImage | undefined,
): { body: string; warnings: string[]; truncated: boolean } {
	if (!image) {
		return {
			body: `<div class="card"><pre class="source">${escapeHtml(input.source)}</pre></div>`,
			warnings: ["Image data was not resolved."],
			truncated: false,
		};
	}
	const alt = input.options?.imageAlt ?? title;
	const dataUrl = `data:${image.mimeType};base64,${image.data}`;
	const dimensions = image.widthPx && image.heightPx ? `${image.widthPx} × ${image.heightPx}px · ` : "";
	return {
		body: `<div class="card"><figure style="margin:0"><img class="artifact-image" src="${dataUrl}" alt="${escapeHtml(alt)}"><figcaption class="note">${escapeHtml(`${dimensions}${image.mimeType}`)}</figcaption></figure></div>`,
		warnings: [],
		truncated: false,
	};
}

function renderRawSvgHtml(input: VisualizationInput): { body: string; warnings: string[]; truncated: boolean } {
	const warnings: string[] = [];
	try {
		const sanitized = sanitizeSvg(input.source);
		warnings.push(...sanitized.warnings);
		const dimensions = svgDimensions(sanitized.svg);
		if (dimensions) {
			// Keep oversized raster dimensions bounded in the browser.
			const bounded = sanitized.svg.replace(/<svg\b([^>]*)>/i, (tag) => {
				if (/\swidth\s*=/.test(tag) && /\sheight\s*=/.test(tag)) return tag;
				return tag.replace(/<svg\b/i, `<svg width="${dimensions.width}" height="${dimensions.height}"`);
			});
			return {
				body: `<div class="card"><div class="svg-wrap">${bounded}</div></div>`,
				warnings,
				truncated: false,
			};
		}
		return {
			body: `<div class="card"><div class="svg-wrap">${sanitized.svg}</div></div>`,
			warnings,
			truncated: false,
		};
	} catch (error) {
		warnings.push(error instanceof Error ? error.message : String(error));
		return {
			body: `<div class="card"><pre class="source">${escapeHtml(input.source)}</pre></div>`,
			warnings,
			truncated: false,
		};
	}
}

function renderRawHtml(input: VisualizationInput): { body: string; warnings: string[]; truncated: boolean } {
	const sanitized = sanitizeHtml(input.source);
	return {
		body: `<div class="card html-artifact">${sanitized.html}</div>`,
		warnings: sanitized.warnings,
		truncated: false,
	};
}

/** Render the safe self-contained browser artifact for a visualization input. */
export function renderHtml(input: VisualizationInput, context: BrowserRenderContext = {}): BrowserRenderResult {
	const title = normalizeTitle(input.title, input.kind);
	const stats: ArtifactStats = { bytes: Buffer.byteLength(input.source, "utf8") };
	let rendered: { body: string; warnings: string[]; truncated: boolean };
	switch (input.kind) {
		case "table":
			rendered = renderTableHtml(input, title, stats);
			break;
		case "chart":
			rendered = renderChartHtml(input, title, stats);
			break;
		case "progress":
			rendered = renderProgressHtml(input, title, stats);
			break;
		case "mermaid":
		case "d2":
			rendered = renderDiagramHtml(input, title, stats);
			break;
		case "latex":
			rendered = renderLatexHtml(input);
			break;
		case "svg":
			rendered = renderRawSvgHtml(input);
			break;
		case "html":
			rendered = renderRawHtml(input);
			break;
		case "image":
			rendered = renderImageHtml(input, title, context.image);
			if (context.image) {
				stats.bytes = Buffer.byteLength(context.image.data, "base64");
				stats.width = context.image.widthPx;
				stats.height = context.image.heightPx;
			}
			break;
	}
	const sourceTitle = input.kind === "image" ? "Image source" : "Original source";
	const sourceBlock =
		input.kind === "image" && input.source.length > 4000
			? sourceDetails(`${input.source.slice(0, 80)}…`, sourceTitle, 200)
			: sourceDetails(input.source, sourceTitle);
	const statsParts = [`kind=${input.kind}`];
	if (stats.rows !== undefined) statsParts.push(`rows=${stats.rows}`);
	if (stats.columns !== undefined) statsParts.push(`columns=${stats.columns}`);
	if (stats.points !== undefined) statsParts.push(`points=${stats.points}`);
	if (stats.items !== undefined) statsParts.push(`items=${stats.items}`);
	if (stats.nodes !== undefined) statsParts.push(`nodes=${stats.nodes}`);
	const html = page(title, input.kind, rendered.body, rendered.warnings, sourceBlock, statsParts.join(" · "));
	if (Buffer.byteLength(html, "utf8") > VISUALIZATION_LIMITS.maxHtmlBytes) {
		throw new Error(`Rendered HTML exceeds the ${VISUALIZATION_LIMITS.maxHtmlBytes}-byte limit.`);
	}
	return { html, warnings: rendered.warnings, stats };
}
