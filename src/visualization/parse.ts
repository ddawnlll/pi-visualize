/**
 * Parsers for visualization data sources. They accept model-written JSON, CSV, and
 * Markdown/line formats at a clear trust boundary and enforce the shared size/row limits.
 */

import { type ChartType, isChartType, VISUALIZATION_LIMITS } from "./types.ts";

export interface ParsedTable {
	headers: string[];
	rows: string[][];
	truncated: boolean;
}

export interface ParsedChartSeries {
	name: string;
	values: Array<number | null>;
}

export interface ParsedChart {
	chartType: ChartType;
	labels: string[];
	series: ParsedChartSeries[];
	truncated: boolean;
}

export interface ParsedProgressItem {
	label: string;
	value: number;
	max: number;
}

export interface ParsedProgress {
	items: ParsedProgressItem[];
	truncated: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncateText(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

function stripInlineMarkdown(text: string): string {
	return text
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/(\*\*|__)(.*?)\1/g, "$2")
		.replace(/(^|[^\w*])\*([^*]+)\*(?!\w)/g, "$1$2")
		.replace(/(^|[^\w_])_([^_]+)_(?!\w)/g, "$1$2")
		.replace(/<br\s*\/?>/gi, " ");
}

export function cleanCell(value: unknown): string {
	let text: string;
	if (value === null || value === undefined) text = "";
	else if (typeof value === "string") text = value;
	else if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") text = String(value);
	else {
		try {
			text = JSON.stringify(value) ?? String(value);
		} catch {
			text = String(value);
		}
	}
	text = stripInlineMarkdown(text)
		.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return truncateText(text, VISUALIZATION_LIMITS.maxTableCellChars);
}

function toFiniteNumber(value: unknown, allowPercent = false): number | null {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (typeof value !== "string") return null;
	let text = value.trim();
	if (!text) return null;
	if (text.endsWith("%")) {
		if (!allowPercent) return null;
		text = text.slice(0, -1).trim();
	}
	text = text.replace(/,/g, "");
	if (!text || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(text)) return null;
	const parsed = Number(text);
	return Number.isFinite(parsed) ? parsed : null;
}

function tryJson(source: string): { value: unknown } | undefined {
	const trimmed = source.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
	try {
		return { value: JSON.parse(trimmed) as unknown };
	} catch (error) {
		throw new Error(`Invalid JSON source: ${error instanceof Error ? error.message : String(error)}`);
	}
}

function splitMarkdownRow(line: string): string[] {
	let text = line.trim();
	if (text.startsWith("|")) text = text.slice(1);
	if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
	const cells: string[] = [];
	let cell = "";
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === "\\" && text[i + 1] === "|") {
			cell += "|";
			i++;
		} else if (ch === "|") {
			cells.push(cleanCell(cell));
			cell = "";
		} else {
			cell += ch;
		}
	}
	cells.push(cleanCell(cell));
	return cells;
}

