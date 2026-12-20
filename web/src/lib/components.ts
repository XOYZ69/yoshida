// Components in the builder. A component is a file of layers that groups take
// with `"include"`. The builder edits a design with every component filled in
// (the group gets the component's layers next to its `include`), so those
// layers can be selected and changed like any other; `splitIncludes` turns
// the result back into the design file and the component files.

import { childrenOf, clone, isGroup, isObj, type Json, type Obj } from "./design.ts";

/** The text of a project file, or undefined when it is missing. */
export type ReadText = (path: string) => string | undefined;

/**
 * A group in a file that has both `layers` and `include` (an error the core
 * reports) keeps its own layers; its include is parked under this key while
 * the builder has the design, so it is never written into the component.
 */
const PARKED = "include (ignored)";

export const componentRe = /\.component\.json$/i;

/** The component file a group takes its layers from. */
export function includeOf(l: Json | undefined): string | null {
	return isGroup(l) && typeof l.include === "string" ? l.include : null;
}

/**
 * Parsed components by text: the editor asks again for every file of the
 * project on each change, and the callers only read the result. Bounded, and
 * emptied when full.
 */
const parsed = new Map<string, Obj | null>();

function parseComponent(text: string | undefined): Obj | null {
	if (text === undefined) return null;
	const hit = parsed.get(text);
	if (hit !== undefined) return hit;
	let out: Obj | null = null;
	try {
		const v = JSON.parse(text);
		out = isObj(v) && Array.isArray(v.layers) ? v : null;
	} catch {
		out = null;
	}
	if (parsed.size >= 800) parsed.clear();
	parsed.set(text, out);
	return out;
}

/** Whether a project file is a component: an object with layers and no canvas. */
export function isComponentFile(path: string, text: string | undefined) {
	if (!/\.json$/i.test(path) || /\.(design|cards)\.json$/i.test(path))
		return false;
	const c = parseComponent(text);
	return !!c && c.canvas === undefined && c.format !== undefined;
}

function walkGroups(list: Json[], f: (g: Obj) => void) {
	for (const l of list) {
		if (!isGroup(l)) continue;
		f(l);
		if (Array.isArray(l.layers)) walkGroups(l.layers as Json[], f);
	}
}

/** Paths of every component a design uses, components of components included. */
export function includedPaths(doc: Obj, read: ReadText): string[] {
	const out: string[] = [];
	const visit = (layers: Json[]) =>
		walkGroups(layers, (g) => {
			const p = includeOf(g);
			if (!p || Array.isArray(g.layers) || out.includes(p)) return;
			out.push(p);
			const c = parseComponent(read(p));
			if (c) visit(c.layers as Json[]);
		});
	if (Array.isArray(doc.layers)) visit(doc.layers as Json[]);
	return out;
}

/**
 * The design with each including group's layers filled in from its component
 * file. A component that is missing, broken, included a second time or part
 * of a cycle is left as the bare include.
 */
export function expandIncludes(doc: Obj, read: ReadText): Obj {
	if (!Array.isArray(doc.layers)) return doc;
	const out = clone(doc);
	const used = new Set<string>();
	const fill = (layers: Json[], stack: string[]) => {
		for (const g of layers) {
			if (!isGroup(g)) continue;
			const p = includeOf(g);
			if (p && Array.isArray(g.layers)) {
				g[PARKED] = p;
				delete g.include;
			} else if (p && !used.has(p) && !stack.includes(p)) {
				const c = parseComponent(read(p));
				if (c) {
					used.add(p);
					g.layers = clone(c.layers);
					fill(g.layers as Json[], [...stack, p]);
					continue;
				}
			}
			if (Array.isArray(g.layers)) fill(g.layers as Json[], stack);
		}
	};
	fill(out.layers as Json[], []);
	return out;
}

const titleOf = (path: string) =>
	(path.split("/").pop() ?? path).replace(/(\.component)?\.json$/i, "");

/** A short name for a component file: `effect-row` for `x/effect-row.component.json`. */
export const componentLabel = titleOf;

