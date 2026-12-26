<script lang="ts">
// Card import in the Data stage: pick, drop or paste a table, map its
// columns to the set's params, choose how it joins the cards, and see
// every card and cell it would change before anything is written. Only
// "Import" writes, as one undo step (the stage does it); cancelling leaves
// the file as it was.
import { onMount, tick } from "svelte";
import type { Param } from "../engine";
import { Panel, winW } from "../state/layout.svelte";
import Icon from "../ui/Icon.svelte";
import PanelSplit from "../ui/PanelSplit.svelte";
import Select, { type Option } from "../ui/Select.svelte";
import { type CardsFile, cardCount } from "./cardsfile";
import {
	type Decimal,
	type Delimiter,
	decodeBytes,
	detectDecimal,
	guessMapping,
	type ImportOptions,
	type ImportPlan,
	planImport,
	type RowPlan,
	readSource,
	type Source,
	setTarget,
	type Target,
} from "./importer";

let {
	params,
	file,
	path,
	dropped = null,
	onapply,
	oncancel,
}: {
	params: Param[];
	/** The set's card file as it is now (the plan is worked out against it). */
	file: CardsFile;
	path: string;
	/** A file dropped on the stage, read at once. */
	dropped?: File | null;
	/** Writes the import; returns whether it was written. */
	onapply: (src: Source, map: Target[], opts: ImportOptions) => boolean;
	oncancel: () => void;
} = $props();

type Raw = { name: string; text: string; note?: string };

let raw = $state<Raw | null>(null);
let reading = $state("");
let error = $state("");
let delimiter = $state<Delimiter | "json" | null>(null);
let header = $state(true);
let map = $state<Target[]>([]);
let opts = $state<ImportOptions>({
	mode: "update",
	missing: "keep",
	empty: "clear",
	decimal: ".",
});
let show = $state<"all" | "new" | "changed" | "unchanged" | "problems">("all");
let pasteBox: HTMLTextAreaElement | undefined = $state();
let chooser: HTMLInputElement | undefined = $state();
let over = $state(false);
let root: HTMLDivElement | undefined = $state();

const source = $derived.by((): Source | null => {
	if (!raw) return null;
	try {
		return readSource(raw.name, raw.text, {
			delimiter: delimiter && delimiter !== "json" ? delimiter : undefined,
			header,
		});
	} catch (e) {
		return null;
	}
});
const sourceError = $derived.by(() => {
	if (!raw || source) return "";
	try {
		readSource(raw.name, raw.text);
		return "";
	} catch (e) {
		return `${raw.name} cannot be read: ${(e as Error).message}`;
	}
});

const plan = $derived.by((): ImportPlan | null =>
	source && map.length === source.header.length
		? planImport(source, map, params, file, opts)
		: null,
);

const numberMapped = $derived(
	map.some((t) => {
		if (t.kind !== "param") return false;
		const p = params.find((x) => x.name === t.name);
		return p?.type === "number" || p?.type === "integer";
	}),
);

/** A new source: guess the mapping, the mode and the decimal separator. */
function adopt(s: Source) {
	map = guessMapping(s.header, params, !header);
	const hasId = map.some((t) => t.kind === "id");
	opts.mode = hasId && cardCount(file) ? "update" : "append";
	opts.decimal = detectDecimal(s, map, params);
	show = "all";
}

async function load(r: Raw) {
	error = "";
	raw = r;
	delimiter = null;
	header = true;
	await tick();
	if (source) {
		delimiter = source.kind === "json" ? "json" : (source.delimiter ?? ",");
		adopt(source);
	}
	// The paste box is gone: keep the keys (Esc, Ctrl+Enter) in the panel.
	await tick();
	if (!root?.contains(document.activeElement)) root?.focus();
}

async function readFile(f: File) {
	if (f.size > 64 * 1024 * 1024) {
		error = `${f.name} is ${Math.round(f.size / 1048576)} MB; import at most 64 MB at a time.`;
		return;
	}
	reading = `Reading ${f.name}…`;
	// Let the message show before the work starts.
	await new Promise((r) => setTimeout(r, 0));
	try {
		const bytes = new Uint8Array(await f.arrayBuffer());
		const d = decodeBytes(bytes);
		await load({ name: f.name, text: d.text, note: d.note });
	} catch (e) {
		error = `${f.name} cannot be read: ${(e as Error).message}`;
	} finally {
		reading = "";
	}
}

