<script lang="ts">
// The watch strip under the canvas: small real renders of several cards of
// the set, each under its id. A click makes a card the current one; the pin
// keeps a card in the strip. Why a card is there is in its tooltip
// (see ../watch.ts).

import type { Thumb } from "../state/watch.svelte";
import type { WatchPick } from "../watch";
import Icon from "./Icon.svelte";

let {
	picks,
	thumbs,
	current,
	height,
	width,
	aspect,
	stale,
	label,
	note = "",
	onpick,
	onpin,
}: {
	picks: WatchPick[];
	thumbs: Map<string, Thumb>;
	/** Index of the current card. */
	current: number;
	/** Thumbnail height in CSS px. */
	height: number;
	/** The widest a thumbnail gets in CSS px: a wider card is drawn less tall. */
	width: number;
	/** Width over height of the design's canvas, until a thumbnail is drawn. */
	aspect: number;
	stale: (id: string, index: number) => boolean;
	/** The card's name for its title: its id and the first text value. */
	label: (index: number) => string;
	/** Shown instead of the cards (a design with errors, a component on its own). */
	note?: string;
	onpick: (index: number) => void;
	onpin: (id: string) => void;
} = $props();

/** Draws a thumbnail's pixels into its canvas. */
function paint(canvas: HTMLCanvasElement, image: ImageData | null) {
	const draw = (img: ImageData | null) => {
		if (!img) return;
		canvas.width = img.width;
		canvas.height = img.height;
		canvas.getContext("2d")?.putImageData(img, 0, 0);
	};
	draw(image);
	return { update: draw };
}

/** A thumbnail's box: `height` tall, or less for a card wider than `width` allows. */
function boxOf(t: Thumb | undefined) {
	const a = t?.image ? t.image.width / t.image.height : aspect;
	const w = Math.min(width, height * (a > 0 ? a : 1));
	return {
		w: Math.round(w),
		h: Math.round(Math.min(height, w / (a > 0 ? a : 1))),
	};
}
</script>

<div class="watch" data-testid="watch-strip" role="list" aria-label="Watched cards">
	{#if note}
		<p class="note muted">{note}</p>
	{:else}
		{#each picks as p (p.id)}
			{@const t = thumbs.get(p.id)}
			{@const old = !t || stale(p.id, p.index)}
			{@const box = boxOf(t)}
			<div
				class="cell"
				role="listitem"
				class:current={p.index === current}
				data-card={p.id}
				style:max-width="{width}px"
			>
				<button
					class="thumb"
					class:old
					class:failed={t?.failed}
					style:width="{box.w}px"
					style:height="{box.h}px"
					style:margin-block="{(height - box.h) / 2}px"
					onclick={() => onpick(p.index)}
					title="{label(p.index)} — {p.reasons.join(', ')}{t?.message ? `\n${t.message}` : ''}"
					aria-label="Show card {p.id} ({p.reasons.join(', ')})"
					aria-current={p.index === current ? "true" : undefined}
					data-testid="watch-card"
				>
					{#if t?.image}
						<canvas use:paint={t.image}></canvas>
					{:else if t?.failed}
						<span class="fail">!</span>
					{/if}
					{#if t && (t.errors || t.warnings)}
						<span
							class="badge"
							class:err={t.errors > 0}
							data-testid="watch-problem"
							>{t.errors || t.warnings}</span
						>
					{/if}
				</button>
				<button
					class="watch-pin"
					class:on={p.pinned}
					onclick={() => onpin(p.id)}
					title={p.pinned ? "Unpin: let the strip pick its cards" : "Pin: keep this card in the strip"}
					aria-label="{p.pinned ? 'Unpin' : 'Pin'} card {p.id}"
					aria-pressed={p.pinned}
					data-testid="watch-pin"><Icon name="pin" /></button
				>
				<span class="id">{p.id}</span>
			</div>
		{/each}
	{/if}
</div>

<style>
	.watch {
		display: flex;
		gap: 8px;
		align-items: flex-start;
		padding: 6px 10px 4px;
		overflow-x: auto;
		overflow-y: hidden;
		border-top: 1px solid var(--line);
		background: var(--bg-bar);
		flex: none;
		scrollbar-width: thin;
	}
	.note {
		margin: 0;
		padding: 4px 0;
		font-size: 12px;
	}
	.cell {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		flex: none;
	}
	.thumb {
		all: unset;
		position: relative;
		box-sizing: border-box;
		display: grid;
		place-items: center;
		cursor: pointer;
		background: repeating-conic-gradient(var(--check-a) 0 25%, var(--check-b) 0 50%) 0 0 / 10px 10px;
		outline: 1px solid var(--line);
		border-radius: 2px;
		overflow: hidden;
	}
	.thumb canvas {
		width: 100%;
		height: 100%;
		display: block;
	}
	.thumb.old canvas {
		opacity: 0.55;
	}
	.thumb:hover {
		outline-color: var(--line-strong);
	}
	.thumb:focus-visible {
		outline: 2px solid var(--accent);
	}
	.current .thumb {
		outline: 2px solid var(--accent);
	}
	.thumb.failed {
		outline: 1px dashed var(--err);
	}
	.fail {
		color: var(--err);
		font-weight: 700;
	}
	.badge {
		position: absolute;
		left: 2px;
		bottom: 2px;
		min-width: 14px;
		padding: 0 3px;
		box-sizing: border-box;
		border-radius: 7px;
		font-size: 10px;
		line-height: 14px;
		text-align: center;
		color: var(--on-warn);
		background: var(--warn);
	}
	.badge::before {
		content: "▲ ";
		font-size: 8px;
	}
	.badge.err::before {
		content: "● ";
	}
	.badge.err {
		color: var(--on-status);
		background: var(--err);
	}
	.watch-pin {
		all: unset;
		position: absolute;
		top: 2px;
		right: 2px;
		width: 18px;
		height: 18px;
		display: grid;
		place-items: center;
		border-radius: 3px;
		color: var(--muted);
		background: var(--bg);
		opacity: 0;
		cursor: pointer;
	}
	.watch-pin :global(svg) {
		width: 12px;
		height: 12px;
	}
	.cell:hover .watch-pin,
	.watch-pin:focus-visible,
	.watch-pin.on {
		opacity: 1;
	}
	.watch-pin.on {
		color: var(--accent);
	}
	.watch-pin:focus-visible {
		outline: 2px solid var(--accent);
	}
	.id {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11px;
		line-height: 15px;
		color: var(--muted);
	}
	.current .id {
		color: var(--fg);
	}
	.muted {
		color: var(--muted);
	}
</style>
