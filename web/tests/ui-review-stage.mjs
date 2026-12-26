// The Review stage: every card of every set as a thumbnail with its status,
// the status, set and problem filters, keyboard review (approve, needs
// changes, comment, next), the large view, export from there, and the
// before/after of a card changed since its approval (with a picture kept at
// approval in this browser, and the honest message when there is none).
// Then 100 sets with 2,000 cards: thumbnails only for the cards in view and
// a bounded number kept. In between, the guards of marking and the keys
// (refused marks, held keys, hidden cards, floating windows), shared ids,
// broken designs, and the kept pictures (after needs changes, pruning,
// storage that fails, a slow load, a deleted card). Screenshots at 1280x720 go to SHOTS (default
// ../design-mockups/shell).
//
//   node tests/ui-review-stage.mjs [http://localhost:4173/]
import { mkdirSync } from "node:fs";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = process.env.SHOTS ?? "../design-mockups/shell";
mkdirSync(shots, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 } });
await ctx.addInitScript(() => {
	if (!localStorage.getItem("yoshida.telemetry"))
		localStorage.setItem(
			"yoshida.telemetry",
			JSON.stringify({ level: "off", notice: 1 }),
		);
	localStorage.removeItem("yoshida.review-stage");
	// The scale of every picture asked from the render worker.
	window.__renders = [];
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (m, ...rest) {
		if (m?.op === "render" && m.args?.format === "rgba")
			window.__renders.push(m.args.scale);
		return post.call(this, m, ...rest);
	};
});
await ctx.route("**/api/capabilities", (r) =>
	r.fulfill({ status: 404, body: "" }),
);
const p = await ctx.newPage();
const errors = [];
let failed = 0;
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
const hash = () => p.evaluate(() => decodeURIComponent(location.hash));
const shot = (name) => p.screenshot({ path: `${shots}/${name}.png` });
const until = (fn, arg, timeout = 8000) =>
	p.waitForFunction(fn, arg, { timeout }).then(
		() => true,
		() => false,
	);
/** Polls an async check until it holds (or the time is up). */
const eventually = async (fn, timeout = 8000) => {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		if (await fn()) return true;
		await p.waitForTimeout(150);
	}
	return false;
};
const blur = () => p.evaluate(() => document.activeElement?.blur());

