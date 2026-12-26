// The editor's shell: the five stage tabs (and keys 1 to 5), the place in
// the address bar (reload, pasted address, back and forward) and the jump
// palette (Ctrl+K). Screenshots at 1280x720 go to SHOTS (default
// ../design-mockups/shell, ignored by git).
//
//   node tests/ui-shell.mjs [http://localhost:4173/]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = process.env.SHOTS ?? "../design-mockups/shell";
mkdirSync(shots, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 } });
// The telemetry notice is answered, so it does not cover the screenshots.
await ctx.addInitScript(() => {
	if (!localStorage.getItem("yoshida.telemetry"))
		localStorage.setItem(
			"yoshida.telemetry",
			JSON.stringify({ level: "off", notice: 1 }),
		);
});
let p = await ctx.newPage();
let failed = 0;
const errors = [];
const watch = (page) => page.on("pageerror", (e) => errors.push(e.message));
watch(p);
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
const waitHash = (re) =>
	p
		.waitForFunction(
			(src) => new RegExp(src).test(decodeURIComponent(location.hash)),
			re.source,
			{ timeout: 5000 },
		)
		.then(
			() => true,
			() => false,
		);
const stage = () =>
	p
		.locator("[data-testid=stage-tabs] [aria-selected=true]")
		.getAttribute("data-stage");
const historyLength = () => p.evaluate(() => history.length);
const blur = () => p.evaluate(() => document.activeElement?.blur());
const palette = {
	isVisible: () => p.locator("[data-testid=jump-palette]").isVisible(),
	locator: (sel) => p.locator(`[data-testid=jump-palette] ${sel}`),
};
const shot = (name) => p.screenshot({ path: `${shots}/${name}.png` });

await p.goto(base);
await rendered();

// ------------------------------------------------------------ top bar

