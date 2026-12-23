// How the Translate stage's preview places its cards: side by side, one
// above the other, or a grid of languages; and what each language still
// lacks for the card shown. Pure, so the tests can call it.
import type { StringEntry } from "../engine";
import { type StringsRead, stringIn } from "./strings.ts";

export const PREVIEW_LAYOUTS = ["side", "stack", "grid"] as const;
/** The source beside the language, above it, or every language at once. */
export type PreviewLayout = (typeof PREVIEW_LAYOUTS)[number];

/** Space around a card in its tile: both sides, the caption, below. */
const SIDES = 16;
export const CAPTION = 20;
const BELOW = 8;
/** What a scroll bar may take. */
const BAR = 14;
/** The narrowest card in the grid: with less room for all, it scrolls. */
const MIN = { portrait: 96, landscape: 130 };

export type Tiles = {
	cols: number;
	/** The box of one card, in CSS pixels. */
	w: number;
	h: number;
	/** One row with its caption and margins. */
	row: number;
	/** The rows do not fit: the grid scrolls. */
	scrolls: boolean;
};

/**
 * The tiles for `n` cards of `cw` × `ch` in a panel of `w` × `h`: as large
 * as they get with all of them in view, or, when that makes them too
 * small to compare, as many columns as fit and the rest to scroll to.
 */
export function tilesFor(
	layout: PreviewLayout,
	n: number,
	w: number,
	h: number,
	cw: number,
	ch: number,
	/** Height under each card for controls, and the narrowest column. */
	{ under = 0, minCol = 0 } = {},
): Tiles {
	const at = (cols: number): Tiles => {
		const row = h / Math.ceil(n / cols);
		return {
			cols,
			w: Math.max(0, w / cols - SIDES),
			h: Math.max(0, row - CAPTION - BELOW - under),
			row,
			scrolls: false,
		};
	};
	if (layout === "side") return at(2);
	if (layout === "stack") return at(1);
	const width = (t: Tiles) => Math.min(t.w, (t.h * cw) / ch);
	let best = at(1);
	const wide = (cols: number) => !minCol || cols === 1 || w / cols >= minCol;
	for (let cols = 2; cols <= n && wide(cols); cols++) {
		const t = at(cols);
		if (width(t) > width(best)) best = t;
	}
	const min = cw > ch ? MIN.landscape : MIN.portrait;
	if (width(best) >= min) return best;
	const room = w - BAR;
	const cols = Math.min(
		n,
		Math.max(1, Math.floor(room / Math.max(min + SIDES, minCol))),
	);
	const tw = Math.max(0, room / cols - SIDES);
	// Never higher than the panel, so a whole card can be seen.
	const th = Math.min(
		(tw * ch) / cw,
		Math.max(min / 2, h - CAPTION - BELOW - under),
	);
	const row = Math.ceil(th) + CAPTION + BELOW + under;
	return {
		cols,
		w: tw,
		h: th,
		row,
		scrolls: Math.ceil(n / cols) * row > h,
	};
}

/** The size of a picture that fills a tile's box, its shape kept. */
export function fitIn(t: Tiles, w: number, h: number) {
	if (!w || !h || t.w <= 0 || t.h <= 0) return { w: 0, h: 0 };
	const k = Math.min(t.w / w, t.h / h);
	return {
		w: Math.max(1, Math.floor(w * k)),
		h: Math.max(1, Math.floor(h * k)),
	};
}

/** The first and last tile in view of a grid scrolled to `top`. */
export function inView(t: Tiles, n: number, top: number, h: number) {
	if (!t.scrolls) return { from: 0, to: n - 1 };
	const first = Math.max(0, Math.floor(top / t.row));
	const last = Math.max(first, Math.ceil((top + h) / t.row) - 1);
	return { from: first * t.cols, to: Math.min(n - 1, (last + 1) * t.cols - 1) };
}

/**
 * Bitmap pixels per canvas pixel for a card `shown` CSS pixels wide: twice
 * that for a sharp picture on dense screens, in steps, so a panel dragged
 * a little wider keeps its pictures; never above full size.
 */
export function scaleFor(shown: number, cw: number): number {
	if (shown <= 0 || cw <= 0) return 0;
	const need = Math.max(0.05, (shown * 2) / cw);
	return Math.min(1, 1.25 ** Math.ceil(Math.log(need) / Math.log(1.25)));
}

/** What a language has for one card. */
export type LangState = {
	/** Texts of the card that need a string and have none: the source text is drawn. */
	missing: StringEntry[];
	/** Texts of the card that need a string. */
	needed: number;
	/** Why its strings could not be read. */
	error: string;
};

/** The state of a language for a card, from the card's texts and the language's strings file. */
export function langState(texts: StringEntry[], read: StringsRead): LangState {
	const needed = texts.filter((e) => e.needed);
	return {
		missing: read.error
			? []
			: needed.filter((e) => stringIn(read.doc, e) === null),
		needed: needed.length,
		error: read.error,
	};
}

/**
 * The texts a card draws: its own, and those of the design files it is made
 * of (`files`: the design and the components it includes). The core lists a
 * design text once, with the first set that draws it.
 */
export function textsOfCard(
	entries: StringEntry[],
	set: string,
	index: number,
	files: Set<string>,
): StringEntry[] {
	return entries.filter((e) =>
		e.kind === "card" ? e.set === set && e.index === index : files.has(e.file),
	);
}
