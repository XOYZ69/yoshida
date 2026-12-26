<script lang="ts">
// "Card 3 of 120" with previous/next buttons and a searchable list.
import type { CardInfo, Param } from "../engine";
import type { QaStatus } from "../qa";
import QaBadge from "./QaBadge.svelte";
import CardList from "./CardList.svelte";
import Picker from "./Picker.svelte";

let {
	cards,
	index,
	onpick,
	disabled = false,
	params = [],
	onbrowse = undefined,
	qa = undefined,
	qaLang = "",
}: {
	cards: CardInfo[];
	index: number;
	onpick: (i: number) => void;
	disabled?: boolean;
	params?: Param[];
	onbrowse?: () => void;
	qa?: QaStatus[];
	/** The target language `qa` is of, named beside the badge. */
	qaLang?: string;
} = $props();

const shown = $derived(cards[index]);
</script>

<Picker
  caption="Card"
  label="Card shown in the preview"
  title="Choose the card to preview"
  noun="card"
  {index}
  count={cards.length}
  onstep={onpick}
  {disabled}
  height={cards.length * 34}
  links={onbrowse ? [{ label: 'Browse all cards…', icon: 'expand', action: onbrowse }] : []}>
  {#snippet current()}
    <span class="of">{cards.length ? `${index + 1} / ${cards.length}` : 'no cards'}</span>
    <span class="id">{shown?.id ?? '—'}</span>
    {#if qa && shown}<QaBadge status={qa[index] ?? 'unreviewed'} />{#if qaLang}<span class="of" title="Review status in {qaLang}, the language chosen in Review" data-testid="card-picker-lang">{qaLang}</span>{/if}{/if}
  {/snippet}
  {#snippet list(close)}
    <CardList {cards} {params} {qa} {index} height={0} autofocus onclose={close} onpick={(i) => {
      close();
      if (i !== index) onpick(i);
    }} />
  {/snippet}
</Picker>
