<script module lang="ts">
/** The last reveal request handled (see `reveal`). */
let revealed = 0;
</script>

<script lang="ts">
// Layer list, topmost first (the design's arrays are bottom first). Groups
// are folders: click the arrow to fold them, drop a layer onto a group to
// move it inside. Ctrl/Cmd+click adds to the selection, Shift+click
// selects a range; right-click opens the layer menu. The eye sets the
// layer's `visible`; the lock only stops canvas selection in the editor.
// Dividers are titled rules that only organise the list. Right-click on
// empty space opens the menu for adding layers.
import FoldAll from "../ui/FoldAll.svelte";
import { tick, untrack } from "svelte";
import { componentLabel, includeOf } from "../components";
import { childrenOf, isDivider, isGroup, type Obj } from "../design";
import { isTag, tagColor } from "../tags";
import Icon, { layerIcon } from "../ui/Icon.svelte";

let {
	layers,
	selected,
	locked,
	problems,
	onselect,
	onvisible,
	onlock,
	onmove,
	oncontext,
	reveal = null,
}: {
	layers: Obj[];
	selected: string[];
	locked: Set<string>;
	problems: Map<string, "error" | "warning">;
	onselect: (ids: string[]) => void;
	onvisible: (id: string) => void;
	onlock: (id: string) => void;
	/** Drag and drop: above/below a layer, into a group, or to the very bottom (target null). */
	onmove: (
		ids: string[],
		target: string | null,
		where: "above" | "below" | "into",
	) => void;
	/** Right-click on a layer, or on empty space (id null). */
	oncontext: (e: MouseEvent, id: string | null) => void;
	/** Unfolds the groups around a layer, scrolls to it and highlights it (go to definition). */
	reveal?: { id: string; n: number } | null;
} = $props();

let folded = $state(new Set<string>());

type Row = {
	l: Obj;
	id: string;
	/** Unique in the list: the same component included twice repeats its layer ids. */
	key: string;
	depth: number;
	group: boolean;
	divider: boolean;
	count: number;
	hiddenBy: boolean;
	/** The component file this group includes. */
	include: string | null;
	/** Inside an including group: the layer lives in the component file. */
	shared: boolean;
	/** CSS colour of the layer's tag. */
	tag: string | null;
};
const rows = $derived.by(() => {
	const out: Row[] = [];
	const keys = new Set<string>();
	const walk = (
		list: Obj[],
		depth: number,
		hiddenBy: boolean,
		shared = false,
		path = "",
	) => {
		for (let i = list.length - 1; i >= 0; i--) {
			const l = list[i];
			const id = String(l.id ?? `#${i}`);
			const group = isGroup(l);
			const kids = group ? childrenOf(l) : [];
			let key = `${path}/${id}`;
			for (let n = 2; keys.has(key); n++) key = `${path}/${id}#${n}`;
			keys.add(key);
			out.push({
				l,
				id,
				key,
				depth,
				group,
				divider: isDivider(l),
				count: kids.filter((k) => !isDivider(k)).length,
				hiddenBy,
				include: includeOf(l),
				shared,
				tag: isTag(l.tag) ? tagColor(l.tag) : null,
			});
			if (group && !folded.has(id))
				walk(
					kids,
					depth + 1,
					hiddenBy || l.visible === false,
					shared || !!includeOf(l),
					key,
				);
		}
	};
	walk(layers, 0, false);
	return out;
});

let anchor: string | null = null;

let tree: HTMLUListElement | undefined = $state();

// ---------------------------------------------------------------- windowing
// A design can have thousands of rows (components repeat their layers). Past
// WINDOW_MIN rows only the ones around the scroll position exist in the DOM;
// spacers above and below keep the scroll bar honest. Rows are one height
// (measured from the first one).
const WINDOW_MIN = 120;
const OVERSCAN = 12;
let rowH = $state(28);
let measured = false;
let scroller: HTMLElement | null = null;
let view = $state({ from: 0, to: 60 });
const windowed = $derived(rows.length > WINDOW_MIN);
const shown = $derived(
	windowed ? rows.slice(view.from, Math.min(view.to, rows.length)) : rows,
);
const before = $derived(windowed ? view.from * rowH : 0);
const after = $derived(
	windowed ? (rows.length - Math.min(view.to, rows.length)) * rowH : 0,
);

