<script lang="ts">
// The Project stage: what is still to do in every design and set, the
// project's size and render cost, and its settings (yoshida.json). Every
// entry leads to the stage and place that fixes it.
import BackupPanel from "../backup/BackupPanel.svelte";
import type { Backups } from "../backup/state.svelte";
import { MANIFEST, textOf } from "../project";
import { statusOf } from "../qa";
import { setLabelByName } from "../settings/state.svelte";
import type { Project } from "../state/project.svelte";
import type { Review } from "../state/review.svelte";
import type { ProjectMeta } from "../store";
import { overlay } from "../ui/overlay.svelte";
import type { Go } from "./go";
import { manifestSetName, readManifest } from "./manifest";
import Overview from "./Overview.svelte";
import Settings from "./Settings.svelte";
import Stats from "./Stats.svelte";
import type { ProjectStageUi, Section } from "./state.svelte";
import { projectTodo, todoLine } from "./todo";

let {
	project,
	review,
	ui,
	text,
	write,
	undo,
	redo,
	go,
	backups,
	saved = [],
}: {
	project: Project;
	review: Review;
	ui: ProjectStageUi;
	text: (path: string) => string;
	write: (path: string, text: string, key?: string) => void;
	/** Undo and redo return the files they put back. */
	undo: () => string[] | undefined;
	redo: () => string[] | undefined;
	go: (to: Go) => void;
	/** Backups and snapshots; without it the section is not offered. */
	backups?: Backups;
	/** Projects saved in this browser. */
	saved?: readonly ProjectMeta[];
} = $props();

// Ctrl+Z and Ctrl+Y (Ctrl+Shift+Z) outside text fields, as in the other
// stages; a text field keeps its own undo.
function onkey(e: KeyboardEvent) {
	if (e.defaultPrevented || overlay.dialog || overlay.menu) return;
	if (
		document.querySelector(
			'[aria-modal="true"], [role="menu"], [role="listbox"]',
		)
	)
		return;
	const t = e.target as HTMLElement | null;
	if (t?.closest("input, textarea, select, [contenteditable]")) return;
	const k = e.key.toLowerCase();
	if (!(e.ctrlKey || e.metaKey) || e.altKey || (k !== "z" && k !== "y")) return;
	e.preventDefault();
	const again = k === "y" || e.shiftKey;
	const paths = again ? redo() : undo();
	project.say(
		paths?.length
			? `${again ? "Redid" : "Undid"} a change to ${paths.join(", ")}.`
			: `Nothing to ${again ? "redo" : "undo"}.`,
	);
}

const manifestNames = $derived.by(() => {
	const d = project.files.get(MANIFEST);
	const r = readManifest(d ? textOf(d) : undefined);
	const sets = r.doc?.sets;
	return Array.isArray(sets) ? sets.map((s, i) => manifestSetName(s, i)) : [];
});

/** Review status of each card, from the review state the editor already keeps. */
const statusesBySet = $derived.by(() => {
	const m = new Map<string, ReturnType<typeof statusOf>[]>();
	project.sets.forEach((s, i) => {
		const rs = review.sets[i];
		const entries = rs ? review.doc.cards[rs.key] : undefined;
		m.set(
			s.name,
			s.cards.map((c, ci) =>
				statusOf(entries?.[c.id], rs?.cards[ci]?.hash ?? ""),
			),
		);
	});
	return m;
});

const todo = $derived.by(() => {
	const files = project.files;
	return projectTodo({
		sets: project.sets,
		diagnostics: project.check?.diagnostics ?? [],
		checks: ui.cardChecks(files),
		statuses: (s) => statusesBySet.get(s.name) ?? [],
		has: (p) => files.has(p),
		paths: () => [...files.keys()],
		read: (p) => {
			const d = files.get(p);
			return d ? textOf(d) : undefined;
		},
		manifestSets: manifestNames,
	});
});

const SECTIONS: { id: Section; label: string }[] = [
	{ id: "overview", label: "Overview" },
	{ id: "stats", label: "Stats" },
	{ id: "settings", label: "Settings" },
	{ id: "backup", label: "Backup" },
];

const checkable = $derived(
	project.sets.filter((s) => s.ok && s.cards.length).map((s) => s.name),
);
const n = (k: number) => k.toLocaleString("en");
</script>

<svelte:window onkeydown={onkey} />

