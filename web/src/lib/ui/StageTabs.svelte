<script lang="ts">
// The five stages of the work, as tabs in the top bar. Keys 1 to 5 pick
// them too (handled by the editor, outside text fields).

import { STAGES, type Stage } from "../place";

let { stage, onstage }: { stage: Stage; onstage: (stage: Stage) => void } =
	$props();

const NAMES: Record<Stage, string> = {
	project: "Project",
	design: "Design",
	data: "Data",
	translate: "Translate",
	review: "Review",
};

const HINTS: Record<Stage, string> = {
	project: "Designs and sets with what is left to do, stats and settings",
	design: "Build the card layout: layers, params, card data, files",
	data: "All cards of a set in a grid",
	translate: "Text of the cards per language",
	review: "Approve cards and export",
};
</script>

<div class="stages" role="tablist" aria-label="Stage" data-testid="stage-tabs">
  {#each STAGES as s, i}
    <button
      role="tab"
      aria-selected={stage === s}
      class:active={stage === s}
      data-stage={s}
      title="{HINTS[s]} ({i + 1})"
      onclick={() => onstage(s)}><span class="key" aria-hidden="true">{i + 1}</span>{NAMES[s]}</button>
  {/each}
</div>

<style>
  .stages {
    display: flex;
    align-items: stretch;
    flex: none;
    height: var(--ctl-h);
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 7px;
    border: 0;
    border-radius: 0;
    background: none;
    color: var(--muted);
    font-size: 13px;
    white-space: nowrap;
    box-shadow: inset 0 -2px 0 transparent;
  }
  button:hover {
    color: var(--fg);
    background: var(--hover);
  }
  button.active {
    color: var(--fg);
    box-shadow: inset 0 -2px 0 var(--accent);
  }
  .key {
    font-size: 10px;
    font-weight: 400;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
</style>
