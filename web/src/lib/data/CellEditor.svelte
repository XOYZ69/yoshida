<script lang="ts">
// The editor that opens over a grid cell: a text area for text (Shift+Enter
// or Alt+Enter for a new line), a field for numbers, colours and ids, and a
// type-ahead list for enum options and images. Enter keeps the value and
// moves down, Tab right, Shift+Tab left, Ctrl+Enter sets it on every
// selected card, Esc cancels.
import { onMount } from "svelte";
import { type Field, isColor } from "./cells";

export type Leave = "down" | "up" | "right" | "left" | "stay" | "many";

let {
	field,
	text,
	rect,
	suggestions = [],
	many = false,
	selectAll = true,
	onsubmit,
	oncancel,
}: {
	/** null: the card id. */
	field: Field | null;
	/** The text to start with. */
	text: string;
	/** Where the cell is on screen. */
	rect: { left: number; top: number; width: number; height: number };
	/** Images of the project, offered for an image param. */
	suggestions?: string[];
	/** Set on every selected card (the editor was opened for that). */
	many?: boolean;
	/** Select the text at first (false: it was started by typing, the caret goes to the end). */
	selectAll?: boolean;
	onsubmit: (text: string, leave: Leave) => void;
	oncancel: () => void;
} = $props();

const uid = $props.id();
const type = $derived(field?.type ?? "id");
const choices = $derived(
	type === "enum"
		? (field?.options ?? [])
		: type === "image"
			? suggestions
			: [],
);
const strict = $derived(type === "enum");
const multiline = $derived(type === "text");

// svelte-ignore state_referenced_locally
let value = $state(text);
let active = $state(-1);
let typed = $state(false);
/** An option was picked with the arrow keys. */
let navigated = $state(false);
let input: HTMLInputElement | HTMLTextAreaElement | undefined = $state();
let done = false;

const shown = $derived.by(() => {
	if (!choices.length) return [];
	const q = typed ? value.trim().toLowerCase() : "";
	const out = q ? choices.filter((c) => c.toLowerCase().includes(q)) : choices;
	// Starting with the text first.
	return q
		? [
				...out.filter((c) => c.toLowerCase().startsWith(q)),
				...out.filter((c) => !c.toLowerCase().startsWith(q)),
			]
		: out;
});

onMount(() => {
	input?.focus();
	if (input && selectAll && text.length) input.select();
	else if (input) input.setSelectionRange(value.length, value.length);
	if (choices.length) active = Math.max(0, shown.indexOf(value));
});

function finish(leave: Leave) {
	if (done) return;
	let out = value;
	if (choices.length) {
		const exact = choices.find(
			(c) => c.toLowerCase() === value.trim().toLowerCase(),
		);
		if (navigated && shown[active] !== undefined) out = shown[active];
		else if (exact) out = exact;
		// A typed enum value that is no option takes the first match.
		else if (strict && typed && value.trim() && shown[active] !== undefined)
			out = shown[active];
	}
	done = true;
	onsubmit(out, leave);
}

function cancel() {
	if (done) return;
	done = true;
	oncancel();
}

function onkeydown(e: KeyboardEvent) {
	// The grid's keys wait while the editor is open.
	e.stopPropagation();
	if (e.isComposing) return;
	const mod = e.ctrlKey || e.metaKey;
	if (e.key === "Escape") {
		e.preventDefault();
		cancel();
	} else if (e.key === "Enter") {
		if (multiline && (e.shiftKey || e.altKey)) {
			if (e.altKey) {
				// Alt+Enter: a new line, as in spreadsheets.
				e.preventDefault();
				const t = input as HTMLTextAreaElement;
				const s = t.selectionStart;
				value = `${value.slice(0, s)}\n${value.slice(t.selectionEnd)}`;
				queueMicrotask(() => t.setSelectionRange(s + 1, s + 1));
			}
			return;
		}
		e.preventDefault();
		finish(mod ? "many" : e.shiftKey ? "up" : "down");
	} else if (e.key === "Tab") {
		e.preventDefault();
		finish(e.shiftKey ? "left" : "right");
	} else if (choices.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
		e.preventDefault();
		const n = shown.length;
		if (!n) return;
		active = e.key === "ArrowDown" ? (active + 1) % n : (active - 1 + n) % n;
		navigated = true;
		document
			.getElementById(`${uid}-${active}`)
			?.scrollIntoView({ block: "nearest" });
	}
}

