// How much of the computer rendering may use (the "Performance" settings):
// what the choices are and what they come to. Plain functions, no state, so
// tests/budget.mjs can check them.

const MB = 2 ** 20;

/** The memory choices, in MB; 0 is Auto. */
export const MEMORY_CHOICES = [0, 512, 1024, 2048, 4096, 8192] as const;

/** Auto leaves the page a core and stops where more workers gain little. */
const AUTO_CORES = 8;
/**
 * In WebKit (Safari, the desktop app on Linux and macOS) Auto stops earlier:
 * with about 8 engines in one page a worker often falls back to slow code,
 * and one card then takes ten times as long as the rest together.
 */
const AUTO_CORES_WEBKIT = 4;
/** Whether this is WebKit; Chromium names it in its user agent too. */
export const isWebKit = (userAgent: string) =>
	/AppleWebKit\//.test(userAgent) && !/Chrome\//.test(userAgent);
/** The least a render worker takes: the engine, the designs and the fonts. */
const WORKER_MB = 64;

/** The cores to render on: the choice, at most what the computer has; 0 is Auto. */
export function coresFor(choice: number, available: number, webkit = false) {
	const n = Math.max(1, Math.floor(available) || 1);
	return choice > 0
		? Math.min(choice, n)
		: Math.max(1, Math.min(webkit ? AUTO_CORES_WEBKIT : AUTO_CORES, n - 1));
}

/**
 * The memory limit in MB: the choice; Auto takes a quarter of the
 * computer's (`deviceGb`, which only some browsers tell), 1 to 2 GB.
 */
export function memoryFor(choice: number, deviceGb?: number) {
	if (choice > 0) return choice;
	return deviceGb ? Math.max(1024, Math.min(2048, deviceGb * 256)) : 1024;
}

export type Budget = {
	/** Render workers beside the one of the preview; 0: everything on that one. */
	workers: number;
	/** Bytes the render workers may take together. */
	workerBytes: number;
	/** Bytes of card pictures kept by the Translate stage. */
	pictureBytes: number;
	/** Proxies kept by the Review stage. */
	proxies: number;
};

/** What `cores` and `memory` (MB) come to: an eighth of the memory is for pictures kept. */
export function budgetFor(cores: number, memory: number): Budget {
	const workerBytes = memory * MB * (7 / 8);
	return {
		// One core: no worker of its own, the preview's does everything.
		workers:
			cores <= 1
				? 0
				: Math.max(
						1,
						Math.min(cores, Math.floor(workerBytes / (WORKER_MB * MB))),
					),
		workerBytes,
		pictureBytes: (memory * MB) / 16,
		proxies: Math.max(200, Math.min(3000, Math.round(memory * 0.4))),
	};
}

/**
 * How many threads the renderer of the desktop app gets (it is a program of
 * its own, so its memory cannot be measured here): the cores, and fewer with
 * a memory limit below about 256 MB for each. 0 with both on Auto: its own choice.
 */
export function rendererThreads(
	cores: number,
	memory: number,
	available: number,
) {
	if (!cores && !memory) return 0;
	const n = cores > 0 ? Math.min(cores, available) : available;
	return Math.max(1, memory ? Math.min(n, Math.floor(memory / 256)) : n);
}

/** Every string in a card's values. */
function stringsIn(v: unknown, out: string[]) {
	if (typeof v === "string") {
		if (v.length > 2) out.push(v);
	} else if (Array.isArray(v)) for (const x of v) stringsIn(x, out);
	else if (v && typeof v === "object")
		for (const x of Object.values(v)) stringsIn(x, out);
}

/**
 * The files of `paths` a card with these values probably draws: those whose
 * path has one of its texts in it ("dragon" for `assets/{art}.png`). Only a
 * guess that saves drawing the card twice: the engine names what it misses.
 */
export function likelyFiles(values: unknown, paths: Iterable<string>) {
	const texts: string[] = [];
	stringsIn(values, texts);
	const out: string[] = [];
	if (texts.length)
		for (const p of paths) if (texts.some((t) => p.includes(t))) out.push(p);
	return out;
}
