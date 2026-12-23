<script lang="ts">
// The Review stage: every card of every set as a thumbnail with its review
// status, filtered by status, set and problems; a large view and keys to
// approve, mark, comment and step through the cards; the before/after of a
// card changed since its approval; and export.
//
// The card picked is the editor's current card (the place), so the large
// view is the main preview's picture and the review controls are the same
// as in Design and Data.

import { untrack } from "svelte";
import DataPreview from "../data/DataPreview.svelte";
import type { CardInfo, Diagnostic } from "../engine";
import type { Files } from "../project";
import { textOf } from "../project";
import type { Go } from "../projectstage/go";
import type { ProjectStageUi } from "../projectstage/state.svelte";
import type { QaMark } from "../qa";
import { needsReview, openComments, QA_FILE } from "../qa";
import { setLabelByName } from "../settings/state.svelte";
import { Panel, sidePanels, winH } from "../state/layout.svelte";
import type { Project } from "../state/project.svelte";
import { pinsOf, type Review } from "../state/review.svelte";
import type { TranslateUi } from "../translate/state.svelte";
import { overlay } from "../ui/overlay.svelte";
import PanelSplit from "../ui/PanelSplit.svelte";
import QaControl from "../ui/QaControl.svelte";
import Select from "../ui/Select.svelte";
import SetList from "../ui/SetList.svelte";
import { cardSlot } from "./approved";
import CardDiff from "./CardDiff.svelte";
import {
	cardProblems,
	counts,
	findItem,
	matches,
	type ProblemFilter,
	problemKey,
	type ReviewItem,
	reviewItems,
	type StatusFilter,
	stepItem,
} from "./items";
import LangCards from "./LangCards.svelte";
import PinLayer from "./PinLayer.svelte";
import type { ReviewStageUi, Size, View } from "./state.svelte";
import ThumbGrid from "./ThumbGrid.svelte";

/** What the stage can ask of the exporter, in a language or (without) in the source. */
type Exports = {
	exportPng: (lang?: string) => void;
	exportZip: (lang?: string) => void;
	exportPdf: (lang?: string) => void;
	openExport: (lang?: string) => void;
	readonly onServer: boolean;
};

let {
	project,
	review,
	ui,
	langs,
	checks,
	image,
	canvas,
	stale,
	exporter,
	exportBusy,
	goToCard,
	go,
	undo,
	redo,
}: {
	project: Project;
	review: Review;
	ui: ReviewStageUi;
	/** The Translate stage's state: the language pictures and the language check, shared with it. */
	langs: TranslateUi;
	/** The Project stage's card checks (problems that depend on card data). */
	checks: ProjectStageUi;
	/** The main preview's picture of the current card. */
	image: ImageData | null;
	/** The size of its card, which pins are placed on. */
	canvas: { w: number; h: number } | null;
	stale: boolean;
	exporter: Exports;
	/** Something else runs (an export, a check): export buttons wait. */
	exportBusy: boolean;
	goToCard: (set: string, index: number | null) => void;
	go: (to: Go) => void;
	undo: () => string[] | undefined;
	redo: () => string[] | undefined;
} = $props();

/** The target language shown and reviewed, "" for the source. */
const languages = $derived(review.languages);
const lang = $derived(languages?.targets.includes(ui.lang) ? ui.lang : "");
$effect.pre(() => {
	ui.thumbs.lang = lang;
});
/** A target language's reviews by set, as `review.sets` has the source's. */
const qaSets = $derived.by(() => {
	if (!lang) return review.sets;
	const of = review.langSets.filter((s) => s.lang === lang);
	return project.sets.map(
		(s) => of.find((x) => x.set === s.name) ?? { key: "", cards: [] },
	);
});
const items = $derived(reviewItems(project.sets, qaSets, review.doc));
const langCodes = $derived(
	languages?.targets.length ? [languages.source, ...languages.targets] : [],
);
/** The large view of a project with languages shows them all, each with its review. */
const compare = $derived(ui.view === "large" && langCodes.length > 0);
/** The reviews compared need only their buttons until one has more to say. */
const reviewHeight = $derived(
	langCodes.some((c) => {
		const of = c === languages?.source ? "" : c;
		const r = of
			? review.langReview(project.setName, project.cardIndex, of)
			: null;
		const e = of ? r?.entry : review.entry;
		const status = of ? r?.status : review.statuses[project.cardIndex];
		return !!e?.comments?.length || status === "stale";
	})
		? 180
		: 76,
);
/** The language code of the pick. */
const code = $derived(lang || languages?.source || "");

/** Card checks that ran on the files as they are now; in a target language with what the language check found. */
const bySet = $derived.by(() => {
	const m = new Map<string, Diagnostic[]>();
	for (const [set, c] of checks.checks)
		if (c.files === project.files) m.set(set, c.diagnostics);
	if (lang)
		for (const s of project.sets) {
			const own = [
				...(langs.fitOf(lang, s.name)?.byCard.values() ?? []),
			].flat();
			if (own.length) m.set(s.name, [...(m.get(s.name) ?? []), ...own]);
		}
	return m;
});
const isChecked = (set: string) =>
	checks.checks.get(set)?.files === project.files;
