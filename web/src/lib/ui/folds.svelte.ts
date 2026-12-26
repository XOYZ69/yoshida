// Which sections of a panel are folded shut. With a name, remembered in
// this browser.
import { savePref } from "./drag";

export class Folds {
	#shut = $state.raw(new Set<string>());
	readonly #key: string | null;

	constructor(name?: string) {
		this.#key = name ? `yoshida.folds.${name}` : null;
		if (!this.#key) return;
		try {
			const v = JSON.parse(localStorage.getItem(this.#key) ?? "[]");
			if (Array.isArray(v)) this.#shut = new Set(v.map(String));
		} catch {
			// Unreadable or blocked: everything is open.
		}
	}

	#put(next: Set<string>) {
		this.#shut = next;
		if (this.#key) savePref(this.#key, [...next]);
	}

	shut(id: string) {
		return this.#shut.has(id);
	}
	toggle(id: string) {
		const next = new Set(this.#shut);
		if (!next.delete(id)) next.add(id);
		this.#put(next);
	}
	/** Opens one section, such as the one a link leads to. */
	open(id: string) {
		if (this.#shut.has(id)) this.toggle(id);
	}
	collapse(ids: Iterable<string>) {
		this.#put(new Set([...this.#shut, ...ids]));
	}
	expand(ids: Iterable<string>) {
		const next = new Set(this.#shut);
		for (const id of ids) next.delete(id);
		this.#put(next);
	}
}
