// The review as the editor sees it and as `yoshida check` does must agree.
// The cases below are projects as files; the editor's code (src/lib/qa.ts,
// with the sets as the core gives them) works out the hash and the status
// of every card, and src/core/testdata/qa.json keeps both. This test checks
// that the file is up to date, `zig build test` that src/core/qa.zig gives
// the same.
//
//   node --experimental-strip-types tests/qa-core.mjs [--write]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	contentHash,
	designFingerprint,
	parseQa,
	qaLangSets,
	qaSets,
	reconcileQa,
	statusOf,
} from "../src/lib/qa.ts";
import { languagesOf, validCode } from "../src/lib/translate/strings.ts";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const FIXTURE = at("../../src/core/testdata/qa.json");
const wasm = new WebAssembly.Module(readFileSync(at("../public/yoshida.wasm")));
const enc = new TextEncoder();
const dec = new TextDecoder();

/** The sets as the core gives them to the editor. */
async function coreSets(files) {
	const x = (await WebAssembly.instantiate(wasm, {})).exports;
	const pass = (bytes) => {
		const p = x.alloc(bytes.length);
		new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
		return [p, bytes.length];
	};
	for (const [path, bytes] of files)
		x.vfs_put(...pass(enc.encode(path)), ...pass(bytes));
	x.request(...pass(enc.encode('{"op":"check"}')));
	return JSON.parse(
		dec.decode(
			new Uint8Array(x.memory.buffer, x.result_json_ptr(), x.result_json_len()),
		),
	).project.sets;
}

/** What the editor's review (src/lib/state/review.svelte.ts) makes of the files. */
async function review(texts) {
	const files = new Map(
		Object.entries(texts).map(([p, t]) => [p, enc.encode(t)]),
	);
	const sets = await coreSets(files);
	const l = texts["yoshida.json"]
		? languagesOf(JSON.parse(texts["yoshida.json"]))
		: null;
	const languages =
		l && validCode(l.source)
			? {
					source: l.source,
					targets: l.targets.filter((t) => validCode(t) && t !== l.source),
				}
			: null;
	const all = [...qaSets(files, sets), ...qaLangSets(files, sets, languages)];
	const doc = reconcileQa(parseQa(texts["qa.json"]), all);
	return {
		sources: sets,
		files,
		sets: all.map((s) => ({
			key: s.key,
			cards: s.cards.map((c) => ({
				id: c.id,
				hash: c.hash,
				content: c.content,
				status: statusOf(doc.cards[s.key]?.[c.id], c.hash),
			})),
		})),
	};
}

const J = (v) => JSON.stringify(v, null, 1);
const design = (more = {}) =>
	J({
		format: 1,
		name: "D",
		canvas: { width: 100, height: 40 },
		layers: [],
		...more,
	});
const params = {
	title: { type: "text", default: "" },
	n: { type: "number", default: 0 },
	on: { type: "bool", default: false },
	tint: { type: "color", default: "#FFFFFF" },
	stats: { type: "list", item: { name: "text", value: "number" }, default: [] },
};
const cardsFile = (design, cards) => J({ format: 1, design, cards });
/** qa.json with the entries `make` gives, which gets the current hashes by key and id (the first card without). */
async function withQa(files, make) {
	const r = await review(files);
	const now = (key, id) =>
		r.sets.find((s) => s.key === key).cards.find((c) => !id || c.id === id);
	return { ...files, "qa.json": J({ format: 2, cards: make(now) }) };
}

const cases = {};

