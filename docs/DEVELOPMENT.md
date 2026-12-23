# Development

## Requirements

- Node.js 22.19 or newer (the tests run on Node 26 as well).
- Chrome, Chromium, or Edge for regenerating comparison screenshots (`npm run capture`; set `CHROME_PATH` if it is not found automatically).

## Setup

```bash
npm install --ignore-scripts
npm run verify
```

`npm run verify` runs TypeScript typecheck, Vitest tests, and `tsc` build to `dist/`.

## Scripts

| Script | Purpose |
|---|---|
| `npm test` | Run Vitest unit/integration tests |
| `npm run typecheck` | TypeScript no-emit check (source + tests) |
| `npm run build` | Compile `src/` to `dist/` |
| `npm run verify` | typecheck + test + build |
| `npm run bench` | Build, run benchmark, write `docs/benchmarks.json` |
| `npm run capture` | Build, generate comparison/browser PNGs and sample HTML artifacts under `docs/assets/` |
| `npm run site` | Build, generate static GitHub Pages site in `site/` |
| `npm pack --dry-run` | Inspect the publishable package contents |

## Tests

- `test/visualization.test.ts` — parsers/caps, native renderers, HTML/CSP, sanitizer/XSS, automatic detection, streaming transformer, artifact store, limits/path safety, image handling, browser launcher, pack/size checks.
- `test/extension.test.ts` — fake public extension API registration, tool execution/update/error/image paths, auto-detection entries and dedup, `/viz`, TUI renderer call/result/entry cards at collapsed/expanded/narrow widths.
- `test/public-loader.test.ts` — loads `src/extension/index.ts` through upstream `@earendil-works/pi-coding-agent`'s public `discoverAndLoadExtensions`.

## Captures and site

`npm run capture` writes:

- `docs/assets/before-after-*.png` and `before-after.png` — real native renderer output vs raw Markdown/source rendered in a comparison sheet; screenshot via headless Chrome/Edge.
- `docs/assets/browser-*.png` — screenshots of real generated HTML artifacts.
- `docs/assets/artifacts/*.html` — the generated self-contained artifacts, linked from docs/site.
- `docs/assets/captures.json` — manifest used by the site builder.

`npm run site` converts README + `docs/*.md` with `marked`, wraps them in the shared layout/CSS, copies `docs/assets/` to `site/assets/`, and writes `site/index.html` with the feature table, comparison gallery, browser screenshots, benchmark table from `docs/benchmarks.json`, and install snippets. GitHub Actions runs `npm ci`, `npm run verify`, `npm run site`, then deploys `site/` using `actions/configure-pages`, `actions/upload-pages-artifact`, and `actions/deploy-pages`.

## Public API compatibility

The standalone package avoids Pi-Bolt-only APIs:

- Public types/components come from `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `@earendil-works/pi-ai`, and `typebox`, declared as peer dependencies.
- `lovely-mermaid` is a normal runtime dependency with a static import.
- Local helpers replace Pi-Bolt-fork-only exports (`sanitizeTerminalText`, `startsWithText`, image process/conversion utilities).
- No import may point outside `src/` except public package names or Node built-ins. Verify with:

```bash
rg -n "\.\./\.\./|core/extensions|modes/interactive|src/utils|src/config" src
```

- To smoke-test loading through upstream Pi's loader:

```bash
node --input-type=module -e "import { discoverAndLoadExtensions, createEventBus } from '@earendil-works/pi-coding-agent'; const r = await discoverAndLoadExtensions(['./src/extension/index.ts'], process.cwd(), process.cwd() + '/.tmp-agent', createEventBus()); console.log(r.errors, r.extensions.map(e => [...e.tools.keys()]));"
```

## Manual check in Pi / Pi-Bolt

```bash
# local checkout without installing
pi -e ./path/to/pi-visualize
# or
pi-bolt -e ./path/to/pi-visualize
```

Inside the session run `/viz help`; then ask the model to use `visualize` or include a `chart`/`d2`/`latex`/`progress` fence. `/viz list`, `/viz show`, and `/viz open` inspect the saved artifacts.

## Publishing

The GitHub repository is public under `ddawnlll/pi-visualize`. Publishing updates:

```bash
git status
npm run verify
npm run capture
npm run site
git add .
git commit -m "docs: refresh comparison captures"
git push
```

GitHub Pages deploys from `.github/workflows/pages.yml` on pushes to `main`. The package is installable directly from Git without an npm release:

```bash
pi install git:github.com/ddawnlll/pi-visualize
```

An npm publish is intentionally out of scope for this goal; the `package.json` is already pack-ready if that changes.
