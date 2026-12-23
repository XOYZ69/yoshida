<script lang="ts">
// A floating window: drag the title bar to move it, the corner to resize
// it. Its place and size are remembered per `key` in this browser. With
// `fit`, its height follows its content (up to the window's bottom edge)
// and the corner only changes the width. The right and bottom edges resize
// too; double-click the corner for the default size.
import { type Snippet, untrack } from "svelte";
import { layoutResets } from "../state/layout.svelte";
import { dragFrom, loadPref, savePref } from "./drag";
import Grip from "./Grip.svelte";

let {
	key,
	title,
	width = 720,
	height = 520,
	minWidth = 320,
	minHeight = 200,
	fit = false,
	onclose,
	actions,
	children,
}: {
	key: string;
	title: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	/** Height follows the content instead of `height`. */
	fit?: boolean;
	onclose: () => void;
	actions?: Snippet;
	children: Snippet;
} = $props();

const vw = () => window.innerWidth;
const vh = () => window.innerHeight;
// Only the first values matter: the window keeps its own place and size afterwards.
// svelte-ignore state_referenced_locally
const saved = loadPref(`yoshida.window.${key}`, {
	x: -1,
	y: -1,
	w: width,
	h: height,
});
let w = $state(Math.min(saved.w, vw() - 16));
let h = $state(Math.min(saved.h, vh() - 16));
let x = $state(
	saved.x >= 0
		? saved.x
		: Math.max(8, (vw() - Math.min(saved.w, vw() - 16)) / 2),
);
let y = $state(
	saved.y >= 0
		? saved.y
		: Math.max(8, (vh() - Math.min(saved.h, vh() - 16)) / 3),
);
clamp();

function clamp() {
	w = Math.max(minWidth, Math.min(w, vw() - 8));
	h = Math.max(minHeight, Math.min(h, vh() - 8));
	x = Math.max(0, Math.min(x, vw() - Math.min(w, 120)));
	y = Math.max(0, Math.min(y, vh() - 40));
}

function remember() {
	savePref(`yoshida.window.${key}`, {
		x: Math.round(x),
		y: Math.round(y),
		w: Math.round(w),
		h: Math.round(h),
	});
}

function move(e: PointerEvent) {
	if ((e.target as HTMLElement).closest('button, input, [role="button"]'))
		return;
	const x0 = x;
	const y0 = y;
	dragFrom(
		e,
		(dx, dy) => {
			x = x0 + dx;
			y = y0 + dy;
			clamp();
		},
		remember,
	);
}

function sizeTo(nw: number, nh: number) {
	w = nw;
	if (!fit) h = nh;
	clamp();
}

/** Resizes from the right or the bottom edge. */
function edge(e: PointerEvent, axis: "x" | "y") {
	const w0 = w;
	const h0 = h;
	dragFrom(
		e,
		(dx, dy) => (axis === "x" ? sizeTo(w0 + dx, h0) : sizeTo(w0, h0 + dy)),
		remember,
	);
}

/** The default size, in the default place. */
function home() {
	w = Math.min(width, vw() - 16);
	h = Math.min(height, vh() - 16);
	x = Math.max(8, (vw() - w) / 2);
	y = Math.max(8, (vh() - h) / 3);
	clamp();
}

// "Reset layout" in the settings moves open windows back too.
let resets = layoutResets();
$effect(() => {
	const n = layoutResets();
	if (n === resets) return;
	resets = n;
	untrack(home);
});

function maximize() {
	if (w >= vw() - 40 && h >= vh() - 40) {
		w = width;
		h = height;
		x = (vw() - w) / 2;
		y = (vh() - h) / 3;
	} else {
		x = 8;
		y = 8;
		w = vw() - 16;
		h = vh() - 16;
	}
	clamp();
	remember();
}
</script>

<svelte:window onresize={clamp} />

<div class="win" role="dialog" aria-label={title} style:left="{x}px" style:top="{y}px" style:width="{w}px" style:height={fit ? undefined : `${h}px`} style:max-height={fit ? `calc(100vh - ${y + 8}px)` : undefined}>
  <div class="title" role="presentation" onpointerdown={move} ondblclick={maximize}>
    <span class="name">{title}</span>
    {@render actions?.()}
    <button class="x" title="Close (Esc)" aria-label="Close" onclick={onclose}>×</button>
  </div>
  <div class="body">{@render children()}</div>
  <div class="edge right" role="presentation" onpointerdown={(e) => edge(e, 'x')}></div>
  {#if !fit}<div class="edge bottom" role="presentation" onpointerdown={(e) => edge(e, 'y')}></div>{/if}
  <Grip size={() => ({ w, h })} widthOnly={fit} onresize={sizeTo} onreset={() => sizeTo(width, height)} ondone={remember} />
</div>

<style>
  .win {
    position: fixed;
    z-index: 900;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35);
    overflow: hidden;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px 6px 14px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
    cursor: move;
    user-select: none;
    touch-action: none;
  }
  .name {
    font-weight: 600;
    font-size: 13px;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .x {
    border: 0;
    background: none;
    font-size: 18px;
    line-height: 1;
    padding: 2px 8px;
    color: var(--muted);
  }
  .body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .edge {
    position: absolute;
    z-index: 2;
    touch-action: none;
  }
  .edge.right {
    inset: 0 0 16px auto;
    width: 4px;
    cursor: ew-resize;
  }
  .edge.bottom {
    inset: auto 16px 0 0;
    height: 4px;
    cursor: ns-resize;
  }
</style>