function isMarkdownSeparator(line: string): boolean {
	if (!line.includes("|") && !line.includes("-")) return false;
	const cells = splitMarkdownRow(line);
	return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function parseMarkdownTable(source: string): ParsedTable | undefined {
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	let start = 0;
	while (start < lines.length && !lines[start]!.trim()) start++;
	if (start + 1 >= lines.length) return undefined;
	if (!lines[start]!.includes("|") || !isMarkdownSeparator(lines[start + 1]!)) return undefined;
	const headers = splitMarkdownRow(lines[start]!);
	if (headers.length === 0) return undefined;
	const rows: string[][] = [];
	let truncated = false;
	for (let i = start + 2; i < lines.length; i++) {
		const line = lines[i]!;
		if (!line.trim()) break;
		if (!line.includes("|")) break;
		if (rows.length >= VISUALIZATION_LIMITS.maxTableRows) {
			truncated = true;
			continue;
		}
		const cells = splitMarkdownRow(line);
		if (cells.length > VISUALIZATION_LIMITS.maxTableColumns) truncated = true;
		const row = cells.slice(0, VISUALIZATION_LIMITS.maxTableColumns);
		while (row.length < headers.length) row.push("");
		rows.push(row.slice(0, headers.length));
	}
	if (headers.length > VISUALIZATION_LIMITS.maxTableColumns) truncated = true;
	return {
		headers: headers.slice(0, VISUALIZATION_LIMITS.maxTableColumns),
		rows,
		truncated,
	};
}

function chooseDelimiter(firstLine: string): string | undefined {
	const counts: Array<[string, number]> = [
		[",", 0],
		["\t", 0],
		[";", 0],
	];
	let inQuotes = false;
	for (let i = 0; i < firstLine.length; i++) {
		const ch = firstLine[i]!;
		if (ch === '"') {
			if (inQuotes && firstLine[i + 1] === '"') i++;
			else inQuotes = !inQuotes;
		} else if (!inQuotes) {
			for (const item of counts) if (item[0] === ch) item[1]++;
		}
	}
	counts.sort((a, b) => b[1] - a[1]);
	return counts[0]![1] > 0 ? counts[0]![0] : undefined;
}

function parseDelimited(
	source: string,
	delimiter: string,
	maxRows: number,
	maxColumns: number,
): {
	rows: string[][];
	truncated: boolean;
} {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let inQuotes = false;
	let truncated = false;
	let sourceIndex = 0;
	const pushCell = () => {
		row.push(cell);
		cell = "";
	};
	const pushRow = () => {
		pushCell();
		if (row.some((entry) => entry.length > 0)) {
			if (row.length > maxColumns) truncated = true;
			if (rows.length < maxRows) rows.push(row.slice(0, maxColumns));
			else truncated = true;
		}
		row = [];
	};
	while (sourceIndex < source.length) {
		const ch = source[sourceIndex]!;
		if (inQuotes) {
			if (ch === '"') {
				if (source[sourceIndex + 1] === '"') {
					cell += '"';
					sourceIndex += 2;
					continue;
				}
				inQuotes = false;
			} else {
				cell += ch;
			}
		} else if (ch === '"' && cell.length === 0) {
			inQuotes = true;
		} else if (ch === delimiter) {
			pushCell();
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && source[sourceIndex + 1] === "\n") sourceIndex++;
			pushRow();
		} else {
			cell += ch;
		}
		sourceIndex++;
	}
	if (cell.length > 0 || row.length > 0) pushRow();
	return { rows, truncated };
}

function parseDelimitedTable(source: string): ParsedTable | undefined {
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	const firstNonEmpty = lines.find((line) => line.trim().length > 0);
	if (!firstNonEmpty) return undefined;
	const delimiter = chooseDelimiter(firstNonEmpty);
	let parsed: { rows: string[][]; truncated: boolean };
	if (delimiter) {
		parsed = parseDelimited(
			source,
			delimiter,
			VISUALIZATION_LIMITS.maxTableRows + 1,
			VISUALIZATION_LIMITS.maxTableColumns,
		);
	} else {
		parsed = { rows: [], truncated: false };
		for (const line of lines) {
			if (!line.trim()) continue;
			const cells = line.trim().split(/\s+/);
			if (cells.length > VISUALIZATION_LIMITS.maxTableColumns) parsed.truncated = true;
			if (parsed.rows.length < VISUALIZATION_LIMITS.maxTableRows + 1) {
				parsed.rows.push(cells.slice(0, VISUALIZATION_LIMITS.maxTableColumns));
			} else {
				parsed.truncated = true;
			}
		}
	}
	if (parsed.rows.length === 0) return undefined;
	const [header, ...data] = parsed.rows;
	const headers = (header ?? []).map(cleanCell);
	if (headers.length === 0) return undefined;
	const rows = data.map((cells) => {
		const cleaned = cells.map(cleanCell);
		while (cleaned.length < headers.length) cleaned.push("");
		return cleaned.slice(0, headers.length);
	});
	return { headers, rows, truncated: parsed.truncated };
}

