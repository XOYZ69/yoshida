// Saving in this browser: every change is saved shortly after it happens. An
// example becomes a saved project on its first change.
import { hostWord } from "../desktop.ts";
import type { Files } from "../project";
import {
	listProjects,
	newProjectId,
	type ProjectMeta,
	persistStorage,
	saveProject,
	setLastProject,
} from "../store";
import type { Project } from "./project.svelte";

export class Autosave {
	state = $state<"idle" | "unsaved" | "saving" | "saved" | "error">("idle");
	/** The projects kept in this browser. */
	projects = $state.raw<ProjectMeta[]>([]);
	/** The files object last written to this browser's storage. */
	#saved: Files | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#p: Project;

	constructor(project: Project) {
		this.#p = project;
		$effect(() => {
			const f = project.files;
			// An example is kept once it is changed.
			if (!f.size || f === this.#saved || (!project.id && !project.edited))
				return;
			this.state = "unsaved";
			this.#cancel();
			this.#timer = setTimeout(this.save, 600);
		});
	}

	#cancel() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	/** Saves a change still waiting for its turn, before the project is left. */
	async flush() {
		if (this.#timer !== undefined) await this.save();
	}

	save = async () => {
		this.#cancel();
		const f = this.#p.files;
		if (!f.size || f === this.#saved) return;
		this.#p.id ??= newProjectId();
		const id = this.#p.id;
		this.state = "saving";
		try {
			await saveProject(id, this.#p.name, f);
			if (id !== this.#p.id) return;
			this.#saved = f;
			setLastProject(id);
			this.state = this.#p.files === f ? "saved" : "unsaved";
			await this.list();
			persistStorage();
		} catch (e) {
			this.state = "error";
			this.#p.say(
				`Could not save in ${hostWord()}: ${(e as Error).message}. Export the project as a .yoshida file to keep it.`,
			);
		}
	};

	async list() {
		this.projects = await listProjects();
	}

	/**
	 * Another project (or none) is shown: `saved` when it is already stored
	 * as it is. Called after the project store has switched.
	 */
	reset(saved = false) {
		this.#cancel();
		this.#saved = saved ? this.#p.files : null;
		this.state = saved ? "saved" : this.#p.id ? "unsaved" : "idle";
	}

	/** Stops saving the open project: it is being deleted. */
	stop() {
		this.#cancel();
		this.#saved = null;
		this.state = "idle";
	}

	/** The next save writes even unchanged files (the project was renamed). */
	forget() {
		this.#saved = null;
	}
}
