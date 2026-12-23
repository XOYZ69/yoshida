// The Translate stage's pure parts (src/lib/translate/): language codes,
// writing strings files (unknown content kept, list items written by key,
// refusing files the core cannot read or a rewrite would change), removing
// unused strings, the CSV/TSV table for translators, copy and paste for a
// translation tool, and the rows with their status, problems and filters.
//
//   node --experimental-strip-types tests/translate.mjs

import { splitDelimited } from "../src/lib/data/importer.ts";
import {
	checkCounts,
	checkRows,
	filterChecks,
	KINDS,
	sameFor,
} from "../src/lib/translate/langcheck.ts";
import {
	fitIn,
	inView,
	langState,
	scaleFor,
	textsOfCard,
	tilesFor,
} from "../src/lib/translate/previewgrid.ts";
import {
	filterRows,
	makeRows,
	nextMissing,
	nextSort,
	progress,
	sortOrder,
	statusCounts,
} from "../src/lib/translate/rows.ts";
import {
	codeProblem,
	copyLines,
	entryPointer,
	fillIdentical,
	holes,
	identicalPlan,
	languagesOf,
	planPaste,
	planTable,
	readStrings,
	statusOf,
	stringIn,
	validCode,
	withoutPointer,
	withStrings,
	writeTable,
} from "../src/lib/translate/strings.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const bytes = (s) =>
	new TextEncoder().encode(typeof s === "string" ? s : JSON.stringify(s));
const entry = (o) => ({
	kind: "card",
	file: "cards/c.cards.json",
	card: "a",
	key: "title",
	item_key: null,
	source: "Apfel",
	text: null,
	needed: true,
	at: { file: "cards/c.cards.json", path: "/cards/0/title" },
	set: "s",
	index: 0,
	...o,
});

// ------------------------------------------------------------ codes

for (const c of ["en", "de", "fil", "pt-BR", "zh-Hant", "sr-Latn-RS"])
	ok(`valid code ${c}`, validCode(c));
for (const c of ["", "e", "EN", "engl", "en-", "en_US", "pt-BRAZILIAN", "de-ö"])
	ok(`not a code '${c}'`, !validCode(c));
ok("a taken code", /already/.test(codeProblem("de", ["de", "en"])));
ok("a free code", codeProblem("fr", ["de", "en"]) === "");

// ------------------------------------------------------------ writing

let t = withStrings("en", undefined, [{ entry: entry(), text: "Apple" }]);
let d = JSON.parse(t);
ok(
	"a new file starts with format and lang",
	d.format === 1 &&
		d.lang === "en" &&
		d.cards["cards/c.cards.json"].a.title === "Apple",
	t,
);
t = withStrings("en", bytes(t), [
	{
		entry: entry({
			kind: "design",
			file: "d.design.json",
			card: null,
			key: "l.text",
			source: "STÄRKE",
		}),
		text: "STRENGTH",
	},
]);
d = JSON.parse(t);
ok("a design string", d.designs["d.design.json"]["l.text"] === "STRENGTH");
const kept = {
	format: 1,
	lang: "en",
	note: "n",
	cards: {
		"cards/c.cards.json": { a: { title: "Apple" }, gone: { title: "x" } },
	},
};
t = withStrings("en", bytes(kept), [
	{ entry: entry({ text: "Apple" }), text: null },
]);
d = JSON.parse(t);
ok(
	"removing the last string of a card drops the card, keeps the rest",
	!d.cards["cards/c.cards.json"].a &&
		d.cards["cards/c.cards.json"].gone &&
		d.note === "n",
	t,
);
t = withStrings(
	"en",
	bytes({
		format: 1,
		lang: "en",
		cards: { "cards/c.cards.json": { a: { "steps.Rühren.name": "Stir" } } },
	}),
	[
		{
			entry: entry({
				key: "steps.0.name",
				item_key: "Rühren",
				source: "Rühren",
				text: "Stir",
			}),
			text: "Mix",
		},
	],
);
d = JSON.parse(t);
ok(
	"a list item written by its key is changed there",
	d.cards["cards/c.cards.json"].a["steps.Rühren.name"] === "Mix" &&
		!("steps.0.name" in d.cards["cards/c.cards.json"].a),
	t,
);
t = withStrings("en", bytes({ format: 1, lang: "en" }), [
	{ entry: entry({ card: "__proto__" }), text: "P" },
]);
ok(
	"__proto__ is a card id like any",
	JSON.parse(t).cards["cards/c.cards.json"].__proto__?.title === "P",
	t,
);

