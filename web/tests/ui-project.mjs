// The Project stage: the overview of every design and set with what is
// still to do (review, problems, missing files, empty values) and the
// links to the place that fixes each, the card check in the background,
// the stats with the render cost measured in the worker, and the settings
// for every field of yoshida.json (saved file checked: unknown keys kept,
// undo, a broken file never rewritten). Then 100 sets with 2,000 cards
// must stay quick. Screenshots at 1280x720 go to SHOTS (default
// ../design-mockups/shell).
//
//   node tests/ui-project.mjs [http://localhost:4173/]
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
	// Each run starts on the overview.
	localStorage.removeItem("yoshida.project-stage");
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
const hash = () => p.evaluate(() => decodeURIComponent(location.hash));
const stage = () =>
	p
		.locator("[data-testid=stage-tabs] [aria-selected=true]")
		.getAttribute("data-stage");
const blur = () => p.evaluate(() => document.activeElement?.blur());
const shot = (name) => p.screenshot({ path: `${shots}/${name}.png` });
const until = (fn, timeout = 8000) =>
	p.waitForFunction(fn, null, { timeout }).then(
		() => true,
		() => false,
	);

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
async function waitStored(path, test, timeout = 8000) {
	const t0 = Date.now();
	let t = null;
	while (Date.now() - t0 < timeout) {
		t = await stored(path);
		if (t !== null && test(t)) return t;
		await p.waitForTimeout(200);
	}
	return t;
}
const manifest = async (test) => {
	const t = await waitStored("yoshida.json", (s) => {
		try {
			return test(JSON.parse(s));
		} catch {
			return false;
		}
	});
	try {
		return JSON.parse(t);
	} catch {
		return null;
	}
};

const enc = (o) =>
	o instanceof Uint8Array
		? o
		: new TextEncoder().encode(
				typeof o === "string" ? o : JSON.stringify(o, null, 2),
			);
async function openZip(name, files, wait = true) {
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
	if (wait) await rendered();
	await p.waitForTimeout(400);
}

// ------------------------------------------------------------ a project with things left to do

const svg =
	'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#c33"/></svg>';
const hero = {
	format: 1,
	name: "Hero",
	canvas: { width: 300, height: 420, background: "#FFFFFF" },
	params: {
		name: { type: "text", default: "" },
		art: { type: "image", default: "" },
		rules: { type: "text", default: "" },
		cost: { type: "integer", default: 0, min: 0, max: 9 },
	},
	layers: [
		{
			id: "title",
			type: "text",
			text: "{name}",
			at: { x: 20, y: 40 },
			size: 30,
			max_width: 60,
			min_size: 20,
		},
		{
			id: "pic",
			type: "image",
			src: "{art}",
			box: { x: 20, y: 80, w: 100, h: 100 },
			optional: true,
		},
	],
};
const token = {
	format: 1,
	name: "Token",
	canvas: { width: 200, height: 200, background: "#EEEEEE" },
	fonts: { body: "fonts/nope.ttf" },
	params: { label: { type: "text", default: "T" } },
	layers: [{ id: "lbl", type: "text", text: "{label}", at: { x: 10, y: 50 } }],
};
const heroes = {
	format: 1,
	design: "designs/hero.design.json",
	cards: [
		{ id: "h1", name: "Ann", art: "art/1.svg", "x-own": 1 },
		{
			id: "h2",
			name: "A very long hero name that cannot fit",
			art: "art/missing.svg",
		},
		{ id: "h3", name: "", art: "art/missing.svg" },
		{ id: "h4", name: "Dee", art: "art/1.svg" },
	],
};
const villains = {
	format: 1,
	design: "designs/hero.design.json",
	cards: [{ id: "v1", name: "Vex", art: "art/1.svg" }],
};
const tokens = {
	format: 1,
	design: "designs/token.design.json",
	cards: [{ id: "t1" }, { id: "t2", label: "X" }],
};
const loose = {
	format: 1,
	design: "designs/token.design.json",
	cards: [{ id: "l1" }],
};
const yoshida = {
	format: 1,
	name: "Todo",
	"x-custom": { keep: [1, 2] },
	sets: [
		{
			name: "heroes",
			design: "designs/hero.design.json",
			cards: "cards/heroes.cards.json",
			"x-note": "keep me",
		},
		{
			name: "villains",
			design: "designs/hero.design.json",
			cards: "cards/villains.cards.json",
		},
		{
			name: "tokens",
			design: "designs/token.design.json",
			cards: "cards/tokens.cards.json",
		},
	],
};
// Every villain is approved with a hash that will not match: stale.
const qa = {
	format: 2,
	cards: {
		"cards/villains.cards.json": {
			v1: { status: "approved", hash: "00000000000000" },
		},
	},
};
const project = {
	"yoshida.json": yoshida,
	"designs/hero.design.json": hero,
	"designs/token.design.json": token,
	"cards/heroes.cards.json": heroes,
	"cards/villains.cards.json": villains,
	"cards/tokens.cards.json": tokens,
	"cards/loose.cards.json": loose,
	"extra.cards.csv": "id,label\nq,1\n",
	"art/1.svg": svg,
	"art/unused.svg": svg,
	"qa.json": qa,
};

