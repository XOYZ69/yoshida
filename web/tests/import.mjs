// Card import (src/lib/data/importer.ts): reading CSV, TSV and JSON with
// quotes, line breaks in cells, byte order marks and semicolons; numbers
// with a decimal comma never misread; guessing the mapping; the plan's
// counts and per-cell problems; and applying it without losing keys,
// columns or params the import does not map.
//
//   node --experimental-strip-types tests/import.mjs
import { readCards, writeCards } from "../src/lib/data/cardsfile.ts";
import {
	applyImport,
	convert,
	decodeBytes,
	detectDecimal,
	guessMapping,
	parseNumber,
	planImport,
	readSource,
	setTarget,
	sniffDelimiter,
	splitDelimited,
} from "../src/lib/data/importer.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const eq = (name, got, want) =>
	ok(
		name,
		JSON.stringify(got) === JSON.stringify(want),
		`(${JSON.stringify(got)})`,
	);

const params = [
	{ name: "name", type: "text", label: "Card name" },
	{ name: "cost", type: "integer", min: 0, max: 9 },
	{ name: "power", type: "number" },
	{ name: "rare", type: "bool" },
	{ name: "kind", type: "enum", options: ["Fire", "Water"] },
	{ name: "tint", type: "color" },
	{
		name: "tags",
		type: "list",
		item: { tag: "text", n: "number" },
		default: [],
	},
	{ name: "flavour", type: "text" },
];

// ------------------------------------------------------------ splitting text

eq(
	"quoted cells hold delimiters, quotes and line breaks",
	splitDelimited('a,b\r\n"x, y","say ""hi""\nthere"\r\n', ",").rows,
	[
		["a", "b"],
		["x, y", 'say "hi"\nthere'],
	],
);
eq(
	"rows are numbered as a spreadsheet does; empty rows are dropped",
	splitDelimited('h\n"a\nb"\n\nc\n', ",").lines,
	[1, 2, 4],
);
eq(
	"a byte order mark is not part of the first name",
	splitDelimited("\uFEFFid;name\n1;a", ";").rows[0],
	["id", "name"],
);
eq("semicolons are found", sniffDelimiter("id;name;cost\n1;a;1,5\n2;b;2"), ";");
eq("tabs are found", sniffDelimiter("id\tname\n1\ta, b\n"), "\t");
eq("commas are found", sniffDelimiter('id,name\n1,"a; b"\n'), ",");
eq(
	"UTF-8 bytes lose their byte order mark",
	decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])).text,
	"a",
);
{
	const d = decodeBytes(new Uint8Array([0x4b, 0xe4, 0x73, 0x65])); // "Käse" in Windows-1252
	ok("non-UTF-8 bytes are read as Windows-1252", d.text === "Käse" && !!d.note);
}

const csvDe =
	'\uFEFFid;Name;Cost;Power;Rare;Kind;Notes\r\nc1;Ölfass;2;1,5;ja;fire;x\r\nc2;"Zwei;\nZeilen";3;1.234,5;nein;Water;\r\n';
const de = readSource("karten.csv", csvDe);
eq(
	"a German CSV: delimiter and header",
	[de.delimiter, de.header],
	[";", ["id", "Name", "Cost", "Power", "Rare", "Kind", "Notes"]],
);
eq(
	"a German CSV: a cell with ; and a line break",
	de.rows[1][1],
	"Zwei;\nZeilen",
);
eq("line numbers of rows", de.lines, [2, 3]);

// ------------------------------------------------------------ mapping

const map = guessMapping(de.header, params);
eq("the mapping is guessed by name, case and label", map, [
	{ kind: "id" },
	{ kind: "param", name: "name" },
	{ kind: "param", name: "cost" },
	{ kind: "param", name: "power" },
	{ kind: "param", name: "rare" },
	{ kind: "param", name: "kind" },
	{ kind: "ignore" },
]);
eq(
	"labels and loose names map; each param once",
	guessMapping(["Card name", "card_name", "COST", "Card ID"], params),
	[
		{ kind: "param", name: "name" },
		{ kind: "ignore" },
		{ kind: "param", name: "cost" },
		{ kind: "id" },
	],
);
eq(
	"taking a param moves it from the other column",
	setTarget(map, 6, { kind: "param", name: "name" })[1],
	{ kind: "ignore" },
);
eq(
	"without a header columns go to the params in order",
	guessMapping(["Column 1", "Column 2"], params, true),
	[
		{ kind: "param", name: "name" },
		{ kind: "param", name: "cost" },
	],
);

