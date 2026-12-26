// The left panel of the Design stage does not scroll while its layer list
// fits, also with a group in the design (the group bar above the list), and
// the editor stays in the window when the page itself scrolls.
//
//   node tests/ui-panel-fit.mjs [http://localhost:4173/]
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const b = await chromium.launch();
const p = await (
	await b.newContext({ viewport: { width: 1600, height: 1000 } })
).newPage();
let failed = 0;
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};

await p.goto(base);
await p.waitForFunction(
	() =>
		/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
	null,
	{ timeout: 30000 },
);

const panel = p.locator("[data-testid=nav-panel]");
const over = () => panel.evaluate((e) => e.scrollHeight - e.clientHeight);
const fits = async (name) => {
	for (const height of [800, 1000, 1440, 2000]) {
		await p.setViewportSize({ width: 1600, height });
		await p.waitForTimeout(100);
		const o = await over();
		ok(`${name}: no scroll at ${height}px`, o <= 0, `(${o}px over)`);
	}
};

await fits("layers");
await panel.locator("li[role=treeitem] .row").nth(1).click({ button: "right" });
await p
	.locator(".menu [role=menuitem]")
	.filter({ hasText: /^\s*Group/ })
	.first()
	.click();
await panel.locator(".bar").waitFor();
await fits("layers with a group");

// A short window still scrolls, down to the last row.
await p.setViewportSize({ width: 1600, height: 420 });
await p.waitForTimeout(100);
ok("a short window scrolls", (await over()) > 0);

// Something that makes the page taller than the window must not move the
// editor up when the page is scrolled.
await p.setViewportSize({ width: 1600, height: 900 });
const top = await p.evaluate(() => {
	const tall = document.createElement("div");
	tall.style.cssText =
		"position:absolute;top:0;left:0;width:1px;height:4000px";
	document.body.append(tall);
	window.scrollTo(0, 500);
	const app = document.querySelector(".app").getBoundingClientRect();
	tall.remove();
	return [app.top, app.bottom];
});
ok("a tall page does not move the editor", top[0] === 0 && top[1] === 900, top);

ok("no page errors", errors.length === 0, errors.join("; "));
await b.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
