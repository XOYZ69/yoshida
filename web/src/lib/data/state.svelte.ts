// What the Data stage remembers while other stages are shown: grid or
// record view and the preview (kept in this browser), and per set the
// filter, sort, review filter, column widths and scroll position (for the
// session). Nothing here is part of the project.
import type { QaStatus } from "../qa";
import { loadPref, savePref } from "../ui/drag";
import type { Sort } from "./view";

export type QaFilter = "all" | "review" | QaStatus;

export class SetView {
	filter = $state("");
	sort = $state<Sort | null>(null);
	qa = $state<QaFilter>("all");
	widths = $state<Record<string, number>>({});
	/** The list param open under the grid. */
	list = $state<string | null>(null);
	scroll = 0;
}

const KEY = "yoshida.data";

export class DataUi {
	view = $state<"grid" | "record">("grid");
	preview = $state(true);
	#sets = new Map<string, SetView>();

	constructor() {
		const saved = loadPref(KEY, { view: "grid", preview: true });
		this.view = saved.view === "record" ? "record" : "grid";
		this.preview = saved.preview !== false;
	}

	/** The view state of a set; `key` names the project and the set. */
	of(key: string): SetView {
		let v = this.#sets.get(key);
		if (!v) {
			v = new SetView();
			this.#sets.set(key, v);
		}
		return v;
	}

	save() {
		savePref(KEY, { view: this.view, preview: this.preview });
	}
}
