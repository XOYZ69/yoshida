// Where files the editor makes are saved: exports, translation tables,
// project files and backups. A project linked to a folder exports into a
// folder chosen once and remembered; everything else asks with a save dialog
// that opens where this project was saved to last. Without either (a browser
// with no file dialogs) files go to the browser's downloads. Whatever
// happens, the user is told where the file went.
//
// The place is asked for before the work starts: browsers open a file dialog
// only shortly after a click, and a cancelled dialog then costs nothing.

import { isDesktop } from "../desktop.ts";
import type { FolderLink } from "../folder/backend";
import { download } from "../project";
import type { Project } from "../state/project.svelte";
import {
	type ExportRecord,
	forgetRecord,
	loadRecord,
	type Place,
	saveRecord,
} from "./memory";
import {
	InProject,
	type SaveBackend,
	saveBackend,
	type Target,
} from "./targets";

export type SaveHost = {
	readonly project: Project;
	/** The folder the project is linked to. */
	readonly link: FolderLink | null;
};

export type Destination = {
	/**
	 * Writes the file, remembers where and says so. `path` is its path in a
	 * folder when it is not just `name`. Resolves to where it went, as a
	 * sentence without its full stop.
	 */
	save(
		name: string,
		data: Uint8Array | Blob,
		type: string,
		path?: string,
	): Promise<string>;
	/** To call in the end: when nothing was saved, nothing is left behind. */
	close(): Promise<void>;
};

export type SaveNotice = {
	id: number;
	/** The file, and where it is ("" for the browser's downloads). */
	name: string;
	where: string;
	/** The file manager can show it. */
	reveal: boolean;
	/** It went to the remembered folder without asking: offers another one. */
	change: boolean;
};

export type Chooser = {
	/** The project's own folder for exports, as people know it. */
	own: string;
	/** Why it asks (again); "" the first time. */
	note: string;
	/** Changes the remembered folder; no export waits for it. */
	change: boolean;
	pick: (what: "own" | "other", remember: boolean) => Promise<void>;
	cancel: () => void;
};

