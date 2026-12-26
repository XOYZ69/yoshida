// A component shown inside a design that includes it (its host). A
// component that reads names of the design around it (params, constants,
// functions, fonts, layers) cannot be drawn alone, so the editor draws the
// host's card instead, keeps the component's own layers selectable and dims
// the rest. Everything here is pure: App.svelte owns the state.

import {
	includeOf,
	includersOf,
	isComponentFile,
	type ReadText,
} from "../components.ts";
import {
	type Bounds,
	childrenOf,
	isGroup,
	isObj,
	type Json,
	type Obj,
	type Placed,
} from "../design.ts";

/** Where a host design draws a component. */
export type HostSpot = {
	/** The group that includes the component. */
	group: string;
	/** The outermost including group around it: the layout's `component` of its layers. */
	outer: string;
	/** Put before the component's layer ids in the host's layout (the `id_prefix` of each include on the way). */
	prefix: string;
	/** JSON pointer of the including group in the host design file (scope and eval paths go on from there). */
	pointer: string;
};

/**
 * The first group of an expanded host design (see expandIncludes) that has
 * the component filled in, or null when the design does not draw it.
 */
export function hostSpot(doc: Obj, path: string): HostSpot | null {
	const walk = (
		owner: Obj,
		ptr: string,
		outer: string | null,
		prefix: string,
	): HostSpot | null => {
		const list = Array.isArray(owner.layers) ? (owner.layers as Json[]) : [];
		for (let i = 0; i < list.length; i++) {
			const l = list[i];
			if (!isGroup(l) || !Array.isArray(l.layers)) continue;
			const here = `${ptr}/layers/${i}`;
			const inc = includeOf(l);
			const pre = inc
				? prefix + (typeof l.id_prefix === "string" ? l.id_prefix : "")
				: prefix;
			const out = inc && outer === null ? String(l.id) : outer;
			if (inc === path)
				return {
					group: String(l.id),
					outer: out ?? String(l.id),
					prefix: pre,
					pointer: here,
				};
			const found = walk(l, here, out, pre);
			if (found) return found;
		}
		return null;
	};
	return walk(doc, "", null, "");
}

/**
 * The host's layout as the component sees it: only the component's layers,
 * with the host's id prefix taken off (`has` tells which ids the component has).
 */
export function hostLayout(
	layout: Placed[],
	spot: HostSpot,
	has: (id: string) => boolean,
): Placed[] {
	const out: Placed[] = [];
	for (const b of layout) {
		if (b.component !== spot.outer || !b.id.startsWith(spot.prefix)) continue;
		const id = b.id.slice(spot.prefix.length);
		if (!has(id)) continue;
		const { component: _, ...rest } = b;
		out.push({ ...rest, id });
	}
	return out;
}

/** The box around every visible layer of a layout (rotation left out), or null. */
export function focusBox(layout: Placed[]): Bounds | null {
	const bs = layout.filter((b) => b.visible && b.w > 0 && b.h > 0);
	if (!bs.length) return null;
	const x0 = Math.min(...bs.map((b) => b.x));
	const y0 = Math.min(...bs.map((b) => b.y));
	const x1 = Math.max(...bs.map((b) => b.x + b.w));
	const y1 = Math.max(...bs.map((b) => b.y + b.h));
	return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** A name a component reads that the design around it gives. */
export type Borrowed = {
	name: string;
	kind: "param" | "const" | "function" | "font" | "layer" | "loop";
	/** The host's declaration (a param or a typed constant), or the constant's value. */
	decl?: Json;
};

const fontFields = new Set([
	"font",
	"font_bold",
	"font_italic",
	"font_bold_italic",
]);

/** Fonts named in font fields of the layers. */
function fontsUsed(layers: Json[]): Set<string> {
	const out = new Set<string>();
	const walk = (v: Json, key: string) => {
		if (typeof v === "string") {
			if (fontFields.has(key)) out.add(v);
		} else if (Array.isArray(v)) for (const x of v) walk(x, key);
		else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, k);
	};
	for (const l of layers) walk(l, "");
	return out;
}

function idsOf(owner: Obj, out = new Set<string>()): Set<string> {
	for (const l of childrenOf(owner)) {
		out.add(String(l.id));
		if (isGroup(l)) idsOf(l, out);
	}
	return out;
}

