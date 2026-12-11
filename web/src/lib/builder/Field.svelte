<script lang="ts">
// One property in the inspector. Shows a widget for literal values (number,
// color picker, checkbox, dropdown) and a text box for expressions. The
// link menu binds the field to a param of a matching type.
import type { Snippet } from "svelte";
import { hexOf, type Json, literalNumber, round } from "../design";
import ColorPicker from "../ui/ColorPicker.svelte";
import Select, { type Option } from "../ui/Select.svelte";
import ExprInput from "./ExprInput.svelte";

type FieldKind =
	| "number"
	| "color"
	| "bool"
	| "enum"
	| "template"
	| "text"
	| "expr";

let {
	label,
	kind,
	value,
	fallback = undefined,
	options = [],
	bindings = [],
	optional = false,
	inherited = false,
	error = "",
	placeholder = "",
	title = "",
	allowAuto = false,
	min = undefined,
	max = undefined,
	expect = undefined,
	path = undefined,
	sample = null,
	defaultSample = undefined,
	exprOk = false,
	literal = false,
	extra,
	onchange,
}: {
	label: string;
	kind: FieldKind;
	value: Json | undefined;
	/** Shown (greyed) when the field is not set. */
	fallback?: Json | undefined;
	options?: (string | Option)[];
	/** Param names this field can be bound to. */
	bindings?: string[];
	optional?: boolean;
	inherited?: boolean;
	error?: string;
	placeholder?: string;
	title?: string;
	allowAuto?: boolean;
	/** number: literal values are clamped to this range (expressions are left alone). */
	min?: number;
	max?: number;
	/** The value type an expression must give (for suggestions). */
	expect?: "number" | "color" | "bool" | "text" | "list" | "image" | "any";
	/** JSON pointer of the field in the design file, for live values. */
	path?: string;
	/** enum: a preview of the chosen value on the trigger (font pickers). */
	sample?: { family: string; text: string } | null;
	/** enum: a preview on the "default" row. */
	defaultSample?: { family: string; text: string };
	/** enum: the value may also be an expression that gives one of the options. */
	exprOk?: boolean;
	/** The value is written as it is, never an expression (a typed constant): no expression switch or suggestions. */
	literal?: boolean;
	/** enum: controls after the dropdown. */
	extra?: Snippet;
	onchange: (v: Json | undefined) => void;
} = $props();

const unset = $derived(value === undefined);
const shown = $derived(value ?? fallback);
const text = $derived(
	shown === undefined || shown === null
		? ""
		: typeof shown === "string"
			? shown
			: JSON.stringify(shown),
);
const hex = $derived(hexOf(shown));
const isExpr = $derived.by(() => {
	if (shown === undefined) return false;
	switch (kind) {
		case "number":
			return (
				literalNumber(shown) === undefined &&
				!/^-?\d+(\.\d+)?%$/.test(String(shown)) &&
				shown !== "auto"
			);
		case "color":
			return hex === null;
		case "bool":
			return typeof shown !== "boolean";
		case "enum":
			return (
				exprOk &&
				!options.some((o) => (typeof o === "string" ? o : o.value) === shown)
			);
		default:
			return false;
	}
});
let forceExpr = $state(false);
const exprMode = $derived(isExpr || forceExpr);

function clamp(n: number): number {
	if (min !== undefined && n < min) return min;
	if (max !== undefined && n > max) return max;
	return n;
}

function parseNumber(raw: string): Json | undefined {
	const s = raw.trim();
	if (s === "") return optional ? undefined : value;
	const n = literalNumber(s);
	return n !== undefined ? clamp(n) : s;
}

function commitText(raw: string) {
	if (kind === "number") return onchange(parseNumber(raw));
	if (kind === "bool" && (raw.trim() === "true" || raw.trim() === "false")) {
		forceExpr = false;
		return onchange(raw.trim() === "true");
	}
	if (raw === "" && optional) return onchange(undefined);
	onchange(raw);
}

const expects = $derived(
	expect ??
		(kind === "number"
			? "number"
			: kind === "color"
				? "color"
				: kind === "bool"
					? "bool"
					: kind === "template"
						? "text"
						: "any"),
);

function bind(name: string) {
	if (!name) return;
	if (kind === "template") onchange(`${value ?? ""}{${name}}`);
	else onchange(name);
}

