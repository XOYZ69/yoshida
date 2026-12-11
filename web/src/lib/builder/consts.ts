// Design constants in the builder: plain ones are expressions (a string,
// number or bool), typed ones are objects `{ type, value, item?, note? }`
// whose value is a literal (docs: site/content/docs/
// expressions-constants-and-functions.md#typed-constants).

import { isObj, type Json } from "../design.ts";
import { keyField } from "../expr/catalog.ts";

/** The types a typed constant, or each bare item of a typed list, can have. */
export const SCALAR_TYPES = ["number", "text", "bool", "color"] as const;
export type ScalarType = (typeof SCALAR_TYPES)[number];

const isScalarType = (t: unknown): t is ScalarType =>
	typeof t === "string" && (SCALAR_TYPES as readonly string[]).includes(t);

export type ConstShape =
	/** An expression (or a plain number or bool written as JSON). */
	| { kind: "expr" }
	/** A typed number, text, bool or color. */
	| { kind: "scalar"; type: ScalarType; value: Json | undefined; note?: string }
	/**
	 * A typed list. `bare`: the items are plain values of type `of`; else
	 * `fields` is field name → type of every item.
	 */
	| {
			kind: "list";
			bare: boolean;
			of?: ScalarType;
			fields: Record<string, string>;
			items: Json[];
			note?: string;
	  }
	/** An object that is none of these (a mistake the core reports). */
	| { kind: "other"; note?: string };

/** Field name → type name of a list item declaration (enum fields are objects). */
export function itemFields(item: Json | undefined): Record<string, string> {
	if (!isObj(item)) return {};
	return Object.fromEntries(
		Object.entries(item).map(([k, v]) => [
			k,
			isObj(v) ? String(v.type ?? "text") : String(v),
		]),
	);
}

/** What kind of constant `v` is. */
export function constShape(v: Json | undefined): ConstShape {
	if (!isObj(v)) return Array.isArray(v) ? { kind: "other" } : { kind: "expr" };
	const note = typeof v.note === "string" ? v.note : undefined;
	if (isScalarType(v.type)) return { kind: "scalar", type: v.type, value: v.value, note };
	if (v.type === "list") {
		const items = Array.isArray(v.value) ? v.value : [];
		if (isScalarType(v.item))
			return { kind: "list", bare: true, of: v.item, fields: {}, items, note };
		if (isObj(v.item))
			return { kind: "list", bare: false, fields: itemFields(v.item), items, note };
	}
	return { kind: "other", note };
}

const plural = (n: number, word: string) =>
	`${n} ${word}${n === 1 ? "" : "s"}`;

/** A short description of a typed constant: "list of 5 colors", "color #D1495B". */
export function constSummary(v: Json | undefined): string {
	const s = constShape(v);
	switch (s.kind) {
		case "expr":
			return typeof v === "string" ? v : JSON.stringify(v ?? null);
		case "scalar":
			return `${s.type} ${typeof s.value === "string" && s.type === "text" ? `'${s.value}'` : JSON.stringify(s.value ?? null)}`;
		case "list":
			return s.bare
				? `list of ${plural(s.items.length, s.of ?? "item")}`
				: `list of ${plural(s.items.length, "item")} {${Object.keys(s.fields).join(", ")}}`;
		default:
			return "typed constant";
	}
}

/** The key values of a typed list, for `list.Key` lookups: bare texts, or the items' first text field. */
export function constKeys(s: ConstShape): string[] {
	if (s.kind !== "list") return [];
	if (s.bare)
		return s.of === "text"
			? [...new Set(s.items.filter((x): x is string => typeof x === "string"))]
			: [];
	const key = keyField(s.fields);
	if (!key) return [];
	const out = new Set<string>();
	for (const it of s.items)
		if (isObj(it) && typeof it[key] === "string") out.add(it[key] as string);
	return [...out];
}

/** A constant as expression fields see it (see builder/complete.ts `CompletionContext.consts`). */
export function constSymbol(
	name: string,
	v: Json | undefined,
): {
	name: string;
	expr?: string;
	type?: string;
	item?: Record<string, string>;
	bare?: boolean;
	keys?: string[];
	note?: string;
	summary?: string;
} {
	const s = constShape(v);
	if (s.kind === "expr")
		return { name, expr: typeof v === "string" ? v : JSON.stringify(v ?? 0) };
	const summary = constSummary(v);
	const out = { name, expr: s.note || summary, note: s.note, summary };
	if (s.kind === "scalar") return { ...out, type: s.type };
	if (s.kind === "list")
		return {
			...out,
			type: "list",
			item: s.bare ? { value: s.of ?? "text" } : s.fields,
			bare: s.bare || undefined,
			keys: constKeys(s),
		};
	return out;
}

/** The kinds of constant the Add button makes. */
export const NEW_CONST_KINDS = [
	{ value: "expr", label: "expression" },
	...SCALAR_TYPES.map((t) => ({ value: t, label: t })),
	...SCALAR_TYPES.map((t) => ({ value: `list:${t}`, label: `list of ${t}s` })),
];

/** A new constant of kind `kind` (see NEW_CONST_KINDS). */
export function newConst(kind: string): Json {
	const empty: Record<ScalarType, Json> = {
		number: 0,
		text: "",
		bool: false,
		color: "#000000",
	};
	if (isScalarType(kind)) return { type: kind, value: empty[kind] };
	const of = kind.startsWith("list:") ? kind.slice(5) : "";
	if (isScalarType(of)) return { type: "list", item: of, value: [] };
	return 0;
}

/**
 * Reads a constant written as JSON in the editor. A typed constant must stay
 * an object; the core checks the rest.
 */
export function parseConstJson(text: string): { value: Json } | { error: string } {
	let v: Json;
	try {
		v = JSON.parse(text) as Json;
	} catch (e) {
		return { error: `Not valid JSON: ${(e as Error).message}` };
	}
	if (!isObj(v))
		return { error: "A typed constant is an object: { \"type\": ..., \"value\": ... }" };
	return { value: v };
}