const bar = await p.evaluate(() => {
	const top = document.querySelector("[data-testid=top-bar]");
	const r = (el) => el.getBoundingClientRect();
	const tabs = [
		...document.querySelectorAll("[data-testid=stage-tabs] button"),
	];
	return {
		height: r(top).height,
		rows: new Set(
			[...top.children].map((c) => Math.round(r(c).top + r(c).height / 2)),
		).size,
		tabs: tabs.map((t) => t.textContent.trim()),
		overflow: top.scrollWidth > top.clientWidth,
	};
});
ok(
	"five stage tabs in the top bar",
	bar.tabs.join(",") === "1Project,2Design,3Data,4Translate,5Review",
	bar.tabs.join(","),
);
ok(
	"the top bar stays one row at 1280x720",
	bar.rows === 1 && bar.height < 48 && !bar.overflow,
	JSON.stringify(bar),
);
ok(
	"today's actions are still in the top bar",
	(await p.locator('.exports button:has-text("PNG")').count()) === 1 &&
		(await p.locator(".fn-btn:has-text('Functions')").count()) === 1 &&
		(await p.locator('[data-testid="privacy-button"]').count()) === 1,
);
ok("Design is the first stage", (await stage()) === "design");
ok(
	"the address shows the place",
	await waitHash(/^#\/design\/numbers\/[^/?]+$/),
	await hash(),
);
await shot("design");

// ------------------------------------------------------------ stages

await blur();
const h0 = await historyLength();
await p.keyboard.press("3");
// The stages other than Design load on first use.
await p
	.locator("[data-testid=data-grid]")
	.waitFor({ timeout: 5000 })
	.catch(() => {});
ok("key 3 shows Data", (await stage()) === "data");
ok(
	"Data shows the cards of the set in a grid",
	(await p.locator("[data-testid=stage-data]").isVisible()) &&
		(await p.locator("[data-testid=data-grid]").isVisible()),
);
ok(
	"Design is out of reach under another stage",
	await p.evaluate(() => document.querySelector(".design-stage").inert),
);
ok("a stage is a new history entry", (await historyLength()) === h0 + 1);
ok(
	"the address has the stage",
	await waitHash(/^#\/data\/numbers\//),
	await hash(),
);
await shot("data");

const card0 = await hash();
const status0 = await p.locator(".status").innerText();
await p.keyboard.press("j");
await p.keyboard.press("a");
await p.keyboard.press("Delete");
await p.waitForTimeout(200);
ok(
	"review and canvas keys do nothing outside Design",
	(await hash()) === card0 &&
		(await p.locator(".status").innerText()) === status0,
	await hash(),
);

for (const [key, name] of [
	["1", "project"],
	["4", "translate"],
	["5", "review"],
]) {
	await p.keyboard.press(key);
	// The stages other than Design load on first use.
	await p
		.locator(`[data-testid=stage-${name}]`)
		.waitFor({ timeout: 5000 })
		.catch(() => {});
	ok(
		`key ${key} shows ${name}`,
		(await stage()) === name &&
			(await p.locator(`[data-testid=stage-${name}]`).isVisible()),
	);
	await shot(name);
}

await p.click("[data-testid=stage-tabs] [data-stage=design]");
ok("back to Design", (await stage()) === "design");

// Back and forward step through the stages.
await p.goBack();
ok("back goes to the stage before", (await stage()) === "review", await hash());
await p.goBack();
ok("and back again", (await stage()) === "translate", await hash());
await p.goForward();
ok("forward", (await stage()) === "review", await hash());
await p.click("[data-testid=stage-tabs] [data-stage=design]");
ok("clicking a tab", (await stage()) === "design");

// Card steps replace the entry.
await blur();
const h1 = await historyLength();
const before = await hash();
await p.keyboard.press("j");
await rendered();
ok(
	"review keys still work in Design",
	(await waitHash(/^#\/design\/numbers\/[^/?]+$/)) && (await hash()) !== before,
	`${before} -> ${await hash()}`,
);
await p.keyboard.press("j");
ok("card steps do not add history entries", (await historyLength()) === h1);

// A set change is an entry; back returns to the set before.
await p.keyboard.press("]");
ok("next set", await waitHash(/^#\/design\/courts\//), await hash());
ok("a set change is a history entry", (await historyLength()) === h1 + 1);
await rendered();
await p.goBack();
ok(
	"back returns to the set before",
	await waitHash(/^#\/design\/numbers\//),
	await hash(),
);
await rendered();
await p.goForward();
ok(
	"forward to the set after",
	await waitHash(/^#\/design\/courts\/JS$/),
	await hash(),
);
await rendered();

// Layer clicks are in the address, without new entries.
const h2 = await historyLength();
await p.click('[data-testid=nav-panel] li[data-id="frame"] .row');
ok(
	"a selected layer is in the address",
	await waitHash(/\?layer=frame$/),
	await hash(),
);
ok("layer clicks add no history entries", (await historyLength()) === h2);

// ------------------------------------------------------------ restore

await p.keyboard.press("Escape");
await p.click('[data-testid=nav-panel] li[data-id="frame"] .row');
await p.evaluate(() => document.activeElement?.blur());
await p.keyboard.press("k");
await p.keyboard.press("j");
await p.keyboard.press("j");
await waitHash(/^#\/design\/courts\/KS/);
await p.click('[data-testid=nav-panel] li[data-id="frame"] .row');
await waitHash(/\?layer=frame$/);
const saved = await hash();
await p.reload();
await rendered();
ok(
	"a reload comes back to the place",
	(await hash()) === saved,
	`${saved} / ${await hash()}`,
);
ok(
	"with the card and the layer",
	/KS/.test(
		await p
			.locator('[aria-label="Card shown in the preview"] .current')
			.innerText(),
	) &&
		(await p
			.locator('[data-testid=nav-panel] li[data-id="frame"]')
			.getAttribute("aria-selected")) === "true",
);

// A pasted address, in a new tab.
const open = async (h) => {
	await p.close();
	p = await ctx.newPage();
	watch(p);
	await p.goto(`${base}${h}`);
	await rendered();
};
await open("#/review/jokers/joker-black");
ok("a pasted address opens its stage", (await stage()) === "review");
await p.keyboard.press("2");
ok(
	"and its set and card",
	/joker-black/.test(
		await p
			.locator('[aria-label="Card shown in the preview"] .current')
			.innerText(),
	),
	await p
		.locator('[aria-label="Card shown in the preview"] .current')
		.innerText(),
);
await open("#/design/no-such-set/nope?layer=ghost");
ok(
	"unknown names fall back quietly",
	(await stage()) === "design" &&
		(await waitHash(/^#\/design\/numbers\/[^/?]+$/)),
	await hash(),
);
await open("#/nonsense/%E0%A4%A");
ok("an unreadable address gives Design", (await stage()) === "design");

// A hash typed into the address bar of the open tab.
await p.evaluate(() => {
	location.hash = "#/design/courts/QH";
});
ok(
	"a typed address moves the editor",
	await waitHash(/^#\/design\/courts\/QH$/),
);
await rendered();
ok(
	"to its card",
	/QH/.test(
		await p
			.locator('[aria-label="Card shown in the preview"] .current')
			.innerText(),
	),
);

// ------------------------------------------------------------ jump palette

await blur();
await p.keyboard.press("Control+k");
ok("Ctrl+K opens the jump palette", await palette.isVisible());
ok(
	"with the focus in its field",
	await p.evaluate(
		() => document.activeElement?.getAttribute("role") === "combobox",
	),
);
await p.keyboard.type("#js");
await shot("jump");
ok(
	"cards are found by id",
	/JS/.test(await palette.locator(".row.current").innerText()),
	await palette.locator(".row.current").innerText(),
);
await p.keyboard.press("Enter");
ok("picking closes the palette", !(await palette.isVisible()));
ok(
	"and goes to the card",
	await waitHash(/^#\/design\/courts\/JS$/),
	await hash(),
);
await rendered();

await p.keyboard.press("Control+k");
await p.keyboard.type("@index_rank");
await p.keyboard.press("Enter");
ok(
	"a layer is found and selected",
	await waitHash(/\?layer=index_rank$/),
	await hash(),
);

await p.keyboard.press("Control+k");
await p.keyboard.type("jokers");
const first = await palette.locator(".row.current").innerText();
ok("sets are found by name", /jokers/.test(first) && /set/i.test(first), first);
await p.keyboard.press("Escape");
ok("Escape closes it", !(await palette.isVisible()));

await p.keyboard.press("Control+k");
ok(
	"an empty query lists the designs first",
	(await palette.locator(".row").count()) > 4 &&
		/design/i.test(await palette.locator(".row .kind").first().innerText()),
);
await p.keyboard.press("ArrowDown");
await p.keyboard.press("ArrowUp");
await p.keyboard.press("ArrowUp");
ok(
	"the arrows wrap round",
	(await palette.locator(".row.current").count()) === 1 &&
		(await palette.locator(".row").last().getAttribute("aria-selected")) ===
			"true",
);
await p.mouse.click(1250, 700);
ok("a click outside closes it", !(await palette.isVisible()));
await p.keyboard.press("Control+k");
await p.keyboard.type("jok");
await palette.locator('.row:has-text("joker-red")').click();
ok(
	"a click on a row picks it",
	await waitHash(/^#\/design\/jokers\/joker-red$/),
	await hash(),
);
ok("and closes the palette", !(await palette.isVisible()));
await rendered();

await p.keyboard.press("Control+k");
await p.keyboard.type(">review");
await p.keyboard.press("Enter");
ok("a command switches the stage", (await stage()) === "review");
await p.keyboard.press("Control+k");
ok("Ctrl+K works in other stages", await palette.isVisible());
await p.keyboard.type("numbers");
await p.keyboard.press("Enter");
ok(
	"picking a set goes back to Design",
	(await stage()) === "design" && (await waitHash(/^#\/design\/numbers\//)),
	await hash(),
);
await rendered();

// In a text field, the focus goes back to it.
await p.click("[data-testid=nav-panel] .tabs button:has-text('Card data')");
const field = p
	.locator("[data-testid=nav-panel] input:not([type=checkbox]):visible")
	.first();
await field.click();
await p.keyboard.press("3");
ok("keys 1 to 5 are typed in a text field", (await stage()) === "design");
await p.keyboard.press("Control+k");
ok("Ctrl+K opens in a text field", await palette.isVisible());
await p.keyboard.press("Escape");
ok(
	"and the focus goes back to the field",
	await field.evaluate((el) => el === document.activeElement),
);
await p.keyboard.press("Control+z");

// In a CodeMirror field.
await p.click("[data-testid=nav-panel] .tabs button:has-text('Layers')");
await p.click('[data-testid=nav-panel] li[data-id="index_rank"] .row');
const cm = p.locator("[data-testid=inspector-panel] .cm-content").first();
await cm.click();
await p.keyboard.press("Control+k");
ok("Ctrl+K opens in a CodeMirror field", await palette.isVisible());
await p.keyboard.press("Escape");
ok(
	"and the focus goes back to it",
	await cm.evaluate(
		(el) =>
			el.contains(document.activeElement) || el === document.activeElement,
	),
);
await blur();

await p.keyboard.press("Control+k");
await p.keyboard.type(">open project");
await p.keyboard.press("Enter");
ok(
	"the Open project command opens the project menu",
	await p
		.locator('[role=menu]:has-text("New project")')
		.isVisible()
		.catch(() => false),
);
await p.keyboard.press("Control+k");
ok("Ctrl+K does not open over a menu", !(await palette.isVisible()));
await p.keyboard.press("Escape");
await p.waitForTimeout(100);

// Not over another dialog.
await p.click('.exports button:has-text("Export…")');
await p.waitForSelector(".dialog[aria-modal=true]");
await p.keyboard.press("Control+k");
ok("Ctrl+K does not open over a dialog", !(await palette.isVisible()));
await p.keyboard.press("1");
ok("nor do the stage keys act", (await stage()) === "design");
await p.keyboard.press("Escape");

ok("no page errors", errors.length === 0, errors.join("; "));
await b.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
