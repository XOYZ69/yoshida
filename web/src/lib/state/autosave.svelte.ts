// Saving in this browser: every change is saved shortly after it happens. An
// example becomes a saved project on its first change.
import { hostWord } from "../desktop.ts";
import {
	listProjects,
	newProjectId,
	type ProjectMeta,
	persistStorage,
	saveProject,
	setLastProject,
} from "../store";

type Files = Map<string, Uint8Array>;

type Host = {
	readonly files: Files;
	readonly projectName: string;
	projectId: string | null;
	/** Whether a project without an id has changes worth keeping. */
	readonly changed: boolean;
	say: (status: string) => void;
};

export class Autosave {
	state = $state<"idle" | "unsaved" | "saving" | "saved" | "error">("idle");
	/** The projects kept in this browser. */
	projects = $state.raw<ProjectMeta[]>([]);
	/** The files object last written to this browser's storage. */
	#saved: Files | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#host: Host;

	constructor(host: Host) {
		this.#host = host;
		$effect(() => {
			const f = host.files;
			if (!f.size || f === this.#saved || (!host.projectId && !host.changed))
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
		const f = this.#host.files;
		if (!f.size || f === this.#saved) return;
		this.#host.projectId ??= newProjectId();
		const id = this.#host.projectId;
		this.state = "saving";
		try {
			await saveProject(id, this.#host.projectName, f);
			if (id !== this.#host.projectId) return;
			this.#saved = f;
			setLastProject(id);
			this.state = this.#host.files === f ? "saved" : "unsaved";
			await this.list();
			persistStorage();
		} catch (e) {
			this.state = "error";
			this.#host.say(
				`Could not save in ${hostWord()}: ${(e as Error).message}. Export the project as a .yoshida file to keep it.`,
			);
		}
	};

	async list() {
		this.projects = await listProjects();
	}

	/** Another project is shown: `saved` when it is already stored as it is. */
	opened(files: Files, saved: boolean, id: string | null) {
		this.#cancel();
		this.#saved = saved ? files : null;
		this.state = saved ? "saved" : id ? "unsaved" : "idle";
	}

	/** The next save writes even unchanged files (the project was renamed). */
	forget() {
		this.#saved = null;
	}

	/** No project is open. */
	closed() {
		this.#cancel();
		this.#saved = null;
		this.state = "idle";
	}
}
