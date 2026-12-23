// Main-thread client for the render worker, plus the shapes the core returns.

import type { Budget } from "./budget";
import type { Placed } from "./design";
import { joinDiagnostics } from "./diagnostics";
import type { PrintRequest } from "./exportPlan";
import type { EvalResult } from "./expr/live";
import { Ahead, type CardRequest, RenderPool } from "./pool";

export type Severity = "error" | "warning" | "hint";

export type Diagnostic = {
	severity: Severity;
	code: number;
	file: string;
	path: string;
	line: number;
	col: number;
	span: [number, number];
	message: string;
	hint: string | null;
	card: string | null;
};

export type ParamType =
	| "number"
	| "integer"
	| "text"
	| "bool"
	| "color"
	| "enum"
	| "image"
	| "list";

export type Param = {
	name: string;
	type: ParamType;
	required: boolean;
	default?: unknown;
	min?: number;
	max?: number;
	max_length?: number;
	label?: string;
	note?: string;
	/** Editor section (docs: site/content/docs/params.md). */
	group?: string;
	options?: string[];
	/** List item fields: name → type (`enum` for enum fields). */
	item?: Record<string, string>;
	/** List item fields with their options and defaults. */
	item_defs?: Record<string, ItemField>;
};

export type ItemField = { type: string; options?: string[]; default?: unknown };

/** A card's own canvas values (`_width`, `_height`, `_dpi`, `_bleed` in card data). */
export type CardCanvas = {
	width?: number;
	height?: number;
	dpi?: number;
	bleed?: number;
};

export type CardInfo = {
	id: string;
	values: Record<string, unknown>;
	/** Only a card that sets its own canvas has this; the rest inherit the design's. */
	canvas?: CardCanvas;
};

export type SetInfo = {
	name: string;
	/** Its `title` in yoshida.json, a name for people, or null. */
	title?: string | null;
	design: string;
	design_name: string;
	/** The set's group in pickers: its manifest `group`, else the design name. */
	group: string;
	cards_file: string | null;
	ok: boolean;
	/**
	 * Its sheet in yoshida.json (`last`: "none", "blank", "back" or
	 * "card:ID") and its back ("SET" or "SET:ID"); null without (older
	 * cores leave them out).
	 */
	sheet?: { cols: number; rows: number; last: string } | null;
	back?: string | null;
	params: Param[];
	cards: CardInfo[];
};

export type ProjectInfo = { name: string; sets: SetInfo[] };

/** A component file of the project, from the `check` op. */
export type ComponentSummary = {
	path: string;
	name: string;
	/** False when it has errors on its own (it uses names of the design that includes it). */
	ok: boolean;
	params: Param[];
	/** Names of the functions and fonts it brings. */
	functions: string[];
	fonts: string[];
};

export type CheckResult = {
	diagnostics: Diagnostic[];
	project: ProjectInfo;
	/** Every *.component.json, sorted by path (cores before 0.10 leave it out). */
	components?: ComponentSummary[];
};

/**
 * How a component is shown on its own (set name "component:<path>"): the
 * size of the empty card and the params' values (left out: the defaults).
 */
export type ComponentPreview = {
	width: number;
	height: number;
	values: Record<string, unknown>;
};

/** The set name that shows a component file on its own. */
export const componentSetName = (path: string) => `component:${path}`;

export type RenderResult = {
	/** Size of the bitmap in `bin`; smaller than the canvas for a proxy render. */
	width: number;
	height: number;
	/** Size of the canvas the design describes. */
	canvas_width?: number;
	canvas_height?: number;
	/** canvas.dpi times the scale; 0 when the design has no dpi. */
	dpi?: number;
	/** canvas.bleed times the scale, in bitmap pixels. */
	bleed?: number;
	diagnostics: Diagnostic[];
	missing_urls: string[];
	/** Layer bounds, when the request asked for `layout`. */
	layout?: Placed[];
	bin: Uint8Array;
};

/**
 * The render time: `now` is the UTC instant (`YYYY-MM-DDTHH:MM:SSZ`) and the
 * core derives render.date and render.time from it, with the project's
 * utc_offset. `date` is the local date of the same instant, for older cores.
 */
export type Clock = { date: string; now: string };

/** The clock at `at` (default: now). Compute once per export, per preview render. */
export function renderClock(at: Date = new Date()): Clock {
	const p2 = (n: number) => String(n).padStart(2, "0");
	const date = `${String(at.getFullYear()).padStart(4, "0")}-${p2(at.getMonth() + 1)}-${p2(at.getDate())}`;
	// Seconds precision, no milliseconds.
	const now = `${at.toISOString().slice(0, 19)}Z`;
	return { date, now };
}

