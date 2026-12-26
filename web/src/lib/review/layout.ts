// The thumbnail grid's geometry: rows of cards under a heading per set, each
// row at a known height, so only the rows in view are put on the page.

export type GridRow =
	| { kind: "head"; set: string; count: number; top: number; height: number }
	| {
			kind: "cards";
			set: string;
			/** Positions in the filtered list: `from` up to, not including, `to`. */
			from: number;
			to: number;
			top: number;
			height: number;
	  };

export type GridLayout = { rows: GridRow[]; height: number; cols: number };

/** How many cells of `cell` pixels (with `gap` between) fit in `width`. */
export function columnsFor(width: number, cell: number, gap: number): number {
	if (!(width > 0) || !(cell > 0)) return 1;
	return Math.max(1, Math.floor((width + gap) / (cell + gap)));
}

/**
 * The rows for `sets` (each set's name and how many of its cards are
 * shown, in order): a heading row per set when `heads`, then its cards
 * `cols` to a row.
 */
export function gridLayout(
	sets: readonly { set: string; count: number }[],
	cols: number,
	rowHeight: number,
	headHeight: number,
	heads: boolean,
): GridLayout {
	const rows: GridRow[] = [];
	const c = Math.max(1, Math.floor(cols));
	let top = 0;
	let at = 0;
	for (const s of sets) {
		if (!s.count) continue;
		if (heads) {
			rows.push({
				kind: "head",
				set: s.set,
				count: s.count,
				top,
				height: headHeight,
			});
			top += headHeight;
		}
		for (let i = 0; i < s.count; i += c) {
			const n = Math.min(c, s.count - i);
			rows.push({
				kind: "cards",
				set: s.set,
				from: at + i,
				to: at + i + n,
				top,
				height: rowHeight,
			});
			top += rowHeight;
		}
		at += s.count;
	}
	return { rows, height: top, cols: c };
}

/** The first row that ends below `y` (binary search; rows are in order). */
function rowAt(rows: readonly GridRow[], y: number): number {
	let lo = 0;
	let hi = rows.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		const r = rows[mid];
		if (r.top + r.height <= y) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/**
 * The rows between `top` and `bottom` (scroll position and its end), plus
 * `extra` rows on each side: `[first, last]`, inclusive; `[0, -1]` for none.
 */
export function visibleRows(
	rows: readonly GridRow[],
	top: number,
	bottom: number,
	extra = 1,
): [number, number] {
	if (!rows.length || bottom < top) return [0, -1];
	const a = rowAt(rows, Math.max(0, top));
	const b = rowAt(rows, Math.max(0, bottom));
	return [Math.max(0, a - extra), Math.min(rows.length - 1, b + extra)];
}

/** The row holding list position `pos`, or -1. */
export function rowOf(rows: readonly GridRow[], pos: number): number {
	let lo = 0;
	let hi = rows.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const r = rows[mid];
		if (r.kind === "head") {
			// A heading sits before its first card row: look at the next one.
			const next = rows[mid + 1];
			if (next?.kind === "cards" && pos >= next.from && pos < next.to)
				return mid + 1;
			if (next?.kind === "cards" && pos < next.from) hi = mid - 1;
			else lo = mid + 1;
			continue;
		}
		if (pos < r.from) hi = mid - 1;
		else if (pos >= r.to) lo = mid + 1;
		else return mid;
	}
	return -1;
}

/**
 * The scroll position that shows the row at `top` with `height` within a
 * view of `view` pixels scrolled to `scroll`, moving as little as possible.
 */
export function scrollToShow(
	scroll: number,
	view: number,
	top: number,
	height: number,
	pad = 8,
): number {
	if (top - pad < scroll) return Math.max(0, top - pad);
	if (top + height + pad > scroll + view)
		return Math.max(0, top + height + pad - view);
	return scroll;
}
