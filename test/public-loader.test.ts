import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus, discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let tempDir: string;

beforeEach(() => {
	tempDir = mkdtempSync(join(tmpdir(), "pi-viz-loader-"));
});

afterEach(() => {
	if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
});

describe("upstream Pi public extension loader", () => {
	it("loads src/extension/index.ts and registers the extension surface without errors", async () => {
		const extensionPath = join(import.meta.dirname, "..", "src", "extension", "index.ts");
		const result = await discoverAndLoadExtensions([extensionPath], tempDir, join(tempDir, "agent"), createEventBus());
		expect(result.errors).toEqual([]);
		const extension = result.extensions.find((entry) => entry.path.replaceAll("\\", "/").endsWith("extension/index.ts"));
		expect(extension).toBeDefined();
		expect([...extension!.tools.keys()]).toContain("visualize");
		expect([...extension!.commands.keys()]).toContain("viz");
		expect(extension!.entryRenderers?.has("rich-viz-artifact")).toBe(true);
		expect(extension!.markdownTransformer).toBeDefined();
		expect([...(extension!.handlers.keys() ?? [])]).toEqual(expect.arrayContaining(["message_end", "session_start"]));
	});
});
