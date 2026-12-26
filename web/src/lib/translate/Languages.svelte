<script lang="ts">
// The project's languages (yoshida.json `languages`): the source, the
// targets with their progress, add and remove. Each change is one undo step
// through the editor's write path; keys of `languages` the editor does not
// know stay, and a yoshida.json that cannot be rewritten (not JSON, a key
// given twice, not UTF-8) is shown, not changed, as in the Project stage.
import { MANIFEST } from "../project";
import { isUtf8, type Json, readManifest, withValue } from "../projectstage/manifest";
import Icon from "../ui/Icon.svelte";
import { codeProblem, languagesOf, stringsPath } from "./strings";

let {
	files,
	text,
	write,
	lang,
	progress,
	onpick,
	compact = false,
}: {
	files: Map<string, Uint8Array>;
	text: (path: string) => string;
	write: (path: string, text: string, key?: string) => void;
	/** The target shown. */
	lang: string;
	/** Texts with a string and texts that need one, per target. */
	progress: Map<string, { done: number; total: number }>;
	onpick: (code: string) => void;
	/** The empty state: a form to set the languages up. */
	compact?: boolean;
} = $props();

const exists = $derived(files.has(MANIFEST));
const m = $derived.by(() => {
	const bytes = files.get(MANIFEST);
	if (bytes && !isUtf8(bytes)) return { doc: null, error: `${MANIFEST} is not UTF-8 text.`, exists: true };
	return readManifest(exists ? text(MANIFEST) : undefined);
});
const locked = $derived(m.error);
const langs = $derived(languagesOf(m.doc));
/** `languages` is there but not an object: only the JSON view can fix it. */
const broken = $derived(!!m.doc && m.doc.languages !== undefined && !langs);

let failure = $state("");
let adding = $state("");
let addError = $state("");
let newSource = $state("");
let newTarget = $state("");
/** Each add and remove is its own undo step, however quick. */
let step = 0;

function apply(path: (string | number)[], value: Json | undefined, key: string): boolean {
	if (locked) return false;
	try {
		const before = exists ? text(MANIFEST) : undefined;
		const next = withValue(before, path, value);
		failure = "";
		if (next !== before) write(MANIFEST, next, `languages:${key}`);
		return true;
	} catch (e) {
		failure = `Could not change ${MANIFEST}: ${(e as Error).message}`;
		return false;
	}
}

function setUp() {
	const s = newSource.trim();
	const t = newTarget.trim();
	const p = codeProblem(s, []) || (t ? codeProblem(t, [s]) : "");
	if (p) {
		addError = p;
		return;
	}
	addError = "";
	if (apply(["languages"], { source: s, targets: t ? [t] : [] }, "setup") && t) onpick(t);
}

function add() {
	if (!langs) return;
	const code = adding.trim();
	const p = codeProblem(code, [langs.source, ...langs.targets]);
	if (p) {
		addError = p;
		return;
	}
	addError = "";
	if (apply(["languages", "targets"], [...langs.targets, code], `targets:${++step}`)) {
		adding = "";
		onpick(code);
	}
}

function remove(code: string) {
	if (!langs) return;
	apply(["languages", "targets"], langs.targets.filter((t) => t !== code), `targets:${++step}`);
}

function setSource(raw: string) {
	if (!langs) return;
	const code = raw.trim();
	if (code === langs.source) return;
	const p = codeProblem(code, langs.targets);
	if (p) {
		addError = p;
		return;
	}
	addError = "";
	apply(["languages", "source"], code, `source:${++step}`);
}
</script>

