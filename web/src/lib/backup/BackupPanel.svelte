<script lang="ts">
// The Project stage's Backup section: download the project (or every
// project of this browser) as a backup file, and the snapshots this browser
// keeps of the project, with restore.

import { keptWhere } from "../desktop";
import { listPictures } from "../review/approved";
import type { Project } from "../state/project.svelte";
import { formatSize, type ProjectMeta } from "../store";
import { SNAPSHOT_BYTES, SNAPSHOTS_PER_PROJECT } from "./snapshots";
import { type Backups, formatAge, when } from "./state.svelte";

let {
	backups,
	project,
	saved,
}: {
	backups: Backups;
	project: Project;
	/** Projects saved in this browser. */
	saved: readonly ProjectMeta[];
} = $props();

let pictures = $state<{ n: number; bytes: number } | null>(null);

$effect(() => {
	void project.id;
	void backups.refresh();
	const keys = backups.keys();
	let gone = false;
	listPictures(keys).then((l) => {
		if (!gone)
			pictures = { n: l.length, bytes: l.reduce((t, p) => t + p.blob.size, 0) };
	});
	return () => {
		gone = true;
	};
});

const size = $derived.by(() => {
	let t = 0;
	for (const d of project.files.values()) t += d.byteLength;
	return t;
});
const hasQa = $derived(project.files.has("qa.json"));
</script>

<div class="bk" data-testid="project-backup">
  <section>
    <h3>Back up</h3>
    <p>One <code>.yoshida</code> file with every file of the project ({project.files.size} files, {formatSize(size)}){hasQa ? ', the card reviews (qa.json) included' : ''}. <b>Open project file…</b> opens it as a new project; renamed to .zip and unpacked, it is a folder the command line reads.</p>
    <label class="check">
      <input type="checkbox" checked={backups.includeBrowser} onchange={(e) => backups.setIncludeBrowser(e.currentTarget.checked)} data-testid="backup-browser-data" />
      <span>Include what is only {keptWhere()}: {pictures ? `${pictures.n} picture${pictures.n === 1 ? '' : 's'} of approved cards (${formatSize(pictures.bytes)}) for the before/after diff` : 'pictures of approved cards'}, the watch strip's pins and which translations are drafts. Kept in <code>.yoshida/editor/</code>, which the command line ignores.</span>
    </label>
    <div class="actions">
      <button class="primary" disabled={!!backups.busy || !project.files.size} onclick={backups.downloadProject} data-testid="backup-download">Download backup</button>
      <button disabled={!!backups.busy || !saved.length} onclick={backups.downloadAll} title="Every project saved {keptWhere()}, each as a .yoshida file, in one zip. Open it with Open project file… to add them back as new projects." data-testid="backup-all">Back up all projects ({saved.length})</button>
      {#if backups.busy === 'download' || backups.busy === 'all'}<span class="muted">Packing…</span>{/if}
    </div>
  </section>

  <section class="snaps">
    <div class="head">
      <h3>Snapshots {keptWhere()}</h3>
      <span class="spacer"></span>
      <button disabled={!!backups.busy || !project.files.size} onclick={backups.takeNow} data-testid="snapshot-take">Take snapshot now</button>
    </div>
    <p class="muted">Taken by themselves before replacing in many files, an import that deletes cards, a restore and a reload from the linked folder. At most {SNAPSHOTS_PER_PROJECT} per project and {Math.round(SNAPSHOT_BYTES / 1024 / 1024)} MB in all (files shared between snapshots count once); the oldest go first, but the newest of each project always stays.{#if backups.usage}{' '}Now: {backups.usage.count} snapshot{backups.usage.count === 1 ? '' : 's'}, {formatSize(backups.usage.bytes)}.{/if}</p>
    {#if backups.error}<p class="err" data-testid="snapshot-error">{backups.error}</p>{/if}
    {#if backups.dropped}<p class="warn" data-testid="snapshot-dropped">{backups.dropped}</p>{/if}
    {#if !backups.list.length}
      <p class="empty" data-testid="snapshot-empty">No snapshot of this project yet.</p>
    {:else}
      <div class="table" role="table" aria-label="Snapshots">
        <div class="tr th" role="row">
          <span role="columnheader">Taken</span><span role="columnheader">Why</span><span role="columnheader" class="num">Files</span><span role="columnheader" class="num">Size</span><span role="columnheader"></span>
        </div>
        {#each backups.list as s (s.id)}
          <div class="tr" role="row" data-testid="snapshot-row">
            <span role="cell" title={when(s.at)}>{formatAge(s.at)}<span class="muted">{` · ${when(s.at)}`}</span></span>
            <span role="cell" class="why" title={s.reason}>{s.reason}</span>
            <span role="cell" class="num">{s.count}</span>
            <span role="cell" class="num">{formatSize(s.size)}</span>
            <span role="cell" class="btns">
              <button disabled={!!backups.busy} onclick={() => backups.restore(s)} data-testid="snapshot-restore">Restore…</button>
              <button disabled={!!backups.busy} onclick={() => backups.downloadSnapshot(s)} title="Download this snapshot as a .yoshida file">Download</button>
              <button class="danger" disabled={!!backups.busy} onclick={() => backups.remove(s)} aria-label="Delete snapshot" title="Delete this snapshot">Delete</button>
            </span>
          </div>
        {/each}
      </div>
    {/if}
  </section>
</div>

<style>
  .bk {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 18px;
    max-width: 980px;
  }
  h3 {
    font-size: 13px;
    margin: 0 0 6px;
  }
  p {
    margin: 0 0 8px;
    line-height: 1.45;
  }
  code {
    font-family: var(--mono);
    font-size: 12px;
  }
  .check {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    line-height: 1.45;
    margin-bottom: 10px;
  }
  .check input {
    margin-top: 2px;
  }
  .actions,
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .head {
    margin-bottom: 4px;
  }
  .head h3 {
    margin: 0;
  }
  .spacer {
    flex: 1;
  }
  button {
    font-size: 12px;
    height: 24px;
    padding: 0 10px;
    white-space: nowrap;
  }
  .primary {
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
    font-weight: 600;
  }
  .danger {
    color: var(--err);
  }
  .muted {
    color: var(--muted);
  }
  .warn {
    color: var(--warn-text);
  }
  .err {
    color: var(--err);
  }
  .empty {
    color: var(--muted);
    padding: 10px 0;
  }
  .table {
    border: 1px solid var(--line);
    border-radius: 6px;
    overflow: hidden;
  }
  .tr {
    display: grid;
    grid-template-columns: minmax(180px, 1.3fr) minmax(160px, 2fr) 50px 70px 232px;
    gap: 8px;
    align-items: center;
    padding: 0 8px;
    min-height: 28px;
    border-top: 1px solid var(--line);
  }
  .tr.th {
    border-top: 0;
    background: var(--bg-bar);
    color: var(--muted);
    font-size: 12px;
    min-height: 24px;
  }
  .tr > span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .btns {
    display: flex;
    gap: 4px;
    justify-content: flex-end;
  }
  .btns button {
    height: 22px;
    padding: 0 8px;
  }
</style>
