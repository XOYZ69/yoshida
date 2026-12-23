// The Translate stage's edge cases: a card id given twice and a target
// listed twice (the stage stays whole), writing while a filter hides the
// written row, pasting back after switching languages, tables without the
// shown language's column, list items written by their key, numbers pasted
// twice, formula-like cells in a CSV, the fit of the card shown, a draft
// kept while its row leaves the view, and one undo step per write.
//
//   node tests/ui-translate-edge.mjs [http://localhost:4173/]
import { readFileSync } from "node:fs";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 } });
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
	origin: new URL(base).origin,
});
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
const eventually = async (fn, timeout = 8000) => {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		if (await fn()) return true;
		await p.waitForTimeout(150);
	}
	return false;
};

/** A file as saved in this browser. */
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
		return d ? new TextDecoder().decode(d) : null;
	}, path);
/** The parsed file once `test` holds (or the last read). */
async function storedJson(path, test, timeout = 8000) {
	const t0 = Date.now();
	let v = null;
	while (Date.now() - t0 < timeout) {
		const t = await stored(path);
		try {
			v = t === null ? null : JSON.parse(t);
		} catch {
			v = null;
		}
		if (test(v)) return v;
		await p.waitForTimeout(200);
	}
	return v;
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
	await p.waitForTimeout(400);
}
async function download(click) {
	const dl = p.waitForEvent("download");
	await click();
	const d = await dl;
	return {
		name: d.suggestedFilename(),
		text: readFileSync(await d.path(), "utf8"),
	};
}

const rows = () => p.locator("[data-testid=strings-row]");
const row = (where, field) =>
	p.locator(
		`[data-testid=strings-row]:has(.where:text-is("${where}")):has(.field:text-is("${field}"))`,
	);
const target = (where, field) => row(where, field).locator(".tgt");
const show = (id) => p.click(`[data-testid=translate-show-${id}]`);
const showCount = async (id) =>
	Number(
		await p.locator(`[data-testid=translate-show-${id}] .num`).innerText(),
	);
const blur = () => p.evaluate(() => document.activeElement?.blur());

const design = {
	format: 1,
	name: "Drink",
	canvas: { width: 300, height: 200, background: "#FFFFFF" },
	params: {
		title: { type: "text", default: "", max_length: 12 },
		steps: { type: "list", item: { name: "text" }, default: [] },
	},
	layers: [
		{
			id: "t",
			type: "text",
			text: "{title}",
			at: { x: 10, y: 10 },
			size: 40,
			max_width: 280,
			min_size: 8,
		},
		{
			id: "label",
			type: "text",
			text: "STÄRKE",
			at: { x: 10, y: 120 },
			size: 20,
		},
	],
};
const manifest = (targets) => ({
	format: 1,
	name: "Edge",
	languages: { source: "de", targets },
	sets: [
		{
			name: "drinks",
			design: "designs/drink.design.json",
			cards: "cards/drinks.cards.json",
		},
	],
});
const make = (cards, strings = {}, targets = ["en"]) => ({
	"yoshida.json": manifest(targets),
	"designs/drink.design.json": design,
	"cards/drinks.cards.json": { format: 1, cards },
	...strings,
});
const enStrings = (cards) => ({
	"lang/en.strings.json": {
		format: 1,
		lang: "en",
		cards: { "cards/drinks.cards.json": cards },
	},
});

await p.goto(base);
await rendered();

// ------------------------------------------------------------ a card id given twice, a target listed twice

await openZip(
	"edge-twice",
	make(
		[
			{ id: "a", title: "Apfel" },
			{ id: "a", title: "Apfel zwei" },
			{ id: "b", title: "Birne" },
		],
		{},
		["en", "en"],
	),
);
await p.keyboard.press("4");
ok(
	"a card id and a target given twice: the table is there",
	await eventually(async () => (await rows().count()) >= 3),
	String(await rows().count()),
);
ok(
	"the language is listed once",
	(await p.locator("[data-testid=language-en]").count()) === 1,
	String(await p.locator("[data-testid=language-en]").count()),
);
ok("no page errors so far", errors.length === 0, errors.join("\n"));
errors.length = 0;

// ------------------------------------------------------------ writing while the filter hides the row

