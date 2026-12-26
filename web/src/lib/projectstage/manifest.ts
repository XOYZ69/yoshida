// Reading and changing yoshida.json for the Project stage's settings. Pure
// functions: every change takes the file's current text and gives the new
// text, so the editor's one write path (undo, autosave, linked folder)
// stores it. Keys this editor does not know, at the top and in each set,
// stay where they are; the text comes out in the canonical layout that
// every other edit of the editor writes (`formatJson`). A file that is not
// a JSON object is never rewritten: `readManifest` reports why, and every
// change throws on it.
import { formatJson } from "../project.ts";

export type Json =
	| null
	| boolean
	| number
	| string
	| Json[]
	| { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** A key or an array index, from the top of the file. */
export type JsonPath = (string | number)[];

export type ManifestRead = {
	/** The parsed file; an empty object when there is no file. */
	doc: JsonObject | null;
	/** Why the file cannot be edited here (not JSON, not an object); "" when it can. */
	error: string;
	/** Whether yoshida.json exists. */
	exists: boolean;
};

/** The fields of the manifest and of a set, as the core knows them. */
export const TOP_KEYS = [
	"$schema",
	"format",
	"name",
	"note",
	"languages",
	"utc_offset",
	"discover",
	"output_name",
	"sets",
] as const;
export const SET_KEYS = [
	"name",
	"title",
	"design",
	"cards",
	"group",
	"output_name",
	"canvas",
	"params",
	"sheet",
	"back",
] as const;
export const CANVAS_KEYS = [
	"width",
	"height",
	"background",
	"dpi",
	"bleed",
] as const;
export const SHEET_KEYS = ["note", "cols", "rows", "last"] as const;

export const SHEET_LAST_RE = /^(none|blank|back|card:.+)$/;
export const BACK_RE = /^[^:]+(:.+)?$/;

const isObject = (v: unknown): v is JsonObject =>
	!!v && typeof v === "object" && !Array.isArray(v);

/** A key's own value: never one of Object's (`constructor`, `__proto__`, ...). */
const own = (o: JsonObject, k: string): Json | undefined =>
	Object.hasOwn(o, k) ? o[k] : undefined;

/** Sets a key as the object's own, also `__proto__` (an assignment would change the prototype). */
const put = (o: JsonObject, k: string, v: Json) =>
	Object.defineProperty(o, k, {
		value: v,
		writable: true,
		enumerable: true,
		configurable: true,
	});

/**
 * What in a valid JSON text would change when it is parsed and written
 * again, which the core reads differently: a key given twice in an object
 * (only the last would stay), a number too large for a double (it becomes
 * Infinity, written as null) and a whole number past 2^53 (its last digits
 * would change). "" when there is none.
 */
const NUMBER = /-?\d+(\.\d+)?([eE][+-]?\d+)?/y;

export function rewriteTrouble(text: string): string {
	let i = 0;
	const n = text.length;
	const ws = () => {
		while (i < n && " \t\n\r".includes(text[i])) i++;
	};
	const str = () => {
		const start = i++;
		while (i < n && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
		i++;
		return JSON.parse(text.slice(start, i)) as string;
	};
	const value = (): string => {
		ws();
		const c = text[i];
		if (c === "{") {
			i++;
			const keys = new Set<string>();
			ws();
			if (text[i] === "}") {
				i++;
				return "";
			}
			for (;;) {
				ws();
				const k = str();
				if (keys.has(k)) return `the key "${k}" is given twice`;
				keys.add(k);
				ws();
				i++; // :
				const t = value();
				if (t) return t;
				ws();
				if (text[i++] === "}") return "";
			}
		}
		if (c === "[") {
			i++;
			ws();
			if (text[i] === "]") {
				i++;
				return "";
			}
			for (;;) {
				const t = value();
				if (t) return t;
				ws();
				if (text[i++] === "]") return "";
			}
		}
		if (c === '"') {
			str();
			return "";
		}
		NUMBER.lastIndex = i;
		const m = NUMBER.exec(text);
		if (m) {
			i += m[0].length;
			const v = Number(m[0]);
			if (!Number.isFinite(v)) return `the number ${m[0]} is too large`;
			if (!m[1] && !m[2] && !Number.isSafeInteger(v))
				return `the number ${m[0]} has more digits than can be kept`;
			return "";
		}
		// true, false, null
		while (i < n && /[a-z]/.test(text[i])) i++;
		return "";
	};
	return value();
}

/** Whether bytes are valid UTF-8 (yoshida.json must be). */
export function isUtf8(bytes: Uint8Array): boolean {
	try {
		new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return true;
	} catch {
		return false;
	}
}

export function readManifest(text: string | undefined): ManifestRead {
	if (text === undefined || !text.trim())
		return { doc: {}, error: "", exists: text !== undefined };
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch (e) {
		return {
			doc: null,
			error: `yoshida.json is not valid JSON (${(e as Error).message}).`,
			exists: true,
		};
	}
	if (!isObject(v))
		return {
			doc: null,
			error: "yoshida.json is not a JSON object.",
			exists: true,
		};
	const trouble = rewriteTrouble(text);
	if (trouble)
		return {
			doc: null,
			error: `yoshida.json cannot be rewritten as it is: ${trouble}.`,
			exists: true,
		};
	return { doc: v, error: "", exists: true };
}

function docOf(text: string | undefined): JsonObject {
	const r = readManifest(text);
	if (!r.doc) throw new Error(r.error);
	// A new or empty file starts with the format, which the core needs.
	if (!r.exists || !text?.trim()) return { format: 1, ...r.doc };
	return r.doc;
}

/** The value at `path`, or undefined. */
export function valueAt(
	doc: Json | undefined,
	path: JsonPath,
): Json | undefined {
	let v: Json | undefined = doc;
	for (const k of path) {
		if (typeof k === "number") v = Array.isArray(v) ? v[k] : undefined;
		else v = isObject(v) ? own(v, k) : undefined;
		if (v === undefined) return undefined;
	}
	return v;
}

/**
 * Sets the value at `path` in `doc` (in place); `undefined` removes the key.
 * Objects on the way are made when missing, and an object left empty by a
 * removal goes too (an empty `canvas` or `params`), but never the top or an
 * array item. Throws when the way runs into something that is not an
 * object or array.
 */
function setIn(doc: JsonObject, path: JsonPath, value: Json | undefined) {
	if (!path.length) throw new Error("no field given");
	const chain: (JsonObject | Json[])[] = [doc];
	let at: JsonObject | Json[] = doc;
	for (let i = 0; i < path.length - 1; i++) {
		const k = path[i];
		let next: Json | undefined =
			typeof k === "number"
				? Array.isArray(at)
					? at[k]
					: undefined
				: isObject(at)
					? own(at, k)
					: undefined;
		if (next === undefined) {
			if (value === undefined) return;
			if (typeof k === "number")
				throw new Error(
					`there is no item ${k} at ${path.slice(0, i).join(".")}`,
				);
			next = {};
			put(at as JsonObject, k, next);
		}
		if (!next || typeof next !== "object")
			throw new Error(`${path.slice(0, i + 1).join(".")} is not an object`);
		at = next;
		chain.push(at);
	}
	const last = path[path.length - 1];
	if (typeof last === "number") {
		if (!Array.isArray(at)) throw new Error("not a list");
		if (value === undefined) at.splice(last, 1);
		else at[last] = value;
	} else {
		if (!isObject(at))
			throw new Error(`${path.slice(0, -1).join(".")} is not an object`);
		if (value === undefined) delete at[last];
		else put(at, last, value);
	}
	if (value !== undefined) return;
	// Drop objects the removal left empty, from the inside out.
	for (let i = chain.length - 1; i > 0; i--) {
		const o = chain[i];
		if (!isObject(o) || Object.keys(o).length) break;
		const parent = chain[i - 1];
		if (!isObject(parent)) break;
		delete parent[path[i - 1] as string];
	}
}

/**
 * The manifest text with the value at `path` changed (`undefined` removes
 * it). A missing file starts as `{ "format": 1 }`. Throws when the text is
 * not a JSON object.
 */
export function withValue(
	text: string | undefined,
	path: JsonPath,
	value: Json | undefined,
): string {
	const doc = docOf(text);
	setIn(doc, path, value);
	return formatJson(doc);
}

const setsOf = (doc: JsonObject): Json[] => {
	if (doc.sets === undefined) doc.sets = [];
	if (!Array.isArray(doc.sets)) throw new Error('"sets" is not a list');
	return doc.sets;
};

/** The manifest text with a set appended. */
export function withSetAdded(
	text: string | undefined,
	entry: JsonObject,
): string {
	const doc = docOf(text);
	setsOf(doc).push(entry);
	return formatJson(doc);
}

/** The manifest text without the set at `index` (`sets` goes when it is left empty). */
export function withSetRemoved(
	text: string | undefined,
	index: number,
): string {
	const doc = docOf(text);
	const sets = setsOf(doc);
	if (index < 0 || index >= sets.length)
		throw new Error(`there is no set ${index + 1}`);
	sets.splice(index, 1);
	if (!sets.length) delete doc.sets;
	return formatJson(doc);
}

/** The manifest text with the set at `from` moved to `to`. */
export function withSetMoved(
	text: string | undefined,
	from: number,
	to: number,
): string {
	const doc = docOf(text);
	const sets = setsOf(doc);
	if (from < 0 || from >= sets.length || to < 0 || to >= sets.length)
		throw new Error("no such set");
	const [s] = sets.splice(from, 1);
	sets.splice(to, 0, s);
	return formatJson(doc);
}

/**
 * The manifest text with the set at `index` renamed (an empty name removes
 * the key: the set is called set1, set2, ... again), and every set's `back`
 * that named it ("NAME" or "NAME:card") naming it by the new name.
 */
export function withSetRenamed(
	text: string | undefined,
	index: number,
	name: string,
): string {
	const doc = docOf(text);
	const sets = setsOf(doc);
	const entry = sets[index];
	if (!isObject(entry)) throw new Error(`there is no set ${index + 1}`);
	const before = manifestSetName(entry, index);
	if (name) put(entry, "name", name);
	else delete entry.name;
	const after = manifestSetName(entry, index);
	// Another set still called the old name keeps the backs that name it.
	const taken = sets.some(
		(s, i) => i !== index && manifestSetName(s, i) === before,
	);
	if (after !== before && !taken)
		for (const s of sets) {
			if (!isObject(s) || typeof s.back !== "string") continue;
			if (s.back === before) s.back = after;
			else if (s.back.startsWith(`${before}:`))
				s.back = after + s.back.slice(before.length);
		}
	return formatJson(doc);
}

/** The name the core gives a set of the manifest: its `name`, else set1, set2, ... */
export function manifestSetName(
	entry: Json | undefined,
	index: number,
): string {
	const n = isObject(entry) ? entry.name : undefined;
	return typeof n === "string" ? n : `set${index + 1}`;
}

/** The sets of the manifest as written (objects only keep their index). */
export function manifestSets(
	doc: JsonObject | null,
): { index: number; entry: JsonObject }[] {
	const sets = doc?.sets;
	if (!Array.isArray(sets)) return [];
	return sets.flatMap((s, index) => (isObject(s) ? [{ index, entry: s }] : []));
}

/** Keys of an object that the core does not know; they are shown and kept as they are. */
export function unknownKeys(
	o: Json | undefined,
	known: readonly string[],
): string[] {
	return isObject(o) ? Object.keys(o).filter((k) => !known.includes(k)) : [];
}

export type NumberRule = {
	min?: number;
	max?: number;
	/** The value must be above `above` (exclusive minimum). */
	above?: number;
	integer?: boolean;
};

/**
 * A number typed into a field: `{ value }` (undefined for an empty field,
 * which removes the key) or `{ error }`.
 */
export function readNumber(
	raw: string,
	rule: NumberRule = {},
):
	| { value: number | undefined; error?: undefined }
	| { error: string; value?: undefined } {
	const t = raw.trim().replace(",", ".");
	if (t === "") return { value: undefined };
	// Decimal only: Number() also reads 0x10, 0b1 and Infinity.
	if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t))
		return { error: "Enter a number." };
	const v = Number(t);
	if (!Number.isFinite(v)) return { error: "Enter a number." };
	if (rule.integer && !Number.isInteger(v))
		return { error: "Enter a whole number." };
	if (rule.above !== undefined && !(v > rule.above))
		return { error: `Enter a number above ${rule.above}.` };
	if (rule.min !== undefined && v < rule.min)
		return { error: `Enter ${rule.min} or more.` };
	if (rule.max !== undefined && v > rule.max)
		return { error: `Enter ${rule.max} or less.` };
	return { value: v };
}