await p.goto(base);
await rendered();
await openZip("todo-test", project);
await blur();
await p.keyboard.press("1");
// The stages other than Design load on first use.
await p
	.locator("[data-testid=stage-project]")
	.waitFor({ timeout: 5000 })
	.catch(() => {});
ok(
	"key 1 shows the Project stage",
	(await stage()) === "project" &&
		(await p.locator("[data-testid=stage-project]").isVisible()),
);
ok(
	"the overview is shown first",
	await p.locator("[data-testid=project-table]").isVisible(),
);

const setRow = (name) =>
	p.locator(`[data-testid=project-row-set][data-set="${name}"]`);
const designRows = await p
	.locator("[data-testid=project-row-design]")
	.evaluateAll((els) => els.map((e) => e.dataset.design));
ok(
	"designs are listed in the order of their first set",
	JSON.stringify(designRows) ===
		JSON.stringify(["designs/hero.design.json", "designs/token.design.json"]),
	JSON.stringify(designRows),
);
const setRows = await p
	.locator("[data-testid=project-row-set]")
	.evaluateAll((els) => els.map((e) => e.dataset.set));
ok(
	"every set is listed under its design",
	JSON.stringify(setRows) ===
		JSON.stringify(["heroes", "villains", "tokens", "loose"]),
	JSON.stringify(setRows),
);
const cells = (name) =>
	setRow(name).evaluate((r) =>
		[...r.children].map((c) => c.textContent.trim().replace(/\s+/g, " ")),
	);
let hc = await cells("heroes");
ok(
	"a set shows its cards and review",
	hc[1] === "4" && /0\/4/.test(hc[2]),
	JSON.stringify(hc),
);
ok("a missing file is counted once", hc[5] === "1", JSON.stringify(hc));
ok("empty values that matter are counted", hc[6] === "1", JSON.stringify(hc));
const vc = await cells("villains");
ok(
	"an approval that no longer matches is not counted as approved",
	/0\/1/.test(vc[2]),
	JSON.stringify(vc),
);
ok(
	"the project row lists a CSV no set uses",
	await p.locator("[data-testid=project-row-project]").isVisible(),
);
const tokenDesign = await p
	.locator(
		'[data-testid=project-row-design][data-design="designs/token.design.json"]',
	)
	.evaluate((r) => [...r.children].map((c) => c.textContent.trim()));
ok(
	"a design counts a font file that is missing",
	tokenDesign[5] === "1",
	JSON.stringify(tokenDesign),
);
ok(
	"the summary counts the whole project",
	/4 sets · 8 cards/.test(
		await p.locator("[data-testid=project-summary]").innerText(),
	),
);
await shot("project-overview");

// Missing files lead to the cards in Data, filtered.
await setRow("heroes").locator("button.num.miss").click();
ok("missing files open Data", (await stage()) === "data", await hash());
ok(
	"on the set and the first card that names the file",
	/^#\/data\/heroes\/h2/.test(await hash()),
	await hash(),
);
const filter = await p.locator(".tools .filter").inputValue();
ok(
	"with the grid filtered to that file",
	filter === "art:art/missing.svg",
	filter,
);
ok(
	"the grid shows the two cards",
	(await p.evaluate(
		() =>
			document
				.querySelector("[data-testid=data-grid]")
				.getAttribute("aria-rowcount") - 1,
	)) === 2,
);
await p.keyboard.press("1");
await setRow("heroes").locator("button.num.empty").click();
ok(
	"empty values open Data filtered to the empty cells",
	(await p.locator(".tools .filter").inputValue()) === "name:" &&
		/^#\/data\/heroes\/h3/.test(await hash()),
	await hash(),
);
await p.keyboard.press("1");

