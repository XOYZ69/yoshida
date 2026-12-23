<script lang="ts">
// The Data stage: the cards of a set as a grid (or one card as a form),
// the sets to switch between, and the current card rendered with its
// review. Every change is written into the set's card file through the
// editor's one write path (undo, autosave, linked folder), at the card's
// position in the file, keeping keys, columns and cards it does not know.
//
// The card under the cursor is the editor's current card (the place), so
// the address bar, Ctrl+K and the other stages follow it.

import { onDestroy, tick, untrack } from "svelte";
import type { Param, SetInfo } from "../engine";
import { cardIdRe } from "../project";
import { needsReview, type QaStatus, statusLabel } from "../qa";
import { Panel, sidePanels, winH } from "../state/layout.svelte";
import type { Project } from "../state/project.svelte";
import type { Review } from "../state/review.svelte";
import Icon from "../ui/Icon.svelte";
import { confirmAction, overlay } from "../ui/overlay.svelte";
import PanelSplit from "../ui/PanelSplit.svelte";
import QaControl from "../ui/QaControl.svelte";
import Select from "../ui/Select.svelte";
import {
	addCards,
	applyEdits,
	type CardsFile,
	cardCount,
	cardText,
	deleteCards,
	duplicateCards,
	extraKeys,
	hasBom,
	moveCards,
	ownId,
	rawValue,
	readCards,
	reorderCards,
	rowId,
	rowOk,
	writeCards,
} from "./cardsfile";
import {
	compareValues,
	decode,
	isColor,
	listCount,
	summary,
	toText,
} from "./cells";
import DataGrid, {
	type CellView,
	type Column,
	type GridEdit,
} from "./DataGrid.svelte";
import DataPreview from "./DataPreview.svelte";
import ImportPanel from "./ImportPanel.svelte";
import { applyImport, planImport } from "./importer";
import ListEditor from "./ListEditor.svelte";
import RecordView from "./RecordView.svelte";
import type { DataUi, QaFilter } from "./state.svelte";
import { nextSort, parseFilter, viewOrder } from "./view";

let {
	project,
	review,
	ui,
	text,
	write,
	undo,
	redo,
	goToCard,
	renamed,
	imageFiles,
	upload,
	image,
	stale,
	createCards,
	createPath,
	snapshot,
}: {
	project: Project;
	review: Review;
	ui: DataUi;
	/** The current text of a project file. */
	text: (path: string) => string;
	/** Writes a file as one undo step (a key joins quick changes of one field). */
	write: (path: string, text: string, key?: string) => void;
	/** Undo and redo return the files they put back. */
	undo: () => string[] | undefined;
	redo: () => string[] | undefined;
	goToCard: (set: string, index: number | null) => void;
	/** A card got another id (pins follow it). */
	renamed: (set: string, from: string, to: string) => void;
	imageFiles: string[];
	upload: () => Promise<string | null>;
	/** The current card's render and whether it is out of date. */
	image: ImageData | null;
	stale: boolean;
	/** Creates a card file for a design without one. */
	createCards?: () => void;
	createPath?: string;
	/** Keeps the project as it is in a snapshot, before an import deletes cards. */
	snapshot?: (reason: string) => void;
} = $props();

const set = $derived<SetInfo | undefined>(
	project.sets.find((s) => s.name === project.setName),
);
const path = $derived(set?.cards_file ?? null);
const source = $derived(path ? project.files.get(path) : undefined);
const parsed = $derived.by((): { file: CardsFile | null; error: string } => {
	if (!path) return { file: null, error: "" };
	if (!source) return { file: null, error: `${path} is not in the project.` };
	try {
		return {
			file: readCards(path, cardText(path, source), hasBom(source)),
			error: "",
		};
	} catch (e) {
		return {
			file: null,
			error: `${path} cannot be read: ${(e as Error).message}`,
		};
	}
});
const file = $derived(parsed.file);
const params = $derived<Param[]>(set?.params ?? []);
const paramOf = $derived(new Map(params.map((p) => [p.name, p])));
const extras = $derived(
	file ? extraKeys(file, new Set(params.map((p) => p.name))) : [],
);
const count = $derived(file ? cardCount(file) : 0);
const ids = $derived(
	file ? Array.from({ length: count }, (_, i) => rowId(file, i)) : [],
);
/** Card id to its index in the check's cards (the place's card index). */
const coreIndex = $derived.by(() => {
	const m = new Map<string, number>();
	set?.cards.forEach((c, i) => {
		if (!m.has(c.id)) m.set(c.id, i);
	});
	return m;
});
/**
 * Each card's index in the check's cards, by its position in the file (-1
 * when the check does not have it). The core skips only the entries it
 * cannot read, so the n-th readable card is its n-th card, also when ids
 * repeat; a check from before the last edit falls back to the id.
 */
