<script lang="ts">
// A stage that is not built yet: what it will hold, where to do that job
// today, and the way back to Design.

import type { Stage } from "../place";

type Action = { label: string; run: () => void };

let { stage, actions }: { stage: Exclude<Stage, "design">; actions: Action[] } =
	$props();

const TEXT: Record<
	Exclude<Stage, "design">,
	{ title: string; later: string; today: string[] }
> = {
	project: {
		title: "Project",
		later:
			"An overview of every design and set with what is still to do, the project's size and render cost, and its settings.",
		today: [
			"The project menu (the project name, top left) opens, saves, renames and exports projects.",
			"The Design picker in Design lists every design and set; Check all cards in Problems checks a whole set.",
		],
	},
	data: {
		title: "Data",
		later:
			"All cards of a set in one grid, a full-width editor for list params, and card import.",
		today: [
			"In Design, the Card data tab on the left edits the card shown, with search and Browse for the whole set.",
			"Advanced (JSON) shows the cards file itself.",
		],
	},
	translate: {
		title: "Translate",
		later:
			"The text of the cards per language, with a check that each translation still fits.",
		today: [
			"yoshida cannot translate cards yet: there is no translation format. A set per language, each with its own cards file, works until there is.",
		],
	},
	review: {
		title: "Review",
		later:
			"Review progress per set, thumbnails of every card, a before/after diff, and export.",
		today: [
			"In Design, approve a card or mark it as needing changes under the card data (keys A, N, U for the next card to review).",
			"The QA overview (key O) lists every card's status; Export is in the top bar.",
		],
	},
};

const t = $derived(TEXT[stage]);
</script>

<section class="soon" data-testid="stage-{stage}" aria-labelledby="stage-{stage}-title">
  <div class="box">
    <h2 id="stage-{stage}-title">{t.title} <span class="tag">not built yet</span></h2>
    <p>{t.later}</p>
    <h3>Today</h3>
    <ul>
      {#each t.today as line}<li>{line}</li>{/each}
    </ul>
    <div class="actions">
      {#each actions as a, i}
        <button class:primary={i === 0} onclick={a.run}>{a.label}</button>
      {/each}
    </div>
  </div>
</section>

<style>
  .soon {
    grid-row: 2 / -1;
    grid-column: 1 / -1;
    z-index: 5;
    min-height: 0;
    overflow: auto;
    background: var(--bg);
    padding: 24px;
  }
  .box {
    max-width: 560px;
    margin: 6vh auto 0;
    font-size: 13px;
    line-height: 1.5;
  }
  h2 {
    margin: 0 0 6px;
    font-size: 16px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  h3 {
    margin: 14px 0 4px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  p {
    margin: 0;
  }
  ul {
    margin: 0;
    padding-left: 18px;
  }
  .tag {
    font-size: 10px;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 0 5px;
    border-radius: 4px;
    background: var(--hover);
    color: var(--muted);
  }
  .primary {
    background: var(--accent-strong);
    border-color: var(--accent-strong);
    color: var(--on-accent);
    font-weight: 600;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 16px;
  }
</style>