function readPasted(text: string) {
	if (!text.trim()) return;
	load({ name: "pasted cells", text });
}

function setDelimiter(v: string) {
	delimiter = v as Delimiter | "json";
	tick().then(() => source && adopt(source));
}

function setHeader(v: boolean) {
	header = v;
	tick().then(() => source && adopt(source));
}

onMount(() => {
	if (dropped) readFile(dropped);
	else pasteBox?.focus();
});

// ------------------------------------------------------------ mapping

function targetValue(t: Target): string {
	return t.kind === "param"
		? `p:${t.name}`
		: t.kind === "keep"
			? `k:${t.key}`
			: t.kind;
}

function targetOptions(name: string, col: number): Option[] {
	const out: Option[] = [
		{ value: "ignore", label: "Ignore", detail: "not imported" },
		{ value: "id", label: "id", detail: "the card id" },
		...params.map(
			(p): Option => ({
				value: `p:${p.name}`,
				label: p.name,
				detail: p.type,
				group: "Params",
			}),
		),
	];
	const key = name.trim();
	if (key && guessed[col]?.kind === "ignore" && !key.startsWith("Column "))
		out.push({
			value: `k:${key}`,
			label: `Keep as '${key}'`,
			detail: "a key no param reads",
			divider: true,
		});
	return out;
}

function choose(col: number, v: string) {
	const t: Target =
		v === "ignore"
			? { kind: "ignore" }
			: v === "id"
				? { kind: "id" }
				: v.startsWith("p:")
					? { kind: "param", name: v.slice(2) }
					: { kind: "keep", key: v.slice(2) };
	map = setTarget(map, col, t);
	if (t.kind === "param" && source) {
		const p = params.find((x) => x.name === t.name);
		if (p?.type === "number" || p?.type === "integer")
			opts.decimal = detectDecimal(source, map, params);
	}
	if (opts.mode === "update" && !map.some((m) => m.kind === "id"))
		opts.mode = "append";
}

function sample(col: number): string {
	if (!source) return "";
	for (const r of source.rows.slice(0, 50)) {
		const v = r[col];
		if (v !== undefined && v !== null && v !== "")
			return (typeof v === "object" ? JSON.stringify(v) : String(v)).replace(
				/\r?\n/g,
				" ↵ ",
			);
	}
	return "";
}

const unmapped = $derived(
	params
		.map((p) => p.name)
		.filter((n) => !map.some((t) => t.kind === "param" && t.name === n)),
);
/** What each column would map to by its name alone: columns that map to nothing are unknown. */
const guessed = $derived(
	source ? guessMapping(source.header, params, !header) : [],
);
const unknownIgnored = $derived(
	source
		? source.header.filter(
				(_, i) => map[i]?.kind === "ignore" && guessed[i]?.kind === "ignore",
			)
		: [],
);

// ------------------------------------------------------------ preview

const cols = $derived(
	map
		.map((t, i) => ({ t, i }))
		.filter((c) => c.t.kind !== "ignore")
		.sort((a, b) => (a.t.kind === "id" ? -1 : b.t.kind === "id" ? 1 : 0)),
);

const rows = $derived.by((): RowPlan[] => {
	if (!plan) return [];
	if (show === "all") return plan.rows;
	if (show === "problems")
		return plan.rows.filter(
			(r) => r.problem || r.cells.some((c) => c?.problem),
		);
	return plan.rows.filter((r) => r.status === show);
});

const ROW = 22;
let box: HTMLDivElement | undefined = $state();
let top = $state(0);
let viewH = $state(400);
const first = $derived(Math.max(0, Math.floor(top / ROW) - 8));
const last = $derived(
	Math.min(rows.length, Math.ceil((top + viewH) / ROW) + 8),
);

$effect(() => {
	void show;
	if (box) {
		box.scrollTop = 0;
		top = 0;
	}
});

