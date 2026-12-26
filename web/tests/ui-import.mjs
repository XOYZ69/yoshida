// Card import in the Data stage: a German CSV (byte order mark, semicolons,
// decimal commas, a line break in a quoted cell, an unknown enum option, a
// duplicate id and a column no param has) chosen, dropped and pasted; the
// guessed mapping and the preview with per-cell problems and counts;
// cancelling writes nothing; update by id keeps unmapped params and unknown
// keys and deletes what the import leaves out only when asked; the import
// is one undo step; a CSV card file keeps its byte order mark, CRLF and
// extra columns; 5,000 rows do not block the page. Screenshots at 1280x720,
// light and dark, go to SHOTS (default ../design-mockups/shell).
//
//   node tests/ui-import.mjs [http://localhost:4173/]
import { mkdirSync } from "node:fs";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = process.env.SHOTS ?? "../design-mockups/shell";
mkdirSync(shots, { recursive: true });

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
p.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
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
const blur = () => p.evaluate(() => document.activeElement?.blur());
const shot = (name) => p.screenshot({ path: `${shots}/${name}.png` });
const grid = p.locator("[data-testid=data-grid]");
const panel = p.locator("[data-testid=import]");
const summary = () =>
	p.locator("[data-testid=import-summary]").innerText({ timeout: 5000 });
const status = () => p.locator("[data-testid=data-status]").innerText();
const rowCount = () =>
	p.evaluate(
		() =>
			document
				.querySelector("[data-testid=data-grid]")
				.getAttribute("aria-rowcount") - 1,
	);