/**
 * Splits an expanded design: `design` is what the design file holds (groups
 * keep only their `include`), `components` the new content of each component
 * file whose layers changed (the file's other fields are kept; a file that
 * did not exist is made).
 */
export function splitIncludes(
	doc: Obj,
	read: ReadText,
): { design: Obj; components: Map<string, Obj> } {
	const design = clone(doc);
	const components = new Map<string, Obj>();
	const seen = new Set<string>();
	const strip = (layers: Json[]) => {
		for (const g of layers) {
			if (!isGroup(g)) continue;
			// Inner components first: the outer one keeps only their include.
			if (Array.isArray(g.layers)) strip(g.layers as Json[]);
			if (typeof g[PARKED] === "string") {
				const own = g.layers;
				delete g.layers;
				g.include = g[PARKED];
				delete g[PARKED];
				if (own !== undefined) g.layers = own;
				continue;
			}
			const p = includeOf(g);
			if (!p || !Array.isArray(g.layers)) continue;
			if (!seen.has(p)) {
				seen.add(p);
				const old = parseComponent(read(p));
				if (!old)
					components.set(p, { format: 1, name: titleOf(p), layers: g.layers });
				else if (JSON.stringify(old.layers) !== JSON.stringify(g.layers))
					components.set(p, { ...old, layers: g.layers });
			}
			delete g.layers;
		}
	};
	if (Array.isArray(design.layers)) strip(design.layers as Json[]);
	return { design, components };
}

/** A copy of a layer that no longer includes anything: its layers are its own. */
export function detached<T extends Json>(layer: T): T {
	const out = clone(layer);
	const walk = (l: Json) => {
		if (!isGroup(l)) return;
		if (Array.isArray(l.layers)) {
			delete l.include;
			delete l[PARKED];
			for (const c of l.layers) walk(c);
		}
	};
	walk(out);
	return out;
}

/** The including group a layer sits in (the innermost one), or null. */
export function componentAround(doc: Obj, id: string): Obj | null {
	let found: Obj | null = null;
	const walk = (owner: Obj, inside: Obj | null): boolean => {
		for (const l of childrenOf(owner)) {
			if (l.id === id) {
				found = inside;
				return true;
			}
			if (isGroup(l) && walk(l, includeOf(l) ? l : inside)) return true;
		}
		return false;
	};
	walk(doc, null);
	return found;
}

/** Design and component files that include `path`, sorted. */
export function includersOf(
	path: string,
	paths: string[],
	read: ReadText,
): string[] {
	const out: string[] = [];
	for (const p of paths) {
		if (p === path || !/\.json$/i.test(p) || /\.cards\.json$/i.test(p)) continue;
		const text = read(p);
		if (!text?.includes('"include"')) continue;
		const c = parseComponent(text);
		if (!c) continue;
		let hit = false;
		walkGroups(c.layers as Json[], (g) => {
			if (includeOf(g) === path) hit = true;
		});
		if (hit) out.push(p);
	}
	return out.sort();
}

/** A project path for a new component called `name` that no file has yet. */
export function componentPath(name: string, taken: (path: string) => boolean) {
	const stem =
		name
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "component";
	for (let n = 1; ; n++) {
		const p = `components/${stem}${n === 1 ? "" : `-${n}`}.component.json`;
		if (!taken(p)) return p;
	}
}

/** Ids of a component's layers, those of the components it includes too (with their `id_prefix`). */
export function componentIds(
	path: string,
	read: ReadText,
	stack: string[] = [],
): string[] {
	const c = parseComponent(read(path));
	if (!c || stack.includes(path)) return [];
	const out: string[] = [];
	const walk = (owner: Obj) => {
		for (const l of childrenOf(owner)) {
			out.push(String(l.id));
			const p = includeOf(l);
			if (p && !Array.isArray(l.layers)) {
				const pre = typeof l.id_prefix === "string" ? l.id_prefix : "";
				for (const id of componentIds(p, read, [...stack, path]))
					out.push(pre + id);
			} else if (isGroup(l)) walk(l);
		}
	};
	walk(c);
	return out;
}