const refuse = (name, src) => {
	let threw = "";
	try {
		withStrings("en", bytes(src), [{ entry: entry(), text: "x" }]);
	} catch (e) {
		threw = e.message;
	}
	ok(`refused: ${name}`, threw !== "", threw);
	ok(
		`readStrings says so: ${name}`,
		readStrings("en", bytes(src)).error !== "",
	);
};
refuse("a key given twice", '{"format":1,"lang":"en","cards":{},"cards":{}}');
refuse("another lang", { format: 1, lang: "fr" });
refuse("an unknown field", { format: 1, lang: "en", extra: 1 });
refuse("not JSON", "{");
refuse("a number out of range", '{"format":1e999,"lang":"en"}');
refuse("not UTF-8", new Uint8Array([0x7b, 0xff, 0x7d]));

t = withoutPointer("en", bytes(kept), "/cards/cards~1c.cards.json/gone/title");
d = JSON.parse(t);
ok(
	"an unused string is removed by its pointer",
	!d.cards["cards/c.cards.json"].gone &&
		d.cards["cards/c.cards.json"].a.title === "Apple",
	t,
);
ok(
	"pointers are escaped",
	entryPointer(entry()) === "/cards/cards~1c.cards.json/a/title",
);

// ------------------------------------------------------------ table

const entries = [
	entry({ text: "Apple" }),
	entry({ card: "b", source: "Birne, rund", index: 1 }),
	entry({
		kind: "design",
		file: "d.design.json",
		card: null,
		key: "l.text",
		source: 'Sag "hi"\nzwei',
		set: "s",
	}),
];
const csv = writeTable(entries, "en", ",");
ok(
	"CSV starts with a byte order mark and the header",
	csv.startsWith("\uFEFFfile,card,key,set,source,en\r\n"),
);
ok(
	"CSV quotes commas, quotes and line breaks",
	csv.includes('"Birne, rund"') && csv.includes('"Sag ""hi""\nzwei"'),
);
const back = splitDelimited(csv, ",");
let plan = planTable(back.rows, entries, "en", { lines: back.lines });
ok(
	"an unchanged table writes nothing",
	plan.changes.length === 0 && plan.unchanged === 1 && plan.empty === 2,
	JSON.stringify(plan),
);
const tsv = writeTable(entries, "en", "\t")
	.replace("Apple", "Green apple")
	.replace("\t\r\n", "\tPear\r\n");
const tr = splitDelimited(tsv, "\t");
plan = planTable(tr.rows, entries, "en", { lines: tr.lines });
ok(
	"changed and new strings",
	plan.changes.length === 2 &&
		plan.changes[0].text === "Green apple" &&
		plan.changes[1].text === "Pear",
	JSON.stringify(plan.changes.map((c) => c.text)),
);
plan = planTable(
	[
		["file", "card", "key", "en"],
		["cards/c.cards.json", "a", "title", ""],
		["x", "y", "z", "q"],
	],
	entries,
	"en",
	{ clear: true },
);
ok(
	"an empty cell with clear removes",
	plan.changes.length === 1 &&
		plan.changes[0].text === null &&
		plan.unknown.length === 1,
);
plan = planTable([["card", "en"]], entries, "en");
ok("a table without file and key is refused", plan.error !== "");
plan = planTable(
	[
		["file", "card", "key", "source", "en"],
		["cards/c.cards.json", "b", "title", "old", "Pear"],
		["cards/c.cards.json", "b", "title", "Birne, rund", "Pear 2"],
	],
	entries,
	"en",
);
ok(
	"the last of repeated rows counts",
	plan.changes.length === 1 &&
		plan.changes[0].text === "Pear 2" &&
		plan.repeated.length === 1,
);

// ------------------------------------------------------------ copy and paste

