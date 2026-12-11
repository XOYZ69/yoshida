// Suggestions for expression fields: params, functions, built-ins, repeat
// names, @layer references and their fields, list item fields.
//
// The data (functions, built-ins, layer fields) lives in ../expr/catalog.ts;
// the code editor input (ExprInput) uses ../expr/completion.ts, which builds
// richer CodeMirror completions from the same context. `complete()` stays
// as a small plain-text helper.

import {
	BUILTINS,
	CONSTANTS,
	FUNCTIONS,
	fnSignature,
	LAYER_FIELDS,
} from "../expr/catalog.ts";

export type { Expect } from "../expr/catalog.ts";

export type Completion = { label: string; insert: string; detail: string };

/** Where a name is defined, for go to definition (see ../expr/hover.ts). */
export type GotoTarget =
	| { kind: "param"; name: string }
	| { kind: "const"; name: string }
	| { kind: "function"; name: string }
	| { kind: "layer"; id: string }
	/** The repeat settings of a layer (a repeat's index or item name). */
	| { kind: "repeat"; layer: string };

export type CompletionContext = {
	/**
	 * `item`: field name → type, for list params. `keys`: the key values seen
	 * in the cards, for `list.Key` lookups. `label`/`note` are shown as docs.
	 */
	params: {
		name: string;
		type: string;
		item?: Record<string, string>;
		keys?: string[];
		label?: string;
		note?: string;
		/** The current card's value, shown on hover. */
		value?: unknown;
	}[];
	/** `type` is the layer kind (`rect`, `text`, ..., `group`). */
	layers: { id: string; type: string }[];
	/**
	 * Local names in scope: repeat index and item names (item with its list
	 * fields), or a function's arguments (`type` set to the argument type).
	 */
	locals: {
		name: string;
		detail: string;
		fields?: Record<string, string>;
		type?: string;
		/** Where the name comes from: the repeat, or the function. */
		source?: GotoTarget;
	}[];
	/**
	 * Design constants and functions (`consts`, `functions`); `expr` is shown
	 * on hover (for a typed constant its note or a summary such as "list of 3
	 * colors"). Typed constants have a `type`; typed lists the `item` fields
	 * like a list param, and `bare` when the items are plain values: then
	 * `item` is `{ value: <type> }` and `x[i]`, `last(x)` and a loop name over
	 * the list are that type, with no fields.
	 */
	consts?: {
		name: string;
		expr?: string;
		type?: string;
		item?: Record<string, string>;
		bare?: boolean;
		keys?: string[];
		note?: string;
		/** Typed constants: the type and value in short, e.g. "list of 3 colors". */
		summary?: string;
	}[];
	functions?: { name: string; args: string; expr?: string; note?: string }[];
};

const functions: [string, string][] = FUNCTIONS.map((f) => [
	f.name,
	fnSignature(f).text.slice(f.name.length),
]);
const builtins: Record<string, [string, string][]> = Object.fromEntries(
	Object.entries(BUILTINS).map(([k, b]) => [
		k,
		b.fields.map((f) => [f.name, f.doc] as [string, string]),
	]),
);
const layerFieldNames: Record<string, string[]> = Object.fromEntries(
	Object.entries(LAYER_FIELDS).map(([k, fs]) => [k, fs.map((f) => f.name)]),
);

/**
 * Suggestions for the word that ends at the caret. `before` is the text up
 * to the caret; for templates only the part inside `{...}` counts.
 */