const thumbProblems = $derived.by(() => {
	const m = new Map<string, { errors: number; warnings: number }>();
	for (const [slot, t] of ui.thumbs.cache) {
		if (!t.errors && !t.warnings) continue;
		const [set, , of = ""] = slot.split("\u0000");
		if (of !== lang) continue;
		m.set(problemKey(set, t.id), {
			errors: t.errors,
			warnings: t.warnings,
		});
	}
	return m;
});
const problems = $derived(
	cardProblems(
		project.sets,
		project.check?.diagnostics ?? [],
		bySet,
		thumbProblems,
	),
);

const filter = $derived(ui.filter);
const shown = $derived(items.filter((it) => matches(it, filter, problems)));
const tallies = $derived(counts(items, filter, problems));
const groups = $derived.by(() => {
	const out: { set: string; count: number }[] = [];
	for (const it of shown) {
		const last = out[out.length - 1];
		if (last?.set === it.set) last.count++;
		else out.push({ set: it.set, count: 1 });
	}
	return out;
});
const setsByName = $derived(new Map(project.sets.map((s) => [s.name, s])));
const cardOf = (it: ReviewItem): CardInfo | undefined => {
	const s = setsByName.get(it.set);
	return s?.ok ? s.cards[it.index] : undefined;
};

const currentSet = $derived(setsByName.get(project.setName));
const at = $derived(findItem(items, project.setName, project.cardIndex));
const current = $derived(at < 0 ? undefined : items[at]);
const shownAt = $derived(findItem(shown, project.setName, project.cardIndex));
/** The review of the current card in a target language, or ("") in the source. */
const entryIn = (of: string) =>
	of
		? review.langReview(project.setName, project.cardIndex, of)?.entry
		: review.entry;
const entry = $derived(entryIn(lang));

let grid: ReturnType<typeof ThumbGrid> | undefined = $state();
let composer: HTMLInputElement | undefined = $state();
/** The comment field of each language compared. */
let composers = $state<Record<string, HTMLInputElement | undefined>>({});
let setFilter = $state("");
let keysOpen = $state(false);

const STATUS_ROWS: { id: StatusFilter; label: string }[] = [
	{ id: "all", label: "All cards" },
	{ id: "review", label: "Still to review" },
	{ id: "unreviewed", label: "Unreviewed" },
	{ id: "stale", label: "Changed since approval" },
	{ id: "needs-changes", label: "Needs changes" },
	{ id: "approved", label: "Approved" },
];
const PROBLEM_ROWS: { id: ProblemFilter; label: string }[] = [
	{ id: "all", label: "Any" },
	{ id: "errors", label: "With errors" },
	{ id: "warnings", label: "With errors or warnings" },
];
const VIEWS: { id: View; label: string; key: string }[] = [
	{ id: "grid", label: "Grid", key: "G" },
	{ id: "large", label: "Large", key: "Enter" },
	{ id: "diff", label: "Diff", key: "D" },
];
const SIZES: { id: Size; label: string }[] = [
	{ id: "s", label: "S" },
	{ id: "m", label: "M" },
	{ id: "l", label: "L" },
	{ id: "xl", label: "XL" },
];

const n = (k: number) => k.toLocaleString("en");
const many = $derived(project.sets.length > 12);
const labelOf = (name: string) => setLabelByName(name, project.sets);
const setRows = $derived(
	project.sets.filter((s) => {
		const q = setFilter.toLowerCase();
		return (
			!q ||
			[s.name, s.title ?? "", s.design_name, labelOf(s.name)].some((t) =>
				t.toLowerCase().includes(q),
			)
		);
	}),
);

function setStatus(s: StatusFilter) {
	ui.status = s;
	ui.save();
	grid?.top();
}
function setProblems(p: ProblemFilter) {
	ui.problems = p;
	ui.save();
	grid?.top();
}
function setSet(name: string) {
	ui.set = name;
	grid?.top();
	// The set's first card the filter keeps becomes the current one.
	if (name && project.setName !== name) {
		const i = items.findIndex(
			(it) =>
				it.set === name && matches(it, { ...filter, set: name }, problems),
		);
		goToCard(name, i < 0 ? null : items[i].index);
	}
}
function setLang(to: string) {
	if (to === code) return;
	ui.lang = to === languages?.source ? "" : to;
	dropPin();
}
function setView(v: View) {
	ui.view = v;
	ui.save();
}

function pick(it: ReviewItem) {
	goToCard(it.set, it.index);
}

// ---------------------------------------------------------------- comments and pins

/**
 * The comment highlighted and the one waiting for its pin, of the card in a
 * target language. The source's are the review's own, which Design shares;
 * these are of one card in one language (`of`) and nothing to any other.
 */
let picked = $state<{ of: string; active: string | null; pin: string | null }>({
	of: "",
	active: null,
	pin: null,
});
const cardIn = (of: string) => `${current ? slotKey(current) : ""}\u0000${of}`;
const activeIn = (of: string) =>
	!of ? review.active : picked.of === cardIn(of) ? picked.active : null;
const pinIn = (of: string) =>
	!of ? review.pinTarget : picked.of === cardIn(of) ? picked.pin : null;
