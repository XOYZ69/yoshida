<script lang="ts">
// Editor for a list param whose items have fields (the cocktail's
// ingredients, a card's tags). Wide enough, it is a table with real column
// widths per field type; in a narrow panel each item is a small block with
// labelled fields, so a 43-option ingredient name never shrinks to 40 px.
// Enter in the last row adds a row, Alt+Up/Down moves the row, and rows
// pasted from a spreadsheet fill the list from the field they land in.
//
// An item keeps the fields it does not set (they use the field's default)
// and fields the design does not know. The edited items are kept until the
// new value comes back from the file, so quick edits never build on an
// older list.
import { tick } from "svelte";
import ColorPicker from "../ui/ColorPicker.svelte";
import Icon from "../ui/Icon.svelte";
import Select from "../ui/Select.svelte";
import {
	blankItem,
	type Field,
	type Item,
	isColor,
	itemFields,
	listItems,
	listValue,
	parseCell,
	toText,
} from "./cells";
import { parseTsv } from "./tsv";

let {
	field,
	value,
	editable = true,
	label = "list",
	onchange,
}: {
	/** The list param (its `item` fields and `default`). */
	field: Field;
	/** The card's value: a list, changes to the default list, or undefined for the default. */
	value: unknown;
	editable?: boolean;
	/** The param's name, for labels. */
	label?: string;
	onchange: (value: unknown) => void;
} = $props();

const fields = $derived(itemFields(field));
let local = $state.raw<{ from: unknown; items: Item[] } | null>(null);
// A new value from outside replaces what was kept.
const items = $derived(
	local && local.from === value ? local.items : listItems(field, value),
);
let width = $state(600);
let root: HTMLDivElement | undefined = $state();
let error = $state("");

/** Narrow: each item a block of labelled fields. */
const narrow = $derived(
	width < 96 + fields.reduce((s, [, f]) => s + minWidth(f), 0),
);

function minWidth(f: Field) {
	if (f.type === "bool") return 40;
	if (f.type === "number" || f.type === "integer") return 64;
	if (f.type === "color") return 120;
	return f.type === "enum" && (f.options?.length ?? 0) <= 8 ? 80 : 130;
}

function track(f: Field) {
	if (f.type === "bool") return "44px";
	if (f.type === "number" || f.type === "integer") return "minmax(56px, 0.7fr)";
	if (f.type === "color") return "minmax(118px, 1fr)";
	if (f.type === "enum" && (f.options?.length ?? 0) <= 8)
		return "minmax(72px, 0.8fr)";
	return "minmax(110px, 2fr)";
}

const columns = $derived(
	`26px ${fields.map(([, f]) => track(f)).join(" ")} 70px`,
);

function commit(next: Item[]) {
	local = { from: value, items: next };
	error = "";
	onchange(listValue(field, next, value));
}

function setField(
	i: number,
	name: string,
	f: Field,
	raw: string | boolean,
	input?: HTMLInputElement,
) {
	const parsed =
		typeof raw === "boolean"
			? { ok: true as const, value: raw }
			: parseCell(f, raw);
	if (!parsed.ok) {
		error = `Row ${i + 1}, ${name}: ${parsed.error}`;
		if (input) input.value = toText(items[i]?.[name]);
		return;
	}
	const next = items.map((x) => ({ ...x }));
	if (!next[i]) return;
	if (JSON.stringify(next[i][name]) === JSON.stringify(parsed.value)) return;
	if (parsed.value === undefined) delete next[i][name];
	else next[i][name] = parsed.value;
	commit(next);
}

function add(at = items.length) {
	const next = items.map((x) => ({ ...x }));
	next.splice(at, 0, blankItem(field));
	commit(next);
	return at;
}

function remove(i: number) {
	const left = items.length - 1;
	commit(items.filter((_, k) => k !== i));
	// The focus stays in the list: on the next row's remove button (the one
	// that takes the removed row's place), else the last row's, else Row.
	if (i < left) return;
	tick().then(() =>
		root
			?.querySelector<HTMLElement>(
				left > 0 ? `[data-row="${left - 1}"] button.del` : "button.add",
			)
			?.focus(),
	);
}

function move(i: number, by: number) {
	const to = i + by;
	if (to < 0 || to >= items.length) return;
	const next = [...items];
	[next[i], next[to]] = [next[to], next[i]];
	commit(next);
	focusCell(to, null);
}

