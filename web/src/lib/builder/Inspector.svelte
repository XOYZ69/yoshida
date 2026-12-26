<script module lang="ts">
/** The last go to definition request handled (see `focus`). */
let handled = 0;
</script>

<script lang="ts">
// Properties of the selected layer, or of the design itself when nothing
// is selected. Every field accepts a literal or an expression; fields a
// layer inherits through `extends` are marked and editing them adds an
// override to this layer.
import FoldAll from "../ui/FoldAll.svelte";
import { Folds } from "../ui/folds.svelte";
import { flushSync, setContext, tick } from "svelte";
import {
	type AlignMode,
	ancestorsOf,
	anchors,
	childrenOf,
	effectiveLayer,
	findLayer as findIn,
	functionUses,
	getPath,
	identRe,
	isObj,
	type Json,
	layerPointer,
	layersOf,
	newParam,
	type Obj,
	pointEntries,
	renameFunction,
	setPath,
	textAnchors,
} from "../design";
import type {
	BarcodeInfo,
	BarcodeRequest,
	ComponentSummary,
	Diagnostic,
} from "../engine";
import {
	fontEntry,
	fontEntryNote,
	fontEntryPath,
	layersUsing,
	removeFont,
	renameFont,
} from "../fonts/project";
import { loadPref, savePref } from "../ui/drag";
import { componentAround, componentLabel } from "../components";
import Icon from "../ui/Icon.svelte";
import ImagePicker from "../ui/ImagePicker.svelte";
import Select from "../ui/Select.svelte";
import { chooseAction, confirmAction } from "../ui/overlay.svelte";
import type { CompletionContext } from "./complete";
import { BARCODE_FORMATS, ignores, minWidth, quietZone } from "../barcode";
import BarcodePicker from "./BarcodePicker.svelte";
import ComponentArgs from "./ComponentArgs.svelte";
import {
	constShape,
	constSummary,
	constSymbol,
	NEW_CONST_KINDS,
	newConst as makeConst,
	parseConstJson,
} from "./consts";
import Field from "./Field.svelte";
import GradientEditor from "./GradientEditor.svelte";
import GridColumns from "./GridColumns.svelte";
import Scope from "./Scope.svelte";
import { type Size, sourceRect } from "./picture";

let {
	doc,
	ids,
	imageFiles,
	upload,
	fontFiles,
	fontFaces = {},
	fontLicenses = {},
	fontText = "",
	onfonts = () => {},
	onopenfile = () => {},
	componentUsers = () => [],
	ondetach = () => {},
	oncreatecomponent = () => {},
	componentInfo = () => undefined,
	onopencomponent = () => {},
	component = false,
	host = "",
	diagnostics,
	designFile,
	editLayer,
	editDoc,
	rename,
	onalign,
	ondistribute,
	onduplicate,
	ondelete,
	ongroup,
	onungroup,
	onproblems,
	onback,
	listKeys = {},
	cardValues = {},
	barcodeInfo = async () => ({ ok: false, code: 0, message: "", hint: null }) as BarcodeInfo,
	pictureSize = () => null,
	focus = null,
}: {
	doc: Obj;
	ids: string[];
	imageFiles: string[];
	/** Adds an image from the user's computer; returns its project path. */
	upload: () => Promise<string | null>;
	fontFiles: string[];
	/** CSS font-family of each project font file, for previews (null: could not load). */
	fontFaces?: Record<string, string | null>;
	/** License tag of each project font file ("OFL", "Apache"...), "" when it has no license file. */
	fontLicenses?: Record<string, string>;
	/** The selected text layer's text as the current card shows it, for font previews. */
	fontText?: string;
	/** Opens the Fonts window (on a font file, or to upload one). */
	onfonts?: (target?: { path?: string; upload?: boolean }) => void;
	/** Opens a project file in the Advanced view (a group's component file). */
	onopenfile?: (path: string) => void;
	/** Other designs and components that include a component file. */
	componentUsers?: (path: string) => string[];
	/** Turns an including group into a plain group with its own copy of the layers. */
	ondetach?: (id: string) => void;
	/** Moves a group's layers into a new component file. */
	oncreatecomponent?: (id: string) => void;
	/** What the core knows about a component file: its params (undefined before the first check). */
	componentInfo?: (path: string) => ComponentSummary | undefined;
	/** Opens a component on its own. */
	onopencomponent?: (path: string) => void;
	/** The file is a component edited on its own: no canvas and no constants. */
	component?: boolean;
	/** The design the component is shown in, if any. */
	host?: string;
	diagnostics: Diagnostic[];
	designFile: string;
	editLayer: (fn: (own: Obj) => void, key?: string) => void;
	editDoc: (fn: (doc: Obj) => void, key?: string) => void;
	rename: (from: string, to: string) => string;
	/** Key values of each list param, from the cards, for `list.Key` suggestions. */
	listKeys?: Record<string, string[]>;
	/** The current card's values, shown when hovering a param. */
	cardValues?: Record<string, unknown>;
	/** What a barcode makes of a text (the engine's barcode call). */
	barcodeInfo?: (req: BarcodeRequest) => Promise<BarcodeInfo>;
	/** The size in its own pixels of the picture at a project path; null when it is not known. */
	pictureSize?: (path: string) => Size | null;
	/** Scrolls to and highlights a part of the inspector (go to definition). */
	focus?: { key: string; n: number } | null;
	onalign: (mode: AlignMode) => void;
	ondistribute: (axis: "x" | "y") => void;
	onduplicate: () => void;
	ondelete: () => void;
	ongroup: () => void;
	onungroup: () => void;
	/** Shows the problems of a layer (or of the design, for null) in the problems panel. */
	onproblems: (id: string | null) => void;
	/** Clears the selection so the design settings show again. */
	onback: () => void;
} = $props();

const id = $derived(ids.length === 1 ? ids[0] : null);

const own = $derived(
	id ? (layersOf(doc).find((l) => l.id === id) ?? null) : null,
);
const eff = $derived(id ? (effectiveLayer(doc, id) ?? null) : null);
const ptr = $derived(id ? layerPointer(doc, id) : null);
/** The component the selected layer is part of (its including group). */
const around = $derived(id ? componentAround(doc, id) : null);
const usedBy = (path: string) => {
	const n = componentUsers(path).length;
	return n
		? `${n} other ${n === 1 ? "file uses" : "files use"} it`
		: "no other design uses it yet";
};
const type = $derived(String(eff?.type ?? ""));

// Barcodes: the format as a literal (a qr layer is a qr barcode), the text as
// the current card shows it where that can be told, and what the encoder says.
const barcodeFormat = $derived(
	type === "qr"
		? "qr"
		: typeof eff?.format === "string" &&
				BARCODE_FORMATS.some((f) => f.id === eff?.format)
			? (eff.format as string)
			: "",
);
const barcodeText = $derived.by(() => {
	const t = eff?.text;
	if (typeof t !== "string") return null;
	let unknown = false;
	const out = t.replace(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, (_m, name) => {
		const v = cardValues[name];
		if (typeof v === "string" || typeof v === "number") return String(v);
		unknown = true;
		return "";
	});
	return unknown || out.includes("{") ? null : out;
});
let barcodeNote = $state<{ ok: boolean; line: string; hint?: string }>({ ok: true, line: "" });
$effect(() => {
	const f = barcodeFormat;
	const text = barcodeText;
	if (type !== "barcode" && type !== "qr") return;
	if (!f) {
		barcodeNote = { ok: true, line: "The format comes from a formula." };
		return;
	}
	if (text === null) {
		barcodeNote = { ok: true, line: "The text uses formulas; see the preview for the result." };
		return;
	}
	const req: BarcodeRequest = {
		format: f,
		text,
		check: typeof eff?.check === "string" ? eff.check : undefined,
		level: typeof eff?.level === "string" ? eff.level : undefined,
		mode: typeof eff?.mode === "string" ? eff.mode : type === "qr" ? "byte" : undefined,
		ecc: typeof eff?.ecc === "number" ? eff.ecc : undefined,
	};
	let stale = false;
	const timer = setTimeout(() => {
		barcodeInfo(req)
			.then((r) => {
				if (stale) return;
				if (!r.ok) {
					barcodeNote = { ok: false, line: r.message, hint: r.hint ?? undefined };
					return;
				}
				const name = BARCODE_FORMATS.find((x) => x.id === f)?.name ?? f;
				const parts = [name];
				parts.push(r.h > 1 ? `${r.w} × ${r.h} modules` : `${r.w} modules wide`);
				if (r.check_digit) parts.push(`check digit ${r.check_digit} added`);
				else if (r.normalized !== text && /^\d+$/.test(r.normalized)) parts.push(`encodes ${r.normalized}`);
				if (r.note) parts.push(r.note);
				const margin = typeof eff?.margin === "number" ? eff.margin : quietZone(f);
				const canvas = isObj(doc.canvas) ? doc.canvas : {};
				const dpi = typeof canvas.dpi === "number" ? canvas.dpi : null;
				const mw = minWidth(f, r.w, margin, dpi);
				barcodeNote = {
					ok: true,
					line: parts.join(" · "),
					hint: `Box at least ${mw.px} px wide (${mw.why}).`,
				};
			})
			.catch(() => {});
	}, 150);
	return () => {
		stale = true;
		clearTimeout(timer);
	};
});

/** Picking a format: a qr layer becomes a barcode layer when the format is not qr. */
function pickFormat(f: string) {
	editLayer((own) => {
		if (own.type === "qr" && f === "qr") return;
		own.type = "barcode";
		own.format = f;
		// A barcode of format qr cuts its text into segments by itself; keep the
		// byte mode a qr layer had, so converting does not change the code.
	}, "format");
}
const params = $derived(
	isObj(doc.params)
		? (Object.entries(doc.params).filter(([, v]) => isObj(v)) as [
				string,
				Obj,
			][])
		: [],
);
const fonts = $derived(isObj(doc.fonts) ? Object.keys(doc.fonts) : []);

function paramsOfType(...types: string[]) {
	return params
		.filter(([, p]) => types.includes(String(p.type)))
		.map(([n]) => n);
}
const numberParams = $derived(paramsOfType("number", "integer"));
const colorParams = $derived(paramsOfType("color"));
const boolParams = $derived(paramsOfType("bool"));
const textParams = $derived(
	paramsOfType("text", "enum", "number", "integer", "color", "bool", "image"),
);
const imageParams = $derived(paramsOfType("image"));
const listParams = $derived(paramsOfType("list"));

/** Item field name → type name (enum fields are objects in the file). */
function itemTypes(item: Json | undefined): Record<string, string> {
	if (!isObj(item)) return {};
	return Object.fromEntries(
		Object.entries(item).map(([k, v]) => [
			k,
			isObj(v) ? String(v.type ?? "text") : String(v),
		]),
	);
}

const consts = $derived(
	isObj(doc.consts) ? Object.entries(doc.consts as Obj) : [],
);
const functions = $derived(
	isObj(doc.functions)
		? (Object.entries(doc.functions as Obj).filter(([, v]) => isObj(v)) as [
				string,
				Obj,
			][])
		: [],
);

function argsText(args: Json | undefined): string {
	if (Array.isArray(args)) return args.map(String).join(", ");
	if (isObj(args))
		return Object.entries(args)
			.map(([k, t]) => `${k}: ${t}`)
			.join(", ");
	return "";
}

function parseArgs(text: string): Obj {
	const out: Obj = {};
	for (const part of text.split(",")) {
		const [n, t] = part.split(":").map((x) => x.trim());
		if (n) out[n] = t || "number";
	}
	return out;
}

// Suggestions for expression fields (see ExprInput).
const completion = $derived.by((): CompletionContext => {
	const locals: CompletionContext["locals"] = [];
	// Loop names of the repeated groups around the layer, then its own.
	const owners = id
		? [
				...ancestorsOf(doc, id)
					.reverse()
					.map((a) => effectiveLayer(doc, a)),
				eff,
			]
		: [];
	for (const o of owners) {
		const rep = isObj(o?.repeat) ? (o!.repeat as Obj) : null;
		if (!rep) continue;
		const whose = o === eff ? "repeat" : `group ${o?.id}`;
		const source = { kind: "repeat" as const, layer: String(o?.id) };
		locals.push({
			name: String(rep.index ?? "i"),
			detail: `${whose} index`,
			source,
		});
		// A grid adds the cell of the iteration (docs: repeat.md#grids).
		if (rep.columns !== undefined) {
			locals.push({ name: "col", detail: `${whose} column`, source });
			locals.push({ name: "row", detail: `${whose} row`, source });
			if (isObj(rep.cell))
				locals.push({
					name: "cell",
					detail: `${whose} cell`,
					fields: { x: "number", y: "number", w: "number", h: "number" },
					source,
				});
		}
		if (typeof rep.item === "string") {
			const each = String(rep.each ?? "");
			const p = params.find(([n]) => n === each.trim())?.[1];
			const k = p
				? null
				: constShape(consts.find(([n]) => n === each.trim())?.[1]);
			// The item of a typed list of plain values is that value.
			if (k?.kind === "list" && k.bare)
				locals.push({
					name: rep.item,
					detail: `item of ${each}`,
					type: k.of,
					source,
				});
			else
				locals.push({
					name: rep.item,
					detail: `item of ${each}`,
					fields: k?.kind === "list" ? k.fields : itemTypes(p?.item),
					source,
				});
		}
	}
	return {
		consts: consts.map(([name, v]) => constSymbol(name, v)),
		functions: functions.map(([name, f]) => ({
			name,
			args: argsText(f.args),
			expr: typeof f.expr === "string" ? f.expr : String(f.expr ?? ""),
			note: typeof f.note === "string" ? f.note : undefined,
		})),
		params: params.map(([name, p]) => ({
			name,
			type: String(p.type),
			item: isObj(p.item) ? itemTypes(p.item) : undefined,
			keys: listKeys[name],
			label: typeof p.label === "string" ? p.label : undefined,
			note: typeof p.note === "string" ? p.note : undefined,
			value: cardValues[name],
		})),
		layers: layersOf(doc)
			.filter((l) => l.id !== id && !l.repeat)
			.map((l) => ({ id: String(l.id), type: String(l.type) })),
		locals,
	};
});
setContext("yoshida-complete", () => completion);

