<script lang="ts">
// Search and replace across the project (Ctrl+Shift+F, or "Search in
// project" in Ctrl+K): every match in designs, components, card files,
// yoshida.json, translations (lang/*.strings.json) and other text, grouped by file with what the replacement
// makes of it. A match leads to its place (the card in Data, the layer in
// Design, else the line in the JSON view). Replacing writes every changed
// file as one undo step, after a snapshot (the caller does both); a file
// that would no longer be readable is left as it is and named.

import { formatSize } from "../store";
import FoldAll from "../ui/FoldAll.svelte";
import Window from "../ui/Window.svelte";
import {
	decodeText,
	type FileResult,
	KINDS,
	type Match,
	planReplace,
	type Query,
	type ReplacePlan,
	SEARCH_LIMIT,
	type SearchResult,
	type Spot,
	searchFiles,
	spotAt,
} from "./find";
import type { SearchUi } from "./state.svelte";

let {
	ui,
	files,
	go,
	apply,
	linked = null,
}: {
	ui: SearchUi;
	files: ReadonlyMap<string, Uint8Array>;
	/** Shows the place of a match. */
	go: (spot: Spot) => void;
	/**
	 * Writes the plan `replan` makes of the files as they are then (after the
	 * snapshot it keeps first) as one undo step; resolves to what to tell.
	 */
	apply: (
		replan: (files: ReadonlyMap<string, Uint8Array>) => ReplacePlan,
		what: string,
	) => Promise<string>;
	/** The linked folder's name: replacing writes there too. */
	linked?: string | null;
} = $props();

const SHOWN = 1500;

let findEl: HTMLInputElement | undefined = $state();
let listEl: HTMLDivElement | undefined = $state();
let result = $state.raw<SearchResult | null>(null);
/** The files `result` was found in: a match unticked is known against these bytes. */
let searched: ReadonlyMap<string, Uint8Array> = new Map();
let preview = $state.raw<ReplacePlan | null>(null);
/** The replace field was used: matches show what they become. */
let armed = $state(false);
let message = $state("");
let busy = $state(false);

// Searched again shortly after the query or the files change.
$effect(() => {
	const q = ui.query;
	const f = files;
	const show = armed || q.replace !== "";
	void ui.excluded;
	const t = setTimeout(() => {
		result = q.text ? searchFiles(f, q) : null;
		searched = f;
		// Matches left out of a file that changed since no longer say which
		// ones: the file's matches are all left out now, and the window says
		// so, rather than another match at that offset left out (or this
		// one replaced).
		const stale = ui.staleIn(f);
		if (stale.length) {
			ui.drop(stale);
			for (const path of stale) {
				const keys = result?.files.find((r) => r.path === path)?.matches;
				if (keys?.length)
					ui.setOn(
						path,
						keys.map((m) => m.key),
						false,
						f.get(path),
					);
			}
			message = `${stale.join(", ")} changed since matches in ${stale.length === 1 ? "it were" : "them were"} unticked: all ${stale.length === 1 ? "its" : "their"} matches are unticked now. Tick the ones to replace.`;
			return;
		}
		const excluded = ui.excluded;
		preview =
			show && result?.total
				? planReplace(f, q, (p, m) => !excluded.has(`${p}\u0000${m.key}`))
				: null;
	}, 120);
	return () => clearTimeout(t);
});

$effect(() => {
	void ui.focusAsk;
	queueMicrotask(() => {
		findEl?.focus();
		findEl?.select();
	});
});

const refused = $derived(
	new Map((preview?.refused ?? []).map((r) => [r.path, r.why])),
);
const warned = $derived(
	new Map(
		(preview?.changes ?? [])
			.filter((c) => c.warning)
			.map((c) => [c.path, c.warning as string]),
	),
);

type Row = { file: FileResult; match?: Match };
const rows = $derived.by(() => {
	const out: Row[] = [];
	let shown = 0;
	for (const file of result?.files ?? []) {
		out.push({ file });
		if (ui.folded.has(file.path)) continue;
		for (const match of file.matches) {
			if (shown >= SHOWN) break;
			out.push({ file, match });
			shown++;
		}
	}
	return out;
});

const selectedCount = $derived.by(() => {
	let n = 0;
	for (const f of result?.files ?? [])
		for (const m of f.matches) if (ui.isOn(f.path, m.key)) n++;
	return n;
});

const plural = (n: number, w: string) =>
	`${n.toLocaleString("en")} ${w}${n === 1 ? "" : w.endsWith("h") ? "es" : "s"}`;

function fileState(f: FileResult): "on" | "off" | "some" {
	let on = 0;
	for (const m of f.matches) if (ui.isOn(f.path, m.key)) on++;
	return on === f.matches.length ? "on" : on ? "some" : "off";
}