function tableFromJson(value: unknown): ParsedTable {
	let headers: string[] = [];
	let rawRows: unknown[] = [];
	let truncated = false;
	let headersProvided = false;
	if (Array.isArray(value)) {
		rawRows = value;
	} else if (isRecord(value)) {
		if (Array.isArray(value.headers)) {
			headers = value.headers.map(cleanCell);
			headersProvided = true;
		} else if (Array.isArray(value.columns)) {
			headers = value.columns.map(cleanCell);
			headersProvided = true;
		}
		if (Array.isArray(value.rows)) rawRows = value.rows;
		else if (Array.isArray(value.data)) rawRows = value.data;
		else if (Array.isArray(value.values)) rawRows = value.values;
		else throw new Error('Table JSON needs a "rows", "data", or "values" array.');
	} else {
		throw new Error("Table JSON must be an object or an array.");
	}
	if (rawRows.length === 0) throw new Error("Table source has no rows.");
	const allRecords = rawRows.filter(isRecord);
	const allArrays = rawRows.every(Array.isArray);
	if (allArrays) {
		const matrix = rawRows as unknown[][];
		if (!headersProvided) {
			headers = (matrix[0] ?? []).map(cleanCell);
			headersProvided = true;
			rawRows = matrix.slice(1);
		}
		const body = rawRows as unknown[][];
		if (body.length > VISUALIZATION_LIMITS.maxTableRows) truncated = true;
		if (headers.length > VISUALIZATION_LIMITS.maxTableColumns) truncated = true;
		if (headers.length === 0) throw new Error("Table source has no header row.");
		const rows = body.slice(0, VISUALIZATION_LIMITS.maxTableRows).map((row) => {
			const cells = Array.isArray(row) ? row : [];
			const cleaned = cells.slice(0, headers.length).map(cleanCell);
			while (cleaned.length < headers.length) cleaned.push("");
			return cleaned;
		});
		return {
			headers: headers.slice(0, VISUALIZATION_LIMITS.maxTableColumns),
			rows,
			truncated,
		};
	}
	if (allRecords.length > 0) {
		if (headers.length === 0) {
			const seen = new Set<string>();
			for (const record of allRecords) {
				for (const key of Object.keys(record)) {
					if (!seen.has(key)) seen.add(key);
					headers.push(cleanCell(key));
					if (headers.length >= VISUALIZATION_LIMITS.maxTableColumns) {
						truncated = true;
						break;
					}
				}
				if (headers.length >= VISUALIZATION_LIMITS.maxTableColumns) break;
			}
		}
		if (rawRows.length > VISUALIZATION_LIMITS.maxTableRows) truncated = true;
		const sourceKeys: string[] = [];
		for (const record of allRecords) {
			for (const key of Object.keys(record)) {
				if (!sourceKeys.includes(key)) sourceKeys.push(key);
				if (sourceKeys.length >= VISUALIZATION_LIMITS.maxTableColumns) break;
			}
			if (sourceKeys.length >= VISUALIZATION_LIMITS.maxTableColumns) break;
		}
		const rows = allRecords
			.slice(0, VISUALIZATION_LIMITS.maxTableRows)
			.map((record) => sourceKeys.map((key) => cleanCell(record[key])));
		return { headers, rows, truncated };
	}
	// Uniform primitives are accepted as a single column.
	const header = headers.length > 0 ? headers : ["Value"];
	if (rawRows.length > VISUALIZATION_LIMITS.maxTableRows) truncated = true;
	return {
		headers: header.slice(0, VISUALIZATION_LIMITS.maxTableColumns),
		rows: rawRows.slice(0, VISUALIZATION_LIMITS.maxTableRows).map((entry) => [cleanCell(entry)]),
		truncated,
	};
}

