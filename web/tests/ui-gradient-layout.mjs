// End-to-end checks for the gradient editor and the layout section of the
// inspector: a linear gradient added to a rect, switched to conic with a
// hard stop, a stroke gradient, a text gradient, a grid layout with the
// columns ["auto", "1fr", 100] and a w that moves a group's children, the
// layout removed again, and the fields of a repeat grid.
//
//   npm run build && npx vite preview --port 4173 &
//   node tests/ui-gradient-layout.mjs [http://localhost:4173/]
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
const fieldText = async (label) =>
	(
		await field(label)
			.innerText()
			.catch(() => "")
	).trim();
const row = (id) => p.locator(`.tree li[data-id="${id}"] > .row`).first();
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
async function press(label) {
	await p.click(`${insp} button[aria-label="${label}"]`);
	await rendered().catch(() => {});
	await settle();
}
async function select(id) {
	await row(id).click();
	await settle();
}
/** The text of a project file, from the Advanced view. */
async function fileText(path) {
	await toAdvanced();
	await p.click('[data-testid=side-panel] .tabs button:has-text("Files")');
	await p.click(`[data-testid=side-panel] li[data-path="${path}"] .row`);
	await p.waitForSelector(".cm-content");
	await p.waitForTimeout(300);
	const t = await p.evaluate(() => {
		const el = document.querySelector(".cm-content");
		const v = el.cmView?.view ?? el.cmTile?.view;
		return v ? v.state.doc.toString() : el.innerText;
	});
	await toBuilder();
	await settle();
	return t;
}
const designPath = "designs/g.design.json";
const layer = async (id) => {
	const d = JSON.parse(await fileText(designPath));
	const find = (ls) => {
		for (const l of ls ?? []) {
			if (l.id === id) return l;
			const f = find(l.layers);
			if (f) return f;
		}
		return null;
	};
	return find(d.layers);
};
const stopCount = (at) =>
	p.locator(`${insp} [aria-label="${at} stops"] [role=listitem]`).count();
/** Left edge of the selection box of the selected layer on the stage. */
const selX = () =>
	p.evaluate(() =>
		Number(document.querySelector(".stage rect.sel")?.getAttribute("x") ?? NaN),
	);

const design = {
	format: 1,
	name: "Grads",
	canvas: { width: 400, height: 300, background: "#FFFFFF" },
	layers: [
		{
			id: "card",
			type: "rect",
			box: { x: 20, y: 20, w: 160, h: 100 },
			fill: "#3366CC",
		},
		{
			id: "title",
			type: "text",
			text: "Grads",
			at: { x: 200, y: 20 },
			size: 48,
			color: "#000000",
		},
		{
			id: "g",
			type: "group",
			layers: [
				{
					id: "a",
					type: "rect",
					box: { x: 0, y: 0, w: 40, h: 40 },
					fill: "#D1495B",
				},
				{
					id: "bb",
					type: "rect",
					box: { x: 0, y: 0, w: 60, h: 40 },
					fill: "#00798C",
				},
				{
					id: "c",
					type: "rect",
					box: { x: 0, y: 0, w: 40, h: 40 },
					fill: "#EDAE49",
				},
			],
		},
		{
			id: "tiles",
			type: "rect",
			repeat: { count: 4, columns: 2, cell: { w: 30, h: 30 } },
			box: { x: "250 + cell.x", y: "150 + cell.y", w: 25, h: 25 },
			fill: "#30638E",
		},
	],
};
const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
const zip = Buffer.from(
	zipSync({
		"grads/yoshida.json": enc({
			format: 1,
			sets: [{ name: "g", design: designPath, cards: "cards/g.cards.json" }],
		}),
		[`grads/${designPath}`]: enc(design),
		"grads/cards/g.cards.json": enc({
			format: 1,
			design: designPath,
			cards: [{ id: "one" }],
		}),
	}),
);

await p.goto(base);
await rendered();
await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
await (await chooser).setFiles({
	name: "grads.yoshida",
	mimeType: "application/zip",
	buffer: zip,
});
await rendered();
await settle();
ok("the project renders", !/error/i.test(await status()), await status());

