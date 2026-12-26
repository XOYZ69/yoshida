<script lang="ts" module>
import type { Field } from "./cells";

export type Column = {
	key: string;
	label: string;
	/** row: the position in the file; id: the card id; qa: its review; param; extra: a key no param reads. */
	kind: "row" | "id" | "qa" | "param" | "extra";
	field?: Field;
	width: number;
	note?: string;
};

/** What a cell shows. */
export type CellView = {
	text: string;
	/** The card sets it (otherwise the default is shown). */
	own: boolean;
	/** Why the card's own value does not fit. */
	bad?: string;
	/** A colour to show as a swatch. */
	swatch?: string;
	/** Items of a list. */
	count?: number;
};

/** A change from the grid, at a position in the file. */
export type GridEdit = { row: number; key: string; value: unknown };
</script>

<script lang="ts">
// The cards of a set as a grid: one row per card, one column per param.
// Only the rows in view are drawn, so 2,000 cards scroll like 20. Keys
// follow spreadsheets: arrows (Shift extends), Tab, Enter or F2 or typing
// edits, Esc, Delete clears to the default, Ctrl+C/X/V copy, cut and paste
// ranges as tab-separated text, Ctrl+D fills down, Alt+Up/Down moves cards.
import { tick, untrack } from "svelte";
import type { QaStatus } from "../qa";
import QaBadge from "../ui/QaBadge.svelte";
import CellEditor, { type Leave } from "./CellEditor.svelte";
import { parseCell, toText } from "./cells";
import { parseTsv, writeTsv } from "./tsv";
import type { Sort } from "./view";

const ROW = 24;
const HEAD = 28;

let {
	order,
	columns,
	cell,
	raw,
	qa,
	sort,
	editable,
	canMove,
	imageFiles = [],
	scroll = 0,
	initialRow = -1,
	onsort,
	onedit,
	onopenlist,
	onrow,
	onmove,
	onselect,
	onwidth,
	onscroll,
	say,
}: {
	/** Positions in the file, in the order shown. */
	order: number[];
	columns: Column[];
	cell: (row: number, key: string) => CellView;
	/** The card's own value (for copy and fill). */
	raw: (row: number, key: string) => unknown;
	qa: (row: number) => QaStatus | null;
	sort: Sort | null;
	editable: (row: number) => boolean;
	/** Cards can be moved (no sort or filter). */
	canMove: boolean;
	imageFiles?: string[];
	scroll?: number;
	/** The card to put the cursor on when the grid opens. */
	initialRow?: number;
	onsort: (key: string) => void;
	onedit: (edits: GridEdit[], what: string) => void;
	onopenlist: (row: number, key: string) => void;
	/** The card under the cursor changed. */
	onrow: (row: number) => void;
	onmove: (rows: number[], by: -1 | 1) => void;
	/** The selected cards changed (positions in the file). */
	onselect: (rows: number[]) => void;
	onwidth: (key: string, width: number) => void;
	onscroll: (top: number) => void;
	say: (text: string) => void;
} = $props();

const uid = $props.id();
let box: HTMLDivElement | undefined = $state();
let scrollTop = $state(0);
let viewH = $state(400);
/** The cursor and the other corner of the selection, in view rows and columns. */
let cur = $state({ r: 0, c: 1 });
let anc = $state({ r: 0, c: 1 });
let editing = $state<{
	r: number;
	c: number;
	/**
	 * The card (a position in the file), the column and, to set many, the
	 * selected cards, all taken when the editor opens: the order shown can
	 * change while typing (a review filter, a sort, a check), the cards
	 * cannot.
	 */
	row: number;
	key: string;
	rows: number[];
	text: string;
	rect: { left: number; top: number; width: number; height: number };
	many: boolean;
	/** Started by typing a character. */
	typed: boolean;
} | null>(null);

