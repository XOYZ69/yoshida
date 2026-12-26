<script lang="ts">
// The Project stage's settings: every field of yoshida.json (name, note,
// UTC offset, set discovery, and each set with its design, cards, group,
// canvas, param defaults, deck sheet and back). Each change is one undo step
// through the editor's write path; keys the editor does not know stay as written, and a file that is
// not a JSON object is shown, not rewritten. The settings window shows them
// `stacked`, in foldable categories.

import { isDesktop } from "../desktop";
import type { Diagnostic, Param, SetInfo } from "../engine";
import { fileType } from "../filetypes";
import { MANIFEST, textOf, UTC_OFFSET_LIMIT } from "../project";
import { setTooltip } from "../sets";
import Category from "../settings/Category.svelte";
import { openSettings, setLabelByName } from "../settings/state.svelte";
import { Panel, winW } from "../state/layout.svelte";
import type { Project } from "../state/project.svelte";
import FoldAll from "../ui/FoldAll.svelte";
import Icon from "../ui/Icon.svelte";
import PanelSplit from "../ui/PanelSplit.svelte";
import Select from "../ui/Select.svelte";
import type { Go } from "./go";
import {
	CANVAS_KEYS,
	freeSetName,
	isUtf8,
	type Json,
	type JsonObject,
	type JsonPath,
	manifestSetName,
	type NumberRule,
	paramValueText,
	readManifest,
	readNumber,
	readParamValue,
	SET_KEYS,
	SHEET_KEYS,
	TOP_KEYS,
	unknownKeys,
	valueAt,
	withSetAdded,
	withSetMoved,
	withSetRemoved,
	withSetRenamed,
	withValue,
} from "./manifest";

let {
	project,
	text,
	write,
	go,
	stacked = false,
}: {
	project: Project;
	text: (path: string) => string;
	write: (path: string, text: string, key?: string) => void;
	go: (to: Go) => void;
	/** One column of categories (the settings window) instead of two columns. */
	stacked?: boolean;
} = $props();

const exists = $derived(project.files.has(MANIFEST));
const source = $derived(exists ? text(MANIFEST) : undefined);
// Text that is not UTF-8 reads with replacement characters: rewriting it
// would lose the bytes, so such a file is shown, not changed.
const m = $derived.by(() => {
	const bytes = project.files.get(MANIFEST);
	if (bytes && !isUtf8(bytes))
		return {
			doc: null,
			error: `${MANIFEST} is not UTF-8 text.`,
			exists: true,
		};
	return readManifest(source);
});
const doc = $derived<JsonObject>(m.doc ?? {});
const locked = $derived(!!m.error);
const rawSets = $derived<Json[]>(Array.isArray(doc.sets) ? doc.sets : []);
const problems = $derived<Diagnostic[]>(
	(project.check?.diagnostics ?? []).filter((d) => d.file === MANIFEST),
);

let errors = $state<Record<string, string>>({});
let failure = $state("");
let open = $state<Set<number>>(new Set());

const keyOf = (path: JsonPath) => path.join(".");

/** Writes a change made from the current text; one undo step per field (quick changes of a field join). */
function apply(
	change: (t: string | undefined) => string,
	path: JsonPath | string,
) {
	const key = typeof path === "string" ? path : keyOf(path);
	if (locked) return;
	try {
		const next = change(source);
		failure = "";
		if (next === source) return;
		write(MANIFEST, next, `manifest:${key}`);
	} catch (e) {
		failure = `Could not change ${MANIFEST}: ${(e as Error).message}`;
	}
}

function clearError(path: JsonPath) {
	const k = keyOf(path);
	if (errors[k] === undefined) return;
	const { [k]: _, ...rest } = errors;
	errors = rest;
}

function setValue(path: JsonPath, value: Json | undefined) {
	clearError(path);
	apply((t) => withValue(t, path, value), path);
}

function setText(path: JsonPath, raw: string, keepEmpty = false) {
	setValue(path, raw === "" && !keepEmpty ? undefined : raw);
}

function setNumber(
	path: JsonPath,
	raw: string,
	rule: NumberRule,
	required = false,
) {
	const r = readNumber(raw, rule);
	if (r.error !== undefined || (required && r.value === undefined)) {
		errors = { ...errors, [keyOf(path)]: r.error ?? "Needed." };
		return;
	}
	setValue(path, r.value);
}

