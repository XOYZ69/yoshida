// What is still to do in a project, per design and set: problems from the
// check (and from a card check of a set, when one ran), review states,
// asset files that are missing, and empty values that matter. Pure: the
// Project stage feeds it the check, the files and the review statuses.
import type { CardInfo, Diagnostic, Param, SetInfo } from "../engine";
import type { QaStatus } from "../qa";

export type Counts = { errors: number; warnings: number; hints: number };
export type QaCounts = Record<QaStatus, number>;

/** A file a card or a design names that is not in the project. */
export type MissingAsset = {
	path: string;
	/** The param (card values) or the design field that names it. */
	where: string;
	/** Cards that name it (0 for a design's own file). */
	cards: number;
	/** Index of the first card that names it, -1 for a design's file. */
	first: number;
};

/** A param left empty on cards where it probably should not be. */
export type EmptyValue = {
	param: string;
	label: string;
	type: string;
	/** Cards that leave it empty, and how many cards the set has. */
	cards: number;
	of: number;
	/** Index of the first card that leaves it empty. */
	first: number;
	required: boolean;
};

export type CardCheck = {
	diagnostics: Diagnostic[];
	/** The files changed since it ran. */
	outdated: boolean;
	ms: number;
};

export type SetTodo = {
	set: string;
	design: string;
	designName: string;
	cardsFile: string | null;
	cards: number;
	ok: boolean;
	qa: QaCounts;
	/** Problems of the set: its card file, its cards (also from a card check). */
	problems: Diagnostic[];
	counts: Counts;
	missing: MissingAsset[];
	empty: EmptyValue[];
	check: CardCheck | null;
};

export type DesignTodo = {
	design: string;
	name: string;
	sets: SetTodo[];
	/** Problems of the design file itself. */
	problems: Diagnostic[];
	/** Files the design names that are missing (fonts, icons, images, imports). */
	missing: MissingAsset[];
	/** The design's own counts plus those of its sets. */
	counts: Counts;
	qa: QaCounts;
	cards: number;
	missingCount: number;
	emptyCount: number;
};

export type ProjectTodo = {
	designs: DesignTodo[];
	/** Problems of files that belong to no set or design (manifest, components, shared files). */
	project: Diagnostic[];
	projectCounts: Counts;
	counts: Counts;
	qa: QaCounts;
	cards: number;
	sets: number;
	missingCount: number;
	emptyCount: number;
};

export type TodoInput = {
	sets: SetInfo[];
	/** The project check's diagnostics. */
	diagnostics: Diagnostic[];
	/** Card checks that ran, by set name. */
	checks: Map<string, CardCheck>;
	/** Review status of each card of a set, in the set's card order. */
	statuses: (set: SetInfo) => QaStatus[];
	has: (path: string) => boolean;
	/** All project paths, for icon patterns. */
	paths: () => string[];
	/** The text of a project file (designs are read for their asset files). */
	read: (path: string) => string | undefined;
	/** Set names of yoshida.json by position, to place its problems. */
	manifestSets?: string[];
};

export const zeroCounts = (): Counts => ({ errors: 0, warnings: 0, hints: 0 });
export const zeroQa = (): QaCounts => ({
	unreviewed: 0,
	approved: 0,
	"needs-changes": 0,
	stale: 0,
});

export function countOf(diags: Diagnostic[]): Counts {
	const c = zeroCounts();
	for (const d of diags)
		if (d.severity === "error") c.errors++;
		else if (d.severity === "warning") c.warnings++;
		else c.hints++;
	return c;
}

function addCounts(a: Counts, b: Counts) {
	a.errors += b.errors;
	a.warnings += b.warnings;
	a.hints += b.hints;
}

function addQa(a: QaCounts, b: QaCounts) {
	for (const k of Object.keys(a) as QaStatus[]) a[k] += b[k];
}

export function qaCounts(statuses: QaStatus[]): QaCounts {
	const c = zeroQa();
	for (const s of statuses) c[s]++;
	return c;
}

const diagKey = (d: Diagnostic) =>
	`${d.code}|${d.file}|${d.path}|${d.line}|${d.col}|${d.card ?? ""}|${d.message}`;