const n = $derived(order.length);
const offsets = $derived.by(() => {
	const out: number[] = [];
	let x = 0;
	for (const c of columns) {
		out.push(x);
		x += c.width;
	}
	out.push(x);
	return out;
});
const totalW = $derived(offsets.at(-1) ?? 0);
/** Columns that stay in view on the left: the position and the id. */
const frozen = $derived(columns.findIndex((c) => c.kind !== "row" && c.kind !== "id"));
const first = $derived(Math.max(0, Math.floor(scrollTop / ROW) - 6));
const last = $derived(Math.min(n, Math.ceil((scrollTop + viewH) / ROW) + 6));
const visible = $derived(Array.from({ length: Math.max(0, last - first) }, (_, k) => first + k));
const sel = $derived({
	r0: Math.min(cur.r, anc.r),
	r1: Math.max(cur.r, anc.r),
	c0: Math.min(cur.c, anc.c),
	c1: Math.max(cur.c, anc.c),
});
const selRows = $derived.by(() => {
	const out: number[] = [];
	for (let r = sel.r0; r <= sel.r1 && r < n; r++) out.push(order[r]);
	return out;
});

$effect(() => {
	if (!box) return;
	const ro = new ResizeObserver(() => (viewH = box!.clientHeight - HEAD));
	ro.observe(box);
	return () => ro.disconnect();
});

// The saved scroll position and the cursor, once laid out.
$effect(() => {
	if (!box) return;
	untrack(() => {
		box!.scrollTop = scroll;
		scrollTop = box!.scrollTop;
		const r = order.indexOf(initialRow);
		if (r >= 0) {
			curRow = reported = initialRow;
			cur = { r, c: 1 };
			anc = { ...cur };
			if (r * ROW < scrollTop || r * ROW > scrollTop + viewH - ROW) {
				box!.scrollTop = Math.max(0, r * ROW - viewH / 2);
				scrollTop = box!.scrollTop;
			}
		}
	});
});

// The cursor stays on its card when the order changes (sort, filter, edits).
/** The card under the cursor (a position in the file), kept with every cursor move. */
let curRow = -1;
/** The card last reported with onrow. */
let reported = -1;
$effect.pre(() => {
	const o = order;
	untrack(() => {
		if (curRow < 0) return;
		const r = o.indexOf(curRow);
		if (r >= 0 && r !== cur.r) {
			cur = { r, c: cur.c };
			anc = { ...cur };
		} else if (r < 0) {
			const c = Math.min(cur.r, Math.max(0, o.length - 1));
			cur = { r: c, c: cur.c };
			anc = { ...cur };
			curRow = o[c] ?? -1;
		}
	});
});

$effect(() => {
	const row = order[cur.r];
	if (row === undefined) return;
	untrack(() => {
		curRow = row;
		if (row !== reported) {
			reported = row;
			onrow(row);
		}
	});
});

$effect(() => {
	const rows = selRows;
	untrack(() => onselect(rows));
});

/** Moves the cursor to a card (a position in the file) and shows it. */
export function goto(row: number, focus = false) {
	const r = order.indexOf(row);
	if (r < 0) return;
	curRow = reported = row;
	cur = { r, c: cur.c };
	anc = { ...cur };
	reveal(r, cur.c);
	if (focus) box?.focus({ preventScroll: true });
}

/** Selects whole cards (positions in the file), the cursor on `cursor` (else the first). */
export function selectRows(rows: number[], cursor?: number) {
	const rs = rows.map((row) => order.indexOf(row)).filter((r) => r >= 0);
	if (!rs.length) return;
	const lo = Math.min(...rs);
	const hi = Math.max(...rs);
	const found = cursor !== undefined ? order.indexOf(cursor) : -1;
	const at = found >= lo && found <= hi ? found : lo;
	// The other corner is the far end of the block from the cursor.
	anc = { r: at === lo ? hi : lo, c: columns.length - 1 };
	cur = { r: at, c: 1 };
	curRow = reported = order[at];
	reveal(at, 1);
	box?.focus({ preventScroll: true });
}

