// The user settings: what they are, their defaults and how a stored value
// is read. They belong to the person, not the project: kept in this
// browser (or the app), for every project. To add one, give it a type and a default
// here, a check in `readPrefs`, and a row in UserSettings.svelte.

import { MEMORY_CHOICES } from "../budget.ts";

/** The buttons of the top bar's quick export, in their order. */
export const QUICK_EXPORTS = ["png", "zip", "pdf", "more"] as const;
export type QuickExport = (typeof QUICK_EXPORTS)[number];

/**
 * The colour themes: status, layer tag, file and code colours of the whole
 * editor. The values are in app.css, under `[data-palette]`.
 */
export const PALETTES = [
	{ id: "standard", label: "Standard", note: "" },
	{
		id: "red-green",
		label: "Red-green safe",
		note: "For protanopia and deuteranopia: approved is blue, not green",
	},
	{
		id: "blue-yellow",
		label: "Blue-yellow safe",
		note: "For tritanopia: red, teal and brown or yellow",
	},
	{
		id: "lightness",
		label: "By lightness",
		note: "Told apart by light and dark alone: for full colour blindness and grey screens",
	},
] as const;
export type Palette = (typeof PALETTES)[number]["id"];

export const SATURATIONS = [
	{ id: "low", label: "Low", factor: 0.35 },
	{ id: "medium", label: "Medium", factor: 0.65 },
	{ id: "full", label: "Full", factor: 1 },
] as const;
export type Saturation = (typeof SATURATIONS)[number]["id"];

/** What the lists of sets call a set. */
export const SET_LABELS = [
	{ id: "title", label: "Title" },
	{ id: "name", label: "Name" },
	{ id: "file", label: "Design file" },
] as const;
export type SetLabel = (typeof SET_LABELS)[number]["id"];

export type UserPrefs = {
	setLabel: SetLabel;
	/** The quick export buttons shown in the top bar. */
	quickExport: QuickExport[];
	/** The colour theme. */
	palette: Palette;
	saturation: Saturation;
	/** Cores to render on; 0 is Auto (see lib/budget). */
	cores: number;
	/** The memory limit of rendering in MB; 0 is Auto. */
	memory: number;
	/**
	 * Draft translations from a service: whether Translate offers them, the
	 * service's address as typed and the model. The API key is not a
	 * setting: see lib/translate/drafts.svelte.
	 */
	drafts: boolean;
	draftsUrl: string;
	draftsModel: string;
};

export const defaultPrefs: Readonly<UserPrefs> = {
	quickExport: [...QUICK_EXPORTS],
	palette: "standard",
	saturation: "full",
	setLabel: "title",
	cores: 0,
	memory: 0,
	drafts: false,
	draftsUrl: "",
	draftsModel: "",
};

/** Palettes of earlier versions (they coloured the layer tags only), and the theme that has their use now. */
const OLD_PALETTES: Record<string, Palette> = {
	"okabe-ito": "red-green",
	muted: "red-green",
};

/** `v` when it is one of the choices, else the default. */
const oneOf = <T extends string>(
	v: unknown,
	choices: readonly { id: T }[],
	fallback: T,
): T => choices.find((c) => c.id === v)?.id ?? fallback;

/** The settings of a stored text; what is missing or not known has its default. */
export function readPrefs(text: string | null): UserPrefs {
	let raw: Record<string, unknown> = {};
	try {
		const v = JSON.parse(text ?? "{}");
		if (v && typeof v === "object") raw = v;
	} catch {
		// Not JSON: the defaults.
	}
	const shown = raw.quickExport;
	return {
		quickExport: Array.isArray(shown)
			? QUICK_EXPORTS.filter((b) => shown.includes(b))
			: [...defaultPrefs.quickExport],
		palette: oneOf(
			OLD_PALETTES[String(raw.palette)] ?? raw.palette,
			PALETTES,
			defaultPrefs.palette,
		),
		saturation: oneOf(raw.saturation, SATURATIONS, defaultPrefs.saturation),
		setLabel: oneOf(raw.setLabel, SET_LABELS, defaultPrefs.setLabel),
		cores:
			Number.isInteger(raw.cores) && (raw.cores as number) > 0
				? Math.min(raw.cores as number, 256)
				: defaultPrefs.cores,
		memory: MEMORY_CHOICES.find((m) => m === raw.memory) ?? defaultPrefs.memory,
		drafts: raw.drafts === true,
		draftsUrl: typeof raw.draftsUrl === "string" ? raw.draftsUrl : "",
		draftsModel: typeof raw.draftsModel === "string" ? raw.draftsModel : "",
	};
}

/** The colours the saturation setting applies to; the status colours (error, warning, approved) keep theirs. */
export const ACCENT_TOKENS = [
	"accent",
	"accent-strong",
	"sel",
	"component",
	"tag-red",
	"tag-orange",
	"tag-yellow",
	"tag-green",
	"tag-teal",
	"tag-blue",
	"tag-purple",
	"tag-pink",
	"tag-gray",
	"file-design",
	"file-component",
	"file-cards",
	"file-json",
	"file-font",
	"file-markdown",
	"file-pdf",
	"file-text",
	"file-image",
	"syn-key",
	"syn-string",
	"syn-number",
	"syn-keyword",
	"syn-ref",
	"syn-param",
	"syn-hole",
] as const;

/** A colour with its chroma scaled; lightness, and so the contrast, stays. */
export const withChroma = (color: string, factor: number) =>
	`oklch(from ${color} l calc(c * ${factor}) h)`;
