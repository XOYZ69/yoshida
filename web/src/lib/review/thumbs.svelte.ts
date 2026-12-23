// The Review stage's proxies: small renders of the cards in view, made on the
// render workers (lib/pool.ts), as many at a time as the settings allow, or
// one at a time on the preview's worker with one core. Only while the stage
// is shown and the editor is idle (no preview drawing, no pending write, no
// export). The grid says which cards are in view; a card that scrolled away
// before its turn is not rendered. A render already sent cannot be stopped; when the card
// changed meanwhile its picture is kept as out of date and rendered again.
//
// Every card is rendered once, at PROXY_BOX (the size L), and the grid scales
// that picture down for S and M, so changing between them renders nothing.
// Only where the chosen size would make it blurry (`sharpen`, XL) the cards
// on screen get a second, larger render once all proxies in view are there;
// until then the proxy is shown.
//
// Each picture is kept as a small WebP (or PNG) blob URL, as many proxies as
// the memory setting allows (`cap`) and SHARP_CAP larger ones, the least recently shown going first, so
// memory stays bounded with 2,000 cards.
import type { CardInfo, Diagnostic, Engine, RenderResult } from "../engine";
import { renderClock } from "../engine";
import { QA_FILE } from "../qa";
import type { Project } from "../state/project.svelte";
import { stringsPath } from "../translate/strings";
import { thumbScale } from "../watch";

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
/** Proxies done within this time come on the page together. */
const SHOW_MS = 80;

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
	readonly engine: Pick<Engine, "picture" | "lanes" | "parallel">;
	/** The most proxies kept. */
	cap: () => number;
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

export const slotOf = (set: string, index: number, lang = "") =>
	`${set}\u0000${index}${lang ? `\u0000${lang}` : ""}`;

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

export class Thumbs {
	/** The thumbnails by `slotOf(set, index)`. */
	cache = $state.raw(new Map<string, Thumb>());
	/** The larger renders of cards seen at a size that needs them. */
	sharp = $state.raw(new Map<string, Thumb>());
	/** The box of a thumbnail's picture, in CSS pixels. */
	box = $state(PROXY_BOX);
	/** The language the cards are drawn in; "" for the source. */
	lang = $state("");
	/** Whether cards on screen get a larger render where the proxy is blurry. */
	sharpen = $state(false);
	/** Proxies of the cards in view: how many are rendered; null when done. */
	progress = $state.raw<{ done: number; total: number } | null>(null);
	#linger: ReturnType<typeof setTimeout> | undefined;
	#host: Host;
	#wanted: Wanted[] = [];
	#timer: ReturnType<typeof setTimeout> | undefined;
	/** When the pending timer fires. */
	#due = 0;
	/** What is being rendered: slot, and whether it is the larger render. */
	#running = new Map<string, Job>();
	/** Rendered and not shown yet, by slot. */
	#fresh = new Map<string, { thumb: Thumb; sharp: boolean }>();
	#showing: ReturnType<typeof setTimeout> | undefined;
	#lastInput = 0;
	/** When the view last jumped to other cards altogether. */
	#jumped = 0;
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
		// Of the strings files only the drawn language's counts.
		const own = this.lang && stringsPath(this.lang);
		const parts: string[] = [];
		for (const [path, d] of p.files)
			if (
				!skip.has(path) &&
				!notes.test(path) &&
				(path === own || !/^lang\/[^/]*\.strings\.json$/.test(path))
			)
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
			this.lang,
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
		for (const [slot, t] of this.cache) {
			const [set, , lang = ""] = slot.split("\u0000");
			m.set(`${set}\u0000${t.id}\u0000${lang}`, t);
		}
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
		let thumb = this.cache.get(this.#slot(w));
		if (thumb && thumb.id !== w.card.id)
			thumb = this.#byId.get(`${w.set}\u0000${w.card.id}\u0000${this.lang}`);
		const stale = !!thumb && thumb.key !== this.keyOf(w);
		const s = this.#sharpScale(w);
		const big = s ? this.sharp.get(this.#slot(w)) : undefined;
		// The larger render only while it shows the card as it is now.
		if (big?.url && !stale && big.key === this.keyOf(w, s))
			return { thumb: big, stale, sharp: true };
		return { thumb, stale, sharp: false };
	}

	/** Where the picture of a card in the drawn language is kept. */
	#slot(w: Wanted) {
		return slotOf(w.set, w.index, this.lang);
	}

	/** The cards in view, in the order to render them. */
	want(list: Wanted[]) {
		// None of the cards on screen was there before: scrolled past quickly.
		const was = new Set(
			this.#wanted.filter((w) => w.seen).map((w) => slotOf(w.set, w.index)),
		);
		if (
			was.size &&
			!list.some((w) => w.seen && was.has(slotOf(w.set, w.index)))
		)
			this.#jumped = performance.now();
		this.#wanted = list;
		this.#tally();
		this.poke();
	}

