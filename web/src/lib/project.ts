// Project files in the browser: loading examples and folders, project files,
// card data edits written back into JSON or CSV, and the formatter. Folders
// on disk are in lib/folder/.

import { unzipSync, type Zippable, zipSync } from "fflate";

export type Files = Map<string, Uint8Array>;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Decoded text by file content: the editor reads the same files again on every change. */
const decoded = new WeakMap<Uint8Array, string>();
export function textOf(b: Uint8Array): string {
	let t = decoded.get(b);
	if (t === undefined) {
		t = dec.decode(b);
		decoded.set(b, t);
	}
	return t;
}
export const bytesOf = (s: string) => enc.encode(s);

export function isText(path: string) {
	return /\.(json|csv|md|txt)$/i.test(path);
}

export function isImage(path: string) {
	return /\.(png|jpe?g|gif|bmp|webp)$/i.test(path);
}

/** A file the browser can show as a picture: an image or an SVG file. */
export function isPicture(path: string) {
	return isImage(path) || /\.svg$/i.test(path);
}

/**
 * An object URL that shows a picture file. The browser recognises the pixel
 * formats by their first bytes, but draws an SVG only when told its type.
 */
export function pictureUrl(path: string, data: Uint8Array) {
	const type = /\.svg$/i.test(path) ? "image/svg+xml" : "";
	return URL.createObjectURL(new Blob([data as BlobPart], { type }));
}

/** Folders that are not part of a project when reading one from disk. */
export const skipDirs = new Set([".git", ".yoshida", "node_modules", "out"]);

export type Example = { name: string; title: string; files: string[] };

export async function listExamples(): Promise<Example[]> {
	try {
		const res = await fetch("examples/index.json");
		return res.ok ? await res.json() : [];
	} catch {
		return [];
	}
}

export async function loadExample(ex: Example): Promise<Files> {
	const files: Files = new Map();
	await Promise.all(
		ex.files.map(async (f) => {
			const res = await fetch(
				`examples/${ex.name}/${f.split("/").map(encodeURIComponent).join("/")}`,
			);
			if (res.ok) files.set(f, new Uint8Array(await res.arrayBuffer()));
		}),
	);
	return files;
}

/** From an <input type="file" webkitdirectory> selection. */
export async function filesFromInput(
	list: FileList | File[],
): Promise<{ name: string; files: Files }> {
	const files: Files = new Map();
	let name = "project";
	for (const f of Array.from(list)) {
		const parts = (f.webkitRelativePath || f.name).split("/");
		if (parts.length > 1) name = parts[0];
		const rel = parts.length > 1 ? parts.slice(1) : parts;
		// Folders the CLI skips; a file of that name stays.
		if (rel.slice(0, -1).some((p) => skipDirs.has(p))) continue;
		files.set(rel.join("/"), new Uint8Array(await f.arrayBuffer()));
	}
	return { name, files };
}