/** Focuses a field of a row once it is drawn (null: the same field as now). */
function focusCell(row: number, name: string | null) {
	const cur = (
		document.activeElement as HTMLElement | null
	)?.closest<HTMLElement>("[data-field]")?.dataset.field;
	const f = name ?? cur ?? fields[0]?.[0];
	tick().then(() => {
		const el = root?.querySelector<HTMLElement>(
			`[data-row="${row}"] [data-field="${f}"] :is(input, button)`,
		);
		el?.focus();
		if (el instanceof HTMLInputElement && el.type !== "checkbox") el.select();
	});
}

function where(e: Event): { row: number; name: string } | null {
	const t = e.target as HTMLElement;
	const row = t.closest<HTMLElement>("[data-row]")?.dataset.row;
	const name = t.closest<HTMLElement>("[data-field]")?.dataset.field;
	return row !== undefined && name ? { row: Number(row), name } : null;
}

function onkeydown(e: KeyboardEvent) {
	if (!editable) return;
	const at = where(e);
	if (!at) return;
	if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
		e.preventDefault();
		(e.target as HTMLElement).blur?.();
		move(at.row, e.key === "ArrowUp" ? -1 : 1);
		return;
	}
	const t = e.target as HTMLElement;
	if (
		e.key === "Enter" &&
		t instanceof HTMLInputElement &&
		t.type !== "checkbox" &&
		!e.isComposing
	) {
		e.preventDefault();
		// The change event commits the value as the focus moves on.
		if (at.row === items.length - 1) {
			t.blur();
			add();
			focusCell(at.row + 1, fields[0]?.[0] ?? null);
		} else focusCell(at.row + 1, at.name);
	}
}

/** Rows pasted from a spreadsheet: fill from the field and row they land in, adding rows as needed. */
function onpaste(e: ClipboardEvent) {
	if (!editable) return;
	const text = e.clipboardData?.getData("text/plain") ?? "";
	if (!/[\t\n]/.test(text.replace(/\r?\n$/, ""))) return;
	e.preventDefault();
	let rows = parseTsv(text);
	const names = fields.map(([k]) => k.toLowerCase());
	// A header row naming the fields is skipped.
	if (rows[0]?.every((c) => names.includes(c.trim().toLowerCase())))
		rows = rows.slice(1);
	const at = where(e) ?? { row: items.length, name: fields[0]?.[0] ?? "" };
	const startCol = Math.max(
		0,
		fields.findIndex(([k]) => k === at.name),
	);
	const next = items.map((x) => ({ ...x }));
	let bad = 0;
	rows.forEach((cells, r) => {
		const i = at.row + r;
		while (next.length <= i) next.push(blankItem(field));
		cells.forEach((c, k) => {
			const fe = fields[startCol + k];
			if (!fe) return;
			const p = parseCell(fe[1], c);
			if (!p.ok) bad++;
			else if (p.value === undefined) delete next[i][fe[0]];
			else next[i][fe[0]] = p.value;
		});
	});
	commit(next);
	if (bad)
		error = `${bad} pasted cell(s) did not fit their field and were left out.`;
}

function placeholder(f: Field) {
	return f.default === undefined ? "" : toText(f.default);
}
</script>

