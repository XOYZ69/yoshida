// Checks the jump palette's search (src/lib/jump.ts).
//
//   node --experimental-strip-types tests/jump.mjs
import { jumpItems, parseJumpQuery, rankJump } from "../src/lib/jump.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const item = (kind, id, label = id, more = {}) => ({
	kind,
	id,
	label,
	...more,
});
const ids = (q, items, limit) =>
	rankJump(q, items, limit)
		.map((i) => i.id)
		.join(",");

const items = [
	item("card", "1", "Scarab"),
	item("card", "2", "Big car"),
	item("card", "BAS-092", "Noctis Farming", { set: "base-project" }),
	item("layer", "car_art", "car_art"),
	item("file", "assets/car.png", "car.png", { detail: "assets" }),
	item("command", "export", "Export cards", { keywords: "png zip" }),
	item("design", "designs/a.design.json", "Project"),
];

ok(
	"prefix, then word start, then inside",
	ids("car", items.slice(0, 2).concat(items[3])) === "car_art,2,1",
	ids("car", items),
);
ok("case does not matter", ids("NOCTIS", items) === "BAS-092");
ok("an id matches", ids("bas-092", items) === "BAS-092");
ok("a word start inside an id", ids("092", items) === "BAS-092");
ok(
	"every word must match, in any order",
	ids("farm noc", items) === "BAS-092" && ids("noc zebra", items) === "",
);
ok("words may match different fields", ids("noctis base", items) === "BAS-092");
ok(
	"detail and keywords match",
	ids("zip", items) === "export" &&
		ids("assets png", items) === "assets/car.png",
);
ok("# finds cards only", ids("#car", items) === "2,1", ids("#car", items));
ok("@ finds layers only", ids("@car", items) === "car_art");
ok("/ finds files only", ids("/car", items) === "assets/car.png");
ok("> finds commands only", ids("> exp", items) === "export");
ok(
	"a prefix alone lists that kind in order",
	ids("#", items) === "1,2,BAS-092",
);
ok("an empty query keeps the order", ids("  ", items, 2) === "1,2");
ok("the limit holds", rankJump("a", items, 3).length === 3);
ok(
	"an exact label beats a longer one",
	ids("ab", [item("set", "abc"), item("set", "ab")]) === "ab,abc",
);
ok(
	"the phrase in order comes first",
	ids("red fox", [
		item("card", "a", "fox red"),
		item("card", "b", "red fox"),
	]) === "b,a",
);
ok(
	"parseJumpQuery splits",
	JSON.stringify(parseJumpQuery(" # Two  Words ")) ===
		'{"kind":"card","words":["two","words"]}',
);

const many = [];
for (let i = 0; i < 2000; i++)
	many.push(
		item("card", `BAS-${i}`, `Beam from a Thorium Asteroid ${i}`, {
			set: "base-project",
			detail: "event · three tags",
		}),
	);
for (let i = 0; i < 500; i++) many.push(item("layer", `band_name_${i}`));
const queries = [
	"b",
	"beam",
	"thorium ast",
	"event tags 19",
	"@band",
	"nothing here",
];
for (const q of queries) rankJump(q, many);
const t0 = performance.now();
for (let n = 0; n < 5; n++) for (const q of queries) rankJump(q, many);
const each = (performance.now() - t0) / (5 * queries.length);
ok("2,500 items rank quickly", each < 50, `${each.toFixed(1)} ms per query`);

// The items of a project.
const built = jumpItems({
	sets: [
		{
			name: "base",
			design: "designs/a.design.json",
			design_name: "Project",
			cards: [
				{ id: "BAS-1", values: { name: "Noctis Farming" } },
				{ id: "BAS-2", values: { name: 7 } },
			],
		},
		{
			name: "promo",
			design: "designs/a.design.json",
			design_name: "Project",
			cards: [{ id: "BAS-1" }],
		},
	],
	components: [{ path: "components/tag.json", name: "tag" }],
	layers: [{ id: "title", type: "text" }],
	files: ["yoshida.json", "assets/img/car.png"],
	commands: [{ id: "export", label: "Export…" }],
});
ok(
	"one design item per design file",
	built.filter((i) => i.kind === "design").length === 1,
);
ok(
	"kinds in order: designs, sets, components, layers, commands, cards, files",
	built.map((i) => i.kind).join(",") ===
		"design,set,set,component,layer,command,card,card,card,file,file",
	built.map((i) => i.kind).join(","),
);
const cards = built.filter((i) => i.kind === "card");
ok(
	"a card keeps its set, and its name when it has a text one",
	cards[0].set === "base" &&
		cards[0].detail === "Noctis Farming · base" &&
		cards[1].detail === "base" &&
		cards[2].set === "promo",
);
ok("a card is found by its name", rankJump("noctis", built)[0]?.id === "BAS-1");
const files = built.filter((i) => i.kind === "file");
ok(
	"files show their name, with the folder beside it",
	files[0].label === "yoshida.json" &&
		files[0].detail === undefined &&
		files[1].label === "car.png" &&
		files[1].detail === "assets/img",
);
ok(
	"the same card id in two sets is two items",
	ids("#bas-1", built) === "BAS-1,BAS-1",
);

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
