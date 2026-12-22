// Switching between Builder and Advanced (JSON) keeps the left tab: Files
// stays Files and Card data stays Card. Layers and Params have no
// counterpart, so the builder gets them back.
//
//   node tests/ui-left-tab.mjs [http://localhost:4173/]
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

const view = (name) => p.click(`.mode button:has-text("${name}")`);
const tab = (panel, name) =>
	p.click(`[data-testid=${panel}] .tabs button:has-text("${name}")`);
const active = (panel) =>
	p.locator(`[data-testid=${panel}] .tabs button.active`).textContent();
const check = async (name, panel, want) => {
	await p.locator(`[data-testid=${panel}]`).waitFor();
	const got = (await active(panel)).trim();
	ok(name, got === want, `(${got})`);
};

await p.goto(base);
await p.waitForFunction(
	() =>
		/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
	null,
	{ timeout: 30000 },
);

await tab("nav-panel", "Files");
await view("Advanced");
await check("Files in the builder stays Files in JSON", "side-panel", "Files");
await view("Builder");
await check("and Files back in the builder", "nav-panel", "Files");

await tab("nav-panel", "Card data");
await view("Advanced");
await check("Card data in the builder is Card in JSON", "side-panel", "Card");
await tab("side-panel", "Files");
await view("Builder");
await check(
	"Files picked in JSON is Files in the builder",
	"nav-panel",
	"Files",
);

await tab("nav-panel", "Params");
await view("Advanced");
await check("Params leaves the JSON tab as it was", "side-panel", "Files");
await view("Builder");
await check("and comes back as Params", "nav-panel", "Params");

await tab("nav-panel", "Layers");
await view("Advanced");
await tab("side-panel", "Card");
await view("Builder");
await check(
	"Card picked in JSON is Card data in the builder",
	"nav-panel",
	"Card data",
);

ok("no page errors", errors.length === 0, errors.join("; "));
await b.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
