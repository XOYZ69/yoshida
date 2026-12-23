// End-to-end checks for components with params: a group becomes a component
// whose params are the design params its layers use (the group passes them
// on with args, so the card stays the same), the args are edited in the
// inspector, a component already in the design is included again with an
// id_prefix, a component is edited on its own from the set picker (its
// params in the Params tab, preview values in the Card data tab), and a
// missing required arg shows error 1118 on its row.
//
//   node tests/ui-component-params.mjs [http://localhost:4173/]
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = "test-results";
await mkdir(shots, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
const p = await ctx.newPage();

// The builder keeps a Files or Card tab picked in the Advanced view; these
// checks peek at files there and go back to the builder tab they came from.
let navBack = -1;
async function toAdvanced() {
	const i = await p
		.locator("[data-testid=nav-panel] .tabs button")
		.evaluateAll((bs) => bs.findIndex((b) => b.classList.contains("active")));
	if (i >= 0) navBack = i;
	await p.click('button[role=tab]:has-text("Advanced")');
}
async function toBuilder() {
	await p.click('button[role=tab]:has-text("Builder")');
	if (navBack >= 0)
		await p
			.locator("[data-testid=nav-panel] .tabs button")
			.nth(navBack)
			.click();
}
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
const status = () => p.textContent(".status");
const rendered = () =>
	p.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);
const errorCount = async () =>
	Number(
		/(\d+) errors?/.exec(
			(await p.locator("[data-testid=problems-panel]").innerText()) ?? "",
		)?.[1] ?? 0,
	);

/** The view of the Advanced editor with `path` open. */
async function openInCode(path) {
	await toAdvanced();
	await p.click('[data-testid=side-panel] .tabs button:has-text("Files")');
	await p.click(`[data-testid=side-panel] li[data-path="${path}"] .row`);
	await p.waitForSelector(".cm-content");
	await p.waitForTimeout(300);
}
async function fileText(path) {
	await openInCode(path);
	const t = await p.evaluate(() => {
		const el = document.querySelector(".cm-content");
		const v = el.cmView?.view ?? el.cmTile?.view;
		return v ? v.state.doc.toString() : el.innerText;
	});
	await toBuilder();
	return t;
}
async function setFileText(path, text) {
	await openInCode(path);
	await p.evaluate((text) => {
		const el = document.querySelector(".cm-content");
		const v = el.cmView?.view ?? el.cmTile?.view;
		v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
	}, text);
	await settle();
	await toBuilder();
}
async function hasFile(path) {
	await toAdvanced();
	await p.click('[data-testid=side-panel] .tabs button:has-text("Files")');
	const n = await p
		.locator(`[data-testid=side-panel] li[data-path="${path}"]`)
		.count();
	await toBuilder();
	return n > 0;
}
const row = (id) => p.locator(`.tree li[data-id="${id}"]`);
const menuItem = (label) =>
	p.locator(`.menu [role=menuitem]:has-text("${label}")`).first();
const design = "designs/project.design.json";
const made = "components/req-row.component.json";
async function pickDesign(label) {
	await p.getByTestId("set-picker").click();
	await p
		.locator(
			`.pop [role=option]:has-text("${label}"), .pop .foot button:has-text("${label}")`,
		)
		.first()
		.click();
	await settle();
}
/** Types into the expression field labelled `label` in the inspector and commits it. */
async function typeField(scope, label, text) {
	const f = scope.locator(`.cm-content[aria-label="${label}"]`).first();
	await f.click();
	await p.keyboard.press("ControlOrMeta+a");
	await p.keyboard.insertText(text);
	await p.keyboard.press("Enter");
	await settle();
}

await p.goto(base);
await rendered();
await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("forge")').click();
await rendered();
await settle();

// --- Extract a group: the design params it uses become component params.
await row("req_row").locator(".row").click({ button: "right" });
await menuItem("Extract to component").click();
const checks = p.locator(".dialog .checks label");
ok(
	"the dialog lists the params the layers use",
	(await checks.count()) === 1 &&
		/requirement/.test(await checks.first().innerText()),
	await p.locator(".dialog").innerText(),
);
ok(
	"they are checked",
	await p.locator(".dialog .checks input").first().isChecked(),
);
await p.screenshot({ path: `${shots}/component-extract.png` });
await p.locator(".dialog input").first().fill("Req row");
await p.keyboard.press("Enter");
await settle();
await rendered();
let des = JSON.parse(await fileText(design));
let g = des.layers.find((l) => l.id === "req_row");
ok(
	"the group includes the new component",
	g.include === made && g.layers === undefined,
	JSON.stringify(g),
);
ok(
	"and passes the param on",
	g.args?.requirement === "requirement",
	JSON.stringify(g.args),
);
let comp = JSON.parse(await fileText(made));
ok(
	"the component declares the param, with the design's type and default",
	comp.params?.requirement?.type === "text" && comp.layers.length === 2,
	JSON.stringify(comp.params),
);
ok("no errors after extracting", (await errorCount()) === 0, await status());

// --- One undo takes both files back.
await p.keyboard.press("ControlOrMeta+z");
await settle();
des = JSON.parse(await fileText(design));
ok(
	"undo: the group has its layers again",
	Array.isArray(des.layers.find((l) => l.id === "req_row").layers),
);
ok("undo: the component file is gone", !(await hasFile(made)));
await p.keyboard.press("ControlOrMeta+Shift+z");
await settle();
await rendered();
ok("redo: the component is back", await hasFile(made));

