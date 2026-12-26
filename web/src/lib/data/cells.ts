// Values of card params as cells: reading what a file holds (a CSV cell is
// text), reading what was typed or pasted, and showing a value as text.
// The rules follow the core (src/core/design.zig, convertText): numbers,
// true/false, enum options, colours #RGB/#RGBA/#RRGGBB/#RRGGBBAA, lists as
// JSON. Typed input is a little more forgiving (yes/no, a decimal comma, a
// colour without "#", an option in another case) and is stored the way the
// core reads it.
import type { Param } from "../engine";

/** What a value must be: a param, or one field of a list param's items. */
export type Field = {
	type: string;
	options?: string[];
	default?: unknown;
	min?: number;
	max?: number;
	max_length?: number;
	item?: Record<string, string>;
	item_defs?: Param["item_defs"];
};

export type Item = Record<string, unknown>;

/** A value read from a file: what it means, and why it does not fit when it does not. */
export type Decoded = { value: unknown; bad?: string };

const colorRe = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const isColor = (s: unknown): s is string =>
	typeof s === "string" && colorRe.test(s);

const isNumberType = (t: string) => t === "number" || t === "integer";

/** One field of a list param's items as a Field. */
export function itemField(p: Field, name: string): Field {
	const def = p.item_defs?.[name];
	return {
		type: def?.type ?? p.item?.[name] ?? "text",
		options: def?.options,
		default: def?.default,
	};
}

/** The fields of a list param's items, in order. */
export function itemFields(p: Field): [string, Field][] {
	return Object.keys(p.item ?? {}).map((k) => [k, itemField(p, k)]);
}

/** A file's value (JSON value or CSV text) as the core reads it. */
export function decode(f: Field, raw: unknown): Decoded {
	if (raw === undefined || raw === null) return { value: undefined };
	const t = f.type;
	if (isNumberType(t)) {
		const n =
			typeof raw === "number"
				? raw
				: typeof raw === "string" && raw.trim() !== ""
					? Number(raw.trim())
					: Number.NaN;
		if (!Number.isFinite(n)) return { value: raw, bad: "not a number" };
		if (t === "integer" && !Number.isInteger(n))
			return { value: n, bad: "not a whole number" };
		return { value: n, bad: rangeError(f, n) };
	}
	if (t === "bool") {
		if (typeof raw === "boolean") return { value: raw };
		if (raw === "true") return { value: true };
		if (raw === "false") return { value: false };
		return { value: raw, bad: "expected true or false" };
	}
	if (t === "list") {
		let v = raw;
		if (typeof raw === "string") {
			try {
				v = JSON.parse(raw);
			} catch {
				return { value: raw, bad: "not valid JSON" };
			}
		}
		if (Array.isArray(v) || (v && typeof v === "object")) return { value: v };
		return { value: raw, bad: "expected a list" };
	}
	if (typeof raw !== "string") return { value: raw, bad: "expected text" };
	if (t === "enum" && f.options && !f.options.includes(raw))
		return { value: raw, bad: `not one of the options` };
	if (t === "color" && !colorRe.test(raw))
		return { value: raw, bad: "not a colour like #RRGGBB" };
	if (
		t === "text" &&
		f.max_length !== undefined &&
		[...raw].length > f.max_length
	)
		return { value: raw, bad: `longer than ${f.max_length} characters` };
	return { value: raw };
}

function rangeError(f: Field, n: number): string | undefined {
	if (f.min !== undefined && n < f.min) return `below the minimum ${f.min}`;
	if (f.max !== undefined && n > f.max) return `above the maximum ${f.max}`;
	return undefined;
}

const decimalRe = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;

export type Parsed =
	| { ok: true; value: unknown }
	| { ok: false; error: string };

/**
 * Text typed or pasted into a cell, as the value to store. Empty text clears
 * the value (the card uses the default), as in the card form.
 */
export function parseCell(f: Field, text: string): Parsed {
	const t = f.type;
	const s = t === "text" ? text : text.trim();
	if (s === "") return { ok: true, value: undefined };
	if (isNumberType(t)) {
		// 1,500 is 1500 in English and 1.5 in German: not guessed.
		if (/^[-+]?[1-9]\d{0,2},\d{3}$/.test(s))
			return {
				ok: false,
				error: `'${s}' could be ${s.replace(",", "")} or ${s.replace(",", ".")}; type it without the comma, or with a point for decimals`,
			};
		const norm = /^[-+]?\d+,\d+$/.test(s) ? s.replace(",", ".") : s;
		// Decimal numbers only: Number() would also take 0x1F, 0b11 and 0o7.
		const n = decimalRe.test(norm) ? Number(norm) : Number.NaN;
		if (!Number.isFinite(n))
			return { ok: false, error: `'${s}' is not a number` };
		if (t === "integer" && !Number.isInteger(n))
			return { ok: false, error: `'${s}' is not a whole number` };
		return { ok: true, value: n };
	}
	if (t === "bool") {
		const k = s.toLowerCase();
		if (["true", "yes", "y", "1", "x", "on", "✓"].includes(k))
			return { ok: true, value: true };
		if (["false", "no", "n", "0", "off", "-", "–"].includes(k))
			return { ok: true, value: false };
		return { ok: false, error: `'${s}' is not true or false` };
	}
	if (t === "enum") {
		const opts = f.options ?? [];
		if (opts.includes(s)) return { ok: true, value: s };
		const ci = opts.filter((o) => o.toLowerCase() === s.toLowerCase());
		if (ci.length === 1) return { ok: true, value: ci[0] };
		return { ok: false, error: `'${s}' is not one of the options` };
	}
	if (t === "color") {
		const c = s.startsWith("#") ? s : `#${s}`;
		if (!colorRe.test(c))
			return { ok: false, error: `'${s}' is not a colour like #RRGGBB` };
		return { ok: true, value: c };
	}
	if (t === "list") {
		try {
			const v = JSON.parse(s);
			if (Array.isArray(v) || (v && typeof v === "object"))
				return { ok: true, value: v };
		} catch {
			// below
		}
		return {
			ok: false,
			error: "a list is pasted as JSON, e.g. [{...}, {...}]",
		};
	}
	return { ok: true, value: text };
}

