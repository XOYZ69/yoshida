// The language check's list: every card and language with something to look
// at. What a language does to a card comes from the core (`check_langs`, the
// same rules as `yoshida check`), the missing strings and the problems in a
// strings file from its `strings` op. Pure functions, so they are tested
// without a browser.
import type { Diagnostic, StringEntry } from "../engine";
import type { Files } from "../project";
import { QA_FILE } from "../qa.ts";
import { entryKey, entryPointer } from "./strings.ts";

export type FindingKind = "overflow" | "smaller" | "other" | "missing";

export const KINDS: { id: FindingKind; label: string; title: string }[] = [
	{
		id: "overflow",
		label: "Does not fit",
		title:
			"Text that does not fit its box even at min_size, is cut after max_lines or is longer than max_length",
	},
	{
		id: "smaller",
		label: "Much smaller",
		title: "Text drawn below 80 % of its size in the source language",
	},
	{
		id: "other",
		label: "Other problems",
		title:
			"Anything else that goes wrong in this language only, and strings that match no text",
	},
	{
		id: "missing",
		label: "Missing",
		title: "Texts without a string: the source text is drawn",
	},
];

/** The kind of a problem by its code; a language without a strings file misses every string. */
export function kindOf({
	code,
	path,
}: Pick<Diagnostic, "code" | "path">): FindingKind {
	if (code === 1123 && !path) return "missing";
	if (code === 3203 || code === 3201 || code === 2002) return "overflow";
	return code === 3217 ? "smaller" : "other";
}

export type Finding = {
	kind: FindingKind;
	message: string;
	error: boolean;
	/** The text it is about (`entryKey`), when that is known. */
	text?: string;
	code: number;
};

export type CheckRow = {
	key: string;
	lang: string;
	/** "" for a problem of the strings file itself. */
	set: string;
	/** The card's position; null for a design's texts and a strings file. */
	index: number | null;
	/** The card's id, or the file. */
	name: string;
	findings: Finding[];
	/** How many of its texts have no string. */
	missing: number;
};

/** What a check found for the cards of one set in one language. */
export type SetCheck = { byCard: ReadonlyMap<string, Diagnostic[]> };

export type LangTexts = { entries: StringEntry[]; diagnostics: Diagnostic[] };

type SetLike = { name: string; cards: { id: string }[] };

const MISSING_NAMED = 3;

/**
 * Every card and language with something to look at, in the order of the
 * sets and their cards, a card's languages together. A design's own texts
 * are a row of their own (once per design), and so are problems of a
 * strings file that belong to no text.
 */