function findScroller(el: HTMLElement): HTMLElement | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		const o = getComputedStyle(p).overflowY;
		if (o === "auto" || o === "scroll") return p;
	}
	return null;
}

function measure() {
	if (!tree || !windowed) return;
	scroller ??= findScroller(tree);
	if (!scroller) return;
	if (!measured) {
		const li = tree.querySelector<HTMLElement>("li[role='treeitem']");
		if (li && li.offsetHeight > 0) {
			rowH = li.offsetHeight;
			measured = true;
		}
	}
	const top =
		tree.getBoundingClientRect().top -
		scroller.getBoundingClientRect().top +
		scroller.scrollTop;
	const from = Math.max(
		0,
		Math.floor((scroller.scrollTop - top - 4) / rowH) - OVERSCAN,
	);
	const to = Math.min(
		rows.length,
		Math.ceil((scroller.scrollTop + scroller.clientHeight - top) / rowH) +
			OVERSCAN,
	);
	if (from !== untrack(() => view.from) || to !== untrack(() => view.to))
		view = { from, to };
}

$effect(() => {
	void rows.length;
	void windowed;
	untrack(measure);
});

$effect(() => {
	if (!tree) return;
	const sc = (scroller ??= findScroller(tree));
	if (!sc) return;
	let raf = 0;
	const on = () => {
		if (raf) return;
		raf = requestAnimationFrame(() => {
			raf = 0;
			measure();
		});
	};
	sc.addEventListener("scroll", on, { passive: true });
	const ro = new ResizeObserver(on);
	ro.observe(sc);
	return () => {
		sc.removeEventListener("scroll", on);
		ro.disconnect();
		cancelAnimationFrame(raf);
	};
});
$effect(() => {
	const r = reveal;
	if (!r || r.n === revealed) return;
	revealed = r.n;
	untrack(() => show(r.id));
});

/** The ids of the groups around a layer, outermost first; null when absent. */
function groupsAround(list: Obj[], id: string): string[] | null {
	for (const l of list) {
		if (String(l.id) === id) return [];
		if (!isGroup(l)) continue;
		const inner = groupsAround(childrenOf(l), id);
		if (inner) return [String(l.id), ...inner];
	}
	return null;
}

function show(id: string) {
	const outer = groupsAround(layers, id) ?? [];
	if (outer.some((g) => folded.has(g))) {
		const next = new Set(folded);
		for (const g of outer) next.delete(g);
		folded = next;
	}
	tick().then(async () => {
		if (windowed && tree) {
			// Bring the row into the window first: it may not exist yet.
			const sc = (scroller ??= findScroller(tree));
			const i = rows.findIndex((r) => r.id === id);
			if (sc && i >= 0) {
				const top =
					tree.getBoundingClientRect().top -
					sc.getBoundingClientRect().top +
					sc.scrollTop;
				const y = top + 4 + i * rowH;
				if (y < sc.scrollTop || y + rowH > sc.scrollTop + sc.clientHeight)
					sc.scrollTop = Math.max(0, y - sc.clientHeight / 3);
				measure();
				await tick();
			}
		}
		const el = tree?.querySelector<HTMLElement>(
			`li[data-id="${CSS.escape(id)}"] .row`,
		);
		if (!el) return;
		el.scrollIntoView({ block: "nearest" });
		el.classList.remove("goto-flash");
		void el.offsetWidth;
		el.classList.add("goto-flash");
	});
}

function pick(id: string, e: MouseEvent) {
	if (e.shiftKey && anchor && selected.includes(anchor)) {
		const order = rows.map((r) => r.id);
		const [a, b] = [order.indexOf(anchor), order.indexOf(id)].sort(
			(x, y) => x - y,
		);
		onselect(order.slice(a, b + 1));
		return;
	}
	anchor = id;
	if (e.ctrlKey || e.metaKey)
		onselect(
			selected.includes(id)
				? selected.filter((x) => x !== id)
				: [...selected, id],
		);
	else onselect([id]);
}

