<script lang="ts">
// The Translate stage: the project's languages (yoshida.json), every text a
// strings file can translate beside its string in the shown language (the
// core's `strings` op), filters by set and status, editing with the
// keyboard, sorting, one translation for identical texts, the card in both
// languages with what the language does to it,
// a table for translators (CSV/TSV out and in), copy and paste for a
// translation tool, drafts from a service the user set up (off by default;
// marked until accepted or edited), export in the language and the review of a card in it.
// Strings are written to lang/<code>.strings.json through the editor's
// write path, one undo step each; a strings file the core cannot read is
// never rewritten.

import { onDestroy, untrack } from "svelte";
import type { StringEntry } from "../engine";
import { MANIFEST, textOf } from "../project";
import type { Go } from "../projectstage/go";
import { readManifest } from "../projectstage/manifest";
import { statusLabel } from "../qa";
import { saver } from "../saveto/saver.svelte";
import {
	openSettings,
	prefs,
	setLabelByName,
	settingsFolds,
} from "../settings/state.svelte";
import { Panel, sidePanels, winH, winW } from "../state/layout.svelte";
import type { Project } from "../state/project.svelte";
import type { Review } from "../state/review.svelte";
import { confirmAction, overlay } from "../ui/overlay.svelte";
import PanelSplit from "../ui/PanelSplit.svelte";
import { Run } from "../ui/progress.svelte";
import QaBadge from "../ui/QaBadge.svelte";
import SetList from "../ui/SetList.svelte";
import { fetchDrafts, keyProblem, readEndpoint } from "./drafts";
import { allow, apiKey, isAllowed } from "./drafts.svelte";
import Languages from "./Languages.svelte";
import {
	filterRows,
	makeRows,
	nextSort,
	progress as progressOf,
	type Row,
	sortOrder,
	statusCounts,
} from "./rows";
import StringsTable from "./StringsTable.svelte";
import type { StatusFilter, TranslateUi } from "./state.svelte";
import {
	copyLines,
	entryKey,
	fillIdentical,
	identicalPlan,
	languagesOf,
	readStrings,
	type StringChange,
	stringIn,
	stringsPath,
	textLength,
	validCode,
	withoutPointer,
	withStrings,
	writeTable,
} from "./strings";
import TransferWindow from "./TransferWindow.svelte";
import TranslatePreview, { type Fit } from "./TranslatePreview.svelte";

/** What the stage can ask of the exporter: the quick exports, in a language. */
type Exports = {
	exportPng: (lang?: string) => void;
	exportZip: (lang?: string) => void;
	exportPdf: (lang?: string) => void;
	openExport: (lang?: string) => void;
};

let {
	project,
	review,
	ui,
	text,
	write,
	undo,
	redo,
	goToCard,
	go,
	exporter,
	exportBusy,
	idle,
}: {
	project: Project;
	review: Review;
	ui: TranslateUi;
	text: (path: string) => string;
	write: (path: string, text: string, key?: string) => void;
	undo: () => string[] | undefined;
	redo: () => string[] | undefined;
	goToCard: (set: string, index: number | null) => void;
	go: (to: Go) => void;
	exporter: Exports;
	/** Something else runs (an export, a check): export buttons wait. */
	exportBusy: boolean;
	/** Whether the editor is free for a render now. */
	idle: () => boolean;
} = $props();

// ------------------------------------------------------------ languages

const langs = $derived.by(() => {
	const m = project.files.get(MANIFEST);
	const l = m ? languagesOf(readManifest(textOf(m)).doc) : null;
	return l && validCode(l.source)
		? {
				source: l.source,
				targets: l.targets.filter((t) => validCode(t) && t !== l.source),
			}
		: null;
});
const lang = $derived(
	langs?.targets.includes(project.lang)
		? project.lang
		: (langs?.targets[0] ?? ""),
);
// The place shows the language too (#/translate/…?lang=en).
$effect(() => {
	if (project.lang !== lang) project.lang = lang;
});
const path = $derived(lang ? stringsPath(lang) : "");
const strings = $derived(
	lang ? readStrings(lang, project.files.get(path)) : null,
);
const locked = $derived(strings?.error ?? "");

$effect(() => {
	const check = project.check;
	if (check && lang) void ui.load(lang, check);
});
// Until the core has the texts of a language just picked, the ones there are
// with its strings: the same texts, so the table and the preview stay put.
const result = $derived.by(() => {
	const r = ui.result;
	if (!r || (r.lang ?? "") === lang) return r;
	const doc = strings?.doc ?? null;
	return {
		...r,
		lang,
		entries: r.entries.map((e) => ({ ...e, text: stringIn(doc, e) })),
		diagnostics: [],
	};
});

/** For the preview: every text, in whatever language it was read. */
const entries = $derived(result?.entries ?? []);

/** Strings written here and not yet read back from the core, by `entryKey`. */
let edits = $state.raw(new Map<string, string | null>());
$effect(() => {
	void ui.result;
	edits = new Map();
});

$effect(() => ui.drafts.sync());

// ------------------------------------------------------------ rows

