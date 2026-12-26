<script lang="ts">
// A card before (as approved) and after (as it renders now): side by side,
// as a swipe between the two, or with the changed pixels highlighted, plus
// the card values and design changes behind it.
import { keptWhere } from "../desktop";
import { changedShare, shortValue, type ValueChange } from "./diff";
import type { CardDiff, DiffMode } from "./state.svelte";

let {
	diff,
	mode,
	swipe = $bindable(0.5),
	onmode,
	onretry,
}: {
	diff: CardDiff | null;
	mode: DiffMode;
	swipe?: number;
	onmode: (m: DiffMode) => void;
	onretry: () => void;
} = $props();

// M goes through them (the digits switch stages).
const MODES: { id: DiffMode; label: string }[] = [
	{ id: "side", label: "Side by side" },
	{ id: "swipe", label: "Swipe" },
	{ id: "pixels", label: "Changed pixels" },
];

/** A load that takes this long offers to try again. */
const SLOW_MS = 4000;
let slow = $state(false);
$effect(() => {
	slow = false;
	if (diff && diff.state !== "loading") return;
	void diff?.for;
	const t = setTimeout(() => (slow = true), SLOW_MS);
	return () => clearTimeout(t);
});

let area = $state({ w: 0, h: 0 });
const ready = $derived(diff?.state === "ready" ? diff : null);

/** The size each picture is shown at: both fit, side by side or on top of each other. */
const fit = $derived.by(() => {
	if (!ready) return { w: 0, h: 0 };
	const w = Math.max(ready.before.width, ready.after.width);
	const h = Math.max(ready.before.height, ready.after.height);
	const cols = mode === "side" ? 2 : 1;
	const aw = (area.w - 24 - (cols - 1) * 16) / cols;
	const ah = area.h - 40;
	const k = Math.max(0.05, Math.min(aw / w, ah / h, 4));
	return { w: Math.floor(w * k), h: Math.floor(h * k) };
});

/** Draws `img` into the canvas it is put on. */
function paint(c: HTMLCanvasElement, img: ImageData) {
	const draw = (i: ImageData) => {
		c.width = i.width;
		c.height = i.height;
		c.getContext("2d")?.putImageData(i, 0, 0);
	};
	draw(img);
	return { update: draw };
}

function maskOf(d: NonNullable<typeof ready>) {
	return d.pixels
		? new ImageData(
				new Uint8ClampedArray(d.pixels.mask),
				d.after.width,
				d.after.height,
			)
		: null;
}
const mask = $derived(ready ? maskOf(ready) : null);
const when = (at: number) =>
	new Date(at).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});

let stage: HTMLDivElement | undefined = $state();
function drag(e: PointerEvent) {
	if (!stage || e.button !== 0) return;
	const r = stage.getBoundingClientRect();
	const move = (ev: PointerEvent) => {
		swipe = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
	};
	move(e);
	const up = () => {
		window.removeEventListener("pointermove", move);
		window.removeEventListener("pointerup", up);
	};
	window.addEventListener("pointermove", move);
	window.addEventListener("pointerup", up);
}
</script>

