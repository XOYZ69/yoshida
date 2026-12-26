// What the Review stage keeps while other stages are shown: its filters,
// thumbnail size and view (in this browser), the thumbnails, the pictures
// kept at approval and the before/after of the current card.

import { untrack } from "svelte";
import { hostWord, isDesktop, keptWhere } from "../desktop.ts";
import type { CardInfo, Diagnostic, Engine, SetInfo } from "../engine";
import { renderClock } from "../engine";
import { designFingerprint } from "../qa";
import { budget } from "../settings/state.svelte";
import { encodeSmall } from "../smallpicture";
import type { Project } from "../state/project.svelte";
import type { Review } from "../state/review.svelte";
import { loadPref, savePref } from "../ui/drag";
import {
	type ApprovedPicture,
	getPicture,
	latestPicture,
	onStorageError,
	pictureKey,
	pictureScale,
	prunePictures,
	putPicture,
} from "./approved";
import {
	type PixelDiff,
	pixelDiff,
	type ValueChange,
	valueChanges,
} from "./diff";
import type { Filter, ProblemFilter, StatusFilter } from "./items";
import { PROXY_BOX, pixelsOf, Thumbs } from "./thumbs.svelte";

export type View = "grid" | "large" | "diff";
export type DiffMode = "side" | "swipe" | "pixels";
export type Size = "s" | "m" | "l" | "xl";

/** The picture box of a thumbnail per size, in CSS pixels. */
export const SIZES: Record<Size, { w: number; h: number }> = {
	s: { w: 76, h: 106 },
	m: { w: 108, h: 150 },
	l: PROXY_BOX,
	xl: { w: 340, h: 476 },
};

/** An approval just recorded, for its picture. */
export type Approval = {
	set: string;
	index: number;
	id: string;
	hash: string;
	values: Record<string, unknown>;
	design: string;
	/** The target language approved, "" for the source. */
	lang: string;
};

/** The before/after of one card. */
export type CardDiff =
	| { state: "loading"; for: string }
	| { state: "none"; for: string; why: string }
	| { state: "error"; for: string; why: string }
	| {
			state: "ready";
			for: string;
			picture: Omit<ApprovedPicture, "blob">;
			before: ImageData;
			after: ImageData;
			/** Null when the sizes differ. */
			pixels: PixelDiff | null;
			values: ValueChange[];
			/** In a target language: the translations that changed. */
			texts: ValueChange[];
			designChanged: boolean;
	  };

type Host = {
	readonly project: Project;
	readonly engine: Pick<Engine, "render" | "picture" | "lanes" | "parallel">;
	readonly review: Review;
	/** Whether the Review stage is shown. */
	shown: () => boolean;
	idle: () => boolean;
	checked: () => Set<string>;
	diagnosticKey: (d: Diagnostic) => string;
};

const KEY = "yoshida.review-stage";
const VIEWS: View[] = ["grid", "large", "diff"];
const MODES: DiffMode[] = ["side", "swipe", "pixels"];
const STATUSES: StatusFilter[] = [
	"all",
	"review",
	"unreviewed",
	"approved",
	"stale",
	"needs-changes",
];

export class ReviewStageUi {
	status = $state<StatusFilter>("all");
	set = $state("");
	problems = $state<ProblemFilter>("all");
	size = $state<Size>("m");
	view = $state<View>("grid");
	diffMode = $state<DiffMode>("side");
	/** Go to the next card the filter keeps after a mark. */
	advance = $state(false);
	/** Where the swipe divides before (left) and after (right), 0 to 1. */
	swipe = $state(0.5);
	diff = $state.raw<CardDiff | null>(null);
	/** The target language shown and reviewed; "" for the source. */
	lang = $state("");
	/** Pictures being kept (approvals waiting for their render). */
	keeping = $state(0);
	readonly thumbs: Thumbs;
	#host: Host;
	#queue: Approval[] = [];
	#draining = false;
	#gen = 0;
	#started = false;
	#id: string | null = null;
	#name = "";
	#pruned = new Set<string>();
	#storageTold = false;

