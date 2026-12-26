// Panel sizes, remembered in this browser, and clamped to the window: a
// panel dragged wide on a big screen (or before the window shrank) never
// pushes the layout off-screen. A panel is a `Panel` and a `PanelSplit`
// (ui/PanelSplit.svelte) on its edge.
import { innerHeight, innerWidth } from "svelte/reactivity/window";
import { savePref } from "../ui/drag";

const KEY = "yoshida.layout";
const WINDOWS = "yoshida.window.";

function stored(): Record<string, number> {
	try {
		const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
		return Object.fromEntries(
			Object.entries(raw ?? {}).filter(
				(e): e is [string, number] =>
					typeof e[1] === "number" && Number.isFinite(e[1]),
			),
		);
	} catch {
		return {};
	}
}

/** Sizes the user set, by panel; a panel not in it has its default. */
const store = $state({ sizes: stored(), resets: 0 });

/** How often the layout was reset: floating windows go back to their place then. */
export const layoutResets = () => store.resets;

/** Every panel and floating window back to its default size and place. */
export function resetLayout() {
	store.sizes = {};
	try {
		localStorage.removeItem(KEY);
		for (const k of Object.keys(localStorage))
			if (k.startsWith(WINDOWS)) localStorage.removeItem(k);
	} catch {
		// Storage blocked: nothing was remembered.
	}
	store.resets++;
}

export const winW = () => innerWidth.current ?? window.innerWidth;
export const winH = () => innerHeight.current ?? window.innerHeight;

export type PanelOptions = {
	/** The size in px until the user drags; null: whatever the layout gives it. */
	size: number | null;
	min: number;
	/** The most it may take now, so what is beside it keeps its room. */
	room?: () => number;
};

/** The size of one panel (a width or a height), by name. */
export class Panel {
	readonly name: string;
	readonly #o: PanelOptions;

	constructor(name: string, options: PanelOptions) {
		this.name = name;
		this.#o = options;
	}

	get min() {
		return this.#o.min;
	}
	get max() {
		return Math.max(this.min, Math.floor(this.#o.room?.() ?? 4000));
	}
	/** The size to draw, clamped to the room there is; null: the layout's own. */
	get px(): number | null {
		const v = store.sizes[this.name] ?? this.#o.size;
		return v === null ? null : Math.max(this.min, Math.min(this.max, v));
	}
	/** The size as CSS, or `auto` for the layout's own. */
	css(auto = "auto") {
		const v = this.px;
		return v === null ? auto : `${v}px`;
	}

	set = (px: number) => {
		store.sizes[this.name] = Math.max(this.min, Math.min(this.max, px));
	};
	reset = () => {
		delete store.sizes[this.name];
	};
	save = () => savePref(KEY, store.sizes);
}

/**
 * The side panels of a stage: the middle keeps at least `centre` px. When
 * the window is too narrow the left panel gives way first, then the right.
 */
export function sidePanels(
	name: string,
	left: { size: number; min: number },
	right: { size: number; min: number },
	centre: number,
	width: () => number = winW,
) {
	const r = new Panel(`${name}.right`, {
		...right,
		room: () => width() - 2 - centre - left.min,
	});
	const l = new Panel(`${name}.left`, {
		...left,
		room: () => width() - 2 - centre - (r.px ?? right.min),
	});
	return { left: l, right: r };
}

/** The Design stage's panels: the builder's, and those of the JSON view. */
export class DesignPanels {
	/** Space for the side panels: the window minus the splitters and the smallest middle column. */
	#room = (centre: number) => winW() - 10 - centre;

	right = new Panel("right", {
		size: 370,
		min: 260,
		room: () => this.#room(360) - 200,
	});
	left = new Panel("left", {
		size: 250,
		min: 200,
		room: () => this.#room(360) - (this.right.px ?? 0),
	});
	/** Shares the space evenly with the editor until dragged. */
	preview = new Panel("preview", {
		size: null,
		min: 260,
		room: () => this.#room(300) - 200,
	});
	files = new Panel("files", {
		size: 280,
		min: 200,
		room: () => this.#room(300) - (this.preview.px ?? 320),
	});
	cardList = new Panel("cardList", { size: 220, min: 80, room: () => 2000 });
	/** The problems panel leaves the stage (or editor) at least 240px plus the top bar. */
	bottom = new Panel("bottom", {
		size: 160,
		min: 60,
		room: () => winH() - 320,
	});
	codeBottom = new Panel("codeBottom", {
		size: 200,
		min: 60,
		room: () => winH() - 320,
	});
}