const abc = [
	{ id: "a", title: "Apfel" },
	{ id: "b", title: "Birne" },
	{ id: "c", title: "Kirsche" },
	{ id: "d", title: "Dattel" },
];
await openZip("edge-filter", make(abc, enStrings({})));
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) > 0);
await show("missing");
await row("a", "title").click();
await p.keyboard.type("Apple");
await p.keyboard.press("Enter");
const curWhere = () =>
	p
		.locator("[data-testid=strings-row].cur .where")
		.innerText()
		.catch(() => "none");
ok(
	"Missing: Enter goes to the text after the written one",
	await eventually(async () => (await curWhere()) === "b"),
	await curWhere(),
);
await p.keyboard.type("Pear");
await p.keyboard.press("Tab");
let strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.b,
);
ok(
	"Missing: the next string goes to that text",
	strings?.cards?.["cards/drinks.cards.json"]?.b?.title === "Pear" &&
		!strings?.cards?.["cards/drinks.cards.json"]?.c,
	JSON.stringify(strings),
);
ok(
	"Missing: Tab goes on to the next one",
	await eventually(async () => (await curWhere()) === "c"),
	await curWhere(),
);
await p.keyboard.type("Cherry");
await p.keyboard.press("Enter");
ok(
	"Missing: and on",
	await eventually(async () => (await curWhere()) === "d"),
	await curWhere(),
);
await show("all");

// ------------------------------------------------------------ paste back after switching languages

await openZip("edge-paste", make(abc, {}, ["en", "fr"]));
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) > 0);
await p.click("[data-testid=language-en]");
await show("missing");
await p.click("[data-testid=copy-missing]");
const copiedEn = await p.evaluate(() => navigator.clipboard.readText());
await p.click("[data-testid=language-fr]");
await eventually(async () =>
	/[?&]lang=fr/.test(await p.evaluate(() => location.hash)),
);
await p.click("[data-testid=paste-translations]");
ok(
	"the paste window names the language copied",
	/into en/.test(
		await p.locator("[role=dialog]").first().getAttribute("aria-label"),
	),
	await p.locator("[role=dialog]").first().getAttribute("aria-label"),
);
await p.fill(
	"[data-testid=transfer-text]",
	copiedEn.replace("Apfel", "Apple") || "(nothing copied)",
);
await p.click("[data-testid=transfer-apply]");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.a,
);
ok(
	"pasted back into the language copied",
	strings?.cards?.["cards/drinks.cards.json"]?.a?.title === "Apple",
	JSON.stringify(strings),
);
ok(
	"not into the language shown",
	(await stored("lang/fr.strings.json")) === null,
);
await show("all");

// ------------------------------------------------------------ numbers pasted twice or backwards

await p.click("[data-testid=language-fr]");
await show("missing");
await p.click("[data-testid=copy-missing]");
await p.click("[data-testid=paste-translations]");
await p.fill("[data-testid=transfer-text]", "2\tPoire\n1\tPomme\n2\tPoires");
ok(
	"a number given twice is reported",
	await eventually(
		async () => (await p.locator("[data-testid=paste-repeated]").count()) === 1,
	),
	await p.locator("[data-testid=transfer-summary]").innerText(),
);
ok(
	"numbers that go back are reported",
	(await p.locator("[data-testid=paste-backwards]").count()) === 1,
);
ok(
	"only the line that is not in doubt is written",
	/^1 to write/.test(
		await p.locator("[data-testid=transfer-summary]").innerText(),
	),
	await p.locator("[data-testid=transfer-summary]").innerText(),
);
await p.keyboard.press("Escape");
await p
	.locator("[role=dialog] button:has-text('Cancel')")
	.click()
	.catch(() => {});
await show("all");

// ------------------------------------------------------------ formula-like cells, ids without their zeros

await openZip(
	"edge-csv",
	make([
		{ id: "007", title: "=Bond" },
		{ id: "b", title: "-5 Punkte" },
	]),
);
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) > 0);
const csvOut = await download(() => p.click("[data-testid=export-csv]"));
ok(
	"CSV: formula-like cells are guarded",
	/,'=Bond,/.test(csvOut.text) && /,'-5 Punkte,/.test(csvOut.text),
	csvOut.text,
);
await p.click("[data-testid=import-table]");
await p.fill(
	"[data-testid=transfer-text]",
	[
		"file,card,key,set,source,en",
		"cards/drinks.cards.json,7,title,drinks,'=Bond,'=James",
		"cards/drinks.cards.json,b,title,drinks,'-5 Punkte,-5 points",
	].join("\n"),
);
ok(
	"an id without its zeros is found and said so",
	await eventually(
		async () => (await p.locator("[data-testid=table-zeros]").count()) === 1,
	),
	await p.locator("[data-testid=transfer-summary]").innerText(),
);
await p.click("[data-testid=transfer-apply]");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.["007"],
);
ok(
	"the strings are read without their guard",
	strings?.cards?.["cards/drinks.cards.json"]?.["007"]?.title === "=James" &&
		strings?.cards?.["cards/drinks.cards.json"]?.b?.title === "-5 points",
	JSON.stringify(strings),
);

