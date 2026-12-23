// The Translate stage: setting up languages in yoshida.json (and undoing
// it), the table of texts beside their strings (keyboard editing, removing,
// undo, filters by set and status, unused strings), the card drawn in both
// languages with what the language does to it (max_length, fit), the table
// for translators (CSV out, TSV in), copy and paste for a translation tool,
// a strings file the core cannot read (shown, never rewritten), export in
// the language, the review of a card in a language (source reviews kept),
// the language in the address, 2,000 cards, and dark mode. Screenshots at
// 1280x720 go to SHOTS (default ../design-mockups/shell).
//
//   node tests/ui-translate.mjs [http://localhost:4173/]
import { mkdirSync, readFileSync } from "node:fs";
import { zipSync } from "fflate";
import { chromium } from "playwright";
import "./downloads.mjs";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = process.env.SHOTS ?? "../design-mockups/shell";
mkdirSync(shots, { recursive: true });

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
const shot = (name) => p.screenshot({ path: `${shots}/${name}.png` });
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

// ------------------------------------------------------------ the project

const design = {
	format: 1,
	name: "Drink",
	canvas: { width: 300, height: 200, background: "#FFFFFF" },
	params: {
		title: { type: "text", default: "", max_length: 12 },
		sku: { type: "text", default: "X1", translate: false },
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
		{ id: "num", type: "text", text: "{sku}", at: { x: 10, y: 160 }, size: 14 },
	],
};
const cards = {
	format: 1,
	cards: [
		{ id: "a", title: "Apfel", sku: "A-1", steps: [{ name: "Rühren" }] },
		{ id: "b", title: "Birne", sku: "B-2" },
		{ id: "c", title: "Kirsche", sku: "C-3" },
	],
};
const project = {
	"yoshida.json": {
		format: 1,
		name: "Translate test",
		languages: { source: "de", targets: ["en"], note: "kept" },
		sets: [
			{
				name: "drinks",
				design: "designs/drink.design.json",
				cards: "cards/drinks.cards.json",
			},
		],
	},
	"designs/drink.design.json": design,
	"cards/drinks.cards.json": cards,
	"lang/en.strings.json": {
		format: 1,
		lang: "en",
		note: "kept too",
		cards: {
			"cards/drinks.cards.json": {
				a: { title: "Apple" },
				zz: { title: "Gone" },
			},
		},
	},
};

await p.goto(base);
await rendered();
await openZip("tr", project);

await p.keyboard.press("4");
// The stages other than Design load on first use.
await p
	.locator("[data-testid=stage-translate]")
	.waitFor({ timeout: 5000 })
	.catch(() => {});
ok(
	"key 4 shows Translate",
	await p.locator("[data-testid=stage-translate]").isVisible(),
);
ok(
	"the table is there",
	await eventually(async () => (await rows().count()) > 0),
);
ok(
	"the language is in the address",
	await eventually(async () =>
		/[?&]lang=en/.test(await p.evaluate(() => location.hash)),
	),
	await p.evaluate(() => location.hash),
);
// title of a, b, c; steps.0.name of a; the label. sku is not translated.
ok(
	"every text is a row, sku is not",
	(await rows().count()) === 5,
	String(await rows().count()),
);
ok(
	"a string from the file",
	(await target("a", "title").innerText()) === "Apple",
);
ok(
	"a missing string falls back",
	/falls back to de/.test(await target("b", "title").innerText()),
);
ok(
	"missing is counted",
	(await showCount("missing")) === 4,
	String(await showCount("missing")),
);
ok("one unused string", (await showCount("unused")) === 1);
ok(
	"the progress is shown",
	/1 \/ 5/.test(await p.locator("[data-testid=language-en]").innerText()),
	await p.locator("[data-testid=language-en]").innerText(),
);
await shot("translate");

// ------------------------------------------------------------ editing with the keyboard

