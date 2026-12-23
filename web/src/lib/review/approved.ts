// Pictures of cards as they were approved, kept in this browser only.
//
// qa.json records an approval as a hash of what the card depends on, not a
// picture, so it stays small and diffs well in git. To show what changed
// since an approval, the editor keeps a small picture of the card when it is
// approved here, in its own IndexedDB database, keyed by the project and the
// approval's hash (the hash in qa.json follows a renamed or moved card, so
// the picture does too). An approval made elsewhere (another browser, a
// teammate, before this existed) has no picture: the diff says so.
//
// With each picture go the card's values and the design inputs' print at
// the time, so the diff can also list which values changed and whether the
// design did. A card marked as needing changes after a change records the
// new hash, so its last approved picture is found by set and id instead.
// The number of pictures per project is capped, and pictures go a while
// after they were last used, not after they were kept.

export type ApprovedPicture = {
	/** `pictureKey(project, hash)`. */
	key: string;
	project: string;
	hash: string;
	set: string;
	id: string;
	values: Record<string, unknown>;
	/** The design inputs' print (designFingerprint) when approved. */
	print: string;
	/** Approved in a target language: which, and the card's texts in it (`langTexts` of qa.ts). */
	lang?: string;
	texts?: Record<string, unknown>;
	/** Bitmap size, and bitmap pixels per canvas pixel. */
	width: number;
	height: number;
	scale: number;
	/** WebP (or PNG where WebP cannot be written). */
	blob: Blob;
	/** When it was kept (ms since 1970). */
	at: number;
	/** When a review last used it (ms since 1970); `at` until then. */
	used?: number;
};

/** The pictures kept per project; the oldest go first. */
export const PICTURE_CAP = 2500;
/** The longest side of a kept picture, in pixels. */
export const PICTURE_SIDE = 480;

const DB = "yoshida-approved";
const STORE = "pictures";

export const pictureKey = (project: string, hash: string) =>
	`${project}\u0000${hash}`;

/** The scale that fits a canvas of `w` × `h` into PICTURE_SIDE (never above 1). */
export function pictureScale(
	w: number,
	h: number,
	side = PICTURE_SIDE,
): number {
	const m = Math.max(w, h);
	if (!(m > 0)) return 0.5;
	return Math.min(1, side / m);
}

/** A kept picture as pruning sees it. */
export type PictureStub = {
	key: string;
	hash: string;
	set: string;
	id: string;
	lang?: string;
	at: number;
	used?: number;
};

/** Where a picture of a card is filed by set and id, and by language for a target language. */
export const cardSlot = (set: string, id: string, lang = "") =>
	`${set}\u0000${id}${lang ? `\u0000${lang}` : ""}`;

/**
 * Which of a project's pictures to delete, and which ones a review uses now
 * (their last-used time is brought up to `now`). In use: a picture whose
 * hash a review records, and the latest picture of each card that has a
 * review (`cards`, by `cardSlot`), the one its diff falls back on. Beyond
 * `cap` the least recently used go; any other goes once it was last used
 * more than `maxAge` ms ago.
 */
export function prunable(
	list: readonly PictureStub[],
	used: ReadonlySet<string>,
	now: number,
	cap = PICTURE_CAP,
	maxAge = 7 * 24 * 3600 * 1000,
	cards: ReadonlySet<string> = new Set(),
): { gone: string[]; touched: string[] } {
	const latest = new Map<string, PictureStub>();
	for (const p of list) {
		const k = cardSlot(p.set, p.id, p.lang);
		if (!cards.has(k)) continue;
		const o = latest.get(k);
		if (!o || p.at > o.at) latest.set(k, p);
	}
	const inUse = new Set<string>();
	for (const p of list) if (used.has(p.hash)) inUse.add(p.key);
	for (const p of latest.values()) inUse.add(p.key);
	const last = (p: PictureStub) => (inUse.has(p.key) ? now : (p.used ?? p.at));
	const gone = new Set<string>();
	for (const p of list) if (now - last(p) > maxAge) gone.add(p.key);
	const left = list
		.filter((p) => !gone.has(p.key))
		.sort((a, b) => last(a) - last(b) || a.at - b.at);
	for (let i = 0; i < left.length - cap; i++) gone.add(left[i].key);
	return {
		gone: [...gone],
		touched: [...inUse].filter((k) => !gone.has(k)),
	};
}

