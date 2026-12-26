<script lang="ts">
// The jump palette (Ctrl+K): type to find a design, set, card, component,
// layer, file or command. Mounted only while open; focus goes back to
// where it was when it closes.

import { onDestroy, onMount } from "svelte";
import { type JumpItem, rankJump } from "../jump";

let {
	items,
	onpick,
	onclose,
	limit = 50,
}: {
	items: JumpItem[];
	/** `alt` is true for Ctrl/Cmd+Enter and Ctrl/Cmd+click. */
	onpick: (item: JumpItem, how: { alt: boolean }) => void;
	/** The palette wants to be unmounted (also called after a pick). */
	onclose: () => void;
	limit?: number;
} = $props();

const uid = $props.id();
// Read before the field takes the focus.
const before = document.activeElement as HTMLElement | null;

let query = $state("");
let active = $state(0);
let box: HTMLDivElement | undefined = $state();
let input: HTMLInputElement | undefined = $state();
let list: HTMLDivElement | undefined = $state();

const results = $derived(rankJump(query, items, limit));
// The items may change while the palette is open.
const at = $derived(Math.min(active, Math.max(0, results.length - 1)));

onMount(() => input?.focus());

function restore() {
	if (before?.isConnected) before.focus({ preventScroll: true });
}

onDestroy(() => {
	// Unmounted by the caller: only take the focus back if nobody else has it.
	const now = document.activeElement;
	if (!now || now === document.body || box?.contains(now)) restore();
});

function close() {
	restore();
	onclose();
}

function pick(item: JumpItem, alt: boolean) {
	close();
	// Last, so that what it focuses stays focused.
	onpick(item, { alt });
}

function move(to: number) {
	if (!results.length) return;
	active = (to + results.length) % results.length;
	list?.children[active]?.scrollIntoView({ block: "nearest" });
}

function onkeydown(e: KeyboardEvent) {
	const mod = e.ctrlKey || e.metaKey;
	// Keys typed here are not the editor's shortcuts.
	e.stopPropagation();
	if (e.isComposing) return;
	if (e.key === "ArrowDown") move(at + 1);
	else if (e.key === "ArrowUp") move(at - 1);
	else if (e.key === "PageDown") move(Math.min(results.length - 1, at + 10));
	else if (e.key === "PageUp") move(Math.max(0, at - 10));
	else if (e.key === "Enter") {
		if (results[at]) pick(results[at], mod);
	} else if (e.key === "Escape" || (mod && e.key.toLowerCase() === "k"))
		close();
	// The field is the only stop: the rows are reached with the arrows.
	else if (e.key !== "Tab") return;
	e.preventDefault();
}
</script>

<div class="backdrop" role="presentation" onpointerdown={(e) => e.target === e.currentTarget && (e.preventDefault(), close())}>
  <div bind:this={box} class="palette" role="dialog" aria-modal="true" aria-label="Go to" data-testid="jump-palette">
    <input
      bind:this={input}
      bind:value={query}
      type="text"
      role="combobox"
      aria-label="Go to"
      aria-expanded="true"
      aria-controls="{uid}-list"
      aria-autocomplete="list"
      aria-activedescendant={results.length ? `${uid}-${at}` : undefined}
      placeholder="Go to…   # cards   @ layers   / files   > commands"
      autocomplete="off"
      spellcheck="false"
      oninput={() => {
        active = 0;
        if (list) list.scrollTop = 0;
      }}
      {onkeydown} />
    <!-- A press on a row or the scrollbar keeps the focus in the field. -->
    <div bind:this={list} id="{uid}-list" class="list" role="listbox" tabindex="-1" aria-label="Results" onpointerdown={(e) => e.preventDefault()}>
      {#each results as item, i}
        <!-- The keys are handled on the field (aria-activedescendant). -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          id="{uid}-{i}"
          class="row"
          class:current={i === at}
          role="option"
          tabindex="-1"
          aria-selected={i === at}
          onpointermove={() => (active = i)}
          onclick={(e) => pick(item, e.ctrlKey || e.metaKey)}>
          <span class="label">{item.label}</span>
          <span class="detail">{item.detail ?? ''}</span>
          <span class="kind">{item.kind}</span>
        </div>
      {/each}
    </div>
    {#if !results.length}<p class="empty" role="status">Nothing matches.</p>{/if}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: rgba(10, 10, 15, 0.25);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: 10vh 8px 8px;
  }
  .palette {
    width: min(560px, 100%);
    max-height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35);
    overflow: hidden;
  }
  input {
    flex: none;
    font-size: 14px !important;
    padding: 9px 12px !important;
    border-width: 0 0 1px !important;
    border-radius: 0 !important;
    outline: none;
  }
  .list {
    min-height: 0;
    max-height: 360px;
    overflow: auto;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 24px;
    padding: 0 12px;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }
  .row.current {
    background: var(--sel);
  }
  .label,
  .detail {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .label {
    flex: 0 1 auto;
  }
  .detail {
    flex: 1 1 0;
    color: var(--muted);
    font-size: 12px;
  }
  .kind {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }
  .empty {
    margin: 0;
    padding: 10px 12px;
    color: var(--muted);
    font-size: 13px;
  }
</style>
