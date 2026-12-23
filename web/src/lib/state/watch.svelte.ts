// The watch strip's state: which cards it shows, their small renders, the
// pins (kept in this browser per project and set) and whether it is open.
//
// The renders share the one worker with the main preview, so they only run
// when the editor is idle: no preview drawing, no drag, no check pending, no
// export, and no click or key for a moment. One card at a time, at a small
// scale, and only cards whose inputs changed since their last render. Nothing
// runs while the strip is closed or another stage or the JSON view is shown.
import type {
	CardInfo,
	Diagnostic,
	Engine,
	RenderResult,
	SetInfo,
} from "../engine";
import { renderClock } from "../engine";
import { QA_FILE } from "../qa";
import { loadPref, savePref } from "../ui/drag";
import {
	keepPins,
	pickWatchCards,
	pinKey,
	thumbScale,
	type WatchPick,
} from "../watch";
import type { Project } from "./project.svelte";

/** Height of a thumbnail in CSS pixels. */
export const THUMB_H = 84;
/** Wait after the last preview, click or key before rendering a thumbnail. */
const QUIET_MS = 350;
/** Retry this often while the editor is busy. */
const RETRY_MS = 250;
/** The longest wait, for cards that take long to render. */
const MAX_QUIET_MS = 2000;

export type Thumb = {
	/** The inputs it was rendered from; it is stale when the card's key differs. */
	key: string;
	image: ImageData | null;
	errors: number;
	warnings: number;
	/** Nothing could be drawn, or the render failed. */
	failed: boolean;
	message: string;
	ms: number;
};

/** What the strip watches: a set, the card the editor shows and how to change it. */
export type WatchTarget = {
	set: SetInfo;
	current: number;
	/** The canvas height of the set's design (from the last preview), for the scale. */
	canvasHeight: number;
	pick: (index: number) => void;
};

type Host = {
	readonly project: Project;
	readonly engine: Pick<Engine, "render">;
	/** What to watch; null when nothing can be (no set, a component on its own). */
	target: () => WatchTarget | null;
	/** Whether the Design stage's builder is on screen. */
	shown: () => boolean;
	/** Whether the worker is free: no preview drawing, drag, pending check or export. */
	idle: () => boolean;
	/** Whether an enum or number param changes the look (see paramsThatChangeLook). */
	looks: () => (name: string) => boolean;
	/** Keys of the project check's problems, so a card's own ones can be told apart. */
	checked: () => Set<string>;
	diagnosticKey: (d: Diagnostic) => string;
};

const prefKey = "yoshida.watch";
/** Files no card reads: notes, licences, folder markers. */
const notes = /(^|\/)(\.keep|[^/]*\.(md|txt))$/i;

/** The ids of the files' current contents, the same while a file is unchanged. */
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

/** A render's RGBA pixels as ImageData, without a copy. */
const pixels = (r: RenderResult) =>
	new ImageData(
		new Uint8ClampedArray(
			r.bin.buffer as ArrayBuffer,
			r.bin.byteOffset,
			r.bin.byteLength,
		),
		r.width,
		r.height,
	);

/** A render made `w` × `h` pixels small (null where the browser cannot). */
function shrink(r: RenderResult, w: number, h: number): ImageData | null {
	try {
		const src = new OffscreenCanvas(r.width, r.height);
		src.getContext("2d")?.putImageData(pixels(r), 0, 0);
		const dst = new OffscreenCanvas(w, h);
		const ctx = dst.getContext("2d");
		if (!ctx) return null;
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(src, 0, 0, w, h);
		return ctx.getImageData(0, 0, w, h);
	} catch {
		return null;
	}
}

export class Watch {
	/** Open below the canvas; closed it renders nothing. */
	open = $state(false);
	/** Pinned card ids of the watched set. */
	pins = $state<string[]>([]);
	thumbs = $state.raw(new Map<string, Thumb>());
	/** A thumbnail render is running. */
	rendering = $state(false);
	#host: Host;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#running = false;
	#lastInput = 0;
	#pinsFor = "";
	/** The slowest recent thumbnail render, in ms (decays as faster ones come). */
	#slowest = 0;

