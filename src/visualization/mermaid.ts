/**
 * Mermaid terminal renderer backed by the lovely-mermaid runtime dependency.
 * lovely-mermaid is a normal package dependency of the standalone extension, so the static
 * import works in upstream Pi, Pi-Bolt, and local test runs without host-private helpers.
 */

import { type MermaidArt, render as renderLovelyMermaid } from "lovely-mermaid";

export interface MermaidTextResult {
	text: string;
	width: number;
	height: number;
	warnings: string[];
}

/** Render Mermaid to Unicode terminal art. Throws when lovely-mermaid refuses the source entirely. */
export function renderMermaidArt(source: string): MermaidTextResult {
	const art: MermaidArt | null = renderLovelyMermaid(source);
	if (!art) throw new Error("Mermaid diagram could not be rendered (unsupported diagram or empty source).");
	return {
		text: art.plain.join("\n"),
		width: art.width,
		height: art.plain.length,
		warnings: [...art.warnings],
	};
}
