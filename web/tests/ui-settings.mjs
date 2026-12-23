// The settings window (user and project tabs, Ctrl+, the jump palette and
// the project menu), what each user setting does and that it is kept; the
// panel splitters of every stage (drag, keys, double-click, remembered,
// clamped, reset layout); collapse all / expand all; Esc and Ctrl+, with
// something over the window; and the top bar in narrow windows.
//
//   node tests/ui-settings.mjs [http://localhost:4173/]
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const b = await chromium.launch();
const ctx = await b.newContext({
	viewport: { width: 1366, height: 768 },
	colorScheme: "light",
});
await ctx.addInitScript(() =>
	localStorage.setItem(
		"yoshida.telemetry",
		JSON.stringify({ level: "off", notice: 1 }),
	),
);
const p = await ctx.newPage();
const errors = [];
let failed = 0;
p.on("pageerror", (e) => errors.push(e.message));
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const id = (t) => p.locator(`[data-testid="${t}"]`);
const win = id("settings-window");
const eventually = async (fn, ms = 6000) => {
	for (const end = Date.now() + ms; Date.now() < end; ) {
		if (await fn()) return true;
		await p.waitForTimeout(50);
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
const blur = () => p.evaluate(() => document.activeElement?.blur());
const css = (name) =>
	p.evaluate(
		(n) => getComputedStyle(document.documentElement).getPropertyValue(n),
		name,
	);
const stored = (key) =>
	p.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "null"), key);

const enc = (o) => new TextEncoder().encode(JSON.stringify(o, null, 2));
const text = (tid, y) => ({
	id: tid,
	type: "text",
	at: { x: 10, y },
	size: 20,
	text: "{title}",
});
const files = {
	"yoshida.json": {
		format: 1,
		name: "Settings test",
		languages: { source: "en", targets: ["de"] },
		sets: [
			{
				name: "one",
				design: "designs/a.design.json",
				cards: "cards/a.cards.json",
			},
			{ name: "two", design: "designs/a.design.json" },
		],
	},
	"designs/a.design.json": {
		format: 1,
		name: "A",
		canvas: { width: 200, height: 300 },
		params: {
			title: { type: "text", default: "T", group: "Texts" },
			body: { type: "text", default: "B", group: "More" },
			steps: { type: "list", item: { name: "text" }, default: [] },
		},
		layers: [
			{
				id: "outer",
				type: "group",
				layers: [
					text("t1", 20),
					{ id: "inner", type: "group", layers: [text("t2", 60)] },
				],
			},
			{ ...text("t3", 90), tag: "red" },
		],
	},
	"cards/a.cards.json": {
		format: 1,
		design: "../designs/a.design.json",
		cards: [
			{ id: "c1", title: "One", steps: [{ name: "x" }] },
			{ id: "c2", title: "Two" },
		],
	},
};
await p.goto(base);
await rendered();
await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
await (await chooser).setFiles({
	name: "s.yoshida",
	mimeType: "application/zip",
	buffer: Buffer.from(
		zipSync(
			Object.fromEntries(
				Object.entries(files).map(([k, v]) => [`s/${k}`, enc(v)]),
			),
		),
	),
});
await p.waitForSelector('li[data-id="outer"]');
await rendered();

// ------------------------------------------------------------ opening it

