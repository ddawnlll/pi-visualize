/**
 * Static docs site builder for GitHub Pages.
 * Converts README.md and docs/*.md with marked, copies generated comparison assets, writes
 * site/index.html and site/style.css, and validates that every local link/image target exists.
 *
 * Run: npm run site
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const docsDir = join(root, "docs");
const assetsDir = join(docsDir, "assets");
const siteDir = join(root, "site");

const REPO_URL = "https://github.com/ddawnlll/pi-visualize";
const PAGES_URL = "https://ddawnlll.github.io/pi-visualize/";

const DOC_PAGES = [
	{ slug: "usage", source: "USAGE.md", title: "Usage", blurb: "Install, tool reference, fence syntax, auto-detection, /viz commands, storage." },
	{ slug: "architecture", source: "ARCHITECTURE.md", title: "Architecture", blurb: "Engine vs extension split, artifact schema, native/HTML renderers, streaming." },
	{ slug: "security", source: "SECURITY.md", title: "Security & Limits", blurb: "Sanitizer allowlist, CSP, shell-free browser launch, hard resource caps." },
	{ slug: "comparison", source: "COMPARISON.md", title: "Before / After", blurb: "Feature comparison, generated screenshots, sample artifacts, benchmarks." },
	{ slug: "development", source: "DEVELOPMENT.md", title: "Development", blurb: "Tests, benchmarks, reproducible captures, site build, compatibility rules." },
	{ slug: "port-plan", source: "PORT_PLAN.md", title: "Public-API Port Plan", blurb: "How the Pi-Bolt implementation was mapped onto public Pi extension APIs." },
];

function escapeHtml(value) {
	return String(value)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function codeBlock(text, language = "") {
	return `<pre class="code"><code${language ? ` class="language-${escapeHtml(language)}"` : ""}>${escapeHtml(text.trim())}</code></pre>`;
}

function slugForDoc(file) {
	return file.replace(/\.md$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function rewriteMarkdownLinks(markdown, context) {
	const base = context === "readme" ? "readme" : "doc";
	return markdown.replace(/(!?\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g, (match, open, target, close) => {
		if (/^(?:https?:|mailto:|#|data:)/i.test(target)) return match;
		const hashIndex = target.indexOf("#");
		const pathPart = hashIndex === -1 ? target : target.slice(0, hashIndex);
		const hash = hashIndex === -1 ? "" : target.slice(hashIndex);
		let next = pathPart;
		if (base === "readme") {
			if (next.startsWith("docs/assets/")) next = `assets/${next.slice("docs/assets/".length)}`;
			else if (next.startsWith("docs/") && next.endsWith(".md")) next = `docs/${slugForDoc(next.slice("docs/".length))}.html`;
			else if (next.startsWith("docs/") && next.endsWith(".json")) next = `assets/${next.slice("docs/".length)}`;
		} else {
			if (next.startsWith("docs/assets/")) next = `../assets/${next.slice("docs/assets/".length)}`;
			else if (next.startsWith("assets/")) next = `../${next}`;
			else if (next === "benchmarks.json") next = "../assets/benchmarks.json";
			else if (next.startsWith("docs/") && next.endsWith(".json")) next = `../assets/${next.slice("docs/".length)}`;
			else if (next === "README.md") next = "../index.html";
			else if (next === "LICENSE") next = "../LICENSE";
			else if (next.startsWith("docs/") && next.endsWith(".md")) next = `${slugForDoc(next.slice("docs/".length))}.html`;
			else if (next.endsWith(".md")) next = `${slugForDoc(next)}.html`;
		}
		return `${open}${next}${hash}${close}`;
	});
}

const SITE_STYLE = `
:root {
  color-scheme: dark;
  --bg: #070b16;
  --bg-soft: #0c1324;
  --panel: #101a2f;
  --panel-2: #0b1326;
  --border: #1e2c4a;
  --text: #e6edf9;
  --muted: #93a4c0;
  --dim: #65758f;
  --accent: #60a5fa;
  --accent-2: #22d3ee;
  --green: #34d399;
  --shadow: 0 24px 70px rgba(0,0,0,.35);
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: radial-gradient(1100px 500px at 15% -10%, #13264d 0%, rgba(7,11,22,0) 55%), var(--bg);
  color: var(--text);
  font: 15px/1.65 "Segoe UI", ui-sans-serif, system-ui, -apple-system, sans-serif;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.wrap { max-width: 1120px; margin: 0 auto; padding: 0 22px; }
nav.top {
  position: sticky; top: 0; z-index: 10;
  background: rgba(7,11,22,.86); backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border);
}
nav.top .inner { display: flex; align-items: center; gap: 18px; min-height: 58px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 9px; font-weight: 700; letter-spacing: -.01em; color: var(--text); font-size: 16px; }
.brand .mark { display: inline-grid; place-items: center; width: 26px; height: 26px; border-radius: 7px; background: linear-gradient(135deg, #2563eb, #22d3ee); color: #06101f; font: 800 13px/1 "Cascadia Mono", Consolas, monospace; }
.nav-links { display: flex; gap: 15px; flex-wrap: wrap; margin-left: auto; font-size: 13.5px; }
.nav-links a { color: var(--muted); padding: 5px 0; }
.nav-links a:hover, .nav-links a.active { color: var(--text); text-decoration: none; border-bottom: 2px solid var(--accent); }
.hero { padding: 58px 0 28px; }
.eyebrow { display: inline-flex; align-items: center; gap: 8px; color: #bfdbfe; background: rgba(37,99,235,.16); border: 1px solid rgba(96,165,250,.32); border-radius: 999px; padding: 4px 11px; font-size: 12px; letter-spacing: .04em; text-transform: uppercase; }
h1 { font-size: clamp(32px, 5vw, 52px); line-height: 1.08; letter-spacing: -.03em; margin: 16px 0 14px; max-width: 880px; }
.lead { font-size: 18px; color: var(--muted); max-width: 780px; margin: 0 0 22px; }
.actions { display: flex; gap: 10px; flex-wrap: wrap; margin: 18px 0 22px; }
.button { display: inline-flex; align-items: center; gap: 8px; padding: 9px 16px; border-radius: 8px; font-weight: 600; font-size: 14px; border: 1px solid var(--border); color: var(--text); background: var(--panel); }
.button.primary { background: linear-gradient(135deg, #2563eb, #0891b2); border-color: transparent; color: white; }
.button:hover { text-decoration: none; border-color: var(--accent); }
.code { margin: 0; padding: 14px 16px; background: #081020; border: 1px solid var(--border); border-radius: 10px; overflow-x: auto; font: 13px/1.55 "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace; color: #dbeafe; white-space: pre; }
.hero-code { max-width: 760px; }
.hero-shot { margin-top: 28px; border: 1px solid var(--border); border-radius: 14px; overflow: hidden; background: var(--panel-2); box-shadow: var(--shadow); }
.hero-shot img { display: block; width: 100%; height: auto; }
section { padding: 42px 0 8px; }
.section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
h2 { font-size: 26px; letter-spacing: -.02em; margin: 0; }
h3 { font-size: 17px; margin: 0 0 8px; }
.sub { color: var(--muted); margin: 4px 0 0; }
.grid { display: grid; gap: 14px; }
.grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.card { background: linear-gradient(180deg, rgba(16,26,47,.95), rgba(11,19,38,.95)); border: 1px solid var(--border); border-radius: 12px; padding: 17px 18px; }
.card p { margin: 0; color: var(--muted); font-size: 14px; }
.card .tag { display: inline-block; font: 600 11px/1 "Cascadia Mono", Consolas, monospace; color: var(--accent-2); text-transform: uppercase; letter-spacing: .08em; margin-bottom: 8px; }
.gallery-item { margin: 0; background: var(--panel-2); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
.gallery-item img { display: block; width: 100%; height: auto; }
.gallery-item figcaption { padding: 9px 12px; color: var(--muted); font-size: 13px; border-top: 1px solid var(--border); display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.gallery-item figcaption a { font-size: 12.5px; }
.compare-table { width: 100%; border-collapse: collapse; background: var(--panel-2); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; font-size: 13.5px; }
.compare-table th, .compare-table td { text-align: left; vertical-align: top; padding: 10px 12px; border-bottom: 1px solid var(--border); }
.compare-table th { color: #cfe0ff; background: rgba(37,99,235,.12); font-weight: 650; }
.compare-table td:first-child { color: var(--text); font-weight: 600; width: 18%; }
.compare-table td { color: var(--muted); }
.table-scroll { overflow-x: auto; border-radius: 12px; }
.docs-grid .card { display: block; color: var(--text); }
.docs-grid .card:hover { border-color: var(--accent); text-decoration: none; }
.install-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.note { color: var(--dim); font-size: 12.5px; margin: 10px 0 0; }
footer { margin-top: 56px; padding: 24px 0 34px; border-top: 1px solid var(--border); color: var(--dim); font-size: 13px; }
footer .inner { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.doc-shell { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 34px; padding: 34px 0 20px; }
.doc-nav { position: sticky; top: 78px; align-self: start; display: flex; flex-direction: column; gap: 4px; }
.doc-nav a { padding: 7px 10px; border-radius: 7px; color: var(--muted); font-size: 13.5px; }
.doc-nav a:hover { background: var(--panel); color: var(--text); text-decoration: none; }
.doc-nav a.active { background: rgba(37,99,235,.16); color: #dbeafe; }
.doc-content { min-width: 0; }
.doc-content h1 { font-size: 34px; margin: 0 0 16px; }
.doc-content h2 { margin-top: 30px; padding-top: 4px; border-top: 1px solid var(--border); padding-top: 20px; }
.doc-content h3 { margin-top: 22px; }
.doc-content p, .doc-content li { color: #c3d0e4; }
.doc-content code { font: 12.5px/1.45 "Cascadia Mono", Consolas, monospace; background: rgba(96,165,250,.10); border: 1px solid rgba(96,165,250,.14); border-radius: 5px; padding: 1px 5px; color: #dbeafe; }
.doc-content pre.code code { background: none; border: 0; padding: 0; color: #dbeafe; }
.doc-content table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13.5px; display: block; overflow-x: auto; }
.doc-content th, .doc-content td { border: 1px solid var(--border); padding: 8px 10px; text-align: left; vertical-align: top; }
.doc-content th { background: rgba(37,99,235,.12); color: #dbeafe; }
.doc-content td { color: var(--muted); }
.doc-content img { max-width: 100%; height: auto; border: 1px solid var(--border); border-radius: 10px; margin: 10px 0; }
.doc-content blockquote { margin: 14px 0; padding: 8px 14px; border-left: 3px solid var(--accent); background: var(--panel-2); color: var(--muted); }
.doc-content hr { border: 0; border-top: 1px solid var(--border); margin: 22px 0; }
@media (max-width: 900px) {
  .grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .doc-shell { grid-template-columns: 1fr; }
  .doc-nav { position: static; flex-direction: row; flex-wrap: wrap; }
}
@media (max-width: 640px) {
  .grid-3, .grid-2, .install-grid { grid-template-columns: 1fr; }
  .nav-links { margin-left: 0; }
}
`.trim();

function layout({ title, description, isDoc, active, content }) {
	const href = (slug) => (isDoc ? `${slug}.html` : `docs/${slug}.html`);
	const home = isDoc ? "../index.html" : "index.html";
	const css = isDoc ? "../style.css" : "style.css";
	const navLink = (slug, label) =>
		`<a href="${href(slug)}"${active === slug ? ' class="active"' : ""}>${escapeHtml(label)}</a>`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="stylesheet" href="${css}">
</head>
<body>
<nav class="top"><div class="wrap inner">
  <a class="brand" href="${home}"><span class="mark">PV</span>pi-visualize</a>
  <div class="nav-links">
    <a href="${home}"${active === "home" ? ' class="active"' : ""}>Home</a>
    ${navLink("usage", "Usage")}
    ${navLink("architecture", "Architecture")}
    ${navLink("security", "Security")}
    ${navLink("comparison", "Before / After")}
    ${navLink("development", "Development")}
    <a href="${REPO_URL}" rel="noopener">GitHub</a>
  </div>
</div></nav>
${content}
<footer><div class="wrap inner"><span>pi-visualize · MIT License · built for Pi and Pi-Bolt</span><span><a href="${REPO_URL}">${REPO_URL.replace("https://", "")}</a> · <a href="${PAGES_URL}">GitHub Pages</a></span></div></footer>
</body>
</html>
`;
}

const FEATURE_ROWS = [
	["Tables", "GFM table source", "Aligned box table in terminal + responsive HTML table with original source"],
	["Charts", "JSON/CSV code block or prose", "Unicode bar/line chart + inline SVG chart with axes, grid, legend, and tooltips"],
	["Progress", "Plain percentages or checklists", "█/░ progress bars + accessible HTML progress bars"],
	["Mermaid", "Raw Mermaid fence", "Unicode diagram via lovely-mermaid; tool and auto-detection save HTML artifact"],
	["D2", "Raw D2 source", "Unicode diagram via D2→Mermaid bridge + inline SVG graph with cycle-aware layout"],
	["LaTeX", "Raw LaTeX", "Unicode display math + browser artifact"],
	["SVG / HTML", "Printed markup", "Sanitized inline SVG/HTML artifact with strict CSP and no scripts"],
	["Images", "Path text", "Saved binary copy, embedded HTML image, image content block for inline display"],
	["Streaming", "Raw fence until complete", "Progressive native rendering of fenced blocks while streaming"],
	["Automatic detection", "None", "GFM tables and visualization fences detected and saved at message end (TUI/RPC)"],
	["History", "None", "Manifest, original source, native text, HTML saved locally; previews in tool/entry history"],
	["Browser artifact", "None", "Self-contained HTML with CSP, no scripts, no external resources, /viz open"],
	["Safety", "No model-markup pipeline", "Allowlist sanitizer, CSP, shell-free browser launch, hard input and storage limits"],
];

function featureTable() {
	const rows = FEATURE_ROWS.map(
		([area, before, after]) => `<tr><td>${escapeHtml(area)}</td><td>${escapeHtml(before)}</td><td>${escapeHtml(after)}</td></tr>`,
	).join("\n");
	return `<div class="table-scroll"><table class="compare-table"><thead><tr><th>Capability</th><th>Before — plain Markdown</th><th>After — pi-visualize</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function benchmarkTable() {
	const data = JSON.parse(readFileSync(join(docsDir, "benchmarks.json"), "utf8"));
	const rows = data.benchmarks
		.map(
			(entry) =>
				`<tr><td>${escapeHtml(entry.name)}</td><td>${entry.p50Ms.toFixed(3)} ms</td><td>${entry.p95Ms.toFixed(3)} ms</td></tr>`,
		)
		.join("\n");
	return `<p class="sub">Recorded on ${escapeHtml(data.environment.platform)} ${escapeHtml(data.environment.arch)}, Node ${escapeHtml(data.environment.node)}. Regenerate with <code>npm run bench</code>; raw data in <a href="assets/benchmarks.json">docs/benchmarks.json</a>.</p>
<div class="table-scroll"><table class="compare-table"><thead><tr><th>Benchmark</th><th>p50</th><th>p95</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderLanding() {
	const content = `<div class="wrap">
<header class="hero">
  <span class="eyebrow">Pi extension · public APIs · Pi + Pi-Bolt</span>
  <h1>Rich visualizations for Pi, in the terminal and the browser.</h1>
  <p class="lead">Charts, tables, progress bars, Mermaid, D2, LaTeX, sanitized SVG/HTML, and images. Streaming Markdown fences render natively; every artifact keeps its original source beside a self-contained, script-free HTML page.</p>
  <div class="actions">
    <a class="button primary" href="#install">Install</a>
    <a class="button" href="docs/usage.html">Usage guide</a>
    <a class="button" href="docs/comparison.html">Before / after</a>
    <a class="button" href="${REPO_URL}" rel="noopener">View on GitHub</a>
  </div>
  ${codeBlock("pi install git:github.com/ddawnlll/pi-visualize", "bash")}
  <div class="hero-shot"><img src="assets/before-after.png" alt="Before and after: raw Markdown chart source vs native terminal bar chart"></div>
</header>

<section id="features">
  <div class="section-head"><div><h2>What it adds</h2><p class="sub">A dedicated <code>visualize</code> tool, streaming fences, automatic artifact detection, and safe browser rendering.</p></div></div>
  <div class="grid grid-3">
    <div class="card"><span class="tag">Terminal native</span><h3>Unicode TUI renderers</h3><p>Aligned box tables, block bar/line charts, progress bars, Mermaid, D2, and LaTeX using only Unicode text — Windows Terminal safe.</p></div>
    <div class="card"><span class="tag">Browser artifact</span><h3>Self-contained HTML / SVG</h3><p>Every call saves HTML with inline SVG charts and graphs, strict CSP, no scripts, and no external requests.</p></div>
    <div class="card"><span class="tag">Streaming</span><h3>Markdown fences update live</h3><p><code>chart</code>, <code>progress</code>, <code>d2</code>, <code>latex</code>, <code>table</code>, and <code>viz</code> fences render as tokens arrive.</p></div>
    <div class="card"><span class="tag">Automatic</span><h3>Detection + durable history</h3><p>GFM tables and visualization fences are saved at message end and appear as expandable <code>[viz]</code> entries tied to the session.</p></div>
    <div class="card"><span class="tag">Safety</span><h3>Sanitizer + limits</h3><p>Allowlist HTML/SVG sanitizer, CSS filtering, shell-free browser launch, and hard caps on source, rows, nodes, artifacts, and storage.</p></div>
    <div class="card"><span class="tag">Compatible</span><h3>Public Pi APIs only</h3><p>No Pi-Bolt internals or private theme helpers. Loaded through upstream Pi's public extension loader in tests; works in Pi and Pi-Bolt.</p></div>
  </div>
</section>

<section id="before-after">
  <div class="section-head"><div><h2>Before and after</h2><p class="sub">Raw Markdown/source on the left; actual native renderer output on the right. Generated by <code>npm run capture</code>.</p></div><a href="docs/comparison.html">All comparisons →</a></div>
  <div class="grid grid-2">
    <figure class="gallery-item"><img src="assets/before-after-quarterly-revenue.png" alt="Chart before and after"><figcaption><span>Chart — Quarterly Revenue</span><a href="docs/comparison.html">Details</a></figcaption></figure>
    <figure class="gallery-item"><img src="assets/before-after-top-regions.png" alt="Table before and after"><figcaption><span>Table — Top Regions</span><a href="docs/comparison.html">Details</a></figcaption></figure>
    <figure class="gallery-item"><img src="assets/before-after-release-status.png" alt="Progress before and after"><figcaption><span>Progress — Release Status</span><a href="docs/comparison.html">Details</a></figcaption></figure>
    <figure class="gallery-item"><img src="assets/before-after-request-flow.png" alt="D2 before and after"><figcaption><span>D2 — Request Flow</span><a href="docs/comparison.html">Details</a></figcaption></figure>
    <figure class="gallery-item"><img src="assets/before-after-formula.png" alt="LaTeX before and after"><figcaption><span>LaTeX — Quadratic Formula</span><a href="docs/comparison.html">Details</a></figcaption></figure>
  </div>
</section>

<section id="browser">
  <div class="section-head"><div><h2>Browser artifacts</h2><p class="sub">Real screenshots of generated HTML files. Open the artifacts below to inspect the script-free pages.</p></div></div>
  <div class="grid grid-2">
    <figure class="gallery-item"><img src="assets/browser-quarterly-revenue.png" alt="Chart HTML artifact"><figcaption><span>Chart artifact</span><a href="assets/artifacts/quarterly-revenue.html">Open HTML →</a></figcaption></figure>
    <figure class="gallery-item"><img src="assets/browser-request-flow.png" alt="D2 HTML artifact"><figcaption><span>D2 SVG artifact</span><a href="assets/artifacts/request-flow.html">Open HTML →</a></figcaption></figure>
    <figure class="gallery-item"><img src="assets/browser-top-regions.png" alt="Table HTML artifact"><figcaption><span>Table artifact</span><a href="assets/artifacts/top-regions.html">Open HTML →</a></figcaption></figure>
    <figure class="gallery-item"><img src="assets/browser-release-status.png" alt="Progress HTML artifact"><figcaption><span>Progress artifact</span><a href="assets/artifacts/release-status.html">Open HTML →</a></figcaption></figure>
    <figure class="gallery-item"><img src="assets/browser-formula.png" alt="LaTeX HTML artifact"><figcaption><span>LaTeX artifact</span><a href="assets/artifacts/formula.html">Open HTML →</a></figcaption></figure>
  </div>
</section>

<section id="compare">
  <div class="section-head"><div><h2>Feature comparison</h2><p class="sub">What changes when the extension is loaded.</p></div></div>
  ${featureTable()}
</section>

<section id="benchmarks">
  <div class="section-head"><div><h2>Benchmarks</h2><p class="sub">Single-machine microbenchmarks; absolute timings vary with hardware and load.</p></div><a href="docs/comparison.html">Methodology →</a></div>
  ${benchmarkTable()}
</section>

<section id="install">
  <div class="section-head"><div><h2>Install and quick start</h2><p class="sub">Standard Pi package; installs from Git without an npm release.</p></div></div>
  <div class="install-grid">
    <div class="card"><h3>Install in Pi or Pi-Bolt</h3>${codeBlock("pi install git:github.com/ddawnlll/pi-visualize\n# or with Pi-Bolt:\npi-bolt install git:github.com/ddawnlll/pi-visualize", "bash")}<p class="note">Try a local checkout with <code>pi -e ./path/to/pi-visualize</code>. Remove with <code>pi remove git:github.com/ddawnlll/pi-visualize</code>.</p></div>
    <div class="card"><h3>Ask for a visualization</h3>${codeBlock('Use the visualize tool to render a bar chart titled "Quarterly Revenue"\nwith Q1=120, Q2=150, Q3=135, Q4=180. Do not open the browser.\nThen include a Markdown summary table in your answer.', "text")}<p class="note">After the reply run <code>/viz list</code>, <code>/viz show latest</code>, or <code>/viz open latest</code>.</p></div>
  </div>
</section>

<section id="docs">
  <div class="section-head"><div><h2>Documentation</h2><p class="sub">Everything needed to install, use, audit, and extend the package.</p></div></div>
  <div class="grid grid-3 docs-grid">
    ${DOC_PAGES.map((page) => `<a class="card" href="docs/${page.slug}.html"><span class="tag">${escapeHtml(page.title)}</span><h3>${escapeHtml(page.title)}</h3><p>${escapeHtml(page.blurb)}</p></a>`).join("\n")}
  </div>
</section>
</div>`;
	return layout({
		title: "pi-visualize — rich terminal and browser visualizations for Pi",
		description:
			"Rich visualizations for Pi and Pi-Bolt: native Unicode charts, tables, progress bars, Mermaid, D2, LaTeX, sanitized SVG/HTML, and images with saved browser artifacts.",
		isDoc: false,
		active: "home",
		content,
	});
}

function buildSite() {
	rmSync(siteDir, { recursive: true, force: true });
	mkdirSync(join(siteDir, "docs"), { recursive: true });
	writeFileSync(join(siteDir, ".nojekyll"), "", "utf8");
	writeFileSync(join(siteDir, "style.css"), SITE_STYLE, "utf8");
	cpSync(assetsDir, join(siteDir, "assets"), { recursive: true });
	cpSync(join(docsDir, "benchmarks.json"), join(siteDir, "assets", "benchmarks.json"));
	cpSync(join(root, "LICENSE"), join(siteDir, "LICENSE"));

	const markedOptions = { gfm: true, breaks: false };
	writeFileSync(join(siteDir, "index.html"), renderLanding(), "utf8");

	const renderedDocs = [];
	for (const page of DOC_PAGES) {
		const sourcePath = join(docsDir, page.source);
		const source = readFileSync(sourcePath, "utf8");
		const html = marked.parse(rewriteMarkdownLinks(source, "doc"), markedOptions);
		const content = `<div class="wrap"><div class="doc-shell"><aside class="doc-nav">
<a href="../index.html">← Home</a>
${DOC_PAGES.map((entry) => `<a href="${entry.slug}.html"${entry.slug === page.slug ? ' class="active"' : ""}>${escapeHtml(entry.title)}</a>`).join("\n")}
<a href="${REPO_URL}" rel="noopener">GitHub repository</a>
</aside><article class="doc-content">${html}</article></div></div>`;
		writeFileSync(
			join(siteDir, "docs", `${page.slug}.html`),
			layout({
				title: `${page.title} — pi-visualize`,
				description: page.blurb,
				isDoc: true,
				active: page.slug,
				content,
			}),
			"utf8",
		);
		renderedDocs.push(`${page.slug}.html`);
	}
	// README is rendered to a standalone HTML page as well, using the README-friendly link rewriter.
	const readmeHtml = marked.parse(rewriteMarkdownLinks(readFileSync(join(root, "README.md"), "utf8"), "doc"), markedOptions);
	writeFileSync(
		join(siteDir, "docs", "readme.html"),
		layout({
			title: "README — pi-visualize",
			description: "Project overview and quick start for pi-visualize.",
			isDoc: true,
			active: "",
			content: `<div class="wrap"><div class="doc-shell"><aside class="doc-nav"><a href="../index.html">← Home</a>${DOC_PAGES.map((entry) => `<a href="${entry.slug}.html">${escapeHtml(entry.title)}</a>`).join("\n")}</aside><article class="doc-content">${readmeHtml}</article></div></div>`,
		}),
		"utf8",
	);
	validateSite();
	console.log(`Built GitHub Pages site in site/ (${renderedDocs.length + 2} HTML pages).`);
}

function walk(directory) {
	const files = [];
	for (const entry of readdirSync(directory)) {
		const full = join(directory, entry);
		if (statSync(full).isDirectory()) files.push(...walk(full));
		else files.push(full);
	}
	return files;
}

function validateSite() {
	const missing = [];
	let checked = 0;
	for (const file of walk(siteDir)) {
		if (!file.endsWith(".html")) continue;
		const html = readFileSync(file, "utf8");
		for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
			const target = match[1];
			if (/^(?:https?:|mailto:|#|data:|\/\/)/i.test(target)) continue;
			const clean = target.split("#")[0].split("?")[0];
			if (!clean) continue;
			checked++;
			const resolved = resolve(dirname(file), clean);
			if (!existsSync(resolved)) missing.push(`${relative(siteDir, file)} -> ${target}`);
		}
	}
	if (missing.length > 0) {
		throw new Error(`Site link validation failed:\n${missing.join("\n")}`);
	}
	console.log(`Validated ${checked} local links/images in site/.`);
}

buildSite();