<section class="pstage" data-testid="stage-project" aria-label="Project">
  <div class="bar">
    <div class="seg" role="tablist" aria-label="Project section">
      {#each SECTIONS.filter((x) => x.id !== 'backup' || backups) as s}
        <button role="tab" aria-selected={ui.section === s.id} class:on={ui.section === s.id} onclick={() => ui.setSection(s.id)} data-testid="project-section-{s.id}">{s.label}</button>
      {/each}
    </div>
    {#if ui.section === 'overview'}
      <span class="sum" data-testid="project-summary" title={todoLine(todo)}>
        <span>{todo.designs.length} design{todo.designs.length === 1 ? '' : 's'} · {todo.sets} set{todo.sets === 1 ? '' : 's'} · {n(todo.cards)} card{todo.cards === 1 ? '' : 's'}</span>
        <span class="c err" class:zero={!todo.counts.errors}>● {n(todo.counts.errors)} error{todo.counts.errors === 1 ? '' : 's'}</span>
        <span class="c warn" class:zero={!todo.counts.warnings}>▲ {n(todo.counts.warnings)} warning{todo.counts.warnings === 1 ? '' : 's'}</span>
        {#if todo.missingCount}<span class="c err">{n(todo.missingCount)} missing</span>{/if}
        {#if todo.emptyCount}<span class="c warn">{n(todo.emptyCount)} empty</span>{/if}
        <span class="c" title="Approved cards">{n(todo.qa.approved)}/{n(todo.cards)} approved</span>
      </span>
      <span class="spacer"></span>
      <input class="filter" type="search" placeholder="Filter designs and sets" aria-label="Filter designs and sets" value={ui.filter} oninput={(e) => (ui.filter = e.currentTarget.value)} data-testid="project-filter" />
      <label class="tog"><input type="checkbox" checked={ui.todoOnly} onchange={(e) => (ui.todoOnly = e.currentTarget.checked)} data-testid="project-todo-only" /> To do only</label>
      {#if ui.running?.kind === 'check'}
        <span class="prog" data-testid="project-check-progress">Checking {setLabelByName(ui.running.label, project.sets)} ({ui.running.done + 1} of {ui.running.total})</span>
        <button onclick={ui.stop}>Stop</button>
      {:else}
        <button disabled={!!ui.running || !checkable.length} onclick={() => ui.check(checkable)} title="Evaluate every card of every set in the background, one set at a time (text that does not fit, missing images, values out of range)" data-testid="project-check-all">Check all cards</button>
      {/if}
    {:else}
      <span class="spacer"></span>
    {/if}
  </div>
  {#if ui.section === 'overview'}
    <Overview {todo} {ui} {project} {go} />
  {:else if ui.section === 'stats'}
    <Stats {project} {ui} {go} />
  {:else if ui.section === 'backup' && backups}
    <BackupPanel {backups} {project} {saved} />
  {:else}
    <Settings {project} {text} {write} {go} />
  {/if}
  <div class="status" data-testid="project-status">{project.status}</div>
</section>

<style>
  .pstage {
    grid-row: 2 / -1;
    grid-column: 1 / -1;
    z-index: 5;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    font-size: 13px;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 8px;
    border-bottom: 1px solid var(--line);
    flex: none;
    min-width: 0;
  }
  .seg {
    display: inline-flex;
    flex: none;
  }
  .seg button {
    font-size: 12px;
    padding: 2px 10px;
    height: 24px;
    border-radius: 0;
  }
  .seg button:first-child {
    border-radius: 6px 0 0 6px;
  }
  .seg button:last-child {
    border-radius: 0 6px 6px 0;
  }
  .seg button + button {
    margin-left: -1px;
  }
  .seg button.on {
    background: var(--sel);
    border-color: var(--accent);
    position: relative;
    z-index: 1;
  }
  .sum {
    display: flex;
    gap: 10px;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    min-width: 0;
    font-variant-numeric: tabular-nums;
  }
  .c.err {
    color: var(--err);
  }
  .c.warn {
    color: var(--warn-text);
  }
  .c.zero {
    color: var(--muted);
  }
  .spacer {
    flex: 1;
  }
  .filter {
    flex: 0 1 190px;
    min-width: 80px;
    height: 24px;
    font-size: 12px !important;
  }
  .tog {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    white-space: nowrap;
    flex: none;
  }
  .bar > button {
    font-size: 12px;
    padding: 2px 8px;
    height: 24px;
    white-space: nowrap;
    flex: none;
  }
  .prog {
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 260px;
  }
  .status {
    flex: none;
    height: 22px;
    line-height: 22px;
    padding: 0 10px;
    border-top: 1px solid var(--line);
    background: var(--bg-bar);
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (max-width: 1100px) {
    .sum .c:last-child {
      display: none;
    }
  }
</style>
