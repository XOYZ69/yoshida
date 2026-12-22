// The search behind the jump palette (Ctrl+K): what can be jumped to, and
// which items match a query, best first.

export type JumpKind =
	| "design"
	| "set"
	| "card"
	| "component"
	| "layer"
	| "file"
	| "command";

export type JumpItem = {
	kind: JumpKind;
	/** What the caller acts on: a path, set name, card id, layer id or command name. */
	id: string;
	/** The text shown and matched first. */
	label: string;
	/** Shown beside the label, and matched. */
	detail?: string;
	/** The set a card belongs to (card ids are unique only within a set). */
	set?: string;
	/** Matched but not shown. */
	keywords?: string;
};

/** A query that starts with one of these only finds that kind. */
export const JUMP_PREFIXES: Readonly<Record<string, JumpKind>> = {
	"#": "card",
	"@": "layer",
	"/": "file",
	">": "command",
};

export function parseJumpQuery(query: string): {
	kind: JumpKind | null;
	words: string[];
} {
	let text = query.trim().toLowerCase();
	const kind = JUMP_PREFIXES[text.charAt(0)] ?? null;
	if (kind) text = text.slice(1);
	return { kind, words: text.split(/\s+/).filter(Boolean) };
}

const wordChar = /[\p{L}\p{N}]/u;

// How `word` sits in `text`: 3 at the start, 2 at the start of a later
// word, 1 anywhere else, 0 not at all.
function place(text: string, word: string): number {
	let at = text.indexOf(word);
	if (at < 0) return 0;
	if (at === 0) return 3;
	for (; at >= 0; at = text.indexOf(word, at + 1))
		if (!wordChar.test(text[at - 1])) return 2;
	return 1;
}

// Points by place (see above) for the label, the id, and the rest.
const LABEL = [0, 30, 70, 100];
const ID = [0, 25, 60, 90];
const REST = [0, 5, 15, 20];

/**
 * The items matching every word of `query`, best first, at most `limit`.
 * Equal matches put the shorter label first, then keep the given order.
 * An empty query gives the first items as they come.
 */
export function rankJump<T extends JumpItem>(
	query: string,
	items: readonly T[],
	limit = 50,
): T[] {
	const { kind, words } = parseJumpQuery(query);
	const pool = kind ? items.filter((i) => i.kind === kind) : items;
	if (!words.length) return pool.slice(0, limit);
	const phrase = words.join(" ");
	const found: { item: T; score: number; at: number }[] = [];
	for (let at = 0; at < pool.length; at++) {
		const item = pool[at];
		const label = item.label.toLowerCase();
		const id = item.id.toLowerCase();
		let rest: string | undefined;
		let score = 0;
		for (const word of words) {
			let best = Math.max(LABEL[place(label, word)], ID[place(id, word)]);
			if (best < REST[3]) {
				rest ??= `${item.detail ?? ""} ${item.set ?? ""} ${item.keywords ?? ""}`
					.trim()
					.toLowerCase();
				best = Math.max(best, REST[place(rest, word)]);
			}
			if (!best) {
				score = 0;
				break;
			}
			score += best;
		}
		if (!score) continue;
		// The words as typed, in order, beat the same words scattered.
		if (label === phrase || id === phrase) score += 100;
		else if (label.startsWith(phrase)) score += 50;
		found.push({ item, score, at });
	}
	found.sort(
		(a, b) =>
			b.score - a.score ||
			a.item.label.length - b.item.label.length ||
			a.at - b.at,
	);
	return found.slice(0, limit).map((f) => f.item);
}