// ------------------------------------------------------------ a review in a language and the strings of another design

{
	const two = make(
		[{ id: "a", title: "Apfel" }],
		enStrings({ a: { title: "Apple" } }),
	);
	two["yoshida.json"].sets.push({
		name: "foods",
		design: "designs/food.design.json",
		cards: "cards/foods.cards.json",
	});
	two["designs/food.design.json"] = {
		...design,
		name: "Food",
		layers: [
			{
				id: "dish",
				type: "text",
				text: "{title}",
				at: { x: 10, y: 10 },
				size: 20,
			},
			{
				id: "essen",
				type: "text",
				text: "ESSEN",
				at: { x: 10, y: 120 },
				size: 20,
			},
		],
	};
	two["cards/foods.cards.json"] = {
		format: 1,
		cards: [{ id: "f", title: "Brot" }],
	};
	await openZip("edge-review", two);
}
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) > 0);
await row("a", "title").click();
await p.click("[data-testid=lang-approve]");
await storedJson("qa.json", (v) => v?.cards?.["cards/drinks.cards.json#en"]?.a);
await row("essen", "text").click();
await p.keyboard.type("FOOD");
await p.keyboard.press("Enter");
await storedJson(
	"lang/en.strings.json",
	(v) => v?.designs?.["designs/food.design.json"]?.["essen.text"] === "FOOD",
);
await row("a", "title").click();
await p.waitForTimeout(400);
ok(
	"a string of another design leaves an approval in the language as it is",
	/Approved/.test(await p.locator("[data-testid=lang-review]").innerText()) &&
		!/Changed/.test(await p.locator("[data-testid=lang-review]").innerText()),
	await p.locator("[data-testid=lang-review]").innerText(),
);
await row("label", "text").click();
await p.keyboard.type("STRENGTH");
await p.keyboard.press("Enter");
await row("a", "title").click();
ok(
	"a string of its own design makes it stale",
	await eventually(async () =>
		/Changed since approval/.test(
			await p.locator("[data-testid=lang-review]").innerText(),
		),
	),
	await p.locator("[data-testid=lang-review]").innerText(),
);

// ------------------------------------------------------------ the fit of the card shown

await openZip(
	"edge-fit",
	make(
		[
			{ id: "a", title: "Apfel" },
			{ id: "b", title: "Birne" },
		],
		enStrings({ a: { title: "Apple apple apple apple apple apple" }, b: { title: "Pear" } }),
	),
);
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) > 0);
await row("a", "title").click();
const fitText = () => p.locator("[data-testid=details-fit]").innerText();
ok(
	"the fit of the card: its text shrank",
	await eventually(async () => /t: \d+ → \d+ px/.test(await fitText()), 15000),
	await fitText(),
);
const seenFits = await p.evaluate(async () => {
	const out = [];
	const el = () => document.querySelector("[data-testid=details-fit]");
	const rowB = [...document.querySelectorAll("[data-testid=strings-row]")].find(
		(r) => r.querySelector(".where")?.textContent === "b",
	);
	rowB.click();
	const t0 = performance.now();
	while (performance.now() - t0 < 3000) {
		await new Promise((r) => requestAnimationFrame(r));
		out.push(el()?.textContent ?? "");
		if (/fits as in/.test(out[out.length - 1])) break;
	}
	return out;
});
ok(
	"another card never shows the fit of the one before",
	seenFits.every((t) => !/t: \d+ → \d+ px/.test(t)) &&
		/fits as in/.test(seenFits[seenFits.length - 1]),
	JSON.stringify(seenFits.slice(0, 3)),
);

// ------------------------------------------------------------ a draft kept while its row leaves the view