{#if locked}
  <div class="callout bad" role="alert" data-testid="languages-locked">{locked} The languages are shown, not changed: fix the file in the JSON view first.</div>
{/if}
{#if failure}<div class="callout bad" role="alert">{failure}</div>{/if}

{#if compact}
  <form class="setup" data-testid="languages-setup" onsubmit={(e) => { e.preventDefault(); setUp(); }}>
    <label><span>Written in</span><input class="mono" bind:value={newSource} placeholder="de" disabled={!!locked} aria-label="Source language" data-testid="setup-source" /></label>
    <label><span>Translate into</span><input class="mono" bind:value={newTarget} placeholder="en" disabled={!!locked} aria-label="First target language" data-testid="setup-target" /></label>
    <button class="primary" type="submit" disabled={!!locked || broken} data-testid="setup-languages">Set up languages</button>
    {#if addError}<p class="err" role="alert">{addError}</p>{/if}
    <p class="help">Codes like <code>de</code>, <code>en</code>, <code>fil</code> or <code>pt-BR</code>. This adds <code>languages</code> to {MANIFEST}; the designs and card data stay as they are, in the source language.</p>
  </form>
{:else if langs}
  <ul class="list" aria-label="Languages">
    <li>
      <span class="row src" title="The language the designs and card data are written in">
        <span class="star">★</span>
        <input class="mono code" value={langs.source} disabled={!!locked} aria-label="Source language" onchange={(e) => setSource(e.currentTarget.value)} data-testid="languages-source" />
        <span class="muted">source</span>
      </span>
    </li>
    {#each langs.targets as code (code)}
      {@const pr = progress.get(code)}
      <li>
        <button class="row" class:on={code === lang} onclick={() => onpick(code)} data-testid="language-{code}" title={files.has(stringsPath(code)) ? stringsPath(code) : `${stringsPath(code)} is made with the first string`}>
          <span class="star">{code === lang ? '›' : ''}</span>
          <span class="mono lbl">{code}</span>
          <span class="num">{pr ? `${pr.done} / ${pr.total}` : ''}</span>
        </button>
        <button class="ic" title="Remove {code} from {MANIFEST} ({stringsPath(code)} stays)" aria-label="Remove {code}" disabled={!!locked} onclick={() => remove(code)} data-testid="language-remove-{code}"><Icon name="trash" /></button>
      </li>
    {/each}
  </ul>
  <form class="add" onsubmit={(e) => { e.preventDefault(); add(); }}>
    <input class="mono" bind:value={adding} oninput={() => (addError = "")} placeholder="add: fr, pt-BR…" disabled={!!locked} aria-label="Add a language" data-testid="language-add" />
    <button type="submit" class="ic" disabled={!!locked || !adding.trim()} title="Add the language" aria-label="Add the language"><Icon name="plus" /></button>
  </form>
  {#if addError}<p class="err" role="alert">{addError}</p>{/if}
{:else if broken}
  <p class="help">"languages" in {MANIFEST} is not an object; fix it in the JSON view.</p>
{/if}

<style>
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .list li {
    display: flex;
    align-items: center;
  }
  .row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 6px 0 10px;
    border: 0;
    border-radius: 0;
    background: none;
    font-size: 12px;
    text-align: left;
  }
  button.row:hover {
    background: var(--hover);
  }
  button.row.on {
    background: var(--sel);
  }
  .star {
    width: 10px;
    color: var(--muted);
    flex: none;
  }
  .lbl {
    flex: 1;
  }
  .code {
    width: 70px;
    height: 20px;
    font-size: 12px;
    padding: 0 4px;
  }
  .num,
  .muted {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .mono {
    font-family: var(--mono);
  }
  .ic {
    width: 24px;
    height: 22px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--muted);
    flex: none;
  }
  .ic:hover:not(:disabled) {
    color: var(--fg);
  }
  .add {
    display: flex;
    gap: 4px;
    padding: 4px 6px 4px 10px;
  }
  .add input {
    flex: 1;
    min-width: 0;
    height: 22px;
    font-size: 12px;
  }
  .setup {
    display: grid;
    gap: 8px;
    max-width: 360px;
  }
  .setup label {
    display: grid;
    grid-template-columns: 110px 1fr;
    align-items: center;
    font-size: 12px;
  }
  .setup input {
    height: 24px;
  }
  .primary {
    justify-self: start;
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
    font-weight: 600;
  }
  .err {
    color: var(--err);
    font-size: 12px;
    margin: 2px 10px;
  }
  .help {
    color: var(--muted);
    font-size: 12px;
    margin: 0;
  }
  .callout {
    border-left: 3px solid var(--err);
    padding: 4px 8px;
    margin: 4px 8px;
    font-size: 12px;
  }
</style>
