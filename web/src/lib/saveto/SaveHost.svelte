<script lang="ts">
// The two things saving a file shows: the choice of a folder for the
// exports of a linked project, and the line that says where a file went.
import { isDesktop } from "../desktop.ts";
import Icon from "../ui/Icon.svelte";
import { saver } from "./saver.svelte";

const c = $derived(saver.chooser);
const n = $derived(saver.notice);
let remember = $state(true);
let box: HTMLDivElement | undefined = $state();
let own: HTMLButtonElement | undefined = $state();
let held = $state(false);

const asking = $derived(!!c);
$effect(() => {
	if (!asking) return;
	remember = true;
	own?.focus();
});

// The line goes after a while (sooner with nothing to do in it), not while the
// pointer or the focus is on it.
$effect(() => {
	if (!n || held) return;
	const id = n.id;
	const timer = setTimeout(
		() => {
			if (saver.notice?.id === id) saver.notice = null;
		},
		n.reveal || n.change ? 12_000 : 5_000,
	);
	return () => clearTimeout(timer);
});

function dismiss() {
	held = false;
	saver.notice = null;
}

function onkeydown(e: KeyboardEvent) {
	if (!c) return;
	// Nothing behind the window reacts to keys.
	e.stopPropagation();
	if (e.key === "Escape") {
		e.preventDefault();
		c.cancel();
	} else if (e.key === "Tab" && box) {
		const list = [...box.querySelectorAll<HTMLElement>("button, input")];
		const i = list.indexOf(document.activeElement as HTMLElement);
		e.preventDefault();
		list[(i + (e.shiftKey ? list.length - 1 : 1)) % list.length]?.focus();
	}
}
</script>

<svelte:window onkeydowncapture={onkeydown} />

{#if c}
  <div class="backdrop" role="presentation" onpointerdown={(e) => e.target === e.currentTarget && c.cancel()}>
    <div bind:this={box} class="dialog" role="dialog" aria-modal="true" aria-labelledby="saveto-title" data-testid="save-chooser">
      <h2 id="saveto-title">Folder for this project's exports</h2>
      {#if c.note}<p class="note" role="alert">{c.note}</p>{/if}
      <button bind:this={own} class="choice" onclick={() => c.pick("own", c.change || remember)} data-testid="save-own">
        <Icon name="folder" /><b>In the project folder</b><span class="path">{c.own}</span>
      </button>
      <button class="choice" onclick={() => c.pick("other", c.change || remember)} data-testid="save-other">
        <Icon name="folder" /><b>Another folder…</b>
      </button>
      <div class="foot">
        {#if !c.change}<label><input type="checkbox" bind:checked={remember} data-testid="save-remember" /> Remember for this project</label>{/if}
        <button class="ghost" onclick={c.cancel}>Cancel</button>
      </div>
    </div>
  </div>
{/if}

{#if n}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="saved-note" role="status" data-testid="save-notice" onpointerenter={() => (held = true)} onpointerleave={() => (held = false)} onfocusin={() => (held = true)} onfocusout={() => (held = false)}>
    {#if n.where}
      <span class="where">Saved {n.where}</span>
    {:else}
      <span class="where">{n.name} went to {isDesktop() ? "the downloads folder" : "this browser's downloads"}</span>
    {/if}
    {#if n.reveal}<button onclick={saver.reveal} data-testid="save-reveal">Open folder</button>{/if}
    {#if n.change}<button onclick={saver.change} title="Choose another folder for the next exports" data-testid="save-change">Change…</button>{/if}
    <button class="x" aria-label="Close" title="Close" onclick={dismiss}><Icon name="close" /></button>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 1100;
    background: rgba(10, 10, 15, 0.45);
    display: grid;
    place-items: center;
  }
  .dialog {
    width: min(440px, calc(100vw - 32px));
    box-sizing: border-box;
    display: grid;
    gap: 8px;
    padding: 16px;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35);
    font-size: 13px;
  }
  h2 {
    margin: 0 0 4px;
    font-size: 15px;
    font-weight: 600;
  }
  .note {
    margin: 0;
    color: var(--warn-text);
    overflow-wrap: anywhere;
  }
  .choice {
    display: grid;
    grid-template-columns: 16px minmax(0, 1fr);
    align-items: center;
    gap: 2px 8px;
    padding: 8px 10px;
    text-align: left;
  }
  .choice b {
    font-weight: 500;
  }
  .path {
    grid-column: 2;
    color: var(--muted);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .foot {
    display: flex;
    align-items: center;
    margin-top: 4px;
  }
  .foot label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .foot .ghost {
    margin-left: auto;
  }
  .saved-note {
    position: fixed;
    left: 50%;
    bottom: 36px;
    translate: -50%;
    z-index: 900;
    display: flex;
    align-items: center;
    gap: 6px;
    max-width: min(760px, calc(100vw - 32px));
    box-sizing: border-box;
    padding: 6px 6px 6px 12px;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    box-shadow: 0 8px 28px rgb(0 0 0 / 0.22);
    font-size: 13px;
  }
  .where {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .saved-note button {
    flex: none;
  }
  .x {
    display: inline-flex;
    padding: 4px;
    border-color: transparent;
    background: none;
  }
</style>
