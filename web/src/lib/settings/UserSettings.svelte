<script lang="ts">
// The "User" tab: settings of the person, kept on this computer.
import { MEMORY_CHOICES } from "../budget";
import { isDesktop } from "../desktop";
import { resetLayout } from "../state/layout.svelte";
import type { Reviewer } from "../state/reviewer.svelte";
import { layerTags } from "../tags";
import { openSettings as openPrivacy } from "../telemetry/state.svelte";
import type { ThemePref } from "../theme";
import { keyProblem, readEndpoint } from "../translate/drafts";
import { addressChanged, apiKey } from "../translate/drafts.svelte";
import Select from "../ui/Select.svelte";
import Category from "./Category.svelte";
import {
	PALETTES,
	QUICK_EXPORTS,
	type QuickExport,
	SATURATIONS,
	SET_LABELS,
	type SetLabel,
	withChroma,
} from "./prefs";
import { computer, prefs, rendering } from "./state.svelte";

let { reviewer }: { reviewer: Reviewer } = $props();

const THEMES: { id: ThemePref; label: string }[] = [
	{ id: "system", label: "System" },
	{ id: "light", label: "Light" },
	{ id: "dark", label: "Dark" },
];
const EXPORT_LABEL: Record<QuickExport, string> = {
	png: "PNG",
	zip: "ZIP",
	pdf: "PDF",
	more: "Export…",
};

const shown = $derived(prefs.get("quickExport"));
const showExport = (b: QuickExport, on: boolean) =>
	prefs.set(
		"quickExport",
		QUICK_EXPORTS.filter((x) => (x === b ? on : shown.includes(x))),
	);
let done = $state("");

const formatMb = (mb: number) => (mb < 1024 ? `${mb} MB` : `${mb / 1024} GB`);
const now = $derived(rendering());
/** Auto, then every count; a choice made on a larger computer counts as all of this one's. */
const coreOptions = $derived([
	{ value: "0", label: prefs.get("cores") ? "Auto" : `Auto (${now.cores})` },
	...Array.from({ length: computer.cores }, (_, i) => ({
		value: String(i + 1),
		label: String(i + 1),
	})),
]);
const memoryOptions = $derived(
	MEMORY_CHOICES.map((m) => ({
		value: String(m),
		label: m
			? formatMb(m)
			: prefs.get("memory")
				? "Auto"
				: `Auto (${formatMb(now.memory)})`,
	})),
);

/** The service for draft translations. */
const service = $derived(readEndpoint(prefs.get("draftsUrl")));
const key = $derived(apiKey.for(service.url));
let forgot = $state(false);
function setAddress(v: string) {
	forgot = addressChanged(prefs.get("draftsUrl"), v);
	prefs.set("draftsUrl", v.trim());
}

/** A palette's colour as the saturation chosen shows it. */
const factor = $derived(
	SATURATIONS.find((s) => s.id === prefs.get("saturation"))?.factor ?? 1,
);
const swatch = (token: string) =>
	factor === 1 ? `var(--${token})` : withChroma(`var(--${token})`, factor);
</script>