await row("b", "title").click();
ok(
	"picking a text draws the card in both languages",
	await eventually(
		async () =>
			(await p.locator("[data-testid=preview-source]").count()) === 1 &&
			(await p.locator("[data-testid=preview-target]").count()) === 1,
	),
);
await p.keyboard.type("Pear");
await p.keyboard.press("Enter");
let strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.b?.title === "Pear",
);
ok(
	"typing writes the string",
	strings?.cards?.["cards/drinks.cards.json"]?.b?.title === "Pear",
	JSON.stringify(strings),
);
ok(
	"unknown content is kept",
	strings?.note === "kept too" &&
		strings?.cards?.["cards/drinks.cards.json"]?.zz?.title === "Gone",
);
ok(
	"Enter goes to the next row",
	await eventually(
		async () =>
			(await p.locator("[data-testid=strings-row].cur .where").innerText()) ===
			"c",
	),
	await p
		.locator("[data-testid=strings-row].cur")
		.innerText()
		.catch(() => "none"),
);
ok(
	"the table shows it",
	await eventually(
		async () => (await target("b", "title").innerText()) === "Pear",
	),
);

await p.keyboard.press("Escape");
await row("a", "steps.0.name").click();
await p.keyboard.press("Enter");
await p.keyboard.press("Control+a");
await p.keyboard.type("Stir");
await p.keyboard.press("Tab");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.a?.["steps.0.name"] === "Stir",
);
ok(
	"a list item field by index",
	strings?.cards?.["cards/drinks.cards.json"]?.a?.["steps.0.name"] === "Stir",
);

await p.keyboard.press("Control+z");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v && !v.cards?.["cards/drinks.cards.json"]?.a?.["steps.0.name"],
);
ok(
	"Ctrl+Z takes it back",
	!strings?.cards?.["cards/drinks.cards.json"]?.a?.["steps.0.name"],
	JSON.stringify(strings),
);
await p.keyboard.press("Control+y");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.a?.["steps.0.name"] === "Stir",
);
ok(
	"Ctrl+Y does it again",
	strings?.cards?.["cards/drinks.cards.json"]?.a?.["steps.0.name"] === "Stir",
);

// Delete removes a string: the source is drawn again.
await row("b", "title").click();
await p.keyboard.press("Delete");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v && !v.cards?.["cards/drinks.cards.json"]?.b,
);
ok(
	"Delete removes the string (and the empty card)",
	strings && !strings.cards["cards/drinks.cards.json"].b,
	JSON.stringify(strings),
);
await p.keyboard.press("Control+z");
await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.b?.title === "Pear",
);

// Typing digits edits the cell, it does not switch stages.
await row("c", "title").click();
await p.keyboard.press("1");
ok(
	"a digit starts editing",
	await p.locator("[data-testid=strings-editor]").isVisible(),
);
ok(
	"and stays on Translate",
	await p.locator("[data-testid=stage-translate]").isVisible(),
);
await p.keyboard.press("Escape");

// ------------------------------------------------------------ problems: max_length and fit

await row("c", "title").click();
await p.keyboard.type("A cherry far too long for the card");
await p.keyboard.press("Enter");
ok(
	"longer than max_length is a problem",
	await eventually(async () =>
		/problem/.test(await row("c", "title").locator(".st").innerText()),
	),
	await row("c", "title")
		.locator(".st")
		.innerText()
		.catch(() => ""),
);
ok(
	"the length bar is over",
	(await row("c", "title").locator(".fill.over").count()) === 1,
);
await row("c", "title").click();
ok(
	"the card shows what the language does",
	await eventually(
		async () =>
			/→|max_length|fit/.test(
				await p.locator("[data-testid=details-fit]").innerText(),
			),
		12000,
	),
	await p.locator("[data-testid=details-fit]").innerText(),
);
await show("problems");
ok(
	"the Problems filter finds it",
	(await rows().count()) >= 1 && (await row("c", "title").count()) === 1,
);
await p.click("[data-testid=check-fit]");
ok(
	"the fit check runs",
	await eventually(
		async () =>
			/Checked/.test(await p.locator(".tool .help").nth(1).innerText()),
		15000,
	),
);
await show("all");

// ------------------------------------------------------------ unused strings

