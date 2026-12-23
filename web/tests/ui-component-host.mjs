// End-to-end checks for a component edited inside a design that includes it
// (its host): forge's effect row uses the params of the design around it, so
// it opens with its own layers and inspector, drawn in the first design that
// includes it, with the rest of the card dimmed and the names it takes from
// the host listed. Edits go to the component file and undo; the host picker,
// the host's cards, the address bar, Esc back to the host, the group's menu
// and Ctrl+K all lead there. A component no design includes says which
// names are missing, and one becomes a param from there.
//
//   node tests/ui-component-host.mjs [http://localhost:4173/]
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = "test-results";
await mkdir(shots, { recursive: true });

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
const status = () => p.textContent(".status");
const rendered = () =>
	p.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);
const hash = () => p.evaluate(() => decodeURIComponent(location.hash));
const nav = "[data-testid=nav-panel]";
const host = p.locator("[data-testid=component-host]");
const row = (id) => p.locator(`${nav} li[data-id="${id}"]`);
const treeIds = () =>
	p
		.locator(`${nav} .tree li[data-id]`)
		.evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));

// The text of a project file, from the Advanced view's editor.
async function fileText(path) {
	const i = await p
		.locator(`${nav} .tabs button`)
		.evaluateAll((bs) => bs.findIndex((x) => x.classList.contains("active")));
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
	if (i >= 0) await p.locator(`${nav} .tabs button`).nth(i).click();
	return t;
}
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
const component = "components/effect-row.component.json";
const projectDesign = "designs/project.design.json";

await p.goto(base);
await rendered();
await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("forge")').click();
await rendered();
await settle();
const designBefore = await fileText(projectDesign);

// --- Opened from the set picker: in its first host.
await pickDesign("Effect row");
await rendered();
ok("the host panel shows", await host.isVisible());
ok(
	"it is shown in the first design that includes it",
	/projects/.test(
		await host.locator('button[aria-label="Host design"]').innerText(),
	),
	await host.locator('button[aria-label="Host design"]').innerText(),
);
ok(
	"the layer list is the component's own",
	[...(await treeIds())].sort().join() === "effect_bg,effect_text",
	(await treeIds()).join(),
);
ok(
	"the host's card is drawn",
	/^In projects: 500 × 700 px/.test(await status()),
	await status(),
);
ok(
	"the rest of the card is dimmed",
	(await p.locator("[data-testid=host-dim]").count()) === 1,
);
const names = await host
	.locator('[aria-label="Names from the host"] li')
	.allInnerTexts();
ok(
	"the names from the host are listed",
	["effect", "panel", "body", "bold"].every((n) =>
		names.some((t) => t.startsWith(n)),
	),
	names.join(" | "),
);
ok(
	"with the host card's values",
	names.some((t) => /^panel\s+param\s+#/.test(t)),
	names.join(" | "),
);
ok(
	"the address bar names the host",
	/^#\/design\/component:components\/effect-row\.component\.json\/[^/?]+\?host=projects$/.test(
		await hash(),
	),
	await hash(),
);
await p.screenshot({ path: "../design-mockups/shell/component-host.png" });

// --- Only the component's layers can be picked on the card.
const box = await p.locator(".stage svg").boundingBox();
await p.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.08);
await settle();
ok(
	"a click on the host's layers picks nothing",
	(await p.locator(`${nav} li[data-id][aria-selected="true"]`).count()) === 0,
);

// --- Editing a layer: the change goes to the component file.
await row("effect_text").locator(".row").click();
const size = p
	.locator('[data-testid=inspector-panel] .cm-content[aria-label="size"]')
	.first();
await size.click();
await p.keyboard.press("ControlOrMeta+a");
await p.keyboard.type("27");
await p.keyboard.press("Enter");
await settle();
await rendered();
let comp = JSON.parse(await fileText(component));
ok(
	"the edit is written to the component file",
	comp.layers.find((l) => l.id === "effect_text")?.size === 27,
	JSON.stringify(comp.layers[1]?.size),
);
ok(
	"the host design is not touched",
	(await fileText(projectDesign)) === designBefore,
);
ok(
	"still drawn in the host",
	/^In projects/.test(await status()),
	await status(),
);
await p.keyboard.press("Escape");
await p.keyboard.press("ControlOrMeta+z");
await settle();
comp = JSON.parse(await fileText(component));
ok(
	"undo restores the component file",
	comp.layers.find((l) => l.id === "effect_text")?.size === 22,
);

// --- The host's cards.
const firstHash = await hash();
await p.locator('.picker button[title="Next card"]').click();
await settle();
await rendered();
ok(
	"another card of the host",
	(await hash()) !== firstHash && /\?host=projects$/.test(await hash()),
	await hash(),
);

// --- Another host.
await host.locator('button[aria-label="Host design"]').click();
await p.locator('[role=option]:has-text("Corporation")').first().click();
await settle();
await rendered();
ok(
	"the picker switches the host",
	/^In corporations/.test(await status()) &&
		/\?host=corporations$/.test(await hash()),
	`${await status()} ${await hash()}`,
);

