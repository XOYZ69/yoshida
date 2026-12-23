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
ok("the diff is offered in German", await id("review-view-diff").isEnabled());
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

// ------------------------------------------------------------ pins of a language
const langButton = p.locator("[data-testid=review-lang] button");
const choose = async (c) => {
	await langButton.click();
	await p.locator(`[role=option]:has-text("${c}")`).click();
};
const blur = () => p.evaluate(() => document.activeElement?.blur());
const panel = p.locator("[data-testid=stage-review] aside.right");
const pins = id("review-pin");
await choose("de");
await thumbs.first().click();
await panel.locator("[data-rendered=true]").waitFor();
await blur();
await p.keyboard.press("p");
await id("review-pin-catch").waitFor();
await p.keyboard.press("Escape");
ok(
	"P waits for a click, Esc cancels",
	(await id("review-pin-catch").count()) === 0 && (await thumbs.count()) === 3,
);
await p.keyboard.press("p");
/** Clicks the card at a share of its width and height. */
const placeAt = async (fx, fy) => {
	const at = await id("review-pin-catch").boundingBox();
	await p.mouse.click(at.x + at.width * fx, at.y + at.height * fy);
};
await placeAt(0.5, 0.25);
ok(
	"a click pins German's comment",
	await eventually(async () => (await pins.count()) === 1),
);
await blur();
/** Where the pin is, as shares of the card's picture. */
const pinShare = async (within) => {
	const a = await within.locator("[data-testid=review-pin]").boundingBox();
	const c = await within.locator("canvas").boundingBox();
	return [
		(a.x + a.width / 2 - c.x) / c.width,
		(a.y + a.height / 2 - c.y) / c.height,
	];
};
const near = ([x, y], fx, fy) =>
	Math.abs(x - fx) < 0.02 && Math.abs(y - fy) < 0.02;
ok("where it was clicked", near(await pinShare(panel), 0.5, 0.25));
await p.screenshot({ path: `${shots}/review-lang-pin.png` });
await choose("en");
ok(
	"English does not have it",
	await eventually(async () => (await pins.count()) === 0),
);
await blur();
await p.keyboard.press("Enter");
await tile("de").locator("[data-testid=review-pin]").waitFor();
ok("only German's tile has it in the large view", (await pins.count()) === 1);
ok("at the same spot", near(await pinShare(tile("de")), 0.5, 0.25));
await tile("en").getByLabel("New comment").fill("Too big");
await p.keyboard.press("Enter");
await tile("en").getByRole("button", { name: "Pin", exact: true }).click();
ok(
	"only the language pinned waits for the click",
	(await id("review-pin-catch").count()) === 1 &&
		(await tile("en").locator("[data-testid=review-pin-catch]").count()) === 1,
);
await placeAt(0.25, 0.75);
ok(
	"the source is pinned in Review too",
	await eventually(
		async () =>
			(await tile("en").locator("[data-testid=review-pin]").count()) === 1,
	),
);
ok("where it was clicked too", near(await pinShare(tile("en")), 0.25, 0.75));
await p.screenshot({ path: `${shots}/review-lang-pins-large.png` });
await tile("de").getByRole("button", { name: "Resolve", exact: true }).click();

// ------------------------------------------------------------ before and after in a language
ok(
	"German is approved again",
	await eventually(async () =>
		/Approved/.test(await tile("de").locator(".qa").innerText()),
	),
);
await blur();
await p.waitForFunction(
	() =>
		!/keeping/.test(
			document.querySelector("[data-testid=review-summary]")?.textContent ?? "",
		),
);
await p.keyboard.press("4");
await id("stage-translate").waitFor();
await p.locator("[data-testid=strings-row]", { hasText: "Apple" }).click();
const text = p.getByLabel("String in de");
await text.fill("Birne");
await text.press("Tab");
await p.waitForTimeout(500);
await blur();
await p.keyboard.press("5");
await id("stage-review").waitFor();
await p.keyboard.press("g");
ok(
	"the language stays the one picked",
	/de/.test(await langButton.innerText()),
);
await choose("en");
ok(
	"English is as it was",
	await eventually(async () => (await status(0)) === "needs-changes"),
	await status(0),
);
await choose("de");
ok(
	"German changed since its approval",
	await eventually(async () => (await status(0)) === "stale"),
	await status(0),
);
await thumbs.first().click();
await blur();
await p.keyboard.press("d");
const diff = id("review-diff");
const ready = () =>
	eventually(
		async () => (await diff.getAttribute("data-state")) === "ready",
		20000,
	);
ok("the before and after of German is ready", await ready());
ok(
	"pixels changed",
	/pixels changed/.test(await id("review-diff-summary").innerText()),
);
const reasons = await id("review-diff-why").innerText();
ok(
	"it names the translation that changed, and nothing else",
	/Translations changed/.test(reasons) &&
		/title\s*"Apfel" → "Birne"/.test(reasons) &&
		!/Card values changed|design changed/.test(reasons),
	reasons,
);
await p.screenshot({ path: `${shots}/review-lang-diff.png` });
await p.keyboard.press("l");
ok(
	"French, never approved, says it has no approval",
	await eventually(async () => (await id("review-diff-none").count()) === 1),
);
await p.keyboard.press("Shift+L");
ok("and German is compared again", await ready());

// ------------------------------------------------------------ the Card picker follows the language
await p.keyboard.press("2");
const card = p.locator('.picker[aria-label="Card shown in the preview"]');
await card.waitFor();
ok(
	"the Card picker has German's status and names it",
	/Changed since approval/.test(
		await card.locator(".qa").getAttribute("title"),
	) && (await id("card-picker-lang").innerText()) === "de",
	await card.innerText(),
);
ok(
	"German's pins are not on the source card in Design",
	(await p.locator(".design-stage button.pin").count()) === 1,
);
await p.screenshot({ path: `${shots}/review-lang-picker.png` });
await p.keyboard.press("5");
await choose("en");
await blur();
await p.keyboard.press("2");
ok(
	"back in the source it has the source's",
	await eventually(
		async () =>
			(await id("card-picker-lang").count()) === 0 &&
			/Needs changes/.test(await card.locator(".qa").getAttribute("title")),
	),
);

ok("no page errors", errors.length === 0, errors.join(" | "));
await b.close();
process.exit(failed ? 1 : 0);