export function download(
	name: string,
	data: Uint8Array | Blob,
	type = "application/octet-stream",
) {
	const blob =
		data instanceof Blob ? data : new Blob([data as BlobPart], { type });
	const a = document.createElement("a");
	a.href = URL.createObjectURL(blob);
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------------------------------------------------------------- formatter

/**
 * Canonical JSON layout (docs: site/content/docs/formatting-and-schemas.md):
 * 2 spaces, LF, trailing newline, and objects or arrays of scalars on one
 * line when they fit in 100 columns. Key order is kept as written.
 */
export function formatJson(value: unknown): string {
	return `${fmt(value, 0)}\n`;
}

function isScalar(v: unknown) {
	return v === null || typeof v !== "object";
}

function oneLine(v: unknown): string | null {
	if (isScalar(v)) return JSON.stringify(v);
	if (Array.isArray(v)) {
		if (!v.every((x) => isScalar(x) || (Array.isArray(x) && x.every(isScalar))))
			return null;
		return `[${v.map((x) => oneLine(x)).join(", ")}]`;
	}
	const entries = Object.entries(v as object);
	if (!entries.every(([, x]) => isScalar(x))) return null;
	if (entries.length === 0) return "{}";
	return `{ ${entries.map(([k, x]) => `${JSON.stringify(k)}: ${JSON.stringify(x)}`).join(", ")} }`;
}

function fmt(v: unknown, indent: number, keyLen = 0): string {
	if (isScalar(v)) return JSON.stringify(v);
	const line = oneLine(v);
	if (line !== null && indent * 2 + keyLen + line.length <= 100) return line;
	const pad = "  ".repeat(indent + 1);
	const end = "  ".repeat(indent);
	if (Array.isArray(v)) {
		if (v.length === 0) return "[]";
		return `[\n${v.map((x) => pad + fmt(x, indent + 1)).join(",\n")}\n${end}]`;
	}
	const entries = Object.entries(v as object);
	if (entries.length === 0) return "{}";
	return `{\n${entries
		.map(([k, x]) => {
			const key = `${JSON.stringify(k)}: `;
			return pad + key + fmt(x, indent + 1, key.length);
		})
		.join(",\n")}\n${end}}`;
}

// ---------------------------------------------------------------- CSV

export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let i = 0;
	let quoted = false;
	if (text.startsWith("﻿")) i = 1;
	for (; i < text.length; i++) {
		const ch = text[i];
		if (quoted) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					cell += '"';
					i++;
				} else quoted = false;
			} else cell += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ",") {
			row.push(cell);
			cell = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && text[i + 1] === "\n") i++;
			row.push(cell);
			cell = "";
			if (!(row.length === 1 && row[0] === "")) rows.push(row);
			row = [];
		} else cell += ch;
	}
	if (cell !== "" || row.length) {
		row.push(cell);
		rows.push(row);
	}
	return rows;
}

/**
 * A card data file's CSV as the core reads it (src/core/project.zig,
 * parseCsv): RFC 4180, a quote only at the start of a cell. Throws where the
 * core reports [1202], so a file it cannot read is never rewritten from a
 * guess. `crlf`: the first record ends with "\r\n" (a break inside a quoted
 * cell does not count).
 */
export function parseCardsCsv(text: string): {
	rows: string[][];
	crlf: boolean;
} {
	const rows: string[][] = [];
	const n = text.length;
	let i = text.startsWith("﻿") ? 1 : 0;
	let crlf: boolean | null = null;
	const fail = (at: number, msg: string): never => {
		let line = 1;
		for (
			let k = text.indexOf("\n");
			k >= 0 && k < at;
			k = text.indexOf("\n", k + 1)
		)
			line++;
		throw new Error(`line ${line}: ${msg}`);
	};
	const hint = "; quote the whole field and double inner quotes";
	if (i >= n) return { rows, crlf: false };
	let row: string[] = [];
	for (;;) {
		const start = i;
		let cell = "";
		if (text[i] === '"') {
			i++;
			for (;;) {
				const q = text.indexOf('"', i);
				if (q < 0) fail(start, "unterminated quoted field");
				cell += text.slice(i, q);
				if (text[q + 1] === '"') {
					cell += '"';
					i = q + 2;
					continue;
				}
				i = q + 1;
				break;
			}
			const ch = text[i];
			if (i < n && ch !== "," && ch !== "\n" && ch !== "\r")
				fail(i, `unexpected character after a quoted field${hint}`);
		} else {
			for (; i < n; i++) {
				const ch = text[i];
				if (ch === "," || ch === "\n" || ch === "\r") break;
				if (ch === '"') fail(i, `quote inside an unquoted field${hint}`);
			}
			cell = text.slice(start, i);
		}
		row.push(cell);
		if (text[i] === ",") {
			i++;
			continue;
		}
		let end = "";
		if (text[i] === "\r") {
			i++;
			end = "\r";
		}
		if (text[i] === "\n") {
			i++;
			end += "\n";
		}
		if (crlf === null && end) crlf = end === "\r\n";
		if (!(row.length === 1 && row[0] === "")) rows.push(row);
		row = [];
		if (i >= n) break;
	}
	return { rows, crlf: !!crlf };
}

