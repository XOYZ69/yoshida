// What the search window keeps while it is closed or another stage is
// shown: the query, the matches left out of a replace and the folded files.
// Another project starts with the same query and nothing left out.
import { emptyQuery, type FileKind, type Query } from "./find.ts";

export class SearchUi {
	open = $state(false);
	query = $state<Query>(emptyQuery());
	/** Matches left out of "Replace selected": `path\0match key`. */
	excluded = $state.raw(new Set<string>());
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

	setOn(path: string, keys: readonly string[], on: boolean) {
		const next = new Set(this.excluded);
		for (const k of keys) {
			if (on) next.delete(`${path}\u0000${k}`);
			else next.add(`${path}\u0000${k}`);
		}
		this.excluded = next;
	}

	fold(path: string) {
		const next = new Set(this.folded);
		if (!next.delete(path)) next.add(path);
		this.folded = next;
	}

	/** Another project is shown. */
	reset() {
		this.excluded = new Set();
		this.folded = new Set();
	}
}
