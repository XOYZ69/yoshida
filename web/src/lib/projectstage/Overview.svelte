<script lang="ts">
// The Project stage's overview: every design with its sets and what is
// still to do in each (problems, review, missing files, empty values),
// and beside it the selected entry in detail, where every line leads to
// the place that fixes it.

import type { Diagnostic } from "../engine";
import type { QaStatus } from "../qa";
import { setLabelByName } from "../settings/state.svelte";
import { Panel, winW } from "../state/layout.svelte";
import type { Project } from "../state/project.svelte";
import FoldAll from "../ui/FoldAll.svelte";
import Icon from "../ui/Icon.svelte";
import PanelSplit from "../ui/PanelSplit.svelte";
import { filterWord, type Go } from "./go";
import type { ProjectStageUi, Selection } from "./state.svelte";
import {
	type Counts,
	countOf,
	type DesignTodo,
	type MissingAsset,
	matches,
	type ProjectTodo,
	type QaCounts,
	type SetTodo,
	setDone,
	todoLine,
} from "./todo";

let {
	todo,
	ui,
	project,
	go,
}: {
	todo: ProjectTodo;
	ui: ProjectStageUi;
	project: Project;
	go: (to: Go) => void;
} = $props();

const label = (set: string) => setLabelByName(set, project.sets);
const missingOf = (s: SetTodo) => s.missing.length;
const emptyOf = (s: SetTodo) => s.empty.reduce((a, e) => a + e.cards, 0);
const leftIn = (s: SetTodo) => !setDone(s) || s.counts.warnings > 0;
const designLeft = (d: DesignTodo) =>
	d.problems.length > 0 || d.missing.length > 0 || d.sets.some(leftIn);

type Row =
	| { kind: "project" }
	| { kind: "design"; d: DesignTodo; open: boolean; shown: number }
	| { kind: "set"; d: DesignTodo; s: SetTodo };

/** The rows in view: designs with their sets, filtered; a design with one set and nothing of its own still gets its row. */
const rows = $derived.by((): Row[] => {
	const out: Row[] = [];
	const q = ui.filter;
	if (todo.project.length && !q) out.push({ kind: "project" });
	for (const d of todo.designs) {
		const own = matches(q, d.name, d.design);
		let sets = own
			? d.sets
			: d.sets.filter((s) => matches(q, s.set, label(s.set), s.cardsFile));
		if (ui.todoOnly) sets = sets.filter(leftIn);
		if (!sets.length && !(own && (!ui.todoOnly || designLeft(d)))) continue;
		if (ui.todoOnly && !designLeft(d)) continue;
		const open = !ui.collapsed.has(d.design) || !!q;
		out.push({ kind: "design", d, open, shown: sets.length });
		if (open) for (const s of sets) out.push({ kind: "set", d, s });
	}
	return out;
});

const current = $derived<Selection>(
	ui.selected ??
		(project.setName &&
		todo.designs.some((d) => d.sets.some((s) => s.set === project.setName))
			? { kind: "set", set: project.setName }
			: { kind: "project" }),
);
const isOn = (r: Row) =>
	r.kind === "project"
		? current.kind === "project"
		: r.kind === "design"
			? current.kind === "design" && current.design === r.d.design
			: current.kind === "set" && current.set === r.s.set;

const selSet = $derived.by(() => {
	const c = current;
	if (c.kind !== "set") return null;
	for (const d of todo.designs) {
		const s = d.sets.find((x) => x.set === c.set);
		if (s) return { d, s };
	}
	return null;
});
const selDesign = $derived.by(() => {
	const c = current;
	if (c.kind === "design")
		return todo.designs.find((d) => d.design === c.design) ?? null;
	return selSet?.d ?? null;
});

