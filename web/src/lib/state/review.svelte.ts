// Card review (qa.json): the status of each card of the current set. An
// approval is stale once the card or the design inputs hash differently.
// Reviews follow renamed and moved cards (`reconcileQa`); the file is
// brought up to date with the next review that is recorded.
import { setLabel } from "../settings/state.svelte";
import { MANIFEST, textOf } from "../project";
import { readManifest } from "../projectstage/manifest";
import {
	designFingerprint,
	langTexts,
	openComments,
	parseQa,
	parseStrings,
	QA_FILE,
	qaLangSets,
	qaSets,
	type QaComment,
	type QaDoc,
	type QaEntry,
	type QaMark,
	type QaStatus,
	reconcileQa,
	statusOf,
	withComment,
	withCommentEdit,
	withMark,
	withoutComment,
} from "../qa";
import { languagesOf, stringsPath, validCode } from "../translate/strings";
import type { Project } from "./project.svelte";
import { Reviewer } from "./reviewer.svelte";

/** A comment pinned to the card, as drawn over it (`x`, `y` in canvas pixels). */
export type Pin = {
	id: string;
	/** Its number in the list of comments. */
	n: number;
	x: number;
	y: number;
	resolved: boolean;
	active: boolean;
};

/** The pinned comments of a review; `active` is the one highlighted. */
export const pinsOf = (entry: QaEntry | undefined, active: string | null): Pin[] =>
	(entry?.comments ?? []).flatMap((c, i) =>
		c.x === undefined || c.y === undefined
			? []
			: [{ id: c.id, n: i + 1, x: c.x, y: c.y, resolved: !!c.resolved, active: active === c.id }],
	);

type Host = {
	readonly project: Project;
	/** Writes qa.json as one undo step. */
	write: (next: QaDoc) => void;
	/** A card was approved: what it was approved as, for a picture of it. */
	approved?: (a: {
		set: string;
		index: number;
		id: string;
		hash: string;
		values: Record<string, unknown>;
		design: string;
		/** The target language approved, "" for the source. */
		lang: string;
	}) => void;
};

export class Review {
	readonly reviewer = new Reviewer();
	/** The comment shown highlighted, and the one waiting for a click on the card to be pinned. */
	active = $state<string | null>(null);
	pinTarget = $state<string | null>(null);
	overviewOpen = $state(false);
	keysOpen = $state(false);
	#host: Host;
	#p: Project;

	constructor(host: Host) {
		this.#host = host;
		this.#p = host.project;
		// The comments belong to a card: another card starts clean.
		$effect(() => {
			void this.#p.currentCard?.id;
			void this.#p.setName;
			this.reset();
		});
	}

	/** Nothing is highlighted or waiting for a pin (another card or project). */
	reset() {
		this.active = null;
		this.pinTarget = null;
	}

