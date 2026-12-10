// Checks the component helpers of the builder (src/lib/components.ts):
// filling a design's including groups in, splitting an edited design back
// into the design and component files, detached copies, the include checks,
// args (quoting fixed text), the list of components, renaming an arg in
// every include, extracting a group with its params, and renaming a design
// param without touching components that declare a param of that name.
//
//   node --experimental-strip-types tests/components.mjs
import {
	argText,
	componentAround,
	componentDetail,
	componentIds,
	componentPath,
	componentSummaries,
	extractPlan,
	freePrefix,
	newComponent,
	quoteArg,
	renameArgEverywhere,
	sharedNeeds,
	unquoteArg,
	detached,
	expandIncludes,
	includeBlocker,
	includedPaths,
	includersOf,
	isComponentFile,
	splitIncludes,
} from "../src/lib/components.ts";
import { findLayer, moveLayer, renameParam, usesName } from "../src/lib/design.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const row = {
	format: 1,
	name: "Effect row",
	note: "kept",
	layers: [
		{ id: "bg", type: "rect", box: { x: 0, y: 0, w: 10, h: 10 } },
		{ id: "inner", type: "group", include: "c/icon.component.json" },
	],
};
const icon = {
	format: 1,
	layers: [{ id: "dot", type: "ellipse", box: { x: 1, y: 1, w: 2, h: 2 } }],
};
const design = {
	format: 1,
	canvas: { width: 100, height: 100 },
	layers: [
		{ id: "title", type: "text", at: { x: 5, y: 5 }, text: "T" },
		{ id: "effects", type: "group", include: "c/row.component.json", translate: { x: 3, y: 4 } },
		{ id: "plain", type: "group", layers: [] },
	],
};
const files = {
	"designs/a.design.json": JSON.stringify(design),
	"c/row.component.json": JSON.stringify(row),
	"c/icon.component.json": JSON.stringify(icon),
	"yoshida.json": JSON.stringify({ format: 1, sets: [] }),
};
const read = (p) => files[p];

ok(
	"included paths, nested ones too",
	same(includedPaths(design, read), ["c/row.component.json", "c/icon.component.json"]),
);
const full = expandIncludes(design, read);
ok("the file's object is not changed", design.layers[1].layers === undefined);
ok("component layers are filled in", !!findLayer(full, "bg") && !!findLayer(full, "dot"));
ok("the group keeps its include", findLayer(full, "effects").include === "c/row.component.json");
ok("a layer knows its component", componentAround(full, "bg")?.id === "effects");
ok("the innermost component counts", componentAround(full, "dot")?.id === "inner");
ok("a design layer has none", componentAround(full, "title") === null);

// Round trip without an edit: nothing to write.
let out = splitIncludes(full, read);
ok("unchanged: the design is as in the file", same(out.design, design));
ok("unchanged: no component is written", out.components.size === 0);

// An edit inside the component goes to its file, other fields are kept.
let edited = structuredClone(full);
findLayer(edited, "bg").fill = "#FF0000";
out = splitIncludes(edited, read);
ok("edit inside: the design file is unchanged", same(out.design, design));
const written = out.components.get("c/row.component.json");
ok("edit inside: the component gets the layer", written?.layers[0].fill === "#FF0000");
ok("edit inside: name and note are kept", written?.name === "Effect row" && written?.note === "kept");
ok("edit inside: the nested include stays bare", same(written?.layers[1], row.layers[1]));
ok("edit inside: the nested component is untouched", !out.components.has("c/icon.component.json"));

// An edit in the nested component only writes that one.
edited = structuredClone(full);
findLayer(edited, "dot").fill = "#00FF00";
out = splitIncludes(edited, read);
ok(
	"nested edit writes only the inner file",
	out.components.size === 1 && out.components.get("c/icon.component.json")?.layers[0].fill === "#00FF00",
);

