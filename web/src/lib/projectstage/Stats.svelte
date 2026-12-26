<script lang="ts">
// The Project stage's stats: how big the project is (files and bytes by
// kind, designs with their layers and cards, asset files no file names)
// and what it costs to render, measured per design on demand in the
// render worker.

import { textOf } from "../project";
import { setLabelByName } from "../settings/state.svelte";
import { Panel, winW } from "../state/layout.svelte";
import type { Project } from "../state/project.svelte";
import Icon from "../ui/Icon.svelte";
import PanelSplit from "../ui/PanelSplit.svelte";
import type { Go } from "./go";
import type { ProjectStageUi } from "./state.svelte";
import {
	assetUse,
	costOf,
	designStats,
	filesByKind,
	formatBytes,
	formatMs,
	KIND_LABEL,
	samplePositions,
} from "./stats";

let {
	project,
	ui,
	go,
}: { project: Project; ui: ProjectStageUi; go: (to: Go) => void } = $props();

const read = (p: string) => {
	const d = project.files.get(p);
	return d ? textOf(d) : undefined;
};
const kinds = $derived(filesByKind(project.files));
const designs = $derived(
	designStats(project.sets, read, (p) => project.files.get(p)?.length ?? 0),
);
const assets = $derived(assetUse(project.files));
const unused = $derived(
	assets
		.filter((a) => !a.files)
		.sort((a, b) => Number(a.maybe) - Number(b.maybe) || b.bytes - a.bytes),
);
const unusedBytes = $derived(
	unused.filter((a) => !a.maybe).reduce((n, a) => n + a.bytes, 0),
);
const totals = $derived({
	layers: designs.reduce((n, d) => n + d.expanded, 0),
	cards: project.sets.reduce((n, s) => n + s.cards.length, 0),
	components: (project.check?.components ?? []).length,
});

const plan = (list = designs) =>
	list
		.map((d) => {
			const s = project.sets.find((x) => x.name === d.sample);
			return {
				design: d.design,
				set: d.sample,
				cards: samplePositions(s?.cards.length ?? 0),
			};
		})
		.filter(
			(m) => m.cards.length && project.sets.find((x) => x.name === m.set)?.ok,
		);

const estimateAll = $derived.by(() => {
	let ms = 0;
	let measured = 0;
	for (const d of designs) {
		const m = ui.costs.get(d.design);
		if (!m?.times.length) continue;
		measured++;
		ms += costOf(m.times, d.cards).estimate;
	}
	return { ms, measured };
});

type SortKey = "name" | "cards" | "layers" | "cost";
let sort = $state<SortKey | null>(null);
const costMs = (design: string, cards: number) => {
	const m = ui.costs.get(design);
	return m?.times.length ? costOf(m.times, cards).estimate : -1;
};
const shown = $derived.by(() => {
	if (!sort) return designs;
	const s = sort;
	return [...designs].sort((a, b) =>
		s === "name"
			? a.name.localeCompare(b.name)
			: s === "cards"
				? b.cards - a.cards
				: s === "layers"
					? b.expanded - a.expanded
					: costMs(b.design, b.cards) - costMs(a.design, a.cards),
	);
});
const pct = (n: number, of: number) =>
	of ? `${Math.max(1, (n / of) * 100)}%` : "0";

const sideW = new Panel("project.stats", {
	size: 330,
	min: 220,
	room: () => winW() - 380,
});
</script>

