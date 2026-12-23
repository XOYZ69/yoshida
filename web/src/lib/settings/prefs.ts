// The user settings: what they are, their defaults and how a stored value
// is read. They belong to the person, not the project: kept in this
// browser, for every project. To add one, give it a type and a default
// here, a check in `readPrefs`, and a row in UserSettings.svelte.

/** The buttons of the top bar's quick export, in their order. */
export const QUICK_EXPORTS = ["png", "zip", "pdf", "more"] as const;
export type QuickExport = (typeof QUICK_EXPORTS)[number];

/** Colours of the layer tags and components; the values are in app.css. */
export const PALETTES = [
	{ id: "standard", label: "Standard", note: "" },
	{
		id: "okabe-ito",
		label: "Colour-blind safe",
		note: "Okabe-Ito: clear hues, for red-green and blue-yellow colour blindness",
	},
	{
		id: "muted",
		label: "Colour-blind safe, muted",
		note: "Paul Tol's muted scheme: calmer, for red-green colour blindness",
	},
	{
		id: "lightness",
		label: "Dark to light",
		note: "Told apart by lightness as well, for any kind of colour blindness",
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
	palette: Palette;
	saturation: Saturation;
};

export const defaultPrefs: Readonly<UserPrefs> = {
	quickExport: [...QUICK_EXPORTS],
	palette: "standard",
	saturation: "full",
	setLabel: "title",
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
		palette: oneOf(raw.palette, PALETTES, defaultPrefs.palette),
		saturation: oneOf(raw.saturation, SATURATIONS, defaultPrefs.saturation),
		setLabel: oneOf(raw.setLabel, SET_LABELS, defaultPrefs.setLabel),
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