const str = (v: Json | undefined) => (typeof v === "string" ? v : "");
const numText = (v: Json | undefined) =>
	typeof v === "number" ? String(v) : "";
const isObj = (v: Json | undefined): v is JsonObject =>
	!!v && typeof v === "object" && !Array.isArray(v);

// ---------------------------------------------------------------- sets

const designFiles = $derived(
	[...project.files.keys()].filter((p) => fileType(p) === "design").sort(),
);
const cardFiles = $derived(
	[...project.files.keys()]
		.filter((p) => /\.cards\.(json|csv)$/i.test(p))
		.sort(),
);
const setNames = $derived(rawSets.map((s, i) => manifestSetName(s, i)));
const listedNames = $derived(new Set(setNames));
/** Sets the core finds by file ending that yoshida.json does not list. */
const found = $derived(project.sets.filter((s) => !listedNames.has(s.name)));
const allSetNames = $derived([
	...new Set([...setNames, ...project.sets.map((s) => s.name)]),
]);
const dupNames = $derived(
	new Set(setNames.filter((n, i) => setNames.indexOf(n) !== i)),
);

/**
 * A key for each set's row that stays with the set when the list changes
 * (a set moved or removed, here or in the file), so a field being edited
 * keeps its set: rows by position would give the typed value to the set
 * that took the place. A set keeps its key by name, else by position when
 * the name there is new (a rename).
 */
let lastRows: { name: string; key: number }[] = [];
let nextKey = 0;
const rowKeys = $derived.by(() => {
	const used = new Set<number>();
	const keys: (number | undefined)[] = setNames.map((n) => {
		const r = lastRows.find((x) => x.name === n && !used.has(x.key));
		if (r) used.add(r.key);
		return r?.key;
	});
	const names = new Set(setNames);
	const out = keys.map((k, i) => {
		if (k !== undefined) return k;
		const r = lastRows[i];
		if (r && !used.has(r.key) && !names.has(r.name)) {
			used.add(r.key);
			return r.key;
		}
		return nextKey++;
	});
	lastRows = setNames.map((name, i) => ({ name, key: out[i] }));
	return out;
});

const infoOf = (i: number): SetInfo | undefined =>
	project.sets.find((s) => s.name === setNames[i]);

function fileOptions(list: string[], current: string, none?: string) {
	const opts: { value: string; label?: string; muted?: boolean }[] = [];
	if (none !== undefined) opts.push({ value: "", label: none, muted: true });
	for (const p of list) opts.push({ value: p });
	if (current && !list.includes(current))
		opts.push({ value: current, label: `${current} (missing)`, muted: true });
	return opts;
}

function addSet() {
	const name = freeSetName(allSetNames);
	const design = designFiles[0];
	if (!design) return;
	apply((t) => withSetAdded(t, { name, design }), "sets");
	open = new Set([...open, rawSets.length]);
}

function addFound(s: SetInfo) {
	const entry: JsonObject = { name: s.name, design: s.design };
	if (s.cards_file) entry.cards = s.cards_file;
	apply((t) => withSetAdded(t, entry), "sets");
}

function removeSet(i: number) {
	apply((t) => withSetRemoved(t, i), "sets");
	open = new Set(
		[...open].filter((x) => x !== i).map((x) => (x > i ? x - 1 : x)),
	);
}

function moveSet(i: number, to: number) {
	if (to < 0 || to >= rawSets.length) return;
	apply((t) => withSetMoved(t, i, to), "sets");
	const was = open.has(i);
	const other = open.has(to);
	const next = new Set([...open].filter((x) => x !== i && x !== to));
	if (was) next.add(to);
	if (other) next.add(i);
	open = next;
}

/** Renames a set, and the backs of the sets that name it. */
function renameSet(i: number, name: string) {
	const path = ["sets", i, "name"];
	clearError(path);
	apply((t) => withSetRenamed(t, i, name), path);
}

function toggle(i: number) {
	const next = new Set(open);
	if (next.has(i)) next.delete(i);
	else next.add(i);
	open = next;
}

// Sheet `last` and `back` are compound values: split for the controls.
const lastKind = (v: Json | undefined) => {
	const s = str(v);
	return s.startsWith("card:") ? "card" : s || "none";
};
const backParts = (v: Json | undefined) => {
	const s = str(v);
	const at = s.indexOf(":");
	return at < 0
		? { set: s, card: "" }
		: { set: s.slice(0, at), card: s.slice(at + 1) };
};

