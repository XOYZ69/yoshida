// The Review stage's proxies: small renders of the cards in view, made in
// the render worker one at a time, only while the stage is shown and the
// editor is idle (no preview drawing, no pending write, no export). The grid
// says which cards are in view; a card that scrolled away before its turn is
// not rendered. A render already sent cannot be stopped; when the card
// changed meanwhile its picture is kept as out of date and rendered again.
//
// Every card is rendered once, at PROXY_BOX (the size L), and the grid scales
// that picture down for S and M, so changing between them renders nothing.
// Only where the chosen size would make it blurry (`sharpen`, XL) the cards
// on screen get a second, larger render once all proxies in view are there;
// until then the proxy is shown.
//
// Each picture is kept as a small WebP (or PNG) blob URL, at most THUMB_CAP
// proxies and SHARP_CAP larger ones, the least recently shown going first, so
// memory stays bounded with 2,000 cards.
import type { CardInfo, Diagnostic, Engine, RenderResult } from "../engine";
import { renderClock } from "../engine";
import { QA_FILE } from "../qa";
import type { Project } from "../state/project.svelte";
import { thumbScale } from "../watch";

/** The most thumbnails kept. */
export const THUMB_CAP = 400;
/** The most larger renders kept (XL). */
export const SHARP_CAP = 48;
/** The box every proxy is rendered for, in CSS pixels (the size L). */
export const PROXY_BOX = { w: 150, h: 210 };
/** A larger render is made when the proxy would be scaled up more than this. */
const BLURRY = 1.25;
/** The progress stays this long after the last proxy, so it does not blink. */
const LINGER_MS = 700;
/** Wait after the last click, key or scroll before rendering. */
const QUIET_MS = 120;
const RETRY_MS = 150;

export type Thumb = {
	/** The inputs it was rendered from; out of date when the card's differ. */
	key: string;
	id: string;
	url: string;
	width: number;
	height: number;
	errors: number;
	warnings: number;
	failed: boolean;
	message: string;
};

/** A card in or near the view: its set and position, and whether it is on screen. */
export type Wanted = {
	set: string;
	index: number;
	card: CardInfo;
	seen?: boolean;
};

/** A card to render: the key it gets and the scale to draw it at. */
type Job = { w: Wanted; key: string; scale: number; sharp: boolean };

type Host = {
	readonly project: Project;
	readonly engine: Pick<Engine, "render">;
	/** Whether the thumbnails are on screen. */
	shown: () => boolean;
	/** Whether the worker is free. */
	idle: () => boolean;
	/** Keys of the project check's problems, so a card's own ones can be told apart. */
	checked: () => Set<string>;
	diagnosticKey: (d: Diagnostic) => string;
};

/** Files no card reads: notes, licences, folder markers. */
const notes = /(^|\/)(\.keep|[^/]*\.(md|txt))$/i;
const fileIds = new WeakMap<Uint8Array, number>();
let nextFileId = 1;
const idOf = (d: Uint8Array) => {
	let id = fileIds.get(d);
	if (id === undefined) {
		id = nextFileId++;
		fileIds.set(d, id);
	}
	return id;
};

export const slotOf = (set: string, index: number) => `${set}\u0000${index}`;

/** A render's RGBA pixels as ImageData, without a copy. */
export const pixelsOf = (r: RenderResult) =>
	new ImageData(
		new Uint8ClampedArray(
			r.bin.buffer as ArrayBuffer,
			r.bin.byteOffset,
			r.bin.byteLength,
		),
		r.width,
		r.height,
	);