{#snippet choice(label: string, name: string, options: readonly { id: string; label: string }[], value: string, set: (v: string) => void)}
  <div class="f">
    <span class="l">{label}</span>
    <span class="seg" role="radiogroup" aria-label={label}>
      {#each options as o (o.id)}
        <label class:on={o.id === value}><input type="radio" name="setting-{name}" value={o.id} checked={o.id === value} onchange={() => set(o.id)} data-testid="setting-{name}-{o.id}" />{o.label}</label>
      {/each}
    </span>
  </div>
{/snippet}

<Category id="appearance" title="Appearance">
  {@render choice('Theme', 'theme', THEMES, prefs.theme, (v) => (prefs.theme = v as ThemePref))}
  <div class="f top">
    <span class="l" id="palette-label">Colours</span>
    <div class="pals" role="radiogroup" aria-labelledby="palette-label">
      {#each PALETTES as p (p.id)}
        <label class="pal" title={p.note}>
          <input type="radio" name="setting-palette" value={p.id} checked={prefs.get('palette') === p.id} onchange={() => prefs.set('palette', p.id)} data-testid="setting-palette-{p.id}" />
          <span class="pn">{p.label}</span>
          <span class="sws" data-palette={p.id} aria-hidden="true"><b style:color="var(--err)">✗</b><b style:color="var(--warn-text)">▲</b><b style:color="var(--ok)">✓</b>{#each layerTags as t}<i style:background={swatch(`tag-${t}`)}></i>{/each}</span>
        </label>
      {/each}
    </div>
  </div>
  <p class="help">Errors, warnings, approvals, layer tags, files and code in the whole editor, not your cards.</p>
  {@render choice('Saturation', 'saturation', SATURATIONS, prefs.get('saturation'), (v) => prefs.set('saturation', v as (typeof SATURATIONS)[number]['id']))}
  <p class="help">Of the accent, layer, file and code colours. Errors, warnings and approvals keep theirs. Full tells them apart best.</p>
</Category>

<Category id="setlists" title="Set lists">
  {@render choice('Show', 'set-label', SET_LABELS, prefs.get('setLabel'), (v) => prefs.set('setLabel', v as SetLabel))}
  <p class="help">What lists, pickers and search call a set. A set without a title shows its name. Titles are given in the project settings.</p>
</Category>

<Category id="topbar" title="Top bar">
  <div class="f">
    <span class="l">Quick export</span>
    {#each QUICK_EXPORTS as b (b)}
      <label class="chk"><input type="checkbox" checked={shown.includes(b)} onchange={(e) => showExport(b, e.currentTarget.checked)} data-testid="setting-export-{b}" /> {EXPORT_LABEL[b]}</label>
    {/each}
  </div>
  <p class="help">The buttons shown. Export is always in the project menu, in Review and under Ctrl+K.</p>
</Category>

<Category id="review" title="Review">
  <label class="f">
    <span class="l">Your name</span>
    <input class="name" value={reviewer.name} placeholder="Optional, e.g. a username" maxlength="60" onchange={(e) => reviewer.set(e.currentTarget.value)} data-testid="setting-reviewer" />
  </label>
  <p class="help">Written next to your review marks and comments.</p>
</Category>

<Category id="windows" title="Panels and windows">
  <div class="f">
    <span class="l">Sizes</span>
    <button type="button" onclick={() => { resetLayout(); done = 'Back to the defaults.'; }} data-testid="setting-reset-layout">Reset layout</button>
    <span class="ok" role="status">{done}</span>
  </div>
  <p class="help">Every panel and window back to its first size and place. One alone: double-click its edge or corner.</p>
</Category>

<Category id="drafts" title="Draft translations">
  <label class="f">
    <span class="l">Service</span>
    <span class="chk"><input type="checkbox" checked={prefs.get('drafts')} onchange={(e) => prefs.set('drafts', e.currentTarget.checked)} data-testid="setting-drafts" /> Offer drafts in Translate</span>
  </label>
  <p class="help">Asks a language model of your choice, on this computer or hosted, for a first translation of missing strings. Off, nothing is ever sent.</p>
  {#if prefs.get('drafts')}
    <label class="f">
      <span class="l">Address</span>
      <input class="name" value={prefs.get('draftsUrl')} placeholder="http://localhost:11434/v1" spellcheck="false" autocomplete="off" aria-invalid={!!service.problem && !!prefs.get('draftsUrl')} onchange={(e) => setAddress(e.currentTarget.value)} data-testid="setting-drafts-url" />
    </label>
    <p class="help" data-testid="setting-drafts-where">
      {#if service.url}Sends to <code>{service.url}</code>.
      {:else if prefs.get('draftsUrl')}<span class="bad">{service.problem}</span>
      {:else}An OpenAI-compatible chat completions service: Ollama, llama.cpp, LM Studio or a hosted one. http:// only for this computer.{/if}
      {#if forgot}<b>The API key was forgotten: it was for the server set before.</b>{/if}
    </p>
    <label class="f">
      <span class="l">Model</span>
      <input class="name" value={prefs.get('draftsModel')} placeholder="The model's name at the service" spellcheck="false" autocomplete="off" onchange={(e) => prefs.set('draftsModel', e.currentTarget.value.trim())} data-testid="setting-drafts-model" />
    </label>
    <label class="f">
      <span class="l">API key</span>
      <input class="name" type="password" value={key} placeholder={service.url ? 'Only if the service needs one' : 'Set the address first'} disabled={!service.url} autocomplete="off" onchange={(e) => apiKey.set(service.url, e.currentTarget.value)} data-testid="setting-drafts-key" />
    </label>
    <label class="f">
      <span class="l"></span>
      <span class="chk"><input type="checkbox" checked={apiKey.remember} onchange={(e) => apiKey.setRemember(e.currentTarget.checked)} data-testid="setting-drafts-remember" /> Remember the key on this computer</span>
    </label>
    <p class="help">{#if keyProblem(key)}<span class="bad">{keyProblem(key)}</span> {/if}The key goes only to this address, never into a project, backup or snapshot. {apiKey.remember ? "It is stored unencrypted with the editor's data on this computer." : 'It is forgotten when the page is closed or reloaded.'}</p>
  {/if}
</Category>

<Category id="performance" title="Performance">
  <div class="f">
    <span class="l">Cores</span>
    <Select value={String(Math.min(prefs.get('cores'), computer.cores))} options={coreOptions} label="Cores to render on" onchange={(v) => prefs.set('cores', Number(v))} searchable={false} />
  </div>
  <p class="help">How many cards are drawn at a time: Review, Translate and exports. With 1, they take turns with the preview.</p>
  <div class="f">
    <span class="l">Memory</span>
    <Select value={String(prefs.get('memory'))} options={memoryOptions} label="Memory for rendering" onchange={(v) => prefs.set('memory', Number(v))} />
  </div>
  <p class="help">A target, not a hard limit: about how much the cards drawn at a time and the kept pictures may take. Large cards then draw fewer at a time. {isDesktop() ? "The app" : "The editor"} itself, the open project and a single very large card come on top{isDesktop() ? "; exports get one thread for every 256 MB" : ""}.</p>
</Category>

<Category id="privacy" title="Privacy">
  <div class="f">
    <span class="l">Statistics</span>
    <button type="button" onclick={() => openPrivacy()}>Privacy and usage statistics…</button>
  </div>
</Category>

<style>
  .f {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 10px;
    min-height: 30px;
    padding: 0 12px;
  }
  .f.top {
    align-items: flex-start;
    margin-top: 4px;
  }
  .l {
    flex: none;
    width: 90px;
    color: var(--muted);
  }
  .top > .l {
    line-height: 22px;
  }
  .help {
    margin: 0 12px 6px 112px;
    font-size: 11px;
    color: var(--muted);
  }
  .help:last-child {
    margin-bottom: 0;
  }
  .f button {
    font-size: 12px;
    height: 24px;
    padding: 2px 10px;
  }
  .f .name {
    flex: 0 1 260px;
    height: 24px;
    font-size: 12px;
  }
  .ok {
    font-size: 12px;
    color: var(--muted);
  }
  .bad {
    color: var(--err);
  }
  .help code {
    overflow-wrap: anywhere;
  }
  .chk {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
  }
  .seg {
    display: inline-flex;
  }
  .seg label {
    display: inline-flex;
    align-items: center;
    height: 24px;
    box-sizing: border-box;
    padding: 0 10px;
    border: 1px solid var(--line);
    font-size: 12px;
    cursor: pointer;
  }
  .seg label + label {
    margin-left: -1px;
  }
  .seg label:first-child {
    border-radius: 6px 0 0 6px;
  }
  .seg label:last-child {
    border-radius: 0 6px 6px 0;
  }
  .seg label.on {
    position: relative;
    z-index: 1;
    background: var(--sel);
    border-color: var(--accent);
  }
  .seg label:focus-within:has(:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .seg input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .pals {
    display: flex;
    flex-direction: column;
  }
  .pal {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 22px;
    font-size: 12px;
    cursor: pointer;
  }
  .pal input {
    margin: 0;
  }
  .pn {
    width: 112px;
  }
  .sws {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .sws b {
    width: 14px;
    font-size: 13px;
    line-height: 14px;
    text-align: center;
  }
  .sws i {
    width: 14px;
    height: 14px;
    border-radius: 3px;
  }
</style>
