// The open project and the place in it: one store the editor and the other
// state modules read, instead of each getting its own getters.
import type { CardInfo, CheckResult, SetInfo } from "../engine";
import type { Stage } from "../place";
import { type Files, MANIFEST, textOf } from "../project";
import { readManifest } from "../projectstage/manifest";

/**
 * Where the editor is: the stage, the set (design) shown, its card and the
 * selected layers. Read and set as one value (for the address bar).
 */
export type Place = {
	stage: Stage;
	set: string;
	card: number;
	layers: string[];
};

export class Project {
	/** Id in this browser's storage; null for an unchanged example. */
	id = $state<string | null>(null);
	name = $state("");
	/** Goes up when another project (or none) is shown; `id` also changes when an example is saved. */
	opened = 0;
	files = $state.raw<Files>(new Map());
	/** The step of the work shown: the top bar's tabs. Kept across projects. */
	stage = $state<Stage>("design");
	/** Whether a file was changed since the project was opened. */
	edited = $state(false);
	/** The last check of the whole project. */
	check = $state.raw<CheckResult | null>(null);
	setName = $state("");
	cardIndex = $state(0);
	selectedLayers = $state<string[]>([]);
	/**
	 * A component (set "component:<path>") shown inside a design that
	 * includes it: that design's set, else "" (the component on its own).
	 */
	host = $state("");
	/** The card of the host set the component is shown with. */
	hostCard = $state(0);
	/** The language the Translate stage shows (a target of yoshida.json's languages), "" for none. */
	lang = $state("");
	/** The line in the status bar. */
	status = $state("Starting…");
	#extraSets: () => SetInfo[];

	/** `extraSets`: sets the check does not list (a component shown alone). */
	constructor(extraSets: () => SetInfo[] = () => []) {
		this.#extraSets = extraSets;
	}

	/** The project's template for file names (`output_name` in yoshida.json), "" without one. */
	outputName = $derived.by(() => {
		const f = this.files.get(MANIFEST);
		const v = f && readManifest(textOf(f)).doc?.output_name;
		return typeof v === "string" ? v : "";
	});
	/** The sets with a template of their own, which goes before the project's. */
	ownNames = $derived.by(() => {
		const f = this.files.get(MANIFEST);
		const list = f && readManifest(textOf(f)).doc?.sets;
		const own = (
			Array.isArray(list) ? (list as Record<string, unknown>[]) : []
		).filter((e) => typeof e?.output_name === "string");
		return new Set(
			(this.check?.project.sets ?? [])
				.filter((s) =>
					own.some((e) =>
						e.name
							? e.name === s.name
							: e.cards
								? e.cards === s.cards_file
								: e.design === s.design,
					),
				)
				.map((s) => s.name),
		);
	});
	sets = $derived.by(() => this.check?.project.sets ?? []);
	currentSet = $derived.by(
		() =>
			this.sets.find((s) => s.name === this.setName) ??
			this.#extraSets().find((s) => s.name === this.setName),
	);
	currentCard = $derived.by<CardInfo | undefined>(
		() => this.currentSet?.cards[this.cardIndex],
	);
	/** The host set of the component being edited, if it is shown in one. */
	hostSet = $derived.by<SetInfo | undefined>(() =>
		this.host && this.setName.startsWith("component:")
			? this.sets.find((s) => s.name === this.host)
			: undefined,
	);
	/** The host card the component is shown with. */
	hostCardInfo = $derived.by<CardInfo | undefined>(
		() => this.hostSet?.cards[this.hostCard],
	);

	/** Shows a message in the status bar. Every state module reports this way. */
	say = (text: string) => {
		this.status = text;
	};

	get place(): Place {
		return {
			stage: this.stage,
			set: this.setName,
			card: this.cardIndex,
			layers: this.selectedLayers,
		};
	}

	/** Moves to another place; what is left out stays. */
	set place(p: Partial<Place>) {
		if (p.stage !== undefined) this.stage = p.stage;
		if (p.set !== undefined) this.setName = p.set;
		if (p.card !== undefined) this.cardIndex = p.card;
		if (p.layers !== undefined) this.selectedLayers = p.layers;
	}

	/** Replaces the files after a change made in the editor. */
	edit(next: Files) {
		this.files = next;
		this.edited = true;
	}

	/** Another project (or none, with no name and no files) is shown. */
	reset(name = "", files: Files = new Map(), id: string | null = null) {
		this.opened++;
		this.name = name;
		this.id = id;
		this.files = files;
		this.edited = false;
		this.check = null;
		this.place = { set: "", card: 0, layers: [] };
		this.host = "";
		this.hostCard = 0;
		this.lang = "";
	}
}
