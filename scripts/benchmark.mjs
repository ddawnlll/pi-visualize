/**
 * Microbenchmark for the rich visualization engine.
 * Run: npm run bench   (builds first, then writes docs/benchmarks.json and prints the table)
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { detectVisualizations } from "../dist/visualization/detect.js";
import { createVisualizationMarkdownTransformer } from "../dist/visualization/markdown-transform.js";
import { renderHtml } from "../dist/visualization/render-html.js";
import { renderNative } from "../dist/visualization/render-text.js";
import { sanitizeHtml } from "../dist/visualization/sanitize.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

const results = [];

function bench(name, input, iterations, fn) {
	for (let i = 0; i < Math.min(100, Math.max(5, iterations)); i++) fn();
	const samples = [];
	for (let i = 0; i < iterations; i++) {
		const start = performance.now();
		fn();
		samples.push(performance.now() - start);
	}
	const sorted = [...samples].sort((a, b) => a - b);
	const p50 = median(samples);
	const p95 = sorted[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))];
	results.push({ name, input, iterations, p50Ms: Number(p50.toFixed(3)), p95Ms: Number(p95.toFixed(3)) });
	console.log(`${name.padEnd(42)} p50 ${p50.toFixed(3).padStart(8)} ms   p95 ${p95.toFixed(3).padStart(8)} ms`);
}

const tableSource = [
	"Region,Product,Units,Revenue,Margin",
	...Array.from(
		{ length: 120 },
		(_, i) => `R${i % 12},P${i % 8},${100 + i},${(1000 + i * 37).toFixed(2)},${(0.1 + (i % 9) / 100).toFixed(2)}`,
	),
].join("\n");
const chartSource = JSON.stringify({
	labels: Array.from({ length: 120 }, (_, i) => `W${i + 1}`),
	series: [
		{ name: "Revenue", values: Array.from({ length: 120 }, (_, i) => Math.round(500 + Math.sin(i / 6) * 220 + i * 3)) },
		{ name: "Costs", values: Array.from({ length: 120 }, (_, i) => Math.round(300 + Math.cos(i / 7) * 90 + i * 2)) },
		{ name: "Profit", values: Array.from({ length: 120 }, (_, i) => Math.round(200 + Math.sin(i / 4) * 60 + i)) },
	],
});
const progressSource = Array.from({ length: 20 }, (_, i) => `Task ${i + 1}: ${(i * 5) % 101}%`).join("\n");
const mermaidSource = [
	"flowchart LR",
	...Array.from({ length: 12 }, (_, i) => `  N${i}[Step ${i + 1}] --> N${i + 1}[Step ${i + 2}]`),
	"  N0 --> N6",
].join("\n");
const d2Source = [
	"direction: right",
	...Array.from({ length: 16 }, (_, i) => `n${i}: Service ${i + 1}`),
	...Array.from({ length: 24 }, (_, i) => `n${i % 16} -> n${(i * 5 + 3) % 16}: call ${i + 1}`),
].join("\n");
const latexSource = String.raw`\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2} + \sum_{k=1}^{n} \frac{1}{k^2}`;
const htmlSource = `<div class="report">${Array.from({ length: 60 }, (_, i) => `<section><h2>Section ${i}</h2><p>Metric ${i}: <strong>${i * 7}</strong></p></section>`).join("")}<script>alert(1)</script></div>`;

const inputs = [
	["native table 120x5", { kind: "table", title: "Table", source: tableSource }],
	["html table 120x5", { kind: "table", title: "Table", source: tableSource }],
	["native bar chart 120x3", { kind: "chart", title: "Chart", source: chartSource }],
	["html line chart 120x3", { kind: "chart", title: "Chart", source: JSON.stringify({ ...JSON.parse(chartSource), type: "line" }) }],
	["native progress 20", { kind: "progress", title: "Progress", source: progressSource }],
	["native mermaid 13 nodes", { kind: "mermaid", title: "Flow", source: mermaidSource }],
	["native d2 16 nodes/24 edges", { kind: "d2", title: "D2", source: d2Source }],
	["html d2 16 nodes/24 edges", { kind: "d2", title: "D2", source: d2Source }],
	["native latex", { kind: "latex", title: "Math", source: latexSource }],
	["sanitize 4.6 KB html", { kind: "html", title: "HTML", source: htmlSource }],
];

console.log("Input sizes:");
for (const [, input] of inputs) {
	console.log(`  ${input.kind.padEnd(9)} ${Buffer.byteLength(input.source, "utf8").toLocaleString()} bytes`);
}
console.log();

for (const [name, input] of inputs) {
	if (name.startsWith("html ")) {
		bench(name, input.kind, 40, () => {
			renderHtml(input);
		});
	} else if (name.startsWith("sanitize ")) {
		bench(name, input.kind, 60, () => {
			sanitizeHtml(input.source);
		});
	} else {
		bench(name, input.kind, 80, () => {
			renderNative(input, { width: 100 });
		});
	}
}

const plain = "A long assistant paragraph.\n\n".repeat(2500);
const withChart = `${plain}\`\`\`chart bar Revenue\nMonth,Revenue\nJan,10\nFeb,20\nMar,15\n\`\`\`\n`;
bench("detect 55 KB markdown without visuals", "markdown", 200, () => {
	detectVisualizations(plain);
});
bench("detect 55 KB markdown with chart", "markdown", 200, () => {
	detectVisualizations(withChart);
});
bench("streaming 30 frames after one chart", "markdown", 10, () => {
	const transform = createVisualizationMarkdownTransformer();
	let text = withChart;
	for (let i = 0; i < 30; i++) {
		text += "Streaming sentence with words and punctuation. ".repeat(20);
		transform(text, { messageType: "assistant", isStreaming: true, availableWidth: 100 });
	}
});

const payload = {
	generatedBy: "scripts/benchmark.mjs",
	environment: {
		platform: process.platform,
		arch: process.arch,
		node: process.versions.node,
	},
	benchmarks: results,
};
await mkdir(join(root, "docs"), { recursive: true });
await writeFile(join(root, "docs", "benchmarks.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
console.log(`\nWrote docs/benchmarks.json (${results.length} benchmarks).`);
