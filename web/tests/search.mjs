// Project-wide search and replace (src/lib/search/): the core's JSON rules
// (duplicate keys, trailing commas, comments, numbers out of range), plain
// and regex queries with case and whole word, file kinds, byte order marks,
// CRLF and files that are not UTF-8, the replacement's $1 and escapes,
// refusing a change that would make a file unreadable (strings files of
// translations included) or shift CSV cells,
// and where a match leads (card, layer and field, params, line).
//
//   node --experimental-strip-types tests/search.mjs

import { spawnSync } from "node:child_process";
import {
	checkChange,
	coreJsonError,
	fileProblem,
} from "../src/lib/search/check.ts";
import {
	changedSince,
	compile,
	csvCellAt,
	decodeText,
	emptyQuery,
	expand,
	jsonPathAt,
	kindOf,
	matchesIn,
	planReplace,
	searchFiles,
	spotAt,
} from "../src/lib/search/find.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const eq = (name, got, want) =>
	ok(
		name,
		JSON.stringify(got) === JSON.stringify(want),
		JSON.stringify(got) === JSON.stringify(want)
			? ""
			: `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`,
	);
const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(b);
const q = (o) => ({ ...emptyQuery(), ...o });

// ------------------------------------------------------------ the core's JSON

ok(
	"json: plain object",
	coreJsonError('{ "a": [1, 2.5, -3e2, true, null, "x"] }') === null,
);
eq(
	"json: duplicate key",
	coreJsonError('{"a": 1, "a": 2}')?.message,
	"duplicate key",
);
eq(
	"json: duplicate key after an escape",
	coreJsonError('{"a": 1, "\\u0061": 2}')?.message,
	"duplicate key",
);
ok(
	"json: escaped keys that differ",
	coreJsonError('{"a\\nb": 1, "anb": 2}') === null,
);
eq(
	"json: trailing comma",
	coreJsonError('{"a": [1,]}')?.message,
	"trailing comma is not allowed in JSON",
);
ok(
	"json: comment",
	/comments/.test(coreJsonError("[ // x\n1]")?.message ?? ""),
);
eq(
	"json: out of range",
	coreJsonError('{"a": 1e999}')?.message,
	"number out of range",
);
eq(
	"json: byte order mark",
	coreJsonError('﻿{"a": 1}')?.message,
	"expected a value",
);
eq(
	"json: control character",
	coreJsonError('{"a": "x\ty"}')?.message,
	"control character in string (use \\n)",
);
eq(
	"json: lone surrogate",
	coreJsonError('"\\ud800"')?.message,
	"lone surrogate in \\u escape",
);
ok(
	"json: deep nesting",
	coreJsonError(`${"[".repeat(130)}${"]".repeat(130)}`)?.message ===
		"nesting is too deep",
);
ok(
	"json: content after",
	/after the end/.test(coreJsonError("{} {}")?.message ?? ""),
);
// Checked against `yoshida fmt --check` (src/core/json.zig) case by case.
for (const [t, valid] of [
	['{"a": 1.}', true],
	['{"a": 01}', true],
	['{"a": 1.e5}', true],
	['{"a": 1E+2}', true],
	['{"a": .5}', false],
	['{"a": -}', false],
	['{"a": 1e}', false],
	['{"a": "\\udc00"}', false],
	['{"a": tru}', false],
])
	ok(
		`json: ${t} is ${valid ? "read" : "refused"} as the core does`,
		(coreJsonError(t) === null) === valid,
	);
ok(
	"cards file: needs a cards array",
	/not an array/.test(fileProblem("c.cards.json", '{"cards": 3}') ?? ""),
);
ok(
	"design: must be an object",
	/object/.test(fileProblem("d.design.json", "[1]") ?? ""),
);
ok("csv: a stray quote", !!fileProblem("c.cards.csv", 'id,name\n1,a"b\n'));

// ------------------------------------------------------------ queries