const params = $derived(new Map(project.sets.map((s) => [s.name, s.params])));
const fileDiags = $derived(
	(result?.diagnostics ?? []).filter((d) => d.file === path),
);
const rows = $derived(
	makeRows(
		result?.entries ?? [],
		{
			params,
			diagnostics: fileDiags,
			fit: (set, card) => ui.cardFit(lang, set, card),
			draft: (e) => ui.drafts.is(lang, e, e.text),
		},
		edits,
	),
);
const filter = $derived({
	set: ui.set,
	status: ui.status,
	query: ui.query,
	designs: ui.designs,
	free: ui.free,
	same: ui.same,
});
// The order is taken when a header is clicked and kept while strings are
// written: a row never jumps away from under its editor. It is taken again
// for another language or other texts.
const rowKeys = $derived(rows.map((r) => r.key).join("\u0001"));
const by = $derived(ui.sort ?? (ui.status === "repeated" ? "group" : null));
const order = $derived.by(() => {
	void rowKeys;
	void lang;
	const sort = by;
	return sort ? untrack(() => sortOrder(rows, sort)) : null;
});
const shown = $derived.by(() => {
	if (ui.status === "unused") return [];
	const list = filterRows(rows, filter);
	if (order)
		list.sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
	return list;
});
const tallies = $derived(statusCounts(rows, filter));
const unused = $derived(fileDiags.filter((d) => d.code === 1123));
const progress = $derived(new Map(lang ? [[lang, progressOf(rows)]] : []));
const setNames = $derived([...new Set(rows.map((r) => r.entry.set))]);
const sel = $derived(rows.find((r) => r.key === ui.selected) ?? null);

// ------------------------------------------------------------ identical texts

const allTexts = $derived(rows.map((r) => r.entry));
const twins = $derived(
	sel && sel.count > 1
		? identicalPlan(allTexts, sel.entry, sel.entry.text)
		: null,
);
const fill = $derived(fillIdentical(allTexts));
/** The row whose "overwrite different strings" question is open, by key and string. */
let asking = $state("");
const askKey = $derived(
	sel ? `${lang}\u0000${sel.key}\u0000${sel.entry.text}` : "",
);

/**
 * The selected string into the identical texts without one, and with
 * `overwrite` into those with another one: one undo step.
 */
function applyIdentical(overwrite: boolean) {
	const text = sel?.entry.text;
	if (!twins || text === null || text === undefined) return;
	const list = overwrite
		? [...twins.missing, ...twins.differing]
		: twins.missing;
	asking = "";
	copyMarks(list.map((entry) => ({ entry, text })));
	writeMany(
		lang,
		list.map((entry) => ({ entry, text })),
		`the ${lang} string of ${list.length} identical text(s)`,
	);
}
const placeOf = (e: StringEntry) =>
	`${e.kind === "card" ? (e.card ?? "") : e.file.replace(/^designs\/|\.design\.json$/g, "")} ${e.key}`;

function select(key: string) {
	ui.selected = key;
	const r = rows.find((x) => x.key === key);
	if (!r) return;
	const e = r.entry;
	// The card is the place: Design, Data and Review show it too.
	if (e.kind === "card") {
		if (e.set !== project.setName || e.index !== project.cardIndex)
			goToCard(e.set, e.index);
	} else if (e.set !== project.setName) goToCard(e.set, null);
}

/** The card the preview draws: the picked text's, else the current one. */
const target = $derived.by(() => {
	const e = sel?.entry;
	if (e?.kind === "card") return { set: e.set, card: e.index };
	const set =
		e?.set ??
		(project.sets.some((s) => s.name === project.setName)
			? project.setName
			: project.sets[0]?.name);
	if (!set) return null;
	return { set, card: set === project.setName ? project.cardIndex : 0 };
});
// Each on its own: `target` is a new object whenever the rows are, also when
// the preview's own findings change them, and must not draw the card again.
const targetSet = $derived(
	target ? project.sets.find((s) => s.name === target.set) : undefined,
);
const targetIndex = $derived(target?.card ?? 0);
const targetCard = $derived(targetSet?.cards[targetIndex]);

/** The card the preview draws, as TranslatePreview keys its renders. */
const targetKey = $derived(
	target
		? [target.set, target.card, lang, targetCard?.id ?? ""].join("\u0000")
		: "",
);
let fitOf = $state.raw<{ key: string; fit: Fit } | null>(null);
/** What the language does to the card shown; null until it is rendered (never the card before's). */
const fit = $derived(fitOf && fitOf.key === targetKey ? fitOf.fit : null);
function onfit(f: Fit, files: typeof project.files, key: string) {
	fitOf = { key, fit: f };
	if (key === targetKey && target && targetCard)
		ui.keepCard(lang, target.set, targetCard.id, files, f.problems);
}

// ------------------------------------------------------------ writing

let bulk = 0;
/** Writes strings of language `code` (the shown one, or the one copied for a translation tool). */
function writeStrings(
	code: string,
	changes: StringChange[],
	key: string,
	what: string,
): boolean {
	if (!code || !changes.length) return false;
	const file = stringsPath(code);
	try {
		const next = withStrings(code, project.files.get(file), changes);
		if (code === lang) {
			const e = new Map(edits);
			for (const c of changes) e.set(entryKey(c.entry), c.text);
			edits = e;
		}
		write(file, next, key);
		project.say(what);
		return true;
	} catch (err) {
		project.say(`Not written: ${(err as Error).message}`);
		return false;
	}
}

function writeOne(r: Row, value: string | null, identical = false) {
	if (identical && value !== null) {
		const { missing } = identicalPlan(allTexts, r.entry, value);
		if (missing.length) {
			const changes = missing.map((entry) => ({ entry, text: value }));
			if (value === r.entry.text) copyMarks(changes);
			else {
				changes.unshift({ entry: r.entry, text: value });
				ownWords(changes);
			}
			writeMany(
				lang,
				changes,
				`the ${lang} string of ${changes.length} identical text(s)`,
			);
			return;
		}
		if (value === r.entry.text) return;
	}
	ownWords([{ entry: r.entry, text: value }]);
	writeStrings(
		lang,
		[{ entry: r.entry, text: value }],
		// Each write is its own undo step: they are whole actions (an edit
		// written, a string removed), never a run of keystrokes to merge.
		`strings:${lang}:${++bulk}`,
		value === null
			? `Removed the ${lang} string of ${r.entry.card ?? r.entry.file} ${r.entry.key}: the source text is drawn.`
			: `Wrote the ${lang} string of ${r.entry.card ?? r.entry.file} ${r.entry.key}.`,
	);
}