/** A CSV header name as the core reads it: spaces (only) around it do not count. */
export const csvName = (h: string) => h.replace(/^ +| +$/g, "");

export function writeCsv(rows: string[][]): string {
	const q = (s: string) =>
		/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
	return `${rows.map((r) => r.map(q).join(",")).join("\n")}\n`;
}

/** Reading and writing a card file's CSV for the design's renames: strict, as the core reads it. */
export const cardsCsv = {
	parse: (t: string) => parseCardsCsv(t).rows,
	write: writeCsv,
};

// ---------------------------------------------------------------- card edits

/**
 * Sets (or with `undefined`, clears) a param of card `index` in a card data
 * file and returns the new file text.
 */
export function setCardValue(
	path: string,
	text: string,
	index: number,
	param: string,
	value: unknown,
): string {
	if (path.endsWith(".csv")) {
		const rows = parseCardsCsv(text).rows;
		let col = rows[0].findIndex((h) => csvName(h) === param);
		if (col < 0) {
			if (value === undefined) return text;
			rows[0].push(param);
			for (const r of rows.slice(1)) r.push("");
			col = rows[0].length - 1;
		}
		const row = rows[index + 1];
		row[col] =
			value === undefined
				? ""
				: typeof value === "object"
					? JSON.stringify(value)
					: String(value);
		return writeCsv(rows);
	}
	const doc = JSON.parse(text);
	const card = doc.cards[index];
	if (value === undefined) delete card[param];
	else card[param] = value;
	return formatJson(doc);
}

// ---------------------------------------------------------------- card list edits

export type CardListOp =
	| { op: "add"; after: number }
	| { op: "duplicate"; index: number }
	| { op: "delete"; index: number }
	| { op: "move"; index: number; to: number }
	| { op: "rename"; index: number; id: string };

export const cardIdRe = /^[A-Za-z0-9._-]+$/;

function freeId(taken: Set<string>, base: string) {
	if (!taken.has(base)) return base;
	const stem = base.replace(/_copy\d*$/, "");
	for (let n = 1; ; n++) {
		const id = `${stem}_copy${n === 1 ? "" : n}`;
		if (!taken.has(id)) return id;
	}
}

function newCardId(taken: Set<string>) {
	for (let n = taken.size + 1; ; n++) {
		const id = String(n).padStart(3, "0");
		if (!taken.has(id)) return id;
	}
}

/**
 * Adds, copies, removes, moves or renames a card in a card data file.
 * `ids` are the cards' current ids (explicit or default). Returns the new
 * text and the index of the card to show afterwards.
 */