for (const [key, name] of [
	["1", "project"],
	["2", "design"],
	["3", "data"],
	["4", "translate"],
	["5", "review"],
]) {
	await blur();
	await p.keyboard.press(`Alt+${key}`);
	await p.waitForTimeout(150);
	await p.keyboard.press("Control+,");
	ok(`Ctrl+, opens it in ${name}`, await win.isVisible());
	await p.keyboard.press("Escape");
	ok(`Esc closes it in ${name}`, (await win.count()) === 0);
}
await p.keyboard.press("Alt+2");
await id("settings-button").click();
ok("the top bar button opens it", await win.isVisible());
await id("settings-button").click();
ok("and closes it", (await win.count()) === 0);
await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("Project settings")').click();
ok(
	"the project menu opens the project tab",
	(await id("settings-tab-project").getAttribute("aria-selected")) === "true",
);
await p.keyboard.press("Escape");
await p.keyboard.press("Control+k");
await p.keyboard.type("user settings");
await p.keyboard.press("Enter");
ok(
	"the palette opens the user tab",
	(await eventually(() => win.isVisible())) &&
		(await id("settings-tab-user").getAttribute("aria-selected")) === "true",
);
await id("settings-tab-user").focus();
await p.keyboard.press("ArrowRight");
ok("arrow keys change the tab", await id("setting-name").isVisible());

// ------------------------------------------------------------ the project tab

await id("setting-name").fill("Renamed");
await id("setting-name").press("Tab");
await id("settings-tab-user").click();
await id("settings-tab-project").click();
ok(
	"a project setting is written",
	(await id("setting-name").inputValue()) === "Renamed",
);
ok(
	"fields keep a margin from the window's edge",
	await p.evaluate(() => {
		const w = document.querySelector("[data-testid=settings-window]");
		const f = document.querySelector("[data-testid=setting-name]");
		const l = f.closest("label").querySelector("span");
		return (
			l.getBoundingClientRect().left +
				Number.parseFloat(getComputedStyle(l).paddingLeft) -
				w.getBoundingClientRect().left >=
			8
		);
	}),
);
const sets = id("settings-cat-sets");
await sets.locator("[data-testid=expand-all]").click();
ok(
	"expand all opens every set",
	(await id("settings-set-detail").count()) === 2,
);
await sets.locator("[data-testid=collapse-all]").click();
ok("collapse all closes them", (await id("settings-set-detail").count()) === 0);
const top = win.locator(".tabs");
await top.locator("[data-testid=collapse-all]").click();
ok("categories collapse", (await id("setting-name").count()) === 0);
await top.locator("[data-testid=expand-all]").click();
ok("and expand", await id("setting-name").isVisible());

// ------------------------------------------------------------ user settings

await id("settings-tab-user").click();
const theme = () =>
	p.evaluate(() => document.documentElement.dataset.theme ?? "");
await win.locator("label:has([data-testid=setting-theme-dark])").click();
ok("the theme applies", (await theme()) === "dark");
ok(
	"the top bar's button follows",
	(await p.locator("button.theme").getAttribute("aria-label")) ===
		"Theme: dark",
);
await p.click("button.theme");
ok(
	"and the window follows the button",
	(await theme()) === "" && (await id("setting-theme-system").isChecked()),
);

const exportsShown = () =>
	p.locator(".exports .btn-group > button").allInnerTexts();
await id("setting-export-zip").uncheck();
ok(
	"a quick export button goes",
	JSON.stringify(await exportsShown()) === '["PNG","PDF","Export…"]',
);
for (const x of ["png", "pdf", "more"])
	await id(`setting-export-${x}`).uncheck();
ok("none is possible", !(await p.locator(".exports").isVisible()));
await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("Export cards")').click();
ok(
	"export is in the project menu",
	await p.locator("#export-title").isVisible(),
);
const dialog = p.locator('[aria-labelledby="export-title"]');
const d0 = await dialog.boundingBox();
await dialog.locator(".grip").focus();
await p.keyboard.press("Shift+ArrowRight");
const d1 = await dialog.boundingBox();
await dialog.locator(".grip").dblclick();
const d2 = await dialog.boundingBox();
ok(
	"the export dialog resizes and resets",
	Math.abs(d1.width - d0.width - 40) <= 1 && Math.abs(d2.width - d0.width) <= 1,
	`${d0.width} ${d1.width} ${d2.width}`,
);
await p.keyboard.press("Escape");
ok("Esc closes the dialog, not the settings", await win.isVisible());