export type RenderArgs = {
	set: string;
	card: number;
	date: string;
	now: string;
	preview: boolean;
	/** "jpg": a JPEG file from the core's encoder, as `yoshida render --jpg` writes it. */
	format: "rgba" | "png" | "png16" | "jpg" | "page";
	/** "page" (a page of a PDF, for `pdfPage`): with crop marks. */
	crop_marks?: boolean;
	/** "page": drawn as vectors (`scale` as for `svg`). */
	vector?: boolean;
	/** "page" with `vector`: for a print layout. */
	print?: boolean;
	layout?: boolean;
	/**
	 * Bitmap pixels per canvas pixel: below 1 a proxy render for the
	 * preview, above 1 a larger export (each side at most 10000 pixels).
	 */
	scale?: number;
	/** PNG deflate level. */
	compression?: "fast" | "default" | "smallest";
	/** JPEG quality, 1 to 100 (default 90). */
	quality?: number;
	/** JPEG: the opaque color (`#rrggbb`) under transparent pixels (default white). */
	background?: string;
	/** Draw only these layer ids (and what is inside them), without the background. */
	only?: string[];
	/** Draw everything but these layer ids. */
	except?: string[];
	/** For a component set ("component:<path>"). */
	component_preview?: ComponentPreview;
	/** A language of the project: the card with the texts of lang/<code>.strings.json. */
	lang?: string;
};

/** A project's languages in yoshida.json. */
export type Languages = { source: string; targets: string[] };

/** One text the strings file of a language can translate (the `strings` op). */
export type StringEntry = {
	kind: "card" | "design";
	/** Where the string goes: cards → file → card → key, or designs → file → key. */
	file: string;
	card: string | null;
	key: string;
	/**
	 * A list item's key (its first text field), under which its strings can
	 * be written instead of the index: `steps.<item_key>.name`. Null for
	 * other texts and items without a key.
	 */
	item_key: string | null;
	/** The text in the source language (a design text: the template as written). */
	source: string;
	/** The string of the strings file; null when it has none. */
	text: string | null;
	/** False for a text without letters, which needs no string. */
	needed: boolean;
	/** Where the source text is written. */
	at: { file: string; path: string };
	set: string;
	/** The card (card texts) or the layer (design texts). */
	index: number;
};

export type StringsResult = {
	languages: Languages | null;
	lang: string | null;
	file: string | null;
	entries: StringEntry[];
	diagnostics: Diagnostic[];
};

/** A file whose name the core gives (the `names` op): a card, or without `card` a whole set. */
export type NamedFile = {
	set: string;
	card?: number;
	ext: string;
	/** Which of a set's several sheets, from 1. */
	sheet?: number;
	/** The language it is in: a folder of that name, unless the template has {lang}. */
	lang?: string;
};

/** The problems only a language has for one card, per language (the `check_langs` op). */
export type LangsResult = {
	langs: { lang: string; diagnostics: Diagnostic[] }[];
};

export type NamesResult = {
	/** One path below the output folder per file. */
	names: string[];
	/** Which come from a template (`output_name`), not from the default names. */
	custom: boolean[];
	/** A wrong template, or two files of one name. */
	problem: { message: string; hint: string | null } | null;
};

/** The file type of a sheet, with the quality (1 to 100) and the `#rrggbb` background of a JPEG or WebP. */
export type SheetFile = {
	format: "png" | "jpg" | "webp";
	quality?: number;
	background?: string;
};

export type SvgArgs = {
	set: string;
	card: number;
	date: string;
	now: string;
	/** Pixels per canvas pixel for the parts that stay pixels (1 to 4, default 2). */
	scale?: number;
	component_preview?: ComponentPreview;
	/** As for `render`. */
	lang?: string;
};

export type SvgResult = {
	/** The card's size in canvas pixels. */
	width: number;
	height: number;
	diagnostics: Diagnostic[];
	missing_urls: string[];
	/** The SVG file; empty when nothing could be drawn. */
	bin: Uint8Array;
};

