// Checks the helpers for a component shown inside a design that includes it
// (src/lib/components/host.ts): where the host draws it, its layers in the
// host's layout, the names it takes from the host, the names it misses on
// its own, the params those names become and the args that pass them on.
//
//   node --experimental-strip-types tests/component-host.mjs
import {
	borrowedNames,
	focusBox,
	hostLayout,
	hostSpot,
	missingNames,
	paramFromHost,
	passArgEverywhere,
} from "../src/lib/components/host.ts";
import { usesName } from "../src/lib/design.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};

const comp = "components/row.component.json";
const component = {
	format: 1,
	name: "Row",
	params: { own: { type: "number", default: 1 } },
	layers: [
		{
			id: "bg",
			type: "rect",
			box: { x: 0, y: 0, w: "width_of(@title)", h: 10 },
			fill: "panel",
		},
		{
			id: "txt",
			type: "text",
			font: "body",
			text: "{effect} {own} {tier(cost)} {@title.text}",
			at: { x: 0, y: 0 },
		},
		{ id: "tag", type: "text", text: "{i}", at: { x: 0, y: 20 } },
	],
};
// An expanded host: the include group has the component's layers filled in.
const host = {
	format: 1,
	name: "Host",
	canvas: { width: 100, height: 100 },
	params: {
		effect: { type: "text" },
		cost: { type: "integer", default: 2 },
		unused: { type: "text" },
	},
	consts: { panel: "#EADBC8", gap: 4 },
	functions: { tier: { params: ["n"], expr: "n * 2" } },
	fonts: { body: { file: "assets/fonts/body.ttf" } },
	layers: [
		{ id: "title", type: "text", text: "{effect}", at: { x: 0, y: 0 } },
		{
			id: "rows",
			type: "group",
			repeat: { count: 2, index: "i" },
			layers: [
				{
					id: "effects",
					type: "group",
					include: comp,
					id_prefix: "a_",
					layers: structuredClone(component.layers),
				},
			],
		},
	],
};

const spot = hostSpot(host, comp);
ok(
	"the host draws it in its include group",
	spot?.group === "effects" && spot.outer === "effects",
	JSON.stringify(spot),
);
ok("with the include's id_prefix", spot?.prefix === "a_");
ok(
	"and the group's pointer in the host file",
	spot?.pointer === "/layers/1/layers/0",
);
ok(
	"a design that does not include it is no host",
	hostSpot(host, "components/other.component.json") === null,
);
const bare = structuredClone(host);
delete bare.layers[1].layers[0].layers;
ok(
	"a bare include (not filled in) is not drawn",
	hostSpot(bare, comp) === null,
);

// Nested: the component inside another component.
const nested = {
	layers: [
		{
			id: "outer",
			type: "group",
			include: "components/outer.component.json",
			id_prefix: "o_",
			layers: [
				{
					id: "inner",
					type: "group",
					include: comp,
					id_prefix: "i_",
					layers: [],
				},
			],
		},
	],
};
const ns = hostSpot(nested, comp);
ok(
	"nested: the outermost include names its layers",
	ns?.outer === "outer" && ns.group === "inner" && ns.prefix === "o_i_",
	JSON.stringify(ns),
);

const layout = [
	{ id: "title", visible: true, x: 0, y: 0, w: 50, h: 10 },
	{ id: "rows", visible: true, x: 0, y: 40, w: 60, h: 30 },
	{ id: "effects", visible: true, x: 0, y: 40, w: 60, h: 30 },
	{
		id: "a_bg",
		component: "effects",
		visible: true,
		x: 10,
		y: 40,
		w: 40,
		h: 10,
	},
	{
		id: "a_txt",
		component: "effects",
		visible: true,
		x: 10,
		y: 40,
		w: 50,
		h: 12,
		instance: 0,
	},
	{
		id: "a_txt",
		component: "effects",
		visible: true,
		x: 10,
		y: 60,
		w: 50,
		h: 12,
		instance: 1,
	},
	{
		id: "a_tag",
		component: "effects",
		visible: false,
		x: 0,
		y: 0,
		w: 500,
		h: 500,
	},
	{ id: "a_gone", component: "effects", visible: true, x: 0, y: 0, w: 5, h: 5 },
];
const ids = new Set(["bg", "txt", "tag"]);
const mine = hostLayout(layout, spot, (id) => ids.has(id));
ok(
	"the layout keeps the component's layers only",
	mine.map((b) => b.id).join() === "bg,txt,txt,tag",
	mine.map((b) => b.id).join(),
);
ok(
	"without the component mark",
	mine.every((b) => b.component === undefined),
);
const box = focusBox(mine);
ok(
	"the focus box holds the visible ones",
	box && box.x === 10 && box.y === 40 && box.w === 50 && box.h === 32,
	JSON.stringify(box),
);
ok("no visible layer, no box", focusBox([]) === null);

