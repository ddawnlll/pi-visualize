/** Persisted data shapes for the built-in visualize extension. */

import type { VisualizationArtifactSummary } from "../visualization/types.ts";

export const VISUALIZE_TOOL_NAME = "visualize";
export const VISUALIZE_COMMAND_NAME = "viz";
export const VISUALIZE_ENTRY_TYPE = "rich-viz-artifact";

export interface VisualizationToolDetails {
	schemaVersion: 1;
	status: "rendering" | "ready" | "error";
	artifact?: VisualizationArtifactSummary;
	preview?: string;
	warnings?: string[];
	error?: string;
}

export interface VisualizationEntryData {
	schemaVersion: 1;
	artifact: VisualizationArtifactSummary;
	preview?: string;
	warnings?: string[];
}
