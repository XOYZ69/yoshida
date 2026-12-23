// The Translate stage's state, kept while other stages are shown: the
// texts of the shown language (the core's `strings` op), the filters, the
// picked text and the fit checks (each card evaluated in the language and
// in the source, so only problems the translation brings count).
import type { Clock, Diagnostic, Engine, StringsResult } from "../engine";
import { renderClock } from "../engine";
import type { Files } from "../project";
import type { Project } from "../state/project.svelte";
import { loadPref, savePref } from "../ui/drag";
import { PREVIEW_LAYOUTS, type PreviewLayout } from "./previewgrid";
import { LangRenders } from "./renders.svelte";
import type { Sort } from "./rows";

const KEY = "yoshida.translate";

/** Which texts the table shows. */
export type StatusFilter =
	| "all"
	| "missing"
	| "todo"
	| "done"
	| "problems"
	| "repeated"
	| "unused";

/** Problems a language brings to a set's cards: by card id, those the source does not have. */
export type FitCheck = { files: Files; byCard: Map<string, Diagnostic[]> };

/** Fit problems: text that does not fit (3203) or is longer than max_length (2002). */
export const FIT_CODES = new Set([3203, 2002]);

const diagKey = (d: Diagnostic) =>
	[d.code, d.file, d.path, d.card ?? "", d.message].join("\u0000");

/** The problems of `lang` that the source does not have, by card id. */
export function newProblems(
	inLang: Diagnostic[],
	inSource: Diagnostic[],
): Map<string, Diagnostic[]> {
	// The message names the text, which differs between languages: compare without it.
	const k = (d: Diagnostic) =>
		[d.code, d.file, d.path, d.card ?? ""].join("\u0000");
	const before = new Set(inSource.map(k));
	const out = new Map<string, Diagnostic[]>();
	const seen = new Set<string>();
	for (const d of inLang) {
		if (
			d.severity === "hint" ||
			d.file.startsWith("lang/") ||
			before.has(k(d)) ||
			!d.card
		)
			continue;
		const key = diagKey(d);
		if (seen.has(key)) continue;
		seen.add(key);
		const list = out.get(d.card) ?? [];
		list.push(d);
		out.set(d.card, list);
	}
	return out;
}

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
	fitRunning = $state("");
	/** How the preview shows the card, remembered in this browser. */
	layout = $state<PreviewLayout>("side");
	/** Languages left out of the preview's grid. */
	gridOff = $state.raw(new Set<string>());
	/** The preview's pictures, kept while other stages are shown. */
	readonly renders: LangRenders;
	#stopFit = false;
	#gen = 0;
	#engine: Engine;
	#project: Project;

	constructor(host: { engine: Engine; project: Project }) {
		this.#engine = host.engine;
		this.#project = host.project;
		this.renders = new LangRenders(host.engine);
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
		this.#stopFit = true;
		this.fitRunning = "";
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

	/** The fit check of a set in a language, if it ran on the files as they are now. */
	fitOf(lang: string, set: string): FitCheck | undefined {
		const f = this.fit.get(`${lang}\u0000${set}`);
		return f && f.files === this.#project.files ? f : undefined;
	}

	/** Problems the language brings to one card: from a fit check, else from the preview; undefined when not known. */
	cardFit(lang: string, set: string, card: string): Diagnostic[] | undefined {
		const f = this.fitOf(lang, set);
		if (f) return f.byCard.get(card) ?? [];
		const p = this.cards.get(`${lang}\u0000${set}\u0000${card}`);
		return p && p.files === this.#project.files ? p.problems : undefined;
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
		// Only the cards of the files as they are now.
		for (const [k, v] of next) if (v.files !== files) next.delete(k);
		next.set(`${lang}\u0000${set}\u0000${card}`, { files, problems });
		this.cards = next;
	}

	/**
	 * Evaluates every card of `sets` in `lang` and in the source language
	 * (without drawing), one set at a time; stoppable between sets.
	 */
	async checkFit(lang: string, sets: string[], clock: Clock = renderClock()) {
		if (this.fitRunning) return;
		this.#stopFit = false;
		const gen = this.#gen;
		try {
			for (let i = 0; i < sets.length; i++) {
				if (this.#stopFit || gen !== this.#gen) break;
				const set = sets[i];
				this.fitRunning = `${i + 1} / ${sets.length}`;
				const files = this.#project.files;
				const [inLang, inSource] = await Promise.all([
					this.#engine.checkCards(set, clock, lang),
					this.#engine.checkCards(set, clock),
				]);
				if (gen !== this.#gen) return;
				this.fit = new Map(this.fit).set(`${lang}\u0000${set}`, {
					files,
					byCard: newProblems(inLang.diagnostics, inSource.diagnostics),
				});
			}
		} finally {
			if (gen === this.#gen) this.fitRunning = "";
		}
	}

	stopFit() {
		this.#stopFit = true;
	}
}