const coreOf = $derived.by(() => {
	const out = new Array<number>(count).fill(-1);
	const f = file;
	if (!f || !set) return out;
	let k = 0;
	for (let r = 0; r < count; r++) {
		if (!rowOk(f, r)) continue;
		out[r] = set.cards[k]?.id === ids[r] ? k : (coreIndex.get(ids[r]) ?? -1);
		k++;
	}
	return out;
});
const sv = $derived(ui.of(`${project.id ?? project.name}|${set?.name ?? ""}`));

let grid: DataGrid | undefined = $state();
let cursorRow = $state(-1);
let selected = $state<number[]>([]);
let message = $state("");
let drawer: HTMLDivElement | undefined = $state();

function say(t: string) {
	message = t;
	project.say(t);
}

// ------------------------------------------------------------ cells

function cellView(row: number, key: string): CellView {
	const f = file;
	if (!f) return { text: "", own: false };
	if (key === "id") return { text: rowId(f, row), own: ownId(f, row) !== null };
	const raw = rawValue(f, row, key);
	const p = paramOf.get(key);
	if (!p)
		return {
			text: toText(raw).replace(/\r?\n/g, " ↵ "),
			own: raw !== undefined,
		};
	const own = raw !== undefined;
	const d = decode(p, raw);
	const v = own ? d.value : p.default;
	return {
		text: own && d.bad ? toText(raw) : summary(p, v),
		own,
		bad: own ? d.bad : undefined,
		swatch: p.type === "color" && isColor(v) ? v : undefined,
		count:
			p.type === "list"
				? listCount(p, own && d.bad ? undefined : v)
				: undefined,
	};
}

/** The value a param has on a card, as the core reads it (CSV text decoded), or undefined. */
function cardValue(row: number, key: string): unknown {
	if (!file) return undefined;
	const raw = rawValue(file, row, key);
	const p = paramOf.get(key);
	if (!p || raw === undefined) return raw;
	const d = decode(p, raw);
	return d.bad && p.type === "list" ? undefined : d.value;
}

function qaOf(row: number): QaStatus | null {
	const ci = coreOf[row] ?? -1;
	return ci < 0 ? null : (review.statuses[ci] ?? null);
}

const qaRank: Record<QaStatus, number> = {
	"needs-changes": 0,
	stale: 1,
	unreviewed: 2,
	approved: 3,
};

// ------------------------------------------------------------ columns, filter and sort

const defaultWidth = (p: Param) =>
	p.type === "bool"
		? 64
		: p.type === "number" || p.type === "integer"
			? 76
			: p.type === "color"
				? 112
				: p.type === "enum"
					? 120
					: p.type === "list"
						? 220
						: p.type === "image"
							? 170
							: 170;

const columns = $derived.by((): Column[] => {
	const w = sv.widths;
	return [
		{ key: "#", label: "#", kind: "row", width: count >= 1000 ? 48 : 40 },
		{
			key: "id",
			label: "id",
			kind: "id",
			width: w.id ?? 96,
			note: "The card id: unique in the set, used for file names",
		},
		{
			key: "qa",
			label: "QA",
			kind: "qa",
			width: w.qa ?? 38,
			note: "Review status (sorts by what needs work first)",
		},
		...params.map(
			(p): Column => ({
				key: p.name,
				label: p.name,
				kind: "param",
				field: p,
				width: w[p.name] ?? defaultWidth(p),
				note: `${p.name}${p.label ? ` (${p.label})` : ""}: ${p.type}${p.default !== undefined ? `, default ${summary(p, p.default) || '""'}` : ""}${p.note ? `. ${p.note}` : ""}`,
			}),
		),
		...extras.map(
			(k): Column => ({
				key: k,
				label: k,
				kind: "extra",
				width: w[k] ?? 110,
				note: k.startsWith("_")
					? `${k}: the card's own canvas value; kept as it is`
					: `${k} is not a param of the design; it is kept in the file as it is`,
			}),
		),
	];
});

const filterKeys = $derived([
	"id",
	"qa",
	...params.map((p) => p.name),
	...extras,
]);

// What a cell shows depends on the file and on the design's params.
const hay = $derived.by(() => {
	void file;
	void paramOf;
	void filterKeys;
	return new Map<number, string>();
});

function qaKeep(f: QaFilter): ((row: number) => boolean) | undefined {
	if (f === "all") return undefined;
	return (row) => {
		const s = qaOf(row) ?? "unreviewed";
		return f === "review" ? needsReview(s) : s === f;
	};
}

const order = $derived.by(() => {
	if (!file) return [];
	const keys = filterKeys;
	return viewOrder(
		{
			count,
			text: (i, k) =>
				k === "qa" ? statusLabel[qaOf(i) ?? "unreviewed"] : cellView(i, k).text,
			hay: (i) => {
				let h = hay.get(i);
				if (h === undefined) {
					h = keys
						.filter((k) => k !== "qa")
						.map((k) => cellView(i, k).text)
						.join("\u0001")
						.toLowerCase();
					hay.set(i, h);
				}
				return h;
			},
			value: (i, k) => {
				if (k === "id") return ids[i];
				if (k === "qa") return qaRank[qaOf(i) ?? "unreviewed"];
				const p = paramOf.get(k);
				if (!p) return toText(rawValue(file!, i, k));
				return cardValue(i, k) ?? p.default;
			},
			compare: (k, a, b) => {
				if (k === "qa") return (a as number) - (b as number);
				return compareValues(paramOf.get(k) ?? { type: "text" }, a, b);
			},
			keep: qaKeep(sv.qa),
		},
		parseFilter(sv.filter, keys),
		sv.sort,
	);
});