export function focus() {
	box?.focus({ preventScroll: true });
}

/** Opens the editor to set one value on every selected card. */
export function editMany() {
	const col = columns[cur.c];
	if (!col || (col.kind !== "param" && col.kind !== "id")) {
		say("Pick a cell in the column to set first.");
		return;
	}
	startEdit(null, true);
}

function reveal(r: number, c: number) {
	if (!box) return;
	const top = r * ROW;
	if (top < box.scrollTop) box.scrollTop = top;
	else if (top + ROW > box.scrollTop + viewH) box.scrollTop = top + ROW - viewH;
	const frozenW = frozen > 0 ? offsets[frozen] : 0;
	const left = offsets[c];
	const right = offsets[c + 1];
	if (c >= frozen) {
		if (left - frozenW < box.scrollLeft) box.scrollLeft = left - frozenW;
		else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
	}
}

function moveTo(r: number, c: number, extend = false) {
	r = Math.max(0, Math.min(n - 1, r));
	c = Math.max(1, Math.min(columns.length - 1, c));
	cur = { r, c };
	curRow = order[r] ?? -1;
	if (!extend) anc = { r, c };
	reveal(r, c);
}

function cellAt(e: MouseEvent): { r: number; c: number } | null {
	const el = (e.target as HTMLElement).closest<HTMLElement>("[data-r]");
	if (!el) return null;
	return { r: Number(el.dataset.r), c: Number(el.dataset.c) };
}

let dragging = false;

function onpointerdown(e: PointerEvent) {
	if (e.button !== 0 || editing) return;
	const at = cellAt(e);
	if (!at) return;
	box?.focus({ preventScroll: true });
	if (at.c === 0) {
		// The row number selects whole cards: the cursor on the id, the other corner at the end.
		anc = { r: e.shiftKey ? anc.r : at.r, c: columns.length - 1 };
		cur = { r: at.r, c: 1 };
		curRow = order[at.r] ?? -1;
	} else moveTo(at.r, at.c, e.shiftKey);
	dragging = true;
	e.preventDefault();
}

function onpointermove(e: PointerEvent) {
	if (!dragging || !(e.buttons & 1)) {
		dragging = false;
		return;
	}
	const at = cellAt(e);
	if (!at) return;
	cur = { r: at.r, c: Math.max(1, at.c) };
	curRow = order[at.r] ?? -1;
}

function ondblclick(e: MouseEvent) {
	const at = cellAt(e);
	if (!at || at.c === 0) return;
	moveTo(at.r, at.c);
	activate();
}

/** Enter or F2 on the cursor: edit, toggle a yes/no, or open a list. */
function activate() {
	const col = columns[cur.c];
	const row = order[cur.r];
	if (!col || row === undefined) return;
	if (col.kind === "param" && col.field?.type === "list") return onopenlist(row, col.key);
	if (col.kind === "param" && col.field?.type === "bool") return toggle();
	startEdit(null, false);
}

function toggle() {
	const col = columns[cur.c];
	if (col?.field?.type !== "bool") return;
	const rows = selRows.filter(editable);
	if (!rows.length) return;
	const now = cell(order[cur.r], col.key).text === "✓";
	onedit(
		rows.map((row) => ({ row, key: col.key, value: !now })),
		`${col.key} ${!now ? "on" : "off"}`,
	);
}