/**
 * Every layer id the design has once its components are drawn: its own
 * layers, the filled-in components, and the layers of components that are
 * not filled in (included a second time, with an `id_prefix`).
 */
function designIds(doc: Obj, read: ReadText): Set<string> {
	const ids = new Set<string>();
	const walk = (owner: Obj) => {
		for (const l of childrenOf(owner)) {
			ids.add(String(l.id));
			const p = includeOf(l);
			if (p && !Array.isArray(l.layers)) {
				const pre = typeof l.id_prefix === "string" ? l.id_prefix : "";
				for (const id of componentIds(p, read)) ids.add(pre + id);
			} else if (isGroup(l)) walk(l);
		}
	};
	walk(doc);
	return ids;
}

/**
 * Why a component cannot be included in `doc` (expanded), or "". Layer ids
 * are unique in a design, so a component fits only where its ids, with
 * `prefix` put before each, are not taken yet. Without a prefix a component
 * already in the design is "already in this design".
 */
export function includeBlocker(
	doc: Obj,
	path: string,
	read: ReadText,
	prefix = "",
): string {
	let used = false;
	for (const l of layersOfDoc(doc)) if (includeOf(l) === path) used = true;
	if (used && !prefix) return "already in this design";
	if (!parseComponent(read(path))) return "not a readable component";
	const ids = designIds(doc, read);
	const clash = componentIds(path, read).find((id) => ids.has(prefix + id));
	return clash !== undefined
		? `layer id '${prefix + clash}' is already used`
		: "";
}

function layersOfDoc(doc: Obj): Obj[] {
	const out: Obj[] = [];
	const walk = (owner: Obj) => {
		for (const l of childrenOf(owner)) {
			out.push(l);
			if (isGroup(l)) walk(l);
		}
	};
	walk(doc);
	return out;
}

/**
 * An `id_prefix` for including `path` again in `doc`: `<base>_`, or
 * `<base>2_` and so on until no layer id clashes. Null when none fits.
 */
export function freePrefix(
	doc: Obj,
	path: string,
	read: ReadText,
	base: string,
): string | null {
	const stem = base.replace(/[^A-Za-z0-9_]+/g, "_") || "copy";
	for (let n = 1; n < 100; n++) {
		const pre = `${stem}${n === 1 ? "" : n}_`;
		if (!includeBlocker(doc, path, read, pre)) return pre;
	}
	return null;
}

// ---------------------------------------------------------------- args

/**
 * An arg for fixed text: the text quoted as an expression string, so
 * `Fire` becomes `'Fire'` (strings in args are expressions).
 */
export function quoteArg(text: string): string {
	return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
}

/** The text of an arg that is one quoted string (`'Fire'` → `Fire`), else null. */
export function unquoteArg(src: string): string | null {
	const s = src.trim();
	const q = s[0];
	if ((q !== "'" && q !== '"') || s.length < 2 || s[s.length - 1] !== q)
		return null;
	let out = "";
	for (let i = 1; i < s.length - 1; i++) {
		const c = s[i];
		if (c === q) return null;
		if (c !== "\\") {
			out += c;
			continue;
		}
		const e = s[++i];
		if (i >= s.length - 1) return null;
		if (e === "n") out += "\n";
		else if (e === "\\" || e === "'" || e === '"') out += e;
		else return null;
	}
	return out;
}

/** An arg as one line of text: numbers and true/false as they are, strings as written, lists as JSON. */
export function argText(v: Json | undefined): string {
	if (v === undefined || v === null) return "";
	if (typeof v === "string") return v;
	if (typeof v === "number" || typeof v === "boolean") return String(v);
	return JSON.stringify(v);
}

// ---------------------------------------------------------------- the project's components

/** What the core says about a component (the `check` op's "components"). */
export type ComponentInfo = {
	path: string;
	name: string;
	ok: boolean;
	params: { name: string; required: boolean }[];
	functions: string[];
	fonts: string[];
};

