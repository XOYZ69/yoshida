// Card import: a CSV, TSV or JSON file, or cells pasted from a spreadsheet,
// read into columns, mapped to the params of a set, checked cell by cell
// and then written into the set's card file in one go. Everything up to
// `applyImport` only reads; the plan says what would change, so the person
// sees new, changed and unchanged cards and every problem first.
//
// Numbers are never guessed silently: the decimal separator is one setting
// for the whole import (detected, shown, changeable), and a number written
// the other way is a problem, not a different number.
import { cardIdRe } from "../project.ts";
import {
	addCards,
	applyEdits,
	type CardsFile,
	cardCount,
	deleteCards,
	type Edit,
	freeId,
	newId,
	rawValue,
	rowId,
	rowOk,
	setId,
} from "./cardsfile.ts";
import { decode, type Field, toText } from "./cells.ts";

// ------------------------------------------------------------ reading the source

export type Delimiter = "," | ";" | "\t";

export type Source = {
	/** File name, or "pasted cells". */
	name: string;
	kind: "delimited" | "json";
	/** For delimited text: the separator used to split it. */
	delimiter?: Delimiter;
	/** Column names (from the first row, or "Column 1", ... without a header). */
	header: string[];
	/** Cells: text for delimited sources, JSON values for JSON (undefined when missing). */
	rows: unknown[][];
	/** Each row's number as a spreadsheet shows it (the header is row 1), or its entry number in JSON. */
	lines: number[];
	/** Things said about reading it (encoding, skipped entries). */
	notes: string[];
};

/** Bytes as text: UTF-8 (byte order mark dropped), else Windows-1252, as Excel writes CSV in Western locales. */
export function decodeBytes(bytes: Uint8Array): {
	text: string;
	note?: string;
} {
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return { text: text.replace(/^\uFEFF/, "") };
	} catch {
		return {
			text: new TextDecoder("windows-1252").decode(bytes),
			note: "The file is not UTF-8; it was read as Windows-1252 (Western European).",
		};
	}
}

/**
 * Splits delimited text into rows of cells, with quotes as RFC 4180 has them:
 * a quoted cell may hold the delimiter, line breaks and doubled quotes.
 * `lines` has each row's number as a spreadsheet shows it (1-based, counting
 * empty rows, which are left out).
 */
export function splitDelimited(
	text: string,
	delimiter: Delimiter,
): { rows: string[][]; lines: number[] } {
	const rows: string[][] = [];
	const lines: number[] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	let record = 0;
	let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	const n = text.length;
	const end = () => {
		row.push(cell);
		cell = "";
		record++;
		if (row.some((c) => c !== "")) {
			rows.push(row);
			lines.push(record);
		}
		row = [];
	};
	for (; i < n; i++) {
		const ch = text[i];
		if (quoted) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					cell += '"';
					i++;
				} else quoted = false;
			} else cell += ch;
			continue;
		}
		if (ch === '"' && cell.trim() === "") {
			// A quote opens a quoted cell only at the cell's start (spaces before it are dropped).
			cell = "";
			quoted = true;
		} else if (ch === delimiter) {
			row.push(cell);
			cell = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && text[i + 1] === "\n") i++;
			end();
		} else cell += ch;
	}
	if (cell !== "" || row.length) end();
	return { rows, lines };
}

/** The delimiter that splits the first lines most evenly: tab, then semicolon, then comma. */
export function sniffDelimiter(text: string): Delimiter {
	const sample = text.slice(0, 20000);
	let best: Delimiter = ",";
	let bestScore = -1;
	for (const d of ["\t", ";", ","] as Delimiter[]) {
		const { rows } = splitDelimited(sample, d);
		const head = rows.slice(0, 20);
		if (!head.length) continue;
		const width = head[0].length;
		if (width < 2) continue;
		const same = head.filter((r) => r.length === width).length;
		// Most rows as wide as the header, then the most columns.
		const score = (same / head.length) * 1000 + Math.min(width, 999);
		if (score > bestScore) {
			bestScore = score;
			best = d;
		}
	}
	return best;
}

const blankHeader = (n: number) =>
	Array.from({ length: n }, (_, i) => `Column ${i + 1}`);