function startEdit(initial: string | null, many: boolean) {
	const col = columns[cur.c];
	const row = order[cur.r];
	if (!col || row === undefined) return;
	if (col.kind === "qa" || col.kind === "row") return;
	if (col.kind === "extra") {
		say(`'${col.key}' is not a param of the design; it is kept in the file as it is.`);
		return;
	}
	if (!editable(row)) {
		say("This card cannot be read (see the problems in Design); fix it in the file first.");
		return;
	}
	if (col.field?.type === "list") return onopenlist(row, col.key);
	reveal(cur.r, cur.c);
	if (!box) return;
	// Placed from the layout, not the cell element, so keys typed right
	// after the first go into the editor (it opens in this same task).
	const g = box.getBoundingClientRect();
	const left = g.left + offsets[cur.c] - (cur.c < frozen ? 0 : box.scrollLeft);
	const top = g.top + HEAD + cur.r * ROW - box.scrollTop;
	const text = col.kind === "id" ? cell(row, "id").text : toText(raw(row, col.key));
	editing = {
		r: cur.r,
		c: cur.c,
		row,
		key: col.key,
		rows: selRows.filter(editable),
		text: initial ?? text,
		rect: { left, top, width: col.width, height: ROW },
		many,
		typed: initial !== null,
	};
}

function submit(text: string, leave: Leave) {
	const e = editing;
	editing = null;
	if (!e) return;
	const c = columns.findIndex((x) => x.key === e.key);
	const col = columns[c];
	const many = e.many || leave === "many";
	const rows = many ? e.rows : [e.row];
	if (col) {
		if (col.kind === "id") {
			const id = text.trim();
			if (id && id !== cell(e.row, "id").text) onedit([{ row: e.row, key: "id", value: id }], "card id");
		} else if (col.field) {
			const p = parseCell(col.field, text);
			if (!p.ok) say(p.error);
			else {
				const changed = rows.filter((row) => JSON.stringify(raw(row, col.key)) !== JSON.stringify(p.value));
				if (changed.length)
					onedit(
						changed.map((row) => ({ row, key: col.key, value: p.value })),
						many ? `${col.key} on ${changed.length} cards` : col.key,
					);
			}
		}
	}
	// Moves on from where the card is shown now.
	const r = order.indexOf(e.row);
	const at = { r: r >= 0 ? r : cur.r, c: c >= 0 ? c : cur.c };
	if (leave === "down") moveTo(at.r + 1, at.c);
	else if (leave === "up") moveTo(at.r - 1, at.c);
	else if (leave === "right") moveTo(at.r, at.c + 1);
	else if (leave === "left") moveTo(at.r, at.c - 1);
	if (leave !== "stay") focus();
	else tick().then(() => {
		if (!document.activeElement || document.activeElement === document.body) focus();
	});
}

function clearSelection() {
	const edits: GridEdit[] = [];
	for (let c = sel.c0; c <= sel.c1; c++) {
		const col = columns[c];
		if (col?.kind !== "param") continue;
		for (const row of selRows)
			if (editable(row) && raw(row, col.key) !== undefined) edits.push({ row, key: col.key, value: undefined });
	}
	if (edits.length) onedit(edits, edits.length === 1 ? `${edits[0].key} back to its default` : `${edits.length} values back to their defaults`);
}

function fillDown() {
	if (sel.r1 === sel.r0) return;
	const edits: GridEdit[] = [];
	const top = order[sel.r0];
	// An unreadable card has no values to give: they would all be cleared.
	if (!editable(top)) {
		say("The top card cannot be read, so there is nothing to fill down; fix it in the file first.");
		return;
	}
	for (let c = sel.c0; c <= sel.c1; c++) {
		const col = columns[c];
		if (col?.kind !== "param") continue;
		const v = raw(top, col.key);
		for (const row of selRows.slice(1))
			if (editable(row) && JSON.stringify(raw(row, col.key)) !== JSON.stringify(v))
				edits.push({ row, key: col.key, value: v === undefined ? undefined : JSON.parse(JSON.stringify(v)) });
	}
	if (edits.length) onedit(edits, "fill down");
}

