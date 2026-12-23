<script lang="ts">
// The language check: one list of every card whose text does not fit, is
// drawn much smaller or goes wrong otherwise in a language, or misses
// strings, for all target languages at once. It floats over the stages, so
// the list stays while each card is looked at (Review) or its strings are
// written (Translate). Only the rows in view are drawn.

import { setLabelByName } from "../settings/state.svelte";
import type { Project } from "../state/project.svelte";
import Select from "../ui/Select.svelte";
import Window from "../ui/Window.svelte";
import {
	type CheckRow,
	checkCounts,
	checkRows,
	type FindingKind,
	filterChecks,
	KINDS,
	type LangTexts,
} from "./langcheck";
import type { TranslateUi } from "./state.svelte";
import { stringsPath } from "./strings";

let {
	ui,
	project,
	languages,
	show,
}: {
	ui: TranslateUi;
	project: Project;
	languages: { source: string; targets: string[] };
	/** Goes to a row's card and language: in the stage shown (Review from the others), or in `stage`. */
	show: (row: CheckRow, stage?: "review" | "translate") => void;
} = $props();

const ROW = 42;

const targets = $derived(languages.targets);
const langs = $derived(new Set(targets.filter((l) => !ui.listOff.has(l))));
const sets = $derived(project.sets.filter((s) => s.ok));
const set = $derived(sets.some((s) => s.name === ui.listSet) ? ui.listSet : "");
const label = (name: string) => setLabelByName(name, project.sets);

$effect(() => {
	if (project.check) void ui.loadTexts([...targets], project.check);
});

const texts = $derived(
	new Map<string, LangTexts>([...ui.texts].map(([l, t]) => [l, t.result])),
);
const rows = $derived(
	checkRows(
		targets,
		project.sets,
		(lang, name) => ui.fit.get(`${lang}\u0000${name}`),
		texts,
	),
);
const filter = $derived({ langs, kinds: ui.listKinds, set });
const shown = $derived(filterChecks(rows, filter));
const counts = $derived(checkCounts(rows, filter));

/** The sets and languages a check covers, and how many of them are up to date or out of date. */
const cover = $derived.by(() => {
	let all = 0;
	let now = 0;
	let old = 0;
	for (const s of sets) {
		if (set && s.name !== set) continue;
		for (const l of langs) {
			all++;
			if (ui.fitOf(l, s.name)) now++;
			else if (ui.fit.has(`${l}\u0000${s.name}`)) old++;
		}
	}
	return { all, now, old };
});
const running = $derived(ui.fitRunning);
const about = $derived(
	!cover.all
		? "Choose a language."
		: cover.now === cover.all
			? "Checked."
			: cover.old
				? "Files changed since the check, or it was stopped: the list may be out of date."
				: cover.now
					? "Checked in part."
					: "Not checked yet: only missing strings and problems in the strings files are listed.",
);

const n = (k: number) => k.toLocaleString("en");
function check() {
	void ui.checkFit(
		[...langs],
		sets.filter((s) => !set || s.name === set).map((s) => s.name),
	);
}
function toggleLang(l: string) {
	const next = new Set(ui.listOff);
	if (!next.delete(l)) next.add(l);
	ui.listOff = next;
}
function toggleKind(k: FindingKind) {
	const next = new Set(ui.listKinds);
	if (!next.delete(k)) next.add(k);
	ui.listKinds = next;
}

// ------------------------------------------------------------ the list

let box: HTMLDivElement | undefined = $state();
let top = $state(0);
let h = $state(0);
const first = $derived(Math.max(0, Math.floor(top / ROW) - 6));
const last = $derived(Math.min(shown.length, Math.ceil((top + h) / ROW) + 6));
const at = $derived(shown.findIndex((r) => r.key === ui.listAt));
const picked = $derived(at < 0 ? undefined : shown[at]);

function pick(r: CheckRow) {
	ui.listAt = r.key;
	show(r);
	box?.focus();
}