await show("unused");
ok(
	"the unused string is listed",
	/zz/.test(await p.locator("[data-testid=unused-list]").innerText()),
);
await p.click("[data-testid=remove-unused]");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v && !v.cards?.["cards/drinks.cards.json"]?.zz,
);
ok(
	"Remove takes it out of the file",
	strings && !strings.cards["cards/drinks.cards.json"].zz,
);
await show("all");

// ------------------------------------------------------------ filters

await p.fill("[data-testid=translate-filter]", "Kirsche");
ok("the text filter", (await rows().count()) === 1);
await p.fill("[data-testid=translate-filter]", "");
await show("missing");
const missingRows = await rows().count();
ok(
	"the Missing filter",
	missingRows === (await showCount("missing")) && missingRows >= 1,
	String(missingRows),
);
await show("all");

// ------------------------------------------------------------ the table for translators

const csv = await download(() => p.click("[data-testid=export-csv]"));
ok("CSV is named after the language", csv.name === "tr-en.csv", csv.name);
ok(
	"CSV has the columns and the strings",
	csv.text.startsWith("﻿file,card,key,set,source,en") &&
		/Apfel,Apple/.test(csv.text),
	csv.text.slice(0, 120),
);
await p.click("[data-testid=import-table]");
const tsv = [
	"file\tcard\tkey\tset\tsource\ten",
	"cards/drinks.cards.json\tc\ttitle\tdrinks\tKirsche\tCherry",
	"designs/drink.design.json\t\tlabel.text\tdrinks\tSTÄRKE\tSTRENGTH",
	"cards/none.cards.json\tq\ttitle\tdrinks\tX\tY",
].join("\n");
await p.fill("[data-testid=transfer-text]", tsv);
ok(
	"the import says what it will do",
	/2.*to write.*1 row/.test(
		await p.locator("[data-testid=transfer-summary]").innerText(),
	),
	await p.locator("[data-testid=transfer-summary]").innerText(),
);
await p.click("[data-testid=transfer-apply]");
strings = await storedJson(
	"lang/en.strings.json",
	(v) =>
		v?.designs?.["designs/drink.design.json"]?.["label.text"] === "STRENGTH",
);
ok(
	"the import writes card and design strings",
	strings?.cards?.["cards/drinks.cards.json"]?.c?.title === "Cherry" &&
		strings?.designs?.["designs/drink.design.json"]?.["label.text"] ===
			"STRENGTH",
	JSON.stringify(strings),
);
await p.keyboard.press("Control+z");
strings = await storedJson("lang/en.strings.json", (v) => v && !v.designs);
ok(
	"the import is one undo step",
	strings &&
		!strings.designs &&
		strings.cards["cards/drinks.cards.json"].c.title !== "Cherry",
	JSON.stringify(strings),
);
await p.keyboard.press("Control+y");
await storedJson("lang/en.strings.json", (v) => v?.designs);

// ------------------------------------------------------------ copy and paste for a translation tool

// Make a text missing again.
await row("b", "title").click();
await p.keyboard.press("Delete");
await eventually(async () =>
	/falls back/.test(await target("b", "title").innerText()),
);
await show("missing");
await p.click("[data-testid=copy-missing]");
const copiedText = await p.evaluate(() => navigator.clipboard.readText());
ok(
	"the missing texts are copied as numbered lines",
	/^\d+\tBirne$/m.test(copiedText),
	JSON.stringify(copiedText),
);
await p.click("[data-testid=paste-translations]");
await p.fill(
	"[data-testid=transfer-text]",
	copiedText.replace("Birne", "Pear").replace(/^(\d+)\t/gm, "$1. "),
);
await p.click("[data-testid=transfer-apply]");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.b?.title === "Pear",
);
ok(
	"pasted translations are written",
	strings?.cards?.["cards/drinks.cards.json"]?.b?.title === "Pear",
	JSON.stringify(strings),
);
await show("all");

// ------------------------------------------------------------ export in the language

await row("a", "title").click();
const png = await download(() => p.click("[data-testid=export-lang-png]"));
ok("PNG in the language", png.name === "a-en.png", png.name);

// ------------------------------------------------------------ review in the language