function onkeydown(e: KeyboardEvent) {
	if (editing || e.isComposing) return;
	const mod = e.ctrlKey || e.metaKey;
	const k = e.key;
	const page = Math.max(1, Math.floor(viewH / ROW) - 1);
	let handled = true;
	if (e.altKey && !mod && (k === "ArrowUp" || k === "ArrowDown")) {
		if (!canMove) say("Clear the sort and the filter to move cards in the file.");
		else onmove(selRows, k === "ArrowUp" ? -1 : 1);
	} else if (e.altKey) handled = false;
	else if (k === "ArrowDown") moveTo(mod ? n - 1 : cur.r + 1, cur.c, e.shiftKey);
	else if (k === "ArrowUp") moveTo(mod ? 0 : cur.r - 1, cur.c, e.shiftKey);
	else if (k === "ArrowRight") moveTo(cur.r, mod ? columns.length - 1 : cur.c + 1, e.shiftKey);
	else if (k === "ArrowLeft") moveTo(cur.r, mod ? 1 : cur.c - 1, e.shiftKey);
	else if (k === "PageDown") moveTo(cur.r + page, cur.c, e.shiftKey);
	else if (k === "PageUp") moveTo(cur.r - page, cur.c, e.shiftKey);
	else if (k === "Home") moveTo(mod ? 0 : cur.r, 1, e.shiftKey);
	else if (k === "End") moveTo(mod ? n - 1 : cur.r, columns.length - 1, e.shiftKey);
	else if (k === "Tab") {
		if (e.shiftKey) {
			if (cur.c > 1) moveTo(cur.r, cur.c - 1);
			else if (cur.r > 0) moveTo(cur.r - 1, columns.length - 1);
			else handled = false;
		} else if (cur.c < columns.length - 1) moveTo(cur.r, cur.c + 1);
		else if (cur.r < n - 1) moveTo(cur.r + 1, 1);
		else handled = false;
	} else if (k === "Enter" && mod) editMany();
	else if (k === "Enter" || k === "F2") activate();
	else if (k === "Escape") anc = { ...cur };
	else if (k === "Delete" || k === "Backspace") clearSelection();
	else if (k === " " && columns[cur.c]?.field?.type === "bool") toggle();
	else if (mod && k.toLowerCase() === "a") {
		anc = { r: 0, c: 1 };
		cur = { r: n - 1, c: columns.length - 1 };
		curRow = order[n - 1] ?? -1;
	} else if (mod && k.toLowerCase() === "d") fillDown();
	else if (!mod && k.length === 1 && k !== " ") {
		const t = columns[cur.c]?.field?.type;
		if (t === "bool" || t === "list") handled = false;
		else startEdit(k, false);
	} else handled = false;
	if (handled) e.preventDefault();
}

function selectionTsv(): string {
	const out: string[][] = [];
	for (let r = sel.r0; r <= sel.r1 && r < n; r++) {
		const row = order[r];
		const line: string[] = [];
		for (let c = sel.c0; c <= sel.c1; c++) {
			const col = columns[c];
			if (!col) continue;
			if (col.kind === "row") line.push(String(row + 1));
			else if (col.kind === "id") line.push(cell(row, "id").text);
			else if (col.kind === "qa") line.push(qa(row) ?? "");
			else line.push(toText(raw(row, col.key)));
		}
		out.push(line);
	}
	return writeTsv(out);
}

function oncopy(e: ClipboardEvent) {
	if (editing || !n) return;
	e.preventDefault();
	e.clipboardData?.setData("text/plain", selectionTsv());
	const cells = (sel.r1 - sel.r0 + 1) * (sel.c1 - sel.c0 + 1);
	say(`Copied ${cells} cell${cells === 1 ? "" : "s"}.`);
}

function oncut(e: ClipboardEvent) {
	if (editing || !n) return;
	oncopy(e);
	clearSelection();
}