export function parseTableSource(source: string): ParsedTable {
	const json = tryJson(source);
	if (json) return tableFromJson(json.value);
	const markdown = parseMarkdownTable(source);
	if (markdown) return markdown;
	const delimited = parseDelimitedTable(source);
	if (delimited) return delimited;
	throw new Error("Could not parse table source as Markdown, CSV, or JSON.");
}

function labelsFromArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.map((entry) => cleanCell(entry));
}

function numericArray(value: unknown): Array<number | null> | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.map((entry) => toFiniteNumber(entry, true));
}

function finalizeChart(
	chartType: ChartType,
	rawLabels: string[] | undefined,
	rawSeries: ParsedChartSeries[],
	wasTruncated: boolean,
): ParsedChart {
	const series = rawSeries.filter((entry) => entry.values.length > 0).slice(0, VISUALIZATION_LIMITS.maxChartSeries);
	let truncated = wasTruncated || rawSeries.length > VISUALIZATION_LIMITS.maxChartSeries;
	if (series.length === 0) throw new Error("Chart source has no numeric values.");
	let points = 0;
	for (const entry of series) points = Math.max(points, entry.values.length);
	if (points > VISUALIZATION_LIMITS.maxChartPoints) truncated = true;
	points = Math.min(points, VISUALIZATION_LIMITS.maxChartPoints);
	if (points === 0) throw new Error("Chart source has no numeric values.");
	const labels: string[] = [];
	for (let i = 0; i < points; i++) {
		labels.push(rawLabels?.[i] || `Item ${i + 1}`);
	}
	const normalized = series.map((entry, index) => {
		const values = entry.values.slice(0, points);
		while (values.length < points) values.push(null);
		return { name: entry.name || `Series ${index + 1}`, values };
	});
	const hasValue = normalized.some((entry) => entry.values.some((value) => value !== null));
	if (!hasValue) throw new Error("Chart source has no numeric values.");
	return { chartType, labels, series: normalized, truncated };
}

