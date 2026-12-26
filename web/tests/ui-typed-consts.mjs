// End-to-end checks for typed constants and the new path fields: a design
// with a typed colour list used as `fill: "types[k]"` and in a repeat has no
// error; the constants panel shows the list as a summary and a typed colour
// as a colour field; editing another constant keeps them as they are; the
// list is edited as JSON (bad JSON is refused, a good edit is one undo
// step); a list constant is added from the panel; completion after
// `types[k].` offers no `.value`; a path's fill_rule set to even-odd and an
// arrow on a path change the picture.
//
//   npm run build && npx vite preview --port 4173 &
//   node tests/ui-typed-consts.mjs [http://localhost:4173/]
import { mkdir } from "node:fs/promises";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = "test-results";
await mkdir(shots, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
await ctx.route("**/api/capabilities", (r) =>
	r.fulfill({ status: 404, body: "" }),
);
const p = await ctx.newPage();

// The builder keeps a Files or Card tab picked in the Advanced view; these
// checks peek at files there and go back to the builder tab they came from.
let navBack = -1;
async function toAdvanced() {
	const i = await p
		.locator("[data-testid=nav-panel] .tabs button")
		.evaluateAll((bs) => bs.findIndex((b) => b.classList.contains("active")));
	if (i >= 0) navBack = i;
	await p.click('button[role=tab]:has-text("Advanced")');
}
async function toBuilder() {
	await p.click('button[role=tab]:has-text("Builder")');
	if (navBack >= 0)
		await p
			.locator("[data-testid=nav-panel] .tabs button")
			.nth(navBack)
			.click();
}
// A checksum of the picture on the stage, computed in the page.
await p.addInitScript(() => {
	window.__pictureSum = () => {
		const c = document.querySelector(".stage canvas");
		if (!c) return -1;
		const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
		let h = 0;
		for (let i = 0; i < d.length; i += 7) h = (h * 31 + d[i]) | 0;
		return h;
	};
});
const logs = [];
let failed = 0;
p.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
p.on(
	"console",
	(m) =>
		m.type() === "error" &&
		!/api\/capabilities|status of 404|status of 502/.test(
			m.text() + m.location().url,
		) &&
		logs.push(`console: ${m.text()}`),
);
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const status = () => p.textContent(".status");
const rendered = () =>
	p.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);
const settle = () => p.waitForTimeout(700);
const sum = () => p.evaluate(() => window.__pictureSum());
const insp = "[data-testid=inspector-panel]";
const field = (label) =>
	p.locator(`${insp} .cm-content[aria-label="${label}"]`).first();
const row = (id) => p.locator(`.tree li[data-id="${id}"] > .row`).first();
const constants = p.locator(`${insp} section:has(h3:text-is("Constants"))`);
/** Types `text` into an expression field and commits it. */
async function setField(label, text) {
	await field(label).click();
	await p.keyboard.press("ControlOrMeta+a");
	await p.keyboard.type(text, { delay: 5 });
	await p.keyboard.press("ControlOrMeta+Enter");
	await rendered().catch(async () =>
		console.log(`(no render after ${label}: ${await status()})`),
	);
	await settle();
}
/** Picks the option `text` in the inspector dropdown `label`. */
async function pick(label, text) {
	await p.click(`${insp} button[aria-label="${label}"]`);
	await p
		.locator(`[role=listbox] [role=option]:has-text("${text}")`)
		.first()
		.click();
	await rendered().catch(() => {});
	await settle();
}
async function select(id) {
	await row(id).click();
	await settle();
}
async function deselect() {
	await p
		.locator(".stage")
		.first()
		.click({ position: { x: 5, y: 5 } })
		.catch(() => {});
	await p.keyboard.press("Escape");
	await settle();
}
/** The labels of the completion list for `text` typed at the end of a field. */
async function completionFor(label, text) {
	await field(label).click();
	await p.keyboard.press("ControlOrMeta+End");
	await p.keyboard.insertText(text);
	await p.keyboard.press("Control+Space");
	await p.waitForTimeout(600);
	const labels = await p
		.locator(".cm-tooltip-autocomplete .cm-completionLabel")
		.allInnerTexts()
		.catch(() => []);
	await p.keyboard.press("Escape");
	await p.keyboard.press("Escape");
	return labels;
}
const designPath = "designs/t.design.json";
/** The design file as saved, from the Advanced view. */
async function saved() {
	await toAdvanced();
	await p.click('[data-testid=side-panel] .tabs button:has-text("Files")');
	await p.click(`[data-testid=side-panel] li[data-path="${designPath}"] .row`);
	await p.waitForSelector(".cm-content");
	await p.waitForTimeout(300);
	const t = await p.evaluate(() => {
		const el = document.querySelector(".cm-content");
		const v = el.cmView?.view ?? el.cmTile?.view;
		return v ? v.state.doc.toString() : el.innerText;
	});
	await toBuilder();
	await settle();
	return JSON.parse(t);
}
const layerOf = (d, id) => d.layers.find((l) => l.id === id);