function select(r: Row) {
	if (r.kind === "project") ui.selected = { kind: "project" };
	else if (r.kind === "design")
		ui.selected = { kind: "design", design: r.d.design };
	else {
		ui.selected = { kind: "set", set: r.s.set };
		// The set becomes the place, so the other stages open on it.
		if (project.setName !== r.s.set) go({ stage: "project", set: r.s.set });
	}
}

let table = $state<HTMLDivElement>();
function onkey(e: KeyboardEvent) {
	if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
	const i = rows.findIndex(isOn);
	if (e.key === "Enter") {
		const r = rows[i];
		if (r?.kind === "set") go({ stage: "design", set: r.s.set });
		else if (r?.kind === "design") ui.toggle(r.d.design);
		e.preventDefault();
		return;
	}
	const j = Math.max(
		0,
		Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)),
	);
	if (rows[j]) {
		select(rows[j]);
		table
			?.querySelector<HTMLElement>(`[data-row="${j}"]`)
			?.scrollIntoView({ block: "nearest" });
	}
	e.preventDefault();
}

const firstOf = (list: Diagnostic[], severity: string) =>
	list.find((d) => d.severity === severity);

function openProblem(d: Diagnostic, set?: string) {
	let card: number | undefined;
	if (set && d.card) {
		const i =
			project.sets
				.find((x) => x.name === set)
				?.cards.findIndex((c) => c.id === d.card) ?? -1;
		if (i >= 0) card = i;
	}
	go({ stage: "design", set, card, diagnostic: d });
}

function openMissing(set: SetTodo | null, d: DesignTodo, m: MissingAsset) {
	if (set && m.first >= 0)
		go({
			stage: "data",
			set: set.set,
			card: m.first,
			filter: filterWord(m.where, m.path),
		});
	else {
		const layer = /^(.+)\.(src|logo_src|include)$/.exec(m.where)?.[1];
		const s = set?.set ?? d.sets[0]?.set;
		if (layer) go({ stage: "design", set: s, layer });
		else go({ stage: "design", set: s, file: d.design });
	}
}

const QA_ORDER: {
	k: QaStatus;
	label: string;
	filter: "needs-changes" | "stale" | "unreviewed" | "approved";
}[] = [
	{ k: "needs-changes", label: "Needs changes", filter: "needs-changes" },
	{ k: "stale", label: "Changed since approval", filter: "stale" },
	{ k: "unreviewed", label: "Unreviewed", filter: "unreviewed" },
	{ k: "approved", label: "Approved", filter: "approved" },
];

const pct = (n: number, of: number) => (of ? `${(n / of) * 100}%` : "0");
const sevIcon = (s: string) =>
	s === "error" ? "●" : s === "warning" ? "▲" : "○";
const PROBLEM_CAP = 200;
let showAll = $state(false);
$effect(() => {
	void current;
	showAll = false;
});

const detailW = new Panel("project.detail", {
	size: 340,
	min: 240,
	room: () => winW() - 340,
});
</script>