function writeMany(
	code: string,
	changes: { entry: StringEntry; text: string | null }[],
	what: string,
) {
	writeStrings(
		code,
		changes,
		`strings:${code}:bulk:${++bulk}`,
		`Wrote ${what} into ${stringsPath(code)}.`,
	);
}

function removeUnused(pointer: string) {
	try {
		write(
			path,
			withoutPointer(lang, project.files.get(path), pointer),
			`strings:${lang}:unused:${++bulk}`,
		);
		project.say(`Removed the string at ${pointer} from ${path}.`);
	} catch (err) {
		project.say(`Not removed: ${(err as Error).message}`);
	}
}

// ------------------------------------------------------------ for translators

async function exportTable(d: "," | "\t") {
	const list = shown.map((r) => r.entry);
	const ext = d === "," ? "csv" : "tsv";
	const name = `${project.name || "project"}-${lang}.${ext}`;
	const data = new TextEncoder().encode(writeTable(list, lang, d));
	// Always asks: a table a translator filled in may lie there under that name.
	const dest = await saver.open(name, "file");
	if (!dest) return;
	try {
		const where = await dest.save(
			name,
			data,
			d === "," ? "text/csv" : "text/tab-separated-values",
		);
		project.say(
			`Exported ${list.length} text(s) as ${ext.toUpperCase()}. ${where}.`,
		);
	} catch (e) {
		project.say(`Could not export: ${(e as Error).message ?? e}`);
	} finally {
		await dest.close();
	}
}

let transfer = $state<"table" | "paste" | null>(null);
/**
 * The texts last copied for a translation tool and their language, so the
 * numbers pasted back find them and go into that language's strings, also
 * after another language is shown.
 */
let copied = $state.raw<{
	lang: string;
	/** One text per source text: the numbered lines. */
	entries: StringEntry[];
	/** Every missing text copied for, identical ones included. */
	all: StringEntry[];
}>({ lang: "", entries: [], all: [] });
const pasteInto = $derived(
	langs?.targets.includes(copied.lang) ? copied.lang : "",
);
const pasteLocked = $derived(
	pasteInto
		? readStrings(pasteInto, project.files.get(stringsPath(pasteInto))).error
		: "",
);
const missing = $derived(
	shown.filter((r) => r.status === "missing").map((r) => r.entry),
);

/** The missing texts, identical ones once. */
const distinct = $derived([
	...new Map(missing.map((e) => [e.source, e])).values(),
]);

/** The other texts copied with `e` that still have no string. */
function copiedTwins(e: StringEntry): StringEntry[] {
	const doc = readStrings(
		pasteInto,
		project.files.get(stringsPath(pasteInto)),
	).doc;
	return copied.all.filter(
		(x) =>
			x.source === e.source &&
			entryKey(x) !== entryKey(e) &&
			stringIn(doc, x) === null,
	);
}

function paste(
	changes: { entry: StringEntry; text: string | null }[],
	what: string,
) {
	const more = changes.flatMap((c) =>
		copiedTwins(c.entry).map((entry) => ({ entry, text: c.text })),
	);
	ownWords([...changes, ...more], pasteInto);
	writeMany(
		pasteInto,
		[...changes, ...more],
		more.length ? `${what} and ${more.length} identical text(s)` : what,
	);
}

async function copyMissing() {
	copied = { lang, entries: distinct, all: missing };
	const same = missing.length - distinct.length;
	try {
		await navigator.clipboard.writeText(copyLines(distinct));
		project.say(
			`Copied ${distinct.length} text(s) as numbered lines${same ? ` (${same} identical ones once)` : ""}: translate them, then paste the result back.`,
		);
	} catch {
		project.say("Copying was not allowed; use Export table instead.");
	}
}

// ------------------------------------------------------------ drafts from a service

const service = $derived(readEndpoint(prefs.get("draftsUrl")));
/** Why no draft can be asked for yet; "" when one can. */
const notReady = $derived(
	service.problem || (prefs.get("draftsModel") ? "" : "Set the model."),
);
const draftCount = $derived(rows.filter((r) => r.draft).length);
const shownDrafts = $derived(shown.filter((r) => r.draft));

function setupDrafts() {
	if (settingsFolds.shut("drafts")) settingsFolds.toggle("drafts");
	openSettings("user");
	requestAnimationFrame(() =>
		document
			.querySelector('[data-testid="settings-cat-drafts"]')
			?.scrollIntoView({ block: "start" }),
	);
}

/** A draft written into identical texts is a draft there too, and a person's string is none. */
function copyMarks(changes: { entry: StringEntry; text: string }[]) {
	const drafts = new Set(
		rows
			.filter((r) => r.draft)
			.map((r) => `${r.entry.source}\u0000${r.entry.text}`),
	);
	const isDraft = (c: { entry: StringEntry; text: string }) =>
		drafts.has(`${c.entry.source}\u0000${c.text}`);
	ownWords(changes.filter((c) => !isDraft(c)));
	const same = changes.filter(isDraft);
	if (same.length)
		ui.drafts.mark(
			lang,
			same.map((c) => ({ entry: c.entry, draft: c.text })),
		);
}

/** What a person writes is no draft, also when it is the text drafted (and undone) before. */
function ownWords(
	changes: { entry: StringEntry; text: string | null }[],
	code = lang,
) {
	const same = changes.filter((c) => ui.drafts.is(code, c.entry, c.text));
	if (same.length)
		ui.drafts.mark(
			code,
			same.map((c) => ({ entry: c.entry, draft: null })),
		);
}

