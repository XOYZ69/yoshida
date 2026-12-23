<script lang="ts">
// The card in the source language and in the shown one, side by side or one
// above the other, or in every language at once (a grid; a click shows that
// language), rendered in the worker when the editor is idle and only while
// in view (renders.svelte.ts). What a language does to the card comes from
// its render and the source's: text that shrank more than in the source
// (the layout's sizes after auto-shrink) and problems the source does not
// have, such as text that does not fit.
import { untrack } from "svelte";
import { includedPaths } from "../components";
import type { Diagnostic, SetInfo, StringEntry } from "../engine";
import { type Files, textOf } from "../project";
import Icon, { type IconName } from "../ui/Icon.svelte";
import { type MenuItem, openMenu } from "../ui/overlay.svelte";
import {
	CAPTION,
	fitIn,
	inView,
	langState,
	type PreviewLayout,
	scaleFor,
	textsOfCard,
	tilesFor,
} from "./previewgrid";
import type { Ask, Pic } from "./renders.svelte";
import type { TranslateUi } from "./state.svelte";
import { readStringsOnce, stringsPath } from "./strings";

export type Shrunk = { id: string; from: number; to: number };
export type Fit = { shrunk: Shrunk[]; problems: Diagnostic[] };

let {
	ui,
	files,
	set,
	card,
	lang,
	source,
	targets,
	entries,
	idle,
	onfit,
	onpick,
}: {
	ui: TranslateUi;
	/** The project's files: a new map means a change. */
	files: Files;
	set: SetInfo | undefined;
	card: number;
	lang: string;
	source: string;
	targets: string[];
	/** Every text of the project, in any language. */
	entries: StringEntry[];
	/** Whether the editor is free for a render now. */
	idle: () => boolean;
	/** What the language does to the card, with the card it was rendered for (`set`, `card`, `lang`, card id joined by NUL). */
	onfit: (fit: Fit, files: Files, key: string) => void;
	onpick: (lang: string) => void;
} = $props();

const LAYOUTS: { id: PreviewLayout; icon: IconName; label: string }[] = [
	{ id: "side", icon: "view-side", label: "Side by side" },
	{ id: "stack", icon: "view-stack", label: "Source above the translation" },
	{ id: "grid", icon: "view-grid", label: "Every language in a grid" },
];

const info = $derived(set?.cards[card]);
/** The languages shown, the source first. */
const langs = $derived(
	ui.layout === "grid"
		? [source, ...targets.filter((t) => t === lang || !ui.gridOff.has(t))]
		: [source, lang],
);

// ------------------------------------------------------------ places

let w = $state(0);
let h = $state(0);
let top = $state(0);
let box: HTMLDivElement | undefined = $state();

const canvas = $derived.by(() => {
	const c = ui.renders.canvas.get(set?.name ?? "");
	return {
		w: info?.canvas?.width ?? c?.w ?? 750,
		h: info?.canvas?.height ?? c?.h ?? 1050,
	};
});
const tiles = $derived(
	tilesFor(ui.layout, langs.length, w, h, canvas.w, canvas.h),
);
const view = $derived(inView(tiles, langs.length, top, h));
const scale = $derived(scaleFor(fitIn(tiles, canvas.w, canvas.h).w, canvas.w));

// The language picked in the list comes into view.
$effect(() => {
	void lang;
	const t = tiles;
	untrack(() => {
		if (!box || !t.scrolls) return;
		const y = Math.floor(langs.indexOf(lang) / t.cols) * t.row;
		if (y < top) box.scrollTop = y;
		else if (y + t.row > top + h) box.scrollTop = y + t.row - h;
	});
});

// ------------------------------------------------------------ pictures

const askFor = (code: string): Ask => ({
	set: set?.name ?? "",
	card,
	id: info?.id ?? "",
	lang: code === source ? "" : code,
	scale,
	ownCanvas: !!(info?.canvas?.width || info?.canvas?.height),
});
$effect(() => {
	const r = ui.renders;
	const f = files;
	// The language worked on first, then its source to compare with, then the others in view.
	const order = [
		lang,
		source,
		...langs
			.slice(view.from, view.to + 1)
			.filter((c) => c !== lang && c !== source),
	];
	const asks = set && scale ? order.map(askFor) : [];
	untrack(() => r.want(asks, f, idle));
	return () => r.want([], f, idle);
});

type Shown = { pic: Pic | undefined; fresh: boolean };
/** The last picture drawn per language: another card's stays (dimmed) until the new one is there. */
let last = new Map<string, Pic>();
const pics = $derived.by(() => {
	const out = new Map<string, Shown>();
	const next = new Map<string, Pic>();
	for (const code of langs) {
		const got = ui.renders.get(askFor(code), files);
		const pic = got.pic ?? last.get(code);
		out.set(code, { pic, fresh: got.fresh });
		if (pic) next.set(code, pic);
	}
	last = next;
	return out;
});

type Drawing = { img: ImageData; w: number; h: number };
/**
 * Draws a picture into its canvas, shown at `w` × `h`. One much finer than
 * that (made for a larger panel) is made smaller here: the browser's own
 * scaling leaves holes in small text.
 */
