<script lang="ts">
// The thumbnail grid: the cards a filter keeps, under a heading per set,
// with only the rows in view on the page. It tells the thumbnails which
// cards are in view (nearest first), so they render those and nothing else.
import { tick, untrack } from "svelte";
import type { CardInfo } from "../engine";
import { statusLabel } from "../qa";
import QaBadge from "../ui/QaBadge.svelte";
import { type Problems, problemKey, type ReviewItem } from "./items";
import {
	columnsFor,
	gridLayout,
	rowOf,
	scrollToShow,
	visibleRows,
} from "./layout";
import type { ReviewStageUi } from "./state.svelte";
import { slotOf } from "./thumbs.svelte";

let {
	ui,
	items,
	groups,
	heads,
	current,
	card,
	problems,
	onpick,
	labelOf,
	onopen,
	cols = $bindable(1),
	empty = "No card matches these filters.",
}: {
	ui: ReviewStageUi;
	/** The cards shown, in order. */
	items: ReviewItem[];
	/** Each set's name and how many of `items` are its, in order. */
	groups: { set: string; count: number }[];
	/** A heading per set. */
	heads: boolean;
	/** Position of the current card in `items`, or -1. */
	current: number;
	/** The card data of an item; undefined when its set has errors and cannot be drawn. */
	card: (it: ReviewItem) => CardInfo | undefined;
	problems: Problems;
	/** What a set is called in lists. */
	labelOf: (set: string) => string;
	onpick: (it: ReviewItem) => void;
	/** Double click or Enter: the large view. */
	onopen: (it: ReviewItem) => void;
	cols?: number;
	/** What to say when no card is shown. */
	empty?: string;
} = $props();

const GAP = 10;
const HEAD = 26;
const LABEL = 18;
const PAD = 4;

let el: HTMLDivElement | undefined = $state();
let width = $state(0);
let height = $state(0);
let scroll = $state(0);

/** The size chosen, made smaller where a card of it would not fit the grid. */
const box = $derived.by(() => {
	const b = ui.thumbs.box;
	if (!width || !height) return b;
	const fit = Math.min(
		(width - 2 * GAP - 2 * PAD) / b.w,
		(height - GAP - HEAD - 2 * PAD - LABEL) / b.h,
	);
	const k = Math.max(fit, 150 / b.w);
	return k < 1 ? { w: Math.floor(b.w * k), h: Math.floor(b.h * k) } : b;
});

/** A picture of `w` × `h` pixels as large as the box takes it. */
function shownAs(w: number, h: number) {
	const k = Math.min(box.w / w, box.h / h);
	return { w: Math.round(w * k), h: Math.round(h * k) };
}
const cellW = $derived(box.w + 2 * PAD);
const rowH = $derived(box.h + 2 * PAD + LABEL + GAP);
const nCols = $derived(columnsFor(width - 2 * GAP, cellW, GAP));
$effect(() => {
	cols = nCols;
});
const layout = $derived(gridLayout(groups, nCols, rowH, HEAD, heads));
const range = $derived(visibleRows(layout.rows, scroll, scroll + height, 1));
const rows = $derived(layout.rows.slice(range[0], range[1] + 1));

// The cards in view (and a row around), nearest the middle first, are the
// ones to render.
$effect(() => {
	const mid = scroll + height / 2;
	const list: {
		at: number;
		w: { set: string; index: number; card: CardInfo; seen: boolean };
	}[] = [];
	for (const r of rows) {
		if (r.kind !== "cards") continue;
		const inView = r.top < scroll + height && r.top + r.height > scroll;
		for (let i = r.from; i < r.to; i++) {
			const it = items[i];
			const c = it && card(it);
			if (!c) continue;
			list.push({
				at: (inView ? 0 : 1e9) + Math.abs(r.top + r.height / 2 - mid),
				w: { set: it.set, index: it.index, card: c, seen: inView },
			});
		}
	}
	list.sort((a, b) => a.at - b.at);
	// Another language: the same cards are drawn again.
	void ui.thumbs.lang;
	untrack(() => {
		ui.thumbs.want(list.map((x) => x.w));
		ui.thumbs.touch();
	});
});

