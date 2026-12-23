// A card data file (*.cards.json or *.cards.csv) as rows the Data stage can
// read and change. Edits go to the file's own rows, by their position in the
// file, and keep everything the editor does not know: other top-level keys,
// keys that are not params, columns no param reads, a CSV file's byte order
// mark and line endings. JSON is written in the canonical layout (as
// `yoshida fmt` and every other edit in the editor write it); CSV cells are
// quoted only where they need it.
//
// A card whose position changes and that has no id of its own gets its
// current (position-based) id written first, so it keeps its review, pins
// and file names.
import { formatJson, parseCsv, writeCsv } from "../project.ts";

export type JsonCards = {
	kind: "json";
	doc: Record<string, unknown>;
	/** The `cards` array of `doc` (the same array). */
	cards: unknown[];
};

export type CsvCards = {
	kind: "csv";
	header: string[];
	rows: string[][];
	bom: boolean;
	eol: "\n" | "\r\n";
};

export type CardsFile = JsonCards | CsvCards;

/** A value change: `value` undefined clears it (the card uses the default). */
export type Edit = { row: number; key: string; value: unknown };

const isObj = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);

/** Whether file bytes start with a UTF-8 byte order mark (decoded text no longer shows it). */
export const hasBom = (d: Uint8Array | undefined) =>
	!!d && d[0] === 0xef && d[1] === 0xbb && d[2] === 0xbf;

/**
 * Reads a card data file; throws when it cannot be read (broken JSON, no
 * cards array). `bom`: the file's bytes start with a byte order mark (the
 * decoded text has lost it), so a CSV file is written back with it.
 */
export function readCards(path: string, text: string, bom = false): CardsFile {
	if (path.endsWith(".csv")) {
		const rows = parseCsv(text);
		const header = rows.shift() ?? [];
		return {
			kind: "csv",
			header,
			rows,
			bom: bom || text.startsWith("\uFEFF"),
			eol: /\r\n/.test(text) ? "\r\n" : "\n",
		};
	}
	const doc = JSON.parse(text);
	if (!isObj(doc)) throw new Error("the file is not a JSON object");
	if (doc.cards === undefined) doc.cards = [];
	if (!Array.isArray(doc.cards)) throw new Error('"cards" is not an array');
	return { kind: "json", doc, cards: doc.cards };
}

export function writeCards(f: CardsFile): string {
	if (f.kind === "json") return formatJson(f.doc);
	if (!f.header.length && !f.rows.length) return "";
	let out = writeCsv([f.header, ...f.rows]);
	if (f.eol === "\r\n") out = out.replace(/\n/g, "\r\n");
	// writeCsv quotes cells with line breaks, so only record ends are bare "\n".
	if (f.eol === "\r\n") out = fixQuotedBreaks(out);
	return (f.bom ? "\uFEFF" : "") + out;
}

/**
 * Undoes the CRLF conversion inside quoted cells: a line break typed in a
 * cell stays as it was written ("\n"), only record ends become "\r\n".
 */
function fixQuotedBreaks(s: string): string {
	let out = "";
	let quoted = false;
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (ch === '"') quoted = !quoted;
		if (quoted && ch === "\r" && s[i + 1] === "\n") continue;
		out += ch;
	}
	return out;
}

export function cardCount(f: CardsFile): number {
	return f.kind === "json" ? f.cards.length : f.rows.length;
}

/** Whether a row is a card the core reads (an object; a CSV row as long as the header). */
export function rowOk(f: CardsFile, i: number): boolean {
	return f.kind === "json"
		? isObj(f.cards[i])
		: f.rows[i]?.length === f.header.length;
}

/** The column of a key in a CSV file (the core trims spaces around header names), or -1. */
export function colOf(f: CsvCards, key: string): number {
	return f.header.findIndex((h) => h.trim() === key);
}

/** The id the row was given, or null. */
export function ownId(f: CardsFile, i: number): string | null {
	if (f.kind === "json") {
		const c = f.cards[i];
		return isObj(c) && typeof c.id === "string" ? c.id : null;
	}
	const col = colOf(f, "id");
	const v = col >= 0 ? f.rows[i]?.[col] : undefined;
	return v ? v : null;
}

/** The id of the card at `i`: its own, else its position (001, 002, ...), as the core names it. */
export function rowId(f: CardsFile, i: number): string {
	return ownId(f, i) ?? defaultId(i);
}