/** A file as saved in this browser. */
const stored = (path) =>
	p.evaluate(async (path) => {
		const db = await new Promise((res, rej) => {
			const r = indexedDB.open("yoshida");
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const tx = db.transaction(["meta", "files"], "readonly");
		const get = (req) =>
			new Promise((r) => (req.onsuccess = () => r(req.result)));
		const metas = await get(tx.objectStore("meta").getAll());
		if (!metas.length) return null;
		metas.sort((a, b) => b.updated - a.updated);
		const files = await get(tx.objectStore("files").get(metas[0].id));
		const d = files?.get(path);
		db.close();
		return d ? new TextDecoder().decode(d) : null;
	}, path);
/** How many approval pictures this browser keeps. */
const pictures = () =>
	p.evaluate(async () => {
		const db = await new Promise((res, rej) => {
			const r = indexedDB.open("yoshida-approved");
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		if (!db.objectStoreNames.contains("pictures")) return 0;
		const n = await new Promise((r) => {
			const q = db.transaction("pictures").objectStore("pictures").count();
			q.onsuccess = () => r(q.result);
		});
		db.close();
		return n;
	});

const enc = (o) =>
	o instanceof Uint8Array
		? o
		: new TextEncoder().encode(
				typeof o === "string" ? o : JSON.stringify(o, null, 2),
			);
async function openZip(name, files) {
	await p.click(".project-btn");
	const chooser = p.waitForEvent("filechooser");
	await p
		.locator('.menu [role=menuitem]:has-text("Open project file")')
		.click();
	const zip = {};
	for (const [k, v] of Object.entries(files)) zip[`${name}/${k}`] = enc(v);
	await (await chooser).setFiles({
		name: `${name}.yoshida`,
		mimeType: "application/zip",
		buffer: Buffer.from(zipSync(zip)),
	});
	await rendered();
	await p.waitForTimeout(400);
}

const thumb = (set, id) =>
	p.locator(`[data-testid=review-thumb][data-set="${set}"][data-id="${id}"]`);
const thumbs = () => p.locator("[data-testid=review-thumb]");
const statusOf = (set, id) => thumb(set, id).getAttribute("data-status");
const count = async (id) =>
	Number(
		(
			await p.locator(`[data-testid=review-status-${id}] .num`).innerText()
		).replace(/,/g, "") || 0,
	);
const current = () => p.locator("[data-testid=review-current]").innerText();

// ------------------------------------------------------------ a small project

await p.goto(base);
await rendered();

const hero = {
	format: 1,
	name: "Hero",
	canvas: { width: 300, height: 420, background: "#FFFFFF" },
	params: {
		name: { type: "text", default: "" },
		color: { type: "color", default: "#3366CC" },
		art: { type: "image", default: "" },
	},
	layers: [
		{
			id: "band",
			type: "rect",
			box: { x: 0, y: 0, w: 300, h: 120 },
			fill: "color",
		},
		{
			id: "title",
			type: "text",
			text: "{name}",
			at: { x: 20, y: 200 },
			size: 30,
		},
		{
			id: "pic",
			type: "image",
			src: "{art}",
			box: { x: 20, y: 260, w: 100, h: 100 },
			visible: "art != ''",
		},
	],
};
const svg =
	'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#c33"/></svg>';
const small = {
	"yoshida.json": {
		format: 1,
		name: "Review test",
		sets: [
			{
				name: "heroes",
				design: "designs/hero.design.json",
				cards: "cards/heroes.cards.json",
			},
			{
				name: "villains",
				design: "designs/hero.design.json",
				cards: "cards/villains.cards.json",
			},
		],
	},
	"designs/hero.design.json": hero,
	"art/1.svg": svg,
	"cards/heroes.cards.json": {
		format: 1,
		design: "designs/hero.design.json",
		cards: [
			{ id: "h1", name: "Ann", art: "art/1.svg" },
			{ id: "h2", name: "Bo" },
			{ id: "h3", name: "Cy", art: "art/missing.svg" },
		],
	},
	"cards/villains.cards.json": {
		format: 1,
		design: "designs/hero.design.json",
		cards: [
			{ id: "v1", name: "Dax", color: "#AA2222" },
			{ id: "v2", name: "Eve", color: "#22AA22" },
		],
	},
	// An approval made elsewhere: this browser has no picture of it.
	"qa.json": {
		format: 2,
		cards: {
			"cards/villains.cards.json": {
				v1: { status: "approved", hash: "00000000000000", by: "kai" },
			},
		},
	},
};
await openZip("review-test", small);
await p.keyboard.press("5");
await p.locator("[data-testid=stage-review]").waitFor();
ok(
	"key 5 opens the Review stage",
	await p.locator("[data-testid=stage-review]").isVisible(),
);
ok(
	"every card is a thumbnail",
	(await thumbs().count()) === 5,
	`${await thumbs().count()}`,
);
ok(
	"thumbnails are drawn",
	await until(
		() =>
			document.querySelectorAll(
				"[data-testid=review-thumb][data-rendered=true]",
			).length === 5,
		null,
		15000,
	),
	`${await p.locator("[data-testid=review-thumb][data-rendered=true]").count()}`,
);
ok(
	"a heading per set when all sets are shown",
	(await p.locator("[data-testid=review-grid-head]").count()) === 2,
);
ok(
	"status counts",
	(await count("all")) === 5 &&
		(await count("unreviewed")) === 4 &&
		(await count("stale")) === 1 &&
		(await count("review")) === 5,
	`${await count("all")} ${await count("unreviewed")} ${await count("stale")}`,
);
ok(
	"an approval of other content is stale",
	(await statusOf("villains", "v1")) === "stale",
);
await shot("review");

// Sizes: every card is rendered once, and the size only scales it.
const renders = () => p.evaluate(() => window.__renders.length);
const size = async (s) => {
	await p.click(`[data-testid=review-size-${s}]`);
	await p.waitForTimeout(900);
};
const width = async () =>
	(await thumb("heroes", "h1").locator("img").boundingBox()).width;
const progress = p.locator("[data-testid=review-progress]");
ok(
	"the progress goes once every proxy is there",
	await progress.waitFor({ state: "hidden", timeout: 3000 }).then(
		() => true,
		() => false,
	),
);
const m = await width();
let before = await renders();
for (const s of ["s", "l", "m", "s", "m"]) await size(s);
ok(
	"changing the size renders nothing again",
	(await renders()) === before,
	`${(await renders()) - before}`,
);
await size("l");
ok("the proxy is scaled to the size", (await width()) > m * 1.2);
// The one proxy is made for L, so no size up to L scales it up (soft).
const pixels = () =>
	thumb("heroes", "h1")
		.locator("img")
		.evaluate((i) => i.naturalWidth - i.clientWidth * devicePixelRatio);
ok("L shows the proxy without scaling it up", (await pixels()) >= -1);
await size("m");
ok("M scales the same picture down", (await pixels()) > 20);
await size("xl");
const sharp = p.locator("[data-testid=review-thumb][data-sharp=true]");
const larger = (await renders()) - before;
ok("XL is about two and a half times as large", (await width()) > m * 2.5);
ok(
	"XL sharpens the cards on screen, and only those",
	larger > 0 && larger < 5 && (await sharp.count()) === larger,
	`${larger} renders, ${await sharp.count()} sharp`,
);
await shot("review-xl");
before = await renders();
await size("m");
await size("xl");
ok(
	"the larger renders are kept too",
	(await renders()) === before && (await sharp.count()) === larger,
	`${(await renders()) - before}`,
);
await size("m");

// Picking a card makes it the place.
await thumb("heroes", "h2").click();
ok("clicking a thumbnail picks the card", (await current()) === "h2");
ok(
	"the address follows",
	/^#\/review\/heroes\/h2/.test(await hash()),
	await hash(),
);
await blur();

await p.keyboard.press("ArrowDown");
ok(
	"↓ goes to the card a row below, past the set's heading",
	(await current()) === "v2",
	await current(),
);
await p.keyboard.press("ArrowUp");
ok("↑ comes back", (await current()) === "h2", await current());

// ------------------------------------------------------------ keyboard review

await p.keyboard.press("a");
ok(
	"A approves",
	await until(
		() =>
			document.querySelector('[data-testid=review-thumb][data-id="h2"]')
				?.dataset.status === "approved",
	),
);
ok(
	"qa.json records it",
	await eventually(
		async () =>
			JSON.parse((await stored("qa.json")) ?? "{}").cards?.[
				"cards/heroes.cards.json"
			]?.h2?.status === "approved",
	),
);
ok(
	"a picture of the approved card is kept in this browser",
	(await until(
		() =>
			!/keeping/.test(
				document.querySelector("[data-testid=review-summary]")?.textContent ??
					"",
			),
		null,
		10000,
	)) && (await pictures()) >= 1,
	`${await pictures()}`,
);
await p.keyboard.press("j");
ok("J goes to the next card", (await current()) === "h3");
await p.keyboard.press("k");
await p.keyboard.press("k");
ok("K goes back", (await current()) === "h1");
await p.keyboard.press("n");
ok(
	"N marks needs changes",
	await until(
		() =>
			document.querySelector('[data-testid=review-thumb][data-id="h1"]')
				?.dataset.status === "needs-changes",
	),
);
await p.keyboard.press("c");
ok(
	"C focuses the comment field",
	await p.evaluate(() =>
		document.activeElement?.classList.contains("composer"),
	),
);
await p.keyboard.type("Title too small");
await p.keyboard.press("Enter");
ok(
	"the comment is saved",
	await until(
		() =>
			!!document.querySelector(
				'[data-testid=review-thumb][data-id="h1"] .chip.open',
			),
	),
);
await blur();
await p.keyboard.press("x");
ok(
	"X clears the mark, the open comment still asks for changes",
	(await statusOf("heroes", "h1")) === "needs-changes",
);

// The status filter and stepping through what it keeps.
await p.click("[data-testid=review-status-unreviewed]");
ok(
	"filter by status",
	(await thumbs().count()) === 2,
	`${await thumbs().count()}`,
);
await p.click("[data-testid=review-status-review]");
ok(
	"still to review",
	(await thumbs().count()) === 4,
	`${await thumbs().count()}`,
);
await thumb("heroes", "h3").click();
await blur();
await p.keyboard.press("u");
ok(
	"U goes to the next card still to review",
	(await current()) === "v1",
	await current(),
);
await p.click("[data-testid=review-status-all]");

// Next after a mark.
await p.click("[data-testid=review-advance]");
await thumb("heroes", "h3").click();
await blur();
await p.keyboard.press("a");
ok(
	"A with next after a mark approves and moves on",
	(await until(
		() =>
			document.querySelector("[data-testid=review-current]")?.textContent ===
			"v1",
	)) && (await statusOf("heroes", "h3")) === "approved",
	await current(),
);
await p.click("[data-testid=review-advance]");
await until(
	() =>
		!/keeping/.test(
			document.querySelector("[data-testid=review-summary]")?.textContent ?? "",
		),
	null,
	10000,
);

// The set filter.
await p.click('[data-testid=review-set][data-set="villains"]');
ok(
	"filter by set",
	(await thumbs().count()) === 2 &&
		(await p.locator("[data-testid=review-grid-head]").count()) === 0,
);
await p.click("[data-testid=review-set-all]");

// The large view.
await thumb("heroes", "h2").click();
await p.keyboard.press("Enter");
ok(
	"Enter on a thumbnail shows the card large",
	await p.locator("[data-testid=review-large] canvas").isVisible(),
);
await p.keyboard.press("Escape");
ok(
	"Esc goes back to the grid",
	await p.locator("[data-testid=review-grid]").isVisible(),
);

// ------------------------------------------------------------ problems

await p.click("[data-testid=review-check]");
// A missing image is a warning in the editor (an error in `yoshida render`).
ok(
	"checking the cards finds the card with a missing image",
	await until(
		() =>
			Number(
				document.querySelector("[data-testid=review-problems-warnings] .num")
					?.textContent,
			) >= 1,
		null,
		15000,
	),
);
await p.click("[data-testid=review-problems-warnings]");
const withProblems = await thumbs().evaluateAll((els) =>
	els.map((e) => e.dataset.id),
);
ok("filter by problems", withProblems.join() === "h3", withProblems.join());
await p.click("[data-testid=review-problems-all]");

// ------------------------------------------------------------ before and after

// h2 was approved here; change it in Data, then look again.
await p.keyboard.press("Alt+3");
await p.locator("[data-testid=data-grid]").waitFor();
const col = await p.evaluate(() =>
	[
		...document.querySelectorAll("[data-testid=data-grid] [role=columnheader]"),
	].findIndex(
		(h) => h.querySelector("[data-testid]")?.dataset.testid === "sort-color",
	),
);
await p
	.locator(`[data-testid=data-grid] [data-r="1"][data-c="${col}"]`)
	.click();
await p.keyboard.type("#FF9900");
await p.locator("[data-testid=cell-editor]").waitFor();
await p.keyboard.press("Enter");
await p.waitForTimeout(400);
await p.keyboard.press("Alt+5");
await p.locator("[data-testid=stage-review]").waitFor();
ok(
	"an edited approved card shows as changed",
	await until(
		() =>
			document.querySelector('[data-testid=review-thumb][data-id="h2"]')
				?.dataset.status === "stale",
	),
	await statusOf("heroes", "h2"),
);
ok(
	"its thumbnail is drawn again",
	await until(
		() =>
			document.querySelector('[data-testid=review-thumb][data-id="h2"]')
				?.dataset.rendered === "true",
		null,
		10000,
	),
);
await thumb("heroes", "h2").click();
ok(
	"the card says why",
	/changed/i.test(await p.locator("[data-testid=review-why]").innerText()),
);
await p.click("[data-testid=review-show-diff]");
ok(
	"the diff compares with the kept picture",
	await until(
		() =>
			document.querySelector("[data-testid=review-diff]")?.dataset.state ===
			"ready",
		null,
		15000,
	),
	await p.locator("[data-testid=review-diff]").getAttribute("data-state"),
);
ok(
	"side by side",
	(await p.locator("[data-testid=review-diff-before]").isVisible()) &&
		(await p.locator("[data-testid=review-diff-after]").isVisible()),
);
const summary = await p
	.locator("[data-testid=review-diff-summary]")
	.innerText();
ok("it counts the changed pixels", /pixels changed/.test(summary), summary);
const whyText = await p.locator("[data-testid=review-diff-why]").innerText();
ok(
	"it names the changed value",
	/color/.test(whyText) && /#FF9900/i.test(whyText),
	whyText.replace(/\s+/g, " "),
);
await shot("review-diff");
await p.click("[data-testid=review-diff-swipe]");
await p.locator("[data-testid=review-swipe]").fill("0.3");
ok("swipe", await p.locator("[data-testid=review-swipe]").isVisible());
await shot("review-swipe");
await p.click("[data-testid=review-diff-pixels]");
ok(
	"changed pixels",
	await p.locator("[data-testid=review-diff-mask]").isVisible(),
);
await shot("review-pixels");

// An approval made elsewhere has no picture: the diff says so.
await blur();
await p.keyboard.press("g");
await thumb("villains", "v1").click();
await blur();
await p.keyboard.press("d");
ok(
	"no picture of an approval made elsewhere",
	(await until(
		() =>
			document.querySelector("[data-testid=review-diff]")?.dataset.state ===
			"none",
	)) &&
		/No picture of the approved card in this browser/.test(
			await p.locator("[data-testid=review-diff-none]").innerText(),
		),
);
ok(
	"nothing approved in bulk: v1 is still changed since approval",
	(await p.evaluate(
		() => document.querySelector("[data-testid=review-current]")?.textContent,
	)) === "v1",
);
await p.keyboard.press("Escape");
ok(
	"and the stale approval is kept",
	(await statusOf("villains", "v1")) === "stale",
);

// ------------------------------------------------------------ export

await p.click("[data-testid=review-export-more]");
const dialog = '[role=dialog][aria-labelledby="export-title"]';
ok(
	"Export… opens the export dialog",
	await until((d) => !!document.querySelector(d), dialog),
);
await p.keyboard.press("Escape");
await until((d) => !document.querySelector(d), dialog);
ok(
	"the export note counts approvals",
	/approved/.test(
		await p.locator("[data-testid=review-export-note]").innerText(),
	),
);

// ------------------------------------------------------------ dark theme

await p.emulateMedia({ colorScheme: "dark" });
await p.keyboard.press("g");
await p.waitForTimeout(400);
await shot("review-dark");
await p.emulateMedia({ colorScheme: "light" });

// ------------------------------------------------------------ marks, keys and pictures

const plain = {
	format: 1,
	name: "Plain",
	canvas: { width: 200, height: 280, background: "#FFFFFF" },
	params: { title: { type: "text", default: "" } },
	layers: [
		{
			id: "bg",
			type: "rect",
			box: { x: 0, y: 0, w: 200, h: 100 },
			fill: "#3366CC",
		},
		{ id: "t", type: "text", text: "{title}", at: { x: 20, y: 160 }, size: 24 },
	],
};
const fixes = {
	"yoshida.json": {
		format: 1,
		name: "Review fixes",
		sets: [
			{
				name: "alpha",
				design: "designs/plain.design.json",
				cards: "cards/alpha.cards.json",
			},
			{
				name: "twins",
				design: "designs/plain.design.json",
				cards: "cards/twins.cards.json",
			},
			{
				name: "broken",
				design: "designs/broken.design.json",
				cards: "cards/broken.cards.json",
			},
		],
	},
	"designs/plain.design.json": plain,
	"designs/broken.design.json": {
		format: 1,
		name: "Broken",
		canvas: { width: 200, height: 280 },
		layers: [{ id: "x", type: "no-such-layer" }],
	},
	"cards/alpha.cards.json": {
		format: 1,
		design: "designs/plain.design.json",
		cards: Array.from({ length: 14 }, (_, i) => ({
			id: `a${i + 1}`,
			title: `alpha ${i + 1}`,
		})),
	},
	"cards/twins.cards.json": {
		format: 1,
		design: "designs/plain.design.json",
		cards: [
			{ id: "x", title: "one" },
			{ id: "x", title: "two" },
			{ id: "y", title: "three" },
		],
	},
	"cards/broken.cards.json": {
		format: 1,
		design: "designs/broken.design.json",
		cards: [{ id: "z1" }],
	},
};
// An old picture kept under the project's name (before it had an id here).
await p.evaluate(async () => {
	const db = await new Promise((res, rej) => {
		const r = indexedDB.open("yoshida-approved", 1);
		r.onupgradeneeded = () =>
			r.result
				.createObjectStore("pictures", { keyPath: "key" })
				.createIndex("project", "project");
		r.onsuccess = () => res(r.result);
		r.onerror = () => rej(r.error);
	});
	const tx = db.transaction("pictures", "readwrite");
	const old = Date.now() - 30 * 24 * 3600 * 1000;
	for (const project of ["name:review-fixes"])
		tx.objectStore("pictures").put({
			key: `${project}\u0000gone`,
			project,
			hash: "gone",
			set: "alpha",
			id: "nobody",
			values: {},
			print: "",
			width: 1,
			height: 1,
			scale: 1,
			blob: new Blob([]),
			at: old,
		});
	await new Promise((r) => (tx.oncomplete = r));
	db.close();
});
await openZip("review-fixes", fixes);
const pictureIds = () =>
	p.evaluate(async () => {
		const db = await new Promise((res, rej) => {
			const r = indexedDB.open("yoshida-approved");
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const all = await new Promise((r) => {
			const q = db.transaction("pictures").objectStore("pictures").getAll();
			q.onsuccess = () => r(q.result);
		});
		db.close();
		return all.map((v) => `${v.project}|${v.id}`);
	});
await blur();
await p.keyboard.press("5");
await p.locator("[data-testid=stage-review]").waitFor();
ok(
	"old pictures kept under the project's name go too",
	await eventually(
		async () => !(await pictureIds()).some((k) => k.endsWith("|nobody")),
	),
	(await pictureIds()).join(" "),
);
const msg = () => p.locator("[data-testid=review-status] .msg").innerText();
const keepingDone = () =>
	until(
		() =>
			!/keeping/.test(
				document.querySelector("[data-testid=review-summary]")?.textContent ??
					"",
			),
		null,
		10000,
	);
await p.click('[data-testid=review-set][data-set="alpha"]');

// Next after a mark moves on only when the mark was made.
await thumb("alpha", "a1").click();
await p.keyboard.press("c");
await p.keyboard.type("fix it");
await p.keyboard.press("Enter");
await blur();
await p.click("[data-testid=review-advance]");
await blur();
await p.keyboard.press("a");
await p.waitForTimeout(300);
ok(
	"a refused approval does not move on",
	(await current()) === "a1" && (await statusOf("alpha", "a1")) !== "approved",
	`${await current()} ${await msg()}`,
);

// A held key marks one card, not one per repeat.
await thumb("alpha", "a3").click();
await blur();
for (let i = 0; i < 5; i++) {
	await p.keyboard.down("a");
	await p.waitForTimeout(30);
}
await p.keyboard.up("a");
await p.waitForTimeout(400);
ok(
	"holding A approves one card",
	(await statusOf("alpha", "a3")) === "approved" &&
		(await statusOf("alpha", "a5")) === "unreviewed" &&
		(await current()) === "a4",
	`${await current()} a4:${await statusOf("alpha", "a4")} a5:${await statusOf("alpha", "a5")}`,
);
await p.click("[data-testid=review-advance]");
await blur();
await keepingDone();

// Enter opens the card J went to, not the one clicked before.
await thumb("alpha", "a6").click();
await p.keyboard.press("j");
await p.keyboard.press("Enter");
ok(
	"Enter after J opens the current card",
	(await p.locator("[data-testid=review-large]").isVisible()) &&
		(await current()) === "a7",
	await current(),
);
await p.keyboard.press("Escape");

// The comment being written stays with its card.
await thumb("alpha", "a8").click();
await p.locator("[data-testid=stage-review] input.composer").fill("about a8");
await thumb("alpha", "a9").click();
ok(
	"a comment draft does not follow to another card",
	(await p
		.locator("[data-testid=stage-review] input.composer")
		.inputValue()) === "",
);

// A filter that hides the current card: keys do not mark what is not shown.
await thumb("alpha", "a2").click();
await p.click("[data-testid=review-status-needs-changes]");
await blur();
await p.keyboard.press("a");
await p.waitForTimeout(300);
await p.click("[data-testid=review-status-all]");
ok("a2 is still unreviewed", (await statusOf("alpha", "a2")) === "unreviewed");

// ↓ after a mark under a filter goes on from where the card was.
await p.click("[data-testid=review-status-unreviewed]");
await thumb("alpha", "a4").click();
await blur();
await p.keyboard.press("a");
await p.waitForTimeout(300);
await p.keyboard.press("ArrowDown");
const below = Number((await current()).slice(1));
ok(
	"↓ after a mark goes a row down, not to the first card",
	below > 6,
	await current(),
);
await p.click("[data-testid=review-status-all]");
await keepingDone();

// The diff titles name the key that works there.
await thumb("alpha", "a3").click();
await blur();
await p.keyboard.press("d");
ok(
	"the compare modes do not promise digit keys",
	!(await p
		.locator("[data-testid=review-diff] [role=tab]")
		.evaluateAll((els) => els.some((e) => /\(\d\)/.test(e.title)))),
);
await p.keyboard.press("g");

// Needs changes on a changed card keeps the approved picture to compare with.
await p.keyboard.press("Alt+3");
await p.locator("[data-testid=data-grid]").waitFor();
const tcol = await p.evaluate(() =>
	[
		...document.querySelectorAll("[data-testid=data-grid] [role=columnheader]"),
	].findIndex(
		(h) => h.querySelector("[data-testid]")?.dataset.testid === "sort-title",
	),
);
await p
	.locator(`[data-testid=data-grid] [data-r="2"][data-c="${tcol}"]`)
	.click();
await p.keyboard.type("changed");
await p.locator("[data-testid=cell-editor]").waitFor();
await p.keyboard.press("Enter");
await p.waitForTimeout(400);
await p.keyboard.press("Alt+5");
await p.locator("[data-testid=stage-review]").waitFor();
await thumb("alpha", "a3").click();
ok("a3 is changed since approval", (await statusOf("alpha", "a3")) === "stale");
await blur();
await p.keyboard.press("n");
await p.keyboard.press("d");
ok(
	"after N the diff still compares with the approved picture",
	await until(
		() =>
			document.querySelector("[data-testid=review-diff]")?.dataset.state ===
			"ready",
		null,
		15000,
	),
	await p.locator("[data-testid=review-diff]").innerText(),
);
await p.keyboard.press("g");
await thumb("alpha", "a10").click();
await blur();
await p.keyboard.press("n");
await p.keyboard.press("d");
await until(
	() =>
		document.querySelector("[data-testid=review-diff]")?.dataset.state ===
		"none",
);
const never = await p.locator("[data-testid=review-diff-none]").innerText();
ok(
	"a card never approved does not claim an approval elsewhere",
	!/elsewhere/.test(never) && /not been approved/.test(never),
	never,
);
await p.keyboard.press("g");

// The keys window of Design does not stop the Review keys.
await p.keyboard.press("2");
await p.waitForTimeout(400);
await blur();
await p.keyboard.press("?");
await p.keyboard.press("5");
await p.locator("[data-testid=stage-review]").waitFor();
await thumb("alpha", "a11").click();
await blur();
await p.keyboard.press("j");
ok(
	"Review keys work with the Design keys window open",
	(await current()) === "a12",
	await current(),
);
await p.evaluate(() => {
	for (const b of document.querySelectorAll(
		'[role=dialog][aria-label="Card review keys"] button',
	))
		if (/close/i.test(b.getAttribute("aria-label") ?? "")) b.click();
});

// Two cards with one id share one review: the stage says so.
await p.click('[data-testid=review-set][data-set="twins"]');
await thumbs().nth(0).click();
ok(
	"a shared id is pointed out",
	/2 cards/.test(
		(await p
			.locator("[data-testid=review-shared]")
			.innerText()
			.catch(() => "")) ?? "",
	),
);

// A card whose design has errors cannot be approved.
await p.click('[data-testid=review-set][data-set="broken"]');
await thumb("broken", "z1").click();
await blur();
await p.keyboard.press("a");
await p.waitForTimeout(300);
ok(
	"a card of a design with errors is not approved",
	(await statusOf("broken", "z1")) !== "approved" && /errors/.test(await msg()),
	await msg(),
);

// Storage that fails is said once.
await p.click('[data-testid=review-set][data-set="alpha"]');
await p.evaluate(() => {
	window.__put = IDBObjectStore.prototype.put;
	IDBObjectStore.prototype.put = function (...args) {
		if (this.name === "pictures")
			throw new DOMException("full", "QuotaExceededError");
		return window.__put.apply(this, args);
	};
});
await thumb("alpha", "a13").click();
await blur();
await p.keyboard.press("a");
ok(
	"a picture that cannot be kept is said",
	await eventually(async () => /picture/i.test(await msg())),
	await msg(),
);
await p.evaluate(() => {
	IDBObjectStore.prototype.put = window.__put;
});

// A diff that waits too long can be asked for again.
await p.evaluate(() => {
	window.__get = IDBObjectStore.prototype.get;
	IDBObjectStore.prototype.get = function (...args) {
		return this.name === "pictures" ? {} : window.__get.apply(this, args);
	};
});
await thumb("alpha", "a3").click();
await blur();
await p.keyboard.press("d");
ok(
	"a diff still loading offers to try again",
	await until(
		() => !!document.querySelector("[data-testid=review-diff-retry]"),
		null,
		12000,
	),
);
await p.evaluate(() => {
	IDBObjectStore.prototype.get = window.__get;
});
await p.click("[data-testid=review-diff-retry]");
ok(
	"trying again loads it",
	await until(
		() =>
			document.querySelector("[data-testid=review-diff]")?.dataset.state ===
			"ready",
		null,
		15000,
	),
);
await p.keyboard.press("g");

// A deleted card's thumbnail is not shown for the card after it.
await thumb("alpha", "a14").waitFor();
await until(
	() =>
		document.querySelector('[data-testid=review-thumb][data-id="a2"]')?.dataset
			.rendered === "true",
);
const srcOf = (id) =>
	thumb("alpha", id).evaluate((el) => el.querySelector("img")?.src ?? "");
const a1src = await srcOf("a1");
await thumb("alpha", "a1").click();
await p.keyboard.press("Alt+3");
await p.locator("[data-testid=data-grid]").waitFor();
await p
	.locator(`[data-testid=data-grid] [data-r="0"][data-c="${tcol}"]`)
	.click();
await p.click("[data-testid=delete-cards]");
await p.locator('[role=dialog] button:has-text("Delete")').click();
await p.waitForTimeout(200);
await p.keyboard.press("Alt+5");
await thumb("alpha", "a2").waitFor();
const a2src = await srcOf("a2");
ok(
	"after a delete, the next card does not show the deleted card's picture",
	!!a1src && a2src !== a1src,
	`${a1src} ${a2src}`,
);

// ------------------------------------------------------------ 100 sets with 2,000 cards

const big = { "yoshida.json": { format: 1, name: "Big", sets: [] } };
for (let d = 0; d < 25; d++)
	big[`designs/d${d}.design.json`] = {
		format: 1,
		name: `Design ${d}`,
		canvas: { width: 100, height: 140, background: "#FFFFFF" },
		params: {
			p1: { type: "text", default: "" },
			c: { type: "color", default: "#88AACC" },
		},
		layers: [
			{
				id: "b",
				type: "rect",
				box: { x: 0, y: 0, w: 100, h: 40 },
				fill: "c",
			},
			{ id: "t", type: "text", text: "{p1}", at: { x: 5, y: 70 } },
		],
	};
for (let s = 0; s < 100; s++) {
	const cards = [];
	for (let c = 0; c < 20; c++)
		cards.push({ id: `c${s}-${c}`, p1: `card ${s}.${c}` });
	big[`cards/s${s}.cards.json`] = {
		format: 1,
		design: `designs/d${s % 25}.design.json`,
		cards,
	};
	big["yoshida.json"].sets.push({
		name: `s${s}`,
		design: `designs/d${s % 25}.design.json`,
		cards: `cards/s${s}.cards.json`,
	});
}
await openZip("big-review", big);
let t0 = Date.now();
await p.keyboard.press("5");
await p.locator("[data-testid=review-thumb]").first().waitFor();
const openMs = Date.now() - t0;
ok(
	"100 sets and 2,000 cards: the stage opens quickly",
	openMs < 2000,
	`${openMs} ms`,
);
ok(
	"the counts cover every card",
	(await count("all")) === 2000,
	`${await count("all")}`,
);
const inDom = await thumbs().count();
ok(
	"only the cards in view are on the page",
	inDom > 0 && inDom < 120,
	`${inDom}`,
);
ok(
	"the cards in view are drawn",
	await until(
		() => {
			const els = [...document.querySelectorAll("[data-testid=review-thumb]")];
			const g = document
				.querySelector("[data-testid=review-grid]")
				.getBoundingClientRect();
			const seen = els.filter((e) => {
				const r = e.getBoundingClientRect();
				return r.top >= g.top && r.bottom <= g.bottom;
			});
			return (
				seen.length > 0 && seen.every((e) => e.dataset.rendered === "true")
			);
		},
		null,
		20000,
	),
);
await shot("review-big");
// A steady count while proxies render: it stays, in the same place.
const bar = p.locator("[data-testid=review-progress]");
const spot = () =>
	p.locator("[data-testid=review-size-s]").evaluate((e) => e.offsetLeft);
const left = await spot();
await p.evaluate(() => {
	window.__seen = [];
	const el = document.querySelector("[data-testid=review-progress]");
	new MutationObserver(() => {
		const v = getComputedStyle(el).visibility;
		if (window.__seen.at(-1)?.[0] !== v)
			window.__seen.push([v, el.textContent.trim()]);
	}).observe(el, {
		subtree: true,
		attributes: true,
		childList: true,
		characterData: true,
	});
});
await p.locator("[data-testid=review-grid]").evaluate((el) => {
	el.scrollTop = el.scrollHeight / 2;
});
ok(
	"it says how many proxies are rendered",
	await until(() =>
		/rendered \d+ of \d+ proxies/.test(
			document.querySelector("[data-testid=review-progress]")?.textContent ??
				"",
		),
	),
);
await bar.waitFor({ state: "hidden", timeout: 30000 });
const seen = await p.evaluate(() => window.__seen);
ok(
	"the progress comes once and goes once",
	seen.map((s) => s[0]).join(",") === "visible,hidden",
	JSON.stringify(seen),
);
ok("nothing moves with it", (await spot()) === left);
await p.locator("[data-testid=review-grid]").evaluate((el) => {
	el.scrollTop = 0;
});
// Scroll through everything fast: only what stays in view is drawn, and
// the kept thumbnails stay bounded.
const grid = p.locator("[data-testid=review-grid]");
t0 = Date.now();
for (let i = 0; i < 40; i++) {
	await grid.evaluate((el, i) => {
		el.scrollTop = (el.scrollHeight * i) / 40;
	}, i);
	await p.waitForTimeout(25);
}
const scrollMs = Date.now() - t0;
ok("scrolling 2,000 cards stays smooth", scrollMs < 4000, `${scrollMs} ms`);
await grid.evaluate((el) => {
	el.scrollTop = el.scrollHeight;
});
ok(
	"the last set's cards are drawn after scrolling to the end",
	await until(
		() =>
			[
				...document.querySelectorAll(
					'[data-testid=review-thumb][data-set="s99"]',
				),
			].some((e) => e.dataset.rendered === "true"),
		null,
		20000,
	),
);
const kept = Number(await grid.getAttribute("data-kept"));
ok(
	"cards scrolled past quickly were not all drawn",
	kept < 400,
	`${kept} kept`,
);
t0 = Date.now();
await p.click("[data-testid=review-set-filter]");
await p.keyboard.type("s42");
await p.click('[data-testid=review-set][data-set="s42"]');
await thumb("s42", "c42-0").waitFor();
ok(
	"filtering to one set of 100",
	Date.now() - t0 < 1500,
	`${Date.now() - t0} ms`,
);
await p.click("[data-testid=review-status-unreviewed]");
await blur();
t0 = Date.now();
for (let i = 0; i < 10; i++) await p.keyboard.press("j");
ok(
	"stepping through cards with J",
	Date.now() - t0 < 3000 && (await current()) === "c42-10",
	`${Date.now() - t0} ms ${await current()}`,
);

ok("no page errors", errors.length === 0, errors.join(" | "));
await b.close();
if (failed) {
	console.log(`${failed} failed`);
	process.exit(1);
}