function open(f: FileResult, m: Match) {
	const d = files.get(f.path);
	if (!d) return;
	const t = decodeText(d);
	if ("error" in t) return;
	go(spotAt(f.path, t.text, m.start, m.line, m.col));
}

/** The plan of a replace against `fs`; refused when unticked matches no longer hold. */
function planFor(
	fs: ReadonlyMap<string, Uint8Array>,
	q: Query,
	all: boolean,
): ReplacePlan {
	if (all) return planReplace(fs, q);
	const stale = ui.staleIn(fs);
	if (stale.length)
		return {
			changes: [],
			refused: stale.map((path) => ({
				path,
				why: "changed since matches in it were unticked; check the ticks again",
				count: 0,
			})),
			count: 0,
		};
	return planReplace(fs, q, (p, m) => ui.isOn(p, m.key));
}

async function run(all: boolean) {
	if (busy || !result?.total) return;
	const q = ui.query;
	const plan = planFor(files, q, all);
	if (!plan.changes.length) {
		message = plan.refused.length
			? `Nothing replaced: ${plan.refused.map((r) => `${r.path} ${r.why}`).join("; ")}.`
			: "Nothing to replace.";
		return;
	}
	busy = true;
	try {
		message = await apply(
			(fs) => planFor(fs, q, all),
			`replace "${q.text.length > 30 ? `${q.text.slice(0, 30)}…` : q.text}" with "${q.replace.length > 30 ? `${q.replace.slice(0, 30)}…` : q.replace}"`,
		);
		ui.reset();
	} finally {
		busy = false;
	}
}

function onkey(e: KeyboardEvent) {
	// The editor's own keys (nudge, delete, stage digits, review letters)
	// must not act on what is behind the window; undo and redo still do.
	const k = e.key.toLowerCase();
	if (!((e.ctrlKey || e.metaKey) && (k === "z" || k === "y")))
		e.stopPropagation();
	if (e.key === "Escape") {
		e.preventDefault();
		ui.close();
		return;
	}
	// Alt+C, Alt+W, Alt+R as in the file search (by key position, any layout).
	if (e.altKey && !e.ctrlKey && !e.metaKey) {
		const opt = (
			{ KeyC: "caseSensitive", KeyW: "wholeWord", KeyR: "regex" } as const
		)[e.code as "KeyC"];
		if (opt) {
			e.preventDefault();
			ui.set({ [opt]: !ui.query[opt] });
			return;
		}
	}
	const t = e.target as HTMLElement;
	if (
		(e.key === "ArrowDown" || e.key === "ArrowUp") &&
		(t === findEl || t.closest(".list"))
	) {
		const hits = [...(listEl?.querySelectorAll<HTMLElement>(".hit") ?? [])];
		if (!hits.length) return;
		e.preventDefault();
		const at = hits.indexOf(t);
		const next =
			e.key === "ArrowDown"
				? hits[Math.min(hits.length - 1, at + 1)]
				: at <= 0
					? null
					: hits[at - 1];
		(next ?? findEl)?.focus();
	}
}

function onFindKey(e: KeyboardEvent) {
	if (e.key === "Enter") {
		e.preventDefault();
		listEl?.querySelector<HTMLElement>(".hit")?.click();
	}
}

const kindCount = (id: keyof SearchResult["byKind"]) => result?.byKind[id] ?? 0;
const fileSize = (p: string) => formatSize(files.get(p)?.byteLength ?? 0);
</script>

