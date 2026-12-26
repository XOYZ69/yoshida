// Checks the pure logic of the Project stage: yoshida.json edits
// (src/lib/projectstage/manifest.ts), what is still to do per design and
// set (todo.ts) and the project's size and asset use (stats.ts).
//
//   node --experimental-strip-types tests/project-stage.mjs
import {
	freeSetName,
	isUtf8,
	manifestSetName,
	manifestSets,
	readManifest,
	readNumber,
	readParamValue,
	TOP_KEYS,
	unknownKeys,
	valueAt,
	withSetAdded,
	withSetMoved,
	withSetRemoved,
	withSetRenamed,
	withValue,
} from "../src/lib/projectstage/manifest.ts";
import {
	assetUse,
	costOf,
	designStats,
	filesByKind,
	formatBytes,
	formatMs,
	layerCounts,
	median,
	pathPattern,
	samplePositions,
} from "../src/lib/projectstage/stats.ts";
import {
	designAssets,
	emptyValues,
	missingCardAssets,
	missingDesignAssets,
	ownDiagnostics,
	ownerOf,
	projectTodo,
	qaCounts,
	setDone,
	todoLine,
	uniqueDiagnostics,
} from "../src/lib/projectstage/todo.ts";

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
const throws = (name, fn) => {
	let t = false;
	try {
		fn();
	} catch {
		t = true;
	}
	ok(name, t);
};

// ------------------------------------------------------------ manifest

const base = `{
  "$schema": "../schema/yoshida.schema.json",
  "format": 1,
  "name": "Deck",
  "custom": { "keep": [1, 2] },
  "sets": [
    { "name": "a", "design": "designs/a.design.json", "cards": "cards/a.cards.json", "x-extra": true },
    { "design": "designs/b.design.json" }
  ]
}
`;
eq("a missing manifest reads as an empty object", readManifest(undefined), {
	doc: {},
	error: "",
	exists: false,
});
ok(
	"broken JSON is reported, not read",
	readManifest("{ nope").doc === null &&
		/not valid JSON/.test(readManifest("{ nope").error),
);
ok(
	"a list is not a manifest",
	readManifest("[1]").error === "yoshida.json is not a JSON object.",
);
throws("a change to broken JSON throws (the file is kept)", () =>
	withValue("{ nope", ["name"], "x"),
);
throws("a change to a list throws", () => withValue("[]", ["name"], "x"));
// A file whose parse and rewrite would change what the core reads is locked.
for (const [what, t] of [
	["a key given twice", '{ "format": 1, "name": "A", "name": "B" }'],
	["a key given twice in a set", '{ "sets": [{ "name": "a", "name": "b" }] }'],
	["a number too large", '{ "format": 1, "utc_offset": 1e400 }'],
	[
		"an integer past 2^53",
		'{ "sets": [{ "params": { "n": 12345678901234567891 } }] }',
	],
]) {
	ok(`${what} locks the file`, readManifest(t).error !== "");
	throws(`a change to a file with ${what} throws`, () =>
		withValue(t, ["note"], "x"),
	);
}
eq(
	"keys and numbers that survive a rewrite are fine",
	readManifest(
		'{ "a": { "k": 1 }, "b": { "k": [1.5e3, -0, 9007199254740991, "}{\\"" ] } }',
	).error,
	"",
);
ok(
	"bytes that are not UTF-8 are told apart",
	isUtf8(new TextEncoder().encode('{"name":"Café"}')) &&
		!isUtf8(new Uint8Array([0x7b, 0x22, 0xe9, 0x22, 0x7d])),
);

let t = withValue(base, ["name"], "Deck 2");
let d = JSON.parse(t);
ok(
	"a top field changes, unknown keys stay",
	d.name === "Deck 2" && d.custom.keep[1] === 2 && d.$schema,
);
eq("key order is kept", Object.keys(d), [
	"$schema",
	"format",
	"name",
	"custom",
	"sets",
]);
ok(
	"the canonical layout ends with a newline",
	t.endsWith("}\n") && t.includes('  "name": "Deck 2"'),
);
t = withValue(base, ["note"], "A note");
eq("a new key goes at the end", Object.keys(JSON.parse(t)).at(-1), "note");
t = withValue(base, ["name"], undefined);
ok("undefined removes a key", !("name" in JSON.parse(t)));
d = JSON.parse(withValue(undefined, ["utc_offset"], 2));
ok("no file starts with format 1", d.format === 1 && d.utc_offset === 2);
d = JSON.parse(withValue("", ["discover"], false));
ok(
	"an empty file starts with format 1",
	d.format === 1 && d.discover === false,
);