export function checkRows(
	langs: readonly string[],
	sets: readonly SetLike[],
	fit: (lang: string, set: string) => SetCheck | undefined,
	texts: ReadonlyMap<string, LangTexts>,
): CheckRow[] {
	type Slot = CheckRow & { at: [number, number, number]; texts: string[] };
	const out = new Map<string, Slot>();
	const setAt = new Map(sets.map((s, i) => [s.name, i]));
	const row = (
		l: number,
		set: string,
		index: number | null,
		name: string,
	): Slot => {
		const lang = langs[l];
		const key = [lang, set, index ?? "", name].join("\u0000");
		let r = out.get(key);
		if (!r) {
			r = {
				key,
				lang,
				set,
				index,
				name,
				findings: [],
				missing: 0,
				texts: [],
				at: [setAt.get(set) ?? -1, index ?? -1, l],
			};
			out.set(key, r);
		}
		return r;
	};
	const rowOf = (l: number, e: StringEntry) =>
		e.kind === "card"
			? row(l, e.set, e.index, e.card ?? "")
			: row(l, e.set, null, e.file);
	const finding = (d: Diagnostic, text?: string): Finding => ({
		kind: kindOf(d),
		message: d.message,
		error: d.severity === "error",
		code: d.code,
		...(text ? { text } : {}),
	});

	for (const [l, lang] of langs.entries()) {
		for (const s of sets) {
			const found = fit(lang, s.name)?.byCard;
			if (!found?.size) continue;
			const seen = new Set<string>();
			for (const [i, c] of s.cards.entries()) {
				// Cards with one id (an error of its own) share what was found.
				if (seen.has(c.id)) continue;
				seen.add(c.id);
				for (const d of found.get(c.id) ?? [])
					row(l, s.name, i, c.id).findings.push(finding(d));
			}
		}
		const t = texts.get(lang);
		if (!t) continue;
		const byPointer = new Map<string, StringEntry[]>();
		for (const d of t.diagnostics)
			if (d.severity !== "hint") byPointer.set(d.path, []);
		for (const e of t.entries) {
			if (byPointer.size) byPointer.get(entryPointer(e))?.push(e);
			if (e.text !== null || !e.needed || !setAt.has(e.set)) continue;
			const r = rowOf(l, e);
			r.missing++;
			r.texts.push(e.key.replace(/\.text$/, ""));
			if (r.missing === 1)
				r.findings.push({
					kind: "missing",
					message: "",
					error: false,
					text: entryKey(e),
					code: 1124,
				});
		}
		const told = new Set<string>();
		for (const d of t.diagnostics) {
			if (d.severity === "hint") continue;
			// The core tells one string's problem for every set that draws it.
			const k = `${d.code}\u0000${d.path}\u0000${d.message}`;
			if (told.has(k)) continue;
			told.add(k);
			const at = byPointer.get(d.path) ?? [];
			for (const e of at) rowOf(l, e).findings.push(finding(d, entryKey(e)));
			if (!at.length)
				row(l, "", null, d.file).findings.push(
					finding({
						...d,
						message: d.path ? `${d.message} (${d.path})` : d.message,
					}),
				);
		}
	}
	const list = [...out.values()].sort(
		(a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.at[2] - b.at[2],
	);
	return list.map(({ at, texts: names, ...r }) => {
		for (const f of r.findings)
			if (f.kind === "missing" && !f.message)
				f.message = `No string for ${names.slice(0, MISSING_NAMED).join(", ")}${
					names.length > MISSING_NAMED
						? ` and ${names.length - MISSING_NAMED} more`
						: ""
				}`;
		return r;
	});
}

export type CheckFilter = {
	langs: ReadonlySet<string>;
	kinds: ReadonlySet<FindingKind>;
	/** A set's name, or "" for every set. */
	set: string;
};

/** Whether the filter keeps the row; leaving out one of its parts, for the counts beside it. */
function keeps(r: CheckRow, f: CheckFilter, but?: "langs" | "kinds") {
	return (
		(but === "langs" || f.langs.has(r.lang)) &&
		(!f.set || r.set === f.set) &&
		(but === "kinds" || r.findings.some((x) => f.kinds.has(x.kind)))
	);
}

/** The rows with a finding of the kinds chosen, those findings first. */
export function filterChecks(
	rows: readonly CheckRow[],
	f: CheckFilter,
): CheckRow[] {
	return rows
		.filter((r) => keeps(r, f))
		.map((r) => {
			const on = r.findings.filter((x) => f.kinds.has(x.kind));
			return on.length === r.findings.length ? r : { ...r, findings: on };
		});
}

/** How many rows each language and each kind would show with the other filters as they are. */
export function checkCounts(rows: readonly CheckRow[], f: CheckFilter) {
	const langs = new Map<string, number>();
	const kinds = new Map<FindingKind, number>();
	for (const r of rows) {
		if (keeps(r, f, "langs")) langs.set(r.lang, (langs.get(r.lang) ?? 0) + 1);
		if (keeps(r, f, "kinds"))
			for (const k of new Set(r.findings.map((x) => x.kind)))
				kinds.set(k, (kinds.get(k) ?? 0) + 1);
	}
	return { langs, kinds };
}

/**
 * Whether a check of language `lang` on the files `a` still holds for `b`:
 * the reviews (qa.json) and the strings of the other languages draw nothing.
 */
export function sameFor(lang: string, a: Files, b: Files): boolean {
	if (a === b) return true;
	const counts = (p: string) =>
		p !== QA_FILE &&
		(!/^lang\/[^/]+\.strings\.json$/.test(p) ||
			p === `lang/${lang}.strings.json`);
	let n = 0;
	for (const [p, d] of a) {
		if (!counts(p)) continue;
		if (b.get(p) !== d) return false;
		n++;
	}
	for (const p of b.keys()) if (counts(p)) n--;
	return n === 0;
}
