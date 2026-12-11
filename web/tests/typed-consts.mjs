// Checks how the builder handles typed constants (src/lib/builder/consts.ts):
// their shape and summary, the symbol expression fields see, new constants
// of each kind, reading one written as JSON; list lookups and item access in
// completion (src/lib/builder/complete.ts, src/lib/expr/completion.ts),
// where an item of a list of plain values has no fields, and in hovers
// (src/lib/expr/hover.ts); a typed constant in
// a component's params (src/lib/components.ts); and renaming, which leaves
// typed constants alone (src/lib/design.ts).
//
//   node --experimental-strip-types tests/typed-consts.mjs
import {
	constShape,
	constSummary,
	constSymbol,
	newConst,
	parseConstJson,
} from "../src/lib/builder/consts.ts";
import { itemAccess, listNamed } from "../src/lib/builder/complete.ts";
import { constLabel, exprCompletion } from "../src/lib/expr/completion.ts";
import { describe } from "../src/lib/expr/hover.ts";
import { extractPlan } from "../src/lib/components.ts";
import { renameParam, usesName } from "../src/lib/design.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const types = {
	type: "list",
	item: "color",
	value: ["#E33", "#3A3", "#36C", "#888", "#000"],
	note: "One colour per kind",
};
const rows = {
	type: "list",
	item: {
		name: "text",
		kind: { type: "enum", options: ["attack", "defense"] },
		tint: { type: "color", default: "#888888" },
	},
	value: [
		{ name: "Strike", kind: "attack", tint: "#D1495B" },
		{ name: "Guard", kind: "defense" },
	],
};
const names = { type: "list", item: "text", value: ["Fire", "Water", "Fire"] };
const accent = { type: "color", value: "#D1495B" };
const prefix = { type: "text", value: "No. ", note: "Before the number" };

// ------------------------------------------------------------ shapes

ok("expression constant", constShape("w / 2").kind === "expr");
ok("number constant is an expression", constShape(12).kind === "expr");
const sa = constShape(accent);
ok("typed color", sa.kind === "scalar" && sa.type === "color" && sa.value === "#D1495B");
const st = constShape(types);
ok(
	"bare list",
	st.kind === "list" && st.bare && st.of === "color" && st.items.length === 5,
);
const sr = constShape(rows);
ok(
	"list of items",
	sr.kind === "list" &&
		!sr.bare &&
		same(sr.fields, { name: "text", kind: "enum", tint: "color" }),
);
ok("unknown type", constShape({ type: "date", value: 1 }).kind === "other");
ok("summary of a bare list", constSummary(types) === "list of 5 colors", constSummary(types));
ok(
	"summary of one item",
	constSummary({ type: "list", item: "number", value: [3] }) === "list of 1 number",
);
ok(
	"summary of an item list",
	constSummary(rows) === "list of 2 items {name, kind, tint}",
	constSummary(rows),
);
ok("summary of a text", constSummary(prefix) === "text 'No. '", constSummary(prefix));

// ------------------------------------------------------------ symbols

ok("expression symbol", same(constSymbol("gap", "w / 2"), { name: "gap", expr: "w / 2" }));
const ty = constSymbol("types", types);
ok(
	"bare list symbol",
	ty.type === "list" &&
		ty.bare === true &&
		same(ty.item, { value: "color" }) &&
		ty.expr === "One colour per kind" &&
		ty.summary === "list of 5 colors",
	JSON.stringify(ty),
);
const rw = constSymbol("rows", rows);
ok(
	"item list symbol: keys from the first text field",
	rw.type === "list" && !rw.bare && same(rw.keys, ["Strike", "Guard"]) && rw.expr === rw.summary,
	JSON.stringify(rw),
);
ok("bare text list keys", same(constSymbol("names", names).keys, ["Fire", "Water"]));
ok("scalar symbol", constSymbol("accent", accent).type === "color");
ok("label of a bare list", constLabel(ty) === "list of color");
ok("label of an item list", constLabel(rw) === "list of {name, kind, tint}");
ok("no label for an expression", constLabel({ name: "g", expr: "1" }) === undefined);

// ------------------------------------------------------------ new constants and JSON

ok("new expression", newConst("expr") === 0);
ok("new color", same(newConst("color"), { type: "color", value: "#000000" }));
ok("new text", same(newConst("text"), { type: "text", value: "" }));
ok("new list", same(newConst("list:color"), { type: "list", item: "color", value: [] }));
ok("JSON is read", same(parseConstJson('{"type":"bool","value":true}'), { value: { type: "bool", value: true } }));
ok("bad JSON is an error", "error" in parseConstJson('{"type":'));
ok("not an object is an error", "error" in parseConstJson("[1, 2]"));

// ------------------------------------------------------------ lists in completion

