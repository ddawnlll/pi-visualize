import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	CustomEntry,
	EntryRenderer,
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionHandler,
	ExtensionToolContext,
	MarkdownTransformer,
	Theme,
	ToolDefinition,
	ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { createVisualizeExtension, type VisualizeExtensionOptions } from "../src/extension/index.ts";
import {
	renderVisualizeCall,
	renderVisualizeEntry,
	renderVisualizeResult,
	type ToolRendererContext,
} from "../src/extension/renderer.ts";
import {
	VISUALIZE_ENTRY_TYPE,
	VISUALIZE_TOOL_NAME,
	type VisualizationEntryData,
	type VisualizationToolDetails,
} from "../src/extension/types.ts";

let tempDir: string;

const theme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
	bg: (_color: string, text: string) => text,
} as unknown as Theme;

beforeEach(() => {
	tempDir = mkdtempSync(join(tmpdir(), "pi-viz-ext-"));
});

afterEach(() => {
	if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
});

interface Captured {
	tools: ToolDefinition[];
	commands: Map<
		string,
		{ description?: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }
	>;
	entryRenderers: Map<string, EntryRenderer<unknown>>;
	transformer?: MarkdownTransformer;
	handlers: Map<string, ExtensionHandler<unknown, unknown>[]>;
	appended: Array<{ type: string; data: unknown }>;
	api: ExtensionAPI;
}

function loadExtension(options: VisualizeExtensionOptions = {}): Captured {
	const captured: Captured = {
		tools: [],
		commands: new Map(),
		entryRenderers: new Map(),
		handlers: new Map(),
		appended: [],
		api: undefined as unknown as ExtensionAPI,
	};
	const api = {
		registerTool(definition: ToolDefinition) {
			captured.tools.push(definition);
		},
		registerCommand(
			name: string,
			command: { description?: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> },
		) {
			captured.commands.set(name, command);
		},
		registerEntryRenderer(customType: string, renderer: EntryRenderer<unknown>) {
			captured.entryRenderers.set(customType, renderer);
		},
		registerMarkdownTransformer(transformer: MarkdownTransformer) {
			captured.transformer = transformer;
		},
		on(event: string, handler: ExtensionHandler<unknown, unknown>) {
			const list = captured.handlers.get(event) ?? [];
			list.push(handler);
			captured.handlers.set(event, list);
		},
		appendEntry(customType: string, data: unknown) {
			captured.appended.push({ type: customType, data });
		},
	} as unknown as ExtensionAPI;
	captured.api = api;
	const factory = createVisualizeExtension({
		artifactsRoot: tempDir,
		now: () => new Date("2026-02-03T04:05:06.000Z"),
		...options,
	});
	factory(api);
	return captured;
}

function createContext(
	overrides: { branch?: unknown[] } = {},
): ExtensionCommandContext & { notifications: string[]; branch: unknown[] } {
	const notifications: string[] = [];
	const branch = overrides.branch ?? [];
	const ctx = {
		cwd: tempDir,
		mode: "tui",
		hasUI: true,
		notifications,
		branch,
		sessionManager: {
			getSessionId: () => "session-test",
			getBranch: () => branch,
		},
		ui: {
			notify(message: string) {
				notifications.push(message);
			},
		},
	} as unknown as ExtensionCommandContext & { notifications: string[]; branch: unknown[] };
	return ctx;
}

async function runMessageEnd(captured: Captured, text: string, ctx: ExtensionContext): Promise<void> {
	const handlers = captured.handlers.get("message_end") ?? [];
	for (const handler of handlers) {
		await handler(
			{
				type: "message_end",
				message: {
					role: "assistant",
					content: [{ type: "text", text }],
				},
			},
			ctx,
		);
	}
}

interface FakeToolContext extends ToolRendererContext {
	args: Record<string, unknown>;
	expanded: boolean;
	isPartial: boolean;
}

function fakeToolContext(overrides: Partial<FakeToolContext> = {}): FakeToolContext {
	return {
		args: {},
		expanded: false,
		isPartial: false,
		lastComponent: undefined,
		isError: false,
		keyHint: (_id, description) => `ctrl+e ${description}`,
		...overrides,
	};
}

function stripAnsi(text: string): string {
	return stripVTControlCharacters(text);
}

