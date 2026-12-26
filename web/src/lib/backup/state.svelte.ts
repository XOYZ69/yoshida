// Backups and snapshots for the open project (the Project stage's Backup
// section, the Ctrl+K commands, and the editor's bulk changes). Restoring
// never loses the current state: it is kept as a snapshot first, and the
// restore is one undo step.

import { hostWord, keptWhere } from "../desktop.ts";
import { type Files, filesFromZip, PROJECT_MIME } from "../project";
import { listPictures, pictureKey, putPicture } from "../review/approved";
import { type Destination, saver } from "../saveto/saver.svelte";
import type { Snapshot } from "../state/history.svelte";
import type { Project } from "../state/project.svelte";
import {
	formatAge,
	listProjects,
	loadProject,
	newProjectId,
	saveProject,
} from "../store";
import { loadMarks, saveMarks } from "../translate/drafts.svelte";
import { confirmAction } from "../ui/overlay.svelte";
import { pinKey } from "../watch";
import {
	type BrowserData,
	backupName,
	backupZip,
	projectsInZip,
	projectsZip,
	readBrowserData,
} from "./archive";
import {
	deleteSnapshot,
	forgetSnapshots,
	listSnapshots,
	loadSnapshot,
	restoreDiff,
	SNAPSHOT_BYTES,
	type SnapshotMeta,
	snapshotUsage,
	takeSnapshot,
} from "./snapshots";

export type BackupHost = {
	readonly project: Project;
	/** Writes the files (null deletes) as one undo step and checks the project again. */
	write: (changes: Snapshot) => Promise<void>;
	/** Why the project's files cannot be replaced now ("" when they can). */
	blocked: () => string;
	/** Saved projects changed (a backup of many was restored). */
	listChanged: () => Promise<void>;
	/** Opens a project saved in this browser. */
	openSaved: (id: string) => Promise<boolean>;
	/** The linked folder's name, or null: a restore writes there too. */
	linked?: () => string | null;
};

const PREF = "yoshida.backup.browser-data";

/** Watch pins of a project, by set. */
function pinsOf(project: string): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	const prefix = pinKey(project, "");
	try {
		for (let i = 0; i < localStorage.length; i++) {
			const k = localStorage.key(i);
			if (!k?.startsWith(prefix)) continue;
			const v = JSON.parse(localStorage.getItem(k) ?? "[]");
			if (Array.isArray(v) && v.length)
				out[k.slice(prefix.length)] = v.map(String);
		}
	} catch {
		// No storage.
	}
	return out;
}

/** What only this browser has of a project: pictures of approved cards and pins. */
export async function browserDataOf(
	keys: readonly string[],
): Promise<BrowserData> {
	const pics = await listPictures(keys);
	const pictures = await Promise.all(
		pics.map(async (p) => ({
			hash: p.hash,
			set: p.set,
			id: p.id,
			values: p.values,
			print: p.print,
			...(p.lang ? { lang: p.lang, texts: p.texts } : {}),
			width: p.width,
			height: p.height,
			scale: p.scale,
			at: p.at,
			type: p.blob.type || "image/webp",
			bytes: new Uint8Array(await p.blob.arrayBuffer()),
		})),
	);
	return {
		pins: keys[0] ? pinsOf(keys[0]) : {},
		pictures,
		drafts: keys[0] ? loadMarks(keys[0]) : {},
	};
}

/** Puts a backup's browser data back, for the project with id `project`. */
export async function restoreBrowserData(
	project: string,
	data: BrowserData,
): Promise<void> {
	try {
		for (const [set, ids] of Object.entries(data.pins))
			localStorage.setItem(pinKey(project, set), JSON.stringify(ids));
	} catch {
		// No storage: pins are a convenience.
	}
	if (data.drafts) saveMarks(project, data.drafts);
	for (const p of data.pictures)
		try {
			await putPicture({
				key: pictureKey(project, p.hash),
				project,
				hash: p.hash,
				set: p.set,
				id: p.id,
				values: p.values,
				print: p.print,
				...(p.lang ? { lang: p.lang, texts: p.texts } : {}),
				width: p.width,
				height: p.height,
				scale: p.scale,
				at: p.at,
				blob: new Blob([p.bytes as BlobPart], { type: p.type }),
			});
		} catch {
			// No storage: the diff says it has no picture.
		}
}

const when = (t: number) =>
	new Date(t).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});

/** What a snapshot pushed out of the storage bound: the projects and how many of each. */
export function droppedLine(
	dropped: readonly Pick<SnapshotMeta, "project" | "name" | "at">[],
	current: string,
): string {
	const by = new Map<string, { name: string; n: number; oldest: number }>();
	for (const s of dropped) {
		const e = by.get(s.project) ?? { name: s.name, n: 0, oldest: s.at };
		e.n++;
		e.oldest = Math.min(e.oldest, s.at);
		by.set(s.project, e);
	}
	const parts = [...by].map(
		([id, e]) =>
			`${e.n} of ${id === current ? "this project" : `'${e.name}'`} (from ${when(e.oldest)})`,
	);
	return `To stay within ${Math.round(SNAPSHOT_BYTES / 1048576)} MB of snapshots ${keptWhere()}, older snapshots were deleted: ${parts.join(", ")}. The newest snapshot of each project is always kept.`;
}

