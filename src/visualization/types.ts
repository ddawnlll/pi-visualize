/**
 * Typed schema, limits, and shared result types for Pi-Bolt's rich visualization engine.
 * The engine is independent of the conversation renderer: extensions, tools, and Markdown
 * transformers consume the same specs, native renderer, HTML renderer, and artifact store.
 */

export const VISUALIZATION_SCHEMA_VERSION = 1 as const;

export const VISUALIZATION_KINDS = [
	"table",
	"chart",
	"progress",
	"mermaid",
	"d2",
	"latex",
	"svg",
	"html",
	"image",
] as const;

export type VisualizationKind = (typeof VISUALIZATION_KINDS)[number];

export const CHART_TYPES = ["bar", "line"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export interface VisualizationOptions {
	chartType?: ChartType;
	/** Default maximum for progress values that do not carry their own max. */
	max?: number;
	/** Alternative text for image artifacts. */
	imageAlt?: string;
}

export interface VisualizationInput {
	kind: VisualizationKind;
	/** Original source. Text for every kind except image, which accepts a path or data: URL. */
	source: string;
	title?: string;
	options?: VisualizationOptions;
}

export interface ArtifactStats {
	bytes: number;
	rows?: number;
	columns?: number;
	points?: number;
	series?: number;
	items?: number;
	nodes?: number;
	edges?: number;
	width?: number;
	height?: number;
}

export interface ArtifactFiles {
	manifest: string;
	source: string;
	html: string;
	text: string;
	image?: string;
}

export interface VisualizationArtifact {
	schemaVersion: typeof VISUALIZATION_SCHEMA_VERSION;
	id: string;
	kind: VisualizationKind;
	title: string;
	source: string;
	options: VisualizationOptions;
	sessionId: string;
	cwd: string;
	createdAt: string;
	sourceHash: string;
	files: ArtifactFiles;
	warnings: string[];
	stats: ArtifactStats;
}

/** Persisted in tool results and custom entries; includes absolute paths for /viz and the browser. */
export interface VisualizationArtifactSummary {
	id: string;
	kind: VisualizationKind;
	title: string;
	createdAt: string;
	sourceHash: string;
	files: ArtifactFiles;
	warnings: string[];
	stats: ArtifactStats;
	directory: string;
	manifestPath: string;
	sourcePath: string;
	htmlPath: string;
	textPath: string;
	imagePath?: string;
}

export interface ResolvedImage {
	data: string;
	mimeType: string;
	width?: number;
	height?: number;
	widthPx?: number;
	heightPx?: number;
	source: string;
}

export interface NativeRenderResult {
	text: string;
	warnings: string[];
	stats: ArtifactStats;
	/** False when a diagram/math block needs more columns than the requested width. */
	fits: boolean;
}

export interface BrowserRenderResult {
	html: string;
	warnings: string[];
	stats: ArtifactStats;
}

export interface VisualizationRenderResult {
	native: NativeRenderResult;
	browser: BrowserRenderResult;
	image?: ResolvedImage;
}

export const VISUALIZATION_LIMITS = {
	/** Maximum UTF-8 bytes of source for text-based kinds. */
	maxSourceBytes: 128 * 1024,
	/** Maximum bytes of a local image file or decoded data URL. */
	maxImageBytes: 1024 * 1024,
	/** Maximum UTF-8 bytes of an image data: URL before decoding. */
	maxImageSourceBytes: 2 * 1024 * 1024,
	/** Maximum UTF-8 bytes of a generated HTML wrapper. */
	maxHtmlBytes: 512 * 1024,
	/** Maximum characters kept in native rendered text. */
	maxNativeTextChars: 32 * 1024,
	/** Maximum characters kept in a persisted tool/entry preview. */
	maxPreviewChars: 16 * 1024,
	/** Maximum stored bytes per artifact (manifest, source, html, text, image). */
	maxStoredFileBytes: 2 * 1024 * 1024,
	maxTableRows: 200,
	maxTableColumns: 24,
	maxTableCellChars: 120,
	maxChartPoints: 200,
	maxChartSeries: 8,
	maxProgressItems: 50,
	maxProgressLabelChars: 80,
	maxProgressBarWidth: 40,
	maxDiagramNodes: 80,
	maxDiagramEdges: 160,
	maxArtifactsPerMessage: 4,
	maxArtifactsPerSession: 100,
	maxSessionStoreBytes: 20 * 1024 * 1024,
	maxTitleChars: 120,
	maxSourcePreviewLines: 24,
	maxSvgDimension: 4096,
} as const;

export function defaultTitle(kind: VisualizationKind): string {
	switch (kind) {
		case "table":
			return "Table";
		case "chart":
			return "Chart";
		case "progress":
			return "Progress";
		case "mermaid":
			return "Mermaid diagram";
		case "d2":
			return "D2 diagram";
		case "latex":
			return "LaTeX formula";
		case "svg":
			return "SVG graphic";
		case "html":
			return "HTML graphic";
		case "image":
			return "Image";
	}
}

export function normalizeTitle(title: string | undefined, kind: VisualizationKind): string {
	const clean = (title ?? "")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	const value = clean || defaultTitle(kind);
	return value.length > VISUALIZATION_LIMITS.maxTitleChars
		? `${value.slice(0, VISUALIZATION_LIMITS.maxTitleChars - 1)}…`
		: value;
}

export function isVisualizationKind(value: string): value is VisualizationKind {
	return (VISUALIZATION_KINDS as readonly string[]).includes(value);
}

export function isChartType(value: string): value is ChartType {
	return (CHART_TYPES as readonly string[]).includes(value);
}
