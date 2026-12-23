// A project can be linked to a folder on disk (lib/folder): every change
// is written there as it happens, and changes made outside the editor (a
// git pull, another editor) are noticed and offered for reload. The link
// is kept in this browser, so a reload only asks for access again.
import { hostWord } from "../desktop.ts";
import { activeBackend, backendById, type FolderLink } from "../folder/backend";
import {
	diffCount,
	diffFiles,
	type FileDiff,
	findExternalChanges,
	planReconnect,
	type Sigs,
} from "../folder/sync";
import { deleteFolder, loadFolder, newProjectId, saveFolder } from "../store";
import { confirmAction } from "../ui/overlay.svelte";
import type { Project } from "./project.svelte";

export type FolderNotice =
	| { kind: "permission" }
	| { kind: "changed"; paths: string[]; sigs: Sigs }
	| { kind: "conflict"; diff: FileDiff }
	| { kind: "error"; message: string };

/** What the linked folder needs from the editor, besides the project. */
export type FolderHost = {
	readonly project: Project;
	/** Adds files to the project (linking: those only the folder has). */
	addFiles: (list: [string, Uint8Array][]) => Promise<void>;
	/**
	 * Before a reload replaces the project: keeps what it had (a snapshot)
	 * and resolves to false when the reload must not go ahead (no snapshot
	 * could be kept and the user said no).
	 */
	beforeReplace?: () => Promise<boolean>;
	/** Replaces the project with the folder's files. */
	replaceFiles: (files: Map<string, Uint8Array>) => Promise<void>;
	save: () => Promise<void>;
	refresh: () => Promise<void>;
};

export class FolderSync {
	/** The folder on disk this project is linked to, or null. */
	link = $state.raw<FolderLink | null>(null);
	/** Something about the linked folder that needs an answer from the user. */
	notice = $state.raw<FolderNotice | null>(null);
	writing = $state(false);
	/** Changed files the folder does not have yet. */
	dirty = $state.raw(new Set<string>());
	/** Fingerprints of the folder's files after the last sync. */
	#sigs: Sigs = new Map();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#flushing: Promise<void> = Promise.resolve();
	#host: FolderHost;
	#p: Project;