{#snippet qabar(qa: QaCounts, cards: number)}
  <span class="qa" title="{qa.approved} of {cards} approved; {qa['needs-changes']} need changes, {qa.stale} changed since approval, {qa.unreviewed} unreviewed">
    <span class="bar" aria-hidden="true">
      <i class="ap" style:width={pct(qa.approved, cards)}></i><i class="nc" style:width={pct(qa['needs-changes'], cards)}></i><i class="st" style:width={pct(qa.stale, cards)}></i>
    </span>
    <span class="qn">{qa.approved}/{cards}</span>
  </span>
{/snippet}

{#snippet num(n: number, cls: string, title: string, run: (() => void) | null)}
  {#if n && run}
    <button class="num {cls}" {title} onclick={(e) => { e.stopPropagation(); run(); }}>{n}</button>
  {:else}
    <span class="num {n ? cls : 'zero'}">{n || "–"}</span>
  {/if}
{/snippet}

{#snippet problems(list: Diagnostic[], set: string | undefined)}
  <ul class="plist">
    {#each showAll ? list : list.slice(0, PROBLEM_CAP) as d}
      <li>
        <button class="pl" onclick={() => openProblem(d, set)} title={d.hint ?? ''} data-testid="project-problem">
          <span class="sev {d.severity}">{sevIcon(d.severity)}</span>
          <span class="msg">{d.message}</span>
          <span class="where">{d.card ? `card ${d.card}` : d.file.split('/').pop()}</span>
        </button>
      </li>
    {/each}
  </ul>
  {#if list.length > PROBLEM_CAP && !showAll}
    <button class="link more" onclick={() => (showAll = true)}>Show all {list.length}</button>
  {/if}
{/snippet}

<div class="ov" style:grid-template-columns="minmax(0, 1fr) 1px {detailW.css()}">
  <div class="tablewrap" bind:this={table} role="grid" tabindex="0" aria-label="Designs and sets" aria-rowcount={rows.length + 1} onkeydown={onkey} data-testid="project-table">
    <div class="tr th" role="row">
      <span role="columnheader" class="c-name"><FoldAll what="designs" total={todo.designs.length} shut={todo.designs.filter((d) => ui.collapsed.has(d.design)).length} oncollapse={() => ui.collapse(todo.designs.map((d) => d.design))} onexpand={() => ui.collapse([])} />Design / set</span>
      <span role="columnheader" class="c-n">Cards</span>
      <span role="columnheader" class="c-qa">Review</span>
      <span role="columnheader" class="c-n" title="Errors">Errors</span>
      <span role="columnheader" class="c-n" title="Warnings">Warns</span>
      <span role="columnheader" class="c-n" title="Files that cards or the design name but the project does not have">Missing</span>
      <span role="columnheader" class="c-n" title="Card values left empty where most cards have one, or required">Empty</span>
      <span role="columnheader" class="c-chk" title="Every card evaluated (render-time problems such as text that does not fit)">Card check</span>
    </div>
    {#each rows as r, i (r.kind === 'project' ? '#project' : r.kind === 'design' ? `d:${r.d.design}` : `s:${r.s.set}:${i}`)}
      {#if r.kind === 'project'}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus (the grid takes the keys) -->
        <div class="tr proj" class:on={isOn(r)} role="row" data-row={i} data-testid="project-row-project" onclick={() => select(r)}>
          <span class="c-name"><span class="ico"><Icon name="folder" /></span><span class="nm">Project files</span><span class="sub">manifest, components, shared files</span></span>
          <span class="c-n"></span><span class="c-qa"></span>
          <span class="c-n">{@render num(todo.projectCounts.errors, 'err', 'Show the first error', () => { const d = firstOf(todo.project, 'error'); if (d) openProblem(d); })}</span>
          <span class="c-n">{@render num(todo.projectCounts.warnings, 'warn', 'Show the first warning', () => { const d = firstOf(todo.project, 'warning'); if (d) openProblem(d); })}</span>
          <span class="c-n"></span><span class="c-n"></span><span class="c-chk"></span>
        </div>
      {:else if r.kind === 'design'}
        {@const d = r.d}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus (the grid takes the keys) -->
        <div class="tr design" class:on={isOn(r)} role="row" data-row={i} data-design={d.design} data-testid="project-row-design" title={todoLine(d)} onclick={() => select(r)}>
          <span class="c-name">
            <button class="fold" aria-label={r.open ? 'Fold' : 'Unfold'} aria-expanded={r.open} onclick={(e) => { e.stopPropagation(); ui.toggle(d.design); }}><Icon name={r.open ? 'chevron-down' : 'chevron-right'} /></button>
            <span class="nm">{d.name}</span><span class="sub mono">{d.design}</span>
            <span class="sets">{d.sets.length === 1 ? '1 set' : `${d.sets.length} sets`}</span>
          </span>
          <span class="c-n">{d.cards}</span>
          <span class="c-qa">{@render qabar(d.qa, d.cards)}</span>
          <span class="c-n">{@render num(d.counts.errors, 'err', '', null)}</span>
          <span class="c-n">{@render num(d.counts.warnings, 'warn', '', null)}</span>
          <span class="c-n">{@render num(d.missingCount, 'miss', '', null)}</span>
          <span class="c-n">{@render num(d.emptyCount, 'empty', '', null)}</span>
          <span class="c-chk"></span>
        </div>
      {:else}
        {@const s = r.s}
        {@const miss = missingOf(s)}
        {@const empty = emptyOf(s)}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus (the grid takes the keys) -->
        <div class="tr set" class:on={isOn(r)} class:done={setDone(s)} role="row" data-row={i} data-set={s.set} data-testid="project-row-set" title={todoLine({ ...s, missingCount: miss, emptyCount: empty })} onclick={() => select(r)} ondblclick={() => go({ stage: 'design', set: s.set })}>
          <span class="c-name">
            <span class="dot" class:ok={setDone(s)} role="img" aria-label={setDone(s) ? 'Done' : 'To do'}></span>
            <span class="nm" title={s.set}>{label(s.set)}</span>
            {#if !s.ok}<span class="badge err">not drawn</span>{/if}
          </span>
          <span class="c-n">{s.cards}</span>
          <span class="c-qa"><button class="qab" title="Open in Review" onclick={(e) => { e.stopPropagation(); go({ stage: 'review', set: s.set }); }}>{@render qabar(s.qa, s.cards)}</button></span>
          <span class="c-n">{@render num(s.counts.errors, 'err', 'Show the first error', () => { const d = firstOf(s.problems, 'error'); if (d) openProblem(d, s.set); })}</span>
          <span class="c-n">{@render num(s.counts.warnings, 'warn', 'Show the first warning', () => { const d = firstOf(s.problems, 'warning'); if (d) openProblem(d, s.set); })}</span>
          <span class="c-n">{@render num(miss, 'miss', 'Show the cards in Data', () => openMissing(s, r.d, s.missing[0]))}</span>
          <span class="c-n">{@render num(empty, 'empty', 'Show the cards in Data', () => go({ stage: 'data', set: s.set, card: s.empty[0].first, filter: filterWord(s.empty[0].param, '') }))}</span>
          <span class="c-chk">
            {#if ui.running?.kind === 'check' && ui.running.label === s.set}
              <span class="muted">checking…</span>
            {:else if s.check}
              <span class:muted={!s.check.outdated} class:stale={s.check.outdated} title={s.check.outdated ? 'The files changed since this check' : `Took ${Math.round(s.check.ms)} ms`}>{s.check.outdated ? 'out of date' : 'checked'}</span>
            {:else}
              <button class="link" disabled={!!ui.running || !s.ok} onclick={(e) => { e.stopPropagation(); ui.check([s.set]); }} data-testid="project-check-set">Check</button>
            {/if}
          </span>
        </div>
      {/if}
    {:else}
      <p class="empty-note">{ui.filter || ui.todoOnly ? 'Nothing matches.' : 'This project has no sets yet.'}</p>
    {/each}
  </div>

  <PanelSplit panel={detailW} label="Details width" after />
  <aside class="detail" data-testid="project-detail">
    {#if current.kind === 'project'}
      <header><h2>Project files</h2><p class="sub">yoshida.json, components and shared files</p></header>
      <section>
        <h3>Problems <span class="n">{todo.project.length}</span></h3>
        {#if todo.project.length}
          {@render problems(todo.project, undefined)}
        {:else}
          <p class="muted">None.</p>
        {/if}
      </section>
    {:else if current.kind === 'design' && selDesign}
      {@const d = selDesign}
      <header>
        <h2>{d.name}</h2>
        <p class="sub"><button class="link mono" onclick={() => go({ stage: 'design', set: d.sets[0]?.set, file: d.design })}>{d.design}</button></p>
        <p class="line">{todoLine(d)}</p>
        <div class="acts">
          <button onclick={() => go({ stage: 'design', set: d.sets[0]?.set })}>Design</button>
          <button onclick={() => go({ stage: 'data', set: d.sets[0]?.set })}>Data</button>
          <button disabled={!!ui.running} onclick={() => ui.check(d.sets.filter((s) => s.ok).map((s) => s.set))}>Check its cards</button>
        </div>
      </header>
      <section>
        <h3>Sets <span class="n">{d.sets.length}</span></h3>
        <ul class="plist">
          {#each d.sets as s}
            <li><button class="pl" onclick={() => (ui.selected = { kind: 'set', set: s.set })}><span class="dot" class:ok={setDone(s)} role="img" aria-label={setDone(s) ? 'Done' : 'To do'}></span><span class="msg" title={s.set}>{label(s.set)}</span><span class="where">{s.cards} cards</span></button></li>
          {/each}
        </ul>
      </section>
      {#if d.problems.length}
        <section><h3>Problems in the design <span class="n">{d.problems.length}</span></h3>{@render problems(d.problems, d.sets.length === 1 ? d.sets[0].set : undefined)}</section>
      {/if}
      {#if d.missing.length}
        <section>
          <h3>Missing files <span class="n">{d.missing.length}</span></h3>
          <ul class="plist">
            {#each d.missing as m}
              <li><button class="pl" onclick={() => openMissing(null, d, m)} data-testid="project-missing"><span class="sev error">●</span><span class="msg mono">{m.path}</span><span class="where">{m.where}</span></button></li>
            {/each}
          </ul>
        </section>
      {/if}
    {:else if selSet}
      {@const s = selSet.s}
      {@const d = selSet.d}
      <header>
        <h2 title={s.set}>{label(s.set)}</h2>
        <p class="sub">{d.name} · {s.cards} card{s.cards === 1 ? '' : 's'}{s.cardsFile ? '' : ' · no card file'}</p>
        <p class="line">{todoLine({ ...s, missingCount: missingOf(s), emptyCount: emptyOf(s) })}</p>
        <div class="acts">
          <button onclick={() => go({ stage: 'design', set: s.set })} data-testid="project-open-design">Design</button>
          <button onclick={() => go({ stage: 'data', set: s.set })} data-testid="project-open-data">Data</button>
          <button onclick={() => go({ stage: 'review', set: s.set })}>Review</button>
        </div>
      </header>
      <section>
        <h3>Review</h3>
        <ul class="qalist">
          {#each QA_ORDER as q}
            <li>
              <button class="pl" disabled={!s.qa[q.k]} onclick={() => go({ stage: 'data', set: s.set, qa: q.filter, filter: '' })} data-testid="project-qa-{q.k}">
                <span class="sw {q.k}" aria-hidden="true"></span><span class="msg">{q.label}</span><span class="where num">{s.qa[q.k]}</span>
              </button>
            </li>
          {/each}
        </ul>
      </section>
      <section>
        <h3>Problems <span class="n">{s.problems.length}</span>
          {#if ui.running?.kind === 'check' && ui.running.label === s.set}
            <span class="hint">checking the cards…</span>
          {:else}
            <button class="link hint" disabled={!!ui.running || !s.ok} onclick={() => ui.check([s.set])} data-testid="project-detail-check">{s.check ? 'Check the cards again' : 'Check every card'}</button>
          {/if}
        </h3>
        {#if s.check?.outdated}<p class="note">The files changed since the card check; its problems may be gone or new ones there.</p>{/if}
        {#if !s.check}<p class="note">Problems from the files only. Checking every card also finds text that does not fit, missing images and other problems that depend on the card data.</p>{/if}
        {#if s.problems.length}
          {@render problems(s.problems, s.set)}
        {:else}
          <p class="muted">None{s.check ? '' : ' found in the files'}.</p>
        {/if}
      </section>
      {#if s.missing.length}
        <section>
          <h3>Missing files <span class="n">{s.missing.length}</span></h3>
          <ul class="plist">
            {#each s.missing as m}
              <li><button class="pl" onclick={() => openMissing(s, d, m)} data-testid="project-missing"><span class="sev error">●</span><span class="msg mono">{m.path}</span><span class="where">{m.where} · {m.cards} card{m.cards === 1 ? '' : 's'}</span></button></li>
            {/each}
          </ul>
        </section>
      {/if}
      {#if s.empty.length}
        <section>
          <h3>Empty values <span class="n">{s.empty.length}</span></h3>
          <ul class="plist">
            {#each s.empty as e}
              <li><button class="pl" onclick={() => go({ stage: 'data', set: s.set, card: e.first, filter: filterWord(e.param, '') })} data-testid="project-empty"><span class="sev warning">▲</span><span class="msg">{e.label}{e.required ? ' (required)' : ''}</span><span class="where">{e.cards} of {e.of} empty</span></button></li>
            {/each}
          </ul>
        </section>
      {/if}
      {#if d.problems.length || d.missing.length}
        <section>
          <h3>In the design</h3>
          <p class="muted"><button class="link" onclick={() => (ui.selected = { kind: 'design', design: d.design })}>{todoLine({ counts: countOf(d.problems), qa: { unreviewed: 0, approved: 0, 'needs-changes': 0, stale: 0 }, missingCount: d.missing.length })}</button></p>
        </section>
      {/if}
    {:else}
      <p class="muted pad">Pick a design or set.</p>
    {/if}
  </aside>
</div>


<style>
  .ov {
    flex: 1;
    min-height: 0;
    display: grid;
  }
  .tablewrap {
    min-height: 0;
    overflow: auto;
    outline: none;
    font-size: 12.5px;
  }
  .tablewrap:focus-visible {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .tr {
    display: grid;
    grid-template-columns: minmax(220px, 1fr) 56px 124px 62px 62px 66px 56px 92px;
    align-items: center;
    height: 24px;
    border-bottom: 1px solid var(--line);
    cursor: default;
    min-width: 740px;
  }
  .tr > span {
    padding: 0 6px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .th {
    position: sticky;
    top: 0;
    z-index: 1;
    height: 26px;
    background: var(--bg-bar);
    color: var(--muted);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .c-n {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .th .c-n {
    text-align: right;
  }
  .tr:not(.th):hover {
    background: var(--hover);
  }
  .tr.on,
  .tr.on:hover {
    background: var(--sel);
  }
  .design {
    background: var(--bg-bar);
    font-weight: 600;
  }
  .th .c-name,
  .design .c-name,
  .set .c-name,
  .proj .c-name {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .set .c-name {
    padding-left: 30px;
  }
  .proj .c-name {
    padding-left: 8px;
  }
  .nm {
    overflow: hidden;
    text-overflow: ellipsis;
    flex: none;
    max-width: 60%;
  }
  .sub {
    color: var(--muted);
    font-weight: 400;
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .sets {
    margin-left: auto;
    color: var(--muted);
    font-weight: 400;
    font-size: 11px;
    flex: none;
  }
  .mono {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .fold {
    all: unset;
    display: inline-flex;
    width: 16px;
    justify-content: center;
    cursor: pointer;
    color: var(--muted);
  }
  .ico {
    display: inline-flex;
    flex: none;
  }
  .dot {
    flex: none;
    box-sizing: border-box;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    border: 1.5px solid var(--line-strong);
  }
  .dot.ok {
    border: 0;
    background: var(--ok);
  }
  .badge {
    font-size: 10px;
    padding: 0 4px;
    border-radius: 3px;
    font-weight: 500;
  }
  .badge.err {
    color: var(--on-status);
    background: var(--err);
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  button.num {
    all: unset;
    cursor: pointer;
    padding: 0 4px;
    border-radius: 3px;
    font-weight: 600;
  }
  button.num:hover {
    background: var(--line);
    text-decoration: underline;
  }
  .zero {
    color: var(--line-strong);
  }
  .err {
    color: var(--err);
  }
  .warn,
  .empty {
    color: var(--warn-text);
  }
  .miss {
    color: var(--err);
  }
  .design .num {
    font-weight: 600;
  }
  .qa {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    width: 100%;
  }
  .qab {
    all: unset;
    display: block;
    width: 100%;
    cursor: pointer;
  }
  .qab:hover .qn {
    text-decoration: underline;
  }
  .bar {
    position: relative;
    display: flex;
    flex: 1;
    height: 6px;
    border-radius: 3px;
    background: var(--line);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
  }
  /* A gap between the parts, so they show without their colours. */
  .bar i + i {
    box-shadow: inset 1px 0 var(--bg);
  }
  .bar .ap,
  .sw.approved {
    background: var(--ok);
  }
  .bar .nc,
  .sw.needs-changes {
    background: var(--err);
  }
  .bar .st,
  .sw.stale {
    background: var(--warn);
  }
  .sw.unreviewed {
    background: var(--line-strong);
  }
  .qn {
    flex: none;
    min-width: 46px;
    text-align: right;
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
  }
  .c-chk {
    font-size: 11px;
  }
  .muted {
    color: var(--muted);
  }
  .stale {
    color: var(--warn-text);
  }
  .link {
    all: unset;
    cursor: pointer;
    color: var(--accent);
    font-size: inherit;
  }
  .link:hover:not(:disabled) {
    text-decoration: underline;
  }
  .link:disabled {
    color: var(--muted);
    cursor: default;
  }
  .empty-note {
    padding: 16px;
    color: var(--muted);
  }
  .tr.done .nm {
    color: var(--muted);
  }

  .detail {
    min-height: 0;
    overflow: auto;
    background: var(--bg);
    font-size: 12.5px;
  }
  .detail header {
    padding: 8px 10px;
    border-bottom: 1px solid var(--line);
  }
  .detail h2 {
    margin: 0;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .detail .sub {
    margin: 2px 0 0;
    display: block;
  }
  .line {
    margin: 4px 0 0;
    font-size: 12px;
  }
  .acts {
    display: flex;
    gap: 4px;
    margin-top: 6px;
    flex-wrap: wrap;
  }
  .acts button {
    font-size: 12px;
    padding: 2px 8px;
    height: 24px;
  }
  .detail section {
    padding: 6px 0 4px;
    border-bottom: 1px solid var(--line);
  }
  .detail h3 {
    margin: 0;
    padding: 2px 10px 4px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .detail h3 .n {
    font-variant-numeric: tabular-nums;
  }
  .detail h3 .hint {
    margin-left: auto;
    text-transform: none;
    letter-spacing: 0;
    font-size: 11.5px;
  }
  .note {
    margin: 0 10px 4px;
    font-size: 11.5px;
    color: var(--muted);
  }
  .detail p.muted {
    margin: 0 10px 4px;
  }
  .pad {
    padding: 10px;
  }
  .plist,
  .qalist {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .pl {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 24px;
    padding: 2px 10px;
    cursor: pointer;
  }
  .pl:hover:not(:disabled) {
    background: var(--hover);
  }
  .pl:disabled {
    cursor: default;
    color: var(--muted);
  }
  .pl .msg {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pl .where {
    flex: none;
    max-width: 40%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
    font-size: 11px;
  }
  .sev {
    flex: none;
    font-size: 9px;
  }
  .sev.error {
    color: var(--err);
  }
  .sev.warning {
    color: var(--warn-text);
  }
  .sev.hint {
    color: var(--muted);
  }
  .sw {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
  .more {
    margin: 2px 10px;
    font-size: 11.5px;
  }
</style>
