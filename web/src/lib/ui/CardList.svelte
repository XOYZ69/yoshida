<script lang="ts">
// Searchable card list that stays fast with thousands of cards: only the
// rows in view are drawn.

import { cardLabel, nameParam } from "../cards";
import type { CardInfo, Param } from "../engine";
import { needsReview, type QaStatus } from "../qa";
import PickList from "./PickList.svelte";
import QaBadge from "./QaBadge.svelte";

let {
	cards,
	index,
	onpick,
	height = 320,
	autofocus = false,
	onclose = undefined,
	params = [],
	qa = undefined,
}: {
	cards: CardInfo[];
	/** The design's params, to show each card's name. */
	params?: Param[];
	index: number;
	onpick: (i: number) => void;
	/** Height of the scrolling area in px; 0 fills the parent. */
	height?: number;
	autofocus?: boolean;
	onclose?: () => void;
	/** Review status per card (same order as `cards`); omitted: no review controls. */
	qa?: QaStatus[];
} = $props();

let query = $state("");
let onlyReview = $state(false);

const named = $derived(nameParam(params));
const all = $derived(
	cards.map((c, i) => ({
		i,
		id: c.id,
		...cardLabel(c, params, named),
		hay: `${c.id} ${Object.values(c.values)
			.map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v)))
			.join(" ")}`.toLowerCase(),
	})),
);
const shown = $derived.by(() => {
	const q = query.trim().toLowerCase();
	let out = q ? all.filter((x) => x.hay.includes(q)) : all;
	if (onlyReview && qa) out = out.filter((x) => needsReview(qa[x.i] ?? "unreviewed"));
	return out;
});
const items = $derived(
	shown.map((x) => ({ ...x, key: String(x.i), h: 34, current: x.i === index })),
);
const reviewCount = $derived(qa ? qa.filter(needsReview).length : 0);
</script>

<PickList
  {items}
  bind:query
  {height}
  {autofocus}
  {onclose}
  onpick={(x) => onpick(x.i)}
  placeholder="Search {cards.length} card{cards.length === 1 ? '' : 's'}…"
  label="Search cards"
  name="Cards"
  empty={onlyReview && !query.trim() ? 'No card needs review.' : `No card matches “${query}”.`}>
  {#snippet extra()}
    {#if query || onlyReview}<span class="count">{shown.length}</span>{/if}
    {#if qa}
      <label class="only" title="Show only cards that are unreviewed, changed since their approval, or marked as needing changes">
        <input type="checkbox" bind:checked={onlyReview} /> Needs review ({reviewCount})
      </label>
    {/if}
  {/snippet}
  {#snippet row(x)}
    <span class="num">{x.i + 1}</span>
    <span class="main">
      <span class="name" class:mono={!x.name}>{x.name || x.id}</span>
      {#if x.name}<span class="id">{x.id}</span>{/if}
    </span>
    {#if x.detail}<span class="sum">{x.detail}</span>{/if}
    {#if qa}<QaBadge status={qa[x.i] ?? 'unreviewed'} />{/if}
  {/snippet}
</PickList>

<style>
  /* Narrow lists show the name and id only. */
  @container (max-width: 300px) {
    .sum {
      display: none;
    }
  }
  .only {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
  }
  .count {
    font-size: 11px;
    color: var(--muted);
  }
  .num {
    width: 32px;
    flex: none;
    text-align: right;
    color: var(--muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1 1 50%;
    line-height: 1.15;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mono {
    font-family: var(--mono);
    font-size: 12px;
  }
  .id {
    font-family: var(--mono);
    font-size: 10px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sum {
    flex: 1 1 50%;
    font-size: 12px;
    min-width: 0;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