const width = $derived(
	Math.max(rect.width, choices.length ? 200 : multiline ? 260 : 120),
);
const lines = $derived(
	Math.min(8, Math.max(value.split("\n").length, value.length > 40 ? 3 : 1)),
);
</script>

<div
  class="cell-editor"
  data-testid="cell-editor"
  style:left="{rect.left}px"
  style:top="{rect.top}px"
  style:width="{width}px"
  style:min-height="{rect.height}px">
  {#if multiline}
    <textarea
      bind:this={input}
      bind:value
      rows={lines}
      maxlength={field?.max_length}
      aria-label="Cell value"
      {onkeydown}
      onblur={() => finish('stay')}></textarea>
  {:else}
    <span class="line">
      {#if type === 'color'}<span class="swatch" style:background={isColor(value.startsWith('#') ? value : `#${value}`) ? (value.startsWith('#') ? value : `#${value}`) : 'transparent'}></span>{/if}
      <input
        bind:this={input}
        bind:value
        type="text"
        class:num={type === 'number' || type === 'integer'}
        class:mono={type === 'color' || type === 'id' || type === 'image'}
        role={choices.length ? 'combobox' : undefined}
        aria-label="Cell value"
        aria-expanded={choices.length ? true : undefined}
        aria-controls={choices.length ? `${uid}-list` : undefined}
        aria-activedescendant={choices.length && active >= 0 ? `${uid}-${active}` : undefined}
        autocomplete="off"
        spellcheck="false"
        oninput={() => {
          typed = true;
          navigated = false;
          active = shown.length ? 0 : -1;
        }}
        {onkeydown}
        onblur={() => finish('stay')} />
    </span>
    {#if choices.length}
      <!-- A press on an option keeps the focus in the field. -->
      <div class="list" id="{uid}-list" role="listbox" tabindex="-1" aria-label="Options" onpointerdown={(e) => e.preventDefault()}>
        {#each shown.slice(0, 200) as c, i (c)}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <div
            id="{uid}-{i}"
            class="opt"
            class:on={i === active}
            role="option"
            tabindex="-1"
            aria-selected={i === active}
            onpointermove={() => (active = i)}
            onclick={() => {
              value = c;
              active = i;
              typed = false;
              navigated = false;
              finish('stay');
            }}>{c}</div>
        {:else}
          <div class="none">{strict ? 'No option matches' : 'Any path; none matches'}</div>
        {/each}
      </div>
    {/if}
  {/if}
  <div class="tip">
    {#if many}Enter sets it on every selected card · Esc cancels{:else}Enter keeps · {multiline ? 'Alt+Enter new line · ' : ''}Ctrl+Enter sets it on every selected card · Esc cancels{/if}
  </div>
</div>

<style>
  .cell-editor {
    position: fixed;
    z-index: 40;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    border: 2px solid var(--accent);
    border-radius: 3px;
    box-shadow: var(--shadow-pop);
    font-size: 12px;
  }
  textarea,
  input {
    width: 100%;
    border: 0 !important;
    border-radius: 0 !important;
    background: var(--bg) !important;
    font-size: 12px !important;
    padding: 3px 6px !important;
    outline: none;
    resize: none;
    line-height: 1.4;
  }
  .line {
    display: flex;
    align-items: center;
  }
  .swatch {
    flex: none;
    width: 14px;
    height: 14px;
    margin-left: 6px;
    border-radius: 3px;
    border: 1px solid var(--line-strong);
  }
  input.num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  input.mono {
    font-family: var(--mono);
  }
  .list {
    max-height: 196px;
    overflow: auto;
    border-top: 1px solid var(--line);
  }
  .opt,
  .none {
    padding: 3px 8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: default;
  }
  .opt.on {
    background: var(--sel);
  }
  .none {
    color: var(--muted);
  }
  .tip {
    padding: 2px 6px;
    font-size: 10.5px;
    color: var(--muted);
    border-top: 1px solid var(--line);
    background: var(--bg-bar);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