/** A value as text to edit or copy: lists as JSON, true/false, numbers as written. */
export function toText(v: unknown): string {
	if (v === undefined || v === null) return "";
	if (typeof v === "object") return JSON.stringify(v);
	return String(v);
}

/** The items of a list value; an object of changes (`{"2": {...}}`) is applied to the default. */
export function listItems(f: Field, v: unknown): Item[] {
	const asItem = (x: unknown): Item =>
		x && typeof x === "object" && !Array.isArray(x) ? (x as Item) : {};
	if (Array.isArray(v)) return v.map(asItem);
	if (v && typeof v === "object") {
		const base = Array.isArray(f.default) ? f.default.map(asItem) : [];
		const out = base.map((x) => ({ ...x }));
		for (const [k, ch] of Object.entries(v as Item)) {
			const i = Number(k);
			if (Number.isInteger(i) && out[i]) Object.assign(out[i], asItem(ch));
		}
		return out;
	}
	// Copies: an edit of the items never changes the design's default.
	return Array.isArray(f.default)
		? f.default.map((x) => ({ ...asItem(x) }))
		: [];
}

/**
 * The value to save for a list, given the card's value before (`was`). A
 * card that uses the default, or saves changes to it as an object of
 * position to fields ({"11": {"kind": "safe"}}), keeps saving only the
 * changed items while the list keeps its number of items; with nothing
 * changed the value is cleared. A card with a list of its own keeps a list:
 * changes apply to the default's items, so they would bring back its fields.
 * A field cleared back to the item's default cannot be said as a change, so
 * that saves the whole list too.
 */
export function listValue(f: Field, items: Item[], was?: unknown): unknown {
	const base = Array.isArray(f.default) ? (f.default as Item[]) : [];
	const diffs =
		was === undefined ||
		(!!was && typeof was === "object" && !Array.isArray(was));
	if (!diffs || !base.length || items.length !== base.length) return items;
	const out: Record<string, Item> = {};
	for (let i = 0; i < items.length; i++) {
		const it = items[i];
		const from = base[i] ?? {};
		if (Object.keys(from).some((k) => !(k in it))) return items;
		const changed: Item = {};
		for (const [k, v] of Object.entries(it))
			if (JSON.stringify(v) !== JSON.stringify(from[k])) changed[k] = v;
		if (Object.keys(changed).length) out[String(i)] = changed;
	}
	return Object.keys(out).length ? out : undefined;
}

/**
 * A new item: fields with a default are left out (they use it, and the file
 * stays short); the others get the first option, 0, false, black or "".
 */
export function blankItem(f: Field): Item {
	const out: Item = {};
	for (const [k, it] of itemFields(f)) {
		if (it.default !== undefined) continue;
		out[k] =
			it.type === "enum"
				? (it.options?.[0] ?? "")
				: isNumberType(it.type)
					? 0
					: it.type === "bool"
						? false
						: it.type === "color"
							? "#000000"
							: "";
	}
	return out;
}

/** An item field's value for display: its own, else its default. */
export function itemValue(f: Field, item: Item, name: string): unknown {
	return item[name] ?? itemField(f, name).default;
}

/** A value as one line of text for a grid cell. */
export function summary(f: Field, v: unknown): string {
	if (v === undefined || v === null) return "";
	if (f.type === "list") {
		const items = listItems(f, v);
		const fields = Object.keys(f.item ?? {});
		const parts = items.slice(0, 8).map((it) =>
			fields
				.map((k) => it[k])
				.filter((x) => x !== undefined && x !== "" && x !== null)
				.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x)))
				.join(" "),
		);
		return parts.join(" · ") + (items.length > 8 ? " · …" : "");
	}
	if (f.type === "bool")
		return v === true ? "✓" : v === false ? "–" : String(v);
	if (typeof v === "string") return v.replace(/\r?\n/g, " ↵ ");
	return toText(v);
}

/** The number of items of a list value. */
export function listCount(f: Field, v: unknown): number {
	return listItems(f, v).length;
}

const collator = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

/** Orders two values of a field: numbers by size, text naturally ("card 2" before "card 10"); nothing last. */
export function compareValues(f: Field, a: unknown, b: unknown): number {
	const none = (x: unknown) => x === undefined || x === null || x === "";
	if (none(a) || none(b)) return none(a) ? (none(b) ? 0 : 1) : -1;
	if (isNumberType(f.type) && typeof a === "number" && typeof b === "number")
		return a - b;
	if (typeof a === "boolean" && typeof b === "boolean")
		return Number(a) - Number(b);
	if (f.type === "list") return listCount(f, a) - listCount(f, b);
	return collator.compare(toText(a), toText(b));
}
