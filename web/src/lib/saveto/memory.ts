// Where each project's exports go and went, kept in this browser (or the
// desktop app) in its own database: a folder handle can only be kept in
// IndexedDB.

/** Where the exports of a project linked to a folder go. */
export type Place =
	/** The folder `out` in the project's own folder. */
	| { kind: "project" }
	/** A folder picked in the desktop app, by its path. */
	| { kind: "path"; path: string }
	/** A folder picked in the browser. */
	| { kind: "handle"; handle: FileSystemDirectoryHandle };

export type LastExport = {
	/** As it is told to people: a full path in the desktop app. */
	where: string;
	/** ms since 1970. */
	at: number;
	/** Its folder's path (desktop app), where the next dialog opens. */
	dir?: string;
	/** The file or folder (browser), where the next dialog opens. */
	handle?: FileSystemHandle;
};

export type ExportRecord = {
	/** The folder used without asking; null: ask. */
	place: Place | null;
	last: LastExport | null;
};

const DB = "yoshida-exports";
const STORE = "projects";

let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
	opening ??= new Promise((resolve, reject) => {
		const req = indexedDB.open(DB, 1);
		req.onupgradeneeded = () => req.result.createObjectStore(STORE);
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => {
			opening = null;
			reject(req.error);
		};
	});
	return opening;
}

async function store<T>(
	mode: IDBTransactionMode,
	run: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	const tx = (await db()).transaction(STORE, mode);
	const req = run(tx.objectStore(STORE));
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve(req.result);
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error);
	});
}

/** What is remembered of a project's exports; without storage: nothing. */
export async function loadRecord(key: string): Promise<ExportRecord> {
	const none = { place: null, last: null };
	try {
		return (
			((await store("readonly", (s) => s.get(key))) as
				| ExportRecord
				| undefined) ?? none
		);
	} catch {
		return none;
	}
}

export async function saveRecord(key: string, rec: ExportRecord) {
	try {
		await store("readwrite", (s) => s.put(rec, key));
	} catch {
		// Not remembered: the next export asks again.
	}
}

export async function forgetRecord(key: string) {
	try {
		await store("readwrite", (s) => s.delete(key));
	} catch {
		// Nothing was kept.
	}
}