const lines = copyLines(entries);
ok(
	"numbered lines, line breaks as \\n",
	lines === '1\tApfel\n2\tBirne, rund\n3\tSag "hi"\\nzwei',
	JSON.stringify(lines),
);
const pasted = planPaste(
	'1. Apple\n[2] Pear\n3: Say "hi"\\ntwo\nno number\n9\tX\n2) Pear!',
	entries,
);
ok(
	"the numbers find their texts; a number given twice, differently, is not written",
	pasted.changes.length === 2 &&
		pasted.changes[0].text === "Apple" &&
		pasted.changes[1].text === 'Say "hi"\ntwo' &&
		pasted.repeated.join() === "2",
	JSON.stringify(pasted.changes),
);
ok(
	"unknown numbers and lines without one",
	pasted.unknown.join() === "9" && pasted.skipped === 1,
);
ok("holes", holes("{a} x { b }").join() === "{a},{b}");
const ph = planPaste("1\t{name}!", [
	entry({ kind: "design", source: "{title}!" }),
]);
ok("changed {…} are flagged", ph.holesChanged.join() === "1");

// ------------------------------------------------------------ rows

ok(
	"status",
	statusOf({ text: null, source: "a", needed: true }) === "missing" &&
		statusOf({ text: null, source: "1", needed: false }) === "free" &&
		statusOf({ text: "a", source: "a", needed: true }) === "same",
);
const rows = makeRows(
	[
		entry({ text: "An apple far too long" }),
		entry({ card: "b", index: 1 }),
		entry({ card: "n", key: "num", source: "12", needed: false }),
	],
	{
		params: new Map([
			["s", [{ name: "title", type: "text", required: false, max_length: 12 }]],
		]),
		diagnostics: [
			{
				code: 2003,
				severity: "error",
				file: "lang/en.strings.json",
				path: "/cards/cards~1c.cards.json/b/title",
				message: "bad",
				line: 1,
				col: 1,
				span: [0, 0],
				hint: null,
				card: null,
			},
		],
		fit: (_set, card) =>
			card === "a" ? [{ message: "does not fit" }] : undefined,
	},
	new Map([["card\u0000cards/c.cards.json\u0000b\u0000title", "Pear"]]),
);
ok(
	"max_length and fit are problems",
	rows[0].problems.length === 2 && rows[0].max === 12,
	JSON.stringify(rows[0].problems),
);
ok(
	"an edit not yet read back counts",
	rows[1].entry.text === "Pear" && rows[1].status === "done",
);
ok(
	"problems of the strings file at the string",
	rows[1].problems.includes("bad"),
);
const f = { set: "", status: "all", query: "", designs: true, free: false };
ok(
	"texts without letters are left out",
	filterRows(rows, f).length === 2 &&
		filterRows(rows, { ...f, free: true }).length === 3,
);
ok(
	"counts",
	statusCounts(rows, f).problems === 2 && statusCounts(rows, f).all === 2,
);
ok("query", filterRows(rows, { ...f, query: "pear" }).length === 1);
ok(
	"progress leaves out free texts",
	JSON.stringify(progress(rows)) === '{"done":2,"total":2}',
);
const r1 = makeRows(
	[entry({ card: "x", text: "X" }), entry({ card: "y", text: "Y" })],
	{
		params: new Map(),
		diagnostics: [],
		fit: () => undefined,
		draft: (e) => e.card === "x",
	},
);
ok(
	"a draft is not yet translated",
	filterRows(r1, { ...f, status: "drafts" }).length === 1 &&
		filterRows(r1, { ...f, status: "done" })[0].entry.card === "y" &&
		statusCounts(r1, f).drafts === 1,
);
const r2 = makeRows(
	[entry({ card: "x" }), entry({ card: "y", text: "Y" }), entry({ card: "z" })],
	{ params: new Map(), diagnostics: [], fit: () => undefined },
);
ok(
	"next missing wraps",
	nextMissing(r2, 2) === 0 &&
		nextMissing(r2, 0) === 2 &&
		nextMissing(r2, 0, -1) === 2,
);

// ------------------------------------------------------------ a card id given twice

const twice = makeRows(
	[entry({ text: "A" }), entry({ index: 1, text: "A" }), entry({ card: "b" })],
	{ params: new Map(), diagnostics: [], fit: () => undefined },
	new Map([["card\u0000cards/c.cards.json\u0000a\u0000title", "B"]]),
);
ok(
	"a card id given twice gives rows of their own keys",
	new Set(twice.map((r) => r.key)).size === 3,
	JSON.stringify(twice.map((r) => r.key)),
);
ok(
	"both share the place of their string",
	twice[0].entry.text === "B" && twice[1].entry.text === "B",
);

