// End-to-end checks for the Components window: a new component from
// scratch opens on its own, the list is sorted by name and shows the
// params count, the files that use each component, an "unused" and a
// "needs host" badge; rename moves the file and updates every include in
// one undo step, and delete says which files include the component.
//
//   node tests/ui-components-window.mjs [http://localhost:4173/]
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = "test-results";
await mkdir(shots, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
const p = await ctx.newPage();
const logs = [];
let failed = 0;
p.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
p.on(
	"console",
	(m) =>
		m.type() === "error" &&
		!/api\/capabilities|status of 404|status of 502/.test(
			m.text() + m.location().url,
		) &&
		logs.push(`console: ${m.text()}`),
);
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const settle = () => p.waitForTimeout(900);
const rendered = () =>
	p.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);
async function fileText(path) {
	await p.click('button[role=tab]:has-text("Advanced")');
	await p.click('[data-testid=side-panel] .tabs button:has-text("Files")');
	await p.click(`[data-testid=side-panel] li[data-path="${path}"] .row`);
	await p.waitForSelector(".cm-content");
	await p.waitForTimeout(300);
	const t = await p.evaluate(() => {
		const el = document.querySelector(".cm-content");
		const v = el.cmView?.view ?? el.cmTile?.view;
		return v ? v.state.doc.toString() : el.innerText;
	});
	await p.click('button[role=tab]:has-text("Builder")');
	return t;
}
const projectFiles = () =>
	p.evaluate(() =>
		[...document.querySelectorAll("li[data-path]")].map((e) => e.getAttribute("data-path")),
	);
async function listFiles() {
	await p.click('button[role=tab]:has-text("Advanced")');
	await p.click('[data-testid=side-panel] .tabs button:has-text("Files")');
	const out = await projectFiles();
	await p.click('button[role=tab]:has-text("Builder")');
	return out;
}
async function pickDesign(label) {
	await p.getByTestId("set-picker").click();
	await p
		.locator(`.pop [role=option]:has-text("${label}"), .pop .foot button:has-text("${label}")`)
		.first()
		.click();
	await settle();
}
const win = p.locator('.window:has(h2:has-text("Components")), [role=dialog]:has-text("Components")').first();
const rowOf = (path) => p.locator(`[role=listitem][data-path="${path}"]`);
const effect = "components/effect-row.component.json";

await p.goto(base);
await rendered();
await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("forge")').click();
await rendered();
await settle();

// --- A new component from scratch, from the set picker.
await pickDesign("New component");
await p.locator(".dialog input").first().fill("Alpha badge");
await p.keyboard.press("Enter");
await settle();
const alpha = "components/alpha-badge.component.json";
const made = JSON.parse(await fileText(alpha));
ok("a new component file is made", made.name === "Alpha badge" && Array.isArray(made.layers) && made.layers.length === 0, JSON.stringify(made));
ok("it opens on its own", /Alpha badge/.test(await p.locator(".pick").innerText()), await p.locator(".pick").innerText());
ok("its layer list is empty", (await p.locator(".tree li[data-id]").count()) === 0);

// --- The window.
await pickDesign("Manage components");
await p.waitForSelector('[role=list][aria-label="Components"]');
const paths = await p.locator("[role=listitem][data-path]").evaluateAll((els) => els.map((e) => e.getAttribute("data-path")));
ok("components are sorted by name", paths.join() === [alpha, effect].join(), paths.join());
ok("an unused component has the badge", (await rowOf(alpha).locator(".badge.unused").count()) === 1);
ok("a used one has not", (await rowOf(effect).locator(".badge.unused").count()) === 0);
ok("one that uses the design's names needs a host", (await rowOf(effect).locator(".badge.host").count()) === 1);
ok("the params count shows", /no params/.test(await rowOf(effect).innerText()));
await rowOf(effect).locator("button.users").click();
const users = await rowOf(effect).locator(".users-list").innerText();
ok("used by lists the files", /corporation\.design\.json/.test(users) && /project\.design\.json/.test(users), users);
await p.screenshot({ path: `${shots}/components-window.png` });

// Search.
await p.locator('input[aria-label="Search components"]').fill("effect");
ok("search filters by name", (await p.locator("[role=listitem][data-path]").count()) === 1);
await p.locator('input[aria-label="Search components"]').fill("");

// --- Delete says who includes it; cancel keeps it.
await rowOf(effect).locator('button:has-text("Delete")').click();
const msg = await p.locator(".dialog").innerText();
ok("delete lists the files that include it", /project\.design\.json/.test(msg) && /1201/.test(msg), msg);
await p.locator('.dialog button:has-text("Cancel")').click();
ok("cancel keeps the file", (await listFiles()).includes(effect));

// --- Rename: the file moves, every include follows, one undo.
await pickDesign("Manage components");
await rowOf(effect).locator('button:has-text("Rename")').click();
await p.locator(".dialog input").first().fill("Effect strip");
await p.keyboard.press("Enter");
await settle();
ok("the status says so", /renamed to 'Effect strip'/.test(await p.textContent(".status")), await p.textContent(".status"));
const moved = "components/effect-strip.component.json";
let files = await listFiles();
ok("rename moves the file", files.includes(moved) && !files.includes(effect), files.filter((f) => f.startsWith("components/")).join());
ok("and sets its name", JSON.parse(await fileText(moved)).name === "Effect strip");
const des = JSON.parse(await fileText("designs/project.design.json"));
const corp = JSON.parse(await fileText("designs/corporation.design.json"));
ok(
	"every include follows",
	des.layers.some((l) => l.include === moved) && JSON.stringify(corp).includes(moved),
);
await p.keyboard.press("ControlOrMeta+z");
await settle();
files = await listFiles();
ok("one undo takes the rename back", files.includes(effect) && !files.includes(moved));
ok("with its name", JSON.parse(await fileText(effect)).name === "Effect row");

// --- Insert from the window, and delete an unused component.
await pickDesign("Project");
await rendered();
await pickDesign("Manage components");
await rowOf(alpha).locator('button:has-text("Insert")').click();
await settle();
const withAlpha = JSON.parse(await fileText("designs/project.design.json"));
ok("insert includes it in the design", withAlpha.layers.some((l) => l.include === alpha));
await p.keyboard.press("ControlOrMeta+z");
await settle();
await pickDesign("Manage components");
await rowOf(alpha).locator('button:has-text("Delete")').click();
ok("an unused component says no file includes it", /No file includes it/.test(await p.locator(".dialog").innerText()));
await p.locator('.dialog button:has-text("Delete")').click();
await settle();
ok("delete removes the file", !(await listFiles()).includes(alpha));

ok("no page errors", logs.length === 0, logs.join("\n"));
await b.close();
process.exit(failed ? 1 : 0);