/** A function's arguments as `name -> type` (an array of names is all numbers). */
function argTypes(args: Json | undefined): [string, string][] {
	if (Array.isArray(args)) return args.map((n) => [String(n), "number"]);
	if (isObj(args)) return Object.entries(args).map(([n, t]) => [n, String(t)]);
	return [];
}

// A function body sees its arguments, params, constants and the functions
// before it; not layers or repeat names
// (docs: site/content/docs/expressions-constants-and-functions.md).
function functionScope(name: string, fn: Obj): CompletionContext {
	const at = functions.findIndex(([n]) => n === name);
	return {
		...completion,
		functions: completion.functions?.slice(0, Math.max(0, at)),
		layers: [],
		locals: argTypes(fn.args).map(([n, t]) => ({
			name: n,
			detail: `argument of ${name}`,
			type: t,
			source: { kind: "function" as const, name },
		})),
	};
}

// Go to definition: scroll to the marked part (`data-goto`) and flash it.
let root: HTMLDivElement | undefined = $state();
$effect(() => {
	const f = focus;
	// Once per request: not again when the inspector is shown later.
	if (!f || !root || f.n === handled) return;
	handled = f.n;
	tick().then(() => {
		const el = root?.querySelector<HTMLElement>(
			`[data-goto="${CSS.escape(f.key)}"]`,
		);
		if (!el) return;
		const fold = el
			.closest("section")
			?.querySelector<HTMLElement>("[data-fold]")?.dataset.fold;
		if (fold) folds.open(fold);
		flushSync();
		el.scrollIntoView({ block: "center" });
		el.classList.remove("goto-flash");
		void el.offsetWidth;
		el.classList.add("goto-flash");
	});
});

// Problems are listed once, in the problems panel; fields only show a
// short note for their own errors.
// A layer inside a component has its problems in the component file, at
// its place in that file.
const diagFile = $derived(
	around && typeof around.include === "string" ? around.include : designFile,
);
const diagPtr = $derived(
	around && id ? layerPointer(around, id) : ptr,
);
const myDiags = $derived(
	diagnostics.filter(
		(d) =>
			d.file === diagFile &&
			(diagPtr
				? (d.path === diagPtr || d.path.startsWith(`${diagPtr}/`)) &&
					!d.path.startsWith(`${diagPtr}/layers/`)
				: !d.path.startsWith("/layers/")),
	),
);
const errorCount = $derived(
	myDiags.filter((d) => d.severity === "error").length,
);
const warnCount = $derived(
	myDiags.filter((d) => d.severity === "warning").length,
);

