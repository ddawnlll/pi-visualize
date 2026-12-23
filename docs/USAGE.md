# Usage

## Install

From GitHub as a Pi package:

```bash
pi install git:github.com/ddawnlll/pi-visualize
```

With the Pi-Bolt executable, use `pi-bolt install git:github.com/ddawnlll/pi-visualize`. To try a local checkout for one run:

```bash
pi -e ./path/to/pi-visualize
```

The package is also a normal Pi package directory: for local development, copy it into an extensions location or load it with `-e ./src/extension/index.ts`.

Remove it with:

```bash
pi remove git:github.com/ddawnlll/pi-visualize
```

Reload after changing settings or package files with `/reload`.

## The `visualize` tool

The model calls `visualize` with:

| Parameter | Required | Meaning |
|---|---|---|
| `kind` | yes | `table`, `chart`, `progress`, `mermaid`, `d2`, `latex`, `svg`, `html`, or `image` |
| `source` | yes | Raw source text, or a local image path / `data:image/...;base64,...` URL for `image` |
| `title` | no | Short title for the card and HTML artifact |
| `chartType` | no | `bar` (default) or `line`, for `kind: "chart"` |
| `open` | no | Open the saved HTML artifact in the default browser after rendering (default `false`) |

Examples:

```json
{ "kind": "chart", "title": "Quarterly Revenue", "chartType": "bar", "source": "{\"labels\":[\"Q1\",\"Q2\",\"Q3\",\"Q4\"],\"values\":[120,150,135,180]}" }
```

```json
{ "kind": "progress", "title": "Release Status", "source": "Build: 75%\nTests: 3/10\nDocs: 100%\nRelease: 0%" }
```

```json
{ "kind": "table", "title": "Top Regions", "source": "| Region | Units |\n|---|---:|\n| North | 42 |\n| South | 31 |" }
```

```json
{ "kind": "d2", "title": "Request Flow", "source": "direction: right\nclient: Client -> api: API\napi -> db: Database\napi -> client: response\ndb -> api: rows" }
```

```json
{ "kind": "latex", "title": "Quadratic Formula", "source": "\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}" }
```

```json
{ "kind": "image", "title": "Screenshot", "source": "C:\\Users\\me\\Pictures\\example.png" }
```

The tool returns:

- text with the artifact id, saved HTML/source/text paths, warnings, and a bounded preview for the model;
- an image content block for image artifacts so hosts with inline image support display it;
- `details` containing the artifact summary and preview, persisted in the session.

## Source formats

### Table

- Markdown GFM table with a separator row.
- CSV/TSV/semicolon-delimited text with an optional quoted-field parser.
- JSON: `{ "headers": [...], "rows": [[...], ...] }`, `{ "rows": [{...}, ...] }`, or an array of objects/arrays.

Cells are cleaned (inline Markdown markers stripped), truncated to 120 characters, and capped at 200 rows / 24 columns. The terminal preview shows up to 40 rows; the HTML artifact keeps all capped rows.

### Chart

- JSON `{ "labels": [...], "values": [...] }`.
- JSON `{ "labels": [...], "series": [{ "name": "Revenue", "values": [...] }] }`.
- JSON `{ "type": "line", "labels": [...], "values": [...] }` (tool `chartType` overrides).
- CSV with labels in the first column and numeric series in the remaining columns.
- Lines like `Jan: 10`, `Feb, 20`, or `Jan 10`.

Limits: 200 points, 8 series. Terminal previews show up to 40 points for bar charts. HTML charts are inline SVG with `<title>` tooltips and legend.

### Progress

- JSON `{ "items": [{ "label": "Build", "value": 75, "max": 100 }] }` (or an array).
- `Label: 75%`, `Label: 3/10`, `- [x] Done`, `- [ ] Todo`.
- Values are clamped to `[0, max]`; 50 items maximum.

### Mermaid

Pass Mermaid source to `kind: "mermaid"`. `lovely-mermaid` renders flowcharts, state, sequence, class, ER, pie, timeline, mindmap, and gitGraph diagrams to Unicode box-drawing art. Wrapped/unsupported diagrams keep their source with a note. Native rendering fails gracefully with a warning; the HTML artifact still stores the source and a terminal rendering.

### D2

Supported graph-oriented subset:

- `a -> b`, `a <- b`, `a <-> b`, `a -- b`, and chains such as `a -> b -> c`.
- Node labels: `a: Label` or `a: "Quoted label"`.
- Edge labels: `a -> b: label`.
- `direction: right|down|left|up` (default `down`).
- `#` comments; braces are flattened; style/layout properties are ignored.

Complex D2 layout is outside the subset; use Mermaid or pass a simpler graph. Limits: 80 nodes, 160 edges.

### LaTeX

LaTeX math is rendered with Pi's built-in Unicode renderer (`renderLatex` with display layout). Unsupported expressions keep the original source and add a warning. Wrappers such as `$$...$$`, `\[...\]`, and `\(...\)` are stripped before rendering.

### SVG and HTML

Raw markup is sanitized against an allowlist. Generated pages add a strict CSP and never include scripts or external resources. HTML is displayed in a semantic wrapper; SVG is embedded inline. Removed elements/attributes are listed as notes.

### Image

`source` may be:

- an absolute or cwd-relative local path to PNG, JPEG, GIF, or WebP;
- a base64 `data:image/...;base64,...` URL.

Files are validated by magic bytes, capped at 1 MiB decoded (2 MiB data URL), copied under `image.<ext>`, embedded in HTML as a data URL, and returned as an image content block. BMP conversion is not included in the standalone package.

## Markdown visualization fences

In assistant/user text, top-level fences with these languages render inline in the terminal:

````markdown
```chart bar Revenue
Month,Revenue
Jan,10
Feb,20
```
````

- `chart [bar|line] [title]`
- `progress [title]`
- `d2 [title]`
- `latex [title]`
- `table [title]`
- `viz <kind> [title]` (e.g. `viz chart bar Revenue`)

`mermaid` fences stay with Pi's own Mermaid rendering. Visualizations that fit the terminal width are emitted as Unicode rows; if a diagram/math block needs more columns, streaming keeps the raw fence and the final message adds a `Visualization not rendered` note. During streaming, an unfinished fence stays raw until enough source parses.

## Automatic detection

At `message_end` for assistant messages in TUI and RPC modes, the extension scans for:

- visualization fences listed above plus `mermaid`, `math`, `csv`;
- GFM tables outside code fences.

Up to four new artifacts per message are saved; duplicates already present on the current branch are skipped. Extra or oversized blocks are skipped without changing the answer. Each new artifact appends an expandable `[viz] ... /viz open <id>` entry. Print and JSON modes skip automatic saving.

## `/viz` commands

```text
/viz list
/viz show [id | latest]
/viz open [id | latest]
/viz help
```

- `list` shows up to 20 recent artifacts in the current session.
- `show` prints the terminal preview plus HTML/source paths and notes.
- `open` launches the saved HTML artifact with the shell-free platform launcher.
- With no id, `show` and `open` use the latest artifact.

## Artifact layout

Default root: `<agentDir>/visualizations/<safe-session-id>/<artifact-id>/`.

```text
manifest.json     schemaVersion 1, kind, title, source, options, hashes, files, stats, warnings
source.<ext>      .mmd (Mermaid), .d2, .tex, .svg, .html, or .txt
render.txt        native terminal rendering (plain Unicode)
render.html       self-contained browser artifact with CSP
image.<ext>       image bytes (for kind=image)
```

Paths are validated before loading/opening; artifact ids must match `<kind>-<12 hex>`. Defaults can be overridden through `createVisualizeExtension({ artifactsRoot })` for embedding/tests.

## Limits

See [Security](SECURITY.md) for the complete table. Highlights: 128 KiB text source, 1 MiB image, 512 KiB generated HTML, 2 MiB per stored artifact file, 100 artifacts / 20 MiB per session window.

## Troubleshooting

- **`visualize` tool missing:** confirm the package is installed/loaded (`pi list`, or `pi -e ./path/to/pi-visualize`), then `/reload` or restart Pi. The tool is active by default once the extension loads.
- **`/viz open` does nothing:** verify the `.html` file exists under the artifact directory and that the platform launcher (`xdg-open`, `open`, `rundll32`) is available; open the printed path manually if needed.
- **Browser capture fails:** set `CHROME_PATH` to a Chrome/Chromium/Edge binary when running `npm run capture`.
- **Artifact limit reached:** remove old session directories under `<agentDir>/visualizations/`.