/** Drafts that are good as they are: with each, the identical texts that have the same draft. */
function accept(list: Row[]) {
	const good = new Set(
		list.map((r) => `${r.entry.source}\u0000${r.entry.text}`),
	);
	const all = rows.filter(
		(r) => r.draft && good.has(`${r.entry.source}\u0000${r.entry.text}`),
	);
	if (!all.length) return;
	ui.drafts.mark(
		lang,
		all.map((r) => ({ entry: r.entry, draft: null })),
	);
	project.say(`Accepted ${all.length} draft(s) in ${lang}.`);
}

let stopDrafts: (() => void) | null = null;
let gone = false;
onDestroy(() => {
	gone = true;
	stopDrafts?.();
});

/**
 * Asks the service for the missing texts shown (identical ones once) and
 * writes what is good as one undo step, marked as drafts. Only places that
 * still have no string are written, also when the files changed meanwhile.
 */
async function draftMissing() {
	const endpoint = service;
	const model = prefs.get("draftsModel");
	const code = lang;
	const source = langs?.source ?? "";
	const key = apiKey.for(endpoint.url);
	const places = missing;
	const texts = distinct.map((e) => e.source);
	if (notReady || locked || !texts.length || stopDrafts) return;
	if (keyProblem(key)) {
		project.say(keyProblem(key));
		return;
	}
	const epoch = ui.epoch;
	if (!isAllowed(endpoint.url)) {
		const ok = await confirmAction({
			title: `Send texts to ${endpoint.host}?`,
			message: [
				`The source texts (${source}) of missing strings are sent to\n${endpoint.url}\nfor the model '${model}': now ${texts.length} text(s), such as “${texts[0].slice(0, 60)}”.`,
				endpoint.local
					? "That is a program on this computer. Whether it passes them on is up to that program."
					: "That is a server on the network: whoever runs it can read and may keep them.",
				`With them go the two language codes${key ? " and your API key" : ""}. No file, name or picture of the project is sent.`,
				"You are asked once for each address.",
			].join("\n\n"),
			confirm: "Send",
		});
		if (!ok) return;
		allow(endpoint.url);
	}
	if (gone || epoch !== ui.epoch || stopDrafts) return;
	const control = new AbortController();
	const run = new Run(`Drafting ${code} translations`, [], "texts");
	stopDrafts = () => run.cancel();
	run.onCancel(() => control.abort());
	run.log(
		`Sending ${texts.length} text(s) to ${endpoint.host}, a few at a time.`,
	);
	ui.flagged = null;
	try {
		const got = await fetchDrafts({
			endpoint,
			model,
			key,
			source,
			target: code,
			texts,
			signal: control.signal,
			onprogress: (done, total) => run.count(done, total),
		});
		if (gone || epoch !== ui.epoch) {
			run.cancel();
			project.say("Drafting was stopped: nothing was written.");
			return;
		}
		const doc = readStrings(code, project.files.get(stringsPath(code))).doc;
		const sources = new Map(allTexts.map((e) => [entryKey(e), e.source]));
		const changes = places.flatMap((entry) => {
			const text = got.drafts.get(entry.source);
			return text !== undefined &&
				stringIn(doc, entry) === null &&
				sources.get(entryKey(entry)) === entry.source
				? [{ entry, text }]
				: [];
		});
		if (got.flagged.length) ui.flagged = { lang: code, list: got.flagged };
		const n = changes.length;
		let kept = true;
		let wrote = false;
		if (n) {
			// Marked first: a draft is never shown as a finished translation.
			kept = ui.drafts.mark(
				code,
				changes.map((c) => ({ entry: c.entry, draft: c.text })),
			);
			wrote = writeStrings(
				code,
				changes,
				`strings:${code}:drafts:${++bulk}`,
				"",
			);
		}
		if (n && !wrote) {
			run.fail(project.status);
			return;
		}
		const said = [
			n
				? `${n} draft(s) written into ${stringsPath(code)}: accept or edit them.`
				: "No draft was written.",
			got.flagged.length && `${got.flagged.length} text(s) not drafted.`,
			!kept &&
				"The browser's storage is full: after a reload they are no longer marked as drafts.",
		]
			.filter(Boolean)
			.join(" ");
		project.say(got.cancelled ? `Cancelled. ${said}` : said);
		if (got.error) run.fail(n ? `${got.error} ${said}` : got.error);
		else run.finish(said);
	} catch (e) {
		run.fail((e as Error).message);
	} finally {
		stopDrafts = null;
	}
}

// ------------------------------------------------------------ fit

const fitSets = $derived(
	ui.set ? [ui.set] : project.sets.filter((s) => s.ok).map((s) => s.name),
);
const fitDone = $derived(
	fitSets.length > 0 && fitSets.every((s) => ui.fitOf(lang, s)),
);

// ------------------------------------------------------------ review in the language

const langReview = $derived(
	sel?.entry.kind === "card" && lang
		? review.langReview(sel.entry.set, sel.entry.index, lang)
		: null,
);

// ------------------------------------------------------------ keys

function onkey(e: KeyboardEvent) {
	if (e.defaultPrevented || overlay.dialog || overlay.menu) return;
	const t = e.target as HTMLElement | null;
	if (t?.closest('[role="dialog"]')) return;
	const typing = !!t?.closest(
		"input:not([type=checkbox]), textarea, select, [contenteditable]",
	);
	const mod = e.ctrlKey || e.metaKey;
	const k = e.key.toLowerCase();
	if (mod && !e.altKey && !typing && (k === "z" || k === "y")) {
		e.preventDefault();
		const again = k === "y" || e.shiftKey;
		const paths = again ? redo() : undo();
		project.say(
			paths?.length
				? `${again ? "Redid" : "Undid"} a change to ${paths.join(", ")}.`
				: `Nothing to ${again ? "redo" : "undo"}.`,
		);
	}
}