/** A file as saved in this browser (bytes decoded with any byte order mark kept). */
const stored = (path) =>
	p.evaluate(async (path) => {
		const db = await new Promise((res, rej) => {
			const r = indexedDB.open("yoshida");
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const tx = db.transaction(["meta", "files"], "readonly");
		const get = (req) =>
			new Promise((r) => (req.onsuccess = () => r(req.result)));
		const metas = await get(tx.objectStore("meta").getAll());
		if (!metas.length) return null;
		metas.sort((a, b) => b.updated - a.updated);
		const files = await get(tx.objectStore("files").get(metas[0].id));
		const d = files?.get(path);
		db.close();
		return d ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(d) : null;
	}, path);
async function waitStored(path, test, timeout = 8000) {
	const t0 = Date.now();
	let t = null;
	while (Date.now() - t0 < timeout) {
		t = await stored(path);
		if (t !== null && test(t)) return t;
		await p.waitForTimeout(250);
	}
	return t;
}

const enc = (o) =>
	new TextEncoder().encode(
		typeof o === "string" ? o : JSON.stringify(o, null, 2),
	);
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

/** Picks `text` in the import's dropdown `name`. */
async function pick(name, text) {
	await panel.locator(`button[aria-label="${name}"]`).click();
	await p
		.locator(`[role=listbox] [role=option]:has-text("${text}")`)
		.first()
		.click();
	await p.waitForTimeout(100);
}
const picked = (name) =>
	panel.locator(`button[aria-label="${name}"] .text`).innerText();
const chooseFile = async (name, text, mimeType = "text/csv") => {
	await panel.locator("[data-testid=import-file]").setInputFiles({
		name,
		mimeType,
		buffer: Buffer.from(text, "utf8"),
	});
	await summary();
};
/** Drops a file on an element, as the operating system would. */
const dropFile = (selector, name, text) =>
	p.evaluate(
		([selector, name, text]) => {
			const dt = new DataTransfer();
			dt.items.add(new File([text], name, { type: "text/csv" }));
			const el = document.querySelector(selector);
			for (const type of ["dragenter", "dragover", "drop"])
				el.dispatchEvent(
					new DragEvent(type, {
						dataTransfer: dt,
						bubbles: true,
						cancelable: true,
					}),
				);
		},
		[selector, name, text],
	);

// ------------------------------------------------------------ the project

const design = {
	format: 1,
	name: "Imported",
	canvas: { width: 300, height: 420, background: "#FFFFFF" },
	params: {
		name: { type: "text", default: "Card", label: "Card name" },
		cost: { type: "integer", default: 0, min: 0, max: 9 },
		power: { type: "number", default: 0 },
		rare: { type: "bool", default: false },
		kind: { type: "enum", options: ["Fire", "Water"], default: "Fire" },
		tags: {
			type: "list",
			item: { tag: { type: "text" }, n: { type: "number", default: 1 } },
			default: [],
		},
		flavour: { type: "text", default: "" },
	},
	layers: [
		{
			id: "t",
			type: "text",
			at: { x: 20, y: 40 },
			text: "{name} {cost} {power}",
			size: 22,
			color: "#000000",
		},
	],
};
const cardsJson = {
	format: 1,
	design: "designs/i.design.json",
	note: "kept by the import",
	cards: [
		{ id: "c1", name: "Old", cost: 2, flavour: "unmapped", legacy: "kept" },
		{ id: "c2", name: "Two", cost: 3, power: 1234.5, kind: "Water" },
		{ id: "c3", name: "Three" },
	],
};
const csvCards =
	"\uFEFFid,name,cost,extra\r\nr1,One,1,keep me\r\nr2,Two,,x\r\n";
const G = "cards/i.cards.json";
const C = "cards/c.cards.csv";
const files = {
	"yoshida.json": {
		format: 1,
		sets: [
			{ name: "main", design: "designs/i.design.json", cards: G },
			{ name: "csv", design: "designs/i.design.json", cards: C },
		],
	},
	"designs/i.design.json": design,
	[G]: cardsJson,
	[C]: csvCards,
};

const german =
	"\uFEFFid;Card name;Cost;Power;Rare;Kind;Notes\r\n" +
	"c1;Ölfass;2;1,5;ja;fire;first\r\n" +
	'c2;Two;3;1.234,5;nein;Water;"two\nlines"\r\n' +
	"c9;Neu;x;2,25;;Air;new\r\n" +
	"c9;Again;1;;;;dup\r\n";

await p.goto(base);
await rendered();
await openZip("importing", files);
await blur();
await p.keyboard.press("3");
await grid.waitFor();
const original = await waitStored(G, (t) => t !== null);

// ------------------------------------------------------------ choosing a file

await p.click("[data-testid=import-cards]");
await panel.waitFor();
ok(
	"Import opens with the paste box focused",
	await p.evaluate(
		() => document.activeElement?.dataset.testid === "import-paste",
	),
);
await shot("import-pick");
await chooseFile("karten.csv", german);
ok(
	"the delimiter is found",
	(await picked("Format")) === "CSV ;",
	await picked("Format"),
);
ok(
	"the decimal comma is found",
	(await picked("Decimal separator")) === "1,5",
	await picked("Decimal separator"),
);
const mapped = [];
for (const h of ["id", "Card name", "Cost", "Power", "Rare", "Kind", "Notes"])
	mapped.push(await picked(`Import ${h} as`));
ok(
	"columns are mapped by name, label and case; the unknown one is ignored",
	mapped.join(",") === "id,name,cost,power,rare,kind,Ignore",
	mapped.join(","),
);
ok(
	"update by id is chosen when there is an id column",
	await panel.locator('input[value="update"]').isChecked(),
);
let sum = await summary();
ok(
	"counts before anything is written",
	/1 new card · 1 changed · 1 unchanged · 1 row left out · 2 cells with problems left out/.test(
		sum,
	),
	sum,
);
ok(
	"params the import leaves alone are named",
	/tags, flavour/.test(
		await panel.locator("[data-testid=import-unmapped]").innerText(),
	),
);
ok(
	"unknown columns are told",
	/Not params, ignored: Notes/.test(await panel.innerText()),
);
const bad = await panel
	.locator("[data-testid=import-preview] .c.bad")
	.evaluateAll((els) => els.map((e) => `${e.textContent}|${e.title}`));
ok(
	"problem cells are marked with the reason",
	bad.some((t) => /^x\|'x' is not a number/.test(t)) &&
		bad.some((t) => /^Air\|'Air' is not an option \(Fire, Water\)/.test(t)),
	bad.join(" ; "),
);
ok(
	"a duplicate id leaves its row out",
	/also in row 4/.test(
		(await panel.locator('[data-line="5"] .st').getAttribute("title")) ?? "",
	),
);
const chg = await panel
	.locator('[data-line="2"] .c.chg')
	.evaluateAll((els) => els.map((e) => `${e.textContent}|${e.title}`));
ok(
	"changed cells show what they were",
	chg.includes("Ölfass|was: Old") && chg.includes("1.5|was: (default)"),
	chg.join(" ; "),
);
await pick("Decimal separator", "1.5");
sum = await summary();
ok(
	"with a decimal point, 1,5 is a problem, never 15",
	/5 cells with problems/.test(sum) &&
		(
			await panel
				.locator('[data-line="2"] .c.bad')
				.first()
				.getAttribute("title")
		)?.includes("decimal comma"),
	sum,
);
await pick("Decimal separator", "1,5");
await panel.locator("[data-testid=import-show-problems]").click();
ok(
	"the preview can show only rows with problems",
	(await panel.locator("[data-testid=import-preview] [role=row]").count()) ===
		3,
);
await panel.locator("[data-testid=import-show-all]").click();
const foot = await panel.locator("[data-testid=import-apply]").boundingBox();
ok("Import is on screen at 1280x720", foot && foot.y + foot.height <= 720);
await shot("import-preview");
await p.evaluate(() =>
	document.documentElement.setAttribute("data-theme", "dark"),
);
await p.waitForTimeout(200);
await shot("import-preview-dark");
await p.evaluate(() => document.documentElement.removeAttribute("data-theme"));

await panel.locator("[data-testid=import-cancel]").click();
await p.waitForTimeout(600);
ok(
	"Cancel closes and writes nothing",
	!(await panel.count()) && (await stored(G)) === original,
);

// ------------------------------------------------------------ dropping, then importing

await dropFile("[data-testid=data-grid]", "karten.csv", german);
await panel.waitFor();
await summary();
ok("a file dropped on the grid opens the import", true);
await pick("Import Notes as", "Keep as 'Notes'");
await pick("Cards not in the import", "Delete");
sum = await summary();
ok(
	"deleting cards that are not in the import is told",
	/1 card deleted \(c3\)/.test(sum) && /2 changed/.test(sum),
	sum,
);
await panel.locator("[data-testid=import-apply]").click();
await panel.waitFor({ state: "detached" });
const after = JSON.parse(await waitStored(G, (t) => t !== original));
ok(
	"the import is written",
	after.cards.map((c) => c.id).join(",") === "c1,c2,c9",
	after.cards.map((c) => c.id).join(","),
);
ok(
	"an update keeps unmapped params, unknown keys and top-level keys",
	JSON.stringify(after.cards[0]) ===
		JSON.stringify({
			id: "c1",
			name: "Ölfass",
			cost: 2,
			flavour: "unmapped",
			legacy: "kept",
			power: 1.5,
			rare: true,
			Notes: "first",
		}) && after.note === "kept by the import",
	JSON.stringify(after.cards[0]),
);
ok(
	"a line break in a quoted cell and 1.234,5 are read right",
	after.cards[1].Notes === "two\nlines" && after.cards[1].power === 1234.5,
	JSON.stringify(after.cards[1]),
);
ok(
	"problem cells are left out of a new card",
	JSON.stringify(after.cards[2]) ===
		JSON.stringify({ id: "c9", name: "Neu", power: 2.25, Notes: "new" }),
	JSON.stringify(after.cards[2]),
);
ok("the grid shows the result", (await rowCount()) === 3);
ok(
	"the status says what happened",
	/Imported: 1 new, 2 changed, 1 deleted/.test(await status()),
	await status(),
);
await grid.focus();
await p.keyboard.press("Control+z");
ok(
	"one undo takes the whole import back",
	(await waitStored(G, (t) => t === original)) === original,
);
ok("the grid has the cards back", (await rowCount()) === 3);

// ------------------------------------------------------------ pasting from a spreadsheet

await p.click("[data-testid=import-cards]");
await panel.waitFor();
const tsv =
	'Card name\tCost\ttags\n"Pasted\none"\t4\t[{"tag":"a","n":2}]\nPasted two\t5\t[{"tag":"b"}]\n';
await p.evaluate((text) => {
	const dt = new DataTransfer();
	dt.setData("text/plain", text);
	document.querySelector("[data-testid=import-paste]").dispatchEvent(
		new ClipboardEvent("paste", {
			clipboardData: dt,
			bubbles: true,
			cancelable: true,
		}),
	);
}, tsv);
sum = await summary();
ok(
	"pasted cells: tabs, a list as JSON, no id: added as new",
	(await picked("Format")) === "TSV" &&
		(await panel.locator('input[value="append"]').isChecked()) &&
		/2 new cards · 0 changed/.test(sum),
	sum,
);
await p.keyboard.press("Control+Enter");
await panel.waitFor({ state: "detached" });
const pasted = JSON.parse(
	await waitStored(G, (t) => JSON.parse(t).cards.length === 5),
);
ok(
	"pasted cards are added after the last one, with lists",
	JSON.stringify(pasted.cards.slice(3)) ===
		JSON.stringify([
			{ id: "004", name: "Pasted\none", cost: 4, tags: [{ tag: "a", n: 2 }] },
			{ id: "005", name: "Pasted two", cost: 5, tags: [{ tag: "b" }] },
		]),
	JSON.stringify(pasted.cards.slice(3)),
);

// ------------------------------------------------------------ into a CSV card file

await p.locator("[data-testid=data-sets] button:has-text('csv')").click();
await grid.waitFor();
await p.waitForTimeout(300);
await p.click("[data-testid=import-cards]");
await chooseFile(
	"more.json",
	JSON.stringify({
		cards: [
			{ id: "r2", cost: 7 },
			{ id: "r3", name: "Three", power: 0.5 },
		],
	}),
	"application/json",
);
ok("JSON is read", (await picked("Format")) === "JSON");
await panel.locator("[data-testid=import-apply]").click();
await panel.waitFor({ state: "detached" });
const csvAfter = await waitStored(C, (t) => t !== csvCards);
ok(
	"a CSV card file keeps its byte order mark, CRLF and extra columns",
	csvAfter ===
		"\uFEFFid,name,cost,extra,power\r\nr1,One,1,keep me,\r\nr2,Two,7,x,\r\nr3,Three,,,0.5\r\n",
	JSON.stringify(csvAfter),
);

// ------------------------------------------------------------ 5,000 rows

const n = 5000;
let big = "id;Card name;Cost;Power;Rare;Kind;tags\r\n";
for (let i = 0; i < n; i++)
	big += `k${i};"Card ${i}";${i % 10};${i},5;${i % 2 ? "ja" : "nein"};${i % 3 ? "Fire" : "Water"};"[{""tag"":""t${i}""}]"\r\n`;
await p.locator("[data-testid=data-sets] button:has-text('main')").click();
await grid.waitFor();
await p.waitForTimeout(300);
await p.evaluate(() => {
	window.__long = [];
	new PerformanceObserver((l) => {
		for (const e of l.getEntries()) window.__long.push(e.duration);
	}).observe({ type: "longtask", buffered: false });
});
await p.click("[data-testid=import-cards]");
let t0 = Date.now();
await chooseFile("big.csv", big);
const readMs = Date.now() - t0;
sum = await summary();
ok(
	"5,000 rows: read and planned",
	/5,000 new cards/.test(sum),
	`${sum} in ${readMs} ms`,
);
ok(
	"5,000 rows: the preview draws only what is on screen",
	(await panel.locator("[data-testid=import-preview] [role=row]").count()) < 80,
);
t0 = Date.now();
await pick("Import Kind as", "Ignore");
const remapMs = Date.now() - t0;
await panel
	.locator("[data-testid=import-preview]")
	.evaluate((el) => (el.scrollTop = 60000));
await p.waitForTimeout(100);
ok(
	"5,000 rows: scrolling the preview",
	(await panel
		.locator('[data-testid=import-preview] [data-line="2730"]')
		.count()) === 1,
);
const longest = await p.evaluate(() => Math.max(0, ...window.__long));
ok(
	"5,000 rows: no task blocks the page for long",
	longest < 400,
	`longest task ${Math.round(longest)} ms, read ${readMs} ms, remap ${remapMs} ms`,
);
await shot("import-5000");
await p.evaluate(() => {
	window.__long = [];
});
t0 = Date.now();
await panel.locator("[data-testid=import-apply]").click();
await panel.waitFor({ state: "detached" });
await p.waitForFunction(
	(want) =>
		Number(
			document
				.querySelector("[data-testid=data-grid]")
				?.getAttribute("aria-rowcount"),
		) -
			1 ===
		want,
	n + 5,
	{ timeout: 20000 },
);
const applyMs = Date.now() - t0;
await p.waitForTimeout(1500);
ok(
	"5,000 rows: imported",
	true,
	`${applyMs} ms; longest task after it ${Math.round(await p.evaluate(() => Math.max(0, ...window.__long)))} ms (the editor's own check of the set included)`,
);

// ------------------------------------------------------------ another set ends the import

await p.click("[data-testid=import-cards]");
await panel.waitFor();
await p.locator("[data-testid=data-sets] button:has-text('csv')").click();
await p.waitForTimeout(300);
ok("picking another set ends the import", (await panel.count()) === 0);

ok("no page errors", errors.length === 0, errors.join(" | "));
await b.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
