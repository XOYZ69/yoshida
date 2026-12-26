// The watch strip under the canvas: which cards of a set to show while a
// design is edited. Besides the current card and the pinned ones, it picks
// the cards that test the design hardest: the longest text of a text param,
// the most items of a list param, one card for each value of an enum and the
// smallest and largest value of a number that change the look. No I/O here
// (tests/watch.mjs).

/** What the picker reads of a param (engine.ts `Param`). */
export type WatchParam = {
	name: string;
	type: string;
	default?: unknown;
	options?: string[];
};

/** What the picker reads of a card (engine.ts `CardInfo`). */
export type WatchCard = { id: string; values: Record<string, unknown> };

export type WatchPick = {
	index: number;
	id: string;
	/** Why it is shown: "longest name", "most tags", "kind: event", "pinned", "current". */
	reasons: string[];
	pinned: boolean;
};

export type WatchOptions = {
	/** The current card's index; -1 for none. */
	current: number;
	/** Ids of the pinned cards, in the order they were pinned. */
	pinned?: string[];
	/** Whether an enum or number param changes how a card looks (default: every one does). */
	looks?: (param: string) => boolean;
	/** At most this many cards picked from the data, besides the current and pinned ones. */
	auto?: number;
	/** Text params looked at (the first ones). */
	texts?: number;
	/** List params looked at (the first ones). */
	lists?: number;
	/** Enum params looked at, and values of each. */
	enums?: number;
	values?: number;
	/** Number params looked at (their smallest and largest value). */
	numbers?: number;
};

const cardValue = (c: WatchCard, p: WatchParam) =>
	c.values[p.name] === undefined ? p.default : c.values[p.name];

/** Length in characters (code points), so an emoji counts once. */
const textLength = (v: unknown) =>
	typeof v === "string"
		? [...v].length
		: typeof v === "number"
			? String(v).length
			: 0;

/** A card the data picks, and why: "longest name", "kind: event". */
export type WatchCandidate = { index: number; reason: string };

/**
 * The cards that test the design hardest, each kind's best first. They
 * depend only on the params and the data, so they can be kept while the
 * current card or the pins change.
 */
export function watchCandidates(
	params: WatchParam[],
	cards: WatchCard[],
	opts: Omit<WatchOptions, "current" | "pinned" | "auto">,
): WatchCandidate[] {
	const picks: WatchCandidate[] = [];
	const texts = params
		.filter((p) => p.type === "text")
		.slice(0, opts.texts ?? 3);
	for (const p of texts) {
		let best = -1;
		let len = 0;
		cards.forEach((c, i) => {
			const n = textLength(cardValue(c, p));
			if (n > len) {
				len = n;
				best = i;
			}
		});
		if (best >= 0) picks.push({ index: best, reason: `longest ${p.name}` });
	}
	const lists = params
		.filter((p) => p.type === "list")
		.slice(0, opts.lists ?? 2);
	for (const p of lists) {
		let best = -1;
		let n = 0;
		cards.forEach((c, i) => {
			const v = cardValue(c, p);
			const k = Array.isArray(v) ? v.length : 0;
			if (k > n) {
				n = k;
				best = i;
			}
		});
		if (best >= 0) picks.push({ index: best, reason: `most ${p.name}` });
	}
	const looks = opts.looks ?? (() => true);
	const enums = params
		.filter((p) => p.type === "enum" && looks(p.name))
		.slice(0, opts.enums ?? 2);
	for (const p of enums) {
		const first = new Map<string, number>();
		cards.forEach((c, i) => {
			const v = cardValue(c, p);
			if (typeof v === "string" && !first.has(v)) first.set(v, i);
		});
		// One value for every card says nothing about the look.
		if (first.size < 2) continue;
		const order = [
			...(p.options ?? []).filter((o) => first.has(o)),
			...[...first.keys()].filter((v) => !(p.options ?? []).includes(v)),
		];
		for (const v of order.slice(0, opts.values ?? 6))
			picks.push({ index: first.get(v)!, reason: `${p.name}: ${v}` });
	}

	// Numbers that change the look (a count of pips, a position): the smallest and the largest.
	const numbers = params
		.filter(
			(p) => (p.type === "number" || p.type === "integer") && looks(p.name),
		)
		.slice(0, opts.numbers ?? 2);
	for (const p of numbers) {
		let lo = -1;
		let hi = -1;
		cards.forEach((c, i) => {
			const v = cardValue(c, p);
			if (typeof v !== "number" || !Number.isFinite(v)) return;
			if (lo < 0 || v < (cardValue(cards[lo], p) as number)) lo = i;
			if (hi < 0 || v > (cardValue(cards[hi], p) as number)) hi = i;
		});
		if (lo < 0 || cardValue(cards[lo], p) === cardValue(cards[hi], p)) continue;
		picks.push({ index: hi, reason: `${p.name}: ${cardValue(cards[hi], p)}` });
		picks.push({ index: lo, reason: `${p.name}: ${cardValue(cards[lo], p)}` });
	}
	return picks;
}