<Window key="project-search" title="Search in project" width={620} height={560} minWidth={420} minHeight={260} onclose={ui.close}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="ps" onkeydown={onkey} data-testid="search-window">
    <div class="row">
      <div class="field" class:invalid={!!result?.error}>
        <input bind:this={findEl} class="input" placeholder="Search in every text file" aria-label="Search in project" spellcheck="false" autocomplete="off" value={ui.query.text} oninput={(e) => ui.set({ text: e.currentTarget.value })} onkeydown={onFindKey} data-testid="search-find" />
        <span class="toggles">
          <button class="toggle" aria-pressed={ui.query.caseSensitive} title="Match case (Alt+C)" aria-label="Match case" onclick={() => ui.set({ caseSensitive: !ui.query.caseSensitive })} data-testid="search-case">Aa</button>
          <button class="toggle word" aria-pressed={ui.query.wholeWord} title="Whole word (Alt+W)" aria-label="Whole word" onclick={() => ui.set({ wholeWord: !ui.query.wholeWord })} data-testid="search-word">ab</button>
          <button class="toggle" aria-pressed={ui.query.regex} title="Regular expression (Alt+R): $1 and \n in the replacement" aria-label="Regular expression" onclick={() => ui.set({ regex: !ui.query.regex })} data-testid="search-regex">.*</button>
        </span>
      </div>
    </div>
    <div class="row">
      <div class="field">
        <input class="input" placeholder="Replace with" aria-label="Replace with" spellcheck="false" autocomplete="off" value={ui.query.replace} onfocus={() => (armed = true)} oninput={(e) => ui.set({ replace: e.currentTarget.value })} data-testid="search-replace" />
      </div>
      <button disabled={busy || !selectedCount} onclick={() => run(false)} title="Replace the ticked matches, as one undo step" data-testid="search-replace-selected">Replace {selectedCount === result?.total ? '' : `${selectedCount.toLocaleString('en')} `}selected</button>
      <button disabled={busy || !result?.total} onclick={() => run(true)} title="Replace every match in the files searched, ticked or not, as one undo step" data-testid="search-replace-all">Replace all</button>
    </div>
    <div class="kinds" role="group" aria-label="File kinds">
      {#each KINDS as k}
        {@const on = ui.query.kinds.includes(k.id)}
        <button class="chip" class:on aria-pressed={on} onclick={() => ui.toggleKind(k.id)} title={on ? `Searching ${k.label.toLowerCase()} only (with the other ticked kinds)` : `Search only ${k.label.toLowerCase()}`} data-testid="search-kind-{k.id}">{k.label}{#if result}<span class="n">{kindCount(k.id).toLocaleString('en')}</span>{/if}</button>
      {/each}
    </div>
    <div class="sum" data-testid="search-summary" aria-live="polite">
      {#if result?.error}
        <span class="err">{result.error}</span>
      {:else if !ui.query.text}
        Type to search designs, components, card files, yoshida.json, translations and other text files.
      {:else if !result}
        Searching…
      {:else if !result.total}
        No matches.
      {:else}
        {plural(result.total, 'match')} in {plural(result.files.length, 'file')}{result.capped ? ` (the first ${SEARCH_LIMIT.toLocaleString('en')}; Replace all replaces every one)` : ''}{refused.size ? ` · ${plural(refused.size, 'file')} would not be readable and stay as they are` : ''}
        <span class="folds"><FoldAll what="files" total={result.files.length} shut={result.files.filter((f) => ui.folded.has(f.path)).length} oncollapse={() => ui.foldAll(result!.files.map((f) => f.path))} onexpand={() => ui.foldAll([])} /></span>
      {/if}
    </div>
    {#if result?.skipped.length}
      <div class="note warn" data-testid="search-skipped" title={result.skipped.map((s) => `${s.path}: ${s.why}`).join('\n')}>Not searched: {result.skipped.map((s) => s.path).join(', ')} (not UTF-8 text)</div>
    {/if}
    {#if message}
      <div class="note" role="status" data-testid="search-message">{message}</div>
    {/if}
    <div class="list" bind:this={listEl} data-testid="search-results">
      {#each rows as r (r.match ? `${r.file.path}\u0000${r.match.key}` : r.file.path)}
        {#if !r.match}
          {@const st = fileState(r.file)}
          {@const why = refused.get(r.file.path)}
          {@const warn = warned.get(r.file.path)}
          <div class="file" class:refused={!!why} data-testid="search-file" data-path={r.file.path}>
            <button class="fold" aria-label={ui.folded.has(r.file.path) ? 'Show matches' : 'Hide matches'} aria-expanded={!ui.folded.has(r.file.path)} onclick={() => ui.fold(r.file.path)}>{ui.folded.has(r.file.path) ? '▸' : '▾'}</button>
            <input type="checkbox" checked={st === 'on'} indeterminate={st === 'some'} aria-label="Replace in {r.file.path}" onchange={(e) => ui.setOn(r.file.path, r.file.matches.map((m) => m.key), e.currentTarget.checked, searched.get(r.file.path))} />
            <span class="path" title="{r.file.path} · {fileSize(r.file.path)}">{r.file.path}</span>
            <span class="kind">{KINDS.find((k) => k.id === r.file.kind)?.label}</span>
            {#if why}<span class="flag err" title="Left as it is: it {why}" data-testid="search-refused">⚠ stays: {why}</span>{:else if warn}<span class="flag warn" title="It {warn}">▲ {warn}</span>{/if}
            <span class="count">{r.file.matches.length.toLocaleString('en')}</span>
          </div>
        {:else}
          {@const m = r.match}
          <div class="match" class:off={!ui.isOn(r.file.path, m.key)}>
            <input type="checkbox" checked={ui.isOn(r.file.path, m.key)} aria-label="Replace at line {m.line}" onchange={(e) => ui.setOn(r.file.path, [m.key], e.currentTarget.checked, searched.get(r.file.path))} />
            <button class="hit" title="Go to line {m.line}, column {m.col}" onclick={() => open(r.file, m)} data-testid="search-hit" data-path={r.file.path} data-line={m.line}>
              <span class="ln">{m.line}</span>
              <span class="pre">{m.before}</span>{#if armed || ui.query.replace}<del>{m.text}</del><ins>{m.replacement}</ins>{:else}<mark>{m.text}</mark>{/if}<span class="post">{m.after}</span>
            </button>
          </div>
        {/if}
      {/each}
      {#if result && result.total > SHOWN}
        <div class="more">Showing {SHOWN.toLocaleString('en')} of {result.total.toLocaleString('en')} matches. Narrow the search to see the rest; Replace acts on all of them.</div>
      {/if}
    </div>
    <div class="foot">
      Replacing is one undo step (Ctrl+Z) and keeps a snapshot first (Project › Backup).{#if linked} Changed files are written to '{linked}' too.{/if} A file that would no longer be readable, or a CSV whose cells would move, is left as it is.
    </div>
  </div>
</Window>

<style>
  .folds {
    float: right;
    margin: -1px 0;
  }
  .ps {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    min-height: 0;
    flex: 1;
    font-size: 12px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .row > button {
    flex: none;
    height: 26px;
    font-size: 12px;
    padding: 0 8px;
    white-space: nowrap;
  }
  .field {
    flex: 1;
    min-width: 0;
    height: 26px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 0 3px 0 8px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  .field:focus-within {
    border-color: var(--accent);
  }
  .field.invalid {
    border-color: var(--err);
  }
  .input {
    flex: 1;
    min-width: 0;
    height: 100%;
    margin: 0;
    padding: 0;
    border: none !important;
    outline: none;
    background: transparent;
    color: var(--fg);
    font-family: var(--mono);
    font-size: 12px !important;
    box-shadow: none !important;
  }
  .toggles {
    display: flex;
    gap: 2px;
    flex: none;
  }
  .toggle {
    min-width: 22px;
    height: 20px;
    padding: 0 3px;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    font-weight: 600;
    line-height: 1;
  }
  .toggle.word {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .toggle:hover {
    background: var(--hover);
    color: var(--fg);
  }
  .toggle[aria-pressed="true"] {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
  }
  .kinds {
    display: flex;
    flex-wrap: wrap;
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
    font-variant-numeric: tabular-nums;
  }
  .sum {
    color: var(--muted);
    min-height: 16px;
  }
  .err {
    color: var(--err);
  }
  .warn {
    color: var(--warn-text);
  }
  .note {
    padding: 4px 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg-bar);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .list {
    flex: 1;
    min-height: 60px;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg-code, var(--bg));
  }
  .file {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 6px 0 2px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
  }
  .file.refused .path {
    color: var(--err);
  }
  .fold {
    border: none;
    background: none;
    padding: 0 2px;
    width: 18px;
    color: var(--muted);
  }
  .path {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .kind {
    color: var(--muted);
    flex: none;
  }
  .flag {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    flex: 1;
  }
  .count {
    margin-left: auto;
    flex: none;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .match {
    display: flex;
    align-items: center;
    gap: 4px;
    padding-left: 22px;
    height: 22px;
  }
  .match.off .hit {
    opacity: 0.5;
  }
  .hit {
    flex: 1;
    min-width: 0;
    display: block;
    text-align: left;
    border: none;
    border-radius: 0;
    background: none;
    padding: 0 6px 0 0;
    height: 22px;
    line-height: 22px;
    font-family: var(--mono);
    font-size: 12px;
    white-space: pre;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--fg);
  }
  .hit:hover,
  .hit:focus-visible {
    background: var(--hover);
    outline: none;
  }
  .hit:focus-visible {
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .ln {
    display: inline-block;
    min-width: 3em;
    color: var(--muted);
    text-align: right;
    margin-right: 8px;
  }
  mark {
    background: color-mix(in srgb, var(--accent) 28%, transparent);
    color: inherit;
    border-radius: 2px;
  }
  del {
    background: color-mix(in srgb, var(--err) 22%, transparent);
    color: inherit;
  }
  ins {
    background: color-mix(in srgb, var(--ok) 26%, transparent);
    color: inherit;
    text-decoration: none;
  }
  .more {
    padding: 6px 8px;
    color: var(--muted);
  }
  .foot {
    color: var(--muted);
    font-size: 11px;
    line-height: 1.4;
  }
</style>
