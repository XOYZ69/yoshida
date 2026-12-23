<script lang="ts">
// The export dialog: what to export, in which formats and at which
// resolution. A modal like the ask/confirm dialogs: it is a short decision
// that ends in one action, and the export's progress window follows it.
// A format's settings show only while the format is chosen, so the dialog
// stays short.

import { hostWord, isDesktop } from "../desktop.ts";
import type { NamedFile, NamesResult } from "../engine";
import {
	ALL_LANGS,
	clampScale,
	cleanGrid,
	cleanLast,
	cleanMm,
	cleanQuality,
	type DesignOutput,
	defaultExportSettings,
	designOutputs,
	dpiRange,
	type ExportFormat,
	type ExportSettings,
	estimateSizes,
	exportFiles,
	exportLangs,
	type FormatSample,
	fallbackSample,
	fitScale,
	followsDpi,
	formatDpi,
	formatEstimate,
	formatLabels,
	formatMm,
	formatScale,
	formatSize,
	MAX_GAP,
	MAX_MARGIN,
	MAX_PAPER,
	MAX_SCALE,
	MAX_SHEET_GRID,
	MAX_SIDE,
	MIN_PAPER,
	MIN_SCALE,
	PAPER_OPTIONS,
	type PlanLanguages,
	type PlanSet,
	parseBack,
	planExport,
	planSummary,
	printSummary,
	type SampleRequest,
	type SampleSet,
	SCALE_STEP,
	type SheetFormat,
	sampleScale,
	sheetFormatLabels,
	sheetProblem,
	sizeBreakdown,
	soleFile,
	spreadCards,
	WEBP_MAX_SIDE,
} from "../exportPlan";
import { saver } from "../saveto/saver.svelte";
import { Panel, winH, winW } from "../state/layout.svelte";
import ColorPicker from "./ColorPicker.svelte";
import Grip from "./Grip.svelte";
import Icon from "./Icon.svelte";
import Select from "./Select.svelte";

let {
	initial,
	project,
	sets,
	current,
	card,
	languages,
	webp,
	webpLossless,
	canServer,
	measuring,
	sample,
	useServer = $bindable(false),
	template,
	ownNames,
	names,
	onexport,
	onclose,
}: {
	initial: ExportSettings;
	project: string;
	/** The project's sets, with their canvases once they are measured. */
	sets: PlanSet[];
	/** The set shown, and the index of the card shown. */
	current: string;
	card: number;
	/** The project's languages; null in a project without. */
	languages: PlanLanguages;
	/** Whether this browser can encode WebP; null while checking. */
	webp: boolean | null;
	/** Whether this browser writes lossless WebP at quality 100; null while checking. */
	webpLossless: boolean | null;
	/** Whether the server this editor comes from can render (shows the switch). */
	canServer: boolean;
	/** Whether the canvases are being measured. */
	measuring: boolean;
	/** Renders one card in the given formats, for the size estimate; none: only a guess from the pixels. */
	sample?: (r: SampleRequest) => Promise<SampleSet>;
	/** Render on server (whole designs in every format), the same setting as the toolbar switch. */
	useServer?: boolean;
	/** The project's file name template (`output_name`), "" for the default names. */
	template: string;
	/** Sets with a template of their own: the field does not name their files. */
	ownNames: ReadonlySet<string>;
	/** The names the core gives the files with a template. */
	names: (files: NamedFile[], template: string) => Promise<NamesResult>;
	onexport: (s: ExportSettings, template: string) => void;
	onclose: () => void;
} = $props();

// svelte-ignore state_referenced_locally
let s = $state<ExportSettings>({ ...initial, formats: [...initial.formats] });
// A design with errors cannot be exported on its own: start with all designs.
// svelte-ignore state_referenced_locally
if (s.scope !== "all" && !sets.find((x) => x.name === current)?.ok)
	s.scope = "all";
// The sheet starts from the shown design's sheet and back in yoshida.json.
{
	// svelte-ignore state_referenced_locally
	const own = sets.find((x) => x.name === current);
	if (own?.sheet) {
		s.sheetCols = cleanGrid(own.sheet.cols, s.sheetCols);
		s.sheetRows = cleanGrid(own.sheet.rows, s.sheetRows);
		s.sheetLast = cleanLast(own.sheet.last, "none");
	}
	if (own?.back) s.sheetBack = own.back;
}
/** The chosen languages: codes, or ALL_LANGS. Starts with the source where none is remembered. */
// svelte-ignore state_referenced_locally
let langs = $state<string[]>(
	languages && !exportLangs(initial.langs, languages).length
		? [languages.source]
		: [...initial.langs],
);
const allLangs = $derived(
	languages ? [languages.source, ...languages.targets] : [],
);
const langOn = (l: string) => langs.includes(ALL_LANGS) || langs.includes(l);
const langsOn = $derived(allLangs.filter(langOn));
function toggleLang(l: string, on: boolean) {
	langs = allLangs.filter((x) => (x === l ? on : langOn(x)));
}
let box: HTMLDivElement | undefined = $state();
// As wide as it was dragged, and as high as its form until dragged.
const sizeW = new Panel("export.width", {
	size: null,
	min: 420,
	room: () => winW() - 32,
});
const sizeH = new Panel("export.height", {
	size: null,
	min: 280,
	room: () => winH() - Math.min(winH() * 0.1, 80) - 16,
});
/** The dpi field's text while it is typed in; otherwise it shows the dpi the resolution gives. */
let dpiText = $state<string | null>(null);
/** With only vector formats the resolution is one line until it is opened. */
let vectorRes = $state(false);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** "A", "A and B", "A, B and C". */
const listOf = (names: string[]) =>
	names.length > 1
		? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
		: (names[0] ?? "");

const set = $derived(sets.find((x) => x.name === current));
const cardId = $derived(set?.cards[card] ?? "");
const okSets = $derived(sets.filter((x) => x.ok));
const allCards = $derived(okSets.reduce((a, x) => a + x.cards.length, 0));
const scopes = $derived([
	{ value: "card", label: "This card", disabled: !set?.ok },
	{ value: "design", label: "This design", disabled: !set?.ok },
	{ value: "all", label: "All designs", disabled: false },
] as const);
const scopeDetail = $derived(
	s.scope === "card"
		? cardId
			? `${set?.label ?? current} · card ${cardId}, ${card + 1} of ${set?.cards.length ?? 0}`
			: ""
		: s.scope === "design"
			? `${set?.label ?? current} · ${plural(set?.cards.length ?? 0, "card")}`
			: `${plural(okSets.length, "design")} · ${plural(allCards, "card")}`,
);
const server = $derived(canServer && useServer);
/** Whole designs go to the server, which writes every format (WebP too). */
const viaServer = $derived(server && s.scope !== "card");
/** Why this browser cannot make WebP files here; "" when it can, or the server makes them. */
const noWebp = $derived(
	viaServer || webp === true
		? ""
		: webp === false
			? `${isDesktop() ? "This app" : "This browser"} cannot write WebP; use a yoshida server or the command line.`
			: `Checking whether ${hostWord()} can write WebP…`,
);
const unavailable = $derived<Partial<Record<ExportFormat, string>>>(
	noWebp ? { webp: noWebp } : {},
);
/** The formats that will be written: chosen and available. */
const formats = $derived(s.formats.filter((f) => !unavailable[f]));
const chosen = (f: ExportFormat) => formats.includes(f);
/** The print layout's back: a set without errors, else none. */
const backName = $derived(
	okSets.some((x) => x.name === s.printBack) ? s.printBack : "",
);
const backOptions = $derived([
	{ value: "", label: "None" },
	...okSets.map((x) => ({ value: x.name, label: x.label })),
]);
const printing = $derived(chosen("pdf") && s.pdfLayout === "print");
/** The last cell: its kind, and the card of "card:ID". */
const lastKind = $derived(
	s.sheetLast.startsWith("card:") ? "card" : cleanLast(s.sheetLast, "none"),
);
const lastCard = $derived(
	s.sheetLast.startsWith("card:") ? s.sheetLast.slice("card:".length) : "",
);
/** The cards a "card:ID" last cell can name: those of the shown design. */
const lastCardOptions = $derived(
	(set ?? okSets[0])?.cards.map((c) => ({ value: c, label: c })) ?? [],
);
function setLastKind(v: string) {
	if (v === "card") {
		const own = s.sheetLast.startsWith("card:") ? lastCard : "";
		s.sheetLast = `card:${own || (lastCardOptions[0]?.value ?? "back")}`;
	} else s.sheetLast = v;
	if (v === "back" && !s.sheetBack) {
		const other = okSets.find((x) => x.name !== current && x.cards.length);
		if (other) s.sheetBack = other.name;
	}
}
/** The back of a "back" last cell: its design and card ("" for its first). */
const sheetBack = $derived(parseBack(s.sheetBack));
const backSetOptions = $derived(
	okSets
		.filter((x) => x.cards.length)
		.map((x) => ({ value: x.name, label: x.label })),
);
const backCardOptions = $derived([
	{ value: "", label: "First card" },
	...(okSets
		.find((x) => x.name === sheetBack?.set)
		?.cards.map((c) => ({ value: c, label: c })) ?? []),
]);
const setBack = (set: string, card: string) =>
	(s.sheetBack = set ? (card ? `${set}:${card}` : set) : "");
