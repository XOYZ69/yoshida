// Card review (QA): a status per card, kept in `qa.json` at the project root
// so it is committed with the project and travels with a linked folder.
// Pure functions only; the editor reads and writes the file through the
// project's normal file path (docs: site/content/docs/qa-review.md).
// `yoshida check` works out the same statuses in src/core/qa.zig: change the
// hashes, `parseQa`, `reconcileQa` or `statusOf` in both, and the shared
// cases with `node --experimental-strip-types tests/qa-core.mjs --write`.
//
// An approval stores a hash of what the card's render depends on: the card's
// values (and its id when the design reads `card.id`) plus the design inputs
// (see `designFingerprint`). Renamed or moved cards keep their review (`reconcileQa`). When the hash no
// longer matches, the approval counts as stale ("changed since approval").
//
// An approval may also keep the card's look: a hash of its pixels from the
// core (the "look" request of the engine). Where the editor has the current
// look of a card, the look decides instead of the text hash, so a design
// refactor that draws the same card keeps its approval, and a changed image
// or font (not in the text hash) makes it stale.

import { formatJson } from "./project.ts";

export const QA_FILE = "qa.json";

/** What a reviewer can record. A card without an entry is unreviewed. */
export type QaMark = "approved" | "needs-changes";

/** What the editor shows: a mark, or one of the two states without a mark. */
export type QaStatus = "unreviewed" | "approved" | "needs-changes" | "stale";

/** A point to address on a card. `x` and `y` pin it to a spot of the card, in canvas pixels. */
export type QaComment = {
	id: string;
	text: string;
	/** Who wrote it and when (UTC, to the minute); both optional. */
	by?: string;
	at?: string;
	x?: number;
	y?: number;
	resolved?: boolean;
};

/**
 * What is recorded about a card: an optional mark with the hash of the card
 * when it was marked, and a list of comments. A card with open comments
 * counts as needing changes.
 */
export type QaEntry = {
	status?: QaMark;
	hash: string;
	/** The hash without the card id, when the design shows the id: how a renamed card is found again. Left out when it equals `hash`. */
	content?: string;
	/** The look hash (pixels) of the card when it was marked, when the editor had it. */
	look?: string;
	/** Who set the mark and when. */
	by?: string;
	at?: string;
	comments?: QaComment[];
};

/** Entries by key (the set's card file) and then by card id. */
export type QaDoc = { format: 2; cards: Record<string, Record<string, QaEntry>> };

export const emptyQa = (): QaDoc => ({ format: 2, cards: {} });

