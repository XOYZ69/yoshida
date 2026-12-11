<script lang="ts">
// A gradient (`gradient` or `stroke.gradient`): type, angle and the stops,
// each a color and a position from 0 to 1 (both may be expressions), with a
// preview. Every change hands the whole gradient to `onchange`, one undo
// step each; `key` lets quick edits of one field become one step.
// Docs: site/content/docs/layer-rect.md#gradient.
import { isObj, type Json } from "../design";
import { HEX_COLOR } from "../hexcolor";
import ColorPicker from "../ui/ColorPicker.svelte";
import Select from "../ui/Select.svelte";
import ExprInput from "./ExprInput.svelte";
import Field from "./Field.svelte";
import {
	addStop,
	cssGradient,
	cssHex,
	GRADIENT_TYPES,
	hardStop,
	newGradient,
	outOfOrder,
	positions,
	removeStop,
	setStopAt,
	setStopColor,
	sortStops,
	stopsOf,
	typeOf,
	withAngle,
	withType,
} from "./gradient";

let {
	label,
	value,
	inherited = false,
	instead,
	color,
	numberParams = [],
	error = "",
	path,
	onchange,
}: {
	/** The field: `gradient` or `stroke.gradient`. */
	label: string;
	/** The gradient as the layer has it (extends included), or undefined. */
	value: Json | undefined;
	/** Set through `extends`, not on this layer. */
	inherited?: boolean;
	/** The field the gradient replaces: fill, color or stroke.color. */
	instead: string;
	/** The color a new gradient starts from. */
	color: Json | undefined;
	numberParams?: string[];
	error?: string;
	/** JSON pointer of the gradient in the design file, for live values. */
	path?: string;
	onchange: (v: Json | undefined, key?: string) => void;
} = $props();

const g = $derived(isObj(value) ? value : null);
const type = $derived(typeOf(g ?? undefined));
const stops = $derived(stopsOf(g ?? undefined));
const pos = $derived(positions(stops));
const unsorted = $derived(outOfOrder(stops));
const preview = $derived(cssGradient(g ?? undefined));

const angleTitle = $derived(
	type === "conic"
		? "Where the sweep starts: degrees clockwise from the top"
		: "Degrees clockwise: 0 runs left to right, 90 top to bottom",
);

const hexOfStop = (c: string) => (HEX_COLOR.test(c.trim()) ? cssHex(c) : null);
const posText = (p: number | null) =>
	p === null ? "" : String(Math.round(p * 1000) / 1000);
</script>

