<script lang="ts">
// One card as a full form: the card form of Design (the same component and
// the same writes), with short fields side by side and list params as full
// width tables, plus previous / next through the grid's order and the id.
import CardForm from "../CardForm.svelte";
import type { CardInfo, Param } from "../engine";
import Icon from "../ui/Icon.svelte";

let {
	params,
	card,
	editable,
	position,
	total,
	imageFiles,
	upload,
	onchange,
	onrename,
	onstep,
}: {
	params: Param[];
	card: CardInfo | undefined;
	editable: boolean;
	/** The card's place in the grid's order (0-based), -1 when it is filtered out. */
	position: number;
	total: number;
	imageFiles: string[];
	upload: () => Promise<string | null>;
	onchange: (param: string, value: unknown) => void;
	/** Gives the card another id; returns an error to show, or "". */
	onrename: (id: string) => string;
	onstep: (by: -1 | 1) => void;
} = $props();

let idError = $state("");
let scroller: HTMLDivElement | undefined = $state();

// Another card starts at the top.
$effect(() => {
	void card?.id;
	idError = "";
	if (scroller) scroller.scrollTop = 0;
});
</script>

<div class="record" data-testid="record-view">
  <div class="bar">
    <button class="ic" disabled={position <= 0} onclick={() => onstep(-1)} title="Previous card (K)" aria-label="Previous card"><Icon name="up" /></button>
    <button class="ic" disabled={position < 0 || position >= total - 1} onclick={() => onstep(1)} title="Next card (J)" aria-label="Next card"><Icon name="down" /></button>
    <span class="pos" data-testid="record-position">{position >= 0 ? position + 1 : '–'} / {total}</span>
    {#if card}
      <label class="id">
        <span>id</span>
        <input
          value={card.id}
          disabled={!editable}
          spellcheck="false"
          aria-label="Card id"
          onchange={(e) => (idError = onrename(e.currentTarget.value.trim()))}
          onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      </label>
      {#if idError}<span class="err">{idError}</span>{/if}
    {/if}
    <span class="keys">J/K next and previous · A approve · N needs changes · C comment</span>
  </div>
  <div class="scroll" bind:this={scroller}>
    {#if card}
      <CardForm {params} {card} {editable} {imageFiles} {upload} {onchange} columns />
    {:else}
      <p class="none">No card.</p>
    {/if}
  </div>
</div>

<style>
  .record {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px;
    border-bottom: 1px solid var(--line);
    min-width: 0;
  }
  .ic {
    padding: 2px 6px;
    line-height: 1;
  }
  .pos {
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    font-size: 12px;
    min-width: 54px;
  }
  .id {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    color: var(--muted);
  }
  .id input {
    width: 130px;
    font-family: var(--mono);
    font-size: 12px;
    padding: 2px 6px;
  }
  .err {
    color: var(--err);
    font-size: 12px;
  }
  .keys {
    margin-left: auto;
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .none {
    color: var(--muted);
    padding: 12px;
  }
</style>