// ------------------------------------------------------------ a target listed twice

ok(
	"a target listed twice is one language",
	languagesOf({
		languages: { source: "de", targets: ["en", "fr", "en"] },
	}).targets.join() === "en,fr",
);

// ------------------------------------------------------------ numbers pasted twice or backwards

let pp = planPaste("1\tApple\n2\tPear\n1\tApple", entries);
ok(
	"a number given twice with the same text is written once and reported",
	pp.changes.length === 2 && pp.repeated.join() === "1",
	JSON.stringify(pp),
);
pp = planPaste("2\tPear\n1\tApple\n3\tSay", entries);
ok(
	"numbers that go back are reported",
	pp.changes.length === 3 && pp.backwards.join() === "1",
	JSON.stringify(pp),
);
pp = planPaste("1\tApple\n2\tPear\n3\tSay", entries);
ok(
	"numbers in order: nothing to report",
	pp.repeated.length === 0 && pp.backwards.length === 0,
);

// ------------------------------------------------------------ formula-like cells and ids without their zeros

const risky = [
	entry({ card: "=1+1", source: "=SUM(A1)", text: "+cmd" }),
	entry({ card: "b", source: "-5 Punkte", text: "@home" }),
	entry({ card: "c", source: "'=quoted", text: "'tis" }),
	entry({ card: "d", source: "\tTab", text: "plain" }),
];
for (const d of [",", "\t"]) {
	const out = writeTable(risky, "en", d);
	const cells = splitDelimited(out, d).rows.slice(1).flat();
	ok(
		`${d === "," ? "CSV" : "TSV"}: no cell starts like a formula`,
		cells.every((c) => !/^[=+\-@\t\r]/.test(c)),
		JSON.stringify(cells),
	);
	const back = splitDelimited(out, d);
	const pl = planTable(back.rows, risky, "en", { lines: back.lines });
	ok(
		`${d === "," ? "CSV" : "TSV"}: read back as written`,
		pl.unknown.length === 0 &&
			pl.changes.length === 0 &&
			pl.unchanged === 4 &&
			!pl.changes.some((c) => c.sourceChanged),
		JSON.stringify(pl),
	);
}
plan = planTable(
	[
		["file", "card", "key", "en"],
		["cards/c.cards.json", "c", "title", "'=x"],
		["cards/c.cards.json", "b", "title", "'tis"],
	],
	risky,
	"en",
);
ok(
	"a guarded cell is read without its guard, other quotes stay",
	plan.changes.find((c) => c.entry.card === "c")?.text === "=x" &&
		plan.changes.find((c) => c.entry.card === "b")?.text === "'tis",
	JSON.stringify(plan.changes.map((c) => c.text)),
);
const zeros = [
	entry({ card: "007", source: "Bond" }),
	entry({ card: "0042", source: "Antwort" }),
	entry({ card: "42", key: "other", source: "Andere" }),
];
plan = planTable(
	[
		["file", "card", "key", "en"],
		["cards/c.cards.json", "7", "title", "James"],
		["cards/c.cards.json", "42", "title", "Answer"],
	],
	zeros,
	"en",
);
ok(
	"card ids that lost their leading zeros in a spreadsheet are found",
	plan.unknown.length === 0 &&
		plan.changes.length === 2 &&
		plan.changes[0].entry.card === "007" &&
		plan.changes[1].entry.card === "0042" &&
		plan.zeros === 2,
	JSON.stringify(plan),
);
plan = planTable(
	[
		["file", "card", "key", "en"],
		["cards/c.cards.json", "7", "title", "James"],
	],
	[...zeros, entry({ card: "07", source: "Bond 2" })],
	"en",
);
ok(
	"not when two ids would fit",
	plan.unknown.length === 1 && plan.changes.length === 0,
	JSON.stringify(plan),
);

// ------------------------------------------------------------ list items by their key

