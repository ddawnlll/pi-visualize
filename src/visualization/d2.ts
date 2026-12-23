/**
 * D2 subset parser and Mermaid bridge. Supports the graph-oriented D2 syntax used for flowcharts:
 * nodes with labels, directed/undirected/bidirectional connections with labels, chained edges,
 * comments, and `direction: right|down|left|up`. Container braces are flattened; style/layout
 * properties are ignored. The parsed graph is shared by the native renderer and the SVG renderer.
 */

import { VISUALIZATION_LIMITS } from "./types.ts";

export type D2Direction = "right" | "down" | "left" | "up";
export type D2Arrow = "forward" | "both" | "none";

export interface D2Node {
	id: string;
	label: string;
}

export interface D2Edge {
	from: string;
	to: string;
	label?: string;
	arrow: D2Arrow;
}

export interface D2Graph {
	direction: D2Direction;
	nodes: D2Node[];
	edges: D2Edge[];
	warnings: string[];
}

function stripLineComment(line: string): string {
	let inQuotes = false;
	let escaped = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i]!;
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (!inQuotes && ch === "#") return line.slice(0, i);
	}
	return line;
}

function flattenBlocks(source: string): string {
	let out = "";
	let inQuotes = false;
	let escaped = false;
	for (const ch of source) {
		if (escaped) {
			out += ch;
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			out += ch;
			escaped = true;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			out += ch;
			continue;
		}
		if (!inQuotes && (ch === "{" || ch === "}")) out += ";";
		else out += ch;
	}
	return out;
}

