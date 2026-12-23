// Backups as files: a project's backup is its project file (.yoshida, see
// projectZip), so it opens with "Open project file" and unpacks into a
// folder the CLI reads. Reviews are in qa.json, a project file like any
// other. What only this browser has (pictures of approved cards for the
// before/after diff, and watch strip pins) can go along in
// `.yoshida/editor/`, the folder for caches that the CLI and the editor
// never read as project files:
//
//   <project>/.yoshida/editor/backup.json        what follows, as JSON
//   <project>/.yoshida/editor/approved/<n>.webp  one picture per approval
//
// All projects of this browser back up as one zip of .yoshida files.
import { unzipSync, type Zippable, zipSync } from "fflate";
import { EDITOR_DATA_DIR, type Files, readZip, slug } from "../project.ts";
import { type DraftMarks, readMarks } from "../translate/drafts.ts";

/** A picture of an approved card as a backup carries it (approved.ts, ApprovedPicture). */
export type PictureData = {
	hash: string;
	set: string;
	id: string;
	values: Record<string, unknown>;
	print: string;
	/** Approved in a target language: which, and the card's texts in it. */
	lang?: string;
	texts?: Record<string, unknown>;
	width: number;
	height: number;
	scale: number;
	at: number;
	type: string;
	bytes: Uint8Array;
};

export type BrowserData = {
	/** Watch strip pins by set name. */
	pins: Record<string, string[]>;
	pictures: PictureData[];
	/** Which strings are draft translations nobody accepted yet. */
	drafts?: DraftMarks;
};

type BackupJson = {
	format: 1;
	kind: "yoshida-editor-data";
	made: string;
	pins: Record<string, string[]>;
	pictures: (Omit<PictureData, "bytes"> & { file: string })[];
	drafts?: DraftMarks;
};

const extOf = (type: string) =>
	type === "image/png" ? "png" : type === "image/jpeg" ? "jpg" : "webp";

/** Already compressed: stored as they are. */
const stored = (p: string) => /\.(png|jpe?g|gif|webp|yoshida|zip)$/i.test(p);

const hasDrafts = (d: BrowserData) => Object.keys(d.drafts ?? {}).length > 0;

/** The files of the editor data, by their path below `.yoshida/editor/`. */
export function browserDataFiles(data: BrowserData, now = new Date()): Files {
	const out: Files = new Map();
	const json: BackupJson = {
		format: 1,
		kind: "yoshida-editor-data",
		made: now.toISOString(),
		pins: data.pins,
		pictures: data.pictures.map(({ bytes, ...p }, i) => {
			const file = `approved/${i + 1}.${extOf(p.type)}`;
			out.set(file, bytes);
			return { ...p, file };
		}),
	};
	if (hasDrafts(data)) json.drafts = data.drafts;
	out.set(
		"backup.json",
		new TextEncoder().encode(`${JSON.stringify(json, null, 1)}\n`),
	);
	return out;
}

/** Reads the editor data of a backup (filesFromZip's `editor`); null when it has none. */
export function readBrowserData(
	editor: ReadonlyMap<string, Uint8Array>,
): BrowserData | null {
	const j = editor.get("backup.json");
	if (!j) return null;
	let doc: BackupJson;
	try {
		doc = JSON.parse(new TextDecoder().decode(j));
	} catch {
		return null;
	}
	if (doc?.kind !== "yoshida-editor-data") return null;
	const pins: Record<string, string[]> = {};
	if (doc.pins && typeof doc.pins === "object")
		for (const [k, v] of Object.entries(doc.pins))
			if (Array.isArray(v)) pins[k] = v.filter((x) => typeof x === "string");
	const pictures: PictureData[] = [];
	for (const p of Array.isArray(doc.pictures) ? doc.pictures : []) {
		const bytes = typeof p?.file === "string" ? editor.get(p.file) : undefined;
		if (!bytes || typeof p.hash !== "string" || !p.hash) continue;
		const { file: _file, ...rest } = p;
		pictures.push({ ...rest, bytes });
	}
	const drafts = readMarks(doc.drafts);
	return {
		pins,
		pictures,
		...(Object.keys(drafts).length ? { drafts } : {}),
	};
}

/** A project file with the project's files and, when given, what only this browser has. */
export function backupZip(
	name: string,
	files: Files,
	browser?: BrowserData | null,
): Uint8Array {
	const out: Zippable = {};
	const root = slug(name);
	for (const [p, d] of files)
		out[`${root}/${p}`] = stored(p) ? [d, { level: 0 }] : d;
	if (
		browser &&
		(browser.pictures.length ||
			Object.keys(browser.pins).length ||
			hasDrafts(browser))
	)
		for (const [p, d] of browserDataFiles(browser))
			out[`${root}/${EDITOR_DATA_DIR}${p}`] = stored(p) ? [d, { level: 0 }] : d;
	return zipSync(out, { level: 6 });
}

/** File names of `<stem>.yoshida` entries that do not clash in one archive. */
export function uniqueNames(names: readonly string[]): string[] {
	const used = new Set<string>();
	return names.map((n) => {
		const stem = slug(n);
		let name = `${stem}.yoshida`;
		for (let k = 2; used.has(name); k++) name = `${stem}-${k}.yoshida`;
		used.add(name);
		return name;
	});
}

/** Many project files (name, bytes) as one zip, with an index of what is in it. */
export function projectsZip(
	list: readonly { name: string; data: Uint8Array; updated: number }[],
	now = new Date(),
): Uint8Array {
	const names = uniqueNames(list.map((p) => p.name));
	const out: Zippable = {};
	list.forEach((p, i) => {
		out[names[i]] = [p.data, { level: 0 }];
	});
	out["index.json"] = new TextEncoder().encode(
		`${JSON.stringify(
			{
				format: 1,
				kind: "yoshida-projects",
				made: now.toISOString(),
				projects: list.map((p, i) => ({
					file: names[i],
					name: p.name,
					updated: new Date(p.updated).toISOString(),
				})),
			},
			null,
			1,
		)}\n`,
	);
	return zipSync(out);
}

/**
 * The project files in a zip of many (as projectsZip writes it), with their
 * names from its index; null when the zip is a single project.
 */
export function projectsInZip(
	data: Uint8Array,
): { name: string; data: Uint8Array }[] | null {
	const names: string[] = [];
	unzipSync(data, {
		filter: (f) => {
			names.push(f.name);
			return false;
		},
	});
	const files = names.filter((n) => !n.endsWith("/"));
	const inner = files.filter((n) => /\.yoshida$/i.test(n) && !n.includes("/"));
	if (
		!inner.length ||
		files.some((n) => n !== "index.json" && !inner.includes(n))
	)
		return null;
	// Names checked and sizes bounded before anything is unpacked.
	const all = readZip(data);
	const titles = new Map<string, string>();
	try {
		const idx = JSON.parse(new TextDecoder().decode(all["index.json"]));
		// From elsewhere: only a string name for a string file counts.
		for (const p of Array.isArray(idx?.projects) ? idx.projects : [])
			if (
				typeof p?.file === "string" &&
				typeof p?.name === "string" &&
				p.name.trim()
			)
				titles.set(p.file, p.name.slice(0, 200));
	} catch {
		// No index: names from the files.
	}
	return inner.map((n) => ({
		name: titles.get(n) ?? n.replace(/\.yoshida$/i, ""),
		data: all[n],
	}));
}

/** A file name for a backup made now: `<stem>-backup-2026-12-23.yoshida`. */
export function backupName(
	stem: string,
	now = new Date(),
	ext = ".yoshida",
): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${slug(stem)}-backup-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}${ext}`;
}
