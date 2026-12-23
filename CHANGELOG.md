# Changelog

All notable changes to this project are documented here.

## [0.1.0] - 2026-12-23

### Added

- Standalone Pi extension package with `visualize` tool, streaming Markdown visualization fences, automatic detection with `rich-viz-artifact` entries, and `/viz list|show|open|help`.
- Native Unicode renderers for tables, bar/line charts, progress bars, Mermaid, D2 graph subset, LaTeX, and SVG/HTML/image fallbacks.
- Self-contained browser HTML/SVG artifacts with strict CSP, allowlist sanitizer, and hard resource limits.
- Session artifact store (`manifest.json`, original source, native text, HTML, image bytes) with validated ids and shell-free browser launcher.
- Tests, reproducible comparison/browser capture generator, microbenchmark, documentation, and static GitHub Pages site.