	/** Another project: nothing of the last one is kept. */
	reset() {
		this.#gen++;
		this.#running.clear();
		clearTimeout(this.#showing);
		this.#showing = undefined;
		for (const { thumb } of this.#fresh.values())
			URL.revokeObjectURL(thumb.url);
		this.#fresh.clear();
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

	/**
	 * Render what is out of date in view, after `delay`. A sooner step already
	 * planned stays: every proxy that is done changes what the grid wants,
	 * and would put it off again.
	 */
	poke = (delay = QUIET_MS) => {
		const due = performance.now() + delay;
		const shown = this.#host.shown();
		if (this.#timer !== undefined && this.#due <= due && shown) return;
		this.#stop();
		if (!shown) return;
		this.#due = due;
		this.#timer = setTimeout(() => this.#step(), delay);
	};

	/** Counts the proxies in view that are there, for the progress shown. */
	#tally() {
		const total = this.#wanted.length;
		let done = 0;
		for (const w of this.#wanted)
			if (this.cache.get(this.#slot(w))?.key === this.keyOf(w)) done++;
		if (done < total) {
			clearTimeout(this.#linger);
			this.#linger = undefined;
			this.progress = { done, total };
		} else if (this.progress && this.progress.done < this.progress.total) {
			this.progress = total ? { done, total } : null;
			this.#linger = setTimeout(() => (this.progress = null), LINGER_MS);
		}
	}

	#busy(slot: string) {
		return this.#running.has(slot) || this.#fresh.has(slot);
	}

	/** Proxies first; then the larger renders of the cards on screen. */
	#next(): Job | null {
		for (const w of this.#wanted) {
			if (this.#busy(this.#slot(w))) continue;
			const key = this.keyOf(w);
			// A set whose canvas is not known yet is rendered small once to learn it.
			if (this.cache.get(this.#slot(w))?.key !== key) {
				const scale = this.#scale(w.set, w.card);
				if (
					!scale &&
					[...this.#running.values()].some((j) => j.w.set === w.set)
				)
					continue;
				return { w, key, scale: scale || 0.25, sharp: false };
			}
		}
		for (const w of this.#wanted) {
			const scale = w.seen ? this.#sharpScale(w) : 0;
			if (!scale || !this.cache.get(this.#slot(w))?.url) continue;
			const key = this.keyOf(w, scale);
			if (
				!this.#busy(this.#slot(w)) &&
				this.sharp.get(this.#slot(w))?.key !== key
			)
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

	#step() {
		this.#timer = undefined;
		const { engine } = this.#host;
		if (this.#running.size >= engine.lanes || !this.#host.shown()) return;
		// On workers of their own the renders are not in the way of a click or
		// a key, so they only wait while the cards rush by.
		const quiet =
			performance.now() - (engine.parallel ? this.#jumped : this.#lastInput);
		if (!this.#host.idle() || quiet < QUIET_MS) {
			this.poke(Math.max(RETRY_MS, QUIET_MS - quiet));
			return;
		}
		while (this.#running.size < engine.lanes) {
			const job = this.#next();
			if (!job) return;
			void this.#run(job);
		}
	}

	async #run(job: Job) {
		const slot = this.#slot(job.w);
		const gen = this.#gen;
		const files = this.#files;
		const lang = this.lang;
		this.#running.set(slot, job);
		let thumb: Thumb | null = null;
		try {
			thumb = await this.#draw(job, gen, files, lang);
		} finally {
			if (this.#running.get(slot) === job) this.#running.delete(slot);
		}
		// Dropped when another project came meanwhile; what is in view now goes on.
		// And when another language was chosen meanwhile.
		if (thumb && gen === this.#gen && lang === this.lang) {
			this.#fresh.set(slot, { thumb, sharp: job.sharp });
			this.#showing ??= setTimeout(() => this.#show(), SHOW_MS);
		}
		if (this.#host.engine.parallel) this.#step();
		else if (this.#next()) this.poke(16);
		// The last ones need not wait.
		if (!this.#running.size && !this.#next()) this.#show();
	}

	/** Renders one thumbnail; null when another project came meanwhile. */
	async #draw(
		{ w, key, scale, sharp }: Job,
		gen: number,
		files: string,
		lang: string,
	): Promise<Thumb | null> {
		try {
			const r = await this.#host.engine.picture({
				set: w.set,
				card: w.index,
				...renderClock(),
				preview: true,
				scale,
				...(lang ? { lang } : {}),
			});
			if (gen !== this.#gen || lang !== this.lang) return null;
			this.learn(w.set, w.card, r);
			// Problems of the strings file are the Translate table's, not the card's.
			const own = this.#own(
				r.diagnostics.filter((d) => !d.file.startsWith("lang/")),
			);
			const learned = sharp ? scale : this.#scale(w.set, w.card);
			const s = learned || scale;
			const cw = r.canvas_width || r.width / scale;
			const ch = r.canvas_height || r.height / scale;
			const tw = Math.max(1, Math.round(cw * s));
			const th = Math.max(1, Math.round(ch * s));
			const { blob } = r;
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

	/** Shows what was rendered since the last time: one update of the page for several cards. */
	#show() {
		clearTimeout(this.#showing);
		this.#showing = undefined;
		if (!this.#fresh.size) return;
		for (const sharp of [false, true]) {
			const fresh = [...this.#fresh].filter(([, f]) => f.sharp === sharp);
			if (!fresh.length) continue;
			const m = new Map(sharp ? this.sharp : this.cache);
			for (const [slot, { thumb }] of fresh) {
				const old = m.get(slot);
				if (old) URL.revokeObjectURL(old.url);
				m.delete(slot);
				m.set(slot, thumb);
			}
			const cap = sharp ? SHARP_CAP : this.#host.cap();
			if (m.size > cap) {
				const keep = new Set(this.#wanted.map((w) => this.#slot(w)));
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
		this.#fresh.clear();
		this.#tally();
	}

	/** Moves the thumbnails in view to the end, so they are the last to go. */
	touch() {
		for (const w of this.#wanted) {
			const k = this.#slot(w);
			const t = this.cache.get(k);
			if (!t) continue;
			this.cache.delete(k);
			this.cache.set(k, t);
		}
	}
}
