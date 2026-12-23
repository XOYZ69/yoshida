<script lang="ts">
// "Set 2 of 9" with previous/next buttons and a searchable list, under the
// same group headings as the set lists; components (when the project has
// any) are a last group.

import { type ComponentRow, componentDetail } from "../components";
import { componentSetName, type SetInfo } from "../engine";
import { groupSets } from "../project";
import { byGroup, designStem, setTooltip } from "../sets";
import { setLabel } from "../settings/state.svelte";
import Icon, { type IconName } from "./Icon.svelte";
import Picker from "./Picker.svelte";
import PickList from "./PickList.svelte";
import { setFolds } from "./setFolds";

let {
	sets,
	components,
	value,
	project,
	busy = false,
	onpick,
	links,
}: {
	sets: SetInfo[];
	components: ComponentRow[];
	/** The set (or component's set name) being edited. */
	value: string;
	/** Names the project, for the remembered folds. */
	project: string;
	busy?: boolean;
	onpick: (name: string) => void;
	links: { label: string; icon?: IconName; action: () => void }[];
} = $props();

type Entry = {
	name: string;
	label: string;
	detail: string;
	group: string;
	/** The fold's id. */
	fold: string;
	tip: string;
	hay: string;
};

const entries = $derived.by(() => {
	const plural = (n: number) => `${n} card${n === 1 ? "" : "s"}`;
	// One set group beside components is headed "Designs".
	const one = byGroup(sets).length < 2;
	const out: Entry[] = groupSets(sets).map((s) => {
		const label = setLabel(s, sets);
		const detail = `${s.design_name || designStem(s.design)} · ${plural(s.cards.length)}`;
		return {
			name: s.name,
			label,
			detail,
			group: one ? "Designs" : s.group,
			fold: `${project}|${s.group}`,
			tip: setTooltip(s),
			hay: [label, s.name, s.title, detail, s.design, s.cards_file, s.group]
				.join(" ")
				.toLowerCase(),
		};
	});
	for (const c of components)
		out.push({
			name: componentSetName(c.path),
			label: c.name,
			detail: componentDetail(c),
			group: "Components",
			fold: `${project}|\u0000components`,
			tip: c.path,
			hay: `${c.name} ${c.path} components`.toLowerCase(),
		});
	return out;
});
const index = $derived(entries.findIndex((e) => e.name === value));
const shown = $derived(entries[index]);
/** One group for the whole project needs no heading. */
const headed = $derived(components.length > 0 || byGroup(sets).length > 1);

let query = $state("");

type Item = {
	key: string;
	h: number;
	head?: boolean;
	expanded?: boolean;
	current?: boolean;
	title: string;
	entry: Entry;
	count: number;
};

const items = $derived.by(() => {
	const q = query.trim().toLowerCase();
	const found = q ? entries.filter((e) => e.hay.includes(q)) : entries;
	const out: Item[] = [];
	const sizes = new Map<string, number>();
	for (const e of found) sizes.set(e.fold, (sizes.get(e.fold) ?? 0) + 1);
	let last = "";
	found.forEach((e, k) => {
		// A search opens every group; a folded one still shows the picked set.
		const shut = headed && !q && setFolds.shut(e.fold);
		if (headed && e.fold !== last) {
			last = e.fold;
			const count = sizes.get(e.fold) ?? 0;
			out.push({
				key: `head ${e.fold}`,
				h: 26,
				head: true,
				expanded: !shut,
				title: `${e.group}: ${count}`,
				entry: e,
				count,
			});
		}
		if (shut && e.name !== value) return;
		// Two sets can have one name (a mistake the settings mark).
		out.push({
			key: `${e.name} ${k}`,
			h: 36,
			current: e.name === value,
			title: e.tip,
			entry: e,
			count: 0,
		});
	});
	return out;
});
const groups = $derived(headed ? new Set(entries.map((e) => e.fold)).size : 0);
</script>

<Picker
  caption="Set"
  label="Set being edited"
  title={shown ? `Choose the set to edit\n${shown.tip}` : 'Choose the set to edit'}
  noun="set"
  {index}
  count={entries.length}
  onstep={(i) => onpick(entries[i].name)}
  {busy}
  testid="set-picker"
  onshow={() => (query = '')}
  height={entries.length * 36 + groups * 26}
  {links}>
  {#snippet current()}
    <span class="of">{entries.length ? `${index + 1} / ${entries.length}` : 'no sets'}</span>
    <span class="id">{shown?.label ?? '—'}</span>
  {/snippet}
  {#snippet list(close)}
    <PickList
      {items}
      bind:query
      height={0}
      autofocus
      onclose={close}
      placeholder="Search {entries.length} set{entries.length === 1 ? '' : 's'}…"
      label="Search sets"
      name="Sets"
      empty="No set matches “{query}”."
      onpick={(x) => {
        if (x.head) return setFolds.toggle(x.entry.fold);
        close();
        if (x.entry.name !== value) onpick(x.entry.name);
      }}>
      {#snippet row(x)}
        {#if x.head}
          <Icon name={x.expanded ? 'chevron-down' : 'chevron-right'} />
          <span class="group">{x.entry.group}</span>
          {#if !x.expanded}<span class="n">{x.count}</span>{/if}
        {:else}
          <span class="main" class:sub={headed}>
            <span class="name">{x.entry.label}</span>
            <span class="detail">{x.entry.detail}</span>
          </span>
        {/if}
      {/snippet}
    </PickList>
  {/snippet}
</Picker>

<style>
  .group {
    flex: 1;
  }
  .n {
    font-weight: 400;
    font-size: 11px;
  }
  .main {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    line-height: 1.2;
  }
  .main.sub {
    padding-left: 17px;
  }
  .name,
  .detail {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .detail {
    font-size: 10.5px;
    color: var(--muted);
  }
</style>