const twoMix = bytes({
	format: 1,
	lang: "en",
	cards: {
		"cards/c.cards.json": {
			a: { "steps.Rühren.name": "Mix", "steps.Schütteln.name": "Mix" },
		},
	},
});
d = JSON.parse(
	withStrings("en", twoMix, [
		{
			entry: entry({
				key: "steps.1.name",
				item_key: "Schütteln",
				source: "Schütteln",
				text: "Mix",
			}),
			text: "Shake",
		},
	]),
);
ok(
	"a list item's string is written at its own key, not at another item's with the same string",
	d.cards["cards/c.cards.json"].a["steps.Schütteln.name"] === "Shake" &&
		d.cards["cards/c.cards.json"].a["steps.Rühren.name"] === "Mix" &&
		!("steps.1.name" in d.cards["cards/c.cards.json"].a),
	JSON.stringify(d),
);
d = JSON.parse(
	withStrings("en", twoMix, [
		{
			entry: entry({
				key: "steps.2.name",
				item_key: null,
				source: "Mischen",
				text: null,
			}),
			text: "Blend",
		},
	]),
);
ok(
	"an item without a key is written by index",
	d.cards["cards/c.cards.json"].a["steps.2.name"] === "Blend" &&
		d.cards["cards/c.cards.json"].a["steps.Rühren.name"] === "Mix",
);
d = JSON.parse(
	withStrings("en", twoMix, [
		{
			entry: entry({
				key: "steps.0.name",
				item_key: "Rühren",
				source: "Rühren",
				text: "Mix",
			}),
			text: null,
		},
	]),
);
ok(
	"removing an item's string by its key",
	!("steps.Rühren.name" in d.cards["cards/c.cards.json"].a) &&
		d.cards["cards/c.cards.json"].a["steps.Schütteln.name"] === "Mix",
);

// ------------------------------------------------------------ a table without the language's column

plan = planTable(
	[
		["file", "card", "key", "source", "fr"],
		["cards/c.cards.json", "b", "title", "Birne, rund", "Poire"],
	],
	entries,
	"en",
);
ok(
	"a table for another language is refused, not read into this one",
	plan.error !== "" && plan.changes.length === 0 && /en/.test(plan.error),
	JSON.stringify(plan),
);
plan = planTable(
	[
		["File", "Card", "Key", "EN"],
		["cards/c.cards.json", "b", "title", "Pear"],
	],
	entries,
	"en",
);
ok(
	"the language's column, case ignored",
	plan.column === "EN" && plan.changes[0]?.text === "Pear",
);
plan = planTable(
	[
		["file", "card", "key", "translation"],
		["cards/c.cards.json", "b", "title", "Pear"],
	],
	entries,
	"en",
);
ok("a column named translation", plan.column === "translation");

// ------------------------------------------------------------ the preview

{
	const side = tilesFor("side", 2, 400, 400, 750, 1050);
	const stack = tilesFor("stack", 2, 400, 400, 750, 1050);
	ok("side by side: two columns", side.cols === 2 && side.row === 400);
	ok("one above the other: two rows", stack.cols === 1 && stack.row === 200);
	const big = tilesFor("side", 2, 800, 800, 750, 1050);
	const at = (t) => fitIn(t, 750, 1050);
	ok("a larger panel, a larger card", at(big).w > at(side).w * 1.8);
	const g = tilesFor("grid", 6, 900, 700, 750, 1050);
	ok("a grid that fits shows all", !g.scrolls && g.cols === 3);
	ok("wide cards stack up", tilesFor("grid", 3, 400, 700, 900, 300).cols === 1);
	const many = tilesFor("grid", 25, 464, 400, 750, 1050);
	ok("too many scroll", many.scrolls && many.cols === 4 && many.w >= 96);
	const top = inView(many, 25, 0, 400);
	ok("in view at the top", top.from === 0 && top.to < 24, JSON.stringify(top));
	const end = inView(many, 25, many.row * 7 - 400, 400);
	ok("in view at the end", end.to === 24 && end.from > 0, JSON.stringify(end));
	const none = tilesFor("grid", 3, 0, 0, 750, 1050);
	ok("no room, no size", fitIn(none, 750, 1050).w === 0);
	ok(
		"scale: sharp, in steps, at most full",
		scaleFor(100, 750) >= 200 / 750 &&
			scaleFor(100, 750) === scaleFor(101, 750) &&
			scaleFor(900, 750) === 1,
	);
}
{
	const doc = {
		cards: {
			"cards/c.cards.json": {
				a: { title: "Apple", "steps.Mix.name": "Stir" },
			},
		},
		designs: { "d.json": { "label.text": "STRENGTH" } },
	};
	const step = entry({ key: "steps.0.name", item_key: "Mix" });
	const label = entry({
		kind: "design",
		file: "d.json",
		card: null,
		key: "label.text",
		set: "other",
	});
	ok("the string of a card text", stringIn(doc, entry({})) === "Apple");
	ok("of a list item, by its key", stringIn(doc, step) === "Stir");
	ok("of a design text", stringIn(doc, label) === "STRENGTH");
	ok(
		"none",
		stringIn(doc, entry({ card: "b" })) === null &&
			stringIn(null, label) === null,
	);
	const all = [
		entry({}),
		entry({ key: "body" }),
		entry({ key: "no", needed: false }),
		entry({ card: "b", index: 1 }),
		label,
	];
	const texts = textsOfCard(all, "s", 0, new Set(["d.json"]));
	ok(
		"a card's texts, with its design's",
		texts.length === 4 && texts.includes(label),
	);
	const st = langState(texts, { doc, error: "", exists: true });
	ok(
		"missing counts what is needed",
		st.needed === 3 && st.missing.length === 1 && st.missing[0].key === "body",
	);
	ok(
		"no strings file: all missing",
		langState(texts, { doc: null, error: "", exists: false }).missing.length ===
			3,
	);
}

