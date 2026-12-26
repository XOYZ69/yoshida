// Render workers beside the one of the preview (engine.ts), for what can wait:
// Review proxies, the watch strip, the Translate stage's pictures, the card
// browser, exports and card checks. The preview keeps its own worker, so it never waits
// for a card drawn here; while that worker is busy this pool runs one fewer.
//
// Workers start when there is something to draw and end after IDLE_MS
// without. Each has the project's files as they were when its card was
// given out (only what changed is sent); large pictures go by name, and a
// worker asks for the ones its cards draw.
//
// Memory: the engine tells how much each worker has (it only grows while the
// worker lives). What a kind of card needs is measured on the first one, and
// only as many run at a time as fit into the limit; a worker that grew past
// its share is ended when its card is done, and a new one takes its place.
import { type Budget, likelyFiles } from "./budget.ts";
import type { CoreLimits } from "./engine";

type Files = ReadonlyMap<string, Uint8Array>;
/** A request for one card (worker.ts): `args` are its render arguments. */
export type CardRequest = {
	/**
	 * `langs` evaluates the card in several languages without drawing it,
	 * `checkCards` several cards, from `card` on.
	 */
	op: "render" | "encode" | "svg" | "langs" | "checkCards";
	args: { set: string; card: number; scale?: number; [key: string]: unknown };
	/** After everything that is not `later`: a pass over the project, not something on screen. */
	later?: boolean;
	[key: string]: unknown;
};
type Job = {
	msg: CardRequest;
	kind: string;
	/** The large files it probably draws. */
	hint: string[];
	/** What `drop` drops it by. */
	group: object | undefined;
	resolve: (v: unknown) => void;
	reject: (e: Error) => void;
};
type Helper = {
	worker: Worker;
	files: Files;
	job: Job | null;
	/** Bytes its engine holds, as of its last card. */
	bytes: number;
	/** Cards drawn. */
	done: number;
	/** The pictures it was given and, as far as known, still has decoded. */
	has: Set<string>;
};

/** Files from this size on go by name. */
const LARGE = 32 * 1024;
const picture = /\.(png|jpe?g|webp|gif|bmp|svg)$/i;
const IDLE_MS = 20000;
/** What a kind of card is taken to need until one was drawn. */
const GUESS = 64 * 2 ** 20;

/** The kind of a card or language check, of any set. */
const CHECK = "checkCards";

const isLarge = (path: string, d: Uint8Array) =>
	d.length >= LARGE && picture.test(path);

