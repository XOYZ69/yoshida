// The Data stage's pure logic: reading and writing card files without
// losing anything (src/lib/data/cardsfile.ts), cell values by param type
// (cells.ts), clipboard ranges (tsv.ts), and filter and sort (view.ts).
//
//   node --experimental-strip-types tests/data.mjs
import {
	addCards,
	applyEdits,
	cardCount,
	cardText,
	colOf,
	deleteCards,
	duplicateCards,
	extraKeys,
	moveCards,
	rawValue,
	readCards,
	reorderCards,
	rowId,
	rowOk,
	writeCards,
} from "../src/lib/data/cardsfile.ts";
import {
	blankItem,
	compareValues,
	decode,
	listItems,
	listValue,
	parseCell,
	summary,
	toText,
} from "../src/lib/data/cells.ts";
import { parseTsv, writeTsv } from "../src/lib/data/tsv.ts";
import { nextSort, parseFilter, viewOrder } from "../src/lib/data/view.ts";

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

// ------------------------------------------------------------ JSON card files

const jsonText = `{
  "$schema": "../schema/cards.schema.json",
  "format": 1,
  "design": "designs/a.design.json",
  "note": "kept",
  "cards": [
    { "id": "a", "name": "Alpha", "cost": 2, "legacy": "not a param" },
    { "name": "Beta", "_width": 400 },
    "not a card",
    { "id": "d", "tags": [{ "tag": "x" }] }
  ]
}
`;
{
	const f = readCards("cards/a.cards.json", jsonText);
	eq("json: rows", cardCount(f), 4);
	eq(
		"json: ids, own or by position",
		[0, 1, 2, 3].map((i) => rowId(f, i)),
		["a", "002", "003", "d"],
	);
	eq(
		"json: a non-object row is not a card",
		[0, 1, 2, 3].map((i) => rowOk(f, i)),
		[true, true, false, true],
	);
	eq(
		"json: raw values",
		[rawValue(f, 0, "cost"), rawValue(f, 1, "cost")],
		[2, undefined],
	);
	eq("json: extra keys", extraKeys(f, new Set(["name", "cost", "tags"])), [
		"legacy",
		"_width",
	]);

	applyEdits(f, [
		{ row: 0, key: "cost", value: 3 },
		{ row: 1, key: "cost", value: 5 },
		{ row: 0, key: "name", value: undefined },
	]);
	const out = writeCards(f);
	const back = JSON.parse(out);
	eq(
		"json: edits land on their rows",
		[back.cards[0].cost, back.cards[1].cost, back.cards[0].name],
		[3, 5, undefined],
	);
	ok(
		"json: top-level keys kept",
		back.$schema && back.note === "kept" && back.design,
	);
	ok(
		"json: unknown card keys kept",
		back.cards[0].legacy === "not a param" && back.cards[1]._width === 400,
	);
	ok("json: a broken row stays as it was", back.cards[2] === "not a card");
	let threw = false;
	try {
		applyEdits(f, [{ row: 2, key: "cost", value: 1 }]);
	} catch {
		threw = true;
	}
	ok("json: editing a row the core cannot read is refused", threw);
	ok(
		"json: canonical layout",
		out.endsWith("}\n") && out.includes('\n  "cards": [\n'),
	);
}

{
	// Structural changes keep position-based ids.
	const f = readCards(
		"x.cards.json",
		JSON.stringify({
			format: 1,
			design: "d",
			cards: [{ n: 1 }, { n: 2 }, { n: 3 }],
		}),
	);
	const at = addCards(f, 0);
	eq("add: position", at, [0]);
	eq(
		"add: ids of moved cards are written first",
		[0, 1, 2, 3].map((i) => rowId(f, i)),
		["004", "001", "002", "003"],
	);
	const copies = duplicateCards(f, [1, 2]);
	eq("duplicate: after the last selected", copies, [3, 4]);
	eq(
		"duplicate: ids",
		[0, 1, 2, 3, 4, 5].map((i) => rowId(f, i)),
		["004", "001", "002", "001_copy", "002_copy", "003"],
	);
	eq("duplicate: values copied", f.cards[3].n, 1);
	const moved = moveCards(f, [3, 4], -1);
	eq("move: block up", moved, [2, 3]);
	eq(
		"move: order",
		[0, 1, 2, 3, 4, 5].map((i) => rowId(f, i)),
		["004", "001", "001_copy", "002_copy", "002", "003"],
	);
	eq("move: at the edge", moveCards(f, [0], -1), null);
	deleteCards(f, [0, 5]);
	eq(
		"delete",
		[0, 1, 2, 3].map((i) => rowId(f, i)),
		["001", "001_copy", "002_copy", "002"],
	);
	reorderCards(f, [3, 2, 1, 0]);
	eq(
		"reorder",
		[0, 1, 2, 3].map((i) => rowId(f, i)),
		["002", "002_copy", "001_copy", "001"],
	);
	applyEdits(f, [{ row: 0, key: "id", value: "zz" }]);
	eq("rename puts the id first", Object.keys(f.cards[0]), ["id", "n"]);
}

