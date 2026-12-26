// Snapshots: the whole project as it was, kept in this browser before a
// bulk change that is hard to take back by hand (replace in many files, an
// import that deletes cards, restoring a snapshot, reloading from the linked
// folder), or when asked. Undo covers the same changes while the page is
// open; a snapshot outlives a reload, a closed tab and the undo history.
//
// Files are stored once by their content (a SHA-256 of the bytes), so ten
// snapshots of a project with large images cost the images once. Snapshots
// are bounded: at most SNAPSHOTS_PER_PROJECT per project, the newest kept,
// and at most SNAPSHOT_BYTES of stored files across all projects, the
// oldest dropped first but never the newest of a project (which can leave
// the bound exceeded). Taking and pruning are one transaction.
import type { Files } from "../project";

export type SnapshotMeta = {
	id: string;
	/** The project's id in this browser. */
	project: string;
	/** The project's name when it was taken. */
	name: string;
	/** Milliseconds since 1970. */
	at: number;
	/** Why it was taken, e.g. 'before replace "a" with "b"'. */
	reason: string;
	/** Path, content hash and size of each file. */
	files: [string, string, number][];
	size: number;
	count: number;
};

export const SNAPSHOTS_PER_PROJECT = 20;
export const SNAPSHOT_BYTES = 256 * 1024 * 1024;

const CHANNEL: string = import.meta.env?.VITE_CHANNEL ?? "";
const DB = `yoshida-snapshots${CHANNEL ? `-${CHANNEL}` : ""}`;
const SNAPS = "snapshots";
const BLOBS = "blobs";

// ------------------------------------------------------------ pure parts

/** A key for a file's content: SHA-256 where the browser has it, else a 53-bit hash, with the length. */
export async function contentKey(d: Uint8Array): Promise<string> {
	const subtle = globalThis.crypto?.subtle;
	if (subtle) {
		const h = new Uint8Array(await subtle.digest("SHA-256", d as BufferSource));
		let s = "";
		for (const b of h) s += b.toString(16).padStart(2, "0");
		return `s256:${s}:${d.length}`;
	}
	// Plain http on another machine has no crypto.subtle.
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < d.length; i++) {
		h1 = Math.imul(h1 ^ d[i], 2654435761);
		h2 = Math.imul(h2 ^ d[i], 1597334677);
	}
	h1 =
		Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
		Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 =
		Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
		Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return `c53:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)}:${d.length}`;
}

/** Whether two snapshots hold the same files. */
export function sameFiles(
	a: SnapshotMeta["files"],
	b: SnapshotMeta["files"],
): boolean {
	if (a.length !== b.length) return false;
	const m = new Map(a.map(([p, h]) => [p, h]));
	return b.every(([p, h]) => m.get(p) === h);
}

/** The bytes the files of `snaps` take when each content is stored once. */
export function storedBytes(
	snaps: readonly Pick<SnapshotMeta, "files">[],
): number {
	const seen = new Map<string, number>();
	for (const s of snaps) for (const [, h, n] of s.files) seen.set(h, n);
	let t = 0;
	for (const n of seen.values()) t += n;
	return t;
}

/**
 * Which snapshots to delete: `count`, beyond `perProject` per project, the
 * oldest; `bytes`, while the stored files are over `bytes`, the oldest of
 * all. `keep` (the one just taken) and the newest snapshot of each project
 * are never deleted for the bytes, so one large project cannot take every
 * other project's snapshots; the bound is then left exceeded.
 */