await row("a", "title").click();
await p.click("[data-testid=lang-approve]");
const qa = await storedJson(
	"qa.json",
	(v) => v?.cards?.["cards/drinks.cards.json#en"]?.a,
);
ok(
	"approving in en writes its own key",
	qa?.cards?.["cards/drinks.cards.json#en"]?.a?.status === "approved",
	JSON.stringify(qa),
);
ok("the source review is untouched", !qa?.cards?.["cards/drinks.cards.json"]);
ok(
	"it shows approved",
	/Approved/.test(await p.locator("[data-testid=lang-review]").innerText()),
);
await row("a", "title").click();
await p.keyboard.press("Enter");
await p.keyboard.press("Control+a");
await p.keyboard.type("Green apple");
await p.keyboard.press("Enter");
await row("a", "title").click();
ok(
	"a changed string makes it stale",
	await eventually(async () =>
		/Changed since approval/.test(
			await p.locator("[data-testid=lang-review]").innerText(),
		),
	),
	await p.locator("[data-testid=lang-review]").innerText(),
);

// ------------------------------------------------------------ languages

await p.fill("[data-testid=language-add]", "pt-BR");
await p.keyboard.press("Enter");
let m = await storedJson("yoshida.json", (v) =>
	v?.languages?.targets?.includes("pt-BR"),
);
ok(
	"a language is added",
	JSON.stringify(m?.languages?.targets) === '["en","pt-BR"]',
	JSON.stringify(m?.languages),
);
ok("unknown keys of languages stay", m?.languages?.note === "kept");
ok(
	"the new language is shown",
	await eventually(async () =>
		/[?&]lang=pt-BR/.test(await p.evaluate(() => location.hash)),
	),
);
await p.fill("[data-testid=language-add]", "EN");
await p.keyboard.press("Enter");
ok(
	"a bad code is refused",
	/not a language code/.test(await p.locator(".left .err").innerText()),
);
await p.fill("[data-testid=language-add]", "");
await p.click("[data-testid=language-remove-pt-BR]");
m = await storedJson(
	"yoshida.json",
	(v) => v && !v.languages.targets.includes("pt-BR"),
);
ok("a language is removed", JSON.stringify(m?.languages?.targets) === '["en"]');
await blur();
await p.keyboard.press("Control+z");
m = await storedJson("yoshida.json", (v) =>
	v?.languages?.targets?.includes("pt-BR"),
);
ok("removing it is undone", m?.languages?.targets?.includes("pt-BR"));
await p.click("[data-testid=language-en]");

// ------------------------------------------------------------ dark mode

await p.emulateMedia({ colorScheme: "dark" });
await row("a", "title").click();
await p.waitForTimeout(600);
await shot("translate-dark");
await p.emulateMedia({ colorScheme: "light" });

// ------------------------------------------------------------ a strings file the core cannot read

await openZip("tr-bad", {
	...project,
	"lang/en.strings.json":
		'{"format": 1, "lang": "en", "cards": {}, "cards": {}}',
});
await p.keyboard.press("4");
ok(
	"an unreadable strings file locks the strings",
	await eventually(
		async () => (await p.locator("[data-testid=strings-locked]").count()) === 1,
	),
);
const why = await p.locator("[data-testid=strings-locked]").innerText();
ok("it says why", /twice|duplicate/.test(why), why);
await row("b", "title").click();
await p.keyboard.press("Enter");
ok(
	"no editor opens",
	(await p.locator("[data-testid=strings-editor]").count()) === 0,
);
await p.keyboard.press("Delete");
ok(
	"nothing is written",
	!/Wrote|Removed/.test(await p.locator(".status").first().innerText()),
);

// ------------------------------------------------------------ setting up languages

