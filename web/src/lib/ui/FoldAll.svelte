<script lang="ts">
// Collapse all / expand all, for every list of sections or tree that folds.
// Give it a `Folds` and the ids in view, or the two actions.
import type { Folds } from "./folds.svelte";
import Icon from "./Icon.svelte";

let {
	folds,
	ids = [],
	shut = folds ? ids.filter((i) => folds.shut(i)).length : 0,
	total = ids.length,
	oncollapse = () => folds?.collapse(ids),
	onexpand = () => folds?.expand(ids),
	what = "sections",
}: {
	folds?: Folds;
	/** Every id that can be folded. */
	ids?: readonly string[];
	/** How many of `total` are folded, for the disabled states. */
	shut?: number;
	total?: number;
	oncollapse?: () => void;
	onexpand?: () => void;
	/** What folds, for the tooltip. */
	what?: string;
} = $props();
</script>

<!-- aria-disabled, not disabled: the button pressed keeps the focus. -->
<span class="fold-all" role="group" aria-label="Fold {what}">
  <button type="button" aria-disabled={shut >= total} onclick={() => shut < total && oncollapse()} title="Collapse all {what}" aria-label="Collapse all {what}" data-testid="collapse-all"><Icon name="collapse-all" /></button>
  <button type="button" aria-disabled={!shut} onclick={() => shut && onexpand()} title="Expand all {what}" aria-label="Expand all {what}" data-testid="expand-all"><Icon name="expand-all" /></button>
</span>

<style>
  .fold-all {
    display: inline-flex;
    flex: none;
  }
  /* The parents size their own buttons: these stay small everywhere. */
  .fold-all > button {
    all: unset;
    box-sizing: border-box;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    min-width: 0;
    padding: 0;
    border-radius: 4px;
    color: var(--muted);
    cursor: pointer;
  }
  .fold-all > button:hover:not([aria-disabled='true']) {
    background: var(--hover);
    color: var(--fg);
  }
  .fold-all > button[aria-disabled='true'] {
    opacity: 0.35;
    cursor: default;
  }
</style>