const sheetFormatOptions = $derived(
	(["png", "jpeg", "webp"] as SheetFormat[]).map((f) => ({
		value: f,
		label: sheetFormatLabels[f],
		detail:
			f === "png"
				? "lossless"
				: f === "jpeg"
					? "small, no transparency"
					: noWebp && webp === false
						? `not in ${hostWord()}`
						: "small, with transparency",
	})),
);
/** "69 cards a sheet, the back in the last cell". */
const sheetNote = $derived.by(() => {
	const cells =
		cleanGrid(s.sheetCols, defaultExportSettings.sheetCols) *
		cleanGrid(s.sheetRows, defaultExportSettings.sheetRows);
	if (lastKind === "none") return `${plural(cells, "card")} a sheet`;
	const what =
		lastKind === "blank"
			? "the last cell left empty"
			: lastKind === "back"
				? `the back${sheetBack ? ` (${sets.find((x) => x.name === sheetBack.set)?.label ?? sheetBack.set}${sheetBack.card ? `, ${sheetBack.card}` : ""})` : ""} in the last cell`
				: `card ${lastCard} in the last cell of each`;
	return `${plural(Math.max(0, cells - 1), "card")} a sheet, ${what}`;
});
const plan = $derived(
	planExport(
		{
			scope: s.scope,
			formats,
			sheetCols: cleanGrid(s.sheetCols, defaultExportSettings.sheetCols),
			sheetRows: cleanGrid(s.sheetRows, defaultExportSettings.sheetRows),
			sheetFormat: s.sheetFormat,
			sheetLast: s.sheetLast,
			sheetBack: s.sheetBack,
			pdfLayout: s.pdfLayout,
			printBack: backName,
			langs,
		},
		project,
		sets,
		current,
		card,
		languages,
	),
);
/** Vector formats use the resolution only for the parts that stay pixels. */
const vectorChosen = $derived(
	formats.includes("svg") || (formats.includes("pdf") && s.pdfVector),
);
const rasterChosen = $derived(
	formats.some(
		(f) => f === "png" || f === "jpeg" || f === "webp" || f === "sheet",
	) ||
		(formats.includes("pdf") && !s.pdfVector),
);
const vectorOnly = $derived(vectorChosen && !rasterChosen);
const folded = $derived(vectorOnly && !vectorRes);
/** WebP files carry no dpi; the other formats keep the printed size. */
const printSize = $derived(
	formats.some(
		(f) => f !== "webp" && !(f === "sheet" && s.sheetFormat === "webp"),
	),
);
/**
 * What quality 100 gives a WebP: lossless where the server or this browser
 * writes it, near-lossless where the browser's encoder has no lossless mode.
 */
const webpTop = $derived(
	viaServer || webpLossless !== false
		? "100 is lossless: the same pixels as the PNG."
		: `At 100 ${isDesktop() ? "this app" : "this browser"} writes near-lossless WebP, not lossless; a yoshida server or the command line writes lossless.`,
);

/** The designs the export writes, and their canvases as far as they are known. */
const targets = $derived(
	// A set comes once per language.
	[...new Set(plan.targets.map((t) => t.set))]
		.map((name) => sets.find((x) => x.name === name))
		.filter((x): x is PlanSet => !!x),
);
const canvases = $derived(targets.flatMap((x) => (x.canvas ? [x.canvas] : [])));
/** The design the slider shows: the one in view when it is exported, else the first. */
const refSet = $derived(targets.find((x) => x.name === current) ?? targets[0]);
/** The design the dpi field starts from: the one above, or the first one with a dpi. */
const dpiRefSet = $derived(
	(refSet?.canvas?.dpi ?? 0) > 0
		? refSet
		: targets.find((x) => (x.canvas?.dpi ?? 0) > 0),
);
const dpiRef = $derived(dpiRefSet?.canvas ?? null);
/** Target dpis the designs reach between 1x and 4x. */
const range = $derived(dpiRange(canvases));
/** Each design at the scale that gives it the target dpi (else one scale for all). */
const byDpi = $derived(followsDpi(s, canvases) && !!dpiRef);
const clampDpi = (v: number) =>
	range ? Math.min(range.max, Math.max(range.min, v)) : v;
/** The designs have different dpis (or some have none): a target dpi gives them different scales. */
const mixed = $derived(
	!!dpiRef && new Set(canvases.map((c) => c.dpi)).size > 1,
);
/** The dpi every design has, so the slider's marks can show dpi; 0 when they differ. */
const sharedDpi = $derived(dpiRef && !mixed ? dpiRef.dpi : 0);
/** The slider: the scale, or with a target dpi the scale it gives the design above. */
const sliderScale = $derived(
	byDpi && dpiRef
		? clampScale(clampDpi(s.dpi) / dpiRef.dpi)
		: clampScale(s.scale),
);
/** The dpi field: the target, or what the slider gives the design above. */
const fieldDpi = $derived(
	dpiRef ? (byDpi ? clampDpi(s.dpi) : dpiRef.dpi * sliderScale) : 0,
);
const outputs = $derived(
	designOutputs(plan, sets, {
		resolution: s.resolution,
		dpi: s.dpi,
		scale: sliderScale,
	}),
);
/** The output the slider stands for. */
const refOut = $derived(
	outputs.find((o) => o.set === (byDpi ? dpiRefSet : refSet)?.name) ??
		outputs[0],
);
/** Images over the core's pixel limit; vector files have none. */
const over = $derived(rasterChosen ? outputs.filter((o) => !o.fits) : []);
/** The slider position from which some design is over the limit (unrounded). */
const limit = $derived(
	rasterChosen
		? fitScale(canvases, byDpi, dpiRef?.dpi ?? 1)
		: Number.POSITIVE_INFINITY,
);
/** The highest slider stop within the limit; null when even 1x is over. */
const fix = $derived.by(() => {
	const k = Math.min(
		MAX_SCALE,
		Math.floor(limit / SCALE_STEP + 1e-9) * SCALE_STEP,
	);
	if (!(k >= MIN_SCALE)) return null;
	const r =
		byDpi && dpiRef
			? { resolution: "dpi" as const, dpi: k * dpiRef.dpi, scale: k }
			: { resolution: "scale" as const, dpi: s.dpi, scale: k };
	return designOutputs(plan, sets, r).every((o) => o.fits) ? r : null;
});

const sameOutput = (a: DesignOutput, b: DesignOutput) =>
	a.size?.w === b.size?.w &&
	a.size?.h === b.size?.h &&
	a.dpi === b.dpi &&
	a.scale === b.scale;
/** The designs, those that come out the same in one row. */
const rows = $derived.by(() => {
	const groups: { labels: string[]; o: DesignOutput }[] = [];
	for (const o of outputs) {
		const g = groups.find((x) => sameOutput(x.o, o));
		if (g) g.labels.push(o.label);
		else groups.push({ labels: [o.label], o });
	}
	return groups;
});
const known = $derived(outputs.filter((o) => o.size));
/** The table shows the scale and the dpi only where the designs differ. */
const scalesDiffer = $derived(new Set(known.map((o) => o.scale)).size > 1);
const dpisDiffer = $derived(new Set(known.map((o) => o.dpi)).size > 1);
/** "2x", or "1–4x" when the designs get different scales. */
const readout = $derived.by(() => {
	if (!scalesDiffer) return formatScale(sliderScale);
	const ks = known.map((o) => o.scale);
	return `${formatScale(Math.min(...ks)).slice(0, -1)}–${formatScale(Math.max(...ks))}`;
});
const valueText = $derived(
	[
		readout,
		refOut?.size ? `${refOut.size.w} × ${refOut.size.h} px` : "",
		refOut?.dpi ? `${formatDpi(refOut.dpi)} dpi` : "",
	]
		.filter(Boolean)
		.join(", "),
);
const fraction = (k: number) => (k - MIN_SCALE) / (MAX_SCALE - MIN_SCALE);
const quality = (q: number) => Math.max(0, Math.min(1, (q - 5) / 95));

/** The dpi field's text as a number while it is typed in. */
const typed = $derived(
	dpiText === null
		? null
		: dpiText.trim() === ""
			? Number.NaN
			: Number(dpiText),
);
const dpiInvalid = $derived(typed !== null && !(typed > 0));
const dpiOutside = $derived(
	typed !== null &&
		typed > 0 &&
		!!range &&
		(typed < range.min || typed > range.max),
);
const rangeNote = $derived(
	range
		? `${formatDpi(range.min)} to ${formatDpi(range.max)} dpi${mixed ? " for these designs" : " (1x to 4x)"}`
		: "",
);

