// Undo and redo: each step is the files it changed, as they were before it.
import { bytesOf } from "../project";

/** The files one step changed, as they were before it (null: did not exist). */
export type Snapshot = { path: string; data: Uint8Array | null }[];

export class History {
	#undo = $state.raw<Snapshot[]>([]);
	#redo = $state.raw<Snapshot[]>([]);
	#lastKey = "";
	#lastPath = "";
	#lastTime = 0;
	#current: (path: string) => Snapshot[number];
	#write: (changes: Snapshot) => void;

	constructor(host: {
		/** The current state of a file. */
		current: (path: string) => Snapshot[number];
		/** Puts files back (null deletes). */
		write: (changes: Snapshot) => void;
	}) {
		this.#current = host.current;
		this.#write = host.write;
	}

	get canUndo() {
		return this.#undo.length > 0;
	}
	get canRedo() {
		return this.#redo.length > 0;
	}

	/**
	 * Remembers a file's text before a change. Changes with the same key in
	 * quick succession (typing, scrubbing, nudging) become one undo step, as
	 * long as they change the same file: the step keeps only that file.
	 * `before` is null for a file the change makes: undoing it removes it.
	 */
	record(path: string, before: string | null, key = "") {
		const now = performance.now();
		if (
			key &&
			key === this.#lastKey &&
			path === this.#lastPath &&
			now - this.#lastTime < 1500
		) {
			this.#lastTime = now;
			return;
		}
		this.#lastKey = key;
		this.#lastPath = path;
		this.#lastTime = now;
		this.#undo = [
			...this.#undo.slice(-199),
			[{ path, data: before === null ? null : bytesOf(before) }],
		];
		this.#redo = [];
	}

	/** One undo step for a change that touches several files. */
	recordMany(before: Snapshot) {
		this.#lastKey = "";
		this.#undo = [...this.#undo.slice(-199), before];
		this.#redo = [];
	}

	/** The next change starts a new step, even with the same key. */
	breakRun() {
		this.#lastKey = "";
	}

	/** Another project, or its files were replaced: nothing to undo. */
	reset() {
		this.#undo = [];
		this.#redo = [];
	}

	/** Puts the last step back; returns the files it changed. */
	undo(): string[] {
		const s = this.#undo.at(-1);
		if (!s) return [];
		this.#undo = this.#undo.slice(0, -1);
		this.#redo = [...this.#redo, s.map((f) => this.#current(f.path))];
		this.#lastKey = "";
		this.#write(s);
		return s.map((f) => f.path);
	}

	/** Does the last undone step again; returns the files it changed. */
	redo(): string[] {
		const s = this.#redo.at(-1);
		if (!s) return [];
		this.#redo = this.#redo.slice(0, -1);
		this.#undo = [...this.#undo, s.map((f) => this.#current(f.path))];
		this.#lastKey = "";
		this.#write(s);
		return s.map((f) => f.path);
	}
}
