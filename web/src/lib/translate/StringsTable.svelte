<script lang="ts">
// The texts of the project beside their strings in the shown language: one
// row per text, only the rows in view drawn (2,000 cards scroll like 20).
// Keys: Up/Down (Page, Home, End) move, Enter or F2 or typing edits, Enter
// in the editor writes and goes to the next row, Tab too, Esc cancels,
// Delete removes the string (the source is drawn again), Alt+Down / Alt+Up
// go to the next / previous text without a string, Ctrl+Enter writes into
// the identical texts without a string too, Alt+Enter accepts a draft of a
// translation service and goes to the next one. A header sorts by its column
// (ascending, descending, off); ×N says the source text is there N times.
import { tick } from "svelte";
import type { Row, Sort, SortColumn } from "./rows";
import { fieldOf, nextMissing, whereOf } from "./rows";
import { textLength } from "./strings";

const ROW = 24;
const HEAD = 26;

let {
	rows,
	lang,
	source,
	selected,
	locked,
	sort,
	grouped,
	onselect,
	onwrite,
	onaccept,
	onsort,
}: {
	rows: Row[];
	lang: string;
	source: string;
	selected: string | null;
	/** Why strings cannot be written (an unreadable strings file); "" when they can. */
	locked: string;
	sort: Sort | null;
	/** Identical source texts are together: a line marks each group. */
	grouped: boolean;
	onselect: (key: string) => void;
	/** Writes a string (null removes it); `identical`: into the identical texts without one too. */
	onwrite: (row: Row, text: string | null, identical?: boolean) => void;
	/** The draft is good as it is. */
	onaccept: (row: Row) => void;
	onsort: (col: SortColumn) => void;
} = $props();

let box: HTMLDivElement | undefined = $state();
let scrollTop = $state(0);
let viewH = $state(400);
let editing = $state<string | null>(null);
let draft = $state("");
/** The row being edited and the language, as they were when the editing began. */
let editRow: Row | null = null;
let editLang = "";
let input: HTMLTextAreaElement | undefined = $state();

const cur = $derived(selected ? rows.findIndex((r) => r.key === selected) : -1);
const first = $derived(Math.max(0, Math.floor(scrollTop / ROW) - 8));
const last = $derived(
	Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW) + 8),
);
const editAt = $derived(
	editing ? rows.findIndex((r) => r.key === editing) : -1,
);
/** The rows drawn: those in view, and the one being edited wherever it is, so its editor (and draft) stays. */
const shown = $derived.by(() => {
	const list = rows.slice(first, last).map((r, k) => ({ r, i: first + k }));
	if (editAt >= 0 && (editAt < first || editAt >= last))
		list.push({ r: rows[editAt], i: editAt });
	return list;
});

function show(i: number) {
	if (!box || i < 0) return;
	const top = i * ROW;
	const room = viewH - HEAD;
	if (top < box.scrollTop) box.scrollTop = top;
	else if (top + ROW > box.scrollTop + room) box.scrollTop = top + ROW - room;
	scrollTop = box.scrollTop;
}

function pick(i: number) {
	const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
	if (!r) return;
	onselect(r.key);
	show(rows.indexOf(r));
}

async function edit(r: Row, start?: string) {
	if (locked) return;
	onselect(r.key);
	editing = r.key;
	editRow = r;
	editLang = lang;
	draft = start ?? r.entry.text ?? "";
	await tick();
	input?.focus();
	if (start === undefined) input?.select();
}

