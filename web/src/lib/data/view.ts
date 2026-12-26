// Which cards the grid shows and in which order: a filter and a sort over
// the cards of a set. Only the view changes; the file keeps its order.

export type Sort = { key: string; dir: 1 | -1 };

/** Words that must all be found: anywhere in the row, or in one column (`key:text`). */
export type Filter = { any: string[]; by: { key: string; text: string }[] };

/**
 * Reads a filter: words separated by spaces ("..." keeps spaces), each
 * matched case-insensitively. `name:dragon` looks only in the column `name`
 * (any of `keys`, case-insensitive); `name:` with nothing after it finds the
 * cards that leave that column empty.
 */
export function parseFilter(q: string, keys: string[]): Filter {
	const out: Filter = { any: [], by: [] };
	const byLower = new Map(keys.map((k) => [k.toLowerCase(), k]));
	for (const m of q.matchAll(/(?:([^\s:"]+):)?(?:"([^"]*)"?|(\S*))/g)) {
		if (!m[0]) continue;
		const word = (m[2] ?? m[3] ?? "").toLowerCase();
		const key = m[1] ? byLower.get(m[1].toLowerCase()) : undefined;
		if (key) out.by.push({ key, text: word });
		else if (m[1]) out.any.push(`${m[1].toLowerCase()}:${word}`);
		else if (word) out.any.push(word);
	}
	return out;
}

export const emptyFilter = (f: Filter) => !f.any.length && !f.by.length;

export type ViewSource = {
	count: number;
	/** The text of a cell as the grid shows it. */
	text: (row: number, key: string) => string;
	/** All of a row's text, lower case (cache it: it is asked once per row per filter). */
	hay: (row: number) => string;
	/** The value to sort a column by. */
	value: (row: number, key: string) => unknown;
	compare: (key: string, a: unknown, b: unknown) => number;
	/** Extra condition (e.g. a review status), applied after the words. */
	keep?: (row: number) => boolean;
};

/** The rows to show, in the order to show them (positions in the file). */
export function viewOrder(
	src: ViewSource,
	filter: Filter,
	sort: Sort | null,
): number[] {
	let rows = Array.from({ length: src.count }, (_, i) => i);
	if (!emptyFilter(filter))
		rows = rows.filter((i) => {
			const hay = filter.any.length ? src.hay(i) : "";
			for (const w of filter.any) if (!hay.includes(w)) return false;
			for (const b of filter.by) {
				const t = src.text(i, b.key).toLowerCase();
				if (b.text === "" ? t !== "" : !t.includes(b.text)) return false;
			}
			return true;
		});
	if (src.keep) rows = rows.filter(src.keep);
	if (sort) {
		const vals = new Map(rows.map((i) => [i, src.value(i, sort.key)]));
		const none = (v: unknown) => v === undefined || v === null || v === "";
		// Stable: equal values keep the file order. Empty cells stay last both ways.
		rows.sort((a, b) => {
			const va = vals.get(a);
			const vb = vals.get(b);
			if (none(va) || none(vb))
				return (none(va) ? 1 : 0) - (none(vb) ? 1 : 0) || a - b;
			return sort.dir * src.compare(sort.key, va, vb) || a - b;
		});
	}
	return rows;
}

/** The next sort for a click on a column header: up, down, then file order. */
export function nextSort(cur: Sort | null, key: string): Sort | null {
	if (!cur || cur.key !== key) return { key, dir: 1 };
	return cur.dir === 1 ? { key, dir: -1 } : null;
}