// The current card stays in view as it (or the size of the cards) changes.
let lastShown = "";
$effect(() => {
	const at = current;
	const shown = `${at} ${ui.size}`;
	if (!el || at < 0 || shown === lastShown) return;
	lastShown = shown;
	const ri = rowOf(layout.rows, at);
	const r = layout.rows[ri];
	if (!r) return;
	// The set's heading comes along when the card is in the first row.
	const prev = layout.rows[ri - 1];
	const top = prev?.kind === "head" ? prev.top : r.top;
	const next = scrollToShow(
		el.scrollTop,
		el.clientHeight,
		top,
		r.top + r.height - top,
	);
	if (next !== el.scrollTop) el.scrollTop = next;
});

// The focus follows the current card (J, K, arrows), so Enter opens it and
// not the card clicked before.
let lastFocus = -2;
$effect(() => {
	const at = current;
	if (!el || at === lastFocus) return;
	lastFocus = at;
	const f = document.activeElement;
	if (!(f instanceof HTMLElement) || !el.contains(f) || f === el) return;
	if (f.getAttribute("aria-selected") === "true") return;
	void tick().then(() => {
		const c = el?.querySelector<HTMLElement>(
			'[role="option"][aria-selected="true"]',
		);
		(c ?? el)?.focus({ preventScroll: true });
	});
});

/** The position a row below (1) or above (-1) `pos`, in the same column where it can; -1 at the edge. */
export function vertical(pos: number, by: 1 | -1): number {
	const ri = rowOf(layout.rows, pos);
	const r = layout.rows[ri];
	if (!r || r.kind !== "cards") return -1;
	const col = pos - r.from;
	for (let j = ri + by; j >= 0 && j < layout.rows.length; j += by) {
		const n = layout.rows[j];
		if (n.kind === "cards") return Math.min(n.from + col, n.to - 1);
	}
	return -1;
}

/** Scrolls to the top: another filter. */
export function top() {
	if (el) el.scrollTop = 0;
	lastShown = "";
}

const label = (it: ReviewItem) => {
	const p = problems.get(problemKey(it.set, it.id));
	const extra = [
		statusLabel[it.status],
		it.open ? `${it.open} open comment${it.open === 1 ? "" : "s"}` : "",
		p?.errors ? `${p.errors} error${p.errors === 1 ? "" : "s"}` : "",
		p?.warnings ? `${p.warnings} warning${p.warnings === 1 ? "" : "s"}` : "",
	].filter(Boolean);
	return `${it.id} (${labelOf(it.set)}): ${extra.join(", ")}`;
};
</script>

