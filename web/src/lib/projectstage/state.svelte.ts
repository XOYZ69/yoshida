// What the Project stage keeps while other stages are shown: the section,
// filter and folded designs (the section in this browser, the rest for the
// session), and the card checks and render times that ran, with the files
// they ran on so an edit marks them out of date. Checks run
// on the render workers (pool.ts), a few sets at a time; measuring runs one
// design after another in the preview's worker, so nothing else skews the
// times. Stop takes effect after what is in progress.
import { type Diagnostic, type Engine, renderClock } from "../engine";
import { Ahead } from "../pool";
import { type Files, MANIFEST, textOf } from "../project";
import type { Project } from "../state/project.svelte";
import { loadPref, savePref } from "../ui/drag";
import { manifestSetName, readManifest } from "./manifest";
import { type CardCheck, ownDiagnostics } from "./todo";

/** Set names of yoshida.json by position. */
function manifestNames(files: Files): string[] {
	const d = files.get(MANIFEST);
	const sets = readManifest(d ? textOf(d) : undefined).doc?.sets;
	return Array.isArray(sets) ? sets.map((s, i) => manifestSetName(s, i)) : [];
}

export type Section = "overview" | "stats" | "settings" | "backup";

export type Selection =
	| { kind: "project" }
	| { kind: "design"; design: string }
	| { kind: "set"; set: string };

export type Measure = {
	set: string;
	cards: number[];
	times: number[];
	cold: number[];
	width: number;
	height: number;
	errors: number;
	/** Cards that drew no bitmap (left out of `times`). */
	failed: number;
	files: Files;
	error: string;
};

type Run = {
	kind: "check" | "measure";
	done: number;
	total: number;
	label: string;
};

type Host = { readonly project: Project; readonly engine: Engine };

const KEY = "yoshida.project-stage";

export class ProjectStageUi {
	section = $state<Section>("overview");
	filter = $state("");
	/** Only designs and sets with something left to do. */
	todoOnly = $state(false);
	collapsed = $state.raw(new Set<string>());
	selected = $state.raw<Selection | null>(null);
	checks = $state.raw(
		new Map<string, { diagnostics: Diagnostic[]; files: Files; ms: number }>(),
	);
	/** Render times by design path. */
	costs = $state.raw(new Map<string, Measure>());
	/** The engine's memory after the last measurement, in bytes. */
	memory = $state(0);
	running = $state<Run | null>(null);
	#stop = false;
	#gen = 0;
	#host: Host;
	#started = false;
	#id: string | null = null;
	#name = "";

	constructor(host: Host) {
		this.#host = host;
		const saved = loadPref(KEY, { section: "overview" });
		// Follows the open project even while another stage is shown, so a
		// check that runs on stops when the project changes.
		$effect.pre(() => this.follow(host.project.id, host.project.name));
		if (
			saved.section === "stats" ||
			saved.section === "settings" ||
			saved.section === "backup"
		)
			this.section = saved.section;
	}

	setSection(s: Section) {
		this.section = s;
		savePref(KEY, { section: s });
	}

	/**
	 * Another project is shown: forget what ran on the last one. An example
	 * that gets saved (an id for the first time) or a project renamed is
	 * the same project.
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
		this.#stop = true;
		this.running = null;
		this.checks = new Map();
		this.costs = new Map();
		this.selected = null;
		this.collapsed = new Set();
		this.filter = "";
	}

	toggle(design: string) {
		const next = new Set(this.collapsed);
		if (next.has(design)) next.delete(design);
		else next.add(design);
		this.collapsed = next;
	}

	/** Folds these designs and opens every other. */
	collapse(designs: string[]) {
		this.collapsed = new Set(designs);
	}

	/** The card checks as the to-do list reads them. */
	cardChecks(files: Files): Map<string, CardCheck> {
		const out = new Map<string, CardCheck>();
		for (const [set, c] of this.checks)
			out.set(set, {
				diagnostics: c.diagnostics,
				ms: c.ms,
				outdated: c.files !== files,
			});
		return out;
	}

	stop = () => {
		this.#stop = true;
	};

	/** Evaluates every card of each set (no drawing), a few sets at a time. */
	async check(sets: string[]) {
		if (this.running || !sets.length) return;
		const { project, engine } = this.#host;
		const gen = ++this.#gen;
		this.#stop = false;
		this.running = {
			kind: "check",
			done: 0,
			total: sets.length,
			label: sets[0],
		};
		let failed = "";
		const rest = new AbortController();
		const answers = new Ahead(
			sets.map((set) => async () => {
				const files = project.files;
				const r = await engine.checkCards(
					set,
					renderClock(),
					undefined,
					rest.signal,
				);
				return { files, ...r };
			}),
			() => engine.lanes,
			() => rest.abort(),
		);
		for (const [i, set] of sets.entries()) {
			if (this.#stop || gen !== this.#gen) break;
			this.running = { kind: "check", done: i, total: sets.length, label: set };
			try {
				const { files, ...r } = await answers.next();
				if (gen !== this.#gen) break;
				// Only the set's own: the check repeats the whole project's.
				const info = project.sets.find((s) => s.name === set);
				const diagnostics = info
					? ownDiagnostics(
							r.diagnostics,
							info,
							project.sets,
							manifestNames(files),
						)
					: r.diagnostics;
				const next = new Map(this.checks);
				next.set(set, {
					diagnostics,
					files,
					ms: r.ms,
				});
				this.checks = next;
			} catch (e) {
				failed = `${set}: ${(e as Error).message}`;
			}
		}
		answers.stop();
		if (gen !== this.#gen) return;
		const n = sets.length;
		project.say(
			failed
				? `Could not check ${failed}`
				: this.#stop
					? "Card check stopped."
					: `Checked the cards of ${n} set${n === 1 ? "" : "s"}.`,
		);
		this.running = null;
	}

	/** Times a few cards of each design's sample set in the worker. */
	async measure(list: { design: string; set: string; cards: number[] }[]) {
		if (this.running || !list.length) return;
		const { project, engine } = this.#host;
		const gen = ++this.#gen;
		this.#stop = false;
		for (const [i, m] of list.entries()) {
			if (this.#stop || gen !== this.#gen) break;
			this.running = {
				kind: "measure",
				done: i,
				total: list.length,
				label: m.set,
			};
			const files = project.files;
			let result: Measure;
			try {
				const r = await engine.measure(
					{
						set: m.set,
						...renderClock(),
						preview: false,
						format: "rgba",
						scale: 1,
					},
					m.cards,
				);
				result = { ...r, set: m.set, cards: m.cards, files, error: "" };
				this.memory = r.memory;
			} catch (e) {
				result = {
					set: m.set,
					cards: m.cards,
					times: [],
					cold: [],
					width: 0,
					height: 0,
					errors: 0,
					failed: 0,
					files,
					error: (e as Error).message,
				};
			}
			if (gen !== this.#gen) return;
			const next = new Map(this.costs);
			next.set(m.design, result);
			this.costs = next;
		}
		if (gen !== this.#gen) return;
		project.say(
			this.#stop
				? "Measuring stopped."
				: `Measured ${list.length} design${list.length === 1 ? "" : "s"}.`,
		);
		this.running = null;
	}
}