t = withValue(base, ["sets", 0, "canvas", "width"], 600);
d = JSON.parse(t);
ok(
	"a nested object is made on the way",
	d.sets[0].canvas.width === 600 && d.sets[0]["x-extra"] === true,
);
t = withValue(t, ["sets", 0, "canvas", "width"], undefined);
ok("an object left empty goes", !("canvas" in JSON.parse(t).sets[0]));
throws("an item that is not there throws", () =>
	withValue(base, ["sets", 5, "name"], "x"),
);
throws("a field below a scalar throws", () =>
	withValue(base, ["name", "x"], 1),
);
ok(
	"removing below a missing object changes nothing",
	withValue(base, ["sets", 1, "sheet", "cols"], undefined) ===
		withValue(base, ["name"], "Deck"),
);

d = JSON.parse(
	withSetAdded(base, { name: "c", design: "designs/c.design.json" }),
);
ok("a set is appended", d.sets.length === 3 && d.sets[2].name === "c");
d = JSON.parse(withSetAdded(undefined, { name: "c", design: "x" }));
ok(
	"a set added without a manifest makes one",
	d.format === 1 && d.sets[0].name === "c",
);
d = JSON.parse(withSetRemoved(base, 0));
ok(
	"a set is removed",
	d.sets.length === 1 && d.sets[0].design === "designs/b.design.json",
);
d = JSON.parse(withSetRemoved(withSetRemoved(base, 0), 0));
ok("sets goes when the last set is removed", !("sets" in d));
d = JSON.parse(withSetMoved(base, 1, 0));
ok(
	"a set moves",
	d.sets[0].design === "designs/b.design.json" && d.sets[1]["x-extra"],
);
throws("a move out of range throws", () => withSetMoved(base, 0, 4));

const doc = readManifest(base).doc;
eq(
	"set names as the core gives them",
	manifestSets(doc).map((s) => manifestSetName(s.entry, s.index)),
	["a", "set2"],
);
eq("unknown keys are listed", unknownKeys(doc, TOP_KEYS), ["custom"]);
eq(
	"valueAt follows keys and indexes",
	valueAt(doc, ["sets", 0, "cards"]),
	"cards/a.cards.json",
);
eq("valueAt of a missing path", valueAt(doc, ["sets", 3, "x"]), undefined);
eq("a free set name", freeSetName(["set", "set2"]), "set3");

eq("an empty number field removes", readNumber(" "), { value: undefined });
eq("a comma is a decimal point", readNumber("1,5"), { value: 1.5 });
ok(
	"a whole number is enforced",
	"error" in readNumber("2.5", { integer: true }),
);
ok(
	"an exclusive minimum",
	"error" in readNumber("0", { above: 0 }) &&
		readNumber("0.1", { above: 0 }).value === 0.1,
);
ok(
	"min and max",
	"error" in readNumber("-15", { min: -14 }) &&
		"error" in readNumber("101", { max: 100 }),
);
ok("text is not a number", "error" in readNumber("abc"));
ok(
	"only decimal numbers",
	["0x5", "0b1", "0o7", "Infinity", "1e", "."].every(
		(t) => "error" in readNumber(t),
	) &&
		readNumber("+2").value === 2 &&
		readNumber(".5").value === 0.5 &&
		readNumber("1e1").value === 10,
);

// Keys named like Object's own are plain keys.
const named = '{ "sets": [{ "name": "a", "params": { "label": "L" } }] }';
eq(
	"a param called constructor or __proto__ is not set",
	[
		valueAt(JSON.parse(named), ["sets", 0, "params", "constructor"]),
		valueAt(JSON.parse(named), ["sets", 0, "params", "__proto__"]),
		valueAt(JSON.parse(named), ["sets", 0, "params", "toString"]),
	],
	[undefined, undefined, undefined],
);
const proto = JSON.parse(
	withValue(named, ["sets", 0, "params", "__proto__"], "P"),
);
eq(
	"a param called __proto__ is written as a key",
	Object.keys(proto.sets[0].params),
	["label", "__proto__"],
);

