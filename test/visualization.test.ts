import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectVisualizations } from "../src/visualization/detect.ts";
import {
	createArtifact,
	loadArtifactInputSync,
	prepareVisualization,
	resolveImageSource,
} from "../src/visualization/engine.ts";
import { createVisualizationMarkdownTransformer } from "../src/visualization/markdown-transform.ts";
import { parseChartSource, parseProgressSource, parseTableSource } from "../src/visualization/parse.ts";
import { ARTIFACT_CSP, renderHtml } from "../src/visualization/render-html.ts";
import { renderNative } from "../src/visualization/render-text.ts";
import { sanitizeHtml, sanitizeSvg, svgDimensions } from "../src/visualization/sanitize.ts";
import {
	artifactDirectory,
	artifactIdFor,
	browserLaunchCommand,
	latestArtifact,
	listArtifacts,
	loadArtifact,
	openArtifactInBrowser,
	resolveArtifactArgument,
	safeSessionId,
	saveArtifact,
} from "../src/visualization/store.ts";
import { normalizeTitle, VISUALIZATION_LIMITS, type VisualizationInput } from "../src/visualization/types.ts";

const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

let tempDir: string;

beforeEach(() => {
	tempDir = mkdtempSync(join(tmpdir(), "pi-viz-test-"));
});

afterEach(() => {
	if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
});

describe("table parser and native renderer", () => {
	it("parses Markdown, CSV with quoted fields, and JSON tables", () => {
		expect(parseTableSource("| **Name** | Value |\n|---|---:|\n| A | 10 |\n| B | 2 |")).toMatchObject({
			headers: ["Name", "Value"],
			rows: [
				["A", "10"],
				["B", "2"],
			],
			truncated: false,
		});
		expect(parseTableSource('Name,Note\n"Doe, John","a ""quote"""')).toMatchObject({
			headers: ["Name", "Note"],
			rows: [["Doe, John", 'a "quote"']],
		});
		expect(parseTableSource('{"rows":[{"name":"A","score":1}],"headers":["name","score"]}')).toMatchObject({
			headers: ["name", "score"],
			rows: [["A", "1"]],
		});
	});

	it("caps oversized tables", () => {
		const csv = [
			"Name,Value",
			...Array.from({ length: VISUALIZATION_LIMITS.maxTableRows + 5 }, (_, i) => `Row ${i},${i}`),
		].join("\n");
		const parsed = parseTableSource(csv);
		expect(parsed.rows).toHaveLength(VISUALIZATION_LIMITS.maxTableRows);
		expect(parsed.truncated).toBe(true);
	});

	it("renders a box table, truncates to width, and strips terminal escapes", () => {
		const result = renderNative(
			{ kind: "table", source: "| Name | Score |\n|---|---|\n| \x1b[31mAlice\x1b[0m | 12 |\n| Bob | 3 |" },
			{ width: 40 },
		);
		expect(result.text).toContain("┌");
		expect(result.text).toContain("│ Name");
		expect(result.text).not.toContain("\x1b");
		expect(result.text.split("\n").every((line) => stripVTControlCharacters(line).length <= 44)).toBe(true);
		const narrow = renderNative({ kind: "table", source: "A,B,C,D,E,F\n1,2,3,4,5,6" }, { width: 20 });
		expect(narrow.warnings.some((warning) => warning.includes("columns hidden"))).toBe(true);
		expect(narrow.text.split("\n").every((line) => stripVTControlCharacters(line).length <= 20)).toBe(true);
	});
});