	sets = $derived.by(() => qaSets(this.#p.files, this.#p.sets));
	/** The project's languages from yoshida.json (valid codes only); null without. */
	languages = $derived.by(() => {
		const m = this.#p.files.get(MANIFEST);
		const l = m ? languagesOf(readManifest(textOf(m)).doc) : null;
		if (!l || !validCode(l.source)) return null;
		return { source: l.source, targets: l.targets.filter((t) => validCode(t) && t !== l.source) };
	});
	/**
	 * The cards in each target language (`qaLangSets`). They are listed
	 * apart from `sets`, which the stages read by set index, and only given
	 * to the reconciliation, which then keeps them where they are (their
	 * hashes never match a card in the source language, so no review moves
	 * between languages).
	 */
	langSets = $derived.by(() =>
		qaLangSets(this.#p.files, this.#p.sets, this.languages),
	);
	doc = $derived.by(() =>
		reconcileQa(
			parseQa(
				this.#p.files.has(QA_FILE)
					? textOf(this.#p.files.get(QA_FILE)!)
					: undefined,
			),
			this.langSets.length ? [...this.sets, ...this.langSets] : this.sets,
		),
	);

	/** The review of card `index` of `set` in the target language `lang`; null when there is none to give. */
	langReview(set: string, index: number, lang: string) {
		const ls = this.langSets.find((x) => x.set === set && x.lang === lang);
		const c = ls?.cards[index];
		if (!ls || !c) return null;
		const entry = this.doc.cards[ls.key]?.[c.id];
		return { key: ls.key, id: c.id, hash: c.hash, content: c.content, entry, status: statusOf(entry, c.hash) };
	}

	/** Records a mark of a card in a target language; false when it is refused (and says why). */
	markLang = (set: string, index: number, lang: string, mark: QaMark | null): boolean => {
		const r = this.langReview(set, index, lang);
		if (!r) return false;
		if (mark === "approved" && openComments(r.entry).length) {
			this.#p.say("Resolve the open comments before approving.");
			return false;
		}
		if (mark === "approved" && this.#p.sets.find((s) => s.name === set)?.ok === false) {
			this.#p.say("The design of this set has errors: fix them before approving its cards.");
			return false;
		}
		this.#host.write(withMark(this.doc, r.key, r.id, mark, r.hash, this.reviewer.stamp(), r.content));
		const s = this.#p.sets.find((x) => x.name === set);
		const c = s?.cards[index];
		if (mark === "approved" && s && c)
			this.#host.approved?.({ set, index, id: r.id, hash: r.hash, values: c.values, design: s.design, lang });
		return true;
	};
	/** Adds a comment to a card in a target language; gives its id. */
	addLang = (set: string, index: number, lang: string, text: string): string | null => {
		const r = this.langReview(set, index, lang);
		if (!r) return null;
		const next = withComment(this.doc, r.key, r.id, r.hash, { text, content: r.content, ...this.reviewer.stamp() });
		this.#host.write(next.doc);
		return next.id;
	};

	/** The texts of a card in a target language as its strings file has them now (`langTexts`). */
	textsOf(set: string, index: number, lang: string): Record<string, unknown> {
		const s = this.#p.sets.find((x) => x.name === set);
		const c = s?.cards[index];
		if (!s || !c) return {};
		return langTexts(
			designFingerprint(this.#p.files, s.design),
			parseStrings(this.#p.files.get(stringsPath(lang))),
			s.cards_file ?? s.design,
			c.id,
		);
	}

	/** The statuses of the current set's cards in `lang`; the source's when it is no target language. */
	statusesIn(lang: string): QaStatus[] {
		const ls = lang
			? this.langSets.find((x) => x.set === this.#p.setName && x.lang === lang)
			: undefined;
		if (!ls) return this.statuses;
		return ls.cards.map((c) => statusOf(this.doc.cards[ls.key]?.[c.id], c.hash));
	}

	editLang = (set: string, index: number, lang: string, id: string, patch: Partial<Pick<QaComment, "text" | "resolved" | "x" | "y">>) => {
		const r = this.langReview(set, index, lang);
		if (r) this.#host.write(withCommentEdit(this.doc, r.key, r.id, id, patch));
	};

	removeLang = (set: string, index: number, lang: string, id: string) => {
		const r = this.langReview(set, index, lang);
		if (r) this.#host.write(withoutComment(this.doc, r.key, r.id, id));
	};

	key = $derived.by(
		() => this.#p.currentSet?.cards_file ?? this.#p.currentSet?.name ?? "",
	);
	hashes = $derived.by(
		() =>
			this.sets.find((s) => s.key === this.key)?.cards.map((c) => c.hash) ?? [],
	);
	content = $derived.by(
		() =>
			this.sets.find((s) => s.key === this.key)?.cards.map((c) => c.content) ??
			[],
	);
	statuses = $derived.by(() =>
		(this.#p.currentSet?.cards ?? []).map((c, i) =>
			statusOf(this.doc.cards[this.key]?.[c.id], this.hashes[i]),
		),
	);
	entry = $derived.by(() =>
		this.#p.currentCard
			? this.doc.cards[this.key]?.[this.#p.currentCard.id]
			: undefined,
	);
	pins = $derived.by(() => pinsOf(this.entry, this.active));
	rows = $derived.by(() =>
		this.#p.sets.flatMap((s, si) =>
			s.cards.flatMap((c, i) => {
				const e = this.doc.cards[this.sets[si]?.key]?.[c.id];
				if (!e) return [];
				return [
					{
						set: s.name,
						setLabel: setLabel(s, this.#p.sets),
						index: i,
						id: c.id,
						status: statusOf(e, this.sets[si].cards[i].hash),
						entry: e,
					},
				];
			}),
		),
	);

	/** Records a mark of the current card; false when it is refused (and says why). */
	mark = (mark: QaMark | null): boolean => {
		const c = this.#p.currentCard;
		if (!c) return false;
		if (mark === "approved" && openComments(this.entry).length) {
			this.#p.say("Resolve the open comments before approving.");
			return false;
		}
		if (mark === "approved" && this.#p.currentSet?.ok === false) {
			this.#p.say(
				"The design of this set has errors: fix them before approving its cards.",
			);
			return false;
		}
		const hash = this.hashes[this.#p.cardIndex];
		this.#host.write(
			withMark(
				this.doc,
				this.key,
				c.id,
				mark,
				hash,
				this.reviewer.stamp(),
				this.content[this.#p.cardIndex],
			),
		);
		const s = this.#p.currentSet;
		if (mark === "approved" && s && hash)
			this.#host.approved?.({
				set: s.name,
				index: this.#p.cardIndex,
				id: c.id,
				hash,
				values: c.values,
				design: s.design,
				lang: "",
			});
		return true;
	};

	add = (text: string) => {
		const c = this.#p.currentCard;
		if (!c) return;
		const r = withComment(
			this.doc,
			this.key,
			c.id,
			this.hashes[this.#p.cardIndex],
			{
				text,
				content: this.content[this.#p.cardIndex],
				...this.reviewer.stamp(),
			},
		);
		this.#host.write(r.doc);
		this.active = r.id;
	};

	edit = (
		id: string,
		patch: Partial<Pick<QaComment, "text" | "resolved" | "x" | "y">>,
	) => {
		if (this.#p.currentCard)
			this.#host.write(
				withCommentEdit(this.doc, this.key, this.#p.currentCard.id, id, patch),
			);
	};

	remove = (id: string) => {
		if (this.#p.currentCard)
			this.#host.write(
				withoutComment(this.doc, this.key, this.#p.currentCard.id, id),
			);
		if (this.active === id) this.active = null;
		if (this.pinTarget === id) this.pinTarget = null;
	};

	placePin = (x: number, y: number) => {
		if (!this.pinTarget) return;
		this.edit(this.pinTarget, { x: Math.round(x), y: Math.round(y) });
		this.active = this.pinTarget;
		this.pinTarget = null;
	};
}
