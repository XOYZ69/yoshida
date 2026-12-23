// How big a project is: files and bytes by kind, designs with their layers
// and cards, asset files no file names, and the arithmetic of the render
// cost measured per design. Pure functions over the project's files.
import type { SetInfo } from "../engine";
import { type FileType, fileType } from "../filetypes.ts";
import { parseCsv, textOf } from "../project.ts";

type Files = Map<string, Uint8Array>;

// The folder marker of the Files tab (paths.ts, which tests cannot import).
const isKeep = (p: string) => p === ".keep" || p.endsWith("/.keep");

export type KindRow = {
	kind: FileType;
	label: string;
	files: number;
	bytes: number;
};

export const KIND_LABEL: Record<FileType, string> = {
	design: "Designs",
	component: "Components",
	cards: "Card data",
	json: "Other JSON",
	font: "Fonts",
	markdown: "Markdown",
	pdf: "PDF",
	text: "Text",
	image: "Images",
	file: "Other",
};

/** Files and bytes per kind, the biggest first, and the totals. */
export function filesByKind(files: Files): {
	rows: KindRow[];
	files: number;
	bytes: number;
} {
	const by = new Map<FileType, KindRow>();
	let n = 0;
	let bytes = 0;
	for (const [path, data] of files) {
		if (isKeep(path)) continue;
		const kind = fileType(path);
		const r = by.get(kind) ?? {
			kind,
			label: KIND_LABEL[kind],
			files: 0,
			bytes: 0,
		};
		r.files++;
		r.bytes += data.length;
		by.set(kind, r);
		n++;
		bytes += data.length;
	}
	return {
		rows: [...by.values()].sort(
			(a, b) => b.bytes - a.bytes || a.label.localeCompare(b.label),
		),
		files: n,
		bytes,
	};
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
	!!v && typeof v === "object" && !Array.isArray(v);

function parse(text: string | undefined): unknown {
	if (text === undefined) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/**
 * Layers of a design as written, and with every include counted as the
 * layers of its component (each time it is included; a cycle or a missing
 * component counts as the bare group). Repeats are not multiplied: how
 * often a repeat runs depends on the card.
 */
export function layerCounts(
	doc: unknown,
	read: (path: string) => string | undefined,
): { written: number; expanded: number; includes: string[] } {
	const memo = new Map<string, number>();
	const includes = new Set<string>();
	const count = (
		layers: unknown,
		stack: string[],
		own: { n: number } | null,
	): number => {
		if (!Array.isArray(layers)) return 0;
		let total = 0;
		for (const l of layers) {
			if (!isObj(l)) continue;
			total++;
			if (own) own.n++;
			const inc = typeof l.include === "string" ? l.include : null;
			if (inc && !Array.isArray(l.layers)) {
				includes.add(inc);
				total += component(inc, stack);
			} else total += count(l.layers, stack, own);
		}
		return total;
	};
	const component = (path: string, stack: string[]): number => {
		if (stack.includes(path)) return 0;
		const hit = memo.get(path);
		if (hit !== undefined) return hit;
		const c = parse(read(path));
		const n = isObj(c) ? count(c.layers, [...stack, path], null) : 0;
		memo.set(path, n);
		return n;
	};
	const own = { n: 0 };
	const expanded = isObj(doc) ? count(doc.layers, [], own) : 0;
	return { written: own.n, expanded, includes: [...includes].sort() };
}

export type DesignStat = {
	design: string;
	name: string;
	sets: string[];
	/** The set measured for the render cost: the one with the most cards. */
	sample: string;
	cards: number;
	params: number;
	layers: number;
	expanded: number;
	components: number;
	/** The canvas size as written; null when it is an expression. */
	width: number | null;
	height: number | null;
	bytes: number;
};

/** Every design used by a set, in order of its first set. */
export function designStats(
	sets: SetInfo[],
	read: (path: string) => string | undefined,
	size: (path: string) => number,
): DesignStat[] {
	const by = new Map<string, DesignStat>();
	const most = new Map<string, number>();
	for (const s of sets) {
		let d = by.get(s.design);
		if (!d) {
			const doc = parse(read(s.design));
			const lc = layerCounts(doc, read);
			const canvas = isObj(doc) && isObj(doc.canvas) ? doc.canvas : {};
			d = {
				design: s.design,
				name: s.design_name,
				sets: [],
				sample: s.name,
				cards: 0,
				params: s.params.length,
				layers: lc.written,
				expanded: lc.expanded,
				components: lc.includes.length,
				width: typeof canvas.width === "number" ? canvas.width : null,
				height: typeof canvas.height === "number" ? canvas.height : null,
				bytes: size(s.design),
			};
			by.set(s.design, d);
			most.set(s.design, -1);
		}
		d.sets.push(s.name);
		d.cards += s.cards.length;
		if (s.cards.length > (most.get(s.design) ?? -1)) {
			most.set(s.design, s.cards.length);
			d.sample = s.name;
		}
	}
	return [...by.values()];
}

/** Files that other files may name: images, fonts, components and definitions files. */
export const isAsset = (path: string) => {
	const k = fileType(path);
	return (
		k === "image" ||
		k === "font" ||
		k === "component" ||
		/\.defs\.json$/i.test(path)
	);
};

export type AssetUse = {
	path: string;
	kind: FileType;
	bytes: number;
	/** Files that name it exactly or by an icon pattern. */
	files: number;
	/** A path built in an expression (`{...}` parts) may name it. */
	maybe: boolean;
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A pattern for a path with `*` (icons) or `{...}` parts; null when nothing in it is fixed. */
export function pathPattern(s: string): RegExp | null {
	if (s.includes("{")) {
		const parts = s.split(/\{[^{}]*\}/);
		if (
			!parts.join("").includes("/") &&
			!/\.[a-z0-9]+$/i.test(parts.join(""))
		) {
			// "{'assets/art/' + id + '.png'}": a quoted folder inside the expression.
			const lit = [...s.matchAll(/'([^']*\/[^']*)'|"([^"]*\/[^"]*)"/g)].map(
				(m) => m[1] ?? m[2],
			);
			return lit.length ? new RegExp(`^${esc(lit[0])}`, "i") : null;
		}
		return new RegExp(
			`^${parts.map((p) => p.split("*").map(esc).join("[^/]*")).join(".+")}$`,
			"i",
		);
	}
	if (s.includes("*"))
		return new RegExp(`^${s.split("*").map(esc).join("[^/]*")}$`);
	return null;
}

function strings(path: string, data: Uint8Array, out: (s: string) => void) {
	const text = textOf(data);
	if (/\.csv$/i.test(path)) {
		for (const row of parseCsv(text)) for (const c of row) out(c);
		return;
	}
	const walk = (v: unknown) => {
		if (typeof v === "string") out(v);
		else if (Array.isArray(v)) for (const x of v) walk(x);
		else if (isObj(v)) for (const x of Object.values(v)) walk(x);
	};
	walk(parse(text));
}

/**
 * Every asset file with how many JSON and CSV files name it: exactly, or
 * by an icon pattern (`assets/icons/*.svg`). One that no file names but a
 * path with `{...}` parts could build is `maybe` used.
 */
export function assetUse(files: Files): AssetUse[] {
	const assets = [...files.keys()].filter((p) => !isKeep(p) && isAsset(p));
	const uses = new Map<string, Set<string>>(assets.map((p) => [p, new Set()]));
	const patterns = new Map<
		string,
		{ re: RegExp; exact: boolean; file: string }
	>();
	for (const [path, data] of files) {
		if (!/\.(json|csv)$/i.test(path)) continue;
		strings(path, data, (s) => {
			const u = uses.get(s);
			if (u) {
				u.add(path);
				return;
			}
			if (s.length > 300 || !(s.includes("*") || s.includes("{"))) return;
			const key = `${path}\n${s}`;
			if (patterns.has(key)) return;
			const re = pathPattern(s);
			if (re) patterns.set(key, { re, exact: !s.includes("{"), file: path });
		});
	}
	const pats = [...patterns.values()];
	return assets.map((path) => {
		const u = uses.get(path)!;
		let maybe = false;
		for (const p of pats)
			if (p.re.test(path)) {
				if (p.exact) u.add(p.file);
				else maybe = true;
			}
		return {
			path,
			kind: fileType(path),
			bytes: files.get(path)?.length ?? 0,
			files: u.size,
			maybe: !u.size && maybe,
		};
	});
}

export function median(xs: number[]): number {
	if (!xs.length) return 0;
	const s = [...xs].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** A render cost measured on a few cards, and what the whole set would take. */
export type Cost = {
	/** Milliseconds per card: the median and the slowest of the measured cards. */
	median: number;
	max: number;
	/** The median times the cards of the design's sets. */
	estimate: number;
	measured: number;
};

export function costOf(times: number[], cards: number): Cost {
	const m = median(times);
	return {
		median: m,
		max: times.length ? Math.max(...times) : 0,
		estimate: m * cards,
		measured: times.length,
	};
}

/** Up to `n` card positions spread over a set: first, last and between. */
export function samplePositions(count: number, n = 3): number[] {
	if (count <= 0) return [];
	if (count <= n) return Array.from({ length: count }, (_, i) => i);
	const out = new Set<number>();
	for (let i = 0; i < n; i++) out.add(Math.round((i * (count - 1)) / (n - 1)));
	return [...out];
}

export function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
	if (n < 1024 ** 3)
		return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
	return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function formatMs(ms: number): string {
	if (ms < 1) return "<1 ms";
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
	const m = Math.floor(ms / 60000);
	return `${m} min ${Math.round((ms % 60000) / 1000)} s`;
}