const red = await css("--tag-red");
const accent = await css("--accent");
const themed = async () => {
	const out = [];
	for (const t of ["err", "warn-text", "ok", "file-cards", "syn-string"])
		out.push(await css(`--${t}`));
	return out;
};
const before = await themed();
await id("setting-palette-red-green").check();
ok("a colour theme changes the tags", (await css("--tag-red")) !== red);
ok(
	"and errors, warnings, approvals, files and code",
	JSON.stringify(await themed()) !== JSON.stringify(before) &&
		(await themed()).every((v, i) => v !== before[i]),
);
ok(
	"the swatches of a theme are evenly spaced",
	await win.evaluate((w) =>
		[...w.querySelectorAll(".sws")].every((row) => {
			const at = [...row.children].map((c) => c.getBoundingClientRect());
			const gaps = at.slice(1).map((r, i) => r.left - at[i].right);
			return at.length === 12 && Math.max(...gaps) - Math.min(...gaps) < 0.1;
		}),
	),
);
ok("and not the accent", (await css("--accent")) === accent);
const chroma = () =>
	p.evaluate(() => {
		const c = document.createElement("canvas").getContext("2d");
		const el = document.createElement("i");
		el.style.color = "var(--accent)";
		document.body.append(el);
		c.fillStyle = getComputedStyle(el).color;
		el.remove();
		c.fillRect(0, 0, 1, 1);
		const [r, g, bl] = c.getImageData(0, 0, 1, 1).data;
		return Math.max(r, g, bl) - Math.min(r, g, bl);
	});
const full = await chroma();
await win.locator("label:has([data-testid=setting-saturation-medium])").click();
const medium = await chroma();
await win.locator("label:has([data-testid=setting-saturation-low])").click();
const low = await chroma();
ok(
	"saturation: low < medium < full",
	low < medium && medium < full && low > 0,
	`${low} ${medium} ${full}`,
);
const saved = await stored("yoshida.settings");
ok(
	"the settings are kept",
	saved.palette === "red-green" &&
		saved.saturation === "low" &&
		saved.quickExport.length === 0,
	JSON.stringify(saved),
);

// Another tab follows.
const q = await ctx.newPage();
await q.goto(base);
await q.waitForSelector(".project-btn");
ok(
	"they apply after a load",
	(await q.evaluate(() => document.documentElement.dataset.palette)) ===
		"red-green" && (await q.locator(".exports .btn-group").count()) === 0,
);
await id("setting-palette-standard").check();
for (const x of ["png", "zip", "pdf", "more"])
	await id(`setting-export-${x}`).check();
await win.locator("label:has([data-testid=setting-saturation-full])").click();
await q.waitForTimeout(300);
ok(
	"a change in one tab reaches the other",
	(await q.evaluate(() => document.documentElement.dataset.palette)) ===
		"standard" &&
		(await q.locator(".exports .btn-group > button").count()) === 4,
);
await q.close();
ok("full saturation is the plain colour", (await css("--accent")) === accent);

// ------------------------------------------------------------ performance