/** Pixels drawn at `w` × `h` and encoded as WebP (PNG where the browser cannot). */
export async function encodeSmall(
	img: ImageData,
	w: number,
	h: number,
	quality = 0.85,
): Promise<Blob | null> {
	try {
		const src = new OffscreenCanvas(img.width, img.height);
		src.getContext("2d")?.putImageData(img, 0, 0);
		let out = src;
		if (w !== img.width || h !== img.height) {
			out = new OffscreenCanvas(w, h);
			const ctx = out.getContext("2d");
			if (!ctx) return null;
			ctx.imageSmoothingQuality = "high";
			ctx.drawImage(src, 0, 0, w, h);
		}
		return await out.convertToBlob({ type: "image/webp", quality });
	} catch {
		return null;
	}
}

export class Thumbs {
	/** The thumbnails by `slotOf(set, index)`. */
	cache = $state.raw(new Map<string, Thumb>());
	/** The larger renders of cards seen at a size that needs them. */
	sharp = $state.raw(new Map<string, Thumb>());
	/** The box of a thumbnail's picture, in CSS pixels. */
	box = $state(PROXY_BOX);
	/** Whether cards on screen get a larger render where the proxy is blurry. */
	sharpen = $state(false);
	/** Proxies of the cards in view: how many are rendered; null when done. */
	progress = $state.raw<{ done: number; total: number } | null>(null);
	#linger: ReturnType<typeof setTimeout> | undefined;
	#host: Host;
	#wanted: Wanted[] = [];
	#timer: ReturnType<typeof setTimeout> | undefined;
	#running = false;
	#lastInput = 0;
	#gen = 0;
	/** The canvas of each set's cards, learned from its renders. */
	#canvas = new Map<string, { w: number; h: number }>();

	constructor(host: Host) {
		this.#host = host;
		const mark = () => {
			this.#lastInput = performance.now();
		};
		window.addEventListener("pointerdown", mark, true);
		window.addEventListener("keydown", mark, true);
		window.addEventListener("wheel", mark, { capture: true, passive: true });
	}

	/** The canvas of a set's cards (0 where not known yet). */
	canvasOf(set: string, card?: CardInfo) {
		const c = this.#canvas.get(set);
		return {
			w: card?.canvas?.width ?? c?.w ?? 0,
			h: card?.canvas?.height ?? c?.h ?? 0,
		};
	}

	/** Remembers a set's canvas from a render of one of its cards. */
	learn(set: string, card: CardInfo | undefined, r: RenderResult) {
		if (card?.canvas?.width || card?.canvas?.height) return;
		const w = r.canvas_width || 0;
		const h = r.canvas_height || 0;
		if (w && h) this.#canvas.set(set, { w, h });
	}