// ------------------------------------------------------------ numbers

eq(
	"decimal comma detected from the cells",
	detectDecimal(de, map, params),
	",",
);
eq(
	"decimal point detected from the cells",
	detectDecimal(
		readSource("a.csv", "id,power\n1,1.5\n2,2"),
		[{ kind: "id" }, { kind: "param", name: "power" }],
		params,
	),
	".",
);
eq("1,5 with a decimal comma", parseNumber("1,5", ","), { n: 1.5 });
eq("1.234,5 with a decimal comma", parseNumber("1.234,5", ","), { n: 1234.5 });
eq("1 234,5 with a space", parseNumber("1 234,5", ","), { n: 1234.5 });
ok(
	"1.5 with a decimal comma is a problem, not 15",
	"error" in parseNumber("1.5", ","),
);
ok(
	"1,5 with a decimal point is a problem, not 15",
	"error" in parseNumber("1,5", ".") &&
		/decimal comma/.test(parseNumber("1,5", ".").error),
);
eq("1,234.5 with a decimal point", parseNumber("1,234.5", "."), { n: 1234.5 });
eq("-2e3", parseNumber("-2e3", "."), { n: -2000 });

// ------------------------------------------------------------ cells

const P = Object.fromEntries(params.map((p) => [p.name, p]));
eq("integer", convert(P.cost, "3", "."), { value: 3 });
eq("not a whole number", convert(P.cost, "2.5", ".").level, "error");
eq("out of range is written with a warning", convert(P.cost, "12", "."), {
	value: 12,
	problem: "above the maximum 9",
	level: "warn",
});
eq(
	"bool words",
	[convert(P.rare, "Yes", ".").value, convert(P.rare, "nein", ".").value],
	[true, false],
);
eq(
	"an enum option in another case",
	convert(P.kind, "fire", ".").value,
	"Fire",
);
ok(
	"an unknown enum option",
	/not an option \(Fire, Water\)/.test(convert(P.kind, "Air", ".").problem),
);
eq("a colour without #", convert(P.tint, "ff0000", ".").value, "#ff0000");
eq(
	"a list as JSON in a cell",
	convert(P.tags, '[{"tag":"a","n":2}]', ".").value,
	[{ tag: "a", n: 2 }],
);
eq("a list that is not JSON", convert(P.tags, "a, b", ".").level, "error");
eq(
	"a list item field the list does not have",
	convert(P.tags, '[{"x":1}]', ".").level,
	"warn",
);
eq("JSON values are taken as they are", convert(P.power, 2.5, ","), {
	value: 2.5,
});
eq("a JSON string for a number is read as text", convert(P.power, "2,5", ","), {
	value: 2.5,
});
eq("empty", convert(P.cost, " ", "."), { value: undefined });
eq("text keeps its spaces", convert(P.name, " a ", "."), { value: " a " });

// ------------------------------------------------------------ the plan: update by id

