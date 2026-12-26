<script lang="ts">
// The current card in one or more languages, side by side, each with its
// review under it when `review` is given: the Translate preview's tiles and
// renderer (translate/previewgrid.ts, renders.svelte.ts). Only the tiles in
// view are rendered.

import { type Snippet, untrack } from "svelte";
import type { SetInfo } from "../engine";
import type { Files } from "../project";
import { paint } from "../translate/paint";
import {
	CAPTION,
	fitIn,
	inView,
	scaleFor,
	tilesFor,
} from "../translate/previewgrid";
import type { Ask, LangRenders, Pic } from "../translate/renders.svelte";

let {
	renders,
	files,
	set,
	card,
	codes,
	source,
	selected,
	idle,
	onpick = undefined,
	review = undefined,
	reviewHeight = 170,
	over = undefined,
}: {
	renders: LangRenders;
	/** The project's files: a new map means a change. */
	files: Files;
	set: SetInfo | undefined;
	card: number;
	/** The languages shown. */
	codes: string[];
	source: string;
	selected: string;
	/** Whether the editor is free for a render now. */
	idle: () => boolean;
	onpick?: (code: string) => void;
	/** A language's review controls, under its picture. */
	review?: Snippet<[string]>;
	/** Height kept for the review under each card. */
	reviewHeight?: number;
	/** Drawn over a language's picture, in a box of its size, with the card's canvas size (the pins). */
	over?: Snippet<[string, { w: number; h: number }]>;
} = $props();

/** The narrowest column the review fits. */
const MIN_COL = 250;

const info = $derived(set?.cards[card]);
let w = $state(0);
let h = $state(0);
let top = $state(0);
let box: HTMLDivElement | undefined = $state();

const canvas = $derived.by(() => {
	const c = renders.canvas.get(set?.name ?? "");
	return {
		w: info?.canvas?.width ?? c?.w ?? 750,
		h: info?.canvas?.height ?? c?.h ?? 1050,
	};
});
const under = $derived(review ? reviewHeight : 0);
const tiles = $derived(
	tilesFor("grid", codes.length, w, h, canvas.w, canvas.h, {
		under,
		minCol: review ? MIN_COL : 0,
	}),
);
const view = $derived(inView(tiles, codes.length, top, h));
const scale = $derived(
	w && h ? scaleFor(fitIn(tiles, canvas.w, canvas.h).w, canvas.w) : 0,
);

const askFor = (code: string): Ask => ({
	set: set?.name ?? "",
	card,
	id: info?.id ?? "",
	lang: code === source ? "" : code,
	scale,
	ownCanvas: !!(info?.canvas?.width || info?.canvas?.height),
});

// The selected language first, then the others in view.
$effect(() => {
	const r = renders;
	const f = files;
	const seen = codes.slice(view.from, view.to + 1);
	const order = [
		...seen.filter((c) => c === selected),
		...seen.filter((c) => c !== selected),
	];
	const asks = info && set?.ok && scale ? order.map(askFor) : [];
	untrack(() => r.want(asks, f, idle));
	return () => r.want([], f, idle);
});

/** The last picture per language: another card's stays (dimmed) until the new one is there. */
let last = new Map<string, Pic>();
const pics = $derived.by(() => {
	const out = new Map<string, { pic: Pic | undefined; fresh: boolean }>();
	const next = new Map<string, Pic>();
	for (const code of codes) {
		const got = renders.get(askFor(code), files);
		const pic = got.pic ?? last.get(code);
		out.set(code, { pic, fresh: got.fresh });
		if (pic) next.set(code, pic);
	}
	last = next;
	return out;
});

// The language picked elsewhere (a key, the chooser) comes into view.
$effect(() => {
	const at = codes.indexOf(selected);
	const t = tiles;
	untrack(() => {
		if (!box || !t.scrolls || at < 0) return;
		const y = Math.floor(at / t.cols) * t.row;
		if (y < top) box.scrollTop = y;
		else if (y + t.row > top + h) box.scrollTop = y + t.row - h;
	});
});
</script>

<div class="langs" bind:clientWidth={w} bind:clientHeight={h}>
  <div class="tiles" class:scrolls={tiles.scrolls} bind:this={box} onscroll={(e) => (top = e.currentTarget.scrollTop)} style:grid-template-columns="repeat({tiles.cols}, minmax(0, 1fr))" style:grid-auto-rows="{tiles.row}px">
    {#each codes as code (code)}
      {@const s = pics.get(code)}
      {@const z = s?.pic?.img ? fitIn(tiles, s.pic.img.width, s.pic.img.height) : null}
      <!-- A click anywhere in a tile picks its language; the chooser in the bar and L do the same. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="tile" class:on={!!review && code === selected} onclick={() => onpick?.(code)} data-testid="review-lang-tile" data-lang={code} data-rendered={s?.fresh && s.pic?.img ? 'true' : 'false'}>
        {#if review}
          <span class="cap" style:height="{CAPTION}px"><b>{code}</b>{#if code === source}<span class="note">source</span>{/if}</span>
        {/if}
        <span class="pic" style:height="{Math.max(0, tiles.h)}px">
          {#if s?.pic?.img && z}
            <span class="card">
              <canvas use:paint={{ img: s.pic.img, w: z.w, h: z.h }} class:old={!s.fresh} style:width="{z.w}px" style:height="{z.h}px" aria-label="The card in {code}"></canvas>
              {#if over && s.fresh}{@render over(code, canvas)}{/if}
            </span>
          {:else}
            <span class="none">{set && !set.ok ? 'The design has errors' : s?.pic?.failed || '…'}</span>
          {/if}
        </span>
        {#if review}<div class="under">{@render review(code)}</div>{/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .langs {
    flex: 1;
    min-width: 0;
    min-height: 0;
    position: relative;
    overflow: hidden;
  }
  .tiles {
    position: absolute;
    inset: 0;
    display: grid;
    overflow: hidden;
  }
  .tiles.scrolls {
    overflow-y: auto;
  }
  .tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    min-height: 0;
  }
  .tile + .tile {
    box-shadow: -1px 0 0 var(--line);
  }
  .tile.on {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .cap {
    flex: none;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    font-size: 11px;
  }
  .cap b {
    font-family: var(--mono);
    font-weight: 600;
  }
  .note {
    color: var(--muted);
  }
  .pic {
    flex: none;
    display: flex;
    align-self: stretch;
    background: repeating-conic-gradient(var(--check-a) 0 25%, var(--check-b) 0 50%) 0 0 / 16px 16px;
    margin-top: 2px;
  }
  .card {
    position: relative;
    margin: auto;
  }
  canvas {
    display: block;
    box-shadow: 0 1px 6px rgb(0 0 0 / 0.25);
    transition: opacity 0.12s;
  }
  canvas.old {
    opacity: 0.45;
    transition-delay: 0.3s;
  }
  .none {
    margin: auto;
    color: var(--muted);
    font-size: 12px;
  }
  .under {
    flex: 1;
    min-height: 0;
    align-self: stretch;
    overflow: auto;
    padding: 0 8px 6px;
  }
</style>
