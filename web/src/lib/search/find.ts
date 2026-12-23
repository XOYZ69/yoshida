// Search and replace across a project's text files: designs, components,
// card files, yoshida.json, the strings files of translations and other
// text. Pure functions over the files, so the window (SearchWindow.svelte)
// and the tests share them.
//
// Files are searched as the bytes are: a UTF-8 byte order mark is kept
// aside and put back, and the text between matches is never touched, so
// line endings and layout stay as written. A replacement with a line break
// in a file with CRLF line ends gets CRLF. Files that are not UTF-8 are
// listed and never searched or written (decoding them would garble them).
// Every changed file is read again the way the core reads it (check.ts):
// one that would become unreadable is refused, never written.
import { checkChange, STRINGS_FILE } from "./check.ts";

export type FileKind =
	| "design"
	| "component"
	| "cards"
	| "manifest"
	| "strings"
	| "other";

export const KINDS: readonly { id: FileKind; label: string }[] = [
	{ id: "design", label: "Designs" },
	{ id: "component", label: "Components" },
	{ id: "cards", label: "Card files" },
	{ id: "manifest", label: "yoshida.json" },
	{ id: "strings", label: "Translations" },
	{ id: "other", label: "Other text" },
];

/** The kind of a searchable file, or null for one that is not text (images, fonts, PDFs). */
export function kindOf(path: string): FileKind | null {
	if (path === "yoshida.json") return "manifest";
	if (/\.design\.json$/i.test(path)) return "design";
	if (/\.component\.json$/i.test(path)) return "component";
	if (/\.cards\.(json|csv)$/i.test(path)) return "cards";
	if (STRINGS_FILE.test(path)) return "strings";
	if (/\.(json|csv|tsv|md|markdown|txt)$/i.test(path)) return "other";
	return null;
}

export type Query = {
	text: string;
	replace: string;
	regex: boolean;
	caseSensitive: boolean;
	wholeWord: boolean;
	/** The kinds searched; empty searches all. */
	kinds: readonly FileKind[];
};