const values = {
	"d.design.json": design({ params }),
	"c.cards.json": cardsFile("d.design.json", [
		{ id: "empty" },
		{
			id: "all",
			title: 'Fire "ball" \\ é 漢 😀\n\ttab \u0001  ',
			n: 2.5,
			on: true,
			tint: "#12abEF80",
			stats: [
				{ value: 3, name: "Str" },
				{ name: "Dex", value: -0.25 },
			],
		},
		...[
			0.1, 1e-7, 1.5e-9, 123456789012345680000, 1e21, 1.7976931348623157e308,
			0.30000000000000004, -0, 1e15, 100, 5e-324, 0.000001234,
		].map((n, i) => ({ id: `n${i}`, n })),
		{ id: "keys", stats: [{ name: "", value: 0 }], title: "<b>\u007f</b> �" },
	]),
};
cases["values of every type"] = await withQa(values, (now) => ({
	"c.cards.json": {
		empty: { status: "approved", hash: now("c.cards.json", "empty").hash },
		all: { status: "approved", hash: now("c.cards.json", "all").hash },
		n0: { status: "approved", hash: "00000000000000" },
		n1: { status: "needs-changes", hash: "x" },
		n2: {
			status: "approved",
			hash: now("c.cards.json", "n2").hash,
			comments: [{ id: "c1", text: "open" }],
		},
		n3: {
			status: "approved",
			hash: now("c.cards.json", "n3").hash,
			comments: [{ id: "c1", text: "done", resolved: true }],
		},
		n4: { hash: "x", comments: [{ id: "c1", text: "done", resolved: true }] },
		n5: { hash: "x", comments: [{ id: "c1", text: "open" }] },
		// The second c1 is dropped, so nothing is open.
		n6: {
			status: "approved",
			hash: now("c.cards.json", "n6").hash,
			comments: [
				{ id: "c1", text: "done", resolved: true },
				{ id: "c1", text: "again" },
				{ id: "c2", text: "" },
			],
		},
		n7: { status: "maybe", hash: "x" },
		// The editor records no look, so the hash decides.
		n8: {
			status: "approved",
			hash: now("c.cards.json", "n8").hash,
			look: "0123456789abcdef",
		},
		gone: { status: "approved", hash: "y" },
	},
}));

const parts = {
	"designs/d.design.json": design({
		import: [
			"shared/f.defs.json",
			"shared/p.defs.json",
			"shared/none.defs.json",
		],
		params: { z: params.title, a: params.n },
		note: "\u{10000} \uffff",
		layers: [
			{ id: "g", type: "group", include: "components/a.component.json" },
			{ id: "h", type: "group", include: "components/missing.component.json" },
		],
	}).replace('"include": "components/a', '"include"\n : \t"components/a'),
	"components/a.component.json": J({
		format: 1,
		name: "A",
		layers: [
			{ id: "x", type: "group", include: "components/b.component.json" },
		],
	}),
	"components/b.component.json": J({
		format: 1,
		name: "B",
		layers: [
			{ id: "x", type: "text", text: "{card.id}", at: { x: 0, y: 0 } },
			{ id: "y", type: "group", include: "components/a.component.json" },
		],
	}),
	"shared/f.defs.json": J({
		format: 1,
		functions: { h: { params: { a: "number" }, expr: "a * 0.10" } },
	}),
	"shared/p.defs.json": J({ format: 1, params: { p: params.n } }),
	"cards/c.cards.json": cardsFile("designs/d.design.json", [
		{ id: "1", z: "one", a: 1 },
		{ id: "two", z: "two" },
	]),
};
cases["components, imports and card.id"] = await withQa(parts, (now) => ({
	"cards/c.cards.json": {
		1: {
			status: "approved",
			hash: now("cards/c.cards.json", "1").hash,
			content: now("cards/c.cards.json", "1").content,
		},
	},
}));

const usesId = {
	"d.design.json": design({
		params,
		layers: [{ id: "t", type: "text", text: "{card.id}", at: { x: 0, y: 0 } }],
	}),
	"word.design.json": design({
		params,
		note: "discard.id card.ids card.id2 xcard.id",
	}),
	"a.cards.json": cardsFile("d.design.json", [
		{ id: "new", title: "same" },
		{ id: "b", title: "b" },
	]),
	"b.cards.json": cardsFile("word.design.json", [
		{ id: "moved", title: "m" },
		{ id: "2", title: "twin" },
		{ id: "x", title: "twin" },
		{ id: "y", title: "twin" },
	]),
};
cases["renamed and moved cards"] = await withQa(usesId, (now) => {
	const f = new Map(Object.entries(usesId).map(([p, t]) => [p, enc.encode(t)]));
	const twin = contentHash(
		{ values: { title: "twin" } },
		designFingerprint(f, "word.design.json"),
	);
	return {
		"a.cards.json": {
			// Drawn with its id, so the renamed card is found but stale.
			old: {
				status: "approved",
				hash: "old",
				content: now("a.cards.json", "new").content,
			},
			moved: { status: "approved", hash: now("b.cards.json", "moved").hash },
			b: { status: "approved", hash: now("a.cards.json", "b").hash },
		},
		// Three orphans with one content: number-like ids are first in JavaScript.
		"gone.cards.json": {
			z: { status: "approved", hash: twin },
			10: { status: "needs-changes", hash: twin },
			9: { hash: twin, comments: [{ text: "open" }] },
		},
	};
});

