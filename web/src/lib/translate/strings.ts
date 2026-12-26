// The Translate stage's work on strings files (`lang/<code>.strings.json`,
// docs: site/content/docs/translation.md) and on yoshida.json's `languages`.
// Pure functions: each change takes a file's current text and gives the new
// text, so the editor's one write path (undo, autosave, linked folder)
// stores it. A file the core cannot read, or one that a rewrite would read
// differently (a key given twice, a number out of range), is never
// rewritten; what the editor does not know (a note, strings of cards that
// are gone) stays.
import type { StringEntry } from "../engine";
import { formatJson } from "../project.ts";
import { isUtf8, rewriteTrouble } from "../projectstage/manifest.ts";
import { fileProblem, jsonProblem } from "../search/check.ts";

/** A language code as the core takes it: `en`, `fil`, `pt-BR`, `zh-Hant` (core/lang.zig, validCode). */
export function validCode(s: string): boolean {
	const parts = s.split("-");
	if (!/^[a-z]{2,3}$/.test(parts[0])) return false;
	return parts.slice(1).every((p) => /^[A-Za-z0-9]{1,8}$/.test(p));
}

/** The strings file of a language. */
export const stringsPath = (code: string) => `lang/${code}.strings.json`;

/** What a text needs in the shown language. */
export type StringStatus =
	/** No string: the source text is drawn. */
	| "missing"
	/** A string that differs from the source. */
	| "done"
	/** A string equal to the source (a name that stays, or not translated yet). */
	| "same"
	/** No letters (numbers, symbols, only `{…}`): needs no string. */
	| "free";

export function statusOf(
	e: Pick<StringEntry, "text" | "source" | "needed">,
): StringStatus {
	if (e.text === null) return e.needed ? "missing" : "free";
	return e.text === e.source ? "same" : "done";
}

/** One key per text of the project: the place of its string in the strings file. */
export const entryKey = (
	e: Pick<StringEntry, "kind" | "file" | "card" | "key">,
) => `${e.kind}\u0000${e.file}\u0000${e.card ?? ""}\u0000${e.key}`;

const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

/** The JSON pointer of a text's string in the strings file, as the core reports problems there. */
export function entryPointer(
	e: Pick<StringEntry, "kind" | "file" | "card" | "key">,
): string {
	return e.kind === "card"
		? `/cards/${esc(e.file)}/${esc(e.card ?? "")}/${esc(e.key)}`
		: `/designs/${esc(e.file)}/${esc(e.key)}`;
}

