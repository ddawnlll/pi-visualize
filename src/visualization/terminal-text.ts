/**
 * Terminal text sanitization shared by the extension and standalone helpers.
 * Pi-Bolt's fork exports sanitizeTerminalText from pi-tui, but the published Pi package does
 * not, so the extension carries the same conservative ANSI/control-sequence stripping locally.
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const TERMINAL_SEQUENCE_GLOBAL =
	/\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\x1b[\]PX^_][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)|\x1b[\x20-\x2f]*[\x30-\x4f\x51-\x57\x59\x5a\x5c\x60-\x7e]|\r(?!\n)|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

/** Remove escape sequences and C0/C1 controls while keeping newlines and tabs. */
export function sanitizeTerminalText(text: string): string {
	TERMINAL_SEQUENCE_GLOBAL.lastIndex = 0;
	if (!TERMINAL_SEQUENCE_GLOBAL.test(text)) return text;
	TERMINAL_SEQUENCE_GLOBAL.lastIndex = 0;
	return text.replace(TERMINAL_SEQUENCE_GLOBAL, (match) => (match === "\r" ? "\n" : ""));
}

/** Streaming-friendly prefix check kept local for hosts that do not export pi-tui's helper. */
export function startsWithText(text: string, prefix: string): boolean {
	return text.length >= prefix.length && text.startsWith(prefix);
}

/**
 * Truncate plain terminal text to a visible width. Published pi-tui versions decorate the
 * ellipsis of truncated plain strings with SGR resets; strip those so native previews and saved
 * text artifacts stay plain Unicode.
 */
export function truncatePlainToWidth(text: string, maxWidth: number, ellipsis = "…"): string {
	if (maxWidth <= 0) return "";
	if (visibleWidth(text) <= maxWidth) return text;
	const truncated = truncateToWidth(text, maxWidth, ellipsis);
	return truncated.includes("\x1b") ? sanitizeTerminalText(truncated) : truncated;
}