export function planPrune(
	snaps: readonly Pick<SnapshotMeta, "id" | "project" | "at" | "files">[],
	keep = "",
	perProject = SNAPSHOTS_PER_PROJECT,
	bytes = SNAPSHOT_BYTES,
): { count: string[]; bytes: string[] } {
	const count: string[] = [];
	const byBytes: string[] = [];
	const newest = new Set<string>();
	const byProject = new Map<string, (typeof snaps)[number][]>();
	for (const s of snaps) {
		const l = byProject.get(s.project) ?? [];
		l.push(s);
		byProject.set(s.project, l);
	}
	for (const l of byProject.values()) {
		l.sort((a, b) => b.at - a.at);
		newest.add(l[0].id);
		l.forEach((s, i) => {
			if (i >= perProject && s.id !== keep) count.push(s.id);
		});
	}
	const gone = new Set(count);
	const left = snaps.filter((s) => !gone.has(s.id)).sort((a, b) => a.at - b.at);
	while (storedBytes(left) > bytes) {
		const at = left.findIndex((s) => s.id !== keep && !newest.has(s.id));
		if (at < 0) break;
		byBytes.push(left[at].id);
		left.splice(at, 1);
	}
	return { count, bytes: byBytes };
}

/** Every snapshot planPrune deletes. */
export function prunePlan(...a: Parameters<typeof planPrune>): string[] {
	const p = planPrune(...a);
	return [...p.count, ...p.bytes];
}

// ------------------------------------------------------------ storage

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	if (opening) return opening;
	const p = new Promise<IDBDatabase>((resolve, reject) => {
		const r = indexedDB.open(DB, 1);
		r.onupgradeneeded = () => {
			const s = r.result.createObjectStore(SNAPS, { keyPath: "id" });
			s.createIndex("project", "project");
			r.result.createObjectStore(BLOBS);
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

function req<T>(r: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
}

function done(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
		tx.onabort = () =>
			reject(tx.error ?? new Error("the snapshot was not stored"));
	});
}

/**
 * Runs `fn` in one read-write transaction on both stores and resolves once
 * the transaction is committed; aborts it when `fn` throws.
 */
async function writing<T>(fn: (tx: IDBTransaction) => Promise<T>): Promise<T> {
	const db = await open();
	const tx = db.transaction([SNAPS, BLOBS], "readwrite");
	const finished = done(tx);
	try {
		const out = await fn(tx);
		await finished;
		return out;
	} catch (e) {
		try {
			tx.abort();
		} catch {
			// Already over.
		}
		await finished.catch(() => {});
		throw e;
	}
}

const newId = () =>
	globalThis.crypto?.randomUUID?.() ??
	`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** Every snapshot of every project. */
async function allSnapshots(db: IDBDatabase): Promise<SnapshotMeta[]> {
	return req(
		db.transaction(SNAPS).objectStore(SNAPS).getAll() as IDBRequest<
			SnapshotMeta[]
		>,
	);
}

/** A project's snapshots, newest first. */
export async function listSnapshots(project: string): Promise<SnapshotMeta[]> {
	const db = await open();
	const all = (await req(
		db.transaction(SNAPS).objectStore(SNAPS).index("project").getAll(project),
	)) as SnapshotMeta[];
	return all.sort((a, b) => b.at - a.at);
}

/** Snapshots and stored bytes across all projects. */
export async function snapshotUsage(): Promise<{
	count: number;
	bytes: number;
}> {
	const all = await allSnapshots(await open());
	return { count: all.length, bytes: storedBytes(all) };
}

/**
 * Keeps the files as a snapshot of `project`. When the newest snapshot of
 * the project holds the same files, that one is returned and nothing is
 * stored. Then prunes to the bounds; `dropped` are the snapshots deleted for
 * the bytes bound (other projects' included), for the caller to tell.
 *
 * The check, the files, the snapshot and the pruning are one transaction,
 * so a take or delete in another tab cannot delete a stored file this
 * snapshot counts on between the check and the write, nor the files of a
 * snapshot its prune has not seen.
 */
export async function takeSnapshot(
	project: string,
	name: string,
	files: Files,
	reason: string,
	now = Date.now(),
): Promise<{ meta: SnapshotMeta; fresh: boolean; dropped: SnapshotMeta[] }> {
	const list: SnapshotMeta["files"] = [];
	const data = new Map<string, Uint8Array>();
	let size = 0;
	for (const [p, d] of files) {
		const h = await contentKey(d);
		list.push([p, h, d.byteLength]);
		data.set(h, d);
		size += d.byteLength;
	}
	return writing(async (tx) => {
		const mine = (await req(
			tx.objectStore(SNAPS).index("project").getAll(project),
		)) as SnapshotMeta[];
		const last = mine.sort((a, b) => b.at - a.at)[0];
		if (last && sameFiles(last.files, list))
			return { meta: last, fresh: false, dropped: [] };
		const meta: SnapshotMeta = {
			id: newId(),
			project,
			name,
			at: now,
			reason,
			files: list,
			size,
			count: list.length,
		};
		const have = new Set(
			(await req(tx.objectStore(BLOBS).getAllKeys())).map(String),
		);
		for (const [h, d] of data)
			if (!have.has(h)) tx.objectStore(BLOBS).put(d, h);
		tx.objectStore(SNAPS).put(meta);
		return { meta, fresh: true, dropped: await pruneIn(tx, meta.id) };
	});
}

/**
 * Deletes what planPrune picks and the stored files no snapshot uses any
 * more, in `tx` (read-write on both stores). Resolves to the snapshots
 * deleted for the bytes bound.
 */
async function pruneIn(tx: IDBTransaction, keep = ""): Promise<SnapshotMeta[]> {
	const snaps = tx.objectStore(SNAPS);
	const blobs = tx.objectStore(BLOBS);
	const all = (await req(snaps.getAll())) as SnapshotMeta[];
	const plan = planPrune(all, keep);
	const gone = new Set([...plan.count, ...plan.bytes]);
	const used = new Set<string>();
	for (const s of all)
		if (!gone.has(s.id)) for (const [, h] of s.files) used.add(h);
	const keys = (await req(blobs.getAllKeys())).map(String);
	for (const id of gone) snaps.delete(id);
	for (const k of keys) if (!used.has(k)) blobs.delete(k);
	const byBytes = new Set(plan.bytes);
	return all.filter((s) => byBytes.has(s.id));
}

/** The files of a snapshot; throws when one is missing (storage cleared under it). */
export async function loadSnapshot(
	id: string,
): Promise<{ meta: SnapshotMeta; files: Files }> {
	const db = await open();
	const tx = db.transaction([SNAPS, BLOBS]);
	const meta = (await req(tx.objectStore(SNAPS).get(id))) as
		| SnapshotMeta
		| undefined;
	if (!meta) throw new Error("the snapshot is gone");
	const files: Files = new Map();
	for (const [p, h] of meta.files) {
		const d = (await req(tx.objectStore(BLOBS).get(h))) as
			| Uint8Array
			| undefined;
		if (!d) throw new Error(`the snapshot's copy of ${p} is gone`);
		files.set(p, d);
	}
	return { meta, files };
}

