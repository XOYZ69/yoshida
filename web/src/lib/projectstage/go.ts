// Where an entry of the Project stage leads: the place that fixes it. The
// editor carries it out (stage, set, card, and what to show there).
import type { QaFilter } from "../data/state.svelte";
import type { Diagnostic } from "../engine";
import type { Stage } from "../place";

export type Go = {
	stage: Stage;
	set?: string;
	/** A card of the set by its index in the check's cards. */
	card?: number;
	/** Data: the grid's filter (`art:` finds cards that leave art empty) and review filter. */
	filter?: string;
	qa?: QaFilter;
	/** Design: a problem to show (its layer, param, card data or JSON line). */
	diagnostic?: Diagnostic;
	/** Design: a layer to select. */
	layer?: string;
	/** A file to show: JSON and text in the JSON view, others in the Files tab. */
	file?: string;
};

/** A Data filter word for `key` holding `text` exactly as typed ("" finds empty cells). */
export function filterWord(key: string, text: string): string {
	if (text === "") return `${key}:`;
	return /[\s"]/.test(text)
		? `${key}:"${text.replace(/"/g, "")}"`
		: `${key}:${text}`;
}
