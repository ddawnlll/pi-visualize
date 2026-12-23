/**
 * Safe HTML/SVG sanitization for model-written visualizations. Output is rebuilt from an
 * allowlist of inert tags and attributes; scripts, event handlers, forms, embedded documents,
 * and non-image URLs are removed. Generated HTML artifacts additionally carry a strict CSP
 * and never load external resources or execute scripts.
 */

const HTML_ALLOWED_TAGS = new Set([
	"a",
	"b",
	"blockquote",
	"br",
	"caption",
	"code",
	"col",
	"colgroup",
	"dd",
	"del",
	"details",
	"div",
	"dl",
	"dt",
	"em",
	"figcaption",
	"figure",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"hr",
	"i",
	"img",
	"ins",
	"kbd",
	"li",
	"mark",
	"ol",
	"p",
	"pre",
	"s",
	"small",
	"span",
	"strong",
	"sub",
	"summary",
	"sup",
	"table",
	"tbody",
	"td",
	"tfoot",
	"th",
	"thead",
	"tr",
	"u",
	"ul",
	"wbr",
]);

const HTML_VOID_TAGS = new Set(["br", "col", "hr", "img", "wbr"]);
const HTML_DROP_CONTENT_TAGS = new Set([
	"script",
	"style",
	"iframe",
	"frame",
	"frameset",
	"object",
	"embed",
	"applet",
	"svg",
	"math",
	"template",
	"noscript",
	"textarea",
	"title",
	"xmp",
	"plaintext",
	"noembed",
	"noframes",
	"form",
	"input",
	"button",
	"select",
	"option",
	"optgroup",
	"video",
	"audio",
	"source",
	"track",
	"canvas",
	"link",
	"meta",
	"base",
]);

const SVG_ALLOWED_TAGS = new Set([
	"svg",
	"g",
	"defs",
	"title",
	"desc",
	"rect",
	"circle",
	"ellipse",
	"line",
	"polyline",
	"polygon",
	"path",
	"text",
	"tspan",
	"lineargradient",
	"radialgradient",
	"stop",
	"clippath",
	"mask",
	"pattern",
	"marker",
]);

const SVG_VOID_TAGS = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "stop"]);
const SVG_DROP_CONTENT_TAGS = new Set([
	"script",
	"style",
	"foreignobject",
	"iframe",
	"object",
	"embed",
	"audio",
	"video",
	"canvas",
	"animate",
	"animatemotion",
	"animatetransform",
	"set",
	"use",
	"image",
	"a",
	"switch",
]);

const STYLE_PROPERTIES = new Set([
	"align-items",
	"background",
	"background-color",
	"border",
	"border-bottom",
	"border-collapse",
	"border-color",
	"border-left",
	"border-radius",
	"border-right",
	"border-spacing",
	"border-style",
	"border-top",
	"border-width",
	"box-sizing",
	"color",
	"display",
	"flex",
	"flex-direction",
	"flex-wrap",
	"font-family",
	"font-size",
	"font-style",
	"font-weight",
	"gap",
	"grid-template-columns",
	"height",
	"justify-content",
	"line-height",
	"margin",
	"margin-bottom",
	"margin-left",
	"margin-right",
	"margin-top",
	"max-height",
	"max-width",
	"min-height",
	"min-width",
	"opacity",
	"overflow",
	"padding",
	"padding-bottom",
	"padding-left",
	"padding-right",
	"padding-top",
	"text-align",
	"text-decoration",
	"text-overflow",
	"white-space",
	"width",
]);

export function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

export function escapeHtmlAttribute(text: string): string {
	return escapeHtml(text).replace(/\r/g, "&#13;").replace(/\n/g, "&#10;");
}