const viewed = $derived(!!sv.sort || !!sv.filter.trim() || sv.qa !== "all");
const position = $derived(order.indexOf(cursorRow));

// ------------------------------------------------------------ the place

let lead: ReturnType<typeof setTimeout> | undefined;

/** The cursor's card becomes the editor's current card. */
function leadPlace() {
	clearTimeout(lead);
	lead = undefined;
	if (!set || cursorRow < 0) return;
	const ci = coreOf[cursorRow] ?? -1;
	if (ci >= 0 && ci !== project.cardIndex) goToCard(set.name, ci);
}

function followPlace(id: string | undefined) {
	// The place's own card, also when another card has the same id.
	const at = coreOf.indexOf(project.cardIndex);
	const r = id ? (at >= 0 && ids[at] === id ? at : ids.indexOf(id)) : -1;
	const next = r >= 0 ? r : Math.min(Math.max(cursorRow, 0), count - 1);
	if (next !== cursorRow) cursorRow = next;
	grid?.goto(next);
}

let synced: {
	map: Map<string, number>;
	id: string | undefined;
	set: string;
} | null = null;
$effect(() => {
	const map = coreIndex;
	const id = project.currentCard?.id;
	const name = set?.name ?? "";
	void file;
	untrack(() => {
		const prev = synced;
		synced = { map, id, set: name };
		if (!file || !count) return;
		if (!prev || prev.set !== name || cursorRow < 0 || cursorRow >= count)
			return followPlace(id);
		// A new check (after an edit): the cursor's card is the place.
		if (map !== prev.map) return leadPlace();
		if (id !== prev.id) followPlace(id);
	});
});

// A click just before leaving the stage still moves the place.
onDestroy(() => {
	if (lead !== undefined) leadPlace();
});

function onrow(row: number) {
	if (row === cursorRow) return;
	cursorRow = row;
	clearTimeout(lead);
	// Arrow keys held down do not render every card on the way.
	lead = setTimeout(leadPlace, 140);
}

// ------------------------------------------------------------ writing

/** Changes the card file: read it, change it, write it back as one undo step. */
function mutate<T>(fn: (f: CardsFile) => T, key?: string): T | undefined {
	if (!path) return undefined;
	try {
		const bytes = project.files.get(path);
		const before = bytes ? cardText(path, bytes) : text(path);
		const f = readCards(path, before, hasBom(bytes));
		const r = fn(f);
		const out = writeCards(f);
		if (out !== before) write(path, out, key);
		return r;
	} catch (e) {
		say(`Could not change ${path}: ${(e as Error).message}`);
		return undefined;
	}
}

function apply(edits: GridEdit[], what: string, key?: string): boolean {
	if (!set || !edits.length) return false;
	const renames: [string, string][] = [];
	const taken = new Set(ids);
	for (const e of edits) {
		if (e.key !== "id") continue;
		const id = String(e.value ?? "");
		const from = ids[e.row];
		if (id === from) continue;
		if (!cardIdRe.test(id)) {
			say(`'${id}' cannot be a card id: use letters, digits, ., _ and - only.`);
			return false;
		}
		taken.delete(from);
		if (taken.has(id)) {
			say(`There is already a card '${id}'.`);
			return false;
		}
		taken.add(id);
		renames.push([from, id]);
	}
	const done = mutate((f) => {
		applyEdits(f, edits);
		return true;
	}, key);
	if (!done) return false;
	for (const [from, to] of renames) renamed(set.name, from, to);
	say(`Changed ${what}.`);
	return true;
}

function rowsToChange(): number[] {
	const rows =
		ui.view === "grid" && selected.length
			? selected
			: cursorRow >= 0
				? [cursorRow]
				: [];
	return rows.filter((r) => file && rowOk(file, r));
}

async function addCard() {
	const at = cursorRow >= 0 ? cursorRow + 1 : count;
	const made = mutate((f) => addCards(f, at));
	if (!made) return;
	cursorRow = made[0];
	await tick();
	grid?.goto(made[0], true);
	say(
		order.includes(made[0])
			? `Added card ${ids[made[0]]}.`
			: `Added card ${ids[made[0]]}; the filter hides it.`,
	);
}

async function duplicate() {
	const rows = rowsToChange();
	if (!rows.length) return;
	const made = mutate((f) => duplicateCards(f, rows));
	if (!made?.length) return;
	cursorRow = made[0];
	await tick();
	grid?.selectRows(made);
	say(`Duplicated ${rows.length} card${rows.length === 1 ? "" : "s"}.`);
}