// --- Esc goes back to the host design with the include selected.
await row("effect_bg").locator(".row").click();
await p.keyboard.press("Escape");
ok(
	"the first Esc clears the selection and stays",
	/\?host=corporations$/.test(await hash()) &&
		(await p.locator(`${nav} li[data-id][aria-selected="true"]`).count()) === 0,
	await hash(),
);
await p.keyboard.press("Escape");
await settle();
ok(
	"Esc goes back to the host",
	/^#\/design\/corporations\//.test(await hash()) &&
		(await row("effects").getAttribute("aria-selected")) === "true",
	await hash(),
);
ok("no host panel on a design", (await host.count()) === 0);

// --- From the group's menu: the design being edited is the host.
await row("effects").locator(".row").click({ button: "right" });
await p.locator('.menu [role=menuitem]:has-text("Edit component")').click();
await settle();
await rendered();
ok(
	"Edit component opens it in the design it came from",
	/^In corporations/.test(await status()),
	await status(),
);

// --- A name from the host becomes a param, passed on by both designs.
await host
	.locator(
		'[aria-label="Names from the host"] li:has-text("panel") button:has-text("Param")',
	)
	.click();
await settle();
ok(
	"the status says who passes it on",
	/'panel' is a param of the component now, passed on by 2 files/.test(
		await status(),
	),
	await status(),
);
comp = JSON.parse(await fileText(component));
const proj = JSON.parse(await fileText(projectDesign));
ok(
	"the component gets the param, typed as in the host",
	comp.params?.panel?.type === "color" &&
		comp.params.panel.default === "#E9DDC8",
	JSON.stringify(comp.params),
);
ok(
	"the designs pass it on",
	proj.layers.find((l) => l.id === "effects")?.args?.panel === "panel",
);
ok(
	"it is no longer from the host",
	!(
		await host.locator('[aria-label="Names from the host"] li').allInnerTexts()
	).some((t) => t.startsWith("panel")),
);
await p.keyboard.press("ControlOrMeta+z");
await settle();
comp = JSON.parse(await fileText(component));
ok(
	"one undo takes it back everywhere",
	!comp.params?.panel && (await fileText(projectDesign)) === designBefore,
);

// --- On its own it says what is missing.
await host.locator('button[aria-label="Host design"]').click();
await p.locator('[role=option]:has-text("On its own")').click();
await settle();
const missing = await host
	.locator('[aria-label="Missing names"] li')
	.allInnerTexts();
ok(
	"on its own it lists the missing names",
	["panel", "effect", "body", "bold"].every((n) =>
		missing.some((t) => t.startsWith(n)),
	),
	missing.join(" | "),
);
ok("and no host in the address", !/host=/.test(await hash()), await hash());

// --- The address bar, typed in.
await p.evaluate(() => {
	location.hash =
		"#/design/component%3Acomponents%2Feffect-row.component.json/x?host=projects";
});
await settle();
await rendered();
ok(
	"a typed address opens it in that host",
	/^In projects/.test(await status()),
	await status(),
);

// --- Ctrl+K.
await pickDesign("Corporation");
await rendered();
await p.keyboard.press("ControlOrMeta+k");
await p.keyboard.type("effect row");
await p.waitForTimeout(300);
await p.keyboard.press("Enter");
await settle();
await rendered();
ok(
	"Ctrl+K opens it in the design being edited",
	(await host.isVisible()) && /^In corporations/.test(await status()),
	await status(),
);

// --- A component that no design includes.
await pickDesign("New component");
await p.locator(".dialog input").first().fill("Lonely");
await p.keyboard.press("Enter");
await settle();
const lonely = "components/lonely.component.json";
ok(
	"a new component opens on its own, without the panel",
	(await host.count()) === 0,
);
await p.click('button[aria-label="Add a text layer"]');
await settle();
const text = p
	.locator('[data-testid=inspector-panel] .cm-content[aria-label="text"]')
	.first();
await text.click();
await p.keyboard.press("Control+A");
await p.keyboard.type("{who}");
await p.keyboard.press("Escape");
await p.keyboard.press("Tab");
await settle();
await row("text1").locator(".row").click();
await p.keyboard.press("Escape");
await settle();
ok("now the panel shows", await host.isVisible());
ok(
	"it says no design includes it",
	/no design includes it/.test(await host.innerText()),
	await host.innerText(),
);
ok(
	"and names the missing one",
	(await host.locator('[aria-label="Missing names"] li').allInnerTexts()).some(
		(t) => t.startsWith("who"),
	),
);
await p.screenshot({ path: "../design-mockups/shell/component-missing.png" });
await host.locator('select[aria-label="Type of who"]').selectOption("text");
await host.locator('button:has-text("Add param")').click();
await settle();
const lone = JSON.parse(await fileText(lonely));
ok(
	"the name becomes a param",
	lone.params?.who?.type === "text" && lone.params.who.default === "",
	JSON.stringify(lone.params),
);
ok(
	"and it draws on its own",
	/'who' is a param of the component now\./.test(await status()) &&
		(await p.locator("[data-testid=host-dim]").count()) === 0 &&
		(await p.locator(".stage-wrap canvas").count()) >= 1,
	await status(),
);
ok("the panel is gone", (await host.count()) === 0);

ok("no page errors", logs.length === 0, logs.join("\n"));
await b.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