// A rename takes the backs that name the set along.
const backs = `{ "sets": [
	{ "name": "fronts", "design": "d.json", "back": "backs:b2" },
	{ "name": "backs", "design": "d.json" },
	{ "name": "more", "design": "d.json", "back": "backs" },
	{ "name": "other", "design": "d.json", "back": "backsides" }
] }`;
const renamed = JSON.parse(withSetRenamed(backs, 1, "rear"));
eq(
	"renaming a set renames the backs that name it",
	renamed.sets.map((x) => [x.name, x.back ?? ""]),
	[
		["fronts", "rear:b2"],
		["rear", ""],
		["more", "rear"],
		["other", "backsides"],
	],
);
eq(
	"an empty name gives the set its default name, in the backs too",
	JSON.parse(withSetRenamed(backs, 1, "")).sets[2].back,
	"set2",
);

eq("an integer override", readParamValue("3", { name: "n", type: "integer" }), {
	value: 3,
});
ok(
	"an integer override out of range",
	"error" in readParamValue("12", { name: "n", type: "integer", max: 10 }),
);
eq("a bool override", readParamValue("false", { name: "b", type: "bool" }), {
	value: false,
});
ok(
	"an enum override must be an option",
	"error" in readParamValue("z", { name: "e", type: "enum", options: ["a"] }),
);
eq(
	"a list override is JSON",
	readParamValue('[{"a":1}]', { name: "l", type: "list" }),
	{ value: [{ a: 1 }] },
);
eq("text stays as typed", readParamValue(" x ", { name: "t", type: "text" }), {
	value: " x ",
});

// ------------------------------------------------------------ to do

const diag = (o) => ({
	severity: "error",
	code: 1,
	file: "",
	path: "",
	line: 1,
	col: 1,
	span: [0, 0],
	message: "m",
	hint: null,
	card: null,
	...o,
});
const P = (name, type, more = {}) => ({ name, type, required: false, ...more });
const sets = [
	{
		name: "a",
		design: "designs/a.design.json",
		design_name: "A",
		group: "A",
		cards_file: "cards/a.cards.json",
		ok: true,
		params: [
			P("title", "text", { default: "" }),
			P("art", "image", { default: "" }),
			P("rules", "text", { default: "" }),
			P("must", "text", { required: true }),
		],
		cards: [
			{ id: "1", values: { title: "One", art: "art/1.png", must: "x" } },
			{ id: "2", values: { title: "Two", art: "art/missing.png", must: "x" } },
			{ id: "3", values: { title: "", art: "art/missing.png", must: "" } },
			{
				id: "4",
				values: {
					title: "Four",
					art: "https://e.x/a.png",
					rules: "r",
					must: "x",
				},
			},
		],
	},
	{
		name: "b",
		design: "designs/a.design.json",
		design_name: "A",
		group: "A",
		cards_file: "cards/b.cards.json",
		ok: true,
		params: [P("title", "text", { default: "Default" })],
		cards: [{ id: "x", values: {} }],
	},
	{
		name: "c",
		design: "designs/c.design.json",
		design_name: "C",
		group: "C",
		cards_file: null,
		ok: false,
		params: [],
		cards: [{ id: "c", values: {} }],
	},
];
const files = new Set([
	"art/1.png",
	"designs/a.design.json",
	"designs/c.design.json",
	"assets/icons/star.svg",
	"fonts/a.ttf",
]);
const has = (p) => files.has(p);

eq(
	"empty values that matter: required, and mostly filled",
	emptyValues(sets[0]).map((e) => [e.param, e.cards, e.first]),
	[
		["title", 1, 2],
		["must", 1, 2],
	],
);
eq("a default fills an empty value", emptyValues(sets[1]), []);
eq(
	"missing card images, counted per file (URLs skipped)",
	missingCardAssets(sets[0], has).map((m) => [
		m.where,
		m.path,
		m.cards,
		m.first,
	]),
	[["art", "art/missing.png", 2, 1]],
);
const designDoc = {
	fonts: { body: "fonts/a.ttf", bold: { path: "fonts/b.ttf" } },
	icons: "assets/icons/*.svg",
	import: ["shared/x.defs.json"],
	layers: [
		{ id: "bg", type: "image", src: "art/bg.png" },
		{ id: "pic", type: "image", src: "{art}" },
		{
			id: "g",
			type: "group",
			layers: [{ id: "q", type: "qr", logo_src: "logo.svg" }],
		},
		{ id: "inc", type: "group", include: "components/x.component.json" },
	],
};
eq("a design's asset files", designAssets(designDoc).length, 8);
eq(
	"missing design assets (patterns, placeholders and found files skipped)",
	missingDesignAssets(designDoc, has, () => [...files]).map((m) => m.path),
	[
		"fonts/b.ttf",
		"shared/x.defs.json",
		"art/bg.png",
		"logo.svg",
		"components/x.component.json",
	],
);
ok(
	"an icon pattern with no file is missing",
	missingDesignAssets({ icons: "nope/*.svg" }, has, () => [...files]).length ===
		1,
);

