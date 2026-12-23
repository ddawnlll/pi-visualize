/**
 * Reproducible before/after capture generator.
 * Renders real outputs from the compiled visualization engine, writes the generated HTML
 * artifacts to docs/assets/artifacts/, and screenshots comparison sheets and browser artifacts
 * with a locally installed Chrome/Edge (headless).
 *
 * Run: npm run capture
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderHtml } from "../dist/visualization/render-html.js";
import { renderNative } from "../dist/visualization/render-text.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const assetsDir = join(root, "docs", "assets");
const artifactsDir = join(assetsDir, "artifacts");
const previewDir = join(root, ".site-preview");

mkdirSync(artifactsDir, { recursive: true });
mkdirSync(previewDir, { recursive: true });

const escapeHtml = (value) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function findBrowser() {
	if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
	const candidates =
		process.platform === "win32"
			? [
					"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
					"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
					"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
					"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
				]
			: process.platform === "darwin"
				? [
						"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
						"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
					]
				: ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
	return candidates.find((candidate) => existsSync(candidate));
}

const browser = findBrowser();
if (!browser) {
	throw new Error("No Chrome/Edge found for captures. Set CHROME_PATH to a headless-capable Chromium binary.");
}

const profileDir = mkdtempSync(join(tmpdir(), "pi-viz-chrome-"));

function screenshot(htmlPath, pngPath, width, height) {
	const result = spawnSync(
		browser,
		[
			"--headless=new",
			"--disable-gpu",
			"--hide-scrollbars",
			"--no-first-run",
			"--no-default-browser-check",
			"--force-device-scale-factor=1",
			`--user-data-dir=${profileDir}`,
			`--screenshot=${pngPath}`,
			`--window-size=${width},${height}`,
			pathToFileURL(htmlPath).href,
		],
		{ encoding: "utf8", timeout: 60000 },
	);
	if (result.status !== 0 || !existsSync(pngPath)) {
		throw new Error(`Browser screenshot failed for ${htmlPath}: ${result.stderr || result.stdout || result.error}`);
	}
}

const demos = {
	chart: {
		title: "Quarterly Revenue",
		file: "quarterly-revenue",
		before: `\`\`\`chart bar Quarterly Revenue
Quarter,Revenue
Q1,120
Q2,150
Q3,135
Q4,180
\`\`\``,
		input: {
			kind: "chart",
			title: "Quarterly Revenue",
			source: '{"labels":["Q1","Q2","Q3","Q4"],"values":[120,150,135,180]}',
		},
		width: 62,
	},
	table: {
		title: "Top Regions",
		file: "top-regions",
		before: "| Region | Units |\n|---|---:|\n| North | 42 |\n| South | 31 |\n| East | 27 |\n| West | 19 |",
		input: {
			kind: "table",
			title: "Top Regions",
			source: "| Region | Units |\n|---|---:|\n| North | 42 |\n| South | 31 |\n| East | 27 |\n| West | 19 |",
		},
		width: 62,
	},
	progress: {
		title: "Release Status",
		file: "release-status",
		before: "Build: 75%\nTests: 3/10\nDocs: 100%\nRelease: 0%",
		input: {
			kind: "progress",
			title: "Release Status",
			source: "Build: 75%\nTests: 3/10\nDocs: 100%\nRelease: 0%",
		},
		width: 62,
	},
	diagram: {
		title: "Request Flow",
		file: "request-flow",
		before: "```d2\ndirection: right\nclient: Client -> api: API\napi -> db: Database\napi -> client: response\ndb -> api: rows\n```",
		input: {
			kind: "d2",
			title: "Request Flow",
			source:
				"direction: right\nclient: Client -> api: API\napi -> db: Database\napi -> client: response\ndb -> api: rows",
		},
		width: 78,
	},
	latex: {
		title: "Quadratic Formula",
		file: "formula",
		before: "```latex\n\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n```",
		input: {
			kind: "latex",
			title: "Quadratic Formula",
			source: String.raw`\frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`,
		},
		width: 62,
	},
};

const sheetStyle = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #080d1a; color: #e5edf8; font-family: "Segoe UI", system-ui, sans-serif; }
.sheet { padding: 26px 28px 30px; }
.top { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; margin-bottom: 18px; }
h1 { margin: 0; font-size: 24px; letter-spacing: -.01em; }
.badge { color: #93c5fd; font-size: 13px; border: 1px solid #1e40af; background: #0b1733; border-radius: 999px; padding: 4px 10px; }
.compare { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.panel { background: #0d1426; border: 1px solid #1e293b; border-radius: 12px; overflow: hidden; box-shadow: 0 18px 50px rgba(0,0,0,.25); }
.panel-head { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid #1e293b; font-size: 12px; letter-spacing: .08em; text-transform: uppercase; color: #94a3b8; }
.dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
.before .dot { background: #64748b; }
.after .dot { background: #22c55e; }
.panel-body { padding: 16px 18px; }
pre { margin: 0; font-family: "Cascadia Mono", "Consolas", "DejaVu Sans Mono", monospace; font-size: 13px; line-height: 1.5; }
.before pre { color: #94a3b8; white-space: pre-wrap; word-break: break-word; }
.after pre { color: #e2e8f0; white-space: pre; overflow: hidden; }
.foot { margin-top: 14px; color: #64748b; font-size: 12px; }
`;

function comparisonHtml(title, before, after, note) {
	return `<!doctype html><html><head><meta charset="utf-8"><style>${sheetStyle}</style></head><body>
<div class="sheet">
  <div class="top"><h1>${escapeHtml(title)}</h1><span class="badge">pi-visualize</span></div>
  <div class="compare">
    <div class="panel before"><div class="panel-head"><span class="dot"></span>Before — raw Markdown / source</div><div class="panel-body"><pre>${escapeHtml(before)}</pre></div></div>
    <div class="panel after"><div class="panel-head"><span class="dot"></span>After — native terminal rendering</div><div class="panel-body"><pre>${escapeHtml(after)}</pre></div></div>
  </div>
  <div class="foot">${escapeHtml(note)}</div>
</div></body></html>`;
}

const captureMeta = [];

for (const [key, demo] of Object.entries(demos)) {
	const native = renderNative(demo.input, { width: demo.width });
	if (!native.fits) throw new Error(`Demo ${key} did not fit its capture width.`);
	const after = native.text;
	const compareFile = join(previewDir, `compare-${demo.file}.html`);
	writeFileSync(compareFile, comparisonHtml(demo.title, demo.before, after, "Generated from the actual native renderer output; the before pane is the raw Markdown/source a plain chat shows."), "utf8");
	const lines = Math.max(demo.before.split("\n").length, after.split("\n").length);
	const height = Math.min(720, Math.max(320, 200 + lines * 20));
	const pngName = `before-after-${demo.file}.png`;
	screenshot(compareFile, join(assetsDir, pngName), 1440, height);
	captureMeta.push({ kind: key, title: demo.title, nativeImage: `assets/${pngName}` });
}

// Hero comparison (chart) with a slightly larger sheet and tagline.
{
	const demo = demos.chart;
	const native = renderNative(demo.input, { width: demo.width });
	const heroHtml = comparisonHtml(
		"Rich visualizations for Pi — before vs after",
		demo.before,
		native.text,
		"Native Unicode TUI + saved self-contained HTML artifact + streaming Markdown fences + automatic detection.",
	);
	const heroFile = join(previewDir, "hero.html");
	writeFileSync(heroFile, heroHtml, "utf8");
	screenshot(heroFile, join(assetsDir, "before-after.png"), 1440, 360);
}

// Generated HTML artifacts and real browser screenshots.
const browserShots = [
	["chart", demos.chart, "quarterly-revenue", 1200, 720],
	["table", demos.table, "top-regions", 1200, 560],
	["progress", demos.progress, "release-status", 1200, 520],
	["diagram", demos.diagram, "request-flow", 1200, 560],
	["latex", demos.latex, "formula", 1200, 500],
];
for (const [, demo, file, width, height] of browserShots) {
	const rendered = renderHtml(demo.input);
	const artifactPath = join(artifactsDir, `${file}.html`);
	writeFileSync(artifactPath, rendered.html, "utf8");
	screenshot(artifactPath, join(assetsDir, `browser-${file}.png`), width, height);
}

// Keep a machine-readable manifest of the generated comparison assets for the site builder.
const manifestPath = join(assetsDir, "captures.json");
writeFileSync(
	manifestPath,
	`${JSON.stringify({ generatedBy: "scripts/capture.mjs", captures: captureMeta }, null, 2)}\n`,
	"utf8",
);

rmSync(profileDir, { recursive: true, force: true });
rmSync(previewDir, { recursive: true, force: true });
console.log(`Generated ${captureMeta.length} terminal comparisons, a hero image, and ${browserShots.length} browser screenshots in docs/assets/.`);
console.log(`Sample artifact HTML: ${join(artifactsDir, "quarterly-revenue.html")}`);
