// Panel sizes, remembered in this browser, and clamped to the window.
import { loadPref, savePref } from "../ui/drag";

const key = "yoshida.layout";

/** null: share the space evenly. */
export const layoutDefaults = {
	left: 250,
	right: 370,
	bottom: 160,
	cardList: 220,
	files: 280,
	preview: null as number | null,
	codeBottom: 200,
};

const clamp = (v: number, lo: number, hi: number) =>
	Math.max(lo, Math.min(Math.max(lo, hi), v));

export class PanelLayout {
	sizes = $state(loadPref(key, layoutDefaults));
	winW = $state(window.innerWidth);
	winH = $state(window.innerHeight);
	#mode: () => "build" | "code";

	constructor(mode: () => "build" | "code") {
		this.#mode = mode;
	}

	save = () => savePref(key, this.sizes);

	// Saved sizes are clamped to the window, so a panel dragged wide on a big
	// screen (or before the window shrank) never pushes the layout off-screen.

	/** Space left for the side panels: the window minus the splitter tracks and the smallest middle column. */
	sideRoom = $derived.by(
		() => this.winW - 10 - (this.#mode() === "build" ? 360 : 300),
	);
	rightW = $derived.by(() =>
		clamp(this.sizes.right, 260, this.sideRoom - 200),
	);
	leftW = $derived.by(() =>
		clamp(this.sizes.left, 200, this.sideRoom - this.rightW),
	);
	previewW = $derived.by(() =>
		this.sizes.preview === null
			? null
			: clamp(this.sizes.preview, 260, this.sideRoom - 200),
	);
	filesW = $derived.by(() =>
		clamp(this.sizes.files, 200, this.sideRoom - (this.previewW ?? 320)),
	);
	/** The problems panel leaves the stage (or editor) at least 240px plus the top bar. */
	bottomMax = $derived.by(() => Math.max(60, this.winH - 320));
	bottomH = $derived.by(() =>
		clamp(
			this.#mode() === "build" ? this.sizes.bottom : this.sizes.codeBottom,
			60,
			this.bottomMax,
		),
	);
}