/** "1500 × 2100 px · prints at 63.5 × 88.9 mm"; the pixels only while measuring. */
function sizeLine(o: DesignOutput): string {
	if (!o.size) return measuring ? "Measuring…" : "Size not known yet";
	const parts = [`${o.size.w} × ${o.size.h} px`];
	if (printSize)
		parts.push(
			o.mm
				? `prints at ${formatMm(o.mm)}${o.trim ? `, trim ${formatMm(o.trim)}` : ""}`
				: "no dpi in the design",
		);
	return parts.join(" · ");
}
const rowLabel = (labels: string[]) =>
	labels.length > 1 ? `${labels[0]} and ${labels.length - 1} more` : labels[0];

const overText = $derived.by(() => {
	if (!over.length) return "";
	const who =
		outputs.length > 1
			? `${over[0].label}${over.length > 1 ? ` and ${plural(over.length - 1, "more design")} are` : " is"} over`
			: "Over";
	return fix
		? `${who} the limit of ${MAX_SIDE} px on each side.`
		: `${who} the limit of ${MAX_SIDE} px on each side even at 1x; SVG and vector PDF have no limit.`;
});

const where = $derived.by(() => {
	if (!server) return `Everything renders in ${hostWord()}.`;
	if (s.scope === "card")
		return `A single card always renders in ${hostWord()}.`;
	const names = (fs: ExportFormat[]) => fs.map((f) => formatLabels[f]);
	// The PDF print layout is made in this browser only.
	const local = (f: ExportFormat) => f === "pdf" && printing;
	const there = formats.filter((f) => !local(f));
	const here = formats.filter(local);
	const verb = here.length > 1 ? "render" : "renders";
	if (!here.length) return "The server renders everything.";
	if (!there.length)
		return `${listOf(names(here))} always ${verb} in ${hostWord()}.`;
	return `The server renders ${listOf(names(there))}; ${listOf(names(here))} ${verb} in ${hostWord()}.`;
});

/**
 * The print layout: the printed card size and the cards a page, and the
 * first design whose card does not fit on the page.
 */
const printFit = $derived(
	printing
		? printSummary(s, sets, plan.targets, plan.noPdf)
		: { text: "", note: "", problem: "" },
);

/** The first design whose sheet is over the core's sheet size, and why. */
const sheetOver = $derived.by(() => {
	if (!formats.includes("sheet")) return "";
	const cols = cleanGrid(s.sheetCols, defaultExportSettings.sheetCols);
	const rows = cleanGrid(s.sheetRows, defaultExportSettings.sheetRows);
	for (const o of outputs) {
		const why = sheetProblem(o.size, cols, rows, s.sheetFormat);
		if (why) return outputs.length > 1 ? `${o.label}: ${why}` : why;
	}
	return "";
});

/** The first design whose cards are over the WebP format's size, and why. */
const webpOver = $derived.by(() => {
	if (!formats.includes("webp")) return "";
	const o = outputs.find(
		(x) => x.size && (x.size.w > WEBP_MAX_SIDE || x.size.h > WEBP_MAX_SIDE),
	);
	if (!o?.size) return "";
	return `${outputs.length > 1 ? `${o.label}: ` : ""}a card would be ${o.size.w} x ${o.size.h} px; the limit of WebP is ${WEBP_MAX_SIDE} px on each side`;
});

/** A WebP sheet that neither this browser nor the server can make. */
const sheetWebpOff = $derived(
	formats.includes("sheet") && s.sheetFormat === "webp" && !!noWebp,
);

/** Why Export is off, said in place of the summary; empty when it is on. */
// --------------------------------------------------------------- file names

// svelte-ignore state_referenced_locally
let nameText = $state(template);
const files = $derived(
	exportFiles(
		plan,
		{
			sheetCols: cleanGrid(s.sheetCols, defaultExportSettings.sheetCols),
			sheetRows: cleanGrid(s.sheetRows, defaultExportSettings.sheetRows),
			sheetFormat: s.sheetFormat,
			sheetLast: cleanLast(s.sheetLast, "none"),
		},
		sets,
	),
);
let named = $state.raw<NamesResult | null>(null);
$effect(() => {
	const list = files;
	const text = nameText.trim();
	let off = false;
	const timer = setTimeout(async () => {
		try {
			const r = await names(list, text);
			if (!off) named = r;
		} catch {
			// The project does not load: the summary says why.
			if (!off) named = null;
		}
	}, 120);
	return () => {
		off = true;
		clearTimeout(timer);
	};
});
const ownNamed = $derived(
	sets
		.filter(
			(x) => ownNames.has(x.name) && plan.targets.some((t) => t.set === x.name),
		)
		.map((x) => x.label),
);
const nameProblem = $derived(
	plan.files && named?.problem
		? `${named.problem.message}${named.problem.hint ? ` (${named.problem.hint})` : ""}`
		: "",
);
/** The first names the files get. */
const nameExample = $derived.by(() => {
	const all = named?.names ?? [];
	if (!all.length) return "";
	// A file on its own has no folder around it, and a default name keeps its card's id.
	if (!plan.zip) return soleName;
	return `${all.slice(0, 2).join(", ")}${all.length > 2 ? ", …" : ""}`;
});
/** The name of the one file, or of the ZIP. */
const soleName = $derived(
	!plan.zip && named?.custom[0] && !named.problem
		? soleFile(named.names[0], plan.langs[0])
		: plan.fileName,
);

const blocked = $derived.by(() => {
	if (!formats.length)
		return !s.formats.length
			? "Choose at least one format."
			: webp === null
				? `Checking whether ${hostWord()} can write WebP…`
				: `${isDesktop() ? "This app" : "This browser"} cannot write WebP: choose another format.`;
	if (languages && !langsOn.length) return "Choose at least one language.";
	if (!plan.targets.length)
		return plan.skipped.length
			? `Nothing to export: ${listOf(plan.skipped)} ${plan.skipped.length > 1 ? "have" : "has"} errors.`
			: "Nothing to export: no cards.";
	if (dpiInvalid && range) return `Type a dpi from ${rangeNote}.`;
	if (rasterChosen && measuring && outputs.some((o) => !o.size))
		return "Measuring the designs…";
	if (over.length)
		return `Over the limit of ${MAX_SIDE} px on each side: lower the resolution.`;
	if (webpOver) return `WebP too large: ${webpOver}.`;
	if (sheetWebpOff) return `Sheet: ${noWebp}`;
	if (sheetOver) return `Sheet too large: ${sheetOver}.`;
	if (plan.sheetIssue) return `Sheet: ${plan.sheetIssue}.`;
	if (printFit.problem) return `Print layout: ${printFit.problem}.`;
	return "";
});
const canExport = $derived(!blocked && !nameProblem && plan.files > 0);

// ------------------------------------------------------------ size estimate
// A few cards of the design in view are rendered in each chosen format (half
// a second after the last change, one request at a time, in the engine's
// worker), and the plan multiplies their mean out. A sample is kept for as long as
// the dialog is open, so changing the scope or the format list needs no new
// render, and neither does a setting of another format.

/** A sample by what it was drawn with; null: the render failed (a guess is used). */
const samples = new Map<string, FormatSample | null>();
let version = $state(0);
let inflight = false;

const sampleOut = $derived(outputs.find((o) => o.set === refSet?.name));
/** A few cards spread over the design: the card in view alone can be much heavier or lighter than most. */
const sampleCards = $derived(spreadCards(refSet?.cards.length ?? 0));
const sampleK = $derived(
	sampleOut?.size ? sampleScale(sampleOut.size, sampleOut.scale) : 0,
);
const qualityOf = (q: number, fallback: number) => cleanQuality(q, fallback);
const sampleSettings = $derived({
	pngDepth: s.pngDepth,
	pngCompression: s.pngCompression,
	jpegQuality: qualityOf(s.jpegQuality, defaultExportSettings.jpegQuality),
	jpegBackground: s.jpegBackground,
	webpQuality: qualityOf(s.webpQuality, defaultExportSettings.webpQuality),
	webpBackground: s.webpBackground,
	sheetFormat: s.sheetFormat,
	sheetQuality: qualityOf(s.sheetQuality, defaultExportSettings.sheetQuality),
	sheetBackground: s.sheetBackground,
	pdfVector: s.pdfVector,
	cropMarks: s.cropMarks,
});
/** What each chosen format's sample depends on. */
const sampleKeys = $derived.by(() => {
	const t = sampleSettings;
	const head = `${refSet?.name}|${sampleCards.join()}|${sampleK.toFixed(4)}`;
	const by: Record<ExportFormat, string> = {
		png: `${t.pngDepth}|${t.pngCompression}`,
		jpeg: `${t.jpegQuality}|${t.jpegBackground}`,
		webp: `${t.webpQuality}|${t.webpBackground}`,
		svg: "",
		pdf: `${t.pdfVector}|${t.cropMarks}`,
		sheet:
			t.sheetFormat === "png"
				? "png"
				: `${t.sheetFormat}|${t.sheetQuality}|${t.sheetBackground}`,
	};
	return Object.fromEntries(
		Object.entries(by).map(([f, k]) => [f, `${f}|${head}|${k}`]),
	) as Record<ExportFormat, string>;
});