function sanitizeStyleValue(value: string): string | undefined {
	const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
	if (!cleaned || cleaned.length > 200) return undefined;
	if (/url\s*\(|expression\s*\(|javascript\s*:|@import|behavior\s*:|-moz-binding|\\/i.test(cleaned)) return undefined;
	return cleaned;
}

export function sanitizeStyleAttribute(css: string): string | undefined {
	const declarations: string[] = [];
	for (const piece of css.split(";")) {
		const colon = piece.indexOf(":");
		if (colon <= 0) continue;
		const property = piece.slice(0, colon).trim().toLowerCase();
		if (!STYLE_PROPERTIES.has(property)) continue;
		const value = sanitizeStyleValue(piece.slice(colon + 1));
		if (value === undefined) continue;
		declarations.push(`${property}: ${value}`);
	}
	return declarations.length > 0 ? declarations.join("; ") : undefined;
}

function isSafeHref(value: string): boolean {
	const text = value.trim();
	if (!text || /[\u0000-\u001f\u007f-\u009f]/.test(text)) return false;
	return /^(https?:|mailto:|#|\.\/|\.\.\/|\/(?!\/))/i.test(text) && !/^javascript:/i.test(text);
}

function isSafeImageDataUrl(value: string): boolean {
	const text = value.trim();
	if (!/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(text)) return false;
	return text.length <= 1_500_000;
}

function sanitizeAttributeValue(tag: string, name: string, value: string): string | undefined {
	if (/^on/i.test(name)) return undefined;
	if (name === "class") {
		const cleaned = value
			.trim()
			.replace(/[^A-Za-z0-9 _.:-]/g, "")
			.slice(0, 120);
		return cleaned || undefined;
	}
	if (name === "id") {
		const cleaned = value
			.trim()
			.replace(/[^A-Za-z0-9 _.:-]/g, "")
			.slice(0, 120);
		return cleaned || undefined;
	}
	if (name === "title") return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, 500);
	if (name === "style") return sanitizeStyleAttribute(value);
	if (name === "align") return /^(left|center|right)$/i.test(value.trim()) ? value.trim().toLowerCase() : undefined;
	if (name === "colspan" || name === "rowspan") {
		if (!/^\d{1,3}$/.test(value.trim())) return undefined;
		const number = Number(value);
		return number >= 1 && number <= 100 ? String(number) : undefined;
	}
	if (name === "open") return "";
	if (name === "href" && tag === "a") return isSafeHref(value) ? value.trim() : undefined;
	if (tag === "img") {
		if (name === "src") {
			const cleaned = value.trim().replace(/\s+/g, "");
			return isSafeImageDataUrl(cleaned) ? cleaned : undefined;
		}
		if (name === "alt") return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, 500);
		if (name === "width" || name === "height") {
			if (!/^\d{1,4}$/.test(value.trim())) return undefined;
			const number = Number(value);
			return number >= 1 && number <= 4096 ? String(number) : undefined;
		}
	}
	// SVG presentation attributes.
	if (tag === "svg" || SVG_ALLOWED_TAGS.has(tag)) {
		if (name === "viewbox") return /^[-+]?[\d.\s,]+$/.test(value.trim()) ? value.trim() : undefined;
		if (name === "xmlns" && value.trim() === "http://www.w3.org/2000/svg") return value.trim();
		if (
			[
				"x",
				"y",
				"x1",
				"y1",
				"x2",
				"y2",
				"cx",
				"cy",
				"r",
				"rx",
				"ry",
				"width",
				"height",
				"stroke-width",
				"stroke-dasharray",
				"opacity",
				"fill-opacity",
				"stroke-opacity",
				"font-size",
				"offset",
				"stop-opacity",
			].includes(name)
		) {
			return /^[\d.%\s,-]+$/.test(value.trim()) ? value.trim() : undefined;
		}
		if (name === "d" || name === "points") {
			return /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]+$/.test(value.trim()) ? value.trim() : undefined;
		}
		if (name === "transform") {
			return /^[A-Za-z0-9(),.\s-]+$/.test(value.trim()) ? value.trim() : undefined;
		}
		if (name === "fill" || name === "stroke") {
			const cleaned = value.trim();
			if (/^[#(),.%\w\s-]+$/.test(cleaned) && !/url\s*\(/i.test(cleaned)) return cleaned;
			return undefined;
		}
		if (name === "font-family") return value.replace(/[^A-Za-z0-9 ,.'"-]/g, "").slice(0, 120);
		if (name === "font-weight" || name === "text-anchor" || name === "dominant-baseline") {
			return /^[A-Za-z0-9\s-]+$/.test(value.trim()) ? value.trim() : undefined;
		}
		if (name === "fill-rule" || name === "clip-rule")
			return /^(nonzero|evenodd)$/i.test(value.trim()) ? value.trim() : undefined;
		if (name === "stroke-linecap" || name === "stroke-linejoin") {
			return /^(butt|round|square|miter|bevel)$/i.test(value.trim()) ? value.trim() : undefined;
		}
		if (name === "preserveaspectratio") {
			return /^[A-Za-z0-9\s]+$/.test(value.trim()) ? value.trim() : undefined;
		}
	}
	return undefined;
}

interface TagToken {
	name: string;
	closing: boolean;
	selfClosing: boolean;
	attributes: Array<{ name: string; value: string; hasValue: boolean }>;
}

function findTagEnd(source: string, start: number): number {
	let quote = "";
	for (let i = start; i < source.length; i++) {
		const ch = source[i]!;
		if (quote) {
			if (ch === quote) quote = "";
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === ">") {
			return i;
		}
	}
	return -1;
}

function parseTag(content: string): TagToken | undefined {
	let index = 0;
	const length = content.length;
	const skipSpace = () => {
		while (index < length && /\s/.test(content[index]!)) index++;
	};
	skipSpace();
	let closing = false;
	if (content[index] === "/") {
		closing = true;
		index++;
	}
	const nameStart = index;
	while (index < length && /[A-Za-z0-9:_-]/.test(content[index]!)) index++;
	if (index === nameStart) return undefined;
	const name = content.slice(nameStart, index).toLowerCase();
	if (closing) return { name, closing: true, selfClosing: false, attributes: [] };
	const attributes: TagToken["attributes"] = [];
	let selfClosing = false;
	while (index < length) {
		skipSpace();
		if (index >= length) break;
		if (content[index] === "/") {
			selfClosing = true;
			index++;
			continue;
		}
		const attrStart = index;
		while (index < length && !/\s|=|\//.test(content[index]!)) index++;
		if (index === attrStart) {
			index++;
			continue;
		}
		const attrName = content.slice(attrStart, index).toLowerCase();
		skipSpace();
		let hasValue = false;
		let value = "";
		if (content[index] === "=") {
			hasValue = true;
			index++;
			skipSpace();
			if (content[index] === '"' || content[index] === "'") {
				const quote = content[index]!;
				index++;
				const valueStart = index;
				while (index < length && content[index] !== quote) index++;
				value = content.slice(valueStart, index);
				if (content[index] === quote) index++;
			} else {
				const valueStart = index;
				while (index < length && !/\s/.test(content[index]!)) index++;
				value = content.slice(valueStart, index);
			}
		}
		attributes.push({ name: attrName, value, hasValue });
	}
	return { name, closing: false, selfClosing, attributes };
}

function findDroppedContentEnd(source: string, start: number, name: string): number {
	const openPattern = new RegExp(`<${name}(?:\\s|/?>|$)`, "gi");
	const closePattern = new RegExp(`</${name}\\s*>`, "gi");
	let depth = 1;
	let cursor = start;
	while (cursor < source.length) {
		openPattern.lastIndex = cursor;
		closePattern.lastIndex = cursor;
		const nextOpen = openPattern.exec(source);
		const nextClose = closePattern.exec(source);
		if (!nextClose) return source.length;
		if (nextOpen && nextOpen.index < nextClose.index) {
			depth++;
			cursor = nextOpen.index + nextOpen[0].length;
		} else {
			depth--;
			cursor = nextClose.index + nextClose[0].length;
			if (depth === 0) return cursor;
		}
	}
	return source.length;
}

interface MarkupSanitizerConfig {
	allowedTags: Set<string>;
	voidTags: Set<string>;
	dropContentTags: Set<string>;
	allowedAttribute: (tag: string, name: string) => boolean;
	label: string;
}

function sanitizeMarkup(source: string, config: MarkupSanitizerConfig): { html: string; warnings: string[] } {
	const warnings = new Set<string>();
	let output = "";
	let index = 0;
	while (index < source.length) {
		const lt = source.indexOf("<", index);
		if (lt === -1) {
			output += escapeHtml(source.slice(index));
			break;
		}
		if (lt > index) output += escapeHtml(source.slice(index, lt));
		if (source.startsWith("<!--", lt)) {
			const end = source.indexOf("-->", lt + 4);
			index = end === -1 ? source.length : end + 3;
			continue;
		}
		if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
			const end = source.indexOf(">", lt + 2);
			index = end === -1 ? source.length : end + 1;
			continue;
		}
		const next = source[lt + 1] ?? "";
		if (next !== "/" && !/[A-Za-z]/.test(next)) {
			output += "&lt;";
			index = lt + 1;
			continue;
		}
		const tagEnd = findTagEnd(source, lt + 1);
		if (tagEnd === -1) {
			output += escapeHtml(source.slice(lt));
			break;
		}
		const rawContent = source.slice(lt + 1, tagEnd);
		const parsed = parseTag(rawContent);
		index = tagEnd + 1;
		if (!parsed) {
			output += escapeHtml(source.slice(lt, index));
			continue;
		}
		if (parsed.closing) {
			if (config.allowedTags.has(parsed.name) && !config.voidTags.has(parsed.name)) output += `</${parsed.name}>`;
			continue;
		}
		if (config.dropContentTags.has(parsed.name)) {
			warnings.add(`Removed <${parsed.name}> element from ${config.label}.`);
			if (!parsed.selfClosing && !config.voidTags.has(parsed.name)) {
				index = findDroppedContentEnd(source, index, parsed.name);
			}
			continue;
		}
		if (!config.allowedTags.has(parsed.name)) {
			warnings.add(`Removed unsupported <${parsed.name}> tag from ${config.label}.`);
			continue;
		}
		const attributes: string[] = [];
		for (const attribute of parsed.attributes) {
			if (!config.allowedAttribute(parsed.name, attribute.name)) {
				if (
					/^on/i.test(attribute.name) ||
					attribute.name === "href" ||
					attribute.name === "src" ||
					attribute.name === "xlink:href"
				) {
					warnings.add(`Removed unsafe attribute "${attribute.name}" from ${config.label}.`);
				}
				continue;
			}
			if (attribute.name === "open") {
				attributes.push("open");
				continue;
			}
			if (!attribute.hasValue) continue;
			const value = sanitizeAttributeValue(parsed.name, attribute.name, attribute.value);
			if (value === undefined) {
				if (/^on/i.test(attribute.name) || attribute.name === "href" || attribute.name === "src") {
					warnings.add(`Removed unsafe attribute "${attribute.name}" from ${config.label}.`);
				}
				continue;
			}
			attributes.push(`${attribute.name}="${escapeHtmlAttribute(value)}"`);
		}
		if (config.voidTags.has(parsed.name)) {
			output += `<${parsed.name}${attributes.length > 0 ? ` ${attributes.join(" ")}` : ""}>`;
		} else {
			output += `<${parsed.name}${attributes.length > 0 ? ` ${attributes.join(" ")}` : ""}${parsed.selfClosing ? " /" : ""}>`;
		}
	}
	return { html: output, warnings: [...warnings] };
}

/** Sanitize model-written HTML fragment for inline display in an artifact page. */
export function sanitizeHtml(source: string): { html: string; warnings: string[] } {
	return sanitizeMarkup(source, {
		allowedTags: HTML_ALLOWED_TAGS,
		voidTags: HTML_VOID_TAGS,
		dropContentTags: HTML_DROP_CONTENT_TAGS,
		allowedAttribute: (tag, name) => {
			if (["class", "id", "title", "style"].includes(name)) return tag !== "img" || name !== "id";
			if (name === "open") return tag === "details";
			if (name === "align" || name === "colspan" || name === "rowspan")
				return ["table", "td", "th", "tr", "col"].includes(tag);
			if (name === "href") return tag === "a";
			if (tag === "img") return ["src", "alt", "width", "height"].includes(name);
			if (tag === "a") return ["href", "title"].includes(name);
			return false;
		},
		label: "HTML",
	});
}

/** Sanitize an SVG document and require an actual <svg> root. */
export function sanitizeSvg(source: string): { svg: string; warnings: string[] } {
	const sanitized = sanitizeMarkup(source, {
		allowedTags: SVG_ALLOWED_TAGS,
		voidTags: SVG_VOID_TAGS,
		dropContentTags: new Set([
			...SVG_DROP_CONTENT_TAGS,
			"style",
			"iframe",
			"object",
			"embed",
			"foreignobject",
			"audio",
			"video",
			"canvas",
			"noscript",
			"template",
			"textarea",
			"xmp",
			"plaintext",
			"noembed",
			"noframes",
			"form",
			"input",
			"button",
			"select",
			"option",
			"optgroup",
			"link",
			"meta",
			"base",
		]),
		allowedAttribute: (_tag, name) => {
			if (["class", "id", "style", "title"].includes(name)) return true;
			return name !== "href" && name !== "src" && name !== "xlink:href" && !name.startsWith("on");
		},
		label: "SVG",
	});
	if (!/^<svg\b/i.test(sanitized.html.trim())) {
		throw new Error("SVG source does not contain a safe <svg> root element.");
	}
	return { svg: sanitized.html, warnings: sanitized.warnings };
}

export function svgDimensions(svg: string): { width: number; height: number } | undefined {
	const tag = /<svg\b[^>]*>/i.exec(svg)?.[0];
	if (!tag) return undefined;
	const widthMatch = /\bwidth\s*=\s*["']\s*(\d+(?:\.\d+)?)/i.exec(tag);
	const heightMatch = /\bheight\s*=\s*["']\s*(\d+(?:\.\d+)?)/i.exec(tag);
	if (widthMatch && heightMatch) {
		return {
			width: Math.max(1, Math.min(4096, Math.round(Number(widthMatch[1])))),
			height: Math.max(1, Math.min(4096, Math.round(Number(heightMatch[1])))),
		};
	}
	const viewBox = /\bviewBox\s*=\s*["']\s*[-+\d.]+\s+[-+\d.]+\s+([\d.]+)\s+([\d.]+)/i.exec(tag);
	if (viewBox) {
		return {
			width: Math.max(1, Math.min(4096, Math.round(Number(viewBox[1])))),
			height: Math.max(1, Math.min(4096, Math.round(Number(viewBox[2])))),
		};
	}
	return undefined;
}
