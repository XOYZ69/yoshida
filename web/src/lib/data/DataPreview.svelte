<script lang="ts">
// The current card, rendered: the main preview's picture (the editor
// renders the current card after every change), fitted to the panel, so
// the Data stage needs no render of its own.

let {
	image,
	stale,
	label,
}: {
	image: ImageData | null;
	/** The picture is older than the card (it has errors, or a render is on its way). */
	stale: boolean;
	label: string;
} = $props();

let canvas: HTMLCanvasElement | undefined = $state();
let w = $state(0);
let h = $state(0);

const fit = $derived.by(() => {
	if (!image || !w || !h) return { w: 0, h: 0 };
	const k = Math.min((w - 16) / image.width, (h - 16) / image.height);
	return {
		w: Math.max(1, Math.floor(image.width * k)),
		h: Math.max(1, Math.floor(image.height * k)),
	};
});

$effect(() => {
	if (!canvas || !image) return;
	canvas.width = image.width;
	canvas.height = image.height;
	canvas.getContext("2d")?.putImageData(image, 0, 0);
});
</script>

<div class="pv" bind:clientWidth={w} bind:clientHeight={h} data-testid="data-preview">
  {#if image}
    <span class="pic" role="img" aria-label="Render of {label}"><canvas bind:this={canvas} class:stale style:width="{fit.w}px" style:height="{fit.h}px"></canvas></span>
  {:else}
    <p class="none">No picture yet{stale ? ': fix the errors to see the card' : ''}.</p>
  {/if}
</div>

<style>
  .pv {
    flex: 1;
    min-height: 0;
    display: grid;
    place-items: center;
    background: repeating-conic-gradient(var(--check-a) 0 25%, var(--check-b) 0 50%) 0 0 / 16px 16px;
    overflow: hidden;
  }
  .pic {
    display: contents;
  }
  canvas {
    box-shadow: 0 1px 6px rgb(0 0 0 / 0.25);
    image-rendering: auto;
  }
  .stale {
    opacity: 0.45;
  }
  .none {
    color: var(--muted);
    font-size: 12px;
    padding: 12px;
    text-align: center;
  }
</style>