export const emptyQuery = (): Query => ({
	text: "",
	replace: "",
	regex: false,
	caseSensitive: false,
	wholeWord: false,
	kinds: [],
});

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The query as a global regular expression, or why it is not one. */
export function compile(q: Query): { re: RegExp } | { error: string } {
	if (!q.text) return { error: "" };
	const body = q.regex ? q.text : escapeRe(q.text);
	const flags = `g${q.caseSensitive ? "" : "i"}m`;
	const word = (b: string, u: boolean) =>
		u ? `(?<![\\p{L}\\p{N}_])(?:${b})(?![\\p{L}\\p{N}_])` : `\\b(?:${b})\\b`;
	try {
		// Unicode mode, so a whole word knows letters beyond ASCII.
		return {
			re: new RegExp(q.wholeWord ? word(body, true) : body, `${flags}u`),
		};
	} catch {
		try {
			return { re: new RegExp(q.wholeWord ? word(body, false) : body, flags) };
		} catch (e) {
			return {
				error: (e as Error).message.replace(
					/^Invalid regular expression: /,
					"",
				),
			};
		}
	}
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const enc = new TextEncoder();

/** A file's text without its byte order mark, or why it is not searched. */
export function decodeText(
	bytes: Uint8Array,
): { text: string; bom: boolean } | { error: string } {
	const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
	try {
		return { text: utf8.decode(bom ? bytes.subarray(3) : bytes), bom };
	} catch {
		return {
			error:
				"not UTF-8 text: a change would garble its letters; save it as UTF-8 to search it",
		};
	}
}

export function encodeText(text: string, bom: boolean): Uint8Array {
	const body = enc.encode(text);
	if (!bom) return body;
	const out = new Uint8Array(body.length + 3);
	out.set([0xef, 0xbb, 0xbf]);
	out.set(body, 3);
	return out;
}

/** Whether a text's lines end with CRLF (its first line end decides). */
export const usesCrlf = (text: string) => {
	const k = text.indexOf("\n");
	return k > 0 && text[k - 1] === "\r";
};

/**
 * The replacement for one match. Plain mode: the text as typed. Regex mode:
 * $1, $<name>, $&, $`, $' and $$ as in JavaScript, and \n, \t and \\ as
 * escapes. With CRLF line ends, a line break of the typed text becomes CRLF;
 * what the match captured keeps its own line ends.
 */
export function expand(
	q: Pick<Query, "regex" | "replace">,
	m: RegExpExecArray,
	crlf: boolean,
): string {
	const typed = (s: string) => (crlf ? s.replace(/\r?\n/g, "\r\n") : s);
	if (!q.regex) return typed(q.replace);
	const input = m.input ?? "";
	const end = m.index + m[0].length;
	let out = "";
	let lit = "";
	const put = (captured: string) => {
		out += typed(lit) + captured;
		lit = "";
	};
	const re = /\$(\$|&|`|'|<([^>]*)>|(\d{1,2}))|\\([nt\\])/g;
	let at = 0;
	for (let t = re.exec(q.replace); t; t = re.exec(q.replace)) {
		const [all, what, name, num, esc] = t;
		lit += q.replace.slice(at, t.index);
		at = t.index + all.length;
		if (esc) lit += esc === "n" ? "\n" : esc === "t" ? "\t" : "\\";
		else if (what === "$") lit += "$";
		else if (what === "&") put(m[0]);
		else if (what === "`") put(input.slice(0, m.index));
		else if (what === "'") put(input.slice(end));
		else if (name !== undefined) {
			// Without named groups $<name> is literal; with them an unknown one is empty.
			if (m.groups) put(m.groups[name] ?? "");
			else lit += all;
		} else {
			let k = Number(num);
			// $12 with one group is $1 then "2", as in String.replace.
			if (k >= m.length && num.length === 2) {
				k = Number(num[0]);
				if (k > 0 && k < m.length) {
					put(m[k] ?? "");
					lit += num[1];
				} else lit += all;
			} else if (k > 0 && k < m.length) put(m[k] ?? "");
			else lit += all;
		}
	}
	lit += q.replace.slice(at);
	put("");
	return out;
}

/**
 * The files of `marked` (the bytes they had when something was noted about
 * them, e.g. unticked matches) that are changed or gone in `files`.
 */
export function changedSince(
	marked: ReadonlyMap<string, Uint8Array>,
	files: ReadonlyMap<string, Uint8Array>,
): string[] {
	const out: string[] = [];
	for (const [p, was] of marked) {
		const now = files.get(p);
		if (now === was) continue;
		if (!now || now.length !== was.length || now.some((b, i) => b !== was[i]))
			out.push(p);
	}
	return out.sort();
}

export type Match = {
	/** Stable across searches of the same text: the offset and the matched text. */
	key: string;
	start: number;
	end: number;
	line: number;
	col: number;
	/** Text of the line before and after the match, cut to a preview. */
	before: string;
	text: string;
	after: string;
	replacement: string;
};

export type FileResult = {
	path: string;
	kind: FileKind;
	matches: Match[];
};

export type SearchResult = {
	files: FileResult[];
	total: number;
	/** The search stopped at the limit: there are more matches. */
	capped: boolean;
	/** Files of the chosen kinds that were not searched, with why. */
	skipped: { path: string; why: string }[];
	/** Matches per kind (before the kind filter). */
	byKind: Record<FileKind, number>;
	error?: string;
};

export const SEARCH_LIMIT = 10_000;
const PREVIEW_BEFORE = 40;
const PREVIEW_AFTER = 80;

function lineStarts(text: string): number[] {
	const out = [0];
	for (let k = text.indexOf("\n"); k >= 0; k = text.indexOf("\n", k + 1))
		out.push(k + 1);
	return out;
}

function lineOf(starts: number[], pos: number): number {
	let lo = 0;
	let hi = starts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (starts[mid] <= pos) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/** The matches of `re` in one text. Empty matches do not count. */
export function matchesIn(
	text: string,
	re: RegExp,
	q: Pick<Query, "regex" | "replace">,
	limit = SEARCH_LIMIT,
): Match[] {
	const out: Match[] = [];
	const crlf = usesCrlf(text);
	let starts: number[] | null = null;
	re.lastIndex = 0;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		if (m[0] === "") {
			// Past the whole character: in u mode a step into the middle of a
			// surrogate pair goes back to its start, and the same empty match.
			const c = text.codePointAt(re.lastIndex) ?? 0;
			re.lastIndex += re.unicode && c > 0xffff ? 2 : 1;
			continue;
		}
		starts ??= lineStarts(text);
		const start = m.index;
		const end = start + m[0].length;
		const li = lineOf(starts, start);
		const ls = starts[li];
		let le = text.indexOf("\n", end);
		if (le < 0) le = text.length;
		if (text[le - 1] === "\r") le--;
		const lineEnd = Math.max(le, end);
		const pre = text.slice(Math.max(ls, start - PREVIEW_BEFORE), start);
		out.push({
			key: `${start}:${m[0]}`,
			start,
			end,
			line: li + 1,
			col: start - ls + 1,
			before:
				(start - ls > PREVIEW_BEFORE ? "…" : "") + pre.replace(/^\s+/, ""),
			text: m[0],
			after:
				text.slice(end, Math.min(lineEnd, end + PREVIEW_AFTER)) +
				(lineEnd > end + PREVIEW_AFTER ? "…" : ""),
			replacement: expand(q, m, crlf),
		});
		if (out.length >= limit) break;
	}
	return out;
}

/** Every match of the query in the project's text files, grouped by file in path order. */
export function searchFiles(
	files: ReadonlyMap<string, Uint8Array>,
	q: Query,
	limit = SEARCH_LIMIT,
): SearchResult {
	const byKind: Record<FileKind, number> = {
		design: 0,
		component: 0,
		cards: 0,
		manifest: 0,
		strings: 0,
		other: 0,
	};
	const res: SearchResult = {
		files: [],
		total: 0,
		capped: false,
		skipped: [],
		byKind,
	};
	const c = compile(q);
	if ("error" in c) {
		if (c.error) res.error = c.error;
		return res;
	}
	const paths = [...files.keys()].sort();
	for (const path of paths) {
		const kind = kindOf(path);
		if (!kind) continue;
		const wanted = !q.kinds.length || q.kinds.includes(kind);
		const d = decodeText(files.get(path) as Uint8Array);
		if ("error" in d) {
			if (wanted) res.skipped.push({ path, why: d.error });
			continue;
		}
		// One more than the limit, so a file over it alone is seen as capped.
		const ms = matchesIn(d.text, c.re, q, limit + 1);
		byKind[kind] += Math.min(ms.length, limit);
		if (!wanted || !ms.length) continue;
		const left = limit - res.total;
		if (left <= 0) {
			res.capped = true;
			continue;
		}
		const kept = ms.length > left ? ms.slice(0, left) : ms;
		if (kept.length < ms.length) res.capped = true;
		res.total += kept.length;
		res.files.push({ path, kind, matches: kept });
	}
	return res;
}

export type PlannedChange = {
	path: string;
	data: Uint8Array;
	/** Matches replaced. */
	count: number;
	warning?: string;
};

export type ReplacePlan = {
	changes: PlannedChange[];
	/** Files with chosen matches that are left as they are, with why. */
	refused: { path: string; why: string; count: number }[];
	/** Matches replaced in all. */
	count: number;
};

/**
 * What replacing the chosen matches does, worked out against the files as
 * they are now. `chosen` says, per file and match, whether it is replaced.
 * Nothing is written: the caller writes `changes` as one step.
 */
export function planReplace(
	files: ReadonlyMap<string, Uint8Array>,
	q: Query,
	chosen: (path: string, m: Match) => boolean = () => true,
): ReplacePlan {
	const plan: ReplacePlan = { changes: [], refused: [], count: 0 };
	const c = compile(q);
	if ("error" in c) return plan;
	for (const path of [...files.keys()].sort()) {
		const kind = kindOf(path);
		if (!kind || (q.kinds.length && !q.kinds.includes(kind))) continue;
		const d = decodeText(files.get(path) as Uint8Array);
		if ("error" in d) continue;
		const ms = matchesIn(d.text, c.re, q, Number.POSITIVE_INFINITY).filter(
			(m) => chosen(path, m),
		);
		if (!ms.length) continue;
		let out = "";
		let at = 0;
		for (const m of ms) {
			out += d.text.slice(at, m.start) + m.replacement;
			at = m.end;
		}
		out += d.text.slice(at);
		if (out === d.text) continue;
		const v = checkChange(path, d.text, out);
		if (!v.ok) {
			plan.refused.push({ path, why: v.why, count: ms.length });
			continue;
		}
		plan.changes.push({
			path,
			data: encodeText(out, d.bom),
			count: ms.length,
			warning: v.warning,
		});
		plan.count += ms.length;
	}
	return plan;
}

// ------------------------------------------------------------ where a match is

/**
 * Where a match leads: a card (Data stage), a layer and its field (Design),
 * the design's params, or a line of the file (the JSON view).
 */
export type Spot =
	| {
			kind: "card";
			path: string;
			index: number;
			key?: string;
			line: number;
			col: number;
	  }
	| {
			kind: "layer";
			path: string;
			pointer: string;
			field?: string;
			line: number;
			col: number;
	  }
	| { kind: "params"; path: string; param?: string; line: number; col: number }
	| { kind: "line"; path: string; line: number; col: number };

/**
 * The path of keys and indexes to the value at `offset` of a JSON text,
 * e.g. ["layers", 3, "text"]. Tolerant: a broken text gives the path as far
 * as it can be followed.
 */
export function jsonPathAt(text: string, offset: number): (string | number)[] {
	type Frame = {
		arr: boolean;
		key: string | number | null;
		expectKey: boolean;
	};
	const stack: Frame[] = [];
	const path = () =>
		stack.filter((f) => f.key !== null).map((f) => f.key as string | number);
	const n = text.length;
	let i = 0;
	while (i < n) {
		const c = text[i];
		if (c === " " || c === "\t" || c === "\n" || c === "\r") {
			i++;
			continue;
		}
		if (i > offset) break;
		if (c === "{" || c === "[") {
			if (i === offset) return path();
			stack.push({
				arr: c === "[",
				key: c === "[" ? 0 : null,
				expectKey: c === "{",
			});
			i++;
			continue;
		}
		if (c === "}" || c === "]") {
			if (i === offset) {
				const p = path();
				return p.slice(0, -1);
			}
			stack.pop();
			i++;
			continue;
		}
		const top = stack.at(-1);
		if (c === ",") {
			if (top?.arr) (top.key as number)++;
			else if (top) {
				top.expectKey = true;
				top.key = null;
			}
			i++;
			continue;
		}
		if (c === ":") {
			if (top) top.expectKey = false;
			i++;
			continue;
		}
		if (c === '"') {
			let j = i + 1;
			while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
			const isKey = !!top && !top.arr && top.expectKey;
			if (isKey && top) {
				try {
					top.key = JSON.parse(text.slice(i, j + 1));
				} catch {
					top.key = text.slice(i + 1, j);
				}
			}
			if (offset >= i && offset <= j) return path();
			i = j + 1;
			continue;
		}
		let j = i;
		while (j < n && !/[\s,:{}[\]"]/.test(text[j])) j++;
		if (offset >= i && offset < j) return path();
		i = Math.max(j, i + 1);
	}
	return path();
}

/** A JSON pointer from a path of keys and indexes. */
export const pointerOf = (path: readonly (string | number)[]) =>
	path
		.map((s) => `/${String(s).replace(/~/g, "~0").replace(/\//g, "~1")}`)
		.join("");

/**
 * The record of a CSV text an offset is in, counted as the core counts
 * records (blank lines skipped), and the cell: record 0 is the header.
 */
export function csvCellAt(
	text: string,
	offset: number,
): { record: number; cell: number } {
	let record = 0;
	let cell = 0;
	let filled = false;
	let quoted = false;
	let cellStart = true;
	const end = Math.min(offset, text.length);
	let i = text.startsWith("﻿") ? 1 : 0;
	for (; i < end; i++) {
		const ch = text[i];
		if (quoted) {
			if (ch === '"') {
				if (text[i + 1] === '"') i++;
				else quoted = false;
			}
			continue;
		}
		if (ch === '"' && cellStart) {
			quoted = true;
			cellStart = false;
			filled = true;
		} else if (ch === ",") {
			cell++;
			cellStart = true;
			filled = true;
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && text[i + 1] === "\n") i++;
			if (filled) record++;
			cell = 0;
			filled = false;
			cellStart = true;
		} else {
			cellStart = false;
			filled = true;
		}
	}
	return { record, cell };
}

/** Where a match at `offset` of the file at `path` (its text) leads. */
export function spotAt(
	path: string,
	text: string,
	offset: number,
	line: number,
	col: number,
): Spot {
	const kind = kindOf(path);
	const at = { line, col };
	if (kind === "cards" && /\.csv$/i.test(path)) {
		const { record, cell } = csvCellAt(text, offset);
		if (record > 0) {
			const header = text
				.slice(text.startsWith("﻿") ? 1 : 0)
				.split(/\r?\n/, 1)[0];
			const key = header.split(",")[cell]?.replace(/^ +| +$|"/g, "");
			return {
				kind: "card",
				path,
				index: record - 1,
				key: key || undefined,
				...at,
			};
		}
		return { kind: "line", path, ...at };
	}
	if (kind === "cards") {
		const p = jsonPathAt(text, offset);
		if (p[0] === "cards" && typeof p[1] === "number")
			return {
				kind: "card",
				path,
				index: p[1],
				key: typeof p[2] === "string" ? p[2] : undefined,
				...at,
			};
		return { kind: "line", path, ...at };
	}
	if (kind === "design" || kind === "component") {
		const p = jsonPathAt(text, offset);
		if (p[0] === "layers" && typeof p[1] === "number") {
			// The field: the first key after the innermost layer.
			let k = 0;
			for (let s = 0; s + 1 < p.length; s++)
				if (p[s] === "layers" && typeof p[s + 1] === "number") k = s + 2;
			const field = typeof p[k] === "string" ? (p[k] as string) : undefined;
			return { kind: "layer", path, pointer: pointerOf(p), field, ...at };
		}
		if (p[0] === "params")
			return {
				kind: "params",
				path,
				param: typeof p[1] === "string" ? p[1] : undefined,
				...at,
			};
	}
	return { kind: "line", path, ...at };
}
