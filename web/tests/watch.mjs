// Checks which cards the watch strip picks (src/lib/watch.ts).
//
//   node --experimental-strip-types tests/watch.mjs
import {
	keepPins,
	paramsThatChangeLook,
	pickWatchCards,
	pinKey,
	thumbScale,
} from "../src/lib/watch.ts";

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
	{ name: "name", type: "text" },
	{ name: "rules", type: "text", default: "" },
	{
		name: "kind",
		type: "enum",
		options: ["base", "event", "active"],
		default: "base",
	},
	{ name: "tags", type: "list" },
	{ name: "cost", type: "integer", default: 0 },
	{ name: "art", type: "image" },
];
const card = (id, v) => ({ id, values: v });
const cards = [
	card("a", { name: "Ant", rules: "Gain 1.", tags: ["x"], cost: 3 }),
	card("b", {
		name: "Beam from a Thorium Asteroid",
		rules: "",
		kind: "event",
		cost: 12,
	}),
	card("c", {
		name: "Cat",
		rules: "A very long rule text that goes on and on.",
		tags: ["x", "y", "z"],
		cost: -1,
	}),
	card("d", { name: "Dog", kind: "active", tags: ["x", "y"], cost: 5 }),
	card("e", { name: "Eel", kind: "event" }),
];
const ids = (picks) => picks.map((p) => p.id).join(",");
const why = (picks, id) => picks.find((p) => p.id === id)?.reasons ?? [];

// --- The current card first, then the extremes of the data.
let picks = pickWatchCards(params, cards, { current: 3 });
ok(
	"the current card comes first",
	picks[0].id === "d" && picks[0].reasons[0] === "current",
	ids(picks),
);
eq(
	"the longest name is picked",
	why(picks, "b").includes("longest name"),
	true,
);
eq(
	"the longest rules are picked",
	why(picks, "c").includes("longest rules"),
	true,
);
eq("the most tags are picked", why(picks, "c").includes("most tags"), true);
eq(
	"each kind once, the default counting as a value",
	["kind: base", "kind: event", "kind: active"].map((r) =>
		picks.some((p) => p.reasons.includes(r)),
	),
	[true, true, true],
);
eq(
	"base is the first card without a kind (it uses the default)",
	picks.find((p) => p.reasons.includes("kind: base"))?.id,
	"a",
);
eq("the current card keeps the reasons it also has", why(picks, "d"), [
	"current",
	"kind: active",
]);
eq(
	"the largest and smallest cost",
	[why(picks, "b").includes("cost: 12"), why(picks, "c").includes("cost: -1")],
	[true, true],
);
ok(
	"no card twice",
	new Set(picks.map((p) => p.id)).size === picks.length,
	ids(picks),
);
ok(
	"image params pick nothing",
	!picks.some((p) => p.reasons.some((r) => r.includes("art"))),
);
eq(
	"indexes match the ids",
	picks.map((p) => cards[p.index].id),
	picks.map((p) => p.id),
);

// --- Pins.
picks = pickWatchCards(params, cards, {
	current: 0,
	pinned: ["e", "gone", "a"],
});
eq(
	"pinned cards follow the current one, unknown ids dropped",
	picks.slice(0, 2).map((p) => [p.id, p.pinned]),
	[
		["a", true],
		["e", true],
	],
);
eq(
	"the current card that is also pinned is marked pinned",
	[picks[0].reasons.slice(0, 2), picks[0].pinned],
	[["current", "pinned"], true],
);
eq(
	"keepPins drops the pins of cards that are gone",
	keepPins(["e", "gone", "a"], cards),
	["e", "a"],
);
ok(
	"pin keys hold the project and the set",
	pinKey("p1", "base") === "yoshida.watch.pins:p1:base",
);

// --- Limits.
picks = pickWatchCards(params, cards, { current: 0, auto: 2 });
ok(
	"auto limits the picks besides the current one",
	picks.length === 3,
	ids(picks),
);
picks = pickWatchCards(params, cards, {
	current: 0,
	auto: 0,
	pinned: ["b", "c"],
});
eq("pins are not limited by auto", ids(picks), "a,b,c");
picks = pickWatchCards(params, cards, { current: -1 });
ok(
	"no current card: only picks",
	!picks.some((p) => p.reasons.includes("current")) && picks.length > 0,
);
eq("no cards: nothing", pickWatchCards(params, [], { current: 0 }), []);

// --- What changes the look.
picks = pickWatchCards(params, cards, {
	current: 0,
	looks: (n) => n !== "kind",
});
ok(
	"an enum that does not change the look picks nothing",
	!picks.some((p) => p.reasons.some((r) => r.startsWith("kind:"))),
);
const same = [card("a", { kind: "event" }), card("b", { kind: "event" })];
picks = pickWatchCards(params, same, { current: 0 });
ok(
	"an enum with one value in the data picks nothing",
	!picks.some((p) => p.reasons.some((r) => r.startsWith("kind:"))),
	ids(picks),
);
const many = Array.from({ length: 10 }, (_, i) =>
	card(`k${i}`, { kind: `v${i}` }),
);
picks = pickWatchCards([{ name: "kind", type: "enum", options: [] }], many, {
	current: -1,
	values: 4,
});
eq("at most `values` values of one enum", picks.length, 4);

const design = {
	params: {
		kind: { type: "enum", options: ["base", "event"] },
		cost: { type: "integer" },
		name: { type: "text" },
	},
	consts: { frame: "kind == 'event' ? 'red' : 'green'" },
	layers: [
		{ id: "title", type: "text", text: "{name} ({kind}) costs {cost}" },
		{ id: "cost_box", type: "rect", visible: "cost > 0" },
		{ id: "kindly", type: "text", text: "x", color: "kindness" },
	],
};
eq(
	"an enum in a constant and a number in visible change the look; text only does not",
	[...paramsThatChangeLook(design, ["kind", "cost", "name"])].sort(),
	["cost", "kind"],
);
eq(
	"a longer name that starts the same is not a use",
	[
		...paramsThatChangeLook(
			{ layers: [{ color: "kindness", at: "card.kind" }] },
			["kind"],
		),
	],
	[],
);
eq(
	"without a design every param counts",
	[...paramsThatChangeLook(null, ["a", "b"])],
	["a", "b"],
);

// --- Thumbnail scale.
ok(
	"a 1050 px card at 84 px is about 0.08",
	Math.abs(thumbScale(1050, 84) - 0.08) < 0.001,
	String(thumbScale(1050, 84)),
);
ok(
	"the pixel ratio counts, up to 2",
	thumbScale(1050, 84, 3) === thumbScale(1050, 84, 2),
);
ok("never above 1", thumbScale(40, 84) === 1);
ok("an unknown canvas gets a small scale", thumbScale(0, 84) === 0.1);

console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
