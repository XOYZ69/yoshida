<script lang="ts">
// A foldable category of the settings window.
import type { Snippet } from "svelte";
import Icon from "../ui/Icon.svelte";
import { settingsFolds } from "./state.svelte";

let {
	id,
	title,
	count,
	actions,
	children,
}: {
	id: string;
	title: string;
	count?: number;
	/** Buttons at the end of the heading. */
	actions?: Snippet;
	children: Snippet;
} = $props();

const open = $derived(!settingsFolds.shut(id));
</script>

<section data-testid="settings-cat-{id}">
  <div class="head">
    <h3><button type="button" aria-expanded={open} onclick={() => settingsFolds.toggle(id)}><Icon name={open ? 'chevron-down' : 'chevron-right'} />{title}{#if count !== undefined}<span class="count">{count}</span>{/if}</button></h3>
    {#if open}{@render actions?.()}{/if}
  </div>
  {#if open}<div class="in">{@render children()}</div>{/if}
</section>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding-right: 10px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
  }
  h3 {
    flex: 1;
    min-width: 0;
    height: 100%;
    margin: 0;
  }
  h3 button {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 100%;
    padding: 0 10px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    cursor: pointer;
  }
  h3 button :global(svg) {
    margin: 0;
  }
  h3 button:focus-visible {
    outline-offset: -2px !important;
  }
  .count {
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .in {
    padding: 8px 0 10px;
    border-bottom: 1px solid var(--line);
  }
</style>