const { "lang/en.strings.json": _, ...noLang } = project;
await openZip("tr-new", {
	...noLang,
	"yoshida.json": {
		format: 1,
		name: "New",
		sets: project["yoshida.json"].sets,
	},
});
await p.keyboard.press("4");
ok(
	"without languages: the setup form",
	await p.locator("[data-testid=languages-setup]").isVisible(),
);
await p.fill("[data-testid=setup-source]", "de");
await p.fill("[data-testid=setup-target]", "en");
await p.click("[data-testid=setup-languages]");
m = await storedJson("yoshida.json", (v) => v?.name === "New" && v?.languages);
ok(
	"the setup writes languages",
	JSON.stringify(m?.languages) === '{"source":"de","targets":["en"]}',
	JSON.stringify(m),
);
ok("the sets stay", m?.sets?.length === 1);
ok(
	"then the table",
	await eventually(async () => (await rows().count()) === 5),
);
await shot("translate-setup");
await blur();
await p.keyboard.press("Control+z");
m = await storedJson("yoshida.json", (v) => v && !v.languages);
ok("undo takes the languages back out", m && !m.languages, JSON.stringify(m));
ok(
	"and the setup form is back",
	await eventually(() =>
		p.locator("[data-testid=languages-setup]").isVisible(),
	),
);

// ------------------------------------------------------------ 2,000 cards

const many = {
	format: 1,
	cards: Array.from({ length: 2000 }, (_, i) => ({
		id: `n${i}`,
		title: `Karte ${i}`,
		sku: `S${i}`,
	})),
};
await openZip("tr-big", {
	...project,
	"cards/drinks.cards.json": many,
	"lang/en.strings.json": { format: 1, lang: "en" },
});
await p.keyboard.press("4");
ok(
	"2,000 cards: all texts counted",
	await eventually(async () => (await showCount("all")) === 2001, 20000),
	String(await showCount("all")),
);
ok(
	"only the rows in view are drawn",
	(await rows().count()) < 80,
	String(await rows().count()),
);
await rows().first().click();
await p.keyboard.press("Control+End");
ok(
	"Ctrl+End goes to the last row",
	await eventually(async () =>
		/n1999|label/.test(
			await p.locator("[data-testid=strings-row].cur").innerText(),
		),
	),
);
await shot("translate-big");

// ------------------------------------------------------------ sorting and identical texts

const dup = {
	format: 1,
	cards: [
		{ id: "a", title: "Wasser", sku: "1" },
		{ id: "b", title: "Birne", sku: "2" },
		{ id: "c", title: "Wasser", sku: "3" },
		{ id: "d", title: "Wasser", sku: "4" },
		{ id: "e", title: "Wasser", sku: "5" },
		{ id: "f", title: "Birne", sku: "6" },
	],
};
await openZip("tr-dup", {
	...project,
	"cards/drinks.cards.json": dup,
	"lang/en.strings.json": {
		format: 1,
		lang: "en",
		cards: { "cards/drinks.cards.json": { d: { title: "Agua" } } },
	},
});
await p.keyboard.press("4");
await eventually(async () => (await rows().count()) === 7);
const column = () =>
	p.locator("[data-testid=strings-row] .where").allInnerTexts();
const order = async () => (await column()).join(",");
const plain = await order();
const sortBy = (c) => p.click(`[data-testid=sort-${c}]`);
const sorted = (c) =>
	p
		.locator(`[role=columnheader]:has([data-testid=sort-${c}])`)
		.getAttribute("aria-sort");
await sortBy("source");
ok("sorted by source", (await order()).startsWith("b,f,"), await order());
ok("the header says so", (await sorted("source")) === "ascending");
await sortBy("source");
ok("descending", (await order()).endsWith(",b,f"), await order());
ok("and says so", (await sorted("source")) === "descending");
await p.focus("[data-testid=sort-source]");
await p.keyboard.press("Enter");
ok("the third press: the project's order", (await order()) === plain);
ok("no column sorted", (await sorted("source")) === "none");
for (const c of ["where", "field", "length", "status", "target"])
	await sortBy(c);
ok(
	"by string: the written one first",
	(await order()).startsWith("d,"),
	await order(),
);

// A row being edited stays where it is, also after writing.
const before = await order();
await row("b", "title").click();
await p.keyboard.type("Zzz");
ok("typing moves nothing", (await order()) === before);
await p.keyboard.press("Enter");
await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.b?.title === "Zzz",
);
await p.waitForTimeout(600);
ok("writing moves nothing", (await order()) === before, await order());
await p.keyboard.press("Control+z");
await storedJson(
	"lang/en.strings.json",
	(v) => v && !v.cards?.["cards/drinks.cards.json"]?.b,
);
await sortBy("target");
await sortBy("target");

