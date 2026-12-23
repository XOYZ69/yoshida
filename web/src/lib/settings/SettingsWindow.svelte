<script lang="ts">
// The settings window: "User" (this browser) and "Project" (yoshida.json,
// the same settings as the Project stage's).
import { onMount } from "svelte";
import type { Go } from "../projectstage/go";
import ProjectSettings from "../projectstage/Settings.svelte";
import type { Project } from "../state/project.svelte";
import type { Reviewer } from "../state/reviewer.svelte";
import FoldAll from "../ui/FoldAll.svelte";
import Window from "../ui/Window.svelte";
import {
	closeSettings,
	type SettingsTab,
	settingsFolds,
	settingsWindow,
} from "./state.svelte";
import UserSettings from "./UserSettings.svelte";

let {
	project,
	reviewer,
	text,
	write,
	go,
}: {
	project: Project;
	reviewer: Reviewer;
	text: (path: string) => string;
	write: (path: string, text: string, key?: string) => void;
	go: (to: Go) => void;
} = $props();

const TABS: { id: SettingsTab; label: string; title: string }[] = [
	{ id: "user", label: "User", title: "Yours, kept in this browser" },
	{ id: "project", label: "Project", title: "In the project's yoshida.json" },
];

let body: HTMLDivElement | undefined = $state();
/** The categories the tab shows, for collapse all. */
let ids = $state<string[]>([]);
$effect(() => {
	void settingsWindow.tab;
	void project.check;
	ids = [
		...(body?.querySelectorAll<HTMLElement>("[data-testid^=settings-cat-]") ??
			[]),
	].map((x) => (x.dataset.testid ?? "").slice("settings-cat-".length));
});

// Focus goes into the window, and back when it closes.
onMount(() => {
	const was = document.activeElement as HTMLElement | null;
	body
		?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
		?.focus();
	return () => was?.isConnected && was.focus();
});

/** Esc closes, also when nothing has the focus; an open list or dialog takes it first. */
function onescape(e: KeyboardEvent) {
	if (e.key !== "Escape") return;
	const at = document.activeElement as HTMLElement | null;
	if (at && at !== document.body && !at.closest(".win")?.contains(body ?? null))
		return;
	if (
		document.querySelector(
			'[aria-modal="true"], [role="menu"], .pop [role="listbox"]',
		)
	)
		return;
	e.preventDefault();
	e.stopPropagation();
	// A field being typed in keeps its value.
	at?.blur();
	closeSettings();
}

function ontabkey(e: KeyboardEvent) {
	if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
	e.preventDefault();
	e.stopPropagation();
	settingsWindow.tab = settingsWindow.tab === "user" ? "project" : "user";
	body
		?.querySelector<HTMLElement>(`[data-tab="${settingsWindow.tab}"]`)
		?.focus();
}
</script>

<svelte:window onkeydowncapture={onescape} />

<Window key="settings" title="Settings" width={720} height={560} minWidth={380} minHeight={220} onclose={closeSettings}>
  <div class="settings-win" bind:this={body} data-testid="settings-window">
    <div class="tabs">
      <div class="tablist" role="tablist" aria-label="Settings">
        {#each TABS as t (t.id)}
          <button role="tab" aria-selected={settingsWindow.tab === t.id} tabindex={settingsWindow.tab === t.id ? 0 : -1} class:on={settingsWindow.tab === t.id} title={t.title} data-tab={t.id} onclick={() => (settingsWindow.tab = t.id)} onkeydown={ontabkey} data-testid="settings-tab-{t.id}">{t.label}</button>
        {/each}
      </div>
      <span class="where">{settingsWindow.tab === 'user' ? 'Kept in this browser, for every project' : project.name}</span>
      <FoldAll folds={settingsFolds} {ids} what="categories" />
    </div>
    <div class="scroll" role="tabpanel" aria-label={settingsWindow.tab === 'user' ? 'User' : 'Project'}>
      {#if settingsWindow.tab === 'user'}
        <UserSettings {reviewer} />
      {:else if project.files.size}
        <ProjectSettings {project} {text} {write} {go} stacked />
      {:else}
        <p class="none">Open a project to change its settings.</p>
      {/if}
    </div>
  </div>
</Window>

<style>
  .settings-win {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    font-size: 12.5px;
  }
  .tabs {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 34px;
    padding: 0 10px 0 0;
    border-bottom: 1px solid var(--line);
  }
  .tablist {
    display: flex;
    height: 100%;
  }
  .tablist button {
    all: unset;
    box-sizing: border-box;
    height: 100%;
    padding: 0 16px;
    display: flex;
    align-items: center;
    font-size: 13px;
    color: var(--muted);
    border-bottom: 2px solid transparent;
    cursor: pointer;
  }
  .tablist button:hover {
    color: var(--fg);
  }
  .tablist button.on {
    color: var(--fg);
    font-weight: 600;
    border-bottom-color: var(--accent);
  }
  .tablist button:focus-visible {
    outline-offset: -3px !important;
  }
  .where {
    flex: 1;
    min-width: 0;
    text-align: right;
    font-size: 11.5px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .none {
    padding: 0 12px;
    color: var(--muted);
  }
</style>