{
	// No positions change: no ids are added.
	const src = JSON.stringify({
		format: 1,
		design: "d",
		cards: [{ n: 1 }, { n: 2 }],
	});
	const f = readCards("x.cards.json", src);
	addCards(f, 2);
	ok(
		"add at the end leaves the others alone",
		!("id" in f.cards[0]) && !("id" in f.cards[1]),
	);
	eq("its id", rowId(f, 2), "003");
}

// ------------------------------------------------------------ CSV card files

const csvText =
	'\uFEFFid,name, cost ,notes\r\na,Alpha,2,"line 1\nline 2"\r\nb,Beta,,x\r\nc,short\r\n';
{
	const f = readCards("cards/a.cards.csv", csvText);
	eq("csv: rows", cardCount(f), 3);
	eq(
		"csv: a short row is not a card",
		[0, 1, 2].map((i) => rowOk(f, i)),
		[true, true, false],
	);
	eq("csv: header names are trimmed", rawValue(f, 0, "cost"), "2");
	eq("csv: empty cell is no value", rawValue(f, 1, "cost"), undefined);
	eq("csv: a line break in a cell", rawValue(f, 0, "notes"), "line 1\nline 2");
	applyEdits(f, [
		{ row: 1, key: "cost", value: 7 },
		{ row: 0, key: "tags", value: [{ tag: "x" }] },
	]);
	const out = writeCards(f);
	ok("csv: keeps the byte order mark", out.startsWith("\uFEFF"));
	ok(
		"csv: keeps CRLF line ends",
		out.includes("\r\nb,Beta,7,x,\r\n"),
		JSON.stringify(out),
	);
	ok(
		"csv: a line break inside a cell stays LF",
		out.includes('"line 1\nline 2"'),
	);
	ok(
		"csv: header kept as written",
		out.startsWith("\uFEFFid,name, cost ,notes,tags\r\n"),
	);
	ok("csv: a new column for a new param", out.includes('"[{""tag"":""x""}]"'));
	ok("csv: the short row is kept", out.includes("\r\nc,short\r\n"));
	const again = readCards("cards/a.cards.csv", out);
	eq(
		"csv: reads back",
		[rawValue(again, 1, "cost"), rawValue(again, 0, "notes")],
		["7", "line 1\nline 2"],
	);
	applyEdits(f, [{ row: 0, key: "cost", value: undefined }]);
	eq("csv: clearing empties the cell", rawValue(f, 0, "cost"), undefined);
}

{
	// The editor's decoded text has lost the byte order mark; the bytes tell.
	const f = readCards("x.cards.csv", "id,name\r\na,A\r\n", true);
	applyEdits(f, [{ row: 0, key: "name", value: "B" }]);
	eq(
		"csv: a byte order mark known from the bytes is kept",
		writeCards(f),
		"\uFEFFid,name\r\na,B\r\n",
	);
}

{
	const f = readCards("x.cards.csv", "name\nA\nB\n");
	addCards(f, 0);
	eq("csv: an id column is added for new cards", f.header, ["id", "name"]);
	eq(
		"csv: ids",
		[0, 1, 2].map((i) => rowId(f, i)),
		["003", "001", "002"],
	);
	ok("csv: LF stays LF", !writeCards(f).includes("\r"));
	duplicateCards(f, [1]);
	eq("csv: duplicate", f.rows[2], ["001_copy", "A"]);
}

// ------------------------------------------------------------ cells