// --- A linear gradient on a rect.
await select("card");
ok(
	"a rect offers a gradient",
	(await p.locator(`${insp} button[aria-label="Add gradient"]`).count()) === 1,
);
let before = await sum();
await press("Add gradient");
ok("adding a gradient changes the picture", (await sum()) !== before);
ok(
	"a new gradient has two stops",
	(await stopCount("gradient")) === 2,
	String(await stopCount("gradient")),
);
ok(
	"it starts from the fill",
	(await fieldText("gradient stop 1 color")) === "#3366CC",
	await fieldText("gradient stop 1 color"),
);
ok(
	"it has a preview",
	(
		await p
			.locator(`${insp} [data-goto="gradient"] .preview span`)
			.getAttribute("style")
	)?.includes("linear-gradient"),
);
before = await sum();
await setField("angle", "90");
ok(
	"the angle turns the gradient",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
before = await sum();
await setField("gradient stop 2 color", "#FFD166");
ok("a stop's color can be typed", (await sum()) !== before);

// --- Conic, then a hard stop.
before = await sum();
await pick("gradient type", "conic");
ok(
	"switching to conic changes the picture",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
ok("conic keeps the angle field", (await field("angle").count()) === 1);
await press("Add a stop to gradient");
ok("+ stop adds a stop", (await stopCount("gradient")) === 3);
await p.keyboard.press("ControlOrMeta+z");
await rendered().catch(() => {});
await settle();
ok(
	"one undo takes the stop back",
	(await stopCount("gradient")) === 2,
	String(await stopCount("gradient")),
);
await press("Hard stop at stop 1");
ok("a hard stop adds a stop", (await stopCount("gradient")) === 3);
ok(
	"at the same position",
	(await fieldText("gradient stop 1 at")) === "0" &&
		(await fieldText("gradient stop 2 at")) === "0",
	`${await fieldText("gradient stop 1 at")} ${await fieldText("gradient stop 2 at")}`,
);
await setField("gradient stop 2 at", "0.5");
before = await sum();
await setField("gradient stop 3 at", "0.5");
ok(
	"two stops at 0.5 make a hard edge",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
await p
	.locator(`${insp} [data-goto="gradient"]`)
	.screenshot({ path: `${shots}/gradient-editor.png` });
let l = await layer("card");
ok(
	"the file has the conic gradient",
	l?.gradient?.type === "conic" &&
		l.gradient.angle === 90 &&
		JSON.stringify(l.gradient.stops) ===
			JSON.stringify([
				{ color: "#3366CC", at: 0 },
				{ color: "#3366CC", at: 0.5 },
				{ color: "#FFD166", at: 0.5 },
			]),
	JSON.stringify(l?.gradient),
);
await select("card");
await pick("gradient type", "radial");
ok("radial has no angle", (await field("angle").count()) === 0);
l = await layer("card");
ok(
	"and the file drops it",
	l?.gradient?.type === "radial" && l.gradient.angle === undefined,
	JSON.stringify(l?.gradient),
);

// --- A stroke gradient.
await select("card");
await p
	.locator(
		`${insp} .field-like:has(> .lbl:text-is("stroke")) input[type=checkbox]`,
	)
	.check();
await rendered().catch(() => {});
await settle();
await setField("stroke.width", "12");
before = await sum();
await press("Add stroke.gradient");
ok(
	"a stroke gradient changes the picture",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
ok(
	"it starts from the stroke color",
	(await fieldText("stroke.gradient stop 1 color")) === "#000000",
	await fieldText("stroke.gradient stop 1 color"),
);
before = await sum();
await setField("stroke.gradient stop 2 color", "#EF476F");
ok("a stroke stop can be edited", (await sum()) !== before);
before = await sum();
await press("Remove stroke.gradient");
ok(
	"removing it draws the stroke color again",
	(await sum()) !== before &&
		(await p
			.locator(`${insp} button[aria-label="Add stroke.gradient"]`)
			.count()) === 1,
);

// --- A text gradient.
await select("title");
before = await sum();
await press("Add gradient");
ok(
	"a text gradient changes the picture",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
ok(
	"it starts from the text color",
	(await fieldText("gradient stop 1 color")) === "#000000",
);
before = await sum();
await setField("gradient stop 1 color", "#FF719A");
ok("its stops can be edited", (await sum()) !== before);

// --- A grid layout on a group.
await select("c");
const cBefore = await selX();
await select("g");
ok(
	"a group has a layout section",
	(await p.locator(`${insp} [data-goto="layout"]`).count()) === 1,
);
before = await sum();
await pick("Layout direction", "grid");
ok(
	"a grid layout moves the children",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
await pick("Grid columns", "one per column");
ok(
	"a count of 2 becomes two tracks",
	(await p
		.locator(`${insp} [aria-label="Grid columns"] [role=listitem]`)
		.count()) === 2,
);
await p.click(`${insp} button:has-text("+ column")`);
await rendered().catch(() => {});
await settle();
await pick("Column 1 kind", "auto");
await pick("Column 3 kind", "width");
await setField("w", "300");
await setField("x", "20");
await setField("y", "150");
await p
	.locator(`${insp} [data-goto="layout"]`)
	.screenshot({ path: `${shots}/grid-layout.png` });
l = await layer("g");
ok(
	"the file has the grid",
	JSON.stringify(l?.layout) ===
		JSON.stringify({
			direction: "grid",
			columns: ["auto", "1fr", 100],
			w: 300,
			x: 20,
			y: 150,
		}),
	JSON.stringify(l?.layout),
);
await select("c");
const cGrid = await selX();
await select("bb");
const bGrid = await selX();
await select("a");
const aGrid = await selX();
ok(
	"the children sit in their columns",
	aGrid < bGrid && bGrid < cGrid && cGrid !== cBefore,
	`${aGrid} ${bGrid} ${cGrid} (was ${cBefore})`,
);
// c is in the third column: after auto (40) and 1fr (300 - 40 - 100 = 160).
const scale = (bGrid - aGrid) / 40;
ok(
	"1fr takes what is left of w",
	Math.abs((cGrid - aGrid) / scale - 200) < 1.5,
	`${(cGrid - aGrid) / scale}`,
);
await select("g");
await pick("Column 2 kind", "width");
await setField("Column 2 width", "50");
await select("c");
const cFixed = await selX();
ok(
	"a fixed column moves the next one",
	Math.abs((cFixed - aGrid) / scale - 90) < 1.5,
	`${(cFixed - aGrid) / scale}`,
);
await select("g");
await pick("Layout direction", "row");
l = await layer("g");
ok(
	"a row drops the grid fields",
	JSON.stringify(l?.layout) ===
		JSON.stringify({ direction: "row", x: 20, y: 150 }),
	JSON.stringify(l?.layout),
);
await select("g");
await pick("Layout direction", "none");
l = await layer("g");
ok(
	"removing the layout leaves no layout",
	l && l.layout === undefined,
	JSON.stringify(l?.layout),
);
await select("c");
ok(
	"the children go back",
	(await selX()) === cBefore,
	`${await selX()} ${cBefore}`,
);

// --- The fields of a repeat grid.
await select("tiles");
ok("the repeat grid shows columns", (await field("columns").count()) === 1);
before = await sum();
await setField("columns", "3");
ok(
	"columns changes the grid",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
before = await sum();
await setField("cell.gap", "6");
ok("cell.gap spaces the cells", (await sum()) !== before);
before = await sum();
await setField("cell.row_gap", "1 + 1");
ok(
	"cell.row_gap takes an expression",
	(await sum()) !== before && !/error/i.test(await status()),
	await status(),
);
before = await sum();
await pick("origin", "bottom-right");
ok("origin moves the first cell", (await sum()) !== before);
await press("origin: use an expression");
await setField("origin", "true ? 'top-right' : 'top-left'");
ok(
	"origin takes an expression",
	!/error/i.test(await status()),
	await status(),
);
await setField("index", "k");
await pick("Repeat mode", "grid");
l = await layer("tiles");
ok(
	"the repeat keeps its index and grid when the mode changes",
	l?.repeat?.index === "k" &&
		l.repeat.columns === 3 &&
		l.repeat.count === undefined &&
		l.repeat.origin === "true ? 'top-right' : 'top-left'" &&
		l.repeat.cell?.row_gap === "1 + 1",
	JSON.stringify(l?.repeat),
);

ok("no page errors", logs.length === 0, logs.join("\n"));
await b.close();
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