function setActive(of: string, id: string | null) {
	if (!of) review.active = id;
	else picked = { of: cardIn(of), active: id, pin: pinIn(of) };
}
function dropPin() {
	review.pinTarget = null;
	picked.pin = null;
}
/** Waits for a click on the card for the pin of comment `id`; null stops waiting. */
function startPin(of: string, id: string | null) {
	if (!id) return dropPin();
	setLang(of || (languages?.source ?? ""));
	// The before and after has no picture to pin to.
	if (ui.view === "diff") setView("large");
	if (of) picked = { of: cardIn(of), active: id, pin: id };
	else {
		review.active = id;
		review.pinTarget = id;
	}
	project.say("Click the card to place the pin (Esc cancels).");
}
function placePin(of: string, x: number, y: number) {
	const id = pinIn(of);
	if (!of) review.placePin(x, y);
	else if (id && current) {
		review.editLang(current.set, current.index, of, id, {
			x: Math.round(x),
			y: Math.round(y),
		});
		dropPin();
	}
}
function addComment(of: string, text: string) {
	if (!of) review.add(text);
	else if (current)
		setActive(of, review.addLang(current.set, current.index, of, text));
}
function editComment(
	of: string,
	id: string,
	patch: Parameters<Review["edit"]>[1],
) {
	if (!of) review.edit(id, patch);
	else if (current) review.editLang(current.set, current.index, of, id, patch);
}
function removeComment(of: string, id: string) {
	if (!of) return review.remove(id);
	if (!current) return;
	review.removeLang(current.set, current.index, of, id);
	if (pinIn(of) === id) dropPin();
	if (activeIn(of) === id) setActive(of, null);
}

/** The next or previous card the filter keeps; with `todo`, the next that still needs review (wrapping). */
function step(by: 1 | -1, todo = false) {
	const keep = todo
		? (it: ReviewItem) =>
				needsReview(it.status) &&
				matches(it, { ...filter, status: "all" }, problems)
		: (it: ReviewItem) => matches(it, filter, problems);
	const i = stepItem(items, at, by, keep, todo);
	if (i < 0) {
		project.say(
			todo
				? "No card left to review here."
				: by > 0
					? "That was the last card."
					: "That was the first card.",
		);
		return;
	}
	pick(items[i]);
}

/** Each item's position in `items`. */
const order = $derived(new Map(items.map((it, i) => [it, i])));

/**
 * A row up or down in the grid. A current card the filters no longer keep
 * (just marked) goes from the card that took its place.
 */
function stepRow(by: 1 | -1) {
	if (!shown.length) return;
	let from = shownAt;
	if (from < 0) {
		if (at < 0) return pick(shown[0]);
		from = shown.findIndex((it) => (order.get(it) ?? 0) > at);
		if (from < 0) from = shown.length - 1;
	}
	const to = grid?.vertical(from, by) ?? -1;
	if (to >= 0) pick(shown[to]);
}

/** The card marked last here, which keeps its keys after the filters hide it. */
let marked = $state("");
const slotKey = (it: ReviewItem) => `${it.set}\u0000${it.index}\u0000${it.id}`;

function mark(m: "approved" | "needs-changes" | null) {
	if (!project.currentCard || !current) return;
	if (ui.view === "grid" && shownAt < 0 && marked !== slotKey(current)) {
		project.say(
			`${current.id} is not among the cards shown: pick a card first, or show all cards.`,
		);
		return;
	}
	const done = lang
		? review.markLang(current.set, current.index, lang, m)
		: review.mark(m);
	if (!done) return;
	marked = slotKey(current);
	if (ui.advance && m) queueMicrotask(() => step(1));
}

/** A modal dialog, a menu or a picker is open. Floating windows (the keys, the overview) are not in the way. */
function overlayOpen() {
	return (
		!!overlay.dialog ||
		!!overlay.menu ||
		!!document.querySelector(
			'[aria-modal="true"], [role="menu"], .pop [role="listbox"], .picker [role="listbox"], [role="dialog"][aria-label="Color picker"]',
		)
	);
}