function paint(c: HTMLCanvasElement, first: Drawing) {
	let was: Drawing | undefined;
	const draw = (d: Drawing) => {
		if (was && was.img === d.img && was.w === d.w && was.h === d.h) return;
		was = d;
		const { img } = d;
		const k = Math.min(
			1,
			(d.w * Math.max(2, window.devicePixelRatio || 1)) / img.width,
		);
		const ctx = c.getContext("2d");
		if (!ctx) return;
		if (k > 0.8) {
			c.width = img.width;
			c.height = img.height;
			ctx.putImageData(img, 0, 0);
			return;
		}
		const full = new OffscreenCanvas(img.width, img.height);
		full.getContext("2d")?.putImageData(img, 0, 0);
		c.width = Math.round(img.width * k);
		c.height = Math.round(img.height * k);
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(full, 0, 0, c.width, c.height);
	};
	draw(first);
	return { update: draw };
}

// ------------------------------------------------------------ what a language does to the card

/** Text layers drawn smaller in the language than in the source. */
function shrunkOf(a: Pic, b: Pic): Shrunk[] {
	const size = new Map<string, number>();
	for (const l of a.layout)
		if (l.size !== undefined)
			size.set(`${l.id}\u0000${l.instance ?? ""}`, l.size);
	const out: Shrunk[] = [];
	for (const l of b.layout) {
		if (l.size === undefined || !l.visible) continue;
		const from = size.get(`${l.id}\u0000${l.instance ?? ""}`);
		if (from !== undefined && l.size < from * 0.995)
			out.push({ id: l.id, from, to: l.size });
	}
	return out;
}

function problemsOf(a: Pic, b: Pic): Diagnostic[] {
	const k = (d: Diagnostic) => [d.code, d.file, d.path].join("\u0000");
	const before = new Set(a.diagnostics.map(k));
	// Problems of the strings file are the table's, not the card's.
	return b.diagnostics.filter(
		(d) =>
			d.severity !== "hint" && !d.file.startsWith("lang/") && !before.has(k(d)),
	);
}

const fits = $derived.by(() => {
	const out = new Map<string, Fit>();
	const a = pics.get(source);
	if (!a?.pic || !a.fresh) return out;
	for (const [code, b] of pics)
		if (code !== source && b.pic && b.fresh && !b.pic.failed)
			out.set(code, {
				shrunk: shrunkOf(a.pic, b.pic),
				problems: problemsOf(a.pic, b.pic),
			});
	return out;
});
$effect(() => {
	const fit = fits.get(lang);
	const key = [set?.name, card, lang, info?.id ?? ""].join("\u0000");
	const f = files;
	if (!fit) return;
	// Not in the effect itself: it changes the table's rows, and state set
	// while Svelte updates the page can leave a row with its old text.
	const timer = setTimeout(() => onfit(fit, f, key));
	return () => clearTimeout(timer);
});

// ------------------------------------------------------------ what is missing

const texts = $derived.by(() => {
	if (!set) return [];
	const read = (p: string) => {
		const d = files.get(p);
		return d && textOf(d);
	};
	let parts: string[] = [];
	try {
		parts = includedPaths(JSON.parse(read(set.design) ?? "{}"), read);
	} catch {
		// Not JSON: the problems panel says so.
	}
	return textsOfCard(entries, set.name, card, new Set([set.design, ...parts]));
});

type Note = { state: string; text: string; bad?: boolean; title: string };
/** What the caption says about a language: what falls back to the source, and what no longer fits. */
function noteOf(code: string): Note {
	if (code === source)
		return {
			state: "source",
			text: "source",
			title: "The language the cards are written in",
		};
	const s = langState(
		texts,
		readStringsOnce(code, files.get(stringsPath(code))),
	);
	const fit = fits.get(code);
	const title: string[] = [];
	let state = "complete";
	let text = "";
	if (s.error) {
		state = "unread";
		text = "strings not read";
		title.push(s.error);
	} else if (s.missing.length) {
		const all = s.missing.length === s.needed;
		state = all ? "fallback" : "missing";
		text = all ? `shows ${source}` : `${s.missing.length} missing`;
		title.push(
			`No string in ${code}, the ${source} text is drawn: ${s.missing
				.slice(0, 8)
				.map((e) => e.key.replace(/\.text$/, ""))
				.join(", ")}${s.missing.length > 8 ? "…" : ""}`,
		);
	} else title.push(`Every text of the card has a string in ${code}`);
	if (fit?.problems.length) {
		text += `${text ? " · " : ""}${fit.problems.length} problem${fit.problems.length > 1 ? "s" : ""}`;
		title.push(...fit.problems.map((d) => d.message));
	} else if (fit?.shrunk.length) {
		text += `${text ? " · " : ""}smaller text`;
		title.push(
			`Drawn smaller than in ${source}: ${fit.shrunk.map((x) => x.id).join(", ")}`,
		);
	}
	return {
		state,
		text,
		bad: !!fit?.problems.length || !!s.error,
		title: title.join("\n"),
	};
}

