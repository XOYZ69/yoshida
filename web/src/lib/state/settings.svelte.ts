// The project settings window: what it edits in yoshida.json.
import {
	MANIFEST,
	textOf,
	UTC_OFFSET_LIMIT,
	utcOffsetOf,
	withUtcOffset,
} from "../project";
import type { Project } from "./project.svelte";

type Host = {
	readonly project: Project;
	write: (path: string, text: string) => Promise<void>;
};

export class ProjectSettings {
	open = $state(false);
	offsetText = $state("");
	offsetError = $state("");
	#host: Host;

	constructor(host: Host) {
		this.#host = host;
	}

	#manifest() {
		const d = this.#host.project.files.get(MANIFEST);
		return d ? textOf(d) : undefined;
	}

	show = () => {
		this.offsetText = String(utcOffsetOf(this.#manifest()));
		this.offsetError = "";
		this.open = true;
	};

	/** Writes utc_offset into yoshida.json (left out when 0). */
	async setUtcOffset(hours: number) {
		const before = this.#manifest();
		// No manifest and no offset: nothing to write.
		if (before === undefined && hours === 0) return;
		try {
			const text = withUtcOffset(before, hours);
			this.offsetError = "";
			this.offsetText = hours ? String(hours) : "";
			await this.#host.write(MANIFEST, text);
			this.#host.project.say(
				hours
					? `UTC offset set to ${hours} hours.`
					: "UTC offset removed (0 hours).",
			);
		} catch (e) {
			this.offsetError = `Could not update ${MANIFEST}: ${(e as Error).message}`;
		}
	}

	/** Returns false, with the error shown, when raw is not a usable offset. */
	offsetEntered(raw: string): boolean {
		const t = raw.trim();
		const v = t === "" ? 0 : Number(t);
		if (!Number.isFinite(v) || Math.abs(v) > UTC_OFFSET_LIMIT) {
			this.offsetError = `Enter a number from -${UTC_OFFSET_LIMIT} to ${UTC_OFFSET_LIMIT}.`;
			return false;
		}
		this.setUtcOffset(v);
		return true;
	}
}