async function remove() {
	const rows =
		ui.view === "grid" && selected.length
			? selected
			: cursorRow >= 0
				? [cursorRow]
				: [];
	if (!rows.length) return;
	const names = rows.slice(0, 6).map((r) => ids[r]);
	const ok = await confirmAction({
		title:
			rows.length === 1
				? `Delete card '${names[0]}'?`
				: `Delete ${rows.length} cards?`,
		message: `${rows.length === 1 ? "The card is" : `${names.join(", ")}${rows.length > 6 ? ", …" : ""} are`} removed from ${path}. Undo brings ${rows.length === 1 ? "it" : "them"} back.`,
		confirm: "Delete",
		danger: true,
	});
	if (!ok) {
		grid?.focus();
		return;
	}
	const first = Math.min(...rows);
	if (
		mutate((f) => {
			deleteCards(f, rows);
			return true;
		})
	) {
		cursorRow = Math.max(0, Math.min(first, count - 1));
		await tick();
		grid?.goto(cursorRow, true);
		say(`Deleted ${rows.length} card${rows.length === 1 ? "" : "s"}.`);
	}
}

async function move(rows: number[], by: -1 | 1) {
	if (viewed) {
		say("Clear the sort and the filter to move cards in the file.");
		return;
	}
	const ok = rows.filter((r) => file && rowOk(file, r));
	if (!ok.length) return;
	const moved = mutate((f) => moveCards(f, ok, by));
	if (!moved) return;
	cursorRow = moved[ok.indexOf(cursorRow)] ?? moved[0];
	await tick();
	grid?.selectRows(moved, cursorRow);
}

function applyOrder() {
	if (!sv.sort || sv.filter.trim() || sv.qa !== "all") return;
	const o = order;
	if (
		mutate((f) => {
			reorderCards(f, o);
			return true;
		})
	) {
		sv.sort = null;
		say("The file has the cards in this order now.");
	}
}

// ------------------------------------------------------------ import

let importing = $state(false);
let dropped = $state<File | null>(null);

function openImport(f: File | null = null) {
	dropped = f;
	importPath = path;
	importing = true;
}

// Another set (or project) ends the import: its mapping was for these params.
let importPath: string | null = null;
$effect(() => {
	const at = path;
	untrack(() => {
		if (importing && at !== importPath) closeImport();
	});
});

function closeImport() {
	importing = false;
	dropped = null;
	tick().then(() => grid?.focus());
}

const importable = /\.(csv|tsv|tab|txt|json)$/i;

function ondragover(e: DragEvent) {
	if (!file || importing || !e.dataTransfer?.types.includes("Files")) return;
	e.preventDefault();
	e.stopPropagation();
}

function ondrop(e: DragEvent) {
	if (!file || importing) return;
	const list = e.dataTransfer?.files;
	// Anything else (images, fonts) is added to the project as everywhere else.
	if (list?.length !== 1 || !importable.test(list[0].name)) return;
	e.preventDefault();
	openImport(list[0]);
}

function runImport(
	src: Parameters<typeof planImport>[0],
	map: Parameters<typeof planImport>[1],
	opts: Parameters<typeof planImport>[4],
): boolean {
	const counts = mutate((f) => {
		// Planned again against the file as it is now, so positions are right.
		const plan = planImport(src, map, params, f, opts);
		if (plan.blocked) throw new Error(plan.blocked);
		if (plan.counts.removed)
			snapshot?.(
				`before an import into ${path} that deletes ${plan.counts.removed} card${plan.counts.removed === 1 ? "" : "s"}`,
			);
		applyImport(f, plan, map);
		return plan.counts;
	});
	if (!counts) return false;
	const parts = [
		counts.new && `${counts.new} new`,
		counts.changed && `${counts.changed} changed`,
		counts.removed && `${counts.removed} deleted`,
	].filter(Boolean);
	say(
		`Imported: ${parts.join(", ") || "nothing changed"}. Undo (Ctrl+Z) takes it back.`,
	);
	return true;
}

// ------------------------------------------------------------ record view

const recordCard = $derived.by(() => {
	if (!file || cursorRow < 0 || cursorRow >= count) return undefined;
	const values: Record<string, unknown> = {};
	for (const p of params) {
		const v = cardValue(cursorRow, p.name);
		if (v !== undefined) values[p.name] = v;
	}
	return { id: ids[cursorRow], values };
});

function step(by: -1 | 1) {
	const at = position < 0 ? 0 : position + by;
	const row = order[Math.max(0, Math.min(order.length - 1, at))];
	if (row === undefined) return;
	cursorRow = row;
	clearTimeout(lead);
	leadPlace();
}

function renameRecord(id: string): string {
	if (cursorRow < 0 || !id || id === ids[cursorRow]) return "";
	if (!cardIdRe.test(id)) return "Use letters, digits, ., _ and - only.";
	if (ids.includes(id)) return `There is already a card '${id}'.`;
	apply([{ row: cursorRow, key: "id", value: id }], "the card id");
	return "";
}