function step(to: number) {
	const i = Math.max(0, Math.min(shown.length - 1, to));
	if (!shown[i]) return;
	if (box) {
		if (i * ROW < box.scrollTop) box.scrollTop = i * ROW;
		else if ((i + 1) * ROW > box.scrollTop + box.clientHeight)
			box.scrollTop = (i + 1) * ROW - box.clientHeight;
	}
	pick(shown[i]);
}

function onkey(e: KeyboardEvent) {
	// The keys of the stage behind (approve, digits) are not this window's.
	const k = e.key.toLowerCase();
	if (!((e.ctrlKey || e.metaKey) && (k === "z" || k === "y")))
		e.stopPropagation();
	// An open Select closes itself first.
	if (e.key === "Escape" && !e.defaultPrevented) {
		e.preventDefault();
		ui.listOpen = false;
	}
}
function onlist(e: KeyboardEvent) {
	if (e.ctrlKey || e.metaKey || e.altKey) return;
	const page = Math.max(1, Math.floor(h / ROW) - 1);
	if (e.key === "ArrowDown") step(at + 1);
	else if (e.key === "ArrowUp") step(at < 0 ? 0 : at - 1);
	else if (e.key === "PageDown") step(at + page);
	else if (e.key === "PageUp") step(at - page);
	else if (e.key === "Home") step(0);
	else if (e.key === "End") step(shown.length - 1);
	else if (e.key === "Enter" && picked) show(picked);
	else return;
	e.preventDefault();
}
const inWords = (r: CheckRow) => r.findings.map((f) => f.message).join("\n");
/** A design's own texts and a strings file have no card to review. */
const noCard = $derived((picked?.index ?? null) === null);
</script>

