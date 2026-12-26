// Checks translation through the core (yoshida.wasm) without a browser:
// the strings op, check and render with "lang", and that a project without
// languages answers as before.
//
//   node tests/lang.mjs [path/to/yoshida.wasm]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const wasmPath =
	process.argv[2] ??
	fileURLToPath(new URL("../public/yoshida.wasm", import.meta.url));
const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const x = instance.exports;
const enc = new TextEncoder();
const dec = new TextDecoder();

function put(path, text) {
	const p = enc.encode(path);
	const d = enc.encode(text);
	const pp = x.alloc(p.length);
	const dp = x.alloc(d.length);
	new Uint8Array(x.memory.buffer, pp, p.length).set(p);
	new Uint8Array(x.memory.buffer, dp, d.length).set(d);
	x.vfs_put(pp, p.length, dp, d.length);
	x.free(pp, p.length);
	x.free(dp, d.length);
}

/** One request: [return code, JSON answer, binary result]. */
function call(req) {
	const bytes = enc.encode(JSON.stringify(req));
	const p = x.alloc(bytes.length);
	new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
	const rc = x.request(p, bytes.length);
	x.free(p, bytes.length);
	const json = JSON.parse(
		dec.decode(
			new Uint8Array(x.memory.buffer, x.result_json_ptr(), x.result_json_len()),
		),
	);
	const bin = new Uint8Array(
		x.memory.buffer,
		x.result_bin_ptr(),
		x.result_bin_len(),
	).slice();
	return [rc, json, bin];
}

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (cond) console.log(`ok   ${name}`);
	else {
		failed++;
		console.log(`FAIL ${name} ${extra}`);
	}
};
const codes = (r) => r.diagnostics.map((d) => d.code);

const manifest = (langs) =>
	JSON.stringify({
		format: 1,
		name: "t",
		...(langs ? { languages: langs } : {}),
		sets: [{ name: "s", design: "d.design.json", cards: "c.cards.json" }],
	});
put("yoshida.json", manifest({ source: "de", targets: ["en", "fr"] }));
put(
	"d.design.json",
	JSON.stringify({
		format: 1,
		name: "d",
		canvas: { width: 100, height: 40 },
		params: {
			title: { type: "text", default: "Ding" },
			code: { type: "text", default: "X1", translate: false },
		},
		layers: [
			{ id: "t", type: "text", text: "{title}", at: { x: 0, y: 0 } },
			{ id: "w", type: "text", text: "STÄRKE", at: { x: 0, y: 20 } },
			{ id: "l", type: "text", text: "{lang}", at: { x: 50, y: 20 } },
		],
	}),
);
put(
	"c.cards.json",
	JSON.stringify({
		format: 1,
		design: "d.design.json",
		cards: [{ id: "a", title: "Apfel" }, { id: "b" }],
	}),
);
put(
	"lang/en.strings.json",
	JSON.stringify({
		format: 1,
		lang: "en",
		cards: { "c.cards.json": { a: { title: "Apple" }, b: { code: "no" } } },
		designs: { "d.design.json": { "w.text": "STRENGTH" } },
	}),
);