/** A name for a new set that no set of the project has yet. */
export function freeSetName(taken: Iterable<string>, base = "set"): string {
	const t = new Set(taken);
	if (!t.has(base)) return base;
	for (let i = 2; ; i++) if (!t.has(`${base}${i}`)) return `${base}${i}`;
}

export type ParamLike = {
	name: string;
	type: string;
	options?: string[];
	min?: number;
	max?: number;
};

/**
 * A set's override of a param's default, typed into a text field: the JSON
 * value to write, or an error. Numbers must be numbers, enums one of the
 * options, bools true or false; text, colors and images are kept as typed.
 * A list param takes JSON (an array).
 */
export function readParamValue(
	raw: string,
	p: ParamLike,
): { value: Json } | { error: string } {
	switch (p.type) {
		case "number":
		case "integer": {
			const r = readNumber(raw, {
				integer: p.type === "integer",
				min: p.min,
				max: p.max,
			});
			if (r.error !== undefined) return { error: r.error };
			if (r.value === undefined) return { error: "Enter a number." };
			return { value: r.value };
		}
		case "bool": {
			const t = raw.trim().toLowerCase();
			if (t === "true" || t === "false") return { value: t === "true" };
			return { error: "true or false." };
		}
		case "enum":
			if (p.options && !p.options.includes(raw))
				return { error: `One of ${p.options.join(", ")}.` };
			return { value: raw };
		case "list":
			try {
				const v = JSON.parse(raw);
				if (!Array.isArray(v)) return { error: "A list in JSON: [ ... ]." };
				return { value: v };
			} catch {
				return { error: "A list in JSON: [ ... ]." };
			}
		default:
			return { value: raw };
	}
}

/** How a written override shows in its text field. */
export function paramValueText(v: Json | undefined): string {
	if (v === undefined) return "";
	if (typeof v === "string") return v;
	return JSON.stringify(v);
}