function onpaste(e: ClipboardEvent) {
	if (editing || !n) return;
	const text = e.clipboardData?.getData("text/plain") ?? "";
	if (!text) return;
	e.preventDefault();
	const block = parseTsv(text);
	if (!block.length) return;
	const single = block.length === 1 && block[0].length === 1;
	const multi = sel.r1 > sel.r0 || sel.c1 > sel.c0;
	const edits: GridEdit[] = [];
	let bad = 0;
	let skipped = 0;
	let firstError = "";
	const put = (r: number, c: number, t: string) => {
		const col = columns[c];
		const row = order[r];
		if (!col || row === undefined) return;
		if (col.kind !== "param" && col.kind !== "id") {
			if (col.kind === "extra") skipped++;
			return;
		}
		if (!editable(row)) {
			skipped++;
			return;
		}
		if (col.kind === "id") {
			if (t.trim()) edits.push({ row, key: "id", value: t.trim() });
			return;
		}
		const p = parseCell(col.field!, t);
		if (!p.ok) {
			bad++;
			firstError ||= p.error;
			return;
		}
		if (JSON.stringify(raw(row, col.key)) !== JSON.stringify(p.value)) edits.push({ row, key: col.key, value: p.value });
	};
	let rowsOut = 0;
	if (single && multi) {
		for (let r = sel.r0; r <= sel.r1; r++) for (let c = sel.c0; c <= sel.c1; c++) put(r, c, block[0][0]);
	} else {
		block.forEach((line, dr) => {
			if (sel.r0 + dr >= n) {
				rowsOut++;
				return;
			}
			line.forEach((t, dc) => put(sel.r0 + dr, sel.c0 + dc, t));
		});
		cur = { r: Math.min(n - 1, sel.r0 + block.length - 1), c: Math.min(columns.length - 1, sel.c0 + Math.max(...block.map((l) => l.length)) - 1) };
		curRow = order[cur.r] ?? -1;
		anc = { r: sel.r0, c: sel.c0 };
	}
	if (edits.length) onedit(edits, `paste of ${edits.length} cell${edits.length === 1 ? "" : "s"}`);
	const notes = [
		bad ? `${bad} cell(s) did not fit their param and were left out (${firstError})` : "",
		rowsOut ? `${rowsOut} row(s) went past the last card; add cards first` : "",
		skipped ? `${skipped} cell(s) landed where nothing can be set` : "",
	].filter(Boolean);
	if (notes.length) say(`Pasted ${edits.length} cell(s). ${notes.join("; ")}.`);
	else if (!edits.length) say("Nothing changed.");
}

let resizing: { key: string; x: number; w: number } | null = null;