async function commit(move: number, identical = false) {
	const key = editing;
	const at = rows.findIndex((x) => x.key === key);
	// A row that left the rows (its editor lost the focus as it went) is
	// still written, in the language it was typed for.
	const r =
		at >= 0 ? rows[at] : editLang === lang ? (editRow ?? undefined) : undefined;
	// The row to go to, by key and before the write: the write can take the
	// written row out of the rows (a Missing or Problems filter), and then a
	// position would skip one.
	// With the identical texts filled too, those are passed over.
	const goal =
		move && r
			? (identical &&
					rows.find((x, i) => i > at && x.entry.source !== r.entry.source)) ||
				rows[Math.max(0, Math.min(rows.length - 1, at + move))]
			: undefined;
	editing = null;
	editRow = null;
	if (r) {
		// An empty editor removes the string: the source text is drawn again.
		const next = draft === "" ? null : draft;
		if (identical && next !== null) onwrite(r, next, true);
		else if (next !== r.entry.text) onwrite(r, next);
	}
	box?.focus();
	if (goal && goal.key !== r?.key) {
		onselect(goal.key);
		await tick();
		show(rows.findIndex((x) => x.key === goal.key));
	}
}

function cancel() {
	editing = null;
	editRow = null;
	box?.focus();
}

function onkey(e: KeyboardEvent) {
	if (editing || e.target !== box) return;
	const page = Math.max(1, Math.floor((viewH - HEAD) / ROW) - 1);
	const r = rows[cur];
	if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
		const i = nextMissing(
			rows,
			cur < 0 ? -1 : cur,
			e.key === "ArrowDown" ? 1 : -1,
		);
		if (i !== null) pick(i);
	} else if (e.key === "Enter" && e.altKey) {
		if (r?.draft) {
			// By key and before the accept: it can take rows out of the rows.
			const i = nextMissing(
				rows,
				cur,
				1,
				(x) =>
					x.draft &&
					(x.entry.source !== r.entry.source || x.entry.text !== r.entry.text),
			);
			const goal = i === null ? null : rows[i].key;
			onaccept(r);
			if (goal) onselect(goal);
		}
	} else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
		if (r && r.entry.text !== null && !locked) onwrite(r, r.entry.text, true);
	} else if (e.key === "ArrowDown") pick(cur + 1);
	else if (e.key === "ArrowUp") pick(cur < 0 ? 0 : cur - 1);
	else if (e.key === "PageDown") pick(cur + page);
	else if (e.key === "PageUp") pick(cur - page);
	else if (e.key === "Home" && e.ctrlKey) pick(0);
	else if (e.key === "End" && e.ctrlKey) pick(rows.length - 1);
	else if ((e.key === "Enter" || e.key === "F2") && r) void edit(r);
	else if ((e.key === "Delete" || e.key === "Backspace") && r && !locked) {
		if (r.entry.text !== null) onwrite(r, null);
	} else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && r)
		void edit(r, e.key);
	else return;
	e.preventDefault();
	e.stopPropagation();
}

function onEditKey(e: KeyboardEvent) {
	if (e.key === "Enter" && !e.shiftKey) commit(1, e.ctrlKey || e.metaKey);
	else if (e.key === "Tab") commit(e.shiftKey ? -1 : 1);
	else if (e.key === "Escape") cancel();
	else {
		// The editor's own keys (Ctrl+Z, arrows) stay in the editor.
		e.stopPropagation();
		return;
	}
	e.preventDefault();
	e.stopPropagation();
}

const STATUS: Record<Row["status"], string> = {
	missing: "missing",
	done: "translated",
	same: "= source",
	free: "no letters",
};

/** Share of max_length for the bar (0 to 1), and whether it is over. */
function bar(r: Row) {
	const len = textLength(r.entry.text ?? "");
	const max = r.max ?? Math.max(textLength(r.entry.source), 1) * 1.5;
	return {
		len,
		w: Math.min(1, len / max),
		over: r.max !== null && len > r.max,
	};
}

const COLUMNS: { col: SortColumn; label: () => string }[] = [
	{ col: "where", label: () => "where" },
	{ col: "field", label: () => "field" },
	{ col: "source", label: () => `${source} · source` },
	{ col: "target", label: () => lang },
	{ col: "length", label: () => "length" },
	{ col: "status", label: () => "status" },
];

// The edited row left the rows (a filter, new texts from the core) while
// its editor kept the focus: its draft is written, not dropped; not in
// another language than it was typed for.
$effect(() => {
	if (!editing || editAt >= 0) return;
	const r = editRow;
	const next = draft === "" ? null : draft;
	editing = null;
	editRow = null;
	if (r && editLang === lang && next !== r.entry.text) onwrite(r, next);
});