// The same source in many places.
ok(
	"a row says how often its source is there",
	(await row("a", "title").locator("[data-testid=dup-badge]").innerText()) ===
		"\u00d74",
);
ok(
	"repeated texts are counted",
	(await showCount("repeated")) === 6,
	String(await showCount("repeated")),
);
await show("repeated");
ok("grouped by source", (await order()) === "a,c,d,e,b,f", await order());
await show("all");
await row("a", "title").click();
await p.click("[data-testid=identical-show]");
ok("show filters to the source", (await rows().count()) === 4);
await p.click("[data-testid=same-clear]");
ok("and the filter is cleared", (await rows().count()) === 7);

const titles = (v) =>
	["a", "c", "d", "e"]
		.map((id) => v?.cards?.["cards/drinks.cards.json"]?.[id]?.title ?? "-")
		.join();
await row("a", "title").click();
await p.keyboard.type("Water");
await p.keyboard.press("Control+Enter");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => titles(v) === "Water,Water,Agua,Water",
);
ok(
	"Ctrl+Enter fills the missing identical ones only",
	titles(strings) === "Water,Water,Agua,Water",
	titles(strings),
);
await p.keyboard.press("Control+z");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => titles(v) === "-,-,Agua,-",
);
ok("as one undo step", titles(strings) === "-,-,Agua,-", titles(strings));
await p.keyboard.press("Control+y");
await storedJson(
	"lang/en.strings.json",
	(v) => titles(v) === "Water,Water,Agua,Water",
);

await row("a", "title").click();
await p.click("[data-testid=apply-all]");
ok(
	"overwriting asks and shows what goes",
	/Agua/.test(await p.locator("[data-testid=overwrite-ask]").innerText()),
);
ok(
	"nothing written yet",
	titles(JSON.parse(await stored("lang/en.strings.json"))) ===
		"Water,Water,Agua,Water",
);
await shot("translate-identical");
await p.emulateMedia({ colorScheme: "dark" });
await shot("translate-identical-dark");
await p.emulateMedia({ colorScheme: "light" });
await p.click("[data-testid=overwrite-yes]");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => titles(v) === "Water,Water,Water,Water",
);
ok(
	"then overwrites",
	titles(strings) === "Water,Water,Water,Water",
	titles(strings),
);

// Fill from identical, and copying each text once.
await row("b", "title").click();
await p.keyboard.type("Pear");
await p.keyboard.press("Enter");
await p.click("[data-testid=fill-identical]");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.f?.title === "Pear",
);
ok(
	"Fill from identical",
	strings?.cards?.["cards/drinks.cards.json"]?.f?.title === "Pear",
);
await p.keyboard.press("Control+z");
await p.keyboard.press("Control+z");
await storedJson(
	"lang/en.strings.json",
	(v) => v && !v.cards?.["cards/drinks.cards.json"]?.b,
);
await eventually(async () => (await showCount("missing")) === 3);
await p.click("[data-testid=copy-missing]");
const once = await p.evaluate(() => navigator.clipboard.readText());
ok(
	"identical texts are copied once",
	(once.match(/Birne/g) ?? []).length === 1,
	JSON.stringify(once),
);
await p.click("[data-testid=paste-translations]");
await p.fill(
	"[data-testid=transfer-text]",
	once.replace("Birne", "Pear").replace("ST\u00c4RKE", "STRENGTH"),
);
ok(
	"the paste says it writes the identical one",
	/1 identical/.test(
		await p.locator("[data-testid=transfer-summary]").innerText(),
	),
);
await p.click("[data-testid=transfer-apply]");
strings = await storedJson(
	"lang/en.strings.json",
	(v) => v?.cards?.["cards/drinks.cards.json"]?.f?.title === "Pear",
);
ok(
	"pasted into every identical text",
	strings?.cards?.["cards/drinks.cards.json"]?.b?.title === "Pear" &&
		strings?.cards?.["cards/drinks.cards.json"]?.f?.title === "Pear",
);

ok("no page errors", errors.length === 0, errors.join("\n"));
await b.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