// Selecting a set makes it the place.
await setRow("tokens").click();
ok(
	"a selected set becomes the place",
	/^#\/project\/tokens/.test(await hash()),
	await hash(),
);
ok(
	"its detail is shown",
	(await p.locator("[data-testid=project-detail] h2").innerText()) === "tokens",
);
await p.locator("[data-testid=project-table]").focus();
await p.keyboard.press("ArrowUp");
ok(
	"arrow keys move through the rows, designs too",
	/Token/.test(await p.locator("[data-testid=project-detail] h2").innerText()),
);
await p.keyboard.press("ArrowUp");
ok(
	"and sets",
	/villains/.test(
		await p.locator("[data-testid=project-detail] h2").innerText(),
	),
);
ok(
	"a stale approval is counted",
	(await p.locator("[data-testid=project-qa-stale] .where").innerText()) ===
		"1",
);
await p.keyboard.press("ArrowUp");
ok(
	"the review counts link to Data",
	await p.locator("[data-testid=project-qa-unreviewed]").isEnabled(),
);
await p.locator("[data-testid=project-qa-unreviewed]").click();
ok(
	"unreviewed cards open in Data with the review filter",
	(await stage()) === "data" && /^#\/data\/heroes/.test(await hash()),
);
await p.keyboard.press("1");

// A card check in the background finds what only the cards show.
await setRow("heroes").click();
const before = (await cells("heroes"))[4];
await p.locator("[data-testid=project-detail-check]").click();
ok(
	"the card check runs and ends",
	await until(
		() =>
			document
				.querySelector('[data-testid=project-row-set][data-set="heroes"]')
				?.textContent.includes("checked"),
		15000,
	),
);
hc = await cells("heroes");
ok(
	"it adds the text that does not fit",
	Number(hc[4]) > Number(before === "–" ? 0 : before),
	`${before} -> ${hc[4]}`,
);
// Checking another set keeps each problem with its own set.
const summary = () => p.locator("[data-testid=project-summary]").innerText();
const afterOne = await summary();
await setRow("villains").click();
await p.locator("[data-testid=project-detail-check]").click();
await until(
	() =>
		document
			.querySelector('[data-testid=project-row-set][data-set="villains"]')
			?.textContent.includes("checked"),
	15000,
);
ok(
	"a second card check does not count the first set's problems again",
	(await summary()) === afterOne &&
		JSON.stringify(await cells("heroes")) === JSON.stringify(hc),
	`${afterOne} -> ${await summary()}`,
);
await setRow("heroes").click();
const problem = p
	.locator("[data-testid=project-detail] [data-testid=project-problem]")
	.filter({ hasText: /fit/i })
	.first();
ok("the problem is listed in the detail", (await problem.count()) === 1);
await problem.click();
ok(
	"a problem opens Design on its card",
	(await stage()) === "design" && /^#\/design\/heroes\/h2/.test(await hash()),
	await hash(),
);
await p.keyboard.press("1");

// Filter and "to do only".
await p.fill("[data-testid=project-filter]", "token");
let shown = await p
	.locator("[data-testid=project-row-set]")
	.evaluateAll((els) => els.map((e) => e.dataset.set));
ok(
	"the filter finds sets by design name",
	JSON.stringify(shown) === JSON.stringify(["tokens", "loose"]),
	JSON.stringify(shown),
);
await p.fill("[data-testid=project-filter]", "vill");
shown = await p
	.locator("[data-testid=project-row-set]")
	.evaluateAll((els) => els.map((e) => e.dataset.set));
ok(
	"and by set name",
	JSON.stringify(shown) === JSON.stringify(["villains"]),
	JSON.stringify(shown),
);
await p.fill("[data-testid=project-filter]", "");
await p
	.locator(
		'[data-testid=project-row-design][data-design="designs/hero.design.json"] .fold',
	)
	.click();
ok("a design folds", (await setRow("heroes").count()) === 0);
await p
	.locator(
		'[data-testid=project-row-design][data-design="designs/hero.design.json"] .fold',
	)
	.click();

