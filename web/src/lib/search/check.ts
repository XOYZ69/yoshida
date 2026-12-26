// Whether a file the editor is about to rewrite as text is still readable the
// way the core reads it. JSON is checked by a port of the core's parser
// (src/core/json.zig): JSON.parse accepts things the core rejects (duplicate
// keys, numbers out of range, nesting deeper than 128, a byte order mark),
// so a file that passes JSON.parse could still fail `yoshida check`. Card CSV
// is read by parseCardsCsv, which follows the core's CSV reader.
import { readCards } from "../data/cardsfile.ts";
import { parseCardsCsv } from "../project.ts";

const ESCAPES: Record<string, string> = {
	'"': '"',
	"\\": "\\",
	"/": "/",
	b: "\b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
};

/** Where the core stops reading a JSON text, or null when it reads it. */
export function coreJsonError(
	src: string,
): { pos: number; message: string } | null {
	let i = 0;
	const n = src.length;
	class Stop extends Error {}
	let err = { pos: 0, message: "" };
	const fail = (message: string, at = i): never => {
		err = { pos: Math.min(at, n), message };
		throw new Stop();
	};
	const ws = () => {
		while (i < n) {
			const c = src.charCodeAt(i);
			if (c === 32 || c === 9 || c === 10 || c === 13) i++;
			else return;
		}
	};
	const str = (): string => {
		i++;
		let out = "";
		while (i < n) {
			const c = src.charCodeAt(i);
			if (c === 34) {
				i++;
				return out;
			}
			if (c < 0x20) fail("control character in string (use \\n)");
			if (c !== 92) {
				out += src[i++];
				continue;
			}
			i++;
			if (i >= n) break;
			const e = src[i++];
			const plain = ESCAPES[e];
			if (plain !== undefined) out += plain;
			else if (e === "u") {
				const hex4 = () => {
					const h = src.slice(i, i + 4);
					if (h.length < 4 || !/^[0-9a-fA-F]{4}$/.test(h))
						fail("invalid \\u escape");
					i += 4;
					return Number.parseInt(h, 16);
				};
				let cp = hex4();
				if (cp >= 0xd800 && cp < 0xdc00) {
					if (src[i] === "\\" && src[i + 1] === "u" && i + 6 <= n) {
						i += 2;
						const lo = hex4();
						if (lo < 0xdc00 || lo > 0xdfff) fail("invalid surrogate pair");
						cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
					} else fail("lone surrogate in \\u escape");
				} else if (cp >= 0xdc00 && cp <= 0xdfff) fail("invalid \\u escape");
				out += String.fromCodePoint(cp);
			} else {
				i -= 2;
				fail("invalid escape sequence");
			}
		}
		return fail("unterminated string");
	};
	const value = (depth: number): void => {
		if (depth > 128) fail("nesting is too deep");
		if (i >= n) fail("unexpected end of file");
		const c = src[i];
		if (c === "{") {
			i++;
			ws();
			if (src[i] === "}") {
				i++;
				return;
			}
			const keys = new Set<string>();
			for (;;) {
				ws();
				if (src[i] !== '"') fail("expected a key in double quotes");
				const at = i;
				const k = str();
				if (keys.has(k)) fail("duplicate key", at);
				keys.add(k);
				ws();
				if (src[i] !== ":") fail("expected ':' after the key");
				i++;
				ws();
				value(depth + 1);
				ws();
				if (i >= n) fail("unterminated object, expected '}'");
				if (src[i] === ",") {
					i++;
					ws();
					if (src[i] === "}") fail("trailing comma is not allowed in JSON");
				} else if (src[i] === "}") {
					i++;
					return;
				} else fail("expected ',' or '}'");
			}
		}
		if (c === "[") {
			i++;
			ws();
			if (src[i] === "]") {
				i++;
				return;
			}
			for (;;) {
				ws();
				value(depth + 1);
				ws();
				if (i >= n) fail("unterminated array, expected ']'");
				if (src[i] === ",") {
					i++;
					ws();
					if (src[i] === "]") fail("trailing comma is not allowed in JSON");
				} else if (src[i] === "]") {
					i++;
					return;
				} else fail("expected ',' or ']'");
			}
		}
		if (c === '"') {
			str();
			return;
		}
		for (const word of ["true", "false", "null"])
			if (c === word[0]) {
				if (!src.startsWith(word, i)) fail("expected a value");
				i += word.length;
				return;
			}
		if (c === "-" || (c >= "0" && c <= "9")) {
			const start = i;
			if (c === "-") i++;
			while (i < n && /[0-9.eE+-]/.test(src[i])) i++;
			const t = src.slice(start, i);
			// Zig's parseFloat: digits with an optional fraction and exponent.
			if (!/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t))
				fail("invalid number", start);
			if (!Number.isFinite(Number(t))) fail("number out of range", start);
			return;
		}
		fail(
			c === "'"
				? "strings use double quotes in JSON"
				: c === "/"
					? 'comments are not allowed in JSON; use a "note" field'
					: "expected a value",
		);
	};
	try {
		ws();
		value(0);
		ws();
		if (i < n) fail("unexpected content after the end of the document");
		return null;
	} catch (e) {
		if (e instanceof Stop) return err;
		throw e;
	}
}