// ------------------------------------------------------------ the list under the grid

const listParams = $derived(
	params.filter(
		(p) => p.type === "list" && p.item && Object.keys(p.item).length,
	),
);
const listParam = $derived(
	sv.list ? listParams.find((p) => p.name === sv.list) : undefined,
);

async function openList(row: number, key: string) {
	if (row !== cursorRow) onrow(row);
	sv.list = key;
	await tick();
	drawer
		?.querySelector<HTMLElement>("input, button.select, [role=combobox]")
		?.focus();
}

function closeList() {
	sv.list = null;
	grid?.focus();
}

// ------------------------------------------------------------ keys

function overlayOpen() {
	return !!(
		overlay.dialog ||
		overlay.menu ||
		document.querySelector(
			'[aria-modal="true"], [role="menu"], .pop [role="listbox"], .picker [role="listbox"], [role="dialog"][aria-label="Color picker"], [data-testid=cell-editor]',
		)
	);
}

function onkey(e: KeyboardEvent) {
	if (e.defaultPrevented || overlayOpen()) return;
	const t = e.target as HTMLElement | null;
	const typing = !!t?.closest("input, textarea, select, [contenteditable]");
	const mod = e.ctrlKey || e.metaKey;
	const k = e.key.toLowerCase();
	if (mod && !e.altKey && !typing && (k === "z" || k === "y")) {
		e.preventDefault();
		const again = k === "y" || e.shiftKey;
		undone(again ? redo() : undo(), again ? "Redid" : "Undid");
		return;
	}
	if (k === "escape" && sv.list && drawer?.contains(t)) {
		e.preventDefault();
		closeList();
		return;
	}
	if (typing || mod || e.altKey || t?.closest("[data-keys=own]")) return;
	if (ui.view !== "record" || !recordCard) return;
	if (k === "j") step(1);
	else if (k === "k") step(-1);
	else if (k === "a") review.mark("approved");
	else if (k === "n") review.mark("needs-changes");
	else if (k === "x") review.mark(null);
	else if (k === "?") review.keysOpen = !review.keysOpen;
	else if (k === "c")
		document
			.querySelector<HTMLInputElement>(
				"[data-testid=stage-data] input.composer",
			)
			?.focus();
	else return;
	e.preventDefault();
}

/**
 * After undo or redo: a change in another set's cards is shown there (the
 * set opens), any other file is named, so nothing changes out of sight.
 */
function undone(paths: string[] | undefined, what: string) {
	if (!paths?.length || (path && paths.includes(path))) return;
	const other = project.sets.find(
		(s) => s.cards_file && paths.includes(s.cards_file),
	);
	if (other) {
		goToCard(other.name, null);
		say(`${what} a change to the cards of ${other.name}.`);
	} else say(`${what} a change to ${paths.join(", ")}.`);
}

function setView(v: "grid" | "record") {
	if (ui.view === v) return;
	ui.view = v;
	ui.save();
	if (v === "grid")
		tick().then(() => {
			if (cursorRow >= 0) grid?.goto(cursorRow, true);
		});
}

const qaOptions = [
	{ value: "all", label: "All cards" },
	{ value: "review", label: "Needs review" },
	{ value: "unreviewed", label: "Unreviewed" },
	{ value: "needs-changes", label: "Needs changes" },
	{ value: "stale", label: "Changed since approval" },
	{ value: "approved", label: "Approved" },
];

const groups = $derived.by(() => {
	const out: { group: string; sets: SetInfo[] }[] = [];
	for (const s of project.sets) {
		const g = out.find((x) => x.group === s.group);
		if (g) g.sets.push(s);
		else out.push({ group: s.group, sets: [s] });
	}
	return out;
});

// ---------------------------------------------------------------- panels

const panels = sidePanels(
	"data",
	{ size: 176, min: 120 },
	{ size: 300, min: 200 },
	360,
);
/** The list editor under the grid, and the review under the preview: as high as their content until dragged. */
const drawerH = new Panel("data.list", {
	size: null,
	min: 120,
	room: () => winH() - 260,
});
const reviewH = new Panel("data.review", {
	size: null,
	min: 60,
	room: () => winH() - 240,
});

const editable = (row: number) => !!file && rowOk(file, row);
const cardCountText = (n: number) => `${n} card${n === 1 ? "" : "s"}`;
</script>

<svelte:window onkeydown={onkey} />

