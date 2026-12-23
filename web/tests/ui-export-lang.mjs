// End-to-end checks for exports in several languages: the languages in the
// export dialog (source, one, several, all), the names and folders they get,
// PNG, PDF and sheets, {lang} in the file names, what the dialog remembers,
// a (mocked) server, and the Review stage's export buttons, which follow its
// language.
//
//   node tests/ui-export-lang.mjs [http://localhost:4173/]
import { readFile } from "node:fs/promises";
import { unzipSync, zipSync } from "fflate";
import { chromium } from "playwright";
import "./downloads.mjs";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const b = await chromium.launch();
const ctx = await b.newContext({
	viewport: { width: 1500, height: 950 },
	acceptDownloads: true,
});
const p = await ctx.newPage();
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
const eventually = async (fn, timeout = 8000) => {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		if (await fn()) return true;
		await p.waitForTimeout(100);
	}
	return false;
};
const id = (t) => p.locator(`[data-testid=${t}]`);
const dialog = '[role=dialog][aria-labelledby="export-title"]';

const enc = (o) => new TextEncoder().encode(JSON.stringify(o, null, 2));
const strings = (lang, title) => ({
	format: 1,
	lang,
	cards: { "cards/c.cards.json": { a: { title }, b: { title: `${title} 2` } } },
});
const files = {
	"yoshida.json": {
		format: 1,
		name: "Tongues",
		languages: { source: "de", targets: ["en", "fr"] },
		sets: [
			{
				name: "drinks",
				design: "designs/d.design.json",
				cards: "cards/c.cards.json",
			},
		],
	},
	"designs/d.design.json": {
		format: 1,
		name: "d",
		canvas: { width: 200, height: 100, background: "#ffffff" },
		params: { title: { type: "text", default: "" } },
		layers: [
			{
				id: "t",
				type: "text",
				text: "{title}",
				at: { x: 10, y: 10 },
				size: 30,
			},
		],
	},
	"cards/c.cards.json": {
		format: 1,
		design: "designs/d.design.json",
		cards: [
			{ id: "a", title: "Apfel" },
			{ id: "b", title: "Birne" },
		],
	},
	"lang/en.strings.json": strings("en", "Apple"),
	"lang/fr.strings.json": strings("fr", "Pomme"),
};

async function download(click) {
	const [dl] = await Promise.all([
		p.waitForEvent("download", { timeout: 60000 }),
		click(),
	]);
	// Keys and buttons wait until the progress window is gone.
	await p.waitForSelector(".progress", { state: "detached", timeout: 15000 });
	return {
		name: dl.suggestedFilename(),
		data: new Uint8Array(await readFile(await dl.path())),
	};
}
const paths = (d) => Object.keys(unzipSync(d.data)).sort().join();
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));

let server = false;
const asked = [];
await p.route("**/api/capabilities", (r) =>
	server
		? r.fulfill({ json: { render: true, max_cards: 100 } })
		: r.fulfill({ status: 404, body: "" }),
);
await p.route("**/api/render", (r) => {
	const req = r.request().postDataJSON();
	delete req.files;
	asked.push(req);
	// The real server names its files without the language's folder.
	return r.fulfill({
		contentType: "application/zip",
		body: Buffer.from(
			zipSync({
				"drinks/a.png": enc(`a ${req.lang}`),
				"drinks/b.png": enc(`b ${req.lang}`),
			}),
		),
	});
});

async function open() {
	await p.goto(base);
	await rendered();
	await p.click(".project-btn");
	const chooser = p.waitForEvent("filechooser");
	await p
		.locator('.menu [role=menuitem]:has-text("Open project file")')
		.click();
	const zip = {};
	for (const [k, v] of Object.entries(files)) zip[`tongues/${k}`] = enc(v);
	await (await chooser).setFiles({
		name: "tongues.yoshida",
		mimeType: "application/zip",
		buffer: Buffer.from(zipSync(zip)),
	});
	await rendered();
	await p.waitForTimeout(500);
}
await open();

const openDialog = async () => {
	await p.click('.exports button:has-text("Export…")');
	await p.waitForSelector(dialog);
};
const lang = (l) => id("export-langs").locator(`input[value="${l}"]`);
const setLangs = async (...on) => {
	for (const l of ["de", "en", "fr"]) await lang(l).setChecked(on.includes(l));
};
const formats = async (...on) => {
	for (const f of ["PNG", "JPEG", "WebP", "SVG", "PDF", "Sheet"]) {
		const box = p.locator(`${dialog} label.opt:has-text("${f}") input`);
		if (!(await box.isDisabled())) await box.setChecked(on.includes(f));
	}
};
const summary = () => p.locator("#export-summary").innerText();
const primary = `${dialog} button.primary:not([aria-disabled="true"])`;
const run = async () => {
	// The names are asked for a moment after the last change.
	await p.waitForTimeout(400);
	await p.waitForSelector(primary);
	return download(() => p.click(primary));
};

// ------------------------------------------------------------ the dialog
await openDialog();
ok(
	"the source is chosen to start with",
	(await lang("de").isChecked()) && !(await lang("en").isChecked()),
);
await formats("PNG");
let d = await run();
const de = unzipSync(d.data);
ok(
	"the source alone is named as ever",
	d.name === "tongues-drinks.zip" && paths(d) === "drinks/a.png,drinks/b.png",
	`${d.name} ${paths(d)}`,
);

