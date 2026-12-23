// Project-wide search and replace in the browser: Ctrl+Shift+F and the
// Ctrl+K command open it, CodeMirror's own Ctrl+F still opens the file
// search and an expression field keeps Ctrl+Shift+F for formatting; matches
// grouped by file with the replacement shown; case, whole word, regex and
// the file kind filter; a match leads to the card in Data, the layer in
// Design or the line in the JSON view; replacing all or the ticked matches
// is one undo step that keeps a CSV's byte order mark and CRLF; a change
// that would break a file is refused; a file that is not UTF-8 is never
// touched; a snapshot is kept first. Screenshots at 1280x720 go to SHOTS
// (default ../design-mockups/shell).
//
//   node tests/ui-search.mjs [http://localhost:4173/]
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
const eventually = async (fn, timeout = 8000) => {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		if (await fn()) return true;
		await p.waitForTimeout(150);
	}
	return false;
};
const blur = () => p.evaluate(() => document.activeElement?.blur());

/** A file's bytes as saved in this browser. */
const storedBytes = (path) =>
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
		return d ? [...d] : null;
	}, path);
const stored = async (path) => {
	const d = await storedBytes(path);
	return d
		? new TextDecoder("utf-8", { ignoreBOM: true }).decode(new Uint8Array(d))
		: null;
};
const snapshots = () =>
	p.evaluate(async () => {
		const db = await new Promise((res, rej) => {
			const r = indexedDB.open("yoshida-snapshots");
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		if (!db.objectStoreNames.contains("snapshots")) return [];
		const all = await new Promise((r) => {
			const q = db.transaction("snapshots").objectStore("snapshots").getAll();
			q.onsuccess = () => r(q.result);
		});
		db.close();
		return all.map((s) => s.reason);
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

const win = () => p.locator("[data-testid=search-window]");
const find = () => p.locator("[data-testid=search-find]");
const summary = () => p.locator("[data-testid=search-summary]").innerText();
const files = () =>
	p
		.locator("[data-testid=search-file]")
		.evaluateAll((els) => els.map((e) => e.getAttribute("data-path")));
const search = async (text) => {
	await find().fill(text);
	await p.waitForTimeout(350);
};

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
			text: "Hero {name}",
			at: { x: 20, y: 200 },
			size: 30,
		},
	],
};
const csv = "﻿id,name\r\nv1,Ann Dark\r\nv2,Bo\r\n";
await openZip("search", {
	"yoshida.json": {
		format: 1,
		name: "Search test",
		note: "Heroes and villains",
		sets: [
			{
				name: "heroes",
				design: "designs/hero.design.json",
				cards: "cards/heroes.cards.json",
			},
			{
				name: "villains",
				design: "designs/hero.design.json",
				cards: "cards/villains.cards.csv",
			},
		],
	},
	"designs/hero.design.json": hero,
	"cards/heroes.cards.json": {
		format: 1,
		design: "designs/hero.design.json",
		cards: [
			{ id: "h1", name: "Ann" },
			{ id: "h2", name: "Bo" },
			{ id: "h3", name: "Annabel" },
		],
	},
	"cards/villains.cards.csv": csv,
	"notes.md": "Ann is a hero.\n",
	"legacy.csv": new Uint8Array([
		0x6e, 0x61, 0x6d, 0x65, 0x0a, 0x41, 0x6e, 0x6e, 0xe9, 0x0a,
	]),
});

// ------------------------------------------------------------ opening

await blur();
await p.keyboard.press("Control+Shift+F");
// The search window loads on first use.
await win().waitFor({ timeout: 5000 }).catch(() => {});
ok("Ctrl+Shift+F opens the search window", await win().isVisible());
ok(
	"with the focus in its field",
	await p.evaluate(
		() => document.activeElement?.getAttribute("data-testid") === "search-find",
	),
);
await search("Ann");
ok(
	"matches grouped by file in path order",
	JSON.stringify(await files()) ===
		JSON.stringify([
			"cards/heroes.cards.json",
			"cards/villains.cards.csv",
			"notes.md",
		]),
	JSON.stringify(await files()),
);
ok(
	"the summary counts them",
	/4 matches in 3 files/.test(await summary()),
	await summary(),
);
ok(
	"a file that is not UTF-8 is named, not searched",
	/legacy\.csv/.test(
		await p.locator("[data-testid=search-skipped]").innerText(),
	),
);
await p.click("[data-testid=search-word]");
await p.waitForTimeout(350);
ok(
	"whole word leaves Annabel out",
	/3 matches/.test(await summary()),
	await summary(),
);
await p.click("[data-testid=search-word]");
await p.click("[data-testid=search-case]");
await search("ann");
ok(
	"match case finds nothing for 'ann'",
	/No matches/.test(await summary()),
	await summary(),
);
await p.click("[data-testid=search-case]");
await p.click("[data-testid=search-kind-cards]");
await search("Ann");
ok(
	"the kind filter keeps card files only",
	JSON.stringify(await files()) ===
		JSON.stringify(["cards/heroes.cards.json", "cards/villains.cards.csv"]),
	JSON.stringify(await files()),
);
await p.click("[data-testid=search-kind-cards]");
await p.fill("[data-testid=search-replace]", "Anna");
await p.waitForTimeout(350);
ok(
	"each match shows what it becomes",
	(await p.locator("[data-testid=search-hit] del").first().innerText()) ===
		"Ann" &&
		(await p.locator("[data-testid=search-hit] ins").first().innerText()) ===
			"Anna",
);
await shot("search");

// ------------------------------------------------------------ going to a match

await p
	.locator('[data-testid=search-hit][data-path="cards/heroes.cards.json"]')
	.first()
	.click();
ok(
	"a card file's match opens the card in Data",
	await eventually(async () => /^#\/data\/heroes\/h1/.test(await hash())),
	await hash(),
);
await p
	.locator('[data-testid=search-hit][data-path="cards/villains.cards.csv"]')
	.first()
	.click();
ok(
	"a CSV match opens its card",
	await eventually(async () => /^#\/data\/villains\/v1/.test(await hash())),
	await hash(),
);
await search("Hero {");
await p.locator("[data-testid=search-hit]").first().click();
ok(
	"a design's match selects the layer in Design",
	await eventually(async () =>
		/^#\/design\/.*\?layer=title$/.test(await hash()),
	),
	await hash(),
);
await search("Heroes and");
await p.locator("[data-testid=search-hit]").first().click();
ok(
	"yoshida.json opens at the line in the JSON view",
	await eventually(() =>
		p
			.locator(".cm-content")
			.first()
			.innerText()
			.then(
				(t) => /Heroes and villains/.test(t),
				() => false,
			),
	),
);
ok("the search window stays open", await win().isVisible());

// ------------------------------------------------------------ CodeMirror and expression keys

await p
	.locator(
		"[data-testid=search-window] .x, .win:has([data-testid=search-window]) .x",
	)
	.first()
	.click();
ok("the window closes", !(await win().isVisible()));
await p.locator(".cm-content").first().click();
await p.keyboard.press("Control+f");
ok(
	"Ctrl+F in the JSON view opens the file's own search",
	await until(() => !!document.querySelector(".cm-search")),
);
ok("and not the project search", !(await win().isVisible()));
await p.keyboard.press("Escape");
await p.locator(".cm-content").first().click();
await p.keyboard.press("Control+Shift+F");
ok(
	"Ctrl+Shift+F in the JSON view opens the project search",
	await win().isVisible(),
);
await p.keyboard.press("Escape");
ok("Escape closes it", !(await win().isVisible()));

// ------------------------------------------------------------ the Ctrl+K command

await blur();
await p.keyboard.press("Control+k");
await p.keyboard.type(">search and replace");
await p.keyboard.press("Enter");
ok("the Ctrl+K command opens it", await win().isVisible());
ok("and keeps the last query", (await find().inputValue()) === "Heroes and");

// ------------------------------------------------------------ replacing

await search("Ann");
await p.fill("[data-testid=search-replace]", 'An"n');
await p.waitForTimeout(400);
ok(
	"a replacement that breaks JSON is marked before replacing",
	/would not be readable/.test(
		await p
			.locator('[data-testid=search-file][data-path="cards/heroes.cards.json"]')
			.innerText(),
	),
);
ok(
	"and one that moves CSV cells too",
	/cells|readable/.test(
		await p
			.locator(
				'[data-testid=search-file][data-path="cards/villains.cards.csv"]',
			)
			.innerText(),
	),
);
await p.click("[data-testid=search-replace-all]");
await p.waitForTimeout(600);
ok(
	"replace all leaves those files alone and says why",
	/Left as they are/.test(
		await p.locator("[data-testid=search-message]").innerText(),
	),
	await p.locator("[data-testid=search-message]").innerText(),
);
ok(
	"only notes.md changed",
	await eventually(
		async () => (await stored("notes.md")) === 'An"n is a hero.\n',
	),
	await stored("notes.md"),
);
ok("the cards stay", /"Ann"/.test(await stored("cards/heroes.cards.json")));
await blur();
await p.keyboard.press("Control+z");
ok(
	"undo takes it back",
	await eventually(
		async () => (await stored("notes.md")) === "Ann is a hero.\n",
	),
);

await find().click();
await p.fill("[data-testid=search-replace]", "Anne");
await search("\\bAnn\\b");
await p.click("[data-testid=search-regex]");
await p.waitForTimeout(400);
ok(
	"regex: three whole Ann",
	/3 matches/.test(await summary()),
	await summary(),
);
// Leave notes.md out.
await p
	.locator(
		'[data-testid=search-file][data-path="notes.md"] input[type=checkbox]',
	)
	.uncheck();
await p.click("[data-testid=search-replace-selected]");
await p.waitForTimeout(800);
ok(
	"replace selected changes the ticked files",
	await eventually(async () =>
		/"Anne"/.test((await stored("cards/heroes.cards.json")) ?? ""),
	),
);
ok(
	"the unticked file is left alone",
	(await stored("notes.md")) === "Ann is a hero.\n",
);
const bytes = await storedBytes("cards/villains.cards.csv");
ok(
	"the CSV keeps its byte order mark and CRLF",
	bytes?.[0] === 0xef &&
		bytes?.[1] === 0xbb &&
		bytes?.[2] === 0xbf &&
		(await stored("cards/villains.cards.csv")) === csv.replace("Ann", "Anne"),
	JSON.stringify(await stored("cards/villains.cards.csv")),
);
ok(
	"the file that is not UTF-8 is untouched",
	JSON.stringify(await storedBytes("legacy.csv")) ===
		JSON.stringify([
			0x6e, 0x61, 0x6d, 0x65, 0x0a, 0x41, 0x6e, 0x6e, 0xe9, 0x0a,
		]),
);
// The second replace started from the same files as the first (after its
// undo), so it shares the first one's snapshot.
ok(
	"a snapshot was kept before replacing, once for the same files",
	await eventually(
		async () =>
			(await snapshots()).filter((r) => /^before replace/.test(r)).length === 1,
	),
	JSON.stringify(await snapshots()),
);
await blur();
await p.keyboard.press("Control+z");
ok(
	"one undo puts every file of the replace back",
	await eventually(
		async () =>
			/"Ann"/.test((await stored("cards/heroes.cards.json")) ?? "") &&
			(await stored("cards/villains.cards.csv")) === csv,
	),
);
await p.click("[data-testid=search-regex]");

// ------------------------------------------------------------ a file changed after matches were unticked

// A match is known by its offset: after notes.md changes, its unticked
// match must not be replaced, nor another one left out in its place.
await search("Ann");
await p.waitForTimeout(300);
await p
	.locator(
		'[data-testid=search-file][data-path="notes.md"] input[type=checkbox]',
	)
	.uncheck();
await p.locator('[data-testid=search-hit][data-path="notes.md"]').click();
await eventually(() =>
	p
		.locator(".cm-content")
		.first()
		.innerText()
		.then(
			(t) => /Ann is a hero/.test(t),
			() => false,
		),
);
// The search window covers the JSON view: focus it as a click would.
await p.evaluate(() => document.querySelector(".cm-content")?.focus());
await p.keyboard.press("Control+Home");
await p.keyboard.type("Bo and ");
ok(
	"notes.md changed in the JSON view",
	await eventually(
		async () => (await stored("notes.md")) === "Bo and Ann is a hero.\n",
	),
	JSON.stringify(await stored("notes.md")),
);
await p.keyboard.press("Control+Shift+F");
await p.waitForTimeout(500);
ok(
	"the window says the changed file's matches are unticked now",
	/notes\.md changed since/.test(
		await p.locator("[data-testid=search-message]").innerText(),
	),
	await p.locator("[data-testid=search-message]").innerText(),
);
await p.click("[data-testid=search-replace-selected]");
await p.waitForTimeout(800);
ok(
	"replace selected leaves the changed file alone",
	(await stored("notes.md")) === "Bo and Ann is a hero.\n",
	JSON.stringify(await stored("notes.md")),
);
ok(
	"and replaces the ticked files",
	/"Anne"/.test((await stored("cards/heroes.cards.json")) ?? ""),
);
await blur();
await p.keyboard.press("Control+z");
await eventually(async () =>
	/"Ann"/.test((await stored("cards/heroes.cards.json")) ?? ""),
);

// ------------------------------------------------------------ the files change while the snapshot is kept

// The snapshot is held (its content keys wait) while notes.md is edited:
// the replace is planned again against the files as they are then, so the
// edit is neither lost nor written over.
await p.keyboard.press("Control+Shift+F");
await search("Ann");
await p.waitForTimeout(300);
await p.evaluate(() => {
	window.__hold = new Promise((r) => {
		window.__release = r;
	});
	const subtle = crypto.subtle;
	const digest = subtle.digest.bind(subtle);
	subtle.digest = async (...a) => {
		await window.__hold;
		return digest(...a);
	};
});
await p.click("[data-testid=search-replace-all]");
await p.waitForTimeout(300);
await p.locator('[data-testid=search-hit][data-path="notes.md"]').click();
await p.waitForTimeout(400);
// The search window covers the JSON view: focus it as a click would.
await p.evaluate(() => document.querySelector(".cm-content")?.focus());
await p.keyboard.press("Control+End");
await p.keyboard.type("More.");
ok(
	"notes.md edited while the snapshot is kept",
	await eventually(
		async () => (await stored("notes.md")) === "Bo and Ann is a hero.\nMore.",
	),
	JSON.stringify(await stored("notes.md")),
);
await p.evaluate(() => window.__release());
ok(
	"the replace is planned again: the edit stays",
	await eventually(
		async () => (await stored("notes.md")) === "Bo and Anne is a hero.\nMore.",
	),
	JSON.stringify(await stored("notes.md")),
);
await blur();
await p.keyboard.press("Control+z");
await p.waitForTimeout(400);
await p.keyboard.press("Control+Shift+F");

// ------------------------------------------------------------ an expression field keeps its key

await p.keyboard.press("Escape");
await blur();
await p.keyboard.press("Control+k");
await p.keyboard.type(">builder view");
await p.keyboard.press("Enter");
await p.evaluate(() => {
	location.hash = "#/design/heroes/h1?layer=title";
});
await p.waitForTimeout(600);
const expr = p.locator(".right .expr .cm-content").first();
if (await expr.count()) {
	await expr.click();
	await p.keyboard.press("Control+Shift+F");
	await p.waitForTimeout(200);
	ok("an expression field keeps Ctrl+Shift+F", !(await win().isVisible()));
	await blur();
} else ok("an expression field to test", false);

// ------------------------------------------------------------ dark theme

await p.keyboard.press("Control+Shift+F");
await search("name");
await p.emulateMedia({ colorScheme: "dark" });
await p.waitForTimeout(300);
await shot("search-dark");
await p.emulateMedia({ colorScheme: "light" });

ok("no page errors", !errors.length, errors.join("; "));
await b.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