<!-- The keys and pastes of the fields inside are handled here. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="list-ed"
  class:narrow
  bind:this={root}
  bind:clientWidth={width}
  data-testid="list-editor"
  role="group"
  aria-label="{label}: {items.length} row{items.length === 1 ? '' : 's'}"
  {onkeydown}
  {onpaste}>
  {#if !narrow && items.length}
    <div class="row head" style:grid-template-columns={columns} aria-hidden="true">
      <span class="n">#</span>
      {#each fields as [k, f]}<span class="h" title="{k} ({f.type})">{k}</span>{/each}
      <span></span>
    </div>
  {/if}
  {#each items as it, i}
    <div class="row item" style:grid-template-columns={narrow ? undefined : columns} data-row={i}>
      <span class="n">{i + 1}</span>
      {#each fields as [k, f]}
        {@const own = it[k] !== undefined}
        <label class="cell t-{f.type}" class:short={(f.options?.length ?? 0) <= 8} class:def={!own} data-field={k}>
          <span class="lbl">{k}</span>
          {#if f.type === 'bool'}
            <input type="checkbox" checked={(it[k] ?? f.default) === true} disabled={!editable} aria-label="{k} of row {i + 1}" onchange={(e) => setField(i, k, f, e.currentTarget.checked)} />
          {:else if f.type === 'enum'}
            <Select
              compact
              value={toText(it[k] ?? '')}
              placeholder={placeholder(f) || 'Choose…'}
              label="{k} of row {i + 1}"
              disabled={!editable}
              options={f.options ?? []}
              onchange={(v) => setField(i, k, f, v)} />
          {:else if f.type === 'color'}
            {@const shown = toText(it[k] ?? f.default ?? '')}
            <span class="color">
              <ColorPicker value={isColor(shown) ? shown : '#000000'} disabled={!editable} title="Pick {k} of row {i + 1}" onchange={(v) => setField(i, k, f, v)} />
              <input type="text" value={toText(it[k])} placeholder={placeholder(f)} disabled={!editable} aria-label="{k} of row {i + 1}" spellcheck="false" onchange={(e) => setField(i, k, f, e.currentTarget.value, e.currentTarget)} />
            </span>
          {:else}
            <input
              type="text"
              inputmode={f.type === 'number' || f.type === 'integer' ? 'decimal' : undefined}
              class:num={f.type === 'number' || f.type === 'integer'}
              value={toText(it[k])}
              placeholder={placeholder(f)}
              disabled={!editable}
              aria-label="{k} of row {i + 1}"
              onchange={(e) => setField(i, k, f, e.currentTarget.value, e.currentTarget)} />
          {/if}
        </label>
      {/each}
      <span class="acts">
        <button class="ic" disabled={!editable || i === 0} title="Move up (Alt+Up)" aria-label="Move row {i + 1} up" onclick={() => move(i, -1)}><Icon name="up" /></button>
        <button class="ic" disabled={!editable || i === items.length - 1} title="Move down (Alt+Down)" aria-label="Move row {i + 1} down" onclick={() => move(i, 1)}><Icon name="down" /></button>
        <button class="ic del" disabled={!editable} title="Remove this row" aria-label="Remove row {i + 1}" onclick={() => remove(i)}>×</button>
      </span>
    </div>
  {/each}
  <div class="foot">
    <button class="add" disabled={!editable} onclick={() => focusCell(add(), fields[0]?.[0] ?? null)}><Icon name="plus" /> Row</button>
    {#if error}
      <span class="err" role="alert">{error}</span>
    {:else if editable}
      <span class="hint">{items.length} row{items.length === 1 ? '' : 's'} · Enter in the last row adds one · Alt+↑↓ moves · paste rows from a spreadsheet</span>
    {/if}
  </div>
</div>

<style>
  .list-ed {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    font-size: 12px;
  }
  .row {
    display: grid;
    gap: 3px;
    align-items: center;
  }
  .head {
    color: var(--muted);
    font-size: 11px;
    padding-bottom: 1px;
  }
  .h {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-left: 2px;
  }
  .n {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    text-align: right;
    padding-right: 2px;
  }
  .cell {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .lbl {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .cell input:not([type='checkbox']) {
    width: 100%;
    font-size: 12px;
    padding: 2px 5px;
    height: 24px;
  }
  .cell input.num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .def input:not([type='checkbox'])::placeholder {
    color: var(--muted);
    opacity: 0.8;
  }
  .cell :global(.select) {
    width: 100%;
    min-width: 0;
    padding: 2px 6px;
    font-size: 12px;
    height: 24px;
  }
  .t-bool {
    align-items: center;
  }
  .color {
    display: flex;
    gap: 3px;
    align-items: center;
    min-width: 0;
  }
  .color input {
    font-family: var(--mono);
  }
  .acts {
    display: flex;
    gap: 1px;
    justify-content: flex-end;
  }
  .ic {
    border: 0;
    background: none;
    padding: 2px 4px;
    color: var(--muted);
    line-height: 1;
    border-radius: 4px;
  }
  .ic:hover:not(:disabled) {
    background: var(--hover);
    color: var(--fg);
  }
  .ic.del {
    font-size: 15px;
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 2px;
    min-width: 0;
  }
  .add {
    font-size: 12px;
    padding: 2px 8px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
  }
  .hint,
  .err {
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .err {
    color: var(--err);
    white-space: normal;
  }
  /* Narrow: each item a block, the number and the buttons on top, the
     fields labelled below in a 6-column grid (text and choices full width). */
  .narrow .item {
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 2px 4px;
    padding: 4px 0 6px;
    border-top: 1px solid var(--line);
  }
  .narrow .item .n {
    grid-column: 1 / 4;
    text-align: left;
    font-size: 11px;
  }
  .narrow .acts {
    grid-column: 4 / 7;
    order: -1;
  }
  .narrow .item .n {
    order: -2;
  }
  .narrow .cell {
    grid-column: span 6;
  }
  .narrow .t-number,
  .narrow .t-integer,
  .narrow .t-bool,
  .narrow .t-enum.short {
    grid-column: span 2;
  }
  .narrow .t-color {
    grid-column: span 3;
  }
  .narrow .lbl {
    position: static;
    width: auto;
    height: auto;
    clip-path: none;
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .narrow .hint {
    display: none;
  }
</style>