<div
  class="grid"
  bind:this={el}
  bind:clientWidth={width}
  bind:clientHeight={height}
  onscroll={(e) => (scroll = e.currentTarget.scrollTop)}
  data-testid="review-grid"
  data-kept={ui.thumbs.cache.size}
  role="listbox"
  aria-label="Cards"
  tabindex="-1">
  <div class="space" style:height="{layout.height + GAP}px">
    {#each rows as r (r.kind === 'head' ? `h${r.set}:${r.top}` : `r${r.from}`)}
      {#if r.kind === 'head'}
        <div class="head" style:top="{r.top + GAP}px" data-testid="review-grid-head" data-set={r.set}>
          <span class="name">{labelOf(r.set)}</span><span class="n">{r.count}</span>
        </div>
      {:else}
        <div class="row" style:top="{r.top + GAP}px" style:gap="{GAP}px" style:padding-left="{GAP}px">
          {#each items.slice(r.from, r.to) as it, k (it.set + '\u0000' + it.index + '\u0000' + k)}
            {@const c = card(it)}
            {@const t = c ? ui.thumbs.get({ set: it.set, index: it.index, card: c }) : { thumb: ui.thumbs.cache.get(slotOf(it.set, it.index, ui.thumbs.lang)), stale: true, sharp: false }}
            {@const p = problems.get(problemKey(it.set, it.id))}
            <button
              class="cell"
              class:on={r.from + k === current}
              style:width="{cellW}px"
              role="option"
              aria-selected={r.from + k === current}
              aria-label={label(it)}
              title={label(it)}
              onclick={() => onpick(it)}
              ondblclick={() => onopen(it)}
              onkeydown={(e) => {
                if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.altKey) return;
                e.preventDefault();
                onopen(it);
              }}
              data-testid="review-thumb"
              data-set={it.set}
              data-id={it.id}
              data-index={it.index}
              data-status={it.status}
              data-rendered={t.thumb?.url && !t.stale ? 'true' : 'false'}
              data-sharp={t.sharp ? 'true' : undefined}>
              <span class="pic" style:width="{box.w}px" style:height="{box.h}px">
                {#if t.thumb?.url}
                  {@const d = shownAs(t.thumb.width, t.thumb.height)}
                  <img src={t.thumb.url} alt="" style:width="{d.w}px" style:height="{d.h}px" class:stale={t.stale} draggable="false" />
                {:else if !c}
                  <span class="fail" data-testid="review-thumb-broken">The design has errors</span>
                {:else if t.thumb?.failed}
                  <span class="fail">{t.thumb.message || 'Not rendered'}</span>
                {:else}
                  <span class="wait" aria-hidden="true"></span>
                {/if}
                <span class="badge {it.status}"><QaBadge status={it.status} /></span>
                {#if it.status === 'stale'}<span class="chip changed">changed</span>{/if}
                {#if it.open}<span class="chip open" title="Open comments">{it.open}</span>{/if}
                {#if p?.errors || p?.warnings}<span class="prob" class:err={!!p.errors} title="{p.errors} errors, {p.warnings} warnings">{p.errors ? '●' : '▲'}</span>{/if}
              </span>
              <span class="id">{it.id}</span>
            </button>
          {/each}
        </div>
      {/if}
    {/each}
  </div>
  {#if !items.length}
    <p class="empty" data-testid="review-grid-empty">{empty}</p>
  {/if}
</div>

<style>
  .grid {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    outline: none;
  }
  .space {
    position: relative;
  }
  .head {
    position: absolute;
    left: 10px;
    right: 10px;
    height: 22px;
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    border-bottom: 1px solid var(--line);
  }
  .head .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0;
    font-size: 12px;
    color: var(--fg);
  }
  .head .n {
    font-variant-numeric: tabular-nums;
  }
  .row {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
  }
  .cell {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 4px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: none;
    min-width: 0;
    height: auto;
    cursor: pointer;
  }
  .cell:hover {
    background: var(--hover);
  }
  .cell.on {
    border-color: var(--accent);
    background: var(--sel);
  }
  .pic {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
  }
  img {
    max-width: 100%;
    max-height: 100%;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
    background: repeating-conic-gradient(var(--check-a) 0 25%, var(--check-b) 0 50%) 0 0 / 8px 8px;
  }
  img.stale {
    opacity: 0.5;
  }
  .wait {
    width: 70%;
    height: 80%;
    border-radius: 4px;
    background: var(--hover);
  }
  .fail {
    font-size: 10px;
    color: var(--err);
    padding: 4px;
    text-align: center;
    overflow: hidden;
    max-height: 100%;
  }
  .badge {
    position: absolute;
    top: 2px;
    right: 2px;
    min-width: 16px;
    height: 16px;
    line-height: 16px;
    text-align: center;
    border-radius: 8px;
    background: var(--bg);
    box-shadow: 0 0 0 1px var(--line);
    font-size: 11px;
  }
  .badge.unreviewed {
    display: none;
  }
  .chip {
    position: absolute;
    font-size: 10px;
    line-height: 14px;
    padding: 0 4px;
    border-radius: 7px;
    background: var(--bg);
    box-shadow: 0 0 0 1px var(--line);
  }
  .chip.changed {
    top: 2px;
    left: 2px;
    color: var(--warn-text);
  }
  .chip.open {
    bottom: 2px;
    right: 2px;
    color: var(--err);
  }
  .prob {
    position: absolute;
    bottom: 2px;
    left: 2px;
    font-size: 10px;
    color: var(--warn-text);
  }
  .prob.err {
    color: var(--err);
  }
  .id {
    max-width: 100%;
    font-size: 11px;
    font-family: var(--mono);
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    height: 16px;
    line-height: 16px;
  }
  .cell.on .id {
    color: var(--fg);
  }
  .empty {
    position: absolute;
    inset: 40px 0 auto;
    text-align: center;
    color: var(--muted);
    font-size: 12px;
  }
</style>
