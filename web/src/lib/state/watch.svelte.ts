// The watch strip's state: which cards it shows, their small renders, the
// pins (kept in this browser per project and set) and whether it is open.
//
// They only run when the editor is idle: no preview drawing, no drag, no
// check pending, no export, and no click or key for a moment. One card at a
// time (they are few and small), on a render worker beside the preview's
// (lib/pool.ts), or on the preview's with one core. Only cards whose inputs
// changed since their last render. Nothing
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
	type WatchCandidate,
	type WatchPick,
	watchCandidates,
} from "../watch";
import type { Project } from "./project.svelte";

/** Height of a thumbnail in CSS pixels. */
export const THUMB_H = 84;
/** The widest a thumbnail gets, in CSS pixels (a landscape card is less tall). */
export const THUMB_W = 120;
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
	pick: (index: number) => void;
};

type Host = {
	readonly project: Project;
	readonly engine: Pick<Engine, "background" | "parallel">;
	/** What to watch; null when nothing can be (no set, a component on its own). */
	target: () => WatchTarget | null;
	/**
	 * The canvas of the watched set's cards, before a card's own size (the
	 * set's override, else the design's); 0 where it is not known.
	 */
	canvas: () => { w: number; h: number };
	/** Whether the Design stage's builder is on screen. */
	shown: () => boolean;
	/** Whether the worker is free: no preview drawing, drag, pending write, check or export. */
	idle: () => boolean;
	/** The enum and number params that change the look (see paramsThatChangeLook). */
	looks: () => ReadonlySet<string>;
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
	/** When the pending timer fires. */
	#due = 0;
	#pinsFor = "";
	/** The project key and set of the pins loaded. */
	#pinsProject = "";
	#pinsSet = "";
	/** Counts project switches: a render that ran across one is dropped. */
	#gen = 0;
	/** The candidates of the last data, kept while only the current card or the pins change. */
	#cand: {
		cards: unknown;
		params: unknown;
		looks: string;
		value: WatchCandidate[];
	} | null = null;
	/** The slowest recent thumbnail render, in ms (decays as faster ones come). */
	#slowest = 0;

	constructor(host: Host) {
		this.#host = host;
		// Open by default where the canvas keeps room: from 900px of window height.
		const pref = loadPref<{ open: unknown }>(prefKey, { open: null });
		this.open =
			typeof pref.open === "boolean" ? pref.open : window.innerHeight >= 900;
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
		const project = this.#projectKey();
		const k = set ? pinKey(project, set.name) : "";
		if (k === this.#pinsFor) return;
		const was = this.#pinsFor;
		const gotId =
			!!set &&
			set.name === this.#pinsSet &&
			this.#pinsProject.startsWith("name:") &&
			!project.startsWith("name:");
		this.#pinsFor = k;
		this.#pinsProject = set ? project : "";
		this.#pinsSet = set?.name ?? "";
		// An example saved in this browser on its first change (or a project
		// renamed before it had an id) gets an id: the same set keeps its pins
		// and pictures, under the new key.
		if (gotId) {
			try {
				localStorage.removeItem(was);
			} catch {
				// Nothing to move.
			}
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

	/** Another project (or none) is shown: nothing of this one carries over. */
	reset() {
		this.#gen++;
		this.#stop();
		this.#pinsFor = "";
		this.#pinsProject = "";
		this.#pinsSet = "";
		this.#cand = null;
		this.pins = [];
		this.thumbs = new Map();
	}

	/** A card of set `set` got another id: its pin follows. */
	renamePin(set: string, from: string, to: string) {
		const k = pinKey(this.#projectKey(), set);
		if (k === this.#pinsFor) {
			if (!this.pins.includes(from)) return;
			this.pins = this.pins.map((p) => (p === from ? to : p));
			this.#savePins();
			return;
		}
		try {
			const raw = JSON.parse(localStorage.getItem(k) ?? "[]");
			if (Array.isArray(raw) && raw.includes(from))
				localStorage.setItem(
					k,
					JSON.stringify(raw.map((p) => (p === from ? to : p))),
				);
		} catch {
			// Not remembered.
		}
	}

	/** Removes the pins of a project deleted from this browser. */
	static forget(projectId: string) {
		const prefix = pinKey(projectId, "");
		try {
			const gone: string[] = [];
			for (let i = 0; i < localStorage.length; i++) {
				const k = localStorage.key(i);
				if (k?.startsWith(prefix)) gone.push(k);
			}
			for (const k of gone) localStorage.removeItem(k);
		} catch {
			// Nothing stored.
		}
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

	/** The cards shown, in places that do not change on a click or a pin. */
	picks = $derived.by<WatchPick[]>(() => {
		const t = this.#host.target();
		if (!t) return [];
		const opts = {
			current: t.current,
			pinned: keepPins(this.pins, t.set.cards),
		};
		return pickWatchCards(
			t.set.params,
			t.set.cards,
			opts,
			this.#candidates(t.set),
		);
	});

	/** The picks from the data, measured again only when the data or the params change. */
	#candidates(set: SetInfo) {
		const l = this.#host.looks();
		const looks = [...l].sort().join("\u0000");
		const c = this.#cand;
		if (
			c &&
			c.cards === set.cards &&
			c.params === set.params &&
			c.looks === looks
		)
			return c.value;
		const value = watchCandidates(set.params, set.cards, {
			looks: (n) => l.has(n),
		});
		this.#cand = { cards: set.cards, params: set.params, looks, value };
		return value;
	}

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

	/** The thumbnail scale of a card: its own canvas size, else the set's. */
	#scale(card: CardInfo) {
		const base = this.#host.canvas();
		const w = card.canvas?.width ?? base.w;
		const h = card.canvas?.height ?? base.h;
		return thumbScale(h, THUMB_H, window.devicePixelRatio || 1, w, THUMB_W);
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
			this.#scale(c).toFixed(4),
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

	/**
	 * Something changed (an edit, a finished preview): render what is out of
	 * date, later. A sooner step already planned stays: it checks for itself
	 * that the editor is idle and quiet.
	 */
	poke = (delay = QUIET_MS) => {
		const due = performance.now() + delay;
		if (this.#timer !== undefined && this.#due <= due && this.live) return;
		this.#stop();
		if (!this.live) return;
		this.#due = due;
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
	 * The key of card `index` of `set` as the main preview starts to draw it
	 * ("" when it is not watched): give it to `offer` with the picture.
	 */
	keyBefore(set: string, index: number) {
		const t = this.#host.target();
		if (!this.live || !t || t.set.name !== set) return "";
		return `${this.#gen}\u0000${this.keyOf(t, index)}`;
	}

	/**
	 * The main preview just drew card `index` of `set`: its picture, made
	 * smaller, is that card's thumbnail, so the strip does not render it again.
	 * `before` is `keyBefore` from when the render started: when the card's
	 * inputs changed meanwhile, the picture is older than them and is dropped.
	 */
	offer(set: string, index: number, before: string, r: RenderResult) {
		const t = this.#host.target();
		if (!this.live || !t || t.set.name !== set || !r.width || !before) return;
		const pick = this.picks.find((p) => p.index === index);
		if (!pick) return;
		const key = this.keyOf(t, index);
		if (before !== `${this.#gen}\u0000${key}`) return;
		if (this.thumbs.get(pick.id)?.key === key) return;
		const scale = this.#scale(t.set.cards[index]);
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
		// started, and with one core an edit made meanwhile waits for it.
		const need = this.#host.engine.parallel
			? QUIET_MS
			: Math.min(MAX_QUIET_MS, Math.max(QUIET_MS, 4 * this.#slowest));
		const quiet = performance.now() - this.#lastInput;
		if (!this.#host.idle() || quiet < need) {
			this.poke(Math.max(RETRY_MS, need - quiet));
			return;
		}
		const t = this.#host.target();
		const next = this.wanted[0];
		if (!t || !next) return;
		const card = t.set.cards[next.pick.index];
		const scale = this.#scale(card);
		const gen = this.#gen;
		this.#running = true;
		this.rendering = true;
		const t0 = performance.now();
		let thumb: Thumb;
		try {
			const r = await this.#host.engine.background({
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
			gen === this.#gen &&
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
