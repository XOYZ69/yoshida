<script lang="ts">
// The Components window: every component file of the project, sorted by
// name, with its params count and the files that include it. From here a
// component is edited on its own, included in the design being edited,
// renamed, duplicated, deleted or shown in the Files tab.
import { onMount } from "svelte";
import type { ComponentRow } from "../components";
import Icon from "../ui/Icon.svelte";
import Window from "../ui/Window.svelte";

let {
	rows,
	current = null,
	insertBlocker = () => "",
	onedit,
	oninsert,
	onrename,
	onduplicate,
	ondelete,
	onshow,
	onnew,
	onclose,
}: {
	rows: ComponentRow[];
	/** The component being edited on its own, if any. */
	current?: string | null;
	/** Why a component cannot be included in the design being edited, or "". */
	insertBlocker?: (path: string) => string;
	onedit: (path: string) => void;
	oninsert: (path: string) => void;
	onrename: (path: string) => void;
	onduplicate: (path: string) => void;
	ondelete: (path: string) => void;
	onshow: (path: string) => void;
	onnew: () => void;
	onclose: () => void;
} = $props();

let q = $state("");
let searchEl: HTMLInputElement | undefined = $state();
/** The row whose users are listed. */
let openUsers = $state<string | null>(null);

onMount(() => searchEl?.focus());

const shown = $derived.by(() => {
	const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
	return rows.filter((r) => {
		const t = `${r.name} ${r.path}`.toLowerCase();
		return terms.every((w) => t.includes(w));
	});
});

function searchKey(e: KeyboardEvent) {
	if (e.key !== "Escape") return;
	e.preventDefault();
	e.stopPropagation();
	if (q) q = "";
	else onclose();
}
</script>

<Window key="components" title="Components" width={640} height={480} minWidth={360} {onclose}>
  <div class="cw">
    <div class="bar">
      <input
        class="search"
        type="search"
        placeholder="Search name or path"
        aria-label="Search components"
        bind:value={q}
        bind:this={searchEl}
        onkeydown={searchKey}
      />
      <button onclick={onnew} title="Make an empty component file and open it"><Icon name="plus" /> New component…</button>
    </div>
    <div class="list" role="list" aria-label="Components">
      {#each shown as r (r.path)}
        {@const why = insertBlocker(r.path)}
        <div class="row" role="listitem" data-path={r.path} class:current={r.path === current}>
          <div class="head">
            <span class="icon"><Icon name="component" /></span>
            <span class="name">{r.name}</span>
            {#if r.unused}<span class="badge unused" title="No design or component includes it">unused</span>{/if}
            {#if !r.standalone}<span class="badge host" title="It uses names of the design that includes it, so it cannot be shown on its own">needs host</span>{/if}
          </div>
          <div class="meta">
            <span class="mono path" title={r.path}>{r.path}</span>
            <span>{r.params === 0 ? 'no params' : `${r.params} param${r.params === 1 ? '' : 's'}`}</span>
            {#if r.usedBy.length}
              <button class="link users" aria-expanded={openUsers === r.path} onclick={() => (openUsers = openUsers === r.path ? null : r.path)}>used by {r.usedBy.length}</button>
            {/if}
          </div>
          {#if openUsers === r.path}
            <ul class="users-list mono">
              {#each r.usedBy as u}<li>{u}</li>{/each}
            </ul>
          {/if}
          <div class="actions">
            <button onclick={() => onedit(r.path)} title="Edit the component on its own">Edit</button>
            <button disabled={!!why} onclick={() => oninsert(r.path)} title={why ? `Cannot insert: ${why}` : 'Include it in the design being edited'}>Insert</button>
            <button onclick={() => onrename(r.path)} title="Change its name; the file moves to match">Rename…</button>
            <button onclick={() => onduplicate(r.path)} title="A copy of the file, next to it">Duplicate</button>
            <button onclick={() => ondelete(r.path)} title="Delete the file">Delete…</button>
            <button onclick={() => onshow(r.path)} title="Show the file in the Files tab">Show in Files</button>
          </div>
        </div>
      {:else}
        <p class="none">
          {#if rows.length}No match{:else}No components yet. Make one with <strong>New component…</strong>, or right-click a group and choose <strong>Extract to component…</strong>.{/if}
        </p>
      {/each}
    </div>
  </div>
</Window>

<style>
  .cw {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    font-size: 12px;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    min-height: var(--bar-h);
    box-sizing: border-box;
    padding: 6px 10px;
    border-bottom: 1px solid var(--line);
  }
  .search {
    flex: 1 1 180px;
    min-width: 0;
    height: var(--ctl-h);
    box-sizing: border-box;
  }
  .bar button {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  .row {
    padding: 8px 12px;
    border-bottom: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .row.current {
    background: var(--hover);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .icon {
    display: inline-flex;
    color: var(--component);
  }
  .name {
    font-size: 13px;
    font-weight: 600;
  }
  .badge {
    padding: 0 6px;
    border-radius: 8px;
    border: 1px solid var(--line);
    font-size: 11px;
    color: var(--muted);
  }
  .badge.host {
    border-color: var(--warn);
    color: var(--warn-text);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    color: var(--muted);
  }
  .path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .link {
    all: unset;
    cursor: pointer;
    color: var(--accent);
    text-decoration: underline;
  }
  .users-list {
    margin: 0;
    padding: 4px 0 2px 18px;
    color: var(--fg);
    font-size: 11px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .actions button {
    padding: 2px 8px;
    font-size: 12px;
  }
  .none {
    margin: 24px 14px;
    color: var(--muted);
    text-align: center;
  }
</style>