/** Delimited text as a source. */
export function readDelimited(
	name: string,
	text: string,
	opts: { delimiter?: Delimiter; header?: boolean } = {},
): Source {
	const delimiter = opts.delimiter ?? sniffDelimiter(text);
	const { rows, lines } = splitDelimited(text, delimiter);
	const useHeader = opts.header !== false;
	const width = Math.max(0, ...rows.slice(0, 1000).map((r) => r.length));
	let header = useHeader ? (rows.shift() ?? []) : blankHeader(width);
	if (useHeader) lines.shift();
	header = header.map((h, i) => h.trim() || `Column ${i + 1}`);
	return { name, kind: "delimited", delimiter, header, rows, lines, notes: [] };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);

/** JSON: an array of card objects, or an object with a `cards` array (a yoshida card file). */
export function readJson(name: string, text: string): Source {
	const doc = JSON.parse(text.replace(/^\uFEFF/, ""));
	const list = Array.isArray(doc)
		? doc
		: isObj(doc) && Array.isArray(doc.cards)
			? doc.cards
			: null;
	if (!list)
		throw new Error(
			'expected an array of cards, or an object with a "cards" array',
		);
	const header: string[] = [];
	const seen = new Set<string>();
	let skipped = 0;
	const cards: Record<string, unknown>[] = [];
	const lines: number[] = [];
	list.forEach((c, i) => {
		if (!isObj(c)) {
			skipped++;
			return;
		}
		for (const k of Object.keys(c))
			if (!seen.has(k)) {
				seen.add(k);
				header.push(k);
			}
		cards.push(c);
		lines.push(i + 1);
	});
	const rows = cards.map((c) => header.map((k) => c[k]));
	const notes = skipped
		? [
				`${skipped} entr${skipped === 1 ? "y is" : "ies are"} not an object and ${skipped === 1 ? "is" : "are"} left out.`,
			]
		: [];
	return { name, kind: "json", header, rows, lines, notes };
}