// ------------------------------------------------------------ identical texts and sorting

{
	const list = [
		entry({ card: "a", text: "Apple" }),
		entry({ card: "b" }),
		entry({ card: "c", text: "Pome" }),
		entry({ card: "d", text: "Apple" }),
		entry({ card: "b" }), // the same place again (a card id given twice)
		entry({ card: "e", source: "Birne", text: "Pear" }),
		entry({ card: "f", source: "Birne" }),
	];
	const plan = identicalPlan(list, list[0], "Apple");
	const ids = (l) => l.map((e) => e.card).join();
	ok(
		"identical: missing, different and equal others, each place once",
		ids(plan.missing) === "b" &&
			ids(plan.differing) === "c" &&
			ids(plan.equal) === "d",
		JSON.stringify([ids(plan.missing), ids(plan.differing), ids(plan.equal)]),
	);
	const fill = fillIdentical(list);
	ok(
		"fill: only where the strings agree, nothing overwritten",
		fill.changes.length === 1 &&
			fill.changes[0].entry.card === "f" &&
			fill.changes[0].text === "Pear" &&
			fill.conflicts === 1,
		JSON.stringify(fill),
	);

	const rows = makeRows(list, {
		params: new Map(),
		diagnostics: [],
		fit: () => undefined,
	});
	ok("rows count the places of a source text", rows[0].count === 4);
	const order = (sort) => {
		const at = sortOrder(rows, sort);
		return [...rows]
			.sort((a, b) => at.get(a.key) - at.get(b.key))
			.map((r) => r.entry.card)
			.join("");
	};
	ok(
		"by string: missing last in both directions",
		order({ col: "target", dir: 1 }) === "adecbbf" &&
			order({ col: "target", dir: -1 }) === "ceadbbf",
		`${order({ col: "target", dir: 1 })} ${order({ col: "target", dir: -1 })}`,
	);
	ok(
		"grouped: identical sources together",
		order("group") === "abcdbef",
		order("group"),
	);
	let s = nextSort(null, "source");
	const up = s?.dir;
	s = nextSort(s, "source");
	const down = s?.dir;
	ok(
		"a header: ascending, descending, off",
		up === 1 && down === -1 && nextSort(s, "source") === null,
	);
}