const keys = (v: Json | undefined) => (isObj(v) ? Object.keys(v) : []);

/**
 * The names `component` (expanded) reads that it does not declare itself
 * and that `host` (expanded) gives: params, constants, functions, fonts,
 * layer references (`@id`) and the loop names around the including group
 * (`loops`). `uses(layers, name)` tells whether the layers read a name (see
 * design.ts `usesName`).
 */
export function borrowedNames(
	component: Obj,
	host: Obj,
	loops: string[],
	uses: (layers: Json[], name: string) => boolean,
): Borrowed[] {
	const layers = Array.isArray(component.layers)
		? (component.layers as Json[])
		: [];
	const own = new Set([
		...keys(component.params),
		...keys(component.consts),
		...keys(component.functions),
	]);
	const out: Borrowed[] = [];
	const seen = new Set<string>();
	const add = (b: Borrowed) => {
		const key = `${b.kind === "font" || b.kind === "layer" ? b.kind : "name"}:${b.name}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push(b);
	};
	for (const name of loops)
		if (!own.has(name) && uses(layers, name)) add({ name, kind: "loop" });
	const params = isObj(host.params) ? host.params : {};
	for (const [name, p] of Object.entries(params))
		if (!own.has(name) && uses(layers, name))
			add({ name, kind: "param", decl: p });
	const consts = isObj(host.consts) ? host.consts : {};
	for (const [name, v] of Object.entries(consts))
		if (!own.has(name) && uses(layers, name))
			add({ name, kind: "const", decl: v });
	const text = JSON.stringify(layers);
	for (const name of keys(host.functions))
		if (
			!own.has(name) &&
			new RegExp(`(^|[^A-Za-z0-9_.@])${name}\\s*\\(`).test(text)
		)
			add({ name, kind: "function" });
	const ownFonts = new Set(keys(component.fonts));
	const hostFonts = new Set(keys(host.fonts));
	for (const f of fontsUsed(layers))
		if (!ownFonts.has(f) && hostFonts.has(f)) add({ name: f, kind: "font" });
	const mine = idsOf(component);
	const theirs = idsOf(host);
	for (const m of text.matchAll(/@([A-Za-z_][A-Za-z0-9_]*)/g))
		if (!mine.has(m[1]) && theirs.has(m[1])) add({ name: m[1], kind: "layer" });
	return out;
}

/** A name a component on its own cannot find, from the core's diagnostics. */
export type Missing = {
	name: string;
	kind: "name" | "function" | "font";
	/** Where it is first used: a JSON pointer into the component file. */
	path: string;
};

/** The names a component reads and nobody gives it (codes 3002 and 4004 of its file). */
export function missingNames(
	diags: { code: number; file: string; path: string; message: string }[],
	path: string,
): Missing[] {
	const out: Missing[] = [];
	const seen = new Set<string>();
	for (const d of diags) {
		if (d.file !== path) continue;
		let m: Missing | null = null;
		if (d.code === 3002) {
			const r = /unknown (name|function) '([^']+)'/.exec(d.message);
			if (r)
				m = {
					name: r[2],
					kind: r[1] === "function" ? "function" : "name",
					path: d.path,
				};
		} else if (d.code === 4004) {
			const r = /font '([^']+)'/.exec(d.message);
			if (r) m = { name: r[1], kind: "font", path: d.path };
		}
		if (!m || seen.has(`${m.kind}:${m.name}`)) continue;
		seen.add(`${m.kind}:${m.name}`);
		out.push(m);
	}
	return out;
}

/** The param types a missing name can become, with the default each one gets. */
export const paramDefaults: Record<string, Json> = {
	text: "",
	number: 0,
	bool: false,
	color: "#000000",
};

/**
 * The component param a borrowed param or constant becomes: the host's
 * declaration (a param) or the constant's type and value, so it draws the
 * same on its own. Null for names that cannot be params.
 */
export function paramFromHost(b: Borrowed): Obj | null {
	if (b.kind === "loop") return { type: "integer", default: 0 };
	if (b.kind === "param" && isObj(b.decl)) {
		const out: Obj = {};
		for (const k of [
			"type",
			"default",
			"options",
			"min",
			"max",
			"max_length",
			"item",
			"label",
			"note",
			"group",
		])
			if (b.decl[k] !== undefined) out[k] = structuredClone(b.decl[k]);
		// Without a default an include that does not pass it would be an error (1118).
		if (out.default === undefined) {
			const t = String(out.type ?? "text");
			out.default =
				t === "enum" && Array.isArray(out.options) && out.options.length
					? out.options[0]
					: t === "list"
						? []
						: t === "integer"
							? 0
							: (paramDefaults[t] ?? "");
		}
		if (out.type === "image") delete out.default;
		return out;
	}
	if (b.kind === "const") {
		const v = b.decl;
		if (isObj(v)) {
			const t = v.type;
			if (t !== "number" && t !== "text" && t !== "bool" && t !== "color")
				return null;
			return { type: t, default: structuredClone(v.value ?? paramDefaults[t]) };
		}
		if (typeof v === "number") return { type: "number", default: v };
		if (typeof v === "boolean") return { type: "bool", default: v };
		if (typeof v === "string")
			return /^#(?:[0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/.test(
				v.trim(),
			)
				? { type: "color", default: v }
				: { type: "text", default: v };
	}
	return null;
}

/** Whether a design or component file gives `name` to the layers it includes (a param or a constant). */
function gives(doc: Obj, name: string): boolean {
	return (
		(isObj(doc.params) && name in doc.params) ||
		(isObj(doc.consts) && name in doc.consts)
	);
}

/** A file of the project as a fresh object, or null when it is not one with layers. */
function parseFile(read: ReadText, path: string): Obj | null {
	try {
		const d: Json = JSON.parse(read(path) ?? "");
		return isObj(d) && Array.isArray(d.layers) ? d : null;
	} catch {
		return null;
	}
}

/**
 * Calls `f` for every group of `doc` that includes `component`, with the
 * loop index names it sees: those of the repeated groups around it and of
 * its own repeat (args are read once per repeat).
 */
function eachInclude(
	doc: Obj,
	component: string,
	f: (g: Obj, loops: string[]) => void,
) {
	const walk = (owner: Obj, loops: string[]) => {
		for (const g of childrenOf(owner)) {
			if (!isGroup(g)) continue;
			const here = isObj(g.repeat)
				? [...loops, String(g.repeat.index ?? "i")]
				: loops;
			if (includeOf(g) === component) f(g, here);
			walk(g, here);
		}
	};
	walk(doc, []);
}

/**
 * Passes `name` on to a component that just got a param of that name, so
 * the cards stay the same: every group that includes `component` and sees
 * `name` gets `args: { name: "name" }` (unless it passes one already). A
 * group sees a name when its file has a param or constant of that name,
 * when a repeat around it (or its own) has that index, or, in a component,
 * when the name is seen where that component is included (it reads the name
 * of the design around it, which the arg then passes on). Returns the
 * changed files.
 */
export function passArgEverywhere(
	paths: string[],
	read: ReadText,
	component: string,
	name: string,
): Map<string, Obj> {
	const seenAbove = new Map<string, boolean>();
	// Whether `name` is seen where some file includes the component `file`.
	const seenWhereIncluded = (file: string, stack: string[]): boolean => {
		const known = seenAbove.get(file);
		if (known !== undefined) return known;
		if (stack.includes(file)) return false;
		let hit = false;
		for (const p of includersOf(file, paths, read)) {
			const d = parseFile(read, p);
			if (!d) continue;
			eachInclude(d, file, (_, loops) => {
				if (!hit) hit = sees(p, d, loops, [...stack, file]);
			});
			if (hit) break;
		}
		seenAbove.set(file, hit);
		return hit;
	};
	const sees = (p: string, d: Obj, loops: string[], stack: string[]) =>
		loops.includes(name) ||
		gives(d, name) ||
		(isComponentFile(p, read(p)) && seenWhereIncluded(p, stack));
	const out = new Map<string, Obj>();
	for (const p of includersOf(component, paths, read)) {
		const d = parseFile(read, p);
		if (!d) continue;
		let changed = false;
		eachInclude(d, component, (g, loops) => {
			const args = isObj(g.args) ? g.args : {};
			if (name in args || !sees(p, d, loops, [component])) return;
			g.args = { ...args, [name]: name };
			changed = true;
		});
		if (changed) out.set(p, d);
	}
	return out;
}