// ------------------------------------------------------------ stats

await p.click("[data-testid=project-section-stats]");
ok(
	"the stats show",
	await p.locator("[data-testid=project-stats]").isVisible(),
);
const unused = await p.locator("[data-testid=project-unused]").allInnerTexts();
ok(
	"an image no file names is listed as unused",
	unused.some((t) => t.includes("art/unused.svg")) &&
		!unused.some((t) => t.includes("art/1.svg")),
	JSON.stringify(unused),
);
await p
	.locator(
		'[data-testid=project-stats-design][data-design="designs/hero.design.json"] [data-testid=project-measure]',
	)
	.click();
ok(
	"the render cost of a design is measured",
	await until(
		() =>
			/\d+ ms|<1 ms|\d s/.test(
				document.querySelector(
					'[data-testid=project-stats-design][data-design="designs/hero.design.json"] .cost',
				)?.textContent ?? "",
			),
		15000,
	),
);
ok(
	"the total render time counts the measured design",
	/ms|s/.test(
		await p.locator("[data-testid=project-render-total]").innerText(),
	),
);
await p.click("[data-testid=project-measure-all]");
ok(
	"Measure all measures every design",
	await until(
		() =>
			!document.querySelector("[data-testid=project-measure-progress]") &&
			[
				...document.querySelectorAll(
					"[data-testid=project-stats-design] .cost",
				),
			].filter((c) => /ms|s/.test(c.textContent)).length >= 4,
		20000,
	),
);
await shot("project-stats");

// ------------------------------------------------------------ settings

await p.click("[data-testid=project-section-settings]");
ok(
	"the settings show",
	await p.locator("[data-testid=project-settings]").isVisible(),
);
await p.fill("[data-testid=setting-name]", "Todo renamed");
await p.press("[data-testid=setting-name]", "Tab");
let m = await manifest((d) => d.name === "Todo renamed");
ok("the name is saved", m?.name === "Todo renamed");
ok(
	"unknown keys stay",
	m?.["x-custom"]?.keep?.[1] === 2 && m?.sets?.[0]?.["x-note"] === "keep me",
	JSON.stringify(m),
);
await blur();
await p.keyboard.press("Control+z");
m = await manifest((d) => d.name === "Todo");
ok("Ctrl+Z undoes a settings change", m?.name === "Todo");
await p.keyboard.press("Control+Shift+z");
m = await manifest((d) => d.name === "Todo renamed");
ok("Ctrl+Shift+Z redoes it", m?.name === "Todo renamed");

await p.fill("[data-testid=setting-utc_offset]", "99");
await p.press("[data-testid=setting-utc_offset]", "Enter");
ok(
	"an offset out of range is refused",
	await p.locator(".ferr").filter({ hasText: "14 or less" }).isVisible(),
);
await p.fill("[data-testid=setting-utc_offset]", "0x5");
await p.press("[data-testid=setting-utc_offset]", "Enter");
ok(
	"an offset in hex is refused",
	await p.locator(".ferr").filter({ hasText: "Enter a number" }).isVisible(),
);
await p.fill("[data-testid=setting-utc_offset]", "5.5");
await p.press("[data-testid=setting-utc_offset]", "Enter");
m = await manifest((d) => d.utc_offset === 5.5);
ok("a valid offset is saved", m?.utc_offset === 5.5);

await p.locator("[data-testid=setting-discover]").uncheck();
m = await manifest((d) => d.discover === false);
ok("set discovery can be turned off", m?.discover === false);
await p.locator("[data-testid=setting-discover]").check();
m = await manifest((d) => !("discover" in d));
ok("and on again (the key goes, true is the default)", m && !("discover" in m));

const heroSet = p.locator('[data-testid=settings-set][data-index="0"]');
await heroSet.locator("[data-testid=settings-set-more]").click();
const detail = p.locator("[data-testid=settings-set-detail]").first();
await detail.locator('[data-testid="setting-sets.0.canvas.width"]').fill("600");
await detail
	.locator('[data-testid="setting-sets.0.canvas.width"]')
	.press("Enter");
m = await manifest((d) => d.sets[0].canvas?.width === 600);
ok(
	"a set's canvas width is saved",
	m?.sets[0].canvas.width === 600 && m.sets[0]["x-note"] === "keep me",
);
await detail.locator('[data-testid="setting-sets.0.canvas.width"]').fill("");
await detail
	.locator('[data-testid="setting-sets.0.canvas.width"]')
	.press("Enter");