/** JSON pointer of a field in the design file, escaped as in the core's diagnostics. */
function pathOf(path: string[]): string {
	const segs = path.map((s) => s.replace(/~/g, "~0").replace(/\//g, "~1"));
	return ptr ? `${ptr}/${segs.join("/")}` : `/${segs.join("/")}`;
}

/** JSON pointer of a field in the file the layer is written in (problems are reported there). */
function diagPathOf(path: string[]): string {
	const segs = path.map((s) => s.replace(/~/g, "~0").replace(/\//g, "~1"));
	return diagPtr ? `${diagPtr}/${segs.join("/")}` : `/${segs.join("/")}`;
}

function errorAt(path: string[]) {
	const p = diagPathOf(path);
	const d = myDiags.find(
		(x) =>
			x.severity === "error" && (x.path === p || x.path.startsWith(`${p}/`)),
	);
	return d ? d.message.replace(/^layer '[^']*': /, "") : "";
}

/** The first error of a group's arg: at args/<name>, or a missing required arg (1118) that names it. */
function argError(name: string): string {
	const p = diagPathOf(["args", name]);
	const d = myDiags.find(
		(x) =>
			x.severity === "error" &&
			(x.path === p ||
				x.path.startsWith(`${p}/`) ||
				(x.code === 1118 && x.message.includes(`'${name}'`))),
	);
	return d ? d.message.replace(/^layer '[^']*': /, "") : "";
}

const ownVal = (path: string[]) => getPath(own ?? undefined, path);
const effVal = (path: string[]) => getPath(eff ?? undefined, path);

function set(path: string[], v: Json | undefined) {
	editLayer((l) => setPath(l, path, v), path.join("."));
}

function setDoc(path: string[], v: Json | undefined) {
	editDoc((d) => setPath(d, path, v), `doc.${path.join(".")}`);
}

let idError = $state("");
function renameTo(next: string) {
	if (!id || next === id) return;
	idError = rename(id, next);
}
$effect(() => {
	void id;
	idError = "";
});

const isGroupLayer = $derived(type === "group");
const childCount = $derived(own && isGroupLayer ? childrenOf(own).length : 0);
const sameTypeIds = $derived(
	layersOf(doc)
		.filter((l) => l.type === type && l.id !== id)
		.map((l) => String(l.id)),
);
/** Layers whose shape `clip_to` can use (docs: layers.md#clip-to). */
const clipIds = $derived(
	layersOf(doc)
		.filter(
			(l) =>
				(l.type === "rect" ||
					l.type === "ellipse" ||
					l.type === "polygon" ||
					l.type === "path") &&
				l.id !== id,
		)
		.map((l) => String(l.id)),
);

// ------------------------------------------------------------ effects

const effectTypes = [
	"fade",
	"crop",
	"sharpen",
	"detail",
	"edge_enhance",
	"find_edges",
	"blur",
	"shadow",
];
const effectHelp: Record<string, string> = {
	fade: "soft edge on one side",
	crop: "cut one side off",
	sharpen: "crisper details",
	detail: "boost fine detail",
	edge_enhance: "stronger edges",
	find_edges: "outline only",
	blur: "soften the layer",
	shadow: "soft shadow under the layer",
};
const effects = $derived(
	Array.isArray(eff?.effects) ? (eff!.effects as Obj[]) : [],
);

function editEffects(fn: (list: Obj[]) => void, key?: string) {
	editLayer((l) => {
		const list = structuredClone(effects);
		fn(list);
		if (list.length) l.effects = list;
		else delete l.effects;
	}, key);
}

function newEffect(t: string): Obj {
	return t === "fade" || t === "crop"
		? { type: t, side: "bottom", length: 100 }
		: t === "blur"
			? { type: t, radius: 6 }
			: t === "shadow"
				? { type: t, x: 0, y: 4, blur: 6, color: "#00000080" }
				: { type: t };
}

// ------------------------------------------------------------ repeat

/** `grid`: columns x rows cells, without count or each (docs: repeat.md#grids). */
const repeatMode = $derived(
	isObj(eff?.repeat)
		? (eff!.repeat as Obj).each !== undefined
			? "each"
			: (eff!.repeat as Obj).count === undefined &&
				  (eff!.repeat as Obj).columns !== undefined
				? "grid"
				: "count"
		: "none",
);
const repeatGrid = $derived(
	isObj(eff?.repeat) && (eff!.repeat as Obj).columns !== undefined,
);
const repeatCell = $derived(
	isObj(eff?.repeat) && isObj((eff!.repeat as Obj).cell),
);
const gridOrigins = ["top-left", "top-right", "bottom-left", "bottom-right"];

/** The grid fields and the index name of a repeat, kept when the mode changes. */
function gridPart(r: Json | undefined): Obj {
	const out: Obj = {};
	if (!isObj(r)) return out;
	for (const k of ["columns", "rows", "cell", "origin", "index"])
		if (r[k] !== undefined) out[k] = r[k];
	return out;
}

/** The item name of an each repeat, kept when the mode changes back to each. */
const itemOf = (r: Json | undefined) =>
	isObj(r) && typeof r.item === "string" ? r.item : "item";

function setRepeat(mode: string) {
	editLayer((l) => {
		const grid = gridPart(l.repeat);
		if (mode === "none") delete l.repeat;
		else if (mode === "count")
			l.repeat = { count: numberParams[0] ?? 3, index: "i", ...grid };
		else if (mode === "grid")
			l.repeat = { columns: 3, rows: 2, index: "i", ...grid };
		else
			l.repeat = {
				each: listParams[0] ?? "items",
				item: itemOf(l.repeat),
				index: "i",
				...grid,
			};
	});
}

/** Turns the grid of a count or each repeat on (3 columns) or off. */
function setGrid(on: boolean) {
	editLayer((l) => {
		if (!isObj(l.repeat)) return;
		const r = l.repeat as Obj;
		if (on) r.columns = 3;
		else for (const k of ["columns", "rows", "cell", "origin"]) delete r[k];
	});
}

/** Turns the cell size on (a square of 100) or off. */
function setCell(on: boolean) {
	editLayer((l) => {
		if (!isObj(l.repeat)) return;
		const r = l.repeat as Obj;
		if (on) r.cell = { w: 100, h: 100 };
		else delete r.cell;
	});
}

/** `each` needs a list: without one, add an `items` list param in the same step. */
function setRepeatMode(mode: string) {
	if (mode !== "each" || listParams.length || !id) return setRepeat(mode);
	const target = id;
	editDoc((d) => {
		if (!isObj(d.params)) d.params = {};
		const ps = d.params as Obj;
		let name = "items";
		for (let n = 2; ps[name] !== undefined; n++) name = `items${n}`;
		ps[name] = newParam("list", imageFiles);
		const l = findIn(d, target);
		if (l)
			l.repeat = {
				each: name,
				item: itemOf(l.repeat),
				index: "i",
				...gridPart(l.repeat),
			};
	});
}

// ------------------------------------------------------------ layout

/** `layout.direction` of a group, "none" without a layout (docs: layer-group.md#layout-rows-and-columns). */
const layoutDirection = $derived(
	isObj(eff?.layout)
		? (() => {
				const d = (eff!.layout as Obj).direction;
				return d === "column" || d === "grid" ? d : "row";
			})()
		: "none",
);
const layoutEnds = ["start", "center", "end"];

/**
 * Sets the direction. A grid starts with 2 columns; leaving the grid drops
 * columns, w and row_gap (they belong to a grid only, error 1101 otherwise).
 */
function setLayout(dir: string) {
	editLayer((l) => {
		if (dir === "none") {
			delete l.layout;
			return;
		}
		const lay: Obj = isObj(l.layout) ? { ...(l.layout as Obj) } : {};
		lay.direction = dir;
		if (dir === "grid") {
			if (lay.columns === undefined) lay.columns = 2;
		} else for (const k of ["columns", "w", "row_gap"]) delete lay[k];
		l.layout = lay;
	}, "layout.direction");
}

// ------------------------------------------------------------ polygon points

/** Entries of `points`: [x, y] pairs and runs (objects with count or each). */
const points = $derived(pointEntries(eff?.points));
const fixedOnly = $derived(points.every((p) => Array.isArray(p)));

function editPoints(fn: (pts: Json[]) => void, key?: string) {
	editLayer((l) => {
		const pts = structuredClone(points);
		fn(pts);
		l.points = pts;
	}, key);
}

/** Sets one coordinate of the fixed point at `i`. */
function setCoord(i: number, axis: 0 | 1, raw: string) {
	editPoints((pts) => ((pts[i] as Json[])[axis] = parseCoord(raw)));
}

/** Sets a field of the run at `i`; empty text removes an optional name. */
function setRun(i: number, key: string, raw: string) {
	editPoints((pts) => {
		const r = pts[i] as Obj;
		const v = raw.trim();
		if (key === 'x' || key === 'y' || key === 'count') r[key] = parseCoord(raw);
		else if (v === '' && key !== 'each') delete r[key];
		else r[key] = v;
	});
}

/** Switches a run between making points from a count and from a list. */
function setRunMode(i: number, mode: string) {
	editPoints((pts) => {
		const r = pts[i] as Obj;
		if (mode === 'each') {
			delete r.count;
			r.each = listParams[0] ?? 'items';
			r.item = 'item';
		} else {
			delete r.each;
			delete r.item;
			r.count = 3;
		}
	});
}

function addPoint() {
	editPoints((pts) => {
		const fixed = pts.filter((p) => Array.isArray(p)) as Json[][];
		const a = fixed[fixed.length - 1] ?? [0, 0];
		const b = fixed[0] ?? [0, 0];
		const n = (v: Json) => (typeof v === 'number' ? v : 0);
		pts.push([Math.round((n(a[0]) + n(b[0])) / 2), Math.round((n(a[1]) + n(b[1])) / 2)]);
	});
}

const isShape = $derived(type === "polygon" && isObj(eff?.shape));
const shapeTypes = [
	"star",
	"polygon",
	"triangle",
	"diamond",
	"arrow",
	"cross",
	"chevron",
];

/** Switches a polygon between its own points and a preset shape in a box. */
function setShapeMode(mode: string) {
	editLayer((l) => {
		if (mode === "shape") {
			const b = shapeBox();
			delete l.points;
			delete l.closed;
			l.shape = { type: "star" };
			l.box = b;
		} else {
			const box = isObj(l.box) ? (l.box as Obj) : {};
			const n = (v: Json | undefined, d: number) =>
				typeof v === "number" ? v : d;
			const x = n(box.x, 0);
			const y = n(box.y, 0);
			const w = n(box.w, 100);
			const h = n(box.h, 100);
			delete l.shape;
			delete l.box;
			l.points = [
				[x + w / 2, y],
				[x + w, y + h],
				[x, y + h],
			];
		}
	});
}

/** A box around a polygon's literal points (or a default). */
function shapeBox(): Obj {
	const xs: number[] = [];
	const ys: number[] = [];
	for (const p of points) {
		if (!Array.isArray(p)) continue;
		if (typeof p[0] === "number") xs.push(p[0]);
		if (typeof p[1] === "number") ys.push(p[1]);
	}
	if (!xs.length || !ys.length) return { x: 0, y: 0, w: 100, h: 100 };
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return {
		x,
		y,
		w: Math.max(1, Math.max(...xs) - x),
		h: Math.max(1, Math.max(...ys) - y),
	};
}

// ------------------------------------------------------------ path

/** Places a path in a box (centred on the canvas) or in canvas coordinates. */
function setPathBox(mode: string) {
	editLayer((l) => {
		if (mode === "box") {
			const cw = getPath(doc, ["canvas", "width"]);
			const ch = getPath(doc, ["canvas", "height"]);
			const w = typeof cw === "number" ? cw : 600;
			const h = typeof ch === "number" ? ch : 600;
			const side = Math.round(Math.min(w, h) * 0.3);
			l.anchor = "center";
			l.box = { x: Math.round(w / 2), y: Math.round(h / 2), w: side, h: side };
		} else {
			// fit and view_box need a box (error 1101 without one).
			for (const k of ["box", "anchor", "fit", "view_box"]) delete l[k];
		}
	});
}

const viewBox = $derived(
	Array.isArray(eff?.view_box) ? (eff!.view_box as Json[]) : null,
);

/**
 * The picture an image layer draws now: its `src` as written, or the card's
 * value of a param when `src` is only that (`{art}`).
 */
function pictureOf(): string {
	const src = typeof eff?.src === "string" ? eff.src.trim() : "";
	const m = /^\{\s*([A-Za-z_][\w]*)\s*\}$/.exec(src);
	if (m) {
		const v = cardValues[m[1]];
		return typeof v === "string" ? v : "";
	}
	return src.includes("{") ? "" : src;
}

/**
 * Sets one side of an image's `source` rectangle; the core needs all four,
 * so missing ones are filled. `source` is in the picture's own pixels: a
 * new one is the whole picture (0, 0 and its size), 64 by 64 when the size
 * of the picture is not known.
 */
function setSource(part: "x" | "y" | "w" | "h", v: Json | undefined) {
	editLayer((l) => {
		const own = isObj(l.source) ? (l.source as Record<string, Json>) : null;
		const base: Record<string, Json> = structuredClone(own ?? (isObj(eff?.source) ? (eff!.source as Record<string, Json>) : {}));
		delete base[part];
		const path = pictureOf();
		const rect = sourceRect(base, path ? pictureSize(path) : null, null);
		if (v !== undefined) rect[part] = v as number | string;
		l.source = rect;
	}, `source.${part}`);
}

/** Sets one number of view_box; a new frame starts as [0, 0, 24, 24]. */
function setViewBox(i: number, raw: string) {
	editLayer((l) => {
		const vb = structuredClone(
			Array.isArray(l.view_box) ? (l.view_box as Json[]) : (viewBox ?? [0, 0, 24, 24]),
		);
		vb[i] = parseCoord(raw);
		l.view_box = vb;
	}, `view_box.${i}`);
}

// ------------------------------------------------------------ dashes and coordinates

/** `[12, 6]` ⇄ "12, 6". */
function dashText(v: Json | undefined): string {
	return Array.isArray(v) ? v.map(String).join(", ") : "";
}

function parseDash(text: string): Json | undefined {
	const parts = text
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean)
		.map((x) => (/^-?\d+(\.\d+)?$/.test(x) ? Number(x) : x));
	return parts.length ? parts : undefined;
}

function parseCoord(raw: string): Json {
	const s = raw.trim();
	return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s;
}

// ------------------------------------------------------------ fonts

const fontEntries = $derived(
	isObj(doc.fonts) ? Object.entries(doc.fonts as Obj) : [],
);
const fontPathOf = (name: string) =>
	isObj(doc.fonts) ? fontEntryPath((doc.fonts as Obj)[name]) : "";
const faceOf = (name: string) => fontFaces[fontPathOf(name)] ?? null;
// Text for font previews: the selected text layer's text, shortened.
const fontSampleText = $derived(
	fontText && type === "text" ? fontText.slice(0, 18) : "Aa Bb Cc",
);
const sampleOf = (name: string) => {
	const family = faceOf(name);
	return family ? { family, text: fontSampleText } : undefined;
};
// Font notes are optional; their fields show only when turned on here.
const prefs = loadPref("yoshida.inspector", { fontNotes: false });
let fontNotes = $state(prefs.fontNotes);
function toggleFontNotes() {
	fontNotes = !fontNotes;
	savePref("yoshida.inspector", { ...prefs, fontNotes });
}
function setFont(name: string, path: string, note: string) {
	setDoc(["fonts", name], fontEntry(path, note));
}

// ------------------------------------------------------------ renaming fonts and functions

const reservedNames = new Set(["canvas", "render", "card", "true", "false", "and", "or", "not", "in"]);
let renaming = $state<{ kind: "font" | "function"; name: string; value: string; error: string } | null>(null);
function startRename(kind: "font" | "function", name: string) {
	renaming = { kind, name, value: name, error: "" };
}
function renameError(kind: "font" | "function", from: string, to: string): string {
	if (!identRe.test(to)) return "Letters, digits and _ only, not starting with a digit";
	if (kind === "font") {
		if (to === "default") return "'default' is the built-in font";
		if (fontEntries.some(([n]) => n === to)) return `There is already a font '${to}'`;
		return "";
	}
	if (reservedNames.has(to)) return `'${to}' is a reserved word`;
	if (functions.some(([n]) => n === to)) return `There is already a function '${to}'`;
	if (consts.some(([n]) => n === to)) return `There is already a constant '${to}'`;
	if (params.some(([n]) => n === to)) return `There is already a param '${to}'`;
	return "";
}
async function confirmRename() {
	if (!renaming) return;
	const { kind, name: from } = renaming;
	const to = renaming.value.trim();
	if (to === from) {
		renaming = null;
		return;
	}
	const error = renameError(kind, from, to);
	if (error) {
		renaming.error = error;
		return;
	}
	const uses = kind === "font" ? layersUsing(doc, from).map((id) => `layer ${id}`) : functionUses(doc, from);
	let update = true;
	if (uses.length) {
		const n = uses.length;
		const more = n > 5 ? `, and ${n - 5} more` : "";
		const what = kind === "font" ? "font" : "function";
		const choice = await chooseAction({
			title: `Rename ${what} '${from}' to '${to}'?`,
			message: `Used by ${uses.slice(0, 5).join(", ")}${more}. Update ${n === 1 ? "it" : "them"} to the new name? If not, ${kind === "font" ? `${n === 1 ? "it switches" : "they switch"} to the default font` : `${n === 1 ? "it shows" : "they show"} an "Unknown name" error until you fix ${n === 1 ? "it" : "them"}`}.`,
			confirm: "Update and rename",
			alt: "Rename only",
		});
		if (!choice) return;
		update = choice === "confirm";
	}
	renaming = null;
	if (kind === "font") editDoc((d) => renameFont(d, from, to, update));
	else editDoc((d) => renameFunction(d, from, to, update));
}
function renameKey(e: KeyboardEvent) {
	if (e.key === "Enter") {
		e.preventDefault();
		confirmRename();
	} else if (e.key === "Escape") {
		e.preventDefault();
		e.stopPropagation();
		renaming = null;
	}
}
function focusSelect(node: HTMLInputElement) {
	node.focus();
	node.select();
}
async function askRemoveFont(name: string) {
	const users = layersUsing(doc, name);
	const n = users.length;
	const more = n > 5 ? `, and ${n - 5} more` : "";
	const ok = await confirmAction({
		title: `Remove font '${name}'?`,
		message: n
			? `${n} ${n === 1 ? "layer uses" : "layers use"} it: ${users.slice(0, 5).join(", ")}${more}. ${n === 1 ? "It" : "They"} will use the default font. The font file stays in the project.`
			: "No layer uses it. The font file stays in the project.",
		confirm: "Remove",
		danger: true,
	});
	if (ok) editDoc((d) => removeFont(d, name));
}
const BROWSE = "\u0001browse";
const UPLOAD = "\u0001upload";
const fontOptions = $derived([
	{ value: "default", sample: sampleOf("default") },
	...fonts.filter((f) => f !== "default").map((f) => ({ value: f, sample: sampleOf(f), detail: fontEntryNote((doc.fonts as Obj)[f]) || undefined })),
	{ value: BROWSE, label: "Browse fonts…", divider: true, action: true },
	{ value: UPLOAD, label: "Upload font file…", action: true },
]);
/** Fonts for font_bold, font_italic and font_bold_italic: no browse or upload actions. */
const styleFontOptions = $derived(fontOptions.filter((o) => !("action" in o)));
function pickFont(v: unknown) {
	if (v === BROWSE) onfonts();
	else if (v === UPLOAD) onfonts({ upload: true });
	else set(["font"], v as string | undefined);
}
let newConst = $state("");
let newConstKind = $state("expr");
/** The constant whose JSON is open for editing, its text and the parse error. */
let constJson = $state<{ name: string; text: string; error: string } | null>(null);
function commitConstJson() {
	if (!constJson) return;
	const r = parseConstJson(constJson.text);
	if ("error" in r) {
		constJson.error = r.error;
		return;
	}
	const { name } = constJson;
	// No undo key: each commit is its own undo step.
	editDoc((d) => setPath(d, ["consts", name], r.value));
	constJson = null;
}
let newFunction = $state("");

/** The sections that fold; which are folded is kept for every layer. */
const SECTIONS = [
	"layer",
	"effects",
	"repeat",
	"layout",
	"group",
	"args",
	"origin",
	"position",
	"appearance",
	"component",
	"design",
	"constants",
	"functions",
	"fonts",
];
const folds = new Folds("inspector");
</script>

{#snippet nameHead(kind: 'font' | 'function', name: string, suffix: string)}
  {#if renaming && renaming.kind === kind && renaming.name === name}
    <div class="rename">
      <div class="row">
      <input class="mono" use:focusSelect bind:value={renaming.value} aria-label="New name for {name}" aria-invalid={!!renaming.error} oninput={() => renaming && (renaming.error = '')} onkeydown={renameKey} />
      <button class="mini" title="Rename (Enter)" aria-label="Confirm rename" onclick={confirmRename}><Icon name="check" /></button>
      <button class="mini" title="Cancel (Esc)" aria-label="Cancel rename" onclick={() => (renaming = null)}><Icon name="close" /></button>
      </div>
      {#if renaming.error}<div class="rename-err">{renaming.error}</div>{/if}
    </div>
  {:else}
    <strong class="mono">{name}{#if suffix}<span class="suffix">{suffix}</span>{/if}</strong>
    <button class="mini ghost-icon" title="Rename {kind} {name}" aria-label="Rename {name}" onclick={() => startRename(kind, name)}><Icon name="pencil" /></button>
  {/if}
{/snippet}

{#snippet head(key: string, title: string, all = false)}
  {@const shut = folds.shut(key)}
  <h3 class="hd" class:shut data-fold={key}><button type="button" class="hdb" aria-label={title} aria-expanded={!shut} onclick={() => folds.toggle(key)}><Icon name={shut ? 'chevron-right' : 'chevron-down'} /></button>{title}{#if all}<span class="hall"><FoldAll {folds} ids={SECTIONS} /></span>{/if}</h3>
{/snippet}

{#snippet effectsSection()}
  <section class:folded={folds.shut('effects')}>
    {@render head('effects', 'Effects')}
    {#each effects as fx, i}
      <div class="effect">
        <div class="effect-head">
          <strong>{fx.type}</strong>
          <span class="spacer"></span>
          <button class="mini" aria-label="Move effect up" title="Move up" disabled={i === 0} onclick={() => editEffects((l) => l.splice(i - 1, 0, ...l.splice(i, 1)))}><Icon name="up" /></button>
          <button class="mini" aria-label="Move effect down" title="Move down" disabled={i === effects.length - 1} onclick={() => editEffects((l) => l.splice(i + 1, 0, ...l.splice(i, 1)))}><Icon name="down" /></button>
          <button class="mini" aria-label="Remove effect" title="Remove" onclick={() => editEffects((l) => l.splice(i, 1))}><Icon name="close" /></button>
        </div>
        {#if fx.type === 'fade' || fx.type === 'crop'}
          <Field label="side" kind="enum" value={fx.side} options={['top', 'bottom', 'left', 'right']} onchange={(v) => editEffects((l) => (l[i].side = v ?? 'bottom'))} />
          <Field label="length" kind="number" value={fx.length} bindings={numberParams} error={errorAt(['effects', String(i)])} path={pathOf(['effects', String(i), 'length'])} onchange={(v) => editEffects((l) => (l[i].length = v ?? 0), `fx${i}.length`)} />
        {:else if fx.type === 'blur'}
          <Field label="radius" kind="number" value={fx.radius} bindings={numberParams} error={errorAt(['effects', String(i)])} path={pathOf(['effects', String(i), 'radius'])} onchange={(v) => editEffects((l) => (l[i].radius = v ?? 0), `fx${i}.radius`)} />
        {:else if fx.type === 'shadow'}
          <Field label="x" kind="number" optional value={fx.x} fallback={0} bindings={numberParams} error={errorAt(['effects', String(i)])} path={pathOf(['effects', String(i), 'x'])} onchange={(v) => editEffects((l) => (v === undefined ? delete l[i].x : (l[i].x = v)), `fx${i}.x`)} />
          <Field label="y" kind="number" optional value={fx.y} fallback={4} bindings={numberParams} error={errorAt(['effects', String(i)])} path={pathOf(['effects', String(i), 'y'])} onchange={(v) => editEffects((l) => (v === undefined ? delete l[i].y : (l[i].y = v)), `fx${i}.y`)} />
          <Field label="blur" kind="number" optional value={fx.blur} fallback={6} bindings={numberParams} error={errorAt(['effects', String(i)])} path={pathOf(['effects', String(i), 'blur'])} onchange={(v) => editEffects((l) => (v === undefined ? delete l[i].blur : (l[i].blur = v)), `fx${i}.blur`)} />
          <Field label="color" kind="color" optional value={fx.color} fallback={'#00000080'} bindings={colorParams} error={errorAt(['effects', String(i)])} path={pathOf(['effects', String(i), 'color'])} onchange={(v) => editEffects((l) => (v === undefined ? delete l[i].color : (l[i].color = v)), `fx${i}.color`)} />
        {:else}
          <Field label="strength" kind="number" optional value={fx.strength} fallback={1} bindings={numberParams} error={errorAt(['effects', String(i)])} path={pathOf(['effects', String(i), 'strength'])} onchange={(v) => editEffects((l) => (v === undefined ? delete l[i].strength : (l[i].strength = v)), `fx${i}.strength`)} />
        {/if}
      </div>
    {/each}
    <Select value="" placeholder="+ Add effect…" label="Add effect" options={effectTypes.map((t) => ({ value: t, label: t, detail: effectHelp[t] }))} onchange={(t) => editEffects((l) => l.push(newEffect(t)))} />
  </section>
{/snippet}

{#snippet repeatSection()}
    <section class:folded={folds.shut('repeat')} data-goto="repeat">
      {@render head('repeat', 'Repeat')}
      <div class="field-like">
        <span class="lbl">mode</span>
        <Select
          value={repeatMode}
          label="Repeat mode"
          options={[
            { value: 'none', label: 'none' },
            { value: 'count', label: 'count', detail: 'n times' },
            { value: 'each', label: 'each', detail: listParams.length ? 'once per list item' : 'adds a list param “items”' },
            { value: 'grid', label: 'grid', detail: 'once per cell of columns × rows' },
          ]}
          onchange={setRepeatMode} />
      </div>
      {#if repeatMode === 'count'}
        <Field label="count" kind="number" value={effVal(['repeat', 'count'])} bindings={numberParams} error={errorAt(['repeat', 'count'])} path={pathOf(['repeat', 'count'])} onchange={(v) => set(['repeat', 'count'], v)} />
      {:else if repeatMode === 'each'}
        <Field label="each" kind="expr" expect="list" value={effVal(['repeat', 'each'])} bindings={listParams} error={errorAt(['repeat', 'each'])} path={pathOf(['repeat', 'each'])} onchange={(v) => set(['repeat', 'each'], v)} />
        <Field label="item" kind="text" value={effVal(['repeat', 'item'])} placeholder="item" error={errorAt(['repeat', 'item'])} onchange={(v) => set(['repeat', 'item'], v)} />
      {/if}
      {#if repeatMode === 'count' || repeatMode === 'each'}
        <div class="field-like">
          <span class="lbl">grid</span>
          <input type="checkbox" aria-label="Fill a grid" title="Fill the iterations into a grid, row by row: adds the names col and row" checked={repeatGrid} onchange={(e) => setGrid(e.currentTarget.checked)} />
        </div>
      {/if}
      {#if repeatGrid}
        <Field label="columns" kind="number" value={effVal(['repeat', 'columns'])} title="Cells per row" bindings={numberParams} error={errorAt(['repeat', 'columns'])} path={pathOf(['repeat', 'columns'])} onchange={(v) => set(['repeat', 'columns'], v ?? 1)} />
        {#if repeatMode === 'grid'}
          <Field label="rows" kind="number" value={effVal(['repeat', 'rows'])} title="Rows: the layer is drawn once per cell, columns × rows times" bindings={numberParams} error={errorAt(['repeat', 'rows'])} path={pathOf(['repeat', 'rows'])} onchange={(v) => set(['repeat', 'rows'], v ?? 1)} />
        {:else}
          <Field label="rows" kind="number" optional value={ownVal(['repeat', 'rows'])} fallback={effVal(['repeat', 'rows'])} placeholder="no limit" title="The most rows there is room for; iterations past the last cell are left out" bindings={numberParams} error={errorAt(['repeat', 'rows'])} path={pathOf(['repeat', 'rows'])} onchange={(v) => set(['repeat', 'rows'], v)} />
        {/if}
        <Field label="origin" kind="enum" exprOk optional value={ownVal(['repeat', 'origin'])} fallback={String(effVal(['repeat', 'origin']) ?? 'top-left')} options={gridOrigins} title="The corner the first iteration sits in; or an expression that gives one" error={errorAt(['repeat', 'origin'])} path={pathOf(['repeat', 'origin'])} onchange={(v) => set(['repeat', 'origin'], v === 'top-left' ? undefined : v)} />
        <div class="field-like">
          <span class="lbl">cell</span>
          <input type="checkbox" aria-label="Cell size" title="Give the cells a size: adds the name cell, with cell.x, cell.y, cell.w and cell.h" checked={repeatCell} onchange={(e) => setCell(e.currentTarget.checked)} />
        </div>
        {#if repeatCell}
          <Field label="cell.w" kind="number" value={effVal(['repeat', 'cell', 'w'])} bindings={numberParams} error={errorAt(['repeat', 'cell', 'w'])} path={pathOf(['repeat', 'cell', 'w'])} onchange={(v) => set(['repeat', 'cell', 'w'], v ?? 0)} />
          <Field label="cell.h" kind="number" value={effVal(['repeat', 'cell', 'h'])} bindings={numberParams} error={errorAt(['repeat', 'cell', 'h'])} path={pathOf(['repeat', 'cell', 'h'])} onchange={(v) => set(['repeat', 'cell', 'h'], v ?? 0)} />
          <Field label="cell.gap" kind="number" optional value={ownVal(['repeat', 'cell', 'gap'])} fallback={effVal(['repeat', 'cell', 'gap']) ?? 0} title="Space between columns" bindings={numberParams} error={errorAt(['repeat', 'cell', 'gap'])} path={pathOf(['repeat', 'cell', 'gap'])} onchange={(v) => set(['repeat', 'cell', 'gap'], v)} />
          <Field label="cell.row_gap" kind="number" optional value={ownVal(['repeat', 'cell', 'row_gap'])} fallback={effVal(['repeat', 'cell', 'row_gap']) ?? effVal(['repeat', 'cell', 'gap']) ?? 0} title="Space between rows; the same as gap when empty" bindings={numberParams} error={errorAt(['repeat', 'cell', 'row_gap'])} path={pathOf(['repeat', 'cell', 'row_gap'])} onchange={(v) => set(['repeat', 'cell', 'row_gap'], v)} />
        {/if}
      {/if}
      {#if repeatMode !== 'none'}
        <Field label="index" kind="text" optional value={effVal(['repeat', 'index'])} fallback="i" error={errorAt(['repeat', 'index'])} onchange={(v) => set(['repeat', 'index'], v)} />
        <p class="hint">{isGroupLayer ? 'The layers inside are drawn once per iteration and can use the index (and item) names, for example translate.x: 100 + i * 60. Read one iteration from elsewhere with @layer[i].' : "Use the index (and item) names in this layer's fields, for example x: 100 + i * 60. Read one iteration from elsewhere with @layer[i]."}</p>
        {#if repeatGrid}
          <p class="hint">In a grid, col and row count the cells from 0{repeatCell ? ', and cell.x, cell.y, cell.w and cell.h give the place and size of the cell, measured from the grid\'s corner: for example x: 60 + cell.x' : ''}. Nothing moves by itself: use them in the fields.</p>
        {/if}
      {/if}
    </section>

{/snippet}

{#snippet layoutSection()}
  {@const dir = layoutDirection}
  <section class:folded={folds.shut('layout')} data-goto="layout">
    {@render head('layout', 'Layout')}
    <div class="field-like">
      <span class="lbl">direction</span>
      <Select
        value={dir}
        label="Layout direction"
        options={[
          { value: 'none', label: 'none', detail: 'children keep their positions' },
          { value: 'row', label: 'row', detail: 'left to right' },
          { value: 'column', label: 'column', detail: 'top to bottom' },
          { value: 'grid', label: 'grid', detail: 'in the cells of columns' },
        ]}
        onchange={setLayout} />
    </div>
    {#if dir === 'grid'}
      <GridColumns value={effVal(['layout', 'columns'])} {numberParams} error={errorAt(['layout', 'columns'])} path={pathOf(['layout', 'columns'])} onchange={(v, key) => editLayer((l) => setPath(l, ['layout', 'columns'], v), key)} />
      <Field label="w" kind="number" optional value={ownVal(['layout', 'w'])} fallback={effVal(['layout', 'w'])} placeholder="none: fr columns are auto" title="The width the fr columns share, after the other columns and the gaps" bindings={numberParams} error={errorAt(['layout', 'w'])} path={pathOf(['layout', 'w'])} onchange={(v) => set(['layout', 'w'], v)} />
      <Field label="gap" kind="number" optional value={ownVal(['layout', 'gap'])} fallback={effVal(['layout', 'gap']) ?? 0} title="Space between columns" bindings={numberParams} error={errorAt(['layout', 'gap'])} path={pathOf(['layout', 'gap'])} onchange={(v) => set(['layout', 'gap'], v)} />
      <Field label="row_gap" kind="number" optional value={ownVal(['layout', 'row_gap'])} fallback={effVal(['layout', 'row_gap']) ?? effVal(['layout', 'gap']) ?? 0} title="Space between rows; the same as gap when empty" bindings={numberParams} error={errorAt(['layout', 'row_gap'])} path={pathOf(['layout', 'row_gap'])} onchange={(v) => set(['layout', 'row_gap'], v)} />
    {:else if dir !== 'none'}
      <Field label="gap" kind="number" optional value={ownVal(['layout', 'gap'])} fallback={effVal(['layout', 'gap']) ?? 0} title="Space between children" bindings={numberParams} error={errorAt(['layout', 'gap'])} path={pathOf(['layout', 'gap'])} onchange={(v) => set(['layout', 'gap'], v)} />
    {/if}
    {#if dir !== 'none'}
      <Field label="x" kind="number" optional value={ownVal(['layout', 'x'])} fallback={effVal(['layout', 'x']) ?? 0} title={dir === 'grid' ? "The grid's left edge, in the group's coordinates" : "Where the line goes, in the group's coordinates (after translate)"} bindings={numberParams} error={errorAt(['layout', 'x'])} path={pathOf(['layout', 'x'])} onchange={(v) => set(['layout', 'x'], v)} />
      <Field label="y" kind="number" optional value={ownVal(['layout', 'y'])} fallback={effVal(['layout', 'y']) ?? 0} title={dir === 'grid' ? "The grid's top edge, in the group's coordinates" : "Where the line goes, in the group's coordinates (after translate)"} bindings={numberParams} error={errorAt(['layout', 'y'])} path={pathOf(['layout', 'y'])} onchange={(v) => set(['layout', 'y'], v)} />
      <Field label="align" kind="enum" exprOk optional value={ownVal(['layout', 'align'])} fallback={String(effVal(['layout', 'align']) ?? 'start')} options={layoutEnds} title={dir === 'grid' ? 'Where a child sits across its cell: start (left), center or end (right)' : dir === 'row' ? 'start: the first child at x; center: the row centred on x; end: the row ends at x' : 'start: the first child at y; center: the column centred on y; end: the column ends at y'} error={errorAt(['layout', 'align'])} path={pathOf(['layout', 'align'])} onchange={(v) => set(['layout', 'align'], v)} />
      <Field label="cross" kind="enum" exprOk optional value={ownVal(['layout', 'cross'])} fallback={String(effVal(['layout', 'cross']) ?? 'start')} options={layoutEnds} title={dir === 'grid' ? 'Where a child sits down its cell: start (top), center or end (bottom)' : dir === 'row' ? "Every child's top (start), middle (center) or bottom (end) at y" : "Every child's left (start), middle (center) or right (end) at x"} error={errorAt(['layout', 'cross'])} path={pathOf(['layout', 'cross'])} onchange={(v) => set(['layout', 'cross'], v)} />
      <p class="hint">{dir === 'grid' ? 'The children fill the cells row by row, in the order of the layer list. A column is a width, auto (its widest child) or a share of w (1fr).' : `The children are placed ${dir === 'row' ? 'left to right' : 'top to bottom'}, measured by their bounds, in the order of the layer list.`} Their own positions are replaced; hidden children take no room and every iteration of a repeated child is one item.</p>
    {/if}
  </section>
{/snippet}

{#snippet gradientRow(at: string[], instead: string, color: Json | undefined)}
  <GradientEditor
    label={at.join('.')}
    value={effVal(at)}
    inherited={ownVal(at) === undefined && effVal(at) !== undefined}
    {instead}
    {color}
    {numberParams}
    error={errorAt(at)}
    path={pathOf(at)}
    onchange={(v, key) => editLayer((l) => setPath(l, at, v), key)} />
{/snippet}

{#snippet problemChip()}
  {#if errorCount || warnCount}
    <button class="probs" class:has-err={errorCount > 0} onclick={() => onproblems(id)} title="Show in the problems panel">
      {#if errorCount}<span class="e"><Icon name="close" />{errorCount} error{errorCount > 1 ? 's' : ''}</span>{/if}
      {#if warnCount}<span class="w"><Icon name="alert" />{warnCount} warning{warnCount > 1 ? 's' : ''}</span>{/if}
      <span class="go">show ›</span>
    </button>
  {/if}
{/snippet}

{#snippet alignBar(toCanvas: boolean)}
  {@const to = toCanvas ? ' to the canvas' : ''}
  {@const on = toCanvas ? ' on the canvas' : ''}
  <div class="align" role="group" aria-label="Align">
    <span class="btn-group">
      <button title="Align left{to}" aria-label="Align left{to}" onclick={() => onalign('left')}><Icon name="align-left" /></button>
      <button title="Center horizontally{on}" aria-label="Center horizontally{on}" onclick={() => onalign('hcenter')}><Icon name="align-hcenter" /></button>
      <button title="Align right{to}" aria-label="Align right{to}" onclick={() => onalign('right')}><Icon name="align-right" /></button>
    </span>
    <span class="btn-group">
      <button title="Align top{to}" aria-label="Align top{to}" onclick={() => onalign('top')}><Icon name="align-top" /></button>
      <button title="Center vertically{on}" aria-label="Center vertically{on}" onclick={() => onalign('vcenter')}><Icon name="align-vcenter" /></button>
      <button title="Align bottom{to}" aria-label="Align bottom{to}" onclick={() => onalign('bottom')}><Icon name="align-bottom" /></button>
    </span>
    {#if !toCanvas}
      <span class="btn-group">
        <button title="Distribute horizontally (equal gaps)" aria-label="Distribute horizontally" disabled={ids.length < 3} onclick={() => ondistribute('x')}><Icon name="distribute-x" /></button>
        <button title="Distribute vertically (equal gaps)" aria-label="Distribute vertically" disabled={ids.length < 3} onclick={() => ondistribute('y')}><Icon name="distribute-y" /></button>
      </span>
    {/if}
  </div>
{/snippet}

<div class="inspector" bind:this={root}>
  {#if ids.length}
    <nav class="crumb" aria-label="Inspector">
      <button class="back" onclick={onback} title="Back to the design settings (Esc)">‹ Design settings</button>
      <span class="sep" aria-hidden="true">/</span>
      <span class="here" title={ids.join(', ')}>{ids.length === 1 ? ids[0] : `${ids.length} layers`}</span>
      {#if ids.length === 1}<span class="spacer"></span><FoldAll {folds} ids={SECTIONS} />{/if}
    </nav>
  {/if}
  {#if ids.length > 1}
    <section>
      <h3>{ids.length} layers selected</h3>
      <p class="hint">{ids.join(', ')}</p>
      {@render alignBar(false)}
      <div class="row">
        <button onclick={ongroup} title="Ctrl+G">Group</button>
        <button onclick={onduplicate}>Duplicate</button>
        <button onclick={ondelete}>Delete</button>
      </div>
      <p class="hint">Drag any of them on the canvas to move them together. Arrow keys nudge, Ctrl+C / Ctrl+V copy and paste.</p>
    </section>
  {:else if id && own && eff}
    <section class:folded={folds.shut('layer')}>
      {@render head('layer', type === 'group' || type === 'divider' ? type : `${type} layer`)}
      <div class="field-like">
        <span class="lbl">id</span>
        <input class="mono" value={id} onchange={(e) => renameTo(e.currentTarget.value.trim())} />
      </div>
      {#if idError}<div class="err">{idError}</div>{/if}
      {#if type === 'divider'}
        <Field label="title" kind="text" optional value={ownVal(['label'])} title="Shown in the layer list; the id is used when empty" onchange={(v) => set(['label'], v === '' ? undefined : v)} />
      {:else if !isGroupLayer}
        <Field label="extends" kind="enum" optional value={ownVal(['extends'])} options={sameTypeIds} onchange={(v) => set(['extends'], v)} />
      {/if}
      <Field label="note" kind="text" optional value={ownVal(['note'])} onchange={(v) => set(['note'], v)} />
      {#if around}
        <p class="component-part"><Icon name="component" /> Part of the component <strong>{componentLabel(String(around.include))}</strong> (group '{around.id}'). Changes here show in every design that includes it; {usedBy(String(around.include))}.</p>
      {/if}
      {@render problemChip()}
    </section>
  {/if}
  {#if ids.length === 1 && id && own && eff && type === 'divider'}
    <section>
      <p class="hint">A divider only organises the layer list: it is never drawn and cannot be referenced. Drag layers above or below it.</p>
    </section>
  {:else if ids.length === 1 && id && own && eff && isGroupLayer}
    <section class:folded={folds.shut('group')}>
      {@render head('group', 'Group contents')}
      {#if typeof eff.include === 'string'}
        <div class="component-note">
          <p><strong><Icon name="component" /> Component.</strong> The layers inside are shared: they live in <code>{eff.include}</code> ({usedBy(String(eff.include))}). Select one in the layer list or double-click it on the card to change it; the change shows in every design that includes the component. Moving, hiding, repeating or laying out this group only affects this design, and its args (below) give the component's params their values here.</p>
          <div class="row">
            <button onclick={() => onopencomponent(String(eff.include))} title="Edit the component on its own, with its params">Edit component</button>
            <button onclick={() => ondetach(id)} title="Keep a copy of the layers in this design and stop following the component">Detach</button>
            <button onclick={() => onopenfile(String(eff.include))}>Open component file</button>
          </div>
        </div>
      {:else}
        <p class="hint">Contains {childCount} layer{childCount === 1 ? '' : 's'}. Its opacity, rotation, visibility and effects apply to everything inside, drawn together as one picture.</p>
      {/if}
      {@render alignBar(true)}
      <Field label="rotate" kind="number" optional value={ownVal(['rotate'])} fallback={0} title="Degrees clockwise around the group's centre" bindings={numberParams} error={errorAt(['rotate'])} path={pathOf(['rotate'])} onchange={(v) => set(['rotate'], v)} />
      <Field label="visible" kind="bool" optional value={ownVal(['visible'])} fallback={true} bindings={boolParams} error={errorAt(['visible'])} path={pathOf(['visible'])} onchange={(v) => set(['visible'], v === true ? undefined : v)} />
      <Field label="opacity" kind="number" optional value={ownVal(['opacity'])} fallback={1} bindings={numberParams} error={errorAt(['opacity'])} path={pathOf(['opacity'])} onchange={(v) => set(['opacity'], v)} />
      <Field label="clip_to" kind="enum" optional value={ownVal(['clip_to'])} options={clipIds} title="Draw only inside the shape of this rect, ellipse, polygon or path layer; hide that layer to use it only as a clip" error={errorAt(['clip_to'])} onchange={(v) => set(['clip_to'], v)} />
      {#if typeof eff.include !== 'string'}
        <div class="row">
          <button onclick={onungroup} title="Ctrl+Shift+G">Ungroup</button>
          <button disabled={!childCount} onclick={() => oncreatecomponent(id)} title="Move these layers into a component file that other designs can include"><Icon name="component" /> Extract component</button>
        </div>
      {/if}
    </section>
    {#if typeof eff.include === 'string'}
      {@const inc = String(eff.include)}
      <section class:folded={folds.shut('args')} data-goto="args">
        {@render head('args', 'Args')}
        <ComponentArgs
          params={componentInfo(inc)?.params ?? null}
          args={own.args}
          idPrefix={own.id_prefix}
          {imageFiles}
          {upload}
          errorFor={argError}
          {pathOf}
          onset={(name, v) => editLayer((l) => {
            const a = isObj(l.args) ? { ...(l.args as Obj) } : {};
            if (v === undefined) delete a[name];
            else a[name] = v;
            if (Object.keys(a).length) l.args = a;
            else delete l.args;
          }, `args.${name}`)}
          onprefix={(v) => set(['id_prefix'], v)}
        />
      </section>
    {/if}
    <section class:folded={folds.shut('origin')}>
      {@render head('origin', 'Origin')}
      <Field label="translate.x" kind="number" optional value={ownVal(['translate', 'x'])} fallback={0} title="Moves everything inside; coordinates inside the group are relative to this point" bindings={numberParams} error={errorAt(['translate', 'x'])} path={pathOf(['translate', 'x'])} onchange={(v) => set(['translate', 'x'], v)} />
      <Field label="translate.y" kind="number" optional value={ownVal(['translate', 'y'])} fallback={0} bindings={numberParams} error={errorAt(['translate', 'y'])} path={pathOf(['translate', 'y'])} onchange={(v) => set(['translate', 'y'], v)} />
      <p class="hint">With a translate, the layers inside use coordinates relative to it, and moving the group on the canvas changes only the translate.</p>
    </section>
    {@render layoutSection()}
    {@render repeatSection()}
    {@render effectsSection()}
  {:else if ids.length === 1 && id && own && eff}

    <section class:folded={folds.shut('position')}>
      {@render head('position', 'Position and size')}
      {@render alignBar(true)}
      {#if type === 'polygon'}
        <div class="field-like">
          <span class="lbl">drawn from</span>
          <Select
            value={isShape ? 'shape' : 'points'}
            label="Polygon drawn from"
            options={[
              { value: 'points', label: 'points', detail: 'your own corners' },
              { value: 'shape', label: 'shape', detail: 'a preset in a box' },
            ]}
            onchange={setShapeMode} />
        </div>
      {/if}
      {#if type === 'path'}
        <div class="field-like">
          <span class="lbl">placed</span>
          <Select
            value={isObj(eff.box) ? 'box' : 'canvas'}
            label="Path placed"
            options={[
              { value: 'box', label: 'in a box', detail: 'fitted into it' },
              { value: 'canvas', label: 'on the canvas', detail: 'the coordinates of d' },
            ]}
            onchange={setPathBox} />
        </div>
      {/if}
      {#if type === 'path' && !isObj(eff.box)}
        <p class="hint">The numbers in d are canvas pixels. Put the path in a box to move and size it on the canvas.</p>
      {:else if type === 'polygon' && !isShape}
        <div class="points">
          {#each points as p, i}
            {#if Array.isArray(p)}
              <div class="pt">
                <span class="lbl">{i + 1}</span>
                <input class="mono" value={String(p[0])} onchange={(e) => setCoord(i, 0, e.currentTarget.value)} />
                <input class="mono" value={String(p[1])} onchange={(e) => setCoord(i, 1, e.currentTarget.value)} />
                <button class="mini" title="Remove point" disabled={fixedOnly && points.length <= (effVal(['closed']) === false ? 2 : 3)} onclick={() => editPoints((pts) => pts.splice(i, 1))}>×</button>
              </div>
            {:else if isObj(p)}
              <div class="run">
                <div class="run-head">
                  <span class="lbl">{i + 1}</span>
                  <Select
                    value={p.each !== undefined ? 'each' : 'count'}
                    label="Points made from"
                    options={[
                      { value: 'count', label: 'count', detail: 'a number of points' },
                      { value: 'each', label: 'each', detail: listParams.length ? 'one per list item' : 'a list param' },
                    ]}
                    onchange={(m) => setRunMode(i, m)} />
                  <input class="mono" title={p.each !== undefined ? 'List expression' : 'Number of points'} value={String(p.each ?? p.count ?? '')} onchange={(e) => setRun(i, p.each !== undefined ? 'each' : 'count', e.currentTarget.value)} />
                  <button class="mini" title="Remove run" onclick={() => editPoints((pts) => pts.splice(i, 1))}>×</button>
                </div>
                <div class="pt">
                  <span class="lbl">x, y</span>
                  <input class="mono" value={String(p.x ?? '')} onchange={(e) => setRun(i, 'x', e.currentTarget.value)} />
                  <input class="mono" value={String(p.y ?? '')} onchange={(e) => setRun(i, 'y', e.currentTarget.value)} />
                </div>
                <div class="pt">
                  <span class="lbl">names</span>
                  <input class="mono" placeholder="i" title="Name of the iteration number" value={String(p.index ?? '')} onchange={(e) => setRun(i, 'index', e.currentTarget.value)} />
                  {#if p.each !== undefined}
                    <input class="mono" placeholder="item" title="Name of the current list item" value={String(p.item ?? '')} onchange={(e) => setRun(i, 'item', e.currentTarget.value)} />
                  {:else}
                    <span></span>
                  {/if}
                </div>
              </div>
            {/if}
          {/each}
          <div class="add-row">
            <button class="add" onclick={addPoint}>+ point</button>
            <button class="add" title="Points made from a count or a list" onclick={() => editPoints((pts) => pts.push({ count: 3, x: 'i * 50', y: 'i * 20' }))}>+ run</button>
          </div>
        </div>
        {#if errorAt(['points'])}<div class="err">{errorAt(['points'])}</div>{/if}
        <Field label="closed" kind="enum" optional value={ownVal(['closed']) === undefined ? undefined : String(ownVal(['closed']))} fallback="true" options={['true', 'false']} onchange={(v) => set(['closed'], v === undefined ? undefined : v === 'true')} />
      {:else}
        <Field label="anchor" kind="enum" optional value={ownVal(['anchor'])} fallback="top-left" options={type === 'text' ? textAnchors : anchors} inherited={ownVal(['anchor']) === undefined && effVal(['anchor']) !== undefined} onchange={(v) => set(['anchor'], v)} />
        {#if isShape}
          <Field label="shape" kind="enum" value={effVal(['shape', 'type'])} options={shapeTypes} error={errorAt(['shape', 'type'])} onchange={(v) => set(['shape', 'type'], v ?? 'star')} />
          {#if effVal(['shape', 'type']) === 'star' || effVal(['shape', 'type']) === 'polygon'}
            <Field label="count" kind="number" optional value={ownVal(['shape', 'count'])} fallback={effVal(['shape', 'type']) === 'star' ? 5 : 6} title="Points of a star, sides of a polygon" bindings={numberParams} error={errorAt(['shape', 'count'])} path={pathOf(['shape', 'count'])} onchange={(v) => set(['shape', 'count'], v)} />
          {/if}
          {#if ['star', 'arrow', 'cross', 'chevron'].includes(String(effVal(['shape', 'type'])))}
            <Field label="inner" kind="number" optional value={ownVal(['shape', 'inner'])} title="Star: inner radius; arrow: shaft; cross: arm; chevron: thickness (0 to 1)" bindings={numberParams} error={errorAt(['shape', 'inner'])} path={pathOf(['shape', 'inner'])} onchange={(v) => set(['shape', 'inner'], v)} />
          {/if}
        {/if}
        {#each type === 'text' ? [['at', 'x'], ['at', 'y']] : [['box', 'x'], ['box', 'y'], ['box', 'w'], ['box', 'h']] as path}
          <Field
            label={path.join('.')}
            kind="number"
            value={ownVal(path) ?? effVal(path)}
            inherited={ownVal(path) === undefined && effVal(path) !== undefined}
            bindings={numberParams}
            allowAuto={type === 'image' && path[1] !== 'x' && path[1] !== 'y'}
            error={errorAt(path)}
            path={pathOf(path)}
            onchange={(v) => set(path, v)} />
        {/each}
        {#if type === 'text'}
          <Field label="wrap" kind="number" optional value={ownVal(['wrap'])} fallback={effVal(['wrap'])} placeholder="no wrapping" bindings={numberParams} error={errorAt(['wrap'])} path={pathOf(['wrap'])} onchange={(v) => set(['wrap'], v)} />
        {/if}
      {/if}
      <Field label="rotate" kind="number" optional value={ownVal(['rotate'])} fallback={effVal(['rotate']) ?? 0} title="Degrees clockwise around the anchor point (polygons with a point list, paths without a box and groups: their centre)" bindings={numberParams} error={errorAt(['rotate'])} path={pathOf(['rotate'])} onchange={(v) => set(['rotate'], v)} />
    </section>

    <section class:folded={folds.shut('appearance')}>
      {@render head('appearance', 'Appearance')}
      {#if type === 'text'}
        <Field label="text" kind="template" value={ownVal(['text']) ?? effVal(['text'])} bindings={textParams} error={errorAt(['text'])} path={pathOf(['text'])} onchange={(v) => set(['text'], v)} />
        {@const fontNow = String(effVal(['font']) ?? 'default')}
        <Field label="font" kind="enum" optional value={ownVal(['font'])} fallback={fontNow} options={fontOptions} sample={sampleOf(fontNow) ?? null} defaultSample={sampleOf(fontNow)} onchange={pickFont}>
          {#snippet extra()}
            <button class="mini aa" title="Browse fonts: preview, upload and import fonts" aria-label="Browse fonts" onclick={() => onfonts({ path: fontPathOf(fontNow) || undefined })}>Aa</button>
          {/snippet}
        </Field>
        <Field label="size" kind="number" optional value={ownVal(['size'])} fallback={effVal(['size']) ?? 16} bindings={numberParams} error={errorAt(['size'])} path={pathOf(['size'])} onchange={(v) => set(['size'], v)} />
        <Field label="color" kind="color" optional value={ownVal(['color'])} fallback={effVal(['color']) ?? '#000000FF'} bindings={colorParams} error={errorAt(['color'])} path={pathOf(['color'])} onchange={(v) => set(['color'], v)} />
        {@render gradientRow(['gradient'], 'color', effVal(['color']) ?? '#000000')}
        <Field label="align" kind="enum" optional value={ownVal(['align'])} fallback={String(effVal(['align']) ?? 'left')} options={['left', 'center', 'right', 'justify']} onchange={(v) => set(['align'], v)} />
        <Field label="bold" kind="bool" optional value={ownVal(['bold'])} fallback={effVal(['bold']) ?? false} bindings={boolParams} error={errorAt(['bold'])} path={pathOf(['bold'])} title="Draw the whole text bold: with font_bold, or with thickened letters without it" onchange={(v) => set(['bold'], v === false ? undefined : v)} />
        <Field label="italic" kind="bool" optional value={ownVal(['italic'])} fallback={effVal(['italic']) ?? false} bindings={boolParams} error={errorAt(['italic'])} path={pathOf(['italic'])} title="Draw the whole text italic: needs font_italic, without it the letters stay upright" onchange={(v) => set(['italic'], v === false ? undefined : v)} />
        {@const markupOn = effVal(['markup']) === true}
        {@const boldOn = markupOn || (effVal(['bold']) !== undefined && effVal(['bold']) !== false)}
        {@const italicOn = markupOn || (effVal(['italic']) !== undefined && effVal(['italic']) !== false)}
        {#if boldOn || effVal(['font_bold']) !== undefined}
          <Field label="font_bold" kind="enum" optional value={ownVal(['font_bold'])} fallback={effVal(['font_bold']) ?? 'thickened letters'} options={styleFontOptions} error={errorAt(['font_bold'])} title="Font for bold text" onchange={(v) => set(['font_bold'], v)} />
        {/if}
        {#if italicOn || effVal(['font_italic']) !== undefined}
          <Field label="font_italic" kind="enum" optional value={ownVal(['font_italic'])} fallback={effVal(['font_italic']) ?? 'upright'} options={styleFontOptions} error={errorAt(['font_italic'])} title="Font for italic text" onchange={(v) => set(['font_italic'], v)} />
        {/if}
        {#if (boldOn && italicOn) || effVal(['font_bold_italic']) !== undefined}
          <Field label="font_bold_italic" kind="enum" optional value={ownVal(['font_bold_italic'])} fallback={effVal(['font_bold_italic']) ?? 'font_bold, then font_italic'} options={styleFontOptions} error={errorAt(['font_bold_italic'])} title="Font for text that is both bold and italic" onchange={(v) => set(['font_bold_italic'], v)} />
        {/if}
        <Field label="line_spacing" kind="number" optional value={ownVal(['line_spacing'])} fallback={effVal(['line_spacing']) ?? 4} bindings={numberParams} error={errorAt(['line_spacing'])} path={pathOf(['line_spacing'])} onchange={(v) => set(['line_spacing'], v)} />
        <Field label="tracking" kind="number" optional value={ownVal(['tracking'])} fallback={effVal(['tracking']) ?? 0} bindings={numberParams} error={errorAt(['tracking'])} path={pathOf(['tracking'])} title="Letter spacing in ems (font sizes), added between characters: 0.1 at size 40 is 4 pixels. May be negative" onchange={(v) => set(['tracking'], v)} />
        <p class="sub">Auto-shrink needs max_width (or max_height): without a width to fit to, nothing is squeezed. The letters squeeze sideways (min_squeeze) first, then the size goes down (min_size), until the text fits.</p>
        <Field label="max_width" kind="number" optional value={ownVal(['max_width'])} fallback={effVal(['max_width'])} placeholder="no limit" bindings={numberParams} error={errorAt(['max_width'])} path={pathOf(['max_width'])} onchange={(v) => set(['max_width'], v)} />
        <Field label="max_height" kind="number" optional value={ownVal(['max_height'])} fallback={effVal(['max_height'])} placeholder="no limit" bindings={numberParams} error={errorAt(['max_height'])} path={pathOf(['max_height'])} onchange={(v) => set(['max_height'], v)} />
        <Field label="min_size" kind="number" optional value={ownVal(['min_size'])} fallback={effVal(['min_size']) ?? 8} bindings={numberParams} error={errorAt(['min_size'])} path={pathOf(['min_size'])} onchange={(v) => set(['min_size'], v)} />
        <Field label="min_squeeze" kind="number" min={0.05} max={1} optional value={ownVal(['min_squeeze'])} fallback={effVal(['min_squeeze']) ?? 1} bindings={numberParams} error={errorAt(['min_squeeze'])} path={pathOf(['min_squeeze'])} title="Narrowest horizontal scale (0.05 to 1) the letters may be squeezed to so the text fits max_width (squeezing does nothing without max_width), before the size shrinks" onchange={(v) => set(['min_squeeze'], v)} />
        <Field label="max_lines" kind="number" optional value={ownVal(['max_lines'])} fallback={effVal(['max_lines'])} placeholder="no limit" bindings={numberParams} error={errorAt(['max_lines'])} path={pathOf(['max_lines'])} onchange={(v) => set(['max_lines'], v)} />
        <Field label="shrink_group" kind="text" optional value={ownVal(['shrink_group'])} fallback={effVal(['shrink_group'])} placeholder="none" title="Texts with the same name (and all their iterations) use the smallest size any of them shrank to" onchange={(v) => set(['shrink_group'], v === '' ? undefined : v)} />
      {:else if type === 'qr' || type === 'barcode'}
        <div class="field-like">
          <span class="lbl">format</span>
          <BarcodePicker value={barcodeFormat} lookup={barcodeInfo} onpick={pickFormat} />
        </div>
        <Field label="text" kind="template" value={ownVal(['text']) ?? effVal(['text'])} bindings={textParams} error={errorAt(['text'])} path={pathOf(['text'])} onchange={(v) => set(['text'], v)} />
        <p class="sub" class:bad={!barcodeNote.ok} role="status">{barcodeNote.line}{#if barcodeNote.hint}{' '}<span class="hint">{barcodeNote.hint}</span>{/if}</p>
        <p class="sub">Look</p>
        <Field label="color" kind="color" optional value={ownVal(['color'])} fallback={effVal(['color']) ?? '#000000FF'} bindings={colorParams} error={errorAt(['color'])} path={pathOf(['color'])} onchange={(v) => set(['color'], v)} />
        <Field label="fill" kind="color" optional value={ownVal(['fill'])} fallback={effVal(['fill']) ?? '#FFFFFFFF'} bindings={colorParams} error={errorAt(['fill'])} path={pathOf(['fill'])} title="Behind the code, quiet zone included" onchange={(v) => set(['fill'], v)} />
        <Field label="margin" kind="number" optional value={ownVal(['margin'])} fallback={effVal(['margin']) ?? (barcodeFormat ? quietZone(barcodeFormat) : 4)} bindings={numberParams} error={errorAt(['margin'])} path={pathOf(['margin'])} title="Quiet zone around the code, in modules (0 to 16). 1D codes get it left and right" onchange={(v) => set(['margin'], v)} />
        {#if barcodeFormat === '' || barcodeFormat === 'qr' || !ignores(barcodeFormat, 'style')}
          <Field label="style" kind="enum" optional value={ownVal(['style'])} fallback={String(effVal(['style']) ?? 'square')} options={['square', 'rounded', 'dots']} title="Shape of the data modules" onchange={(v) => set(['style'], v)} />
        {:else}
          <div class="ignored" inert title="A {barcodeFormat} code has no module shapes"><Field label="style" kind="enum" optional value={ownVal(['style'])} fallback="square" options={['square']} onchange={() => {}} /></div>
        {/if}
        {#if barcodeFormat === '' || barcodeFormat === 'qr'}
          <p class="sub">QR</p>
          <Field label="level" kind="enum" optional value={ownVal(['level'])} fallback={String(effVal(['level']) ?? 'medium')} options={['low', 'medium', 'quartile', 'high']} title="Error correction: 7, 15, 25 or 30 percent" onchange={(v) => set(['level'], v)} />
          <Field label="mode" kind="enum" optional value={ownVal(['mode'])} fallback={String(effVal(['mode']) ?? (type === 'qr' ? 'byte' : 'auto'))} options={['auto', 'byte', 'numeric', 'alphanumeric']} title="How the text is cut into segments: auto uses the fewest bits (digits and capitals are smaller)" onchange={(v) => set(['mode'], v)} />
          <Field label="eye" kind="enum" optional value={ownVal(['eye'])} fallback={String(effVal(['eye']) ?? 'square')} options={['square', 'rounded', 'circle']} title="Shape of the three corner squares" onchange={(v) => set(['eye'], v)} />
          <Field label="eye_color" kind="color" optional value={ownVal(['eye_color'])} fallback={effVal(['eye_color']) ?? effVal(['color']) ?? '#000000FF'} bindings={colorParams} error={errorAt(['eye_color'])} path={pathOf(['eye_color'])} title="Color of the corner squares" onchange={(v) => set(['eye_color'], v)} />
          <Field label="logo" kind="number" optional value={ownVal(['logo'])} fallback={effVal(['logo']) ?? 0} bindings={numberParams} error={errorAt(['logo'])} path={pathOf(['logo'])} title="Clears the middle for a logo: share of the code's side (0 to 0.5). Use level high" onchange={(v) => set(['logo'], v)} />
          <Field label="logo_src" kind="template" optional value={ownVal(['logo_src'])} fallback={effVal(['logo_src'])} placeholder="none" bindings={imageParams} error={errorAt(['logo_src'])} path={pathOf(['logo_src'])} title="Picture in the cleared middle: a file or an image param. Clears a fifth of the side unless logo is set" onchange={(v) => set(['logo_src'], v === '' ? undefined : v)} />
          <div class="field-like">
            <span class="lbl"></span>
            <ImagePicker {imageFiles} {upload} onpick={(v) => set(['logo_src'], v)} />
          </div>
        {/if}
        {#if barcodeFormat !== 'qr' && type === 'barcode'}
          {@const labelFont = String(effVal(['font']) ?? 'default')}
          {@const labelOn = effVal(['label']) !== false && (effVal(['label']) !== undefined || ['ean13', 'ean8', 'upca', 'itf14'].includes(barcodeFormat))}
          {@const linearLike = barcodeFormat === '' || BARCODE_FORMATS.find((x) => x.id === barcodeFormat)?.kind === 'linear'}
          {#if barcodeFormat === '' || !ignores(barcodeFormat, 'check')}
            <p class="sub">Check digit</p>
            <Field label="check" kind="enum" optional value={ownVal(['check'])} fallback={String(effVal(['check']) ?? 'auto')} options={['auto', 'add', 'none']} title="auto: add a missing check digit, reject a wrong one. add: also the optional check of Code 39 and ITF. none: digits as given" onchange={(v) => set(['check'], v)} />
          {/if}
          {#if barcodeFormat === 'aztec' || barcodeFormat === 'pdf417'}
            <Field label="ecc" kind="number" optional value={ownVal(['ecc'])} fallback={effVal(['ecc']) ?? (barcodeFormat === 'aztec' ? 23 : undefined)} placeholder="auto" bindings={numberParams} error={errorAt(['ecc'])} path={pathOf(['ecc'])} title={barcodeFormat === 'aztec' ? 'Aztec: the least share of error correction, in percent of the data' : 'PDF417: error correction level 0 to 8; automatic when empty'} onchange={(v) => set(['ecc'], v)} />
          {/if}
          {#if linearLike}
          <p class="sub">Label</p>
            <Field label="label" kind="bool" optional value={ownVal(['label'])} fallback={effVal(['label']) ?? ['ean13', 'ean8', 'upca', 'itf14'].includes(barcodeFormat)} bindings={boolParams} error={errorAt(['label'])} path={pathOf(['label'])} title="Print the text under the bars" onchange={(v) => set(['label'], v)} />
            {#if labelOn}
              <Field label="label_text" kind="template" optional value={ownVal(['label_text'])} fallback={effVal(['label_text'])} placeholder="the encoded text" bindings={textParams} error={errorAt(['label_text'])} path={pathOf(['label_text'])} onchange={(v) => set(['label_text'], v === '' ? undefined : v)} />
              <Field label="font" kind="enum" optional value={ownVal(['font'])} fallback={labelFont} options={fontOptions} sample={sampleOf(labelFont) ?? null} defaultSample={sampleOf(labelFont)} onchange={pickFont} />
              <Field label="size" kind="number" optional value={ownVal(['size'])} fallback={effVal(['size'])} placeholder="auto" bindings={numberParams} error={errorAt(['size'])} path={pathOf(['size'])} title="Text size in pixels; automatic when empty" onchange={(v) => set(['size'], v)} />
              <Field label="align" kind="enum" optional value={ownVal(['align'])} fallback={String(effVal(['align']) ?? 'center')} options={['left', 'center', 'right', 'justify']} title="justify spreads the characters over the bars; EAN and UPC digits stay under their bars" onchange={(v) => set(['align'], v)} />
              <Field label="label_color" kind="color" optional value={ownVal(['label_color'])} fallback={effVal(['label_color']) ?? effVal(['color']) ?? '#000000FF'} bindings={colorParams} error={errorAt(['label_color'])} path={pathOf(['label_color'])} onchange={(v) => set(['label_color'], v)} />
              <Field label="label_gap" kind="number" optional value={ownVal(['label_gap'])} fallback={effVal(['label_gap'])} placeholder="auto" bindings={numberParams} error={errorAt(['label_gap'])} path={pathOf(['label_gap'])} title="Space between bars and text in pixels" onchange={(v) => set(['label_gap'], v)} />
            {/if}
          {/if}
        {/if}
      {:else if type === 'image'}
        <Field label="src" kind="template" value={ownVal(['src']) ?? effVal(['src'])} bindings={imageParams} error={errorAt(['src'])} path={pathOf(['src'])} onchange={(v) => set(['src'], v)} />
        <div class="field-like">
          <span class="lbl"></span>
          <ImagePicker {imageFiles} {upload} onpick={(v) => set(['src'], v)} />
        </div>
        <Field label="fit" kind="enum" optional value={ownVal(['fit'])} fallback={String(effVal(['fit']) ?? 'fill')} options={['fill', 'contain', 'cover']} onchange={(v) => set(['fit'], v)} />
        <Field label="smoothing" kind="enum" optional value={ownVal(['smoothing'])} fallback={String(effVal(['smoothing']) ?? 'bilinear')} options={['bilinear', 'nearest']} onchange={(v) => set(['smoothing'], v)} />
        <Field label="flip" kind="enum" optional value={ownVal(['flip'])} fallback={String(effVal(['flip']) ?? 'none')} options={['none', 'x', 'y', 'both']} title="Mirror the picture: x left to right, y top to bottom" onchange={(v) => set(['flip'], v)} />
        {#if isObj(eff.source)}
          {#each ['x', 'y', 'w', 'h'] as part}
            <Field label="source.{part}" kind="number" value={ownVal(['source', part]) ?? effVal(['source', part])} inherited={ownVal(['source', part]) === undefined && effVal(['source', part]) !== undefined} bindings={numberParams} error={errorAt(['source', part])} path={pathOf(['source', part])} title="The part of the picture drawn, in the picture's own pixels (an SVG's width and height units): a cell of a sprite sheet" onchange={(v) => setSource(part as "x" | "y" | "w" | "h", v)} />
          {/each}
          <div class="field-like">
            <span class="lbl"></span>
            <button class="link-btn" data-testid="image-source-remove" title="Draw the whole picture again" onclick={() => set(['source'], undefined)}>Whole picture</button>
          </div>
        {:else}
          <div class="field-like">
            <span class="lbl">source</span>
            <button class="link-btn" data-testid="image-source-add" title="Draw only a rectangle of the picture, in its own pixels: one cell of a sprite sheet" onclick={() => setSource('x', 0)}>Part of the picture…</button>
          </div>
        {/if}
        <Field label="tint" kind="color" optional value={ownVal(['tint'])} fallback={effVal(['tint'])} placeholder="none" bindings={colorParams} error={errorAt(['tint'])} path={pathOf(['tint'])} title="Recolours the picture: every pixel takes this color and keeps its alpha; an SVG that uses currentColor gets it there instead" onchange={(v) => set(['tint'], v)} />
        {#if effVal(['tint']) !== undefined}
          <Field label="tint_strength" kind="number" min={0} max={1} optional value={ownVal(['tint_strength'])} fallback={effVal(['tint_strength']) ?? 1} bindings={numberParams} error={errorAt(['tint_strength'])} path={pathOf(['tint_strength'])} title="0 to 1: how much of the tint (not for currentColor SVGs)" onchange={(v) => set(['tint_strength'], v)} />
        {/if}
      {:else}
        {#if type === 'path'}
          <Field label="d" kind="template" value={ownVal(['d']) ?? effVal(['d'])} bindings={numberParams} error={errorAt(['d'])} path={pathOf(['d'])} title="SVG path data: M, L, H, V, C, S, Q, T, A and Z, as in the d of an SVG path. {'{…}'} computes a number per card" onchange={(v) => set(['d'], v ?? '')} />
          {#if isObj(eff.box)}
            <Field label="fit" kind="enum" optional value={ownVal(['fit'])} fallback={String(effVal(['fit']) ?? 'contain')} options={['contain', 'fill', 'cover', 'none']} title="How the frame (view_box, else the path's bounds) goes into the box" error={errorAt(['fit'])} onchange={(v) => set(['fit'], v)} />
            <div class="field-like">
              <span class="lbl">view_box</span>
              <span class="vb">
                {#each ['x', 'y', 'w', 'h'] as part, i}
                  <input class="mono" aria-label="view_box {part}" placeholder={viewBox ? '' : part} title="The frame in the path's own coordinates, as the viewBox of the SVG file it came from; empty: the path's bounds" value={viewBox ? String(viewBox[i] ?? '') : ''} onchange={(e) => setViewBox(i, e.currentTarget.value)} />
                {/each}
                {#if viewBox}<button class="mini" title="Use the path's bounds" aria-label="Remove view_box" onclick={() => set(['view_box'], undefined)}>×</button>{/if}
              </span>
            </div>
            {#if errorAt(['view_box'])}<div class="err">{errorAt(['view_box'])}</div>{/if}
          {/if}
        {/if}
        <Field label="fill" kind="color" optional value={ownVal(['fill'])} fallback={effVal(['fill']) ?? '#FFFFFFFF'} bindings={colorParams} error={errorAt(['fill'])} path={pathOf(['fill'])} onchange={(v) => set(['fill'], v)} />
        {@render gradientRow(['gradient'], 'fill', effVal(['fill']) ?? '#FFFFFF')}
        {#if type === 'path'}
          <Field label="fill_rule" kind="enum" exprOk optional value={ownVal(['fill_rule'])} fallback={String(effVal(['fill_rule']) ?? 'nonzero')} options={[{ value: 'nonzero', label: 'nonzero', detail: 'direction decides holes' }, { value: 'evenodd', label: 'even-odd', detail: 'inner outlines are holes' }]} title="Which parts of overlapping outlines are filled: nonzero (an outline running the other way round is a hole) or even-odd (every outline inside another is a hole); or an expression that gives one" error={errorAt(['fill_rule'])} path={pathOf(['fill_rule'])} onchange={(v) => set(['fill_rule'], v === 'nonzero' ? undefined : v)} />
        {/if}
        {#if type === 'rect'}
          <Field label="radius" kind="number" optional value={ownVal(['radius'])} fallback={effVal(['radius']) ?? 0} bindings={numberParams} error={errorAt(['radius'])} path={pathOf(['radius'])} onchange={(v) => set(['radius'], v)} />
        {/if}
        {#if type === 'ellipse'}
          <div class="field-like">
            <span class="lbl">arc</span>
            <input type="checkbox" checked={isObj(eff.arc)} title="Draw part of the ellipse" onchange={(e) => set(['arc'], e.currentTarget.checked ? { start: 0, end: 270 } : undefined)} />
          </div>
          {#if isObj(eff.arc)}
            <Field label="arc.start" kind="number" optional value={ownVal(['arc', 'start'])} fallback={effVal(['arc', 'start']) ?? 0} title="Degrees clockwise from the top" bindings={numberParams} error={errorAt(['arc', 'start'])} path={pathOf(['arc', 'start'])} onchange={(v) => set(['arc', 'start'], v)} />
            <Field label="arc.end" kind="number" optional value={ownVal(['arc', 'end'])} fallback={effVal(['arc', 'end']) ?? 360} bindings={numberParams} error={errorAt(['arc', 'end'])} path={pathOf(['arc', 'end'])} onchange={(v) => set(['arc', 'end'], v)} />
            <Field label="arc.pie" kind="enum" optional value={ownVal(['arc', 'pie']) === undefined ? undefined : String(ownVal(['arc', 'pie']))} fallback="true" options={['true', 'false']} title="true: a slice through the centre; false: only the curve (stroke)" onchange={(v) => set(['arc', 'pie'], v === undefined ? undefined : v === 'true')} />
          {/if}
        {/if}
      {/if}
      {#if type !== 'image' && type !== 'qr' && type !== 'barcode'}
        <div class="field-like">
          <span class="lbl">{type === 'text' ? 'outline' : 'stroke'}</span>
          <input type="checkbox" checked={isObj(eff.stroke)} onchange={(e) => set(['stroke'], e.currentTarget.checked ? { color: '#000000', width: type === 'text' ? 2 : 4 } : undefined)} />
        </div>
        {#if isObj(eff.stroke)}
          <Field label="stroke.color" kind="color" value={ownVal(['stroke', 'color']) ?? effVal(['stroke', 'color'])} bindings={colorParams} error={errorAt(['stroke', 'color'])} path={pathOf(['stroke', 'color'])} onchange={(v) => set(['stroke', 'color'], v)} />
          <Field label="stroke.width" kind="number" value={ownVal(['stroke', 'width']) ?? effVal(['stroke', 'width'])} bindings={numberParams} error={errorAt(['stroke', 'width'])} path={pathOf(['stroke', 'width'])} onchange={(v) => set(['stroke', 'width'], v)} />
          {@render gradientRow(['stroke', 'gradient'], 'stroke.color', effVal(['stroke', 'color']) ?? '#000000')}
          {#if type !== 'text'}
            <div class="field-like">
              <span class="lbl">stroke.dash</span>
              <input class="mono" placeholder="solid, or e.g. 12, 6" title="Dash pattern in pixels: on, off, on, off…" value={dashText(effVal(['stroke', 'dash']))} onchange={(e) => set(['stroke', 'dash'], parseDash(e.currentTarget.value))} />
            </div>
            {#if errorAt(['stroke', 'dash'])}<div class="err">{errorAt(['stroke', 'dash'])}</div>{/if}
          {/if}
          {#if (type === 'polygon' && !isShape && effVal(['closed']) === false) || type === 'path'}
            <Field label="stroke.arrow" kind="enum" optional value={ownVal(['stroke', 'arrow'])} fallback={String(effVal(['stroke', 'arrow']) ?? 'none')} options={['none', 'start', 'end', 'both']} title={type === 'path' ? 'Arrowheads at the ends of every open outline (one without Z)' : 'Arrowheads at the ends of an open line'} error={errorAt(['stroke', 'arrow'])} onchange={(v) => set(['stroke', 'arrow'], v === 'none' ? undefined : v)} />
          {/if}
        {/if}
      {/if}
      <Field label="visible" kind="bool" optional value={ownVal(['visible'])} fallback={effVal(['visible']) ?? true} bindings={boolParams} error={errorAt(['visible'])} path={pathOf(['visible'])} onchange={(v) => set(['visible'], v === true ? undefined : v)} />
      <Field label="opacity" kind="number" optional value={ownVal(['opacity'])} fallback={effVal(['opacity']) ?? 1} bindings={numberParams} error={errorAt(['opacity'])} path={pathOf(['opacity'])} onchange={(v) => set(['opacity'], v)} />
      <Field label="clip_to" kind="enum" optional value={ownVal(['clip_to'])} fallback={effVal(['clip_to'])} options={clipIds} title="Draw only inside the shape of this rect, ellipse, polygon or path layer; hide that layer to use it only as a clip" error={errorAt(['clip_to'])} onchange={(v) => set(['clip_to'], v)} />
    </section>

    {@render repeatSection()}

    {@render effectsSection()}
  {:else if !ids.length}
    {#if component}
    <section class:folded={folds.shut('component')}>
      {@render head('component', 'Component', true)}
      <Field label="name" kind="text" value={doc.name} error={errorAt(['name'])} onchange={(v) => setDoc(['name'], v ?? '')} />
      <Field label="note" kind="text" optional value={doc.note} onchange={(v) => setDoc(['note'], v)} />
      {#if host}
        <p class="hint">A component has no canvas of its own: it is drawn where a group includes it, here in <b>{host}</b>, which gives the names listed at the top left. Changes go to the component file and show in every design that includes it. Params are edited in the Params tab.</p>
      {:else}
        <p class="hint">A component has no canvas of its own: it is drawn where a group includes it. The size of the preview is set in the Card data tab. Params are edited in the Params tab.</p>
      {/if}
      {@render problemChip()}
    </section>
    {:else}
    <section class:folded={folds.shut('design')}>
      {@render head('design', 'Design', true)}
      <Field label="name" kind="text" value={doc.name} error={errorAt(['name'])} onchange={(v) => setDoc(['name'], v ?? '')} />
      <Field label="width" kind="number" value={getPath(doc, ['canvas', 'width'])} bindings={numberParams} error={errorAt(['canvas', 'width'])} path={pathOf(['canvas', 'width'])} onchange={(v) => setDoc(['canvas', 'width'], v)} />
      <Field label="height" kind="number" value={getPath(doc, ['canvas', 'height'])} bindings={numberParams} error={errorAt(['canvas', 'height'])} path={pathOf(['canvas', 'height'])} onchange={(v) => setDoc(['canvas', 'height'], v)} />
      <Field label="background" kind="color" optional value={getPath(doc, ['canvas', 'background'])} fallback="#00000000" bindings={colorParams} error={errorAt(['canvas', 'background'])} path={pathOf(['canvas', 'background'])} onchange={(v) => setDoc(['canvas', 'background'], v)} />
      <Field label="dpi" kind="number" optional value={getPath(doc, ['canvas', 'dpi'])} placeholder="not set" title="Print resolution, stored in PNG and PDF files" bindings={numberParams} error={errorAt(['canvas', 'dpi'])} path={pathOf(['canvas', 'dpi'])} onchange={(v) => setDoc(['canvas', 'dpi'], v)} />
      <Field label="bleed" kind="number" optional value={getPath(doc, ['canvas', 'bleed'])} placeholder="none" title="Pixels on every side that are cut off; the trim line (and crop marks) sit this far inside the edge" bindings={numberParams} error={errorAt(['canvas', 'bleed'])} path={pathOf(['canvas', 'bleed'])} onchange={(v) => setDoc(['canvas', 'bleed'], v)} />
      <Field label="note" kind="text" optional value={doc.note} onchange={(v) => setDoc(['note'], v)} />
      {@render problemChip()}
    </section>
    <section class:folded={folds.shut('constants')}>
      {@render head('constants', 'Constants')}
      {#each consts as [name, v] (name)}
        {@const shape = constShape(v)}
        <div class="const" data-goto="const:{name}">
          {#if shape.kind === 'expr'}
            <Field label={name} kind="expr" value={v} error={errorAt(['consts', name])} path={pathOf(['consts', name])} onchange={(x) => setDoc(['consts', name], x ?? 0)} />
          {:else if shape.kind === 'scalar'}
            <div class="typed">
              <Field label={name} literal kind={shape.type === 'number' ? 'number' : shape.type === 'bool' ? 'bool' : shape.type === 'color' ? 'color' : 'text'} value={shape.value} title={shape.note ?? ''} error={errorAt(['consts', name])} onchange={(x) => setDoc(['consts', name, 'value'], x ?? (shape.type === 'text' ? '' : shape.type === 'number' ? 0 : shape.type === 'bool' ? false : '#000000'))} />
              <span class="type-tag" title="A typed constant: its value is written as it is, not an expression">{shape.type}</span>
            </div>
          {:else}
            <div class="typed-list">
              <div class="field-like">
                <span class="lbl" title={name}>{name}</span>
                <span class="const-summary" title={shape.note ?? ''}>{constSummary(v)}</span>
              </div>
              {#if shape.note}<p class="hint const-note">{shape.note}</p>{/if}
              {#if errorAt(['consts', name])}<div class="err">{errorAt(['consts', name])}</div>{/if}
              {#if constJson?.name === name}
                <textarea class="mono const-json" aria-label="{name} as JSON" rows="6" spellcheck="false" bind:value={constJson.text} onkeydown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commitConstJson(); if (e.key === 'Escape') constJson = null; }}></textarea>
                {#if constJson.error}<div class="err const-json-err">{constJson.error}</div>{/if}
                <div class="row const-json-actions">
                  <button class="mini" onclick={commitConstJson}>Apply</button>
                  <button class="mini" onclick={() => (constJson = null)}>Cancel</button>
                </div>
              {:else}
                <button class="mini const-edit" onclick={() => (constJson = { name, text: JSON.stringify(v, null, 2), error: '' })}>Edit as JSON</button>
              {/if}
            </div>
          {/if}
          <button class="mini" title="Remove" onclick={() => editDoc((d) => {
            if (isObj(d.consts)) delete (d.consts as Obj)[name];
            if (isObj(d.consts) && !Object.keys(d.consts).length) delete d.consts;
          })}>×</button>
        </div>
      {/each}
      <div class="row">
        <input class="mono" placeholder="name" bind:value={newConst} />
        <Select value={newConstKind} label="Kind of new constant" options={NEW_CONST_KINDS} onchange={(v) => (newConstKind = String(v))} />
        <button disabled={!identRe.test(newConst) || consts.some(([n]) => n === newConst)} onclick={() => { setDoc(['consts', newConst], makeConst(newConstKind)); newConst = ''; }}>Add</button>
      </div>
      <p class="hint">A value every layer can use by name, such as a tile size. An expression can use params and the constants above it; a typed constant (number, text, bool, color or a list of them) holds a value as it is.</p>
    </section>
    {/if}
    <section class:folded={folds.shut('functions')}>
      {@render head('functions', 'Functions')}
      {#each functions as [name, fn]}
        <div class="effect" data-goto="function:{name}">
          <div class="effect-head">
            {@render nameHead('function', name, `(${argsText(fn.args)})`)}
            <span class="spacer"></span>
            <button class="mini" title="Remove" onclick={() => editDoc((d) => {
              if (isObj(d.functions)) delete (d.functions as Obj)[name];
              if (isObj(d.functions) && !Object.keys(d.functions).length) delete d.functions;
            })}>×</button>
          </div>
          <div class="field-like">
            <span class="lbl">args</span>
            <input class="mono" value={argsText(fn.args)} placeholder="i: number, kind: text" onchange={(e) => setDoc(['functions', name, 'args'], parseArgs(e.currentTarget.value))} />
          </div>
          <div class="field-like">
            <span class="lbl">note</span>
            <input value={typeof fn.note === 'string' ? fn.note : ''} placeholder="What it does, shown on hover" title="Optional description, shown in completion and when you hover a call" onchange={(e) => setDoc(['functions', name, 'note'], e.currentTarget.value.trim() || undefined)} />
          </div>
          <Scope context={() => functionScope(name, fn)}>
            <Field label="expr" kind="expr" value={fn.expr} error={errorAt(['functions', name])} path={pathOf(['functions', name, 'expr'])} onchange={(x) => setDoc(['functions', name, 'expr'], x ?? '0')} />
          </Scope>
        </div>
      {/each}
      <div class="row">
        <input class="mono" placeholder="name" bind:value={newFunction} />
        <button disabled={!identRe.test(newFunction) || functions.some(([n]) => n === newFunction)} onclick={() => { setDoc(['functions', newFunction], { args: { i: 'number' }, expr: 'i * 10' }); newFunction = ''; }}>Add</button>
      </div>
      <p class="hint">A formula with arguments, such as <code>tile_x(i)</code>, that layers call instead of repeating it. Argument types: number, text, bool, color.</p>
    </section>
    <section class:folded={folds.shut('fonts')}>
      <div class="section-head">
        {@render head('fonts', 'Fonts')}
        <span class="spacer"></span>
        <label class="toggle" title="Show a note field on every font, for example to tell 50 fonts apart"><input type="checkbox" checked={fontNotes} onchange={toggleFontNotes} /> Notes</label>
      </div>
      {#each fontEntries as [name, entry]}
        {@const path = fontEntryPath(entry)}
        {@const note = fontEntryNote(entry)}
        {@const face = fontFaces[path]}
        {@const lic = fontLicenses[path]}
        {@const present = fontFiles.includes(path)}
        <div class="effect font-card">
          <div class="effect-head">
            {@render nameHead('font', name, '')}
            <span class="spacer"></span>
            {#if !present}<span class="badge bad" title="This font file is not in the project; the default font is used">missing</span>
            {:else if lic}<span class="badge" title="License file next to the font">{lic}</span>
            {:else}<span class="badge warn" title="No license file next to this font: check its terms before you share the project. Open it in the Fonts window to add one.">no license</span>{/if}
            <button class="mini" title="Remove" aria-label="Remove font {name}" onclick={() => askRemoveFont(name)}>×</button>
          </div>
          <button class="font-preview" title="Show {name} in the Fonts window" style:font-family={face ? `"${face}"` : undefined} onclick={() => onfonts({ path })}>{fontSampleText}</button>
          <div class="field-like">
            <span class="lbl">file</span>
            <Select
              value={path}
              mono
              label="Font file for {name}"
              options={[...(present ? [] : [{ value: path, label: path.split('/').pop(), detail: 'missing' }]), ...fontFiles.map((f) => ({ value: f, label: f.split('/').pop(), sample: fontFaces[f] ? { family: fontFaces[f] as string, text: 'Aa' } : undefined }))]}
              onchange={(v) => setFont(name, String(v), note)} />
          </div>
          {#if fontNotes}
            <div class="field-like">
              <span class="lbl">note</span>
              <input value={note} placeholder="What it is for, shown in the font list" aria-label="Note for {name}" onchange={(e) => setFont(name, path, e.currentTarget.value)} />
            </div>
          {/if}
        </div>
      {/each}
      <div class="row font-actions">
        <button onclick={() => onfonts()}>Browse fonts…</button>
        <button onclick={() => onfonts({ upload: true })}>Upload…</button>
      </div>
      {#if !fontEntries.length}<p class="hint">Text uses the bundled default font until you add one. <b>Browse fonts…</b> previews the fonts in the project and on Google Fonts and adds them here; <b>Upload…</b> adds a .ttf or .otf file from this computer.</p>{/if}
    </section>
    <p class="hint pad">Select a layer on the canvas or in the layer list to edit it, and press Esc or use <b>Design settings</b> at the top to come back here. Drag to move, use the handles to resize, Alt+click to pick the layer underneath, hold Ctrl to move without snapping.</p>
  {/if}
</div>

<style>
  .inspector {
    display: flex;
    flex-direction: column;
  }
  .crumb {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 6px 12px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
    font-size: 12px;
  }
  .crumb .back {
    flex: none;
    padding: 2px 6px;
    border-color: transparent;
    background: none;
    color: var(--accent);
    font-size: 12px;
  }
  .crumb .back:hover {
    background: var(--hover);
    text-decoration: underline;
  }
  .crumb .sep {
    color: var(--muted);
  }
  .crumb .here {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--mono);
  }
  section {
    padding: 10px 12px;
    border-bottom: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  h3 {
    margin: 0 0 2px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  /* A heading folds its section. The button lies over the whole heading. */
  .hd {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: -4px;
  }
  .hdb {
    all: unset;
    display: inline-flex;
    cursor: pointer;
  }
  .hdb::after {
    content: '';
    position: absolute;
    inset: -8px 0 -4px;
  }
  .hall {
    position: relative;
    z-index: 1;
    margin: -4px 0 -4px auto;
  }
  .hd:hover {
    color: var(--fg);
  }
  .hd.shut {
    margin-bottom: 0;
  }
  /* A class, not `:has(.shut)`: with that the browser looked at the whole
     inspector again for every element added to it or removed. */
  section.folded > :global(:not(.hd, .section-head)),
  section.folded > .section-head > :global(:not(.hd)) {
    display: none;
  }
  .field-like {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 8px;
    align-items: center;
  }
  .field-like > input[type='checkbox'] {
    justify-self: start;
  }
  .vb {
    display: flex;
    gap: 4px;
    min-width: 0;
  }
  .vb input {
    flex: 1 1 0;
    width: 0;
    min-width: 0;
  }
  .lbl {
    font-size: 12px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mono {
    font-family: var(--mono);
    font-size: 12px;
  }
  .row {
    display: flex;
    gap: 4px;
  }
  .section-head {
    display: flex;
    align-items: center;
  }
  .toggle {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--muted);
    cursor: pointer;
  }
  .rename {
    flex: 4;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .rename input {
    padding: 1px 6px;
  }
  .rename input[aria-invalid='true'] {
    border-color: var(--err);
  }
  .rename-err {
    color: var(--err);
    font-size: 11px;
  }
  .suffix {
    font-weight: 400;
    color: var(--muted);
  }
  .ghost-icon {
    border-color: transparent;
    background: none;
    color: var(--muted);
    opacity: 0.7;
  }
  .ghost-icon:hover {
    opacity: 1;
    color: var(--fg);
  }
  .font-preview {
    padding: 4px 8px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--bg);
    color: var(--fg);
    font-size: 22px;
    line-height: 1.3;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .font-preview:hover {
    border-color: var(--accent);
  }
  .badge {
    padding: 0 5px;
    border: 1px solid var(--line);
    border-radius: 4px;
    font-size: 11px;
    color: var(--muted);
  }
  .badge.warn {
    border-color: color-mix(in srgb, var(--warn) 50%, var(--line));
    color: var(--warn-text);
  }
  .badge.bad {
    border-color: color-mix(in srgb, var(--err) 50%, var(--line));
    color: var(--err);
  }
  .font-actions > button {
    flex: 1;
  }
  .aa {
    font-weight: 600;
  }
  .row > :global(:first-child) {
    flex: 1;
    min-width: 0;
  }
  .err {
    color: var(--err);
    font-size: 11px;
    padding-left: 92px;
  }
  .probs {
    align-self: flex-start;
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 12px;
    padding: 3px 8px;
    border-radius: 999px;
    border-color: color-mix(in srgb, var(--warn) 50%, var(--line));
    background: color-mix(in srgb, var(--warn) 10%, var(--bg));
  }
  .probs.has-err {
    border-color: color-mix(in srgb, var(--err) 50%, var(--line));
    background: color-mix(in srgb, var(--err) 9%, var(--bg));
  }
  .probs .e,
  .probs .w {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-weight: 600;
  }
  .probs .e {
    color: var(--err);
  }
  .probs .w {
    color: var(--warn-text);
  }
  .probs .go {
    color: var(--muted);
  }
  .const {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px;
    align-items: center;
  }
  .typed {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px;
    align-items: center;
    min-width: 0;
  }
  .typed-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .type-tag {
    font-size: 10px;
    color: var(--muted);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 0 4px;
  }
  .const-summary {
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .const-note {
    padding-left: 92px;
  }
  .const-json {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
  }
  .const-json-err {
    padding-left: 0;
  }
  .const-edit {
    align-self: flex-start;
    margin-left: 92px;
  }
  .points {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .pt {
    display: grid;
    grid-template-columns: 20px 1fr 1fr auto;
    gap: 4px;
    align-items: center;
  }
  .pt input {
    min-width: 0;
  }
  .run {
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .run-head {
    display: grid;
    grid-template-columns: 20px auto 1fr auto;
    gap: 4px;
    align-items: center;
  }
  .run-head input {
    min-width: 0;
  }
  .add-row {
    display: flex;
    gap: 4px;
  }
  .add {
    align-self: flex-start;
    font-size: 12px;
    padding: 2px 8px;
  }
  .effect {
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .effect-head {
    display: flex;
    gap: 4px;
    align-items: center;
    font-size: 12px;
  }
  .spacer {
    flex: 1;
  }
  .mini {
    padding: 1px 6px;
    font-size: 11px;
  }
  .align {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .align button {
    width: 30px;
    height: 26px;
    padding: 0;
  }
  .ignored {
    opacity: 0.4;
  }
  .sub.bad {
    color: var(--err);
  }
  .sub .hint {
    opacity: 0.75;
  }
  .sub {
    font-size: 11px;
    color: var(--muted);
    margin: 4px 0 0;
  }
  .hint {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
  .pad {
    padding: 10px 12px;
  }
  .component-note :global(svg),
  .component-part :global(svg) {
    display: inline-block;
    vertical-align: -2px;
    margin: 0 2px 0 0;
    color: var(--component);
  }
  .component-part {
    font-size: 12px;
    margin: 6px 0 0;
    padding: 6px 8px;
    border-left: 2px solid var(--component);
    background: color-mix(in srgb, var(--component) 8%, transparent);
  }
  .component-note {
    border: 1px solid var(--component);
    border-radius: 6px;
    padding: 8px 10px;
    margin: 4px 0 8px;
    font-size: 12px;
  }
  .component-note p {
    margin: 0 0 6px;
  }
  .component-note code {
    word-break: break-all;
  }
  .link-btn {
    height: 22px;
    padding: 0 8px;
    font-size: 12px;
  }
</style>