export class RenderPool {
	#files: Files = new Map();
	/** The files that go by name, of the files `#largeOf`. */
	#large: string[] = [];
	#largeOf: Files | null = null;
	#budget: Budget = {
		workers: 0,
		workerBytes: 0,
		pictureBytes: 0,
		proxies: 0,
	};
	#limits: CoreLimits | null = null;
	#module: WebAssembly.Module | null = null;
	#helpers: Helper[] = [];
	#queue: Job[] = [];
	/** The least a worker held after a card of a kind (set and scale). */
	#need = new Map<string, number>();
	/** Lowered when a worker could not be started or ran out of memory. */
	#cap = Number.POSITIVE_INFINITY;
	#idle: ReturnType<typeof setTimeout> | undefined;
	#nextId = 1;
	/** Whether the preview's worker has work. */
	#previewBusy: () => boolean;
	/** Draws a card on the preview's worker: what went wrong here is tried there. */
	#fallback: (msg: CardRequest) => Promise<unknown>;
	#valuesOf: (set: string, card: number) => unknown;

	constructor(host: {
		previewBusy: () => boolean;
		fallback: (msg: CardRequest) => Promise<unknown>;
		/** A card's values, to guess the pictures it draws. */
		valuesOf: (set: string, card: number) => unknown;
	}) {
		this.#previewBusy = host.previewBusy;
		this.#fallback = host.fallback;
		this.#valuesOf = host.valuesOf;
	}

	/** The engine's compiled code: with it the pool can start workers. */
	set module(m: WebAssembly.Module | null) {
		this.#module = m;
	}

	setBudget(b: Budget) {
		this.#budget = b;
		this.#cap = Number.POSITIVE_INFINITY;
		// Those drawing now end with their card.
		for (const h of this.#helpers.filter((h) => !h.job)) this.#end(h);
		this.pump();
	}

	setLimits(l: CoreLimits) {
		this.#limits = l;
		for (const h of this.#helpers)
			h.worker.postMessage({ op: "limits", limits: l });
	}

	/** Another project. */
	setFiles(files: Files) {
		this.#need.clear();
		this.#cap = Number.POSITIVE_INFINITY;
		this.#files = new Map(files);
	}
	put(path: string, d: Uint8Array) {
		this.#files = new Map(this.#files).set(path, d);
	}
	remove(path: string) {
		const m = new Map(this.#files);
		m.delete(path);
		this.#files = m;
	}

	/** Whether cards are drawn here at all. */
	get on() {
		return this.#module !== null && this.#budget.workers > 0 && this.#cap > 0;
	}

	get #most() {
		return Math.min(this.#budget.workers, this.#cap);
	}

	/** The most cards worth asking for at a time. */
	get size() {
		return this.on ? this.#most : 1;
	}

	/**
	 * Drops the waiting cards of a group. Whoever waits for one gets an
	 * AbortError: the next in order may still be here while later ones are
	 * drawn.
	 */
	drop(group: object) {
		const dropped = this.#queue.filter((j) => j.group === group);
		this.#queue = this.#queue.filter((j) => j.group !== group);
		for (const j of dropped)
			j.reject(new DOMException("cancelled", "AbortError"));
	}

	/** Draws one card, as soon as a worker is free. */
	run<T>(msg: CardRequest, group?: object): Promise<T> {
		if (this.#largeOf !== this.#files) {
			this.#largeOf = this.#files;
			this.#large = [...this.#files]
				.filter(([p, d]) => isLarge(p, d))
				.map(([p]) => p);
		}
		const { set, card } = msg.args;
		const to = typeof msg.args.to === "number" ? msg.args.to : card + 1;
		const values: unknown[] = [];
		for (let i = card; i < to; i++) values.push(this.#valuesOf(set, i));
		const hint = likelyFiles(values, this.#large);
		return new Promise<T>((resolve, reject) => {
			const job: Job = {
				msg,
				group,
				hint,
				kind:
					msg.op === "checkCards" || msg.op === "langs"
						? CHECK
						: `${msg.op}\u0000${msg.args.set}\u0000${msg.args.scale ?? 1}`,
				resolve: resolve as (v: unknown) => void,
				reject,
			};
			const at = msg.later ? -1 : this.#queue.findIndex((j) => j.msg.later);
			if (at < 0) this.#queue.push(job);
			else this.#queue.splice(at, 0, job);
			this.pump();
		});
	}

	/** What a kind of card needs, with some room for one that needs more. */
	#needOf(kind: string) {
		const n = this.#need.get(kind);
		return n === undefined ? undefined : 1.25 * n;
	}

	/** Whether `job` can start now without going over the cores or the memory. */
	#fits(job: Job) {
		const busy = this.#helpers.filter((h) => h.job);
		// One can always run, so nothing waits for ever.
		if (!busy.length) return true;
		if (busy.length >= this.#most - (this.#previewBusy() ? 1 : 0)) return false;
		const need = this.#needOf(job.kind);
		// The first of its kind shows what it needs before others follow.
		// (A check has no bitmap, so nothing large to find out.)
		if (
			need === undefined &&
			job.kind !== CHECK &&
			busy.some((h) => h.job?.kind === job.kind)
		)
			return false;
		const each = Math.max(
			need ?? GUESS,
			...busy.map((h) => this.#needOf(h.job?.kind ?? "") ?? GUESS),
		);
		return (busy.length + 1) * each <= this.#budget.workerBytes;
	}

	/**
	 * The next card and the free worker for it (none: a new one): the first
	 * in line, or one a little behind it whose pictures a free worker has
	 * decoded already, which saves most of its time.
	 */
	#pick(): { job: Job; h: Helper | undefined } {
		const free = this.#helpers.filter((h) => !h.job);
		const { kind } = this.#queue[0];
		for (const job of this.#queue.slice(0, 2 * this.#most)) {
			if (job.kind !== kind || !job.hint.length) continue;
			const h = free.find((h) => job.hint.every((p) => h.has.has(p)));
			if (h) return { job, h };
		}
		return { job: this.#queue[0], h: free[0] };
	}

	/** Gives waiting cards to free workers. */
	pump = () => {
		while (this.#queue.length && this.#fits(this.#queue[0])) {
			let { job, h } = this.#pick();
			this.#queue.splice(this.#queue.indexOf(job), 1);
			// A worker kept from larger cards may leave no room for this one.
			const total = this.#helpers.reduce((a, h) => a + h.bytes, 0);
			if (h && total > this.#budget.workerBytes) {
				const big = this.#helpers
					.filter((h) => !h.job)
					.reduce((a, b) => (b.bytes > a.bytes ? b : a));
				this.#end(big);
				h = this.#helpers.find((h) => !h.job);
			}
			this.#give(h ?? this.#start(), job);
		}
		clearTimeout(this.#idle);
		if (!this.#queue.length && this.#helpers.length)
			this.#idle = setTimeout(() => {
				for (const h of this.#helpers.filter((h) => !h.job)) this.#end(h);
			}, IDLE_MS);
	};

	#start(): Helper {
		const worker = new Worker(new URL("./worker.ts", import.meta.url), {
			type: "module",
		});
		const h: Helper = {
			worker,
			files: new Map(),
			job: null,
			bytes: 0,
			done: 0,
			has: new Set(),
		};
		worker.onmessage = (e) => this.#answer(h, e.data);
		worker.onerror = (e) => {
			e.preventDefault?.();
			this.#broke(h);
		};
		worker.onmessageerror = () => this.#broke(h);
		worker.postMessage({ op: "init", url: "", module: this.#module });
		if (this.#limits)
			worker.postMessage({ op: "limits", limits: this.#limits });
		this.#helpers.push(h);
		return h;
	}

	#end(h: Helper) {
		h.worker.terminate();
		this.#helpers = this.#helpers.filter((x) => x !== h);
	}

	#give(h: Helper, job: Job) {
		h.job = job;
		const put: [string, Uint8Array][] = [];
		const stubs: string[] = [];
		const remove: string[] = [];
		if (h.files !== this.#files) {
			for (const [p, d] of this.#files) {
				if (h.files.get(p) === d) continue;
				if (isLarge(p, d)) stubs.push(p);
				else put.push([p, d]);
			}
			for (const p of h.files.keys()) if (!this.#files.has(p)) remove.push(p);
			h.files = this.#files;
			h.worker.postMessage({ op: "sync", put, stubs, remove });
		}
		for (const p of job.hint) h.has.add(p);
		h.worker.postMessage({
			...job.msg,
			id: this.#nextId++,
			hint: job.hint,
			// Half of its share, so a card's own bitmaps have room.
			cache: Math.floor(this.#budget.workerBytes / this.#most / 2),
		});
	}

	#answer(
		h: Helper,
		data: {
			id?: number;
			need?: string[];
			ok?: boolean;
			refused?: boolean;
			error?: string;
			result?: unknown;
			memory?: number;
			trimmed?: boolean;
		},
	) {
		if (data.need) {
			h.worker.postMessage({
				op: "fill",
				files: data.need.map((p) => [p, h.files.get(p)]),
			});
			return;
		}
		const job = h.job;
		if (!data.ok && !(data.refused && data.id !== undefined)) {
			this.#broke(h);
			return;
		}
		// The answers to init, limits and sync.
		if (data.id === undefined || !job) return;
		h.job = null;
		h.bytes = data.memory ?? 0;
		h.done++;
		if (data.trimmed) h.has.clear();
		this.#need.set(
			job.kind,
			Math.min(this.#need.get(job.kind) ?? h.bytes, h.bytes),
		);
		const share = Math.max(
			this.#budget.workerBytes / Math.max(1, this.#most),
			this.#needOf(job.kind) ?? 0,
		);
		if (h.bytes > share || this.#helpers.length > this.#most) this.#end(h);
		if (data.ok) job.resolve(data.result);
		else job.reject(new Error(data.error));
		this.pump();
	}

	/**
	 * A worker failed: it could not start or ran out of memory. It is ended,
	 * and the preview's worker draws the card.
	 */
	#broke(h: Helper) {
		const job = h.job;
		if (!this.#helpers.includes(h)) return;
		// One that never drew a card: fewer from now on (none at 0).
		if (!h.done) this.#cap = Math.min(this.#cap, this.#helpers.length - 1);
		h.job = null;
		this.#end(h);
		if (job) this.#fallback(job.msg).then(job.resolve, job.reject);
		// Without a pool the rest goes the same way.
		if (!this.on)
			for (const j of this.#queue.splice(0))
				this.#fallback(j.msg).then(j.resolve, j.reject);
		this.pump();
	}
}

/**
 * Cards drawn in order: `next` gives the answers one by one as if each was
 * asked for then, while a few more are drawn ahead. `stop` drops those not
 * started: a `next` waiting for one rejects with an AbortError.
 */
export class Ahead<T> {
	#jobs: (() => Promise<T>)[];
	#size: () => number;
	#drop: () => void;
	#asked: Promise<T>[] = [];
	#stopped = false;

	constructor(
		jobs: (() => Promise<T>)[],
		size: () => number,
		drop: () => void,
	) {
		this.#jobs = jobs;
		this.#size = size;
		this.#drop = drop;
	}

	next(): Promise<T> {
		// As many as run at a time, and one each waiting for them.
		const n = this.#size();
		const window = n > 1 ? 2 * n : 1;
		while (this.#jobs.length && this.#asked.length < window) {
			const p = (this.#jobs.shift() as () => Promise<T>)();
			// An error is the caller's when it gets there.
			p.catch(() => {});
			this.#asked.push(p);
		}
		const p = this.#asked.shift();
		return (
			p ??
			Promise.reject(
				this.#stopped
					? new DOMException("cancelled", "AbortError")
					: new Error("no more cards"),
			)
		);
	}

	stop() {
		this.#stopped = true;
		this.#jobs = [];
		this.#drop();
	}
}