export function editCardList(
	path: string,
	text: string,
	op: CardListOp,
	ids: string[],
): { text: string; index: number } {
	const taken = new Set(ids);
	const csv = path.endsWith(".csv");
	let rows: string[][] = [];
	let cards: unknown[] = [];
	let doc: Record<string, unknown> = {};
	if (csv) {
		rows = parseCardsCsv(text).rows;
		if (!rows.length) rows = [["id"]];
		if (!rows[0].some((h) => csvName(h) === "id")) {
			rows[0].unshift("id");
			for (const r of rows.slice(1)) r.unshift("");
		}
	} else {
		doc = JSON.parse(text);
		if (!Array.isArray(doc.cards)) doc.cards = [];
		cards = doc.cards as unknown[];
	}
	const idCol = csv ? rows[0].findIndex((h) => csvName(h) === "id") : -1;
	const count = csv ? rows.length - 1 : cards.length;
	let index = 0;

	switch (op.op) {
		case "add": {
			const id = newCardId(taken);
			index = Math.min(op.after + 1, count);
			if (csv) {
				const row = rows[0].map(() => "");
				row[idCol] = id;
				rows.splice(index + 1, 0, row);
			} else cards.splice(index, 0, { id });
			break;
		}
		case "duplicate": {
			const id = freeId(taken, ids[op.index] ?? "card");
			index = op.index + 1;
			if (csv) {
				const row = [...rows[op.index + 1]];
				row[idCol] = id;
				rows.splice(index + 1, 0, row);
			} else {
				const src = cards[op.index];
				const copy =
					src && typeof src === "object" ? JSON.parse(JSON.stringify(src)) : {};
				cards.splice(index, 0, {
					id,
					...Object.fromEntries(
						Object.entries(copy).filter(([k]) => k !== "id"),
					),
				});
			}
			break;
		}
		case "delete": {
			if (csv) rows.splice(op.index + 1, 1);
			else cards.splice(op.index, 1);
			index = Math.max(0, Math.min(op.index, count - 2));
			break;
		}
		case "move": {
			const to = Math.max(0, Math.min(op.to, count - 1));
			if (csv) rows.splice(to + 1, 0, ...rows.splice(op.index + 1, 1));
			else cards.splice(to, 0, ...cards.splice(op.index, 1));
			index = to;
			break;
		}
		case "rename": {
			index = op.index;
			if (csv) rows[op.index + 1][idCol] = op.id;
			else {
				const c = cards[op.index];
				const rest =
					c && typeof c === "object"
						? Object.entries(c).filter(([k]) => k !== "id")
						: [];
				cards[op.index] = { id: op.id, ...Object.fromEntries(rest) };
			}
			break;
		}
	}
	return { text: csv ? writeCsv(rows) : formatJson(doc), index };
}

// ---------------------------------------------------------------- new projects

/** A small starting design: one background, a title and a param. */
export function blankDesign(name: string): string {
	return formatJson({
		format: 1,
		name,
		canvas: { width: 750, height: 1050, background: "#F4F1EA" },
		params: {
			title: { type: "text", default: "Card title", label: "Title" },
		},
		layers: [
			{
				id: "frame",
				type: "rect",
				box: { x: 24, y: 24, w: "100% - 48", h: "100% - 48" },
				radius: 24,
				fill: "#00000000",
				stroke: { color: "#2B2B2B", width: 4 },
			},
			{
				id: "title",
				type: "text",
				at: { x: "50%", y: 120 },
				anchor: "center",
				text: "{title}",
				size: 56,
				color: "#2B2B2B",
				max_width: "100% - 120",
			},
		],
	});
}

/** A card file with one card: its values are `card`, or a title when none is given. */
export function blankCards(
	design: string,
	name: string,
	card?: Record<string, unknown>,
): string {
	return formatJson({
		format: 1,
		design,
		name,
		cards: [{ id: "001", ...(card ?? { title: "First card" }) }],
	});
}

/** A file name stem from free text: lower case, a-z 0-9 and dashes. */
export function slug(s: string) {
	return (
		s
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "untitled"
	);
}

/** Where an imported file goes in the project, by its type. */
export function importPath(name: string) {
	const base = name.split(/[\\/]/).pop() ?? name;
	if (isImage(base)) return `assets/images/${base}`;
	if (/\.(ttf|otf)$/i.test(base)) return `assets/fonts/${base}`;
	if (/\.design\.json$/i.test(base)) return `designs/${base}`;
	if (/\.cards\.(json|csv)$/i.test(base)) return `cards/${base}`;
	return base;
}

// ---------------------------------------------------------------- project files

/** Extension of a project file: a zip container, like .docx. */
export const PROJECT_EXT = ".yoshida";
/** Media type of a project file. */
export const PROJECT_MIME = "application/vnd.yoshida+zip";
/** Matches the extension of a project file, or of a plain zip (older exports). */
export const projectFileRe = /\.(yoshida|zip)$/i;