describe("visualize extension registration", () => {
	it("registers the visualize tool, /viz command, entry renderer, markdown transformer, and message handler", () => {
		const captured = loadExtension();
		expect(captured.tools.map((tool) => tool.name)).toEqual([VISUALIZE_TOOL_NAME]);
		const tool = captured.tools[0]!;
		expect(tool.label).toBe("Visualize");
		expect(tool.description).toContain("self-contained HTML artifact");
		expect(tool.promptSnippet).toContain("Render charts");
		expect(tool.parameters).toBeDefined();
		expect(captured.commands.has("viz")).toBe(true);
		expect(captured.entryRenderers.has(VISUALIZE_ENTRY_TYPE)).toBe(true);
		expect(captured.transformer).toBeTypeOf("function");
		expect(captured.handlers.has("message_end")).toBe(true);
		expect(captured.handlers.has("session_start")).toBe(true);
	});
});

describe("visualize tool execution", () => {
	it("streams a rendering update, saves the artifact, and returns preview/details", async () => {
		const openBrowser = vi.fn();
		const captured = loadExtension({ openBrowser });
		const tool = captured.tools[0]!;
		const ctx = createContext();
		const updates: Array<{ details?: VisualizationToolDetails }> = [];
		const result = await tool.execute(
			"call-1",
			{
				kind: "table",
				title: "Numbers",
				source: "| A | B |\n|---|---|\n| 1 | 2 |",
			},
			undefined,
			(update) => {
				updates.push(update as { details?: VisualizationToolDetails });
			},
			ctx as unknown as ExtensionToolContext,
		);
		expect(result.isError).toBeFalsy();
		expect(updates).toHaveLength(1);
		expect(updates[0]?.details?.status).toBe("rendering");
		const details = result.details as VisualizationToolDetails;
		expect(details.status).toBe("ready");
		expect(details.artifact?.kind).toBe("table");
		expect(details.artifact?.title).toBe("Numbers");
		expect(details.preview).toContain("┌");
		expect(details.artifact?.htmlPath).toBeDefined();
		expect(existsSync(details.artifact!.htmlPath)).toBe(true);
		expect(readFileSync(details.artifact!.sourcePath, "utf8")).toBe("| A | B |\n|---|---|\n| 1 | 2 |");
		const text = result.content
			.filter((block) => block.type === "text")
			.map((block) => block.text)
			.join("\n");
		expect(text).toContain("Visualization ready: table");
		expect(text).toContain(details.artifact!.htmlPath);
		expect(text).toContain("Preview:");
		expect(text).toContain("┌");
		expect(openBrowser).not.toHaveBeenCalled();
	});

	it("opens the HTML artifact only when requested and reports browser errors as notes", async () => {
		const openBrowser = vi.fn();
		const captured = loadExtension({ openBrowser });
		const tool = captured.tools[0]!;
		const ctx = createContext();
		const opened = await tool.execute(
			"call-open",
			{ kind: "progress", source: "Build: 75%", title: "Build", open: true },
			undefined,
			undefined,
			ctx as unknown as ExtensionToolContext,
		);
		expect(opened.isError).toBeFalsy();
		const artifact = (opened.details as VisualizationToolDetails).artifact!;
		expect(openBrowser).toHaveBeenCalledWith(artifact.htmlPath);

		const failing = loadExtension({
			openBrowser: () => {
				throw new Error("no browser");
			},
		});
		const failedOpen = await failing.tools[0]!.execute(
			"call-open-fail",
			{ kind: "progress", source: "Build: 25%", open: true },
			undefined,
			undefined,
			ctx as unknown as ExtensionToolContext,
		);
		expect(failedOpen.isError).toBeFalsy();
		expect((failedOpen.details as VisualizationToolDetails).warnings?.join(" ")).toContain("Could not open browser");
	});

	it("returns structured errors for invalid sources without throwing", async () => {
		const captured = loadExtension();
		const tool = captured.tools[0]!;
		const ctx = createContext();
		const result = await tool.execute(
			"call-bad",
			{ kind: "chart", source: "{broken" },
			undefined,
			undefined,
			ctx as unknown as ExtensionToolContext,
		);
		expect(result.isError).toBe(true);
		const details = result.details as VisualizationToolDetails;
		expect(details.status).toBe("error");
		expect(details.error).toContain("Invalid JSON");
		const text = result.content
			.filter((block) => block.type === "text")
			.map((block) => block.text)
			.join("\n");
		expect(text).toContain("Visualization failed");
	});

	it("returns an image content block for image artifacts", async () => {
		const captured = loadExtension();
		const tool = captured.tools[0]!;
		const ctx = createContext();
		const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
		const result = await tool.execute(
			"call-image",
			{ kind: "image", title: "Pixel", source: `data:image/png;base64,${png}` },
			undefined,
			undefined,
			ctx as unknown as ExtensionToolContext,
		);
		expect(result.isError).toBeFalsy();
		expect(result.content.some((block) => block.type === "image")).toBe(true);
		const details = result.details as VisualizationToolDetails;
		expect(details.artifact?.imagePath).toBeDefined();
		expect(existsSync(details.artifact!.imagePath!)).toBe(true);
		expect(details.preview).toContain("1x1");
	});
});