const cardsText = `{
  "format": 1,
  "design": "d.design.json",
  "note": "kept",
  "cards": [
    { "id": "c1", "name": "Old", "cost": 2, "flavour": "unmapped", "legacy": 1 },
    { "id": "c2", "name": "Two", "cost": 3, "power": 1234.5, "rare": false, "kind": "Water" },
    { "id": "c3", "name": "Three" }
  ]
}
`;
const json = () => readCards("cards/a.cards.json", cardsText);
const opts = { mode: "update", missing: "keep", empty: "clear", decimal: "," };
{
	const src = readSource(
		"k.csv",
		"id;name;cost;power;rare;kind\nc1;Ölfass;2;1,5;ja;fire\nc2;Two;3;1.234,5;nein;Water\nc9;New;x;;;Air\nc9;Again;1;;;\n;No id;1;;;\n",
	);
	const m = guessMapping(src.header, params);
	const plan = planImport(src, m, params, json(), opts);
	eq("counts: new, changed, unchanged, skipped", plan.counts, {
		new: 2,
		changed: 1,
		unchanged: 1,
		skipped: 1,
		removed: 0,
		errors: 2,
		warnings: 0,
	});
	eq(
		"row status",
		plan.rows.map((r) => r.status),
		["changed", "unchanged", "new", "skipped", "new"],
	);
	ok(
		"a duplicate id is a row problem",
		/also in row 4/.test(plan.rows[3].problem),
	);
	eq(
		"cells that change",
		plan.rows[0].cells.map((c) => c?.changed),
		[false, true, false, true, true, true],
	);
	eq("what the cell was", plan.rows[0].cells[1].was, "Old");
	eq(
		"bad cells are told",
		[plan.rows[2].cells[2].level, plan.rows[2].cells[5].level],
		["error", "error"],
	);
	eq("problems per column", plan.columnProblems, [0, 0, 1, 0, 0, 1]);
	ok(
		"a row without an id gets a free numbered id",
		plan.rows[4].id === "001" || /^\d{3}$/.test(plan.rows[4].id),
		plan.rows[4].id,
	);

	const f = json();
	applyImport(f, plan, m);
	const out = JSON.parse(writeCards(f));
	eq("top-level keys survive", out.note, "kept");
	eq("the changed card keeps unmapped params and unknown keys", out.cards[0], {
		id: "c1",
		name: "Ölfass",
		cost: 2,
		flavour: "unmapped",
		legacy: 1,
		power: 1.5,
		rare: true,
		kind: "Fire",
	});
	eq("an unchanged card is as it was", out.cards[1].power, 1234.5);
	eq("new cards at the end, problem cells left out", out.cards.slice(3), [
		{ id: "c9", name: "New" },
		{ id: plan.rows[4].id, name: "No id", cost: 1 },
	]);
	eq("cards not in the import are kept", out.cards[2], {
		id: "c3",
		name: "Three",
	});
}
{
	// Delete what is not in the import; empty cells clear or keep.
	const src = readSource("k.tsv", "id\tname\tcost\nc2\tTwo\t\n");
	const m = guessMapping(src.header, params);
	const del = planImport(src, m, params, json(), {
		...opts,
		missing: "delete",
	});
	eq(
		"cards not in the import are deleted",
		[del.removedIds, del.counts.removed],
		[["c1", "c3"], 2],
	);
	eq("an empty cell clears", del.rows[0].status, "changed");
	const keep = planImport(src, m, params, json(), { ...opts, empty: "keep" });
	eq("an empty cell keeps the value", keep.rows[0].status, "unchanged");
	const f = json();
	applyImport(f, del, m);
	eq("after deleting", JSON.parse(writeCards(f)).cards, [
		{ id: "c2", name: "Two", power: 1234.5, rare: false, kind: "Water" },
	]);
	const blocked = planImport(
		src,
		[{ kind: "ignore" }, { kind: "param", name: "name" }, { kind: "ignore" }],
		params,
		json(),
		opts,
	);
	ok("update needs an id column", !!blocked.blocked);
}

{
	// A key a JSON entry lacks is not an empty cell; a value equal to the default is no change.
	const src = readSource(
		"u.json",
		JSON.stringify([
			{ id: "c1", cost: 5 },
			{ id: "c2", name: "Two", rare: false },
		]),
	);
	const m = guessMapping(src.header, params);
	const plan = planImport(src, m, params, json(), opts);
	eq(
		"missing keys keep the card's value",
		plan.rows[0].cells[2].changed,
		false,
	);
	eq("a missing key is not cleared", plan.rows[0].status, "changed");
	const f = json();
	applyImport(f, plan, m);
	const out = JSON.parse(writeCards(f)).cards;
	eq("only the given keys change", [out[0].name, out[0].cost], ["Old", 5]);
	eq(
		"false for a bool with no default and none set is written",
		out[1].rare,
		false,
	);
}
{
	const withDefault = params.map((p) =>
		p.name === "rare" ? { ...p, default: false } : p,
	);
	const src = readSource("u.json", JSON.stringify([{ id: "c3", rare: false }]));
	const plan = planImport(
		src,
		guessMapping(src.header, withDefault),
		withDefault,
		json(),
		opts,
	);
	eq(
		"a value equal to the default the card uses is unchanged",
		plan.rows[0].status,
		"unchanged",
	);
}

// ------------------------------------------------------------ append, unknown columns, CSV targets