describe("chart parser and native renderer", () => {
	it("parses JSON, CSV, and label/value lines", () => {
		expect(parseChartSource('{"labels":["A","B"],"values":[1,2]}')).toMatchObject({
			chartType: "bar",
			labels: ["A", "B"],
			series: [{ name: "Value", values: [1, 2] }],
		});
		expect(parseChartSource("Month,Sales,Costs\nJan,10,5\nFeb,12,6", "line")).toMatchObject({
			chartType: "line",
			series: [
				{ name: "Sales", values: [10, 12] },
				{ name: "Costs", values: [5, 6] },
			],
		});
		expect(parseChartSource("Jan: 10\nFeb: 20")).toMatchObject({
			labels: ["Jan", "Feb"],
			series: [{ values: [10, 20] }],
		});
	});

	it("renders horizontal bars and a line grid", () => {
		const bar = renderNative({ kind: "chart", source: '{"labels":["A","B"],"values":[1,4]}' }, { width: 50 });
		expect(bar.text).toContain("A");
		expect(bar.text).toContain("█");
		expect(bar.text).toContain("4");
		const line = renderNative(
			{ kind: "chart", source: '{"type":"line","labels":["A","B","C"],"values":[1,5,2]}' },
			{ width: 50 },
		);
		expect(line.text).toContain("●");
		expect(line.text).toContain("└");
		expect(line.warnings).toEqual([]);
	});

	it("truncates too many points and series", () => {
		const values = Array.from({ length: VISUALIZATION_LIMITS.maxChartPoints + 5 }, (_, i) => i);
		const parsed = parseChartSource(JSON.stringify({ labels: values.map((i) => `P${i}`), values }));
		expect(parsed.labels).toHaveLength(VISUALIZATION_LIMITS.maxChartPoints);
		expect(parsed.truncated).toBe(true);
		const rendered = renderNative(
			{ kind: "chart", source: JSON.stringify({ labels: values.map((i) => `P${i}`), values }) },
			{ width: 80 },
		);
		expect(rendered.warnings.some((warning) => warning.includes("truncated"))).toBe(true);
		expect(rendered.warnings.some((warning) => warning.includes("first 40"))).toBe(true);
	});
});

describe("progress parser and native renderer", () => {
	it("parses percentages, fractions, JSON, and task checklists", () => {
		expect(parseProgressSource("Build: 75%\nTests: 3/10\n- [x] Docs\n- [ ] Release")).toMatchObject({
			items: [
				{ label: "Build", value: 75, max: 100 },
				{ label: "Tests", value: 3, max: 10 },
				{ label: "Docs", value: 1, max: 1 },
				{ label: "Release", value: 0, max: 1 },
			],
		});
		expect(parseProgressSource('{"items":[{"label":"Run","value":2,"max":4}]}')).toMatchObject({
			items: [{ label: "Run", value: 2, max: 4 }],
		});
		expect(parseProgressSource('{"items":[{"label":"Done","percent":40}]}')).toMatchObject({
			items: [{ label: "Done", value: 40, max: 100 }],
		});
	});

	it("renders bars and clamps values to the max", () => {
		const result = renderNative({ kind: "progress", source: "Build: 150%\nTests: 3/10\nRelease: 0%" }, { width: 60 });
		expect(result.text).toContain("█");
		expect(result.text).toContain("░");
		expect(result.text).toContain("100%");
		expect(result.text).toContain("3/10 30%");
		expect(result.text).toContain("Release");
		expect(result.text).not.toContain("\x1b");
	});
});

