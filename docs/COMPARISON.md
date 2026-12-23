# Before/after comparison and benchmarks

All comparison images and browser screenshots are generated from actual extension output by `npm run capture`. The source and rendered text come from the compiled engine; browser screenshots are taken from the real generated HTML artifacts with headless Chrome/Edge. Regenerate them with:

```bash
npm install --ignore-scripts
npm run capture
```

## Feature comparison

| Area | Plain Pi/Pi-Bolt Markdown before | With `pi-visualize` after |
|---|---|---|
| Tables | GFM table source | Aligned box table in terminal + responsive HTML table with original source |
| Charts | JSON/CSV code block or prose | Unicode horizontal bar / line grid + inline SVG chart with axes, grid, legend, tooltips |
| Progress | Plain percentages/checklists | `█`/`░` progress bars + accessible HTML progress bars |
| Mermaid | Native/Mermaid fence depending on host | Tool + auto-detection save Unicode diagram and HTML artifact; inline fence handling remains with host Mermaid transformer |
| D2 | Raw D2 source | Native Unicode diagram via D2→Mermaid bridge + inline SVG graph with edge labels and cycle-aware layout |
| LaTeX | Raw LaTeX/partial host rendering | Unicode display math + HTML artifact |
| SVG/HTML | Printed markup | Sanitized inline SVG/HTML artifact with CSP and no scripts |
| Images | Path text | Saved binary copy, data-URL HTML embed, image content block for host inline renderer |
| Streaming | Raw fence until complete | Progressive native rendering of fenced blocks as tokens arrive |
| Automatic detection | None | GFM tables and visualization fences auto-saved at message end (TUI/RPC) |
| History | None | Manifest, source, native text, HTML saved locally; tool/entry previews; `/viz list/show/open` |
| Browser artifact | None | Self-contained HTML file with strict CSP, no scripts, no external requests |
| Safety | No model-markup pipeline | Allowlist sanitizer, CSP, shell-free browser launch, hard input/storage limits |

## Terminal comparisons

### Chart

![Chart before/after](assets/before-after-quarterly-revenue.png)

### Table

![Table before/after](assets/before-after-top-regions.png)

### Progress

![Progress before/after](assets/before-after-release-status.png)

### D2 diagram

![D2 before/after](assets/before-after-request-flow.png)

### LaTeX

![LaTeX before/after](assets/before-after-formula.png)

The before pane shows the raw Markdown/source; the after pane shows actual `renderNative` output at the capture width (Unicode characters only, no ANSI needed).

## Browser artifact screenshots

These are screenshots of the real generated HTML files in `docs/assets/artifacts/`:

| Chart | Table |
|---|---|
| ![Chart artifact](assets/browser-quarterly-revenue.png) | ![Table artifact](assets/browser-top-regions.png) |

| Progress | D2 | LaTeX |
|---|---|---|
| ![Progress artifact](assets/browser-release-status.png) | ![D2 artifact](assets/browser-request-flow.png) | ![LaTeX artifact](assets/browser-formula.png) |

Generated artifacts can be opened directly:

- [Quarterly Revenue chart](assets/artifacts/quarterly-revenue.html)
- [Top Regions table](assets/artifacts/top-regions.html)
- [Release Status progress](assets/artifacts/release-status.html)
- [Request Flow D2](assets/artifacts/request-flow.html)
- [Quadratic Formula](assets/artifacts/formula.html)

## Benchmarks

Method: `scripts/benchmark.mjs` runs warm-up iterations and then measures each operation in-process with `performance.now()`, reporting median (p50) and 95th percentile (p95). Inputs are deterministic fixtures (120×5 CSV table, 120-point × 3-series chart, 20 progress rows, 13-node Mermaid, 16-node/24-edge D2, 4.6 KB HTML). Run `npm run bench`; the raw JSON is in [`benchmarks.json`](benchmarks.json).

Environment for the recorded run: Windows 11 x64, Node 26.15.1 (`win32`, `x64`).

| Benchmark | p50 | p95 |
|---|---:|---:|
| Native table 120×5 | 1.152 ms | 1.447 ms |
| HTML table 120×5 | 0.974 ms | 1.201 ms |
| Native bar chart 120×3 | 1.191 ms | 1.587 ms |
| HTML line chart 120×3 | 1.040 ms | 1.746 ms |
| Native progress 20 | 0.192 ms | 0.314 ms |
| Native Mermaid 13 nodes | 0.667 ms | 4.686 ms |
| Native D2 16 nodes / 24 edges | 1.652 ms | 4.615 ms |
| HTML D2 SVG 16 nodes / 24 edges | 1.861 ms | 4.653 ms |
| Native LaTeX | 0.075 ms | 0.121 ms |
| Sanitize 4.6 KB HTML | 0.408 ms | 0.641 ms |
| Detect 55 KB Markdown without visuals | 0.589 ms | 0.855 ms |
| Detect 55 KB Markdown with a chart | 0.669 ms | 0.937 ms |
| Streaming transformer, 30 growing frames after one chart | 18.557 ms total | 45.139 ms total |

These are single-machine microbenchmarks; absolute timings depend on hardware and load. The useful result is that native rendering stays around 1 ms per typical visualization and detection of a 55 KB markdown answer is sub-millisecond, so streaming frames remain practical.