{
	const pick = async (label, option) => {
		await win.locator(`button[aria-label="${label}"]`).click();
		await p.getByRole("option", { name: option }).first().click();
	};
	const shown = (label) =>
		win.locator(`button[aria-label="${label}"]`).innerText();
	const cores = "Cores to render on";
	const memory = "Memory for rendering";
	ok(
		"cores and memory are on Auto, with what that is",
		/^Auto \(\d+\)$/.test((await shown(cores)).trim()) &&
			/^Auto \([12] GB\)$/.test((await shown(memory)).trim()),
		`${await shown(cores)}, ${await shown(memory)}`,
	);
	await pick(cores, /^1$/);
	await pick(memory, "512 MB");
	const kept = await stored("yoshida.settings");
	ok(
		"both are kept",
		kept.cores === 1 && kept.memory === 512,
		JSON.stringify(kept),
	);
	/** The render workers after the Review stage drew its proxies. */
	const workers = async () => {
		await p.keyboard.press("Escape");
		await blur();
		await p.keyboard.press("2");
		await p.keyboard.press("5");
		await p.waitForFunction(() => {
			const t = document.querySelectorAll("[data-testid=review-thumb]");
			return t.length && [...t].every((e) => e.dataset.rendered === "true");
		});
		const n = p.workers().length;
		await p.keyboard.press("2");
		await p.keyboard.press("Control+,");
		await win.waitFor();
		return n;
	};
	ok("one core: no workers beside the preview's", (await workers()) === 1);
	const all = await p.evaluate(() => navigator.hardwareConcurrency);
	if (all > 1) {
		await pick(cores, /^2$/);
		await p.reload();
		await rendered();
		await p.keyboard.press("Control+,");
		const n = await workers();
		ok("two cores: at most two beside it", n >= 2 && n <= 3, `${n}`);
	}
	await pick(cores, "Auto");
	await pick(memory, "Auto");
}

// ------------------------------------------------------------ where it is kept

const where = () => win.locator(".where").innerText();
ok(
	"on the web the settings are kept in this browser",
	(await where()) === "Kept in this browser, for every project",
);
{
	const app = await b.newContext({ viewport: { width: 1366, height: 768 } });
	await app.addInitScript(() => {
		window.__TAURI_INTERNALS__ = { invoke: async () => null };
		// An older version's palette, which coloured the layer tags only.
		localStorage.setItem("yoshida.settings", '{"palette":"okabe-ito"}');
	});
	const a = await app.newPage();
	a.on("pageerror", (e) => errors.push(e.message));
	await a.goto(base);
	await a.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);
	await a.keyboard.press("Control+,");
	const w = a.locator("[data-testid=settings-window]");
	ok(
		"in the desktop app they are kept on this computer",
		(await w.locator(".where").innerText()) ===
			"Kept on this computer, for every project",
	);
	ok(
		"an older palette choice carries over",
		await w.locator("[data-testid=setting-palette-red-green]").isChecked(),
	);
	/** The page's words, tooltips and labels that name a browser. */
	const named = () =>
		a.evaluate(() => {
			const out = [];
			for (const e of document.querySelectorAll("body *")) {
				for (const k of ["title", "aria-label", "placeholder", "data-tip"])
					if (/browser/i.test(e.getAttribute(k) ?? ""))
						out.push(e.getAttribute(k));
				for (const n of e.childNodes)
					if (n.nodeType === 3 && /browser/i.test(n.data)) out.push(n.data);
			}
			return out;
		});
	const found = await named();
	await w.locator("[data-testid=settings-tab-project]").click();
	found.push(...(await named()));
	await a.keyboard.press("Escape");
	await a.click(".project-btn");
	found.push(...(await named()));
	await a.keyboard.press("Escape");
	await a.click("[data-testid=privacy-button]");
	found.push(...(await named()));
	await a.keyboard.press("Escape");
	for (const s of ["project", "data", "translate", "review", "design"]) {
		await a.click(`[data-stage=${s}]`);
		await a.waitForTimeout(300);
		found.push(...(await named()));
	}
	for (const s of ["overview", "stats", "settings", "backup"]) {
		await a.click("[data-stage=project]");
		const tab = a.locator(`[data-testid=project-section-${s}]`);
		if (await tab.count()) {
			await tab.click();
			await a.waitForTimeout(200);
			found.push(...(await named()));
		}
	}
	ok("the desktop app names no browser", !found.length, found.join(" | "));
	await app.close();
}

// ------------------------------------------------------------ the window itself