describe("diagram and math renderers", () => {
	it("renders Mermaid flowcharts to Unicode and reports overflow", () => {
		const result = renderNative({ kind: "mermaid", source: "flowchart LR\n A[Start] --> B[Done]" }, { width: 80 });
		expect(result.text).toContain("Start");
		expect(result.text).toContain("Done");
		expect(result.text).toContain("▶");
		expect(result.fits).toBe(true);
		const narrow = renderNative({ kind: "mermaid", source: "flowchart LR\n A[Start] --> B[Done]" }, { width: 10 });
		expect(narrow.fits).toBe(false);
		expect(narrow.warnings.some((warning) => warning.includes("columns"))).toBe(true);
	});

	it("parses D2 nodes, chained edges, labels, and direction into a native diagram", () => {
		const result = renderNative(
			{ kind: "d2", source: "direction: right\nclient: User -> api: API\napi -> db: query" },
			{ width: 100 },
		);
		expect(result.stats.nodes).toBe(3);
		expect(result.stats.edges).toBe(2);
		expect(result.text).toContain("User");
		expect(result.text).toContain("API");
		expect(result.text).toContain("query");
		expect(result.warnings).toEqual([]);
	});

	it("renders LaTeX and falls back for unsupported syntax with a warning", () => {
		const fraction = renderNative({ kind: "latex", source: String.raw`\frac{a}{b}` }, { width: 40 });
		expect(fraction.text).toContain("─");
		expect(fraction.text).toContain("a");
		expect(fraction.text).toContain("b");
		const unknown = renderNative({ kind: "latex", source: String.raw`\unknown{x}` }, { width: 40 });
		expect(unknown.warnings.some((warning) => warning.includes("unsupported"))).toBe(true);
	});

	it("extracts readable fallback text from SVG and HTML", () => {
		const svg = renderNative(
			{ kind: "svg", source: "<svg><title>Chart title</title><text>Hello</text></svg>" },
			{ width: 60 },
		);
		expect(svg.text).toContain("Chart title");
		expect(svg.text).toContain("Hello");
		const html = renderNative(
			{
				kind: "html",
				source: "<style>.x{color:red}</style><div><p>First</p><p>Second</p><script>bad()</script></div>",
			},
			{ width: 60 },
		);
		expect(html.text).toContain("First");
		expect(html.text).toContain("Second");
		expect(html.text).not.toContain("color:red");
		expect(html.text).not.toContain("bad()");
	});
});