	constructor(host: Host) {
		this.#host = host;
		// Open by default where the canvas keeps room: from 900px of window height.
		const pref = loadPref<{ open: boolean | null }>(prefKey, { open: null });
		this.open = pref.open ?? window.innerHeight >= 900;
		// Clicks and keys mean the user is working: a thumbnail render waits.
		const mark = () => {
			this.#lastInput = performance.now();
		};
		window.addEventListener("pointerdown", mark, true);
		window.addEventListener("keydown", mark, true);
		window.addEventListener("wheel", mark, { capture: true, passive: true });
	}

	toggle = () => {
		this.open = !this.open;
		savePref(prefKey, { open: this.open });
		if (this.open) this.poke();
		else this.#stop();
	};

	/** The project key for the pins: its id in this browser, else its name. */
	#projectKey() {
		const p = this.#host.project;
		return p.id ?? `name:${p.name}`;
	}

	/** Loads the pins of the watched set when it changed. */
	syncPins(set: SetInfo | undefined) {
		const k = set ? pinKey(this.#projectKey(), set.name) : "";
		if (k === this.#pinsFor) return;
		const was = this.#pinsFor;
		this.#pinsFor = k;
		// An example saved in this browser on its first change gets an id:
		// the same set keeps its pins and pictures.
		if (set && was === pinKey(`name:${this.#host.project.name}`, set.name)) {
			this.#savePins();
			return;
		}
		let pins: string[] = [];
		if (k)
			try {
				const raw = JSON.parse(localStorage.getItem(k) ?? "[]");
				if (Array.isArray(raw)) pins = raw.filter((x) => typeof x === "string");
			} catch {
				// None remembered.
			}
		this.pins = pins;
		this.thumbs = new Map();
	}

	#savePins() {
		if (!this.#pinsFor) return;
		try {
			if (this.pins.length)
				localStorage.setItem(this.#pinsFor, JSON.stringify(this.pins));
			else localStorage.removeItem(this.#pinsFor);
		} catch {
			// Not remembered.
		}
	}

	/** Makes a watched card the current one. */
	pick = (index: number) => this.#host.target()?.pick(index);

	togglePin = (id: string) => {
		this.pins = this.pins.includes(id)
			? this.pins.filter((p) => p !== id)
			: [...this.pins, id];
		this.#savePins();
	};

	/** The cards shown, current first. */
	picks = $derived.by<WatchPick[]>(() => {
		const t = this.#host.target();
		if (!t) return [];
		return pickWatchCards(t.set.params, t.set.cards, {
			current: t.current,
			pinned: keepPins(this.pins, t.set.cards),
			looks: this.#host.looks(),
		});
	});

	/**
	 * The files that every card can read, as one string: all but card data
	 * (a card's own values are in its key), reviews and notes.
	 */
	#files = $derived.by(() => {
		const sets = this.#host.project.sets;
		const skip = new Set<string>(
			sets.map((s) => s.cards_file).filter((f): f is string => !!f),
		);
		skip.add(QA_FILE);
		const parts: string[] = [];
		for (const [p, d] of this.#host.project.files)
			if (!skip.has(p) && !notes.test(p)) parts.push(`${p}:${idOf(d)}`);
		return parts.join("|");
	});

	#scale(t: WatchTarget, card: CardInfo) {
		const h = card.canvas?.height ?? t.canvasHeight;
		return thumbScale(h, THUMB_H, window.devicePixelRatio || 1);
	}

	/** What a card's render depends on; it is rendered again when this changes. */
	keyOf(t: WatchTarget, index: number) {
		const c = t.set.cards[index];
		if (!c) return "";
		return [
			t.set.name,
			index,
			t.set.cards.length,
			c.id,
			JSON.stringify(c.values),
			JSON.stringify(c.canvas ?? null),
			this.#scale(t, c).toFixed(4),
			this.#files,
		].join("\u0000");
	}

	/** Cards whose thumbnail is missing or older than their inputs. */
	wanted = $derived.by(() => {
		const t = this.#host.target();
		if (!t || !this.open || !t.set.ok) return [];
		return this.picks
			.map((p) => ({ pick: p, key: this.keyOf(t, p.index) }))
			.filter((x) => this.thumbs.get(x.pick.id)?.key !== x.key);
	});

	/** Whether a thumbnail shows other inputs than the card has now. */
	stale(id: string, index: number) {
		const t = this.#host.target();
		const th = this.thumbs.get(id);
		return !!t && !!th && th.key !== this.keyOf(t, index);
	}

	/** Open and on screen: only then does it render. */
	get live() {
		return this.open && this.#host.shown();
	}

	#stop() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	/** Something changed (an edit, a finished preview): render what is out of date, later. */
	poke = (delay = QUIET_MS) => {
		this.#stop();
		if (!this.live) return;
		this.#timer = setTimeout(() => void this.#step(), delay);
	};

	/** Drops the thumbnails of cards no longer shown, so memory stays bounded. */
	prune() {
		const ids = new Set(this.picks.map((p) => p.id));
		if ([...this.thumbs.keys()].every((k) => ids.has(k))) return;
		const next = new Map<string, Thumb>();
		for (const [k, v] of this.thumbs) if (ids.has(k)) next.set(k, v);
		this.thumbs = next;
	}

	/**
	 * The main preview just drew card `index` of `set`: its picture, made
	 * smaller, is that card's thumbnail, so the strip does not render it again.
	 */
	offer(set: string, index: number, r: RenderResult) {
		const t = this.#host.target();
		if (!this.live || !t || t.set.name !== set || !r.width) return;
		const pick = this.picks.find((p) => p.index === index);
		if (!pick) return;
		const key = this.keyOf(t, index);
		if (this.thumbs.get(pick.id)?.key === key) return;
		const scale = this.#scale(t, t.set.cards[index]);
		const cw = r.canvas_width || r.width;
		const ch = r.canvas_height || r.height;
		const w = Math.max(1, Math.round(cw * scale));
		const h = Math.max(1, Math.round(ch * scale));
		const image = shrink(r, w, h);
		if (!image) return;
		const own = this.#own(r.diagnostics);
		const m = new Map(this.thumbs);
		m.set(pick.id, { key, image, ...own, failed: false, ms: 0 });
		this.thumbs = m;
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
		if (this.#running || !this.live) return;
		// Slow cards wait for a longer pause: a render cannot be stopped once
		// started, and an edit made meanwhile waits for it.
		const need = Math.min(MAX_QUIET_MS, Math.max(QUIET_MS, 4 * this.#slowest));
		const quiet = performance.now() - this.#lastInput;
		if (!this.#host.idle() || quiet < need) {
			this.poke(Math.max(RETRY_MS, need - quiet));
			return;
		}
		const t = this.#host.target();
		const next = this.wanted[0];
		if (!t || !next) return;
		const card = t.set.cards[next.pick.index];
		const scale = this.#scale(t, card);
		this.#running = true;
		this.rendering = true;
		const t0 = performance.now();
		let thumb: Thumb;
		try {
			const r = await this.#host.engine.render({
				set: t.set.name,
				card: next.pick.index,
				...renderClock(),
				preview: true,
				format: "rgba",
				scale,
			});
			const own = this.#own(r.diagnostics);
			thumb = {
				key: next.key,
				image: r.width ? pixels(r) : null,
				...own,
				failed: !r.width,
				message: own.message || (r.width ? "" : "Nothing could be drawn."),
				ms: Math.round(performance.now() - t0),
			};
		} catch (e) {
			thumb = {
				key: next.key,
				image: null,
				errors: 1,
				warnings: 0,
				failed: true,
				message: (e as Error).message,
				ms: Math.round(performance.now() - t0),
			};
		} finally {
			this.#running = false;
			this.rendering = false;
		}
		this.#slowest = Math.max(thumb.ms, this.#slowest * 0.7);
		// The set changed meanwhile (another set, another project): drop it.
		if (
			this.#host.target()?.set.name === t.set.name &&
			this.picks.some((p) => p.id === next.pick.id)
		) {
			const m = new Map(this.thumbs);
			m.set(next.pick.id, thumb);
			this.thumbs = m;
		}
		// The next card after a breath, so a click or key in between goes first.
		if (this.wanted.length) this.poke(30);
	}
}