/** Diagnostics without repeats (a card check repeats the project check's). */
export function uniqueDiagnostics(list: Diagnostic[]): Diagnostic[] {
	const seen = new Set<string>();
	return list.filter((d) => {
		const k = diagKey(d);
		if (seen.has(k)) return false;
		seen.add(k);
		return true;
	});
}

export const isUrl = (s: string) => /^(https?:|data:|blob:)/i.test(s);

/** The value a card shows for a param: its own, else the default. */
export function shownValue(card: CardInfo, p: Param): unknown {
	const v = card.values[p.name];
	return v === undefined || v === null ? p.default : v;
}

const emptyValue = (v: unknown) =>
	v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/**
 * Text and image params that some cards leave empty although they matter:
 * required ones, and ones most cards fill (at least twice as many cards
 * fill it as leave it empty), which looks like a value forgotten.
 */
export function emptyValues(
	set: Pick<SetInfo, "params" | "cards">,
): EmptyValue[] {
	const out: EmptyValue[] = [];
	const n = set.cards.length;
	if (!n) return out;
	for (const p of set.params) {
		if (p.type !== "text" && p.type !== "image") continue;
		let empty = 0;
		let first = -1;
		for (let i = 0; i < n; i++)
			if (emptyValue(shownValue(set.cards[i], p))) {
				empty++;
				if (first < 0) first = i;
			}
		if (!empty) continue;
		if (p.required || n - empty >= 2 * empty)
			out.push({
				param: p.name,
				label: p.label ?? p.name,
				type: p.type,
				cards: empty,
				of: n,
				first,
				required: p.required,
			});
	}
	return out;
}

/** Image files the cards of a set name that are not in the project. */
export function missingCardAssets(
	set: Pick<SetInfo, "params" | "cards">,
	has: (path: string) => boolean,
): MissingAsset[] {
	const by = new Map<string, MissingAsset>();
	const images = set.params.filter((p) => p.type === "image");
	if (!images.length) return [];
	set.cards.forEach((card, i) => {
		for (const p of images) {
			const v = shownValue(card, p);
			if (typeof v !== "string" || !v.trim() || isUrl(v) || v.includes("{"))
				continue;
			if (has(v)) continue;
			const key = `${p.name}\n${v}`;
			const m = by.get(key);
			if (m) m.cards++;
			else by.set(key, { path: v, where: p.name, cards: 1, first: i });
		}
	});
	return [...by.values()];
}

const globRe = (glob: string) =>
	new RegExp(
		`^${glob
			.split("*")
			.map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
			.join("[^/]*")}$`,
	);

/** Files a design names in fonts, icons, import, include and literal image sources. */
export function designAssets(doc: unknown): { path: string; where: string }[] {
	const out: { path: string; where: string }[] = [];
	if (!doc || typeof doc !== "object" || Array.isArray(doc)) return out;
	const d = doc as Record<string, unknown>;
	if (d.fonts && typeof d.fonts === "object")
		for (const [name, f] of Object.entries(
			d.fonts as Record<string, unknown>,
		)) {
			const path =
				typeof f === "string"
					? f
					: f && typeof f === "object"
						? (f as { path?: unknown }).path
						: undefined;
			if (typeof path === "string") out.push({ path, where: `font ${name}` });
		}
	if (typeof d.icons === "string") out.push({ path: d.icons, where: "icons" });
	else if (d.icons && typeof d.icons === "object")
		for (const [name, p] of Object.entries(d.icons as Record<string, unknown>))
			if (typeof p === "string") out.push({ path: p, where: `icon ${name}` });
	if (Array.isArray(d.import))
		for (const p of d.import)
			if (typeof p === "string") out.push({ path: p, where: "import" });
	const walk = (layers: unknown) => {
		if (!Array.isArray(layers)) return;
		for (const l of layers) {
			if (!l || typeof l !== "object") continue;
			const o = l as Record<string, unknown>;
			const id = typeof o.id === "string" ? o.id : "layer";
			for (const k of ["src", "logo_src"])
				if (typeof o[k] === "string")
					out.push({ path: o[k] as string, where: `${id}.${k}` });
			if (typeof o.include === "string")
				out.push({ path: o.include, where: `${id}.include` });
			walk(o.layers);
		}
	};
	walk(d.layers);
	return out;
}

