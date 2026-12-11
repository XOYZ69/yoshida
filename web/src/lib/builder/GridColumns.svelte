<script lang="ts">
// `columns` of a grid layout: a number of columns, or one track per column:
// a width (number or expression), auto (the widest child) or a share of
// what is left of w ("1fr"). Docs: site/content/docs/layer-group.md#layout-grid.
import type { Json } from "../design";
import Select from "../ui/Select.svelte";
import ExprInput from "./ExprInput.svelte";
import Field from "./Field.svelte";
import { makeTrack, type TrackKind, trackKind, tracksOf, trackText } from "./gridTracks";

let {
	value,
	numberParams = [],
	error = "",
	path,
	onchange,
}: {
	/** `layout.columns`. */
	value: Json | undefined;
	numberParams?: string[];
	error?: string;
	/** JSON pointer of `columns`, for live values. */
	path?: string;
	onchange: (v: Json, key?: string) => void;
} = $props();

const tracks = $derived(Array.isArray(value) ? value : null);

const kinds = [
	{ value: "width", label: "width", detail: "pixels or a formula" },
	{ value: "auto", label: "auto", detail: "the widest child" },
	{ value: "fr", label: "fr", detail: "a share of w" },
];

/** Count to tracks keeps the columns (n × 1fr); tracks to count keeps their number. */
function setMode(mode: string) {
	if (mode === "tracks" && !tracks) onchange(tracksOf(value) ?? ["1fr"]);
	else if (mode === "count" && tracks) onchange(tracks.length);
}

function setTrack(i: number, t: Json, key?: string) {
	const next = [...(tracks ?? [])];
	next[i] = t;
	onchange(next, key);
}

function remove(i: number) {
	const next = [...(tracks ?? [])];
	next.splice(i, 1);
	onchange(next);
}

function move(i: number, d: number) {
	const next = [...(tracks ?? [])];
	next.splice(i + d, 0, ...next.splice(i, 1));
	onchange(next);
}
</script>

<div class="field-like">
  <span class="lbl">columns</span>
  <Select
    value={tracks ? 'tracks' : 'count'}
    label="Grid columns"
    options={[
      { value: 'count', label: 'a number', detail: 'columns of equal share' },
      { value: 'tracks', label: 'one per column', detail: 'width, auto or fr each' },
    ]}
    onchange={setMode} />
</div>
{#if !tracks}
  <Field label="count" kind="number" value={value} title="Columns sharing w equally; without w, each is as wide as its widest child" bindings={numberParams} {error} {path} onchange={(v) => onchange(v === undefined ? 1 : typeof v === 'number' ? Math.max(1, v) : v, 'layout.columns')} />
{:else}
  <div class="tracks" role="list" aria-label="Grid columns">
    {#each tracks as t, i}
      {@const k = trackKind(t)}
      <div class="track" role="listitem">
        <span class="n">{i + 1}</span>
        <Select value={k} label="Column {i + 1} kind" options={kinds} onchange={(m) => setTrack(i, makeTrack(m as TrackKind, k === m ? trackText(t) : m === 'fr' ? '1' : ''))} />
        {#if k === 'auto'}
          <span class="note">widest child</span>
        {:else if k === 'fr'}
          <span class="fr"><input class="mono" type="number" min="0" step="any" aria-label="Column {i + 1} share" title="Share of what is left of w after the other columns and the gaps" value={trackText(t)} onchange={(e) => setTrack(i, makeTrack('fr', e.currentTarget.value), `layout.columns.${i}`)} /><span>fr</span></span>
        {:else}
          <ExprInput value={trackText(t)} mono label="Column {i + 1} width" expect="number" path={path ? `${path}/${i}` : undefined} oncommit={(v) => setTrack(i, makeTrack('width', v), `layout.columns.${i}`)} />
        {/if}
        <span class="btns">
          <button class="mini" aria-label="Move column {i + 1} left" title="Move left" disabled={i === 0} onclick={() => move(i, -1)}>‹</button>
          <button class="mini" aria-label="Move column {i + 1} right" title="Move right" disabled={i === tracks.length - 1} onclick={() => move(i, 1)}>›</button>
          <button class="mini" aria-label="Remove column {i + 1}" title={tracks.length <= 1 ? 'A grid needs a column' : 'Remove column'} disabled={tracks.length <= 1} onclick={() => remove(i)}>×</button>
        </span>
      </div>
    {/each}
    <div class="add-row">
      <button class="add" onclick={() => onchange([...(tracks ?? []), 'auto'])}>+ column</button>
    </div>
  </div>
  {#if error}<div class="err">{error}</div>{/if}
{/if}

<style>
  .field-like {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 8px;
    align-items: center;
  }
  .lbl {
    font-size: 12px;
    color: var(--muted);
  }
  .tracks {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .track {
    display: grid;
    grid-template-columns: 16px 84px minmax(0, 1fr) auto;
    gap: 4px;
    align-items: center;
  }
  .n {
    font-size: 11px;
    color: var(--muted);
    text-align: right;
  }
  .note {
    font-size: 12px;
    color: var(--muted);
  }
  .fr {
    display: flex;
    gap: 4px;
    align-items: center;
    min-width: 0;
    font-size: 12px;
    color: var(--muted);
  }
  .fr input {
    flex: 1 1 0;
    min-width: 0;
  }
  .btns {
    display: flex;
    gap: 2px;
  }
  .mini {
    padding: 1px 6px;
    font-size: 11px;
  }
  .add-row {
    display: flex;
    gap: 4px;
  }
  .add {
    font-size: 12px;
    padding: 2px 8px;
  }
  .err {
    color: var(--err);
    font-size: 11px;
    padding-left: 92px;
  }
</style>