<section class="data" class:nopreview={!ui.preview || importing} data-testid="stage-data" aria-label="Data" style:--rail={panels.left.css()} style:--side={panels.right.css()}>
  <nav class="rail" aria-label="Sets">
    <h3>Sets</h3>
    <ul data-testid="data-sets">
      {#each groups as g (g.group)}
        {#if groups.length > 1}<li class="group">{g.group}</li>{/if}
        {#each g.sets as s (s.name)}
          <li>
            <button class="set" class:on={s.name === set?.name} aria-current={s.name === set?.name ? 'true' : undefined} title={`${s.name}: ${s.cards_file ?? "no card file (the design's defaults)"}`} onclick={() => goToCard(s.name, null)}>
              <span class="nm">{s.name}</span>
              {#if !s.cards_file}<span class="tag">defaults</span>{:else}<span class="n">{s.cards.length}</span>{/if}
            </button>
          </li>
        {/each}
      {/each}
    </ul>
  </nav>
  <PanelSplit panel={panels.left} label="Sets list width" />

  <div class="main" role="presentation" {ondragover} {ondrop}>
    {#if !set}
      <div class="empty">
        <p>{project.setName.startsWith('component:') ? 'A component has no cards of its own. Pick a set on the left to edit its cards.' : 'Pick a set on the left.'}</p>
      </div>
    {:else if !path}
      <div class="empty">
        <p><b>{set.name}</b> has no card data file: it renders once with the design's defaults.</p>
        {#if createCards}
          <button class="primary" onclick={createCards}><Icon name="plus" /> Create card file</button>
          <p class="muted">Creates {createPath ?? 'a card file'} with one card holding the defaults.</p>
        {/if}
      </div>
    {:else if !file}
      <div class="empty"><p class="err">{parsed.error}</p><p class="muted">Nothing here changes it. Fix the file (in Design, Advanced, JSON, or where it was made) and its cards open here.</p></div>
    {:else if importing}
      <ImportPanel {params} {file} {path} {dropped} onapply={runImport} oncancel={closeImport} />
    {:else}
      <div class="tools" role="toolbar" aria-label="Cards">
        <span class="seg" role="group" aria-label="View">
          <button class:on={ui.view === 'grid'} aria-pressed={ui.view === 'grid'} onclick={() => setView('grid')} data-testid="view-grid"><Icon name="table" /> Grid</button>
          <button class:on={ui.view === 'record'} aria-pressed={ui.view === 'record'} onclick={() => setView('record')} data-testid="view-record">Record</button>
        </span>
        <input
          class="filter"
          type="search"
          placeholder="Filter…  name:text"
          aria-label="Filter cards"
          title="Words to find in a card (all of them). column:text looks in one column; column: alone finds empty cells."
          data-testid="data-filter"
          value={sv.filter}
          oninput={(e) => (sv.filter = e.currentTarget.value)}
          onkeydown={(e) => {
            if (e.key === 'Escape' && sv.filter) {
              e.stopPropagation();
              sv.filter = '';
            } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
              e.preventDefault();
              grid?.focus();
            }
          }} />
        <Select compact value={sv.qa} label="Review filter" options={qaOptions} onchange={(v) => (sv.qa = v as QaFilter)} />
        {#if sv.sort}
          <span class="chip" data-testid="sort-chip">
            sorted by {sv.sort.key} {sv.sort.dir === 1 ? '▲' : '▼'}
            <button class="x" onclick={() => (sv.sort = null)} title="Back to the file's order" aria-label="Clear the sort">×</button>
          </span>
          {#if !sv.filter.trim() && sv.qa === 'all'}
            <button class="mini" onclick={applyOrder} title="Write the cards into the file in this order">Apply to file</button>
          {/if}
        {/if}
        <span class="spacer"></span>
        <button class="mini" onclick={() => openImport()} title="Add or update cards from a CSV, TSV or JSON file, or cells pasted from a spreadsheet; a file dropped on the grid opens here too" data-testid="import-cards" aria-label="Import cards"><Icon name="upload" /><span class="t"> Import…</span></button>
        <button class="mini" onclick={addCard} title="Add a card after the current one" data-testid="add-card" aria-label="Add a card"><Icon name="plus" /><span class="t"> Card</span></button>
        <button class="ic" onclick={duplicate} disabled={!rowsToChange().length} title="Duplicate the selected cards" aria-label="Duplicate the selected cards" data-testid="duplicate-cards"><Icon name="copy" /></button>
        <button class="ic" onclick={remove} disabled={cursorRow < 0} title="Delete the selected cards" aria-label="Delete the selected cards" data-testid="delete-cards"><Icon name="trash" /></button>
        <button class="ic" onclick={() => move(rowsToChange(), -1)} disabled={viewed || cursorRow <= 0} title={viewed ? 'Clear the sort and filter to move cards' : 'Move up in the file (Alt+Up)'} aria-label="Move the selected cards up"><Icon name="up" /></button>
        <button class="ic" onclick={() => move(rowsToChange(), 1)} disabled={viewed || cursorRow < 0 || cursorRow >= count - 1} title={viewed ? 'Clear the sort and filter to move cards' : 'Move down in the file (Alt+Down)'} aria-label="Move the selected cards down"><Icon name="down" /></button>
        {#if ui.view === 'grid'}
          <button class="mini" disabled={selected.length < 2} onclick={() => grid?.editMany()} title="Set one value in the current column on every selected card (Ctrl+Enter)" data-testid="set-many">Set value…</button>
        {/if}
        <button class="ic" class:on={ui.preview} aria-pressed={ui.preview} onclick={() => {
          ui.preview = !ui.preview;
          ui.save();
        }} title="Show the card and its review beside the grid" aria-label="Show the preview"><Icon name="image" /></button>
      </div>

      {#if ui.view === 'grid'}
        <DataGrid
          bind:this={grid}
          {order}
          {columns}
          cell={cellView}
          raw={(row, key) => (file ? rawValue(file, row, key) : undefined)}
          qa={qaOf}
          sort={sv.sort}
          {editable}
          canMove={!viewed}
          {imageFiles}
          scroll={sv.scroll}
          initialRow={cursorRow}
          onsort={(key) => (sv.sort = nextSort(sv.sort, key))}
          onedit={(edits, what) => apply(edits, what)}
          onopenlist={openList}
          {onrow}
          onmove={move}
          onselect={(rows) => (selected = rows)}
          onwidth={(key, w) => (sv.widths = { ...sv.widths, [key]: w })}
          onscroll={(top) => (sv.scroll = top)}
          {say} />
        {#if listParam && cursorRow >= 0 && cursorRow < count}
          <PanelSplit panel={drawerH} axis="y" label="List editor height" after />
          <div class="drawer" class:sized={drawerH.px !== null} style:height={drawerH.css()} bind:this={drawer} data-testid="list-drawer">
            <div class="dhead">
              <b class="mono">{ids[cursorRow]}</b>
              <span class="tabs" role="tablist" aria-label="List params">
                {#each listParams as p (p.name)}
                  <button role="tab" aria-selected={p.name === listParam.name} class:on={p.name === listParam.name} onclick={() => (sv.list = p.name)}>{p.name} <span class="muted">{listCount(p, cardValue(cursorRow, p.name) ?? p.default)}</span></button>
                {/each}
              </span>
              <span class="spacer"></span>
              <span class="muted small">Esc back to the grid</span>
              <button class="ic" onclick={closeList} title="Close (Esc)" aria-label="Close the list"><Icon name="close" /></button>
            </div>
            <div class="dbody">
              <ListEditor
                field={listParam}
                value={cardValue(cursorRow, listParam.name)}
                editable={editable(cursorRow)}
                label={listParam.name}
                onchange={(v) => apply([{ row: cursorRow, key: listParam!.name, value: v }], listParam!.name)} />
            </div>
          </div>
        {/if}
      {:else}
        <RecordView
          {params}
          card={recordCard}
          editable={cursorRow >= 0 && editable(cursorRow)}
          {position}
          total={order.length}
          {imageFiles}
          {upload}
          onchange={(name, value) => apply([{ row: cursorRow, key: name, value }], name, `card:${path}:${cursorRow}:${name}`)}
          onrename={renameRecord}
          onstep={step} />
      {/if}
    {/if}
  </div>

  {#if ui.preview && !importing}
    <PanelSplit panel={panels.right} label="Preview width" after />
    <aside class="side" aria-label="Current card">
      <div class="shead">
        <span class="mono">{project.currentCard?.id ?? '–'}</span>
        <span class="muted">{set?.design_name ?? ''}</span>
      </div>
      <DataPreview {image} {stale} label={project.currentCard?.id ?? 'the card'} />
      {#if project.currentCard && set && path}
        <PanelSplit panel={reviewH} axis="y" label="Review height" after />
        <div class="qa" class:sized={reviewH.px !== null} style:height={reviewH.css()}>
          <QaControl
            card={`${project.setName}\u0000${project.cardIndex}\u0000${project.currentCard.id}`}
            status={review.statuses[project.cardIndex] ?? 'unreviewed'}
            entry={review.entry}
            onmark={review.mark}
            oncomment={review.add}
            onedit={review.edit}
            onremove={review.remove}
            pinTarget={review.pinTarget}
            onpin={(id) => {
              review.pinTarget = id;
              if (id) review.active = id;
            }}
            active={review.active}
            onactive={(id) => (review.active = id)}
            onkeys={() => (review.keysOpen = true)}
            onoverview={() => (review.overviewOpen = true)} />
        </div>
      {/if}
    </aside>
  {/if}

  <footer class="foot" data-testid="data-status">
    {#if file}
      <span>{cardCountText(count)}{order.length !== count ? ` · ${order.length} shown` : ''}{ui.view === 'grid' && selected.length > 1 ? ` · ${selected.length} selected` : ''}</span>
      <span class="path mono">{path}</span>
    {/if}
    <span class="msg" role="status">{message}</span>
    <span class="keys">
      {#if importing}Esc cancel · Ctrl+Enter import{:else if ui.view === 'grid'}Enter edit · Ctrl+Enter set on selected · Del default · Ctrl+C/V ranges · Alt+↑↓ move{:else}J/K card · A/N review{/if}
    </span>
  </footer>
</section>

<style>
  .data {
    grid-row: 2 / -1;
    grid-column: 1 / -1;
    z-index: 5;
    min-height: 0;
    display: grid;
    grid-template-columns: var(--rail) 1px minmax(0, 1fr) 1px var(--side);
    grid-template-rows: minmax(0, 1fr) 22px;
    background: var(--bg);
    font-size: 13px;
  }
  .data.nopreview {
    grid-template-columns: var(--rail) 1px minmax(0, 1fr);
  }
  .rail {
    min-height: 0;
    overflow: auto;
    background: var(--bg-bar);
  }
  h3 {
    margin: 0;
    padding: 8px 10px 4px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0 0 8px;
  }
  .group {
    padding: 6px 10px 2px;
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .set {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 24px;
    padding: 0 10px;
    cursor: pointer;
    font-size: 12.5px;
  }
  .set:hover {
    background: var(--hover);
  }
  .set.on {
    background: var(--sel);
    font-weight: 600;
  }
  .nm {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .n {
    color: var(--muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    font-weight: 400;
  }
  .tag {
    font-size: 10px;
    color: var(--muted);
    font-weight: 400;
  }
  .main {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    container-type: inline-size;
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 32px;
    padding: 0 6px;
    border-bottom: 1px solid var(--line);
    background: var(--bg);
    flex: none;
    min-width: 0;
  }
  /* Only the filter gives way when the stage is narrow (the preview open on a laptop). */
  .tools > :global(*) {
    flex: none;
  }
  .tools > .spacer {
    flex: 1;
  }
  @container (max-width: 860px) {
    .tools .t {
      display: none;
    }
  }
  /* Panels dragged wide, or a small window: the buttons take a second row. */
  @container (max-width: 560px) {
    .tools {
      height: auto;
      flex-wrap: wrap;
      padding: 3px 6px;
    }
  }
  .tools button {
    font-size: 12px;
    padding: 2px 8px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }
  .tools .ic {
    padding: 2px 6px;
  }
  .tools .ic.on {
    background: var(--sel);
    border-color: var(--accent);
  }
  .tools :global(.select) {
    height: 24px;
    font-size: 12px;
    padding: 2px 8px;
  }
  .seg {
    display: inline-flex;
  }
  .seg button {
    border-radius: 0;
  }
  .seg button:first-child {
    border-radius: 6px 0 0 6px;
  }
  .seg button:last-child {
    border-radius: 0 6px 6px 0;
    margin-left: -1px;
  }
  .seg button.on {
    background: var(--sel);
    border-color: var(--accent);
    position: relative;
    z-index: 1;
  }
  .tools > .filter {
    flex: 0 1 190px;
    min-width: 70px;
    width: 190px;
    height: 24px;
    font-size: 12px !important;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 0 2px 0 8px;
    height: 22px;
    border-radius: 11px;
    background: var(--sel);
    font-size: 11.5px;
    white-space: nowrap;
  }
  .chip .x {
    all: unset;
    cursor: pointer;
    padding: 0 6px;
    font-size: 14px;
    line-height: 1;
  }
  .spacer {
    flex: 1;
  }
  .drawer {
    flex: none;
    max-height: 45%;
    min-height: 120px;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  .drawer.sized,
  .qa.sized {
    max-height: none;
  }
  .dhead {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 2px 8px;
    height: 28px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .dhead .tabs {
    display: flex;
    gap: 2px;
    min-width: 0;
    overflow: auto;
  }
  .dhead .tabs button {
    all: unset;
    padding: 2px 8px;
    font-size: 12px;
    cursor: pointer;
    border-bottom: 2px solid transparent;
    white-space: nowrap;
  }
  .dhead .tabs button.on {
    border-bottom-color: var(--accent);
    font-weight: 600;
  }
  .dhead .ic {
    padding: 1px 5px;
    font-size: 12px;
  }
  .dbody {
    overflow: auto;
    padding: 6px 10px 8px;
    min-height: 0;
  }
  .side {
    min-height: 0;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .shead {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 10px;
    border-bottom: 1px solid var(--line);
    font-size: 12px;
    flex: none;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
  }
  .qa {
    flex: none;
    max-height: 45%;
    overflow: auto;
    padding: 6px 8px;
    box-sizing: border-box;
  }
  .foot {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 10px;
    border-top: 1px solid var(--line);
    background: var(--bg-bar);
    font-size: 11.5px;
    color: var(--muted);
    white-space: nowrap;
    min-width: 0;
  }
  .foot .msg {
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
    min-width: 0;
  }
  .foot .path {
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 260px;
  }
  .keys {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .empty {
    padding: 24px;
    max-width: 560px;
    font-size: 13px;
  }
  .empty .primary {
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .mono {
    font-family: var(--mono);
  }
  .muted {
    color: var(--muted);
  }
  .small {
    font-size: 11px;
  }
  .err {
    color: var(--err);
  }
  .mini {
    font-size: 12px;
  }
</style>
