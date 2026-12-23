// Checks the pure logic of the Review stage: the list of cards with their
// status, the filters and their counts, stepping through what a filter
// keeps (src/lib/review/items.ts), the thumbnail grid's rows (layout.ts),
// the before/after pixel and value diff (diff.ts) and which kept approval
// pictures go (approved.ts).
//
//   node --experimental-strip-types tests/review-stage.mjs

import { parseQa, withComment, withMark } from "../src/lib/qa.ts";
import {
	cardSlot,
	pictureKey,
	pictureScale,
	prunable,
} from "../src/lib/review/approved.ts";
import {
	changedShare,
	pixelDiff,
	shortValue,
	valueChanges,
} from "../src/lib/review/diff.ts";
import {
	cardProblems,
	counts,
	findItem,
	matches,
	problemKey,
	reviewItems,
	stepItem,
} from "../src/lib/review/items.ts";
import {
	columnsFor,
	gridLayout,
	rowOf,
	scrollToShow,
	visibleRows,
} from "../src/lib/review/layout.ts";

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

// ------------------------------------------------------------ items and filters

const sets = [
	{
		name: "a",
		design: "d/a.design.json",
		cards_file: "c/a.cards.json",
		cards: [{ id: "1" }, { id: "2" }, { id: "3" }],
	},
	{
		name: "b",
		design: "d/b.design.json",
		cards_file: "c/b.cards.json",
		cards: [{ id: "x" }, { id: "y" }],
	},
];
const qa = [
	{
		key: "c/a.cards.json",
		cards: [
			{ id: "1", hash: "h1" },
			{ id: "2", hash: "h2" },
			{ id: "3", hash: "h3" },
		],
	},
	{
		key: "c/b.cards.json",
		cards: [
			{ id: "x", hash: "hx" },
			{ id: "y", hash: "hy" },
		],
	},
];
let doc = parseQa(undefined);
doc = withMark(doc, "c/a.cards.json", "1", "approved", "h1");
doc = withMark(doc, "c/a.cards.json", "2", "approved", "old");
doc = withMark(doc, "c/b.cards.json", "x", "needs-changes", "hx");
doc = withComment(doc, "c/b.cards.json", "y", "hy", { text: "look" }).doc;
const items = reviewItems(sets, qa, doc);
eq(
	"every card with its status",
	items.map((i) => `${i.set}/${i.id}:${i.status}`),
	[
		"a/1:approved",
		"a/2:stale",
		"a/3:unreviewed",
		"b/x:needs-changes",
		"b/y:needs-changes",
	],
);
ok("open comments are counted", items[4].open === 1 && items[0].open === 0);

const none = new Map();
const all = { status: "all", set: "", problems: "all" };
ok(
	"all keeps all",
	items.every((i) => matches(i, all, none)),
);
eq(
	"review keeps all but approved",
	items
		.filter((i) => matches(i, { ...all, status: "review" }, none))
		.map((i) => i.id),
	["2", "3", "x", "y"],
);
eq(
	"a status and a set",
	items
		.filter((i) =>
			matches(i, { ...all, status: "needs-changes", set: "b" }, none),
		)
		.map((i) => i.id),
	["x", "y"],
);
const probs = new Map([
	[problemKey("a", "3"), { errors: 1, warnings: 0 }],
	[problemKey("b", "y"), { errors: 0, warnings: 2 }],
]);
eq(
	"errors only",
	items
		.filter((i) => matches(i, { ...all, problems: "errors" }, probs))
		.map((i) => i.id),
	["3"],
);
eq(
	"warnings include errors",
	items
		.filter((i) => matches(i, { ...all, problems: "warnings" }, probs))
		.map((i) => i.id),
	["3", "y"],
);

const c = counts(items, { status: "review", set: "a", problems: "all" }, probs);
ok(
	"status counts ignore the status filter",
	c.status.all === 3 &&
		c.status.approved === 1 &&
		c.status.stale === 1 &&
		c.status.unreviewed === 1 &&
		c.status.review === 2,
	JSON.stringify(c.status),
);
ok(
	"set counts keep the status filter",
	c.sets.get("a") === 2 && c.sets.get("b") === 2,
);
ok(
	"problem counts keep set and status",
	c.errors === 1 && c.warnings === 1,
	`${c.errors} ${c.warnings}`,
);

ok(
	"find a card",
	findItem(items, "b", 1) === 4 && findItem(items, "b", 9) === -1,
);
const keepReview = (i) => matches(i, { ...all, status: "review" }, none);
ok("next that needs review", stepItem(items, 0, 1, keepReview) === 1);
ok(
	"from a card the filter drops",
	stepItem(items, 1, 1, (i) => i.status === "needs-changes") === 3,
);
ok("previous", stepItem(items, 3, -1, keepReview) === 2);
ok("no next without wrap", stepItem(items, 4, 1, keepReview) === -1);
ok("wraps round", stepItem(items, 4, 1, keepReview, true) === 1);
ok("from nowhere going forward", stepItem(items, -1, 1, keepReview) === 1);
ok("from nowhere going back", stepItem(items, -1, -1, keepReview) === 4);
ok("only itself left", stepItem(items, 2, 1, (i) => i.id === "3", true) === -1);
ok("an empty list", stepItem([], 0, 1, () => true) === -1);