function setGrid(code: string, on: boolean) {
	const next = new Set(ui.gridOff);
	if (on) next.delete(code);
	else next.add(code);
	ui.gridOff = next;
}

/** Which languages the grid shows; the menu stays open for the next one. */
function pickLanguages(x: number, y: number) {
	const again = (f: () => void) => () => {
		f();
		pickLanguages(x, y);
	};
	const items: MenuItem[] = [
		{
			label: "All languages",
			disabled: !ui.gridOff.size,
			action: again(() => (ui.gridOff = new Set())),
		},
		{ separator: true },
		...targets.map((t) => ({
			label: t,
			detail: t === lang ? "being translated" : undefined,
			icon: t === lang || !ui.gridOff.has(t) ? ("check" as const) : undefined,
			disabled: t === lang,
			action: again(() => setGrid(t, ui.gridOff.has(t))),
		})),
	];
	openMenu(x, y, items);
}
</script>

<div class="head">
  <span class="id" title="{set?.name ?? ''} › {info?.id ?? ''}">{info?.id ?? ""}</span>
  {#if ui.layout === "grid" && targets.length > 1}
    <button class="langs" onclick={(e) => { const r = e.currentTarget.getBoundingClientRect(); pickLanguages(r.left, r.bottom + 2); }} title="Which languages the grid shows" aria-haspopup="menu" data-testid="preview-languages">{langs.length - 1} of {targets.length} languages</button>
  {/if}
  <span class="seg" role="radiogroup" aria-label="Preview layout">
    {#each LAYOUTS as l (l.id)}
      <button role="radio" aria-checked={ui.layout === l.id} class:on={ui.layout === l.id} onclick={() => ui.setLayout(l.id)} title={l.label} aria-label={l.label} data-testid="preview-layout-{l.id}"><Icon name={l.icon} /></button>
    {/each}
  </span>
</div>
<div class="pv" class:grid={ui.layout === "grid"} bind:clientWidth={w} bind:clientHeight={h} data-testid="translate-preview" data-layout={ui.layout}>
  <div class="tiles" class:scrolls={tiles.scrolls} bind:this={box} onscroll={(e) => (top = e.currentTarget.scrollTop)} style:grid-template-columns="repeat({tiles.cols}, minmax(0, 1fr))" style:grid-auto-rows="{tiles.row}px">
    {#each langs as code (code)}
      {@const s = pics.get(code)}
      {@const n = noteOf(code)}
      {#snippet tile()}
        <span class="cap" style:height="{CAPTION}px" title={n.title}><b>{code}</b><span class="note" class:bad={n.bad}>{n.text}</span></span>
        {#if s?.pic?.img}
          {@const img = s.pic.img}
          {@const z = fitIn(tiles, img.width, img.height)}
          <canvas use:paint={{ img, w: z.w, h: z.h }} class:old={!s.fresh} style:width="{z.w}px" style:height="{z.h}px" aria-label="The card in {code}" data-testid={code === source ? "preview-source" : code === lang ? "preview-target" : "preview-other"}></canvas>
        {:else}
          <span class="none">{s?.pic?.failed || "…"}</span>
        {/if}
      {/snippet}
      {#if ui.layout === "grid" && code !== source}
        <button class="tile" class:on={code === lang} aria-pressed={code === lang} onclick={() => onpick(code)} data-testid="preview-tile" data-lang={code} data-state={n.state}>{@render tile()}</button>
      {:else}
        <div class="tile" data-testid="preview-tile" data-lang={code} data-state={n.state}>{@render tile()}</div>
      {/if}
    {/each}
  </div>
</div>

<style>
  .head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 6px 0 10px;
    border-bottom: 1px solid var(--line);
  }
  .id {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--muted);
  }
  .langs {
    flex: none;
    height: 22px;
    padding: 0 6px;
    font-size: 12px;
  }
  .seg {
    display: inline-flex;
    flex: none;
  }
  .seg button {
    display: grid;
    place-items: center;
    width: 26px;
    height: 22px;
    padding: 0;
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
  .pv {
    flex: 1;
    min-height: 0;
    position: relative;
    background: repeating-conic-gradient(var(--check-a) 0 25%, var(--check-b) 0 50%) 0 0 / 16px 16px;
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
    height: auto;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: none;
    color: inherit;
    font: inherit;
  }
  button.tile:hover {
    box-shadow: inset 0 0 0 1px var(--line-strong, var(--muted));
  }
  button.tile.on {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  button.tile:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
  }
  .cap {
    flex: none;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    font-size: 11px;
    white-space: nowrap;
    min-width: 0;
  }
  .cap b {
    font-family: var(--mono);
    font-weight: 600;
  }
  .note {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--muted);
  }
  .note.bad {
    color: var(--err);
  }
  canvas {
    margin: auto;
    box-shadow: 0 1px 6px rgb(0 0 0 / 0.25);
    transition: opacity 0.12s;
  }
  /* Only a picture that takes a while to replace is dimmed. */
  canvas.old {
    opacity: 0.45;
    transition-delay: 0.3s;
  }
  .none {
    margin: auto;
    color: var(--muted);
    font-size: 12px;
  }
</style>