// Drag the label sideways to change a literal number.
let scrub: { x: number; start: number } | null = null;
function scrubStart(e: PointerEvent) {
	if (kind !== "number") return;
	const n = literalNumber(shown);
	if (n === undefined) return;
	scrub = { x: e.clientX, start: n };
	(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function scrubMove(e: PointerEvent) {
	if (!scrub) return;
	const step = e.shiftKey ? 10 : Math.abs(scrub.start) < 2 ? 0.01 : 1;
	const next = clamp(
		round(scrub.start + Math.round((e.clientX - scrub.x) / 2) * step, 2),
	);
	if (next !== literalNumber(value)) onchange(next);
}
function scrubEnd() {
	scrub = null;
}
</script>

<div class="field" class:unset class:inherited class:bad={!!error} {title} data-path={path}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <span
    class="label"
    class:scrub={kind === 'number' && literalNumber(shown) !== undefined}
    onpointerdown={scrubStart}
    onpointermove={scrubMove}
    onpointerup={scrubEnd}
    onpointercancel={scrubEnd}>{label}</span>
  <div class="control">
    {#if kind === 'enum'}
      {#if exprMode}
        <ExprInput value={unset ? '' : text} mono placeholder={fallback !== undefined ? String(fallback) : placeholder} {label} {path} expect="text" oncommit={commitText} />
      {:else}
        <Select
          value={unset ? '' : text}
          label={label}
          {sample}
          options={[...(optional ? [{ value: '', label: `default${fallback !== undefined ? `: ${fallback}` : ''}`, muted: true, sample: defaultSample }] : []), ...options]}
          onchange={(v) => onchange(v === '' && optional ? undefined : v)} />
      {/if}
      {#if exprOk}
        <button class="mini" class:on={exprMode} title="Switch between a plain value and an expression" aria-label="{label}: {exprMode ? 'use a plain value' : 'use an expression'}" onclick={() => { forceExpr = !exprMode; if (isExpr) onchange(optional ? undefined : (typeof options[0] === 'string' ? options[0] : options[0]?.value)); }}>{exprMode ? 'expr' : 'value'}</button>
      {/if}
      {@render extra?.()}
    {:else if kind === 'bool' && !exprMode}
      <input type="checkbox" checked={shown === true} onchange={(e) => onchange(e.currentTarget.checked)} />
    {:else if kind === 'color' && !exprMode}
      <ColorPicker value={hex ?? '#000000'} title="Pick {label}" onchange={(v) => onchange(v)} />
      <ExprInput value={text} mono suggest={!literal} {placeholder} {label} {path} expect="color" oncommit={commitText} />
    {:else if kind === 'template'}
      <ExprInput value={text} template multiline rows={text.length > 30 || text.includes('\n') ? 3 : 1} {placeholder} {label} {path} expect="text" oncommit={commitText} />
    {:else}
      <ExprInput value={text} suggest={kind !== 'text' && !literal} mono={exprMode || kind === 'expr'} {placeholder} {label} {path} expect={expects} oncommit={commitText} />
    {/if}
    {#if kind !== 'enum'}
      <!-- Trailing buttons sit in one group pushed to the right edge, and the
           reset button's slot is kept even when it is hidden, so the param
           pickers line up from row to row. The group wraps below the value
           when the panel is narrow instead of overflowing it. -->
      <span class="trail">
        {#if kind === 'number' && allowAuto}
          <button class="mini" class:on={shown === 'auto'} title="Keep the image's aspect ratio" onclick={() => onchange(shown === 'auto' ? 100 : 'auto')}>auto</button>
        {/if}
        {#if (kind === 'color' || kind === 'bool') && !literal}
          <button class="mini" class:on={exprMode} title="Switch between a plain value and an expression" onclick={() => (isExpr ? onchange(kind === 'bool' ? true : '#000000') : (forceExpr = !forceExpr))}>{exprMode ? 'expr' : 'value'}</button>
        {:else if kind === 'number' && isExpr}
          <span class="mini on" title="This value is an expression">expr</span>
        {/if}
        {#if bindings.length}
          <span class="link"><Select compact value="" placeholder="param" label="Bind {label} to a param" title="Bind to a param" options={bindings} onchange={bind} /></span>
        {/if}
        {#if optional && !unset}
          <button class="mini x" title="Remove (use the default)" aria-label="Remove {label} (use the default)" onclick={() => onchange(undefined)}>×</button>
        {:else}
          <span class="x" aria-hidden="true"></span>
        {/if}
      </span>
    {/if}
  </div>
  {#if error}<div class="error">{error}</div>{/if}
</div>

<style>
  .field {
    display: grid;
    grid-template-columns: 84px 1fr;
    gap: 2px 8px;
    align-items: center;
  }
  .label {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    user-select: none;
  }
  .label.scrub {
    cursor: ew-resize;
  }
  .control > :global(.select) {
    flex: 1;
  }
  .control {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
    min-width: 0;
  }
  .control > :global(.expr) {
    flex: 1 1 48px;
  }
  .trail {
    display: flex;
    gap: 4px;
    align-items: center;
    justify-content: flex-end;
    margin-left: auto;
    flex: none;
  }
  .x {
    flex: none;
    width: 20px;
    min-height: 22px;
    padding: 0;
  }
  .unset .control :global(input),
  .unset .control :global(textarea) {
    color: var(--muted);
  }
  .inherited .label::after {
    content: ' ↳';
    color: var(--accent);
  }
  .bad .control :global(input),
  .bad .control :global(textarea) {
    border-color: var(--err);
  }
  .mini {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    min-height: 22px;
    padding: 2px 5px;
    font-size: 11px;
    border-radius: 4px;
    color: var(--muted);
    border: 1px solid var(--line);
    background: var(--bg);
    font-family: var(--mono);
  }
  .mini.on {
    color: var(--accent);
    border-color: var(--accent);
  }
  .link {
    width: 64px;
    flex: none;
    display: flex;
  }
  .link :global(.select) {
    width: 100%;
  }
  input[type='checkbox'] {
    margin: 4px 0;
    width: 16px;
    height: 16px;
  }
  .error {
    grid-column: 2;
    color: var(--err);
    font-size: 11px;
  }
</style>