/** A pointer as its keys. */
export function pointerKeys(ptr: string): string[] {
	return ptr
		.split("/")
		.slice(1)
		.map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** The `{…}` holes of a template, sorted: a design string should keep the source's. */
export function holes(text: string): string[] {
	return [...text.matchAll(/\{[^{}]*\}/g)]
		.map((m) => m[0].replace(/\s+/g, ""))
		.sort();
}

/** Characters as a reader counts them (code points, not UTF-16 units), like the core's max_length. */
export const textLength = (s: string) => [...s].length;

type JsonObject = { [key: string]: unknown };
const isObj = (v: unknown): v is JsonObject =>
	!!v && typeof v === "object" && !Array.isArray(v);
/** Sets a key as the object's own, also `__proto__`. */
const put = (o: JsonObject, k: string, v: unknown) =>
	Object.defineProperty(o, k, {
		value: v,
		writable: true,
		enumerable: true,
		configurable: true,
	});
const own = (o: JsonObject, k: string) =>
	Object.hasOwn(o, k) ? o[k] : undefined;

export type StringsRead = {
	/** The parsed file; null when there is none or it cannot be edited. */
	doc: JsonObject | null;
	/** Why the file cannot be changed here; "" when it can. */
	error: string;
	exists: boolean;
};

/** Reads a strings file for editing: refused when the core cannot read it or a rewrite would change it. */
export function readStrings(
	code: string,
	bytes: Uint8Array | undefined,
): StringsRead {
	const path = stringsPath(code);
	if (!bytes) return { doc: null, error: "", exists: false };
	if (!isUtf8(bytes))
		return { doc: null, error: `${path} is not UTF-8 text.`, exists: true };
	const text = new TextDecoder().decode(bytes);
	const j = jsonProblem(text);
	if (j)
		return {
			doc: null,
			error: `${path} is not JSON the core reads (${j}).`,
			exists: true,
		};
	const trouble = rewriteTrouble(text);
	if (trouble)
		return {
			doc: null,
			error: `${path} cannot be rewritten as it is: ${trouble}.`,
			exists: true,
		};
	const p = fileProblem(path, text);
	if (p)
		return {
			doc: null,
			error: `${path} is not a strings file the core reads: ${p}.`,
			exists: true,
		};
	return { doc: JSON.parse(text), error: "", exists: true };
}

/** One change of a string: the text, or null to remove the string (the source text is drawn again). */
export type StringChange = {
	entry: Pick<
		StringEntry,
		"kind" | "file" | "card" | "key" | "text" | "item_key"
	>;
	text: string | null;
};

/**
 * Where in `place` (a card's object, or a design file's) a text's string is
 * written, as the core reads it (core/lang.zig, lookupCard): its own key,
 * else for a list item the key that names the item by its key
 * (`steps.Rühren.name`, from the core's `item_key`) when the file has it,
 * else its own key.
 */
function keyIn(place: JsonObject, e: StringChange["entry"]): string {
	if (Object.hasOwn(place, e.key)) return e.key;
	if (e.kind === "card" && e.item_key) {
		const dot = e.key.indexOf(".");
		const last = e.key.lastIndexOf(".");
		if (dot > 0 && last > dot) {
			const k = `${e.key.slice(0, dot)}.${e.item_key}${e.key.slice(last)}`;
			if (typeof own(place, k) === "string") return k;
		}
	}
	return e.key;
}

/** The string a strings file has for a text, as the core finds it (core/lang.zig, lookup); null without. */
export function stringIn(
	doc: JsonObject | null,
	e: StringChange["entry"],
): string | null {
	const top = doc && own(doc, e.kind === "card" ? "cards" : "designs");
	let place = isObj(top) ? own(top, e.file) : undefined;
	if (e.kind === "card" && isObj(place)) place = own(place, e.card ?? "");
	if (!isObj(place)) return null;
	const v = own(place, keyIn(place, e));
	return typeof v === "string" ? v : null;
}

const reads = new WeakMap<Uint8Array, StringsRead>();
/** `readStrings`, once per file content: several languages are looked at with every change. */
export function readStringsOnce(
	code: string,
	bytes: Uint8Array | undefined,
): StringsRead {
	if (!bytes) return readStrings(code, bytes);
	let r = reads.get(bytes);
	if (!r) {
		r = readStrings(code, bytes);
		reads.set(bytes, r);
	}
	return r;
}

/**
 * The strings file's text after the changes. A missing file starts as
 * `{ "format": 1, "lang": code }`. A card or file left without strings goes;
 * everything else stays. Throws when the file cannot be edited, or when the
 * result would be a file the core cannot read.
 */
export function withStrings(
	code: string,
	bytes: Uint8Array | undefined,
	changes: StringChange[],
): string {
	const r = readStrings(code, bytes);
	if (r.error) throw new Error(r.error);
	const doc: JsonObject = r.doc ?? { format: 1, lang: code };
	for (const { entry: e, text } of changes) {
		const section = e.kind === "card" ? "cards" : "designs";
		let top = own(doc, section);
		if (!isObj(top)) {
			if (text === null) continue;
			top = {};
			put(doc, section, top);
		}
		const t = top as JsonObject;
		let fileObj = own(t, e.file);
		if (!isObj(fileObj)) {
			if (text === null) continue;
			fileObj = {};
			put(t, e.file, fileObj);
		}
		let place = fileObj as JsonObject;
		if (e.kind === "card") {
			const id = e.card ?? "";
			let c = own(place, id);
			if (!isObj(c)) {
				if (text === null) continue;
				c = {};
				put(place, id, c);
			}
			place = c as JsonObject;
		}
		const k = keyIn(place, e);
		if (text === null) delete place[k];
		else put(place, k, text);
		// Nothing left for a card or a file: it goes too.
		if (e.kind === "card" && !Object.keys(place).length)
			delete (fileObj as JsonObject)[e.card ?? ""];
		if (!Object.keys(fileObj as JsonObject).length) delete t[e.file];
	}
	const next = formatJson(doc);
	const p = fileProblem(stringsPath(code), next);
	if (p) throw new Error(`${stringsPath(code)} would not be readable: ${p}`);
	return next;
}

/** The strings file's text without the string at `pointer` (a string that matches no text). */
export function withoutPointer(
	code: string,
	bytes: Uint8Array | undefined,
	pointer: string,
): string {
	const r = readStrings(code, bytes);
	if (r.error) throw new Error(r.error);
	if (!r.doc) throw new Error(`${stringsPath(code)} does not exist.`);
	const keys = pointerKeys(pointer);
	const chain: JsonObject[] = [r.doc];
	for (const k of keys.slice(0, -1)) {
		const next = own(chain[chain.length - 1], k);
		if (!isObj(next)) throw new Error(`nothing at ${pointer}`);
		chain.push(next);
	}
	const last = keys[keys.length - 1];
	if (!Object.hasOwn(chain[chain.length - 1], last))
		throw new Error(`nothing at ${pointer}`);
	delete chain[chain.length - 1][last];
	// Objects left empty below `cards` and `designs` go.
	for (let i = chain.length - 1; i >= 2; i--)
		if (!Object.keys(chain[i]).length) delete chain[i - 1][keys[i - 1]];
	const next = formatJson(r.doc);
	const p = fileProblem(stringsPath(code), next);
	if (p) throw new Error(`${stringsPath(code)} would not be readable: ${p}`);
	return next;
}

// ------------------------------------------------------------- identical texts

/**
 * The other texts whose source text is exactly `entry`'s (other places of a
 * string: each has its own string in the file), by what writing `value`
 * into them would do: fill a missing string, overwrite a different one, or
 * nothing.
 */
export function identicalPlan(
	entries: StringEntry[],
	entry: StringEntry,
	value: string | null,
): { missing: StringEntry[]; differing: StringEntry[]; equal: StringEntry[] } {
	const out = {
		missing: [] as StringEntry[],
		differing: [] as StringEntry[],
		equal: [] as StringEntry[],
	};
	const seen = new Set([entryKey(entry)]);
	for (const e of entries) {
		if (e.source !== entry.source || seen.has(entryKey(e))) continue;
		seen.add(entryKey(e));
		if (e.text === null) out.missing.push(e);
		else if (e.text === value) out.equal.push(e);
		else out.differing.push(e);
	}
	return out;
}

/**
 * The missing strings that follow from identical texts: for each source
 * text whose strings all agree, that string for every text without one.
 * `conflicts` counts the source texts left alone because their strings
 * differ.
 */
export function fillIdentical(entries: StringEntry[]): {
	changes: { entry: StringEntry; text: string }[];
	conflicts: number;
} {
	const groups = new Map<string, StringEntry[]>();
	const seen = new Set<string>();
	for (const e of entries) {
		if (seen.has(entryKey(e))) continue;
		seen.add(entryKey(e));
		const g = groups.get(e.source);
		if (g) g.push(e);
		else groups.set(e.source, [e]);
	}
	const changes: { entry: StringEntry; text: string }[] = [];
	let conflicts = 0;
	for (const g of groups.values()) {
		const missing = g.filter((e) => e.text === null);
		if (!missing.length) continue;
		const texts = new Set(g.flatMap((e) => (e.text === null ? [] : [e.text])));
		if (texts.size > 1) conflicts++;
		else
			for (const text of texts)
				for (const entry of missing) changes.push({ entry, text });
	}
	return { changes, conflicts };
}

// ------------------------------------------------------------- languages

/**
 * The project's languages as written in yoshida.json; null without (or when
 * not an object). A target listed twice is one language (the core reports
 * the second).
 */
export function languagesOf(
	doc: JsonObject | null,
): { source: string; targets: string[] } | null {
	const l = doc ? own(doc, "languages") : undefined;
	if (!isObj(l)) return null;
	const source = typeof l.source === "string" ? l.source : "";
	const targets = Array.isArray(l.targets)
		? [...new Set(l.targets.filter((t): t is string => typeof t === "string"))]
		: [];
	return { source, targets };
}

/** Why a code cannot be added as a language: not valid, or already one of the project's. "" when it can. */
export function codeProblem(code: string, taken: string[]): string {
	if (!code) return "Type a language code, like en or pt-BR.";
	if (!validCode(code))
		return `'${code}' is not a language code: 2 or 3 lowercase letters, then parts after '-' (en, fil, pt-BR).`;
	if (taken.includes(code))
		return `'${code}' is already a language of the project.`;
	return "";
}

// ------------------------------------------------------------- CSV and TSV

export type Delimiter = "," | "\t";

/**
 * A cell a spreadsheet would read as a formula (`=`, `+`, `-`, `@`, a tab
 * or a carriage return first) gets a `'` in front, as spreadsheets mark
 * text; so does one that already starts with `'`s before such a character,
 * so that `unguard` gives every cell back as it was.
 */
const FORMULA = /^'*[=+\-@\t\r]/;
export const guard = (s: string) => (FORMULA.test(s) ? `'${s}` : s);
/** A cell as it was before `guard`; a `'` before anything else stays. */
export const unguard = (s: string) =>
	s.startsWith("'") && FORMULA.test(s) ? s.slice(1) : s;

const cell = (raw: string, d: Delimiter) => {
	const s = guard(raw);
	return /["\r\n]/.test(s) || s.includes(d) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Header of the table for translators; the last column is the language. */
export const TABLE_COLUMNS = ["file", "card", "key", "set", "source"] as const;

/**
 * The texts as a table for a translator or a spreadsheet: where each string
 * goes, the set, the source and the string in `code` (empty when missing).
 * CSV starts with a byte order mark, so spreadsheets read it as UTF-8.
 * Cells that would read as formulas are guarded (`guard`).
 */
export function writeTable(
	entries: StringEntry[],
	code: string,
	d: Delimiter,
): string {
	const rows = [[...TABLE_COLUMNS, code]];
	for (const e of entries)
		rows.push([e.file, e.card ?? "", e.key, e.set, e.source, e.text ?? ""]);
	const text = `${rows.map((r) => r.map((c) => cell(c, d)).join(d)).join("\r\n")}\r\n`;
	return d === "," ? `﻿${text}` : text;
}

export type ImportRow = {
	/** The row as a spreadsheet numbers it (the header is 1). */
	line: number;
	entry: StringEntry;
	text: string | null;
	/** The source column differs from the source text now: it changed since the export. */
	sourceChanged: boolean;
};

export type ImportPlan = {
	/** The column the strings were read from. */
	column: string;
	changes: ImportRow[];
	unchanged: number;
	/** Empty cells: left alone, or with `clear` the string is removed. */
	empty: number;
	/** Rows that name no text of the project. */
	unknown: number[];
	/** Rows that name a text a later row names too (the last one counts). */
	repeated: number[];
	/** Rows whose card id lost its leading zeros (a spreadsheet read `007` as 7), found all the same. */
	zeros: number;
	/** Why nothing could be read; "" when the table was read. */
	error: string;
};

/**
 * Reads a table written by `writeTable` (or edited in a spreadsheet): rows
 * are matched to texts by file, card and key (a card id of digits also
 * without its leading zeros), cells without their `guard`; the strings come from the
 * column named after the language (case ignored), else `text`,
 * `translation` or `target`; without one the table is refused.
 */
export function planTable(
	rows: string[][],
	entries: StringEntry[],
	code: string,
	opts: { clear?: boolean; lines?: number[] } = {},
): ImportPlan {
	const plan: ImportPlan = {
		column: "",
		changes: [],
		unchanged: 0,
		empty: 0,
		unknown: [],
		repeated: [],
		zeros: 0,
		error: "",
	};
	const head = (rows[0] ?? []).map((h) => h.trim());
	const lower = head.map((h) => h.toLowerCase());
	const col = (n: string) => lower.indexOf(n);
	const [fi, ci, ki, si] = [
		col("file"),
		col("card"),
		col("key"),
		col("source"),
	];
	if (fi < 0 || ki < 0) {
		plan.error =
			"The table needs the columns file and key (and card for card texts), as an exported table has them.";
		return plan;
	}
	let ti = head.indexOf(code);
	for (const n of [code.toLowerCase(), "text", "translation", "target"]) {
		if (ti >= 0) break;
		ti = col(n);
	}
	// Never another column by its place: a table for another language (its
	// last column `fr`) would be read into this one.
	if (ti < 0 || [fi, ci, ki, si].includes(ti)) {
		plan.error = `No column holds the strings in '${code}': name it '${code}' (as an exported table has it), or 'text', 'translation' or 'target'.`;
		return plan;
	}
	plan.column = head[ti];
	const keyOf = (file: string, card: string, key: string) =>
		`${file}\u0000${card}\u0000${key}`;
	const byKey = new Map(
		entries.map((e) => [keyOf(e.file, e.card ?? "", e.key), e]),
	);
	// Card ids of digits by their number: a spreadsheet makes `007` 7. Only
	// an id that no other id of the file and key could be is found so.
	const noZeros = (s: string) => s.replace(/^0+(?=\d)/, "");
	const loose = new Map<string, StringEntry | null>();
	for (const e of entries) {
		if (e.card === null || !/^\d+$/.test(e.card)) continue;
		const k = keyOf(e.file, noZeros(e.card), e.key);
		loose.set(k, loose.has(k) ? null : e);
	}
	// The last row of each text counts.
	const last = new Map<string, { line: number; row: string[] }>();
	for (let r = 1; r < rows.length; r++) {
		const row = rows[r].map(unguard);
		const line = opts.lines?.[r] ?? r + 1;
		const card = ci >= 0 ? (row[ci] ?? "") : "";
		let key = keyOf(row[fi] ?? "", card, row[ki] ?? "");
		if (!byKey.has(key) && /^\d+$/.test(card)) {
			const e = loose.get(keyOf(row[fi] ?? "", noZeros(card), row[ki] ?? ""));
			if (e) {
				key = keyOf(e.file, e.card ?? "", e.key);
				plan.zeros++;
			}
		}
		if (!byKey.has(key)) plan.unknown.push(line);
		else {
			if (last.has(key)) plan.repeated.push(last.get(key)!.line);
			last.set(key, { line, row });
		}
	}
	for (const [key, { line, row }] of last) {
		const e = byKey.get(key)!;
		const raw = row[ti] ?? "";
		const sourceChanged =
			si >= 0 && row[si] !== undefined && row[si] !== e.source;
		if (raw === "") {
			plan.empty++;
			if (!opts.clear || e.text === null) continue;
		}
		const text = raw === "" ? null : raw;
		if (text === e.text) {
			plan.unchanged++;
			continue;
		}
		plan.changes.push({ line, entry: e, text, sourceChanged });
	}
	plan.changes.sort((x, y) => x.line - y.line);
	return plan;
}

// ------------------------------------------------------------- copy and paste for a translation tool

/** A line break inside a text, as it travels in one line. */
const NL = "\\n";

/**
 * The texts as numbered lines, `1<TAB>text`, for a translation tool or an
 * assistant: nothing but the numbers needs to come back. A line break in a
 * text is written `\n`.
 */
export function copyLines(entries: StringEntry[]): string {
	return entries
		.map(
			(e, i) =>
				`${i + 1}\t${e.source.replace(/\\/g, "\\\\").replace(/\r?\n/g, NL)}`,
		)
		.join("\n");
}

export type PastePlan = {
	changes: { n: number; entry: StringEntry; text: string }[];
	/** Numbers that are not in the copied list. */
	unknown: number[];
	/** Lines that start with no number. */
	skipped: number;
	/** Lines whose `{…}` holes differ from the source's. */
	holesChanged: number[];
	/**
	 * Numbers given on more than one line. With the same text each time it
	 * is written once; with different texts it is not written at all, as no
	 * line can be told to be the right one.
	 */
	repeated: number[];
	/** Numbers lower than the one before: the answer was reordered, or two answers were pasted. */
	backwards: number[];
};

/**
 * Reads translations pasted back: one line per text, starting with its
 * number (`1<TAB>`, `1.`, `1:`, `1)`, `[1]`). Lines without a number are
 * skipped; an empty translation is left out. Nothing is overwritten: a
 * number given twice is reported, and written only when its texts agree.
 */
export function planPaste(text: string, copied: StringEntry[]): PastePlan {
	const out: PastePlan = {
		changes: [],
		unknown: [],
		skipped: 0,
		holesChanged: [],
		repeated: [],
		backwards: [],
	};
	const at = new Map<number, number>();
	const conflict = new Set<number>();
	let prev = 0;
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const m = /^\s*\[?(\d+)\]?\s*(?:\t|[.:)|]\s?|\s)(.*)$/.exec(line);
		if (!m) {
			out.skipped++;
			continue;
		}
		const n = Number(m[1]);
		if (n < prev && !out.backwards.includes(n)) out.backwards.push(n);
		prev = n;
		const e = copied[n - 1];
		if (!e) {
			out.unknown.push(n);
			continue;
		}
		const value = m[2]
			.trim()
			.replace(/\\(\\|n)/g, (_, c) => (c === "n" ? "\n" : "\\"));
		if (!value) continue;
		const i = at.get(n);
		if (i === undefined) {
			at.set(n, out.changes.length);
			out.changes.push({ n, entry: e, text: value });
			continue;
		}
		if (!out.repeated.includes(n)) out.repeated.push(n);
		if (out.changes[i].text !== value) conflict.add(n);
	}
	out.changes = out.changes.filter((c) => !conflict.has(c.n));
	for (const c of out.changes)
		if (holes(c.entry.source).join() !== holes(c.text).join())
			out.holesChanged.push(c.n);
	return out;
}