/** A name an expression can use, with its type (`number`, `list`, ...). */
export type ScopeSymbol = {
	name: string;
	type: string;
	/** Params: the param type (`enum`, `integer`, ...) and enum options. */
	kind?: string;
	options?: string[];
	/** Lists and list items: their fields. */
	fields?: { name: string; type: string; options?: string[] }[];
	/**
	 * A typed list constant of plain values: its one field (`value`) is the
	 * item itself, so `x[i]`, `last(x)` and loop names over it are values of
	 * that type, with no fields.
	 */
	bare?: boolean;
};

/** What one expression field can use, from the core (`scope` op). */
export type ScopeResult = {
	/** The type the field needs; null for any. */
	want: string | null;
	template: boolean;
	axis: "none" | "x" | "y";
	units: boolean;
	builtins: boolean;
	/** False where layer references are not allowed (constants, functions). */
	layers: boolean;
	params: ScopeSymbol[];
	consts: ScopeSymbol[];
	functions: { name: string; args: ScopeSymbol[]; ret: string | null }[];
	locals: ScopeSymbol[];
	/** ok: `@id` works; index: needs `@id[i]`; none: cannot be referenced here. */
	layer_refs: { id: string; kind: string; ref: "ok" | "index" | "none" }[];
};

/** The core's size limits; null is unlimited. Images are in megapixels. */
export type BarcodeRequest = {
	format: string;
	text: string;
	check?: string;
	level?: string;
	mode?: string;
	ecc?: number;
	modules?: boolean;
};

export type BarcodeInfo =
	| {
			ok: true;
			format: string;
			/** Modules across and down (1 down for bars). */
			w: number;
			h: number;
			normalized: string;
			check_digit: string | null;
			note: string;
			version: number;
			capacity: number;
			modules?: string;
	  }
	| { ok: false; code: number; message: string; hint: string | null };

export type CoreLimits = {
	layers?: number | null;
	repeat?: number | null;
	canvas?: number | null;
	image_mp?: number | null;
	set_cards?: number | null;
};

/** The cards of one part of a card check. */
const CHECK_CARDS = 16;

export class Engine {
	private worker: Worker;
	private nextId = 1;
	private pending = new Map<
		number,
		{
			resolve: (v: unknown) => void;
			reject: (e: Error) => void;
			progress?: (p: number) => void;
		}
	>();
	version = "";
	/** "dev" for a preview build from the dev branch, empty for a release build. */
	channel = "";
	/** The cards of the last check, to guess which pictures one draws. */
	private cards = new Map<string, CardInfo[]>();
	/** Render workers for what can wait (pool.ts); off with one core. */
	private pool = new RenderPool({
		previewBusy: () => this.pending.size > 0,
		fallback: (msg) => this.call(msg),
		valuesOf: (set, card) => this.cards.get(set)?.[card]?.values,
	});

	constructor() {
		this.worker = new Worker(new URL("./worker.ts", import.meta.url), {
			type: "module",
		});
		this.worker.onmessage = (e) => {
			const { id, ok, result, error, progress } = e.data;
			const p = this.pending.get(id);
			if (!p) return;
			if (progress !== undefined) {
				p.progress?.(progress);
				return;
			}
			this.pending.delete(id);
			if (ok) p.resolve(result);
			else p.reject(new Error(error));
			if (!this.pending.size) this.pool.pump();
		};
	}

	/** How many cores and how much memory background renders may use. */
	setBudget(b: Budget) {
		this.pool.setBudget(b);
	}

	/** How many cards to ask for at a time with `background`. */
	get lanes() {
		return this.pool.size;
	}

	/** Whether background renders have workers of their own, so the preview never waits for one. */
	get parallel() {
		return this.pool.on;
	}

	/** One card drawn beside the preview, where there is more than one core for it. */
	private card<T>(msg: CardRequest, group?: object): Promise<T> {
		return this.pool.on ? this.pool.run<T>(msg, group) : this.call<T>(msg);
	}

	/** Like `render`, for what can wait: not the preview. */
	background(args: RenderArgs) {
		return this.card<RenderResult>({ op: "render", args });
	}

	/** Like `background`, answered with a small WebP file of this quality (`blob`; null when nothing was drawn). */
	picture(args: Omit<RenderArgs, "format">, quality = 0.85) {
		return this.card<RenderResult & { blob: Blob | null }>({
			op: "render",
			args: { ...args, format: "rgba" },
			picture: quality,
		});
	}

	/**
	 * The cards of an export, drawn a few ahead on the render workers and
	 * answered in the order asked (`Ahead`), whichever is done first.
	 */
	ahead<T = RenderResult & { files?: Uint8Array[] }>(list: CardRequest[]) {
		const group = {};
		return new Ahead<T>(
			list.map((msg) => () => this.card<T>(msg, group)),
			() => this.lanes,
			() => this.pool.drop(group),
		);
	}

