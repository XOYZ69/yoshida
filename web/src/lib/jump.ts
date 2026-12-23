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

/** What the palette lists for a project, in this order. */
export type JumpSource = {
	sets: readonly {
		name: string;
		design: string;
		design_name: string;
		title?: string | null;
		cards: readonly { id: string; values?: Record<string, unknown> }[];
	}[];
	components: readonly { path: string; name: string }[];
	/** The layers of the design shown. */
	layers: readonly { id: string; type?: string }[];
	files: readonly string[];
	commands: readonly { id: string; label: string; detail?: string; keywords?: string }[];
	/** What the editor's lists call a set; its name without. */
	setLabel?: (set: JumpSource["sets"][number]) => string;
};

// A card's own name, when it has one, is shown and matched beside its id.
function cardName(values: Record<string, unknown> | undefined): string {
	for (const k of ["name", "title"]) {
		const v = values?.[k];
		if (typeof v === "string" && v.trim()) return v.trim();
	}
	return "";
}

export function jumpItems(src: JumpSource): JumpItem[] {
	const out: JumpItem[] = [];
	const designs = new Set<string>();
	for (const s of src.sets) {
		if (designs.has(s.design)) continue;
		designs.add(s.design);
		out.push({
			kind: "design",
			id: s.design,
			label: s.design_name || s.design,
			detail: s.design,
		});
	}
	for (const s of src.sets)
		out.push({
			kind: "set",
			id: s.name,
			label: src.setLabel?.(s) ?? s.name,
			// The name stays findable when the label is something else.
			detail: `${s.cards.length} card${s.cards.length === 1 ? "" : "s"} · ${s.design_name}${(src.setLabel?.(s) ?? s.name) === s.name ? "" : ` · ${s.name}`}`,
		});
	for (const c of src.components)
		out.push({ kind: "component", id: c.path, label: c.name, detail: c.path });
	for (const l of src.layers)
		out.push({ kind: "layer", id: l.id, label: l.id, detail: l.type });
	for (const c of src.commands) out.push({ kind: "command", ...c });
	for (const s of src.sets)
		for (const c of s.cards) {
			const name = cardName(c.values);
			out.push({
				kind: "card",
				id: c.id,
				label: c.id,
				detail: [name, src.setLabel?.(s) ?? s.name].filter(Boolean).join(" · "),
				set: s.name,
			});
		}
	for (const f of src.files) {
		const cut = f.lastIndexOf("/");
		out.push({
			kind: "file",
			id: f,
			label: f.slice(cut + 1),
			detail: cut > 0 ? f.slice(0, cut) : undefined,
		});
	}
	return out;
}