m = await manifest((d) => !d.sets[0].canvas);
ok("an emptied canvas goes", m && !m.sets[0].canvas);
await detail.locator("[data-testid=settings-param-cost]").fill("12");
await detail.locator("[data-testid=settings-param-cost]").press("Enter");
ok(
	"a param default out of range is refused",
	await detail.locator(".ferr").filter({ hasText: "9 or less" }).isVisible(),
);
await detail.locator("[data-testid=settings-param-cost]").fill("3");
await detail.locator("[data-testid=settings-param-cost]").press("Enter");
m = await manifest((d) => d.sets[0].params?.cost === 3);
ok(
	"a param default for the set is saved as a number",
	m?.sets[0].params.cost === 3,
);
ok(
	"the placeholder is the design's default, not the set's",
	(await detail
		.locator("[data-testid=settings-param-cost]")
		.getAttribute("placeholder")) === "0",
);
await detail.locator("[data-testid=settings-sheet]").check();
m = await manifest((d) => d.sets[0].sheet);
ok(
	"a deck sheet is added",
	m?.sets[0].sheet?.cols === 3 && m.sets[0].sheet.rows === 3,
);
await detail.locator('[data-testid="setting-sets.0.sheet.cols"]').fill("");
await detail
	.locator('[data-testid="setting-sets.0.sheet.cols"]')
	.press("Enter");
ok(
	"sheet columns cannot be left empty",
	await detail.locator(".ferr").filter({ hasText: "Needed" }).isVisible(),
);
await shot("project-settings");

const nSets = (await manifest((d) => d.sets.length === 3)).sets.length;
await p.click("[data-testid=settings-add-set]");
m = await manifest((d) => d.sets.length === nSets + 1);
ok(
	"a set is added with a free name",
	m?.sets.at(-1).name === "set" &&
		m.sets.at(-1).design === "designs/hero.design.json",
	JSON.stringify(m?.sets.at(-1)),
);
await p
	.locator(
		`[data-testid=settings-set][data-index="${nSets}"] [data-testid=settings-set-remove]`,
	)
	.click();
m = await manifest((d) => d.sets.length === nSets);
ok("and removed", m?.sets.length === nSets);
const found = p.locator("[data-testid=settings-found]");
ok(
	"a set found by its file ending is offered",
	(await found.count()) === 1 && /loose/.test(await found.innerText()),
);
await found.locator("button").click();
m = await manifest((d) => d.sets.some((s) => s.name === "loose"));
ok(
	"and can be listed in yoshida.json",
	m?.sets.at(-1).cards === "cards/loose.cards.json",
);
await p
	.locator('[data-testid=settings-set][data-index="3"] button[title="Move up"]')
	.click();
m = await manifest((d) => d.sets[2].name === "loose");
ok(
	"a set moves up",
	m?.sets[2].name === "loose" && m.sets[3].name === "tokens",
);

// Renaming a set renames the backs that name it.
const villainSet = p.locator('[data-testid=settings-set][data-index="1"]');
await villainSet.locator("[data-testid=settings-set-more]").click();
await p
	.locator("[data-testid=settings-set-detail]")
	.nth(1)
	.locator('[aria-label="Back set"]')
	.click();
await p.getByRole("option", { name: "heroes", exact: true }).click();
m = await manifest((d) => d.sets[1].back === "heroes");
ok("a back set is chosen", m?.sets[1].back === "heroes");
const heroName = heroSet.locator("[data-testid=settings-set-name]");
await heroName.fill("heroes2");
await heroName.press("Enter");
m = await manifest((d) => d.sets[0].name === "heroes2");
ok(
	"renaming the set renames the back that names it",
	m?.sets[1].back === "heroes2",
	JSON.stringify(m?.sets[1]),
);
await heroName.fill("heroes");
await heroName.press("Enter");
m = await manifest((d) => d.sets[0].name === "heroes");
ok("and back again", m?.sets[1].back === "heroes");

