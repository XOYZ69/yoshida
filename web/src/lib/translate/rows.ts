// The rows of the Translate stage's table: each text of the project with its
// status in the shown language and its problems, and the filters over them.
import type { Diagnostic, Param, StringEntry } from "../engine";
import type { StatusFilter } from "./state.svelte";
import {
	entryKey,
	entryPointer,
	holes,
	type StringStatus,
	statusOf,
	textLength,
} from "./strings.ts";

export type Row = {
	/**
	 * The row's own key: the place of its string (`entryKey`), with `#2`,
	 * `#3`… added for a text whose place another row has already (a card id
	 * given twice in a file, which the core reports).
	 */
	key: string;
	entry: StringEntry;
	status: StringStatus;
	/** What is wrong with the string, in words. */
	problems: string[];
	/** max_length of the param, for the length bar; null without. */
	max: number | null;
};

/** What the rows need to know about problems. */
export type ProblemSources = {
	/** The params of each set by name, for max_length. */
	params: Map<string, Param[]>;
	/** Problems in the strings file (the core's), by JSON pointer. */
	diagnostics: Diagnostic[];
	/** Problems the language brings to a card (fit checks and previews); undefined when not known. */
	fit: (set: string, card: string) => Diagnostic[] | undefined;
};

/** max_length of the param a card text is the value of; null for design texts and list fields. */
export function maxLength(
	e: StringEntry,
	params: Map<string, Param[]>,
): number | null {
	if (e.kind !== "card" || e.key.includes(".")) return null;
	const p = params.get(e.set)?.find((x) => x.name === e.key);
	return typeof p?.max_length === "number" ? p.max_length : null;
}

/** The rows of `entries`, with what differs from `edits` (strings written but not yet read back) applied. */
export function makeRows(
	entries: StringEntry[],
	src: ProblemSources,
	edits: Map<string, string | null> = new Map(),
): Row[] {
	const byPtr = new Map<string, string[]>();
	for (const d of src.diagnostics) {
		if (d.code === 1123 || d.severity === "hint") continue;
		const list = byPtr.get(d.path) ?? [];
		list.push(d.message);
		byPtr.set(d.path, list);
	}
	const seen = new Map<string, number>();
	return entries.map((raw) => {
		const place = entryKey(raw);
		const n = (seen.get(place) ?? 0) + 1;
		seen.set(place, n);
		const key = n === 1 ? place : `${place}\u0000#${n}`;
		const entry = edits.has(place)
			? { ...raw, text: edits.get(place) ?? null }
			: raw;
		const problems = [...(byPtr.get(entryPointer(entry)) ?? [])];
		const max = maxLength(entry, src.params);
		if (entry.text !== null) {
			if (max !== null && textLength(entry.text) > max)
				problems.push(
					`${textLength(entry.text)} characters, more than max_length ${max}`,
				);
			if (
				entry.kind === "design" &&
				holes(entry.text).join() !== holes(entry.source).join()
			)
				problems.push("Its {…} differ from the source text's");
			if (entry.kind === "card" && entry.card !== null) {
				const fit = src.fit(entry.set, entry.card);
				if (fit?.length) problems.push(...fit.map((d) => d.message));
			}
		}
		return { key, entry, status: statusOf(entry), problems, max };
	});
}

export type Filter = {
	set: string;
	status: StatusFilter;
	query: string;
	designs: boolean;
	/** Texts without letters too (they need no string). */
	free: boolean;
};

/** Whether a row's status and problems fit the status filter. */
export function statusMatches(f: StatusFilter, r: Row): boolean {
	switch (f) {
		case "all":
			return true;
		case "missing":
			return r.status === "missing";
		case "todo":
			return r.status === "missing" || r.status === "same";
		case "done":
			return r.status === "done" || r.status === "same";
		case "problems":
			return r.problems.length > 0;
		default:
			return false;
	}
}

/** Words of the query that every shown row holds (in its source, string, file, card or key), case ignored. */
export function queryMatches(query: string, r: Row): boolean {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return true;
	const e = r.entry;
	const hay =
		`${e.source}\n${e.text ?? ""}\n${e.file}\n${e.card ?? ""}\n${e.key}`.toLowerCase();
	return words.every((w) => hay.includes(w));
}

export function filterRows(rows: Row[], f: Filter): Row[] {
	return rows.filter(
		(r) =>
			(f.designs || r.entry.kind !== "design") &&
			(f.free || r.status !== "free") &&
			(!f.set || r.entry.set === f.set) &&
			statusMatches(f.status, r) &&
			queryMatches(f.query, r),
	);
}

/** How many rows each status filter would show with the other filters as they are. */
export function statusCounts(
	rows: Row[],
	f: Filter,
): Record<Exclude<StatusFilter, "unused">, number> {
	const base = rows.filter(
		(r) =>
			(f.designs || r.entry.kind !== "design") &&
			(f.free || r.status !== "free") &&
			(!f.set || r.entry.set === f.set) &&
			queryMatches(f.query, r),
	);
	const n = (s: StatusFilter) => base.filter((r) => statusMatches(s, r)).length;
	return {
		all: base.length,
		missing: n("missing"),
		todo: n("todo"),
		done: n("done"),
		problems: n("problems"),
	};
}

/** Texts that need a string, and how many have one: the progress of a language. */
export function progress(rows: Row[]): { done: number; total: number } {
	let done = 0;
	let total = 0;
	for (const r of rows) {
		if (r.status === "free") continue;
		total++;
		if (r.status !== "missing") done++;
	}
	return { done, total };
}

/** The row after `from` (or before, with `dir` -1) that is missing a string; null when there is none. */
export function nextMissing(
	rows: Row[],
	from: number,
	dir: 1 | -1 = 1,
): number | null {
	const n = rows.length;
	for (let k = 1; k <= n; k++) {
		const i = (((from + dir * k) % n) + n) % n;
		if (rows[i].status === "missing") return i;
	}
	return null;
}
