# Architecture

`pi-visualize` separates the visualization engine from conversation rendering and from Pi host integration. The engine is synchronous/pure for text rendering (async only for image resolution and disk writes), so the same code powers the LLM tool, Markdown streaming transformer, automatic detection, benchmarks, and comparison generator.

## Module map

| Path | Responsibility |
|---|---|
| `src/visualization/types.ts` | Typed artifact schema, visualization kinds, options, limits, title normalization |
| `src/visualization/parse.ts` | Table/chart/progress parsers (JSON, CSV, Markdown, lines) with caps/truncation |
| `src/visualization/detect.ts` | Markdown fence scanner, info-string parsing, automatic detection |
| `src/visualization/d2.ts` | D2 subset parser, D2-to-Mermaid bridge, graph model |
| `src/visualization/mermaid.ts` | `lovely-mermaid` adapter for Unicode terminal rendering |
| `src/visualization/render-text.ts` | Native Unicode renderers for every kind and preview fallbacks |
| `src/visualization/sanitize.ts` | HTML/SVG allowlist sanitizer, CSS sanitizer, escaping helpers |
| `src/visualization/render-html.ts` | Self-contained HTML pages, SVG charts, D2 SVG layout, CSP |
| `src/visualization/store.ts` | Artifact manifest/store, session limits, artifact ids, safe browser launcher |
| `src/visualization/hash.ts` | Dependency-free synchronous SHA-256 for content ids/hashes |
| `src/visualization/image.ts` | Image magic-byte sniffing and dimensions through public pi-tui API |
| `src/visualization/terminal-text.ts` | Local terminal text sanitization and plain-width truncation for public Pi compatibility |
| `src/visualization/markdown-transform.ts` | Streaming Markdown transformer and render cache |
| `src/visualization/engine.ts` | Validation, image resolution, render orchestration, artifact creation |
| `src/visualization/index.ts` | Engine public exports |
| `src/extension/index.ts` | Pi extension entry: tool, commands, events, markdown transformer, entry renderer |
| `src/extension/renderer.ts` | Width-aware TUI cards for tool call/result and automatic entries |
| `src/extension/types.ts` | Persisted tool details and entry data shapes |

## Typed artifact schema

`VisualizationArtifact` (schema version 1) is written to `manifest.json`:

```ts
interface VisualizationArtifact {
  schemaVersion: 1;
  id: string;              // <kind>-<sha256(title + options + source).slice(0,12)>
  kind: VisualizationKind; // table | chart | progress | mermaid | d2 | latex | svg | html | image
  title: string;
  source: string;          // original source; images store their origin descriptor
  options: VisualizationOptions;
  sessionId: string;
  cwd: string;
  createdAt: string;
  sourceHash: string;
  files: { manifest: string; source: string; html: string; text: string; image?: string };
  warnings: string[];
  stats: ArtifactStats;
}
```

`VisualizationArtifactSummary` adds absolute paths (`manifestPath`, `sourcePath`, `htmlPath`, `textPath`, optional `imagePath`) and is persisted in tool result `details` and `rich-viz-artifact` custom entries. Tool results also store a bounded native preview so history renders even if files are unavailable; the TUI card re-reads `manifest.json` and re-renders from the original source at the current terminal width when possible.

## Render pipeline

1. **Validate** source size, kind, options; normalize title.
2. **Resolve images** (if any) from file/Data URL, verify magic bytes and limits, compute dimensions.
3. **Render native**: `renderNative(input, { width, image })` → plain Unicode text, warnings, stats, `fits`.
4. **Render browser**: `renderHtml(input, { image })` → complete HTML with CSP, inline CSS/SVG, escaped values, sanitized raw markup.
5. **Persist**: `createArtifact` writes manifest, original source, native text, HTML, and image bytes under `<agentDir>/visualizations/<session>/<id>/`.
6. **Present**: the extension turns details into a width-aware tool card; Markdown fences are replaced by inline code spans; auto-detected artifacts append custom entries.

The same input hashes to the same id; repeated calls are idempotent and return the existing manifest.

## Streaming Markdown transformer

`createVisualizationMarkdownTransformer` is registered for `user`, `assistant`, `summary`, and `custom` surfaces. On each streaming frame it:

1. Fast-checks for a supported fence tag using an incremental prefix search.
2. Scans top-level fences, leaving ordinary code blocks and Mermaid fences untouched.
3. Renders each supported fence with the native renderer at the available width, caching by `(width, kind, options, source)` (64 entries).
4. Emits each rendered row as a Markdown code span with hard line breaks so spacing and box-drawing characters survive Markdown rendering.
5. Keeps unfinished/invalid/overflowing fences raw while streaming; on the final message, overflow or errors show the raw fence plus a `Visualization not rendered` note.

Inputs over 256 KiB bypass the transformer to bound per-frame work.

## Automatic detection

At assistant `message_end` (TUI/RPC only), `detectVisualizations(text)`:

- scans fenced blocks, including unclosed ones at the end of a message;
- maps `mermaid`, `d2`, `latex`/`math`, `chart`, `progress`, `table`, `csv`, and `viz <kind>` to typed inputs;
- finds GFM tables outside fences by validating header/separator/body rows;
- deduplicates by kind+source and bounds to four candidates per message.

The extension saves each candidate, appends a `rich-viz-artifact` entry, and tracks saved ids from the active session branch (`session_start` / `session_tree`) to avoid duplicate entries. Auto-save failures are swallowed so they never break the assistant reply.

## Extension integration

The entry exports `createVisualizeExtension(options)` and a default factory:

- `pi.registerTool` — `visualize`, active by default, custom `renderCall`/`renderResult`.
- `pi.registerMarkdownTransformer` — streaming native fences.
- `pi.registerEntryRenderer("rich-viz-artifact")` — expandable artifact cards.
- `pi.registerCommand("viz")` — `list`, `show`, `open`, `help`.
- `pi.on("message_end")` — automatic detection.
- `pi.on("session_start" | "session_tree")` — restore deduplication ids.

Public API mapping and host-only notes are in [PORT_PLAN](PORT_PLAN.md). The test suite loads the real extension through upstream Pi's public `discoverAndLoadExtensions` loader and asserts all registrations.

## Browser renderer details

- **Charts:** inline SVG with axes/grid/ticks, grouped bars or line series with null gaps, `<title>` tooltips on marks, and an HTML legend for multiple series.
- **D2:** layered DAG layout (DFS removes back edges for layering), uniform node boxes, arrow markers, edge labels, and back-edge arcs below/right of the graph so cycles stay inside the viewBox.
- **Tables/progress:** semantic HTML with responsive layout and ARIA progress values.
- **Mermaid/LaTeX:** preformatted Unicode output plus original source in `<details>`.
- **Raw SVG/HTML:** sanitized, then embedded in the trusted page shell.
- **Images:** data URL inside a figure with dimensions/type caption.

CSS respects light/dark color schemes and contains no external URLs.