eq(
	"a card file's problem is its set's",
	ownerOf(diag({ file: "cards/b.cards.json" }), sets),
	{ kind: "set", set: "b" },
);
eq(
	"a design file's problem is the design's",
	ownerOf(diag({ file: "designs/a.design.json" }), sets),
	{ kind: "design", design: "designs/a.design.json" },
);
eq(
	"a card problem in a design with one set is that set's",
	ownerOf(diag({ file: "designs/c.design.json", card: "c" }), sets),
	{ kind: "set", set: "c" },
);
eq(
	"a manifest problem at /sets/N is that set's",
	ownerOf(diag({ file: "yoshida.json", path: "/sets/1/back" }), sets, [
		"a",
		"b",
	]),
	{ kind: "set", set: "b" },
);
eq(
	"other problems are the project's",
	ownerOf(diag({ file: "components/x.component.json" }), sets),
	{ kind: "project" },
);
eq(
	"repeated diagnostics are dropped",
	uniqueDiagnostics([
		diag({ file: "f" }),
		diag({ file: "f" }),
		diag({ file: "g" }),
	]).length,
	2,
);
eq("review counts", qaCounts(["approved", "stale", "approved", "unreviewed"]), {
	unreviewed: 1,
	approved: 2,
	"needs-changes": 0,
	stale: 1,
});

const read = (p) =>
	p === "designs/a.design.json"
		? JSON.stringify(designDoc)
		: p === "designs/c.design.json"
			? "{"
			: undefined;
const todo = projectTodo({
	sets,
	diagnostics: [
		diag({ file: "designs/a.design.json" }),
		diag({ file: "cards/a.cards.json", card: "2", severity: "warning" }),
		diag({ file: "yoshida.json", path: "/name", severity: "hint" }),
	],
	checks: new Map([
		[
			"a",
			{
				diagnostics: [
					diag({ file: "cards/a.cards.json", card: "2", severity: "warning" }),
					diag({ file: "designs/a.design.json" }),
					diag({
						file: "designs/a.design.json",
						card: "3",
						code: 3203,
						severity: "warning",
					}),
				],
				outdated: false,
				ms: 5,
			},
		],
	]),
	statuses: (s) =>
		s.cards.map((_, i) =>
			s.name === "b" || i === 0 ? "approved" : "unreviewed",
		),
	has,
	paths: () => [...files],
	read,
	manifestSets: ["a"],
});
eq(
	"designs in order of their first set",
	todo.designs.map((x) => [x.design, x.sets.map((s) => s.set)]),
	[
		["designs/a.design.json", ["a", "b"]],
		["designs/c.design.json", ["c"]],
	],
);
const ta = todo.designs[0].sets[0];
eq(
	"a card check adds its problems once, without the design's",
	[ta.counts.errors, ta.counts.warnings],
	[0, 2],
);
eq("the design keeps its own problem", todo.designs[0].problems.length, 1);
eq(
	"design totals",
	[
		todo.designs[0].counts.errors,
		todo.designs[0].counts.warnings,
		todo.designs[0].cards,
		todo.designs[0].missingCount,
	],
	[1, 2, 5, 6],
);
eq(
	"project problems and totals",
	[
		todo.project.length,
		todo.counts.errors,
		todo.counts.hints,
		todo.cards,
		todo.sets,
	],
	[1, 1, 1, 6, 3],
);
eq("review totals", todo.qa, {
	unreviewed: 3,
	approved: 3,
	"needs-changes": 0,
	stale: 0,
});
ok(
	"a set with every card approved and nothing missing is done",
	setDone(todo.designs[0].sets[1]) && !setDone(ta),
);
eq(
	"a line of what is left",
	todoLine({
		counts: { errors: 1, warnings: 0, hints: 0 },
		qa: { unreviewed: 2, approved: 0, "needs-changes": 1, stale: 0 },
		missingCount: 1,
	}),
	"1 error, 1 missing file, 1 card needs changes, 2 cards to review",
);
eq(
	"nothing left",
	todoLine({
		counts: { errors: 0, warnings: 0, hints: 3 },
		qa: { unreviewed: 0, approved: 4, "needs-changes": 0, stale: 0 },
	}),
	"Nothing left to do",
);