// Kept in view when the picked row changes from outside (a click in the preview, a filter).
$effect(() => {
	void selected;
	if (cur >= 0 && !editing) show(cur);
});
</script>

<div
  class="tbl"
  role="grid"
  tabindex="0"
  aria-label="Strings in {lang}"
  aria-rowcount={rows.length + 1}
  data-testid="strings-table"
  bind:this={box}
  bind:clientHeight={viewH}
  onscroll={() => (scrollTop = box?.scrollTop ?? 0)}
  onkeydown={onkey}
>
  <div class="inner" style:height="{HEAD + rows.length * ROW}px">
    <div class="row head" role="row" aria-rowindex={1}>
      {#each COLUMNS as c (c.col)}
        {@const dir = sort?.col === c.col ? sort.dir : 0}
        <span role="columnheader" aria-sort={dir === 1 ? 'ascending' : dir === -1 ? 'descending' : 'none'}>
          <button class:on={dir} onclick={() => onsort(c.col)} title={dir === 0 ? 'Sort ascending' : dir === 1 ? 'Sort descending' : "Back to the project's order"} data-testid="sort-{c.col}">
            <span>{c.label()}</span>{#if dir}<i aria-hidden="true">{dir === 1 ? '▲' : '▼'}</i>{/if}
          </button>
        </span>
      {/each}
    </div>
    {#each shown as { r, i } (r.key)}
      {@const b = bar(r)}
      <!-- svelte-ignore a11y_click_events_have_key_events (the grid takes the keys) -->
      <div
        class="row"
        class:cur={r.key === selected}
        class:design={r.entry.kind === 'design'}
        class:group={grouped && i > 0 && rows[i - 1].entry.source !== r.entry.source}
        role="row"
        aria-rowindex={i + 2}
        aria-selected={r.key === selected}
        tabindex="-1"
        data-testid="strings-row"
        data-key={r.key}
        style:top="{HEAD + i * ROW}px"
        onclick={() => { onselect(r.key); box?.focus(); }}
        ondblclick={() => edit(r)}
      >
        <span class="mono where" role="gridcell" title="{r.entry.file}{r.entry.card !== null ? ` › ${r.entry.card}` : ''}">{whereOf(r)}</span>
        <span class="mono field" role="gridcell" title={r.entry.key}>{fieldOf(r)}</span>
        <span class="src" role="gridcell" title={r.entry.source}>
          <span class="txt">{r.entry.source}</span>
          {#if r.count > 1}
            <span class="dup" title="This source text is in {r.count} places" data-testid="dup-badge">×{r.count}</span>
          {/if}
        </span>
        {#if editing === r.key}
          <span class="tgt editing" role="gridcell">
            <textarea
              bind:this={input}
              bind:value={draft}
              rows="1"
              aria-label="String in {lang} for {whereOf(r)} {fieldOf(r)}"
              data-testid="strings-editor"
              onkeydown={onEditKey}
              onblur={() => { if (editing === r.key) commit(0); }}
            ></textarea>
          </span>
        {:else}
          <span class="tgt" class:none={r.entry.text === null} role="gridcell" title={r.entry.text ?? 'No string: the source text is drawn'}>
            {#if r.draft}<span class="draft" title="A draft from a translation service: accept it (Alt+Enter) or edit it" data-testid="draft-badge">draft</span>{/if}{r.entry.text ?? (r.status === 'free' ? '' : `falls back to ${source}`)}
          </span>
        {/if}
        <span class="len" role="gridcell" title={r.max !== null ? `${b.len} of max_length ${r.max}` : `${b.len} characters`}>
          <i class="track"><i class="fill" class:over={b.over} style:width="{b.w * 100}%"></i></i>
          <b class:over={b.over}>{b.len}{r.max !== null ? `/${r.max}` : ''}</b>
        </span>
        <span class="st" role="gridcell">
          {#if r.problems.length}
            <span class="chip bad" title={r.problems.join('\n')}>{r.problems.length === 1 ? 'problem' : `${r.problems.length} problems`}</span>
          {:else}
            <span class="chip {r.draft ? 'draft' : r.status}">{r.draft ? 'to accept' : STATUS[r.status]}</span>
          {/if}
        </span>
      </div>
    {/each}
  </div>
</div>

<style>
  .tbl {
    flex: 1;
    min-height: 0;
    overflow: auto;
    position: relative;
    font-size: 12px;
    outline: none;
  }
  .tbl:focus-visible .row.cur {
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .inner {
    position: relative;
    min-width: 620px;
  }
  .row {
    position: absolute;
    left: 0;
    right: 0;
    height: 24px;
    display: grid;
    grid-template-columns: 92px 104px minmax(120px, 1fr) minmax(120px, 1fr) 86px 92px;
    align-items: stretch;
    border-bottom: 1px solid var(--line);
    cursor: default;
  }
  .row > span {
    display: flex;
    align-items: center;
    padding: 0 6px;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    border-right: 1px solid var(--line);
  }
  .row > span:last-child {
    border-right: 0;
  }
  .head {
    position: sticky;
    top: 0;
    height: 26px;
    z-index: 2;
    background: var(--bg-bar);
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
  }
  .row:not(.head):hover {
    background: var(--hover);
  }
  .row.cur {
    background: var(--sel);
  }
  .mono {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .where,
  .field {
    color: var(--muted);
  }
  .design .where {
    color: var(--component);
  }
  .src {
    gap: 4px;
  }
  .txt {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dup {
    flex: none;
    padding: 0 5px;
    border-radius: 8px;
    background: var(--hover);
    color: var(--muted);
    font-size: 10.5px;
    line-height: 16px;
    font-variant-numeric: tabular-nums;
  }
  .tgt {
    display: block !important;
    line-height: 23px;
  }
  .draft {
    margin-right: 5px;
    padding: 0 4px;
    border: 1px dashed var(--warn-text);
    border-radius: 4px;
    color: var(--warn-text);
    font-size: 10.5px;
  }
  .row.group {
    border-top: 1px solid var(--muted);
  }
  .head > span {
    padding: 0 !important;
  }
  .head button {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    height: 100%;
    min-height: 0;
    padding: 0 6px;
    border: 0;
    border-radius: 0;
    background: none;
    font: inherit;
    color: inherit;
    text-align: left;
  }
  .head button > span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .head button:hover {
    background: var(--hover);
  }
  .head button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .head button.on {
    color: var(--fg);
  }
  .head i {
    font-style: normal;
    font-size: 8px;
  }
  .tgt.none {
    color: var(--muted);
    font-style: italic;
  }
  .tgt.editing {
    padding: 0 !important;
  }
  textarea {
    width: 100%;
    height: 23px;
    min-height: 0;
    resize: none;
    border: 0;
    border-radius: 0;
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    padding: 3px 6px;
    font: inherit;
    background: var(--bg);
    color: var(--fg);
    white-space: pre;
    overflow: hidden;
  }
  .len {
    gap: 6px;
  }
  .track {
    flex: 1;
    height: 4px;
    border-radius: 2px;
    background: var(--hover);
    overflow: hidden;
    display: block;
  }
  .fill {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .fill.over {
    background: var(--err);
  }
  .len b {
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    font-size: 11px;
  }
  .len b.over {
    color: var(--err);
  }
  .chip {
    font-size: 10.5px;
    padding: 0 5px;
    border-radius: 8px;
    line-height: 16px;
    white-space: nowrap;
    background: var(--hover);
    color: var(--muted);
  }
  .chip.done {
    background: color-mix(in srgb, var(--ok) 14%, var(--bg));
    color: var(--ok);
  }
  .chip.missing,
  .chip.draft {
    background: color-mix(in srgb, var(--warn) 18%, var(--bg));
    color: var(--warn-text);
  }
  .chip.bad {
    background: color-mix(in srgb, var(--err) 14%, var(--bg));
    color: var(--err);
  }
</style>
