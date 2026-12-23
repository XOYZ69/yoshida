<script lang="ts">
// The card in the source language and in the shown one, side by side (or
// only the language), rendered in the worker when the editor is idle. What
// the language does to the card comes from the two renders: text that
// shrank more than in the source (the layout's sizes after auto-shrink) and
// problems the source does not have, such as text that does not fit.
import type { Diagnostic, Engine, RenderResult } from "../engine";
import { renderClock } from "../engine";
import type { Files } from "../project";

export type Shrunk = { id: string; from: number; to: number };
export type Fit = { shrunk: Shrunk[]; problems: Diagnostic[] };

let {
	engine,
	files,
	set,
	card,
	cardId,
	lang,
	source,
	idle,
	only = false,
	onfit,
}: {
	engine: Engine;
	/** The project's files: a new map means a change, and new renders. */
	files: Files;
	set: string;
	card: number;
	cardId: string;
	lang: string;
	source: string;
	/** Whether the editor is free for a render now. */
	idle: () => boolean;
	/** Only the language, larger. */
	only?: boolean;
	/** What the language does to the card, with the card it was rendered for (`set`, `card`, `lang`, `cardId` joined by NUL). */
	onfit: (fit: Fit, files: Files, key: string) => void;
} = $props();

let left: HTMLCanvasElement | undefined = $state();
let right: HTMLCanvasElement | undefined = $state();
let w = $state(0);
let h = $state(0);
let pics = $state.raw<{ a: ImageData | null; b: ImageData | null; key: string } | null>(null);
let fit = $state.raw<Fit | null>(null);
let failed = $state("");
/** Canvas width of the set's cards, from the last render, to pick the scale. */
const widths = new Map<string, number>();

const toImage = (r: RenderResult) =>
	r.bin.length && r.width && r.height
		? new ImageData(new Uint8ClampedArray(r.bin.buffer as ArrayBuffer, r.bin.byteOffset, r.bin.length), r.width, r.height)
		: null;

/** Text layers drawn smaller in the language than in the source. */
function shrunkOf(a: RenderResult, b: RenderResult): Shrunk[] {
	const size = new Map<string, number>();
	for (const l of a.layout ?? []) if (l.size !== undefined) size.set(`${l.id}\u0000${l.instance ?? ""}`, l.size);
	const out: Shrunk[] = [];
	for (const l of b.layout ?? []) {
		if (l.size === undefined || !l.visible) continue;
		const from = size.get(`${l.id}\u0000${l.instance ?? ""}`);
		if (from !== undefined && l.size < from * 0.995) out.push({ id: l.id, from, to: l.size });
	}
	return out;
}

function problemsOf(a: RenderResult, b: RenderResult): Diagnostic[] {
	const k = (d: Diagnostic) => [d.code, d.file, d.path].join("\u0000");
	const before = new Set(a.diagnostics.map(k));
	// Problems of the strings file are the table's, not the card's.
	return b.diagnostics.filter((d) => d.severity !== "hint" && !d.file.startsWith("lang/") && !before.has(k(d)));
}

let gen = 0;
$effect(() => {
	const key = [set, card, lang, cardId].join("\u0000");
	const f = files;
	const space = only ? w : w / 2;
	if (!set || !lang || space < 10) return;
	const my = ++gen;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const run = async () => {
		if (my !== gen) return;
		if (!idle()) {
			timer = setTimeout(run, 120);
			return;
		}
		const cw = widths.get(set) ?? 750;
		// Twice the space shown, for a sharp picture on dense screens; never above full size.
		const scale = Math.min(1, Math.max(0.05, (space * 2) / cw));
		const clock = renderClock();
		const base = { set, card, ...clock, preview: true, format: "rgba" as const, layout: true, scale };
		try {
			const [a, b] = await Promise.all([engine.render(base), engine.render({ ...base, lang })]);
			if (my !== gen) return;
			if (a.canvas_width) widths.set(set, a.canvas_width);
			pics = { a: toImage(a), b: toImage(b), key };
			fit = { shrunk: shrunkOf(a, b), problems: problemsOf(a, b) };
			failed = "";
			onfit(fit, f, key);
		} catch (e) {
			if (my === gen) failed = (e as Error).message;
		}
	};
	timer = setTimeout(run, 60);
	return () => clearTimeout(timer);
});

function paint(c: HTMLCanvasElement | undefined, img: ImageData | null | undefined) {
	if (!c || !img) return;
	c.width = img.width;
	c.height = img.height;
	c.getContext("2d")?.putImageData(img, 0, 0);
}
$effect(() => paint(left, pics?.a));
$effect(() => paint(right, pics?.b));

/** The size a picture is shown at in its half (or all) of the panel. */
function sized(img: ImageData | null | undefined) {
	const space = (only ? w : w / 2) - 16;
	if (!img || space <= 0 || h <= 24) return { w: 0, h: 0 };
	const k = Math.min(space / img.width, (h - 28) / img.height);
	return { w: Math.max(1, Math.floor(img.width * k)), h: Math.max(1, Math.floor(img.height * k)) };
}
const sa = $derived(sized(pics?.a));
const sb = $derived(sized(pics?.b));
</script>

<div class="pv" class:only bind:clientWidth={w} bind:clientHeight={h} data-testid="translate-preview">
  {#if !only}
    <figure>
      <figcaption>{source}</figcaption>
      {#if pics?.a}<canvas bind:this={left} style:width="{sa.w}px" style:height="{sa.h}px" aria-label="The card in {source}" data-testid="preview-source"></canvas>{:else}<p class="none">…</p>{/if}
    </figure>
  {/if}
  <figure>
    <figcaption>{lang}</figcaption>
    {#if pics?.b}<canvas bind:this={right} style:width="{sb.w}px" style:height="{sb.h}px" aria-label="The card in {lang}" data-testid="preview-target"></canvas>{:else}<p class="none">{failed || '…'}</p>{/if}
  </figure>
</div>

<style>
  .pv {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    background: repeating-conic-gradient(var(--check-a) 0 25%, var(--check-b) 0 50%) 0 0 / 16px 16px;
    overflow: hidden;
  }
  .pv.only {
    grid-template-columns: 1fr;
  }
  figure {
    margin: 0;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    position: relative;
    padding-top: 18px;
  }
  figcaption {
    position: absolute;
    top: 3px;
    left: 6px;
    font-size: 11px;
    font-family: var(--mono);
    color: var(--muted);
  }
  canvas {
    box-shadow: 0 1px 6px rgb(0 0 0 / 0.25);
  }
  .none {
    color: var(--muted);
    font-size: 12px;
  }
</style>