/**
 * The cards to watch. A card never moves because another one is picked or
 * pinned: the picks from the data come in the order of the set, then the
 * pinned cards that are not among them, in the order they were pinned, then
 * the current card if it is not there yet. `candidates`, when kept from an
 * earlier call with the same data, gives the same picks.
 */
export function pickWatchCards(
	params: WatchParam[],
	cards: WatchCard[],
	opts: WatchOptions,
	candidates: WatchCandidate[] = watchCandidates(params, cards, opts),
): WatchPick[] {
	const room = opts.auto ?? 8;
	const reasons = new Map<number, string[]>();
	for (const { index, reason } of candidates) {
		if (index >= cards.length) continue;
		const have = reasons.get(index);
		if (have) {
			if (!have.includes(reason)) have.push(reason);
		} else if (reasons.size < room) reasons.set(index, [reason]);
	}
	const order = [...reasons.keys()].sort((a, b) => a - b);
	const add = (index: number, reason: string) => {
		const have = reasons.get(index);
		if (have) have.push(reason);
		else {
			reasons.set(index, [reason]);
			order.push(index);
		}
	};
	const byId = new Map(cards.map((c, i) => [c.id, i]));
	const pinned = new Set<number>();
	for (const id of opts.pinned ?? []) {
		const i = byId.get(id);
		if (i === undefined || pinned.has(i)) continue;
		pinned.add(i);
		add(i, "pinned");
	}
	if (opts.current >= 0 && opts.current < cards.length)
		add(opts.current, "current");
	return order.map((index) => ({
		index,
		id: cards[index].id,
		reasons: reasons.get(index)!,
		pinned: pinned.has(index),
	}));
}

/** Fields whose expressions only make words, not the look of a card. */
const wordFields = new Set([
	"text",
	"id",
	"name",
	"note",
	"label",
	"comment",
	"data",
]);

/** Fields whose value is a name, a path or a keyword, never an expression. */
const nameFields = new Set([
	"type",
	"direction",
	"side",
	"arrow",
	"tag",
	"font",
	"font_bold",
	"font_italic",
	"font_bold_italic",
	"include",
	"index",
	"item",
	"clip_to",
]);

/** Fields that take a keyword or an expression: the keyword is not a name. */
const keywordFields: Record<string, string[]> = {
	align: ["start", "center", "end", "left", "right", "justify"],
	cross: ["start", "center", "end"],
	anchor: [
		"top-left",
		"top",
		"top-right",
		"left",
		"center",
		"right",
		"bottom-left",
		"bottom",
		"bottom-right",
		"baseline-left",
		"baseline",
		"baseline-right",
	],
	origin: ["top-left", "top-right", "bottom-left", "bottom-right"],
	fit: ["contain", "fill", "cover", "none"],
	style: ["square", "rounded", "dots"],
	eye: ["square", "rounded", "circle"],
	smoothing: ["nearest", "bilinear"],
	fill_rule: ["nonzero", "evenodd"],
	level: ["low", "medium", "quartile", "high"],
	mode: ["auto", "byte", "numeric", "alphanumeric"],
	check: ["auto", "add", "none"],
};