$effect(() => {
	void version;
	const out = sampleOut;
	if (
		!sample ||
		!out?.size ||
		!refSet ||
		!sampleCards.length ||
		!formats.length ||
		inflight
	)
		return;
	const keys = sampleKeys;
	const todo = formats.filter((f) => !samples.has(keys[f]));
	if (!todo.length) return;
	const k = sampleK;
	const req: SampleRequest = {
		set: refSet.name,
		cards: sampleCards,
		scale: k,
		size: {
			w: Math.max(1, Math.round((out.size.w * k) / out.scale)),
			h: Math.max(1, Math.round((out.size.h * k) / out.scale)),
		},
		formats: todo,
		settings: { ...sampleSettings },
	};
	const timer = setTimeout(async () => {
		inflight = true;
		try {
			const got = await sample(req);
			for (const f of todo) samples.set(keys[f], got[f] ?? null);
		} catch {
			for (const f of todo) samples.set(keys[f], null);
		} finally {
			inflight = false;
			version++;
		}
	}, 500);
	return () => clearTimeout(timer);
});

const estimate = $derived.by(() => {
	void version;
	const out = sampleOut;
	const have: SampleSet = {};
	let rough = false;
	let pending = false;
	for (const f of formats) {
		const v = sample ? samples.get(sampleKeys[f]) : null;
		if (v === undefined) pending = true;
		else if (v === null) {
			rough = true;
			if (out?.size)
				have[f] = fallbackSample(f, out.size.w, out.size.h, sampleSettings);
		} else have[f] = v;
	}
	return {
		...estimateSizes(plan, outputs, have),
		rough,
		// Waiting for a sample, or for the size it is drawn at.
		pending: pending && (measuring || !!out?.size),
	};
});
const sizeOf = (f: ExportFormat) =>
	chosen(f) ? estimate.perFormat[f] : undefined;
/** The line under the summary: the size of what is written, or that it is being worked out. */
const totalText = $derived(
	blocked || !formats.length
		? ""
		: estimate.pending
			? "Estimating size…"
			: estimate.total > 0
				? `${formatEstimate(estimate.total)}${estimate.rough ? " (rough guess)" : ""}`
				: "",
);
const totalTitle = $derived(
	[
		sizeBreakdown(estimate.perFormat),
		estimate.rough
			? "A guess from the pixel count: the cards could not be rendered to measure."
			: "Estimated from a few rendered cards, so the real size differs with the cards' content.",
	]
		.filter(Boolean)
		.join("\n"),
);

function toggle(f: ExportFormat, on: boolean) {
	s.formats = on
		? [...new Set([...s.formats, f])]
		: s.formats.filter((x) => x !== f);
}

function setScale(k: number) {
	s.scale = clampScale(k);
	s.resolution = "scale";
	dpiText = null;
}

/** PageUp and PageDown jump to the next whole multiple. */
function wholeSteps(e: KeyboardEvent) {
	if (e.key !== "PageUp" && e.key !== "PageDown") return;
	e.preventDefault();
	const k = sliderScale;
	setScale(
		e.key === "PageUp" ? Math.floor(k + 1e-9) + 1 : Math.ceil(k - 1e-9) - 1,
	);
}

/** Same dpi (each design at its own scale) or same scale for every design. */
function setMode(mode: "dpi" | "scale") {
	if (mode === "dpi") s.dpi = clampDpi(fieldDpi);
	else s.scale = sliderScale;
	s.resolution = mode;
	dpiText = null;
}

function typeDpi(text: string) {
	dpiText = text;
	const v = Number(text);
	if (text.trim() !== "" && Number.isFinite(v) && v > 0) {
		s.dpi = v;
		s.resolution = "dpi";
		// The slider keeps its place for a design without a dpi.
		if (dpiRef) s.scale = clampScale(clampDpi(v) / dpiRef.dpi);
	}
}

/**
 * The dpi field is done: the dpi stays within what the designs reach, and
 * text that is not a dpi gives way to the last one. True when the field
 * then shows something else than what was typed.
 */
function commitDpi(): boolean {
	if (dpiText === null) return false;
	const was = typed;
	if (s.resolution === "dpi") s.dpi = clampDpi(s.dpi);
	dpiText = null;
	return Number(formatDpi(fieldDpi)) !== was;
}

/** Typed print layout lengths within their ranges. */
function cleanPrint() {
	const d = defaultExportSettings;
	return {
		paperW: cleanMm(s.paperW, MIN_PAPER, MAX_PAPER, d.paperW),
		paperH: cleanMm(s.paperH, MIN_PAPER, MAX_PAPER, d.paperH),
		printGap: cleanMm(s.printGap, 0, MAX_GAP, d.printGap),
		printMargin: cleanMm(s.printMargin, 0, MAX_MARGIN, d.printMargin),
	};
}

/** Typed qualities within 1 to 100; true when one changed. */
function cleanQualities(): boolean {
	const d = defaultExportSettings;
	const jpeg = cleanQuality(s.jpegQuality, d.jpegQuality);
	const webpQ = cleanQuality(s.webpQuality, d.webpQuality);
	const sheetQ = cleanQuality(s.sheetQuality, d.sheetQuality);
	const changed =
		jpeg !== s.jpegQuality ||
		webpQ !== s.webpQuality ||
		sheetQ !== s.sheetQuality;
	s.jpegQuality = jpeg;
	s.webpQuality = webpQ;
	s.sheetQuality = sheetQ;
	return changed;
}

function fitLimit() {
	if (!fix) return;
	s.resolution = fix.resolution;
	s.scale = fix.scale;
	if (fix.resolution === "dpi") s.dpi = fix.dpi;
	dpiText = null;
	// The button goes away: the focus moves to the control that changed.
	requestAnimationFrame(() =>
		box
			?.querySelector<HTMLElement>(
				fix?.resolution === "dpi" ? ".dpi input" : "input.scale",
			)
			?.focus(),
	);
}

function openResolution() {
	vectorRes = true;
	requestAnimationFrame(() =>
		box?.querySelector<HTMLElement>("input.scale")?.focus(),
	);
}

function submit() {
	// A typed value that changes when it is committed is shown first.
	const changed = commitDpi();
	if (cleanQualities() || changed || !canExport) return;
	onexport(
		{
			...s,
			formats,
			// A project without languages leaves the last choice as it was.
			langs: languages ? $state.snapshot(langs) : s.langs,
			sheetCols: cleanGrid(s.sheetCols, defaultExportSettings.sheetCols),
			sheetRows: cleanGrid(s.sheetRows, defaultExportSettings.sheetRows),
			sheetLast: cleanLast(s.sheetLast, "none"),
			sheetBack: s.sheetLast === "back" ? s.sheetBack : "",
			printBack: backName,
			...cleanPrint(),
			scale: sliderScale,
			dpi: byDpi ? clampDpi(s.dpi) : s.dpi,
		},
		nameText.trim(),
	);
}

/** A dropdown list or color picker is open; it takes Enter and Escape. */
const popupOpen = () => !!box?.querySelector("[role=listbox], [role=dialog]");

/** What Tab reaches: enabled controls, and of radio buttons the checked one. */
const focusable = () =>
	[
		...(box?.querySelectorAll<HTMLElement>(
			"button, input, [tabindex]:not([tabindex='-1'])",
		) ?? []),
	].filter(
		(el) =>
			!(el as HTMLButtonElement).disabled &&
			!(el instanceof HTMLInputElement && el.type === "radio" && !el.checked),
	);

function onkeydown(e: KeyboardEvent) {
	// An open dropdown list or color picker takes Escape and Enter (the color
	// picker listens on the window).
	if ((e.key === "Escape" || e.key === "Enter") && popupOpen()) return;
	// The editor's shortcuts stay off behind the dialog.
	e.stopPropagation();
	if (e.defaultPrevented) return;
	if (e.key === "Escape") {
		e.preventDefault();
		onclose();
	} else if (
		e.key === "Enter" &&
		(e.target as HTMLElement).tagName !== "BUTTON"
	) {
		e.preventDefault();
		submit();
	} else if (e.key === "Tab") {
		// Keep the focus inside the dialog.
		const list = focusable();
		if (!list.length) return;
		const i = list.indexOf(document.activeElement as HTMLElement);
		if (e.shiftKey && i <= 0) {
			e.preventDefault();
			list[list.length - 1].focus();
		} else if (!e.shiftKey && i === list.length - 1) {
			e.preventDefault();
			list[0].focus();
		}
	}
}