const names = borrowedNames(component, host, ["i"], usesName);
const by = Object.fromEntries(names.map((b) => [`${b.kind}:${b.name}`, b]));
ok(
	"a host param it reads",
	!!by["param:effect"] && !!by["param:cost"],
	names.map((b) => `${b.kind}:${b.name}`).join(),
);
ok("not a host param it does not read", !by["param:unused"]);
ok("not its own param", !Object.keys(by).some((k) => k.endsWith(":own")));
ok(
	"a host constant",
	by["const:panel"]?.decl === "#EADBC8" && !by["const:gap"],
);
ok("a host function", !!by["function:tier"]);
ok("a host font", !!by["font:body"]);
ok("a host layer", !!by["layer:title"]);
ok("the loop index around the include", !!by["loop:i"]);

ok(
	"a host param becomes the same param",
	JSON.stringify(paramFromHost(by["param:cost"])) ===
		JSON.stringify({ type: "integer", default: 2 }),
);
ok(
	"with a default when the host has none",
	paramFromHost(by["param:effect"])?.default === "",
);
ok(
	"a color constant becomes a color param",
	JSON.stringify(paramFromHost(by["const:panel"])) ===
		JSON.stringify({ type: "color", default: "#EADBC8" }),
);
ok(
	"a typed constant keeps its type",
	JSON.stringify(
		paramFromHost({
			name: "n",
			kind: "const",
			decl: { type: "number", value: 3 },
		}),
	) === JSON.stringify({ type: "number", default: 3 }),
);
ok("a function cannot be a param", paramFromHost(by["function:tier"]) === null);
ok(
	"a loop index becomes an integer",
	paramFromHost(by["loop:i"])?.type === "integer",
);

const diags = [
	{
		code: 3002,
		file: comp,
		path: "/layers/0/fill",
		message: "unknown name 'panel'",
	},
	{
		code: 3002,
		file: comp,
		path: "/layers/1/text",
		message: "unknown name 'effect'",
	},
	{
		code: 3002,
		file: comp,
		path: "/layers/1/text",
		message: "unknown name 'effect'",
	},
	{
		code: 3002,
		file: comp,
		path: "/layers/1/text",
		message: "unknown function 'tier'",
	},
	{
		code: 4004,
		file: comp,
		path: "/layers/1/font",
		message: "font 'body' is not declared in \"fonts\"",
	},
	{
		code: 3002,
		file: "designs/other.design.json",
		path: "/layers/0",
		message: "unknown name 'x'",
	},
	{ code: 3003, file: comp, path: "/layers/0", message: "type mismatch" },
];
const miss = missingNames(diags, comp);
ok(
	"the names it misses, once each, of its own file",
	miss.map((m) => `${m.kind}:${m.name}`).join() ===
		"name:panel,name:effect,function:tier,font:body",
	miss.map((m) => `${m.kind}:${m.name}`).join(),
);
ok("with where they are used", miss[0].path === "/layers/0/fill");