/** Reads a file or pasted text: JSON when it looks like JSON, delimited text otherwise. */
export function readSource(
	name: string,
	text: string,
	opts: { delimiter?: Delimiter; header?: boolean } = {},
): Source {
	const t = text.replace(/^\uFEFF/, "");
	const looksJson = /\.json$/i.test(name) || /^\s*[[{]/.test(t.slice(0, 200));
	if (looksJson && !opts.delimiter) {
		try {
			return readJson(name, t);
		} catch (e) {
			if (/\.json$/i.test(name)) throw e;
		}
	}
	const delimiter =
		opts.delimiter ?? (/\.tsv$|\.tab$/i.test(name) ? "\t" : undefined);
	return readDelimited(name, t, { ...opts, delimiter });
}

// ------------------------------------------------------------ mapping columns to params

/** Where a column goes. `keep` writes it as a key no param reads (kept in the file as it is). */
export type Target =
	| { kind: "ignore" }
	| { kind: "id" }
	| { kind: "param"; name: string }
	| { kind: "keep"; key: string };

export type ImportParam = Field & { name: string; label?: string };

const norm = (s: string) =>
	s
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "");

const idNames = new Set(["id", "cardid"]);

/**
 * A first mapping by name: a column named like a param (ignoring case,
 * accents, spaces, `_` and `-`), or like its label, maps to it; "id" or
 * "card id" to the id. Each target is used once; everything else is
 * ignored. Without a header (`byOrder`), columns go to the params in order.
 */
export function guessMapping(
	header: string[],
	params: ImportParam[],
	byOrder = false,
): Target[] {
	if (byOrder)
		return header.map((_, i) => {
			const p = params[i];
			return p ? { kind: "param", name: p.name } : { kind: "ignore" };
		});
	const exact = new Set(params.map((p) => p.name));
	const loose = new Map<string, string>();
	for (const p of params)
		if (p.label && !loose.has(norm(p.label))) loose.set(norm(p.label), p.name);
	for (const p of params) loose.set(norm(p.name), p.name);
	const used = new Set<string>();
	let idUsed = false;
	const first = header.map((h): Target | null => {
		const t = h.trim();
		if (exact.has(t) && !used.has(t)) {
			used.add(t);
			return { kind: "param", name: t };
		}
		return null;
	});
	return header.map((h, i): Target => {
		const done = first[i];
		if (done) return done;
		const n = norm(h);
		if (!idUsed && idNames.has(n) && !exact.has(h.trim())) {
			idUsed = true;
			return { kind: "id" };
		}
		const name = loose.get(n);
		if (name && !used.has(name)) {
			used.add(name);
			return { kind: "param", name };
		}
		return { kind: "ignore" };
	});
}

/** Sets column `col` to `t`; a param or the id taken by another column is taken from it. */
export function setTarget(map: Target[], col: number, t: Target): Target[] {
	const same = (a: Target) =>
		(t.kind === "id" && a.kind === "id") ||
		(t.kind === "param" && a.kind === "param" && a.name === t.name);
	return map.map((m, i) => (i === col ? t : same(m) ? { kind: "ignore" } : m));
}

// ------------------------------------------------------------ values

export type Decimal = "." | ",";

/** A cell as the value to store. `level` error: the cell is left out; warn: it is written anyway. */
export type Converted = {
	value: unknown;
	problem?: string;
	level?: "error" | "warn";
};

const plainDot = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;
const plainComma = /^[-+]?(?:\d+(?:,\d*)?|,\d+)$/;
const groupedDot = /^[-+]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/;
const groupedComma = /^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;

/** A number as written in the file, with `decimal` as the decimal separator. */
export function parseNumber(
	s: string,
	decimal: Decimal,
): { n: number } | { error: string } {
	// Spaces between groups of three digits ("1 234,5") are thousands separators.
	const t = s.trim().replace(/(\d)[\u00a0\u202f ](?=\d{3}(?!\d))/g, "$1");
	if (/\s/.test(t)) return { error: `'${s}' is not a number` };
	if (decimal === ".") {
		if (plainDot.test(t)) return { n: Number(t) };
		if (groupedComma.test(t)) return { n: Number(t.replace(/,/g, "")) };
		if (plainComma.test(t) || groupedDot.test(t))
			return {
				error: `'${s}' has a decimal comma; set the decimal separator to ","`,
			};
		return { error: `'${s}' is not a number` };
	}
	if (plainComma.test(t)) return { n: Number(t.replace(",", ".")) };
	if (groupedDot.test(t))
		return { n: Number(t.replace(/\./g, "").replace(",", ".")) };
	if (plainDot.test(t))
		return {
			error: `'${s}' has a decimal point, but the decimal separator is ","`,
		};
	return { error: `'${s}' is not a number` };
}

const trueWords = ["true", "yes", "y", "1", "x", "on", "✓", "ja", "wahr"];
const falseWords = ["false", "no", "n", "0", "off", "-", "–", "nein", "falsch"];

function convertText(f: Field, s: string, decimal: Decimal): Converted {
	const t = f.type;
	const v = t === "text" ? s : s.trim();
	if (t === "number" || t === "integer") {
		const r = parseNumber(v, decimal);
		if ("error" in r) return { value: s, problem: r.error, level: "error" };
		if (t === "integer" && !Number.isInteger(r.n))
			return {
				value: s,
				problem: `'${s}' is not a whole number`,
				level: "error",
			};
		return checkNumber(f, r.n);
	}
	if (t === "bool") {
		const k = v.toLowerCase();
		if (trueWords.includes(k)) return { value: true };
		if (falseWords.includes(k)) return { value: false };
		return { value: s, problem: `'${s}' is not true or false`, level: "error" };
	}
	if (t === "enum") {
		const opts = f.options ?? [];
		if (opts.includes(v)) return { value: v };
		const ci = opts.filter((o) => o.toLowerCase() === v.toLowerCase());
		if (ci.length === 1) return { value: ci[0] };
		return {
			value: s,
			problem: `'${s}' is not an option (${opts.slice(0, 8).join(", ")}${opts.length > 8 ? ", …" : ""})`,
			level: "error",
		};
	}
	if (t === "color") {
		const c = v.startsWith("#") ? v : `#${v}`;
		if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c))
			return {
				value: s,
				problem: `'${s}' is not a colour like #RRGGBB`,
				level: "error",
			};
		return { value: c };
	}
	if (t === "list") {
		let parsed: unknown;
		try {
			parsed = JSON.parse(v);
		} catch {
			return {
				value: s,
				problem: "a list is written as JSON, e.g. [{...}, {...}]",
				level: "error",
			};
		}
		return checkList(f, parsed, s);
	}
	return checkText(f, s);
}

function checkNumber(f: Field, n: number): Converted {
	if (f.min !== undefined && n < f.min)
		return { value: n, problem: `below the minimum ${f.min}`, level: "warn" };
	if (f.max !== undefined && n > f.max)
		return { value: n, problem: `above the maximum ${f.max}`, level: "warn" };
	return { value: n };
}

function checkText(f: Field, s: string): Converted {
	if (f.max_length !== undefined && [...s].length > f.max_length)
		return {
			value: s,
			problem: `longer than ${f.max_length} characters`,
			level: "warn",
		};
	return { value: s };
}