<div class="grad" class:inherited data-goto={label}>
  <div class="head">
    <span class="lbl" title="Blended colors instead of {instead}">{label}</span>
    {#if g}
      <span class="preview" title={type === 'linear' ? 'Preview' : `Preview (${type})`} aria-hidden="true"><span style:background={preview}></span></span>
      <button class="mini" title="Remove the gradient: {instead} is used again" aria-label="Remove {label}" onclick={() => onchange(undefined)}>×</button>
    {:else}
      <button class="add" title="Blend colors across the layer instead of {instead}" aria-label="Add {label}" onclick={() => onchange(newGradient(color))}>+ gradient</button>
    {/if}
  </div>
  {#if g}
    <div class="box">
      <div class="field-like">
        <span class="lbl">type</span>
        <Select
          value={type}
          label="{label} type"
          options={GRADIENT_TYPES.map((t) => ({ value: t, label: t, detail: t === 'linear' ? 'along a line' : t === 'radial' ? 'from the centre out' : 'around the centre' }))}
          onchange={(t) => onchange(withType(g, t as (typeof GRADIENT_TYPES)[number]), `${label}.type`)} />
      </div>
      {#if type !== 'radial'}
        <Field label="angle" kind="number" optional value={g.angle} fallback={0} title={angleTitle} bindings={numberParams} path={path ? `${path}/angle` : undefined} onchange={(v) => onchange(withAngle(g, v), `${label}.angle`)} />
      {/if}
      <div class="stops" role="list" aria-label="{label} stops">
        <div class="stop cols" aria-hidden="true">
          <span></span><span>color</span><span>at</span><span></span>
        </div>
        {#each stops as s, i}
          {@const hex = hexOfStop(s.color)}
          <div class="stop" role="listitem">
            <span class="n">{i + 1}</span>
            <span class="color">
              {#if hex}
                <ColorPicker value={hex} title="Pick the color of stop {i + 1}" onchange={(v) => onchange(setStopColor(g, i, v), `${label}.stops.${i}.color`)} />
              {:else}
                <span class="swatch expr" title="An expression: the color is known when the card is drawn">fx</span>
              {/if}
              <ExprInput value={s.color} mono label="{label} stop {i + 1} color" expect="color" path={path ? `${path}/stops/${i}` : undefined} oncommit={(v) => onchange(setStopColor(g, i, v), `${label}.stops.${i}.color`)} />
            </span>
            <ExprInput value={s.at === undefined ? '' : String(s.at)} mono placeholder={posText(pos[i])} label="{label} stop {i + 1} at" expect="number" oncommit={(v) => onchange(setStopAt(g, i, v), `${label}.stops.${i}.at`)} />
            <span class="btns">
              <button class="mini" title="Hard stop: add a copy of this stop at the same position, then change the color of one of them for a sharp edge" aria-label="Hard stop at stop {i + 1}" onclick={() => onchange(hardStop(g, i))}>⫶</button>
              <button class="mini" title={stops.length <= 2 ? 'A gradient needs two stops' : 'Remove stop'} aria-label="Remove stop {i + 1}" disabled={stops.length <= 2} onclick={() => onchange(removeStop(g, i))}>×</button>
            </span>
          </div>
        {/each}
      </div>
      <div class="add-row">
        <button class="add" aria-label="Add a stop to {label}" title="Add a stop in the widest gap, with the color the gradient has there" onclick={() => onchange(addStop(g))}>+ stop</button>
        {#if unsorted}
          <button class="add" aria-label="Sort the stops of {label}" title="The stops are drawn in the order of their positions; sort the list the same way" onclick={() => onchange(sortStops(g))}>Sort by position</button>
        {/if}
      </div>
    </div>
  {/if}
  {#if error}<div class="err">{error}</div>{/if}
</div>

<style>
  .grad {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .head {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr) auto;
    gap: 8px;
    align-items: center;
  }
  .head .add {
    grid-column: 2;
    justify-self: start;
  }
  .inherited .head .lbl::after {
    content: ' ↳';
    color: var(--accent);
  }
  .lbl {
    font-size: 12px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .preview {
    display: block;
    height: 18px;
    border: 1px solid var(--line);
    border-radius: 4px;
    overflow: hidden;
    background: repeating-conic-gradient(#c8c8c8 0 25%, #ffffff 0 50%) 0 0 / 10px 10px;
  }
  .preview > span {
    display: block;
    width: 100%;
    height: 100%;
  }
  .box {
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .field-like {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 8px;
    align-items: center;
  }
  .stops {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .stop {
    display: grid;
    grid-template-columns: 16px minmax(0, 1fr) 56px 48px;
    gap: 4px;
    align-items: center;
  }
  .stop.cols {
    font-size: 11px;
    color: var(--muted);
  }
  .n {
    font-size: 11px;
    color: var(--muted);
    text-align: right;
  }
  .color {
    display: flex;
    gap: 4px;
    align-items: center;
    min-width: 0;
  }
  .color > :global(.expr) {
    flex: 1 1 0;
    min-width: 0;
  }
  .swatch.expr {
    flex: none;
    width: 22px;
    height: 22px;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px dashed var(--line);
    border-radius: 4px;
    font-size: 10px;
    color: var(--muted);
    font-family: var(--mono);
  }
  .btns {
    display: flex;
    gap: 2px;
    justify-content: flex-end;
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