const colWidth = (t: Target) => (t.kind === "id" ? 110 : 150);
const template = $derived(
	`52px 78px ${cols.map((c) => `${colWidth(c.t)}px`).join(" ")}`,
);
const width = $derived(52 + 78 + cols.reduce((s, c) => s + colWidth(c.t), 0));

const statusText: Record<RowPlan["status"], string> = {
	new: "new",
	changed: "changed",
	unchanged: "same",
	skipped: "left out",
};

const label = (t: Target) =>
	t.kind === "param" ? t.name : t.kind === "keep" ? t.key : "id";

function cellTitle(r: RowPlan, ci: number): string {
	const c = r.cells[ci];
	if (!c) return "";
	const parts: string[] = [];
	if (c.problem)
		parts.push(
			`${c.problem}${c.level === "error" ? " (left out)" : " (written anyway)"}`,
		);
	if (r.target >= 0 && c.changed)
		parts.push(`was: ${c.was === "" ? "(default)" : c.was}`);
	if (r.target >= 0 && !c.changed && c.value === undefined && c.was)
		parts.push("empty: the card keeps its value");
	return parts.join("\n");
}

// ------------------------------------------------------------ apply

const nothing = $derived(
	!!plan && !plan.counts.new && !plan.counts.changed && !plan.counts.removed,
);

function apply() {
	if (!source || !plan || plan.blocked || nothing) return;
	if (onapply(source, map, { ...opts })) oncancel();
}

function onkeydown(e: KeyboardEvent) {
	if (e.key === "Escape" && !document.querySelector('.pop [role="listbox"]')) {
		e.preventDefault();
		e.stopPropagation();
		oncancel();
	} else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
		e.preventDefault();
		apply();
	}
}

function ondrop(e: DragEvent) {
	const f = e.dataTransfer?.files[0];
	over = false;
	if (!f) return;
	e.preventDefault();
	readFile(f);
}

const summaryParts = $derived.by(() => {
	if (!plan || plan.blocked) return [];
	const c = plan.counts;
	const out: { text: string; cls?: string; title?: string }[] = [
		{ text: plural(c.new, "new card"), cls: "b" },
		{ text: `${c.changed.toLocaleString()} changed` },
		{ text: `${c.unchanged.toLocaleString()} unchanged` },
	];
	if (c.skipped)
		out.push({ text: `${plural(c.skipped, "row")} left out`, cls: "e" });
	if (c.errors)
		out.push({
			text: `${plural(c.errors, "cell")} with problems left out`,
			cls: "e",
		});
	if (c.warnings) out.push({ text: plural(c.warnings, "warning"), cls: "w" });
	if (c.removed)
		out.push({
			text: `${plural(c.removed, "card")} deleted (${plan.removedIds.slice(0, 4).join(", ")}${plan.removedIds.length > 4 ? ", …" : ""})`,
			cls: "e",
			title: plan.removedIds.join(", "),
		});
	if (plan.kept.length) {
		const name = (k: ImportPlan["kept"][number]) =>
			k.why === "duplicate"
				? `${k.id} (a second card with that id)`
				: `card ${k.row + 1} (cannot be read)`;
		out.push({
			text: `${plural(plan.kept.length, "card")} not deleted: ${plan.kept.slice(0, 3).map(name).join(", ")}${plan.kept.length > 3 ? ", …" : ""}; fix ${plan.kept.length === 1 ? "it" : "them"} in the file`,
			cls: "w",
			title: plan.kept.map(name).join("\n"),
		});
	}
	return out;
});