/** The files of `designAssets` that are missing (paths with placeholders and URLs are skipped). */
export function missingDesignAssets(
	doc: unknown,
	has: (path: string) => boolean,
	paths: () => string[],
): MissingAsset[] {
	const out: MissingAsset[] = [];
	let all: string[] | null = null;
	for (const a of designAssets(doc)) {
		const p = a.path.trim();
		if (!p || isUrl(p) || p.includes("{")) continue;
		if (p.includes("*")) {
			all ??= paths();
			const re = globRe(p);
			if (all.some((x) => re.test(x))) continue;
		} else if (has(p)) continue;
		out.push({ path: p, where: a.where, cards: 0, first: -1 });
	}
	return out;
}

/** Where a project check's diagnostic belongs. */
export type Owner =
	| { kind: "set"; set: string }
	| { kind: "design"; design: string }
	| { kind: "project" };

/**
 * The owner of a diagnostic of the project check: the set whose card file
 * it is in (or whose card it names, when the design has one set), the design
 * whose file it is in, a set of yoshida.json by its position, else the
 * project.
 */
export function ownerOf(
	d: Diagnostic,
	sets: SetInfo[],
	manifestSets: string[] = [],
): Owner {
	const byCards = sets.find((s) => s.cards_file && s.cards_file === d.file);
	if (byCards) return { kind: "set", set: byCards.name };
	const ofDesign = sets.filter((s) => s.design === d.file);
	if (ofDesign.length) {
		if (d.card && ofDesign.length === 1)
			return { kind: "set", set: ofDesign[0].name };
		return { kind: "design", design: d.file };
	}
	if (d.file === "yoshida.json") {
		const m = /^\/sets\/(\d+)/.exec(d.path);
		const name = m ? manifestSets[+m[1]] : undefined;
		if (name && sets.some((s) => s.name === name))
			return { kind: "set", set: name };
	}
	return { kind: "project" };
}

/**
 * The diagnostics of a card check that are the set's own: of its card file,
 * of its cards (in its design or a file it uses, such as a component), and
 * of its entry in yoshida.json. A card check also reports the whole
 * project's problems, which belong to the other sets and files (and would
 * be counted again for every set checked).
 */
export function ownDiagnostics(
	list: Diagnostic[],
	set: Pick<SetInfo, "name" | "design" | "cards_file" | "cards">,
	sets: Pick<SetInfo, "name" | "design" | "cards_file">[] = [],
	manifestSets: string[] = [],
): Diagnostic[] {
	// Files of the other sets: a card of the same id there is not this one.
	const others = new Set<string>();
	for (const t of sets) {
		if (t.name === set.name) continue;
		if (t.design !== set.design) others.add(t.design);
		if (t.cards_file && t.cards_file !== set.cards_file)
			others.add(t.cards_file);
	}
	others.add("yoshida.json");
	let ids: Set<string> | null = null;
	return list.filter((d) => {
		if (set.cards_file && d.file === set.cards_file) return true;
		if (d.file === "yoshida.json") {
			const m = /^\/sets\/(\d+)/.exec(d.path);
			return !!m && manifestSets[+m[1]] === set.name;
		}
		if (!d.card || others.has(d.file)) return false;
		ids ??= new Set(set.cards.map((c) => c.id));
		return ids.has(d.card);
	});
}

