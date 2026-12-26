<script lang="ts">
// Strings coming back into the project: a CSV or TSV table (exported from
// here and filled in by a translator or a spreadsheet), or translations
// pasted back from a translation tool or an assistant as numbered lines.
// It shows what would change, and writes it as one undo step.
import type { StringEntry } from "../engine";
import { decodeBytes, sniffDelimiter, splitDelimited } from "../data/importer";
import Window from "../ui/Window.svelte";
import { type ImportPlan, type PastePlan, planPaste, planTable } from "./strings";

let {
	mode,
	lang,
	entries,
	copied,
	twins,
	onapply,
	onclose,
}: {
	mode: "table" | "paste";
	lang: string;
	/** Every text of the project (a table is matched against them). */
	entries: StringEntry[];
	/** The texts copied for a translation tool, in their numbered order. */
	copied: StringEntry[];
	/** How many identical texts get a pasted line too. */
	twins?: (e: StringEntry) => number;
	onapply: (changes: { entry: StringEntry; text: string | null }[], what: string) => void;
	onclose: () => void;
} = $props();

let raw = $state("");
let name = $state("");
let note = $state("");
let clear = $state(false);

const table = $derived.by<ImportPlan | null>(() => {
	if (mode !== "table" || !raw.trim()) return null;
	const { rows, lines } = splitDelimited(raw, sniffDelimiter(raw));
	return planTable(rows, entries, lang, { clear, lines });
});
const paste = $derived.by<PastePlan | null>(() => (mode === "paste" && raw.trim() ? planPaste(raw, copied) : null));
const also = $derived(paste && twins ? paste.changes.reduce((n, c) => n + twins(c.entry), 0) : 0);
const count = $derived(table ? table.changes.length : paste ? paste.changes.length + also : 0);

async function pick(e: Event & { currentTarget: HTMLInputElement }) {
	const f = e.currentTarget.files?.[0];
	if (!f) return;
	const d = decodeBytes(new Uint8Array(await f.arrayBuffer()));
	raw = d.text;
	name = f.name;
	note = d.note ?? "";
}

function apply() {
	if (table && table.changes.length) onapply(table.changes.map((c) => ({ entry: c.entry, text: c.text })), `${table.changes.length} string(s) from ${name || "the table"}`);
	else if (paste && paste.changes.length) onapply(paste.changes, `${paste.changes.length} pasted translation(s)`);
	onclose();
}

const list = (ns: number[]) => (ns.length > 8 ? `${ns.slice(0, 8).join(", ")} …` : ns.join(", "));
</script>

<Window key="translate-transfer" title={mode === 'table' ? `Import strings into ${lang}` : `Paste translations into ${lang}`} width={560} height={460} {onclose}>
  <div class="body" data-testid="transfer-window">
    {#if mode === 'table'}
      <p class="help">A CSV or TSV table as <b>Export table</b> writes it: the columns <code>file</code>, <code>card</code> and <code>key</code> say where a string goes, the strings are in the column <code>{lang}</code>. Choose the file, or paste the cells from a spreadsheet.</p>
      <div class="line">
        <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" onchange={pick} data-testid="transfer-file" />
        <label class="chk"><input type="checkbox" bind:checked={clear} /> empty cells remove the string</label>
      </div>
    {:else}
      <p class="help">Paste what the translation tool gave back for the {copied.length} copied text(s): one line per text, starting with its number (<code>12&#9;text</code>, <code>12. text</code> or <code>12: text</code>). <code>\n</code> is a line break. Nothing is sent anywhere.</p>
    {/if}
    <textarea bind:value={raw} spellcheck="false" placeholder={mode === 'table' ? 'file\tcard\tkey\tset\tsource\t' + lang : '1\t…\n2\t…'} aria-label={mode === 'table' ? 'The table' : 'The translations'} data-testid="transfer-text"></textarea>
    {#if note}<p class="warn">{note}</p>{/if}
    <div class="sum" data-testid="transfer-summary" aria-live="polite">
      {#if table?.error}
        <span class="bad">{table.error}</span>
      {:else if table}
        <b>{table.changes.length}</b> to write (column <code>{table.column}</code>), {table.unchanged} unchanged, {table.empty} empty{#if table.unknown.length}, <span class="bad">{table.unknown.length} row(s) name no text of the project (row {list(table.unknown)})</span>{/if}{#if table.repeated.length}, {table.repeated.length} repeated (the last row counts){/if}{#if table.zeros}, <span class="warnt" data-testid="table-zeros">{table.zeros} card id(s) found without their leading zeros (as a spreadsheet writes 007 as 7)</span>{/if}{#if table.changes.some((c) => c.sourceChanged)}, <span class="warnt">{table.changes.filter((c) => c.sourceChanged).length} whose source text changed since the export</span>{/if}.
      {:else if paste}
        <b>{paste.changes.length}</b> to write{#if also}, and into {also} identical text(s){/if}{#if paste.unknown.length}, <span class="bad">{paste.unknown.length} number(s) not copied ({list(paste.unknown)})</span>{/if}{#if paste.skipped}, {paste.skipped} line(s) without a number skipped{/if}{#if paste.repeated.length}, <span class="warnt" data-testid="paste-repeated">{paste.repeated.length} number(s) given more than once ({list(paste.repeated)}): written only where the lines agree</span>{/if}{#if paste.backwards.length}, <span class="warnt" data-testid="paste-backwards">the numbers go back at {list(paste.backwards)}: check that the answer was pasted once and in order</span>{/if}{#if paste.holesChanged.length}, <span class="warnt">{paste.holesChanged.length} whose {'{…}'} differ from the source (text {list(paste.holesChanged)})</span>{/if}.
      {:else}
        Nothing read yet.
      {/if}
    </div>
    <div class="actions">
      <button onclick={onclose}>Cancel</button>
      <button class="primary" disabled={!count} onclick={apply} data-testid="transfer-apply">Write {count} string{count === 1 ? '' : 's'}</button>
    </div>
  </div>
</Window>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    height: 100%;
    box-sizing: border-box;
    font-size: 12px;
  }
  .help {
    margin: 0;
    color: var(--muted);
    line-height: 1.45;
  }
  .line {
    display: flex;
    gap: 12px;
    align-items: center;
    flex-wrap: wrap;
  }
  .chk {
    display: inline-flex;
    gap: 4px;
    align-items: center;
  }
  textarea {
    flex: 1;
    min-height: 120px;
    font-family: var(--mono);
    font-size: 12px;
    resize: none;
    white-space: pre;
  }
  .sum {
    line-height: 1.45;
  }
  .bad {
    color: var(--err);
  }
  .warn,
  .warnt {
    color: var(--warn-text);
  }
  .warn {
    margin: 0;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .primary {
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
    font-weight: 600;
  }
</style>