// Moving the including group changes its translate, never the shared layers.
edited = structuredClone(full);
moveLayer(edited, "effects", 10, 20, { w: 100, h: 100 });
out = splitIncludes(edited, read);
ok("moving a component moves its translate", same(findLayer(out.design, "effects").translate, { x: 13, y: 24 }));
ok("moving a component leaves its file alone", out.components.size === 0);
const bare = expandIncludes(
	{ layers: [{ id: "g", type: "group", include: "c/icon.component.json" }] },
	read,
);
moveLayer(bare, "g", 5, 6, { w: 100, h: 100 });
out = splitIncludes(bare, read);
ok("a component without a translate gets one", same(out.design.layers[0].translate, { x: 5, y: 6 }) && out.components.size === 0);

// Creating: a group that gains an include makes the file.
edited = structuredClone(full);
const plain = findLayer(edited, "plain");
plain.layers = [{ id: "new", type: "rect" }];
plain.include = "c/new.component.json";
out = splitIncludes(edited, read);
ok("create: the file is made", same(out.components.get("c/new.component.json"), { format: 1, name: "new", layers: [{ id: "new", type: "rect" }] }));
ok("create: the group keeps only the include", findLayer(out.design, "plain").layers === undefined);

// Detaching: without the include the layers stay in the design.
edited = structuredClone(full);
delete findLayer(edited, "effects").include;
out = splitIncludes(edited, read);
ok("detach: the layers are the design's", findLayer(out.design, "effects").layers.length === 2 && out.components.size === 0);
ok("detach: an inner component stays included", same(findLayer(out.design, "inner"), row.layers[1]));

const copy = detached(findLayer(full, "effects"));
ok("a detached copy includes nothing", copy.include === undefined && copy.layers[1].include === undefined && copy.layers[1].layers.length === 1);
ok("detaching leaves the original", findLayer(full, "effects").include !== undefined);

// A group with both layers and include (an error in the file) is not touched.
const both = { layers: [{ id: "g", type: "group", include: "c/icon.component.json", layers: [{ id: "own", type: "rect" }] }] };
const bothFull = expandIncludes(both, read);
ok("both: the own layers stay", !!findLayer(bothFull, "own") && !findLayer(bothFull, "dot"));
findLayer(bothFull, "own").fill = "#000000";
out = splitIncludes(bothFull, read);
ok("both: the component is never overwritten", out.components.size === 0);
ok("both: the include comes back", out.design.layers[0].include === "c/icon.component.json" && out.design.layers[0].layers[0].fill === "#000000");

// Missing, broken, cyclic and repeated includes stay bare.
const odd = {
	layers: [
		{ id: "a", type: "group", include: "missing.json" },
		{ id: "b", type: "group", include: "broken.json" },
		{ id: "c", type: "group", include: "loop.json" },
		{ id: "d", type: "group", include: "c/icon.component.json" },
		{ id: "e", type: "group", include: "c/icon.component.json" },
	],
};
const oddRead = (p) =>
	({ "broken.json": "{", "loop.json": JSON.stringify({ format: 1, layers: [{ id: "again", type: "group", include: "loop.json" }] }) })[p] ?? read(p);
const oddFull = expandIncludes(odd, oddRead);
ok("missing and broken includes stay bare", oddFull.layers[0].layers === undefined && oddFull.layers[1].layers === undefined);
ok("a cycle is filled in once", oddFull.layers[2].layers.length === 1 && oddFull.layers[2].layers[0].layers === undefined);
ok("a second include of a component stays bare", oddFull.layers[3].layers.length === 1 && oddFull.layers[4].layers === undefined);
out = splitIncludes(oddFull, oddRead);
ok("odd includes round trip", same(out.design, odd) && out.components.size === 0);