function checkList(f: Field, v: unknown, raw: unknown): Converted {
	if (Array.isArray(v)) {
		const bad = v.findIndex((x) => !isObj(x));
		if (bad >= 0)
			return {
				value: raw,
				problem: `item ${bad + 1} is not an object`,
				level: "error",
			};
		const fields = new Set(Object.keys(f.item ?? {}));
		if (fields.size) {
			const unknown = new Set<string>();
			for (const it of v as Record<string, unknown>[])
				for (const k of Object.keys(it)) if (!fields.has(k)) unknown.add(k);
			if (unknown.size)
				return {
					value: v,
					problem: `items have fields the list does not know: ${[...unknown].join(", ")}`,
					level: "warn",
				};
		}
		return { value: v };
	}
	if (isObj(v)) return { value: v };
	return { value: raw, problem: "expected a list", level: "error" };
}

/** A source cell for a field. Empty text and missing values are `undefined` (empty). */
export function convert(f: Field, raw: unknown, decimal: Decimal): Converted {
	if (raw === undefined || raw === null) return { value: undefined };
	if (typeof raw === "string") {
		if (raw.trim() === "" && f.type !== "text") return { value: undefined };
		if (raw === "") return { value: undefined };
		return convertText(f, raw, decimal);
	}
	// A JSON value.
	if (f.type === "list") return checkList(f, raw, raw);
	if ((f.type === "number" || f.type === "integer") && typeof raw === "number")
		return f.type === "integer" && !Number.isInteger(raw)
			? { value: raw, problem: `${raw} is not a whole number`, level: "error" }
			: checkNumber(f, raw);
	if (f.type === "bool" && typeof raw === "boolean") return { value: raw };
	const d = decode(f, raw);
	if (d.bad) return { value: raw, problem: d.bad, level: "error" };
	return { value: d.value };
}

/**
 * The decimal separator the number columns of a source use: the one most
 * of their cells have; with no telling cell, "," after a semicolon
 * delimiter (as German or French Excel writes), else ".".
 */
export function detectDecimal(
	src: Source,
	map: Target[],
	params: ImportParam[],
): Decimal {
	const byName = new Map(params.map((p) => [p.name, p]));
	const cols = map
		.map((t, i) => (t.kind === "param" ? i : -1))
		.filter((i) => {
			const t = map[i];
			const p = t?.kind === "param" ? byName.get(t.name) : undefined;
			return p && (p.type === "number" || p.type === "integer");
		});
	let comma = 0;
	let dot = 0;
	for (const r of src.rows.slice(0, 5000))
		for (const c of cols) {
			const s = r[c];
			if (typeof s !== "string") continue;
			const t = s.trim();
			if (/^[-+]?\d*,\d+$/.test(t) || groupedDot.test(t)) comma++;
			else if (/^[-+]?\d*\.\d+$/.test(t) || groupedComma.test(t)) dot++;
		}
	if (comma !== dot) return comma > dot ? "," : ".";
	return src.delimiter === ";" ? "," : ".";
}

// ------------------------------------------------------------ the plan

export type ImportOptions = {
	/** append: every row is a new card. update: rows with the id of a card change it, others are new. */
	mode: "append" | "update";
	/** update: what happens to the set's cards that are not in the import. */
	missing: "keep" | "delete";
	/** update: an empty cell clears the card's value (it uses the default), or leaves it. */
	empty: "clear" | "keep";
	decimal: Decimal;
};

export type CellPlan = {
	/** The value to write; `undefined` clears it. */
	value: unknown;
	/** The cell as the preview shows it. */
	text: string;
	problem?: string;
	level?: "error" | "warn";
	/** The card's value changes (written). */
	changed: boolean;
	/** The card's value before, as text (update only). */
	was?: string;
};

export type RowStatus = "new" | "changed" | "unchanged" | "skipped";

export type RowPlan = {
	/** Row of the source (0-based) and its line, for messages. */
	src: number;
	line: number;
	/** The card's id after the import. */
	id: string;
	/** The position of the card it changes, or -1 for a new card. */
	target: number;
	status: RowStatus;
	/** Why the row is left out or what is odd about it. */
	problem?: string;
	level?: "error" | "warn";
	/** One per source column; null for an ignored column. */
	cells: (CellPlan | null)[];
};