const langs = {
	"yoshida.json": J({
		format: 1,
		languages: { source: "de", targets: ["en", "fr"] },
		sets: [
			{ name: "s", design: "d.design.json", cards: "c.cards.json" },
			{ name: "alone", design: "e.design.json" },
			{ name: "twice", design: "e.design.json", cards: "c.cards.json" },
		],
	}),
	"d.design.json": design({
		params,
		layers: [{ id: "t", type: "text", text: "HALLO", at: { x: 0, y: 0 } }],
	}),
	"e.design.json": design({ name: "E", params }),
	"c.cards.json": cardsFile("d.design.json", [
		{ id: "a", title: "Apfel" },
		{ id: "b", title: "Birne" },
	]),
	"lang/en.strings.json": J({
		format: 1,
		lang: "en",
		designs: { "d.design.json": { "t.text": "HELLO" } },
		cards: {
			"c.cards.json": {
				a: {
					title: "Apple",
					"\uffff": "sorted",
					"\u{10000}": "as",
					"\ue000": "UTF-16",
					é: "",
				},
			},
		},
	}),
};
cases["languages, a set without cards, two sets with the same cards"] =
	await withQa(langs, (now) => ({
		"c.cards.json": {
			a: { status: "approved", hash: now("c.cards.json", "a").hash },
		},
		"c.cards.json#en": {
			a: { status: "approved", hash: now("c.cards.json#en", "a").hash },
			b: { status: "approved", hash: "old" },
		},
		// Pinned comments of a language: open ones need changes, resolved ones do not.
		"c.cards.json#fr": {
			a: {
				status: "approved",
				hash: now("c.cards.json#fr", "a").hash,
				comments: [{ id: "c1", text: "done", x: 10, y: 20, resolved: true }],
			},
			b: {
				status: "approved",
				hash: now("c.cards.json#fr", "b").hash,
				comments: [{ id: "c1", text: "open", x: 10, y: 20 }],
			},
		},
		alone: {
			[now("alone").id]: { status: "approved", hash: now("alone").hash },
		},
	}));
cases["a format 1 file"] = {
	...usesId,
	"qa.json": J({
		format: 1,
		cards: {
			"a.cards.json": {
				new: { status: "approved", hash: "a", note: "fix it" },
				b: { status: "approved", hash: "b" },
			},
			"b.cards.json": [1],
			x: null,
		},
	}),
};
cases["no review"] = usesId;

const out = {
	note: "Written by web/tests/qa-core.mjs --write; read by src/core/qa.zig.",
	cases: [],
};
for (const [name, files] of Object.entries(cases))
	out.cases.push({ name, files, sets: (await review(files)).sets });
const text = `${JSON.stringify(out, null, "\t")}\n`;
if (process.argv.includes("--write")) {
	writeFileSync(FIXTURE, text);
	console.log(`wrote ${FIXTURE}`);
} else if (readFileSync(FIXTURE, "utf8") !== text) {
	console.log(
		"FAIL src/core/testdata/qa.json is not what the editor's code gives.",
	);
	console.log(
		"If the change is wanted, make it in src/core/qa.zig too and run this with --write.",
	);
	process.exit(1);
} else
	console.log(
		`PASS the review of ${out.cases.length} projects is the one in src/core/testdata/qa.json`,
	);
