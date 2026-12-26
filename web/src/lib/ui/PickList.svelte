<script lang="ts" module>
/** One row of a pick list. */
export type PickItem = {
	key: string;
	/** Its height in px. */
	h: number;
	/** A group's heading: it folds instead of being picked. */
	head?: boolean;
	/** Open or shut, for a heading. */
	expanded?: boolean;
	/** The row in use now. */
	current?: boolean;
	title?: string;
};
</script>

<script lang="ts" generics="T extends PickItem">
// The search field and list behind the toolbar pickers and the card lists:
// arrows, Enter and Escape from the field, and only the rows in view are
// drawn, so it stays fast with thousands.

import { type Snippet, untrack } from "svelte";

let {
	items,
	row,
	onpick,
	query = $bindable(""),
	placeholder,
	label,
	name,
	empty,
	height = 320,
	autofocus = false,
	onclose = undefined,
	extra = undefined,
}: {
	items: T[];
	row: Snippet<[T]>;
	onpick: (item: T) => void;
	query?: string;
	placeholder: string;
	/** Accessible name of the search field. */
	label: string;
	/** Accessible name of the list. */
	name: string;
	/** What to say when nothing is listed. */
	empty: string;
	/** Height of the scrolling area in px; 0 fills the parent. */
	height?: number;
	autofocus?: boolean;
	onclose?: () => void;
	/** Beside the search field. */
	extra?: Snippet;
} = $props();

let scroller: HTMLDivElement | undefined = $state();
let search: HTMLInputElement | undefined = $state();
let scrollTop = $state(0);
let viewH = $state(320);
let active = $state(0);

const tops = $derived.by(() => {
	const out = [0];
	for (const it of items) out.push(out[out.length - 1] + it.h);
	return out;
});
/** The row at `y`. */
function at(y: number) {
	let a = 0;
	let b = items.length;
	while (a < b) {
		const m = (a + b) >> 1;
		if (tops[m + 1] <= y) a = m + 1;
		else b = m;
	}
	return a;
}
const first = $derived(Math.max(0, at(scrollTop) - 4));
const last = $derived(Math.min(items.length, at(scrollTop + viewH) + 5));
const current = $derived(items.findIndex((it) => it.current));

$effect(() => {
	if (!scroller) return;
	const ro = new ResizeObserver(() => (viewH = scroller!.clientHeight));
	ro.observe(scroller);
	return () => ro.disconnect();
});

/** Scrolls so that row `i` shows, in the middle when it did not. */
function reveal(i: number) {
	if (!scroller || i < 0 || i >= items.length) return;
	const top = tops[i];
	if (
		top < scroller.scrollTop ||
		tops[i + 1] > scroller.scrollTop + scroller.clientHeight
	)
		scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 2);
}

// The keys start at the row in use, and it is in view, when the list opens,
// the search changes or another row is in use. A folded group keeps them
// on its heading.
let was = { query: "", current: "", active: "" };
$effect(() => {
	const list = items;
	const q = query;
	const i = current;
	untrack(() => {
		const id = list[i]?.key ?? "";
		const kept =
			q === was.query && id === was.current
				? list.findIndex((it) => it.key === was.active)
				: -1;
		active = kept >= 0 ? kept : Math.max(0, i);
		was = { query: q, current: id, active: list[active]?.key ?? "" };
		if (kept < 0) reveal(i);
	});
});

function move(i: number) {
	active = i;
	was.active = items[i]?.key ?? "";
}

$effect(() => {
	if (autofocus) requestAnimationFrame(() => search?.focus());
});

function onkeydown(e: KeyboardEvent) {
	if (e.key === "ArrowDown" || e.key === "ArrowUp") {
		e.preventDefault();
		if (!items.length) return;
		move(
			Math.max(
				0,
				Math.min(items.length - 1, active + (e.key === "ArrowDown" ? 1 : -1)),
			),
		);
		reveal(active);
	} else if (e.key === "Enter") {
		e.preventDefault();
		if (items[active]) onpick(items[active]);
	} else if (e.key === "Escape" && onclose) {
		e.preventDefault();
		e.stopPropagation();
		onclose();
	}
}
</script>

<div class="cards" style:height={height ? `${height + 40}px` : '100%'}>
  <div class="bar">
    <input bind:this={search} type="search" {placeholder} bind:value={query} {onkeydown} aria-label={label} />
    {@render extra?.()}
  </div>
  <div class="scroll" bind:this={scroller} onscroll={() => (scrollTop = scroller!.scrollTop)} role="listbox" aria-label={name} tabindex="-1" {onkeydown}>
    <div style:height="{tops[items.length]}px" class="spacer">
      {#each items.slice(first, last) as x, k (x.key)}
        <button
          type="button"
          class="row"
          role={x.head ? undefined : 'option'}
          aria-selected={x.head ? undefined : !!x.current}
          aria-expanded={x.head ? x.expanded : undefined}
          tabindex="-1"
          title={x.title}
          class:head={x.head}
          class:current={x.current}
          class:active={first + k === active}
          style:top="{tops[first + k]}px"
          style:height="{x.h - 2}px"
          onclick={() => (move(first + k), onpick(x))}>
          {@render row(x)}
        </button>
      {/each}
    </div>
    {#if !items.length}<p class="empty">{empty}</p>{/if}
  </div>
</div>

<style>
  .cards {
    display: flex;
    flex-direction: column;
    min-height: 0;
    container-type: inline-size;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px;
  }
  .bar input {
    flex: 1;
    min-width: 0;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    outline: none;
    position: relative;
  }
  .spacer {
    position: relative;
  }
  .row {
    all: unset;
    box-sizing: border-box;
    position: absolute;
    left: 4px;
    right: 4px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 8px;
    border-radius: 5px;
    cursor: pointer;
    font-size: 13px;
  }
  .row.head {
    gap: 5px;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
  }
  .row:hover {
    background: var(--hover);
  }
  .row.active {
    background: var(--hover);
  }
  .row.current {
    background: var(--sel);
  }
  .empty {
    color: var(--muted);
    font-size: 12px;
    text-align: center;
  }
</style>