	private call<T>(
		msg: object,
		transfer: Transferable[] = [],
		progress?: (p: number) => void,
	): Promise<T> {
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, {
				resolve: resolve as (v: unknown) => void,
				reject,
				progress,
			});
			this.worker.postMessage({ id, ...msg }, transfer);
		});
	}

	async init(): Promise<void> {
		const info = await this.call<{
			version: string;
			channel?: string;
			module?: WebAssembly.Module;
		}>({
			op: "init",
			url: new URL("yoshida.wasm", document.baseURI).href,
		});
		this.version = info.version;
		this.channel = info.channel ?? "";
		this.pool.module = info.module ?? null;
	}

	/**
	 * Raises the core's limits to what the server that hosts the editor allows
	 * (the "limits" of its /api/capabilities; null means unlimited). Returns
	 * the limits now in force.
	 */
	async setLimits(limits: CoreLimits): Promise<CoreLimits> {
		const r = await this.call<{ limits: CoreLimits }>({ op: "limits", limits });
		this.pool.setLimits(limits);
		return r.limits;
	}

	setFiles(files: Map<string, Uint8Array>) {
		this.pool.setFiles(files);
		// Copies, so the caller keeps its buffers.
		return this.call<null>({
			op: "files",
			files: [...files].map(([p, d]) => [p, d.slice()]),
		});
	}

	put(path: string, data: Uint8Array) {
		this.pool.put(path, data);
		return this.call<null>({ op: "put", path, data: data.slice() });
	}

	remove(path: string) {
		this.pool.remove(path);
		return this.call<null>({ op: "remove", path });
	}

	async check(lang?: string) {
		const r = await this.call<CheckResult>({ op: "check", lang });
		this.cards = new Map(r.project?.sets.map((s) => [s.name, s.cards]));
		// Item fields come as "text" or { type, options, default }.
		for (const s of [...(r.project?.sets ?? []), ...(r.components ?? [])])
			for (const p of s.params) {
				if (!p.item) continue;
				const raw = p.item as Record<string, unknown>;
				const defs: Record<string, ItemField> = {};
				const types: Record<string, string> = {};
				for (const [k, v] of Object.entries(raw)) {
					defs[k] =
						v && typeof v === "object" ? (v as ItemField) : { type: String(v) };
					types[k] = defs[k].type;
				}
				p.item = types;
				p.item_defs = defs;
			}
		return r;
	}

	/**
	 * Every card of a set evaluated without drawing: errors that depend on
	 * card data. With `lang`, in that language. A few cards at a time, on the
	 * render workers where there are some, so neither the preview nor other
	 * cards wait for a whole set; `ms` is the time they took together.
	 * `signal` drops the parts not started (an AbortError).
	 */
	async checkCards(
		set: string,
		clock: Clock,
		lang?: string,
		signal?: AbortSignal,
	) {
		// The last part has no end: cards may have been added since the check.
		const n = this.cards.get(set)?.length ?? 0;
		const parts: CardRequest[] = [];
		for (let card = 0; card === 0 || card < n; card += CHECK_CARDS)
			parts.push({
				op: "checkCards",
				later: true,
				args: {
					set,
					...clock,
					...(lang ? { lang } : {}),
					card,
					from: card,
					...(card + CHECK_CARDS < n ? { to: card + CHECK_CARDS } : {}),
				},
			});
		const answers = this.ahead<{ diagnostics: Diagnostic[]; ms: number }>(
			parts,
		);
		const lists: Diagnostic[][] = [];
		let ms = 0;
		const stop = () => answers.stop();
		signal?.addEventListener("abort", stop);
		try {
			for (const _ of parts) {
				const r = await answers.next();
				lists.push(r.diagnostics);
				ms += r.ms;
			}
		} finally {
			stop();
			signal?.removeEventListener("abort", stop);
		}
		return { diagnostics: joinDiagnostics(lists), ms };
	}

	/**
	 * Every text of the project a strings file can translate, with its
	 * string in `lang` (none: every text is null), for the Translate stage.
	 */
	strings(lang?: string) {
		return this.call<StringsResult>({ op: "strings", lang });
	}

	/**
	 * The paths of exported files, as `yoshida render` names them.
	 * `template` stands in for the project's `output_name` ("" for the
	 * default names); files in `lang` go into a folder of that name unless
	 * the template has {lang}.
	 */
	names(files: NamedFile[], template?: string, lang?: string) {
		return this.call<NamesResult>({
			op: "names",
			args: {
				files,
				...(template === undefined ? {} : { output_name: template }),
				...(lang ? { lang, folder: true } : {}),
			},
		});
	}

	/**
	 * What a barcode of `format` makes of `text`: its size, the text as
	 * encoded (check digit added) or the problem with it. `modules` adds the
	 * grid as a string of 0 and 1, row by row, for previews.
	 */
	barcode(req: BarcodeRequest): Promise<BarcodeInfo> {
		return this.call<BarcodeInfo>({ op: "barcode", ...req });
	}

	/**
	 * What the expression field at JSON pointer `path` of the set's design can
	 * use; null when there is no such field (or the design does not load).
	 */
	scope(
		set: string,
		path: string,
		preview?: ComponentPreview,
	): Promise<ScopeResult | null> {
		return this.call<ScopeResult>({
			op: "scope",
			set,
			path,
			component_preview: preview,
		}).catch(() => null);
	}

	/**
	 * Evaluates `src` in place of the field at `path` while rendering card
	 * `card` (without drawing); null when there is no such field.
	 */
	eval(
		set: string,
		path: string,
		src: string,
		card: number,
		clock: Clock,
		preview?: ComponentPreview,
	): Promise<EvalResult | null> {
		return this.call<EvalResult>({
			op: "eval",
			set,
			path,
			src,
			card,
			...clock,
			component_preview: preview,
		}).catch(() => null);
	}

	/**
	 * Every card of a set as one PDF, one page per card. `progress` gets the
	 * number of cards rendered so far. With `vector` the pages are drawn as
	 * vectors instead of images (`scale` as for `svg`).
	 */
	async pdf(
		set: string,
		clock: Clock,
		cropMarks: boolean,
		cards: number,
		progress?: (done: number) => void,
		vector?: { scale?: number },
		lang?: string,
	): Promise<{ pages: number; diagnostics: Diagnostic[]; bin: Uint8Array }> {
		if (vector && this.parallel) {
			// The pages are made on the render workers and put together here.
			const shared = {
				set,
				...clock,
				crop_marks: cropMarks,
				vector: true,
				scale: vector.scale,
				lang,
			};
			const pages = this.ahead<RenderResult>(
				Array.from({ length: cards }, (_, card) => ({
					op: "render" as const,
					args: { ...shared, card, format: "page" },
				})),
			);
			// Problems in the design come back with every page; keep one of each.
			const problems = new Map<string, Diagnostic>();
			try {
				await this.pdfBegin();
				for (let card = 0; card < cards; card++) {
					const page = await pages.next();
					for (const d of page.diagnostics) problems.set(JSON.stringify(d), d);
					if (page.bin.length)
						await this.pdfPage({ ...shared, card }, page.bin);
					progress?.(card + 1);
				}
			} catch (e) {
				pages.stop();
				await this.pdfFinish().catch(() => {});
				throw e;
			}
			const r = await this.pdfFinish();
			return { ...r, diagnostics: [...problems.values()] };
		}
		return this.call<{
			pages: number;
			diagnostics: Diagnostic[];
			bin: Uint8Array;
		}>(
			{
				op: "pdf",
				set,
				...clock,
				crop_marks: cropMarks,
				cards,
				vector: vector !== undefined,
				scale: vector?.scale,
				lang,
			},
			[],
			progress,
		);
	}

	render(args: RenderArgs) {
		return this.call<RenderResult>({ op: "render", args });
	}

	/**
	 * Renders one card once and encodes it with the browser's encoders, one
	 * file per entry of `encodings`: WebP, which the core has no encoder for
	 * in the browser (JPEG comes from the core: `render` with "jpg").
	 */
	encode(
		args: Omit<RenderArgs, "format">,
		encodings: {
			type: "image/jpeg" | "image/webp";
			quality: number;
			background?: string;
		}[],
	) {
		return this.call<RenderResult & { files: Uint8Array[] }>({
			op: "encode",
			args,
			encodings,
		});
	}

	/**
	 * A PDF built one page per call (pdfBegin, pdfPage per card, pdfFinish),
	 * so an export can stop between cards. With `print` the cards go side by
	 * side on pages of a paper size instead (`yoshida render --pdf --page`),
	 * and `pdfBack` before the cards adds a page of backs after each page.
	 */
	pdfBegin(print?: PrintRequest) {
		return this.call<{ pages: number }>({ op: "pdfBegin", print });
	}

	/** The card shown behind every card of a print layout. */
	pdfBack(args: {
		set: string;
		card: number;
		date: string;
		now: string;
		scale?: number;
		vector?: boolean;
		lang?: string;
	}) {
		return this.call<{ back: boolean; diagnostics: Diagnostic[] }>({
			op: "pdfBack",
			args,
		});
	}

	/** `prepared`: the card already drawn by `ahead` as a "page" (with its crop marks). */
	pdfPage(
		args: {
			set: string;
			card: number;
			date: string;
			now: string;
			crop_marks: boolean;
			/**
			 * Pixels per canvas pixel: of the page image (default 1), or with
			 * `vector` of the parts that stay pixels (default 2).
			 */
			scale?: number;
			/** Draw the page as vectors instead of as an image. */
			vector?: boolean;
			lang?: string;
		},
		prepared?: Uint8Array,
	) {
		return this.call<{
			pages: number;
			diagnostics: Diagnostic[];
			/** Print layout: cards placed so far, and false for a card of another size than the first. */
			cards?: number;
			fits?: boolean;
		}>(
			{
				op: "pdfPage",
				args,
				prepared,
			},
			prepared && [prepared.buffer],
		);
	}

	pdfFinish() {
		return this.call<{
			pages: number;
			/** The print layout's grid (0 without one). */
			cols: number;
			rows: number;
			bin: Uint8Array;
		}>({ op: "pdfFinish" });
	}

	/**
	 * A sheet: the cards tiled left to right, top to bottom into one PNG,
	 * JPEG or WebP (sheetBegin, sheetCard per card, sheetFinish). A set with
	 * more cards than one sheet holds begins again for the next sheet.
	 * `slot` puts a card into that cell instead of the next free one (the
	 * kept last cell).
	 */
	sheetBegin(cols: number, rows: number) {
		return this.call<{ cards: number }>({ op: "sheetBegin", cols, rows });
	}

	/** `prepared`: the card's RGBA pixels, already drawn by `ahead`. */
	sheetCard(
		args: {
			set: string;
			card: number;
			date: string;
			now: string;
			/** Pixels per canvas pixel (default 1). */
			scale?: number;
			/** The cell, 0 to cols * rows - 1; the next free cell when left out. */
			slot?: number;
			lang?: string;
			/** With `prepared`: the size and the dpi of its render. */
			width?: number;
			height?: number;
			dpi?: number;
		},
		prepared?: Uint8Array,
	) {
		return this.call<{
			/** Cards placed in order (not those put into a `slot`). */
			cards: number;
			/** Every filled cell. */
			filled?: number;
			/** Every cell is taken. */
			full: boolean;
			diagnostics: Diagnostic[];
		}>({ op: "sheetCard", args, prepared }, prepared && [prepared.buffer]);
	}

	/**
	 * The sheet as a file: PNG by default; JPEG from the core's encoder;
	 * WebP from the browser's (its quality 100 is lossless only where the
	 * browser writes lossless WebP), over `background` when one is given.
	 */
	sheetFinish(file?: SheetFile) {
		return this.call<{
			cards: number;
			filled?: number;
			width: number;
			height: number;
			bin: Uint8Array;
		}>({ op: "sheetFinish", file });
	}

	/** One card as a vector SVG file. */
	svg(args: SvgArgs) {
		return this.call<SvgResult>({ op: "svg", args });
	}

	/**
	 * Times the render of some cards of a set in the worker (nothing but the
	 * times comes back): `times` per card with warm caches, `cold` the first
	 * render of each, the largest bitmap and the engine's memory afterwards
	 * (it never shrinks, so it is the most any request needed so far).
	 * `failed` cards drew no bitmap and are left out of the times.
	 */
	measure(args: Omit<RenderArgs, "card">, cards: number[]) {
		return this.call<{
			times: number[];
			cold: number[];
			width: number;
			height: number;
			errors: number;
			failed: number;
			memory: number;
		}>({ op: "measure", args, cards });
	}

	renderAll(
		args: Omit<RenderArgs, "card">,
		ids: string[],
		progress?: (p: number) => void,
	) {
		return this.call<{
			files: { id: string; png: Uint8Array }[];
			diagnostics: Diagnostic[];
		}>({ op: "renderAll", args, ids }, [], progress);
	}
}
