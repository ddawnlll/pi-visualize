/** Public surface of Pi-Bolt's visualization engine. */

export { type D2Edge, type D2Graph, type D2Node, d2ToMermaid, parseD2 } from "./d2.ts";
export * from "./detect.ts";
export * from "./engine.ts";
export {
	createVisualizationMarkdownTransformer,
	type VisualizationMarkdownTransformer,
} from "./markdown-transform.ts";
export { type MermaidTextResult, renderMermaidArt } from "./mermaid.ts";
export * from "./parse.ts";
export { ARTIFACT_CSP, type BrowserRenderContext, renderHtml } from "./render-html.ts";
export { type NativeRenderContext, nativeTextWidth, renderNative } from "./render-text.ts";
export { escapeHtml, sanitizeHtml, sanitizeStyleAttribute, sanitizeSvg, svgDimensions } from "./sanitize.ts";
export * from "./store.ts";
export * from "./types.ts";