function fold(id: string) {
	const next = new Set(folded);
	if (!next.delete(id)) next.add(id);
	folded = next;
}

// ---------------------------------------------------------------- drag and drop

let dragIds: string[] = [];
let drop: { id: string | null; where: "above" | "below" | "into" } | null =
	$state(null);

function zone(e: DragEvent, r: Row): "above" | "below" | "into" {
	const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
	const f = (e.clientY - b.top) / b.height;
	if (r.group)
		return f < 0.25
			? "above"
			: f > 0.75 && (folded.has(r.id) || !r.count)
				? "below"
				: "into";
	return f < 0.5 ? "above" : "below";
}

function dragstart(e: DragEvent, id: string) {
	dragIds = selected.includes(id)
		? rows.map((r) => r.id).filter((x) => selected.includes(x))
		: [id];
	e.dataTransfer?.setData("text/x-yoshida-layer", dragIds.join(","));
	if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
}

function finish() {
	if (drop && dragIds.length && !(drop.id && dragIds.includes(drop.id)))
		onmove(dragIds, drop.id, drop.where);
	dragIds = [];
	drop = null;
}

/** Every group of the tree, folded or not. */
const groupIds = $derived.by(() => {
	const out: string[] = [];
	const walk = (list: Obj[]) => {
		for (const l of list) {
			if (!isGroup(l)) continue;
			out.push(String(l.id));
			walk(childrenOf(l));
		}
	};
	walk(layers);
	return [...new Set(out)];
});
</script>

