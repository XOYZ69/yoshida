// Card review (qa.json): the status of each card of the current set. An
// approval is stale once the card or the design inputs hash differently.
// Reviews follow renamed and moved cards (`reconcileQa`); the file is
// brought up to date with the next review that is recorded.
import { MANIFEST, textOf } from "../project";
import { readManifest } from "../projectstage/manifest";
import {
	cardHash,
	contentHash,
	designFingerprint,
	openComments,
	hashText,
	parseQa,
	QA_FILE,
	qaKey,
	type QaComment,
	type QaDoc,
	type QaMark,
	reconcileQa,
	stableJson,
	statusOf,
	withComment,
	withCommentEdit,
	withMark,
	withoutComment,
} from "../qa";
import { languagesOf, stringsPath, validCode } from "../translate/strings";
import type { Project } from "./project.svelte";
import { Reviewer } from "./reviewer.svelte";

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

	sets = $derived.by(() =>
		this.#p.sets.map((s) => {
			const inputs = designFingerprint(this.#p.files, s.design);
			return {
				key: s.cards_file ?? s.name,
				cards: s.cards.map((c) => ({
					id: c.id,
					hash: cardHash(c, inputs),
					content: contentHash(c, inputs),
				})),
			};
		}),
	);
	/** The project's languages from yoshida.json (valid codes only); null without. */
	languages = $derived.by(() => {
		const m = this.#p.files.get(MANIFEST);
		const l = m ? languagesOf(readManifest(textOf(m)).doc) : null;
		if (!l || !validCode(l.source)) return null;
		return { source: l.source, targets: l.targets.filter((t) => validCode(t) && t !== l.source) };
	});
	/**
	 * The reviews of the cards in each target language: key `<set key>#<lang>`
	 * (`qaKey`), and a hash that adds the language and the card's strings and
	 * the design strings of that language, so that a changed translation
	 * makes its approval stale. They are listed apart from `sets`, which the
	 * stages read by set index, and only given to the reconciliation, which
	 * then keeps them where they are (their hashes never match a card in
	 * the source language, so no review moves between languages).
	 */
	langSets = $derived.by(() => {
		const l = this.languages;
		if (!l) return [];
		const out: { key: string; lang: string; set: string; cards: { id: string; hash: string; content: string }[] }[] = [];
		for (const code of l.targets) {
			const bytes = this.#p.files.get(stringsPath(code));
			let strings: { cards?: Record<string, Record<string, unknown>>; designs?: unknown } = {};
			try {
				const v = bytes ? JSON.parse(textOf(bytes)) : {};
				if (v && typeof v === "object" && !Array.isArray(v)) strings = v;
			} catch {
				// An unreadable file translates nothing: the core draws the source.
			}
			const designs = stableJson(strings.designs ?? null);
			for (const s of this.#p.sets) {
				const inputs = designFingerprint(this.#p.files, s.design);
				const file = s.cards_file ?? s.design;
				const own = strings.cards && typeof strings.cards === "object" ? strings.cards[file] : undefined;
				out.push({
					key: qaKey(s.cards_file ?? s.name, code, l.source),
					lang: code,
					set: s.name,
					cards: s.cards.map((c) => {
						const mine = own && typeof own === "object" ? (own as Record<string, unknown>)[c.id] : undefined;
						const print = hashText(`${inputs.print}\0strings:${stableJson(mine ?? null)}\0${designs}`);
						const lang = { print, usesId: inputs.usesId };
						return {
							id: c.id,
							hash: cardHash(c, lang, code),
							content: cardHash({ id: "", values: c.values }, { print, usesId: false }, code),
						};
					}),
				});
			}
		}
		return out;
	});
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
		return true;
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
	pins = $derived.by(() =>
		(this.entry?.comments ?? []).flatMap((c, i) =>
			c.x === undefined || c.y === undefined
				? []
				: [
						{
							id: c.id,
							n: i + 1,
							x: c.x,
							y: c.y,
							resolved: !!c.resolved,
							active: this.active === c.id,
						},
					],
		),
	);
	rows = $derived.by(() =>
		this.#p.sets.flatMap((s, si) =>
			s.cards.flatMap((c, i) => {
				const e = this.doc.cards[this.sets[si]?.key]?.[c.id];
				if (!e) return [];
				return [
					{
						set: s.name,
						setLabel: s.design_name,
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
