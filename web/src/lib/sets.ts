// How a set is called in the editor's lists, and the grouped lists' order.
// The name is the identifier (folders, qa.json, backs); what is shown is the
// user's choice.
import type { SetInfo } from "./engine";
import type { SetLabel } from "./settings/prefs";

type Named = Pick<SetInfo, "name" | "design"> & { title?: string | null };

/** A design's file name without its folder and `.design.json`. */
export const designStem = (path: string) =>
	path.slice(path.lastIndexOf("/") + 1).replace(/(\.design)?\.json$/i, "");

/**
 * What a list calls a set: its title (else its name), its name, or its
 * design's file name. By file name, sets that share a design are told
 * apart by their names.
 */
export function labelOfSet(
	set: Named,
	all: readonly Named[],
	mode: SetLabel,
): string {
	if (mode === "name") return set.name;
	if (mode === "title") return set.title?.trim() || set.name;
	const stem = designStem(set.design);
	const shared = all.some(
		(s) => s !== set && s.name !== set.name && designStem(s.design) === stem,
	);
	return shared ? `${stem} · ${set.name}` : stem;
}

/** The tooltip of a set in a list: everything that names it. */
export function setTooltip(
	set: Named & { design_name?: string; cards_file?: string | null },
): string {
	const title = set.title?.trim();
	return [
		title ? `${title} (${set.name})` : set.name,
		`Design: ${set.design_name ? `${set.design_name}, ` : ""}${set.design}`,
		set.cards_file === undefined
			? ""
			: `Cards: ${set.cards_file ?? "no card file (the design's defaults)"}`,
	]
		.filter(Boolean)
		.join("\n");
}

/** Sets under their group headings, in order of first appearance. */
export function byGroup<T extends { group: string }>(
	sets: readonly T[],
): { group: string; sets: T[] }[] {
	const out: { group: string; sets: T[] }[] = [];
	for (const s of sets) {
		const g = out.find((x) => x.group === s.group);
		if (g) g.sets.push(s);
		else out.push({ group: s.group, sets: [s] });
	}
	return out;
}