await openDialog();
await setLangs("en");
ok(
	"one language is in the ZIP's name",
	await eventually(async () =>
		/2 PNG files in tongues-drinks-en\.zip/.test(await summary()),
	),
	await summary(),
);
d = await run();
const en = unzipSync(d.data);
ok(
	"and has its folder, as with --lang",
	d.name === "tongues-drinks-en.zip" &&
		paths(d) === "en/drinks/a.png,en/drinks/b.png",
	paths(d),
);
ok("the card is translated", !same(de["drinks/a.png"], en["en/drinks/a.png"]));

await openDialog();
ok(
	"the languages are remembered",
	(await lang("en").isChecked()) && !(await lang("de").isChecked()),
);
await lang("*").check();
await formats("PNG", "JPEG", "WebP", "SVG", "PDF", "Sheet");
ok(
	"All: every file per language",
	await eventually(async () =>
		/^30 files in tongues-drinks\.zip.*in de, en, fr$/.test(await summary()),
	),
	await summary(),
);
d = await run();
{
	const got = unzipSync(d.data);
	const want = ["de", "en", "fr"].flatMap((l) => [
		`${l}/drinks.pdf`,
		`${l}/drinks.png`,
		...["a", "b"].flatMap((c) =>
			["jpg", "png", "svg", "webp"].map((e) => `${l}/drinks/${c}.${e}`),
		),
	]);
	ok("each language has its folder", paths(d) === want.sort().join(), paths(d));
	ok(
		"the source in its folder is the source",
		same(got["de/drinks/a.png"], de["drinks/a.png"]) &&
			same(got["en/drinks/a.png"], en["en/drinks/a.png"]),
	);
	for (const f of [
		"drinks.png",
		"drinks/a.svg",
		"drinks/a.jpg",
		"drinks/a.webp",
		"drinks.pdf",
	])
		ok(
			`${f} is another file in each language`,
			!same(got[`de/${f}`], got[`en/${f}`]) &&
				!same(got[`en/${f}`], got[`fr/${f}`]),
		);
}

await openDialog();
ok("All is remembered", await lang("*").isChecked());
await lang("fr").uncheck();
ok(
	"without one of them All is off",
	!(await lang("*").isChecked()) &&
		(await lang("de").isChecked()) &&
		(await lang("en").isChecked()),
);
await setLangs();
ok(
	"no language: nothing to export",
	await eventually(async () => /at least one language/.test(await summary())),
	await summary(),
);
await setLangs("en");
await formats("PDF");
await p.locator(`${dialog} [aria-label="Layout"]`).click();
await p.locator(`${dialog} [role=option]:has-text("Print sheets")`).click();
d = await run();
ok("one PDF says its language", d.name === "tongues-drinks-en.pdf", d.name);

// {lang} in the names: no folder.
await openDialog();
await setLangs("en", "fr");
await formats("PNG");
await id("export-names").fill("{title}_{lang}");
ok(
	"{lang} in the names: the translated text, no folder",
	await eventually(async () =>
		/Apple_en\.png, Apple 2_en\.png/.test(
			await id("export-names-note").innerText(),
		),
	),
	await id("export-names-note").innerText(),
);
d = await run();
ok(
	"and in the ZIP",
	paths(d) === "Apple 2_en.png,Apple_en.png,Pomme 2_fr.png,Pomme_fr.png",
	paths(d),
);
await openDialog();
await id("export-names").fill("");
await p.check(`${dialog} input[name=export-scope][value=card]`);
await setLangs("fr");
d = await run();
ok("one card says its language", d.name === "a-fr.png", d.name);

// ------------------------------------------------------------ Review
await p.evaluate(() => document.activeElement?.blur());
await p.keyboard.press("5");
await id("stage-review").waitFor();
await p.locator("[data-testid=review-lang] button").click();
await p.locator('[role=option]:has-text("en")').click();
ok(
	"Review names the language of its export",
	/Export in en/i.test(await id("review-export").innerText()),
	await id("review-export").innerText(),
);
d = await download(() => id("review-export-zip").click());
ok(
	"its ZIP is in that language",
	d.name === "tongues-drinks-en.zip" &&
		same(unzipSync(d.data)["en/drinks/a.png"], en["en/drinks/a.png"]),
	`${d.name} ${paths(d)}`,
);
d = await download(() => p.locator('.exports button:text-is("ZIP")').click());
ok(
	"the top bar's stays the source",
	d.name === "tongues-drinks.zip" &&
		same(unzipSync(d.data)["drinks/a.png"], de["drinks/a.png"]),
	d.name,
);
await id("review-export-more").click();
await p.waitForSelector(dialog);
ok(
	"Export… starts with the language shown",
	(await lang("en").isChecked()) && !(await lang("fr").isChecked()),
);
await p.keyboard.press("Escape");

// ------------------------------------------------------------ the server
server = true;
await p.reload();
await rendered();
await p.waitForTimeout(500);
await openDialog();
await p.locator(`${dialog} .where input[role=switch]`).check();
await p.check(`${dialog} input[name=export-scope][value=design]`);
await lang("*").check();
await formats("PNG");
d = await run();
ok(
	"the server is asked once per language",
	asked.map((r) => r.lang).join() === "de,en,fr",
	JSON.stringify(asked),
);
ok(
	"its files get the languages' folders",
	paths(d) ===
		["de", "en", "fr"]
			.flatMap((l) => [`${l}/drinks/a.png`, `${l}/drinks/b.png`])
			.join() &&
		new TextDecoder().decode(unzipSync(d.data)["fr/drinks/a.png"]) === '"a fr"',
	paths(d),
);

ok("no page errors", errors.length === 0, errors.join(" | "));
await b.close();
process.exit(failed ? 1 : 0);