const diag = (o) => ({
	severity: "error",
	code: 1,
	file: "",
	path: "",
	line: 0,
	col: 0,
	span: [0, 0],
	message: "m",
	hint: null,
	card: null,
	...o,
});
const cp = cardProblems(
	sets,
	[
		diag({ file: "c/a.cards.json", card: "1" }),
		diag({ file: "d/b.design.json", card: "x", severity: "warning" }),
		diag({ file: "c/a.cards.json" }),
		diag({ file: "c/a.cards.json", card: "2", severity: "hint" }),
	],
	new Map([
		[
			"a",
			[
				diag({ file: "c/a.cards.json", card: "1" }),
				diag({ file: "c/a.cards.json", card: "3", message: "n" }),
			],
		],
	]),
	new Map([[problemKey("b", "y"), { errors: 0, warnings: 1 }]]),
);
ok(
	"a card's problem counted once across sources",
	cp.get(problemKey("a", "1"))?.errors === 1,
);
ok(
	"a design problem with a card",
	cp.get(problemKey("b", "x"))?.warnings === 1,
);
ok("card checks count", cp.get(problemKey("a", "3"))?.errors === 1);
ok(
	"hints and problems without a card do not",
	!cp.has(problemKey("a", "2")) && cp.size === 4,
	`${cp.size}`,
);
ok(
	"a thumbnail's own problems count",
	cp.get(problemKey("b", "y"))?.warnings === 1,
);

// ------------------------------------------------------------ grid rows

ok(
	"columns",
	columnsFor(700, 108, 10) === 6 &&
		columnsFor(50, 108, 10) === 1 &&
		columnsFor(0, 108, 10) === 1,
);
const g = gridLayout(
	[
		{ set: "a", count: 7 },
		{ set: "e", count: 0 },
		{ set: "b", count: 3 },
	],
	3,
	100,
	20,
	true,
);
eq(
	"rows with headings",
	g.rows.map((r) =>
		r.kind === "head" ? `H${r.set}@${r.top}` : `${r.from}-${r.to}@${r.top}`,
	),
	["Ha@0", "0-3@20", "3-6@120", "6-7@220", "Hb@320", "7-10@340"],
);
ok("total height", g.height === 440);
const flat = gridLayout([{ set: "a", count: 7 }], 3, 100, 20, false);
ok("without headings", flat.rows.length === 3 && flat.height === 300);
eq("rows in view", visibleRows(g.rows, 130, 230, 0), [2, 3]);
eq("rows in view with one extra", visibleRows(g.rows, 130, 230), [1, 4]);
eq("nothing", visibleRows([], 0, 100), [0, -1]);
ok(
	"row of a position",
	rowOf(g.rows, 0) === 1 &&
		rowOf(g.rows, 5) === 2 &&
		rowOf(g.rows, 6) === 3 &&
		rowOf(g.rows, 7) === 5 &&
		rowOf(g.rows, 9) === 5 &&
		rowOf(g.rows, 10) === -1,
);
ok("row of a position without headings", rowOf(flat.rows, 4) === 1);
// 2,000 cards in 100 sets: rows are found by halving, not by walking.
const many = gridLayout(
	Array.from({ length: 100 }, (_, i) => ({ set: `s${i}`, count: 20 })),
	6,
	180,
	24,
	true,
);
const t0 = performance.now();
for (let i = 0; i < 2000; i++) rowOf(many.rows, i);
for (let y = 0; y < many.height; y += 50) visibleRows(many.rows, y, y + 600);
ok(
	"2,000 cards: lookups are quick",
	performance.now() - t0 < 50,
	`${(performance.now() - t0).toFixed(1)} ms`,
);
ok("2,000 cards: rows", many.rows.length === 100 * (1 + 4));
ok("scroll down to show", scrollToShow(0, 300, 400, 100) === 208);
ok("scroll up to show", scrollToShow(500, 300, 400, 100) === 392);
ok("already shown", scrollToShow(350, 300, 400, 100) === 350);

// ------------------------------------------------------------ before and after

