// End-to-end checks for the lists of sets: group headings that fold (and
// stay folded), the picked set staying in view, titles given in the project
// settings, and the user's choice of what the lists show.
//
//   node tests/ui-set-list.mjs [http://localhost:4173/]
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
await mkdir("test-results", { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
const p = await ctx.newPage();
const errors = [];
let failed = 0;
p.on("pageerror", (e) => errors.push(e.message));
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const rows = () => p.locator("[data-testid=data-sets] button[data-set] .lbl");
const names = async () => (await rows().allInnerTexts()).join();
const heads = p.locator("[data-testid=data-sets] [data-testid=set-group]");
const stage = (name) =>
	p
		.getByRole("tab", { name: new RegExp(name, "i") })
		.first()
		.click();
const loaded = () =>
	p.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);

await p.goto(base);
await loaded();
await stage("Data");
await p.waitForSelector("[data-testid=data-sets]");

ok("sets are listed under group headings", (await heads.count()) === 4);
ok("by name without titles", (await names()) === "numbers,courts,jokers,back");

await heads.nth(1).click();
ok(
	"a heading folds its group",
	(await names()) === "numbers,jokers,back" &&
		(await heads.nth(1).getAttribute("aria-expanded")) === "false",
	await names(),
);
await heads.nth(0).click();
ok(
	"the picked set stays in view in a folded group",
	(await names()) === "numbers,jokers,back" &&
		(await p
			.locator("[data-testid=data-sets] [aria-current=true]")
			.getAttribute("data-set")) === "numbers",
	await names(),
);
await p.reload();
await p.waitForSelector("[data-testid=data-sets]");
ok(
	"folds are remembered",
	(await heads.nth(1).getAttribute("aria-expanded")) === "false",
);
await p.locator(".rail [data-testid=collapse-all]").click();
ok("collapse all leaves the picked set", (await names()) === "numbers");
await p.locator(".rail [data-testid=expand-all]").click();
ok("expand all", (await names()) === "numbers,courts,jokers,back");

// The other stages share the list and its folds.
await heads.nth(2).click();
await stage("Review");
ok(
	"Review folds the same groups",
	(await p.locator("[data-testid=review-set]").count()) === 3,
);
await p.locator("aside.left [data-testid=expand-all]").click();

// A title, given in the project settings.
await p.keyboard.press("Control+,");
await p.getByRole("tab", { name: "Project" }).last().click();
const title = p.locator("[data-testid=settings-set-title]").nth(1);
await title.fill("Royal court");
await title.press("Enter");
await p.keyboard.press("Escape");
await stage("Data");
await p.waitForFunction(() =>
	/Royal court/.test(
		document.querySelector("[data-testid=data-sets]")?.textContent ?? "",
	),
);
ok(
	"the title is listed, the name kept",
	(await names()) === "numbers,Royal court,jokers,back" &&
		(await rows().nth(1).locator("..").getAttribute("data-set")) === "courts",
);
ok(
	"the tooltip has the title, name and files",
	/^Royal court \(courts\)\nDesign: .*court\.design\.json\nCards: cards\/courts/.test(
		await rows().nth(1).locator("..").getAttribute("title"),
	),
);

// The user's choice.
const choose = async (id) => {
	await p.keyboard.press("Control+,");
	await p.getByRole("tab", { name: "User" }).last().click();
	await p.locator(`label:has([data-testid=setting-set-label-${id}])`).click();
	await p.keyboard.press("Escape");
};
await choose("name");
ok("by name", (await names()) === "numbers,courts,jokers,back");
await choose("file");
ok("by design file", (await names()) === "number,court,joker,back");
await p.keyboard.press("Control+k");
await p.keyboard.type("court");
ok(
	"the jump palette uses the choice",
	/court/.test(await p.locator("[role=listbox]").last().innerText()),
);
await p.keyboard.press("Escape");
await stage("Design");
ok(
	"the Design picker uses the choice",
	/\bnumber\b/.test(
		await p.locator('button[aria-label="Design file"]').innerText(),
	),
);

ok("no page errors", !errors.length, errors.join("\n"));
await b.close();
if (failed) process.exit(1);