/** Line and column (from 1) of a position in a text. */
export function lineCol(
	text: string,
	pos: number,
): { line: number; col: number } {
	let line = 1;
	let start = 0;
	for (
		let k = text.indexOf("\n");
		k >= 0 && k < pos;
		k = text.indexOf("\n", k + 1)
	) {
		line++;
		start = k + 1;
	}
	return { line, col: pos - start + 1 };
}

/** The core's message for a JSON text it cannot read, with the line; null when it reads it. */
export function jsonProblem(text: string): string | null {
	const e = coreJsonError(text);
	if (!e) return null;
	const { line, col } = lineCol(text, e.pos);
	return `line ${line}:${col}: ${e.message}`;
}

const isCards = (path: string) => /\.cards\.(json|csv)$/i.test(path);

/** A translation's strings file, `lang/<code>.strings.json` (the core reads no other). */
export const STRINGS_FILE = /^lang\/([^/]+)\.strings\.json$/;

const STRINGS_KEYS = ["$schema", "format", "lang", "note", "cards", "designs"];

const isObj = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);

/** Where `v` is not `depth` levels of objects with texts at the bottom, as the core checks it. */
function shapeProblem(v: unknown, depth: number, name: string): string | null {
	if (!isObj(v)) return `"${name}" must be an object`;
	for (const [k, x] of Object.entries(v)) {
		if (depth === 1) {
			if (typeof x !== "string") return `'${k}' in "${name}" must be a text`;
		} else {
			const p = shapeProblem(x, depth - 1, name);
			if (p) return p;
		}
	}
	return null;
}

/** Why the core reports a strings file (core/lang.zig, loadStrings); null when it reads it. */
function stringsProblem(code: string, doc: unknown): string | null {
	if (!isObj(doc)) return "the file is not a JSON object";
	for (const k of Object.keys(doc))
		if (!STRINGS_KEYS.includes(k)) return `unknown field '${k}' in a strings file`;
	if (doc.lang !== code) return `this file is for '${code}': its "lang" must be "${code}"`;
	if ("cards" in doc) {
		const p = shapeProblem(doc.cards, 3, "cards");
		if (p) return p;
	}
	if ("designs" in doc) {
		const p = shapeProblem(doc.designs, 2, "designs");
		if (p) return p;
	}
	return null;
}

/** Why the core cannot read `text` as the file at `path`; null when it can (or the kind is not checked). */
export function fileProblem(path: string, text: string): string | null {
	if (/\.json$/i.test(path)) {
		const j = jsonProblem(text);
		if (j) return j;
		const doc = JSON.parse(text);
		if (isCards(path)) {
			try {
				readCards(path, text);
			} catch (e) {
				return (e as Error).message;
			}
		} else if (STRINGS_FILE.test(path)) {
			return stringsProblem(STRINGS_FILE.exec(path)![1], doc);
		} else if (
			/\.(design|component)\.json$/i.test(path) ||
			path === "yoshida.json"
		) {
			if (!doc || typeof doc !== "object" || Array.isArray(doc))
				return "the file is not a JSON object";
		}
		return null;
	}
	if (/\.csv$/i.test(path)) {
		try {
			parseCardsCsv(text);
		} catch (e) {
			return (e as Error).message;
		}
	}
	return null;
}

/** The number of cells of each record of a CSV text the core reads. */
function csvShape(text: string): number[] | null {
	try {
		return parseCardsCsv(text).rows.map((r) => r.length);
	} catch {
		return null;
	}
}

export type Verdict =
	| { ok: true; warning?: string }
	| { ok: false; why: string };

/**
 * Whether `after` may replace `before` as the text of `path`: never when a
 * file the core reads would become one it cannot, nor when a CSV file's
 * records or cells would move (a comma or quote in a replacement shifts
 * every value after it). A file that was already unreadable may be changed,
 * with a warning.
 */
export function checkChange(
	path: string,
	before: string,
	after: string,
): Verdict {
	const was = fileProblem(path, before);
	const now = fileProblem(path, after);
	if (now && !was) return { ok: false, why: `would not be readable: ${now}` };
	if (now)
		return { ok: true, warning: `was not readable before either: ${now}` };
	if (/\.csv$/i.test(path) && !was) {
		const a = csvShape(before);
		const b = csvShape(after);
		if (a && b) {
			if (a.length !== b.length)
				return {
					ok: false,
					why: `would turn ${a.length} rows into ${b.length} (a line break in the replacement?)`,
				};
			const row = a.findIndex((k, r) => b[r] !== k);
			if (row >= 0)
				return {
					ok: false,
					why: `would change the number of cells in row ${row + 1} from ${a[row]} to ${b[row]} (a comma or quote in the replacement?)`,
				};
		}
	}
	if (was) return { ok: true, warning: `was not readable before: ${was}` };
	return { ok: true };
}