const types = {
	type: "list",
	item: "color",
	value: ["#EE3333", "#33AA33", "#3366CC"],
	note: "One colour per kind",
};
const accent = { type: "color", value: "#D1495B" };
const design = {
	format: 1,
	name: "Typed",
	canvas: { width: 400, height: 300, background: "#FFFFFF" },
	params: { k: { type: "integer", default: 1 } },
	consts: { types, accent, gap: "10" },
	layers: [
		{
			id: "tile",
			type: "rect",
			box: { x: 20, y: 20, w: 120, h: 80 },
			fill: "types[k]",
		},
		{
			id: "edge",
			type: "rect",
			box: { x: 20, y: 110, w: 120, h: 10 },
			fill: "accent",
		},
		{
			id: "dots",
			type: "rect",
			repeat: { each: "types", item: "c" },
			box: { x: "20 + i * (20 + gap)", y: 130, w: 20, h: 20 },
			fill: "c",
		},
		{
			id: "ring",
			type: "path",
			d: "M200 20 H340 V160 H200 Z M240 60 H300 V120 H240 Z",
			fill: "#222222",
		},
		{
			id: "line",
			type: "path",
			d: "M20 220 L300 220",
			fill: "#00000000",
			stroke: { color: "#222222", width: 6 },
		},
	],
};
const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
const zip = Buffer.from(
	zipSync({
		"typed/yoshida.json": enc({
			format: 1,
			sets: [{ name: "t", design: designPath, cards: "cards/t.cards.json" }],
		}),
		[`typed/${designPath}`]: enc(design),
		"typed/cards/t.cards.json": enc({
			format: 1,
			design: designPath,
			cards: [{ id: "one", k: 2 }],
		}),
	}),
);

await p.goto(base);
await rendered();
await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
await (await chooser).setFiles({
	name: "typed.yoshida",
	mimeType: "application/zip",
	buffer: zip,
});
await rendered();
await settle();
ok(
	"a design with typed constants renders without errors",
	!/error/i.test(await status()),
	await status(),
);

// --- The constants panel.
await deselect();
const panel = await constants.innerText().catch(() => "");
ok("the constants panel is shown", panel.includes("types"), panel.slice(0, 80));
ok("no [object Object] in it", !panel.includes("[object Object]"));
ok("the list shows a summary", panel.includes("list of 3 colors"));
ok("the list shows its note", panel.includes("One colour per kind"));
ok(
	"the typed colour is a colour field with its type",
	(
		await field("accent")
			.innerText()
			.catch(() => "")
	).trim() === "#D1495B" &&
		(await constants
			.locator('.const[data-goto="const:accent"] .type-tag')
			.innerText()) === "color",
);

await p
	.locator(insp)
	.screenshot({ path: `${shots}/ui-typed-consts-panel.png` });