const box = () => p.locator('.win[aria-label="Settings"]').boundingBox();
const w0 = await box();
const grip = p.locator('.win[aria-label="Settings"] .grip');
await grip.focus();
await p.keyboard.press("Shift+ArrowLeft");
await p.keyboard.press("ArrowUp");
let w1 = await box();
ok(
	"arrow keys on the corner resize the window",
	w1.width === w0.width - 40 && w1.height === w0.height - 10,
);
await grip.dblclick();
w1 = await box();
ok("double-click resets it", w1.width === w0.width && w1.height === w0.height);
await p.mouse.move(w1.x + w1.width - 2, w1.y + 200);
await p.mouse.down();
await p.mouse.move(w1.x + w1.width - 82, w1.y + 200);
await p.mouse.up();
ok(
	"the right edge resizes it",
	Math.abs((await box()).width - w0.width + 80) <= 1,
);
await p.keyboard.press("Escape");

// ------------------------------------------------------------ panels

const split = (panel) => p.locator(`[data-panel="${panel}"] .split`);
/** The size of the panel beside a splitter. */
const sizeOf = (panel, axis) =>
	p.evaluate(
		([n, a]) => {
			const e = document.querySelector(`[data-panel="${n}"]`);
			const after = !/left|files|settings/.test(n);
			const side = after ? "nextElementSibling" : "previousElementSibling";
			const r = (e[side] ?? e.parentElement[side]).getBoundingClientRect();
			return a === "x" ? r.width : r.height;
		},
		[panel, axis],
	);

/** Drag, keys and double-click of one splitter. `sign` -1: the panel is after it. */
async function tryPanel(panel, axis, sign, change = -30) {
	const s = split(panel);
	const at = await s.boundingBox();
	const before = await sizeOf(panel, axis);
	const x = at.x + at.width / 2;
	const y = at.y + at.height / 2;
	const by = sign * change;
	await p.mouse.move(x, y);
	await p.mouse.down();
	await p.mouse.move(axis === "x" ? x + by : x, axis === "y" ? y + by : y, {
		steps: 3,
	});
	await p.mouse.up();
	const dragged = await sizeOf(panel, axis);
	ok(
		`${panel}: dragging resizes`,
		Math.abs(before + change - dragged) <= 2,
		`${before} ${dragged}`,
	);
	await s.focus();
	const more =
		axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
	await p.keyboard.press(more[sign > 0 ? 1 : 0]);
	const keyed = await sizeOf(panel, axis);
	ok(
		`${panel}: arrow keys resize`,
		Math.abs(keyed - dragged - 10) <= 1,
		`${keyed}`,
	);
	ok(
		`${panel}: remembered`,
		typeof (await stored("yoshida.layout"))?.[panel] === "number",
	);
	await s.dblclick();
	const reset = await sizeOf(panel, axis);
	ok(
		`${panel}: double-click resets`,
		Math.abs(reset - before) <= 1,
		`${reset}`,
	);
}

await blur();
await p.keyboard.press("Alt+2");
await tryPanel("left", "x", 1);
await tryPanel("right", "x", -1);
await tryPanel("bottom", "y", -1);
await p.locator('button:has-text("Advanced (JSON)")').click();
await tryPanel("files", "x", 1);
await tryPanel("preview", "x", -1);
await p.locator('button:has-text("Builder")').first().click();
await blur();
await p.keyboard.press("Alt+1");
await id("project-section-overview").click();
await tryPanel("project.detail", "x", -1);
await id("project-section-stats").click();
await tryPanel("project.stats", "x", -1);
await id("project-section-settings").click();
await tryPanel("project.settings", "x", 1);
await blur();
await p.keyboard.press("Alt+3");
await id("stage-data").waitFor();
await tryPanel("data.left", "x", 1);
await tryPanel("data.right", "x", -1);
await tryPanel("data.review", "y", -1);
await p
	.locator('[data-testid=stage-data] [role=gridcell]:has-text("x")')
	.last()
	.dblclick();
await id("list-drawer")
	.waitFor({ timeout: 4000 })
	.catch(() => {});