export const defaultId = (i: number) => String(i + 1).padStart(3, "0");

/** The row's own value of `key` (undefined when the card does not set it; a CSV cell is text). */
export function rawValue(f: CardsFile, i: number, key: string): unknown {
	if (f.kind === "json") {
		const c = f.cards[i];
		return isObj(c) ? c[key] : undefined;
	}
	const col = colOf(f, key);
	const v = col >= 0 ? f.rows[i]?.[col] : undefined;
	return v === "" ? undefined : v;
}

/** The keys of a row the design does not read (kept, shown as extra). */
export function extraKeys(f: CardsFile, known: Set<string>): string[] {
	const out = new Set<string>();
	if (f.kind === "json") {
		for (const c of f.cards)
			if (isObj(c))
				for (const k of Object.keys(c)) if (!known.has(k)) out.add(k);
	} else for (const h of f.header) if (!known.has(h.trim())) out.add(h.trim());
	out.delete("id");
	return [...out];
}

function cellText(value: unknown): string {
	if (value === undefined || value === null) return "";
	return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** Changes values of cards. Throws for a row the core cannot read (it would be rewritten). */
export function applyEdits(f: CardsFile, edits: Edit[]) {
	for (const e of edits) {
		if (!rowOk(f, e.row))
			throw new Error(
				`card ${e.row + 1} cannot be read; fix it in the file first`,
			);
		if (e.key === "id") {
			setId(f, e.row, cellText(e.value));
			continue;
		}
		if (f.kind === "json") {
			const c = f.cards[e.row] as Record<string, unknown>;
			if (e.value === undefined) delete c[e.key];
			else c[e.key] = e.value;
			continue;
		}
		let col = colOf(f, e.key);
		if (col < 0) {
			if (e.value === undefined) continue;
			// Rows the core skips (wrong number of cells) are left as written.
			const n = f.header.length;
			f.header.push(e.key);
			for (const r of f.rows) if (r.length === n) r.push("");
			col = f.header.length - 1;
		}
		f.rows[e.row][col] = cellText(e.value);
	}
}

/** Gives a card an id of its own (first key in JSON; an id column is added to CSV). */
export function setId(f: CardsFile, i: number, id: string) {
	if (f.kind === "json") {
		const c = f.cards[i];
		if (!isObj(c)) return;
		const rest = Object.entries(c).filter(([k]) => k !== "id");
		f.cards[i] = { id, ...Object.fromEntries(rest) };
		return;
	}
	f.rows[i][ensureIdColumn(f)] = id;
}

function ensureIdColumn(f: CsvCards): number {
	let col = colOf(f, "id");
	if (col < 0) {
		const n = f.header.length;
		f.header.unshift("id");
		for (const r of f.rows) if (r.length === n) r.unshift("");
		col = 0;
	}
	return col;
}

/** Writes the position-based id of every card from `from` on that has none, before positions change. */
function pinIds(f: CardsFile, from: number) {
	const n = cardCount(f);
	for (let i = Math.max(0, from); i < n; i++)
		if (rowOk(f, i) && ownId(f, i) === null) setId(f, i, defaultId(i));
}

/** An id not in `taken`: `base`, else base_copy, base_copy2, ... */
export function freeId(taken: Set<string>, base: string) {
	if (!taken.has(base)) return base;
	const stem = base.replace(/_copy\d*$/, "");
	for (let n = 1; ; n++) {
		const id = `${stem}_copy${n === 1 ? "" : n}`;
		if (!taken.has(id)) return id;
	}
}

/** A new numbered id (004, 005, ...) not in `taken`. */
export function newId(taken: Set<string>) {
	for (let n = taken.size + 1; ; n++) {
		const id = defaultId(n - 1);
		if (!taken.has(id)) return id;
	}
}

export function allIds(f: CardsFile): Set<string> {
	const out = new Set<string>();
	for (let i = 0; i < cardCount(f); i++) out.add(rowId(f, i));
	return out;
}

/** Adds `count` new cards at position `at`; returns their positions. */
export function addCards(f: CardsFile, at: number, count = 1): number[] {
	at = Math.max(0, Math.min(at, cardCount(f)));
	pinIds(f, at);
	const taken = allIds(f);
	const ids: string[] = [];
	for (let k = 0; k < count; k++) {
		const id = newId(taken);
		taken.add(id);
		ids.push(id);
	}
	if (f.kind === "json") f.cards.splice(at, 0, ...ids.map((id) => ({ id })));
	else {
		const col = ensureIdColumn(f);
		f.rows.splice(
			at,
			0,
			...ids.map((id) => {
				const row = f.header.map(() => "");
				row[col] = id;
				return row;
			}),
		);
	}
	return ids.map((_, k) => at + k);
}

/** Copies the cards at `rows`, each right after the last of them; returns the copies' positions. */
export function duplicateCards(f: CardsFile, rows: number[]): number[] {
	const sorted = [...new Set(rows)]
		.filter((i) => rowOk(f, i))
		.sort((a, b) => a - b);
	if (!sorted.length) return [];
	const at = sorted.at(-1)! + 1;
	pinIds(f, 0);
	const taken = allIds(f);
	const copies = sorted.map((i) => {
		const id = freeId(taken, rowId(f, i));
		taken.add(id);
		if (f.kind === "json") {
			const src = f.cards[i] as Record<string, unknown>;
			const copy = JSON.parse(JSON.stringify(src)) as Record<string, unknown>;
			delete copy.id;
			return { id, ...copy };
		}
		const row = [...f.rows[i]];
		row[ensureIdColumn(f)] = id;
		return row;
	});
	if (f.kind === "json") f.cards.splice(at, 0, ...copies);
	else f.rows.splice(at, 0, ...(copies as string[][]));
	return copies.map((_, k) => at + k);
}

/** Removes the cards at `rows`. */
export function deleteCards(f: CardsFile, rows: number[]) {
	const set = new Set(rows);
	if (!set.size) return;
	pinIds(f, Math.min(...set));
	if (f.kind === "json") {
		const keep = f.cards.filter((_, i) => !set.has(i));
		f.cards.length = 0;
		f.cards.push(...keep);
	} else f.rows = f.rows.filter((_, i) => !set.has(i));
}

/**
 * Moves the cards at `rows` one place up (-1) or down (1) as a block;
 * returns their new positions, or null when they are at the edge.
 */
export function moveCards(
	f: CardsFile,
	rows: number[],
	by: -1 | 1,
): number[] | null {
	const sel = [...new Set(rows)].sort((a, b) => a - b);
	const n = cardCount(f);
	if (!sel.length || (by < 0 ? sel[0] === 0 : sel.at(-1) === n - 1))
		return null;
	const order = Array.from({ length: n }, (_, i) => i);
	const set = new Set(sel);
	// Each selected card swaps with the unselected neighbour on that side.
	if (by < 0) {
		for (let k = 1; k < n; k++)
			if (set.has(order[k]) && !set.has(order[k - 1]))
				[order[k - 1], order[k]] = [order[k], order[k - 1]];
	} else {
		for (let k = n - 2; k >= 0; k--)
			if (set.has(order[k]) && !set.has(order[k + 1]))
				[order[k + 1], order[k]] = [order[k], order[k + 1]];
	}
	reorderCards(f, order);
	return sel.map((i) => order.indexOf(i));
}

/** Puts the cards in `order` (old positions, each once). */
export function reorderCards(f: CardsFile, order: number[]) {
	const n = cardCount(f);
	if (order.length !== n || new Set(order).size !== n)
		throw new Error("the new order must hold every card once");
	const first = order.findIndex((o, i) => o !== i);
	if (first < 0) return;
	pinIds(f, first);
	if (f.kind === "json") {
		const next = order.map((i) => f.cards[i]);
		f.cards.length = 0;
		f.cards.push(...next);
	} else f.rows = order.map((i) => f.rows[i]);
}

/** The position in the file of the card with this id (the first, when ids repeat), or -1. */
export function rowOfId(f: CardsFile, id: string): number {
	for (let i = 0; i < cardCount(f); i++) if (rowId(f, i) === id) return i;
	return -1;
}

/**
 * Sets (or with `undefined`, clears) one value of a card given by its id,
 * and returns the new file text. `index` (the card's place among the cards
 * the check read) is used when no card has that id.
 */
export function setCardValueById(
	path: string,
	text: string,
	card: { id: string; index: number },
	key: string,
	value: unknown,
	bom = false,
): string {
	const f = readCards(path, text, bom);
	const at = rowOfId(f, card.id);
	applyEdits(f, [{ row: at >= 0 ? at : card.index, key, value }]);
	return writeCards(f);
}