	constructor(host: Host) {
		this.#host = host;
		this.thumbs = new Thumbs({
			project: host.project,
			engine: host.engine,
			cap: () => budget().proxies,
			shown: () => host.shown() && this.view === "grid",
			idle: host.idle,
			checked: host.checked,
			diagnosticKey: host.diagnosticKey,
		});
		const saved = loadPref<Record<string, unknown>>(KEY, {});
		if (STATUSES.includes(saved.status as StatusFilter))
			this.status = saved.status as StatusFilter;
		if (Object.hasOwn(SIZES, saved.size as string))
			this.size = saved.size as Size;
		if (VIEWS.includes(saved.view as View) && saved.view !== "diff")
			this.view = saved.view as View;
		if (MODES.includes(saved.diffMode as DiffMode))
			this.diffMode = saved.diffMode as DiffMode;
		if (saved.problems === "errors" || saved.problems === "warnings")
			this.problems = saved.problems;
		this.advance = saved.advance === true;
		this.#fitThumbs();
		// Said once a session: the diffs need the pictures.
		onStorageError(() => {
			if (this.#storageTold) return;
			this.#storageTold = true;
			host.project.say(
				`${isDesktop() ? "This app" : "This browser"} cannot keep pictures of approved cards (its storage is full or not available), so the before and after cannot be shown.`,
			);
		});
		$effect.pre(() => this.follow(host.project.id, host.project.name));
		// Shown again (after another stage, or a project finished loading):
		// draw what is in view.
		$effect(() => {
			if (host.shown() && this.view === "grid")
				untrack(() => this.thumbs.poke());
		});
	}

	/** Whether the editor is free for a render now. */
	idle = () => this.#host.idle();

	get filter(): Filter {
		return { status: this.status, set: this.set, problems: this.problems };
	}

	save() {
		savePref(KEY, {
			status: this.status,
			size: this.size,
			view: this.view === "diff" ? "grid" : this.view,
			diffMode: this.diffMode,
			problems: this.problems,
			advance: this.advance,
		});
	}

	setSize(s: Size) {
		this.size = s;
		this.#fitThumbs();
		this.save();
		this.thumbs.poke();
	}

	/** The proxies are shown at the size chosen; XL may need larger renders. */
	#fitThumbs() {
		this.thumbs.box = SIZES[this.size];
		this.thumbs.sharpen = this.size === "xl";
	}

	/** Shows a set (or every set, "") with a status filter, as the Project stage asks. */
	show(set: string | undefined, status: StatusFilter = "all") {
		this.set = set ?? "";
		this.status = status;
		this.problems = "all";
		this.view = "grid";
		// The status asked for is of the source language.
		this.lang = "";
		this.save();
	}

	/** Shows cards of a set in a target language, whatever the filters were; the view stays. */
	showLang(set: string, lang: string) {
		if (this.set !== set) this.set = "";
		this.status = "all";
		this.problems = "all";
		this.lang = lang;
		this.save();
	}

	/** The project key: its id in this browser, else its name. */
	projectKeys(): string[] {
		const p = this.#host.project;
		return p.id ? [p.id, `name:${p.name}`] : [`name:${p.name}`];
	}

	/**
	 * Another project is shown: forget what belongs to the last one. An
	 * example that gets saved (an id for the first time) is the same project.
	 */
	follow(id: string | null, name: string) {
		const same =
			this.#started &&
			(id !== null
				? id === this.#id || (this.#id === null && name === this.#name)
				: this.#id === null && name === this.#name);
		this.#started = true;
		this.#id = id;
		this.#name = name;
		if (same) return;
		this.#gen++;
		this.#queue = [];
		this.thumbs.reset();
		this.diff = null;
		this.set = "";
		this.lang = "";
		if (this.view === "diff") this.view = "grid";
	}

	// ------------------------------------------------------------ pictures kept at approval

	/** An approval was recorded: keep a picture of the card as it is now. */
	keep = (a: Approval) => {
		this.#queue.push(a);
		this.keeping = this.#queue.length;
		void this.#drain();
	};

	/** The card's current hash (in the language `lang`), or "" when the set or card is gone. */
	#hashNow({ set, index, id, lang }: Approval) {
		const { project, review } = this.#host;
		if (lang) {
			const r = review.langReview(set, index, lang);
			return r?.id === id ? r.hash : "";
		}
		const si = project.sets.findIndex((s) => s.name === set);
		const c = project.sets[si]?.cards[index];
		if (!c || c.id !== id) return "";
		return review.sets[si]?.cards[index]?.hash ?? "";
	}