const px = (list) => new Uint8ClampedArray(list.flat());
const A = px([
	[255, 255, 255, 255],
	[0, 0, 0, 255],
	[10, 20, 30, 0],
	[100, 100, 100, 255],
]);
const B = px([
	[250, 255, 255, 255],
	[255, 0, 0, 255],
	[200, 200, 200, 0],
	[100, 100, 100, 255],
]);
const d = pixelDiff(A, B, 2, 2);
ok(
	"a changed pixel is found, noise and transparent colour are not",
	d.changed === 1 && d.total === 4,
	`${d.changed}`,
);
eq("box of the change", d.box, { x: 1, y: 0, w: 1, h: 1 });
ok(
	"the mask marks it",
	d.mask[7] === 255 && d.mask[3] === 0 && d.mask[11] === 0,
);
ok(
	"same pictures",
	pixelDiff(A, A, 2, 2).changed === 0 && pixelDiff(A, A, 2, 2).box === null,
);
const C = px([
	[255, 255, 255, 255],
	[0, 0, 0, 255],
	[10, 20, 30, 255],
	[100, 100, 100, 255],
]);
ok("transparent to opaque counts", pixelDiff(A, C, 2, 2).changed === 1);
let threw = false;
try {
	pixelDiff(A, new Uint8ClampedArray(4), 2, 2);
} catch {
	threw = true;
}
ok("a short picture is refused", threw);
eq(
	"value changes",
	valueChanges(
		{ name: "Ann", cost: 2, tags: ["a"], gone: 1 },
		{ name: "Ann", cost: 3, tags: ["a"], added: "x" },
	),
	[
		{ key: "added", before: undefined, after: "x" },
		{ key: "cost", before: 2, after: 3 },
		{ key: "gone", before: 1, after: undefined },
	],
);
ok(
	"key order does not count",
	valueChanges({ o: { a: 1, b: 2 } }, { o: { b: 2, a: 1 } }).length === 0,
);
ok(
	"short values",
	shortValue("abc") === '"abc"' &&
		shortValue(undefined) === "(not set)" &&
		shortValue([1, 2]) === "2 items" &&
		shortValue("x".repeat(60)).length === 40,
);
ok(
	"changed share",
	changedShare({ changed: 0, total: 9 }) === "none" &&
		changedShare({ changed: 1, total: 10000 }) === "< 0.1 %" &&
		changedShare({ changed: 5, total: 100 }) === "5.0 %" &&
		changedShare({ changed: 50, total: 100 }) === "50 %",
);

// ------------------------------------------------------------ kept pictures

ok(
	"picture scale",
	pictureScale(1000, 1400) === 480 / 1400 &&
		pictureScale(200, 300) === 1 &&
		pictureScale(0, 0) === 0.5,
);
ok(
	"picture keys differ by project",
	pictureKey("p1", "h") !== pictureKey("p2", "h"),
);
const day = 24 * 3600 * 1000;
const now = 100 * day;
const kept = [
	{ key: "k1", hash: "a", set: "s", id: "c1", at: now - 30 * day },
	{ key: "k2", hash: "b", set: "s", id: "c2", at: now - 30 * day },
	{ key: "k3", hash: "c", set: "s", id: "c3", at: now - 1 * day },
	{ key: "k4", hash: "d", set: "s", id: "c4", at: now - 2 * day },
];
const gone = (...args) => prunable(...args).gone.sort();
eq(
	"old pictures no review uses go",
	gone(kept, new Set(["a", "c", "d"]), now),
	["k2"],
);
eq(
	"recent unused ones stay (an undo may bring them back)",
	gone(kept, new Set(["a"]), now),
	["k2"],
);
eq(
	"beyond the cap the oldest go",
	gone(kept, new Set(["a", "b", "c", "d"]), now, 2),
	["k1", "k2"],
);
eq(
	"pictures in use are marked as used now",
	prunable(kept, new Set(["a", "c"]), now).touched.sort(),
	["k1", "k3"],
);
eq(
	"a picture used lately stays though it was kept long ago (qa.json unreadable for a while)",
	gone([{ ...kept[1], used: now - 1 * day }, { ...kept[0] }], new Set(), now),
	["k1"],
);
const history = [
	{ key: "old", hash: "h1", set: "s", id: "c9", at: now - 40 * day },
	{ key: "new", hash: "h2", set: "s", id: "c9", at: now - 20 * day },
];
eq(
	"the latest picture of a reviewed card stays (marked as needing changes after a change)",
	gone(
		history,
		new Set(["h3"]),
		now,
		undefined,
		undefined,
		new Set(["s\u0000c9"]),
	),
	["old"],
);
const inLang = [
	{ key: "src", hash: "h1", set: "s", id: "c9", at: now - 40 * day },
	{ key: "de", hash: "h2", set: "s", id: "c9", lang: "de", at: now - 20 * day },
];
eq(
	"a language's picture does not stand in for the source's",
	gone(
		inLang,
		new Set(),
		now,
		undefined,
		undefined,
		new Set([cardSlot("s", "c9")]),
	),
	["de"],
);
eq(
	"nor the source's for a language's",
	gone(
		inLang,
		new Set(),
		now,
		undefined,
		undefined,
		new Set([cardSlot("s", "c9", "de")]),
	),
	["src"],
);
eq("of a card no review has, both go", gone(history, new Set(), now), [
	"new",
	"old",
]);
eq(
	"beyond the cap the least recently used go",
	gone(
		[
			{
				key: "a",
				hash: "a",
				set: "s",
				id: "1",
				at: now - 5 * day,
				used: now - day,
			},
			{ key: "b", hash: "b", set: "s", id: "2", at: now - 2 * day },
		],
		new Set(),
		now,
		1,
	),
	["b"],
);

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