// A card check repeats the whole project's problems: each set keeps only
// its own, so checking more sets never counts a problem twice.
const projectDiags = [
	diag({ file: "cards/a.cards.json", card: "2", severity: "warning" }),
	diag({ file: "cards/b.cards.json", card: "x", severity: "warning" }),
	diag({ file: "yoshida.json", path: "/name", severity: "hint" }),
	diag({ file: "yoshida.json", path: "/sets/1/back" }),
	diag({ file: "components/x.component.json" }),
];
const checkOf = (extra = []) => ({
	diagnostics: [...projectDiags, ...extra],
	outdated: false,
	ms: 5,
});
const twice = projectTodo({
	sets,
	diagnostics: projectDiags,
	checks: new Map([
		["a", checkOf([diag({ file: "designs/a.design.json", card: "3" })])],
		["b", checkOf([diag({ file: "designs/a.design.json", card: "x" })])],
		["c", checkOf()],
	]),
	statuses: (s) => s.cards.map(() => "unreviewed"),
	has,
	paths: () => [...files],
	read,
	manifestSets: ["a", "b"],
});
const [tA, tB] = twice.designs[0].sets;
eq(
	"a card check keeps only its set's own problems",
	[
		[tA.counts.errors, tA.counts.warnings],
		[tB.counts.errors, tB.counts.warnings],
		twice.designs[1].sets[0].problems.length,
	],
	[[1, 1], [2, 1], 0],
);
eq(
	"checking every set counts each problem once",
	[twice.counts.errors, twice.counts.warnings, twice.counts.hints],
	[4, 2, 1],
);
eq(
	"a card of the same id in another set's file is not this set's",
	ownDiagnostics(
		[
			diag({ file: "cards/b.cards.json", card: "1" }),
			diag({ file: "x.component.json", card: "1" }),
		],
		sets[0],
		sets,
	).map((d) => d.file),
	["x.component.json"],
);

// A file several sets name is one missing file.
const twoSets = ["p", "q"].map((name) => ({
	...sets[0],
	name,
	cards_file: `cards/${name}.cards.json`,
	params: [P("art", "image", { default: "" })],
	cards: [{ id: "1", values: { art: "art/gone.png" } }],
}));
const shared = projectTodo({
	sets: twoSets,
	diagnostics: [],
	checks: new Map(),
	statuses: (s) => s.cards.map(() => "unreviewed"),
	has: () => false,
	paths: () => [],
	read: () => undefined,
});
eq(
	"a missing file named by two sets counts once",
	[shared.designs[0].missingCount, shared.missingCount],
	[1, 1],
);

// 100 sets of 20 cards with 40 params stay quick.
const big = Array.from({ length: 100 }, (_, si) => ({
	...sets[0],
	name: `s${si}`,
	design: `designs/d${si % 30}.design.json`,
	cards_file: `cards/s${si}.cards.json`,
	params: Array.from({ length: 40 }, (_, k) =>
		P(`p${k}`, k % 5 ? "text" : "image", { default: "" }),
	),
	cards: Array.from({ length: 20 }, (_, c) => ({
		id: `${c}`,
		values: Object.fromEntries(
			Array.from({ length: 40 }, (_, k) => [`p${k}`, c % 7 ? `v${k}` : ""]),
		),
	})),
}));
const t0 = performance.now();
const bt = projectTodo({
	sets: big,
	diagnostics: [],
	checks: new Map(),
	statuses: (s) => s.cards.map(() => "unreviewed"),
	has: () => false,
	paths: () => [],
	read: () => undefined,
});
const ms = performance.now() - t0;
ok(
	"100 sets and 2,000 cards in well under a frame budget",
	ms < 150 && bt.cards === 2000 && bt.designs.length === 30,
	`${ms.toFixed(1)} ms`,
);

// ------------------------------------------------------------ stats

