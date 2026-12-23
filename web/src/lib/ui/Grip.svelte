<script lang="ts">
// The corner of a floating window that resizes it: drag, arrow keys (Shift
// for bigger steps), double-click or Enter for the default size.
import { dragFrom } from "./drag";

let {
	size,
	onresize,
	onreset,
	ondone,
	widthOnly = false,
	centred = false,
}: {
	size: () => { w: number; h: number };
	onresize: (w: number, h: number) => void;
	onreset: () => void;
	ondone?: () => void;
	/** The height follows the content. */
	widthOnly?: boolean;
	/** The window stays in the middle, so its edge moves half as far. */
	centred?: boolean;
} = $props();

function down(e: PointerEvent) {
	const s = size();
	dragFrom(
		e,
		(dx, dy) => onresize(s.w + (centred ? 2 * dx : dx), s.h + dy),
		ondone,
	);
}

function reset() {
	onreset();
	ondone?.();
}

function key(e: KeyboardEvent) {
	const step = e.shiftKey ? 40 : 10;
	const by = {
		ArrowLeft: [-step, 0],
		ArrowRight: [step, 0],
		ArrowUp: [0, -step],
		ArrowDown: [0, step],
	}[e.key];
	if (!by && e.key !== "Enter") return;
	e.preventDefault();
	e.stopPropagation();
	if (!by) return reset();
	const s = size();
	onresize(s.w + by[0], s.h + by[1]);
	ondone?.();
}
</script>

<button type="button" class="grip" class:w={widthOnly} aria-label="Resize the window" title="Drag or use the arrow keys to resize, double-click to reset" onpointerdown={down} ondblclick={reset} onkeydown={key}></button>

<style>
  .grip {
    all: unset;
    position: absolute;
    right: 0;
    bottom: 0;
    z-index: 3;
    width: 16px;
    height: 16px;
    cursor: nwse-resize;
    touch-action: none;
    background: linear-gradient(135deg, transparent 50%, var(--muted) 50%, var(--muted) 56%, transparent 56%, transparent 70%, var(--muted) 70%, var(--muted) 76%, transparent 76%);
    opacity: 0.6;
  }
  .grip.w {
    cursor: ew-resize;
  }
  .grip:focus-visible {
    outline-offset: -2px;
    opacity: 1;
  }
</style>
