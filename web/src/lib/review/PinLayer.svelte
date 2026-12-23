<script lang="ts">
// The pinned comments of a card as numbered bubbles over its picture, and
// the click that places one, as the Design stage has them (builder/Stage).
// Fills the box it is put in, which must be as large as the picture.
import type { Pin } from "../state/review.svelte";

let {
	pins,
	canvas,
	pinning = false,
	onpin,
	onselect,
}: {
	pins: Pin[];
	/** The card's size; pins are in its pixels. */
	canvas: { w: number; h: number };
	/** A click on the card places a pin. */
	pinning?: boolean;
	onpin?: (x: number, y: number) => void;
	onselect?: (id: string) => void;
} = $props();
</script>

{#if pinning}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="catch"
    role="button"
    tabindex="-1"
    aria-label="Place the pin here"
    data-testid="review-pin-catch"
    onclick={(e) => {
      const r = e.currentTarget.getBoundingClientRect();
      onpin?.(((e.clientX - r.left) / r.width) * canvas.w, ((e.clientY - r.top) / r.height) * canvas.h);
    }}></div>
{/if}
{#each pins as p (p.id)}
  <button
    class="pin"
    class:resolved={p.resolved}
    class:active={p.active}
    style:left="{(p.x / canvas.w) * 100}%"
    style:top="{(p.y / canvas.h) * 100}%"
    onclick={() => onselect?.(p.id)}
    data-testid="review-pin"
    title="Comment {p.n}{p.resolved ? ' (resolved)' : ''}"
    aria-label="Pin of comment {p.n}{p.resolved ? ' (resolved)' : ''}">{p.n}</button>
{/each}

<style>
  .catch {
    position: absolute;
    inset: 0;
    cursor: crosshair;
    background: color-mix(in srgb, var(--err) 8%, transparent);
  }
  .pin {
    position: absolute;
    transform: translate(-50%, -50%);
    width: 20px;
    height: 20px;
    padding: 0;
    border-radius: 50%;
    border: 2px solid #fff;
    background: var(--err);
    color: var(--on-status);
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    box-shadow: 0 1px 4px #0008;
    cursor: pointer;
  }
  .pin.resolved {
    background: #6b7280;
    color: #fff;
    opacity: 0.7;
    text-decoration: line-through;
  }
  .pin.active {
    outline: 2px solid var(--err);
    outline-offset: 2px;
  }
</style>