function chartFromJson(value: unknown, forcedType?: ChartType): ParsedChart {
	let chartType: ChartType = forcedType ?? "bar";
	if (isRecord(value) && typeof value.type === "string") {
		if (!isChartType(value.type)) throw new Error(`Unsupported chart type "${value.type}". Use bar or line.`);
		chartType = forcedType ?? value.type;
	}
	const rawSeries: ParsedChartSeries[] = [];
	let rawLabels: string[] | undefined;
	const truncated = false;

	if (isRecord(value)) {
		rawLabels = labelsFromArray(value.labels);
		if (Array.isArray(value.series)) {
			for (let i = 0; i < value.series.length; i++) {
				const entry = value.series[i];
				if (!isRecord(entry)) continue;
				const values = numericArray(entry.values) ?? numericArray(entry.data);
				if (!values) continue;
				const name = cleanCell(entry.name ?? entry.label) || `Series ${i + 1}`;
				rawSeries.push({ name, values });
			}
		} else if (Array.isArray(value.values)) {
			rawSeries.push({
				name: cleanCell(value.name) || "Value",
				values: numericArray(value.values) ?? [],
			});
		} else if (Array.isArray(value.data)) {
			if (rawSeries.length === 0) {
				const entries = value.data;
				if (entries.every((entry) => typeof entry === "number" || typeof entry === "string")) {
					rawSeries.push({ name: cleanCell(value.name) || "Value", values: numericArray(entries) ?? [] });
					rawLabels ??= entries.map((_, index) => `Item ${index + 1}`);
				} else if (entries.every(isRecord)) {
					const records = entries as Record<string, unknown>[];
					const keys = Object.keys(records[0] ?? {});
					const labelKey = keys.find((key) => /^(label|name|x|key)$/i.test(key)) ?? keys[0];
					const numericKeys = keys.filter((key) => key !== labelKey);
					rawLabels = records.map((record) => cleanCell(record[labelKey]));
					for (const key of numericKeys) {
						const values = records.map((record) => toFiniteNumber(record[key], true));
						if (values.some((entry) => entry !== null)) rawSeries.push({ name: cleanCell(key), values });
					}
					if (rawSeries.length === 0 && labelKey) {
						rawSeries.push({
							name: "Value",
							values: records.map((record) => toFiniteNumber(record[labelKey], true)),
						});
					}
				} else if (entries.every(Array.isArray)) {
					const matrix = entries as unknown[][];
					rawLabels = matrix.map((row) => cleanCell(row[0]));
					const columns = Math.max(0, ...matrix.map((row) => row.length - 1));
					for (let column = 0; column < columns; column++) {
						rawSeries.push({
							name: `Series ${column + 1}`,
							values: matrix.map((row) => toFiniteNumber(row[column + 1], true)),
						});
					}
				}
			}
		}
		if (rawSeries.length === 0 && rawLabels === undefined) {
			const numericKeys = Object.keys(value).filter(
				(key) => !["type", "title", "labels", "name", "values", "series", "data"].includes(key),
			);
			const mapped: Record<string, number> = {};
			let count = 0;
			for (const key of numericKeys) {
				const parsed = toFiniteNumber(value[key], true);
				if (parsed !== null) {
					mapped[key] = parsed;
					count++;
				}
			}
			if (count > 0) {
				rawLabels = Object.keys(mapped);
				rawSeries.push({ name: "Value", values: Object.values(mapped) });
			}
		}
		return finalizeChart(chartType, rawLabels, rawSeries, truncated);
	}

	if (Array.isArray(value)) {
		if (value.every((entry) => typeof entry === "number" || typeof entry === "string")) {
			rawSeries.push({ name: "Value", values: numericArray(value) ?? [] });
			return finalizeChart(chartType, rawLabels, rawSeries, truncated);
		}
		if (value.every(isRecord)) {
			const records = value as Record<string, unknown>[];
			const keys = Object.keys(records[0] ?? {});
			const labelKey = keys.find((key) => /^(label|name|x|key)$/i.test(key)) ?? "label";
			rawLabels = records.map((record) => cleanCell(record[labelKey] ?? record.name ?? record.x));
			for (const key of keys) {
				if (key === labelKey) continue;
				const values = records.map((record) => toFiniteNumber(record[key], true));
				if (values.some((entry) => entry !== null)) {
					rawSeries.push({ name: cleanCell(key), values });
				}
			}
			if (rawSeries.length === 0) {
				const valueKey = keys.find((key) => /^(value|y|count)$/i.test(key)) ?? keys[1];
				if (valueKey) {
					rawSeries.push({
						name: "Value",
						values: records.map((record) => toFiniteNumber(record[valueKey], true)),
					});
				}
			}
			if (rawSeries.length === 0) {
				const pair = records.map((record) => toFiniteNumber(record[keys[0] ?? ""], true));
				if (pair.some((entry) => entry !== null)) {
					rawSeries.push({ name: "Value", values: pair });
					rawLabels = undefined;
				}
			}
			return finalizeChart(chartType, rawLabels, rawSeries, truncated);
		}
		// Array of pairs: [[label, value], ...] or arrays of series values.
		if (value.every(Array.isArray)) {
			const matrix = value as unknown[][];
			rawLabels = matrix.map((row) => cleanCell(row[0]));
			const columns = Math.max(0, ...matrix.map((row) => row.length - 1));
			for (let column = 0; column < columns; column++) {
				rawSeries.push({
					name: `Series ${column + 1}`,
					values: matrix.map((row) => toFiniteNumber(row[column + 1], true)),
				});
			}
			if (rawSeries.length === 0) {
				rawLabels = undefined;
				rawSeries.push({ name: "Value", values: matrix.map((row) => toFiniteNumber(row[0], true)) });
			}
			return finalizeChart(chartType, rawLabels, rawSeries, truncated);
		}
	}
	throw new Error("Unsupported chart JSON shape. Use { labels, values } or { labels, series }.");
}

