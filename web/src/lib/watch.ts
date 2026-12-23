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
	/** Why it is shown, the first one is the label: "current", "pinned", "longest name", "most tags", "kind: event". */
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

/** The cards to watch, current first, then the pinned, then the picks from the data. */
export function pickWatchCards(
	params: WatchParam[],
	cards: WatchCard[],
	opts: WatchOptions,
): WatchPick[] {
	const out: WatchPick[] = [];
	const at = new Map<number, WatchPick>();
	const add = (index: number, reason: string, pinned = false) => {
		const have = at.get(index);
		if (have) {
			if (!have.reasons.includes(reason)) have.reasons.push(reason);
			if (pinned) have.pinned = true;
			return false;
		}
		const p = { index, id: cards[index].id, reasons: [reason], pinned };
		at.set(index, p);
		out.push(p);
		return true;
	};
	if (opts.current >= 0 && opts.current < cards.length)
		add(opts.current, "current");
	const byId = new Map(cards.map((c, i) => [c.id, i]));
	for (const id of opts.pinned ?? []) {
		const i = byId.get(id);
		if (i !== undefined) add(i, "pinned", true);
	}

	// Candidates by kind, each its best card; merged below up to the limit.
	const picks: { index: number; reason: string }[] = [];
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

	let room = opts.auto ?? 8;
	for (const { index, reason } of picks) {
		if (room <= 0 && !at.has(index)) continue;
		if (add(index, reason)) room--;
	}
	return out;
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

/**
 * The params (of `names`) that change how a card looks: those the design
 * uses anywhere but in a layer's text (in a colour, `visible`, a position, an
 * image path, a constant or a function). A param that only shows as words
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
	const walk = (v: unknown, key: string, depth: number) => {
		if (!left.size || depth > 64) return;
		if (typeof v === "string") {
			if (!wordFields.has(key)) scan(v);
		} else if (Array.isArray(v)) for (const x of v) walk(x, key, depth + 1);
		else if (v && typeof v === "object")
			for (const [k, x] of Object.entries(v)) {
				// Params declare the enums; their options are not uses.
				if (depth === 0 && k === "params") continue;
				walk(x, k, depth + 1);
			}
	};
	walk(doc, "", 0);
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
 * Scale for a thumbnail `height` CSS px tall of a card `canvas` px tall, at
 * the screen's pixel ratio; never above 1 and never so small that nothing shows.
 */
export function thumbScale(
	canvasHeight: number,
	height: number,
	ratio = 1,
): number {
	if (!(canvasHeight > 0)) return 0.1;
	return Math.min(
		1,
		Math.max(0.02, (height * Math.min(ratio, 2)) / canvasHeight),
	);
}
