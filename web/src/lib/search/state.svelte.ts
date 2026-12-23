// What the search window keeps while it is closed or another stage is
// shown: the query, the matches left out of a replace and the folded files.
// Another project starts with the same query and nothing left out.
//
// A match is known by its offset and text, so a left-out match holds only
// for the file as it was when it was unticked: each file with left-out
// matches keeps those bytes (excludedAt). Replace selected is refused while
// such a file changed since (an edit, an undo, a reload), and the window then
// leaves all of its matches out until they are ticked again, rather than
// another match at that offset being left out, or this one replaced.
import { changedSince, emptyQuery, type FileKind, type Query } from "./find.ts";

export class SearchUi {
	open = $state(false);
	query = $state<Query>(emptyQuery());
	/** Matches left out of "Replace selected": `path\0match key`. */
	excluded = $state.raw(new Set<string>());
	/** The bytes of each file with left-out matches, when they were left out. */
	excludedAt = new Map<string, Uint8Array>();
	/** Files whose matches are folded away. */
	folded = $state.raw(new Set<string>());
	/** Changes when the window should take the focus (opened again with the key). */
	focusAsk = $state(0);

	show(text?: string) {
		if (text) this.query = { ...this.query, text };
		this.open = true;
		this.focusAsk++;
	}

	close = () => {
		this.open = false;
	};

	set(patch: Partial<Query>) {
		this.query = { ...this.query, ...patch };
	}

	toggleKind(k: FileKind) {
		const has = this.query.kinds.includes(k);
		this.set({
			kinds: has
				? this.query.kinds.filter((x) => x !== k)
				: [...this.query.kinds, k],
		});
	}

	isOn = (path: string, key: string) =>
		!this.excluded.has(`${path}\u0000${key}`);

	/** Ticks or unticks matches of `path`, whose bytes are `bytes` now. */
	setOn(
		path: string,
		keys: readonly string[],
		on: boolean,
		bytes?: Uint8Array,
	) {
		// Left out against other bytes: those no longer hold.
		if (bytes && this.staleIn(new Map([[path, bytes]])).includes(path))
			this.drop([path]);
		const next = new Set(this.excluded);
		for (const k of keys) {
			if (on) next.delete(`${path}\u0000${k}`);
			else next.add(`${path}\u0000${k}`);
		}
		this.excluded = next;
		const prefix = `${path}\u0000`;
		if (![...next].some((k) => k.startsWith(prefix)))
			this.excludedAt.delete(path);
		else if (bytes && !on) this.excludedAt.set(path, bytes);
	}

	/** Files with left-out matches that changed since they were left out. */
	staleIn(files: ReadonlyMap<string, Uint8Array>): string[] {
		return changedSince(this.excludedAt, files);
	}

	/** Forgets the left-out matches of `paths`: they are ticked again. */
	drop(paths: readonly string[]) {
		if (!paths.length) return;
		const gone = new Set(paths);
		this.excluded = new Set(
			[...this.excluded].filter((k) => !gone.has(k.split("\u0000")[0])),
		);
		for (const p of paths) this.excludedAt.delete(p);
	}

	fold(path: string) {
		const next = new Set(this.folded);
		if (!next.delete(path)) next.add(path);
		this.folded = next;
	}

	/** Folds these files and opens every other. */
	foldAll(paths: string[]) {
		this.folded = new Set(paths);
	}

	/** Another project is shown. */
	reset() {
		this.excluded = new Set();
		this.excludedAt = new Map();
		this.folded = new Set();
	}
}