const num = { type: "number", min: 0, max: 10 };
const int = { type: "integer" };
const en = { type: "enum", options: ["red", "Blue"] };
const list = {
	type: "list",
	item: { tag: "enum", n: "number" },
	item_defs: {
		tag: { type: "enum", options: ["x", "y"] },
		n: { type: "number", default: 1 },
	},
	default: [],
};
eq("parse number", parseCell(num, " 3.5 "), { ok: true, value: 3.5 });
eq("parse decimal comma", parseCell(num, "1,5"), { ok: true, value: 1.5 });
ok("parse not a number", !parseCell(num, "abc").ok);
ok("parse integer refuses 1.5", !parseCell(int, "1.5").ok);
eq("parse empty clears", parseCell(num, ""), { ok: true, value: undefined });
eq(
	"parse bool",
	["yes", "0", "TRUE", "x"].map((s) => parseCell({ type: "bool" }, s).value),
	[true, false, true, true],
);
eq("parse enum, other case", parseCell(en, "blue"), {
	ok: true,
	value: "Blue",
});
ok("parse enum, unknown", !parseCell(en, "green").ok);
eq("parse colour without #", parseCell({ type: "color" }, "ff0000"), {
	ok: true,
	value: "#ff0000",
});
ok("parse colour, bad", !parseCell({ type: "color" }, "#12").ok);
eq("parse text keeps spaces and lines", parseCell({ type: "text" }, " a\nb "), {
	ok: true,
	value: " a\nb ",
});
eq("parse list", parseCell(list, '[{"tag":"x"}]'), {
	ok: true,
	value: [{ tag: "x" }],
});
ok("parse list, bad", !parseCell(list, "x, y").ok);

eq("decode csv number", decode(num, "4"), { value: 4 });
eq("decode out of range", decode(num, 11).bad, "above the maximum 10");
eq("decode csv bool", decode({ type: "bool" }, "true"), { value: true });
ok("decode bad csv bool", !!decode({ type: "bool" }, "yes").bad);
eq("decode csv list", decode(list, '[{"tag":"y"}]').value, [{ tag: "y" }]);
ok("decode enum not an option", !!decode(en, "green").bad);
ok(
	"decode text too long",
	!!decode({ type: "text", max_length: 2 }, "abc").bad,
);

eq(
	"toText",
	[toText(undefined), toText(2), toText(true), toText([1])],
	["", "2", "true", "[1]"],
);
eq(
	"summary list",
	summary(list, [{ tag: "x", n: 2 }, { tag: "y" }]),
	"x 2 · y",
);
eq("summary multiline", summary({ type: "text" }, "a\nb"), "a ↵ b");
eq(
	"summary bool",
	[summary({ type: "bool" }, true), summary({ type: "bool" }, false)],
	["✓", "–"],
);

const withDefault = {
	...list,
	default: [
		{ tag: "x", n: 1 },
		{ tag: "y", n: 2 },
	],
};
eq(
	"list: changes to the default are applied",
	listItems(withDefault, { 1: { n: 5 } }),
	[
		{ tag: "x", n: 1 },
		{ tag: "y", n: 5 },
	],
);
eq(
	"list: same length saves changes only",
	listValue(withDefault, [
		{ tag: "x", n: 1 },
		{ tag: "y", n: 9 },
	]),
	{ 1: { n: 9 } },
);
eq(
	"list: unchanged is cleared",
	listValue(withDefault, [
		{ tag: "x", n: 1 },
		{ tag: "y", n: 2 },
	]),
	undefined,
);
eq("list: another length saves all", listValue(withDefault, [{ tag: "x" }]), [
	{ tag: "x" },
]);
eq("list: a blank item leaves defaulted fields out", blankItem(list), {
	tag: "x",
});

eq(
	"compare numbers",
	[10, 2, 1].sort((a, b) => compareValues(num, a, b)),
	[1, 2, 10],
);
eq(
	"compare text naturally",
	["card 10", "card 2"].sort((a, b) => compareValues({ type: "text" }, a, b)),
	["card 2", "card 10"],
);

// ------------------------------------------------------------ TSV