const FILTERS: { id: StatusFilter; label: string }[] = [
	{ id: "all", label: "All texts" },
	{ id: "missing", label: "Missing" },
	{ id: "todo", label: "Missing or = source" },
	{ id: "done", label: "Translated" },
	{ id: "drafts", label: "Drafts" },
	{ id: "problems", label: "Problems" },
	{ id: "repeated", label: "Repeated source" },
	{ id: "unused", label: "Unused strings" },
];
const countOf = (id: StatusFilter) =>
	id === "unused" ? unused.length : tallies[id];
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

// ---------------------------------------------------------------- panels

const panels = sidePanels(
	"translate",
	{ size: 210, min: 150 },
	// A third of the window: two cards side by side are readable.
	{ size: Math.round(Math.max(340, Math.min(600, winW() * 0.34))), min: 240 },
	320,
);
/** The details under the preview: as high as their content until dragged. */
const detailsH = new Panel("translate.details", {
	size: null,
	min: 40,
	room: () => winH() - 240,
});
</script>

<svelte:window onkeydown={onkey} />

<section class="tstage" data-testid="stage-translate" aria-label="Translate">
  {#if !langs || !lang}
    <div class="empty">
      <div class="box">
        <h2>Translate</h2>
        {#if !langs}
          <p>Make the same cards in more languages: the designs and card data stay in one language, the source; each other language has its texts in <code>lang/&lt;code&gt;.strings.json</code>.</p>
          <Languages files={project.files} {text} {write} lang="" progress={new Map()} onpick={(c) => (project.lang = c)} compact />
        {:else}
          <p>The project is written in <code>{langs.source}</code> and has no language to translate into yet.</p>
          <Languages files={project.files} {text} {write} lang="" progress={new Map()} onpick={(c) => (project.lang = c)} />
        {/if}
      </div>
    </div>
  {:else}
    <div class="bar">
      <span class="pair mono" title="Source and shown language">{langs.source} → {lang}</span>
      <input class="search" type="search" placeholder="Filter texts…" bind:value={ui.query} aria-label="Filter texts" data-testid="translate-filter" />
      {#if ui.same}
        <button class="same" onclick={() => (ui.same = '')} title="Only the texts with this source text. Click to show all." data-testid="same-clear"><span>= {ui.same}</span> ✕</button>
      {/if}
      <span class="sum">{shown.length} of {tallies.all} text(s)</span>
      <span class="spacer"></span>
      <span class="grp" aria-label="Table for translators">
        <button onclick={() => exportTable(',')} disabled={!shown.length} title="The texts shown, as CSV for a translator or a spreadsheet" data-testid="export-csv">CSV</button>
        <button onclick={() => exportTable('\t')} disabled={!shown.length} title="The texts shown, as TSV" data-testid="export-tsv">TSV</button>
        <button onclick={() => (transfer = 'table')} disabled={!!locked} title="Read the strings of a CSV or TSV table" data-testid="import-table">Import…</button>
      </span>
      <span class="grp" aria-label="Export in {lang}">
        <span class="lbl">in {lang}:</span>
        <button disabled={exportBusy || !project.currentCard} onclick={() => exporter.exportPng(lang)} title="The current card in {lang} as PNG" data-testid="export-lang-png">PNG</button>
        <button disabled={exportBusy || !project.currentSet} onclick={() => exporter.exportZip(lang)} title="Every card of the set in {lang}, as PNG files in a ZIP" data-testid="export-lang-zip">ZIP</button>
        <button disabled={exportBusy || !project.currentSet} onclick={() => exporter.exportPdf(lang)} title="Every card of the set in {lang} in one PDF" data-testid="export-lang-pdf">PDF</button>
        <button disabled={exportBusy || !project.sets.length} onclick={() => exporter.openExport(lang)} aria-haspopup="dialog" title="More languages at once, every set, and all formats" data-testid="export-lang-more">Export…</button>
      </span>
    </div>
    <div class="body" style:--left={panels.left.css()} style:--right={panels.right.css()}>
      <aside class="left">
        <h3>Languages</h3>
        <Languages files={project.files} {text} {write} {lang} {progress} onpick={(c) => (project.lang = c)} />
        <SetList sets={project.sets} shown={project.sets.filter((s) => setNames.includes(s.name))} project={project.id ?? project.name} selected={ui.set} rowTestid="translate-set" onpick={(name) => (ui.set = name)} all={{ testid: 'translate-set-all' }} />
        <h3>Show</h3>
        <ul class="list">
          {#each FILTERS.filter((f) => f.id !== 'drafts' || draftCount || ui.status === 'drafts') as f (f.id)}
            <li><button class:on={ui.status === f.id} onclick={() => (ui.status = f.id)} data-testid="translate-show-{f.id}"><span class="lbl">{f.label}</span><span class="num">{countOf(f.id)}</span></button></li>
          {/each}
        </ul>
        {#if fill.changes.length}
          <div class="tool">
            <button disabled={!!locked} onclick={() => { copyMarks(fill.changes); writeMany(lang, fill.changes, `${fill.changes.length} string(s) from identical texts`); }} title="Every text without a string gets the one its identical source texts have, in all sets. Nothing is overwritten." data-testid="fill-identical">Fill {fill.changes.length} from identical</button>
            {#if fill.conflicts}<p class="help">{fill.conflicts} source text(s) have different strings: pick one in Repeated source.</p>{/if}
          </div>
        {/if}
        <label class="chk"><input type="checkbox" bind:checked={ui.designs} /> design texts</label>
        <label class="chk" title="Numbers, symbols and texts that are only {'{…}'} need no string; a string for them still works"><input type="checkbox" bind:checked={ui.free} /> texts without letters</label>
        <h3>Translation tool</h3>
        <div class="tool">
          <button onclick={copyMissing} disabled={!missing.length} title="The missing texts shown, as numbered lines on the clipboard" data-testid="copy-missing">Copy {distinct.length} missing</button>
          <button onclick={() => (transfer = 'paste')} disabled={!pasteInto || !copied.entries.length || !!pasteLocked} title={pasteInto ? `Paste the translated lines back into ${pasteInto}` : "Paste the translated lines back"} data-testid="paste-translations">Paste back…</button>
          <p class="help">Give the copied lines to any translation tool or assistant and paste its answer back. Nothing is sent from here.{#if !prefs.get('drafts')}{" "}<button class="link" onclick={setupDrafts} data-testid="drafts-setup">Use a service instead…</button>{/if}</p>
        </div>
        {#if prefs.get('drafts') || draftCount}
          <h3>Drafts</h3>
          <div class="tool" data-testid="drafts">
            {#if prefs.get('drafts')}
              <button onclick={draftMissing} disabled={!missing.length || !!locked || !!notReady || exportBusy} title="Ask the service for the missing texts shown. Nothing is overwritten; one undo step." data-testid="draft-missing">Draft {distinct.length} missing</button>
            {/if}
            {#if draftCount}
              <button onclick={() => accept(shownDrafts)} disabled={!shownDrafts.length} title="The drafts in the table are good as they are" data-testid="accept-drafts">Accept {shownDrafts.length} shown</button>
            {/if}
            {#if prefs.get('drafts')}
              <p class="note">{#if notReady}<span class="warnt">{notReady}</span>{:else}Sends the source texts to <code>{service.host}</code> ({prefs.get('draftsModel')}).{/if} <button class="link" onclick={setupDrafts} data-testid="drafts-settings">Settings</button></p>
            {/if}
          </div>
        {/if}
        <h3>Fit</h3>
        <div class="tool">
          {#if ui.fitRunning}
            <button onclick={() => ui.stopFit()} data-testid="stop-fit">Stop ({ui.fitRunning.done} / {ui.fitRunning.total})</button>
          {:else}
            <button onclick={() => ui.checkFit([lang], fitSets)} disabled={!fitSets.length} title="Evaluate every card {ui.set ? 'of the set' : ''} in {lang} and in {langs.source}: text that no longer fits, is much smaller or is too long" data-testid="check-fit">Check fit{ui.set ? '' : ' of all sets'}</button>
          {/if}
          <button onclick={() => (ui.listOpen = true)} title="One list of every card with a problem or a missing string, in every language" data-testid="open-lang-check">All languages…</button>
          <p class="help">{fitDone ? 'Checked: the problems are in the table.' : 'Not checked for the files as they are.'}</p>
        </div>
      </aside>
      <PanelSplit panel={panels.left} label="Languages and sets width" />

      <div class="center">
        {#if locked}
          <div class="callout bad" role="alert" data-testid="strings-locked">{locked} The strings are shown, not written. <button class="link" onclick={() => go({ stage: 'design', file: path })}>Open in JSON</button></div>
        {/if}
        {#if ui.error}<div class="callout bad" role="alert">{ui.error}</div>{/if}
        {#if ui.flagged && ui.flagged.lang === lang}
          <div class="callout" role="status" data-testid="drafts-flagged">
            {ui.flagged.list.length} text(s) got no draft: what came back was not written. <button class="link" onclick={() => (ui.flagged = null)} data-testid="drafts-flagged-close">Close</button>
            <ul>
              {#each ui.flagged.list as f (f.source)}
                <li><button class="link" onclick={() => { ui.status = 'all'; ui.same = f.source; }} title="Show the text">{f.source}</button>: <span class="bad">{f.why}</span>{#if f.text}{" "}<span class="sub">({f.text})</span>{/if}</li>
              {/each}
            </ul>
          </div>
        {/if}
        {#if ui.status === 'unused'}
          <ul class="unused" data-testid="unused-list">
            {#each unused as d (d.path + d.message)}
              <li>
                <span class="mono">{d.path || path}</span>
                <span class="msg">{d.message}</span>
                {#if d.path.startsWith('/cards/') || d.path.startsWith('/designs/')}
                  <button disabled={!!locked} onclick={() => removeUnused(d.path)} data-testid="remove-unused">Remove</button>
                {/if}
              </li>
            {:else}
              <li class="none">Every string of {path} matches a text.</li>
            {/each}
          </ul>
        {:else if !result}
          <p class="none">{ui.loading ? 'Reading the texts…' : 'No texts yet.'}</p>
        {:else if !shown.length}
          <p class="none">No text fits the filter.</p>
        {:else}
          <StringsTable rows={shown} {lang} source={langs.source} selected={ui.selected} {locked} onaccept={(r) => accept([r])} sort={ui.sort} grouped={by === 'group' || ui.sort?.col === 'source'} onselect={select} onwrite={writeOne} onsort={(col) => (ui.sort = nextSort(ui.sort, col))} />
        {/if}
      </div>

      <PanelSplit panel={panels.right} label="Preview width" after />
      <aside class="right">
        {#if target}
          <TranslatePreview {ui} files={project.files} set={targetSet} card={targetIndex} {lang} source={langs.source} targets={langs.targets} {entries} {idle} {onfit} onpick={(c) => (project.lang = c)} />
        {/if}
        {#if target}<PanelSplit panel={detailsH} axis="y" label="Text details height" after />{/if}
        <div class="details" class:sized={detailsH.px !== null} style:height={detailsH.css()} data-testid="translate-details">
          {#if sel}
            {@const r = sel}
            {@const e = r.entry}
            <h3>{e.kind === 'card' ? e.key : e.key.replace(/\.text$/, '')} · {lang}</h3>
            <dl>
              <dt>where</dt><dd class="mono" title={e.at.file}>{e.kind === 'card' ? `${setLabelByName(e.set, project.sets)} › ${e.card}` : `${e.file}`}</dd>
              <dt>{langs.source}</dt><dd class="srcbox">{e.source}</dd>
              <dt>{lang}</dt>
              <dd>
                <textarea rows="2" value={e.text ?? ''} placeholder={`falls back to ${langs.source}`} disabled={!!locked} aria-label="String in {lang}" data-testid="details-text"
                  onchange={(ev) => writeOne(r, ev.currentTarget.value === '' ? null : ev.currentTarget.value)}></textarea>
                <span class="mini">
                  <button class="link" disabled={!!locked || e.text === e.source} onclick={() => writeOne(r, e.source)} data-testid="details-same">= source</button>
                  <button class="link" disabled={!!locked || e.text === null} onclick={() => writeOne(r, null)} data-testid="details-remove">remove</button>
                  {#if r.draft}<span class="warnt">draft, not accepted</span> <button onclick={() => accept([r])} title="It is good as it is, in the identical texts too (Alt+Enter)" data-testid="details-accept">Accept</button>{/if}
                </span>
              </dd>
              {#if twins}
                <dt>identical</dt>
                <dd data-testid="details-identical">
                  {r.count} places have this source text{#if ui.same !== e.source}{" "}<button class="link" onclick={() => (ui.same = e.source)} data-testid="identical-show">show</button>{/if}<br />
                  <span class="sub">others: {[twins.missing.length && `${twins.missing.length} missing`, twins.equal.length && `${twins.equal.length} the same`, twins.differing.length && `${twins.differing.length} ${e.text === null ? 'translated' : 'different'}`].filter(Boolean).join(', ')}</span>
                  {#if e.text !== null && (twins.missing.length || twins.differing.length)}
                    <span class="mini">
                      {#if twins.missing.length}
                        <button disabled={!!locked} onclick={() => applyIdentical(false)} title="Write this string into the identical texts without one (Ctrl+Enter)" data-testid="apply-missing">Fill {twins.missing.length} missing</button>
                      {/if}
                      {#if twins.differing.length}
                        <button disabled={!!locked} aria-expanded={asking === askKey} onclick={() => (asking = asking === askKey ? '' : askKey)} data-testid="apply-all">Overwrite…</button>
                      {/if}
                    </span>
                    {#if asking === askKey && twins.differing.length}
                      <div class="ask" role="group" aria-label="Overwrite different strings" data-testid="overwrite-ask">
                        These strings are replaced by “{e.text}”:
                        <ul>
                          {#each twins.differing.slice(0, 20) as d}<li><span class="mono">{placeOf(d)}</span>: {d.text}</li>{/each}
                          {#if twins.differing.length > 20}<li>and {twins.differing.length - 20} more</li>{/if}
                        </ul>
                        <span class="mini">
                          <button disabled={!!locked} onclick={() => applyIdentical(true)} data-testid="overwrite-yes">Overwrite {twins.differing.length}{twins.missing.length ? ` and fill ${twins.missing.length}` : ''}</button>
                          <button onclick={() => (asking = '')}>Cancel</button>
                        </span>
                      </div>
                    {/if}
                  {/if}
                </dd>
              {/if}
              <dt>length</dt><dd>{textLength(e.text ?? '')}{r.max !== null ? ` of max_length ${r.max}` : ''} (source {textLength(e.source)})</dd>
              <dt>on the card</dt>
              <dd data-testid="details-fit">
                {#if !fit}
                  …
                {:else if !fit.shrunk.length && !fit.problems.length}
                  <span class="ok">fits as in {langs.source}</span>
                {:else}
                  {#each fit.problems as d}<span class="bad">{d.message}</span><br />{/each}
                  {#each fit.shrunk as s}<span class="warnt">{s.id}: {Math.round(s.from)} → {Math.round(s.to)} px ({pct(s.to, s.from)} %)</span><br />{/each}
                {/if}
              </dd>
              {#if r.problems.length}
                <dt>problems</dt><dd>{#each r.problems as p}<span class="bad">{p}</span><br />{/each}</dd>
              {/if}
              {#if langReview}
                <dt>review</dt>
                <dd class="rev" data-testid="lang-review">
                  <QaBadge status={langReview.status} text />
                  <span class="mini">
                    <button onclick={() => review.markLang(e.set, e.index, lang, 'approved')} title="Approve this card in {lang}" data-testid="lang-approve">Approve</button>
                    <button onclick={() => review.markLang(e.set, e.index, lang, 'needs-changes')} title="Mark this card in {lang} as needing changes">Needs changes</button>
                    {#if langReview.entry?.status}<button class="link" onclick={() => review.markLang(e.set, e.index, lang, null)} title="{statusLabel[langReview.status]}: remove the mark">clear</button>{/if}
                  </span>
                </dd>
              {/if}
            </dl>
          {:else}
            <p class="none">Pick a text to see it on the card.</p>
          {/if}
        </div>
      </aside>
    </div>
    <div class="status" data-testid="translate-status">
      {#if lang}{progress.get(lang)?.done ?? 0} of {progress.get(lang)?.total ?? 0} texts have a string in {lang}{#if draftCount}, {draftCount} of them drafts to accept{/if}{/if}
      <span class="keys"><kbd>Enter</kbd> edit · <kbd>Del</kbd> remove · <kbd>Ctrl Enter</kbd> fill identical · <kbd>Alt ↓</kbd> next missing{#if draftCount}{" "}· <kbd>Alt Enter</kbd> accept draft{/if}</span>
    </div>
  {/if}
</section>

{#if transfer && lang}
  {#if transfer === 'paste'}
    <TransferWindow mode="paste" lang={pasteInto} entries={[]} copied={copied.entries} twins={(e) => copiedTwins(e).length} onapply={paste} onclose={() => (transfer = null)} />
  {:else}
    <TransferWindow mode="table" {lang} entries={rows.map((r) => r.entry)} copied={[]} onapply={(c, what) => { ownWords(c); writeMany(lang, c, what); }} onclose={() => (transfer = null)} />
  {/if}
{/if}

<style>
  .tstage {
    grid-row: 2 / -1;
    grid-column: 1 / -1;
    z-index: 5;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    font-size: 13px;
  }
  .empty {
    flex: 1;
    overflow: auto;
    padding: 24px;
  }
  .empty .box {
    max-width: 560px;
    margin: 6vh auto 0;
    line-height: 1.5;
  }
  .empty h2 {
    margin: 0 0 6px;
    font-size: 16px;
  }
  .empty p {
    margin: 0 0 14px;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 8px;
    border-bottom: 1px solid var(--line);
    flex: none;
    min-width: 0;
  }
  .pair {
    font-size: 12px;
    padding: 1px 6px;
    border: 1px solid var(--line);
    border-radius: 6px;
    white-space: nowrap;
  }
  .search {
    width: 220px;
    height: 24px;
    font-size: 12px;
  }
  .same {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    height: 22px;
    max-width: 180px;
    min-width: 0;
    padding: 0 6px;
    font-size: 12px;
  }
  .same span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .sum {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .spacer {
    flex: 1;
  }
  .grp {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }
  .grp button {
    font-size: 12px;
    height: 24px;
    padding: 0 8px;
  }
  .grp .lbl {
    font-size: 11px;
    color: var(--muted);
    margin: 0 2px 0 6px;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: var(--left) 1px minmax(0, 1fr) 1px var(--right);
  }
  .left {
    min-height: 0;
    overflow: auto;
  }
  h3 {
    margin: 8px 10px 2px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .list button {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 24px;
    padding: 0 14px 0 10px;
    border: 0;
    border-radius: 0;
    background: none;
    font-size: 12px;
    text-align: left;
  }
  .list button:hover {
    background: var(--hover);
  }
  .list button.on {
    background: var(--sel);
  }
  .lbl {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .num {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .mono {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .chk {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    font-size: 12px;
  }
  .tool {
    padding: 2px 10px 6px;
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .tool button {
    font-size: 12px;
    height: 24px;
    padding: 0 8px;
  }
  .tool .link {
    height: auto;
    padding: 0;
  }
  .callout ul {
    margin: 4px 0;
    padding-left: 14px;
    max-height: 120px;
    overflow: auto;
  }
  .help,
  .note {
    margin: 2px 0 0;
    font-size: 11.5px;
    color: var(--muted);
    line-height: 1.4;
  }
  .center {
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .right {
    min-height: 0;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .details {
    flex: none;
    max-height: 52%;
    overflow: auto;
    box-sizing: border-box;
    padding-bottom: 6px;
  }
  .details.sized {
    max-height: none;
  }
  dl {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 4px 6px;
    margin: 4px 10px;
    font-size: 12px;
  }
  dt {
    color: var(--muted);
    padding-top: 2px;
  }
  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .srcbox {
    white-space: pre-wrap;
  }
  dd textarea {
    width: 100%;
    box-sizing: border-box;
    font: inherit;
    resize: vertical;
  }
  .mini {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
  }
  .mini button {
    font-size: 12px;
  }
  .sub {
    color: var(--muted);
    margin-right: 6px;
  }
  .ask {
    margin-top: 4px;
    border-left: 3px solid var(--warn-text);
    padding: 2px 8px;
  }
  .ask ul {
    margin: 4px 0;
    padding-left: 14px;
    max-height: 120px;
    overflow: auto;
  }
  .rev {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .link {
    background: none;
    border: 0;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    font-size: 12px;
    height: auto;
  }
  .link:disabled {
    color: var(--muted);
    text-decoration: none;
  }
  .ok {
    color: var(--ok);
  }
  .bad {
    color: var(--err);
  }
  .warnt {
    color: var(--warn-text);
  }
  .none {
    color: var(--muted);
    font-size: 12px;
    padding: 10px;
    margin: 0;
  }
  .callout {
    border-left: 3px solid var(--err);
    padding: 4px 8px;
    margin: 6px 8px;
    font-size: 12px;
    flex: none;
  }
  .unused {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow: auto;
    font-size: 12px;
  }
  .unused li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 24px;
    padding: 2px 10px;
    border-bottom: 1px solid var(--line);
  }
  .unused .msg {
    flex: 1;
    min-width: 0;
    color: var(--muted);
  }
  .unused button {
    font-size: 12px;
    height: 22px;
  }
  .status {
    height: 22px;
    flex: none;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 8px;
    border-top: 1px solid var(--line);
    background: var(--bg-bar);
    font-size: 11.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .keys {
    margin-left: auto;
  }
  kbd {
    font-family: var(--mono);
    font-size: 10.5px;
    padding: 0 3px;
    border: 1px solid var(--line);
    border-radius: 3px;
  }
</style>
