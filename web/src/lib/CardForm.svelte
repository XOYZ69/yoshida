<script lang="ts">
// Form for the current card, built from the design's params. Changes are
// written back into the card data file by the parent.

import ListEditor from "./data/ListEditor.svelte";
import { paramSections } from "./design";
import type { CardInfo, Param } from "./engine";
import ColorPicker from "./ui/ColorPicker.svelte";
import FoldAll from "./ui/FoldAll.svelte";
import Icon from "./ui/Icon.svelte";
import ImagePicker from "./ui/ImagePicker.svelte";
import Select from "./ui/Select.svelte";

let {
	params,
	card,
	editable,
	imageFiles,
	upload,
	onchange,
	oncreate,
	createPath,
	columns = false,
}: {
	params: Param[];
	card: CardInfo | undefined;
	editable: boolean;
	imageFiles: string[];
	upload: () => Promise<string | null>;
	onchange: (param: string, value: unknown) => void;
	/** Creates the card file for this design; the note shows a button when given. */
	oncreate?: () => void;
	/** The card file that oncreate writes, shown in the hint. */
	createPath?: string;
	/** Short fields side by side in as many columns as fit (the Data stage's record view). */
	columns?: boolean;
} = $props();

// Params with a `group` are shown in foldable sections, ungrouped first.
const sections = $derived(
	paramSections(
		params.map((p) => [p.name, p] as [string, Param]),
		(p) => (p.group ?? "").trim(),
	),
);
const named = $derived(sections.map((x) => x.group).filter(Boolean));
let folded = $state(new Set<string>());
/** The field being edited shows its note below it. */
let focused: string | null = $state(null);

function fold(g: string) {
	const next = new Set(folded);
	if (!next.delete(g)) next.add(g);
	folded = next;
}

function current(p: Param): unknown {
	return card?.values[p.name];
}

function shown(p: Param): string {
	const v = current(p) ?? p.default;
	if (v === undefined || v === null) return "";
	return typeof v === "object" ? JSON.stringify(v, null, 1) : String(v);
}

function set(p: Param, raw: string | boolean) {
	if (raw === "" || raw === undefined) return onchange(p.name, undefined);
	switch (p.type) {
		case "number":
		case "integer": {
			const n = Number(raw);
			if (Number.isFinite(n)) onchange(p.name, n);
			return;
		}
		case "bool":
			return onchange(p.name, raw === true);
		case "list":
			try {
				onchange(p.name, JSON.parse(String(raw)));
			} catch {
				/* keep typing */
			}
			return;
		default:
			return onchange(p.name, raw);
	}
}
</script>