eq("tsv: cells and rows", parseTsv("a\tb\r\nc\td\r\n"), [
	["a", "b"],
	["c", "d"],
]);
eq(
	"tsv: quoted cell with tab, line break and quotes",
	parseTsv('"x\ty\nz ""q"""\t2'),
	[['x\ty\nz "q"', "2"]],
);
eq("tsv: a lone quote is text", parseTsv('"hello\tb'), [['"hello', "b"]]);
eq("tsv: empty cells", parseTsv("a\t\tc\n\tb\t"), [
	["a", "", "c"],
	["", "b", ""],
]);
eq("tsv: one value", parseTsv("just this"), [["just this"]]);
const rows = [
	["a", 'b "c"'],
	["line\nbreak", "tab\there"],
];
eq("tsv: round trip", parseTsv(writeTsv(rows)), rows);

// ------------------------------------------------------------ filter and sort

const cards = [
	{ id: "001", name: "Dragon", cost: 5 },
	{ id: "002", name: "Elf", cost: undefined },
	{ id: "003", name: "dragonfly", cost: 1 },
	{ id: "004", name: "Orc", cost: 3 },
];
const src = {
	count: cards.length,
	text: (i, k) => toText(cards[i][k]),
	hay: (i) => Object.values(cards[i]).map(toText).join(" ").toLowerCase(),
	value: (i, k) => cards[i][k],
	compare: (k, a, b) =>
		compareValues(k === "cost" ? num : { type: "text" }, a, b),
};
const keys = ["id", "name", "cost"];
eq("filter: words", viewOrder(src, parseFilter("drag", keys), null), [0, 2]);
eq("filter: column", viewOrder(src, parseFilter("Name:orc", keys), null), [3]);
eq(
	"filter: empty column",
	viewOrder(src, parseFilter("cost:", keys), null),
	[1],
);
eq("filter: unknown column is a word", parseFilter("foo:bar", keys).any, [
	"foo:bar",
]);
eq("filter: quoted", parseFilter('name:"big dragon"', keys).by, [
	{ key: "name", text: "big dragon" },
]);
eq(
	"sort: up, empty last",
	viewOrder(src, parseFilter("", keys), { key: "cost", dir: 1 }),
	[2, 3, 0, 1],
);
eq(
	"sort: down, empty still last",
	viewOrder(src, parseFilter("", keys), { key: "cost", dir: -1 }),
	[0, 3, 2, 1],
);
eq(
	"sort: with a filter and a condition",
	viewOrder({ ...src, keep: (i) => i !== 0 }, parseFilter("drag", keys), {
		key: "name",
		dir: 1,
	}),
	[2],
);
eq(
	"next sort cycles",
	[
		nextSort(null, "a"),
		nextSort({ key: "a", dir: 1 }, "a"),
		nextSort({ key: "a", dir: -1 }, "a"),
		nextSort({ key: "a", dir: -1 }, "b"),
	],
	[{ key: "a", dir: 1 }, { key: "a", dir: -1 }, null, { key: "b", dir: 1 }],
);

// ------------------------------------------------------------ files the core reads, kept as they are