<div class="stats" data-testid="project-stats">
  <div class="tiles">
    <div class="tile"><b>{formatBytes(kinds.bytes)}</b><span>{kinds.files} files</span></div>
    <div class="tile"><b>{designs.length}</b><span>designs</span></div>
    <div class="tile"><b>{project.sets.length}</b><span>sets</span></div>
    <div class="tile"><b>{totals.cards.toLocaleString('en')}</b><span>cards</span></div>
    <div class="tile"><b>{totals.layers.toLocaleString('en')}</b><span>layers with components</span></div>
    <div class="tile"><b>{totals.components}</b><span>components</span></div>
    <div class="tile" class:warnt={unused.length > 0}><b>{unused.filter((a) => !a.maybe).length}</b><span>unused files{unusedBytes ? `, ${formatBytes(unusedBytes)}` : ''}</span></div>
    <div class="tile" title="Measured designs: the median render time per card times their cards"><b data-testid="project-render-total">{estimateAll.measured ? formatMs(estimateAll.ms) : '–'}</b><span>to render {estimateAll.measured ? `${estimateAll.measured} of ${designs.length} designs` : 'every card'}</span></div>
  </div>

  <div class="cols" style:grid-template-columns="minmax(0, 1fr) 1px {sideW.css()}">
    <section class="designs">
      <div class="head">
        <h3>Designs</h3>
        <span class="hint">Render cost: a few cards of each design's biggest set, drawn twice at full size in the render worker; the second run counts.</span>
        <span class="spacer"></span>
        {#if ui.running?.kind === 'measure'}
          <span class="prog" data-testid="project-measure-progress">Measuring {setLabelByName(ui.running.label, project.sets)} ({ui.running.done + 1} of {ui.running.total})</span>
          <button onclick={ui.stop}>Stop</button>
        {:else}
          <button class="primary" disabled={!!ui.running || !designs.length} onclick={() => ui.measure(plan())} data-testid="project-measure-all">Measure all</button>
        {/if}
      </div>
      <div class="tw">
        <table>
          <thead>
            <tr>
              <th><button class="sort" class:on={sort === 'name'} onclick={() => (sort = sort === 'name' ? null : 'name')}>Design</button></th>
              <th class="n">Sets</th>
              <th class="n"><button class="sort" class:on={sort === 'cards'} onclick={() => (sort = sort === 'cards' ? null : 'cards')}>Cards</button></th>
              <th class="n">Params</th>
              <th class="n" title="Layers as written, and with every component's layers counted where it is included (repeats not multiplied)"><button class="sort" class:on={sort === 'layers'} onclick={() => (sort = sort === 'layers' ? null : 'layers')}>Layers</button></th>
              <th class="n">Canvas</th>
              <th class="n" title="Median render time per card (slowest measured card in the tooltip)">Per card</th>
              <th class="n" title="Per card times the cards of the design"><button class="sort" class:on={sort === 'cost'} onclick={() => (sort = sort === 'cost' ? null : 'cost')}>All cards</button></th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {#each shown as d (d.design)}
              {@const m = ui.costs.get(d.design)}
              {@const c = m?.times.length ? costOf(m.times, d.cards) : null}
              {@const old = !!m && m.files !== project.files}
              <tr data-testid="project-stats-design" data-design={d.design}>
                <td class="nm"><button class="link" onclick={() => go({ stage: 'design', set: d.sample })} title={d.design}>{d.name}</button> <span class="mono muted">{d.design.split('/').pop()}</span></td>
                <td class="n">{d.sets.length}</td>
                <td class="n">{d.cards.toLocaleString('en')}</td>
                <td class="n">{d.params}</td>
                <td class="n" title="{d.layers} written, {d.expanded} with {d.components} component{d.components === 1 ? '' : 's'}">{d.layers}{d.expanded !== d.layers ? ` / ${d.expanded}` : ''}</td>
                <td class="n mono">{d.width !== null && d.height !== null ? `${d.width}×${d.height}` : m?.width ? `${m.width}×${m.height}` : 'expr'}</td>
                <td class="n cost" class:old title={c ? `median of ${c.measured} card${c.measured === 1 ? '' : 's'}, slowest ${formatMs(c.max)}, first run ${formatMs(Math.max(...m!.cold))}; bitmap ${formatBytes(m!.width * m!.height * 4)}${m!.failed ? `; ${m!.failed} card${m!.failed === 1 ? '' : 's'} drew nothing` : ''}` : m?.error || (m?.failed ? `The render of ${m.failed === 1 ? 'the card' : `all ${m.failed} cards`} drew nothing: see the problems in Design` : '')}>
                  {#if ui.running?.kind === 'measure' && ui.running.label === d.sample}…{:else if m?.error || (m?.failed && !c)}<span class="errt" data-testid="project-measure-failed">failed</span>{:else if c}{formatMs(c.median)}{:else}–{/if}
                </td>
                <td class="n cost" class:old>
                  {#if c}
                    <span class="cbar"><i style:width={pct(c.estimate, Math.max(...designs.map((x) => costMs(x.design, x.cards))))}></i></span>{formatMs(c.estimate)}
                  {:else}–{/if}
                </td>
                <td class="act"><button class="link" disabled={!!ui.running} onclick={() => ui.measure(plan([d]))} title={old ? 'The files changed since it was measured' : ''} data-testid="project-measure">{m ? (old ? 'Again (edited)' : 'Again') : 'Measure'}</button></td>
              </tr>
            {:else}
              <tr><td colspan="9" class="muted">No designs.</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if ui.memory}<p class="foot">Render engine memory: {formatBytes(ui.memory)} (the most any render needed so far; it never shrinks).</p>{/if}
    </section>

    <PanelSplit panel={sideW} label="Files width" after />
    <div class="side">
      <section>
        <div class="head"><h3>Files by kind</h3></div>
        <table class="kinds">
          <tbody>
            {#each kinds.rows as k}
              <tr><td>{KIND_LABEL[k.kind]}</td><td class="n">{k.files}</td><td class="n">{formatBytes(k.bytes)}</td><td class="barc"><span class="cbar"><i style:width={pct(k.bytes, kinds.bytes)}></i></span></td></tr>
            {/each}
          </tbody>
        </table>
      </section>
      <section class="unused">
        <div class="head"><h3>Files no file names</h3><span class="n">{unused.length}</span></div>
        {#if unused.length}
          <p class="hint pad">Images, fonts, components and definitions files that no design, card or other file names. A path built in an expression may still use those marked "maybe".</p>
          <ul>
            {#each unused as a (a.path)}
              <li><button class="row" onclick={() => go({ stage: 'design', file: a.path })} data-testid="project-unused"><span class="ico"><Icon name={a.kind === 'font' ? 'font' : a.kind === 'component' ? 'component' : a.kind === 'image' ? 'image' : 'file'} /></span><span class="mono p">{a.path}</span>{#if a.maybe}<span class="maybe">maybe</span>{/if}<span class="sz">{formatBytes(a.bytes)}</span></button></li>
            {/each}
          </ul>
        {:else}
          <p class="muted pad">Every asset file is named somewhere.</p>
        {/if}
      </section>
    </div>
  </div>
</div>

<style>
  .stats {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    font-size: 12.5px;
  }
  .tiles {
    display: flex;
    flex: none;
    border-bottom: 1px solid var(--line);
    overflow-x: auto;
  }
  .tile {
    display: flex;
    flex-direction: column;
    padding: 6px 12px;
    border-right: 1px solid var(--line);
    min-width: 84px;
    white-space: nowrap;
  }
  .tile b {
    font-size: 15px;
    font-variant-numeric: tabular-nums;
  }
  .tile span {
    font-size: 11px;
    color: var(--muted);
  }
  .tile.warnt b {
    color: var(--warn-text);
  }
  .cols {
    flex: 1;
    min-height: 0;
    display: grid;
  }
  .designs {
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .tw {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .side {
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 28px;
    padding: 0 8px 0 10px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
    flex: none;
    min-width: 0;
  }
  h3 {
    margin: 0;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    flex: none;
  }
  .hint {
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  p.hint {
    white-space: normal;
    margin: 4px 0;
  }
  .pad {
    padding: 0 10px;
  }
  .spacer {
    flex: 1;
  }
  .head button {
    font-size: 12px;
    padding: 1px 8px;
    height: 22px;
    flex: none;
  }
  .primary {
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
  }
  .prog {
    font-size: 11.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--bg);
    font-weight: 500;
    font-size: 11px;
    color: var(--muted);
    text-align: left;
    height: 24px;
    padding: 0 6px;
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
  }
  td {
    height: 24px;
    padding: 0 6px;
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
  }
  .n {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  th.n {
    text-align: right;
  }
  .nm {
    max-width: 280px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mono {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .muted {
    color: var(--muted);
  }
  .link,
  .sort {
    all: unset;
    cursor: pointer;
  }
  .link {
    color: var(--accent);
  }
  .link:disabled {
    color: var(--muted);
    cursor: default;
  }
  .link:hover:not(:disabled),
  .sort:hover {
    text-decoration: underline;
  }
  .sort.on {
    color: var(--fg);
  }
  .cost.old {
    color: var(--muted);
    font-style: italic;
  }
  .errt {
    color: var(--err);
  }
  .cbar {
    display: inline-block;
    vertical-align: middle;
    width: 48px;
    height: 5px;
    margin-right: 6px;
    border-radius: 3px;
    background: var(--line);
    overflow: hidden;
  }
  .cbar i {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .act {
    text-align: right;
    font-size: 11.5px;
  }
  .foot {
    margin: 0;
    padding: 4px 10px;
    font-size: 11px;
    color: var(--muted);
    border-top: 1px solid var(--line);
    flex: none;
  }
  .kinds td:first-child {
    padding-left: 10px;
  }
  .barc {
    width: 56px;
  }
  .unused {
    flex: 1;
    min-height: 0;
  }
  .unused .n {
    font-size: 11px;
    color: var(--muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 24px;
    padding: 0 10px;
    cursor: pointer;
  }
  .row:hover {
    background: var(--hover);
  }
  .row .p {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ico {
    display: inline-flex;
    flex: none;
  }
  .maybe {
    font-size: 10px;
    color: var(--muted);
    border: 1px solid var(--line);
    border-radius: 3px;
    padding: 0 3px;
  }
  .sz {
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
</style>