export function complete(
	ctx: CompletionContext,
	before: string,
	template: boolean,
): { from: number; items: Completion[] } | null {
	if (template) {
		const open = before.lastIndexOf("{");
		if (open < 0 || before.lastIndexOf("}") > open) return null;
	}
	// Inside a string literal: nothing to suggest.
	const quotes = (before.match(/'/g) ?? []).length;
	if (quotes % 2 === 1) return null;
	const m =
		/(@?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\.?|@)$/.exec(
			before,
		);
	if (!m) return null;
	const word = m[1];
	const from = before.length - word.length;
	const items: Completion[] = [];
	const dot = word.lastIndexOf(".");

	if (word.startsWith("@")) {
		if (dot < 0) {
			const prefix = word.slice(1);
			for (const l of ctx.layers)
				if (l.id.startsWith(prefix))
					items.push({
						label: `@${l.id}`,
						insert: `@${l.id}.`,
						detail: `${l.type} layer`,
					});
		} else {
			const id = word.slice(1, word.indexOf("."));
			const field = word.slice(word.indexOf(".") + 1);
			const l = ctx.layers.find((x) => x.id === id);
			for (const f of layerFieldNames[l?.type ?? "rect"] ?? [])
				if (f.startsWith(field))
					items.push({ label: f, insert: `@${id}.${f}`, detail: `${id}` });
		}
	} else if (dot >= 0) {
		const head = word.slice(0, dot);
		const tail = word.slice(dot + 1);
		if (builtins[head])
			for (const [f, d] of builtins[head])
				if (f.startsWith(tail))
					items.push({ label: f, insert: `${head}.${f}`, detail: d });
		const local = ctx.locals.find((l) => l.name === head);
		for (const [f, t] of Object.entries(local?.fields ?? {}))
			if (f.startsWith(tail))
				items.push({ label: f, insert: `${head}.${f}`, detail: t });
	} else {
		for (const l of ctx.locals)
			if (l.name.startsWith(word))
				items.push({ label: l.name, insert: l.name, detail: l.detail });
		for (const p of ctx.params)
			if (p.name.startsWith(word))
				items.push({
					label: p.name,
					insert: p.name,
					detail: `param, ${p.type}`,
				});
		for (const k of ctx.consts ?? [])
			if (k.name.startsWith(word))
				items.push({ label: k.name, insert: k.name, detail: "constant" });
		for (const k of CONSTANTS)
			if (
				k.name.startsWith(word) &&
				!ctx.locals.some((l) => l.name === k.name) &&
				!ctx.params.some((p) => p.name === k.name) &&
				!(ctx.consts ?? []).some((c) => c.name === k.name)
			)
				items.push({ label: k.name, insert: k.name, detail: "built-in constant" });
		for (const f of ctx.functions ?? [])
			if (f.name.startsWith(word))
				items.push({
					label: `${f.name}()`,
					insert: `${f.name}(`,
					detail: `(${f.args})`,
				});
		for (const [f, d] of functions)
			if (f.startsWith(word))
				items.push({ label: `${f}()`, insert: `${f}(`, detail: d });
		// A design function with a built-in's name hides the built-in.
		const own = new Set((ctx.functions ?? []).map((f) => f.name));
		for (const b of Object.keys(builtins))
			if (b.startsWith(word) && !own.has(b))
				items.push({ label: `${b}.`, insert: `${b}.`, detail: "built-in" });
	}
	const exact = items.length === 1 && items[0].insert === word;
	return items.length && !exact ? { from, items: items.slice(0, 40) } : null;
}

/** A list that expressions can read items of: a list param or a typed list constant. */
export type ListSymbol = {
	name: string;
	/** Field name → type of every item; `{ value: <type> }` for a bare list. */
	item: Record<string, string>;
	/** The items are plain values of type `item.value`. */
	bare: boolean;
	keys?: string[];
	source: "param" | "const";
};

/** The list param or typed list constant `name`, or null. */
export function listNamed(
	ctx: CompletionContext,
	name: string,
): ListSymbol | null {
	if (ctx.locals.some((l) => l.name === name)) return null;
	const p = ctx.params.find((x) => x.name === name);
	if (p)
		return p.type === "list"
			? { name, item: p.item ?? {}, bare: false, keys: p.keys, source: "param" }
			: null;
	const k = ctx.consts?.find((x) => x.name === name);
	if (k?.type === "list")
		return {
			name,
			item: k.item ?? {},
			bare: !!k.bare,
			keys: k.keys,
			source: "const",
		};
	return null;
}

/** The type of one item of a bare list ("item" for a list of objects). */
export function itemTypeOf(list: ListSymbol): string {
	return list.bare ? (list.item.value ?? "any") : "item";
}

/**
 * An item read from a list right before the caret: `x[i].fi` or
 * `last(x).fi`. `fields` is what may follow the dot: none for a bare list,
 * whose item is a plain value. Null when the text does not end that way or
 * `x` is not a list.
 */
export function itemAccess(
	ctx: CompletionContext,
	before: string,
): { list: ListSymbol; fields: Record<string, string>; word: string } | null {
	const m =
		/(?:^|[^A-Za-z0-9_.@])([A-Za-z_][A-Za-z0-9_]*)\s*\[[^[\]]*\]\s*\.([A-Za-z0-9_]*)$/.exec(before) ??
		/(?:^|[^A-Za-z0-9_.@])last\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\.([A-Za-z0-9_]*)$/.exec(
			before,
		);
	if (!m) return null;
	const list = listNamed(ctx, m[1]);
	if (!list) return null;
	return { list, fields: list.bare ? {} : list.item, word: m[2] };
}