function onkey(e: KeyboardEvent) {
	if (e.defaultPrevented || overlayOpen()) return;
	const t = e.target as HTMLElement | null;
	// Keys pressed in a floating window are its own.
	if (t?.closest('[role="dialog"]')) return;
	const typing = !!t?.closest(
		"input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]",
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
		return;
	}
	if (typing || mod || e.altKey) return;
	// A held key marks one card, not one per repeat.
	if (e.repeat && (k === "a" || k === "n" || k === "x")) {
		e.preventDefault();
		return;
	}
	if (k === "j" || k === "arrowright") step(1);
	else if (k === "k" || k === "arrowleft") step(-1);
	else if (k === "arrowdown" && ui.view === "grid") stepRow(1);
	else if (k === "arrowup" && ui.view === "grid") stepRow(-1);
	else if (k === "u") step(1, true);
	else if (k === "a") mark("approved");
	else if (k === "n") mark("needs-changes");
	else if (k === "x") mark(null);
	else if (k === "c")
		queueMicrotask(() => (compare ? composers[code] : composer)?.focus());
	else if (k === "p") {
		const id = activeIn(lang) ?? openComments(entry).at(-1)?.id ?? null;
		startPin(lang, pinIn(lang) ? null : id);
	} else if (k === "escape" && pinIn(lang)) dropPin();
	else if (k === "l" && langCodes.length)
		setLang(
			langCodes[
				(langCodes.indexOf(code) + (e.shiftKey ? langCodes.length - 1 : 1)) %
					langCodes.length
			],
		);
	else if (k === "enter" && !t?.closest("button, a"))
		setView(ui.view === "large" ? "grid" : "large");
	else if (k === "d") setView(ui.view === "diff" ? "grid" : "diff");
	else if (k === "g") setView("grid");
	else if (k === "m" && ui.view === "diff") {
		const order = ["side", "swipe", "pixels"] as const;
		ui.diffMode = order[(order.indexOf(ui.diffMode) + 1) % order.length];
		ui.save();
	} else if (k === "escape" && (ui.view !== "grid" || keysOpen)) {
		keysOpen = false;
		setView("grid");
	} else if (k === "?" || (k === "/" && e.shiftKey)) keysOpen = !keysOpen;
	else return;
	e.preventDefault();
}

// ---------------------------------------------------------------- before and after

const fileIds = new WeakMap<Files, number>();
let nextFiles = 1;
const filesId = (f: Files) => {
	let id = fileIds.get(f);
	if (!id) {
		id = nextFiles++;
		fileIds.set(f, id);
	}
	return id;
};

$effect(() => {
	if (ui.view !== "diff" || !currentSet || !project.currentCard) return;
	void ui.loadDiff(
		currentSet,
		project.cardIndex,
		entry,
		filesId(project.files),
		lang,
	);
});

/** Whether qa.json is there but cannot be read (then nothing is pruned). */
function qaUnreadable() {
	const f = project.files.get(QA_FILE);
	if (!f) return false;
	try {
		JSON.parse(textOf(f));
		return false;
	} catch {
		return true;
	}
}

// Pictures of approvals no review uses any more go after a while: once a
// session per project, when its cards are known (the check of its files
// came; a project opened while the stage is shown counts too).
$effect(() => {
	if (!project.check) return;
	void project.id;
	void project.name;
	untrack(() =>
		ui.prune(() => {
			if (qaUnreadable()) return null;
			const used = new Set<string>();
			for (const byId of Object.values(review.doc.cards))
				for (const e of Object.values(byId)) if (e.hash) used.add(e.hash);
			const cards = new Set<string>();
			const add = (set: string, key: string, of?: string) => {
				for (const [id, e] of Object.entries(review.doc.cards[key] ?? {}))
					if (e.status || openComments(e).length)
						cards.add(cardSlot(set, id, of));
			};
			project.sets.forEach((s, i) => {
				add(s.name, review.sets[i]?.key ?? "");
			});
			for (const s of review.langSets) add(s.set, s.key, s.lang);
			return { used, cards };
		}),
	);
});

// ---------------------------------------------------------------- export
/** The export buttons follow the language the stage shows; the heading and their tips name it. */
const inLang = $derived(lang ? ` in ${lang}` : "");

const setTally = $derived(
	currentSet ? items.filter((it) => it.set === currentSet.name) : [],
);
const setApproved = $derived(
	setTally.filter((it) => it.status === "approved").length,
);
const checkable = $derived(
	project.sets
		.filter((s) => s.ok && s.cards.length && (!ui.set || s.name === ui.set))
		.map((s) => s.name),
);
const checkedNow = $derived(checkable.filter(isChecked).length);
/** How many cards of the current card's set share its id (and so its review). */
const twins = $derived(
	current
		? items.filter((it) => it.set === current.set && it.id === current.id)
				.length
		: 0,
);
const why = $derived.by(() => {
	if (!current) return "";
	if (current.status === "stale")
		return `Approved before the card${lang ? ", its translation" : ""} or its design changed. Look at what changed, then approve it again.`;
	if (current.status === "needs-changes" && current.open)
		return `${current.open} open comment${current.open === 1 ? "" : "s"} to address.`;
	return "";
});

// ---------------------------------------------------------------- panels

const panels = sidePanels(
	"review",
	{ size: 210, min: 160 },
	{ size: 320, min: 220 },
	300,
);
/** The marks and comments under the preview: half the panel until dragged. */
const reviewH = new Panel("review.marks", {
	size: null,
	min: 80,
	room: () => winH() - 290,
});
</script>

<svelte:window onkeydown={onkey} />