/** A row of the Components window and the design picker. */
export type ComponentRow = {
	path: string;
	name: string;
	params: number;
	/** Designs and components that include it, sorted. */
	usedBy: string[];
	unused: boolean;
	/** It can be shown on its own (false: it uses names of the design that includes it). */
	standalone: boolean;
};

function nameOf(path: string, read: ReadText): string {
	const c = parseComponent(read(path));
	return c && typeof c.name === "string" && c.name.trim()
		? c.name.trim()
		: titleOf(path);
}

/**
 * The project's components, sorted by name (then path), with their users.
 * `info` (from the core) gives the param count and whether a component
 * works on its own; without it the file's own `params` are counted.
 */
export function componentSummaries(
	paths: string[],
	read: ReadText,
	info: ComponentInfo[] = [],
): ComponentRow[] {
	const comps = paths.filter((p) => isComponentFile(p, read(p)));
	// Each file is read once: which components does it include?
	const users = new Map<string, string[]>();
	for (const p of paths) {
		if (!/\.json$/i.test(p) || /\.cards\.json$/i.test(p)) continue;
		const text = read(p);
		if (!text?.includes('"include"')) continue;
		const c = parseComponent(text);
		if (!c) continue;
		const hit = new Set<string>();
		walkGroups(c.layers as Json[], (g) => {
			const inc = includeOf(g);
			if (inc && inc !== p) hit.add(inc);
		});
		for (const inc of hit) users.set(inc, [...(users.get(inc) ?? []), p]);
	}
	const rows = comps.map((path): ComponentRow => {
		const i = info.find((x) => x.path === path);
		const c = parseComponent(read(path));
		const own = c && isObj(c.params) ? Object.keys(c.params).length : 0;
		const usedBy = (users.get(path) ?? []).sort();
		return {
			path,
			name: i?.name?.trim() || nameOf(path, read),
			params: i ? i.params.length : own,
			usedBy,
			unused: !usedBy.length,
			standalone: i ? i.ok : true,
		};
	});
	return rows.sort(
		(a, b) =>
			a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
			a.path.localeCompare(b.path),
	);
}

/** "2 params · used by 3", "no params · unused". */
export function componentDetail(r: ComponentRow): string {
	const ps =
		r.params === 0
			? "no params"
			: `${r.params} param${r.params === 1 ? "" : "s"}`;
	return `${ps} · ${r.unused ? "unused" : `used by ${r.usedBy.length}`}`;
}

/**
 * Renames arg `from` to `to` in every group that includes `component`,
 * in every design and component file. Returns the changed files.
 */
export function renameArgEverywhere(
	paths: string[],
	read: ReadText,
	component: string,
	from: string,
	to: string,
): Map<string, Obj> {
	const out = new Map<string, Obj>();
	for (const p of includersOf(component, paths, read)) {
		let d: Json;
		try {
			d = JSON.parse(read(p) ?? "");
		} catch {
			continue;
		}
		if (!isObj(d) || !Array.isArray(d.layers)) continue;
		let changed = false;
		walkGroups(d.layers as Json[], (g) => {
			if (includeOf(g) !== component || !isObj(g.args) || !(from in g.args))
				return;
			g.args = Object.fromEntries(
				Object.entries(g.args).map(([k, v]) => [k === from ? to : k, v]),
			);
			changed = true;
		});
		if (changed) out.set(p, d);
	}
	return out;
}

/** A new, empty component file. */
export function newComponent(name: string): Obj {
	return { format: 1, name: name.trim(), params: {}, layers: [] };
}

// ---------------------------------------------------------------- extract

/** A name the layers of a new component use that could become one of its params. */
export type ParamCandidate = {
	name: string;
	/** Where the name comes from in the design. */
	from: "param" | "const" | "loop";
	/** The component param it becomes. */
	decl: Obj;
	/** Checked at first in the dialog. */
	checked: boolean;
	detail: string;
};

const HEX = /^#(?:[0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

/**
 * The names `group`'s layers use that are params, constants with a fixed
 * value, or loop names (`loops`: the repeat index names around the group
 * and of its own repeat). `uses(layers, name)` tells whether the layers
 * read a name (see design.ts `usesName`). Each one can become a param of
 * the component that the group passes on with `args: { name: "name" }`, so
 * the card stays the same.
 */