// The reviewer name is the browser's, not the project's.
await p.click("[data-testid=open-user-settings]");
await p.fill("[data-testid=setting-reviewer]", "Rin");
await p.press("[data-testid=setting-reviewer]", "Tab");
ok(
	"the reviewer name is kept in this browser",
	(await p.evaluate(() => localStorage.getItem("yoshida.reviewer"))) === "Rin",
);
await p.keyboard.press("Escape");
ok(
	"Esc closes the settings window",
	(await p.locator("[data-testid=settings-window]").count()) === 0,
);

// The selected section is remembered across stages.
await p.keyboard.press("2");
await p.keyboard.press("1");
ok(
	"the section is kept across stages",
	await p.locator("[data-testid=project-settings]").isVisible(),
);

// ------------------------------------------------------------ a broken manifest is never rewritten

const broken = '{ "format": 1, "name": "Broken", "sets": [ ';
await openZip("broken-test", { ...project, "yoshida.json": broken }, false);
await p.keyboard.press("1");
await p.click("[data-testid=project-section-settings]");
ok(
	"a manifest that is not JSON locks the settings",
	await p.locator("[data-testid=settings-locked]").isVisible(),
);
ok(
	"its fields cannot be changed",
	await p.locator("[data-testid=setting-name]").isDisabled(),
);
await p.click("[data-testid=project-section-overview]");
ok(
	"the overview still opens",
	await p.locator("[data-testid=project-table]").isVisible(),
);
await p.click("[data-testid=project-section-settings]");
await p.locator("[data-testid=settings-locked] button").click();
ok("Open in JSON shows the file", (await stage()) === "design");

// A key given twice, or bytes that are not UTF-8, would change on a rewrite.
const twice = '{ "format": 1, "name": "One", "name": "Two" }\n';
await openZip("twice-test", { ...project, "yoshida.json": twice }, false);
await p.keyboard.press("1");
await p.click("[data-testid=project-section-settings]");
ok(
	"a manifest with a key given twice locks the settings",
	(await p.locator("[data-testid=settings-locked]").isVisible()) &&
		(await p.locator("[data-testid=setting-name]").isDisabled()),
);
const latin1 = new Uint8Array([
	...new TextEncoder().encode('{ "format": 1, "name": "Caf'),
	0xe9,
	...new TextEncoder().encode('" }\n'),
]);
await openZip("latin1-test", { ...project, "yoshida.json": latin1 }, false);
await p.keyboard.press("1");
await p.click("[data-testid=project-section-settings]");
ok(
	"a manifest that is not UTF-8 locks the settings",
	(await p.locator("[data-testid=settings-locked]").isVisible()) &&
		(await p.locator("[data-testid=setting-name]").isDisabled()),
);

// A change that makes yoshida.json is undone by removing it again.
const { "yoshida.json": _, ...noManifest } = project;
await openZip("nomanifest-test", noManifest, false);
await p.keyboard.press("1");
await p.click("[data-testid=project-section-settings]");
await p.fill("[data-testid=setting-name]", "Named");
await p.press("[data-testid=setting-name]", "Tab");
m = await manifest((d) => d.name === "Named");
ok("a change makes yoshida.json", m?.name === "Named");
await blur();
await p.keyboard.press("Control+z");
let gone = false;
for (let i = 0; i < 30 && !gone; i++) {
	await p.waitForTimeout(200);
	gone = (await stored("yoshida.json")) === null;
}
ok("undoing it removes the file, not leaves it empty", gone);

// A design too large to draw shows "failed", not a time.
await openZip("huge-test", {
	"designs/h.design.json": {
		...project["designs/token.design.json"],
		name: "Huge",
		canvas: { width: 16000, height: 16000, background: "#FF0000" },
	},
});
await p.keyboard.press("1");
await p.click("[data-testid=project-section-stats]");
await p.click("[data-testid=project-measure-all]");
await until(
	() => !document.querySelector("[data-testid=project-measure-progress]"),
	60000,
);
ok(
	"a render that draws nothing is shown as failed",
	(await p.locator("[data-testid=project-measure-failed]").count()) === 1,
	await p.locator("[data-testid=project-stats-design]").first().innerText(),
);

// ------------------------------------------------------------ dark theme

await p.emulateMedia({ colorScheme: "dark" });
await openZip("todo-test", project);
await p.keyboard.press("1");
await p.click("[data-testid=project-section-overview]");
await setRow("heroes").click();
await shot("project-dark");
await p.emulateMedia({ colorScheme: "light" });