await openZip(
	"edge-draft",
	make(
		Array.from({ length: 300 }, (_, i) => ({ id: `k${i}`, title: `Karte ${i}` })),
		enStrings({ k0: { title: "Card 0" } }),
	),
);
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) > 0);
await row("k0", "title").click();
await p.keyboard.press("Enter");
await p.keyboard.press("Control+a");
await p.keyboard.type("Draft zero");
await p.evaluate(() => {
	const t = document.querySelector("[data-testid=strings-table]");
	t.scrollTop = t.scrollHeight;
	t.dispatchEvent(new Event("scroll"));
});
await p.waitForTimeout(300);
await p.evaluate(() => {
	const t = document.querySelector("[data-testid=strings-table]");
	t.scrollTop = 0;
	t.dispatchEvent(new Event("scroll"));
});
await p.waitForTimeout(300);
ok(
	"scrolled away and back: the draft is still in the editor",
	(await p
		.locator("[data-testid=strings-editor]")
		.inputValue()
		.catch(() => "no editor")) === "Draft zero",
	await p
		.locator("[data-testid=strings-editor]")
		.inputValue()
		.catch(() => "no editor"),
);
await p.keyboard.type(" more");
await p.keyboard.press("Enter");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.k0?.title !== "Card 0",
);
ok(
	"and typing goes on in it",
	strings?.cards?.["cards/drinks.cards.json"]?.k0?.title === "Draft zero more",
	JSON.stringify(strings?.cards?.["cards/drinks.cards.json"]?.k0),
);
// The row leaves the rows while it is edited (a filter set without the
// editor losing focus): the draft is written, not dropped.
await row("k0", "title").click();
await p.keyboard.press("Enter");
await p.keyboard.press("Control+a");
await p.keyboard.type("Draft again");
await p.evaluate(() =>
	document.querySelector("[data-testid=translate-show-missing]").click(),
);
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.k0?.title === "Draft again",
);
ok(
	"a row that leaves the rows while edited: its draft is written",
	strings?.cards?.["cards/drinks.cards.json"]?.k0?.title === "Draft again",
	JSON.stringify(strings?.cards?.["cards/drinks.cards.json"]?.k0),
);
ok(
	"and the editor is closed",
	(await p.locator("[data-testid=strings-editor]").count()) === 0,
);
await show("all");

// ------------------------------------------------------------ one undo step per write

await openZip("edge-undo", make(abc, enStrings({})));
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) > 0);
await row("b", "title").click();
await p.keyboard.type("One");
await p.keyboard.press("Enter");
await row("b", "title").click();
await p.keyboard.press("Delete");
await storedJson(
	"lang/en.strings.json",
	(v) => v && !v.cards?.["cards/drinks.cards.json"]?.b,
);
await p.keyboard.press("Control+z");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.b,
	3000,
);
ok(
	"writing a string and removing it right after are two undo steps",
	strings?.cards?.["cards/drinks.cards.json"]?.b?.title === "One",
	JSON.stringify(strings),
);
await row("b", "title").click();
await p.click("[data-testid=details-same]");
await p.click("[data-testid=details-remove]");
await storedJson(
	"lang/en.strings.json",
	(v) => v && !v.cards?.["cards/drinks.cards.json"]?.b,
);
await blur();
await p.keyboard.press("Control+z");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.b,
	3000,
);
ok(
	"= source then remove: two undo steps",
	strings?.cards?.["cards/drinks.cards.json"]?.b?.title === "Birne",
	JSON.stringify(strings),
);

// ------------------------------------------------------------ list items written by their key

await openZip(
	"edge-items",
	make(
		[
			{
				id: "a",
				title: "Apfel",
				steps: [{ name: "Rühren" }, { name: "Schütteln" }],
			},
		],
		enStrings({
			a: { "steps.Rühren.name": "Mix", "steps.Schütteln.name": "Mix" },
		}),
	),
);
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) > 0);
await row("a", "steps.1.name").click();
await p.keyboard.press("Enter");
await p.keyboard.press("Control+a");
await p.keyboard.type("Shake");
await p.keyboard.press("Enter");
strings = await storedJson("lang/en.strings.json", (v) =>
	Object.values(v?.cards?.["cards/drinks.cards.json"]?.a ?? {}).includes(
		"Shake",
	),
);
ok(
	"an item's string is written at its own key",
	strings?.cards?.["cards/drinks.cards.json"]?.a?.["steps.Schütteln.name"] ===
		"Shake" &&
		strings?.cards?.["cards/drinks.cards.json"]?.a?.["steps.Rühren.name"] ===
			"Mix",
	JSON.stringify(strings),
);

ok("no page errors", errors.length === 0, errors.join("\n"));
await b.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
