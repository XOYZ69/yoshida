// The user settings in use, shared by the whole editor, and the settings
// window's state. Another tab's change applies here too.

import {
	budgetFor,
	coresFor,
	isWebKit,
	memoryFor,
	rendererThreads,
} from "../budget";
import type { SetInfo } from "../engine";
import { labelOfSet } from "../sets";
import {
	applyTheme,
	loadTheme,
	setTheme,
	THEME_KEY,
	type ThemePref,
} from "../theme";
import { savePref } from "../ui/drag";
import { Folds } from "../ui/folds.svelte";
import {
	ACCENT_TOKENS,
	readPrefs,
	SATURATIONS,
	type UserPrefs,
	withChroma,
} from "./prefs";

const KEY = "yoshida.settings";

function stored(): string | null {
	try {
		return localStorage.getItem(KEY);
	} catch {
		return null;
	}
}

class Prefs {
	#values = $state.raw<UserPrefs>(readPrefs(stored()));
	#theme = $state<ThemePref>(loadTheme());

	constructor() {
		window.addEventListener("storage", (e) => {
			if (e.key === null || e.key === THEME_KEY) {
				this.#theme = loadTheme();
				applyTheme(this.#theme);
			}
			if (e.key === null || e.key === KEY) {
				this.#values = readPrefs(stored());
				this.apply();
			}
		});
	}

	/** One setting, e.g. `prefs.get("palette")`. */
	get<K extends keyof UserPrefs>(key: K): UserPrefs[K] {
		return this.#values[key];
	}

	set<K extends keyof UserPrefs>(key: K, value: UserPrefs[K]) {
		this.#values = { ...this.#values, [key]: value };
		savePref(KEY, this.#values);
		this.apply();
	}

	/** The colour scheme has its own storage key, shared with the website. */
	get theme() {
		return this.#theme;
	}
	set theme(v: ThemePref) {
		this.#theme = v;
		setTheme(v);
	}

	/** Puts the colours on the page. */
	apply() {
		const root = document.documentElement;
		root.dataset.palette = this.#values.palette;
		for (const t of ACCENT_TOKENS) root.style.removeProperty(`--${t}`);
		const factor =
			SATURATIONS.find((s) => s.id === this.#values.saturation)?.factor ?? 1;
		if (factor === 1) return;
		// All are read before the first is written: some name another.
		const css = getComputedStyle(root);
		const own = ACCENT_TOKENS.map((t) => css.getPropertyValue(`--${t}`).trim());
		ACCENT_TOKENS.forEach((t, i) => {
			if (own[i]) root.style.setProperty(`--${t}`, withChroma(own[i], factor));
		});
	}
}

export const prefs = new Prefs();

/**
 * The computer's cores as the browser tells them. WebKit (the desktop app on
 * Linux and macOS) says 8 at most; the app's own renderer knows the rest.
 */
export const computer = $state({ cores: navigator.hardwareConcurrency || 1 });

/** The cores and the memory (MB) the settings come to here. */
export const rendering = () => ({
	cores: coresFor(
		prefs.get("cores"),
		computer.cores,
		isWebKit(navigator.userAgent),
	),
	memory: memoryFor(
		prefs.get("memory"),
		(navigator as { deviceMemory?: number }).deviceMemory,
	),
});

/** What rendering in the background may use, by the settings (reactive). */
export function budget() {
	const { cores, memory } = rendering();
	return budgetFor(cores, memory);
}

/** The threads asked of the desktop app's renderer; 0 leaves it to it. */
export const appThreads = () =>
	rendererThreads(prefs.get("cores"), prefs.get("memory"), computer.cores);

/** What a list calls `set`, one of `all`, by the user's choice (reactive). */
export const setLabel = (set: SetInfo, all: readonly SetInfo[]) =>
	labelOfSet(set, all, prefs.get("setLabel"));

/** The label of the set called `name`; the name itself when there is none. */
export function setLabelByName(name: string, all: readonly SetInfo[]) {
	const set = all.find((s) => s.name === name);
	return set ? setLabel(set, all) : name;
}

export type SettingsTab = "user" | "project";

export const settingsWindow = $state<{ open: boolean; tab: SettingsTab }>({
	open: false,
	tab: "user",
});

/** Opens the settings window, on a tab or on the last one shown. */
export function openSettings(tab?: SettingsTab) {
	if (tab) settingsWindow.tab = tab;
	settingsWindow.open = true;
}

export function closeSettings() {
	// A field being typed in keeps its value: it is written when it loses the
	// focus, which it does not when it just goes.
	const at = document.activeElement as HTMLElement | null;
	if (at?.closest('[data-testid="settings-window"]')) at.blur();
	settingsWindow.open = false;
}

/** The folded categories of the settings window. */
export const settingsFolds = new Folds("settings");