// --- Editing another constant keeps the typed ones.
let before = await sum();
await setField("gap", "16");
ok(
	"editing gap moves the dots",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
let d = await saved();
ok("gap is saved", d.consts.gap === "16", JSON.stringify(d.consts.gap));
ok(
	"the typed constants are kept",
	JSON.stringify(d.consts.types) === JSON.stringify(types) &&
		JSON.stringify(d.consts.accent) === JSON.stringify(accent),
	JSON.stringify(d.consts),
);

// --- A typed colour edited as a colour.
await deselect();
before = await sum();
await setField("accent", "#00798C");
d = await saved();
ok(
	"the typed colour's value is set",
	JSON.stringify(d.consts.accent) ===
		JSON.stringify({ type: "color", value: "#00798C" }) &&
		(await sum()) !== before,
	JSON.stringify(d.consts.accent),
);

// --- The list edited as JSON.
await deselect();
const listRow = constants.locator('.const[data-goto="const:types"]');
await listRow.locator('button:has-text("Edit as JSON")').click();
const area = listRow.locator("textarea");
ok(
	"Edit as JSON opens the list",
	(await area.inputValue()).includes('"item": "color"'),
);
await area.fill('{ "type": "list", ');
await listRow.locator('button:has-text("Apply")').click();
await settle();
ok(
	"bad JSON is refused",
	(await listRow.locator(".err").count()) === 1 && (await area.count()) === 1,
);
const four = { ...types, value: [...types.value, "#000000"] };
await area.fill(JSON.stringify(four, null, 2));
before = await sum();
await listRow.locator('button:has-text("Apply")').click();
await rendered().catch(() => {});
await settle();
ok(
	"the edited list draws a fourth dot",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
ok(
	"the summary follows",
	(await constants.innerText()).includes("list of 4 colors"),
);
await p.keyboard.press("ControlOrMeta+z");
await rendered().catch(() => {});
await settle();
d = await saved();
ok(
	"one undo takes the edit back",
	d.consts.types.value.length === 3,
	JSON.stringify(d.consts.types),
);

// --- A list constant added from the panel.
await deselect();
await constants.locator('input[placeholder="name"]').fill("sizes");
await pick("Kind of new constant", "list of numbers");
await constants.locator('button:has-text("Add")').click();
await rendered().catch(() => {});
await settle();
d = await saved();
ok(
	"+ list constant adds an empty list",
	JSON.stringify(d.consts.sizes) ===
		JSON.stringify({ type: "list", item: "number", value: [] }) &&
		!/error/i.test(await status()),
	`${JSON.stringify(d.consts.sizes)} ${await status()}`,
);

// --- Completion: an item of a list of colours is a colour, with no fields.
await select("tile");
const afterIndex = await completionFor("fill", ".");
ok(
	"nothing, and no .value, after types[k].",
	afterIndex.length === 0,
	afterIndex.join(" "),
);
await settle();
await select("tile");
const top = await completionFor("fill", " + 0 * len(ty");
ok("the list is suggested", top.includes("types"), top.join(" "));
await settle();
await select("dots");
d = await saved();
ok(
	"the fill was left as it was",
	layerOf(d, "tile").fill === "types[k]",
	layerOf(d, "tile").fill,
);

// --- fill_rule on a path.
await select("ring");
before = await sum();
await pick("fill_rule", "even-odd");
d = await saved();
ok(
	"fill_rule evenodd is saved",
	layerOf(d, "ring").fill_rule === "evenodd",
	JSON.stringify(layerOf(d, "ring")),
);
ok(
	"even-odd cuts the hole",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
await select("ring");
before = await sum();
await p.click(`${insp} button[aria-label="fill_rule: use an expression"]`);
await settle();
await setField("fill_rule", "k > 5 ? 'evenodd' : 'nonzero'");
d = await saved();
ok(
	"fill_rule takes an expression",
	layerOf(d, "ring").fill_rule === "k > 5 ? 'evenodd' : 'nonzero'" &&
		(await sum()) !== before &&
		!/error/i.test(await status()),
	`${JSON.stringify(layerOf(d, "ring").fill_rule)} ${await status()}`,
);

// --- An arrow on a path.
await select("line");
before = await sum();
await pick("stroke.arrow", "end");
d = await saved();
ok(
	"the arrow is saved",
	layerOf(d, "line").stroke?.arrow === "end",
	JSON.stringify(layerOf(d, "line").stroke),
);
ok(
	"the arrow is drawn",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);

await p.screenshot({ path: `${shots}/ui-typed-consts.png` });
ok("no page errors", logs.length === 0, logs.join("\n"));
await b.close();
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