function startResize(e: PointerEvent, col: Column) {
	e.stopPropagation();
	e.preventDefault();
	resizing = { key: col.key, x: e.clientX, w: col.width };
	(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}

function moveResize(e: PointerEvent) {
	if (!resizing) return;
	onwidth(resizing.key, Math.max(40, Math.min(800, resizing.w + e.clientX - resizing.x)));
}


const sticky = (c: number) => (c < frozen ? `left:${offsets[c]}px` : "");
/** The column widths for the rows' grid layout. */
const template = $derived(columns.map((c) => `${c.width}px`).join(" "));
/** Each column's fixed classes, so a cell sets one class attribute. */
const colClass = $derived(
	columns.map(
		(col, c) =>
			`c k-${col.kind} t-${col.field?.type ?? "id"}${c < frozen ? " frozen" : ""}${c === frozen - 1 ? " edge" : ""}`,
	),
);
</script>

<div
  bind:this={box}
  class="grid"
  role="grid"
  tabindex="0"
  data-testid="data-grid"
  data-keys="own"
  aria-label="Cards"
  aria-rowcount={n + 1}
  aria-colcount={columns.length}
  aria-multiselectable="true"
  aria-activedescendant={n ? `${uid}-${cur.r}-${cur.c}` : undefined}
  onscroll={() => {
    scrollTop = box!.scrollTop;
    onscroll(scrollTop);
  }}
  {onkeydown}
  {onpointerdown}
  {onpointermove}
  onpointerup={() => (dragging = false)}
  {ondblclick}
  {oncopy}
  {oncut}
  {onpaste}>
  <div class="inner" style:width="{totalW}px" style:height="{HEAD + n * ROW}px" style:--cols={template}>
    <div class="head" role="row" aria-rowindex="1">
      {#each columns as col, c (col.key)}
        <div
          class="hc k-{col.kind}"
          class:frozen={c < frozen}
          class:edge={c === frozen - 1}
          class:sorted={sort?.key === col.key}
          role="columnheader"
          aria-colindex={c + 1}
          aria-sort={sort?.key === col.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
          style={sticky(c)}
          title={col.note ?? (col.field ? `${col.key}: ${col.field.type}${col.kind === 'extra' ? '' : ' · click to sort'}` : col.label)}>
          {#if col.kind === 'row'}
            <span class="lbl">#</span>
          {:else}
            <button class="sort" onclick={() => onsort(col.key)} data-testid="sort-{col.key}">
              <span class="lbl">{col.label}</span>
              {#if col.field && col.kind === 'param'}<span class="ty">{col.field.type}</span>{/if}
              {#if col.kind === 'extra'}<span class="ty">not a param</span>{/if}
              {#if sort?.key === col.key}<span class="arrow" aria-hidden="true">{sort.dir === 1 ? '▲' : '▼'}</span>{/if}
            </button>
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <span class="resize" onpointerdown={(e) => startResize(e, col)} onpointermove={moveResize} onpointerup={() => (resizing = null)}></span>
          {/if}
        </div>
      {/each}
    </div>
    {#each visible as r (order[r])}
      {@const row = order[r]}
      {@const ok = editable(row)}
      {@const rowSel = r >= sel.r0 && r <= sel.r1}
      <div class="row" class:cur={r === cur.r} class:broken={!ok} role="row" aria-rowindex={r + 2} style:top="{HEAD + r * ROW}px">
        {#each columns as col, c (col.key)}
          {@const s = rowSel && c >= sel.c0 && c <= sel.c1}
          {@const at = r === cur.r && c === cur.c}
          {#if col.kind === 'row'}
            <div class="c k-row frozen" class:sel={rowSel} role="rowheader" data-r={r} data-c={c} style={sticky(c)} title={ok ? undefined : 'This card cannot be read'}>{row + 1}</div>
          {:else if col.kind === 'qa'}
            {@const st = qa(row)}
            <div id={at ? `${uid}-${r}-${c}` : undefined} class="c k-qa{s ? ' sel' : ''}{at ? ' at' : ''}" role="gridcell" aria-selected={s || undefined} data-r={r} data-c={c}>{#if st}<QaBadge status={st} />{/if}</div>
          {:else}
            {@const v = cell(row, col.key)}
            <div
              id={at ? `${uid}-${r}-${c}` : undefined}
              class="{colClass[c]}{s ? ' sel' : ''}{at ? ' at' : ''}{!v.own && col.kind === 'param' ? ' def' : ''}{v.bad ? ' bad' : ''}"
              role="gridcell"
              aria-selected={s || undefined}
              data-r={r}
              data-c={c}
              style={c < frozen ? sticky(c) : undefined}
              title={v.bad ? `${v.text}: ${v.bad}` : v.text.length > 24 ? v.text : undefined}>
              {#if v.swatch}<span class="sw" style:background={v.swatch}></span>{/if}
              {#if v.count !== undefined}<span class="count">{v.count}</span>{/if}
              <span class="txt">{v.text}</span>
            </div>
          {/if}
        {/each}
      </div>
    {/each}
    {#if !n}
      <div class="empty" style:top="{HEAD + 8}px">No card matches.</div>
    {/if}
  </div>
</div>
{#if editing}
  {@const col = columns.find((x) => x.key === editing!.key)}
  <CellEditor
    field={col?.kind === 'id' ? null : (col?.field ?? null)}
    text={editing.text}
    rect={editing.rect}
    many={editing.many}
    selectAll={!editing.typed}
    suggestions={col?.field?.type === 'image' ? imageFiles : []}
    onsubmit={submit}
    oncancel={() => {
      editing = null;
      focus();
    }} />
{/if}

<style>
  .grid {
    position: relative;
    overflow: auto;
    min-height: 0;
    flex: 1;
    outline: none;
    font-size: 12px;
    background: var(--bg);
  }
  .grid:focus-visible .at {
    outline: 2px solid var(--accent);
  }
  .inner {
    position: relative;
  }
  .head {
    position: sticky;
    top: 0;
    z-index: 3;
    display: grid;
    grid-template-columns: var(--cols);
    width: 100%;
    height: 28px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
  }
  .hc {
    position: relative;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    border-right: 1px solid var(--line);
    background: var(--bg-bar);
    font-size: 11.5px;
    color: var(--muted);
    min-width: 0;
  }
  .hc.frozen {
    position: sticky;
    z-index: 4;
  }
  .hc .lbl {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
    color: var(--fg);
  }
  .hc.k-row {
    justify-content: center;
  }
  .hc.k-row .lbl,
  .hc.k-extra .lbl {
    color: var(--muted);
    font-weight: 500;
  }
  .sort {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: baseline;
    gap: 4px;
    width: 100%;
    height: 100%;
    padding: 0 6px;
    line-height: 28px;
    cursor: pointer;
    min-width: 0;
  }
  .sort:hover {
    background: var(--hover);
  }
  .ty {
    font-size: 10.5px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    min-width: 0;
    flex: 0 100 auto;
  }
  .arrow {
    margin-left: auto;
    font-size: 9px;
    color: var(--accent);
  }
  .resize {
    position: absolute;
    right: -3px;
    top: 0;
    width: 6px;
    height: 100%;
    cursor: col-resize;
    z-index: 2;
  }
  .row {
    position: absolute;
    left: 0;
    display: grid;
    grid-template-columns: var(--cols);
    width: 100%;
    height: 24px;
  }
  .c {
    box-sizing: border-box;
    min-width: 0;
    height: 24px;
    padding: 0 6px;
    display: flex;
    align-items: center;
    gap: 5px;
    border-right: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    background: var(--bg);
    white-space: nowrap;
    overflow: hidden;
    cursor: cell;
  }
  .c.frozen {
    position: sticky;
    z-index: 2;
  }
  .edge {
    box-shadow: 1px 0 0 var(--line-strong);
  }
  .txt {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .k-row {
    justify-content: flex-end;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    background: var(--bg-bar);
    cursor: default;
    font-size: 11px;
  }
  .k-row.sel {
    background: var(--sel);
    color: var(--fg);
  }
  .k-id {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .k-qa {
    justify-content: center;
    cursor: default;
  }
  .k-extra {
    color: var(--muted);
    font-style: italic;
  }
  .t-number,
  .t-integer {
    justify-content: flex-end;
    font-variant-numeric: tabular-nums;
  }
  .t-bool {
    justify-content: center;
  }
  .t-color .txt,
  .t-image .txt {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .def {
    color: var(--muted);
  }
  .def .txt {
    opacity: 0.85;
  }
  .row.cur .c:not(.k-row) {
    background: color-mix(in srgb, var(--sel) 45%, var(--bg));
  }
  .c.sel {
    background: var(--sel) !important;
  }
  .c.at {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .bad {
    background: color-mix(in srgb, var(--err) 14%, var(--bg)) !important;
    color: var(--err);
  }
  .bad::before {
    content: '●';
    margin-right: 4px;
    font-size: 8px;
  }
  .row.broken .c:not(.k-row) {
    color: var(--muted);
    background: repeating-linear-gradient(135deg, var(--bg), var(--bg) 6px, var(--hover) 6px, var(--hover) 12px);
  }
  .sw {
    flex: none;
    width: 12px;
    height: 12px;
    border-radius: 3px;
    border: 1px solid var(--line-strong);
  }
  .count {
    flex: none;
    min-width: 14px;
    padding: 0 4px;
    border-radius: 7px;
    background: var(--hover);
    color: var(--muted);
    font-size: 10.5px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .empty {
    position: absolute;
    left: 12px;
    color: var(--muted);
  }
</style>
