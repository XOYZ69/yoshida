// The layer list of a big design only builds the rows around the scroll
// position (hundreds of rows would be thousands of DOM nodes), and "go to
// definition" still reaches a row that is not built yet.
//
//   node tests/ui-tree-window.mjs [http://localhost:4173/]
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
await mkdir("test-results", { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
const p = await ctx.newPage();
const logs = [];
let failed = 0;
p.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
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

// The editor-test fixture with 600 more layers on top of its design.
const BULK = 600;
async function pack() {
	const root = path.join(import.meta.dirname, "fixtures", "editor-test");
	const files = {};
	const walk = async (dir, rel) => {
		for (const e of await readdir(dir, { withFileTypes: true })) {
			const r = `${rel}/${e.name}`;
			if (e.isDirectory()) await walk(path.join(dir, e.name), r);
			else files[r] = new Uint8Array(await readFile(path.join(dir, e.name)));
		}
	};
	await walk(root, "editor-test");
	const key = "editor-test/designs/monster.design.json";
	const d = JSON.parse(Buffer.from(files[key]).toString());
	for (let i = 0; i < BULK; i++)
		d.layers.push({
			id: `bulk_${i}`,
			type: "rect",
			box: { x: 0, y: 0, w: 4, h: 4 },
			fill: "#ffffff",
		});
	files[key] = new TextEncoder().encode(JSON.stringify(d));
	return Buffer.from(zipSync(files));
}

await p.goto(base);
await rendered();
await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
await (await chooser).setFiles({
	name: "editor-test.yoshida",
	mimeType: "application/zip",
	buffer: await pack(),
});
await rendered();

const rows = () => p.locator(".tree [role=treeitem]").count();
const n = await rows();
ok("builds only the rows around the top", n > 10 && n < 150, `rows=${n}`);
ok(
	"the top layer is built, a far one is not",
	(await p.locator(".tree li[data-id=bulk_599]").count()) === 1 &&
		(await p.locator(".tree li[data-id=bulk_0]").count()) === 0,
);

// Scrolling brings other rows in and drops the ones left behind.
const scrolled = await p.evaluate(async () => {
	let el = document.querySelector(".tree");
	while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY))
		el = el.parentElement;
	if (!el) return null;
	el.scrollTop = el.scrollHeight / 2;
	await new Promise((r) => setTimeout(r, 300));
	return el.scrollTop;
});
ok("the list scrolls", scrolled > 1000, `scrollTop=${scrolled}`);
const ids = await p.locator(".tree [role=treeitem]").evaluateAll((l) =>
	l.map((e) => e.dataset.id),
);
ok(
	"rows around the middle are built",
	ids.some((id) => /^bulk_/.test(id)) && !ids.includes("bulk_599"),
	`${ids[0]} .. ${ids.at(-1)}`,
);
ok("still a window", ids.length < 150, `rows=${ids.length}`);

// Clicking a built row selects it.
const mid = ids.find((id) => /^bulk_/.test(id));
await p.locator(`.tree li[data-id=${mid}] .row`).click();
ok(
	"a row in the window selects",
	(await p.locator(`.tree li[data-id=${mid}]`).getAttribute("aria-selected")) ===
		"true",
);

// The design picker never stays open once focus goes elsewhere.
await p.locator('.select[aria-label="Design file"]').click();
ok("the design picker opens", (await p.locator(".pop").count()) === 1);
await p.locator(".tree li.end").click({ force: true });
await p.waitForTimeout(200);
ok("a click elsewhere closes it", (await p.locator(".pop").count()) === 0);

ok("no page errors", logs.length === 0, logs.join("; "));
await b.close();
if (failed) {
	console.log(`${failed} FAILED`);
	process.exit(1);
}
