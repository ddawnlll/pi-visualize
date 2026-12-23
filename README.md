# pi-visualize

Rich terminal and browser visualizations for [Pi](https://github.com/earendil-works/pi) and Pi-Bolt. One small Pi extension adds native Unicode charts, tables, progress bars, Mermaid, D2, LaTeX, sanitized SVG/HTML, and image artifacts, with streaming Markdown fences and saved HTML artifacts you can open later.

![Before and after: raw Markdown source vs native terminal rendering](docs/assets/before-after.png)

## Install

Install from GitHub as a Pi package:

```bash
pi install git:github.com/ddawnlll/pi-visualize
```

Use `pi-bolt` in place of `pi` if you run the Pi-Bolt executable. To try the checked-out repo without installing it:

```bash
pi -e ./path/to/pi-visualize
```

The extension is a standard Pi package: it uses only public documented extension APIs and works in both upstream Pi and Pi-Bolt. It starts automatically and registers the `visualize` tool and `/viz` command.

## Quick start

Ask the model to use `visualize`:

```text
Use the visualize tool to render a bar chart titled "Quarterly Revenue" with Q1=120, Q2=150, Q3=135, Q4=180. Then include a Markdown summary table in your answer.
```

Or include a visualization fence directly in a prompt/answer; it renders natively while streaming:

````markdown
```chart bar Revenue
Month,Revenue
Jan,10
Feb,15
Mar,12
```
````

Supported inline fence languages: `chart`, `progress`, `d2`, `latex`, `table`, and `viz <kind> [title]`. Plain `mermaid` fences remain with Pi's built-in Mermaid transformer; the `visualize` tool also renders Mermaid.

## Before and after

| Capability | Plain Markdown before | pi-visualize after |
|---|---|---|
| Tables | GFM table text | Box-drawn terminal table + responsive HTML table with hover/source |
| Charts | Raw JSON/CSV or code fence | Native Unicode bar/line chart + inline SVG browser artifact with tooltips |
| Progress | Percent text or task list | `█`/`░` progress bars + accessible HTML progress bars |
| Diagrams | Mermaid/D2 source or raw code | Mermaid/D2 terminal diagrams + D2 SVG graph; Mermaid/D2 source in artifact |
| Math | LaTeX source | Unicode math rendering + browser artifact |
| SVG/HTML | Printed source | Sanitized, script-free HTML/SVG artifact with CSP |
| Images | Path/URL text | Saved binary image copy, HTML embed, image content block for inline host display |
| History | None | Manifest, original source, native text, and HTML saved locally; `/viz` commands |
| Streaming | Raw fence until complete | Progressive native rendering as source arrives |
| Auto-detection | Manual only | GFM tables and visualization fences detected and saved at message end |
| Safety | None for model markup | Allowlist sanitizer, strict CSP, no script execution, shell-free browser launch, hard limits |

### Terminal comparison

![Chart before and after](docs/assets/before-after-quarterly-revenue.png)

| Table | Progress |
|---|---|
| ![Table before and after](docs/assets/before-after-top-regions.png) | ![Progress before and after](docs/assets/before-after-release-status.png) |

| D2 diagram | LaTeX |
|---|---|
| ![D2 before and after](docs/assets/before-after-request-flow.png) | ![LaTeX before and after](docs/assets/before-after-formula.png) |

### Browser artifacts

Each visualization also produces a self-contained HTML file with no scripts and no external requests:

| Chart | D2 |
|---|---|
| ![Chart browser artifact](docs/assets/browser-quarterly-revenue.png) | ![D2 browser artifact](docs/assets/browser-request-flow.png) |

See the generated sample artifacts under [`docs/assets/artifacts/`](docs/assets/artifacts/) and the live [GitHub Pages site](https://ddawnlll.github.io/pi-visualize/).

## Supported visualizations

| Kind | Input source | Terminal | Browser |
|---|---|---|---|
| `table` | Markdown table, CSV/TSV, JSON `{ headers, rows }` or row objects | Box-drawn table | HTML table |
| `chart` | JSON `{ labels, values }` or `{ labels, series }`, CSV, or `Label: value` lines; `chartType: "bar" \| "line"` | Unicode bars or line grid | Inline SVG chart with titles/tooltips |
| `progress` | JSON items `{ label, value, max }`, lines `Build: 75%` / `Tests: 3/10`, task checkboxes | Progress bars | HTML progress bars |
| `mermaid` | Mermaid flowchart, state, sequence, class, ER, pie, timeline, gitGraph | Unicode diagram via `lovely-mermaid` | Preformatted diagram + source |
| `d2` | D2 graph subset: nodes/labels, `->`, `<-`, `<->`, `--`, chained edges, `direction: right\|down\|left\|up` | Unicode diagram via Mermaid bridge | Inline SVG graph + terminal view |
| `latex` | LaTeX math expression | Unicode math | Preformatted math |
| `svg` | Raw SVG | Text label extraction | Sanitized inline SVG |
| `html` | Raw HTML fragment | Extracted readable text | Sanitized inert HTML fragment |
| `image` | Local path or base64 `data:image/...` URL (PNG, JPEG, GIF, WebP) | Image content block where supported; text fallback elsewhere | Embedded image |

## Commands and storage

```text
/viz list
/viz show [id | latest]
/viz open [id | latest]
/viz help
```

Artifacts are stored per session under `<agentDir>/visualizations/<session-id>/<artifact-id>/`:

```text
manifest.json     typed artifact schema, source hash, stats, warnings, file names
source.<ext>      original source exactly as supplied
render.txt        native terminal rendering
render.html       self-contained browser page with CSP and no scripts
image.<ext>       binary copy for image artifacts
```

Tool results and automatic-detection entries keep an artifact summary and preview in the session, so artifacts stay reachable after resume or `/tree` navigation. Repeating the same title/options/source returns the existing artifact id.

## Automatic detection and streaming

- `registerMarkdownTransformer` replaces top-level `chart`, `progress`, `d2`, `latex`, `table`, and `viz <kind>` fences with native rendering while the assistant streams. Unparseable partial fences stay visible as source until they render.
- At assistant `message_end` in TUI/RPC modes, GFM tables and explicit visualization fences are detected, saved (up to 4 new artifacts per message), and appended as expandable `[viz] ... /viz open <id>` entries. Oversized/extra blocks are skipped without affecting the reply.
- Plain `mermaid` fences stay with Pi's built-in Mermaid transformer; the extension still detects and saves them as artifacts.

## Security and limits

- Generated HTML is self-contained and carries `default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: ...` CSP. No scripts, forms, frames, objects, external requests, or event handlers run.
- Raw HTML and SVG inputs are rebuilt from an allowlist of inert tags and attributes. Styles are filtered to safe properties and values; `javascript:` URLs, event handlers, `url()`, and `expression()` are removed with notes in the artifact.
- Browser opening validates an absolute `.html` artifact path and uses a shell-free launcher (`rundll32` Windows, `open` macOS, `xdg-open` Linux).
- Hard limits: 128 KiB text source, 1 MiB image, 200 table rows, 24 columns, 200 chart points, 8 series, 50 progress items, 80 diagram nodes, 160 edges, 100 artifacts / 20 MiB per session.

See [Security](docs/SECURITY.md) for the full model.

## Benchmarks

Run `npm run bench` to regenerate [`docs/benchmarks.json`](docs/benchmarks.json). Latest run on Windows 11 x64, Node 26.15.1:

| Benchmark | p50 | p95 |
|---|---:|---:|
| Native table 120×5 | 1.15 ms | 1.45 ms |
| HTML table 120×5 | 0.97 ms | 1.20 ms |
| Native bar chart 120×3 | 1.19 ms | 1.59 ms |
| HTML line chart 120×3 | 1.04 ms | 1.75 ms |
| Native progress 20 items | 0.19 ms | 0.31 ms |
| Native Mermaid 13 nodes | 0.67 ms | 4.69 ms |
| Native D2 16 nodes / 24 edges | 1.65 ms | 4.62 ms |
| HTML D2 SVG 16 nodes / 24 edges | 1.86 ms | 4.65 ms |
| Native LaTeX | 0.08 ms | 0.12 ms |
| Sanitize 4.6 KB HTML | 0.41 ms | 0.64 ms |
| Detect 55 KB Markdown (no visuals) | 0.59 ms | 0.86 ms |
| Detect 55 KB Markdown (one chart) | 0.67 ms | 0.94 ms |
| Streaming transformer, 30 growing frames after one chart | 18.56 ms total | 45.14 ms total |

Single-machine microbenchmarks; absolute numbers vary by hardware and load. See [Comparison](docs/COMPARISON.md) for methodology.

## Compatibility notes

- **Public APIs only:** no Pi-Bolt internal imports, no host patches, no private theme or image utilities. Upstream Pi's public extension loader is exercised in the test suite.
- **Clipboard image paste** is host/editor behavior. The extension accepts images as local paths or data URLs and returns image content blocks for the host's inline image renderer; it does not intercept clipboard hotkeys.
- **Images:** PNG, JPEG, GIF, and WebP are supported. BMP conversion required Pi-Bolt's bundled Photon module and is not included in the standalone package.

## Documentation

- [Usage guide](docs/USAGE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Security and limits](docs/SECURITY.md)
- [Before/after comparison and benchmarks](docs/COMPARISON.md)
- [Development, tests, captures, and publishing](docs/DEVELOPMENT.md)
- [Public-API port plan](docs/PORT_PLAN.md)

## Development

```bash
npm install --ignore-scripts
npm run verify   # typecheck + tests + build
npm run bench    # rebuild benchmark JSON
npm run capture  # regenerate before/after and browser screenshots (requires Chrome/Edge)
npm run site     # generate the static GitHub Pages site into site/
```

Tests cover parsers and truncation limits, native and HTML renderers, sanitizer/XSS cases, streaming fences, automatic detection, artifact storage and path safety, image handling, browser command validation, the extension tool/command/renderers, and loading through upstream Pi's public extension loader.

## License

MIT. See [LICENSE](LICENSE).