<Window key="lang-check" title="Language check" width={600} height={460} minWidth={380} minHeight={240} onclose={() => (ui.listOpen = false)}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="lc" onkeydown={onkey} data-testid="lang-check">
    <div class="chips" role="group" aria-label="Languages">
      {#each targets as l (l)}
        <button class="chip mono" class:on={langs.has(l)} aria-pressed={langs.has(l)} disabled={!!running} onclick={() => toggleLang(l)} title={project.files.has(stringsPath(l)) ? `Check and list ${l}` : `${l} has no strings file yet: every text is drawn in ${languages.source}`} data-testid="lang-check-lang-{l}">{l}<span class="n">{n(counts.langs.get(l) ?? 0)}</span></button>
      {/each}
      <span class="spacer"></span>
      <Select compact caption="Set" label="Set" value={set} disabled={!!running} options={[{ value: '', label: 'All sets' }, ...sets.map((s) => ({ value: s.name, label: label(s.name) }))]} onchange={(v) => (ui.listSet = v)} />
    </div>
    <div class="chips" role="group" aria-label="Problems">
      {#each KINDS as k (k.id)}
        <button class="chip" class:on={ui.listKinds.has(k.id)} aria-pressed={ui.listKinds.has(k.id)} onclick={() => toggleKind(k.id)} title={k.title} data-testid="lang-check-kind-{k.id}">{k.label}<span class="n">{n(counts.kinds.get(k.id) ?? 0)}</span></button>
      {/each}
    </div>
    <div class="run">
      {#if running}
        <button onclick={() => ui.stopFit()} data-testid="lang-check-stop">Stop</button>
        <span class="track" role="progressbar" aria-label="Cards checked" aria-valuemin="0" aria-valuemax={running.total} aria-valuenow={running.done}><span style:width="{running.total ? (100 * running.done) / running.total : 0}%"></span></span>
        <span class="state" data-testid="lang-check-progress">{n(running.done)} of {n(running.total)} cards</span>
      {:else}
        <button class="primary" disabled={!cover.all} onclick={check} title="Evaluate every card in the languages chosen and in {languages.source}, without drawing it. Only what changed since the last check is done again." data-testid="lang-check-run">{cover.now || cover.old ? 'Check again' : 'Check cards'}</button>
        <span class="state" data-testid="lang-check-state">{about}</span>
      {/if}
    </div>
    <div class="list" role="listbox" tabindex="0" aria-label="Cards to look at" aria-activedescendant={at >= first && at < last ? `lang-check-${at}` : undefined} bind:this={box} bind:clientHeight={h} onscroll={(e) => (top = e.currentTarget.scrollTop)} onkeydown={onlist} data-testid="lang-check-list">
      {#if shown.length}
        <div class="all" role="presentation" style:height="{shown.length * ROW}px">
          {#each shown.slice(first, last) as r, i (r.key)}
            <!-- The list has the focus and the keys. -->
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div class="row" class:on={r.key === ui.listAt} id="lang-check-{first + i}" role="option" tabindex="-1" aria-selected={r.key === ui.listAt} style:top="{(first + i) * ROW}px" style:height="{ROW}px" onclick={() => pick(r)} title={inWords(r)} data-testid="lang-check-row" data-lang={r.lang} data-card={r.name}>
              <span class="lang mono">{r.lang}</span>
              <span class="what">
                <span class="name"><b class="mono">{r.name}</b>{#if r.set}<span class="muted">{label(r.set)}</span>{/if}</span>
                <span class="msg" class:err={r.findings.some((f) => f.error)} class:soft={r.findings.every((f) => f.kind === 'missing')}>{r.findings.map((f) => f.message).join(' · ')}</span>
              </span>
            </div>
          {/each}
        </div>
      {:else}
        <p class="none" data-testid="lang-check-none">{rows.length ? 'Nothing fits the filters.' : cover.all && cover.now === cover.all ? 'Every card is fine in every language.' : 'Nothing found so far.'}</p>
      {/if}
    </div>
    <div class="foot">
      <span class="muted" data-testid="lang-check-sum">{n(shown.length)} to look at</span>
      <span class="spacer"></span>
      <button disabled={noCard} onclick={() => picked && show(picked, 'review')} data-testid="lang-check-review">Open in Review</button>
      <button disabled={!picked} onclick={() => picked && show(picked, 'translate')} data-testid="lang-check-translate">Open in Translate</button>
    </div>
  </div>
</Window>

<style>
  .lc {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    font-size: 12px;
  }
  .chips,
  .run,
  .foot {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    min-width: 0;
  }
  .chips {
    flex-wrap: wrap;
    max-height: 84px;
    overflow: auto;
    gap: 4px;
  }
  .chip {
    height: 22px;
    padding: 0 8px;
    font-size: 12px;
    border-radius: 11px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .chip.on {
    background: var(--sel);
    border-color: var(--accent);
  }
  .chip .n {
    color: var(--muted);
    font-family: var(--sans, inherit);
    font-variant-numeric: tabular-nums;
  }
  .spacer {
    flex: 1;
  }
  .run button,
  .foot button {
    flex: none;
    height: 26px;
    padding: 0 10px;
    font-size: 12px;
  }
  .state,
  .muted {
    color: var(--muted);
  }
  .state {
    min-width: 0;
    font-variant-numeric: tabular-nums;
  }
  .track {
    flex: 1;
    height: 4px;
    border-radius: 2px;
    background: var(--line);
    overflow: hidden;
  }
  .track span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .mono {
    font-family: var(--mono);
  }
  .list {
    flex: 1;
    min-height: 60px;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  .list:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .all {
    position: relative;
  }
  .row {
    position: absolute;
    inset: 0 0 auto;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 8px;
    border-bottom: 1px solid var(--line);
    cursor: pointer;
  }
  .row:hover {
    background: var(--hover);
  }
  .row.on {
    background: var(--sel);
  }
  .lang {
    flex: none;
    min-width: 28px;
    color: var(--muted);
  }
  .what {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    display: flex;
    gap: 8px;
    min-width: 0;
  }
  .name b {
    font-weight: 600;
  }
  .name b,
  .name .muted,
  .msg {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .msg {
    color: var(--warn-text);
  }
  .msg.err {
    color: var(--err);
  }
  .msg.soft {
    color: var(--muted);
  }
  .none {
    margin: 16px;
    color: var(--muted);
  }
</style>