/** Keys while the focus is outside the dialog (a control it was on went away). */
function onWindowKey(e: KeyboardEvent) {
	// The choice of a folder is open on top.
	if (!box || saver.chooser || box.contains(document.activeElement)) return;
	e.stopPropagation();
	if (e.key === "Escape") {
		e.preventDefault();
		onclose();
	} else if (e.key === "Tab") {
		e.preventDefault();
		const list = focusable();
		(e.shiftKey ? list[list.length - 1] : list[0])?.focus();
	}
}

$effect(() => {
	const first = box?.querySelector<HTMLInputElement>(
		"input[name='export-scope']:checked:not(:disabled)",
	);
	(first ?? focusable()[0])?.focus();
});
</script>

<svelte:window onkeydowncapture={onWindowKey} />

<div class="backdrop" role="presentation" onpointerdown={(e) => e.target === e.currentTarget && onclose()}>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div bind:this={box} class="dialog" role="dialog" aria-modal="true" aria-labelledby="export-title" tabindex="-1" style:width={sizeW.px === null ? undefined : `${sizeW.px}px`} style:height={sizeH.css()} {onkeydown}>
    <h2 id="export-title">Export</h2>

    <!-- The color under a JPEG or WebP: always one for JPEG (white to start
         with), optional for WebP, which keeps the transparency without. -->
    {#snippet background(what: string, value: string, set: (v: string) => void, optional: boolean)}
      {#if optional}
        <span class="ctl">
          <label class="ctl" title="Draw the cards on an opaque color; without it the {what} keeps the transparency"><input type="checkbox" aria-label="{what} background" checked={!!value} onchange={(e) => set(e.currentTarget.checked ? "#ffffff" : "")} /> Background</label>
          {#if value}<ColorPicker title="{what} background color: transparent parts are shown on it" value={value} onchange={(v) => set(v.slice(0, 7))} />{/if}
        </span>
      {:else}
        <span class="ctl">Background
          <ColorPicker title="{what} background: transparent parts are shown on this color" value={value || "#ffffff"} onchange={(v) => set(v.slice(0, 7))} />
        </span>
      {/if}
    {/snippet}

    {#snippet est(f: ExportFormat)}
      {@const b = sizeOf(f)}
      <span class="est" class:wait={b === undefined} title={b === undefined ? (estimate.pending ? "Estimating the size…" : "") : `${formatLabels[f]} files together: ${formatSize(b)}, estimated`}>
        {b !== undefined ? formatEstimate(b) : estimate.pending && chosen(f) ? "…" : ""}
      </span>
    {/snippet}

    <div class="form">
      <span class="label" id="export-what">What</span>
      <div class="body what">
        <div class="seg" role="radiogroup" aria-labelledby="export-what">
          {#each scopes as o (o.value)}
            <label class:on={s.scope === o.value} class:off={o.disabled}>
              <input type="radio" name="export-scope" value={o.value} bind:group={s.scope} disabled={o.disabled} />
              {o.label}
            </label>
          {/each}
        </div>
        {#if scopeDetail}<p class="note">{scopeDetail}</p>{/if}
        {#if plan.skipped.length}
          <p class="note warn">Skipped because they have errors: {plan.skipped.join(", ")}.</p>
        {/if}
      </div>

      {#if languages}
        <span class="label" id="export-langs">Languages</span>
        <div class="body">
          <div class="langs" role="group" aria-labelledby="export-langs" data-testid="export-langs">
            {#each allLangs as l (l)}
              <label class="lang"><input type="checkbox" value={l} checked={langOn(l)} onchange={(e) => toggleLang(l, e.currentTarget.checked)} /> {l}{l === languages.source ? " (source)" : ""}</label>
            {/each}
            {#if allLangs.length > 1}
              <label class="lang all" title="Every language of the project, also those added later"><input type="checkbox" value={ALL_LANGS} checked={langsOn.length === allLangs.length} onchange={(e) => (langs = e.currentTarget.checked ? [ALL_LANGS] : [languages.source])} /> All</label>
            {/if}
          </div>
          {#if plan.langs.length}
            <p class="note" data-testid="export-langs-note">Texts without a string are drawn in {languages.source}. {plan.zip ? "Each language has its own folder, unless the file names use {lang}." : ""}</p>
          {/if}
        </div>
      {/if}

      <span class="label" id="export-formats">Formats</span>
      <div class="body formats" role="group" aria-labelledby="export-formats">
        <div class="fmt">
          <label class="opt"><input type="checkbox" checked={s.formats.includes("png")} aria-describedby={chosen("png") ? undefined : "export-about-png"} onchange={(e) => toggle("png", e.currentTarget.checked)} /> PNG</label>
          {@render est("png")}
          {#if chosen("png")}
            <span class="more">
              <span class="ctl">Bit depth
                <Select label="Bit depth" title="Bits per color channel. 16 bit gives smoother gradients and files about twice the size; PNG has no 10 bit mode." value={String(s.pngDepth)} options={[{ value: "8", label: "8 bit" }, { value: "16", label: "16 bit", detail: "smoother gradients" }]} onchange={(v) => (s.pngDepth = v === "16" ? 16 : 8)} />
              </span>
              <span class="ctl">Compression
                <Select label="Compression" title="The pixels are the same at every level; only the file size and the time change" value={s.pngCompression} options={[{ value: "fast", label: "Fast", detail: "larger files" }, { value: "default", label: "Default" }, { value: "smallest", label: "Smallest", detail: "slower" }]} onchange={(v) => (s.pngCompression = v as ExportSettings["pngCompression"])} />
              </span>
            </span>
          {:else}
            <span class="more muted" id="export-about-png">Lossless, with transparency</span>
          {/if}
        </div>

        <div class="fmt">
          <label class="opt"><input type="checkbox" checked={s.formats.includes("jpeg")} aria-describedby={chosen("jpeg") ? undefined : "export-about-jpeg"} onchange={(e) => toggle("jpeg", e.currentTarget.checked)} /> JPEG</label>
          {@render est("jpeg")}
          {#if chosen("jpeg")}
            <span class="more">
              <span class="ctl">Quality
                <input type="range" class="slider" min="5" max="100" step="5" aria-label="JPEG quality" title="Steps of 5; type an exact value in the field. Above 90 the colors keep their full resolution." style:--f={quality(s.jpegQuality)} bind:value={s.jpegQuality} />
                <input type="number" min="1" max="100" aria-label="JPEG quality, exact value" bind:value={s.jpegQuality} onchange={() => (s.jpegQuality = cleanQuality(s.jpegQuality, defaultExportSettings.jpegQuality))} />
              </span>
              <span class="ctl">Background
                <ColorPicker title="JPEG background: transparent parts are shown on this color" value={s.jpegBackground} onchange={(v) => (s.jpegBackground = v.slice(0, 7))} />
              </span>
            </span>
          {:else}
            <span class="more muted" id="export-about-jpeg">Small files, no transparency</span>
          {/if}
        </div>

        <div class="fmt">
          <label class="opt" title={unavailable.webp}><input type="checkbox" checked={s.formats.includes("webp") && !unavailable.webp} disabled={!!unavailable.webp} aria-describedby={chosen("webp") ? undefined : "export-about-webp"} onchange={(e) => toggle("webp", e.currentTarget.checked)} /> WebP</label>
          {@render est("webp")}
          {#if chosen("webp")}
            <span class="more">
              <span class="ctl">Quality
                <input type="range" class="slider" min="5" max="100" step="5" aria-label="WebP quality" title="Steps of 5; type an exact value in the field. {webpTop}" style:--f={quality(s.webpQuality)} bind:value={s.webpQuality} />
                <input type="number" min="1" max="100" aria-label="WebP quality, exact value" bind:value={s.webpQuality} onchange={() => (s.webpQuality = cleanQuality(s.webpQuality, defaultExportSettings.webpQuality))} />
              </span>
              {@render background("WebP", s.webpBackground, (v) => (s.webpBackground = v), true)}
            </span>
            {#if cleanQuality(s.webpQuality, defaultExportSettings.webpQuality) >= 100}<span class="fmt-note muted lossless">{webpTop}</span>{/if}
          {:else}
            <span class="more muted" id="export-about-webp">{unavailable.webp ?? "Small files, with transparency"}</span>
          {/if}
        </div>

        <div class="fmt">
          <label class="opt"><input type="checkbox" checked={s.formats.includes("svg")} aria-describedby="export-about-svg" onchange={(e) => toggle("svg", e.currentTarget.checked)} /> SVG</label>
          {@render est("svg")}
          <span class="more muted" id="export-about-svg">Vector, sharp at any size</span>
        </div>

        <div class="fmt">
          <label class="opt"><input type="checkbox" checked={s.formats.includes("pdf")} aria-describedby={chosen("pdf") ? undefined : "export-about-pdf"} onchange={(e) => toggle("pdf", e.currentTarget.checked)} /> PDF</label>
          {@render est("pdf")}
          {#if chosen("pdf")}
            <span class="more">
              <span class="ctl">Pages as
                <Select label="Pages as" value={s.pdfVector ? "vector" : "image"} options={[{ value: "vector", label: "Vector", detail: "sharp at any size" }, { value: "image", label: "Image", detail: "like the PNG" }]} onchange={(v) => (s.pdfVector = v === "vector")} />
              </span>
              <span class="ctl">Crop marks
                <Select label="Crop marks" title="Auto: crop marks when the design has a bleed, the edge that is cut off (canvas.bleed)" value={s.cropMarks} options={[{ value: "auto", label: "Auto", detail: "when the design has a bleed" }, { value: "on", label: "On" }, { value: "off", label: "Off" }]} onchange={(v) => (s.cropMarks = v as ExportSettings["cropMarks"])} />
              </span>
              <span class="ctl wide">Layout
                <Select label="Layout" title="Print sheets: the cards side by side on paper pages, with an optional page of backs after each for duplex printing" value={s.pdfLayout} options={[{ value: "card", label: "A card a page" }, { value: "print", label: "Print sheets", detail: "cards side by side on paper" }]} onchange={(v) => (s.pdfLayout = v as ExportSettings["pdfLayout"])} />
              </span>
            </span>
            {#if s.pdfLayout === "print"}
              <div class="print">
                <div class="sect" role="group" aria-label="Paper">
                  <span class="sect-h">Paper</span>
                  <div class="sect-b">
                  <span class="ctl">Paper
                    <Select label="Paper" value={s.paper} options={PAPER_OPTIONS} onchange={(v) => (s.paper = v as ExportSettings["paper"])} />
                  </span>
                  {#if s.paper === "custom"}
                    <span class="ctl">
                      <input type="number" min={MIN_PAPER} max={MAX_PAPER} step="0.1" aria-label="Paper width in mm" title="Paper width, {MIN_PAPER} to {MAX_PAPER} mm" bind:value={s.paperW} onchange={() => (s.paperW = cleanMm(s.paperW, MIN_PAPER, MAX_PAPER, defaultExportSettings.paperW))} />
                      ×
                      <input type="number" min={MIN_PAPER} max={MAX_PAPER} step="0.1" aria-label="Paper height in mm" title="Paper height, {MIN_PAPER} to {MAX_PAPER} mm" bind:value={s.paperH} onchange={() => (s.paperH = cleanMm(s.paperH, MIN_PAPER, MAX_PAPER, defaultExportSettings.paperH))} />
                      mm
                    </span>
                  {:else}
                    <span class="ctl">Orientation
                      <Select label="Orientation" value={s.landscape ? "landscape" : "portrait"} options={[{ value: "portrait", label: "Portrait" }, { value: "landscape", label: "Landscape" }]} onchange={(v) => (s.landscape = v === "landscape")} />
                    </span>
                  {/if}
                  </div>
                </div>
                <div class="sect" role="group" aria-label="Spacing">
                  <span class="sect-h">Spacing</span>
                  <div class="sect-b">
                  <span class="ctl">Margin
                    <input type="number" min="0" max={MAX_MARGIN} step="0.5" aria-label="Page margin in mm" title="The least room at each edge of the page, 0 to {MAX_MARGIN} mm" bind:value={s.printMargin} onchange={() => (s.printMargin = cleanMm(s.printMargin, 0, MAX_MARGIN, defaultExportSettings.printMargin))} /> mm
                  </span>
                  <span class="ctl">Gap
                    <input type="number" min="0" max={MAX_GAP} step="0.5" aria-label="Gap between cards in mm" title="Between neighbouring cards, 0 to {MAX_GAP} mm" bind:value={s.printGap} onchange={() => (s.printGap = cleanMm(s.printGap, 0, MAX_GAP, defaultExportSettings.printGap))} /> mm
                  </span>
                  </div>
                </div>
                <div class="sect" role="group" aria-label="Backs and duplex">
                  <span class="sect-h">Backs &amp; duplex</span>
                  <div class="sect-b">
                  <span class="ctl">Backs
                    <Select label="Backs" title="The first card of this design behind every card: a page of backs after each page of fronts" value={backName} options={backOptions} onchange={(v) => (s.printBack = v)} />
                  </span>
                  {#if backName}
                    <span class="ctl">Duplex
                      <Select label="Duplex" title="The edge your printer turns the sheet over on, as in its print dialog" value={s.duplex} options={[{ value: "long", label: "Flip on long edge" }, { value: "short", label: "Flip on short edge" }]} onchange={(v) => (s.duplex = v as ExportSettings["duplex"])} />
                    </span>
                  {:else}
                    <span class="muted">Pick a back to print a page of backs after each page of fronts.</span>
                  {/if}
                  </div>
                </div>
                {#if printFit.text}<span class="print-sum">{printFit.text}.<br /><span class="muted">{printFit.note}</span></span>{/if}
              </div>
            {/if}
          {:else}
            <span class="more muted" id="export-about-pdf">For print: one PDF per design, a page per card</span>
          {/if}
        </div>

        <div class="fmt">
          <label class="opt"><input type="checkbox" checked={s.formats.includes("sheet")} aria-describedby={chosen("sheet") ? undefined : "export-about-sheet"} onchange={(e) => toggle("sheet", e.currentTarget.checked)} /> Sheet</label>
          {@render est("sheet")}
          {#if chosen("sheet")}
            <span class="more">
              <span class="ctl">Columns
                <input type="number" min="1" max={MAX_SHEET_GRID} aria-label="Sheet columns: cards per row" title="Cards per row, 1 to {MAX_SHEET_GRID}" bind:value={s.sheetCols} onchange={() => (s.sheetCols = cleanGrid(s.sheetCols, defaultExportSettings.sheetCols))} />
              </span>
              <span class="ctl">Rows
                <input type="number" min="1" max={MAX_SHEET_GRID} aria-label="Sheet rows" title="Rows per sheet, 1 to {MAX_SHEET_GRID}; a design with more cards gets several sheets" bind:value={s.sheetRows} onchange={() => (s.sheetRows = cleanGrid(s.sheetRows, defaultExportSettings.sheetRows))} />
              </span>
            </span>
            <div class="sheet-file">
              <span class="ctl">File
                <Select label="Sheet file type" title="PNG keeps every pixel; JPEG and WebP files are much smaller, which some simulators load faster" value={s.sheetFormat} options={sheetFormatOptions} onchange={(v) => (s.sheetFormat = v as SheetFormat)} />
              </span>
              {#if s.sheetFormat !== "png"}
                <span class="ctl">Quality
                  <input type="range" class="slider" min="5" max="100" step="5" aria-label="Sheet quality" title="Steps of 5; type an exact value in the field.{s.sheetFormat === 'webp' ? ` ${webpTop}` : ''}" style:--f={quality(s.sheetQuality)} bind:value={s.sheetQuality} />
                  <input type="number" min="1" max="100" aria-label="Sheet quality, exact value" bind:value={s.sheetQuality} onchange={() => (s.sheetQuality = cleanQuality(s.sheetQuality, defaultExportSettings.sheetQuality))} />
                </span>
                {@render background("Sheet", s.sheetBackground, (v) => (s.sheetBackground = v), s.sheetFormat === "webp")}
              {/if}
              {#if s.sheetFormat === "webp" && cleanQuality(s.sheetQuality, defaultExportSettings.sheetQuality) >= 100}<span class="sheet-sum muted lossless">{webpTop}</span>{/if}
            </div>
            <div class="sheet-last">
              <span class="ctl">Last cell
                <Select label="Last cell" title="The bottom-right cell of every sheet: some simulators show it for a hidden card" value={lastKind} options={[{ value: "none", label: "A card", detail: "like the others" }, { value: "blank", label: "Empty" }, { value: "back", label: "The back", detail: "a card of another design" }, { value: "card", label: "One card", detail: "of the design, kept out of the others" }]} onchange={setLastKind} />
              </span>
              {#if lastKind === "card"}
                <span class="ctl">Card
                  <Select label="Last cell card" value={lastCard} options={lastCardOptions} onchange={(v) => (s.sheetLast = `card:${v}`)} />
                </span>
              {:else if lastKind === "back"}
                <span class="ctl">Back
                  <Select label="Sheet back" title="The design whose card goes into the last cell" value={sheetBack?.set ?? ""} placeholder="Choose…" options={backSetOptions} onchange={(v) => setBack(v, "")} />
                  {#if sheetBack}
                    <Select label="Sheet back card" value={sheetBack.card} options={backCardOptions} onchange={(v) => setBack(sheetBack.set, v)} />
                  {/if}
                </span>
              {/if}
              <span class="sheet-sum muted">{sheetNote}.</span>
            </div>
          {:else}
            <span class="more muted" id="export-about-sheet">For tabletop simulators: the cards of a design tiled into one PNG, JPEG or WebP</span>
          {/if}
        </div>
      </div>

      <span class="label" id="export-resolution">Resolution</span>
      <div class="body resolution" role="group" aria-labelledby="export-resolution">
        {#if folded}
          <p class="note fold">
            SVG and vector PDF are sharp at any size; effects such as sharpen are drawn at {readout}.
            <button type="button" class="link" onclick={openResolution}>Change</button>
          </p>
        {:else}
          <div class="res">
            <span class="track">
              <input type="range" class="slider scale" class:derived={scalesDiffer} min={MIN_SCALE} max={MAX_SCALE} step={SCALE_STEP} value={sliderScale} aria-label="Resolution" aria-valuetext={valueText} aria-describedby="export-res-keys" title="1x is the design's own size; the printed size stays the same and the dpi grows with it. Quarter steps; Page Up and Page Down jump to whole multiples." style:--f={fraction(sliderScale)} style:--lim={limit < MAX_SCALE ? fraction(Math.max(MIN_SCALE, limit)) : 2} oninput={(e) => setScale(Number(e.currentTarget.value))} onkeydown={wholeSteps} />
              <span class="ticks" aria-hidden="true">
                {#each [1, 2, 3, 4] as k (k)}<span style:--t={fraction(k)}>{sharedDpi ? formatDpi(sharedDpi * k) : `${k}x`}</span>{/each}
              </span>
              <span id="export-res-keys" hidden>Arrow keys move a quarter step; Page Up and Page Down jump to whole multiples.</span>
            </span>
            {#if range && dpiRef}
              <span class="dpi">
                <input type="number" min={range.min} max={range.max} step={dpiRef.dpi * SCALE_STEP} aria-label="Target dpi" aria-invalid={dpiInvalid || dpiOutside} aria-describedby={dpiInvalid || dpiOutside ? "export-dpi-range" : undefined} title={`Type the dpi you need: ${rangeNote}. Each design renders at the scale that gives it this dpi.`} value={dpiText ?? formatDpi(fieldDpi)} oninput={(e) => typeDpi(e.currentTarget.value)} onchange={commitDpi} onblur={commitDpi} />
                dpi
              </span>
            {/if}
            <output class="k" class:range={scalesDiffer} aria-hidden="true">{readout}</output>
          </div>
          {#if (dpiInvalid || dpiOutside) && range}
            <p class="note" id="export-dpi-range">{rangeNote}{dpiOutside ? "; the nearest is used" : ""}.</p>
          {/if}
          {#if mixed}
            <div class="mode" role="radiogroup" aria-labelledby="export-mode">
              <span id="export-mode">Designs differ in dpi:</span>
              <label><input type="radio" name="export-mode" checked={byDpi} onchange={() => setMode("dpi")} /> same dpi</label>
              <label><input type="radio" name="export-mode" checked={!byDpi} onchange={() => setMode("scale")} /> same scale</label>
            </div>
          {/if}
          {#if vectorOnly}
            <p class="note">In SVG and vector PDF only effects drawn as pixels, such as sharpen, use the resolution.</p>
          {:else if rows.length === 1}
            <p class="note size" class:warn={over.length > 0}>{outputs.length > 1 ? "Each design: " : ""}{sizeLine(rows[0].o)}</p>
          {:else if rows.length}
            <table class="per-design">
              <thead>
                <tr>
                  <th scope="col" class="name">Design</th>
                  <th scope="col" class="px">Size</th>
                  {#if scalesDiffer}<th scope="col" class="num">Scale</th>{/if}
                  {#if dpisDiffer}<th scope="col" class="num">dpi</th>{/if}
                </tr>
              </thead>
              <tbody>
                {#each rows as r (r.o.set)}
                  <tr class:warn={rasterChosen && !r.o.fits}>
                    <th scope="row" class="name" title={r.labels.join(", ")}>{rowLabel(r.labels)}</th>
                    <td>{r.o.size ? `${r.o.size.w} × ${r.o.size.h} px` : measuring ? "…" : "not known"}</td>
                    {#if scalesDiffer}<td>{formatScale(r.o.scale)}</td>{/if}
                    {#if dpisDiffer}<td>{r.o.dpi ? formatDpi(r.o.dpi) : r.o.size ? "no dpi" : ""}</td>{/if}
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
          {#if over.length}
            <p class="note warn" role="alert">
              {overText}
              {#if fix}<button type="button" class="link" onclick={fitLimit}>Use {fix.resolution === "dpi" ? `${formatDpi(fix.dpi)} dpi` : formatScale(fix.scale)}, the largest that fits</button>{/if}
            </p>
          {/if}
        {/if}
      </div>

      <label class="label" for="export-names">File names</label>
      <div class="body">
        <input id="export-names" class="names" class:bad={!!nameProblem} type="text" spellcheck="false" autocomplete="off" bind:value={nameText} placeholder={"{set}/{id}"} aria-invalid={!!nameProblem} aria-describedby="export-names-note" title={"Placeholders: {project} {set} {set_title} {design} {id} {n} {lang}, and any text or number param of the design. / makes folders. Kept in yoshida.json."} data-testid="export-names" />
        <p class="note" class:warn={!!nameProblem} id="export-names-note" aria-live="polite" data-testid="export-names-note">{nameProblem || nameExample}</p>
        {#if ownNamed.length}<p class="note" data-testid="export-names-own">{listOf(ownNamed)} {ownNamed.length > 1 ? 'have file names of their own' : 'has file names of its own'} (project settings), used instead.</p>{/if}
      </div>

      <span class="label">Save to</span>
      <div class="body saveto">
        <span data-testid="export-saveto">{saver.next.text}</span>
        {#if saver.next.change}<button type="button" class="link" onclick={saver.change} data-testid="export-saveto-change">{saver.record.place ? "Change…" : "Choose…"}</button>{/if}
      </div>

      {#if canServer && !isDesktop()}
        <span class="label" id="export-where">Rendering</span>
        <div class="body where">
          <label class="switch" title="Renders whole designs on the yoshida server this editor comes from, with all its CPU cores, in every format but the PDF print layout. The same setting as the switch next to the export buttons.">
            <input type="checkbox" role="switch" bind:checked={useServer} />
            <Icon name="cloud" />
            <span>Render on server</span>
          </label>
          <p class="note">{where}</p>
        </div>
      {/if}
    </div>

    <div class="foot">
      <div class="sum">
        <p class="summary" class:warn={!!blocked} id="export-summary" aria-live="polite">{blocked || planSummary({ ...plan, fileName: soleName })}</p>
        {#if totalText}<p class="total" class:wait={estimate.pending} title={totalTitle}>{totalText}</p>{/if}
      </div>
      <button type="button" class="ghost" onclick={onclose}>Cancel</button>
      <button type="button" class="primary" onclick={submit} aria-disabled={!canExport} aria-describedby="export-summary">Export</button>
    </div>
    <Grip centred size={() => ({ w: box!.offsetWidth, h: box!.offsetHeight })} onresize={(w, h, high) => { sizeW.set(w); if (high) sizeH.set(h); }} onreset={() => { sizeW.reset(); sizeH.reset(); }} ondone={sizeW.save} />
  </div>
</div>

<style>
  /* Anchored near the top, so the dialog grows downwards and its controls
     stay in place when a note or the table comes and goes. */
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: rgba(10, 10, 15, 0.45);
    display: grid;
    justify-items: center;
    align-items: start;
    padding-top: min(10vh, 80px);
    box-sizing: border-box;
  }
  .dialog {
    position: relative;
    width: min(660px, calc(100vw - 32px));
    max-height: calc(100vh - min(10vh, 80px) - 16px);
    max-height: calc(100dvh - min(10vh, 80px) - 16px);
    /* The title and the buttons stay; only the form scrolls (up and down). */
    display: flex;
    flex-direction: column;
    overflow: hidden;
    container-type: inline-size;
    box-sizing: border-box;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35);
    padding: 18px 20px 16px;
  }
  .dialog:focus {
    outline: none;
  }
  h2 {
    margin: 0 0 16px;
    flex: none;
    font-size: 15px;
    font-weight: 600;
  }
  /* Section names in the left column, their controls on the right. */
  .form {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 18px 12px;
    align-items: start;
    min-height: 0;
    overflow: hidden auto;
    /* Room for the focus rings at the edges, which overflow clips. */
    padding: 4px;
    margin: -4px;
  }
  .label {
    font-size: 11px;
    line-height: 26px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
  }
  .names {
    width: 100%;
    box-sizing: border-box;
    min-height: 26px;
    font-family: var(--mono, monospace);
    font-size: 12px;
  }
  .names.bad {
    border-color: var(--warn);
  }
  #export-names-note {
    overflow-wrap: anywhere;
  }
  .saveto {
    flex-direction: row;
    align-items: baseline;
    gap: 8px;
    font-size: 13px;
    line-height: 26px;
  }
  .saveto span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .langs {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 16px;
    /* A project with many languages scrolls here, not the whole form. */
    max-height: 104px;
    overflow: auto;
    padding: 0 3px;
    margin: 0 -3px;
  }
  .lang {
    min-height: 26px;
  }
  .lang.all {
    color: var(--muted);
  }
  .where .switch {
    align-self: flex-start;
    min-height: 26px;
  }

  /* What: one control of three joined radio buttons. */
  .seg {
    display: inline-flex;
    align-self: flex-start;
    border: 1px solid var(--line-strong);
    border-radius: 6px;
    overflow: hidden;
  }
  /* The focus ring goes around the whole control, outside the filled
     segment (the focused radio is the checked one). */
  .seg:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .seg label {
    position: relative;
    min-height: 26px;
    padding: 0 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  .seg label + label {
    border-left: 1px solid var(--line-strong);
  }
  /* The radio covers its segment: invisible, but it takes the clicks, the
     focus and the arrow keys. */
  .seg input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }
  .seg label:hover:not(.on):not(.off) {
    background: var(--hover);
  }
  .seg label.on {
    background: var(--accent-strong);
    color: var(--on-accent);
  }
  .seg label.off {
    opacity: 0.5;
    cursor: default;
  }

  /* Formats: one row each, the same four columns: the checkbox and name,
     the format's settings (two columns, the same for every row, while it is
     chosen; a short description otherwise) and its estimated size on the
     right. Narrow windows put the settings under the name. */
  .formats {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .fmt {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px 14px;
    min-height: 28px;
  }
  .opt {
    grid-column: 1;
    grid-row: 1;
    min-height: 24px;
    font-weight: 500;
  }
  .opt input {
    width: 16px;
    height: 16px;
    margin: 0;
  }
  .est {
    grid-column: 2;
    grid-row: 1;
    justify-self: end;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--fg);
  }
  .est.wait {
    color: var(--muted);
  }
  .more {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
  }
  .more.muted {
    display: block;
  }
  /* Print sheet options: small labelled sections, one under the other, each
     with its name on the left like the dialog's own sections. */
  .print {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    padding-left: 10px;
    border-left: 2px solid var(--line);
  }
  .sect {
    display: grid;
    grid-template-columns: 7.5em minmax(0, 1fr);
    align-items: center;
    gap: 4px 12px;
  }
  .sect-h {
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
  }
  .sect-b {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
    min-width: 0;
  }
  /* The sheet's last cell: one block under the grid, like the print options. */
  .sheet-file,
  .sheet-last {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
    min-width: 0;
  }
  .sheet-sum {
    flex-basis: 100%;
    font-size: 12px;
  }
  .fmt-note {
    grid-column: 1 / -1;
    font-size: 12px;
  }
  .print-sum {
    font-size: 13px;
    font-weight: 500;
  }
  /* Wide enough (by the dialog, not the window) for the shared columns. The
     size column is as wide as its text, so it is never clipped; the two
     columns of settings give way (their labels wrap) before it does. The
     third column takes what is left, so a description (which adds no width
     of its own) has the room of both settings columns. */
  @container (min-width: 600px) {
    .formats {
      display: grid;
      grid-template-columns: 4.5em minmax(0, max-content) minmax(0, 1fr) max-content;
      gap: 10px 14px;
    }
    .fmt {
      grid-column: 1 / -1;
      grid-template-columns: subgrid;
    }
    .opt {
      grid-column: 1;
    }
    .est {
      grid-column: 4;
    }
    .more {
      display: contents;
    }
    .ctl.wide {
      grid-column: 2 / 4;
    }
    .more.muted {
      display: block;
      grid-column: 2 / 4;
      grid-row: 1;
    }
    .print,
    .sheet-file,
    .sheet-last {
      grid-column: 2 / -1;
    }
    .fmt-note {
      grid-column: 2 / 4;
    }
    /* Text and the print options fill the columns the settings make; they do
       not make the columns wider (the text wraps instead). */
    .print,
    .sheet-file,
    .sheet-last,
    .fmt-note,
    .more.muted {
      contain: inline-size;
    }
  }
  .ctl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--muted);
    flex-wrap: wrap;
    min-width: 0;
  }
  /* Number fields with an edge of 3:1 and the editor's focus ring. */
  .dialog input[type="number"] {
    width: 4.5em;
    border-color: var(--line-strong);
  }
  .dialog input[type="number"]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .dialog input[type="number"][aria-invalid="true"] {
    border-color: var(--warn-text);
  }
  input:disabled {
    opacity: 0.5;
  }
  .muted {
    color: var(--muted);
    font-size: 13px;
  }

  /* Sliders: a thin track filled up to the thumb (--f, 0 to 1); the
     resolution marks the scales over the pixel limit (from --lim). The
     track is one background (--track) for both engines. ".dialog" makes
     these win over the global style for text fields. */
  .dialog input[type="range"].slider {
    --thumb: 14px;
    --fill: var(--accent-strong);
    --at: calc(var(--thumb) / 2 + (100% - var(--thumb)) * var(--f, 0));
    --track: linear-gradient(to right, var(--fill) var(--at), var(--line-strong) 0);
    appearance: none;
    width: 72px;
    height: 24px;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    cursor: pointer;
  }
  .dialog input[type="range"].slider:disabled {
    cursor: default;
  }
  .dialog input[type="range"].slider:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
  }
  .slider::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: 2px;
    background: var(--track);
  }
  .slider::-moz-range-track {
    height: 4px;
    border-radius: 2px;
    background: var(--track);
  }
  .slider::-webkit-slider-thumb {
    appearance: none;
    width: var(--thumb);
    height: var(--thumb);
    margin-top: calc((4px - var(--thumb)) / 2);
    border-radius: 50%;
    background: var(--on-accent);
    border: 2px solid var(--accent-strong);
    box-sizing: border-box;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.3);
  }
  .slider::-moz-range-thumb {
    width: var(--thumb);
    height: var(--thumb);
    border-radius: 50%;
    background: var(--on-accent);
    border: 2px solid var(--accent-strong);
    box-sizing: border-box;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.3);
  }
  .dialog input[type="range"].slider.scale {
    --track:
      linear-gradient(
        to right,
        transparent calc(var(--thumb) / 2 + (100% - var(--thumb)) * var(--lim, 2)),
        var(--warn) 0
      ),
      linear-gradient(to right, var(--fill) var(--at), var(--line-strong) 0);
    width: 100%;
    height: 26px;
  }
  /* The designs get different scales: the thumb shows only the one in view. */
  .dialog input[type="range"].slider.derived {
    --fill: var(--muted);
  }

  /* Resolution: the slider with its marks, the dpi field and the scale. */
  .res {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }
  .track {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    max-width: 240px;
  }
  .ticks {
    position: relative;
    height: 14px;
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .ticks span {
    position: absolute;
    top: 0;
    left: calc(7px + (100% - 14px) * var(--t));
    transform: translateX(-50%);
  }
  .dpi {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    font-size: 13px;
    color: var(--muted);
  }
  .dialog .dpi input {
    width: 5.5em;
  }
  .k {
    min-width: 3.4em;
    line-height: 26px;
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .k.range {
    color: var(--muted);
    font-weight: 500;
  }
  .mode {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 14px;
    font-size: 12px;
    color: var(--muted);
  }
  .mode label {
    font-size: 12px;
    color: var(--fg);
    gap: 5px;
  }
  .mode input {
    margin: 0;
  }
  .per-design {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .per-design th,
  .per-design td {
    padding: 1px 10px 1px 0;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .per-design thead th {
    font-size: 11px;
    font-weight: 500;
    color: var(--muted);
  }
  .per-design tbody th {
    font-weight: 500;
    color: var(--fg);
  }
  .per-design .px {
    width: 9.5em;
  }
  .per-design .num {
    width: 4.2em;
  }
  .per-design tr.warn,
  .per-design tr.warn th {
    color: var(--warn-text);
  }

  .note {
    margin: 0;
    font-size: 12px;
    color: var(--muted);
  }
  .note.warn {
    color: var(--warn-text);
  }
  /* A link-like button with a target of 24 px. */
  .link {
    display: inline-block;
    padding: 4px 2px;
    margin: -4px 0;
    border: 0;
    background: none;
    color: light-dark(var(--accent-strong), var(--accent));
    font-size: 12px;
    font-weight: 600;
    text-decoration: underline;
    white-space: nowrap;
  }

  .foot {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    margin-top: 18px;
    padding-top: 14px;
    border-top: 1px solid var(--line);
  }
  .sum {
    flex: 1;
    min-width: 0;
  }
  .total {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    cursor: help;
  }
  .summary {
    margin: 0;
    font-size: 13px;
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .summary.warn {
    color: var(--warn-text);
  }
  .ghost {
    margin-left: auto;
    background: transparent;
    border-color: var(--line-strong);
  }
  .primary {
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
    font-weight: 600;
  }
  /* Off but still in the tab order, so the reason next to it can be found. */
  .primary[aria-disabled="true"] {
    opacity: 0.5;
    cursor: default;
  }

  /* Narrow windows: the section names go above their controls. */
  @media (max-width: 560px) {
    .form {
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
    }
    .label:not(:first-child) {
      margin-top: 12px;
    }
    .foot {
      flex-wrap: wrap;
    }
    .sum {
      flex-basis: 100%;
    }
    .sect {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