const parseJson = (text: string | undefined) => {
	if (text === undefined) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

/** Everything still to do, by design (in order of first set) and set. */
export function projectTodo(input: TodoInput): ProjectTodo {
	const { sets, checks } = input;
	const project: Diagnostic[] = [];
	const ofSet = new Map<string, Diagnostic[]>();
	const ofDesign = new Map<string, Diagnostic[]>();
	for (const d of input.diagnostics) {
		const o = ownerOf(d, sets, input.manifestSets);
		if (o.kind === "set") {
			const l = ofSet.get(o.set);
			if (l) l.push(d);
			else ofSet.set(o.set, [d]);
		} else if (o.kind === "design") {
			const l = ofDesign.get(o.design);
			if (l) l.push(d);
			else ofDesign.set(o.design, [d]);
		} else project.push(d);
	}

	const designs = new Map<string, DesignTodo>();
	// Missing files by path, so a file several sets name counts once.
	const missingOf = new Map<string, Set<string>>();
	for (const s of sets) {
		let dt = designs.get(s.design);
		if (!dt) {
			const own = ofDesign.get(s.design) ?? [];
			const missing = missingDesignAssets(
				parseJson(input.read(s.design)),
				input.has,
				input.paths,
			);
			dt = {
				design: s.design,
				name: s.design_name,
				sets: [],
				problems: own,
				missing,
				counts: countOf(own),
				qa: zeroQa(),
				cards: 0,
				missingCount: missing.length,
				emptyCount: 0,
			};
			designs.set(s.design, dt);
			missingOf.set(s.design, new Set(missing.map((m) => m.path)));
		}
		const check = checks.get(s.name) ?? null;
		let problems = ofSet.get(s.name) ?? [];
		if (check) {
			// The design's own problems stay with the design.
			const mine = new Set(dt.problems.map(diagKey));
			problems = uniqueDiagnostics([
				...problems,
				...ownDiagnostics(
					check.diagnostics,
					s,
					sets,
					input.manifestSets,
				).filter((d) => !mine.has(diagKey(d))),
			]);
		}
		const st: SetTodo = {
			set: s.name,
			design: s.design,
			designName: s.design_name,
			cardsFile: s.cards_file,
			cards: s.cards.length,
			ok: s.ok,
			qa: qaCounts(input.statuses(s)),
			problems,
			counts: countOf(problems),
			missing: missingCardAssets(s, input.has),
			empty: emptyValues(s),
			check,
		};
		dt.sets.push(st);
		addCounts(dt.counts, st.counts);
		addQa(dt.qa, st.qa);
		dt.cards += st.cards;
		const seen = missingOf.get(s.design)!;
		for (const m of st.missing) seen.add(m.path);
		dt.missingCount = seen.size;
		dt.emptyCount += st.empty.reduce((a, e) => a + e.cards, 0);
	}

	const projectCounts = countOf(project);
	const out: ProjectTodo = {
		designs: [...designs.values()],
		project,
		projectCounts,
		counts: { ...projectCounts },
		qa: zeroQa(),
		cards: 0,
		sets: sets.length,
		missingCount: 0,
		emptyCount: 0,
	};
	const allMissing = new Set<string>();
	for (const d of out.designs) {
		addCounts(out.counts, d.counts);
		addQa(out.qa, d.qa);
		out.cards += d.cards;
		for (const p of missingOf.get(d.design) ?? []) allMissing.add(p);
		out.missingCount = allMissing.size;
		out.emptyCount += d.emptyCount;
	}
	return out;
}

/** Whether nothing is left to do: no errors, nothing missing or empty, every card approved. */
export function setDone(s: SetTodo): boolean {
	return (
		!s.counts.errors &&
		!s.missing.length &&
		!s.empty.length &&
		s.qa.approved === s.cards
	);
}

/** A short line of what is left in a set, for titles and screen readers. */
export function todoLine(s: {
	counts: Counts;
	qa: QaCounts;
	missingCount?: number;
	emptyCount?: number;
}): string {
	const parts: string[] = [];
	const n = (k: number, one: string, many = `${one}s`) =>
		k ? parts.push(`${k} ${k === 1 ? one : many}`) : 0;
	n(s.counts.errors, "error");
	n(s.counts.warnings, "warning");
	n(s.missingCount ?? 0, "missing file");
	n(s.emptyCount ?? 0, "empty value");
	n(s.qa["needs-changes"], "card needs changes", "cards need changes");
	n(s.qa.stale, "stale approval");
	n(s.qa.unreviewed, "card to review", "cards to review");
	return parts.length ? parts.join(", ") : "Nothing left to do";
}

/** Whether a set or design matches a filter text (name, design name or paths). */
export function matches(
	q: string,
	...fields: (string | null | undefined)[]
): boolean {
	const t = q.trim().toLowerCase();
	if (!t) return true;
	return fields.some((f) => f?.toLowerCase().includes(t));
}
