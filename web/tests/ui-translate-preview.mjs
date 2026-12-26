// The Translate stage's card preview: resizing (the cards grow with the
// panel, both ways), the three layouts and that the choice is kept, the
// grid of languages (labels, what is missing, a click shows the language,
// which languages it shows, only what is in view is rendered, pictures are
// used again), and dark mode. Screenshots go to SHOTS.
//
//   node tests/ui-translate-preview.mjs [http://localhost:4173/]
import { mkdirSync } from "node:fs";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = process.env.SHOTS ?? "../design-mockups/shell";
mkdirSync(shots, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
	origin: new URL(base).origin,
});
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
// Every render asked of the worker, by language ("" is the source).
await ctx.addInitScript(() => {
	window.asked = [];
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (m, ...rest) {
		const s = m?.op === "render" ? m : m?.req?.op === "render" ? m.req : null;
		if (s) window.asked.push({ ...s.args });
		return post.call(this, m, ...rest);
	};
});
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
const shot = (name) => p.screenshot({ path: `${shots}/${name}.png` });
const eventually = async (fn, timeout = 8000) => {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		if (await fn()) return true;
		await p.waitForTimeout(150);
	}
	return false;
};

const enc = (o) =>
	new TextEncoder().encode(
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

const id = (t) => p.locator(`[data-testid=${t}]`);
const width = async (l) => (await l.boundingBox())?.width ?? 0;
const height = async (l) => (await l.boundingBox())?.height ?? 0;
const tile = (code) =>
	p.locator(`[data-testid=preview-tile][data-lang=${code}]`);
/** The renders with a layout, which are the preview's here, since the last call. */
const asked = () =>
	p.evaluate(() => window.asked.splice(0).filter((a) => a.layout && a.scale));
const settle = async () => {
	await p.waitForTimeout(500);
	let n = -1;
	for (;;) {
		const now = await p.evaluate(() => window.asked.length);
		if (now === n) return;
		n = now;
		await p.waitForTimeout(400);
	}
};
const drawn = (n) =>
	eventually(
		async () =>
			(await p
				.locator("[data-testid=translate-preview] canvas:not(.old)")
				.count()) >= n,
	);

// ------------------------------------------------------------ the project

const targets = ["en", "fr", "es", "it", "pt-BR", "nl"];
const design = {
	format: 1,
	name: "Drink",
	canvas: { width: 750, height: 1050, background: "#F4EAD7" },
	params: {
		title: { type: "text", default: "" },
		body: { type: "text", default: "" },
	},
	layers: [
		{
			id: "band",
			type: "rect",
			box: { x: 0, y: 0, w: 750, h: 190 },
			fill: "#2F4B3C",
		},
		{
			id: "t",
			type: "text",
			text: "{title}",
			at: { x: 40, y: 50 },
			size: 90,
			max_width: 670,
			min_size: 12,
			color: "#FFFFFF",
		},
		{
			id: "body",
			type: "text",
			text: "{body}",
			at: { x: 40, y: 240 },
			size: 52,
			max_width: 670,
			wrap: 670,
		},
		{
			id: "label",
			type: "text",
			text: "STÄRKE",
			at: { x: 40, y: 950 },
			size: 48,
		},
	],
};
const strings = (lang, title, body, label) => ({
	format: 1,
	lang,
	cards: {
		"cards/drinks.cards.json": {
			a: { ...(title && { title }), ...(body && { body }) },
		},
	},
	designs: {
		"designs/drink.design.json": label ? { "label.text": label } : {},
	},
});
const files = {
	"yoshida.json": {
		format: 1,
		name: "Languages",
		languages: { source: "de", targets },
		sets: [
			{
				name: "drinks",
				design: "designs/drink.design.json",
				cards: "cards/drinks.cards.json",
			},
			// The same design again: its texts are listed with the first set.
			{
				name: "more",
				design: "designs/drink.design.json",
				cards: "cards/more.cards.json",
			},
		],
	},
	"designs/drink.design.json": design,
	"cards/drinks.cards.json": {
		format: 1,
		cards: [
			{
				id: "a",
				title: "Apfelschorle",
				body: "Saft und Wasser mischen, kalt servieren.",
			},
			{ id: "b", title: "Birne", body: "Reif und süß." },
		],
	},
	"cards/more.cards.json": {
		format: 1,
		cards: [{ id: "m", title: "Mehr", body: "Noch eine." }],
	},
	"lang/en.strings.json": strings(
		"en",
		"Apple spritzer",
		"Mix juice and water, serve cold.",
		"STRENGTH",
	),
	"lang/fr.strings.json": strings(
		"fr",
		"Jus de pomme pétillant à l'eau de source",
		"Mélanger le jus et l'eau, servir froid.",
		"FORCE",
	),
	"lang/es.strings.json": strings("es", "Zumo con gas"),
	"lang/it.strings.json": strings(
		"it",
		"Succo e acqua",
		"Mescolare succo e acqua, servire freddo.",
		"FORZA",
	),
	"lang/nl.strings.json": "{ not json",
};

await p.goto(base);
await rendered();
await openZip("langs", files);
await p.keyboard.press("4");
await id("stage-translate").waitFor();
await p
	.locator('[data-testid=strings-row]:has(.where:text-is("a"))')
	.first()
	.click();

// ------------------------------------------------------------ side by side, and resizing

ok(
	"side by side at first",
	(await id("translate-preview").getAttribute("data-layout")) === "side",
);
ok("two cards", await drawn(2));
await shot("side");
const src = id("preview-source");
const tgt = id("preview-target");
{
	const [a, b] = [await src.boundingBox(), await tgt.boundingBox()];
	ok(
		"the source is left of the translation",
		b.x > a.x + a.width - 1 && Math.abs(a.y - b.y) < 2,
	);
}
const splitter = p.locator('[data-panel="translate.right"] [role=separator]');
await splitter.focus();
await p.keyboard.press("Home");
await settle();
const small = await width(tgt);
await p.keyboard.press("End");
await settle();
const wide = await width(tgt);
ok("a wider panel, a wider card", wide > small * 1.6, `${small} -> ${wide}`);
ok(
	"and it is rendered sharp again",
	await eventually(
		async () =>
			(await tgt.evaluate((c) => c.width / c.clientWidth)) >=
			Math.min(1.9, 750 / wide),
	),
	String(await tgt.evaluate((c) => c.width / c.clientWidth)),
);
await shot("side-wide");
{
	const before = await height(tgt);
	const d = p.locator('[data-panel="translate.details"] [role=separator]');
	await d.focus();
	await p.keyboard.press("Home");
	await settle();
	const after = await height(tgt);
	ok(
		"less for the details, a higher card",
		after > before * 1.1,
		`${before} -> ${after}`,
	);
	const box = await id("translate-preview").boundingBox();
	const c = await tgt.boundingBox();
	ok(
		"the card stays inside the panel",
		c.y + c.height <= box.y + box.height && c.x + c.width <= box.x + box.width,
	);
	await p.keyboard.press("Enter");
}
await splitter.focus();
await p.keyboard.press("Enter");
await settle();

// ------------------------------------------------------------ one above the other

await asked();
await id("preview-layout-stack").click();
{
	await p.waitForTimeout(200);
	const [a, b] = [await src.boundingBox(), await tgt.boundingBox()];
	ok(
		"the source is above the translation",
		b.y > a.y + a.height - 1 && Math.abs(a.x - b.x) < 2,
	);
}
await settle();
ok("another layout draws nothing again", (await asked()).length === 0);
await shot("stack");

// ------------------------------------------------------------ the grid

await id("preview-layout-grid").click();
ok(
	"a tile per language and the source",
	(await id("preview-tile").count()) === 7,
);
// nl has a strings file the core refuses: its tile says so.
ok("all of them drawn", await drawn(6));
await settle();
{
	const langs = (await asked()).map((a) => a.lang ?? "");
	ok(
		"only the languages not drawn before are rendered",
		!langs.includes("") && !langs.includes("en") && new Set(langs).size === 5,
		langs.join(),
	);
}
await shot("grid");
ok(
	"each says its language",
	/^fr/.test(await tile("fr").innerText()) &&
		/^pt-BR/.test(await tile("pt-BR").innerText()),
);
const state = (c) => tile(c).getAttribute("data-state");
ok("all strings there", (await state("en")) === "complete");
ok(
	"some missing",
	(await state("es")) === "missing" &&
		/2 missing/.test(await tile("es").innerText()),
	await tile("es").innerText(),
);
ok(
	"no strings: the source text",
	(await state("pt-BR")) === "fallback" &&
		/shows de/.test(await tile("pt-BR").innerText()),
);
ok("a file that cannot be read", (await state("nl")) === "unread");
ok(
	"text that shrank",
	/smaller text/.test(await tile("fr").innerText()),
	await tile("fr").innerText(),
);

await tile("it").click();
ok(
	"a click shows the language",
	await eventually(async () =>
		/lang=it/.test(await p.evaluate(() => location.hash)),
	),
);
ok(
	"the tile is marked",
	(await tile("it").getAttribute("aria-pressed")) === "true" &&
		(await tile("en").getAttribute("aria-pressed")) === "false",
);
ok(
	"the table shows its strings, on the same text",
	await eventually(
		async () =>
			(await p.locator("[data-testid=strings-row].cur .tgt").innerText()) ===
			"Succo e acqua",
	),
	await p
		.locator("[data-testid=strings-row].cur")
		.innerText()
		.catch(() => "none"),
);
await settle();
ok("nothing is rendered for it", (await asked()).length === 0);

// A string of one language draws that language alone.
await id("details-text").fill("Succo frizzante");
await id("details-text").press("Tab");
await settle();
{
	// The Design stage's preview draws the changed project too, in the source.
	const langs = (await asked()).map((a) => a.lang).filter(Boolean);
	ok(
		"a new string renders its language alone",
		langs.length > 0 && langs.every((l) => l === "it"),
		langs.join(),
	);
	ok(
		"and the table shows it",
		(await p
			.locator("[data-testid=strings-row].cur .tgt")
			.textContent()
			.then((t) => t.trim())) === "Succo frizzante",
	);
}

// Design texts count for a set that shares the design.
await p
	.locator('[data-testid=strings-row]:has(.where:text-is("m"))')
	.first()
	.click();
ok(
	"a shared design's texts count for the second set",
	await eventually(async () => /2 missing/.test(await tile("en").innerText())),
	await tile("en").innerText(),
);
await p
	.locator('[data-testid=strings-row]:has(.where:text-is("a"))')
	.first()
	.click();

// Which languages.
await id("preview-languages").click();
await p.getByRole("menuitem", { name: "nl", exact: true }).click();
await p.getByRole("menuitem", { name: "es", exact: true }).click();
await shot("grid-menu");
await p.keyboard.press("Escape");
ok(
	"languages can be left out",
	(await id("preview-tile").count()) === 5 && (await tile("nl").count()) === 0,
);
await id("language-nl").click();
ok(
	"the language shown is always in the grid",
	await eventually(async () => (await tile("nl").count()) === 1),
);
await id("language-en").click();

// ------------------------------------------------------------ remembered, dark, narrow

await p.emulateMedia({ colorScheme: "dark" });
await settle();
await shot("grid-dark");
await p.setViewportSize({ width: 900, height: 700 });
await settle();
await shot("grid-900-dark");
await p.emulateMedia({ colorScheme: "light" });
await shot("grid-900");
await id("preview-layout-side").click();
await settle();
await shot("side-900");
await id("preview-layout-grid").click();
await p.setViewportSize({ width: 1366, height: 768 });
// Saved in this browser after a moment.
await p.waitForTimeout(1500);
await p.reload();
await p.locator("[data-testid=stage-translate]").waitFor({ timeout: 20000 });
ok(
	"the layout is remembered",
	await eventually(
		async () =>
			(await id("translate-preview").getAttribute("data-layout")) === "grid",
	),
);

// ------------------------------------------------------------ many languages: only what is in view

const many = [
	"en",
	"fr",
	"es",
	"it",
	"nl",
	"pl",
	"pt",
	"sv",
	"da",
	"fi",
	"nb",
	"cs",
	"sk",
	"hu",
	"ro",
	"bg",
	"el",
	"tr",
	"uk",
	"hr",
	"sl",
	"et",
	"lv",
	"lt",
];
await asked();
await openZip("many", {
	...files,
	"yoshida.json": {
		...files["yoshida.json"],
		languages: { source: "de", targets: many },
	},
});
await p.keyboard.press("4");
await id("preview-tile").first().waitFor();
await settle();
{
	const seen = new Set((await asked()).map((a) => a.lang ?? ""));
	ok(
		"languages out of view are not rendered",
		seen.size >= 2 && seen.size < many.length,
		String(seen.size),
	);
	ok(
		"the tiles have a readable width",
		(await width(src)) >= 90,
		String(await width(src)),
	);
	await shot("grid-many");
	await id("language-lt").click();
	ok(
		"a language picked in the list comes into view",
		await eventually(async () => {
			const t = await tile("lt").boundingBox();
			const box = await id("translate-preview").boundingBox();
			return t.y >= box.y - 1 && t.y + t.height <= box.y + box.height + 1;
		}),
	);
	ok(
		"and is drawn",
		await eventually(
			async () => (await tile("lt").locator("canvas").count()) === 1,
		),
	);
	await shot("grid-many-end");
}

ok("no page errors", errors.length === 0, errors.join("\n"));
await b.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
