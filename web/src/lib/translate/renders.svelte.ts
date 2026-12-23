// The Translate stage's pictures: a card in the source language and in the
// others, rendered in the worker one at a time while the editor is idle,
// and kept, so another layout, another language or a card seen before
// shows at once. A picture is made again only when something it is drawn
// from changed: a string of one language redraws that language alone.
import type { Diagnostic, Engine, RenderResult } from "../engine";
import { renderClock } from "../engine";
import type { Files } from "../project";
import { QA_FILE } from "../qa";
import { stringsPath } from "./strings";

/** The most pixels kept, in bytes (four a pixel). */
const CAP = 64 * 1024 * 1024;
/** Wait for the layout to settle (a panel being dragged) before rendering. */
const SETTLE_MS = 60;
const RETRY_MS = 120;

/** A card in a language; `lang` empty: the source. */
export type Ask = {
	set: string;
	card: number;
	id: string;
	lang: string;
	/** Bitmap pixels per canvas pixel it needs. */
	scale: number;
	/** The card sets a canvas of its own, which says nothing about the set's. */
	ownCanvas: boolean;
};

export type Pic = {
	/** What it was drawn from. */
	key: string;
	scale: number;
	img: ImageData | null;
	diagnostics: Diagnostic[];
	layout: NonNullable<RenderResult["layout"]>;
	/** Why nothing was drawn. */
	failed: string;
};

const ids = new WeakMap<Uint8Array, number>();
let nextId = 1;
function idOf(d: Uint8Array | undefined) {
	if (!d) return 0;
	let id = ids.get(d);
	if (id === undefined) {
		id = nextId++;
		ids.set(d, id);
	}
	return id;
}

const shared = new WeakMap<Files, string>();
/** The files every language's picture can read, as one string: all but the strings, reviews and notes. */
function sharedKey(files: Files) {
	let k = shared.get(files);
	if (k === undefined) {
		const parts: string[] = [];
		for (const [path, d] of files)
			if (
				path !== QA_FILE &&
				!/^lang\/[^/]*\.strings\.json$/.test(path) &&
				!/\.(md|txt)$/i.test(path)
			)
				parts.push(`${path}:${idOf(d)}`);
		k = parts.join("|");
		shared.set(files, k);
	}
	return k;
}

const slotOf = (a: Ask) => [a.set, a.card, a.id, a.lang].join("\u0000");

function keyOf(a: Ask, files: Files) {
	const own = a.lang ? idOf(files.get(stringsPath(a.lang))) : 0;
	return [renderClock().date, own, sharedKey(files)].join("\u0000");
}

const toImage = (r: RenderResult) =>
	r.bin.length && r.width && r.height
		? new ImageData(
				new Uint8ClampedArray(
					r.bin.buffer as ArrayBuffer,
					r.bin.byteOffset,
					r.bin.length,
				),
				r.width,
				r.height,
			)
		: null;

export class LangRenders {
	#engine: Pick<Engine, "render">;
	/** Least recently used first. */
	#pics = $state.raw(new Map<string, Pic>());
	/** The canvas of each set's cards, from its last render. */
	canvas = $state.raw(new Map<string, { w: number; h: number }>());
	#wanted: Ask[] = [];
	#files: Files = new Map();
	#idle: () => boolean = () => false;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#running = false;
	#gen = 0;

	constructor(engine: Pick<Engine, "render">) {
		this.#engine = engine;
	}

	/** Another project: nothing of the last one stays. */
	reset() {
		this.#gen++;
		clearTimeout(this.#timer);
		this.#pics = new Map();
		this.canvas = new Map();
		this.#wanted = [];
	}

	/** The last picture of a card in a language, and whether it is of the files as they are. */
	get(a: Ask, files: Files): { pic: Pic | undefined; fresh: boolean } {
		const pic = this.#pics.get(slotOf(a));
		return { pic, fresh: !!pic && pic.key === keyOf(a, files) };
	}

	/** What is in view now, in the order to draw it; replaces what was asked before. */
	want(list: Ask[], files: Files, idle: () => boolean) {
		this.#wanted = list;
		this.#files = files;
		this.#idle = idle;
		this.#poke(SETTLE_MS);
	}

	#poke(ms: number) {
		clearTimeout(this.#timer);
		if (this.#wanted.length)
			this.#timer = setTimeout(() => void this.#step(), ms);
	}

	#next() {
		return this.#wanted.find((a) => {
			const { pic, fresh } = this.get(a, this.#files);
			if (!pic || !fresh) return true;
			// Too coarse is drawn again; finer is shown smaller.
			return !pic.failed && pic.scale < a.scale * 0.99;
		});
	}

	async #step() {
		if (this.#running) return;
		const a = this.#next();
		if (!a) return;
		if (!this.#idle()) {
			this.#poke(RETRY_MS);
			return;
		}
		const gen = this.#gen;
		const key = keyOf(a, this.#files);
		this.#running = true;
		let pic: Pic;
		let size: { w: number; h: number } | null = null;
		try {
			const r = await this.#engine.render({
				set: a.set,
				card: a.card,
				...renderClock(),
				preview: true,
				format: "rgba",
				layout: true,
				scale: a.scale,
				...(a.lang ? { lang: a.lang } : {}),
			});
			const img = toImage(r);
			pic = {
				key,
				scale: a.scale,
				img,
				diagnostics: r.diagnostics,
				layout: r.layout ?? [],
				failed: img
					? ""
					: (r.diagnostics.find((d) => d.severity === "error")?.message ??
						"Nothing could be drawn."),
			};
			if (!a.ownCanvas && r.canvas_width && r.canvas_height)
				size = { w: r.canvas_width, h: r.canvas_height };
		} catch (e) {
			pic = {
				key,
				scale: a.scale,
				img: null,
				diagnostics: [],
				layout: [],
				failed: (e as Error).message,
			};
		} finally {
			this.#running = false;
		}
		if (gen === this.#gen) {
			const c = this.canvas.get(a.set);
			if (size && (c?.w !== size.w || c?.h !== size.h))
				this.canvas = new Map(this.canvas).set(a.set, size);
			this.#put(a, pic);
		}
		this.#poke(0);
	}

	#put(a: Ask, pic: Pic) {
		const m = new Map(this.#pics);
		// What is in view goes last, so it is the last to be dropped.
		const move = (slot: string, p: Pic | undefined) => {
			m.delete(slot);
			if (p) m.set(slot, p);
		};
		move(slotOf(a), pic);
		const keep = new Set(this.#wanted.map(slotOf));
		for (const k of keep) move(k, m.get(k));
		let bytes = 0;
		for (const p of m.values()) bytes += p.img?.data.length ?? 0;
		for (const [k, p] of m) {
			if (bytes <= CAP) break;
			if (keep.has(k)) continue;
			bytes -= p.img?.data.length ?? 0;
			m.delete(k);
		}
		this.#pics = m;
	}
}