{#snippet changes(title: string, list: ValueChange[])}
  {#if list.length}
    <p><b>{title}</b></p>
    <ul>
      {#each list.slice(0, 12) as v}
        <li><code>{v.key}</code> {shortValue(v.before)} → {shortValue(v.after)}</li>
      {/each}
      {#if list.length > 12}<li class="meta">and {list.length - 12} more</li>{/if}
    </ul>
  {/if}
{/snippet}

<div class="diff" data-testid="review-diff" data-state={diff?.state ?? 'none'}>
  <div class="bar">
    <div class="seg" role="tablist" aria-label="How to compare">
      {#each MODES as m}
        <button role="tab" aria-selected={mode === m.id} class:on={mode === m.id} onclick={() => onmode(m.id)} title="{m.label} (M goes to the next way)" data-testid="review-diff-{m.id}">{m.label}</button>
      {/each}
    </div>
    {#if ready}
      <span class="sum" data-testid="review-diff-summary">
        {#if ready.pixels}
          {ready.pixels.changed ? `${ready.pixels.changed.toLocaleString('en')} pixels changed (${changedShare(ready.pixels)})` : 'No pixel changed'}
        {:else}
          The card's size changed: {ready.before.width} × {ready.before.height} → {ready.after.width} × {ready.after.height} px
        {/if}
      </span>
    {/if}
  </div>
  <div class="area" bind:clientWidth={area.w} bind:clientHeight={area.h}>
    {#if !diff || diff.state === 'loading'}
      <p class="msg">Loading the approved picture…{#if slow} <button class="link" onclick={onretry} data-testid="review-diff-retry">Try again</button>{/if}</p>
    {:else if diff.state === 'none'}
      <p class="msg" data-testid="review-diff-none">{diff.why}</p>
    {:else if diff.state === 'error'}
      <p class="msg err">Could not compare: {diff.why} <button class="link" onclick={onretry}>Try again</button></p>
    {:else if ready}
      {#if mode === 'side'}
        <div class="side">
          <figure>
            <canvas use:paint={ready.before} style:width="{fit.w}px" style:height="{fit.h}px" data-testid="review-diff-before"></canvas>
            <figcaption>Approved</figcaption>
          </figure>
          <figure>
            <canvas use:paint={ready.after} style:width="{fit.w}px" style:height="{fit.h}px" data-testid="review-diff-after"></canvas>
            <figcaption>Now</figcaption>
          </figure>
        </div>
      {:else if mode === 'swipe'}
        <figure>
          <div class="stack" bind:this={stage} style:width="{fit.w}px" style:height="{fit.h}px" onpointerdown={drag} role="presentation">
            <canvas use:paint={ready.after}></canvas>
            <canvas use:paint={ready.before} style:clip-path="inset(0 {(1 - swipe) * 100}% 0 0)"></canvas>
            <span class="line" style:left="{swipe * 100}%"></span>
          </div>
          <figcaption class="swipecap">
            <span>Approved</span>
            <input type="range" min="0" max="1" step="0.01" bind:value={swipe} aria-label="Approved on the left, now on the right" data-testid="review-swipe" />
            <span>Now</span>
          </figcaption>
        </figure>
      {:else}
        <figure>
          {#if mask}
            <div class="stack" style:width="{fit.w}px" style:height="{fit.h}px">
              <canvas class="dim" use:paint={ready.after}></canvas>
              <canvas use:paint={mask} data-testid="review-diff-mask"></canvas>
            </div>
            <figcaption>Changed pixels on the card as it is now</figcaption>
          {:else}
            <p class="msg">The pictures differ in size, so they cannot be compared pixel by pixel. Use side by side or swipe.</p>
          {/if}
        </figure>
      {/if}
    {/if}
  </div>
  {#if ready}
    <div class="why" data-testid="review-diff-why">
      <p class="meta">Approved picture kept {keptWhere()}, from {when(ready.picture.at)} · {ready.picture.width} × {ready.picture.height} px</p>
      {@render changes('Translations changed', ready.texts)}
      {@render changes('Card values changed', ready.values)}
      {#if ready.designChanged}
        <p><b>The design changed</b> (its file, a component it includes or the functions and fonts it imports).</p>
      {/if}
      {#if !ready.values.length && !ready.texts.length && !ready.designChanged}
        <p class="meta">Neither the card's values{ready.picture.lang ? ', its translations' : ''} nor its design changed since this picture; a renamed id, an image, a font or the date can still change the card.</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .diff {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 32px;
    padding: 0 10px;
    border-bottom: 1px solid var(--line);
    flex: none;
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
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }
  .area {
    flex: 1;
    min-height: 0;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: repeating-conic-gradient(var(--check-a) 0 25%, var(--check-b) 0 50%) 0 0 / 16px 16px;
  }
  .side {
    display: flex;
    gap: 16px;
  }
  figure {
    margin: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  figcaption {
    font-size: 11px;
    color: var(--muted);
    background: var(--bg);
    padding: 0 6px;
    border-radius: 4px;
  }
  .swipecap {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .swipecap input {
    width: 160px;
  }
  canvas {
    box-shadow: 0 1px 6px rgb(0 0 0 / 0.25);
    display: block;
  }
  .stack {
    position: relative;
    cursor: ew-resize;
    touch-action: none;
  }
  .stack canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .stack canvas + canvas {
    box-shadow: none;
  }
  .dim {
    opacity: 0.35;
    filter: grayscale(1);
  }
  .line {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: var(--accent);
    pointer-events: none;
  }
  .msg {
    max-width: 440px;
    padding: 12px 16px;
    font-size: 12px;
    line-height: 1.5;
    background: var(--bg);
    border-left: 3px solid var(--line-strong);
    color: var(--fg);
  }
  .msg.err {
    border-left-color: var(--err);
  }
  .why {
    flex: none;
    max-height: 30%;
    overflow: auto;
    border-top: 1px solid var(--line);
    padding: 6px 10px;
    font-size: 12px;
  }
  .why p {
    margin: 2px 0;
  }
  .why ul {
    margin: 2px 0 4px;
    padding-left: 18px;
  }
  .meta {
    color: var(--muted);
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
</style>