/** The `{...}` holes of a text template, without `{icon:name}`. */
const holes = (s: string) =>
	(s.match(/\{[^{}]*\}/g) ?? []).filter((h) => !h.startsWith("{icon:"));

/**
 * The params (of `names`) that change how a card looks: those the design
 * uses anywhere but in a layer's text (in a colour, `visible`, a position, an
 * image path, a constant or a function), and in the holes of a text with
 * markup (they can give `<b>` or an icon). A param that only shows as words
 * does not need a card of each value. Without a design, every one does.
 */
export function paramsThatChangeLook(
	doc: unknown,
	names: string[],
): Set<string> {
	if (!doc || typeof doc !== "object") return new Set(names);
	const left = new Set(names);
	const found = new Set<string>();
	const res = names.map(
		(n) =>
			[
				n,
				new RegExp(`(^|[^\\w.@$])${n.replace(/[^\w]/g, "\\$&")}\\b`),
			] as const,
	);
	const scan = (s: string) => {
		for (const [n, re] of res)
			if (left.has(n) && re.test(s)) {
				found.add(n);
				left.delete(n);
			}
	};
	const walk = (v: unknown, key: string, depth: number, fns: boolean) => {
		if (!left.size || depth > 64) return;
		if (typeof v === "string") {
			if (wordFields.has(key) || nameFields.has(key)) return;
			if (keywordFields[key]?.includes(v.trim())) return;
			scan(v);
		} else if (Array.isArray(v))
			for (const x of v) walk(x, key, depth + 1, fns);
		else if (v && typeof v === "object") {
			const o = v as Record<string, unknown>;
			for (const [k, x] of Object.entries(o)) {
				// Params declare the enums; their options are not uses. Fonts
				// and icons are names and paths.
				if (depth === 0 && (k === "params" || k === "fonts" || k === "icons"))
					continue;
				// A function's args are its own names and their types.
				if (fns && k === "args") continue;
				if (k === "text" && o.markup === true && typeof x === "string") {
					for (const h of holes(x)) scan(h.slice(1, -1));
					continue;
				}
				walk(x, k, depth + 1, fns || (depth === 0 && k === "functions"));
			}
		}
	};
	walk(doc, "", 0, false);
	return found;
}

/** The storage key of the pins of one set in one project. */
export const pinKey = (project: string, set: string) =>
	`yoshida.watch.pins:${project}:${set}`;

/** Pins without the ones of cards that are gone, keeping the order. */
export function keepPins(pins: string[], cards: WatchCard[]): string[] {
	const ids = new Set(cards.map((c) => c.id));
	return pins.filter((p) => ids.has(p));
}

/**
 * Scale for a thumbnail at most `width` × `height` CSS px of a card
 * `canvasWidth` × `canvasHeight` px (a width of 0: only the height counts),
 * at the screen's pixel ratio; never above 1 and never so small that
 * nothing shows.
 */
export function thumbScale(
	canvasHeight: number,
	height: number,
	ratio = 1,
	canvasWidth = 0,
	width = 0,
): number {
	if (!(canvasHeight > 0)) return 0.1;
	let fit = height / canvasHeight;
	if (canvasWidth > 0 && width > 0) fit = Math.min(fit, width / canvasWidth);
	return Math.min(1, Math.max(0.02, fit * Math.min(ratio, 2)));
}

/** A positive number, or 0 (an expression is not known here). */
const size = (v: unknown) => {
	const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
	return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * The canvas of a set's cards, before a card's own `_width` or `_height`:
 * the set's `canvas` in the manifest, else the design's. 0 where it is an
 * expression or unknown.
 */
export function setCanvas(
	manifest: unknown,
	design: unknown,
	set: string,
): { w: number; h: number } {
	const obj = (v: unknown) =>
		v && typeof v === "object" && !Array.isArray(v)
			? (v as Record<string, unknown>)
			: {};
	const sets = obj(manifest).sets;
	const own = obj(
		obj(Array.isArray(sets) ? sets.find((s) => obj(s).name === set) : null)
			.canvas,
	);
	const base = obj(obj(design).canvas);
	return {
		w: size(own.width) || size(base.width),
		h: size(own.height) || size(base.height),
	};
}