// ------------------------------------------------------------ 100 sets with 2,000 cards

const big = { "yoshida.json": { format: 1, name: "Big", sets: [] } };
for (let d = 0; d < 25; d++) {
	const params = {};
	for (let k = 0; k < 20; k++)
		params[`p${k}`] = { type: k % 5 ? "text" : "image", default: "" };
	big[`designs/d${d}.design.json`] = {
		format: 1,
		name: `Design ${d}`,
		canvas: { width: 100, height: 140, background: "#FFFFFF" },
		params,
		layers: [{ id: "t", type: "text", text: "{p1}", at: { x: 5, y: 20 } }],
	};
}
for (let s = 0; s < 100; s++) {
	const cards = [];
	for (let c = 0; c < 20; c++) {
		const card = { id: `c${s}-${c}` };
		for (let k = 0; k < 20; k++) card[`p${k}`] = c % 9 ? `v${k}` : "";
		cards.push(card);
	}
	big[`cards/s${s}.cards.json`] = {
		format: 1,
		design: `designs/d${s % 25}.design.json`,
		cards,
	};
	big["yoshida.json"].sets.push({
		name: `s${s}`,
		design: `designs/d${s % 25}.design.json`,
		cards: `cards/s${s}.cards.json`,
	});
}
await openZip("big-test", big);
await p.keyboard.press("2");
await p.waitForTimeout(200);
let t0 = Date.now();
await p.keyboard.press("1");
await p.click("[data-testid=project-section-overview]");
await p.locator('[data-testid=project-row-set][data-set="s99"]').waitFor();
const openMs = Date.now() - t0;
ok(
	"100 sets and 2,000 cards: the overview opens quickly",
	openMs < 2000,
	`${openMs} ms`,
);
ok(
	"the JSON view left open does not write a file of the last project into this one",
	(await stored("designs/hero.design.json")) === null,
);
const nRows = await p.locator("[data-testid=project-row-set]").count();
ok(
	"all 100 sets are listed",
	nRows === 100,
	`${nRows} ${(await p.locator("[data-testid=project-row-set]").evaluateAll((els) => els.map((e) => e.dataset.set))).filter((n) => !/^s\d+$/.test(n))}`,
);
t0 = Date.now();
await p.fill("[data-testid=project-filter]", "s4");
await until(
	() =>
		document.querySelectorAll("[data-testid=project-row-set]").length === 11,
	3000,
);
ok("filtering 100 sets", Date.now() - t0 < 800, `${Date.now() - t0} ms`);
await p.fill("[data-testid=project-filter]", "");
t0 = Date.now();
await p.locator('[data-testid=project-row-set][data-set="s50"]').click();
ok("selecting a set", Date.now() - t0 < 800, `${Date.now() - t0} ms`);
await shot("project-big");
t0 = Date.now();
await p.click("[data-testid=project-section-stats]");
await p.locator("[data-testid=project-stats-design]").first().waitFor();
ok(
	"the stats of 2,000 cards open quickly",
	Date.now() - t0 < 2000,
	`${Date.now() - t0} ms`,
);
await p.click("[data-testid=project-section-settings]");
t0 = Date.now();
await p.locator('[data-testid=settings-set][data-index="99"]').waitFor();
ok(
	"the settings list 100 sets quickly",
	Date.now() - t0 < 2000,
	`${Date.now() - t0} ms`,
);
await p.click("[data-testid=project-section-overview]");

// Checking every set runs in the background: the page answers meanwhile.
await p.click("[data-testid=project-check-all]");
ok(
	"Check all cards shows its progress",
	await until(
		() => !!document.querySelector("[data-testid=project-check-progress]"),
		3000,
	),
);
t0 = Date.now();
await p.fill("[data-testid=project-filter]", "s7");
const typeMs = Date.now() - t0;
ok("the page answers while the check runs", typeMs < 800, `${typeMs} ms`);
await p.fill("[data-testid=project-filter]", "");
await p
	.locator("[data-testid=stage-project] .bar button:has-text('Stop')")
	.click();
ok(
	"Stop ends the check",
	await until(
		() => !document.querySelector("[data-testid=project-check-progress]"),
		10000,
	),
);

ok("no page errors", errors.length === 0, errors.join(" | "));
await b.close();
if (failed) {
	console.log(`${failed} failed`);
	process.exit(1);
}
