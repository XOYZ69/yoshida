// Card review (qa.json): the status of each card of the current set. An
// approval is stale once the card or the design inputs hash differently.
// Reviews follow renamed and moved cards (`reconcileQa`); the file is
// brought up to date with the next review that is recorded.
import type { CardInfo, SetInfo } from "../engine";
import { textOf } from "../project";
import {
	cardHash,
	contentHash,
	designFingerprint,
	openComments,
	parseQa,
	QA_FILE,
	type QaComment,
	type QaDoc,
	type QaMark,
	reconcileQa,
	statusOf,
	withComment,
	withCommentEdit,
	withMark,
	withoutComment,
} from "../qa";
import { Reviewer } from "./reviewer.svelte";

type Host = {
	readonly files: Map<string, Uint8Array>;
	readonly sets: SetInfo[];
	readonly currentSet: SetInfo | undefined;
	readonly currentCard: CardInfo | undefined;
	readonly setName: string;
	readonly cardIndex: number;
	/** Writes qa.json as one undo step. */
	write: (next: QaDoc) => void;
	say: (status: string) => void;
};

export class Review {
	readonly reviewer = new Reviewer();
	/** The comment shown highlighted, and the one waiting for a click on the card to be pinned. */
	active = $state<string | null>(null);
	pinTarget = $state<string | null>(null);
	composer = $state<HTMLInputElement>();
	overviewOpen = $state(false);
	keysOpen = $state(false);
	#host: Host;

	constructor(host: Host) {
		this.#host = host;
		// The comments belong to a card: another card starts clean.
		$effect(() => {
			void host.currentCard?.id;
			void host.setName;
			this.active = null;
			this.pinTarget = null;
		});
	}

	sets = $derived.by(() =>
		this.#host.sets.map((s) => {
			const inputs = designFingerprint(this.#host.files, s.design);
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
	doc = $derived.by(() =>
		reconcileQa(
			parseQa(
				this.#host.files.has(QA_FILE)
					? textOf(this.#host.files.get(QA_FILE)!)
					: undefined,
			),
			this.sets,
		),
	);
	key = $derived.by(
		() =>
			this.#host.currentSet?.cards_file ?? this.#host.currentSet?.name ?? "",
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
		(this.#host.currentSet?.cards ?? []).map((c, i) =>
			statusOf(this.doc.cards[this.key]?.[c.id], this.hashes[i]),
		),
	);
	entry = $derived.by(() =>
		this.#host.currentCard
			? this.doc.cards[this.key]?.[this.#host.currentCard.id]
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
		this.#host.sets.flatMap((s, si) =>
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

	mark = (mark: QaMark | null) => {
		const c = this.#host.currentCard;
		if (!c) return;
		if (mark === "approved" && openComments(this.entry).length) {
			this.#host.say("Resolve the open comments before approving.");
			return;
		}
		this.#host.write(
			withMark(
				this.doc,
				this.key,
				c.id,
				mark,
				this.hashes[this.#host.cardIndex],
				this.reviewer.stamp(),
				this.content[this.#host.cardIndex],
			),
		);
	};

	add = (text: string) => {
		const c = this.#host.currentCard;
		if (!c) return;
		const r = withComment(
			this.doc,
			this.key,
			c.id,
			this.hashes[this.#host.cardIndex],
			{
				text,
				content: this.content[this.#host.cardIndex],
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
		if (this.#host.currentCard)
			this.#host.write(
				withCommentEdit(
					this.doc,
					this.key,
					this.#host.currentCard.id,
					id,
					patch,
				),
			);
	};

	remove = (id: string) => {
		if (this.#host.currentCard)
			this.#host.write(
				withoutComment(this.doc, this.key, this.#host.currentCard.id, id),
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