	/**
	 * The files that every card can read, as one string: all but card data
	 * (a card's own values are in its key), reviews and notes.
	 */
	#files = $derived.by(() => {
		const p = this.#host.project;
		const skip = new Set<string>(
			p.sets.map((s) => s.cards_file).filter((f): f is string => !!f),
		);
		skip.add(QA_FILE);
		const parts: string[] = [];
		for (const [path, d] of p.files)
			if (!skip.has(path) && !notes.test(path))
				parts.push(`${path}:${idOf(d)}`);
		return parts.join("|");
	});

	/** Bitmap pixels per canvas pixel for a picture of `card` in `box`; 0 while its canvas is not known. */
	#scale(set: string, card: CardInfo, box = PROXY_BOX) {
		const c = this.canvasOf(set, card);
		if (!c.w || !c.h) return 0;
		return thumbScale(c.h, box.h, window.devicePixelRatio || 1, c.w, box.w);
	}

	/** The scale of the larger render `w` needs at the size shown; 0 when the proxy will do. */
	#sharpScale(w: Wanted) {
		if (!this.sharpen) return 0;
		const s = this.#scale(w.set, w.card, this.box);
		return s > this.#scale(w.set, w.card) * BLURRY ? s : 0;
	}

	/** What a card's thumbnail depends on. */
	keyOf(w: Wanted, scale = this.#scale(w.set, w.card), files = this.#files) {
		return [
			w.set,
			w.index,
			w.card.id,
			JSON.stringify(w.card.values),
			JSON.stringify(w.card.canvas ?? null),
			scale.toFixed(4),
			files,
		].join("\u0000");
	}

	/** The thumbnails by set and card id, for a card that moved to another slot. */
	#byId = $derived.by(() => {
		const m = new Map<string, Thumb>();
		for (const [slot, t] of this.cache)
			m.set(`${slot.slice(0, slot.indexOf("\u0000"))}\u0000${t.id}`, t);
		return m;
	});

	/**
	 * The thumbnail of a card and whether it shows other inputs than the card
	 * has now. A slot that holds another card's picture (one was deleted or
	 * moved) shows this card's own picture from its old slot, or none.
	 */
	get(w: Wanted): {
		thumb: Thumb | undefined;
		stale: boolean;
		sharp: boolean;
	} {
		let thumb = this.cache.get(slotOf(w.set, w.index));
		if (thumb && thumb.id !== w.card.id)
			thumb = this.#byId.get(`${w.set}\u0000${w.card.id}`);
		const stale = !!thumb && thumb.key !== this.keyOf(w);
		const s = this.#sharpScale(w);
		const big = s ? this.sharp.get(slotOf(w.set, w.index)) : undefined;
		// The larger render only while it shows the card as it is now.
		if (big?.url && !stale && big.key === this.keyOf(w, s))
			return { thumb: big, stale, sharp: true };
		return { thumb, stale, sharp: false };
	}

	/** The cards in view, in the order to render them. */
	want(list: Wanted[]) {
		this.#wanted = list;
		this.#tally();
		this.poke();
	}

	/** Another project: nothing of the last one is kept. */
	reset() {
		this.#gen++;
		this.#stop();
		for (const m of [this.cache, this.sharp])
			for (const t of m.values()) URL.revokeObjectURL(t.url);
		this.cache = new Map();
		this.sharp = new Map();
		this.#canvas.clear();
		this.#wanted = [];
		clearTimeout(this.#linger);
		this.progress = null;
	}

	#stop() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	/** Render what is out of date in view, after `delay`. */
	poke = (delay = QUIET_MS) => {
		this.#stop();
		if (!this.#host.shown()) return;
		this.#timer = setTimeout(() => void this.#step(), delay);
	};

	/** Counts the proxies in view that are there, for the progress shown. */
	#tally() {
		const total = this.#wanted.length;
		let done = 0;
		for (const w of this.#wanted)
			if (this.cache.get(slotOf(w.set, w.index))?.key === this.keyOf(w)) done++;
		if (done < total) {
			clearTimeout(this.#linger);
			this.#linger = undefined;
			this.progress = { done, total };
		} else if (this.progress && this.progress.done < this.progress.total) {
			this.progress = total ? { done, total } : null;
			this.#linger = setTimeout(() => (this.progress = null), LINGER_MS);
		}
	}

	/** Proxies first; then the larger renders of the cards on screen. */
	#next(): Job | null {
		for (const w of this.#wanted) {
			const key = this.keyOf(w);
			// A set whose canvas is not known yet is rendered small once to learn it.
			if (this.cache.get(slotOf(w.set, w.index))?.key !== key)
				return {
					w,
					key,
					scale: this.#scale(w.set, w.card) || 0.25,
					sharp: false,
				};
		}
		for (const w of this.#wanted) {
			const scale = w.seen ? this.#sharpScale(w) : 0;
			if (!scale || !this.cache.get(slotOf(w.set, w.index))?.url) continue;
			const key = this.keyOf(w, scale);
			if (this.sharp.get(slotOf(w.set, w.index))?.key !== key)
				return { w, key, scale, sharp: true };
		}
		return null;
	}

	/** Problems of a card's render that the project check does not have. */
	#own(diagnostics: Diagnostic[]) {
		const seen = this.#host.checked();
		const own = diagnostics.filter(
			(d) => !seen.has(this.#host.diagnosticKey(d)),
		);
		return {
			errors: own.filter((d) => d.severity === "error").length,
			warnings: own.filter((d) => d.severity === "warning").length,
			message: own.find((d) => d.severity !== "hint")?.message ?? "",
		};
	}

	async #step() {
		this.#timer = undefined;
		if (this.#running || !this.#host.shown()) return;
		const quiet = performance.now() - this.#lastInput;
		if (!this.#host.idle() || quiet < QUIET_MS) {
			this.poke(Math.max(RETRY_MS, QUIET_MS - quiet));
			return;
		}
		const job = this.#next();
		if (!job) return;
		const gen = this.#gen;
		const files = this.#files;
		this.#running = true;
		let thumb: Thumb | null = null;
		try {
			thumb = await this.#draw(job, gen, files);
		} finally {
			this.#running = false;
		}
		// Dropped when another project came meanwhile; what is in view now goes on.
		if (thumb && gen === this.#gen) {
			this.#put(slotOf(job.w.set, job.w.index), thumb, job.sharp);
			this.#tally();
		}
		if (this.#next()) this.poke(16);
	}

	/** Renders one thumbnail; null when another project came meanwhile. */
	async #draw(
		{ w, key, scale, sharp }: Job,
		gen: number,
		files: string,
	): Promise<Thumb | null> {
		try {
			const r = await this.#host.engine.render({
				set: w.set,
				card: w.index,
				...renderClock(),
				preview: true,
				format: "rgba",
				scale,
			});
			if (gen !== this.#gen) return null;
			this.learn(w.set, w.card, r);
			const own = this.#own(r.diagnostics);
			const learned = sharp ? scale : this.#scale(w.set, w.card);
			const s = learned || scale;
			const cw = r.canvas_width || r.width / scale;
			const ch = r.canvas_height || r.height / scale;
			const tw = Math.max(1, Math.round(cw * s));
			const th = Math.max(1, Math.round(ch * s));
			const blob = r.width ? await encodeSmall(pixelsOf(r), tw, th) : null;
			if (gen !== this.#gen) return null;
			return {
				// The inputs as they were when it was asked for, at the scale shown.
				// A render smaller than shown is drawn again at the right scale;
				// with the canvas still not known (nothing drawn) it waits for a change.
				key: this.keyOf(w, learned ? (scale >= s ? s : scale) : 0, files),
				id: w.card.id,
				url: blob ? URL.createObjectURL(blob) : "",
				width: tw,
				height: th,
				...own,
				failed: !blob,
				message: own.message || (blob ? "" : "Nothing could be rendered."),
			};
		} catch (e) {
			if (gen !== this.#gen) return null;
			return {
				key,
				id: w.card.id,
				url: "",
				width: 0,
				height: 0,
				errors: 1,
				warnings: 0,
				failed: true,
				message: (e as Error).message,
			};
		}
	}

	#put(slot: string, thumb: Thumb, sharp: boolean) {
		const cap = sharp ? SHARP_CAP : THUMB_CAP;
		const m = new Map(sharp ? this.sharp : this.cache);
		const old = m.get(slot);
		if (old) {
			URL.revokeObjectURL(old.url);
			m.delete(slot);
		}
		m.set(slot, thumb);
		if (m.size > cap) {
			const keep = new Set(this.#wanted.map((w) => slotOf(w.set, w.index)));
			for (const [k, t] of m) {
				if (m.size <= cap) break;
				if (keep.has(k)) continue;
				URL.revokeObjectURL(t.url);
				m.delete(k);
			}
		}
		if (sharp) this.sharp = m;
		else this.cache = m;
	}

	/** Moves the thumbnails in view to the end, so they are the last to go. */
	touch() {
		for (const w of this.#wanted) {
			const k = slotOf(w.set, w.index);
			const t = this.cache.get(k);
			if (!t) continue;
			this.cache.delete(k);
			this.cache.set(k, t);
		}
	}
}