await tryPanel("data.list", "y", -1, 30);
await blur();
await p.keyboard.press("Alt+4");
await id("stage-translate").waitFor();
await p.waitForSelector('[data-panel="translate.right"]');
await tryPanel("translate.left", "x", 1);
await tryPanel("translate.right", "x", -1);
if (await split("translate.details").count())
	await tryPanel("translate.details", "y", -1, 30);
else ok("translate.details has a splitter", false);
await blur();
await p.keyboard.press("Alt+5");
await id("stage-review").waitFor();
await tryPanel("review.left", "x", 1);
await tryPanel("review.right", "x", -1);
await tryPanel("review.marks", "y", -1);

// As wide as it goes: the middle keeps its room, also in a smaller window.
await split("review.right").focus();
await p.keyboard.press("End");
const centre = () =>
	p.evaluate(
		() =>
			document.querySelector(".rstage .centre").getBoundingClientRect().width,
	);
ok(
	"a panel leaves the middle its room",
	(await centre()) >= 299,
	`${await centre()}`,
);
await p.setViewportSize({ width: 900, height: 700 });
ok(
	"also when the window shrinks",
	await eventually(async () => (await centre()) >= 299),
	`${await centre()}`,
);
ok(
	"the stage fills a narrow window, no more",
	await eventually(() =>
		p.evaluate(() => {
			const d = document.documentElement;
			return d.scrollWidth <= innerWidth && d.scrollHeight <= innerHeight;
		}),
	),
);
await p.setViewportSize({ width: 1366, height: 768 });
await p.reload();
await id("stage-review").waitFor();
await p.waitForSelector('[data-panel="review.right"]');
ok(
	"the size is there after a reload",
	(await sizeOf("review.right", "x")) > 600,
);

await p.keyboard.press("Control+,");
await id("settings-tab-user").click();
await id("setting-reset-layout").click();
ok(
	"reset layout: the panel",
	Math.abs((await sizeOf("review.right", "x")) - 320) <= 1,
);
ok("reset layout: the open window", (await box()).width === w0.width);
ok(
	"reset layout: nothing is stored",
	(await stored("yoshida.layout")) === null,
);
await p.keyboard.press("Escape");

// ------------------------------------------------------------ collapse all, expand all

const all = async (scope, what, count, min = 0) => {
	const area = p.locator(scope);
	const n0 = await count();
	await area.locator("[data-testid=collapse-all]").first().click();
	const n1 = await count();
	await area.locator("[data-testid=expand-all]").first().click();
	const n2 = await count();
	ok(
		`${what}: collapse and expand all`,
		n1 === min && n2 === n0 && n0 > min,
		`${n0} ${n1} ${n2}`,
	);
};
await blur();
await p.keyboard.press("Alt+1");
await id("project-section-overview").click();
await all("[data-testid=project-table]", "designs", () =>
	id("project-row-set").count(),
);
await blur();
await p.keyboard.press("Alt+2");
const nav = "[data-testid=nav-panel]";
await p.locator(`${nav} [role=tab]:has-text("Layers")`).click();
await all(
	nav,
	"layer groups",
	() => p.locator(`${nav} li[data-id]`).count(),
	2,
);
await p.locator(`${nav} [role=tab]:has-text("Params")`).click();
await all(nav, "param groups", () => p.locator(`${nav} .param`).count());
await p.locator(`${nav} [role=tab]:has-text("Card data")`).click();
await all(nav, "card form groups", () => p.locator(`${nav} .fld`).count(), 1);
await p.locator(`${nav} [role=tab]:has-text("Files")`).click();
await all(
	nav,
	"folders",
	() => p.locator(`${nav} li[data-path$=".json"]`).count(),
	1,
);
const insp = "[data-testid=inspector-panel]";
const fields = () =>
	p.locator(`${insp} section > :visible:not(h3):not(.section-head)`).count();
