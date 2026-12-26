// The reviewer's name: kept in this browser, written next to marks and comments.
import { stampNow } from "../qa";

const key = "yoshida.reviewer";

function stored(): string {
	try {
		return localStorage.getItem(key) ?? "";
	} catch {
		return "";
	}
}

export class Reviewer {
	name = $state(stored());

	set(name: string) {
		this.name = name.trim().slice(0, 60);
		try {
			if (this.name) localStorage.setItem(key, this.name);
			else localStorage.removeItem(key);
		} catch {
			// The name just is not remembered.
		}
	}

	/** What a new mark or comment records about who and when. */
	stamp() {
		return { ...(this.name ? { by: this.name } : {}), at: stampNow() };
	}
}