const enc = (s) => new TextEncoder().encode(s);
const pf = new Map([
	["yoshida.json", enc('{"format":1}')],
	[
		"designs/a.design.json",
		enc(
			JSON.stringify({
				name: "A",
				canvas: { width: 300, height: "{h}" },
				icons: "assets/icons/*.svg",
				layers: [
					{ id: "a" },
					{
						id: "g",
						layers: [
							{ id: "b" },
							{ id: "inc", include: "components/x.component.json" },
						],
					},
					{ id: "inc2", include: "components/x.component.json" },
					{ id: "art", src: "art/{card.id}.png" },
				],
			}),
		),
	],
	[
		"components/x.component.json",
		enc(
			JSON.stringify({
				layers: [{ id: "c1" }, { id: "c2", layers: [{ id: "c3" }] }],
			}),
		),
	],
	["components/unused.component.json", enc(JSON.stringify({ layers: [] }))],
	["cards/a.cards.csv", enc("id,pic\n1,pics/one.png\n")],
	["pics/one.png", new Uint8Array(100)],
	["pics/two.png", new Uint8Array(50)],
	["art/7.png", new Uint8Array(10)],
	["assets/icons/star.svg", enc("<svg/>")],
	["fonts/x.ttf", new Uint8Array(2000)],
	["pics/.keep", new Uint8Array(0)],
]);
const fk = filesByKind(pf);
ok(
	"files by kind, the biggest first, .keep left out",
	fk.files === 10 &&
		fk.rows[0].kind === "font" &&
		fk.rows.find((r) => r.kind === "image").files === 4,
);
const rd = (p) => (pf.has(p) ? new TextDecoder().decode(pf.get(p)) : undefined);
const lc = layerCounts(JSON.parse(rd("designs/a.design.json")), rd);
eq(
	"layers written and with components (each include counted)",
	[lc.written, lc.expanded, lc.includes],
	[6, 12, ["components/x.component.json"]],
);
eq(
	"a component that includes itself stops",
	layerCounts({ layers: [{ include: "self.json" }] }, () =>
		JSON.stringify({ layers: [{ id: "x" }, { include: "self.json" }] }),
	).expanded,
	3,
);
const ds = designStats(
	[
		{
			...sets[0],
			design: "designs/a.design.json",
			name: "small",
			cards: [{}, {}],
		},
		{
			...sets[0],
			design: "designs/a.design.json",
			name: "big",
			cards: [{}, {}, {}],
		},
	],
	rd,
	(p) => pf.get(p)?.length ?? 0,
);
eq(
	"a design's stats: sets, cards, sample set, canvas",
	[ds.length, ds[0].sets, ds[0].cards, ds[0].sample, ds[0].width, ds[0].height],
	[1, ["small", "big"], 5, "big", 300, null],
);
const use = new Map(assetUse(pf).map((a) => [a.path, a]));
ok("a CSV cell names an image", use.get("pics/one.png").files === 1);
ok(
	"an image no file names is unused",
	use.get("pics/two.png").files === 0 && !use.get("pics/two.png").maybe,
);
ok(
	"an icon pattern uses its icons",
	use.get("assets/icons/star.svg").files === 1,
);
ok(
	"a {…} path may use a file",
	use.get("art/7.png").maybe && use.get("art/7.png").files === 0,
);
ok(
	"an included component is used, another one not",
	use.get("components/x.component.json").files === 1 &&
		use.get("components/unused.component.json").files === 0,
);
ok("an unnamed font is unused", use.get("fonts/x.ttf").files === 0);
ok(
	"a pattern of placeholders only matches nothing",
	pathPattern("{art}") === null,
);
ok(
	"a quoted folder in an expression is a pattern",
	pathPattern("{'pics/' + id}")?.test("pics/9.png"),
);
eq(
	"median",
	[median([]), median([3, 1, 2]), median([4, 1, 2, 3])],
	[0, 2, 2.5],
);
eq("cost of a design", costOf([10, 30, 20], 100), {
	median: 20,
	max: 30,
	estimate: 2000,
	measured: 3,
});
eq(
	"sample positions",
	[samplePositions(0), samplePositions(2), samplePositions(10)],
	[[], [0, 1], [0, 5, 9]],
);
eq(
	"byte sizes",
	[formatBytes(500), formatBytes(2048), formatBytes(5 * 1024 * 1024)],
	["500 B", "2.0 KB", "5.0 MB"],
);
eq(
	"durations",
	[formatMs(0.2), formatMs(12.4), formatMs(2500), formatMs(125000)],
	["<1 ms", "12 ms", "2.5 s", "2 min 5 s"],
);

if (failed) process.exit(1);