export type ImportPlan = {
	rows: RowPlan[];
	/** Cards of the set that are not in the import and get deleted. */
	removed: number[];
	/** Ids of the removed cards, in file order. */
	removedIds: string[];
	/**
	 * Delete: cards of the set it does not delete although the import does
	 * not name them: a second card with an id (the import's row changes the
	 * first) and entries the core cannot read. Fixed by hand.
	 */
	kept: { row: number; id: string; why: "duplicate" | "unreadable" }[];
	counts: {
		new: number;
		changed: number;
		unchanged: number;
		skipped: number;
		removed: number;
		/** Cells that are left out (errors) and written with a warning. */
		errors: number;
		warnings: number;
	};
	/** Per source column: cells with a problem. */
	columnProblems: number[];
	/** Why nothing can be imported, if so. */
	blocked?: string;
};

const same = (a: unknown, b: unknown) =>
	a === b || JSON.stringify(a) === JSON.stringify(b);

function previewText(v: unknown): string {
	if (v === undefined) return "";
	return toText(v).replace(/\r?\n/g, " ↵ ");
}

/** Works out what an import would do to `file`, without changing it. */
export function planImport(
	src: Source,
	map: Target[],
	params: ImportParam[],
	file: CardsFile,
	opts: ImportOptions,
): ImportPlan {
	const byName = new Map(params.map((p) => [p.name, p]));
	const idCol = map.findIndex((t) => t.kind === "id");
	const count = cardCount(file);
	const existing = new Map<string, number>();
	for (let i = 0; i < count; i++) {
		const id = rowId(file, i);
		if (!existing.has(id)) existing.set(id, i);
	}
	const counts = {
		new: 0,
		changed: 0,
		unchanged: 0,
		skipped: 0,
		removed: 0,
		errors: 0,
		warnings: 0,
	};
	const columnProblems = map.map(() => 0);
	const plan: ImportPlan = {
		rows: [],
		removed: [],
		removedIds: [],
		kept: [],
		counts,
		columnProblems,
	};
	const update = opts.mode === "update";
	if (update && idCol < 0) {
		plan.blocked = "Map a column to id to update cards by their id.";
		return plan;
	}
	if (!map.some((t) => t.kind !== "ignore")) {
		plan.blocked = "Map at least one column to a param.";
		return plan;
	}

	// Ids first: the ids of the import are taken before new numbered ones are given out.
	const taken = new Set(existing.keys());
	const firstLine = new Map<string, number>();
	const ids: {
		id: string | null;
		problem?: string;
		level?: "error" | "warn";
	}[] = src.rows.map((r, k) => {
		if (idCol < 0) return { id: null };
		const raw = r[idCol];
		const id = raw === undefined || raw === null ? "" : String(raw).trim();
		if (!id) return { id: null };
		if (!cardIdRe.test(id))
			return update
				? {
						id: null,
						problem: `'${id}' cannot be an id (letters, digits, ., _ and - only); the row is left out`,
						level: "error",
					}
				: {
						id: null,
						problem: `'${id}' cannot be an id; the card gets a new one`,
						level: "warn",
					};
		const dup = firstLine.get(id);
		if (dup !== undefined)
			return {
				id: null,
				problem: `id '${id}' is also in row ${dup}; this row is left out`,
				level: "error",
			};
		firstLine.set(id, src.lines[k]);
		return { id };
	});
	for (const x of ids) if (x.id) taken.add(x.id);
	if (!update)
		for (const x of ids)
			if (x.id && existing.has(x.id)) {
				const other = freeId(taken, x.id);
				taken.add(other);
				x.problem = `'${x.id}' is already a card of the set; the new card is '${other}'`;
				x.level = "warn";
				x.id = other;
			}

	const seen = new Set<number>();
	src.rows.forEach((r, k) => {
		const idInfo = ids[k];
		const skipRow = idInfo.level === "error";
		let target = -1;
		if (update && idInfo.id) target = existing.get(idInfo.id) ?? -1;
		let id = idInfo.id;
		if (!id && !skipRow) {
			id = newId(taken);
			taken.add(id);
		}
		const row: RowPlan = {
			src: k,
			line: src.lines[k],
			id: id ?? (idCol >= 0 ? String(r[idCol] ?? "").trim() : ""),
			target,
			status: "new",
			problem: idInfo.problem,
			level: idInfo.level,
			cells: [],
		};
		if (
			r.length > src.header.length &&
			src.kind === "delimited" &&
			!row.problem
		) {
			row.problem = `${r.length} cells, the header has ${src.header.length}; the extra cells are left out`;
			row.level = "warn";
		}
		if (target >= 0 && !rowOk(file, target)) {
			row.problem = `card ${target + 1} of the set cannot be read; fix it in the file first`;
			row.level = "error";
		}
		const skipped = skipRow || row.level === "error";
		let changed = false;
		row.cells = map.map((t, c): CellPlan | null => {
			if (t.kind === "ignore") return null;
			const raw = r[c];
			if (t.kind === "id")
				return {
					value: row.id,
					text: row.id,
					changed: target < 0,
					problem: idInfo.problem,
					level: idInfo.level,
				};
			const key = t.kind === "param" ? t.name : t.key;
			const p = t.kind === "param" ? byName.get(t.name) : undefined;
			let conv: Converted;
			if (p) conv = convert(p, raw, opts.decimal);
			else
				conv = {
					value:
						raw === undefined || raw === null || raw === "" ? undefined : raw,
				};
			const cell: CellPlan = {
				value: conv.value,
				text: conv.problem ? toText(raw) : previewText(conv.value),
				problem: conv.problem,
				level: conv.level,
				changed: false,
			};
			if (conv.level === "error") counts.errors++;
			else if (conv.level === "warn") counts.warnings++;
			if (conv.problem) columnProblems[c]++;
			if (skipped || conv.level === "error") return cell;
			if (target < 0) {
				cell.changed = conv.value !== undefined;
				return cell;
			}
			const before = rawValue(file, target, key);
			const beforeValue =
				p && before !== undefined ? decode(p, before).value : before;
			cell.was = before === undefined ? "" : previewText(beforeValue);
			// Changed means the card would look different: a value equal to the
			// default the card already uses is not written.
			const was = before === undefined ? p?.default : beforeValue;
			// A key the JSON entry does not have (or a cell a short row lacks) is
			// not an empty cell: the card keeps its value.
			const next =
				conv.value !== undefined
					? conv.value
					: opts.empty === "clear" && raw !== undefined
						? p?.default
						: was;
			cell.changed = !same(next, was);
			if (cell.changed) changed = true;
			return cell;
		});
		if (skipped) row.status = "skipped";
		else if (target < 0) row.status = "new";
		else row.status = changed ? "changed" : "unchanged";
		if (target >= 0 && !skipped) seen.add(target);
		counts[row.status]++;
		plan.rows.push(row);
	});

	if (update && opts.missing === "delete") {
		// A card named by a skipped row is not deleted: the row meant it.
		for (const row of plan.rows)
			if (row.status === "skipped") {
				const t = existing.get(row.id);
				if (t !== undefined) seen.add(t);
			}
		for (let i = 0; i < count; i++) {
			if (seen.has(i)) continue;
			const id = rowId(file, i);
			if (!rowOk(file, i)) plan.kept.push({ row: i, id, why: "unreadable" });
			else if (existing.get(id) !== i)
				plan.kept.push({ row: i, id, why: "duplicate" });
			else {
				plan.removed.push(i);
				plan.removedIds.push(id);
			}
		}
		counts.removed = plan.removed.length;
	}
	return plan;
}