export function extractPlan(
	group: Obj,
	design: Obj,
	loops: string[],
	uses: (layers: Json[], name: string) => boolean,
): ParamCandidate[] {
	const layers = Array.isArray(group.layers) ? (group.layers as Json[]) : [];
	const out: ParamCandidate[] = [];
	const seen = new Set<string>();
	const add = (c: ParamCandidate) => {
		if (seen.has(c.name) || !uses(layers, c.name)) return;
		seen.add(c.name);
		out.push(c);
	};
	for (const name of loops)
		add({
			name,
			from: "loop",
			decl: { type: "integer", default: 0 },
			checked: true,
			detail: "loop index",
		});
	const params = isObj(design.params) ? design.params : {};
	for (const [name, p] of Object.entries(params)) {
		if (!isObj(p)) continue;
		const decl: Obj = {};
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
		])
			if (p[k] !== undefined) decl[k] = clone(p[k]);
		add({
			name,
			from: "param",
			decl,
			checked: true,
			detail: `${String(p.type ?? "text")} param`,
		});
	}
	const consts = isObj(design.consts) ? design.consts : {};
	for (const [name, v] of Object.entries(consts)) {
		// A typed number, text, bool or color constant is a param of that type
		// (docs: expressions-constants-and-functions.md#typed-constants).
		// Typed lists are left out.
		if (isObj(v)) {
			const t = v.type;
			if (t !== "number" && t !== "text" && t !== "bool" && t !== "color") continue;
			const decl: Obj = { type: t, default: clone(v.value) };
			if (typeof v.note === "string") decl.note = v.note;
			add({
				name,
				from: "const",
				decl,
				checked: false,
				detail: `constant (${JSON.stringify(v.value)})`,
			});
			continue;
		}
		const type =
			typeof v === "number"
				? "number"
				: typeof v === "boolean"
					? "bool"
					: typeof v === "string" && HEX.test(v.trim())
						? "color"
						: null;
		if (!type) continue;
		add({
			name,
			from: "const",
			decl: { type, default: v },
			checked: false,
			detail: `constant (${String(v)})`,
		});
	}
	return out;
}

const fontFields = new Set(["font", "font_bold", "font_italic", "font_bold_italic"]);

/**
 * The fonts and functions of `design` that `layers` use, to copy into a new
 * component so it also works on its own. The design's own of the same name
 * win in every design that includes the component, so nothing changes there.
 * Functions that those functions call come along.
 */
export function sharedNeeds(
	layers: Json[],
	design: Obj,
	uses: (layers: Json[], name: string) => boolean,
): { fonts: Obj; functions: Obj } {
	const fonts: Obj = {};
	const designFonts = isObj(design.fonts) ? design.fonts : {};
	const walk = (v: Json, key: string) => {
		if (typeof v === "string") {
			if (fontFields.has(key) && v in designFonts) fonts[v] = clone(designFonts[v]);
			return;
		}
		if (Array.isArray(v)) for (const x of v) walk(x, key);
		else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, k);
	};
	for (const l of layers) walk(l, "");
	const functions: Obj = {};
	const all = isObj(design.functions) ? design.functions : {};
	const callsIn = (src: string) =>
		new Set(src.match(/[A-Za-z_][A-Za-z0-9_]*(?=\s*\()/g) ?? []);
	const wanted = new Set(Object.keys(all).filter((n) => uses(layers, n)));
	for (let grew = true; grew; ) {
		grew = false;
		for (const n of [...wanted]) {
			const f = all[n];
			if (!isObj(f) || typeof f.expr !== "string") continue;
			for (const c of callsIn(f.expr))
				if (c in all && !wanted.has(c)) {
					wanted.add(c);
					grew = true;
				}
		}
	}
	// In the design's order, so a function stays after the ones it calls.
	for (const n of Object.keys(all)) if (wanted.has(n)) functions[n] = clone(all[n]);
	return { fonts, functions };
}