describe("automatic detection and artifact entries", () => {
	it("saves detected tables and diagrams, appends durable entries, and deduplicates repeats", async () => {
		const captured = loadExtension();
		const ctx = createContext();
		const markdown = [
			"Here is the data:",
			"",
			"| Name | Value |",
			"|---|---|",
			"| A | 1 |",
			"",
			"```d2",
			"a -> b: next",
			"```",
		].join("\n");
		await runMessageEnd(captured, markdown, ctx);
		expect(captured.appended).toHaveLength(2);
		expect(captured.appended.every((entry) => entry.type === VISUALIZE_ENTRY_TYPE)).toBe(true);
		const entries = captured.appended.map((entry) => entry.data as VisualizationEntryData);
		expect(entries.map((entry) => entry.artifact.kind).sort()).toEqual(["d2", "table"]);
		for (const entry of entries) {
			expect(entry.schemaVersion).toBe(1);
			expect(existsSync(entry.artifact.htmlPath)).toBe(true);
			expect(entry.preview).toBeTruthy();
		}
		await runMessageEnd(captured, markdown, ctx);
		expect(captured.appended).toHaveLength(2);
		await runMessageEnd(captured, "No visualization here.", ctx);
		expect(captured.appended).toHaveLength(2);
	});

	it("restores already-saved ids from the branch without appending duplicates", async () => {
		const captured = loadExtension();
		const ctx1 = createContext();
		await runMessageEnd(captured, "```progress\nBuild: 10%\n```", ctx1);
		expect(captured.appended).toHaveLength(1);
		const entry = captured.appended[0]!.data as VisualizationEntryData;
		const ctx2 = createContext({
			branch: [{ type: "custom", customType: VISUALIZE_ENTRY_TYPE, data: entry }],
		});
		const startHandlers = captured.handlers.get("session_start") ?? [];
		for (const handler of startHandlers) await handler({ type: "session_start", reason: "resume" }, ctx2);
		await runMessageEnd(captured, "```progress\nBuild: 10%\n```", ctx2);
		expect(captured.appended).toHaveLength(1);
	});
});

describe("/viz command", () => {
	it("lists, shows, and opens artifacts through the injected opener", async () => {
		const opened: string[] = [];
		const captured = loadExtension({
			openBrowser: (path) => {
				opened.push(path);
			},
		});
		const ctx = createContext();
		await runMessageEnd(captured, "```progress\nBuild: 75%\n```", ctx);
		const entry = captured.appended[0]!.data as VisualizationEntryData;
		const command = captured.commands.get("viz")!;

		await command.handler("list", ctx);
		expect(ctx.notifications.at(-1)).toContain(entry.artifact.id);
		expect(ctx.notifications.at(-1)).toContain("progress");
		expect(ctx.notifications.at(-1)).toContain("Progress");

		await command.handler("open latest", ctx);
		expect(opened).toEqual([entry.artifact.htmlPath]);
		expect(ctx.notifications.at(-1)).toContain("Opened");

		await command.handler("show", ctx);
		expect(ctx.notifications.at(-1)).toContain("progress: Progress");
		expect(ctx.notifications.at(-1)).toContain(entry.artifact.htmlPath);
		expect(ctx.notifications.at(-1)).toContain("Build");

		await command.handler("open progress-000000000000", ctx);
		expect(ctx.notifications.at(-1)).toContain("was not found");

		await command.handler("help", ctx);
		expect(ctx.notifications.at(-1)).toContain("Usage: /viz");
		await command.handler("bogus", ctx);
		expect(ctx.notifications.at(-1)).toContain("Unknown /viz command");
	});
});