/** A file's own name without what file systems refuse: a project may be called "a/b". */
export const safeName = (name: string) =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is replaced
	name.replace(/[\u0000-\u001f/\\:*?"<>|]/g, "-").replace(/^[. ]+/, "") ||
	"export";

type OpenProject = { same: () => boolean; key: () => string };

const fresh: ExportRecord = { place: null, last: null };

class Saver {
	chooser = $state.raw<Chooser | null>(null);
	notice = $state.raw<SaveNotice | null>(null);
	/** What is remembered of the open project (after `refresh`). */
	record = $state.raw<ExportRecord>(fresh);
	#host: SaveHost | null = null;
	#opening = false;
	#count = 0;

	attach(host: SaveHost) {
		this.#host = host;
	}

	/** The open project's key. An example has no id, and exporting it does not make it a saved project. */
	#key(): string {
		const p = this.#host?.project;
		return p ? (p.id ?? `name:${p.name}`) : "";
	}

	/**
	 * The open project, to be found again after a dialog: `key` tells its key
	 * then, also when the project got its id meanwhile (an example is saved
	 * shortly after its first change).
	 */
	#open(): OpenProject {
		const p = this.#host?.project;
		const opened = p?.opened;
		const first = this.#key();
		const same = () => p?.opened === opened;
		return { same, key: () => (same() ? this.#key() : first) };
	}

	/** The linked folder, when this window can write to it. */
	#link(b: SaveBackend): FolderLink | null {
		const l = this.#host?.link ?? null;
		return l?.backend === b.id ? l : null;
	}

	async refresh() {
		this.record = fresh;
		const at = this.#open();
		const rec = await loadRecord(at.key());
		if (at.same()) this.record = rec;
	}

	/** Where the next export goes, for the export dialog. */
	get next(): { text: string; change: boolean } {
		const b = saveBackend();
		if (!b) return { text: "This browser's downloads", change: false };
		const link = this.#link(b);
		const { place, last } = this.record;
		if (link && place) return { text: b.label(place, link), change: true };
		if (link) return { text: "Asks for a folder", change: true };
		return {
			text: last ? `Asks; last time ${last.where}` : "Asks for a place",
			change: false,
		};
	}

	/**
	 * Finds out where `file` goes, asking when needed; null when cancelled.
	 * An "export" uses the folder of a linked project; a "file" (a project
	 * file, a backup) always asks. `remember` is off for what is not of the
	 * open project.
	 */
	async open(
		file: string,
		kind: "export" | "file",
		remember = true,
	): Promise<Destination | null> {
		if (this.#opening) return null;
		this.#opening = true;
		this.notice = null;
		const name = safeName(file);
		try {
			const b = saveBackend();
			if (!b) return this.#downloads();
			const at = this.#open();
			const rec = await loadRecord(at.key());
			const link = this.#link(b);
			let target: Target | null;
			let silent = false;
			if (kind === "export" && link) {
				target = rec.place && (await b.openFolder(rec.place, link));
				silent = !!target;
				target ??= await this.#ask(
					b,
					link,
					at,
					rec,
					rec.place
						? `${b.label(rec.place, link)} cannot be written to any more.`
						: "",
				);
			} else
				try {
					target = await b.pickFile(name, rec.last, at.key());
				} catch (e) {
					if (b.id === "native") throw e;
					// The browser refused the dialog (an embedded page, a click too long ago).
					return this.#downloads();
				}
			// The app stays usable behind the system's dialog.
			if (target && remember && !at.same()) {
				await target.cancel?.();
				this.#host?.project.say(
					`${name} was not saved: another project was opened meanwhile.`,
				);
				return null;
			}
			return target && this.#into(target, b, remember ? at : null, silent);
		} catch (e) {
			this.#host?.project.say(
				`Could not ask where to save ${name}: ${(e as Error).message ?? e}`,
			);
			return null;
		} finally {
			this.#opening = false;
		}
	}

	#downloads(): Destination {
		return {
			save: async (name, data, type) => {
				download(name, data, type);
				this.#tell({ name, where: "", reveal: false, change: false });
				return `${name} went to ${isDesktop() ? "the downloads folder" : "this browser's downloads"}`;
			},
			close: async () => {},
		};
	}

	#into(
		target: Target,
		b: SaveBackend,
		project: OpenProject | null,
		silent: boolean,
	): Destination {
		let saved = false;
		return {
			save: async (name, data, type, path) => {
				const bytes =
					data instanceof Blob
						? new Uint8Array(await data.arrayBuffer())
						: data;
				const at = await target.write(path ?? safeName(name), bytes, type);
				saved = true;
				if (project) {
					const key = project.key();
					const rec = {
						...(await loadRecord(key)),
						last: { ...at, at: Date.now() },
					};
					await saveRecord(key, rec);
					if (project.same()) this.record = rec;
				}
				this.#tell({
					name: at.where.split(/[\\/]/).pop() || name,
					where: at.where,
					reveal: !!b.reveal,
					change: silent,
				});
				return `Saved ${at.where}`;
			},
			close: async () => {
				if (!saved) await target.cancel?.();
			},
		};
	}

	#tell(n: Omit<SaveNotice, "id">) {
		this.notice = { ...n, id: ++this.#count };
	}

	/** Lets the user choose the project's folder or another; resolves to it, opened. */
	#ask(
		b: SaveBackend,
		link: FolderLink,
		project: OpenProject,
		rec: ExportRecord,
		note: string,
		change = false,
	): Promise<Target | null> {
		return new Promise((resolve) => {
			let picking = false;
			const done = (t: Target | null) => {
				this.chooser = null;
				resolve(t);
			};
			const show = (text: string) => {
				this.chooser = {
					own: b.label({ kind: "project" }, link),
					note: text,
					change,
					cancel: () => done(null),
					pick: async (what, remember) => {
						if (picking) return;
						picking = true;
						try {
							const place: Place | null =
								what === "own"
									? { kind: "project" }
									: await b.pickFolder(rec.last, link);
							if (!place) return;
							const target = await b.openFolder(place, link);
							if (!target)
								return show(`${b.label(place, link)} cannot be written to.`);
							const key = project.key();
							const now = { ...(await loadRecord(key)) };
							now.place = remember ? place : null;
							await saveRecord(key, now);
							if (project.same()) this.record = now;
							done(target);
						} catch (e) {
							show(
								e instanceof InProject
									? e.message
									: `Could not use the folder: ${(e as Error).message ?? e}`,
							);
						} finally {
							picking = false;
						}
					},
				};
			};
			show(note);
		});
	}

	/** Chooses another folder for the exports of a linked project. */
	change = async () => {
		const b = saveBackend();
		const link = b && this.#link(b);
		if (!b || !link || this.#opening) return;
		this.#opening = true;
		this.notice = null;
		try {
			const at = this.#open();
			await this.#ask(b, link, at, await loadRecord(at.key()), "", true);
		} finally {
			this.#opening = false;
		}
	};

	/** Shows the file of the notice in the file manager. */
	reveal = async () => {
		const n = this.notice;
		if (!n?.reveal) return;
		try {
			await saveBackend()?.reveal?.(n.where);
		} catch (e) {
			this.#host?.project.say(
				`Could not open the folder of ${n.where}: ${(e as Error).message ?? e}`,
			);
		}
	};

	/** A project was deleted from this browser. */
	forget(project: string) {
		void forgetRecord(project);
	}
}

export const saver = new Saver();