const throws = (name, fn, re) => {
	try {
		fn();
		ok(name, false, "(did not throw)");
	} catch (e) {
		ok(name, re.test(e.message), `(${e.message})`);
	}
};
throws(
	"csv: a quote inside an unquoted field cannot be read (as the core)",
	() => readCards("a.cards.csv", 'id,name\na,5" tall\nb,B\nc,C\n'),
	/line 2: quote inside an unquoted field/,
);
throws(
	"csv: an unterminated quote cannot be read",
	() => readCards("a.cards.csv", 'id,name\na,"open\nb,B\n'),
	/line 2: unterminated quoted field/,
);
throws(
	"csv: text after a closing quote cannot be read",
	() => readCards("a.cards.csv", 'id,name\na,"x"y\n'),
	/unexpected character after a quoted field/,
);
eq(
	"csv: quoted cells with breaks, quotes and commas read",
	readCards("a.cards.csv", 'id,note\na,"x, ""y""\nz"\nb,\n').rows,
	[
		["a", 'x, "y"\nz'],
		["b", ""],
	],
);
eq(
	"csv: line ends come from record ends, not a break inside a cell",
	readCards("a.cards.csv", 'id,note\na,"x\r\ny"\nb,B\n').eol,
	"\n",
);
eq(
	"csv: CRLF record ends",
	readCards("a.cards.csv", "id,note\r\na,1\r\n").eol,
	"\r\n",
);
{
	const f = readCards("a.cards.csv", "id,name\na,A\nb,B,oops\nc,C\n");
	throws(
		"csv: a column is not added when it would turn a bad row into a card",
		() => applyEdits(f, [{ row: 0, key: "cost", value: 3 }]),
		/card 2 .*3 cells/,
	);
	const g = readCards("a.cards.csv", "id,name,cost\na,A,1\nb,B\nc,C,3\n");
	applyEdits(g, [{ row: 0, key: "power", value: 7 }]);
	eq(
		"csv: a short bad row stays as written when a column is added",
		writeCards(g),
		"id,name,cost,power\na,A,1,7\nb,B\nc,C,3,\n",
	);
	const h = readCards("a.cards.csv", "name,cost\nA,1\nB,2,extra\nC,3\nD,4\n");
	throws(
		"csv: ids are not pinned when the id column would turn a bad row into a card",
		() => deleteCards(h, [0]),
		/card 2 /,
	);
}
{
	const f = readCards("a.cards.csv", "name\nA\nB\nC\n");
	applyEdits(f, [{ row: 1, key: "name", value: undefined }]);
	const g = readCards("a.cards.csv", writeCards(f));
	eq(
		"csv: clearing the only cell of a one-column file keeps the card and its id",
		[cardCount(g), [0, 1, 2].map((i) => rowId(g, i))],
		[3, ["001", "002", "003"]],
	);
	const i = readCards("a.cards.csv", "id\nx\ny\n");
	applyEdits(i, [{ row: 0, key: "id", value: "" }]);
	eq(
		"csv: clearing the id of a one-column id file keeps the card",
		writeCards(i),
		"id\n001\ny\n",
	);
}
{
	const f = readCards("a.cards.csv", "id,\tname, cost \na,A,1\n");
	eq(
		"csv: header names are trimmed of spaces only (as the core)",
		[colOf(f, "name"), colOf(f, "cost"), extraKeys(f, new Set(["cost"]))],
		[-1, 2, ["\tname"]],
	);
}
throws(
	"text: a card file that is not UTF-8 is not edited",
	() =>
		cardText(
			"a.cards.csv",
			Uint8Array.from([...Buffer.from("id,name\na,Caf"), 0xe9, 0x0a]),
		),
	/not UTF-8/,
);
eq(
	"text: UTF-8 reads",
	cardText("a.cards.csv", new TextEncoder().encode("id\né\n")),
	"id\né\n",
);

{
	const lf = {
		type: "list",
		item: { tag: "text", n: "number" },
		item_defs: { n: { type: "number", default: 1 } },
		default: [
			{ tag: "fire", n: 2 },
			{ tag: "water", n: 3 },
		],
	};
	const own = [{ tag: "fire" }, { tag: "air" }];
	const items = listItems(lf, own);
	items[1] = { ...items[1], tag: "earth" };
	eq(
		"list: a card's own full list stays a full list",
		listValue(lf, items, own),
		[{ tag: "fire" }, { tag: "earth" }],
	);
	const diff = { 1: { n: 5 } };
	const d2 = listItems(lf, diff);
	d2[0] = { ...d2[0], n: 4 };
	eq("list: a card's changes stay changes", listValue(lf, d2, diff), {
		0: { n: 4 },
		1: { n: 5 },
	});
	const d3 = listItems(lf, undefined);
	delete d3[0].n;
	eq(
		"list: a field cleared back to the item default is saved as a full list",
		listValue(lf, d3, undefined),
		[{ tag: "fire" }, { tag: "water", n: 3 }],
	);
}
{
	const n = { type: "number" };
	for (const s of ["1,500", "12,345", "-1,000"])
		ok(
			`parse refuses the ambiguous ${s}`,
			/could be/.test(parseCell(n, s).error ?? ""),
			JSON.stringify(parseCell(n, s)),
		);
	for (const s of ["0x1F", "0b11", "0o7", "1_000", "Infinity"])
		ok(
			`parse refuses ${s}`,
			!parseCell(n, s).ok,
			JSON.stringify(parseCell(n, s)),
		);
	eq(
		"parse keeps decimal forms",
		["1,5", "0,500", "1.500", "1e3", "-.5", "+2"].map(
			(s) => parseCell(n, s).value,
		),
		[1.5, 0.5, 1.5, 1000, -0.5, 2],
	);
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
