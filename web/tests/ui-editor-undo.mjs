// The code editor's undo (Ctrl+Z inside it) only undoes what was typed in
// this file of this project: never a change from outside (the builder, the
// app's undo) and never the text the same path had in the project shown
// before, which would be written into this one.
//
//   node tests/ui-editor-undo.mjs [http://localhost:4173/]
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 } });
await ctx.addInitScript(() => {
	if (!localStorage.getItem("yoshida.telemetry"))
		localStorage.setItem(
			"yoshida.telemetry",
			JSON.stringify({ level: "off", notice: 1 }),
		);
});
await ctx.route("**/api/capabilities", (r) =>
	r.fulfill({ status: 404, body: "" }),
);
const p = await ctx.newPage();
const errors = [];
let failed = 0;
p.on("pageerror", (e) => errors.push(e.message));
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const rendered = () =>
	p.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);

/** A file as saved in this browser, in the project called `name`. */
const stored = (path, name) =>
	p.evaluate(
		async ([path, name]) => {
			const db = await new Promise((res, rej) => {
				const r = indexedDB.open("yoshida");
				r.onsuccess = () => res(r.result);
				r.onerror = () => rej(r.error);
			});
			const tx = db.transaction(["meta", "files"], "readonly");
			const get = (req) =>
				new Promise((r) => (req.onsuccess = () => r(req.result)));
			const metas = await get(tx.objectStore("meta").getAll());
			const m = metas.find((x) => x.name === name);
			const files = m ? await get(tx.objectStore("files").get(m.id)) : null;
			const d = files?.get(path);
			db.close();
			return d ? new TextDecoder().decode(d) : null;
		},
		[path, name],
	);

const enc = (o) => new TextEncoder().encode(JSON.stringify(o, null, 2));
async function openZip(name, files) {
	await p.click(".project-btn");
	const chooser = p.waitForEvent("filechooser");
	await p
		.locator('.menu [role=menuitem]:has-text("Open project file")')
		.click();
	const zip = {};
	for (const [k, v] of Object.entries(files)) zip[`${name}/${k}`] = enc(v);
	await (await chooser).setFiles({
		name: `${name}.yoshida`,
		mimeType: "application/zip",
		buffer: Buffer.from(zipSync(zip)),
	});
	await rendered();
	await p.waitForTimeout(500);
}
const project = (name) => ({
	"yoshida.json": {
		format: 1,
		name,
		sets: [
			{
				name: "s",
				design: "designs/a.design.json",
				cards: "cards/a.cards.json",
			},
		],
	},
	"designs/a.design.json": {
		format: 1,
		name: `Design ${name}`,
		canvas: { width: 200, height: 200, background: "#FFFFFF" },
		params: { label: { type: "text", default: "T" } },
		layers: [
			{ id: "lbl", type: "text", text: "{label}", at: { x: 10, y: 50 } },
		],
	},
	"cards/a.cards.json": { format: 1, cards: [{ id: "x" }] },
});
const shown = () =>
	p.evaluate(() => {
		const el = document.querySelector(".cm-content");
		const v = el?.cmView?.view ?? el?.cmTile?.view;
		return v ? v.state.doc.toString() : null;
	});
async function openInEditor(path) {
	await p.evaluate(() => document.activeElement?.blur());
	await p.keyboard.press("2");
	await p.waitForTimeout(300);
	await p.click('button[role=tab]:has-text("Advanced")');
	await p.click('[data-testid=side-panel] .tabs button:has-text("Files")');
	await p.click(`[data-testid=side-panel] li[data-path="${path}"] .row`);
	await p.waitForSelector(".cm-content");
	await p.waitForTimeout(300);
}

await p.goto(base);
await rendered();

await openZip("undoB", project("Beta"));
await openInEditor("designs/a.design.json");
ok(
	"the editor shows the first project's design",
	(await shown())?.includes("Design Beta"),
);
await openZip("undoC", project("Gamma"));
ok(
	"the same path in the next project shows its own text",
	(await shown())?.includes("Design Gamma"),
);
await p.click(".cm-content");
await p.keyboard.press("Control+z");
await p.keyboard.press("Control+z");
await p.waitForTimeout(1500);
ok(
	"Ctrl+Z in the editor does not bring back the last project's text",
	(await shown())?.includes("Design Gamma") &&
		!(await shown())?.includes("Design Beta"),
);
ok(
	"nor writes it into this project",
	JSON.parse((await stored("designs/a.design.json", "undoC")) ?? "{}").name ===
		"Design Gamma",
);

// Typed, then changed from outside (the app's undo puts the file back):
// Ctrl+Z in the editor has nothing left to undo, and writes nothing.
await p.click(".cm-content");
await p.keyboard.press("Control+End");
await p.keyboard.type("\n");
await p.waitForTimeout(1200);
await p.evaluate(() => document.activeElement?.blur());
await p.keyboard.press("Control+z");
await p.waitForTimeout(800);
const back = await shown();
await p.click(".cm-content");
await p.keyboard.press("Control+z");
await p.waitForTimeout(1200);
ok(
	"an outside change is not a step of the editor's undo",
	(await shown()) === back,
	JSON.stringify((await shown())?.slice(-20)),
);

ok("no page errors", !errors.length, errors.join("; "));
await b.close();
if (failed) process.exit(1);
