// The Review stage's list of cards: every card of every set with its review
// status, the filters (status, set, problems) and stepping through the cards
// a filter keeps. Pure functions, so they are tested without a browser.
import type { Diagnostic } from "../engine";
import {
	openComments,
	type QaDoc,
	type QaSet,
	type QaStatus,
	statusOf,
} from "../qa.ts";

/** One card as the Review stage lists it. */
export type ReviewItem = {
	/** The set's name and its position in the project's sets. */
	set: string;
	si: number;
	/** The card's position in its set and its id. */
	index: number;
	id: string;
	status: QaStatus;
	/** Open comments on the card. */
	open: number;
};

/** "review" keeps every card that still needs a look (all but approved). */
export type StatusFilter = "all" | "review" | QaStatus;
/** Cards with errors, with warnings (errors count too), or all. */
export type ProblemFilter = "all" | "errors" | "warnings";

export type Filter = {
	status: StatusFilter;
	/** A set's name, or "" for every set. */
	set: string;
	problems: ProblemFilter;
};

/** Errors and warnings of a card, by `problemKey`. */
export type Problems = ReadonlyMap<
	string,
	{ errors: number; warnings: number }
>;

export const problemKey = (set: string, id: string) => `${set}\u0000${id}`;

type SetLike = { name: string; cards: { id: string }[] };

/** Every card of every set, in the sets' order, with its status. */
export function reviewItems(
	sets: readonly SetLike[],
	qa: readonly QaSet[],
	doc: QaDoc,
): ReviewItem[] {
	const out: ReviewItem[] = [];
	sets.forEach((s, si) => {
		const q = qa[si];
		const entries = q ? doc.cards[q.key] : undefined;
		s.cards.forEach((c, index) => {
			const e = entries?.[c.id];
			out.push({
				set: s.name,
				si,
				index,
				id: c.id,
				status: statusOf(e, q?.cards[index]?.hash ?? ""),
				open: openComments(e).length,
			});
		});
	});
	return out;
}

export function statusMatches(f: StatusFilter, s: QaStatus): boolean {
	if (f === "all") return true;
	if (f === "review") return s !== "approved";
	return f === s;
}

function problemMatches(f: ProblemFilter, item: ReviewItem, p: Problems) {
	if (f === "all") return true;
	const n = p.get(problemKey(item.set, item.id));
	if (!n) return false;
	return f === "errors" ? n.errors > 0 : n.errors + n.warnings > 0;
}

/** Whether the filter keeps the card. */
export function matches(item: ReviewItem, f: Filter, p: Problems): boolean {
	return (
		(!f.set || item.set === f.set) &&
		statusMatches(f.status, item.status) &&
		problemMatches(f.problems, item, p)
	);
}

export type Counts = {
	/** Cards of each status, within the set and problem filters. */
	status: Record<QaStatus, number> & { all: number; review: number };
	/** Cards of each set, within the status and problem filters. */
	sets: Map<string, number>;
	/** Cards with errors, and with errors or warnings, within the set and status filters. */
	errors: number;
	warnings: number;
};

/** What each choice of a filter would keep, given the other two. */
export function counts(
	items: readonly ReviewItem[],
	f: Filter,
	p: Problems,
): Counts {
	const status = {
		all: 0,
		review: 0,
		unreviewed: 0,
		approved: 0,
		"needs-changes": 0,
		stale: 0,
	};
	const sets = new Map<string, number>();
	let errors = 0;
	let warnings = 0;
	for (const it of items) {
		const inSet = !f.set || it.set === f.set;
		const inStatus = statusMatches(f.status, it.status);
		const inProblems = problemMatches(f.problems, it, p);
		if (inSet && inProblems) {
			status.all++;
			status[it.status]++;
			if (it.status !== "approved") status.review++;
		}
		if (inStatus && inProblems) sets.set(it.set, (sets.get(it.set) ?? 0) + 1);
		if (inSet && inStatus) {
			const n = p.get(problemKey(it.set, it.id));
			if (n?.errors) errors++;
			if (n && n.errors + n.warnings) warnings++;
		}
	}
	return { status, sets, errors, warnings };
}

/** Position of the card in the list, or -1. */
export function findItem(
	items: readonly ReviewItem[],
	set: string,
	index: number,
): number {
	// The list is in the sets' order, so most lookups are near the start of a set.
	for (let i = 0; i < items.length; i++)
		if (items[i].set === set && items[i].index === index) return i;
	return -1;
}

/**
 * The next (`by` 1) or previous (-1) card after position `from` that `keep`
 * accepts, wrapping round when `wrap`; -1 when there is none. `from` may be
 * a card the filter does not keep (it was just approved), or -1 to start
 * at the beginning (or the end, going back).
 */
export function stepItem(
	items: readonly ReviewItem[],
	from: number,
	by: 1 | -1,
	keep: (it: ReviewItem) => boolean,
	wrap = false,
): number {
	const n = items.length;
	if (!n) return -1;
	let i = from < 0 ? (by > 0 ? -1 : n) : from;
	for (let k = 0; k < n; k++) {
		i += by;
		if (i >= n || i < 0) {
			if (!wrap) return -1;
			i = (i + n) % n;
		}
		if (i === from) return -1;
		if (keep(items[i])) return i;
	}
	return -1;
}

/**
 * Errors and warnings of each card, from the problems that name a card:
 * the project check, the card checks that ran (by set) and the thumbnails'
 * own renders. A card's problem counted by more than one is counted once.
 */
export function cardProblems(
	sets: readonly {
		name: string;
		design: string;
		cards_file: string | null;
		cards: { id: string }[];
	}[],
	check: readonly Diagnostic[],
	bySet: ReadonlyMap<string, readonly Diagnostic[]>,
	thumbs: ReadonlyMap<string, { errors: number; warnings: number }> = new Map(),
): Map<string, { errors: number; warnings: number }> {
	const out = new Map<string, { errors: number; warnings: number }>();
	const seen = new Set<string>();
	const add = (set: string, d: Diagnostic) => {
		if (!d.card || d.severity === "hint") return;
		const k = problemKey(set, d.card);
		const dk = `${k}\u0000${d.severity}\u0000${d.code}\u0000${d.path}\u0000${d.message}`;
		if (seen.has(dk)) return;
		seen.add(dk);
		const n = out.get(k) ?? { errors: 0, warnings: 0 };
		if (d.severity === "error") n.errors++;
		else n.warnings++;
		out.set(k, n);
	};
	const byFile = new Map<string, string[]>();
	for (const s of sets) {
		for (const f of [s.cards_file, s.design])
			if (f) byFile.set(f, [...(byFile.get(f) ?? []), s.name]);
	}
	for (const d of check) {
		if (!d.card) continue;
		for (const s of byFile.get(d.file) ?? []) add(s, d);
	}
	for (const [set, ds] of bySet) for (const d of ds) add(set, d);
	// A thumbnail's own problems are only a count: they add where the
	// checks found less.
	for (const [k, t] of thumbs) {
		const n = out.get(k) ?? { errors: 0, warnings: 0 };
		n.errors = Math.max(n.errors, t.errors);
		n.warnings = Math.max(n.warnings, t.warnings);
		if (n.errors || n.warnings) out.set(k, n);
	}
	return out;
}