{
	const [rc, r] = call({ op: "strings", lang: "en" });
	ok("strings answers", rc === 0, JSON.stringify(r));
	ok(
		"strings: languages",
		r.languages?.source === "de" && r.languages.targets.join() === "en,fr",
	);
	ok("strings: file", r.file === "lang/en.strings.json");
	const keys = r.entries.map((e) => `${e.kind}:${e.card ?? ""}:${e.key}`);
	ok(
		"strings: entries",
		keys.join() ===
			"card:a:title,card:b:title,design::t.text,design::w.text,design::l.text",
		keys.join(),
	);
	const a = r.entries[0];
	ok(
		"strings: card text",
		a.source === "Apfel" &&
			a.text === "Apple" &&
			a.needed &&
			a.at.file === "c.cards.json" &&
			a.at.path === "/cards/0/title",
	);
	const b = r.entries[1];
	ok(
		"strings: default, untranslated",
		b.source === "Ding" && b.text === null && b.at.file === "d.design.json",
	);
	ok(
		"strings: design text",
		r.entries[3].text === "STRENGTH" &&
			r.entries[3].set === "s" &&
			r.entries[3].index === 1,
	);
	ok("strings: holes need no string", r.entries[2].needed === false);
	ok(
		"strings: unused string is a warning",
		codes(r).includes(1123) && !codes(r).includes(1124),
	);
	const [, src] = call({ op: "strings" });
	ok(
		"strings without lang: no texts",
		src.lang === null && src.entries.every((e) => e.text === null),
	);
}
{
	const [, plain] = call({ op: "check" });
	ok(
		"check: strings files read",
		codes(plain).includes(1123) && !codes(plain).includes(1124),
	);
	const [, en] = call({ op: "check", lang: "en" });
	ok(
		"check lang: hint for card b",
		en.diagnostics.some(
			(d) => d.code === 1124 && d.card === "b" && d.message.includes("'title'"),
		),
		JSON.stringify(en.diagnostics),
	);
	const [, fr] = call({ op: "check", lang: "fr" });
	ok(
		"check fr: no strings file",
		codes(fr).includes(1123) &&
			codes(fr).filter((c) => c === 1124).length === 3,
	);
	const [, bad] = call({ op: "check", lang: "xx" });
	ok("check xx: not a language", codes(bad).includes(1122));
}
{
	const look = (lang) =>
		call({ op: "look", set: "s", card: 0, ...(lang ? { lang } : {}) })[1];
	const de = look();
	const de2 = look("de");
	const en = look("en");
	ok(
		"look: source language is the default",
		de.look !== "" && de.look === de2.look,
	);
	ok("look: english differs", en.look !== "" && en.look !== de.look);
	ok("look: render hides hints", !codes(en).includes(1124));
	const [rc, r] = call({
		op: "render",
		set: "s",
		card: 0,
		lang: "en",
		format: "png",
		layout: true,
	});
	ok(
		"render with lang",
		rc === 0 && r.diagnostics.every((d) => d.severity !== "error"),
		JSON.stringify(r).slice(0, 300),
	);
	const [, ev] = call({
		op: "eval",
		set: "s",
		card: 0,
		lang: "en",
		path: "/layers/0/text",
		src: "{lang}:{title}",
	});
	ok(
		"eval with lang",
		JSON.stringify(ev).includes("en:Apple"),
		JSON.stringify(ev).slice(0, 300),
	);
}
{
	// Files of an export in several languages: folders like --lang, unless
	// the template has {lang}.
	const files = [
		{ set: "s", card: 0, ext: "png" },
		{ set: "s", card: 0, ext: "png", lang: "de" },
		{ set: "s", card: 0, ext: "png", lang: "en" },
		{ set: "s", ext: "pdf", lang: "fr" },
		{ set: "s", ext: "png", sheet: 2, lang: "en" },
	];
	const names = (output_name, list = files) =>
		call({
			op: "names",
			files: list,
			...(output_name === undefined ? {} : { output_name }),
		})[1];
	ok(
		"names: a folder per language",
		names().names.join() ===
			"s/a.png,de/s/a.png,en/s/a.png,fr/s.pdf,en/s-2.png" &&
			names().problem === null,
		JSON.stringify(names()),
	);
	const t = names("{title}-{lang}", files.slice(1, 3));
	ok(
		"names: {lang} and the translated text",
		t.names.join() === "Apfel-de.png,Apple-en.png" && t.problem === null,
		JSON.stringify(t),
	);
	const c = names("x", files.slice(1, 3));
	ok(
		"names: a fixed name is one file per language",
		c.names.join() === "de/x.png,en/x.png" && c.problem === null,
		JSON.stringify(c),
	);
	ok(
		"names: a clash inside a language is found",
		names("{lang}", [
			files[2],
			{ ...files[2], card: 1 },
		]).problem?.message.includes("'en.png'"),
	);
}
{
	// A new strings file between two requests: the project is loaded again
	// and the next answer has the new string, never one of the old file.
	const evalEn = () => {
		const [rc, r] = call({
			op: "eval",
			set: "s",
			card: 0,
			lang: "en",
			path: "/layers/0/text",
			src: "{title}",
		});
		return rc === 0 ? r.value : `rc ${rc}`;
	};
	const seen = [];
	for (const t of ["Apple", "Pear", "Plum", "Fig", "Kiwi", "Lime"]) {
		put(
			"lang/en.strings.json",
			JSON.stringify({
				format: 1,
				lang: "en",
				cards: { "c.cards.json": { a: { title: t } } },
			}),
		);
		seen.push(`${t}=${evalEn()}/${evalEn()}`);
	}
	ok(
		"eval after the strings file changes",
		seen.every((s) => {
			const [t, v] = s.split("=");
			return v === `${t}/${t}`;
		}),
		seen.join(" "),
	);
	// Codes that are not languages of the project are answered, not kept.
	for (let i = 0; i < 50; i++)
		call({ op: "check", lang: `x${String.fromCharCode(97 + (i % 26))}${i}` });
	const [, again] = call({ op: "check", lang: "zz" });
	ok("unknown languages: still an error", codes(again).includes(1122));
	// A card number far past the set (or 1e300) is no card, not a trap.
	for (const card of [1e300, 2 ** 40, 4294967296]) {
		let rc;
		try {
			[rc] = call({ op: "render", set: "s", card, format: "png" });
			call({
				op: "eval",
				set: "s",
				card,
				path: "/layers/0/text",
				src: "{title}",
			});
			call({ op: "look", set: "s", card });
		} catch (e) {
			rc = `trap ${e.message}`;
		}
		ok(`card ${card} does not trap`, rc === 0, String(rc));
	}
}
{
	// The same files without languages: lang is "" and nothing is read.
	put("yoshida.json", manifest(null));
	const [, c] = call({ op: "check" });
	ok(
		"no languages: check is quiet",
		c.diagnostics.length === 0,
		JSON.stringify(c.diagnostics),
	);
	const [, s] = call({ op: "strings" });
	ok(
		"no languages: strings lists texts",
		s.languages === null && s.entries.length === 5,
	);
	const [, e] = call({
		op: "eval",
		set: "s",
		card: 0,
		path: "/layers/0/text",
		src: "[{lang}]",
	});
	ok(
		"no languages: lang is empty",
		JSON.stringify(e).includes('"[]"'),
		JSON.stringify(e).slice(0, 300),
	);
}
{
	// List items: each entry names its item's key (its first text field), so
	// the editor writes a string where the core reads it, never at another
	// item whose string happens to be the same.
	put("yoshida.json", manifest({ source: "de", targets: ["en"] }));
	put(
		"d.design.json",
		JSON.stringify({
			format: 1,
			name: "d",
			canvas: { width: 100, height: 40 },
			params: {
				steps: {
					type: "list",
					item: { name: "text", note: "text" },
					default: [],
				},
			},
			layers: [
				{ id: "t", type: "text", text: "{len(steps)}", at: { x: 0, y: 0 } },
			],
		}),
	);
	put(
		"c.cards.json",
		JSON.stringify({
			format: 1,
			cards: [
				{
					id: "a",
					steps: [
						{ name: "Rühren", note: "kurz" },
						{ name: "Schütteln", note: "kurz" },
						{ name: "7", note: "x" },
					],
				},
			],
		}),
	);
	put(
		"lang/en.strings.json",
		JSON.stringify({
			format: 1,
			lang: "en",
			cards: {
				"c.cards.json": {
					a: { "steps.Rühren.name": "Mix", "steps.Schütteln.name": "Mix" },
				},
			},
		}),
	);
	const [, r] = call({ op: "strings", lang: "en" });
	const by = Object.fromEntries(r.entries.map((e) => [e.key, e]));
	ok(
		"strings: item_key of a list item",
		by["steps.0.name"]?.item_key === "Rühren" &&
			by["steps.1.note"]?.item_key === "Schütteln",
		JSON.stringify(r.entries),
	);
	ok("strings: a string by the item's key", by["steps.1.name"]?.text === "Mix");
	ok(
		"strings: item_key is null for a design text",
		by["t.text"]?.item_key === null,
	);
	ok(
		"strings: a key of digits names no item (it reads as an index)",
		by["steps.2.note"]?.item_key === null,
	);
}
{
	// check_langs: what only a language does to a card.
	put(
		"d2.design.json",
		JSON.stringify({
			format: 1,
			name: "d2",
			canvas: { width: 200, height: 40 },
			params: { title: { type: "text", default: "" } },
			layers: [
				{
					id: "t",
					type: "text",
					text: "{title}",
					at: { x: 0, y: 0 },
					size: 20,
					max_width: 100,
					min_size: 8,
				},
			],
		}),
	);
	put(
		"c2.cards.json",
		JSON.stringify({
			format: 1,
			design: "d2.design.json",
			cards: [
				{ id: "k", title: "Ei" },
				{ id: "long", title: "W".repeat(60) },
			],
		}),
	);
	put(
		"yoshida.json",
		JSON.stringify({
			format: 1,
			name: "t",
			languages: { source: "de", targets: ["en", "fr"] },
			sets: [{ name: "s2", design: "d2.design.json", cards: "c2.cards.json" }],
		}),
	);
	put(
		"lang/en.strings.json",
		JSON.stringify({
			format: 1,
			lang: "en",
			cards: {
				"c2.cards.json": {
					k: { title: "One egg, boiled" },
					long: { title: "M".repeat(60) },
				},
			},
		}),
	);
	const langs = (card) =>
		call({ op: "check_langs", set: "s2", card, langs: ["en", "fr"] })[1].langs;
	const k = langs(0);
	ok(
		"check_langs: one answer per language",
		k.map((l) => l.lang).join() === "en,fr",
		JSON.stringify(k),
	);
	ok(
		"check_langs: text much smaller than in the source",
		k[0].diagnostics.length === 1 &&
			k[0].diagnostics[0].code === 3217 &&
			k[0].diagnostics[0].card === "k",
		JSON.stringify(k[0]),
	);
	ok(
		"check_langs: nothing for the untranslated language",
		k[1].diagnostics.length === 0,
	);
	ok(
		"check_langs: a problem the source has too is not repeated",
		langs(1).every((l) => l.diagnostics.length === 0),
		JSON.stringify(langs(1)),
	);
	ok(
		"check_langs: no such set",
		call({ op: "check_langs", set: "zz", card: 0, langs: ["en"] })[0] === 1,
	);
	ok(
		"check_langs: no such card",
		langs(99).every((l) => l.diagnostics.length === 0),
	);
}

if (failed > 0) {
	console.log(`${failed} failed`);
	process.exit(1);
}
console.log("all lang checks passed");
