<script lang="ts">
// The edge between a panel and what is beside it: drag, arrow keys,
// double-click to reset. The panel's size is remembered and clamped (see
// state/layout.svelte.ts). Put it between the two in a flex box, or give it
// a 1px grid track. The panel is the element before it, or the one after it
// with `after`.
import type { Panel } from "../state/layout.svelte";
import Splitter from "./Splitter.svelte";

let {
	panel,
	label,
	axis = "x",
	after = false,
}: {
	panel: Panel;
	/** What it sets, such as "Preview width". */
	label: string;
	axis?: "x" | "y";
	/** The panel is on the right of the edge, or below it. */
	after?: boolean;
} = $props();

let el: HTMLDivElement | undefined = $state();

/** The size drawn: a panel without a size of its own is measured. */
function size() {
	if (panel.px !== null) return panel.px;
	const side = after ? "nextElementSibling" : "previousElementSibling";
	const r = (el?.[side] ?? el?.parentElement?.[side])?.getBoundingClientRect();
	return Math.round((axis === "x" ? r?.width : r?.height) ?? 0);
}
</script>

<div class="edge {axis}" bind:this={el} data-panel={panel.name}>
  <Splitter {axis} sign={after ? -1 : 1} {label} {size} now={panel.px} min={panel.min} max={panel.max} onresize={panel.set} onreset={panel.reset} ondone={panel.save} />
</div>

<style>
  .edge {
    flex: none;
    min-width: 0;
    min-height: 0;
  }
  .x {
    width: 1px;
    height: 100%;
  }
  .y {
    width: 100%;
    height: 1px;
  }
</style>