function setLast(i: number, kind: string, card: string) {
	const path = ["sets", i, "sheet", "last"];
	if (kind === "card") {
		if (!card.trim()) {
			const none = lastKind(valueAt(doc, path)) !== "card";
			errors = {
				...errors,
				[keyOf(path)]: none
					? "The set has no cards to pick from."
					: "Enter the card id.",
			};
			return;
		}
		setValue(path, `card:${card.trim()}`);
	} else setValue(path, kind === "none" ? undefined : kind);
}

function setBack(i: number, set: string, card: string) {
	setValue(
		["sets", i, "back"],
		set ? (card.trim() ? `${set}:${card.trim()}` : set) : undefined,
	);
}

function setParam(i: number, p: Param, raw: string) {
	const path = ["sets", i, "params", p.name];
	if (raw === "") return setValue(path, undefined);
	const r = readParamValue(raw, p);
	if ("error" in r) {
		errors = { ...errors, [keyOf(path)]: r.error };
		return;
	}
	setValue(path, r.value);
}

/**
 * The design's own default of each param: the set's info has its override
 * in `default` when it has one, which is not what an empty field keeps.
 */
function designDefaults(design: string | undefined): Map<string, Json> {
	const out = new Map<string, Json>();
	const d = design ? project.files.get(design) : undefined;
	if (!d) return out;
	try {
		const params = JSON.parse(textOf(d))?.params;
		if (isObj(params))
			for (const [k, v] of Object.entries(params))
				if (isObj(v) && Object.hasOwn(v, "default")) out.set(k, v.default);
	} catch {
		// Unreadable: the core's view is all there is.
	}
	return out;
}

const defaultText = (p: Param, own: Map<string, Json>, override: boolean) => {
	const v = own.has(p.name)
		? own.get(p.name)
		: override
			? undefined
			: (p.default as Json | undefined);
	return v === undefined ? "" : paramValueText(v);
};
const otherParams = (entry: Json | undefined, params: Param[]) => {
	const o = isObj(entry) ? entry.params : undefined;
	return isObj(o)
		? Object.keys(o).filter((k) => !params.some((p) => p.name === k))
		: [];
};

const topUnknown = $derived(unknownKeys(doc, TOP_KEYS));
/** The sets with more fields to show, for collapse all. */
const foldable = $derived(
	rawSets.map((_, i) => i).filter((i) => isObj(rawSets[i])),
);

const general = new Panel("project.settings", {
	size: 340,
	min: 240,
	room: () => winW() - 420,
});

/** This browser's own UTC offset now, in hours. */
const hereOffset = () => -new Date().getTimezoneOffset() / 60 || 0;

const offsetRule = { min: -UTC_OFFSET_LIMIT, max: UTC_OFFSET_LIMIT };
</script>