describe("browser HTML renderer and sanitizer", () => {
	it("emits a self-contained CSP page without scripts for every kind", () => {
		const inputs: VisualizationInput[] = [
			{ kind: "table", title: "Numbers", source: "| A | B |\n|---|---|\n| 1 | 2 |" },
			{ kind: "chart", title: "Sales", source: '{"labels":["Q1","Q2"],"values":[3,8]}' },
			{ kind: "chart", title: "Line", source: '{"type":"line","labels":["A","B"],"values":[1,2]}' },
			{ kind: "progress", title: "Build", source: "Compile: 50%\nTest: 2/4" },
			{ kind: "mermaid", title: "Flow", source: "flowchart LR\n A[Start] --> B[Done]" },
			{ kind: "d2", title: "D2", source: "a -> b: go" },
			{ kind: "latex", title: "Math", source: String.raw`\frac{a}{b}` },
			{ kind: "svg", title: "Svg", source: '<svg width="10" height="10"><rect width="10" height="10"/></svg>' },
			{ kind: "html", title: "Html", source: "<p>Hello <strong>world</strong></p>" },
		];
		for (const input of inputs) {
			const rendered = renderHtml(input);
			expect(rendered.html).toContain("<!doctype html>");
			expect(rendered.html).toContain(`content="${ARTIFACT_CSP}"`);
			expect(rendered.html).toContain("script-src 'none'");
			expect(rendered.html).not.toContain("<script");
			expect(Buffer.byteLength(rendered.html, "utf8")).toBeLessThanOrEqual(VISUALIZATION_LIMITS.maxHtmlBytes);
		}
		const chart = renderHtml({ kind: "chart", source: '{"labels":["A"],"values":[2]}' });
		expect(chart.html).toContain("<svg");
		expect(chart.html).toContain("<rect");
		expect(chart.html).toContain("<title>A: Value = 2</title>");
		const d2 = renderHtml({ kind: "d2", source: "a -> b: go" });
		expect(d2.html).toContain("<svg");
		expect(d2.html).toContain(">go</text>");
		const cyclicD2 = renderHtml({
			kind: "d2",
			source:
				"direction: right\nclient: Client -> api: API\napi -> db: Database\napi -> client: response\ndb -> api: rows",
		});
		expect(cyclicD2.html).toContain("Client");
		const width = Number(/viewBox="0 0 ([\d.]+) /.exec(cyclicD2.html)?.[1]);
		expect(width).toBeGreaterThan(500);
		const progress = renderHtml({ kind: "progress", source: "Build: 75%" });
		expect(progress.html).toContain('role="progressbar"');
		expect(progress.html).toContain("width:75%");
	});

	it("sanitizes raw HTML and SVG, stripping scripts, event handlers, and script URLs", () => {
		const html = sanitizeHtml(
			'<script>alert(1)</script><p onclick="x" style="color: red; background: url(javascript:alert(1))"><strong>Hi</strong> <a href="javascript:alert(1)">link</a><a href="https://example.com" target="_blank">ok</a></p><img src="data:image/png;base64,AAAA" onerror="x">',
		);
		expect(html.html).not.toContain("<script");
		expect(html.html).not.toContain("onclick");
		expect(html.html).not.toContain("onerror");
		expect(html.html).not.toContain("javascript:");
		expect(html.html).not.toContain("url(");
		expect(html.html).toContain('href="https://example.com"');
		expect(html.html).toContain("<strong>");
		expect(html.html).toContain('<img src="data:image/png;base64,AAAA">');
		expect(html.warnings.length).toBeGreaterThan(0);

		const svg = sanitizeSvg(
			'<svg viewBox="0 0 100 50" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10" onmouseover="x"/><foreignObject><body>bad</body></foreignObject></svg>',
		);
		expect(svg.svg).toContain("<svg");
		expect(svg.svg).toContain("<rect");
		expect(svg.svg).not.toContain("<script");
		expect(svg.svg).not.toContain("onload");
		expect(svg.svg).not.toContain("onmouseover");
		expect(svg.svg).not.toContain("foreignObject");
		expect(svgDimensions(svg.svg)).toEqual({ width: 100, height: 50 });
		expect(() => sanitizeSvg("<div>no svg</div>")).toThrow("svg");
		const rendered = renderHtml({
			kind: "html",
			title: "Safe",
			source: '<p onclick="steal()">ok</p><script>alert(1)</script>',
		});
		expect(rendered.warnings.join(" ")).toContain("Removed <script>");
		expect(rendered.html).not.toContain("<script");
		expect(rendered.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
	});
});

describe("automatic detection", () => {
	it("detects visualization fences and GFM tables, ignoring tables inside other fences", () => {
		const markdown = [
			"Answer with a table:",
			"",
			"| Name | Value |",
			"|---|---|",
			"| A | 1 |",
			"| B | 2 |",
			"",
			"```mermaid",
			"flowchart LR",
			"  A --> B",
			"```",
			"",
			"```d2",
			"a -> b",
			"```",
			"",
			"```chart bar Revenue",
			"Month,Revenue",
			"Jan,10",
			"```",
			"",
			"```csv",
			"City,Population",
			"Oslo,700000",
			"```",
			"",
			"```md",
			"| Not | A table |",
			"|---|---|",
			"| x | 1 |",
			"```",
		].join("\n");
		const detected = detectVisualizations(markdown, 10);
		expect(detected.truncated).toBe(false);
		expect(detected.candidates.map((candidate) => candidate.kind)).toEqual([
			"mermaid",
			"d2",
			"chart",
			"table",
			"table",
		]);
		const chart = detected.candidates.find((candidate) => candidate.kind === "chart");
		expect(chart).toMatchObject({ title: "Revenue", options: { chartType: "bar" } });
		expect(chart?.source).toBe("Month,Revenue\nJan,10");
		expect(detected.candidates.filter((candidate) => candidate.origin === "table")).toHaveLength(1);
		expect(detected.candidates.filter((candidate) => candidate.kind === "table")).toHaveLength(2);
	});

	it("caps detection and skips oversized blocks", () => {
		const markdown = [
			"```progress",
			"A: 10%",
			"```",
			"",
			"```progress",
			"B: 20%",
			"```",
			"",
			"```d2",
			"x -> y",
			"```",
		].join("\n");
		const capped = detectVisualizations(markdown, 2);
		expect(capped.candidates).toHaveLength(2);
		expect(capped.truncated).toBe(true);
		const huge = ["```d2", `a -> b ${"x".repeat(VISUALIZATION_LIMITS.maxSourceBytes + 10)}`, "```"].join("\n");
		const skipped = detectVisualizations(huge, 2);
		expect(skipped.candidates).toHaveLength(0);
		expect(skipped.skipped).toBe(1);
	});
});

describe("streaming Markdown transformer", () => {
	const context = { messageType: "assistant", isStreaming: true, availableWidth: 80 };

	it("renders supported fences and updates progress as source streams", () => {
		const transform = createVisualizationMarkdownTransformer();
		const first = transform("Status:\n\n```progress\nBuild: 25%\n```\n", context);
		expect(first).toContain("Build");
		expect(first).toContain("25%");
		expect(first).not.toContain("```progress");
		const second = transform("Status:\n\n```progress\nBuild: 25%\nTests: 3/4\n```\n", context);
		expect(second).toContain("Tests");
		expect(second).toContain("3/4 75%");
		const partial = transform("```progress\nBuild: 25", context);
		expect(partial).toContain("Build");
		expect(partial).toContain("25%");
	});

	it("renders chart, table, d2, and latex fences", () => {
		const transform = createVisualizationMarkdownTransformer();
		expect(transform("```chart bar Revenue\nJan,10\nFeb,20\n```\n", context)).toContain("████");
		expect(transform("```d2\nclient -> server\n```\n", context)).toContain("client");
		expect(transform("```latex\n\\frac{a}{b}\n```\n", context)).toContain("─");
		expect(transform("```viz table Numbers\n| A | B |\n|---|---|\n| 1 | 2 |\n```\n", context)).toContain("Numbers");
	});

	it("finds visualization fences split across streaming chunks", () => {
		const document = "Intro\n\n```viz chart Revenue\nJan,10\nFeb,20\n```\nAfter";
		for (const step of [1, 2, 5, 13]) {
			const streaming = createVisualizationMarkdownTransformer();
			for (let length = 1; length <= document.length; length += step) {
				const chunk = document.slice(0, length);
				const reference = createVisualizationMarkdownTransformer()(chunk, context);
				expect(streaming(chunk, context), `${step}: ${length}`).toBe(reference);
			}
		}
	});

	it("leaves Mermaid and ordinary code fences to the built-in Markdown renderer", () => {
		const transform = createVisualizationMarkdownTransformer();
		const mermaid = "```mermaid\nflowchart LR\n A --> B\n```";
		const code = "```typescript\nconst x = 1;\n```";
		expect(transform(mermaid, context)).toBe(mermaid);
		expect(transform(code, context)).toBe(code);
		expect(transform("A paragraph without fences.", context)).toBe("A paragraph without fences.");
	});

	it("keeps partial blocks raw on overflow while streaming and warns when final", () => {
		const transform = createVisualizationMarkdownTransformer();
		const source = "```d2\na: Start -> b: Done\n```";
		const narrow = { ...context, availableWidth: 8 };
		expect(transform(source, narrow)).toBe(source);
		const final = transform(source, { ...narrow, isStreaming: false });
		expect(final).toContain("```d2");
		expect(final).toContain("Visualization not rendered");
	});
});

describe("artifact store, images, and browser launch", () => {
	const input: VisualizationInput = {
		kind: "table",
		title: "Numbers",
		source: "| A | B |\n|---|---|\n| 1 | 2 |",
	};

	it("stores manifest, source, text, and HTML side by side and lists/loads them", async () => {
		const now = () => new Date("2026-01-02T03:04:05.000Z");
		const created = await createArtifact({
			root: tempDir,
			sessionId: "session-1",
			cwd: tempDir,
			input,
			now,
		});
		const summary = created.summary;
		expect(summary.id).toMatch(/^table-[a-f0-9]{12}$/);
		expect(summary.id).toBe(artifactIdFor("table", "Numbers", input.source, {}));
		expect(summary.directory).toBe(artifactDirectory(tempDir, "session-1", summary.id));
		expect(readFileSync(summary.sourcePath, "utf8")).toBe(input.source);
		expect(readFileSync(summary.textPath, "utf8")).toContain("┌");
		expect(readFileSync(summary.htmlPath, "utf8")).toContain("<!doctype html>");
		const manifest = JSON.parse(readFileSync(summary.manifestPath, "utf8"));
		expect(manifest).toMatchObject({
			schemaVersion: 1,
			id: summary.id,
			kind: "table",
			title: "Numbers",
			sessionId: "session-1",
			source: input.source,
		});
		expect(manifest.files).toEqual({
			manifest: "manifest.json",
			source: "source.txt",
			html: "render.html",
			text: "render.txt",
		});

		const loaded = await loadArtifact(tempDir, "session-1", summary.id);
		expect(loaded?.summary.htmlPath).toBe(summary.htmlPath);
		const listed = await listArtifacts(tempDir, "session-1");
		expect(listed.map((entry) => entry.id)).toEqual([summary.id]);
		expect((await latestArtifact(tempDir, "session-1"))?.id).toBe(summary.id);
		expect((await resolveArtifactArgument(tempDir, "session-1", "latest"))?.id).toBe(summary.id);
		expect(await resolveArtifactArgument(tempDir, "session-1", "table-000000000000")).toBeUndefined();

		// Saving the exact same content is idempotent.
		const again = await createArtifact({ root: tempDir, sessionId: "session-1", cwd: tempDir, input, now });
		expect(again.summary.id).toBe(summary.id);
		expect(await listArtifacts(tempDir, "session-1")).toHaveLength(1);
		const stored = loadArtifactInputSync(summary.manifestPath);
		expect(stored?.id).toBe(summary.id);
		expect(stored?.input.source).toBe(input.source);
	});

	it("enforces per-session artifact count, byte limits, and path safety", async () => {
		await expect(
			createArtifact({ root: tempDir, sessionId: "s", cwd: tempDir, input, maxArtifacts: 0 }),
		).rejects.toThrow("Artifact limit reached");
		await expect(
			createArtifact({ root: tempDir, sessionId: "s", cwd: tempDir, input, maxTotalBytes: 10 }),
		).rejects.toThrow("storage limit reached");
		expect(() => artifactDirectory(tempDir, "s", "../escape")).toThrow("Invalid artifact id");
		expect(() => artifactDirectory(tempDir, "s", "table-zzz")).toThrow("Invalid artifact id");
		expect(safeSessionId("../../bad session")).not.toContain("..");
		expect(safeSessionId("../../bad session")).not.toContain("/");
	});

	it("resolves local images and data URLs, stores a binary copy, and embeds images in HTML", async () => {
		const imagePath = join(tempDir, "pixel.png");
		writeFileSync(imagePath, Buffer.from(TINY_PNG_BASE64, "base64"));
		const resolved = await resolveImageSource(imagePath, tempDir);
		expect(resolved).toMatchObject({ mimeType: "image/png", widthPx: 1, heightPx: 1 });
		const created = await createArtifact({
			root: tempDir,
			sessionId: "img-session",
			cwd: tempDir,
			input: { kind: "image", title: "Pixel", source: "pixel.png" },
		});
		expect(created.summary.imagePath).toBeDefined();
		expect(readFileSync(created.summary.imagePath!).equals(Buffer.from(TINY_PNG_BASE64, "base64"))).toBe(true);
		expect(created.summary.files.source).toBe("source.txt");
		expect(readFileSync(created.summary.sourcePath, "utf8")).toBe(imagePath);
		expect(readFileSync(created.summary.htmlPath, "utf8")).toContain("data:image/png;base64,");
		expect(created.prepared.native.text).toContain("1x1");
		expect(created.prepared.image?.data).toBe(TINY_PNG_BASE64);

		const dataUrl = await prepareVisualization(
			{ kind: "image", source: `data:image/png;base64,${TINY_PNG_BASE64}` },
			{ cwd: tempDir },
		);
		expect(dataUrl.image?.mimeType).toBe("image/png");
		expect(dataUrl.input.source).toContain("embedded image data URL");
		await expect(resolveImageSource(join(tempDir, "missing.png"), tempDir)).rejects.toThrow("not found");
		await expect(resolveImageSource("not-an-image", tempDir)).rejects.toThrow("not found");
		await expect(resolveImageSource("https://example.com/x.png", tempDir)).rejects.toThrow("local file path");
	});

	it("builds safe per-platform browser commands and opens only verified HTML with an injected launcher", async () => {
		expect(browserLaunchCommand("/tmp/x.html", "linux")).toEqual({ command: "xdg-open", args: ["/tmp/x.html"] });
		expect(browserLaunchCommand("/tmp/x.html", "darwin")).toEqual({ command: "open", args: ["/tmp/x.html"] });
		expect(browserLaunchCommand("C:\\Users\\me\\x.html", "win32")?.command).toContain("rundll32.exe");
		expect(browserLaunchCommand("relative.html", "linux")).toBeUndefined();
		expect(browserLaunchCommand("/tmp/x.txt", "linux")).toBeUndefined();

		const htmlPath = join(tempDir, "artifact.html");
		writeFileSync(htmlPath, "<!doctype html><title>x</title>");
		const seen: string[] = [];
		const launch = await openArtifactInBrowser(htmlPath, (command) => {
			seen.push(`${command.command} ${command.args.join(" ")}`);
		});
		expect(launch.args.at(-1)).toBe(htmlPath);
		expect(seen).toHaveLength(1);
		await expect(openArtifactInBrowser(join(tempDir, "missing.html"), () => {})).rejects.toThrow();
		const txtPath = join(tempDir, "artifact.txt");
		writeFileSync(txtPath, "nope");
		await expect(openArtifactInBrowser(txtPath, () => {})).rejects.toThrow(".html");
	});

	it("normalizes titles and validates parse failures", () => {
		expect(normalizeTitle("  A\x1b[31m title  ", "chart")).toBe("A [31m title");
		expect(normalizeTitle("", "chart")).toBe("Chart");
		expect(() => parseChartSource("{broken")).toThrow("Invalid JSON");
		expect(() => parseProgressSource("no progress here")).toThrow("Could not parse progress");
		expect(() => parseTableSource("")).toThrow();
	});

	it("saveArtifact rejects oversized rendered HTML", async () => {
		const prepared = await prepareVisualization(input, { cwd: tempDir });
		await expect(
			saveArtifact({
				root: tempDir,
				sessionId: "s",
				cwd: tempDir,
				input: prepared.input,
				native: prepared.native,
				browser: { ...prepared.browser, html: `x`.repeat(VISUALIZATION_LIMITS.maxStoredFileBytes + 1) },
			}),
		).rejects.toThrow("exceeds");
	});

	it("writes files with restrictive permissions on POSIX", async () => {
		if (process.platform === "win32") return;
		const created = await createArtifact({ root: tempDir, sessionId: "mode", cwd: tempDir, input });
		expect(statSync(created.summary.sourcePath).mode & 0o777).toBe(0o600);
		expect(statSync(created.summary.directory).mode & 0o777).toBe(0o700);
	});
});
