// End-to-end checks for the tabletop features of the editor: a path layer
// from the Add bar (drawn, in a box or on the canvas), tracking on a text
// layer, a repeat grid (columns, rows and cells, with col, row and cell in
// the completion), an image tint, gradients in the inspector's gradient
// editor (text, stroke, conic), and a sheet export whose last cell holds the
// back or stays empty.
//
//   npm run build && npx vite preview --port 4173 &
//   node tests/ui-tabletop.mjs [http://localhost:4173/]
import { mkdir, readFile } from "node:fs/promises";
import { zipSync } from "fflate";
import { chromium } from "playwright";
import "./downloads.mjs";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = "test-results";
await mkdir(shots, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({
	viewport: { width: 1500, height: 950 },
	acceptDownloads: true,
});
await ctx.route("**/api/capabilities", (r) =>
	r.fulfill({ status: 404, body: "" }),
);
const p = await ctx.newPage();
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
/** Types `text` into an expression field and commits it with Enter. */
async function setField(label, text) {
	await field(label).click();
	await p.keyboard.press("ControlOrMeta+a");
	await p.keyboard.type(text, { delay: 5 });
	// Enter is a new line in a template field (d); Ctrl+Enter commits any field.
	await p.keyboard.press("ControlOrMeta+Enter");
	await rendered().catch(async () => console.log(`(no render after ${label}: ${await status()})`));
	await settle();
}
/** Picks the option `text` in the inspector dropdown `label`. */
async function pickIn(scope, label, text) {
	await p.click(`${scope} button[aria-label="${label}"]`);
	await p.locator(`[role=listbox] [role=option]:has-text("${text}")`).first().click();
	if (scope === insp) await rendered();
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
async function openProject(name) {
	await p.click(".project-btn");
	await p.locator(`.menu [role=menuitem]:has-text("${name}")`).first().click();
	await rendered();
	await settle();
}

await p.goto(base);
await rendered();
await openProject("forge");

// --- A path layer from the Add bar.
ok(
	"the Add bar offers a path layer",
	(await p.locator('button[aria-label="Add a path layer"]').count()) === 1,
);
let before = await sum();
await p.click('button[aria-label="Add a path layer"]');
await rendered();
await settle();
ok("the new path is in the layer list", (await row("path1").count()) === 1);
ok("the new path is drawn", (await sum()) !== before);
ok("the new path has no error", !/error/i.test(await status()), await status());
ok(
	"the inspector shows a path layer",
	(await p.locator(`${insp} h3:text-is("path layer")`).count()) === 1,
);
ok(
	"its d is a field",
	/^M12 21/.test(await field("d").innerText()),
	await field("d").innerText(),
);
ok(
	"it sits in a box with fit and view_box",
	(await field("box.w").count()) === 1 &&
		(await p.locator(`${insp} button[aria-label="fit"]`).count()) === 1 &&
		(await p.locator(`${insp} input[aria-label="view_box w"]`).inputValue()) === "24",
);
ok(
	"a path in a box has box handles",
	(await p.locator(".stage [data-handle]").count()) > 0 ||
		(await p.locator(".stage .handle").count()) > 0,
);
await p.locator(`${insp} section:has(h3:text-is("Position and size"))`).screenshot({
	path: `${shots}/tabletop-path-inspector.png`,
});
before = await sum();
await setField("d", "M0 0 H{canvas.w / 2} V100 H0 Z");
ok("a d with a placeholder draws", (await sum()) !== before && !/error/i.test(await status()), `${await field("d").innerText()} ${await status()}`);
await pickIn(insp, "fit", "fill");
ok("fit fill keeps it valid", !/error/i.test(await status()), await status());
await pickIn(insp, "Path placed", "on the canvas");
ok(
	"on the canvas: no box, fit or view_box fields",
	(await field("box.w").count()) === 0 &&
		(await p.locator(`${insp} button[aria-label="fit"]`).count()) === 0 &&
		(await p.locator(`${insp} input[aria-label="view_box w"]`).count()) === 0,
);
ok("a path on the canvas has no error", !/error/i.test(await status()), await status());
await pickIn(insp, "Path placed", "in a box");
ok("back in a box", (await field("box.w").count()) === 1 && !/error/i.test(await status()), await status());
ok(
	"the path is offered as a clip shape",
	await (async () => {
		await p.click('button[aria-label="Add a rect layer"]');
		await rendered();
		await settle();
		await p.click(`${insp} button[aria-label="clip_to"]`);
		const opts = await p.locator("[role=listbox] [role=option]").allInnerTexts();
		// Closes the list (Escape would also leave the layer).
		await p.click(`${insp} button[aria-label="clip_to"]`);
		return opts.some((t) => t.includes("path1"));
	})(),
);

// --- A repeat grid on the rect: columns x rows, then cells.
await pickIn(insp, "Repeat mode", "grid");
ok(
	"grid mode shows columns and rows",
	(await field("columns").count()) === 1 && (await field("rows").count()) === 1,
);
ok("the grid has no error", !/error/i.test(await status()), await status());
const outlines = await p.locator(".stage rect.sel").count();
ok("3 x 2 cells are 6 outlines", outlines === 6, String(outlines));
await p.click(`${insp} input[aria-label="Cell size"]`);
await rendered();
await settle();
ok(
	"cells show their size and gaps",
	(await field("cell.w").count()) === 1 &&
		(await field("cell.gap").count()) === 1 &&
		(await field("cell.row_gap").count()) === 1,
);
await setField("box.x", "40 + cell.x");
await setField("box.y", "40 + cell.y");
ok("a box from cell.x and cell.y has no error", !/error/i.test(await status()), await status());
let labels = await completionFor("box.w", " + c");
ok(
	"completion offers col and cell",
	labels.includes("col") && labels.includes("cell"),
	labels.join(","),
);
labels = await completionFor("box.h", " + r");
ok("completion offers row", labels.includes("row"), labels.join(","));
labels = await completionFor("box.w", " + cell.");
ok(
	"completion offers the fields of cell",
	["x", "y", "w", "h"].every((f) => labels.includes(f)),
	labels.join(","),
);
await p.locator(`${insp} section[data-goto="repeat"]`).screenshot({
	path: `${shots}/tabletop-repeat-grid.png`,
});
// count with a grid: the grid stays when the mode changes.
await pickIn(insp, "Repeat mode", "count");
ok(
	"count keeps the grid fields",
	(await field("columns").count()) === 1 &&
		(await field("cell.w").count()) === 1 &&
		(await p.locator(`${insp} input[aria-label="Fill a grid"]`).isChecked()),
);
// Without the grid there is no cell: the box goes back to numbers first.
await setField("box.x", "40");
await setField("box.y", "40");
await p.click(`${insp} input[aria-label="Fill a grid"]`);
await rendered();
await settle();
ok("the grid can be turned off", (await field("columns").count()) === 0 && !/error/i.test(await status()), await status());

// --- Tracking on a text layer.
await p.click('button[aria-label="Add a text layer"]');
await rendered().catch(async () => console.log(`(no render after adding text: ${await status()})`));
await settle();
ok("a text layer has a tracking field", (await field("tracking").count()) === 1);
before = await sum();
await setField("tracking", "0.4");
ok("tracking spreads the letters", (await sum()) !== before, await status());
ok("tracking has no error", !/error/i.test(await status()), await status());
await setField("tracking", "-0.05");
ok("a negative tracking is fine", !/error/i.test(await status()), await status());
// Read from another layer (a layer does not offer itself).
await row("rect1").click();
await settle();
labels = await completionFor("box.w", " + @text1.tr");
ok("@text.tracking is offered", labels.includes("tracking"), labels.join(","));

// --- An image tint.
await row("coin").click();
await settle();
ok("an image has a tint field", (await field("tint").count()) === 1);
ok("tint_strength shows only with a tint", (await field("tint_strength").count()) === 0);
before = await sum();
await setField("tint", "#D1495B");
ok("the tint recolours the image", (await sum()) !== before);
ok("the tint has no error", !/error/i.test(await status()), await status());
ok("tint_strength shows with a tint", (await field("tint_strength").count()) === 1);
before = await sum();
await setField("tint_strength", "0.5");
ok("tint_strength blends", (await sum()) !== before && !/error/i.test(await status()), await status());

// --- Gradients: shown in the gradient editor and kept by other edits.
/** A gradient as the editor shows it, in one line: "conic at 45°, 4 stops". */
async function gradText(at) {
	const box = p.locator(`${insp} [data-goto="${at}"]`);
	if (!(await box.count())) return "";
	const type = (await box.locator(`button[aria-label="${at} type"]`).innerText().catch(() => "")).trim();
	const angle = box.locator('.field:not(.unset) .cm-content[aria-label="angle"]');
	const deg = (await angle.count()) ? ` at ${(await angle.innerText()).trim()}°` : "";
	const n = await box.locator("[role=listitem]").count();
	return `${type}${deg}, ${n} stop${n === 1 ? "" : "s"}`;
}
await row("header").click();
await settle();
ok("a fill gradient is shown in the editor", /^linear/.test(await gradText("gradient")), await gradText("gradient"));

const design = {
	format: 1,
	name: "Grads",
	canvas: { width: 400, height: 300 },
	layers: [
		{
			id: "title",
			type: "text",
			text: "Grads",
			at: { x: 20, y: 40 },
			size: 60,
			tracking: 0.1,
			gradient: { type: "conic", angle: 45, stops: ["#FF0000", "#0000FF"] },
			stroke: { width: 2, gradient: { stops: ["#000000", "#FFFFFF"] } },
		},
		{
			id: "ring",
			type: "path",
			d: "M200 150 m-60 0 a60 60 0 1 0 120 0 a60 60 0 1 0 -120 0 Z",
			stroke: {
				width: 6,
				gradient: {
					type: "conic",
					stops: [
						{ color: "#E4572E", at: 0 },
						{ color: "#E4572E", at: 0.5 },
						{ color: "#29335C", at: 0.5 },
						{ color: "#29335C", at: 1 },
					],
				},
			},
			fill: "#00000000",
		},
	],
};
const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
const zip = Buffer.from(
	zipSync({
		"grads/yoshida.json": enc({
			format: 1,
			sets: [{ name: "g", design: "designs/g.design.json", cards: "cards/g.cards.json" }],
		}),
		"grads/designs/g.design.json": enc(design),
		"grads/cards/g.cards.json": enc({ format: 1, design: "designs/g.design.json", cards: [{ id: "one" }] }),
	}),
);
await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
await (await chooser).setFiles({ name: "grads.yoshida", mimeType: "application/zip", buffer: zip });
await rendered();
await settle();
ok("text and stroke gradients render without error", !/error/i.test(await status()), await status());
await row("title").click();
await settle();
ok("a text gradient is shown", (await gradText("gradient")) === "conic at 45°, 2 stops", await gradText("gradient"));
ok("a stroke gradient is shown", (await gradText("stroke.gradient")) === "linear, 2 stops", await gradText("stroke.gradient"));
ok("the text's tracking is shown", (await field("tracking").innerText()) === "0.1");
await setField("size", "50");
await row("ring").click();
await settle();
await row("title").click();
await settle();
ok(
	"another edit keeps the gradients",
	(await gradText("gradient")) === "conic at 45°, 2 stops" &&
		(await gradText("stroke.gradient")) === "linear, 2 stops",
);
await row("ring").click();
await settle();
ok("a path without a box shows the canvas note", /canvas pixels/.test(await p.locator(insp).innerText()));
ok("a conic stroke gradient on a path is shown", (await gradText("stroke.gradient")) === "conic, 4 stops", await gradText("stroke.gradient"));

// --- Sheet export with a kept last cell.
await openProject("poker");
const dialog = '[role=dialog][aria-labelledby="export-title"]';
await p.click('.exports button:has-text("Export…")');
await p.waitForSelector(dialog);
await p.check(`${dialog} input[name=export-scope][value=card]`);
for (const f of ["PNG", "JPEG", "WebP", "SVG", "PDF", "Sheet"]) {
	const box = p.locator(`${dialog} label.opt:has-text("${f}") input`);
	if (await box.isDisabled()) continue;
	await box.setChecked(f === "Sheet");
}
await p.locator(`${dialog} input[aria-label^="Sheet columns"]`).fill("3");
await p.locator(`${dialog} input[aria-label="Sheet rows"]`).fill("2");
await p.locator(`${dialog} input[aria-label="Sheet rows"]`).press("Tab");
await pickIn(dialog, "Last cell", "The back");
await pickIn(dialog, "Sheet back", "back");
const sheetSum = () => p.locator(`${dialog} .sheet-sum`).innerText();
ok(
	"the back is picked: another design",
	/^5 cards a sheet, the back \(back\) in the last cell/.test(await sheetSum()),
	await sheetSum(),
);
ok("one card is one sheet file", /1 file: poker-numbers\.png/.test(await p.locator(dialog).innerText()));
await p.screenshot({ path: `${shots}/tabletop-export-sheet.png` });
const [dl] = await Promise.all([
	p.waitForEvent("download", { timeout: 120000 }),
	(async () => {
		await p.waitForSelector(`${dialog} button.primary:not([aria-disabled="true"])`);
		await p.locator(`${dialog} input[name=export-scope]:checked`).focus();
		await p.keyboard.press("Enter");
	})(),
]);
const data = await readFile(await dl.path());
ok("the sheet file", dl.suggestedFilename() === "poker-numbers.png", dl.suggestedFilename());
ok("3 x 2 cells of 750 x 1050", data.readUInt32BE(16) === 2250 && data.readUInt32BE(20) === 2100);
// The alpha in the middle of cells 0 (the card), 1 (empty) and 5 (the back).
const alpha = await p.evaluate(async (b64) => {
	const img = new Image();
	img.src = `data:image/png;base64,${b64}`;
	await img.decode();
	const c = document.createElement("canvas");
	c.width = img.width;
	c.height = img.height;
	const g = c.getContext("2d");
	g.drawImage(img, 0, 0);
	const at = (cell) =>
		g.getImageData((cell % 3) * 750 + 375, Math.floor(cell / 3) * 1050 + 525, 1, 1).data[3];
	return [at(0), at(1), at(5)];
}, data.toString("base64"));
ok("the card in cell 0, cell 1 empty, the back in the last cell", alpha[0] === 255 && alpha[1] === 0 && alpha[2] === 255, JSON.stringify(alpha));

// The whole design: 40 cards, 9 a sheet with the last cell kept empty.
await p.click('.exports button:has-text("Export…")');
await p.waitForSelector(dialog);
ok("the last cell is remembered", /The back/.test(await p.locator(`${dialog} button[aria-label="Last cell"]`).innerText()));
await p.check(`${dialog} input[name=export-scope][value=design]`);
await p.locator(`${dialog} input[aria-label^="Sheet columns"]`).fill("5");
await p.locator(`${dialog} input[aria-label="Sheet rows"]`).fill("2");
await p.locator(`${dialog} input[aria-label="Sheet rows"]`).press("Tab");
await pickIn(dialog, "Last cell", "Empty");
ok("9 cards a sheet with an empty last cell", /^9 cards a sheet, the last cell left empty/.test(await sheetSum()), await sheetSum());
ok("40 cards take 5 sheets", /5 Sheet files in poker-numbers\.zip/.test(await p.locator(dialog).innerText()));
await pickIn(dialog, "Last cell", "One card");
ok("one card of the design in the last cell", /card n?\S+ in the last cell of each/.test(await sheetSum()), await sheetSum());
await p.locator(`${dialog} input[aria-label^="Sheet columns"]`).fill("1");
await p.locator(`${dialog} input[aria-label="Sheet rows"]`).fill("1");
await p.locator(`${dialog} input[aria-label="Sheet rows"]`).press("Tab");
await p.waitForTimeout(300);
ok(
	"a 1 x 1 sheet with a kept cell turns Export off and says why",
	(await p.getAttribute(`${dialog} button.primary`, "aria-disabled")) === "true" &&
		/Sheet: a 1 x 1 sheet/.test(await p.locator(dialog).innerText()),
);
await p.keyboard.press("Escape");

ok("no page errors", !logs.length, logs.join("\n"));
await b.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exitCode = failed ? 1 : 0;