function chartFromLines(source: string, forcedType?: ChartType): ParsedChart {
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	const first = lines.find((line) => line.trim().length > 0);
	if (!first) throw new Error("Chart source is empty.");
	const chartType = forcedType ?? "bar";
	const delimiter = chooseDelimiter(first);
	const rawSeries: ParsedChartSeries[] = [];
	const labels: string[] = [];
	let truncated = false;
	if (delimiter) {
		const parsed = parseDelimited(
			source,
			delimiter,
			VISUALIZATION_LIMITS.maxChartPoints + 1,
			VISUALIZATION_LIMITS.maxChartSeries + 1,
		);
		if (parsed.rows.length === 0) throw new Error("Chart source has no rows.");
		truncated = parsed.truncated;
		const firstRow = parsed.rows[0]!;
		const restNumeric = firstRow.slice(1).map((cell) => toFiniteNumber(cell, true));
		const hasHeader = restNumeric.some((value) => value === null) || firstRow.length < 2;
		const seriesNames = hasHeader
			? firstRow.slice(1).map(cleanCell)
			: firstRow.slice(1).map((_, index) => `Series ${index + 1}`);
		const rows = hasHeader ? parsed.rows.slice(1) : parsed.rows;
		const count = Math.max(0, ...rows.map((row) => row.length - 1));
		for (let column = 0; column < Math.min(count, VISUALIZATION_LIMITS.maxChartSeries); column++) {
			rawSeries.push({
				name: seriesNames[column] || `Series ${column + 1}`,
				values: rows.map((row) => toFiniteNumber(row[column + 1], true)),
			});
		}
		for (const row of rows.slice(0, VISUALIZATION_LIMITS.maxChartPoints)) {
			labels.push(cleanCell(row[0]) || `Item ${labels.length + 1}`);
		}
		if (rows.length > VISUALIZATION_LIMITS.maxChartPoints) truncated = true;
		return finalizeChart(chartType, labels, rawSeries, truncated);
	}

	const rows: Array<{ label: string; values: Array<number | null> }> = [];
	for (const line of lines) {
		const text = line.trim();
		if (!text) continue;
		let label = "";
		let valueText = "";
		const colon = text.search(/[:=]/);
		if (colon > 0) {
			label = cleanCell(text.slice(0, colon));
			valueText = text.slice(colon + 1);
		} else {
			const match = /^(.*?)\s+([-+]?\d[\d,]*(?:\.\d+)?%?(?:\s+[-+]?\d[\d,]*(?:\.\d+)?%?)*)$/.exec(text);
			if (match) {
				label = cleanCell(match[1]);
				valueText = match[2]!;
			}
		}
		if (!label) continue;
		const values = valueText
			.split(/[,\s]+/)
			.filter((part) => part.length > 0)
			.map((part) => toFiniteNumber(part, true));
		if (values.length === 0 || values.every((value) => value === null)) continue;
		rows.push({ label, values });
		if (rows.length > VISUALIZATION_LIMITS.maxChartPoints) {
			truncated = true;
			break;
		}
	}
	if (rows.length === 0) throw new Error("Could not parse chart source as CSV, JSON, or label/value lines.");
	const count = Math.max(...rows.map((row) => row.values.length));
	for (let index = 0; index < Math.min(count, VISUALIZATION_LIMITS.maxChartSeries); index++) {
		rawSeries.push({
			name: count === 1 ? "Value" : `Series ${index + 1}`,
			values: rows.map((row) => row.values[index] ?? null),
		});
	}
	return finalizeChart(
		chartType,
		rows.map((row) => row.label),
		rawSeries,
		truncated,
	);
}

export function parseChartSource(source: string, forcedType?: ChartType): ParsedChart {
	const json = tryJson(source);
	if (json) return chartFromJson(json.value, forcedType);
	return chartFromLines(source, forcedType);
}

