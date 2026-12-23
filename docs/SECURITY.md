# Security and limits

Model-generated content is treated as untrusted. This extension renders it in the terminal, embeds it in local HTML/SVG artifacts, and can open those artifacts in a browser; each path has explicit safeguards.

## No script execution

Generated browser pages:

- contain no `<script>` elements, event-handler attributes, forms, frames, objects, or embeds;
- include a strict Content-Security-Policy meta tag:

```text
default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none';
script-src 'none'; object-src 'none'; frame-src 'none'; connect-src 'none';
base-uri 'none'; form-action 'none'
```

- load no external stylesheets, fonts, scripts, images, or network resources;
- render dynamically generated SVG from escaped values only (charts, D2) or sanitized raw SVG (allowlist);
- keep raw user HTML inside a sanitized fragment within the trusted shell.

## HTML/SVG sanitizer

`src/visualization/sanitize.ts` rebuilds markup from tokens instead of filtering with blind regex deletion:

- **Allowed HTML tags:** headings, paragraphs, lists, tables, inline formatting, links (`http`, `https`, `mailto`, `#`, relative), images with `data:image/...;base64` sources, `details`/`summary`, `figure`/`figcaption`, semantic containers.
- **Allowed SVG tags:** `svg`, `g`, `defs`, shapes, paths, text/tspan, gradients/stops, clip paths, masks, patterns, markers. No `use`, `image`, `a`, `foreignObject`, animation, or scripts.
- **Dropped with content:** `script`, `style`, `iframe`, `frame`, `frameset`, `object`, `embed`, `applet`, `svg` inside HTML, `math`, `template`, `noscript`, `textarea`, `title`, forms, inputs, buttons, selects, media, canvas, link/meta/base, plus SVG's `use`/`image`/`foreignObject`/animation elements.
- **Attributes:** global `class`, `id`, `title`, filtered `style`; `href` for `<a>` (safe schemes only); `src`/`alt`/`width`/`height` for data-URL images; table `align`/`colspan`/`rowspan`; safe SVG presentation attributes. Any `on*` attribute is removed.
- **CSS:** only an allowlist of layout/typography/color properties is kept; values containing `url(`, `expression(`, `javascript:`, `@import`, `behavior`, `-moz-binding`, backslashes, or controls are dropped.
- **URLs:** only `http(s):`, `mailto:`, `#`, relative paths, and base64 `data:image/(png|jpeg|gif|webp)` are accepted. `javascript:` and control characters are rejected.
- **SVG dimensions** parsed for raw SVG are capped at 4096 pixels.

Removed elements/attributes produce renderer notes in the artifact and tool result. The original source is saved as `source.html`/`source.svg` for reference; it is never opened directly by `/viz open` (only the generated `render.html` is opened).

### Defensive rendering

Even if a sanitizer gap existed, the CSP blocks scripts and network loading, and generated pages contain no script tags to execute. HTML output is additionally size-capped. The sanitizer is still tested against common XSS vectors (script elements, event handlers, `javascript:` links, `url()`/`expression()` CSS, SVG handlers/foreignObject, non-image data URLs).

## Terminal safety

- Model text drawn in the terminal passes through local `sanitizeTerminalText`, which removes CSI/OSC/DCS/APC escape sequences and C0/C1 controls before labels/fallback text are rendered.
- Native text previews are plain Unicode; SGR styling is applied only by the host renderer from theme tokens.
- Markdown fence titles are stripped of Markdown punctuation before bolding; raw fences fall back to normal Markdown code rendering.

## Browser launcher

- `/viz open` resolves ids against the current session store only; ids must match `^[a-z][a-z0-9-]{1,32}-[a-f0-9]{12}$` and paths are checked to stay inside the artifact directory.
- `openArtifactInBrowser` validates an absolute `.html` file path, regular file type, size limit, and `.html` extension before launching.
- No shell is invoked: Windows uses `rundll32.exe url.dll,FileProtocolHandler <path>`, macOS uses `open <path>`, Linux uses `xdg-open <path>`, passing arguments as an array and returning launch errors to the caller.
- `/viz open` never accepts arbitrary paths from the model; the tool's `open` boolean only opens the HTML file it just created.

## Resource limits

Defined in `src/visualization/types.ts` (`VISUALIZATION_LIMITS`):

| Limit | Value |
|---|---:|
| Text source (UTF-8) | 128 KiB |
| Image bytes / image data URL | 1 MiB / 2 MiB |
| Generated HTML | 512 KiB |
| Native preview | 32 KiB |
| Persisted preview (tool/entry) | 16 KiB |
| Table | 200 rows × 24 columns, 120 chars/cell |
| Chart | 200 points, 8 series |
| Progress | 50 items, 80-char labels |
| D2 / Mermaid input model | 80 nodes, 160 edges |
| Stored file | 2 MiB |
| Artifacts per session | 100 |
| Session artifact storage | 20 MiB |
| Auto-detected artifacts per message | 4 |
| Markdown transformer input | 256 KiB |
| Render cache | 64 entries |
| Title length | 120 chars |

Oversized/truncated data is marked in artifact warnings and stats; limiter counts are enforced before writing files.

## Images

- Formats: PNG, JPEG, GIF, WebP detected by magic bytes (declared Data URL MIME type is not trusted).
- Dimensions come from public `@earendil-works/pi-tui` `getImageDimensions`.
- Images are copied into the artifact directory (`image.<ext>`) and embedded as data URLs in HTML only.
- Clipboard paste remains a host/editor feature; the extension does not use private clipboard hooks.
- BMP conversion via Pi-Bolt's bundled Photon module is not part of the standalone package; unsupported formats are rejected with a clear message.

## Reporting

If you find a security issue, open a private security advisory on the GitHub repository or contact the maintainer rather than filing a public issue with exploit details.
