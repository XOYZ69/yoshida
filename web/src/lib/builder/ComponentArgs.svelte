<script lang="ts">
// The args of a group that includes a component: one row per param of the
// component, made from its declaration. Numbers and true/false are written
// as they are; text is fixed text (written quoted, 'Fire') or, with fx, an
// expression evaluated where the group is. Empty rows use the default.
import { argText, quoteArg, unquoteArg } from "../components";
import { isObj, type Json, type Obj } from "../design";
import type { Param } from "../engine";
import ImagePicker from "../ui/ImagePicker.svelte";
import Field from "./Field.svelte";

let {
	params,
	args,
	idPrefix,
	imageFiles,
	upload,
	errorFor,
	pathOf,
	onset,
	onprefix,
}: {
	/** The component's params, as the core reports them; null until the project is checked. */
	params: Param[] | null;
	/** The group's `args`. */
	args: Json | undefined;
	idPrefix: Json | undefined;
	imageFiles: string[];
	upload: () => Promise<string | null>;
	/** The first error of an arg (by param name), or "". */
	errorFor: (name: string) => string;
	/** JSON pointer of a field of the group, for live values. */
	pathOf: (path: string[]) => string;
	onset: (name: string, v: Json | undefined) => void;
	onprefix: (v: string | undefined) => void;
} = $props();

const own = $derived(isObj(args) ? (args as Obj) : {});
const unknown = $derived(
	params ? Object.keys(own).filter((k) => !params.some((p) => p.name === k)) : [],
);
/**
 * Rows switched by hand between fixed text and an expression. Otherwise a
 * quoted text (or nothing) shows as fixed text, anything else as an expression.
 */
let modes = $state<Record<string, "expr" | "text">>({});

function isExprArg(p: Param, v: Json | undefined): boolean {
	const m = modes[p.name];
	if (m) return m === "expr";
	return typeof v === "string" && unquoteArg(v) === null;
}

function toggleExpr(p: Param, v: Json | undefined) {
	modes = { ...modes, [p.name]: isExprArg(p, v) ? "text" : "expr" };
}

function defaultText(p: Param): string {
	if (p.default === undefined) return p.required ? "required" : "";
	if (typeof p.default === "object") return JSON.stringify(p.default);
	return String(p.default);
}

const kindOf = (t: string) =>
	t === "number" || t === "integer"
		? "number"
		: t === "color"
			? "color"
			: t === "bool"
				? "bool"
				: "expr";
</script>

<div class="args">
  {#if params === null}
    <p class="hint">The component's params show once the project has been checked.</p>
  {:else if !params.length && !unknown.length}
    <p class="hint">This component has no params. Edit it on its own to add some; each include then gives their values here.</p>
  {/if}
  {#each params ?? [] as p (p.name)}
    {@const v = own[p.name]}
    {@const err = errorFor(p.name)}
    {@const label = `${p.name}${p.required ? ' *' : ''}`}
    {@const title = `${p.type} param${p.required ? ', required: every include must give it' : ''}${p.note ? `. ${p.note}` : ''}`}
    <div class="arg" data-arg={p.name} class:required={p.required}>
      {#if p.type === 'text' || p.type === 'enum' || p.type === 'image'}
        <div class="with-fx">
          {#if isExprArg(p, v)}
            <Field {label} kind="expr" optional value={v} placeholder={defaultText(p)} {title} expect={p.type === 'image' ? 'image' : 'text'} error={err} path={pathOf(['args', p.name])} onchange={(x) => onset(p.name, x === '' ? undefined : x)} />
          {:else if p.type === 'enum'}
            <Field {label} kind="enum" optional value={typeof v === 'string' ? (unquoteArg(v) ?? undefined) : undefined} fallback={p.default === undefined ? undefined : String(p.default)} options={p.options ?? []} {title} error={err} onchange={(x) => onset(p.name, x === undefined || x === '' ? undefined : quoteArg(String(x)))} />
          {:else}
            <Field {label} kind="text" optional value={typeof v === 'string' ? (unquoteArg(v) ?? undefined) : undefined} placeholder={defaultText(p)} {title} error={err} onchange={(x) => onset(p.name, x === undefined || x === '' ? undefined : quoteArg(String(x)))} />
          {/if}
          <button class="fx-toggle" class:on={isExprArg(p, v)} title={isExprArg(p, v) ? 'Fixed text instead of an expression' : 'An expression instead of fixed text, evaluated where the group is'} aria-pressed={isExprArg(p, v)} onclick={() => toggleExpr(p, v)}>fx</button>
        </div>
        {#if p.type === 'image' && !isExprArg(p, v)}
          <div class="pick"><ImagePicker {imageFiles} {upload} onpick={(x) => onset(p.name, quoteArg(x))} /></div>
        {/if}
      {:else if p.type === 'list'}
        <Field {label} kind="expr" optional value={typeof v === 'string' ? v : v === undefined ? undefined : argText(v)} placeholder={defaultText(p)} {title} expect="list" error={err} path={pathOf(['args', p.name])} onchange={(x) => onset(p.name, x === '' ? undefined : x)} />
      {:else}
        <Field {label} kind={kindOf(p.type)} optional value={v} fallback={p.default as Json | undefined} placeholder={defaultText(p)} {title} min={p.min} max={p.max} error={err} path={pathOf(['args', p.name])} onchange={(x) => onset(p.name, x)} />
      {/if}
    </div>
  {/each}
  {#each unknown as name (name)}
    <div class="arg unknown" data-arg={name}>
      <div class="field-like">
        <span class="lbl mono">{name}</span>
        <span class="mono val">{argText(own[name])}</span>
        <button onclick={() => onset(name, undefined)} title="Remove this arg: the component has no param of this name">Remove</button>
      </div>
      <div class="err">{errorFor(name) || 'The component has no param of this name.'}</div>
    </div>
  {/each}
  <Field label="id_prefix" kind="text" optional value={typeof idPrefix === 'string' ? idPrefix : undefined} placeholder="none" title="Put before every layer id of the component, so it can be included more than once" onchange={(x) => onprefix(x === undefined || x === '' ? undefined : String(x))} />
</div>

<style>
  .args {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .with-fx {
    display: flex;
    align-items: flex-start;
    gap: 4px;
  }
  .with-fx > :global(:first-child) {
    flex: 1;
    min-width: 0;
  }
  .fx-toggle {
    flex: none;
    margin-top: 2px;
    padding: 0 6px;
    height: 24px;
    font-size: 11px;
    font-style: italic;
    color: var(--muted);
  }
  .fx-toggle.on {
    color: var(--accent);
    border-color: var(--accent);
  }
  .pick {
    padding-left: 96px;
  }
  .field-like {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .lbl {
    width: 88px;
    flex: none;
    font-size: 12px;
  }
  .val {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    color: var(--muted);
  }
  .err {
    color: var(--err);
    font-size: 11px;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: 12px;
  }
</style>