export class Backups {
	list = $state.raw<SnapshotMeta[]>([]);
	usage = $state.raw<{ count: number; bytes: number } | null>(null);
	/** The last problem with the browser's storage, shown in the section. */
	error = $state("");
	/** Snapshots the last one taken pushed out of the storage bound, said in the section. */
	dropped = $state("");
	busy = $state("");
	/** Backups include what only this browser has. */
	includeBrowser = $state(true);
	#host: BackupHost;
	#listed = "";

	constructor(host: BackupHost) {
		this.#host = host;
		try {
			this.includeBrowser = localStorage.getItem(PREF) !== "0";
		} catch {
			// Default.
		}
	}

	setIncludeBrowser(on: boolean) {
		this.includeBrowser = on;
		try {
			localStorage.setItem(PREF, on ? "1" : "0");
		} catch {
			// Not remembered.
		}
	}

	get #p() {
		return this.#host.project;
	}

	/** The project's keys for the pictures of approvals (review/state.svelte.ts, projectKeys). */
	keys(): string[] {
		const p = this.#p;
		return p.id ? [p.id, `name:${p.name}`] : [`name:${p.name}`];
	}

	async refresh() {
		const id = this.#p.id;
		this.#listed = id ?? "";
		try {
			const [list, usage] = await Promise.all([
				id ? listSnapshots(id) : Promise.resolve([]),
				snapshotUsage(),
			]);
			if ((this.#p.id ?? "") !== this.#listed) return;
			this.list = list;
			this.usage = usage;
			this.error = "";
		} catch (e) {
			this.list = [];
			this.error = `Snapshots cannot be kept ${keptWhere()}: ${(e as Error).message}`;
		}
	}

	/** Another project is shown. */
	reset() {
		this.list = [];
		this.#listed = "";
		this.error = "";
		this.dropped = "";
	}

	/**
	 * Keeps the project's files as they are now, before a bulk change.
	 * Resolves to "" when kept (or the same as the newest snapshot), else
	 * the reason it could not be.
	 */
	async take(reason: string, files: Files = this.#p.files): Promise<string> {
		const p = this.#p;
		if (!files.size) return "";
		p.id ??= newProjectId();
		try {
			const { dropped } = await takeSnapshot(p.id, p.name, files, reason);
			if (dropped.length) this.dropped = droppedLine(dropped, p.id);
			void this.refresh();
			return "";
		} catch (e) {
			const why = (e as Error).message || "storage refused it";
			this.error = `The last snapshot could not be kept: ${why}`;
			return why;
		}
	}

	takeNow = async () => {
		this.busy = "snapshot";
		try {
			this.dropped = "";
			const why = await this.take("taken by hand");
			this.#p.say(
				why
					? `No snapshot kept: ${why}.`
					: `Snapshot kept ${keptWhere()}.${this.dropped ? ` ${this.dropped}` : ""}`,
			);
		} finally {
			this.busy = "";
		}
	};

	/** Puts the project back as it was in `meta`, after keeping the current state. */
	restore = async (meta: SnapshotMeta) => {
		const p = this.#p;
		const blocked = this.#host.blocked();
		if (blocked) {
			p.say(`Not restored: ${blocked}`);
			return;
		}
		let files: Files;
		try {
			files = (await loadSnapshot(meta.id)).files;
		} catch (e) {
			p.say(`Could not read the snapshot: ${(e as Error).message}.`);
			return;
		}
		const d = restoreDiff(p.files, files);
		const n = d.changed.length + d.added.length + d.removed.length;
		if (!n) {
			p.say("The project is already as it was in that snapshot.");
			return;
		}
		const parts = [
			d.changed.length && `${d.changed.length} file(s) put back as they were`,
			d.added.length && `${d.added.length} brought back`,
			d.removed.length && `${d.removed.length} deleted (added since)`,
		].filter(Boolean);
		const linked = this.#host.linked?.();
		if (linked) parts.push(`written to the folder '${linked}' too`);
		const ok = await confirmAction({
			title: `Restore the snapshot of ${when(meta.at)}?`,
			message: `${parts.join(", ")}. The project as it is now is kept as a snapshot first, and Undo (Ctrl+Z) takes the restore back.`,
			confirm: "Restore",
		});
		if (!ok) return;
		this.busy = "restore";
		try {
			const why = await this.take(
				`before restoring the snapshot of ${when(meta.at)}`,
			);
			if (why) {
				p.say(
					`Not restored: the current state could not be kept first (${why}). Download a backup, then try again.`,
				);
				return;
			}
			// Changed while asking: work out the changes again.
			const now = restoreDiff(p.files, files);
			const changes: Snapshot = [
				...[...now.changed, ...now.added].map((path) => ({
					path,
					data: files.get(path) as Uint8Array,
				})),
				...now.removed.map((path) => ({ path, data: null })),
			];
			await this.#host.write(changes);
			p.say(
				`Restored the snapshot of ${when(meta.at)} (${parts.join(", ")}). Undo (Ctrl+Z) takes it back.`,
			);
		} finally {
			this.busy = "";
			void this.refresh();
		}
	};

	remove = async (meta: SnapshotMeta) => {
		const ok = await confirmAction({
			title: "Delete this snapshot?",
			message: `The snapshot of ${when(meta.at)} (${meta.reason}) is deleted from ${hostWord()}. It cannot be brought back.`,
			confirm: "Delete",
			danger: true,
		});
		if (!ok) return;
		try {
			await deleteSnapshot(meta.id);
		} catch (e) {
			this.#p.say(`Could not delete the snapshot: ${(e as Error).message}.`);
		}
		await this.refresh();
	};

	/** A snapshot as a project file. */
	downloadSnapshot = async (meta: SnapshotMeta) => {
		try {
			const { files } = await loadSnapshot(meta.id);
			const name = backupName(`${meta.name}-snapshot`, new Date(meta.at));
			const dest = await saver.open(name, "file");
			if (!dest) return;
			try {
				const where = await dest.save(
					name,
					backupZip(meta.name, files),
					PROJECT_MIME,
				);
				this.#p.say(`The snapshot as a project file: ${where}.`);
			} finally {
				await dest.close();
			}
		} catch (e) {
			this.#p.say(`Could not save the snapshot: ${(e as Error).message ?? e}.`);
		}
	};

	/** The open project as one backup file. */
	downloadProject = async () => {
		const p = this.#p;
		if (!p.files.size) return;
		const name = backupName(p.name);
		const dest = await saver.open(name, "file");
		if (!dest) return;
		this.busy = "download";
		try {
			const extra = this.includeBrowser
				? await browserDataOf(this.keys())
				: null;
			const where = await dest.save(
				name,
				backupZip(p.name, p.files, extra),
				PROJECT_MIME,
			);
			p.say(
				`${where}: ${p.files.size} file(s)${extra?.pictures.length ? `, ${extra.pictures.length} picture(s) of approved cards` : ""}. Open it with Open project file….`,
			);
		} catch (e) {
			p.say(`Could not save the backup: ${(e as Error).message ?? e}.`);
		} finally {
			await dest.close();
			this.busy = "";
		}
	};

	/** Every project saved in this browser, as one zip of project files. */
	downloadAll = async () => {
		const p = this.#p;
		this.busy = "all";
		let dest: Destination | null = null;
		try {
			const metas = await listProjects();
			if (!metas.length) {
				p.say(`No project is saved ${keptWhere()} yet.`);
				return;
			}
			const name = backupName("yoshida-projects", new Date(), ".zip");
			dest = await saver.open(name, "file", false);
			if (!dest) return;
			const list: { name: string; data: Uint8Array; updated: number }[] = [];
			for (const m of metas) {
				// The open project as it is now, even before its next save.
				const files =
					m.id === p.id ? p.files : (await loadProject(m.id))?.files;
				if (!files) continue;
				const extra = this.includeBrowser
					? await browserDataOf(
							m.id === p.id ? this.keys() : [m.id, `name:${m.name}`],
						)
					: null;
				list.push({
					name: m.name,
					data: backupZip(m.name, files, extra),
					updated: m.updated,
				});
			}
			const where = await dest.save(name, projectsZip(list), "application/zip");
			p.say(
				`${where} with ${list.length} project(s). Open it with Open project file… to add them back.`,
			);
		} catch (e) {
			p.say(`Could not back up the projects: ${(e as Error).message ?? e}.`);
		} finally {
			await dest?.close();
			this.busy = "";
		}
	};

	/**
	 * Adds every project of a backup of many (projectsZip) to this browser as
	 * new projects; nothing saved here is replaced. Opens the first. Resolves
	 * to false when `data` is not such a backup.
	 */
	async restoreMany(data: Uint8Array): Promise<boolean> {
		const inner = projectsInZip(data);
		if (!inner) return false;
		const ids: string[] = [];
		for (const { name, data: d } of inner) {
			try {
				const r = filesFromZip(d);
				if (!r.files.size) continue;
				const id = newProjectId();
				await saveProject(id, name, r.files);
				const extra = readBrowserData(r.editor);
				if (extra) await restoreBrowserData(id, extra);
				ids.push(id);
			} catch {
				// A damaged entry: the others still come back.
			}
		}
		await this.#host.listChanged();
		if (ids[0]) await this.#host.openSaved(ids[0]);
		this.#p.say(
			`Added ${ids.length} of ${inner.length} project(s) from the backup to ${hostWord()} (as new projects; nothing was replaced). They are in the project menu.`,
		);
		return true;
	}

	/** Deletes the snapshots and draft marks of a project deleted from this browser. */
	static forget(project: string) {
		void forgetSnapshots(project);
		saveMarks(project, {});
	}
}

export { formatAge, when };