	async #waitIdle(gen: number) {
		const t0 = performance.now();
		while (!this.#host.idle()) {
			if (gen !== this.#gen || performance.now() - t0 > 30000) return false;
			await new Promise((r) => setTimeout(r, 100));
		}
		return gen === this.#gen;
	}

	/** Renders `card` of `set` in `lang` ("" for the source) at `scale` (learning the canvas first when it is not known). */
	async #render(
		set: string,
		index: number,
		card: CardInfo,
		lang: string,
		scale?: number,
	) {
		const inLang = lang ? { lang } : {};
		let s = scale;
		if (s === undefined) {
			let c = this.thumbs.canvasOf(set, card);
			if (!c.w || !c.h) {
				const probe = await this.#host.engine.render({
					set,
					card: index,
					...renderClock(),
					...inLang,
					preview: true,
					format: "rgba",
					scale: 0.1,
				});
				this.thumbs.learn(set, card, probe);
				c = {
					w: card.canvas?.width ?? probe.canvas_width ?? 0,
					h: card.canvas?.height ?? probe.canvas_height ?? 0,
				};
			}
			s = pictureScale(c.w, c.h);
		}
		const r = await this.#host.engine.render({
			set,
			card: index,
			...renderClock(),
			...inLang,
			preview: true,
			format: "rgba",
			scale: s,
		});
		this.thumbs.learn(set, card, r);
		return { r, scale: s };
	}

	async #drain() {
		if (this.#draining) return;
		this.#draining = true;
		try {
			while (this.#queue.length) {
				const a = this.#queue[0];
				const gen = this.#gen;
				const project = this.projectKeys()[0];
				if (!(await this.#waitIdle(gen))) {
					if (gen !== this.#gen) continue;
					this.#queue.shift();
					continue;
				}
				// Changed since the approval (or gone): the picture would not be of what was approved.
				const card = this.#host.project.sets.find((s) => s.name === a.set)
					?.cards[a.index];
				if (!card || this.#hashNow(a) !== a.hash) {
					this.#queue.shift();
					this.keeping = this.#queue.length;
					continue;
				}
				try {
					const { r, scale } = await this.#render(a.set, a.index, card, a.lang);
					if (gen === this.#gen && r.width && this.#hashNow(a) === a.hash) {
						const texts =
							a.lang && this.#host.review.textsOf(a.set, a.index, a.lang);
						const blob = await encodeSmall(pixelsOf(r), r.width, r.height, 1);
						if (blob)
							await putPicture({
								key: pictureKey(project, a.hash),
								project,
								hash: a.hash,
								set: a.set,
								id: a.id,
								values: a.values,
								print: designFingerprint(this.#host.project.files, a.design)
									.print,
								...(texts ? { lang: a.lang, texts } : {}),
								width: r.width,
								height: r.height,
								scale,
								blob,
								at: Date.now(),
							});
						// The diff of this card waits for its picture.
						if (this.diff && this.diff.for.endsWith(`\u0000${a.hash}`))
							this.diff = null;
					}
				} catch {
					// No picture for this one (no storage, render failed).
				}
				if (gen === this.#gen) this.#queue.shift();
				this.keeping = this.#queue.length;
			}
		} finally {
			this.#draining = false;
			this.keeping = this.#queue.length;
		}
	}

	/**
	 * Once per project and session: drops old pictures no review uses, under
	 * every key of the project. `what` gives the hashes reviews record and the
	 * cards (`cardSlot`) that have a review; null leaves the pictures alone
	 * for now (qa.json cannot be read).
	 */
	prune(what: () => { used: Set<string>; cards: Set<string> } | null) {
		const keys = this.projectKeys().filter((k) => !this.#pruned.has(k));
		if (!keys.length) return;
		const w = what();
		if (!w) return;
		for (const project of keys) {
			this.#pruned.add(project);
			void prunePictures(project, w.used, w.cards);
		}
	}

	// ------------------------------------------------------------ before and after

	/**
	 * Loads the before/after of `card` of `set` unless it is loaded or
	 * loading. `mark` is the card's review: an approval compares with the
	 * picture of its hash; a card marked as needing changes (which records
	 * the hash it was marked at) with the picture of that hash or else the
	 * card's latest approved picture. `version` names the project's files as
	 * they are (another number after an edit), `lang` the target language
	 * compared ("" for the source).
	 */
	async loadDiff(
		set: SetInfo,
		index: number,
		mark: { status?: string; hash: string } | undefined,
		version: number,
		lang = "",
		force = false,
	) {
		const card = set.cards[index];
		if (!card) return;
		const hash = mark?.status ? mark.hash : "";
		const forKey = `${set.name}\u0000${lang}\u0000${index}\u0000${card.id}\u0000${JSON.stringify(card.values)}\u0000${version}\u0000${mark?.status ?? ""}\u0000${hash}`;
		if (!force && this.diff?.for === forKey) return;
		const gen = this.#gen;
		if (!hash) {
			this.diff = {
				state: "none",
				for: forKey,
				why: "This card has no approval to compare with.",
			};
			return;
		}
		this.diff = { state: "loading", for: forKey };
		const keys = this.projectKeys();
		let pic = await getPicture(keys, hash);
		if (!pic && mark?.status === "needs-changes")
			pic = await latestPicture(keys, set.name, card.id, lang);
		if (gen !== this.#gen || this.diff?.for !== forKey) return;
		if (!pic) {
			this.diff = {
				state: "none",
				for: forKey,
				why:
					mark?.status === "approved"
						? `No picture of the approved card ${keptWhere()}. yoshida keeps one when a card is approved here; this approval was made elsewhere (another ${isDesktop() ? "computer" : "browser"}, a teammate, or before pictures were kept).`
						: `This card has not been approved in ${hostWord()}, so there is no approved picture to compare with.`,
			};
			return;
		}
		try {
			const before = await decode(pic.blob);
			if (this.diff?.for !== forKey) return;
			if (!(await this.#waitIdle(gen))) {
				if (gen === this.#gen && this.diff?.for === forKey)
					this.diff = {
						state: "error",
						for: forKey,
						why: "The editor stayed busy.",
					};
				return;
			}
			if (this.diff?.for !== forKey) return;
			const { r } = await this.#render(set.name, index, card, lang, pic.scale);
			if (gen !== this.#gen || this.diff?.for !== forKey) return;
			if (!r.width) {
				this.diff = {
					state: "error",
					for: forKey,
					why: "The card cannot be drawn now; see the problems.",
				};
				return;
			}
			const after = new ImageData(
				new Uint8ClampedArray(r.bin),
				r.width,
				r.height,
			);
			const same =
				before.width === after.width && before.height === after.height;
			const { blob: _b, ...picture } = pic;
			this.diff = {
				state: "ready",
				for: forKey,
				picture,
				before,
				after,
				pixels: same
					? pixelDiff(before.data, after.data, after.width, after.height)
					: null,
				values: valueChanges(pic.values, card.values),
				texts: lang
					? valueChanges(
							pic.texts ?? {},
							this.#host.review.textsOf(set.name, index, lang),
						)
					: [],
				designChanged:
					designFingerprint(this.#host.project.files, set.design).print !==
					pic.print,
			};
		} catch (e) {
			if (this.diff?.for === forKey)
				this.diff = { state: "error", for: forKey, why: (e as Error).message };
		}
	}
}

/** A kept picture's pixels. */
async function decode(blob: Blob): Promise<ImageData> {
	const bmp = await createImageBitmap(blob);
	const c = new OffscreenCanvas(bmp.width, bmp.height);
	const ctx = c.getContext("2d");
	if (!ctx) throw new Error("The kept picture cannot be read.");
	ctx.drawImage(bmp, 0, 0);
	const out = ctx.getImageData(0, 0, bmp.width, bmp.height);
	bmp.close();
	return out;
}