{#if groupIds.length}
  <div class="bar">
    <span>{groupIds.length} group{groupIds.length === 1 ? '' : 's'}</span>
    <FoldAll what="groups" total={groupIds.length} shut={groupIds.filter((g) => folded.has(g)).length} oncollapse={() => (folded = new Set(groupIds))} onexpand={() => (folded = new Set())} />
  </div>
{/if}
<ul
  bind:this={tree}
  class="tree"
  role="tree"
  aria-label="Layers"
  aria-multiselectable="true"
  oncontextmenu={(e) => {
    // Rows handle their own menu first.
    if (e.defaultPrevented) return;
    e.preventDefault();
    oncontext(e, null);
  }}>
  {#if before}<li class="spacer" aria-hidden="true" style:height="{before}px"></li>{/if}
  {#each shown as r (r.key)}
    {@const vis = r.l.visible}
    <li
      data-id={r.id}
      role="treeitem"
      aria-selected={selected.includes(r.id)}
      aria-expanded={r.group ? !folded.has(r.id) : undefined}
      class:selected={selected.includes(r.id)}
      class:drop-above={drop?.id === r.id && drop.where === 'above'}
      class:drop-below={drop?.id === r.id && drop.where === 'below'}
      class:drop-into={drop?.id === r.id && drop.where === 'into'}
      class:dimmed={r.hiddenBy}
      class:tagged={!!r.tag}
      class:shared={r.shared}
      data-tag={typeof r.l.tag === 'string' ? r.l.tag : undefined}
      style:--tag={r.tag}
      style:--depth={r.depth}
      draggable="true"
      ondragstart={(e) => dragstart(e, r.id)}
      ondragover={(e) => {
        if (!dragIds.length) return;
        e.preventDefault();
        drop = { id: r.id, where: zone(e, r) };
      }}
      ondrop={(e) => {
        e.preventDefault();
        finish();
      }}
      ondragend={() => {
        dragIds = [];
        drop = null;
      }}
      oncontextmenu={(e) => {
        e.preventDefault();
        if (!selected.includes(r.id)) onselect([r.id]);
        oncontext(e, r.id);
      }}>
      {#if r.divider}
        <span class="fold-space"></span>
        <button class="row divider" onclick={(e) => pick(r.id, e)} title={r.l.note ? String(r.l.note) : `Divider '${r.id}'`}>
          <span class="rule"></span>
          <span class="dlabel">{typeof r.l.label === 'string' && r.l.label ? r.l.label : r.id}</span>
          <span class="rule"></span>
          {#if problems.get(r.id)}<span class="sev-dot {problems.get(r.id)}" role="img" aria-label="Has {problems.get(r.id)}s" title="Has {problems.get(r.id)}s"></span>{/if}
        </button>
        <span class="tools">
          <button
            class="tool"
            title="More actions"
            onclick={(e) => {
              if (!selected.includes(r.id)) onselect([r.id]);
              oncontext(e, r.id);
            }}><Icon name="more" /></button>
        </span>
      {:else}
        {@const kind = r.include ? 'component' : layerIcon(String(r.l.type))}
        {#if r.group && (!r.include || Array.isArray(r.l.layers))}
          <button class="fold" aria-label={folded.has(r.id) ? 'Expand group' : 'Collapse group'} onclick={() => fold(r.id)}><Icon name={folded.has(r.id) ? 'chevron-right' : 'chevron-down'} /></button>
        {:else}
          <span class="fold-space"></span>
        {/if}
        <button class="row" onclick={(e) => pick(r.id, e)}>
          <span class="icon" class:grp={r.group && !r.include} class:cmp={!!r.include} title={r.include ? 'Component' : undefined}>{#if kind}<Icon name={kind} />{/if}</span>
          <span class="name" class:off={vis === false} title={r.id}>{r.id}</span>
          {#if r.include}<span class="badge component" title="Component: the layers inside are shared, they live in {r.include}">{componentLabel(r.include)}</span>{:else if r.group}<span class="badge" title="{r.count} layers">{r.count}</span>{/if}
          {#if r.l.repeat}<span class="badge" title="Repeated"><Icon name="repeat" /></span>{/if}
          {#if r.l.extends}<span class="badge" title="Extends {r.l.extends}"><Icon name="extends" />{r.l.extends}</span>{/if}
          {#if Array.isArray(r.l.effects) && r.l.effects.length}<span class="badge" title="Effects"><Icon name="effects" /></span>{/if}
          {#if problems.get(r.id)}<span class="sev-dot {problems.get(r.id)}" role="img" aria-label="Has {problems.get(r.id)}s" title="Has {problems.get(r.id)}s"></span>{/if}
        </button>
        <span class="tools">
          <button
            class="tool"
            title={typeof vis === 'string' ? `visible: ${vis}` : vis === false ? 'Show' : 'Hide'}
            disabled={typeof vis === 'string'}
            onclick={() => onvisible(r.id)}>{#if typeof vis === 'string'}fx{:else}<Icon name={vis === false ? 'eye-off' : 'eye'} />{/if}</button>
          <button class="tool" class:on={locked.has(r.id)} title={locked.has(r.id) ? 'Unlock' : 'Lock (canvas clicks pass through)'} onclick={() => onlock(r.id)}
            ><Icon name={locked.has(r.id) ? 'lock' : 'unlock'} /></button>
          <button
            class="tool"
            title="More actions"
            onclick={(e) => {
              if (!selected.includes(r.id)) onselect([r.id]);
              oncontext(e, r.id);
            }}><Icon name="more" /></button>
        </span>
      {/if}
    </li>
  {/each}
  {#if after}<li class="spacer" aria-hidden="true" style:height="{after}px"></li>{/if}
  <!-- Dropping below the last row moves the layers to the bottom. -->
  <li
    class="end"
    class:drop-above={drop?.id === null}
    ondragover={(e) => {
      if (!dragIds.length) return;
      e.preventDefault();
      drop = { id: null, where: 'below' };
    }}
    ondrop={(e) => {
      e.preventDefault();
      finish();
    }}>
    {#if !layers.length}<span class="empty">No layers yet. Add one from the toolbar, or right-click here.</span>{/if}
  </li>
</ul>

<style>
  .bar {
    position: sticky;
    top: var(--bar-h);
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 1px 8px 1px 12px;
    background: var(--bg);
    border-bottom: 1px solid var(--line);
    font-size: 11px;
    color: var(--muted);
  }
  /* The panel stretches the tree to its free height (App's `.fill`); it must
     not also be 100% tall, or the group bar above it makes the panel scroll. */
  .tree {
    list-style: none;
    margin: 0;
    padding: 4px 0;
  }
  li {
    display: flex;
    align-items: center;
    border-top: 2px solid transparent;
    border-bottom: 2px solid transparent;
    padding-left: calc(4px + var(--depth, 0) * 14px);
    position: relative;
  }
  li.drop-above {
    border-top-color: var(--accent);
  }
  li.drop-below {
    border-bottom-color: var(--accent);
  }
  li.drop-into {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    outline: 1px dashed var(--accent);
    outline-offset: -1px;
  }
  /* --row is the row's (opaque) background; the tools that float over the
     end of the name use it too. A colour tag is mixed into it faintly, so
     it does not compete with the icon colours. */
  /* A design can have hundreds of rows: the browser skips layout and paint
     of the ones out of view (about one row of 24px plus its borders). */
  li[role='treeitem'] {
    content-visibility: auto;
    contain-intrinsic-size: auto 28px;
  }
  li {
    --row: var(--bg);
    background: var(--row);
  }
  li:hover {
    --row: var(--hover);
  }
  li.selected {
    --row: var(--sel);
  }
  li.tagged {
    --row: color-mix(in srgb, var(--tag) 16%, var(--bg));
    box-shadow: inset 3px 0 0 var(--tag);
  }
  li.tagged:hover {
    --row: color-mix(in srgb, var(--tag) 24%, var(--hover));
  }
  li.tagged.selected {
    --row: color-mix(in srgb, var(--tag) 22%, var(--sel));
  }
  /* Layers of a component: a rail in the component colour next to them. */
  li.shared::before {
    content: '';
    position: absolute;
    top: -2px;
    bottom: -2px;
    left: calc(4px + (var(--depth) - 1) * 14px + 8px);
    width: 1px;
    background: color-mix(in srgb, var(--component) 55%, transparent);
  }
  li.dimmed {
    opacity: 0.55;
  }
  .fold,
  .fold-space {
    width: 18px;
    flex: none;
  }
  .fold {
    all: unset;
    width: 18px;
    display: grid;
    place-items: center;
    height: 24px;
    cursor: pointer;
    color: var(--muted);
    font-size: 11px;
    border-radius: 4px;
  }
  .fold:hover {
    background: var(--line);
  }
  .row {
    all: unset;
    flex: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 4px;
    cursor: pointer;
    min-width: 0;
  }
  .icon {
    width: 16px;
    text-align: center;
    color: var(--muted);
    font-size: 12px;
  }
  .icon.grp {
    color: var(--accent);
  }
  .icon.cmp {
    color: var(--component);
  }
  .name {
    font-family: var(--mono);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name.off {
    text-decoration: line-through;
    color: var(--muted);
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 10px;
    color: var(--accent);
    white-space: nowrap;
  }
  /* The row tools float over the end of the name instead of reserving
     width, so names are only cut while the tools are showing. */
  .tools {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    gap: 0;
    padding: 0 4px;
    visibility: hidden;
    background: var(--row);
  }
  li:hover .tools,
  li:focus-within .tools,
  li.selected .tools {
    visibility: visible;
  }
  .tool {
    all: unset;
    display: inline-grid;
    place-items: center;
    min-width: 24px;
    height: 24px;
    cursor: pointer;
    font-size: 12px;
    border-radius: 4px;
    color: var(--muted);
  }
  /* Rows sit flush in a scrolling list: draw their focus ring inside. */
  .row:focus-visible,
  .fold:focus-visible,
  .tool:focus-visible {
    outline-offset: -2px !important;
  }
  .tool:hover {
    background: var(--line);
  }
  .tool.on {
    opacity: 1;
  }
  .tool:disabled {
    cursor: default;
  }
  li.end {
    min-height: 24px;
  }
  li.spacer {
    padding: 0;
    border: 0;
    flex: none;
    pointer-events: none;
  }
  .row.divider {
    gap: 6px;
    padding: 6px 4px 4px;
  }
  .rule {
    flex: 1;
    height: 1px;
    min-width: 8px;
    background: var(--line);
  }
  .dlabel {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 70%;
  }
  li.selected .dlabel {
    color: var(--fg);
  }
  .empty {
    padding: 8px 12px;
    color: var(--muted);
    font-size: 12px;
  }
  .badge.component {
    color: var(--component);
  }
</style>