// --- The args in the inspector.
await row("req_row").locator(".row").click();
const args = p.locator(
	'[data-testid=inspector-panel] section[data-goto="args"]',
);
ok("the inspector has an Args section", (await args.count()) === 1);
ok(
	"with a row for the param",
	(await args.locator('[data-arg="requirement"]').count()) === 1,
);
ok(
	"a name passed on shows as an expression",
	(await args
		.locator('[data-arg="requirement"] .fx-toggle')
		.getAttribute("aria-pressed")) === "true",
);
await typeField(args, "requirement", "upper(requirement)");
des = JSON.parse(await fileText(design));
ok(
	"an expression arg is written as it is",
	des.layers.find((l) => l.id === "req_row").args?.requirement ===
		"upper(requirement)",
	JSON.stringify(des.layers.find((l) => l.id === "req_row").args),
);
await rendered();
ok("it renders", (await errorCount()) === 0, await status());
await row("req_row").locator(".row").click();
await args.locator('[data-arg="requirement"] .fx-toggle').click();
await typeField(args, "requirement", "Needs coal");
des = JSON.parse(await fileText(design));
ok(
	"fixed text is written quoted",
	des.layers.find((l) => l.id === "req_row").args?.requirement ===
		"'Needs coal'",
	JSON.stringify(des.layers.find((l) => l.id === "req_row").args),
);
await rendered();
ok(
	"fixed text renders without errors",
	(await errorCount()) === 0,
	await status(),
);

// --- A second include of the same component gets an id_prefix.
await p.locator("[data-testid=design-toolbar] .add-component").click();
const again = menuItem("Req row");
ok(
	"the component is offered again",
	!(await again.isDisabled()),
	(await again.textContent()) ?? "",
);
await again.click();
await settle();
await rendered();
des = JSON.parse(await fileText(design));
const incs = des.layers.filter((l) => l.include === made);
ok(
	"the second include has an id_prefix",
	incs.length === 2 &&
		incs.some((l) => typeof l.id_prefix === "string" && l.id_prefix.length > 0),
	JSON.stringify(incs),
);
ok("both render without errors", (await errorCount()) === 0, await status());
await p.keyboard.press("ControlOrMeta+z");
await settle();

// --- The component on its own.
await pickDesign("Req row");
await rendered();
ok(
	"the component shows on its own",
	/rendered in/.test(await status()),
	await status(),
);
ok(
	"its layers are listed",
	(await row("req_text").count()) === 1 && (await row("req_row").count()) === 0,
);
ok(
	"exports are off",
	await p.locator('.exports button:has-text("PNG")').isDisabled(),
);
await p.click('[data-testid=nav-panel] .tabs button:has-text("Params")');
await p.locator('input[aria-label="New param name"]').fill("tint");
await p.keyboard.press("Enter");
await settle();
comp = JSON.parse(await fileText(made));
ok(
	"a param added in the Params tab goes to the component",
	!!comp.params?.tint,
	JSON.stringify(comp.params),
);
await p.click('[data-testid=nav-panel] .tabs button:has-text("Card data")');
ok(
	"the Card data tab shows the preview",
	/Preview of/.test(await p.locator("[data-testid=nav-panel]").innerText()),
);
const before = await p.evaluate(() =>
	localStorage.getItem("yoshida.componentPreview"),
);
const field = p.locator("[data-testid=nav-panel] textarea").first();
await field.fill("Preview text");
await field.press("Tab");
await settle();
const after = await p.evaluate(() =>
	localStorage.getItem("yoshida.componentPreview"),
);
ok(
	"a preview value is kept in this browser",
	before !== after && /Preview text/.test(after ?? ""),
	after ?? "",
);
await rendered();
ok(
	"and the preview renders with it",
	/rendered in/.test(await status()),
	await status(),
);

// Completion inside the component lists its params.
await p.click('[data-testid=nav-panel] .tabs button:has-text("Layers")');
await row("req_text").locator(".row").click();
const text = p
	.locator('[data-testid=inspector-panel] .cm-content[aria-label="text"]')
	.first();
await text.click();
await p.keyboard.press("ControlOrMeta+End");
await p.keyboard.insertText(" {ti");
await p.waitForTimeout(600);
const sugg = await p
	.locator(".cm-tooltip-autocomplete")
	.innerText()
	.catch(() => "");
ok(
	"completion lists the component's params",
	/tint/.test(sugg),
	sugg.replace(/\n/g, " | "),
);
await p.keyboard.press("Escape");
await p.keyboard.press("Escape");
await p.screenshot({ path: `${shots}/component-own.png` });

// --- A param without default must be given by every include (1118).
comp = JSON.parse(await fileText(made));
comp.params.tint = { type: "color" };
await setFileText(made, JSON.stringify(comp, null, 2));
await pickDesign("Project");
await rendered().catch(() => {});
await row("req_row").locator(".row").click();
await settle();
const tintRow = args.locator('[data-arg="tint"]');
ok(
	"a required param is marked",
	/tint \*/.test(await tintRow.innerText()),
	await tintRow.innerText(),
);
ok(
	"its missing arg shows error 1118",
	/tint/.test(await tintRow.innerText()) &&
		(await p.locator("[data-testid=problems-panel]").innerText()).includes(
			"1118",
		),
	await p.locator("[data-testid=problems-panel]").innerText(),
);
await p.screenshot({ path: `${shots}/component-args.png` });

ok("no page errors", logs.length === 0, logs.join("\n"));
await b.close();
process.exit(failed ? 1 : 0);