const ctx = {
	params: [
		{ name: "deck", type: "list", item: { name: "text", cost: "number" }, keys: ["A"] },
		{ name: "title", type: "text" },
	],
	layers: [],
	locals: [{ name: "c", detail: "item of types", type: "color", source: { kind: "repeat", layer: "dots" } }],
	consts: [ty, rw, constSymbol("names", names), constSymbol("accent", accent), constSymbol("gap", "4")],
};
ok("list param", listNamed(ctx, "deck")?.source === "param");
ok("typed list const", listNamed(ctx, "types")?.bare === true);
ok("not a list", listNamed(ctx, "accent") === null && listNamed(ctx, "title") === null);
ok("a local hides it", listNamed({ ...ctx, locals: [{ name: "types", detail: "" }] }, "types") === null);
ok("index of a bare list has no fields", same(itemAccess(ctx, "types[k].")?.fields, {}));
ok("last of a bare list has no fields", same(itemAccess(ctx, "fill: last(types).va")?.fields, {}));
ok(
	"index of an item list has its fields",
	same(Object.keys(itemAccess(ctx, "rows[0].n")?.fields ?? {}), ["name", "kind", "tint"]) &&
		itemAccess(ctx, "rows[0].n")?.word === "n",
);
ok("index of a list param", "cost" in (itemAccess(ctx, "deck[i + 1].")?.fields ?? {}));
ok("field of a field is not an item access", itemAccess(ctx, "x.types[0].") === null);
ok("not a list: no item access", itemAccess(ctx, "accent[0].") === null);

// The CodeMirror source, with a stand-in for its context (and for the DOM
// nodes of the signatures it builds).
globalThis.document ??= {
	createElement: () => ({ appendChild() {}, className: "", textContent: "" }),
};
const source = exprCompletion(() => ctx, false, () => "color");
const run = (text, explicit = false) =>
	source({ state: { doc: { toString: () => text } }, pos: text.length, explicit });
const labels = (r) => (r ? r.options.map((o) => o.label) : []);
ok("nothing after types[0].", run("types[0].") === null);
ok("nothing after types[0]. when asked", run("types[0].", true) === null);
ok("nothing after types[0].va", run("types[0].va") === null);
ok("nothing after last(types).", run("last(types).") === null);
ok("fields after rows[0].", same(labels(run("rows[0].")), ["name", "kind", "tint"]));
ok("fields after deck[0].", same(labels(run("deck[0].")), ["name", "cost"]));
ok("keys of a typed list", same(labels(run("rows.")), ["Strike", "Guard"]));
ok("keys of a bare text list", same(labels(run("names.")), ["Fire", "Water"]));
const top = run("ty");
const tyOpt = top?.options.find((o) => o.label === "types");
const acOpt = top?.options.find((o) => o.label === "accent");
const cOpt = top?.options.find((o) => o.label === "c");
ok("typed list shows its type", tyOpt?.detail === "list of color", tyOpt?.detail);
ok("typed color fits a color field", acOpt?.detail === "color" && acOpt.fitness === 2);
ok("loop name over a bare list is a color", cOpt?.detail === "color" && cOpt.fitness === 2);
ok("loop name stays in Repeat", cOpt?.section?.name === "Repeat");

// Hover over typed constants.
const hover = (parts, index = parts.length - 1) =>
	describe(ctx, { parts, index, at: false, call: false, from: 0, to: 0 });
ok("hover shows a list's type and note", hover(["types"])?.head === "types: list of color" && hover(["types"]).body === "One colour per kind");
ok("hover shows a typed value", hover(["accent"])?.head === "accent: color" && hover(["accent"]).extra === 'color "#D1495B"');
ok("hover over a key of a bare text list", hover(["names", "Fire"])?.head === "names.Fire: text" && !hover(["names", "Fire"]).warn);
ok("hover warns about an unknown key", !!hover(["names", "Ice"])?.warn);
ok("hover over a field of a keyed item", hover(["rows", "Guard", "kind"])?.head === "rows.Guard.kind: enum");
ok("hover over an expression constant", hover(["gap"])?.head === "gap: constant" && hover(["gap"]).extra === "= 4");

// ------------------------------------------------------------ components and renaming

const host = {
	consts: { accent, types, prefix, gap: "4" },
	layers: [],
};
const grp = {
	id: "g",
	type: "group",
	layers: [{ id: "t", type: "text", text: "{prefix}{len(types)}", color: "accent" }],
};
const plan = extractPlan(grp, host, [], usesName);
const pa = plan.find((c) => c.name === "accent");
const pp = plan.find((c) => c.name === "prefix");
ok("typed color becomes a color param", same(pa?.decl, { type: "color", default: "#D1495B" }), JSON.stringify(pa?.decl));
ok(
	"typed text becomes a text param with its note",
	same(pp?.decl, { type: "text", default: "No. ", note: "Before the number" }),
);
ok("typed list is not a param", !plan.some((c) => c.name === "types"));

const doc = {
	params: { kind: { type: "integer" } },
	consts: { types, shade: "types[kind]", accent },
	layers: [{ id: "r", type: "rect", fill: "types[kind]" }],
};
const before = JSON.stringify({ types, accent });
renameParam(doc, "kind", "k");
ok("rename updates expressions", doc.consts.shade === "types[k]" && doc.layers[0].fill === "types[k]");
ok("rename leaves typed constants alone", JSON.stringify({ types: doc.consts.types, accent: doc.consts.accent }) === before);

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
