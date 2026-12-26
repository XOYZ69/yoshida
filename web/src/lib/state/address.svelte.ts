// The place in the address bar (#/design/<set>/<card>?layer=<id>, see
// lib/place): a reload or a pasted address comes back to it, and the
// browser's back and forward buttons step through stage and set changes.
// Card steps and layer clicks replace the entry, so they do not flood the
// history. The hash never leaves the browser: it is not sent with requests
// and telemetry does not read it.
import { hashToPlace, type Place, placeToHash } from "../place";
import type { Project } from "./project.svelte";

export class Address {
	#project: Project;
	#go: (place: Place) => void;
	/** The place the page was opened at, until a project takes it. */
	#start: Place | null;
	/** Nothing is written until the first project shows its place. */
	ready = $state(false);
	/** What the last entry was written for: a change of these is a new entry. */
	#last: { project: string; stage: string; set: string } | null = null;
	/** Back or forward was used: the next write replaces. */
	#popped = false;
	/** A project was just opened: its first place replaces the entry. */
	#fresh = false;

	/**
	 * `go` moves the editor to a place read from the address bar; names it
	 * does not know stay where they are. Construct while a component is set
	 * up (it adds an effect).
	 */
	constructor(project: Project, go: (place: Place) => void) {
		this.#project = project;
		this.#go = go;
		const start = hashToPlace(location.hash);
		if (location.hash.length > 1) project.stage = start.stage;
		this.#start = start.set || start.card || start.layer || start.lang ? start : null;
		$effect(() => this.#write());
		$effect(() => {
			const back = () => this.#arrive();
			window.addEventListener("popstate", back);
			window.addEventListener("hashchange", back);
			return () => {
				window.removeEventListener("popstate", back);
				window.removeEventListener("hashchange", back);
			};
		});
	}

	/** The place the page was opened at, once: the first project opened takes it. */
	takeStart(): Place | null {
		const s = this.#start;
		this.#start = null;
		return s;
	}

	/**
	 * A project is being opened: nothing is written while it loads (its set
	 * and card are not known yet), and the first place it shows replaces the
	 * entry instead of adding one that Back would land on for nothing. Set
	 * `ready` once it shows its place.
	 */
	opening() {
		this.ready = false;
		this.#fresh = true;
	}

	/** Where the editor is now, as the address bar shows it. */
	get place(): Place {
		const p = this.#project;
		const layers = p.selectedLayers;
		// A component shown in a host: the card is the host's.
		const host = p.hostSet;
		return {
			stage: p.stage,
			set: p.setName || undefined,
			card: host ? p.hostCardInfo?.id : p.currentCard?.id,
			layer: layers.length === 1 ? layers[0] : undefined,
			host: host?.name,
			// Only the Translate stage shows a language.
			lang: p.stage === "translate" && p.lang ? p.lang : undefined,
		};
	}

	#write() {
		const place = this.place;
		const key = {
			project: this.#project.id ?? this.#project.name,
			stage: place.stage,
			// Another host is another entry too.
			set: `${place.set ?? ""}\u0000${place.host ?? ""}`,
		};
		if (!this.ready) return;
		const hash = placeToHash(place);
		const last = this.#last;
		this.#last = key;
		const fresh = this.#fresh;
		this.#fresh = false;
		if (hash === location.hash) return;
		// Another project starts its own history; back and forward only move.
		const push =
			!this.#popped &&
			!fresh &&
			!!last &&
			last.project === key.project &&
			(last.stage !== key.stage || last.set !== key.set);
		this.#popped = false;
		if (push) history.pushState(null, "", hash);
		else history.replaceState(history.state, "", hash);
	}

	#arrive() {
		if (!this.ready || location.hash === placeToHash(this.place)) return;
		this.#popped = true;
		this.#go(hashToPlace(location.hash));
		// After the editor has moved (or stayed, for names it does not know),
		// the address shows where it really is.
		queueMicrotask(() => {
			this.#popped = true;
			this.#write();
			this.#popped = false;
		});
	}
}
