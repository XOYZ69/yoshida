// Switching projects right after an edit: the edit is saved first, and the
// project opened next is not saved just because a save was still waiting.
//
//   node tests/ui-switch.mjs [http://localhost:4173/]
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const b = await chromium.launch();
const p = await (
	await b.newContext({ viewport: { width: 1440, height: 900 } })
).newPage();
let failed = 0;
const errors = [];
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
const cardTab = () =>
	p.click('[data-testid=nav-panel] .tabs button:has-text("Card data")');
const review = p.locator('[aria-label="Card review"]');
const badge = () => p.locator(".qa-control .qa").first().innerText();
const menu = async () => {
	await p.click(".project-btn");
	return p.locator('[role="menuitem"]');
};

await p.goto(base);
await rendered();
await cardTab();
await review.getByRole("button", { name: "Approve" }).first().click();
await p.waitForFunction(() =>
	/Saved/.test(document.querySelector(".saved")?.textContent ?? ""),
);

// Change the mark and switch before the save timer fires.
await review
	.getByRole("button", { name: "Needs changes", exact: true })
	.click();
let items = await menu();
await items.filter({ hasText: "opens a fresh copy" }).nth(1).click();
await rendered();
await p.waitForTimeout(1500);

items = await menu();
const saved = (await items.allInnerTexts()).filter((t) => /[KM]B/.test(t));
ok(
	"only the edited project is saved in the browser",
	saved.length === 1,
	JSON.stringify(saved),
);
await items.filter({ hasText: /^\s*poker.*[KM]B/s }).first().click();
await rendered();
await cardTab();
ok(
	"the edit made just before switching is kept",
	/needs changes/i.test(await badge()),
	await badge(),
);
ok("no page errors", errors.length === 0, errors.join("; "));

await b.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