ok("component files are recognised", isComponentFile("c/row.component.json", files["c/row.component.json"]));
ok("a design is not a component", !isComponentFile("designs/a.design.json", files["designs/a.design.json"]));
ok("the manifest is not a component", !isComponentFile("yoshida.json", files["yoshida.json"]));
ok(
	"who includes a component",
	same(includersOf("c/icon.component.json", Object.keys(files), read), ["c/row.component.json"]) &&
		same(includersOf("c/row.component.json", Object.keys(files), read), ["designs/a.design.json"]),
);
ok("a used component cannot be included again", includeBlocker(full, "c/row.component.json", read) === "already in this design");
ok(
	"a component with a taken id is refused",
	/layer id 'dot'/.test(includeBlocker({ layers: [{ id: "dot", type: "rect" }] }, "c/icon.component.json", read)),
);
ok("a fitting component is allowed", includeBlocker({ layers: [{ id: "x", type: "rect" }] }, "c/icon.component.json", read) === "");
ok("component paths are slugs", componentPath("Effect Row!", () => false) === "components/effect-row.component.json");
ok("component paths avoid files", componentPath("a", (p) => p === "components/a.component.json") === "components/a-2.component.json");

// --- Args: fixed text is quoted, and unquoted again for the form.
for (const t of ["Fire", "it's", 'say "hi"', "back\\slash", "two\nlines", ""])
	ok(`quote round trip: ${JSON.stringify(t)}`, unquoteArg(quoteArg(t)) === t, quoteArg(t));
ok("quoting escapes quotes", quoteArg("it's") === "'it\\'s'");
ok("an expression is not fixed text", unquoteArg("upper(kind)") === null && unquoteArg("'a' + 'b'") === null);
ok("double quotes are fixed text too", unquoteArg('"Fire"') === "Fire");
ok("a bad escape is not fixed text", unquoteArg("'a\\q'") === null);
ok("arg text", argText(3) === "3" && argText(true) === "true" && argText("x") === "x" && argText([1]) === "[1]" && argText(undefined) === "");

// --- A second include with an id_prefix.
ok("a prefix lets a used component in again", includeBlocker(full, "c/row.component.json", read, "two_") === "");
ok("a prefix that clashes is refused", /two_bg/.test(includeBlocker({ ...full, layers: [...full.layers, { id: "two_bg", type: "rect" }] }, "c/row.component.json", read, "two_")));
ok("component ids include nested components", same(componentIds("c/row.component.json", read), ["bg", "inner", "dot"]));
const pre = freePrefix(full, "c/row.component.json", read, "effects");
ok("a free prefix", pre === "effects_", String(pre));
const twice = structuredClone(full);
twice.layers.push({ id: "effects2", type: "group", include: "c/row.component.json", id_prefix: "effects_" });
ok("a free prefix skips one in use", freePrefix(twice, "c/row.component.json", read, "effects") === "effects2_", String(freePrefix(twice, "c/row.component.json", read, "effects")));

// --- The project's components.
const lib = {
	...files,
	"c/zeta.component.json": JSON.stringify({ format: 1, name: "Zeta", params: { a: { type: "text" } }, layers: [] }),
	"c/alpha.component.json": JSON.stringify({ format: 1, name: "alpha", layers: [] }),
};
const libRead = (p) => lib[p];
const rows = componentSummaries(Object.keys(lib), libRead, [
	{ path: "c/row.component.json", name: "Effect row", ok: false, params: [], functions: [], fonts: [] },
]);
ok("components are sorted by name", same(rows.map((r) => r.name), ["alpha", "Effect row", "icon", "Zeta"]), rows.map((r) => r.name).join());
ok("unused components are marked", rows.find((r) => r.name === "Zeta").unused && !rows.find((r) => r.name === "icon").unused);
ok("users are listed", same(rows.find((r) => r.name === "Effect row").usedBy, ["designs/a.design.json"]));
ok("the core says when a component needs a host", rows.find((r) => r.name === "Effect row").standalone === false);
ok("without the core, the file's params are counted", rows.find((r) => r.name === "Zeta").params === 1);
ok("detail", componentDetail(rows.find((r) => r.name === "Zeta")) === "1 param · unused" && componentDetail(rows.find((r) => r.name === "icon")) === "no params · used by 1");
ok("a new component", same(newComponent(" Pill "), { format: 1, name: "Pill", params: {}, layers: [] }));