const files = new Map([
	[
		"designs/a.design.json",
		JSON.stringify({
			format: 1,
			params: { effect: { type: "text" } },
			layers: [{ id: "g", type: "group", include: comp }],
		}),
	],
	[
		"designs/b.design.json",
		JSON.stringify({
			format: 1,
			layers: [{ id: "g", type: "group", include: comp }],
		}),
	],
	[
		"designs/c.design.json",
		JSON.stringify({
			format: 1,
			consts: { effect: "'x'" },
			layers: [
				{ id: "g", type: "group", include: comp, args: { effect: "'y'" } },
			],
		}),
	],
	[
		"designs/d.design.json",
		JSON.stringify({
			format: 1,
			consts: { effect: "'x'" },
			layers: [
				{
					id: "w",
					type: "group",
					layers: [{ id: "g", type: "group", include: comp, args: { own: 2 } }],
				},
			],
		}),
	],
	[comp, JSON.stringify(component)],
]);
const changed = passArgEverywhere(
	[...files.keys()],
	(p) => files.get(p),
	comp,
	"effect",
);
ok(
	"passed on where the design has the name",
	changed.has("designs/a.design.json") &&
		changed.get("designs/a.design.json").layers[0].args.effect === "effect",
);
ok("not where it has not", !changed.has("designs/b.design.json"));
ok("an arg already given stays", !changed.has("designs/c.design.json"));
ok(
	"in nested groups, next to the other args",
	JSON.stringify(
		changed.get("designs/d.design.json")?.layers[0].layers[0].args,
	) === JSON.stringify({ own: 2, effect: "effect" }),
);

// Design D includes wrap, which includes C in a repeat; design A includes C
// in a repeat too. Both C's `label` (of the designs) and `i` (of the loops)
// have to reach C through every include, or the cards change.
const cPath = "components/c.component.json";
const wrapPath = "components/wrap.component.json";
const chain = new Map([
	[
		"designs/a.design.json",
		JSON.stringify({
			format: 1,
			canvas: { width: 10, height: 10 },
			params: { label: { type: "text" } },
			layers: [
				{
					id: "row",
					type: "group",
					repeat: { count: 3, index: "i" },
					layers: [{ id: "inc", type: "group", include: cPath }],
				},
				{ id: "once", type: "group", include: cPath, id_prefix: "o_" },
			],
		}),
	],
	[
		"designs/d.design.json",
		JSON.stringify({
			format: 1,
			canvas: { width: 10, height: 10 },
			params: { label: { type: "text" } },
			layers: [{ id: "w", type: "group", include: wrapPath }],
		}),
	],
	[
		"designs/e.design.json",
		JSON.stringify({
			format: 1,
			canvas: { width: 10, height: 10 },
			layers: [
				{
					id: "w",
					type: "group",
					include: wrapPath,
					repeat: { count: 2, index: "k" },
				},
			],
		}),
	],
	[
		wrapPath,
		JSON.stringify({
			format: 1,
			name: "Wrap",
			layers: [
				{
					id: "rows",
					type: "group",
					repeat: { count: 2, index: "i" },
					layers: [{ id: "inner", type: "group", include: cPath }],
				},
			],
		}),
	],
	[
		cPath,
		JSON.stringify({
			format: 1,
			name: "C",
			layers: [{ id: "t", type: "text", text: "{label} {i} {k}" }],
		}),
	],
]);
const pass = (n) =>
	passArgEverywhere([...chain.keys()], (p) => chain.get(p), cPath, n);
const label = pass("label");
ok(
	"a component between passes on a name of the design around it",
	label.get(wrapPath)?.layers[0].layers[0].args?.label === "label",
	JSON.stringify([...label.keys()]),
);
ok(
	"and the design that has it passes it too",
	label.get("designs/a.design.json")?.layers[0].layers[0].args?.label ===
		"label",
);
const loop = pass("i");
const a = loop.get("designs/a.design.json");
ok(
	"a loop index is passed inside a repeat with that index",
	a?.layers[0].layers[0].args?.i === "i" &&
		loop.get(wrapPath)?.layers[0].layers[0].args?.i === "i",
);
ok("but not outside one", a?.layers[1].args === undefined);
ok(
	"a loop index of the design around a component is passed on through it",
	pass("k").get(wrapPath)?.layers[0].layers[0].args?.k === "k" &&
		!pass("k").has("designs/a.design.json"),
);
ok("a name nobody gives is passed nowhere", pass("nope").size === 0);

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