/**
 * A whole project as a `.yoshida` file (a zip container): every file at its
 * project path inside one folder, images and fonts included, so renaming it
 * to .zip and unpacking gives a folder the CLI and the editor can open as is.
 */
export function projectZip(name: string, files: Files): Uint8Array {
	const out: Zippable = {};
	const root = slug(name);
	// Images are already compressed; storing them saves time.
	for (const [p, d] of files)
		out[`${root}/${p}`] = /\.(png|jpe?g|gif|webp)$/i.test(p)
			? [d, { level: 0 }]
			: d;
	return zipSync(out, { level: 6 });
}

/** Where a backup keeps what only the browser had (lib/backup/archive.ts), inside the project folder. */
export const EDITOR_DATA_DIR = ".yoshida/editor/";

/**
 * Files of a project file (`.yoshida`, or a plain zip from older exports).
 * A single top folder (as projectZip writes) is removed and becomes the name.
 * `editor`: the files under `.yoshida/editor/` (a backup's browser data),
 * by their path below it; they are not project files. Throws when the
 * archive has an unsafe path or unpacks past the bounds (readZip).
 */
export function filesFromZip(
	data: Uint8Array,
	limits?: ZipLimits,
): {
	name: string | null;
	files: Files;
	editor: Files;
} {
	const all = readZip(data, limits);
	const paths = Object.keys(all).filter(
		(p) =>
			!p.endsWith("/") &&
			!p.startsWith("__MACOSX/") &&
			!/(^|\/)\.DS_Store$/.test(p),
	);
	const first = paths[0]?.split("/")[0];
	const strip =
		first && paths.every((p) => p.startsWith(`${first}/`))
			? first.length + 1
			: 0;
	const files: Files = new Map();
	const editor: Files = new Map();
	for (const p of paths) {
		const rel = p.slice(strip);
		if (rel.startsWith(EDITOR_DATA_DIR)) {
			editor.set(rel.slice(EDITOR_DATA_DIR.length), all[p]);
			continue;
		}
		// Folders the CLI skips (out/, .git/, ...); a file of that name stays.
		if (
			rel
				.split("/")
				.slice(0, -1)
				.some((x) => skipDirs.has(x))
		)
			continue;
		files.set(rel, all[p]);
	}
	return { name: strip ? first : null, files, editor };
}

/** Bounds on what an archive may unpack to. */
export type ZipLimits = { maxBytes?: number; maxFiles?: number };
/** At most this much unpacked from one archive. */
export const ZIP_MAX_BYTES = 1024 * 1024 * 1024;
/** At most this many entries in one archive. */
export const ZIP_MAX_FILES = 50_000;

/** Why an entry name of an archive is not a safe relative path, or "". */
export function unsafeZipPath(name: string): string {
	if (name.includes("\\")) return "has a backslash";
	if (name.startsWith("/")) return "is absolute";
	if (/^[A-Za-z]:/.test(name)) return "starts with a drive";
	const segs = name.replace(/\/$/, "").split("/");
	if (segs.some((s) => s === "" || s === "." || s === ".."))
		return "has an empty, '.' or '..' part";
	return "";
}

/**
 * The entries of an archive from elsewhere, after checking every name is a
 * safe relative path and the sizes the archive declares stay within the
 * bounds (fflate unpacks no entry past its declared size). Throws, naming
 * the problem, before anything is unpacked.
 */
