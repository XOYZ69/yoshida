<script lang="ts">
// The sets to pick from, under their group headings (Data, Translate,
// Review). Headings fold, remembered per project; a folded group still
// shows the picked set, so it is never out of sight.
import type { Snippet } from "svelte";
import type { SetInfo } from "../engine";
import { byGroup, setTooltip } from "../sets";
import { setLabel } from "../settings/state.svelte";
import FoldAll from "./FoldAll.svelte";
import { Folds } from "./folds.svelte";
import Icon from "./Icon.svelte";

let {
	sets,
	shown = sets,
	project,
	selected,
	onpick,
	meta,
	all,
	filtering = false,
	current = false,
	testid,
	rowTestid,
	filter,
}: {
	/** Every set of the project (labels tell them apart). */
	sets: SetInfo[];
	/** The sets listed here. */
	shown?: SetInfo[];
	/** Names the project, for the remembered folds. */
	project: string;
	/** The picked set's name; "" is the "All sets" row. */
	selected: string;
	onpick: (name: string) => void;
	/** The end of a row: a count, a note. */
	meta?: Snippet<[SetInfo]>;
	/** A first row for every set at once. */
	all?: { count?: string; testid: string };
	/** A filter narrows the list: every group is open. */
	filtering?: boolean;
	/** The picked row is the current place (aria-current), not a pressed filter. */
	current?: boolean;
	testid?: string;
	rowTestid?: string;
	filter?: Snippet;
} = $props();

const groups = $derived(byGroup(shown));
// One group for the whole project needs no heading.
const headed = $derived(byGroup(sets).length > 1);
const key = (group: string) => `${project}|${group}`;
const ids = $derived(groups.map((g) => key(g.group)));
const shut = (group: string) =>
	headed && !filtering && setFolds.shut(key(group));
</script>

<script module lang="ts">
const setFolds = new Folds("sets");
</script>

<div class="top">
  <h3>Sets <span class="muted">{sets.length}</span></h3>
  {#if headed}<FoldAll folds={setFolds} {ids} what="set groups" />{/if}
</div>
{@render filter?.()}
<ul aria-label="Sets" data-testid={testid}>
  {#if all}
    <li>
      <button type="button" class="row" class:on={!selected} aria-pressed={!selected} onclick={() => onpick('')} data-testid={all.testid}><span class="lbl">All sets</span>{#if all.count !== undefined}<span class="n">{all.count}</span>{/if}</button>
    </li>
  {/if}
  {#each groups as g (g.group)}
    {@const closed = shut(g.group)}
    {#if headed}
      <li class="head">
        <button type="button" aria-expanded={!closed} title={`${g.group}: ${g.sets.length === 1 ? '1 set' : `${g.sets.length} sets`}`} onclick={() => setFolds.toggle(key(g.group))} data-testid="set-group"><Icon name={closed ? 'chevron-right' : 'chevron-down'} /><span class="lbl">{g.group}</span>{#if closed}<span class="n">{g.sets.length}</span>{/if}</button>
      </li>
    {/if}
    <!-- Two sets can have one name (a mistake the settings mark). -->
    {#each g.sets as s, k (`${s.name}:${k}`)}
      {#if !closed || s.name === selected}
        <li>
          <button type="button" class="row" class:sub={headed} class:on={s.name === selected} aria-pressed={current ? undefined : s.name === selected} aria-current={current && s.name === selected ? 'true' : undefined} title={setTooltip(s)} onclick={() => onpick(s.name)} data-testid={rowTestid} data-set={s.name}><span class="lbl">{setLabel(s, sets)}</span>{@render meta?.(s)}</button>
        </li>
      {/if}
    {/each}
  {/each}
</ul>

<style>
  .top {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px 2px 10px;
  }
  h3 {
    flex: 1;
    margin: 0;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  h3 .muted {
    font-weight: 400;
  }
  .muted {
    color: var(--muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0 0 6px;
  }
  li > button {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    /* Room on the right for a scrollbar that lies over the list. */
    padding: 0 14px 0 10px;
    cursor: pointer;
  }
  li > button:hover {
    background: var(--hover);
  }
  li > button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .row {
    height: 24px;
    font-size: 12.5px;
  }
  .row.sub {
    padding-left: 27px;
  }
  .row.on {
    background: var(--sel);
    box-shadow: inset 2px 0 0 var(--accent);
    font-weight: 600;
  }
  .head {
    margin-top: 4px;
    border-top: 1px solid var(--line);
    padding-top: 2px;
  }
  .head > button {
    height: 24px;
    gap: 5px;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
  }
  .head :global(svg) {
    flex: none;
    margin: 0;
  }
  .lbl {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .n,
  li :global(.n) {
    flex: none;
    min-width: 2.5ch;
    text-align: right;
    color: var(--muted);
    font-size: 11px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
</style>