/** `JSON.stringify` with object keys sorted, so equal data gives equal text. */
export function stableJson(v: unknown): string {
	if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
	if (v && typeof v === "object")
		return `{${Object.keys(v)
			.sort()
			.map(
				(k) =>
					`${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`,
			)
			.join(",")}}`;
	return JSON.stringify(v) ?? "null";
}

/** A 53-bit string hash (cyrb53) as 14 hex digits. Not cryptographic; it only has to notice edits. */
export function hashText(s: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/** What a card's render depends on besides its own values. */
export type DesignInputs = {
	print: string;
	usesId: boolean;
	/** The files read for the print: the design and what it includes and imports. */
	files: string[];
};

/** The text of a JSON file with key order and layout removed, so a reformat or a reordering does not count as an edit. */
function normalized(text: string): string {
	try {
		return stableJson(JSON.parse(text));
	} catch {
		return text;
	}
}

function parse(text: string): Record<string, unknown> | null {
	try {
		const v = JSON.parse(text);
		return v && typeof v === "object" && !Array.isArray(v) ? v : null;
	} catch {
		return null;
	}
}

/**
 * The design inputs of a set's cards: the design file plus the component
 * files it includes (also through other components), the definitions files
 * it imports that hold functions or fonts, and nothing else, so
 * editing a component only touches the designs that use it. Files are
 * compared by their parsed content, so reformatting changes nothing. Images
 * and fonts are not included. `usesId` is true when any of these files reads
 * `card.id`; only then does a card's id count as part of its content.
 */
export function designFingerprint(
	files: ReadonlyMap<string, Uint8Array>,
	designPath: string,
): DesignInputs {
	// The editor asks for every set on each change of the files or the check
	// result, and sets share components. A result stays valid while each file
	// it read is the very same bytes (or still missing), so most calls are
	// a handful of map lookups.
	const hit = fingerprints.get(designPath);
	if (hit && hit.deps.every(([p, b]) => files.get(p) === b)) return hit.out;
	const seen = new Set<string>();
	const deps: [string, Uint8Array | undefined][] = [];
	const parts: string[] = [];
	let usesId = false;
	const read = (path: string) => {
		const bytes = files.get(path);
		deps.push([path, bytes]);
		return bytes;
	};
	const visit = (path: string) => {
		if (seen.has(path)) return;
		seen.add(path);
		const bytes = read(path);
		if (!bytes) {
			parts.push(path, "\0missing");
			return;
		}
		const info = fileInfo(bytes);
		parts.push(path, info.normalized);
		if (info.usesId) usesId = true;
		for (const inc of info.includes) visit(inc);
		// Definitions files count only when they bring functions or fonts
		// (their params and constants never did).
		for (const p of info.imports) {
			const t = read(p);
			if (!t || seen.has(p)) continue;
			if (fileInfo(t).hasDefinitions) visit(p);
		}
	};
	visit(designPath);
	const out = { print: hashText(parts.join("\0")), usesId, files: [...seen] };
	fingerprints.set(designPath, { deps, out });
	return out;
}

type FileInfo = {
	normalized: string;
	usesId: boolean;
	includes: string[];
	imports: string[];
	hasDefinitions: boolean;
};

const fileInfos = new WeakMap<Uint8Array, FileInfo>();
const fingerprints = new Map<
	string,
	{ deps: [string, Uint8Array | undefined][]; out: DesignInputs }
>();

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
	!!v && typeof v === "object" && !Array.isArray(v);
const ownOf = (o: unknown, k: string) =>
	isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined;

/**
 * The print of a card in a language: the design inputs' print, the card's
 * strings (`cards` → `cardsFile` → `id` of the parsed strings file) and the
 * design strings of the files the design uses (`inputs.files`), so that a
 * changed string makes its approval stale and a string of another design
 * does not.
 */
export function langPrint(
	inputs: DesignInputs,
	strings: unknown,
	cardsFile: string,
	id: string,
): string {
	const { own, used } = stringsOf(inputs, strings, cardsFile, id);
	return hashText(
		`${inputs.print}\0strings:${stableJson(own ?? null)}\0${stableJson(used)}`,
	);
}

/** The strings a card in a language depends on: its own, and those of the design files it uses. */
function stringsOf(inputs: DesignInputs, strings: unknown, cardsFile: string, id: string) {
	const designs = ownOf(strings, "designs");
	const used: Obj = {};
	for (const f of inputs.files) {
		const v = ownOf(designs, f);
		if (v !== undefined) used[f] = v;
	}
	return { own: ownOf(ownOf(ownOf(strings, "cards"), cardsFile), id), used };
}

/**
 * The strings `langPrint` hashes as one flat list, to say which of them
 * changed since an approval: the card's by field, a design's by file and
 * layer ("designs/a.design.json title.text").
 */
export function langTexts(
	inputs: DesignInputs,
	strings: unknown,
	cardsFile: string,
	id: string,
): Record<string, unknown> {
	const { own, used } = stringsOf(inputs, strings, cardsFile, id);
	const out = new Map<string, unknown>(isObj(own) ? Object.entries(own) : []);
	for (const [file, texts] of Object.entries(used))
		if (isObj(texts))
			for (const [k, v] of Object.entries(texts)) out.set(`${file} ${k}`, v);
	return Object.fromEntries(out);
}

/** A strings file parsed; null without one, or when it cannot be read (it translates nothing: the core draws the source). */
export function parseStrings(bytes: Uint8Array | undefined): unknown {
	try {
		return bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
	} catch {
		return null;
	}
}

/** What the fingerprint needs from one file, worked out once per file content. */
function fileInfo(bytes: Uint8Array): FileInfo {
	let info = fileInfos.get(bytes);
	if (info) return info;
	const text = new TextDecoder().decode(bytes);
	const d = parse(text);
	const imp = d?.import;
	info = {
		normalized: normalized(text),
		usesId: /\bcard\.id\b/.test(text),
		includes: [...text.matchAll(/"include"\s*:\s*"([^"]+)"/g)].map((m) => m[1]),
		imports:
			text.includes('"import"') && Array.isArray(imp)
				? imp.filter((x): x is string => typeof x === "string")
				: [],
		hasDefinitions: !!d && (d.functions !== undefined || d.fonts !== undefined),
	};
	fileInfos.set(bytes, info);
	return info;
}

/** The hash an approval of this card records: its values and the design inputs, plus its id when the design reads `card.id`. */
export function cardHash(
	card: { id: string; values: Record<string, unknown> },
	inputs: DesignInputs,
	lang?: string,
): string {
	// A card in a language of the project (`lang`, with its values and the
	// design's print in that language) hashes the language too, so that
	// approving it in one language does not approve it in another. Without
	// a language the hash is the one it always was.
	return memoHash(
		`${lang ?? ""}\0${inputs.print}\0${inputs.usesId ? card.id : ""}`,
		card.values,
		() => {
			const values = stableJson(inputs.usesId ? [card.id, card.values] : [card.values]);
			return hashText(
				lang ? `${inputs.print}\0lang:${lang}\0${values}` : `${inputs.print}\0${values}`,
			);
		},
	);
}

// The editor hashes every card of the project after each edit (each check
// brings new card objects), and almost all of them are as they were. A
// hash is kept by what it was made from, written with JSON.stringify
// (native and much faster than stableJson and hashText): another key order
// only misses the memo, it never gives a wrong hash.
const hashMemo = new Map<string, string>();
function memoHash(prefix: string, values: unknown, make: () => string): string {
	const key = `${prefix}\0${JSON.stringify(values)}`;
	let h = hashMemo.get(key);
	if (h === undefined) {
		h = make();
		if (hashMemo.size >= 50_000) hashMemo.clear();
		hashMemo.set(key, h);
	}
	return h;
}

/**
 * The key of a set's reviews in qa.json: the set's key, or for a project
 * with languages `key#lang` for every language but the source, so each
 * language is reviewed on its own and the source keeps the reviews it had.
 */
export function qaKey(setKey: string, lang?: string, source?: string): string {
	return lang && lang !== source ? `${setKey}#${lang}` : setKey;
}

/** The hash of the card without its id: what stays the same when the card is renamed. */
export function contentHash(card: { values: Record<string, unknown> }, inputs: DesignInputs): string {
	return memoHash(`content\0${inputs.print}`, card.values, () =>
		hashText(`${inputs.print}\0${stableJson([card.values])}`),
	);
}

/** What the review reads of a set of the core's project summary. */
export type QaSource = {
	name: string;
	design: string;
	cards_file: string | null;
	cards: { id: string; values: Record<string, unknown> }[];
};

/** Every set with the hashes of its cards in the source language. */
export function qaSets(
	files: ReadonlyMap<string, Uint8Array>,
	sets: readonly QaSource[],
) {
	return sets.map((s) => {
		const inputs = designFingerprint(files, s.design);
		return {
			key: s.cards_file ?? s.name,
			cards: s.cards.map((c) => ({
				id: c.id,
				hash: cardHash(c, inputs),
				content: contentHash(c, inputs),
			})),
		};
	});
}

/**
 * Every set in each target language: key `<set key>#<lang>` (`qaKey`), and
 * hashes that add the language, the card's strings and the design strings
 * of the files the set's design uses (`langPrint`), so that a changed
 * translation makes its approval stale.
 */
export function qaLangSets(
	files: ReadonlyMap<string, Uint8Array>,
	sets: readonly QaSource[],
	languages: { source: string; targets: string[] } | null,
) {
	const out: {
		key: string;
		lang: string;
		set: string;
		cards: { id: string; hash: string; content: string }[];
	}[] = [];
	for (const code of languages?.targets ?? []) {
		const strings = parseStrings(files.get(`lang/${code}.strings.json`));
		for (const s of sets) {
			const inputs = designFingerprint(files, s.design);
			const file = s.cards_file ?? s.design;
			out.push({
				key: qaKey(s.cards_file ?? s.name, code, languages?.source),
				lang: code,
				set: s.name,
				cards: s.cards.map((c) => {
					const print = langPrint(inputs, strings, file, c.id);
					const lang = { print, usesId: inputs.usesId, files: inputs.files };
					return {
						id: c.id,
						hash: cardHash(c, lang, code),
						content: cardHash(
							{ id: "", values: c.values },
							{ ...lang, usesId: false },
							code,
						),
					};
				}),
			});
		}
	}
	return out;
}

/** One set as the reconciliation sees it: its key in qa.json and its cards with their current hashes. */
export type QaSet = { key: string; cards: { id: string; hash: string; content?: string }[] };

/**
 * Follows renamed and moved cards. A review whose card id is gone from its
 * set is given to a card (in any set) that has no review of its own and the
 * same hash, so renaming an id or moving a card to another set keeps its
 * review. Renaming a card file works the same way, as every card of the old
 * key is looked for under the new one. A card whose values also changed
 * does not match and starts over. Entries that find no card are kept.
 */
export function reconcileQa(doc: QaDoc, sets: QaSet[]): QaDoc {
	const live = new Map(sets.map((s) => [s.key, new Set(s.cards.map((c) => c.id))]));
	const orphans: { key: string; id: string; entry: QaEntry }[] = [];
	for (const [key, byId] of Object.entries(doc.cards))
		for (const [id, entry] of Object.entries(byId))
			if (!live.get(key)?.has(id)) orphans.push({ key, id, entry });
	if (!orphans.length) return doc;
	const cards = Object.fromEntries(
		Object.entries(doc.cards).map(([k, v]) => [k, { ...v }]),
	);
	let changed = false;
	for (const set of sets)
		for (const c of set.cards) {
			if (cards[set.key]?.[c.id]) continue;
			const i = orphans.findIndex((o) => (o.entry.content ?? o.entry.hash) === (c.content ?? c.hash));
			if (i < 0) continue;
			const [o] = orphans.splice(i, 1);
			delete cards[o.key][o.id];
			(cards[set.key] ??= {})[c.id] = o.entry;
			changed = true;
		}
	return changed ? { format: 2, cards } : doc;
}

/** Comments of a card that are not resolved yet. */
export const openComments = (entry: QaEntry | undefined): QaComment[] =>
	(entry?.comments ?? []).filter((c) => !c.resolved);

/**
 * The status of a card, given its entry (if any) and its current hash. Open
 * comments mean "needs changes"; once they are resolved, the mark decides.
 * With the card's current `look` and an approval that kept one, the look
 * decides: same pixels, still approved.
 */
export function statusOf(entry: QaEntry | undefined, hash: string, look?: string): QaStatus {
	if (!entry) return "unreviewed";
	if (openComments(entry).length || entry.status === "needs-changes") return "needs-changes";
	if (!entry.status) return "unreviewed";
	if (look && entry.look) return entry.look === look ? "approved" : "stale";
	return entry.hash === hash ? "approved" : "stale";
}

/** Cards that still need a look: not reviewed, approved before they changed, or marked as needing changes. Only an up to date approval is done. */
export const needsReview = (s: QaStatus) => s !== "approved";

export const statusLabel: Record<QaStatus, string> = {
	unreviewed: "Unreviewed",
	approved: "Approved",
	"needs-changes": "Needs changes",
	stale: "Changed since approval",
};

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);

/** Reads qa.json text (format 1 or 2). Anything unreadable gives an empty document; bad entries are dropped. A format 1 note becomes the first comment. */
export function parseQa(text: string | undefined): QaDoc {
	const out = emptyQa();
	let v: unknown;
	try {
		v = text ? JSON.parse(text) : undefined;
	} catch {
		return out;
	}
	const cards = (v as { cards?: unknown } | null)?.cards;
	if (!cards || typeof cards !== "object" || Array.isArray(cards)) return out;
	for (const [key, byId] of Object.entries(cards)) {
		if (!byId || typeof byId !== "object" || Array.isArray(byId)) continue;
		for (const [id, e] of Object.entries(byId)) {
			const x = e as (Partial<QaEntry> & { note?: unknown }) | null;
			if (!x || typeof x !== "object") continue;
			const mark = x.status === "approved" || x.status === "needs-changes" ? x.status : undefined;
			const comments: QaComment[] = [];
			const note = str(x.note);
			if (note) comments.push({ id: "c1", text: note });
			if (Array.isArray(x.comments))
				for (const c of x.comments as Partial<QaComment>[]) {
					const text = str(c?.text);
					if (!text) continue;
					const cid = str(c.id) ?? `c${comments.length + 1}`;
					if (comments.some((o) => o.id === cid)) continue;
					const k: QaComment = { id: cid, text };
					if (str(c.by)) k.by = c.by;
					if (str(c.at)) k.at = c.at;
					const px = num(c.x);
					const py = num(c.y);
					if (px !== undefined && py !== undefined) {
						k.x = px;
						k.y = py;
					}
					if (c.resolved === true) k.resolved = true;
					comments.push(k);
				}
			if (!mark && !comments.length) continue;
			const entry: QaEntry = { hash: typeof x.hash === "string" ? x.hash : "" };
			if (str(x.content)) entry.content = x.content;
			if (str(x.look)) entry.look = x.look;
			if (mark) entry.status = mark;
			if (str(x.by)) entry.by = x.by;
			if (str(x.at)) entry.at = x.at;
			if (comments.length) entry.comments = comments;
			(out.cards[key] ??= {})[id] = entry;
		}
	}
	return out;
}

/** The canonical text of a document: keys sorted, `yoshida fmt` layout. */
export function writeQa(doc: QaDoc): string {
	const cards: Record<string, Record<string, unknown>> = {};
	for (const key of Object.keys(doc.cards).sort()) {
		const byId = doc.cards[key];
		const ids = Object.keys(byId).sort();
		if (!ids.length) continue;
		cards[key] = {};
		for (const id of ids) {
			const { status, hash, content, look, by, at, comments } = byId[id];
			cards[key][id] = {
				...(status ? { status } : {}),
				hash,
				...(content && content !== hash ? { content } : {}),
				...(status && look ? { look } : {}),
				...(status && by ? { by } : {}),
				...(status && at ? { at } : {}),
				...(comments?.length ? { comments } : {}),
			};
		}
	}
	return formatJson({ format: 2, cards });
}

/** Who and when, as recorded with a mark or a comment. */
export type QaStamp = { by?: string; at?: string };

/** The current time as a stamp value: UTC, to the minute. */
export const stampNow = (d = new Date()) => `${d.toISOString().slice(0, 16)}Z`;

function put(doc: QaDoc, key: string, id: string, entry: QaEntry | undefined): QaDoc {
	const cards = { ...doc.cards, [key]: { ...doc.cards[key] } };
	if (entry && (entry.status || entry.comments?.length)) cards[key][id] = entry;
	else delete cards[key][id];
	return { format: 2, cards };
}

/**
 * The document after recording a mark: `mark` null removes the mark and keeps
 * the comments. The hash is that of the card as reviewed now, `look` its
 * look hash when the editor has it.
 */
export function withMark(
	doc: QaDoc,
	key: string,
	id: string,
	mark: QaMark | null,
	hash: string,
	stamp: QaStamp = {},
	content?: string,
	look?: string,
): QaDoc {
	const old = doc.cards[key]?.[id];
	const entry: QaEntry = { hash: mark ? hash : (old?.hash ?? hash) };
	const c = mark ? content : old?.content;
	if (c && c !== entry.hash) entry.content = c;
	if (mark) {
		entry.status = mark;
		if (look) entry.look = look;
		if (stamp.by) entry.by = stamp.by;
		if (stamp.at) entry.at = stamp.at;
	}
	if (old?.comments?.length) entry.comments = old.comments;
	return put(doc, key, id, entry);
}

const nextCommentId = (list: QaComment[]) =>
	`c${Math.max(0, ...list.map((c) => Number(/^c(\d+)$/.exec(c.id)?.[1] ?? 0))) + 1}`;

/** The document with a new comment on the card. Returns the new comment's id too. */
export function withComment(
	doc: QaDoc,
	key: string,
	id: string,
	hash: string,
	fields: { text: string; x?: number; y?: number; content?: string } & QaStamp,
): { doc: QaDoc; id: string } {
	const old = doc.cards[key]?.[id];
	const list = old?.comments ?? [];
	const cid = nextCommentId(list);
	const c: QaComment = { id: cid, text: fields.text };
	if (fields.by) c.by = fields.by;
	if (fields.at) c.at = fields.at;
	if (fields.x !== undefined && fields.y !== undefined) {
		c.x = Math.round(fields.x);
		c.y = Math.round(fields.y);
	}
	const base: QaEntry = old ?? {
		hash,
		...(fields.content && fields.content !== hash ? { content: fields.content } : {}),
	};
	return { doc: put(doc, key, id, { ...base, comments: [...list, c] }), id: cid };
}

/** The document after changing a comment. A comment left without text is removed. */
export function withCommentEdit(
	doc: QaDoc,
	key: string,
	id: string,
	commentId: string,
	patch: Partial<Pick<QaComment, "text" | "x" | "y" | "resolved">>,
): QaDoc {
	const old = doc.cards[key]?.[id];
	if (!old?.comments) return doc;
	const list: QaComment[] = [];
	for (const c of old.comments) {
		if (c.id !== commentId) {
			list.push(c);
			continue;
		}
		const n: QaComment = { ...c, ...patch };
		if (!n.resolved) delete n.resolved;
		if (n.x === undefined || n.y === undefined) {
			delete n.x;
			delete n.y;
		}
		if (n.text.trim()) list.push({ ...n, text: n.text.trim() });
	}
	const next: QaEntry = { ...old };
	if (list.length) next.comments = list;
	else delete next.comments;
	return put(doc, key, id, next);
}

/** The document without one comment. */
export function withoutComment(doc: QaDoc, key: string, id: string, commentId: string): QaDoc {
	const old = doc.cards[key]?.[id];
	if (!old?.comments) return doc;
	const comments = old.comments.filter((c) => c.id !== commentId);
	const next: QaEntry = { ...old };
	if (comments.length) next.comments = comments;
	else delete next.comments;
	return put(doc, key, id, next);
}

/** Counts of each status over a set's cards. */
export function tally(statuses: QaStatus[]): Record<QaStatus, number> {
	const t: Record<QaStatus, number> = {
		unreviewed: 0,
		approved: 0,
		"needs-changes": 0,
		stale: 0,
	};
	for (const s of statuses) t[s]++;
	return t;
}
