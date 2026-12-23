// The Translate stage's state, kept while other stages are shown: the
// texts of the shown language (the core's `strings` op), the filters, the
// picked text, and the language check (each card evaluated in the languages
// and in the source, so only problems the translation brings count), which
// Review uses too.
import type { Diagnostic, Engine, LangsResult, StringsResult } from "../engine";
import { renderClock } from "../engine";
import type { CardRequest } from "../pool";
import type { Files } from "../project";
import type { Project } from "../state/project.svelte";
import { loadPref, savePref } from "../ui/drag";
import type { Flagged } from "./drafts";
import { Drafts } from "./drafts.svelte";
import { type FindingKind, KINDS, sameFor } from "./langcheck";
import { PREVIEW_LAYOUTS, type PreviewLayout } from "./previewgrid";
import { LangRenders } from "./renders.svelte";
import type { Sort } from "./rows";
import { entryKey, stringsPath } from "./strings";

const KEY = "yoshida.translate";

/** Which texts the table shows. */
export type StatusFilter =
	| "all"
	| "missing"
	| "todo"
	| "done"
	| "drafts"
	| "problems"
	| "repeated"
	| "unused";

/** Problems a language brings to a set's cards: by card id, those the source does not have. */
export type FitCheck = {
	files: Files;
	byCard: Map<string, Diagnostic[]>;
	/** Stopped before the set's last card. */
	partial?: boolean;
};

const diagKey = (d: Diagnostic) =>
	[d.code, d.file, d.path, d.card ?? "", d.message].join("\u0000");

export class TranslateUi {
	/** The texts of the language last asked for. */
	result = $state.raw<StringsResult | null>(null);
	/** The language and check `result` belongs to. */
	resultFor = "";
	loading = $state(false);
	error = $state("");
	set = $state("");
	status = $state<StatusFilter>("all");
	query = $state("");
	/** Only the texts with this source text; "" for all. */
	same = $state("");
	/** The column the table is sorted by; null for the project's order. */
	sort = $state.raw<Sort | null>(null);
	/** Texts of design layers in the table too. */
	designs = $state(true);
	/** Texts without letters (numbers, only `{…}`) in the table too. */
	free = $state(false);
	/** The picked text (`entryKey`). */
	selected = $state<string | null>(null);
	/** Fit checks by `lang\0set`. */
	fit = $state.raw(new Map<string, FitCheck>());
	/** The language check that runs: cards done and all. */
	fitRunning = $state.raw<{ done: number; total: number } | null>(null);
	/** The language check's window, its filters and the row picked. */
	listOpen = $state(false);
	/** Languages left out of the check and its list. */
	listOff = $state.raw(new Set<string>());
	listKinds = $state.raw(new Set<FindingKind>(KINDS.map((k) => k.id)));
	listSet = $state("");
	listAt = $state("");
	/** The texts of each language, for the list; with the check they belong to. */
	texts = $state.raw(
		new Map<string, { check: unknown; result: StringsResult }>(),
	);
	/** How the preview shows the card, remembered in this browser. */
	layout = $state<PreviewLayout>("side");
	/** Languages left out of the preview's grid. */
	gridOff = $state.raw(new Set<string>());
	/** The preview's pictures, kept while other stages are shown. */
	readonly renders: LangRenders;
	#stopFit: (() => void) | null = null;
	#textsRun = 0;
	/** Which strings are drafts from a translation service. */
	readonly drafts: Drafts;
	/** Drafts of the last run that were not written, and for which language. */
	flagged = $state.raw<{ lang: string; list: Flagged[] } | null>(null);
	/** Counts the projects shown: a run started for another one writes nothing. */
	epoch = 0;
	#gen = 0;
	#engine: Engine;
	#project: Project;

	constructor(host: { engine: Engine; project: Project }) {
		this.#engine = host.engine;
		this.#project = host.project;
		this.renders = new LangRenders(host.engine);
		this.drafts = new Drafts(host.project);
		const { layout } = loadPref(KEY, { layout: "side" });
		this.layout = PREVIEW_LAYOUTS.find((l) => l === layout) ?? "side";
	}