/** The key a column writes to, or null. */
function keyOf(t: Target): string | null {
	return t.kind === "param" ? t.name : t.kind === "keep" ? t.key : null;
}

/**
 * Writes a plan into the card file: changed cells of existing cards, then
 * the new cards at the end (with their ids), then the deletions. Keys and
 * columns the import does not map stay as they are.
 */
export function applyImport(f: CardsFile, plan: ImportPlan, map: Target[]) {
	const edits: Edit[] = [];
	const fresh = plan.rows.filter((r) => r.status === "new");
	for (const r of plan.rows) {
		if (r.status !== "changed") continue;
		r.cells.forEach((c, i) => {
			const key = keyOf(map[i]);
			if (c && key && c.changed)
				edits.push({ row: r.target, key, value: c.value });
		});
	}
	const at = cardCount(f);
	if (fresh.length) {
		const made = addCards(f, at, fresh.length);
		fresh.forEach((r, k) => {
			setId(f, made[k], r.id);
			r.cells.forEach((c, i) => {
				const key = keyOf(map[i]);
				if (c && key && c.changed && c.level !== "error")
					edits.push({ row: made[k], key, value: c.value });
			});
		});
	}
	applyEdits(f, edits);
	if (plan.removed.length) deleteCards(f, plan.removed);
}