describe("conversation rendering", () => {
	it("renders call, result, and entry cards with preview, path, and expansion", async () => {
		const captured = loadExtension();
		const tool = captured.tools[0]!;
		const ctx = createContext();
		const result = await tool.execute(
			"call-render",
			{
				kind: "table",
				title: "Render Me",
				source: "| A | B |\n|---|---|\n| 1 | 2 |",
			},
			undefined,
			undefined,
			ctx as unknown as ExtensionToolContext,
		);
		const details = result.details as VisualizationToolDetails;
		const callContext = fakeToolContext({ args: { kind: "table", title: "Render Me" } });
		const callComponent = renderVisualizeCall({ kind: "table", title: "Render Me" }, theme, callContext);
		expect(stripAnsi(callComponent.render(80).join("\n"))).toContain("visualize table");
		expect(stripAnsi(callComponent.render(80).join("\n"))).toContain('"Render Me"');

		const collapsedContext = fakeToolContext({ args: { kind: "table" }, expanded: false });
		const collapsed = renderVisualizeResult(
			{ content: result.content, details },
			{ expanded: false, isPartial: false } satisfies ToolRenderResultOptions,
			theme,
			collapsedContext,
		);
		const collapsedText = stripAnsi(collapsed.render(80).join("\n"));
		expect(collapsedText).toContain("Render Me");
		expect(collapsedText).toContain("[table]");
		expect(collapsedText).toContain("┌");
		expect(collapsedText).toContain("HTML:");
		expect(collapsedText).toContain("Artifact:");
		expect(collapsedText).not.toContain("Source:");

		const expandedContext = fakeToolContext({ args: { kind: "table" }, expanded: true });
		const expanded = renderVisualizeResult(
			{ content: result.content, details },
			{ expanded: true, isPartial: false } satisfies ToolRenderResultOptions,
			theme,
			expandedContext,
		);
		const expandedText = stripAnsi(expanded.render(200).join("\n"));
		expect(expandedText).toContain("Source:");
		expect(expandedText).toContain("Text:");
		expect(expandedText).toContain(details.artifact!.sourcePath);

		// Rendering at the terminal width re-renders the stored source, so the table stays aligned.
		const narrowText = stripAnsi(expanded.render(30).join("\n"));
		expect(narrowText).toContain("┌");
		expect(narrowText.split("\n").every((line) => stripVTControlCharacters(line).length <= 30)).toBe(true);

		const entryData: VisualizationEntryData = {
			schemaVersion: 1,
			artifact: details.artifact!,
			preview: details.preview,
			warnings: details.warnings,
		};
		const entry: CustomEntry<unknown> = {
			type: "custom",
			id: "entry-1",
			parentId: null,
			timestamp: "2026-02-03T04:05:06.000Z",
			customType: VISUALIZE_ENTRY_TYPE,
			data: entryData,
		};
		const entryRenderer = captured.entryRenderers.get(VISUALIZE_ENTRY_TYPE)!;
		const compactEntry = renderVisualizeEntry(
			entry,
			{ expanded: false, keyText: () => "ctrl+e", keyHint: (_id, d) => `ctrl+e ${d}` },
			theme,
		);
		const compactText = stripAnsi(compactEntry.render(100).join("\n"));
		expect(compactText).toContain("[viz]");
		expect(compactText).toContain("Render Me");
		expect(compactText).toContain(`/viz open ${details.artifact!.id}`);
		expect(compactText).not.toContain("┌");

		const expandedEntry = renderVisualizeEntry(
			entry,
			{ expanded: true, keyText: () => "ctrl+e", keyHint: (_id, d) => `ctrl+e ${d}` },
			theme,
		);
		const expandedEntryText = stripAnsi(expandedEntry.render(100).join("\n"));
		expect(expandedEntryText).toContain("┌");
		expect(expandedEntryText).toContain("Source:");
		const invalidEntry = renderVisualizeEntry(
			{ ...entry, data: { broken: true } },
			{ expanded: false, keyText: () => "ctrl+e", keyHint: (_id, d) => `ctrl+e ${d}` },
			theme,
		);
		expect(stripAnsi(invalidEntry.render(100).join("\n"))).toContain("Invalid visualization entry data");
		// The captured entry renderer is wired to the same function.
		const rendered = entryRenderer(
			entry,
			{ expanded: false, keyText: () => "ctrl+e", keyHint: (_id, d) => `ctrl+e ${d}` },
			theme,
		);
		expect(rendered).toBeDefined();
	});

	it("renders partial and error states", () => {
		const partial = renderVisualizeResult(
			{ content: [{ type: "text", text: "Rendering…" }], details: { schemaVersion: 1, status: "rendering" } },
			{ expanded: false, isPartial: true },
			theme,
			fakeToolContext({ isPartial: true }),
		);
		expect(stripAnsi(partial.render(80).join("\n"))).toContain("Rendering");

		const failed = renderVisualizeResult(
			{
				content: [{ type: "text", text: "Visualization failed: bad source" }],
				details: { schemaVersion: 1, status: "error", error: "bad source" },
			},
			{ expanded: false, isPartial: false },
			theme,
			fakeToolContext({ isError: true }),
		);
		expect(stripAnsi(failed.render(80).join("\n"))).toContain("bad source");
	});
});
