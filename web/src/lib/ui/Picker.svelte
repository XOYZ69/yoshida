<script lang="ts">
// The toolbar pickers' shell, one joined control: CAPTION | previous |
// position name ▾ | next, with a popup under it (a search list and links
// at its foot). The Set and Card pickers are both this.

import type { Snippet } from "svelte";
import Icon, { type IconName } from "./Icon.svelte";
import { placeNear } from "./overlay.svelte";

let {
	caption,
	label,
	title,
	noun,
	index,
	count,
	onstep,
	disabled = false,
	busy = false,
	testid = undefined,
	height,
	current,
	list,
	links = [],
	onshow = undefined,
}: {
	caption: string;
	/** Accessible name of the whole control. */
	label: string;
	/** Tooltip of the middle button. */
	title: string;
	/** "card", "set": names the step buttons. */
	noun: string;
	/** Position of what is shown, of `count`; -1 when it is not among them. */
	index: number;
	count: number;
	onstep: (i: number) => void;
	disabled?: boolean;
	/** The pick is still being applied: a spinner. */
	busy?: boolean;
	testid?: string;
	/** The list's height in px with every row, for its first size. */
	height: number;
	/** What the middle button shows. */
	current: Snippet;
	/** The popup's list; `close` gives the focus back to the button. */
	list: Snippet<[close: () => void]>;
	links?: { label: string; icon?: IconName; action: () => void }[];
	/** The popup is about to open. */
	onshow?: () => void;
} = $props();

let open = $state(false);
let button: HTMLButtonElement | undefined = $state();
let pop: HTMLDivElement | undefined = $state();
let pos = $state({ left: 0, top: 0 });

function show() {
	if (!button) return;
	const p = placeNear(button.getBoundingClientRect(), 360, 380);
	pos = { left: p.left, top: p.top };
	onshow?.();
	open = true;
}

function close() {
	open = false;
	button?.focus();
}
</script>

<svelte:window
  onpointerdowncapture={(e) => {
    if (open && !pop?.contains(e.target as Node) && !button?.contains(e.target as Node)) open = false;
  }} />

<div class="picker" class:open role="group" aria-label={label}>
  <span class="cap" aria-hidden="true">{caption}</span>
  <button class="step" title="Previous {noun}" disabled={disabled || index <= 0} onclick={() => onstep(index - 1)}>‹</button>
  <button bind:this={button} class="current" {disabled} aria-haspopup="listbox" aria-expanded={open} {title} data-testid={testid} onclick={() => (open ? (open = false) : show())}>
    {@render current()}
    {#if busy}
      <span class="busy" aria-hidden="true"></span>
    {:else}
      <svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" /></svg>
    {/if}
  </button>
  <button class="step" title="Next {noun}" disabled={disabled || index < 0 || index >= count - 1} onclick={() => onstep(index + 1)}>›</button>
</div>

{#if open}
  <!-- Escape from a link at the foot closes it too. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div bind:this={pop} class="pop" style:left="{pos.left}px" style:top="{pos.top}px" onkeydown={(e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    }}>
    <div class="list" style:height="{Math.min(360, Math.max(80, height + 48))}px">
      {@render list(close)}
    </div>
    {#if links.length}
      <div class="foot">
        {#each links as l (l.label)}
          <button onclick={() => ((open = false), l.action())}>{#if l.icon}<Icon name={l.icon} />{/if} {l.label}</button>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<style>
  .picker {
    display: inline-flex;
    align-items: stretch;
    height: var(--ctl-h);
    box-sizing: border-box;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg);
    overflow: hidden;
    transition: border-color 0.12s;
  }
  .picker:hover {
    border-color: color-mix(in srgb, var(--fg) 28%, var(--line));
  }
  .picker.open {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .picker > button {
    border: 0;
    border-radius: 0;
    background: none;
    display: inline-flex;
    align-items: center;
  }
  .picker > button:hover:not(:disabled) {
    background: var(--hover);
  }
  .step {
    width: 26px;
    justify-content: center;
    padding: 0;
    font-size: 15px;
    color: var(--muted);
  }
  .picker > .current {
    gap: 8px;
    min-width: 150px;
    padding: 0 10px;
    border-left: 1px solid var(--line);
    border-right: 1px solid var(--line);
  }
  .cap {
    flex: none;
    display: flex;
    align-items: center;
    padding: 0 8px 0 10px;
    border-right: 1px solid var(--line);
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    background: var(--bg);
  }
  /* Position sits right after the caption and never shrinks out of view;
     the name takes the remaining room and truncates. */
  .current :global(.of) {
    flex: none;
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .current :global(.id) {
    flex: 1 1 auto;
    min-width: 0;
    max-width: 140px;
    font-family: var(--mono);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* In a narrow toolbar both pickers give up padding, so that they and the
     view switch stay on one row. */
  @container (max-width: 820px) {
    .picker > .current {
      min-width: 110px;
      gap: 6px;
      padding: 0 6px;
    }
    .current :global(.id) {
      max-width: 100px;
    }
    .step {
      width: 22px;
    }
    .cap {
      padding: 0 6px;
    }
  }
  svg {
    flex: none;
    width: 10px;
    height: 6px;
    margin-left: auto;
    color: var(--muted);
    transition: transform 0.15s;
  }
  .open svg {
    transform: rotate(180deg);
    color: var(--accent);
  }
  .busy {
    flex: none;
    width: 10px;
    height: 10px;
    margin-left: auto;
    box-sizing: border-box;
    border: 2px solid var(--line);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: picker-spin 0.8s linear infinite;
  }
  @keyframes picker-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .busy {
      animation: none;
    }
  }
  .list {
    min-height: 80px;
    display: flex;
    flex-direction: column;
  }
  .foot {
    display: flex;
    border-top: 1px solid var(--line);
    background: var(--bg-bar);
  }
  .foot button {
    flex: 1 1 auto;
    border: 0;
    border-radius: 0;
    background: none;
    font-size: 12px;
    padding: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    white-space: nowrap;
  }
  .foot button:hover {
    background: var(--hover);
  }
  .foot button + button {
    border-left: 1px solid var(--line);
  }
  .foot :global(svg) {
    margin: 0;
  }
  /* The corner grip resizes the list (CSS resize, themed by the browser). */
  .pop {
    resize: both;
    min-width: 260px;
    min-height: 140px;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px);
    display: flex;
    flex-direction: column;
    position: fixed;
    z-index: 950;
    width: 360px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: var(--shadow-pop);
    overflow: hidden;
  }
</style>