// ------------------------------------------------------------ the language check
{
	const sets = [
		{ name: "s", cards: [{ id: "a" }, { id: "b" }] },
		{ name: "s2", cards: [{ id: "a" }] },
	];
	const diag = (code, o = {}) => ({
		severity: "warning",
		code,
		file: "d.design.json",
		path: "/layers/0",
		message: `m${code}`,
		card: "a",
		...o,
	});
	const e = (o) => ({ ...entry({ needed: true, set: "s", index: 0 }), ...o });
	const entries = [
		e({}),
		e({ key: "note", text: "Note" }),
		e({ key: "cost", needed: false }),
		e({ card: "b", index: 1 }),
		e({ card: "b", index: 1, key: "note" }),
		// The same card file in another set.
		e({ set: "s2" }),
		e({ kind: "design", file: "d.design.json", card: null, key: "l.text" }),
	];
	const texts = new Map([
		[
			"en",
			{
				entries,
				diagnostics: [
					diag(2002, {
						file: "lang/en.strings.json",
						path: "/cards/cards~1c.cards.json/a/note",
					}),
					diag(1123, {
						file: "lang/en.strings.json",
						path: "/cards/x",
						card: null,
					}),
					diag(1124, { severity: "hint" }),
				],
			},
		],
		[
			"fr",
			{ entries: entries.map((x) => ({ ...x, text: "x" })), diagnostics: [] },
		],
	]);
	const byCard = new Map([
		["b", [diag(3203), diag(3217), diag(3301, { severity: "error" })]],
	]);
	const fit = (lang, set) =>
		lang === "fr" && set === "s" ? { byCard } : undefined;
	const rows = checkRows(["en", "fr"], sets, fit, texts);
	ok(
		"check list: in the order of the sets and cards, a card's languages together",
		rows.map((r) => `${r.set}/${r.name}/${r.lang}`).join(" ") ===
			"/lang/en.strings.json/en s/d.design.json/en s/a/en s/b/en s/b/fr s2/a/en",
		rows.map((r) => `${r.set}/${r.name}/${r.lang}`).join(" "),
	);
	const at = (set, name, lang) =>
		rows.find((r) => r.set === set && r.name === name && r.lang === lang);
	ok(
		"check list: the kinds of the problems",
		at("s", "b", "fr")
			.findings.map((f) => f.kind)
			.join() === "overflow,smaller,other" &&
			at("s", "b", "fr").findings[2].error,
	);
	ok(
		"check list: missing texts are one finding, with the first one to go to",
		at("s", "b", "en").missing === 2 &&
			at("s", "b", "en").findings.length === 1 &&
			at("s", "b", "en").findings[0].message === "No string for title, note" &&
			at("s", "b", "en").findings[0].text.endsWith("title"),
		JSON.stringify(at("s", "b", "en")),
	);
	ok(
		"check list: a string that is too long is its card's, an unused one the file's",
		at("s", "a", "en").findings.some(
			(f) => f.code === 2002 && f.text.endsWith("note"),
		) && at("", "lang/en.strings.json", "en").findings[0].code === 1123,
	);
	const all = {
		langs: new Set(["en", "fr"]),
		kinds: new Set(KINDS.map((k) => k.id)),
		set: "",
	};
	ok(
		"check list: no filter keeps all",
		filterChecks(rows, all).length === rows.length,
	);
	const small = filterChecks(rows, { ...all, kinds: new Set(["smaller"]) });
	ok(
		"check list: a kind keeps its findings only",
		small.length === 1 && small[0].findings.length === 1,
	);
	ok(
		"check list: a set",
		filterChecks(rows, { ...all, set: "s2" }).length === 1,
	);
	const c = checkCounts(rows, { ...all, langs: new Set(["fr"]) });
	ok(
		"check list: counts are with the other filters",
		c.langs.get("en") === 5 &&
			c.langs.get("fr") === 1 &&
			c.kinds.get("smaller") === 1 &&
			!c.kinds.has("missing"),
		JSON.stringify([[...c.langs], [...c.kinds]]),
	);
	const x = bytes("x");
	const f = new Map([
		["yoshida.json", x],
		["lang/en.strings.json", x],
		["lang/fr.strings.json", x],
	]);
	const put = (k) => new Map(f).set(k, bytes("y"));
	const without = new Map(f);
	without.delete("yoshida.json");
	ok(
		"a check holds while only reviews and other languages change",
		sameFor("en", f, put("qa.json")) &&
			sameFor("en", f, put("lang/fr.strings.json")) &&
			!sameFor("en", f, put("lang/en.strings.json")) &&
			!sameFor("en", f, put("yoshida.json")) &&
			!sameFor("en", f, put("new.png")) &&
			!sameFor("en", f, without),
	);
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall passed");
process.exit(failed ? 1 : 0);