export function readZip(
	data: Uint8Array,
	limits: ZipLimits = {},
): Record<string, Uint8Array> {
	const maxBytes = limits.maxBytes ?? ZIP_MAX_BYTES;
	const maxFiles = limits.maxFiles ?? ZIP_MAX_FILES;
	let bytes = 0;
	let count = 0;
	let bad = "";
	unzipSync(data, {
		filter: (f) => {
			count++;
			bytes += f.originalSize;
			if (!bad) {
				const why = unsafeZipPath(f.name);
				if (why) bad = `'${f.name.slice(0, 80)}' ${why}`;
			}
			return false;
		},
	});
	if (bad) throw new Error(`the archive is refused: the path ${bad}`);
	if (count > maxFiles)
		throw new Error(
			`the archive is refused: it has more than ${maxFiles.toLocaleString("en")} files`,
		);
	if (bytes > maxBytes)
		throw new Error(
			`the archive is refused: it unpacks to more than ${Math.round(maxBytes / 1048576).toLocaleString("en")} MB`,
		);
	return unzipSync(data);
}

// ---------------------------------------------------------------- manifest settings

/** The project manifest, at the project root. */
export const MANIFEST = "yoshida.json";
/** Range of the manifest's utc_offset, in hours. */
export const UTC_OFFSET_LIMIT = 14;

/** The manifest's utc_offset in hours; 0 when absent or not a valid number. */
export function utcOffsetOf(text: string | undefined): number {
	if (!text) return 0;
	try {
		const v = JSON.parse(text)?.utc_offset;
		return typeof v === "number" && Math.abs(v) <= UTC_OFFSET_LIMIT ? v : 0;
	} catch {
		return 0;
	}
}

/**
 * The manifest text with utc_offset set to `hours` (the key is left out when
 * 0). A missing manifest starts as `{ "format": 1 }`. Other keys keep their
 * order. Throws when the existing text is not JSON.
 */
export function withUtcOffset(text: string | undefined, hours: number): string {
	const doc: Record<string, unknown> = text?.trim()
		? JSON.parse(text)
		: { format: 1 };
	if (!doc || typeof doc !== "object" || Array.isArray(doc))
		throw new Error("yoshida.json is not an object");
	if (hours === 0) delete doc.utc_offset;
	else doc.utc_offset = hours;
	return formatJson(doc);
}

/** A set entry of the manifest. */
export type ManifestSet = {
	name: string;
	design: string;
	cards?: string;
	group?: string;
};

/**
 * The manifest text with `set` added to `sets`. A set of the same name is
 * replaced in place. A missing manifest starts as `{ "format": 1 }`. Throws
 * when the existing text is not a JSON object.
 */
export function withSet(text: string | undefined, set: ManifestSet): string {
	const doc: Record<string, unknown> = text?.trim()
		? JSON.parse(text)
		: { format: 1 };
	if (!doc || typeof doc !== "object" || Array.isArray(doc))
		throw new Error("yoshida.json is not an object");
	const sets = Array.isArray(doc.sets) ? [...(doc.sets as object[])] : [];
	const at = sets.findIndex((s) => (s as ManifestSet)?.name === set.name);
	// An existing entry keeps its other keys (sheet, back, note, ...).
	if (at >= 0) sets[at] = { ...(sets[at] as Record<string, unknown>), ...set };
	else sets.push(set);
	doc.sets = sets;
	return formatJson(doc);
}

/**
 * The files of a new project: a manifest that lists its one set, the design
 * and its card file. `stem` is the file name stem (see `slug`).
 */
export function newProjectFiles(name: string, stem: string): Files {
	const design = `designs/${stem}.design.json`;
	const cards = `cards/${stem}.cards.json`;
	return new Map([
		[
			MANIFEST,
			enc.encode(withSet(formatJson({ format: 1, name }), { name: stem, design, cards })),
		],
		[design, enc.encode(blankDesign(name))],
		[cards, enc.encode(blankCards(design, name))],
	]);
}

/** Sets in picker order: by group (in order of first appearance), then as listed. */
export function groupSets<T extends { group: string }>(list: T[]): T[] {
	const order: string[] = [];
	for (const s of list) if (!order.includes(s.group)) order.push(s.group);
	return [...list].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
}