/** The one listener told when the pictures' storage fails. */
let storageListener: ((e: unknown) => void) | null = null;
export function onStorageError(fn: ((e: unknown) => void) | null) {
	storageListener = fn;
}
function storageFailed(e: unknown) {
	storageListener?.(e);
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	if (opening) return opening;
	const p = new Promise<IDBDatabase>((resolve, reject) => {
		const r = indexedDB.open(DB, 1);
		r.onupgradeneeded = () => {
			const s = r.result.createObjectStore(STORE, { keyPath: "key" });
			s.createIndex("project", "project");
		};
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
	opening = p;
	p.catch(() => {
		opening = null;
	});
	return p;
}

function done<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

/** Keeps a picture; a storage that fails is told (`onStorageError`) and thrown. */
export async function putPicture(p: ApprovedPicture): Promise<void> {
	try {
		const db = await open();
		const tx = db.transaction(STORE, "readwrite");
		tx.objectStore(STORE).put(p);
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
	} catch (e) {
		storageFailed(e);
		throw e;
	}
}

/** The picture of the approval with `hash`, under the first project key that has one. */
export async function getPicture(
	projects: readonly string[],
	hash: string,
): Promise<ApprovedPicture | null> {
	if (!hash) return null;
	try {
		const db = await open();
		const s = db.transaction(STORE, "readonly").objectStore(STORE);
		for (const project of projects) {
			const p = await done(s.get(pictureKey(project, hash)));
			if (p) return p as ApprovedPicture;
		}
	} catch (e) {
		// No storage (private window, quota): no picture.
		storageFailed(e);
	}
	return null;
}

/** The latest picture of card `id` of `set` in `lang` ("" for the source), under the first project key that has one. */
export async function latestPicture(
	projects: readonly string[],
	set: string,
	id: string,
	lang = "",
): Promise<ApprovedPicture | null> {
	try {
		const db = await open();
		const s = db.transaction(STORE, "readonly").objectStore(STORE);
		for (const project of projects) {
			let best: ApprovedPicture | null = null;
			await new Promise<void>((resolve, reject) => {
				const r = s.index("project").openCursor(project);
				r.onsuccess = () => {
					const c = r.result;
					if (!c) return resolve();
					const v = c.value as ApprovedPicture;
					if (
						v.set === set &&
						v.id === id &&
						(v.lang ?? "") === lang &&
						(!best || v.at > best.at)
					)
						best = v;
					c.continue();
				};
				r.onerror = () => reject(r.error);
			});
			if (best) return best;
		}
	} catch (e) {
		storageFailed(e);
	}
	return null;
}

/** The hashes a project has pictures of. */
export async function pictureHashes(
	projects: readonly string[],
): Promise<Set<string>> {
	const out = new Set<string>();
	try {
		const db = await open();
		const s = db.transaction(STORE, "readonly").objectStore(STORE);
		for (const project of projects) {
			const keys = await done(s.index("project").getAllKeys(project));
			for (const k of keys) out.add(String(k).slice(project.length + 1));
		}
	} catch {
		// None.
	}
	return out;
}

/** Deletes what `prunable` picks among a project's pictures and marks the ones in use as used now. */
export async function prunePictures(
	project: string,
	used: ReadonlySet<string>,
	cards: ReadonlySet<string> = new Set(),
	now = Date.now(),
): Promise<number> {
	try {
		const db = await open();
		const s = db.transaction(STORE, "readonly").objectStore(STORE);
		const list: PictureStub[] = [];
		await new Promise<void>((resolve, reject) => {
			const r = s.index("project").openCursor(project);
			r.onsuccess = () => {
				const c = r.result;
				if (!c) return resolve();
				const v = c.value as ApprovedPicture;
				list.push({
					key: v.key,
					hash: v.hash,
					set: v.set,
					id: v.id,
					lang: v.lang,
					at: v.at,
					used: v.used,
				});
				c.continue();
			};
			r.onerror = () => reject(r.error);
		});
		const { gone, touched } = prunable(
			list,
			used,
			now,
			PICTURE_CAP,
			undefined,
			cards,
		);
		if (!gone.length && !touched.length) return 0;
		const tx = db.transaction(STORE, "readwrite");
		const store = tx.objectStore(STORE);
		for (const k of gone) store.delete(k);
		for (const k of touched)
			store.get(k).onsuccess = (e) => {
				const v = (e.target as IDBRequest<ApprovedPicture | undefined>).result;
				if (v) store.put({ ...v, used: now });
			};
		await new Promise<void>((resolve) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		});
		return gone.length;
	} catch (e) {
		storageFailed(e);
		return 0;
	}
}

/** Deletes every picture of a project deleted from this browser. */
export async function forgetPictures(project: string): Promise<void> {
	try {
		const db = await open();
		const tx = db.transaction(STORE, "readwrite");
		const s = tx.objectStore(STORE);
		const keys = await done(s.index("project").getAllKeys(project));
		for (const k of keys) s.delete(k);
	} catch {
		// Nothing kept.
	}
}

/** Every picture kept for a project (for a backup), under any of its keys. */
export async function listPictures(
	projects: readonly string[],
): Promise<ApprovedPicture[]> {
	const out: ApprovedPicture[] = [];
	try {
		const db = await open();
		const s = db.transaction(STORE, "readonly").objectStore(STORE);
		const seen = new Set<string>();
		for (const project of projects)
			for (const p of (await done(
				s.index("project").getAll(project),
			)) as ApprovedPicture[])
				if (!seen.has(p.hash)) {
					seen.add(p.hash);
					out.push(p);
				}
	} catch {
		// None kept.
	}
	return out;
}