export async function deleteSnapshot(id: string): Promise<void> {
	await writing(async (tx) => {
		tx.objectStore(SNAPS).delete(id);
		await pruneIn(tx);
	});
}

/** Deletes every snapshot of a project deleted from this browser. */
export async function forgetSnapshots(project: string): Promise<void> {
	try {
		await writing(async (tx) => {
			const snaps = tx.objectStore(SNAPS);
			for (const id of await req(snaps.index("project").getAllKeys(project)))
				snaps.delete(id);
			await pruneIn(tx);
		});
	} catch {
		// Nothing kept.
	}
}

/** What restoring `to` does to `from`: the files changed, added and deleted. */
export function restoreDiff(
	from: ReadonlyMap<string, Uint8Array>,
	to: ReadonlyMap<string, Uint8Array>,
): { changed: string[]; added: string[]; removed: string[] } {
	const changed: string[] = [];
	const added: string[] = [];
	const removed: string[] = [];
	const same = (a: Uint8Array, b: Uint8Array) => {
		if (a === b) return true;
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
		return true;
	};
	for (const [p, d] of to) {
		const cur = from.get(p);
		if (!cur) added.push(p);
		else if (!same(cur, d)) changed.push(p);
	}
	for (const p of from.keys()) if (!to.has(p)) removed.push(p);
	return { changed, added, removed };
}
