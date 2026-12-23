// The language check: one list of every card and language whose text does not
// fit, is much smaller or misses strings, from Review and from Translate; its
// filters, progress and Stop, the rows that lead to a card in a language, and
// what an edit leaves of it.
//
//   node tests/ui-lang-check.mjs [http://localhost:4173/]
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
await ctx.route("**/api/capabilities", (r) =>
	r.fulfill({ status: 404, body: "" }),
);
// The language checks asked of any worker, and a way to hold their answers.
await ctx.addInitScript(() => {
	window.asked = [];
	window.workers = new Set();
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (m, ...rest) {
		if (m?.op === "langs") {
			window.asked.push(m.args);
			window.workers.add(this);
			if (window.slow)
				return setTimeout(() => post.call(this, m, ...rest), window.slow);
		}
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
const eventually = async (fn, timeout = 10000) => {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		if (await fn()) return true;
		await p.waitForTimeout(100);
	}
	return false;
};
const rendered = () =>
	p.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);
const id = (t) => p.locator(`[data-testid=${t}]`);
const enc = (o) => new TextEncoder().encode(JSON.stringify(o, null, 2));

const N = 60;
const cards = [
	{ id: "fine", title: "Ei" },
	{ id: "small", title: "Ei" },
	{ id: "over", title: "Ei" },
	{ id: "none", title: "Ei" },
	{ id: "both", title: "W".repeat(80) },
];
const files = {
	"yoshida.json": {
		format: 1,
		name: "Fit",
		languages: { source: "de", targets: ["en", "fr"] },
		sets: [
			{ name: "one", design: "d.design.json", cards: "one.cards.json" },
			{ name: "many", design: "d.design.json", cards: "many.cards.json" },
		],
	},
	"d.design.json": {
		format: 1,
		name: "d",
		canvas: { width: 200, height: 60, background: "#ffffff" },
		params: { title: { type: "text", default: "" } },
		layers: [
			{
				id: "t",
				type: "text",
				text: "{title}",
				at: { x: 0, y: 0 },
				size: 20,
				max_width: 100,
				min_size: 8,
			},
		],
	},
	"one.cards.json": { format: 1, cards },
	"many.cards.json": {
		format: 1,
		cards: Array.from({ length: N }, (_, i) => ({ id: `m${i}`, title: "Ei" })),
	},
	"lang/en.strings.json": {
		format: 1,
		lang: "en",
		cards: {
			"one.cards.json": {
				fine: { title: "Egg" },
				small: { title: "One egg, boiled" },
				over: { title: "M".repeat(60) },
				both: { title: "M".repeat(80) },
			},
			"many.cards.json": Object.fromEntries(
				Array.from({ length: N }, (_, i) => [`m${i}`, { title: "Egg" }]),
			),
		},
	},
};

await p.goto(base);
await rendered();
await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
const zip = {};
for (const [k, v] of Object.entries(files)) zip[`fit/${k}`] = enc(v);
await (await chooser).setFiles({
	name: "fit.yoshida",
	mimeType: "application/zip",
	buffer: Buffer.from(zipSync(zip)),
});
await rendered();
await p.waitForTimeout(500);

const row = (card, lang) =>
	p.locator(
		`[data-testid=lang-check-row][data-card="${card}"][data-lang=${lang}]`,
	);
const total = async () =>
	Number.parseInt(await id("lang-check-sum").innerText(), 10);
const kind = (k) => id(`lang-check-kind-${k}`);
const only = async (...on) => {
	for (const k of ["overflow", "smaller", "other", "missing"])
		if (
			((await kind(k).getAttribute("aria-pressed")) === "true") !==
			on.includes(k)
		)
			await kind(k).click();
};

// ------------------------------------------------------------ from Review
await p.keyboard.press("5");
await id("stage-review").waitFor();
await id("review-lang-check").click();
await id("lang-check").waitFor();
ok(
	"missing strings are there before any check",
	// en: one card; fr: its file and all cards.
	await eventually(async () => (await total()) === 2 + cards.length + N),
	await id("lang-check-sum").innerText(),
);
ok(
	"it says that nothing was checked",
	/Not checked yet/.test(await id("lang-check-state").innerText()),
);

// ------------------------------------------------------------ progress and Stop
await p.evaluate(() => (window.slow = 150));
await id("lang-check-run").click();
ok(
	"progress in cards",
	await eventually(async () =>
		/^[1-9]\d* of 65 cards$/.test(
			await id("lang-check-progress")
				.innerText()
				.catch(() => ""),
		),
	),
);
await id("lang-check-stop").click();
ok(
	"Stop ends it at once",
	await eventually(() => id("lang-check-run").isVisible(), 1500),
);
const asked = await p.evaluate(() => window.asked.length);
ok("the cards left are not evaluated", asked < 65, String(asked));
ok("on the render workers", await p.evaluate(() => window.workers.size > 1));
await p.evaluate(() => (window.slow = 0));
await p.waitForTimeout(400);
ok(
	"stopped is not checked",
	!/^Checked\.$/.test(await id("lang-check-state").innerText()),
	await id("lang-check-state").innerText(),
);
await id("lang-check-run").click();
const checked = () =>
	eventually(
		async () =>
			(await id("lang-check-state")
				.innerText()
				.catch(() => "")) === "Checked.",
	);
ok("the check runs to its end", await checked());

// ------------------------------------------------------------ the list
await only("overflow", "smaller", "other");
ok(
	"two cards with problems in en",
	await eventually(async () => (await total()) === 2),
	await id("lang-check-list").innerText(),
);
ok(
	"text much smaller than in the source",
	/% of its size in 'de'/.test(await row("small", "en").innerText()),
	await row("small", "en").innerText(),
);
ok(
	"text that does not fit",
	/does not fit/.test(await row("over", "en").innerText()),
	await row("over", "en").innerText(),
);
ok(
	"a problem the source has too is not listed",
	(await row("both", "en").count()) === 0,
);
await only("overflow");
ok("a kind alone", (await total()) === 1);
await only("overflow", "smaller", "other", "missing");
await id("lang-check-lang-fr").click();
ok("a language alone", (await total()) === 3, String(await total()));

// ------------------------------------------------------------ to the card
await row("small", "en").click();
ok(
	"a row shows its card in Review",
	await eventually(
		async () => (await id("review-current").innerText()) === "small",
	),
);
ok(
	"in its language",
	/en/.test(await p.locator("[data-testid=review-lang]").innerText()),
);
ok("the list stays open", await id("lang-check").isVisible());
await p.keyboard.press("ArrowDown");
ok(
	"the arrow keys go on to the next",
	await eventually(
		async () => (await id("review-current").innerText()) === "over",
	),
);
ok(
	"Review counts the problems of the language",
	/\b2\b/.test(await id("review-problems-warnings").innerText()),
	await id("review-problems-warnings").innerText(),
);
// A review changes qa.json only: the check still holds.
await p
	.locator("aside.right .qa button, aside.right button", { hasText: "Approve" })
	.first()
	.click();
await p.waitForTimeout(600);
ok("a review leaves the check as it is", await checked());

await id("lang-check-translate").click();
await id("stage-translate").waitFor();
ok(
	"Open in Translate picks the card's text",
	await eventually(async () =>
		/over/.test(
			await p
				.locator("[data-testid=stage-translate] [aria-selected=true]")
				.first()
				.innerText()
				.catch(() => ""),
		),
	),
);
await row("none", "en").click();
ok(
	"a row with a missing string goes to it",
	await eventually(async () =>
		/none/.test(
			await p
				.locator(
					"[data-testid=stage-translate] tr.cur, [data-testid=stage-translate] .cur",
				)
				.first()
				.innerText()
				.catch(() => ""),
		),
	),
);

// ------------------------------------------------------------ an edit
// The window is in the way: down by its title.
const bar = await p
	.locator('.win .title:has-text("Language check")')
	.boundingBox();
await p.mouse.move(bar.x + 60, bar.y + 10);
await p.mouse.down();
await p.mouse.move(bar.x + 60, 560, { steps: 4 });
await p.mouse.up();
await p.locator("[data-testid=stage-translate] .row.cur .tgt").dblclick();
await p.keyboard.type("Egg");
await p.keyboard.press("Enter");
ok(
	"a string written leaves the list",
	await eventually(async () => (await row("none", "en").count()) === 0),
);
ok(
	"and the check is out of date",
	await eventually(async () =>
		/out of date/.test(await id("lang-check-state").innerText()),
	),
	await id("lang-check-state").innerText(),
);
await p.evaluate(() => window.asked.splice(0));
await id("lang-check-run").click();
ok("checked again", await checked());
ok(
	"in the language that changed only",
	await p.evaluate(
		() =>
			window.asked.length > 0 &&
			window.asked.every((a) => a.langs.join() === "en"),
	),
);
await p.locator("[data-testid=lang-check-list]").focus();
await p.keyboard.press("Escape");
ok("Escape closes it", (await id("lang-check").count()) === 0);
await id("open-lang-check").click();
ok(
	"Translate opens it too",
	await eventually(() => id("lang-check").isVisible()),
);

ok("no page errors", errors.length === 0, errors.join(" | "));
if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
await b.close();
process.exit(failed ? 1 : 0);