function progressItem(label: string, value: number, max: number): ParsedProgressItem {
	const safeMax = Number.isFinite(max) && max > 0 ? max : 100;
	const safeValue = Number.isFinite(value) ? Math.max(0, Math.min(safeMax, value)) : 0;
	return {
		label: truncateText(cleanCell(label).replace(/\s+/g, " "), VISUALIZATION_LIMITS.maxProgressLabelChars),
		value: safeValue,
		max: safeMax,
	};
}

function progressFromRecord(record: Record<string, unknown>, defaultMax: number): ParsedProgressItem | undefined {
	const label = cleanCell(record.label ?? record.name ?? record.title ?? record.task ?? record.step);
	if (!label) return undefined;
	const percent = toFiniteNumber(record.percent, true);
	const rawValue = toFiniteNumber(
		record.value ?? record.progress ?? record.current ?? record.done ?? record.percent,
		true,
	);
	const rawMax = toFiniteNumber(record.max ?? record.total, true);
	if (rawValue === null && percent === null) return undefined;
	const value = rawValue ?? percent ?? 0;
	let max = rawMax ?? (percent !== null ? 100 : defaultMax);
	if (
		rawMax === null &&
		percent === null &&
		rawValue !== null &&
		rawValue > 0 &&
		rawValue <= 1 &&
		!Number.isInteger(rawValue)
	) {
		max = 1;
	}
	return progressItem(label, value, max);
}

function parseProgressTextItem(line: string, defaultMax: number): ParsedProgressItem | undefined {
	const text = line.trim();
	if (!text) return undefined;
	const checklist = /^[-*]\s*\[([ xX])\]\s+(.+)$/.exec(text);
	if (checklist) return progressItem(checklist[2]!, checklist[1]!.toLowerCase() === "x" ? 1 : 0, 1);
	const percent = /^(.+?)(?::|\s)\s*(-?\d+(?:\.\d+)?)\s*%\s*$/.exec(text);
	if (percent) return progressItem(percent[1]!, Number(percent[2]), 100);
	const fraction = /^(.+?)(?::|\s)\s*(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(text);
	if (fraction) return progressItem(fraction[1]!, Number(fraction[2]), Number(fraction[3]));
	const plain = /^(.+?):\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
	if (plain) return progressItem(plain[1]!, Number(plain[2]), defaultMax);
	return undefined;
}

export function parseProgressSource(source: string, defaultMax = 100): ParsedProgress {
	const fallbackMax = Number.isFinite(defaultMax) && defaultMax > 0 ? defaultMax : 100;
	const json = tryJson(source);
	if (json) {
		const value = json.value;
		const rawItems = Array.isArray(value)
			? value
			: isRecord(value) && Array.isArray(value.items)
				? value.items
				: isRecord(value) && Array.isArray(value.data)
					? value.data
					: isRecord(value) && !Array.isArray(value.items)
						? [value]
						: undefined;
		if (!rawItems) throw new Error("Progress JSON needs an array or an items array.");
		const items: ParsedProgressItem[] = [];
		const truncated = rawItems.length > VISUALIZATION_LIMITS.maxProgressItems;
		for (const entry of rawItems.slice(0, VISUALIZATION_LIMITS.maxProgressItems)) {
			if (typeof entry === "string") {
				const parsed = parseProgressTextItem(entry, fallbackMax);
				if (parsed) items.push(parsed);
			} else if (isRecord(entry)) {
				const parsed = progressFromRecord(entry, fallbackMax);
				if (parsed) items.push(parsed);
			}
		}
		if (items.length === 0) throw new Error("Progress JSON contains no valid items.");
		return { items, truncated };
	}
	const items: ParsedProgressItem[] = [];
	let truncated = false;
	for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
		const parsed = parseProgressTextItem(line, fallbackMax);
		if (!parsed) continue;
		if (items.length >= VISUALIZATION_LIMITS.maxProgressItems) {
			truncated = true;
			break;
		}
		items.push(parsed);
	}
	if (items.length === 0) {
		throw new Error('Could not parse progress lines. Use JSON, "Label: 70%", or "Label: 3/10".');
	}
	return { items, truncated };
}