// --- Renaming an arg in every include.
const pill = "c/pill.component.json";
const argFiles = {
	"d/a.design.json": JSON.stringify({ format: 1, layers: [{ id: "g", type: "group", include: pill, args: { label: "'A'", size: 3 } }, { id: "h", type: "group", include: "c/other.component.json", args: { label: "x" } }] }),
	"d/b.design.json": JSON.stringify({ format: 1, layers: [{ id: "g", type: "group", layers: [{ id: "k", type: "group", include: pill, args: { size: 2, label: "name" } }] }] }),
	"d/c.design.json": JSON.stringify({ format: 1, layers: [{ id: "g", type: "group", include: pill }] }),
	[pill]: JSON.stringify({ format: 1, params: { label: { type: "text" } }, layers: [] }),
};
const renamed = renameArgEverywhere(Object.keys(argFiles), (p) => argFiles[p], pill, "label", "title");
ok("rename arg: files with the arg change", same([...renamed.keys()].sort(), ["d/a.design.json", "d/b.design.json"]));
ok("rename arg: the key is renamed, in place", same(Object.keys(renamed.get("d/a.design.json").layers[0].args), ["title", "size"]) && renamed.get("d/a.design.json").layers[0].args.title === "'A'");
ok("rename arg: other components keep theirs", renamed.get("d/a.design.json").layers[1].args.label === "x");
ok("rename arg: nested groups too", renamed.get("d/b.design.json").layers[0].layers[0].args.title === "name");

// --- Extract: names the layers use become params.
const host = {
	format: 1,
	params: { title: { type: "text", default: "T", max_length: 9, group: "Text" }, cost: { type: "integer", default: 1 }, unused: { type: "bool" } },
	consts: { pad: 4, tint: "#FF0000", formula: "pad * 2" },
	fonts: { body: "assets/b.ttf", other: "assets/o.ttf" },
	functions: { half: { args: { x: "number" }, expr: "x / 2" }, quarter: { args: { x: "number" }, expr: "half(half(x))" }, never: { args: {}, expr: "1" } },
	layers: [],
};
const grp = {
	id: "g",
	type: "group",
	layers: [
		{ id: "t", type: "text", text: "{title} x{i}", font: "body", at: { x: "pad", y: "quarter(cost)" }, color: "tint" },
		{ id: "r", type: "rect", repeat: { count: 3, index: "cost" }, box: { x: "cost", y: 0, w: 1, h: 1 } },
	],
};
const plan = extractPlan(grp, host, ["i"], usesName);
ok("extract: loop names, params and fixed constants", same(plan.map((c) => c.name), ["i", "title", "cost", "pad", "tint"]), plan.map((c) => c.name).join());
ok("extract: a param keeps its type and default, not its group", same(plan.find((c) => c.name === "title").decl, { type: "text", default: "T", max_length: 9 }));
ok("extract: params are checked, constants are not", plan.find((c) => c.name === "title").checked && !plan.find((c) => c.name === "pad").checked);
ok("extract: constant types", plan.find((c) => c.name === "tint").decl.type === "color" && plan.find((c) => c.name === "pad").decl.type === "number");
const needs = sharedNeeds(grp.layers, host, usesName);
ok("extract: the fonts the layers use come along", same(needs.fonts, { body: "assets/b.ttf" }));
ok("extract: the functions they call, and those those call", same(Object.keys(needs.functions), ["half", "quarter"]));

// --- Renaming a design param leaves components that declare it alone.
const shadow = expandIncludes(
	{
		format: 1,
		params: { label: { type: "text" } },
		layers: [
			{ id: "own", type: "text", text: "{label}" },
			{ id: "inc", type: "group", include: pill, args: { label: "label + '!'" } },
		],
	},
	(p) => (p === pill ? JSON.stringify({ format: 1, params: { label: { type: "text" } }, layers: [{ id: "in", type: "text", text: "{label}" }] }) : undefined),
);
renameParam(shadow, "label", "name", (p) => p === pill);
ok("rename param: the design's own uses", shadow.layers[0].text === "{name}");
ok("rename param: the args of the include", shadow.layers[1].args.label === "name + '!'", JSON.stringify(shadow.layers[1].args));
ok("rename param: not inside a component that declares it", shadow.layers[1].layers[0].text === "{label}");

process.exit(failed ? 1 : 0);
