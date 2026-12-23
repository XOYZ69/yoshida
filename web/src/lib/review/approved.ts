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
// design did. The number of pictures per project is capped.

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
	/** Bitmap size, and bitmap pixels per canvas pixel. */
	width: number;
	height: number;
	scale: number;
	/** WebP (or PNG where WebP cannot be written). */
	blob: Blob;
	/** When it was kept (ms since 1970). */
	at: number;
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

/**
 * Which of a project's pictures to delete: beyond `cap`, the oldest; and
 * any older than `maxAge` ms whose hash no review uses any more.
 */
export function prunable(
	list: readonly { key: string; hash: string; at: number }[],
	used: ReadonlySet<string>,
	now: number,
	cap = PICTURE_CAP,
	maxAge = 7 * 24 * 3600 * 1000,
): string[] {
	const out = new Set<string>();
	for (const p of list)
		if (!used.has(p.hash) && now - p.at > maxAge) out.add(p.key);
	const left = list.filter((p) => !out.has(p.key)).sort((a, b) => a.at - b.at);
	for (let i = 0; i < left.length - cap; i++) out.add(left[i].key);
	return [...out];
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

export async function putPicture(p: ApprovedPicture): Promise<void> {
	const db = await open();
	const tx = db.transaction(STORE, "readwrite");
	tx.objectStore(STORE).put(p);
	await new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error);
	});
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
	} catch {
		// No storage (private window, quota): no picture.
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

/** Deletes what `prunable` picks among a project's pictures. */
export async function prunePictures(
	project: string,
	used: ReadonlySet<string>,
	now = Date.now(),
): Promise<number> {
	try {
		const db = await open();
		const s = db.transaction(STORE, "readonly").objectStore(STORE);
		const list: { key: string; hash: string; at: number }[] = [];
		await new Promise<void>((resolve, reject) => {
			const r = s.index("project").openCursor(project);
			r.onsuccess = () => {
				const c = r.result;
				if (!c) return resolve();
				const v = c.value as ApprovedPicture;
				list.push({ key: v.key, hash: v.hash, at: v.at });
				c.continue();
			};
			r.onerror = () => reject(r.error);
		});
		const gone = prunable(list, used, now);
		if (!gone.length) return 0;
		const tx = db.transaction(STORE, "readwrite");
		for (const k of gone) tx.objectStore(STORE).delete(k);
		await new Promise<void>((resolve) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
		});
		return gone.length;
	} catch {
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