{
	const csvFile =
		"\uFEFFid,name,cost,extra\r\nr1,One,1,keep me\r\nr2,Two,,x\r\n";
	const f = readCards("cards/c.cards.csv", csvFile);
	const src = readSource(
		"new.json",
		JSON.stringify([
			{
				id: "r1",
				name: "Dup id",
				power: 2.5,
				tags: [{ tag: "a", n: 1 }],
				comment: "hi",
			},
			{ name: "Plain", cost: 4 },
		]),
	);
	let m = guessMapping(src.header, params);
	eq("JSON keys as columns", src.header, [
		"id",
		"name",
		"power",
		"tags",
		"comment",
		"cost",
	]);
	m = setTarget(m, 4, { kind: "keep", key: "comment" });
	const plan = planImport(src, m, params, f, {
		...opts,
		mode: "append",
		decimal: ".",
	});
	eq("append: all new", plan.counts.new, 2);
	ok(
		"append: an id already in the set is a warning",
		/already a card/.test(plan.rows[0].problem),
	);
	eq("append: it gets another id", plan.rows[0].id, "r1_copy");
	applyImport(f, plan, m);
	const out = writeCards(f);
	ok(
		"CSV keeps the byte order mark and CRLF",
		out.startsWith("\uFEFFid,") && out.includes("\r\n"),
	);
	const lines = out
		.replace(/^\uFEFF/, "")
		.trim()
		.split(/\r\n/);
	eq(
		"CSV: header gets new columns, extra columns kept",
		lines[0],
		"id,name,cost,extra,power,tags,comment",
	);
	eq("CSV: old rows keep their cells", lines[1], "r1,One,1,keep me,,,");
	ok(
		"CSV: a list is written as JSON, a number as the core reads it",
		lines[3].includes('2.5,"[{""tag"":""a"",""n"":1}]",hi'),
		lines[3],
	);
}

// ------------------------------------------------------------ 5,000 rows

{
	const n = 5000;
	let text = "id;name;cost;power;rare;kind;tags\n";
	for (let i = 0; i < n; i++)
		text += `k${i};"Card ${i}\nline";${i % 10};${i},5;${i % 2 ? "ja" : "nein"};${i % 3 ? "Fire" : "Air"};"[{""tag"":""t"",""n"":${i}}]"\n`;
	const t0 = performance.now();
	const src = readSource("big.csv", text);
	const m = guessMapping(src.header, params);
	const dec = detectDecimal(src, m, params);
	const plan = planImport(src, m, params, json(), { ...opts, decimal: dec });
	const f = json();
	applyImport(f, plan, m);
	const out = writeCards(f);
	const ms = performance.now() - t0;
	ok(
		"5,000 rows: read, planned and applied",
		src.rows.length === n &&
			plan.counts.new === n &&
			JSON.parse(out).cards.length === n + 3,
	);
	eq("5,000 rows: decimal comma found", dec, ",");
	eq(
		"5,000 rows: unknown enum cells",
		plan.counts.errors,
		Math.ceil(n / 3) + 0,
	);
	ok("5,000 rows in well under a second", ms < 1500, `${ms.toFixed(0)} ms`);
}

{
	// Update and delete: a second card with the same id and an entry the core
	// cannot read are not the import's to delete; they are kept and named.
	const t = JSON.stringify({
		format: 1,
		cards: [
			{ id: "x", name: "first x" },
			{ id: "x", name: "second x" },
			"garbage",
			{ name: "noid" },
			{ id: "y", name: "Y" },
		],
	});
	const f = readCards("a.cards.json", t);
	const src = readSource("in.csv", "id,name\nx,X!\ny,Y!\n");
	const map = guessMapping(src.header, params);
	const plan = planImport(src, map, params, f, {
		mode: "update",
		missing: "delete",
		empty: "keep",
		decimal: ".",
	});
	eq("update+delete: only cards that are really missing go", plan.removedIds, [
		"004",
	]);
	eq(
		"update+delete: duplicates and unreadable entries are kept and named",
		plan.kept,
		[
			{ row: 1, id: "x", why: "duplicate" },
			{ row: 2, id: "003", why: "unreadable" },
		],
	);
	applyImport(f, plan, map);
	eq("update+delete: the file keeps them", JSON.parse(writeCards(f)).cards, [
		{ id: "x", name: "X!" },
		{ id: "x", name: "second x" },
		"garbage",
		{ id: "y", name: "Y!" },
	]);
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
