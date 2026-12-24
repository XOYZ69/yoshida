// What the browser keeps for draft translations: which strings of a project
// are drafts nobody accepted yet, the API key of the service, and the
// addresses the user agreed to send texts to. None of it is a project file;
// the key is also in no backup and no snapshot.
import type { StringEntry } from "../engine";
import type { Project } from "../state/project.svelte";
import { loadPref, savePref } from "../ui/drag";
import {
	type DraftMarks,
	fingerprint,
	readEndpoint,
	readMarks,
} from "./drafts";
import { entryPointer } from "./strings";

// ------------------------------------------------------------ marks

const marksKey = (project: string) => `yoshida.drafts:${project}`;

/** The marks kept for a project; `{}` without. */
export function loadMarks(project: string): DraftMarks {
	try {
		return readMarks(
			JSON.parse(localStorage.getItem(marksKey(project)) ?? "{}"),
		);
	} catch {
		return {};
	}
}

/** Keeps a project's marks; false when the browser refuses. */
export function saveMarks(project: string, marks: DraftMarks): boolean {
	try {
		if (Object.keys(marks).length)
			localStorage.setItem(marksKey(project), JSON.stringify(marks));
		else localStorage.removeItem(marksKey(project));
		return true;
	} catch {
		return false;
	}
}

type Place = Pick<StringEntry, "kind" | "file" | "card" | "key">;

/** The strings of the open project that are drafts. */
export class Drafts {
	#marks = $state.raw<DraftMarks>({});
	/** The key `#marks` belongs to; state, so that `sync` runs again after a `reset`, also for the same project. */
	#for = $state("");
	#project: Project;

	constructor(project: Project) {
		this.#project = project;
	}

	/** Reads the open project's marks when it is another one, or got an id (its first save). */
	sync() {
		const key = this.#project.id ?? `name:${this.#project.name}`;
		if (key === this.#for) return;
		const was = this.#for;
		this.#for = key;
		if (!was) this.#marks = loadMarks(key);
		else {
			// The same project under a new key: reset() is between two projects.
			saveMarks(was, {});
			saveMarks(key, this.#marks);
		}
	}

	/** Another project (or none). */
	reset() {
		this.#for = "";
		this.#marks = {};
	}

	/** Whether `text`, the string at a place, is a draft as it came. */
	is(lang: string, e: Place, text: string | null): boolean {
		const marks = this.#marks[lang];
		if (!marks || text === null) return false;
		const mark = marks[entryPointer(e)];
		return mark !== undefined && mark === fingerprint(text);
	}

	/** Marks strings as drafts, or with null ends it. Returns false when it is not kept for the next visit. */
	mark(
		lang: string,
		changes: readonly { entry: Place; draft: string | null }[],
	): boolean {
		this.sync();
		const marks = { ...this.#marks[lang] };
		for (const { entry, draft } of changes)
			if (draft === null) delete marks[entryPointer(entry)];
			else marks[entryPointer(entry)] = fingerprint(draft);
		const next = { ...this.#marks, [lang]: marks };
		if (!Object.keys(marks).length) delete next[lang];
		this.#marks = next;
		return saveMarks(this.#for, next);
	}
}

// ------------------------------------------------------------ the API key

const KEY = "yoshida.drafts-key";

/**
 * The API key, tied to the server it was typed for: another server never
 * gets it. In memory until the page closes, and in the browser's storage
 * only with "remember".
 */
class ApiKey {
	#key = $state("");
	#origin = $state("");
	#remember = $state(false);

	constructor() {
		const { origin, key } = loadPref(KEY, { origin: "", key: "" });
		if (typeof origin !== "string" || typeof key !== "string") return;
		if (!origin || !key) return;
		this.#origin = origin;
		this.#key = key;
		this.#remember = true;
	}

	/** The key for an address (`readEndpoint`'s url); "" when it was typed for another server. */
	for(url: string): string {
		return url && new URL(url).origin === this.#origin ? this.#key : "";
	}

	get remember() {
		return this.#remember;
	}

	set(url: string, key: string) {
		this.#key = url ? key.trim() : "";
		this.#origin = url && this.#key ? new URL(url).origin : "";
		this.#save();
	}

	setRemember(on: boolean) {
		this.#remember = on;
		this.#save();
	}

	#save() {
		if (this.#remember && this.#key)
			savePref(KEY, { origin: this.#origin, key: this.#key });
		else
			try {
				localStorage.removeItem(KEY);
			} catch {
				// Nothing was stored.
			}
	}
}

export const apiKey = new ApiKey();

/** Another address was set: a key typed for another server is forgotten. True when one was. */
export function addressChanged(before: string, after: string): boolean {
	const had = apiKey.for(readEndpoint(before).url);
	if (!had || apiKey.for(readEndpoint(after).url)) return false;
	apiKey.set("", "");
	return true;
}

// ------------------------------------------------------------ the question before the first use

const ALLOWED = "yoshida.drafts-allowed";

const allowedUrls = () => {
	const { urls } = loadPref(ALLOWED, { urls: [] as string[] });
	return Array.isArray(urls) ? urls : [];
};

/** Whether the user agreed to send texts to this address. */
export const isAllowed = (url: string) => allowedUrls().includes(url);

export const allow = (url: string) =>
	savePref(ALLOWED, { urls: [...new Set([...allowedUrls(), url])] });