<div class="form" class:columns>
  {#if !editable}
    {#if oncreate}
      <p class="note">This design has no card data file, so values cannot be saved.</p>
      <button class="create" onclick={oncreate}><Icon name="plus" /> Create card file</button>
      <p class="hint">Creates {createPath ?? "a card file"} with one card holding the defaults.</p>
    {:else}
      <p class="note">This design has no card data file, so values cannot be saved. Add a <code>*.cards.json</code> file that names this design.</p>
    {/if}
  {/if}
  {#if named.length}
    <div class="folds"><span>{named.length} group{named.length === 1 ? '' : 's'}</span><FoldAll what="groups" total={named.length} shut={named.filter((g) => folded.has(g)).length} oncollapse={() => (folded = new Set(named))} onexpand={() => (folded = new Set())} /></div>
  {/if}
  {#each sections as sec (sec.group)}
    {#if sec.group}
      <button class="section" aria-expanded={!folded.has(sec.group)} onclick={() => fold(sec.group)}>
        <span><Icon name={folded.has(sec.group) ? 'chevron-right' : 'chevron-down'} /></span>
        <span class="title">{sec.group}</span>
        <span class="count">{sec.params.length}</span>
      </button>
    {/if}
    {#if !folded.has(sec.group)}
  {#each sec.params as [, p] (p.name)}
    {@const isSet = current(p) !== undefined}
    <div class="fld" class:unset={!isSet} class:wide={p.type === 'list' || (p.type === 'text' && shown(p).length > 40)} onfocusin={() => (focused = p.name)} onfocusout={() => (focused = focused === p.name ? null : focused)}>
      <span class="name">
        {p.label ?? p.name}
        {#if p.required}<b>*</b>{/if}
        {#if p.note}
          <button type="button" class="info" aria-label="About {p.label ?? p.name}: {p.note}">
            <Icon name="info" /><span class="tip" role="tooltip">{p.note}</span>
          </button>
        {/if}
        <small>{p.type}{isSet ? '' : ' (default)'}</small>
      </span>
      {#if p.type === 'bool'}
        <input type="checkbox" checked={shown(p) === 'true'} disabled={!editable} onchange={(e) => set(p, e.currentTarget.checked)} />
      {:else if p.type === 'enum'}
        <Select value={shown(p)} label={p.label ?? p.name} disabled={!editable} options={p.options ?? []} onchange={(v) => set(p, v)} />
      {:else if p.type === 'color'}
        <span class="row">
          <ColorPicker value={/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(shown(p)) ? shown(p) : '#000000'} disabled={!editable} title="Pick {p.label ?? p.name}" onchange={(v) => set(p, v)} />
          <input type="text" value={shown(p)} disabled={!editable} onchange={(e) => set(p, e.currentTarget.value)} />
        </span>
      {:else if p.type === 'number' || p.type === 'integer'}
        <input type="number" value={shown(p)} min={p.min} max={p.max} step={p.type === 'integer' ? 1 : 'any'} disabled={!editable} onchange={(e) => set(p, e.currentTarget.value)} />
      {:else if p.type === 'list' && p.item && Object.keys(p.item).length}
        <ListEditor field={p} value={current(p)} {editable} label={p.label ?? p.name} onchange={(v) => onchange(p.name, v)} />
      {:else if p.type === 'list'}
        <textarea rows="4" value={shown(p)} disabled={!editable} onchange={(e) => set(p, e.currentTarget.value)}></textarea>
      {:else if p.type === 'image'}
        <div class="img">
          <input type="text" value={shown(p)} disabled={!editable} onchange={(e) => set(p, e.currentTarget.value)} />
          <ImagePicker {imageFiles} {upload} disabled={!editable} onpick={(v) => set(p, v)} />
        </div>
      {:else}
        <textarea rows={shown(p).length > 40 ? 3 : 1} value={shown(p)} maxlength={p.max_length} disabled={!editable} onchange={(e) => set(p, e.currentTarget.value)}></textarea>
      {/if}
      {#if isSet && editable}
        <button class="reset" title="Use the default" onclick={() => onchange(p.name, undefined)}>×</button>
      {/if}
      {#if p.note && focused === p.name}<p class="note-line">{p.note}</p>{/if}
    </div>
  {/each}
    {/if}
  {/each}
</div>

<style>
  .img {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .form {
    padding: 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .fld {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 2px 6px;
    align-items: start;
  }
  .name {
    grid-column: 1 / -1;
    font-size: 12px;
    font-weight: 600;
  }
  .name small {
    font-weight: 400;
    color: var(--muted);
    margin-left: 6px;
  }
  .name b {
    color: var(--err);
  }
  .folds {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: -5px -4px -5px 0;
    font-size: 11px;
    color: var(--muted);
  }
  .section {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 4px -12px 0;
    padding: 5px 12px;
    background: var(--bg-bar);
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    cursor: pointer;
  }
  .section .title {
    flex: 1;
  }
  .section .count {
    font-weight: 400;
  }
  .info {
    all: unset;
    position: relative;
    display: inline-block;
    margin-left: 4px;
    color: var(--accent);
    font-weight: 400;
    cursor: help;
    outline: none;
  }
  .tip {
    display: none;
    position: absolute;
    left: -40px;
    top: calc(100% + 6px);
    z-index: 20;
    width: max-content;
    max-width: 240px;
    padding: 5px 9px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    box-shadow: var(--shadow-pop);
    font-size: 12px;
    font-weight: 400;
    line-height: 1.4;
    white-space: normal;
  }
  .info:hover .tip,
  .info:focus .tip {
    display: block;
  }
  .note-line {
    grid-column: 1 / -1;
    margin: 0;
    font-size: 11px;
    color: var(--muted);
    line-height: 1.35;
  }
  .unset input:not([type='checkbox']),
  .unset textarea {
    color: var(--muted);
  }
  input,
  textarea {
    font: inherit;
    font-size: 13px;
    width: 100%;
    box-sizing: border-box;
    background: var(--bg-code);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 4px 6px;
  }
  input[type='checkbox'] {
    width: auto;
  }
  .row {
    display: flex;
    gap: 6px;
  }
  .reset {
    border: 0;
    background: none;
    color: var(--muted);
    cursor: pointer;
    font-size: 16px;
    line-height: 1;
    padding: 4px;
  }
  .columns {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 8px 14px;
    align-items: start;
  }
  .columns .section,
  .columns .fld.wide,
  .columns > p,
  .columns > .create {
    grid-column: 1 / -1;
  }
  .columns .section {
    margin: 4px -12px 0;
  }
  .columns input[type='checkbox'] {
    justify-self: start;
  }
  .note {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
  .create {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
  }
  .create :global(svg) {
    margin: 0;
  }
  .hint {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
</style>