{#snippet keys()}
  <dl class="keys" data-testid="review-keys">
    <dt>A</dt><dd>approve</dd>
    <dt>N</dt><dd>needs changes</dd>
    <dt>X</dt><dd>clear the mark</dd>
    <dt>C</dt><dd>comment</dd>
    <dt>P</dt><dd>pin the comment</dd>
    <dt>J K ← →</dt><dd>next, previous</dd>
    <dt>↑ ↓</dt><dd>row up, down</dd>
    <dt>U</dt><dd>next still to review</dd>
    {#if langCodes.length}<dt>L</dt><dd>next language</dd>{/if}
    <dt>Enter</dt><dd>large view</dd>
    <dt>D</dt><dd>before and after</dd>
    <dt>M</dt><dd>compare mode</dd>
    <dt>G Esc</dt><dd>grid</dd>
  </dl>
{/snippet}

<!-- The review of the current card in one of the languages compared. -->
{#snippet langQa(c: string)}
  {#if current && project.currentCard}
    {@const at = current}
    {@const of = c === languages?.source ? '' : c}
    {@const r = of ? review.langReview(at.set, at.index, of) : null}
    <QaControl
      compact
      card={`${slotKey(at)}\u0000${of}`}
      status={of ? (r?.status ?? 'unreviewed') : (review.statuses[at.index] ?? 'unreviewed')}
      entry={entryIn(of)}
      onmark={(m: QaMark | null) => { setLang(c); mark(m); }}
      oncomment={(t) => addComment(of, t)}
      onedit={(id, patch) => editComment(of, id, patch)}
      onremove={(id) => removeComment(of, id)}
      pinTarget={pinIn(of)}
      onpin={(id) => startPin(of, id)}
      active={activeIn(of)}
      onactive={(id) => setActive(of, id)}
      bind:composer={composers[c]} />
  {/if}
{/snippet}

<!-- The pinned comments over the card's picture in a target language, or ("") the source. -->
{#snippet pinsOver(of: string, size: { w: number; h: number })}
  <PinLayer pins={pinsOf(entryIn(of), activeIn(of))} canvas={size} pinning={!!pinIn(of)} onpin={(x, y) => placePin(of, x, y)} onselect={(id) => setActive(of, id)} />
{/snippet}
{#snippet langPins(c: string, size: { w: number; h: number })}
  {@render pinsOver(c === languages?.source ? '' : c, size)}
{/snippet}
{#snippet sourcePins()}
  {#if canvas}{@render pinsOver('', canvas)}{/if}
{/snippet}

<section class="rstage" data-testid="stage-review" aria-label="Review">
  <div class="bar">
    <div class="seg" role="tablist" aria-label="Review view">
      {#each VIEWS as v}
        <button role="tab" aria-selected={ui.view === v.id} class:on={ui.view === v.id} onclick={() => setView(v.id)} title="{v.label} ({v.key})" data-testid="review-view-{v.id}">{v.label}</button>
      {/each}
    </div>
    {#if langCodes.length}
      <span class="lang" data-testid="review-lang">
        <Select compact caption="Language" label="Review language" title="The language the cards are shown and reviewed in (L)" value={code} options={langCodes.map((c) => ({ value: c, detail: c === languages?.source ? 'source' : undefined }))} onchange={setLang} />
      </span>
    {/if}
    <span class="sum" data-testid="review-summary">
      {ui.set ? labelOf(ui.set) : 'All sets'} · {n(shown.length)} of {n(items.length)} card{items.length === 1 ? '' : 's'}
      {#if ui.keeping}<span class="muted"> · keeping {ui.keeping} approved picture{ui.keeping === 1 ? '' : 's'}</span>{/if}
    </span>
    <span class="spacer"></span>
    {#if ui.view === 'grid'}
      {@const p = ui.thumbs.progress}
      <!-- Always there, so nothing moves when it comes and goes. -->
      <span class="prog" class:on={!!p} data-testid="review-progress">
        <span class="track" role="progressbar" aria-label="Proxies rendered" aria-valuemin="0" aria-valuemax={p?.total ?? 0} aria-valuenow={p?.done ?? 0}><span style:width="{p ? (100 * p.done) / p.total : 0}%"></span></span>
        <span>{p ? `rendered ${n(p.done)} of ${n(p.total)} proxies` : ''}</span>
      </span>
      <div class="seg" role="group" aria-label="Proxy size">
        {#each SIZES as s}
          <button class:on={ui.size === s.id} aria-pressed={ui.size === s.id} onclick={() => ui.setSize(s.id)} data-testid="review-size-{s.id}" title="Proxy size">{s.label}</button>
        {/each}
      </div>
    {/if}
    <label class="tog" title="After A or N, go to the next card the filters keep"><input type="checkbox" checked={ui.advance} onchange={(e) => { ui.advance = e.currentTarget.checked; ui.save(); }} data-testid="review-advance" /> Next after a mark</label>
  </div>

  <div class="body" class:compare style:--left={panels.left.css()} style:--right={panels.right.css()}>
    <aside class="left" aria-label="Filters and export">
      <h3>Status</h3>
      <ul class="list" role="radiogroup" aria-label="Status">
        {#each STATUS_ROWS as r}
          <li>
            <button role="radio" aria-checked={ui.status === r.id} class:on={ui.status === r.id} onclick={() => setStatus(r.id)} data-testid="review-status-{r.id}">
              <span class="sw {r.id}" aria-hidden="true"></span><span class="lbl">{r.label}</span><span class="num">{n(tallies.status[r.id])}</span>
            </button>
          </li>
        {/each}
      </ul>
      <h3>Problems</h3>
      <ul class="list" role="radiogroup" aria-label="Problems">
        {#each PROBLEM_ROWS as r}
          <li>
            <button role="radio" aria-checked={ui.problems === r.id} class:on={ui.problems === r.id} onclick={() => setProblems(r.id)} data-testid="review-problems-{r.id}">
              <span class="lbl">{r.label}</span><span class="num">{r.id === 'all' ? '' : n(r.id === 'errors' ? tallies.errors : tallies.warnings)}</span>
            </button>
          </li>
        {/each}
      </ul>
      <p class="note">
        {#if checks.running?.kind === 'check'}
          <span data-testid="review-check-progress">Checking {labelOf(checks.running.label)} ({checks.running.done + 1} of {checks.running.total})</span>
          <button class="link" onclick={checks.stop}>Stop</button>
        {:else}
          {checkedNow ? `${checkedNow} of ${checkable.length} sets checked` : 'Problems from the project check and the proxies rendered.'}
          <button class="link" disabled={!!checks.running || !checkable.length} onclick={() => checks.check(checkable)} title="Evaluate every card of {ui.set ? 'this set' : 'every set'} in the background (text that does not fit, missing images)" data-testid="review-check">Check cards</button>
        {/if}
        {#if langCodes.length}<button class="link" onclick={() => (langs.listOpen = true)} title="One list of every card whose text does not fit, is much smaller or is missing in a language, for all languages" data-testid="review-lang-check">Check languages…</button>{/if}
      </p>
      <div class="setbox">
        <SetList sets={project.sets} shown={setRows} project={project.id ?? project.name} selected={ui.set} filtering={!!setFilter} rowTestid="review-set" onpick={setSet} all={{ count: n([...tallies.sets.values()].reduce((a, b) => a + b, 0)), testid: 'review-set-all' }}>
          {#snippet filter()}
            {#if many}
              <input class="sfilter" type="search" placeholder="Filter sets" aria-label="Filter sets" bind:value={setFilter} data-testid="review-set-filter" />
            {/if}
          {/snippet}
          {#snippet meta(s)}
            <span class="n">{n(tallies.sets.get(s.name) ?? 0)}</span>
          {/snippet}
        </SetList>
      </div>
      <div class="export" data-testid="review-export">
        <h3>Export{lang ? ` in ${lang}` : ''}</h3>
        {#if currentSet}
          <p class="note" data-testid="review-export-note">{labelOf(currentSet.name)}: {setApproved} of {setTally.length} approved{lang ? ` in ${lang}` : ''}{setApproved < setTally.length ? '; the export holds every card' : ''}.</p>
        {/if}
        <div class="btns">
          <button onclick={() => exporter.exportPng(lang)} disabled={exportBusy || !currentSet?.ok || !project.currentCard} title="The current card{inLang} as a PNG image">PNG</button>
          <button onclick={() => exporter.exportZip(lang)} disabled={exportBusy || !currentSet?.ok} title="Every card of {currentSet ? labelOf(currentSet.name) : 'this set'}{inLang} as PNG images in one ZIP{exporter.onServer ? ', rendered on the server' : ''}" data-testid="review-export-zip">ZIP</button>
          <button onclick={() => exporter.exportPdf(lang)} disabled={exportBusy || !currentSet?.ok} title="Every card of {currentSet ? labelOf(currentSet.name) : 'this set'}{inLang} in one PDF{exporter.onServer ? ', rendered on the server' : ''}">PDF</button>
          <button class="primary" onclick={() => exporter.openExport(lang)} disabled={exportBusy || !project.sets.length} aria-haspopup="dialog" title="Formats, languages, resolution, sheets, crop marks, or every set at once" data-testid="review-export-more">Export…</button>
        </div>
      </div>
    </aside>
    <PanelSplit panel={panels.left} label="Filters width" />

    <div class="centre">
      {#if ui.view === 'grid'}
        <ThumbGrid bind:this={grid} {labelOf} {ui} items={shown} {groups} heads={!ui.set} current={shownAt} card={cardOf} {problems} empty={items.length ? 'No card matches these filters.' : 'This project has no cards to review.'} onpick={pick} onopen={(it) => { pick(it); setView('large'); }} />
      {:else if compare}
        <div class="chead">
          <span class="mono cid" data-testid="review-current">{project.currentCard?.id ?? '–'}</span>
          <span class="muted cset">{currentSet ? labelOf(currentSet.name) : ''}</span>
          {#if current && twins > 1}<span class="muted cset" data-testid="review-shared">{twins} cards with this id share one review</span>{/if}
          <span class="spacer"></span>
          {#if current?.status === 'stale'}<button class="link" onclick={() => setView('diff')} data-testid="review-show-diff">Show what changed (D)</button>{/if}
          <button class="nav" onclick={() => step(-1)} aria-label="Previous card (K)" title="Previous card the filters keep (K)">‹</button>
          <button class="nav" onclick={() => step(1)} aria-label="Next card (J)" title="Next card the filters keep (J)">›</button>
          <button class="open" onclick={() => go({ stage: 'data', set: project.setName, card: project.cardIndex })} data-testid="review-open-data">Open in Data</button>
          <button class="open" onclick={() => go({ stage: 'design', set: project.setName, card: project.cardIndex })} data-testid="review-open-design">Open in Design</button>
        </div>
        <div class="large" data-testid="review-large">
          <LangCards renders={langs.renders} files={project.files} set={currentSet} card={project.cardIndex} codes={langCodes} source={languages?.source ?? ''} selected={code} idle={ui.idle} onpick={setLang} {reviewHeight} over={langPins}>
            {#snippet review(c)}
              {@render langQa(c)}
            {/snippet}
          </LangCards>
        </div>
      {:else if ui.view === 'large'}
        <div class="large" data-testid="review-large">
          <DataPreview {image} {stale} label={project.currentCard?.id ?? 'the card'} over={sourcePins} />
        </div>
      {:else}
        <CardDiff diff={ui.diff} mode={ui.diffMode} bind:swipe={ui.swipe} onmode={(m) => { ui.diffMode = m; ui.save(); }} onretry={() => currentSet && void ui.loadDiff(currentSet, project.cardIndex, entry, filesId(project.files), lang, true)} />
      {/if}
    </div>

    {#if !compare}
    <PanelSplit panel={panels.right} label="Current card width" after />
    <aside class="right" aria-label="Current card">
      <div class="rhead">
        <span class="mono cid" data-testid="review-current">{project.currentCard?.id ?? '–'}</span>
        <span class="muted cset">{currentSet ? labelOf(currentSet.name) : ''}</span>
        <span class="spacer"></span>
        <button class="nav" onclick={() => step(-1)} aria-label="Previous card (K)" title="Previous card the filters keep (K)">‹</button>
        <button class="nav" onclick={() => step(1)} aria-label="Next card (J)" title="Next card the filters keep (J)">›</button>
      </div>
      {#if ui.view === 'grid'}
        <div class="pv">
          {#if lang}
            <LangCards renders={langs.renders} files={project.files} set={currentSet} card={project.cardIndex} codes={[lang]} source={languages?.source ?? ''} selected={lang} idle={ui.idle} over={langPins} />
          {:else}
            <DataPreview {image} {stale} label={project.currentCard?.id ?? 'the card'} over={sourcePins} />
          {/if}
        </div>
        <PanelSplit panel={reviewH} axis="y" label="Review height" after />
      {/if}
      <div class="rbody" style:flex={ui.view === 'grid' && reviewH.px !== null ? `0 0 ${reviewH.px}px` : undefined}>
        {#if current && project.currentCard}
          {#if why}
            <p class="why" class:stale={current.status === 'stale'} data-testid="review-why">{why}
              {#if current.status === 'stale' && ui.view !== 'diff'}<button class="link" onclick={() => setView('diff')} data-testid="review-show-diff">Show what changed (D)</button>{/if}
            </p>
          {/if}
          {#if twins > 1}
            <p class="why" data-testid="review-shared">{twins} cards of {labelOf(current.set)} have the id {current.id}, so they share one review. Give each its own id in Data.</p>
          {/if}
          {#if current.status === 'approved' && ui.view !== 'diff'}
            <p class="muted small"><button class="link" onclick={() => setView('diff')}>Compare with the approved picture (D)</button></p>
          {/if}
          <QaControl
            card={`${slotKey(current)}\u0000${lang}`}
            status={current.status}
            {entry}
            onmark={(m) => mark(m)}
            oncomment={(t) => addComment(lang, t)}
            onedit={(id, patch) => editComment(lang, id, patch)}
            onremove={(id) => removeComment(lang, id)}
            pinTarget={pinIn(lang)}
            onpin={(id) => startPin(lang, id)}
            active={activeIn(lang)}
            onactive={(id) => setActive(lang, id)}
            onkeys={() => (keysOpen = !keysOpen)}
            onoverview={() => setStatus('all')}
            bind:composer />
          <div class="go">
            <button onclick={() => go({ stage: 'data', set: project.setName, card: project.cardIndex })} data-testid="review-open-data">Open in Data</button>
            <button onclick={() => go({ stage: 'design', set: project.setName, card: project.cardIndex })} data-testid="review-open-design">Open in Design</button>
          </div>
        {:else}
          <p class="muted small">{project.sets.length ? 'Pick a card.' : 'This project has no sets to review.'}</p>
        {/if}
        {#if keysOpen}
          {@render keys()}
        {/if}
      </div>
    </aside>
    {:else if keysOpen}
      <div class="floating">{@render keys()}</div>
    {/if}
  </div>
  <div class="status" data-testid="review-status">
    <span class="msg">{project.status}</span>
    <span class="hint"><kbd>A</kbd> approve <kbd>N</kbd> needs changes <kbd>C</kbd> comment <kbd>J</kbd><kbd>K</kbd> next <kbd>U</kbd> to review {#if langCodes.length}<kbd>L</kbd> language {/if}<kbd>D</kbd> diff <kbd>?</kbd></span>
  </div>
</section>

<style>
  .rstage {
    grid-row: 2 / -1;
    grid-column: 1 / -1;
    z-index: 5;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    font-size: 13px;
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
  .seg {
    display: inline-flex;
    flex: none;
  }
  .seg button {
    font-size: 12px;
    padding: 2px 10px;
    height: 24px;
    border-radius: 0;
  }
  .seg button:first-child {
    border-radius: 6px 0 0 6px;
  }
  .seg button:last-child {
    border-radius: 0 6px 6px 0;
  }
  .seg button + button {
    margin-left: -1px;
  }
  .seg button.on {
    background: var(--sel);
    border-color: var(--accent);
    position: relative;
    z-index: 1;
  }
  .sum {
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    font-variant-numeric: tabular-nums;
  }
  .spacer {
    flex: 1;
  }
  .prog {
    visibility: hidden;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    flex: none;
    min-width: 250px;
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .prog.on {
    visibility: visible;
  }
  .track {
    width: 80px;
    height: 4px;
    border-radius: 2px;
    background: var(--line);
    overflow: hidden;
  }
  .track span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  @media (max-width: 1000px) {
    .prog {
      min-width: 165px;
    }
    .track {
      display: none;
    }
  }
  .tog {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    white-space: nowrap;
    flex: none;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: var(--left) 1px minmax(0, 1fr) 1px var(--right);
  }
  .body.compare {
    position: relative;
    grid-template-columns: var(--left) 1px minmax(0, 1fr);
  }
  .floating {
    position: absolute;
    right: 8px;
    bottom: 8px;
    padding: 4px 10px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: var(--shadow-pop);
    z-index: 2;
  }
  .chead {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 6px 0 10px;
    border-bottom: 1px solid var(--line);
    flex: none;
    min-width: 0;
  }
  .chead .open {
    height: 22px;
    padding: 0 6px;
    font-size: 12px;
    white-space: nowrap;
  }
  .lang {
    display: inline-flex;
    flex: none;
  }
  .left {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }
  h3 {
    margin: 8px 10px 2px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    flex: none;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    flex: none;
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
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .num {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .sw {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    flex: none;
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  .sw.unreviewed {
    background: var(--muted);
    box-shadow: none;
  }
  .sw.approved {
    background: var(--ok);
    box-shadow: none;
  }
  .sw.stale {
    background: var(--warn);
    box-shadow: none;
  }
  .sw.needs-changes {
    background: var(--err);
    box-shadow: none;
  }
  .setbox {
    flex: 1 1 auto;
    min-height: 60px;
    overflow: auto;
  }
  .sfilter {
    margin: 2px 10px 4px;
    height: 22px;
    font-size: 12px !important;
    flex: none;
  }
  .note {
    margin: 2px 10px 4px;
    font-size: 11.5px;
    color: var(--muted);
    line-height: 1.4;
  }
  .export {
    flex: none;
    border-top: 1px solid var(--line);
    padding-bottom: 8px;
  }
  .btns {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 0 10px;
  }
  .btns button {
    font-size: 12px;
    height: 24px;
    padding: 2px 8px;
  }
  .primary {
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
    font-weight: 600;
  }
  .centre {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .large {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .right {
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }
  .rhead {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 6px 0 10px;
    border-bottom: 1px solid var(--line);
    flex: none;
    min-width: 0;
  }
  .cid {
    flex: none;
    max-width: 60%;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cset {
    min-width: 0;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .nav {
    width: 24px;
    height: 22px;
    padding: 0;
    font-size: 14px;
    line-height: 1;
  }
  .pv {
    flex: 1 1 50%;
    min-height: 140px;
    display: flex;
  }
  .rbody {
    box-sizing: border-box;
    flex: 1 1 50%;
    min-height: 0;
    overflow: auto;
    padding: 4px 10px 10px;
  }
  .why {
    margin: 6px 0 0;
    padding: 4px 8px;
    font-size: 12px;
    line-height: 1.4;
    border-left: 3px solid var(--line-strong);
  }
  .why.stale {
    border-left-color: var(--warn);
  }
  .small {
    font-size: 12px;
    margin: 6px 0 0;
  }
  .go {
    display: flex;
    gap: 4px;
    margin-top: 8px;
  }
  .go button {
    font-size: 12px;
    height: 24px;
    padding: 2px 8px;
  }
  .keys {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 10px;
    margin: 10px 0 0;
    font-size: 12px;
  }
  .keys dt {
    font-family: var(--mono);
    color: var(--muted);
  }
  .keys dd {
    margin: 0;
  }
  .link {
    border: 0;
    background: none;
    padding: 0;
    height: auto;
    color: var(--accent);
    font-size: inherit;
    cursor: pointer;
  }
  .link:disabled {
    color: var(--muted);
    cursor: default;
  }
  .muted {
    color: var(--muted);
  }
  .mono {
    font-family: var(--mono);
  }
  .status {
    flex: none;
    display: flex;
    gap: 12px;
    height: 22px;
    line-height: 22px;
    padding: 0 10px;
    border-top: 1px solid var(--line);
    background: var(--bg-bar);
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
  }
  .status .msg {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status .hint {
    flex: none;
  }
  kbd {
    font-family: var(--mono);
    font-size: 10.5px;
    padding: 0 3px;
    border: 1px solid var(--line);
    border-radius: 3px;
    margin-left: 4px;
  }
  @media (max-width: 1100px) {
    .status .hint {
      display: none;
    }
  }
</style>