await all(insp, "inspector sections", fields);
await p.locator(`${insp} h3:text-is("Design")`).click();
ok(
	"one inspector section folds, and is remembered",
	!(await p
		.locator(`${insp} section:has(h3:text-is("Design")) input`)
		.first()
		.isVisible()) &&
		(await stored("yoshida.folds.inspector")).includes("design"),
);
await p.locator(`${insp} h3:text-is("Design")`).click();
await blur();
await p.keyboard.press("Control+Shift+F");
await id("search-find").fill("title");
await id("search-hit").first().waitFor();
await all("[data-testid=search-window]", "search files", () =>
	id("search-hit").count(),
);

await p.keyboard.press("Escape");

// ------------------------------------------------------------ keys over the window

await blur();
await p.keyboard.press("Control+,");
await id("settings-tab-project").click();
const title = id("settings-set-title").first();
await title.fill("Typed, not left");
await p.keyboard.press("Control+,");
ok(
	"Ctrl+, closes the window",
	await eventually(async () => !(await win.count())),
);
await p.keyboard.press("Control+,");
ok(
	"and the field being typed in was written",
	await eventually(
		async () => (await title.inputValue()) === "Typed, not left",
	),
);

await id("settings-tab-user").click();
await win.locator('button:has-text("Privacy and usage")').click();
const privacy = id("telemetry-window");
await privacy.waitFor();
await p.keyboard.press("Escape");
ok(
	"Esc closes the privacy window, not the settings under it",
	(await eventually(async () => !(await privacy.count()))) &&
		(await win.isVisible()),
);

await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("Rename")').first().click();
const ask = p.locator('[aria-modal="true"]');
await ask.waitFor();
await p.waitForTimeout(100);
await p.keyboard.press("Escape");
ok(
	"Esc closes a dialog over the settings, not the settings",
	(await eventually(async () => !(await ask.count()))) &&
		(await win.isVisible()),
);
await win.locator('[role="tab"]').first().focus();
await p.keyboard.press("Escape");
ok(
	"the next Esc closes them",
	await eventually(async () => !(await win.count())),
);

// ------------------------------------------------------------ two sets with one name

await p.keyboard.press("Control+,");
await id("settings-tab-project").click();
const second = id("settings-set-name").nth(1);
await second.fill("one");
await p.keyboard.press("Escape");
for (const s of ["project", "data", "translate", "review"]) {
	await p.click(`[data-stage=${s}]`);
	await p.waitForTimeout(300);
}
ok(
	"every stage still opens with a set name used twice",
	(await id("review-set").count()) === 2 && !errors.length,
	errors.join("; "),
);
await p.keyboard.press("Control+,");
await second.fill("two");
await p.keyboard.press("Escape");
await p.click("[data-stage=design]");

// ------------------------------------------------------------ the top bar

await p.evaluate(() => {
	const v = JSON.parse(localStorage.getItem("yoshida.settings") ?? "{}");
	delete v.quickExport;
	localStorage.setItem("yoshida.settings", JSON.stringify(v));
});
await p.reload();
await rendered();
for (const width of [1366, 1280, 1100, 1024, 900]) {
	await p.setViewportSize({ width, height: 700 });
	await p.waitForTimeout(100);
	const bar = await p.evaluate(() => {
		const top = document.querySelector(".top");
		const saved = top.querySelector(".saved .text");
		return {
			h: top.offsetHeight,
			over: top.scrollWidth - top.clientWidth,
			cut: saved.scrollWidth - saved.clientWidth,
			text: saved.innerText,
		};
	});
	ok(
		`the top bar is one row at ${width}px, nothing cut off`,
		bar.h < 50 && bar.over <= 0 && bar.cut <= 0 && /^Saved/.test(bar.text),
		JSON.stringify(bar),
	);
}

ok("no page errors", !errors.length, errors.join("; "));
if (failed) console.log(`${failed} failed`);
await b.close();
process.exit(failed ? 1 : 0);