	constructor(host: FolderHost) {
		this.#host = host;
		this.#p = host.project;
		// Writes shortly after a change, so typing is not one write per key.
		$effect(() => {
			if (
				!this.link ||
				!this.dirty.size ||
				(this.notice && this.notice.kind !== "error")
			)
				return;
			clearTimeout(this.#timer);
			this.#timer = setTimeout(this.flush, 500);
			return () => clearTimeout(this.#timer);
		});

		$effect(() => {
			if (!this.link) return;
			const t = setInterval(this.check, 3000);
			return () => clearInterval(t);
		});
	}

	noticeText = $derived.by(() => {
		const n = this.notice;
		const name = this.link?.name ?? "";
		if (!n) return "";
		if (n.kind === "permission")
			return `The browser needs your permission to use the folder '${name}' again.`;
		if (n.kind === "changed") {
			const shown = n.paths.slice(0, 3).join(", ");
			return `${n.paths.length} file(s) in '${name}' changed outside the editor (${shown}${n.paths.length > 3 ? ", …" : ""}).`;
		}
		if (n.kind === "conflict")
			return `'${name}' differs from this project: ${diffCount(n.diff)} file(s). They changed while the project was closed.`;
		return `Could not write to '${name}': ${n.message}`;
	});

	/** A file changed (or went) and is to be written. */
	touch(...paths: string[]) {
		const next = new Set(this.dirty);
		for (const p of paths) next.add(p);
		this.dirty = next;
	}

	/**
	 * Another project: takes over the folder it was just read from, or
	 * forgets the link (the stored link stays).
	 */
	reset(link: FolderLink | null = null, sigs: Sigs = new Map()) {
		this.dirty = new Set();
		this.link = link;
		this.#sigs = sigs;
		this.notice = null;
	}

	/** Remembers the link and the last sync for the next visit. */
	async persist() {
		const link = this.link;
		const id = this.#p.id;
		if (!link || !id) return;
		try {
			await saveFolder(id, {
				backend: link.backend,
				ref: link.ref,
				sigs: [...this.#sigs],
			});
		} catch {
			// Not stored: the link works until the page is closed.
		}
	}

	/** Reconnects the folder a saved project was linked to, if it had one. */
	async reopen(id: string) {
		const rec = await loadFolder(id);
		const backend = rec && backendById(rec.backend);
		if (!rec || !backend || id !== this.#p.id) return;
		const link = backend.open(rec.ref);
		this.link = link;
		this.#sigs = new Map(rec.sigs);
		try {
			if ((await link.permission()) !== "granted")
				this.notice = { kind: "permission" };
			else await this.reconcile();
		} catch (e) {
			this.notice = { kind: "error", message: (e as Error).message };
		}
	}

	/**
	 * Compares the project with the folder after a reconnect: it is left alone
	 * when equal, written out when only the project changed, and the user
	 * chooses when both did.
	 */
	async reconcile() {
		const link = this.link;
		if (!link) return;
		const { files: onDisk, sigs } = await link.read();
		const plan = planReconnect(this.#p.files, onDisk, sigs, this.#sigs);
		if (link !== this.link) return;
		if (plan.kind === "ask") {
			this.notice = { kind: "conflict", diff: plan.diff };
			return;
		}
		this.#sigs = plan.sigs;
		if (plan.kind === "push") this.markForWrite(plan.diff);
		this.persist();
	}

	markForWrite(d: {
		onlyMine: string[];
		onlyTheirs: string[];
		differ: string[];
	}) {
		this.dirty = new Set([
			...this.dirty,
			...d.onlyMine,
			...d.onlyTheirs,
			...d.differ,
		]);
	}

	/** Asks for access to the folder again (needs a click). */
	allow = async () => {
		const link = this.link;
		if (!link) return;
		try {
			if ((await link.permission(true)) !== "granted") {
				this.#p.say(
					`No access to ${link.name}. Allow it, or unlink the folder.`,
				);
				return;
			}
			this.notice = null;
			await this.reconcile();
		} catch (e) {
			this.notice = { kind: "error", message: (e as Error).message };
		}
	};

	/** Links the open project to a folder the user picks. */
	linkTo = async () => {
		const backend = activeBackend();
		if (!this.#p.files.size) return;
		if (!backend) {
			await confirmAction({
				title: "This browser cannot link a folder",
				message:
					"Linking needs the File System Access API: Chrome, Edge and other Chromium browsers have it. Brave has it switched off: open brave://flags/#file-system-access-api, set it to Enabled and restart Brave. Firefox and Safari do not have it; use Export project file there.",
				confirm: "OK",
			});
			return;
		}
		try {
			const link = await backend.pick();
			const { files: onDisk, sigs } = await link.read();
			const diff = diffFiles(this.#p.files, onDisk);
			if (diff.differ.length) {
				const ok = await confirmAction({
					title: `Link to '${link.name}'?`,
					message: `${diff.differ.length} file(s) in the folder are replaced by this project's version. ${
						diff.onlyTheirs.length
							? `${diff.onlyTheirs.length} file(s) that exist only in the folder are added to the project. `
							: ""
					}Nothing else in the folder is deleted.`,
					confirm: "Link and overwrite",
					danger: true,
				});
				if (!ok) return;
			}
			if (this.link) await this.unlink();
			this.#p.id ??= newProjectId();
			if (diff.onlyTheirs.length)
				await this.#host.addFiles(
					diff.onlyTheirs.map((p) => [p, onDisk.get(p) as Uint8Array]),
				);
			this.link = link;
			this.#sigs = sigs;
			this.notice = null;
			this.markForWrite({
				onlyMine: diff.onlyMine,
				onlyTheirs: [],
				differ: diff.differ,
			});
			await this.#host.save();
			await this.persist();
			this.#p.say(
				`Linked to ${link.name}: changes are saved there as you work.`,
			);
			if (diff.onlyTheirs.length) await this.#host.refresh();
		} catch (e) {
			if ((e as Error).name !== "AbortError")
				this.#p.say(`Could not link the folder: ${(e as Error).message}`);
		}
	};

	/** Stops writing to the folder. Its files and the project's both stay as they are. */
	unlink = async () => {
		const link = this.link;
		if (!link) return;
		await this.flush();
		this.link = null;
		this.#sigs = new Map();
		this.notice = null;
		if (this.#p.id) await deleteFolder(this.#p.id).catch(() => {});
		this.#p.say(
			`Unlinked from ${link.name}. The project stays in ${hostWord()}.`,
		);
	};

	/** Replaces the project's files with what is in the folder now. */
	reload = async () => {
		const link = this.link;
		if (!link) return;
		try {
			if ((await link.permission(true)) !== "granted") {
				this.notice = { kind: "permission" };
				return;
			}
			if (this.#host.beforeReplace && !(await this.#host.beforeReplace())) {
				this.#p.say(
					`Not reloaded from ${link.name}: the project's files stay as they are.`,
				);
				return;
			}
			if (link !== this.link) return;
			const { files: f, sigs } = await link.read();
			if (link !== this.link) return;
			this.dirty = new Set();
			this.#sigs = sigs;
			this.notice = null;
			await this.#host.replaceFiles(f);
			this.persist();
			this.#p.say(`Reloaded ${f.size} file(s) from ${link.name}.`);
		} catch (e) {
			this.notice = { kind: "error", message: (e as Error).message };
		}
	};

	/** Keeps the project's version of the files the folder changed. */
	keepProjectVersion = () => {
		const n = this.notice;
		if (n?.kind === "changed") {
			this.#sigs = n.sigs;
			// Files that were added outside the editor are left alone.
			this.dirty = new Set([
				...this.dirty,
				...n.paths.filter((p) => this.#p.files.has(p)),
			]);
			this.notice = null;
			this.persist();
		} else if (n?.kind === "conflict") {
			// Files that exist only in the folder are not deleted.
			this.markForWrite({ ...n.diff, onlyTheirs: [] });
			this.notice = null;
			// The folder's fingerprints are taken again so that the write
			// below is not mistaken for an outside change.
			const link = this.link;
			const id = this.#p.id;
			link?.scan().then((s) => {
				// Another folder or project since: these are not its fingerprints.
				if (link !== this.link || id !== this.#p.id) return;
				this.#sigs = s;
				this.persist();
			});
		}
	};

	/** Writes the changed files to the folder, one flush at a time. */
	flush = (): Promise<void> => {
		clearTimeout(this.#timer);
		this.#flushing = this.#flushing.then(this.write, this.write);
		return this.#flushing;
	};

	write = async () => {
		const link = this.link;
		// Writing over a folder that has changed under us would lose those
		// changes, so it waits for the user's answer to a notice.
		if (
			!link ||
			!this.dirty.size ||
			(this.notice && this.notice.kind !== "error")
		)
			return;
		const todo = [...this.dirty].map((p) => [p, this.#p.files.get(p)] as const);
		try {
			if ((await link.permission()) !== "granted") {
				this.notice = { kind: "permission" };
				return;
			}
			this.writing = true;
			const sigs = new Map(this.#sigs);
			for (const [p, d] of todo) {
				if (d) sigs.set(p, await link.write(p, d));
				else {
					await link.remove(p);
					sigs.delete(p);
				}
			}
			if (link !== this.link) return;
			this.#sigs = sigs;
			// A file edited again while it was being written stays pending.
			const rest = new Set(this.dirty);
			for (const [p, d] of todo) if (this.#p.files.get(p) === d) rest.delete(p);
			this.dirty = rest;
			if (this.notice?.kind === "error") this.notice = null;
			this.persist();
		} catch (e) {
			this.notice = { kind: "error", message: (e as Error).message };
		} finally {
			this.writing = false;
		}
	};

	/** Looks for changes made outside the editor. */
	check = async () => {
		const link = this.link;
		if (
			!link ||
			this.notice ||
			this.writing ||
			this.dirty.size ||
			document.visibilityState !== "visible"
		)
			return;
		const known = this.#sigs;
		try {
			if ((await link.permission()) !== "granted") {
				this.notice = { kind: "permission" };
				return;
			}
			const found = await findExternalChanges(link, this.#p.files, known);
			// Edited, written or switched while scanning: the next check sees it.
			if (
				!found ||
				link !== this.link ||
				known !== this.#sigs ||
				this.dirty.size
			)
				return;
			if (found.changed.length)
				this.notice = {
					kind: "changed",
					paths: found.changed,
					sigs: found.sigs,
				};
			else {
				this.#sigs = found.sigs;
				this.persist();
			}
		} catch {
			// A file may be half written (a git checkout): the next check tries again.
		}
	};
}