ok("compile: empty is no search", "error" in compile(q({ text: "" })));
ok("compile: bad regex", "error" in compile(q({ text: "(", regex: true })));
{
	const c = compile(q({ text: "a.b" }));
	ok(
		"plain: dots are dots",
		c.re.test("a.b") && !compile(q({ text: "a.b" })).re.test("axb"),
	);
}
{
	const files = new Map([
		[
			"designs/a.design.json",
			enc(
				'{"name": "Fire", "layers": [{"id": "t", "type": "text", "text": "fire fireball Fire"}]}\n',
			),
		],
		["cards/a.cards.json", enc('{"cards": [{"id": "1", "name": "Fire"}]}\n')],
		["yoshida.json", enc('{"format": 1, "name": "fire"}\n')],
		["notes.md", enc("fire\n")],
		["assets/x.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
		[
			"cards/bad.cards.csv",
			new Uint8Array([0x69, 0x64, 0x0a, 0x66, 0x69, 0x72, 0x65, 0xe9, 0x0a]),
		],
	]);
	const r = searchFiles(files, q({ text: "fire" }));
	eq(
		"search: files in path order, images left out",
		r.files.map((f) => f.path),
		["cards/a.cards.json", "designs/a.design.json", "notes.md", "yoshida.json"],
	);
	eq("search: case insensitive count", r.total, 7);
	eq(
		"search: not UTF-8 is listed, not searched",
		r.skipped.map((s) => s.path),
		["cards/bad.cards.csv"],
	);
	eq("search: counts by kind", r.byKind, {
		design: 4,
		component: 0,
		cards: 1,
		manifest: 1,
		strings: 0,
		other: 1,
	});
	eq(
		"search: case sensitive",
		searchFiles(files, q({ text: "Fire", caseSensitive: true })).total,
		3,
	);
	eq(
		"search: whole word",
		searchFiles(files, q({ text: "fire", wholeWord: true })).total,
		6,
	);
	eq(
		"search: kind filter",
		searchFiles(
			files,
			q({ text: "fire", kinds: ["cards", "manifest"] }),
		).files.map((f) => f.path),
		["cards/a.cards.json", "yoshida.json"],
	);
	const capped = searchFiles(files, q({ text: "fire" }), 3);
	ok("search: limit caps the matches", capped.total === 3 && capped.capped);
	const m = r.files[1].matches[1];
	eq(
		"match: line, col, preview",
		[m.line, m.col, m.text, m.after.slice(0, 5)],
		[1, 66, "fire", " fire"],
	);
	eq(
		"kinds",
		[
			"yoshida.json",
			"a.component.json",
			"x.cards.csv",
			"readme.txt",
			"f.ttf",
			"lang/en.strings.json",
			"notes/en.strings.json",
		].map(kindOf),
		["manifest", "component", "cards", "other", null, "strings", "other"],
	);
}

// ------------------------------------------------------------ replacement text

{
	const m = /(\w+)-(?<n>\d+)/.exec("card-12");
	eq(
		"expand: groups",
		expand({ regex: true, replace: "$2/$1/$<n>/$&/$$" }, m, false),
		"12/card/12/card-12/$",
	);
	eq(
		"expand: escapes",
		expand({ regex: true, replace: "a\\nb\\tc\\\\" }, m, false),
		"a\nb\tc\\",
	);
	eq(
		"expand: plain is literal",
		expand({ regex: false, replace: "$1\\n" }, m, false),
		"$1\\n",
	);
	eq(
		"expand: CRLF",
		expand({ regex: true, replace: "a\\nb" }, m, true),
		"a\r\nb",
	);
	eq(
		"expand: $12 with one group",
		expand({ regex: true, replace: "$12" }, /(a)/.exec("a"), false),
		"a2",
	);
}

// ------------------------------------------------------------ replacing

{
	const bomCsv = "﻿id,name\r\n1,Fire\r\n2,Ice\r\n";
	const files = new Map([
		[
			"cards/a.cards.csv",
			new Uint8Array([
				0xef,
				0xbb,
				0xbf,
				...enc("id,name\r\n1,Fire\r\n2,Ice\r\n"),
			]),
		],
		["designs/a.design.json", enc('{\n  "name": "Fire",\n  "layers": []\n}\n')],
	]);
	ok("decode: bom kept aside", decodeText(files.get("cards/a.cards.csv")).bom);
	const plan = planReplace(files, q({ text: "Fire", replace: "Flame" }));
	eq(
		"replace: both files",
		plan.changes.map((c) => c.path),
		["cards/a.cards.csv", "designs/a.design.json"],
	);
	const csv = plan.changes[0].data;
	ok(
		"replace: BOM bytes kept",
		csv[0] === 0xef && csv[1] === 0xbb && csv[2] === 0xbf,
	);
	eq("replace: CRLF kept", dec(csv), bomCsv.replace("Fire", "Flame"));
	eq("replace: count", plan.count, 2);

	const quote = planReplace(
		files,
		q({ text: "Fire", replace: 'Fi"re', kinds: ["design"] }),
	);
	ok(
		"replace: broken JSON is refused",
		quote.changes.length === 0 && /readable/.test(quote.refused[0]?.why ?? ""),
		JSON.stringify(quote.refused),
	);
	const comma = planReplace(
		files,
		q({ text: "Fire", replace: "Fire,Hot", kinds: ["cards"] }),
	);
	ok(
		"replace: a comma that shifts CSV cells is refused",
		comma.changes.length === 0 &&
			/cells in row 2/.test(comma.refused[0]?.why ?? ""),
		JSON.stringify(comma.refused),
	);
	const dup = planReplace(
		new Map([["d.design.json", enc('{"a": 1, "b": 2}')]]),
		q({ text: '"b"', replace: '"a"' }),
	);
	ok(
		"replace: a duplicate key is refused",
		/duplicate key/.test(dup.refused[0]?.why ?? ""),
	);
	const line = planReplace(
		files,
		q({ text: "Ice", replace: "a\\nb", regex: true, kinds: ["cards"] }),
	);
	ok(
		"replace: a line break in a CSV cell is refused",
		line.changes.length === 0 && line.refused.length === 1,
	);
	const chosen = planReplace(
		new Map([["n.md", enc("x x x\n")]]),
		q({ text: "x", replace: "y" }),
		(_p, m) => m.start !== 2,
	);
	eq(
		"replace: only the chosen matches",
		dec(chosen.changes[0].data),
		"y x y\n",
	);
	const already = planReplace(
		new Map([["d.design.json", enc('{"a": 1,}')]]),
		q({ text: "1", replace: "2" }),
	);
	ok(
		"replace: an unreadable file may change, with a warning",
		already.changes.length === 1 &&
			/before/.test(already.changes[0].warning ?? ""),
	);
	const latin1 = planReplace(
		new Map([
			["c.cards.csv", new Uint8Array([0x69, 0x64, 0x0a, 0x46, 0xe9, 0x0a])],
		]),
		q({ text: "F", replace: "G" }),
	);
	ok("replace: never in a file that is not UTF-8", latin1.changes.length === 0);
	eq(
		"check: unchanged CSV shape",
		checkChange("c.cards.csv", "id,a\n1,x\n", "id,a\n1,y\n"),
		{ ok: true },
	);
	// A translation's strings file, read like core/lang.zig reads it.
	const strings =
		'{"format":1,"lang":"en","cards":{"c.cards.json":{"a":{"title":"Apple"}}},"designs":{"d.design.json":{"label.text":"Hi"}}}';
	eq("strings: readable", fileProblem("lang/en.strings.json", strings), null);
	eq(
		"strings: a text changes",
		checkChange(
			"lang/en.strings.json",
			strings,
			strings.replace("Apple", "Pear"),
		),
		{ ok: true },
	);
	ok(
		"strings: refused when lang no longer names the file",
		!checkChange(
			"lang/en.strings.json",
			strings,
			strings.replace('"en"', '"de"'),
		).ok,
	);
	ok(
		"strings: refused when a field is renamed",
		!checkChange(
			"lang/en.strings.json",
			strings,
			strings.replace('"designs"', '"design"'),
		).ok,
	);
	ok(
		"strings: refused when a text is no text",
		!checkChange("lang/en.strings.json", strings, strings.replace('"Hi"', "1"))
			.ok,
	);
	eq(
		"strings: another file named like one is plain JSON",
		fileProblem("notes/en.strings.json", '{"lang":"de"}'),
		null,
	);
	const translated = searchFiles(
		new Map([
			["lang/en.strings.json", enc(strings)],
			["c.cards.json", enc('{"cards":[{"id":"a","title":"Apfel"}]}')],
		]),
		q({ text: "apple", kinds: ["strings"] }),
	);
	eq(
		"strings: searched as translations",
		[translated.files.map((f) => [f.path, f.kind]), translated.byKind.strings],
		[[["lang/en.strings.json", "strings"]], 1],
	);
}

// ------------------------------------------------------------ where a match leads

{
	const design =
		'{\n  "params": { "title": { "type": "text" } },\n  "layers": [\n    { "id": "a", "type": "rect" },\n    { "id": "g", "type": "group", "layers": [ { "id": "b", "text": "hello" } ] }\n  ]\n}\n';
	eq("path: nested layer field", jsonPathAt(design, design.indexOf("hello")), [
		"layers",
		1,
		"layers",
		0,
		"text",
	]);
	eq("path: key", jsonPathAt(design, design.indexOf('"type": "rect"') + 2), [
		"layers",
		0,
		"type",
	]);
	const s = spotAt("d.design.json", design, design.indexOf("hello"), 5, 1);
	eq(
		"spot: layer and field",
		[s.kind, s.pointer, s.field],
		["layer", "/layers/1/layers/0/text", "text"],
	);
	eq(
		"spot: params",
		spotAt("d.design.json", design, design.indexOf("title"), 2, 1),
		{
			kind: "params",
			path: "d.design.json",
			param: "title",
			line: 2,
			col: 1,
		},
	);
	const cards =
		'{"cards": [{"id": "1", "name": "a"}, {"id": "2", "name": "b"}]}';
	const c = spotAt("x.cards.json", cards, cards.indexOf('"b"'), 1, 1);
	eq("spot: JSON card and key", [c.kind, c.index, c.key], ["card", 1, "name"]);
	const csv = 'id,name\n\n1,"a\nb"\n2,c\n';
	eq("csv: blank lines and quoted breaks", csvCellAt(csv, csv.indexOf("c\n")), {
		record: 2,
		cell: 1,
	});
	const cc = spotAt("x.cards.csv", csv, csv.indexOf("c\n"), 5, 3);
	eq(
		"spot: CSV card and column",
		[cc.kind, cc.index, cc.key],
		["card", 1, "name"],
	);
	eq(
		"spot: CSV header is a line",
		spotAt("x.cards.csv", csv, 3, 1, 4).kind,
		"line",
	);
	eq("spot: other file", spotAt("yoshida.json", "{}", 0, 1, 1).kind, "line");
}

// ------------------------------------------------------------ review fixes

{
	// An empty match before a character outside the BMP (an emoji is two
	// UTF-16 units) must step past the whole character, not into it: in u
	// mode the search would go back to the same place for ever. Run in a
	// child so a hang fails the test instead of the run.
	const code = `
		import { compile, matchesIn, searchFiles } from "./src/lib/search/find.ts";
		const q = (o) => ({ text: "", replace: "", regex: true, caseSensitive: false, wholeWord: false, kinds: [], ...o });
		const a = matchesIn("😀x\\n😀", compile(q({ text: "^" })).re, q({ text: "^" }));
		const b = matchesIn("😀x😀x", compile(q({ text: "x*" })).re, q({ text: "x*" })).map((m) => m.start);
		const c = searchFiles(new Map([["a.md", new TextEncoder().encode("😀 😀")]]), q({ text: "(?:)" })).total;
		console.log(JSON.stringify([a.length, b, c]));
	`;
	const r = spawnSync(
		process.execPath,
		["--experimental-strip-types", "--input-type=module", "-e", code],
		{ timeout: 5000, encoding: "utf8" },
	);
	eq(
		"empty match before an emoji: no endless loop",
		r.error?.code ??
			(r.stdout.trim().split("\n").at(-1) || r.stderr.slice(0, 300)),
		JSON.stringify([0, [2, 5], 0]),
	);
}
{
	// One file with more matches than the limit is reported capped.
	const files = new Map([["a.md", enc("aaaaaa")]]);
	const r = searchFiles(files, q({ text: "a" }), 3);
	ok(
		"one file over the limit is capped",
		r.capped && r.total === 3,
		JSON.stringify([r.capped, r.total]),
	);
	const exact = searchFiles(
		new Map([["a.md", enc("aaa")]]),
		q({ text: "a" }),
		3,
	);
	ok("exactly the limit is not capped", !exact.capped && exact.total === 3);
}
{
	// Exclusions were made against the files as they were: a changed file
	// is named, so its unticked matches are not replaced by offset.
	const a = enc("one");
	const b = enc("two");
	const marked = new Map([
		["a.md", a],
		["b.md", b],
	]);
	eq(
		"unchanged files",
		changedSince(
			marked,
			new Map([
				["a.md", a],
				["b.md", b],
			]),
		),
		[],
	);
	eq(
		"same bytes, new array: unchanged",
		changedSince(
			marked,
			new Map([
				["a.md", enc("one")],
				["b.md", b],
			]),
		),
		[],
	);
	eq(
		"a changed and a deleted file",
		changedSince(marked, new Map([["a.md", enc("ONE")]])),
		["a.md", "b.md"],
	);
}
{
	// CRLF applies to the typed text only, not to what was captured.
	const text = "x\r\na\nb";
	const m = /(a\nb)/.exec(text);
	eq(
		"expand: CRLF leaves captured line ends",
		expand({ regex: true, replace: "[$1]\\n" }, m, true),
		"[a\nb]\r\n",
	);
	eq(
		"expand: $& keeps its line ends",
		expand({ regex: true, replace: "$&" }, m, true),
		"a\nb",
	);
	const m2 = /b/.exec("abc");
	eq(
		"expand: $` and $'",
		expand({ regex: true, replace: "[$`|$']" }, m2, false),
		"[a|c]",
	);
	eq(
		"expand: $<x> without named groups is literal",
		expand({ regex: true, replace: "$<x>" }, m2, false),
		"abc".replace(/b/, "$<x>").slice(1, -1),
	);
	eq(
		"expand: $<x> with other named groups is empty",
		expand({ regex: true, replace: "[$<x>]" }, /(?<y>b)/.exec("abc"), false),
		"[]",
	);
	eq(
		"expand: as String.replace",
		["$`", "$'", "$<y>", "$<", "$0", "$01", "$00", "$9"].map((r) =>
			expand({ regex: true, replace: r }, /(?<y>b)/.exec("abc"), false),
		),
		["$`", "$'", "$<y>", "$<", "$0", "$01", "$00", "$9"].map((r) =>
			"abc".replace(/(?<y>b)/, r).slice(1, -1),
		),
	);
	const files = new Map([["notes.md", enc("x\r\na\nb\r\n")]]);
	const plan = planReplace(
		files,
		q({ text: "(a\\nb)", regex: true, replace: "<$1>" }),
	);
	eq(
		"replace: a captured lone LF stays LF in a CRLF file",
		new TextDecoder().decode(plan.changes[0]?.data),
		"x\r\n<a\nb>\r\n",
	);
	void matchesIn;
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