function plural(n: number, one: string, many = `${one}s`) {
	return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

let bodyW = $state(0);
const columnsW = new Panel("data.import", {
	size: 300,
	min: 200,
	room: () => (bodyW || winW()) - 260,
});
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  bind:this={root}
  class="import"
  class:over
  tabindex="-1"
  role="region"
  aria-label="Import cards"
  data-testid="import"
  data-keys="own"
  {onkeydown}
  ondragover={(e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    over = true;
  }}
  ondragleave={(e) => {
    if (!e.relatedTarget || !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) over = false;
  }}
  {ondrop}>
  <div class="bar" role="toolbar" aria-label="Import">
    <b>Import cards</b>
    <span class="muted">into <span class="mono">{path}</span></span>
    {#if source}
      <span class="sep"></span>
      <span class="src" title={source.name}><Icon name="file" /> {source.name}</span>
      <span class="muted">{plural(source.rows.length, 'row')}</span>
      {#if source.kind === 'delimited' || delimiter === 'json'}
        <Select compact label="Format" caption="Format" value={delimiter ?? ','} onchange={setDelimiter} options={[
          { value: ',', label: 'CSV ,' },
          { value: ';', label: 'CSV ;', detail: 'semicolons' },
          { value: '\t', label: 'TSV', detail: 'tabs' },
          ...(raw && /^\s*[[{]/.test(raw.text) ? [{ value: 'json', label: 'JSON' }] : []),
        ]} />
      {/if}
      {#if source.kind === 'delimited'}
        <label class="chk" title="The first row names the columns"><input type="checkbox" checked={header} onchange={(e) => setHeader(e.currentTarget.checked)} data-testid="import-header" /> Header row</label>
      {/if}
      {#if numberMapped}
        <Select compact label="Decimal separator" caption="Decimal" title="How the numbers in the file write decimals: 1.5 or 1,5. A number written the other way is a problem, never a different number." value={opts.decimal} onchange={(v) => (opts.decimal = v as Decimal)} options={[
          { value: '.', label: '1.5', detail: 'point' },
          { value: ',', label: '1,5', detail: 'comma' },
        ]} />
      {/if}
      <button class="mini" onclick={() => { raw = null; map = []; tick().then(() => pasteBox?.focus()); }} title="Pick another file or paste other cells">Other file…</button>
    {/if}
    <span class="spacer"></span>
    <button class="ic" onclick={oncancel} title="Cancel: nothing is written (Esc)" aria-label="Cancel the import"><Icon name="close" /></button>
  </div>

  {#if !source}
    <div class="pick">
      <div class="zone" class:over>
        <Icon name="upload" />
        <p><b>Drop a CSV, TSV or JSON file here</b>, or</p>
        <button class="primary" onclick={() => chooser?.click()} data-testid="import-choose">Choose file…</button>
        <input bind:this={chooser} type="file" accept=".csv,.tsv,.tab,.txt,.json,text/csv,text/tab-separated-values,application/json,text/plain" hidden onchange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) readFile(f);
        }} data-testid="import-file" />
        <textarea
          bind:this={pasteBox}
          class="paste"
          placeholder="…or paste cells from a spreadsheet here (Ctrl+V)"
          aria-label="Paste cells"
          data-testid="import-paste"
          onpaste={(e) => {
            const t = e.clipboardData?.getData('text/plain') ?? '';
            if (t) {
              e.preventDefault();
              readPasted(t);
            }
          }}
          onkeydown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              e.stopPropagation();
              readPasted(e.currentTarget.value);
            }
          }}></textarea>
        <p class="muted small">The first row names the columns; they are matched by name to the id and the params ({params.map((p) => p.name).join(', ') || 'none'}). Nothing is written until you press Import.</p>
        {#if reading}<p role="status">{reading}</p>{/if}
        {#if error || sourceError}<p class="err" role="alert">{error || sourceError}</p>{/if}
      </div>
    </div>
  {:else}
    <div class="body" bind:clientWidth={bodyW} style:grid-template-columns="{columnsW.css()} 1px minmax(0, 1fr)">
      <aside class="side" aria-label="Columns">
        <h4>Columns <span class="muted">→ params</span></h4>
        <ul class="cols" data-testid="import-map">
          {#each source.header as h, i (i)}
            <li class:off={map[i]?.kind === 'ignore'}>
              <div class="cn">
                <span class="name" title={h}>{h}</span>
                {#if plan?.columnProblems[i]}<span class="badge" title="Cells of this column with a problem">{plan.columnProblems[i]}</span>{/if}
              </div>
              <div class="cs" title={sample(i)}>{sample(i) || '—'}</div>
              <div class="ct">
                <Select compact label={`Import ${h} as`} value={map[i] ? targetValue(map[i]) : 'ignore'} options={targetOptions(h, i)} onchange={(v) => choose(i, v)} />
              </div>
            </li>
          {/each}
        </ul>
        {#if unknownIgnored.length}
          <p class="note">Not params, ignored: {unknownIgnored.join(', ')}. Pick a param, or "Keep as" to store them on the cards.</p>
        {/if}
        {#if unmapped.length}
          <p class="note" data-testid="import-unmapped">Not in the import: {unmapped.join(', ')}. Cards keep their values of these.</p>
        {/if}

        <h4>How</h4>
        <div class="opts">
          <span class="seg" role="radiogroup" aria-label="How to import">
            <label class:on={opts.mode === 'append'}><input type="radio" name="import-mode" value="append" bind:group={opts.mode} /> Add as new</label>
            <label class:on={opts.mode === 'update'} class:dis={!map.some((t) => t.kind === 'id')} title={map.some((t) => t.kind === 'id') ? 'Rows with the id of a card change it; other rows are new cards' : 'Map a column to id first'}><input type="radio" name="import-mode" value="update" bind:group={opts.mode} disabled={!map.some((t) => t.kind === 'id')} /> Update by id</label>
          </span>
          {#if opts.mode === 'update'}
            <span class="row">Cards not in the import
              <Select compact label="Cards not in the import" value={opts.missing} onchange={(v) => (opts.missing = v as ImportOptions['missing'])} options={[
                { value: 'keep', label: 'Keep' },
                { value: 'delete', label: 'Delete', detail: 'undo brings them back' },
              ]} />
            </span>
            <span class="row">Empty cells
              <Select compact label="Empty cells" value={opts.empty} onchange={(v) => (opts.empty = v as ImportOptions['empty'])} options={[
                { value: 'clear', label: 'Clear', detail: 'the card uses the default' },
                { value: 'keep', label: 'Keep the value' },
              ]} />
            </span>
          {:else}
            <p class="note">Every row becomes a new card after the last one; ids already in the set get another.</p>
          {/if}
        </div>
        {#if source.notes.length || raw?.note}
          <p class="note">{[raw?.note, ...source.notes].filter(Boolean).join(' ')}</p>
        {/if}
      </aside>
      <PanelSplit panel={columnsW} label="Columns width" />

      <div class="prev">
        <div class="filters" role="radiogroup" aria-label="Show">
          {#if plan}
            {#each [['all', 'All', plan.rows.length], ['new', 'New', plan.counts.new], ['changed', 'Changed', plan.counts.changed], ['unchanged', 'Unchanged', plan.counts.unchanged], ['problems', 'Problems', plan.rows.filter((r) => r.problem || r.cells.some((c) => c?.problem)).length]] as [k, l, n] (k)}
              <button role="radio" aria-checked={show === k} class:on={show === k} onclick={() => (show = k as typeof show)} data-testid={`import-show-${k}`}>{l} <span class="n">{n.toLocaleString()}</span></button>
            {/each}
          {/if}
        </div>
        {#if plan?.blocked}
          <p class="block" role="alert">{plan.blocked}</p>
        {:else}
          <div class="table" bind:this={box} bind:clientHeight={viewH} onscroll={() => (top = box?.scrollTop ?? 0)} role="table" aria-label="Preview" aria-rowcount={rows.length + 1} data-testid="import-preview">
            <div class="inner" style:width="{width}px" style:height="{24 + rows.length * ROW}px" style:--cols={template}>
              <div class="head" role="row">
                <span class="h" role="columnheader" title="The row in the file, as a spreadsheet numbers it">row</span>
                <span class="h" role="columnheader">card</span>
                {#each cols as c (c.i)}
                  <span class="h" role="columnheader" title={`${source.header[c.i]} → ${label(c.t)}`}><b>{label(c.t)}</b>{#if source.header[c.i].trim() !== label(c.t)}<span class="from"> ← {source.header[c.i]}</span>{/if}</span>
                {/each}
              </div>
              {#each rows.slice(first, last) as r, k (r.src)}
                <div class="r s-{r.status}" role="row" style:top="{24 + (first + k) * ROW}px" data-line={r.line}>
                  <span class="c ln" role="cell">{r.line}</span>
                  <span class="c st" role="cell" class:bad={r.level === 'error'} class:warn={r.level === 'warn'} title={r.problem ?? ''}>{statusText[r.status]}</span>
                  {#each cols as col (col.i)}
                    {@const c = r.cells[col.i]}
                    <span
                      class="c"
                      role="cell"
                      class:chg={c?.changed && r.target >= 0}
                      class:bad={c?.level === 'error'}
                      class:warn={c?.level === 'warn'}
                      class:kept={!!c && r.target >= 0 && !c.changed && c.value === undefined && !!c.was}
                      title={cellTitle(r, col.i)}>{#if c && r.target >= 0 && !c.changed && c.value === undefined && c.was}{c.was}{:else}{c?.text ?? ''}{/if}</span>
                  {/each}
                </div>
              {/each}
            </div>
            {#if !rows.length}<p class="none">No rows to show.</p>{/if}
          </div>
        {/if}
      </div>
    </div>

    <div class="foot">
      {#if plan && !plan.blocked}
        <span class="sum" data-testid="import-summary">
          {#each summaryParts as part, i (i)}{#if i}<span class="dot">{" · "}</span>{/if}<span class={part.cls} title={part.title}>{part.text}</span>{/each}
        </span>
      {/if}
      <span class="spacer"></span>
      <button onclick={oncancel} data-testid="import-cancel">Cancel</button>
      <button class="primary" disabled={!plan || !!plan.blocked || nothing} onclick={apply} title="Write the import into the card file as one step (Ctrl+Enter); undo takes it back" data-testid="import-apply">Import</button>
    </div>
  {/if}
</div>

<style>
  .import:focus {
    outline: none;
  }
  .import {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    font-size: 12.5px;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 6px 0 10px;
    border-bottom: 1px solid var(--line);
    flex: none;
    min-width: 0;
    white-space: nowrap;
  }
  .bar :global(.select) {
    height: 24px;
    font-size: 12px;
    padding: 2px 8px;
  }
  .bar button {
    font-size: 12px;
    height: 24px;
    padding: 2px 8px;
    display: inline-flex;
    align-items: center;
  }
  .bar .ic {
    padding: 2px 6px;
  }
  .sep {
    width: 1px;
    height: 16px;
    background: var(--line);
    margin: 0 4px;
  }
  .src {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chk {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
  }
  .spacer {
    flex: 1;
  }
  .pick {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 24px;
  }
  .zone {
    max-width: 560px;
    margin: 0 auto;
    padding: 20px 24px;
    border: 1px dashed var(--line-strong);
    border-radius: 8px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    text-align: center;
  }
  .zone.over,
  .import.over .zone {
    border-color: var(--accent);
    background: var(--sel);
  }
  .zone p {
    margin: 0;
  }
  .paste {
    width: 100%;
    height: 96px;
    resize: vertical;
    font: 12px var(--mono);
    box-sizing: border-box;
  }
  .primary {
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
  }
  .primary:disabled {
    opacity: 0.5;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: grid;
  }
  .side {
    min-height: 0;
    overflow: auto;
    background: var(--bg-bar);
    padding-bottom: 8px;
  }
  h4 {
    margin: 0;
    padding: 8px 10px 4px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    font-weight: 600;
  }
  h4 .muted {
    text-transform: none;
    letter-spacing: 0;
    font-weight: 400;
  }
  .cols {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .cols li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 132px;
    grid-template-rows: 16px 14px;
    column-gap: 6px;
    padding: 3px 8px 3px 10px;
    border-bottom: 1px solid var(--line);
    align-items: center;
  }
  .cols li.off .name {
    color: var(--muted);
    font-weight: 400;
  }
  .cn {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .name {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    flex: none;
    font-size: 10px;
    padding: 0 5px;
    border-radius: 7px;
    background: color-mix(in srgb, var(--err) 16%, var(--bg));
    color: var(--err);
    font-variant-numeric: tabular-nums;
  }
  .cs {
    grid-row: 2;
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--mono);
  }
  .ct {
    grid-row: 1 / 3;
    grid-column: 2;
    min-width: 0;
  }
  .ct :global(.select) {
    width: 100%;
    height: 24px;
    font-size: 12px;
    padding: 2px 8px;
  }
  .note {
    margin: 6px 10px 0;
    font-size: 11.5px;
    color: var(--muted);
    line-height: 1.4;
  }
  .opts {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 2px 10px;
  }
  .opts .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
  }
  .opts .row :global(.select) {
    height: 24px;
    font-size: 12px;
    padding: 2px 8px;
    min-width: 120px;
  }
  .opts .note {
    margin: 0;
  }
  .seg {
    display: flex;
  }
  .seg label {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 24px;
    border: 1px solid var(--line-strong);
    font-size: 12px;
    cursor: pointer;
    background: var(--bg);
  }
  .seg label:first-child {
    border-radius: 6px 0 0 6px;
  }
  .seg label:last-child {
    border-radius: 0 6px 6px 0;
    margin-left: -1px;
  }
  .seg label.on {
    background: var(--sel);
    border-color: var(--accent);
    position: relative;
    z-index: 1;
  }
  .seg label.dis {
    opacity: 0.5;
    cursor: default;
  }
  .seg input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .seg label:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .prev {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .filters {
    display: flex;
    gap: 2px;
    padding: 0 6px;
    height: 28px;
    align-items: center;
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .filters button {
    all: unset;
    padding: 2px 8px;
    font-size: 12px;
    cursor: pointer;
    border-bottom: 2px solid transparent;
    white-space: nowrap;
  }
  .filters button:focus-visible {
    outline: 2px solid var(--accent);
  }
  .filters button.on {
    border-bottom-color: var(--accent);
    font-weight: 600;
  }
  .filters .n {
    color: var(--muted);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .table {
    flex: 1;
    min-height: 0;
    overflow: auto;
    position: relative;
    font-size: 12px;
  }
  .inner {
    position: relative;
    min-width: 100%;
  }
  .head {
    position: sticky;
    top: 0;
    z-index: 2;
    display: grid;
    grid-template-columns: var(--cols);
    height: 24px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
  }
  .h {
    padding: 0 6px;
    line-height: 24px;
    border-right: 1px solid var(--line);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
    font-size: 11.5px;
  }
  .h b {
    color: var(--fg);
    font-weight: 600;
  }
  .from {
    font-weight: 400;
  }
  .r {
    position: absolute;
    left: 0;
    display: grid;
    grid-template-columns: var(--cols);
    height: 22px;
  }
  .c {
    box-sizing: border-box;
    padding: 0 6px;
    line-height: 21px;
    height: 22px;
    border-right: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ln {
    text-align: right;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    background: var(--bg-bar);
    font-size: 11px;
  }
  .st {
    font-size: 11px;
    color: var(--muted);
  }
  .s-new .st {
    color: var(--ok);
  }
  .s-changed .st {
    color: var(--accent);
  }
  .s-skipped .c:not(.ln):not(.st) {
    color: var(--muted);
    text-decoration: line-through;
  }
  .chg {
    background: color-mix(in srgb, var(--accent) 14%, var(--bg));
    font-weight: 600;
  }
  .kept {
    color: var(--muted);
    font-style: italic;
  }
  .bad {
    background: color-mix(in srgb, var(--err) 14%, var(--bg)) !important;
    color: var(--err) !important;
  }
  .bad::before,
  .warn::before {
    content: '●';
    margin-right: 4px;
    font-size: 8px;
  }
  .warn::before {
    content: '▲';
  }
  .warn {
    background: color-mix(in srgb, var(--warn) 16%, var(--bg));
    color: var(--warn-text);
  }
  .none,
  .block {
    padding: 16px;
    margin: 0;
    color: var(--muted);
  }
  .block {
    color: var(--warn-text);
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 8px 0 10px;
    border-top: 1px solid var(--line);
    background: var(--bg-bar);
    flex: none;
    min-width: 0;
  }
  .foot button {
    height: 26px;
    font-size: 12.5px;
    padding: 2px 12px;
  }
  .sum {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .sum .b {
    font-weight: 600;
  }
  .sum .dot {
    color: var(--muted);
  }
  .sum .e {
    color: var(--err);
  }
  .sum .w {
    color: var(--warn-text);
  }
  .mono {
    font-family: var(--mono);
  }
  .muted {
    color: var(--muted);
  }
  .small {
    font-size: 11px;
  }
  .err {
    color: var(--err);
  }
  .mini {
    font-size: 12px;
  }
</style>