	setLayout(l: PreviewLayout) {
		this.layout = l;
		savePref(KEY, { layout: l });
	}

	/** Another project: nothing of the last one stays. */
	reset() {
		this.#gen++;
		this.result = null;
		this.resultFor = "";
		this.error = "";
		this.set = "";
		this.status = "all";
		this.query = "";
		this.same = "";
		this.sort = null;
		this.selected = null;
		this.#lastCheck = null;
		this.fit = new Map();
		this.cards = new Map();
		this.gridOff = new Set();
		this.renders.reset();
		this.stopFit();
		this.fitRunning = null;
		this.#run++;
		this.listOff = new Set();
		this.listSet = "";
		this.listAt = "";
		this.#textsRun++;
		this.texts = new Map();
		this.drafts.reset();
		this.flagged = null;
		this.epoch++;
	}

	/** Asks the core for the texts of `lang` once per check of the project. */
	async load(lang: string, check: unknown) {
		if (this.resultFor === lang && this.#lastCheck === check) return;
		this.resultFor = lang;
		this.#lastCheck = check;
		const gen = ++this.#gen;
		this.loading = true;
		try {
			const r = await this.#engine.strings(lang || undefined);
			if (gen !== this.#gen) return;
			this.result = r;
			this.error = "";
		} catch (e) {
			if (gen !== this.#gen) return;
			this.error = (e as Error).message;
		} finally {
			if (gen === this.#gen) this.loading = false;
		}
	}
	#lastCheck: unknown = null;

	/** The check of a set in a language, if it ran on the files as they are now. */
	fitOf(lang: string, set: string): FitCheck | undefined {
		const f = this.fit.get(`${lang}\u0000${set}`);
		return f && !f.partial && this.#fresh(lang, f.files) ? f : undefined;
	}

	/** Whether what was found on `files` still holds; the last answers are kept, as every row asks. */
	#fresh(lang: string, files: Files) {
		const now = this.#project.files;
		let known = this.#same.get(files);
		if (known?.now !== now) {
			known = { now, langs: new Map() };
			this.#same.set(files, known);
		}
		let same = known.langs.get(lang);
		if (same === undefined) {
			same = sameFor(lang, files, now);
			known.langs.set(lang, same);
		}
		return same;
	}
	#same = new WeakMap<Files, { now: Files; langs: Map<string, boolean> }>();

	/** Problems the language brings to one card: from a fit check, else from the preview; undefined when not known. */
	cardFit(lang: string, set: string, card: string): Diagnostic[] | undefined {
		const f = this.fitOf(lang, set);
		if (f) return f.byCard.get(card) ?? [];
		const p = this.cards.get(`${lang}\u0000${set}\u0000${card}`);
		return p && this.#fresh(lang, p.files) ? p.problems : undefined;
	}

	/** What the preview found for single cards, by `lang\0set\0card`. */
	cards = $state.raw(
		new Map<string, { files: Files; problems: Diagnostic[] }>(),
	);

	/** Keeps what the preview found for one card. */
	keepCard(
		lang: string,
		set: string,
		card: string,
		files: Files,
		problems: Diagnostic[],
	) {
		if (files !== this.#project.files) return;
		const was = this.cards.get(`${lang}\u0000${set}\u0000${card}`);
		const keys = (l: Diagnostic[]) => l.map(diagKey).join("\n");
		if (was?.files === files && keys(was.problems) === keys(problems)) return;
		const next = new Map(this.cards);
		// Only what still holds: a review or another language's strings change nothing.
		for (const [k, v] of next)
			if (!this.#fresh(k.slice(0, k.indexOf("\u0000")), v.files))
				next.delete(k);
		next.set(`${lang}\u0000${set}\u0000${card}`, { files, problems });
		this.cards = next;
	}

	/**
	 * Evaluates every card of `sets` in the source language and in `langs`
	 * (without drawing) on the render workers. What is known for the files as
	 * they are is not done again, unless nothing else is left. A language
	 * without a strings file draws the source: like `yoshida check`, only its
	 * missing strings count.
	 */
	async checkFit(langs: string[], sets: string[]) {
		if (this.fitRunning) return;
		const run = ++this.#run;
		const files = this.#project.files;
		const infos = sets.flatMap(
			(name) => this.#project.sets.find((s) => s.name === name && s.ok) ?? [],
		);
		const all = infos.some((s) => langs.some((l) => !this.fitOf(l, s.name)));
		const todo = infos.map((set) => ({
			set,
			langs: langs.filter((l) => !all || !this.fitOf(l, set.name)),
		}));
		const drawn = (l: string) => files.has(stringsPath(l));
		const clock = renderClock();
		const jobs = todo.flatMap(({ set, langs }): CardRequest[] => {
			const asked = langs.filter(drawn);
			return asked.length
				? set.cards.map((_, card) => ({
						op: "langs",
						later: true,
						args: { set: set.name, card, langs: asked, ...clock },
					}))
				: [];
		});
		let stopped = false;
		const cards = this.#engine.ahead<LangsResult>(jobs);
		this.#stopFit = () => {
			stopped = true;
			cards.stop();
		};
		this.fitRunning = { done: 0, total: jobs.length };
		const t0 = performance.now();
		let shown = t0;
		let done = 0;
		let failed = "";
		for (const { set, langs } of todo) {
			const found = new Map(
				langs.map((l) => [l, new Map<string, Diagnostic[]>()]),
			);
			let at = 0;
			if (langs.some(drawn))
				try {
					for (const card of set.cards) {
						if (stopped) break;
						const r = await cards.next();
						if (run !== this.#run) return;
						for (const { lang, diagnostics } of r.langs) {
							const list = diagnostics.filter((d) => d.severity !== "hint");
							const byCard = found.get(lang);
							if (list.length && byCard)
								byCard.set(card.id, [...(byCard.get(card.id) ?? []), ...list]);
						}
						at++;
						done++;
						// Not for every card: the page has more to do than count.
						if (performance.now() - shown > 80) {
							shown = performance.now();
							this.fitRunning = { done, total: jobs.length };
						}
					}
				} catch (e) {
					if (run !== this.#run) return;
					if (!stopped) failed = (e as Error).message ?? String(e);
				}
			else at = set.cards.length;
			const partial = at < set.cards.length;
			// Nothing seen of it: what was known before stays.
			if (at || !partial) {
				const next = new Map(this.fit);
				for (const [lang, byCard] of found)
					next.set(`${lang}\u0000${set.name}`, {
						files,
						byCard,
						...(partial && drawn(lang) ? { partial } : {}),
					});
				this.fit = next;
			}
			if (stopped || failed) break;
		}
		cards.stop();
		this.#stopFit = null;
		this.fitRunning = null;
		const n = `${done.toLocaleString("en")} card${done === 1 ? "" : "s"}`;
		this.#project.say(
			failed
				? `Could not check the languages: ${failed}`
				: stopped
					? `Language check stopped after ${n}.`
					: `Checked ${n} in ${langs.join(", ")}.`,
		);
	}
	#run = 0;

	stopFit() {
		this.#stopFit?.();
	}

	/** Asks the core for the texts of each language once per check of the project, for the list. */
	async loadTexts(langs: string[], check: unknown) {
		const run = ++this.#textsRun;
		for (const lang of langs) {
			if (this.texts.get(lang)?.check === check) continue;
			try {
				const result = await this.#engine.strings(lang);
				if (run !== this.#textsRun) return;
				this.texts = new Map(this.texts).set(lang, { check, result });
			} catch {
				// The Translate stage says why the texts cannot be read.
				if (run !== this.#textsRun) return;
			}
		}
	}

	/** The first text of a card, by its key, as far as the language's texts are known. */
	textOf(lang: string, set: string, card: string | undefined): string | null {
		const e = this.texts
			.get(lang)
			?.result.entries.find(
				(e) =>
					e.kind === "card" && e.set === set && e.card === card && e.needed,
			);
		return e ? entryKey(e) : null;
	}

	/** Shows one text in the table, whatever the filters were. */
	show(key: string | null, status: StatusFilter = "all") {
		this.status = status;
		this.query = "";
		this.same = "";
		this.set = "";
		this.designs = true;
		this.selected = key;
	}
}