{#snippet err(path: JsonPath)}
  {#if errors[keyOf(path)]}<span class="ferr" role="alert">{errors[keyOf(path)]}</span>{/if}
{/snippet}

{#snippet num(path: JsonPath, label: string, rule: NumberRule, unit = "", required = false, placeholder = "")}
  <label class="f">
    <span class="l">{label}</span>
    <input class="numin" class:bad={!!errors[keyOf(path)]} inputmode="decimal" value={numText(valueAt(doc, path))} {placeholder} disabled={locked}
      onchange={(e) => setNumber(path, e.currentTarget.value, rule, required)}
      onkeydown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      data-testid="setting-{keyOf(path)}" />
    {#if unit}<span class="u">{unit}</span>{/if}
    {@render err(path)}
  </label>
{/snippet}

{#snippet fileNote()}{MANIFEST}{exists ? '' : ' (not there yet; a change makes it)'}{/snippet}

{#snippet generalFields()}
  <label class="f">
    <span class="l">Name</span>
    <input value={str(doc.name)} disabled={locked} placeholder={project.name} onchange={(e) => setText(['name'], e.currentTarget.value)} data-testid="setting-name" />
  </label>
  <label class="f top">
    <span class="l">Note</span>
    <textarea rows="3" value={str(doc.note)} disabled={locked} onchange={(e) => setText(['note'], e.currentTarget.value)} data-testid="setting-note"></textarea>
  </label>
  <label class="f">
    <span class="l">File names</span>
    <input class="mono" value={str(doc.output_name)} disabled={locked} placeholder={"{set}/{id}"} title={"Names of exported files: {project} {set} {set_title} {design} {id} {n} {lang} or a param of the design; / makes folders"} onchange={(e) => setText(['output_name'], e.currentTarget.value.trim())} data-testid="setting-output_name" />
  </label>
  {@render num(['utc_offset'], 'UTC offset', offsetRule, 'hours', false, '0')}
  <p class="help">For render.date and render.time; -14 to 14, empty for UTC. <button class="link" disabled={locked} onclick={() => setValue(['utc_offset'], hereOffset() || undefined)} data-testid="setting-offset-here">Use this {isDesktop() ? 'computer' : 'browser'}'s</button></p>
  <label class="f">
    <span class="l">Find sets</span>
    <span class="chk"><input type="checkbox" checked={doc.discover !== false} disabled={locked} onchange={(e) => setValue(['discover'], e.currentTarget.checked ? undefined : false)} data-testid="setting-discover" /> by file ending</span>
  </label>
  <p class="help">Card files (*.cards.json) and designs without cards become sets on their own. Off: only the sets listed here.</p>
  {#if topUnknown.length}
    <p class="help">Kept as written: {#each topUnknown as k, i}<code>{k}</code>{i < topUnknown.length - 1 ? ', ' : ''}{/each} (not a field yoshida knows).</p>
  {/if}
{/snippet}

{#snippet problemList()}
  <ul class="probs">
    {#each problems as d}
      <li><button class="pl" onclick={() => go({ stage: 'design', diagnostic: d })}><span class="sev {d.severity}">{d.severity === 'error' ? '●' : d.severity === 'warning' ? '▲' : '○'}</span><span class="msg">{d.message}</span><span class="where mono">{d.path}</span></button></li>
    {/each}
  </ul>
{/snippet}

{#snippet setActions()}
  <FoldAll what="sets" total={foldable.length} shut={foldable.filter((i) => !open.has(i)).length} oncollapse={() => (open = new Set())} onexpand={() => (open = new Set(foldable))} />
  <button class="add" disabled={locked || !designFiles.length} onclick={addSet} title={designFiles.length ? 'Add a set that uses a design' : 'The project has no design file'} data-testid="settings-add-set"><Icon name="plus" /> Set</button>
{/snippet}

{#snippet setList()}
  <div class="sets" data-testid="settings-sets">
    <div class="sr sh">
      <span></span><span>Name</span><span>Title</span><span>Design</span><span>Cards</span><span>Group</span><span></span>
    </div>
    {#each rawSets as entry, i (rowKeys[i])}
      {#if !isObj(entry)}
        <div class="sr">
          <span class="ix">{i + 1}</span>
          <span class="bad span4">Not a set: <code>{JSON.stringify(entry)}</code></span>
          <span></span>
          <span class="tools"><button class="ic" title="Remove" disabled={locked} onclick={() => removeSet(i)}><Icon name="trash" /></button></span>
        </div>
      {:else}
        {@const info = infoOf(i)}
        {@const isOpen = open.has(i)}
        <div class="sr" class:open={isOpen} data-testid="settings-set" data-index={i}>
          <button class="ix fold" aria-expanded={isOpen} aria-label="More fields of set {i + 1}" onclick={() => toggle(i)} data-testid="settings-set-more"><Icon name={isOpen ? 'chevron-down' : 'chevron-right'} /></button>
          <span class="cell">
            <input class="mono" class:bad={dupNames.has(setNames[i])} value={str(entry.name)} placeholder={`set${i + 1}`} disabled={locked} title={dupNames.has(setNames[i]) ? 'Another set has this name' : ''} onchange={(e) => renameSet(i, e.currentTarget.value.trim())} data-testid="settings-set-name" />
          </span>
          <span class="cell"><input value={str(entry.title)} placeholder={str(entry.name) || `set${i + 1}`} disabled={locked} title="A name for people, shown in set lists. The name stays the identifier." aria-label="Title of set {i + 1}" onchange={(e) => setText(['sets', i, 'title'], e.currentTarget.value.trim())} data-testid="settings-set-title" /></span>
          <span class="cell"><Select compact mono label="Design of set {i + 1}" value={str(entry.design)} disabled={locked} options={fileOptions(designFiles, str(entry.design))} onchange={(v) => setValue(['sets', i, 'design'], v)} /></span>
          <span class="cell"><Select compact mono label="Cards of set {i + 1}" value={str(entry.cards)} disabled={locked} options={fileOptions(cardFiles, str(entry.cards), '(none: one card with the defaults)')} onchange={(v) => setValue(['sets', i, 'cards'], v || undefined)} /></span>
          <span class="cell"><input value={str(entry.group)} placeholder={info?.design_name ?? ''} disabled={locked} onchange={(e) => setText(['sets', i, 'group'], e.currentTarget.value)} data-testid="settings-set-group" /></span>
          <span class="tools">
            <button class="ic" title="Move up" disabled={locked || i === 0} onclick={() => moveSet(i, i - 1)}><Icon name="up" /></button>
            <button class="ic" title="Move down" disabled={locked || i === rawSets.length - 1} onclick={() => moveSet(i, i + 1)}><Icon name="down" /></button>
            <button class="ic" title="Remove from {MANIFEST} (the files stay)" disabled={locked} onclick={() => removeSet(i)} data-testid="settings-set-remove"><Icon name="trash" /></button>
          </span>
        </div>
        {#if isOpen}
          {@const sheet = entry.sheet}
          {@const back = backParts(entry.back)}
          <div class="more" data-testid="settings-set-detail">
            <div class="grp">
              <h4>Canvas <span class="hint">replaces the design's, for this set</span></h4>
              <div class="row">
                {@render num(['sets', i, 'canvas', 'width'], 'Width', { above: 0 }, 'px')}
                {@render num(['sets', i, 'canvas', 'height'], 'Height', { above: 0 }, 'px')}
                {@render num(['sets', i, 'canvas', 'dpi'], 'DPI', { min: 0 })}
                {@render num(['sets', i, 'canvas', 'bleed'], 'Bleed', { min: 0 }, 'px')}
                <label class="f">
                  <span class="l">Background</span>
                  <input class="mono" value={str(valueAt(doc, ['sets', i, 'canvas', 'background']))} placeholder="#rrggbb" disabled={locked} onchange={(e) => setText(['sets', i, 'canvas', 'background'], e.currentTarget.value.trim())} />
                </label>
              </div>
              {#if unknownKeys(entry.canvas, CANVAS_KEYS).length}<p class="help">Kept as written: {unknownKeys(entry.canvas, CANVAS_KEYS).join(', ')}</p>{/if}
            </div>
            <div class="grp">
              <h4>Deck sheet
                <label class="chk"><input type="checkbox" checked={isObj(sheet)} disabled={locked} onchange={(e) => setValue(['sets', i, 'sheet'], e.currentTarget.checked ? { cols: 3, rows: 3 } : undefined)} data-testid="settings-sheet" /> cards tiled on sheets</label>
              </h4>
              {#if isObj(sheet)}
                <div class="row">
                  {@render num(['sets', i, 'sheet', 'cols'], 'Columns', { integer: true, min: 1, max: 100 }, '', true)}
                  {@render num(['sets', i, 'sheet', 'rows'], 'Rows', { integer: true, min: 1, max: 100 }, '', true)}
                  <label class="f">
                    <span class="l">Last slot</span>
                    <Select compact label="Last slot of each sheet" value={lastKind(sheet.last)} disabled={locked}
                      options={[{ value: 'none', label: 'a card' }, { value: 'blank', label: 'blank' }, { value: 'back', label: 'the back' }, { value: 'card', label: 'one card…' }]}
                      onchange={(v) => setLast(i, v, v === 'card' ? (info?.cards[0]?.id ?? '') : '')} />
                    {#if lastKind(sheet.last) !== 'card'}{@render err(['sets', i, 'sheet', 'last'])}{/if}
                  </label>
                  {#if lastKind(sheet.last) === 'card'}
                    <label class="f">
                      <span class="l">Card id</span>
                      <input class="mono" value={str(sheet.last).slice(5)} disabled={locked} onchange={(e) => setLast(i, 'card', e.currentTarget.value)} />
                      {@render err(['sets', i, 'sheet', 'last'])}
                    </label>
                  {/if}
                  <label class="f grow">
                    <span class="l">Note</span>
                    <input value={str(sheet.note)} disabled={locked} onchange={(e) => setText(['sets', i, 'sheet', 'note'], e.currentTarget.value)} />
                  </label>
                </div>
                {#if unknownKeys(sheet, SHEET_KEYS).length}<p class="help">Kept as written: {unknownKeys(sheet, SHEET_KEYS).join(', ')}</p>{/if}
              {/if}
            </div>
            <div class="grp">
              <h4>File names <span class="hint">of this set's exports, instead of the project's</span></h4>
              <input class="mono" aria-label="File names of the set" value={str(entry.output_name)} disabled={locked} placeholder={str(doc.output_name) || "{set}/{id}"} onchange={(e) => setText(['sets', i, 'output_name'], e.currentTarget.value.trim())} data-testid="setting-sets.{i}.output_name" />
            </div>
            <div class="grp">
              <h4>Back <span class="hint">for sheets with a back slot and print layouts with backs</span></h4>
              <div class="row">
                <label class="f">
                  <span class="l">Set</span>
                  <Select compact mono label="Back set" value={back.set} disabled={locked} options={[{ value: '', label: '(none)', muted: true }, ...allSetNames.map((n) => ({ value: n, label: setLabelByName(n, project.sets) }))]} onchange={(v) => setBack(i, v, back.card)} />
                </label>
                <label class="f">
                  <span class="l">Card id</span>
                  <input class="mono" value={back.card} placeholder="its first card" disabled={locked || !back.set} onchange={(e) => setBack(i, back.set, e.currentTarget.value)} />
                </label>
              </div>
            </div>
            <div class="grp">
              <h4>Param defaults <span class="hint">replace the design's default for the cards of this set; empty keeps it</span></h4>
              {#if info?.params.length}
                {@const own = designDefaults(info.design)}
                <div class="params">
                  {#each info.params as p (p.name)}
                    {@const path = ['sets', i, 'params', p.name]}
                    {@const v = valueAt(doc, path)}
                    <label class="pf" class:set={v !== undefined}>
                      <span class="pl2 mono" title={p.label ?? p.name}>{p.name}</span>
                      {#if p.type === 'bool'}
                        <Select compact label="{p.name} for this set" value={v === undefined ? '' : String(v)} disabled={locked} options={[{ value: '', label: `default (${defaultText(p, own, v !== undefined) || 'false'})`, muted: true }, { value: 'true' }, { value: 'false' }]} onchange={(x) => setParam(i, p, x)} />
                      {:else if p.type === 'enum' && p.options?.length}
                        <Select compact label="{p.name} for this set" value={v === undefined ? '' : String(v)} disabled={locked} options={[{ value: '', label: `default (${defaultText(p, own, v !== undefined)})`, muted: true }, ...p.options.map((o) => ({ value: o }))]} onchange={(x) => setParam(i, p, x)} />
                      {:else}
                        <input class:mono={p.type !== 'text'} class:bad={!!errors[keyOf(path)]} value={paramValueText(v)} placeholder={defaultText(p, own, v !== undefined)} disabled={locked} onchange={(e) => setParam(i, p, e.currentTarget.value)} data-testid="settings-param-{p.name}" />
                      {/if}
                      {@render err(path)}
                    </label>
                  {/each}
                </div>
              {:else}
                <p class="help">{info ? 'The design has no params.' : 'The design could not be read, so its params are not known.'}</p>
              {/if}
              {#if otherParams(entry, info?.params ?? []).length}
                <p class="help">Not params of the design (the check reports them): {#each otherParams(entry, info?.params ?? []) as k}<code>{k}</code> <button class="link" disabled={locked} onclick={() => setValue(['sets', i, 'params', k], undefined)}>remove</button> {/each}</p>
              {/if}
            </div>
            {#if unknownKeys(entry, SET_KEYS).length}<p class="help">Kept as written: {unknownKeys(entry, SET_KEYS).join(', ')}</p>{/if}
          </div>
        {/if}
      {/if}
    {:else}
      <p class="help pad">No sets listed. {doc.discover === false ? 'With "Find sets" off the project has no sets.' : 'The sets below are found by their file names.'}</p>
    {/each}
    {#if found.length}
      <h4 class="foundh">Found by file ending <span class="cnt">{found.length}</span></h4>
      {#each found as s (s.name)}
        <div class="sr found" data-testid="settings-found">
          <span></span>
          <span class="mono cellt" title={setTooltip(s)}>{s.name}</span>
          <span></span>
          <span class="mono cellt muted">{s.design}</span>
          <span class="mono cellt muted">{s.cards_file ?? '–'}</span>
          <span></span>
          <span class="tools"><button class="mini" disabled={locked} onclick={() => addFound(s)} title="List it in {MANIFEST}, to give it a group, sheet, back or overrides">Add</button></span>
        </div>
      {/each}
    {/if}
  </div>
{/snippet}

<div class="settings" class:stacked data-testid="project-settings">
  {#if m.error}
    <div class="callout bad" role="alert" data-testid="settings-locked">
      <Icon name="alert" />
      <span><b>{m.error}</b> The settings stay read-only until it is fixed, so nothing in it is lost.</span>
      <button onclick={() => go({ stage: 'design', file: MANIFEST })}>Open in JSON</button>
    </div>
  {/if}
  {#if failure}
    <div class="callout bad" role="alert">{failure}</div>
  {/if}
  {#if stacked}
    <div class="stack">
      <Category id="general" title="Project">
        <p class="help at">{@render fileNote()}</p>
        <div class="general">{@render generalFields()}</div>
      </Category>
      {#if problems.length}
        <Category id="problems" title="Problems in {MANIFEST}" count={problems.length}>{@render problemList()}</Category>
      {/if}
      <Category id="sets" title="Sets in {MANIFEST}" count={rawSets.length}>
        {#snippet actions()}{@render setActions()}{/snippet}
        {@render setList()}
      </Category>
    </div>
  {:else}
    <div class="cols" style:grid-template-columns="{general.css()} 1px minmax(0, 1fr)">
      <div class="general">
        <h3>Project <span class="file mono">{@render fileNote()}</span></h3>
        {@render generalFields()}
        <p class="help own"><button class="link" onclick={() => openSettings('user')} data-testid="open-user-settings">User settings…</button> (your name for reviews, theme, colours)</p>
        {#if problems.length}
          <h3>Problems in {MANIFEST} <span class="cnt">{problems.length}</span></h3>
          {@render problemList()}
        {/if}
      </div>
      <PanelSplit panel={general} label="Project settings width" />
      <div class="setsbox">
        <div class="head">
          <h3>Sets in {MANIFEST} <span class="cnt">{rawSets.length}</span></h3>
          <span class="spacer"></span>
          {@render setActions()}
        </div>
        {@render setList()}
      </div>
    </div>
  {/if}
</div>

<style>
  .settings {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    font-size: 12.5px;
  }
  .callout {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-left: 3px solid var(--err);
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
  }
  .callout button {
    margin-left: auto;
    font-size: 12px;
    padding: 2px 8px;
  }
  .cols {
    flex: 1;
    min-height: 0;
    display: grid;
  }
  .general {
    min-height: 0;
    overflow: auto;
    padding-bottom: 12px;
  }
  .stacked .general {
    overflow: visible;
    padding-bottom: 0;
  }
  .stacked .general .f > input:not([type='checkbox']):not(.numin),
  .stacked .general textarea {
    max-width: 420px;
  }
  .stacked .sets {
    overflow-x: auto;
    margin: -8px 0 -10px;
  }
  .stacked .sr {
    min-width: 650px;
  }
  h3 {
    margin: 0;
    padding: 10px 10px 4px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .head h3 {
    padding: 0;
  }
  .file {
    text-transform: none;
    letter-spacing: 0;
    font-size: 11px;
  }
  .cnt {
    font-variant-numeric: tabular-nums;
  }
  .f {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 26px;
    padding: 0 10px;
    position: relative;
    flex-wrap: wrap;
  }
  .f.top {
    align-items: flex-start;
    padding-top: 2px;
  }
  .general .l {
    flex: none;
    width: 84px;
    color: var(--muted);
  }
  .general .f > input:not([type='checkbox']):not(.numin),
  .general textarea {
    flex: 1;
    min-width: 0;
    height: 22px;
    font-size: 12px;
  }
  .general textarea {
    height: auto;
    resize: vertical;
    font-family: inherit;
  }
  .numin {
    width: 64px;
    height: 22px;
    font-size: 12px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .general .f > .numin {
    flex: none;
  }
  .u {
    color: var(--muted);
    font-size: 11.5px;
  }
  .chk {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    text-transform: none;
    letter-spacing: 0;
    color: var(--fg);
    font-size: 12px;
  }
  .help {
    margin: 0 10px 4px 100px;
    font-size: 11px;
    color: var(--muted);
  }
  .help.at {
    margin-left: 10px;
    font-family: var(--mono);
  }
  .help.own {
    margin: 10px 10px 4px;
  }
  .more .help,
  .help.pad {
    margin-left: 10px;
  }
  .ferr {
    flex-basis: 100%;
    color: var(--err);
    font-size: 11px;
    margin-left: 90px;
  }
  .more .ferr,
  .params .ferr {
    margin-left: 0;
  }
  .bad {
    border-color: var(--err) !important;
  }
  .span4 {
    grid-column: span 4;
  }
  code {
    font-size: 11px;
  }
  .probs {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .pl {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 24px;
    padding: 2px 10px;
    cursor: pointer;
  }
  .pl:hover {
    background: var(--hover);
  }
  .msg {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .where {
    color: var(--muted);
    font-size: 11px;
  }
  .sev {
    font-size: 9px;
  }
  .sev.error {
    color: var(--err);
  }
  .sev.warning {
    color: var(--warn-text);
  }
  .setsbox {
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 28px;
    padding: 0 8px 0 10px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .add {
    font-size: 12px;
    padding: 1px 8px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .spacer {
    flex: 1;
  }
  .sets {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .sr {
    display: grid;
    grid-template-columns: 24px minmax(80px, 1fr) minmax(90px, 1.2fr) minmax(120px, 1.5fr) minmax(120px, 1.5fr) minmax(70px, 0.8fr) 78px;
    align-items: center;
    gap: 4px;
    min-height: 28px;
    padding: 0 6px 0 4px;
    border-bottom: 1px solid var(--line);
  }
  .sr.open {
    background: var(--hover);
  }
  .sh {
    position: sticky;
    top: 0;
    z-index: 2;
    min-height: 24px;
    background: var(--bg);
    color: var(--muted);
    font-size: 11px;
  }
  .ix {
    color: var(--muted);
    font-size: 11px;
    text-align: center;
  }
  .fold {
    all: unset;
    cursor: pointer;
    display: inline-flex;
    justify-content: center;
    color: var(--muted);
  }
  .cell {
    min-width: 0;
  }
  .cell input {
    width: 100%;
    box-sizing: border-box;
    height: 22px;
    font-size: 12px;
  }
  .cell :global(.select) {
    width: 100%;
    height: 22px;
    font-size: 11.5px;
  }
  .cellt {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mono {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .muted {
    color: var(--muted);
  }
  .tools {
    display: flex;
    justify-content: flex-end;
    gap: 2px;
  }
  .ic {
    padding: 1px 4px;
    height: 22px;
    display: inline-flex;
    align-items: center;
  }
  .mini {
    font-size: 11.5px;
    padding: 1px 8px;
    height: 22px;
  }
  .more {
    padding: 4px 8px 8px 32px;
    border-bottom: 1px solid var(--line);
    background: var(--bg-code);
  }
  .grp {
    margin-top: 4px;
  }
  h4 {
    margin: 4px 0 2px;
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .hint {
    font-weight: 400;
    font-size: 11px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0 4px;
  }
  .more .f {
    padding: 0 8px 0 0;
  }
  .more .l {
    color: var(--muted);
    font-size: 11.5px;
  }
  .more .f > input:not(.numin) {
    width: 110px;
    height: 22px;
    font-size: 12px;
  }
  .more .f.grow {
    flex: 1;
  }
  .more .f.grow > input {
    flex: 1;
    width: auto;
    min-width: 120px;
  }
  .more :global(.select) {
    height: 22px;
    font-size: 11.5px;
    min-width: 110px;
  }
  .params {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
    gap: 2px 12px;
  }
  .pf {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    align-items: center;
    gap: 4px;
    min-height: 24px;
  }
  .pf .ferr {
    grid-column: 2;
  }
  .pl2 {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pf.set .pl2 {
    color: var(--fg);
    font-weight: 600;
  }
  .pf input {
    height: 22px;
    font-size: 12px;
    min-width: 0;
  }
  .pf :global(.select) {
    width: 100%;
  }
  .link {
    all: unset;
    cursor: pointer;
    color: var(--accent);
  }
  .foundh {
    margin: 0;
    padding: 8px 10px 4px;
  }
  .found {
    background: none;
  }
</style>
