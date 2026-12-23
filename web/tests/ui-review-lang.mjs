// Review in the project's languages: the language the grid shows and marks,
// all of them side by side in the large view, each with its own review and
// comments, and the toolbar's set picker.
//
//   node tests/ui-review-lang.mjs [http://localhost:4173/]
import { mkdirSync } from "node:fs";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = process.env.SHOTS ?? "../design-mockups/shell";
mkdirSync(shots, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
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
// Every render asked of the worker, by language ("" is the source).
await ctx.addInitScript(() => {
	window.asked = [];
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (m, ...rest) {
		const s = m?.op === "render" ? m : m?.req?.op === "render" ? m.req : null;
		if (s) window.asked.push({ ...s.args });
		return post.call(this, m, ...rest);
	};
});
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
const id = (t) => p.locator(`[data-testid=${t}]`);

const enc = (o) => new TextEncoder().encode(JSON.stringify(o, null, 2));
const design = (name) => ({
	format: 1,
	name,
	canvas: { width: 750, height: 1050, background: "#F4EAD7" },
	params: { title: { type: "text", default: "" } },
	layers: [
		{ id: "t", type: "text", text: "{title}", at: { x: 40, y: 50 }, size: 90 },
	],
});
const strings = (lang, title) => ({
	format: 1,
	lang,
	cards: { "cards/drinks.cards.json": { a: { title } } },
	designs: {},
});
const files = {
	"yoshida.json": {
		format: 1,
		name: "Tongues",
		languages: { source: "en", targets: ["de", "fr"] },
		sets: [
			{
				name: "drinks",
				design: "designs/drink.design.json",
				cards: "cards/drinks.cards.json",
			},
			{
				name: "more",
				group: "Extra",
				design: "designs/other.design.json",
				cards: "cards/more.cards.json",
			},
		],
	},
	"designs/drink.design.json": design("Drink"),
	"designs/other.design.json": design("Other"),
	"cards/drinks.cards.json": {
		format: 1,
		cards: [
			{ id: "a", title: "Apple" },
			{ id: "b", title: "Pear" },
		],
	},
	"cards/more.cards.json": { format: 1, cards: [{ id: "m", title: "More" }] },
	"lang/de.strings.json": strings("de", "Apfel"),
	"lang/fr.strings.json": strings("fr", "Pomme"),
};

await p.goto(base);
await rendered();
await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
const zip = {};
for (const [k, v] of Object.entries(files)) zip[`tongues/${k}`] = enc(v);
await (await chooser).setFiles({
	name: "tongues.yoshida",
	mimeType: "application/zip",
	buffer: Buffer.from(zipSync(zip)),
});
await rendered();
await p.waitForTimeout(500);

// ------------------------------------------------------------ the set picker
const picker = id("set-picker");
const pickerText = async () =>
	(await picker.innerText()).replace(/\s+/g, " ").trim();
ok(
	"the set picker counts the sets",
	/1 \/ 2 drink/.test(await pickerText()),
	await pickerText(),
);
await p.click('[title="Next set"]');
ok(
	"› goes to the next set",
	await eventually(async () => /2 \/ 2/.test(await pickerText())),
	await pickerText(),
);
ok("and stops at the last", await p.locator('[title="Next set"]').isDisabled());
await p.click('[title="Previous set"]');
await eventually(async () => /1 \/ 2/.test(await pickerText()));
await picker.click();
const rows = p.locator(".pop [role=option]");
ok("two sets listed", (await rows.count()) === 2);
ok(
	"a row names the set, its design and its cards",
	/drinks\s+Drink · 2 cards/.test(await rows.first().innerText()),
	await rows.first().innerText(),
);
ok(
	"the cards file is in the tooltip",
	/cards\/drinks\.cards\.json/.test(await rows.first().getAttribute("title")),
);
const head = p.locator(".pop button[aria-expanded]", { hasText: "Extra" });
await head.click();
ok(
	"a group folds",
	(await rows.count()) === 1 &&
		(await head.getAttribute("aria-expanded")) === "false",
);
await p.keyboard.press("Escape");
await picker.click();
ok("and stays folded", (await rows.count()) === 1);
await p.locator(".pop input[type=search]").fill("other");
ok(
	"a search looks into folded groups",
	(await rows.count()) === 1 && /more/.test(await rows.first().innerText()),
);
await p.keyboard.press("ArrowDown");
await p.keyboard.press("Enter");
ok(
	"Enter picks the row",
	await eventually(async () => /2 \/ 2 more/.test(await pickerText())),
	await pickerText(),
);
await p.click('[title="Previous set"]');
await eventually(async () => /1 \/ 2/.test(await pickerText()));

// ------------------------------------------------------------ the grid in a language
await p.keyboard.press("5");
await id("stage-review").waitFor();
const thumbs = id("review-thumb");
const allDrawn = () =>
	eventually(
		async () =>
			(await p
				.locator("[data-testid=review-thumb][data-rendered=true]")
				.count()) === 3,
		20000,
	);
ok("the proxies are drawn", await allDrawn());
const pic = () => thumbs.first().locator("img").getAttribute("src");
const source = await pic();
await p.evaluate(() => window.asked.splice(0));
await p.locator("[data-testid=review-lang] button").click();
await p.locator('[role=option]:has-text("de")').click();
ok(
	"the proxies are drawn again in German",
	await eventually(async () => (await allDrawn()) && (await pic()) !== source),
);
ok(
	"asked for in German only",
	(await p.evaluate(
		() =>
			window.asked.filter(
				(a) =>
					a.format === "rgba" && a.lang !== "de" && a.scale < 0.6 && !a.layout,
			).length,
	)) === 0,
);
await thumbs.first().click();
await p.keyboard.press("a");
const status = (i) => thumbs.nth(i).getAttribute("data-status");
ok(
	"A approves in German",
	await eventually(async () => (await status(0)) === "approved"),
);
ok(
	"the diff is not offered in German",
	await id("review-view-diff").isDisabled(),
);
await p.screenshot({ path: `${shots}/review-lang-grid.png` });
await p.locator("[data-testid=review-lang] button").click();
await p.locator('[role=option]:has-text("en")').click();
ok(
	"the source is still unreviewed",
	await eventually(async () => (await status(0)) === "unreviewed"),
);

// ------------------------------------------------------------ all languages in the large view
await p.evaluate(() => document.activeElement?.blur());
await p.keyboard.press("Enter");
const tile = (c) => p.locator(`[data-testid=review-lang-tile][data-lang=${c}]`);
await tile("fr").waitFor();
ok("one tile per language", (await id("review-lang-tile").count()) === 3);
ok(
	"all are drawn",
	await eventually(
		async () =>
			(await p
				.locator("[data-testid=review-lang-tile][data-rendered=true]")
				.count()) === 3,
		20000,
	),
);
const boxes = [];
for (const c of ["en", "de", "fr"]) boxes.push(await tile(c).boundingBox());
ok(
	"side by side",
	boxes[0].y === boxes[2].y &&
		boxes[0].x < boxes[1].x &&
		boxes[1].x < boxes[2].x,
);
ok("German shows its approval", /Approved/.test(await tile("de").innerText()));
await tile("fr").getByRole("button", { name: "Needs changes" }).click();
ok(
	"French is marked",
	await eventually(async () =>
		/Needs changes/.test(await tile("fr").locator(".qa").innerText()),
	),
);
ok(
	"the others are not",
	/Unreviewed/.test(await tile("en").locator(".qa").innerText()) &&
		/Approved/.test(await tile("de").locator(".qa").innerText()),
);
ok(
	"and French is the language picked",
	/fr/.test(await p.locator("[data-testid=review-lang] button").innerText()),
);
await tile("de").getByLabel("New comment").fill("Zu kurz");
await p.keyboard.press("Enter");
ok(
	"a comment is German's",
	await eventually(
		async () =>
			(await tile("de").getByLabel("Comment 1", { exact: true }).count()) === 1,
	),
);
ok(
	"and nobody else's",
	(await tile("fr").getByLabel("Comment 1", { exact: true }).count()) === 0 &&
		(await tile("en").getByLabel("Comment 1", { exact: true }).count()) === 0,
);
await p.screenshot({ path: `${shots}/review-lang-large.png` });
await p.evaluate(() => document.activeElement?.blur());
await p.keyboard.press("l");
ok(
	"L goes to the next language",
	/en/.test(await p.locator("[data-testid=review-lang] button").innerText()),
);
await p.keyboard.press("j");
ok(
	"J steps the card",
	await eventually(
		async () => (await id("review-current").innerText()) === "b",
	),
);
ok(
	"whose tiles have no comment",
	(await p.getByLabel("Comment 1", { exact: true }).count()) === 0,
);
await p.setViewportSize({ width: 860, height: 700 });
await p.waitForTimeout(800);
await p.screenshot({ path: `${shots}/review-lang-narrow.png` });
await p.setViewportSize({ width: 1366, height: 768 });
await p.keyboard.press("Escape");
ok(
	"Esc is back to the grid",
	await eventually(async () => (await thumbs.count()) === 3),
);

ok("no page errors", errors.length === 0, errors.join(" | "));
await b.close();
process.exit(failed ? 1 : 0);