function splitOutsideQuotes(text: string, separator: string | RegExp): string[] {
	if (separator instanceof RegExp) {
		const parts: string[] = [];
		let inQuotes = false;
		let escaped = false;
		let start = 0;
		let i = 0;
		while (i < text.length) {
			const ch = text[i]!;
			if (escaped) {
				escaped = false;
				i++;
				continue;
			}
			if (ch === "\\") {
				escaped = true;
				i++;
				continue;
			}
			if (ch === '"') {
				inQuotes = !inQuotes;
				i++;
				continue;
			}
			if (!inQuotes) {
				const match = separator.exec(text.slice(i));
				if (match && match.index === 0) {
					parts.push(text.slice(start, i));
					start = i + match[0].length;
					i = start;
					continue;
				}
			}
			i++;
		}
		parts.push(text.slice(start));
		return parts;
	}
	const parts: string[] = [];
	let inQuotes = false;
	let escaped = false;
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (!inQuotes && ch === separator) {
			parts.push(text.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(text.slice(start));
	return parts;
}

function unquote(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
		return trimmed
			.slice(1, -1)
			.replace(/\\n/g, " ")
			.replace(/\\"/g, '"')
			.replace(/\\\\/g, "\\")
			.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
			.replace(/\s+/g, " ")
			.trim();
	}
	return trimmed
		.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function splitColon(statement: string): { left: string; right: string } | undefined {
	let inQuotes = false;
	let escaped = false;
	for (let i = 0; i < statement.length; i++) {
		const ch = statement[i]!;
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (!inQuotes && ch === ":") {
			return { left: statement.slice(0, i).trim(), right: statement.slice(i + 1).trim() };
		}
	}
	return undefined;
}

function splitArrowChain(statement: string): { parts: string[]; operators: string[] } | undefined {
	const parts: string[] = [];
	const operators: string[] = [];
	let inQuotes = false;
	let escaped = false;
	let start = 0;
	for (let i = 0; i < statement.length; i++) {
		const ch = statement[i]!;
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (inQuotes) continue;
		const operator = ["<->", "->", "<-", "--"].find((candidate) => statement.startsWith(candidate, i));
		if (!operator) continue;
		parts.push(statement.slice(start, i));
		operators.push(operator);
		i += operator.length - 1;
		start = i + 1;
	}
	if (operators.length === 0) return undefined;
	parts.push(statement.slice(start));
	if (parts.some((part) => part.trim().length === 0)) return undefined;
	return { parts, operators };
}

function cleanId(value: string): string {
	return unquote(value)
		.replace(/[^\w .:/-]/g, "")
		.trim()
		.slice(0, 80);
}

const DIRECTION_PATTERN = /^direction\s*:\s*(right|down|left|up)\b/i;
const PROPERTY_PATTERN = /^[^:]+?\.[A-Za-z_][\w.-]*\s*:/;

/** Parse a graph-oriented D2 subset into nodes and edges. */
export function parseD2(source: string): D2Graph {
	const graph: D2Graph = { direction: "down", nodes: [], edges: [], warnings: [] };
	const nodeById = new Map<string, D2Node>();
	let limitWarned = false;

	const ensureNode = (rawId: string, label?: string): string | undefined => {
		const id = cleanId(rawId);
		if (!id) return undefined;
		const existing = nodeById.get(id);
		if (existing) {
			if (label !== undefined && label.length > 0) existing.label = label;
			return id;
		}
		if (graph.nodes.length >= VISUALIZATION_LIMITS.maxDiagramNodes) {
			if (!limitWarned) {
				limitWarned = true;
				graph.warnings.push(`D2 diagram truncated at ${VISUALIZATION_LIMITS.maxDiagramNodes} nodes.`);
			}
			return undefined;
		}
		const node: D2Node = { id, label: label && label.length > 0 ? label : id };
		nodeById.set(id, node);
		graph.nodes.push(node);
		return id;
	};

	const addEdge = (from: string, to: string, arrow: D2Arrow): D2Edge | undefined => {
		if (graph.edges.length >= VISUALIZATION_LIMITS.maxDiagramEdges) {
			if (!limitWarned) {
				limitWarned = true;
				graph.warnings.push(`D2 diagram truncated at ${VISUALIZATION_LIMITS.maxDiagramEdges} edges.`);
			}
			return undefined;
		}
		const edge: D2Edge = { from, to, arrow };
		graph.edges.push(edge);
		return edge;
	};

	const statements = splitOutsideQuotes(
		flattenBlocks(source.replace(/\r\n?/g, "\n").split("\n").map(stripLineComment).join("\n")),
		/[;\n]/,
	);
	for (const rawStatement of statements) {
		const statement = rawStatement.trim();
		if (!statement) continue;
		const direction = DIRECTION_PATTERN.exec(statement);
		if (direction) {
			graph.direction = direction[1]!.toLowerCase() as D2Direction;
			continue;
		}
		if (PROPERTY_PATTERN.test(statement) || /^(?:style|classes|vars|near|label|shape)\s*:/i.test(statement)) continue;
		const chain = splitArrowChain(statement);
		if (chain) {
			let prevId: string | undefined;
			let lastEdge: D2Edge | undefined;
			for (let index = 0; index < chain.parts.length; index++) {
				const part = chain.parts[index]!.trim();
				const isLast = index === chain.parts.length - 1;
				const split = splitColon(part);
				const nodeIdRaw = split ? split.left : part;
				const right = split ? unquote(split.right) : "";
				const id = ensureNode(nodeIdRaw, !isLast && right ? right : undefined);
				if (!id) {
					prevId = undefined;
					continue;
				}
				if (prevId !== undefined) {
					const operator = chain.operators[index - 1];
					if (operator === "<-") lastEdge = addEdge(id, prevId, "forward");
					else if (operator === "<->") lastEdge = addEdge(prevId, id, "both");
					else if (operator === "--") lastEdge = addEdge(prevId, id, "none");
					else lastEdge = addEdge(prevId, id, "forward");
				}
				prevId = id;
				if (isLast && right && lastEdge) lastEdge.label = right;
			}
			continue;
		}
		const split = splitColon(statement);
		if (split) {
			const label = unquote(split.right);
			if (!label) continue;
			ensureNode(split.left, label);
			continue;
		}
		ensureNode(statement);
	}
	if (graph.nodes.length === 0) throw new Error("D2 source defines no nodes.");
	return graph;
}

function mermaidText(value: string): string {
	return value.replace(/"/g, "'").replace(/\|/g, "/").replace(/\s+/g, " ").trim();
}

const MERMAID_DIRECTIONS: Record<D2Direction, string> = {
	right: "LR",
	down: "TD",
	left: "RL",
	up: "BT",
};

/** Convert a parsed D2 graph into Mermaid flowchart source for the Unicode renderer. */
export function d2ToMermaid(graph: D2Graph): string {
	const ids = new Map<string, string>();
	const lines: string[] = [`flowchart ${MERMAID_DIRECTIONS[graph.direction]}`];
	graph.nodes.forEach((node, index) => {
		const alias = `n${index}`;
		ids.set(node.id, alias);
		lines.push(`  ${alias}["${mermaidText(node.label)}"]`);
	});
	for (const edge of graph.edges) {
		const from = ids.get(edge.from);
		const to = ids.get(edge.to);
		if (!from || !to) continue;
		const text = edge.label ? mermaidText(edge.label) : "";
		if (edge.arrow === "none") {
			lines.push(text ? `  ${from} ---|"${text}"| ${to}` : `  ${from} --- ${to}`);
		} else if (edge.arrow === "both") {
			lines.push(text ? `  ${from} <-->|"${text}"| ${to}` : `  ${from} <--> ${to}`);
		} else {
			lines.push(text ? `  ${from} -->|"${text}"| ${to}` : `  ${from} --> ${to}`);
		}
	}
	return lines.join("\n");
}
