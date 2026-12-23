// The watch strip under the canvas and the Card tab beside the inspector:
// closed by default at 1280x720, it opens on a click and stays open; it
// shows the current card and the telling ones of the set (longest name, each
// kind, the largest count), marks a card whose render has errors, makes a
// card current on a click, keeps pins per project and set, renders again
// after an edit but nothing while it is closed or another stage is shown,
// and shows the host's cards for a component edited in its host. The Card
// tab edits the same card as the Card data tab, with the review and its keys.
//
//   node tests/ui-watch.mjs [http://localhost:4173/]
import { mkdir } from "node:fs/promises";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const shots = "test-results";
await mkdir(shots, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 } });
await ctx.addInitScript(() => {
	if (!localStorage.getItem("yoshida.telemetry"))
		localStorage.setItem(
			"yoshida.telemetry",
			JSON.stringify({ level: "off", notice: 1 }),
		);
	// Thumbnail renders: small and without the layer layout the preview asks for.
	window.__thumbs = 0;
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (msg, ...rest) {
		if (msg?.op === "render" && !msg.args.layout && msg.args.scale < 0.3)
			window.__thumbs++;
		return post.call(this, msg, ...rest);
	};
});
await ctx.route("**/api/capabilities", (r) =>
	r.fulfill({ status: 404, body: "" }),
);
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
const thumbs = () => p.evaluate(() => window.__thumbs);
const strip = p.locator("[data-testid=watch-strip]");
const toggle = p.locator("[data-testid=watch-toggle]");
const cell = (id) => strip.locator(`[data-card="${id}"]`);
const labels = () =>
	strip
		.locator("[data-testid=watch-card]")
		.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
const ids = () =>
	strip
		.locator("[role=listitem]")
		.evaluateAll((els) => els.map((e) => e.dataset.card));
/** Waits until every watched card has its picture and none is out of date. */
const filled = () =>
	p.waitForFunction(
		() => {
			const cards = [...document.querySelectorAll("[data-testid=watch-card]")];
			return (
				cards.length > 0 &&
				cards.every(
					(c) =>
						(c.querySelector("canvas") || c.classList.contains("failed")) &&
						!c.classList.contains("old"),
				)
			);
		},
		null,
		{ timeout: 20000 },
	);
const cardShown = () =>
	p
		.locator('[aria-label="Card shown in the preview"] .id')
		.first()
		.textContent();
const blur = () => p.evaluate(() => document.activeElement?.blur());

// A small project: kind changes the fill, n the number of marks; card d
// repeats 600 marks, over the core's layer limit, so its render has an error.
const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
const design = {
	format: 1,
	name: "Watchy",
	canvas: { width: 300, height: 420, background: "#FFFFFF" },
	params: {
		name: { type: "text", default: "Card" },
		kind: { type: "enum", options: ["a", "b", "c"], default: "a" },
		n: { type: "integer", default: 1 },
	},
	consts: { tone: "kind == 'b' ? #B8232F : kind == 'c' ? #2B5876 : #6B655A" },
	layers: [
		{
			id: "bg",
			type: "rect",
			box: { x: 10, y: 10, w: 280, h: 400 },
			fill: "tone",
		},
		{
			id: "mark",
			type: "rect",
			repeat: { count: "n" },
			box: { x: "20 + i * 3", y: 300, w: 2, h: 20 },
			fill: "#FFFFFF",
		},
		{
			id: "title",
			type: "text",
			text: "{name} ({kind})",
			at: { x: 20, y: 40 },
			size: 20,
			color: "#FFFFFF",
			max_width: 260,
		},
	],
};
const cards = [
	{ id: "c1", name: "One", kind: "a", n: 1 },
	{ id: "c2", name: "A much longer name than the rest", kind: "b", n: 2 },
	{ id: "c3", name: "Three", kind: "c", n: 3 },
	{ id: "c4", name: "Four", kind: "a", n: 600 },
	{ id: "c5", name: "Five", kind: "a", n: 1 },
	{ id: "c6", name: "Six", kind: "a", n: 1 },
];
const zip = Buffer.from(
	zipSync({
		"watchy/yoshida.json": enc({
			format: 1,
			sets: [
				{
					name: "w",
					design: "designs/w.design.json",
					cards: "cards/w.cards.json",
				},
			],
		}),
		"watchy/designs/w.design.json": enc(design),
		"watchy/cards/w.cards.json": enc({
			format: 1,
			design: "designs/w.design.json",
			cards,
		}),
	}),
);

await p.goto(base);
await rendered();

// --- Closed by default at 1280x720, and then it renders nothing.
ok("the strip is closed at 1280x720", (await strip.count()) === 0);
ok("its toggle is in the status line", await toggle.isVisible());
const stageClosed = await p.locator(".center .stage").boundingBox();
await p.waitForTimeout(1200);
ok(
	"closed, no thumbnail is rendered",
	(await thumbs()) === 0,
	String(await thumbs()),
);

await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
await (await chooser).setFiles({
	name: "watchy.yoshida",
	mimeType: "application/zip",
	buffer: zip,
});
await rendered();
await p.waitForTimeout(800);

// --- Open: the current card and the telling ones.
await toggle.click();
await strip.waitFor();
await filled();
ok(
	"open, the toggle says so",
	(await toggle.getAttribute("aria-expanded")) === "true",
);
const stageOpen = await p.locator(".center .stage").boundingBox();
ok(
	"the canvas keeps most of its height",
	stageOpen.height >= stageClosed.height - 130,
	`${Math.round(stageClosed.height)} -> ${Math.round(stageOpen.height)} px`,
);
const l = (await labels()).join(" | ");
ok(
	"the current card comes first",
	(await ids())[0] === "c1",
	(await ids()).join(),
);
ok("the longest name is watched", /card c2 \([^)]*longest name/.test(l), l);
ok(
	"each kind is watched",
	["kind: a", "kind: b", "kind: c"].every((k) => l.includes(k)),
	l,
);
ok("the largest count is watched", /card c4 \([^)]*n: 600/.test(l), l);
ok("the thumbnails are drawn", (await strip.locator("canvas").count()) >= 4);
ok(
	"the card whose render has an error is marked",
	(await cell("c4").locator("[data-testid=watch-problem].err").count()) === 1 ||
		(await cell("c4").locator(".thumb.failed").count()) === 1,
);
ok(
	"the toggle counts it",
	(await toggle
		.locator(".watch-count.failing")
		.textContent()
		.catch(() => "")) === "1",
);
await p.screenshot({ path: `${shots}/ui-watch-open.png` });

// --- A click makes a card current.
await cell("c2").locator("[data-testid=watch-card]").click();
await rendered();
ok("a click shows that card", (await cardShown()) === "c2", await cardShown());
ok(
	"and marks it current",
	(await cell("c2").getAttribute("class"))?.includes("current"),
);
ok(
	"the current card is first in the strip",
	(await ids())[0] === "c2",
	(await ids()).join(),
);

// --- A drag renders no thumbnail while it lasts, however long it takes.
await filled();
await p.locator('[data-testid=nav-panel] li[data-id="bg"] .row').click();
await p.waitForTimeout(300);
const sel = await p.locator(".stage svg rect.sel").first().boundingBox();
const atDrag = await thumbs();
await p.mouse.move(sel.x + sel.width / 2, sel.y + sel.height / 2);
await p.mouse.down();
for (let i = 1; i <= 30; i++) {
	await p.mouse.move(sel.x + sel.width / 2 + i, sel.y + sel.height / 2 + i);
	await p.waitForTimeout(50);
}
await p.waitForTimeout(800);
ok(
	"no thumbnail renders during a drag",
	(await thumbs()) === atDrag,
	`${atDrag} -> ${await thumbs()}`,
);
await p.mouse.up();
await rendered();
await filled();
ok("after the release the others render again", (await thumbs()) > atDrag);
await p.keyboard.press("Control+z");
await rendered();
await p.keyboard.press("Escape");

// --- The keys still step through the cards.
await blur();
await p.keyboard.press("j");
await rendered();
ok(
	"j steps to the next card with the strip open",
	(await cardShown()) === "c3",
	await cardShown(),
);
await p.keyboard.press("j");
await p.keyboard.press("j");
await p.keyboard.press("j");
await rendered();
ok("to the last card", (await cardShown()) === "c6", await cardShown());

// --- Pins: kept while another card is current, and in this browser.
await cell("c6").hover();
await cell("c6").locator("[data-testid=watch-pin]").click();
ok(
	"the pin is on",
	(await cell("c6")
		.locator("[data-testid=watch-pin]")
		.getAttribute("aria-pressed")) === "true",
);
await blur();
await p.keyboard.press("k");
await rendered();
ok(
	"a pinned card stays in the strip",
	(await ids()).includes("c6"),
	(await ids()).join(),
);
ok(
	"the pins are kept in this browser",
	await p.evaluate(() =>
		Object.keys(localStorage).some(
			(k) =>
				k.startsWith("yoshida.watch.pins:") &&
				localStorage.getItem(k)?.includes("c6"),
		),
	),
);
await p.reload();
await rendered();
await strip.waitFor();
ok("after a reload the strip is open", (await strip.count()) === 1);
ok("and the pin is back", (await ids()).includes("c6"), (await ids()).join());
await cell("c6").hover();
await cell("c6").locator("[data-testid=watch-pin]").click();
await p.waitForTimeout(200);
ok(
	"unpinned, a card that is not current leaves the strip",
	!(await ids()).includes("c6") || (await cardShown()) === "c6",
	(await ids()).join(),
);

// --- The Card tab beside the inspector.
await p.click("[data-testid=card-tab]");
const panel = p.locator("[data-testid=card-panel]");
await panel.waitFor();
const shown = await cardShown();
ok(
	"the Card tab names the card",
	(await p.locator("[data-testid=card-tab]").textContent()).includes(shown),
	await p.locator("[data-testid=card-tab]").textContent(),
);
ok("it has the card's form", (await panel.locator(".form .fld").count()) === 3);
ok(
	"and its review",
	(await panel.locator('[aria-label="Card review"]').count()) === 1,
);
ok(
	"the layer list stays on the left",
	await p
		.locator("[data-testid=nav-panel] .tabs button.active:has-text('Layers')")
		.isVisible(),
);

// An edit there shows in the card's thumbnail, taken from the preview (no render of its own).
await filled();
const sum = () =>
	p.evaluate(() => {
		const c = document.querySelector(
			"[data-testid=watch-strip] .current canvas",
		);
		if (!c) return -1;
		const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
		let h = 0;
		for (let i = 0; i < d.length; i += 3) h = (h * 31 + d[i]) | 0;
		return h;
	});
const before = await sum();
const name = panel.locator(".fld", { hasText: "name" }).locator("textarea");
await name.fill("An even longer name than any card of the set has");
await name.press("Tab");
await rendered();
await p.waitForFunction(
	() =>
		[...document.querySelectorAll("[data-testid=watch-card]")][0]
			?.getAttribute("aria-label")
			?.includes("longest name"),
	null,
	{ timeout: 10000 },
);
ok(
	"the edited card is now the longest name",
	((await labels())[0] ?? "").includes("longest name"),
	(await labels())[0],
);
await filled();
ok("its thumbnail shows the edit", (await sum()) !== before);

// A design edit renders the other watched cards again.
const t0 = await thumbs();
await p.locator('[data-testid=nav-panel] li[data-id="title"] .row').click();
await p.keyboard.press("ArrowDown");
await rendered();
await p.waitForTimeout(400);
await filled();
const t1 = await thumbs();
ok(
	"a design edit renders the other watched cards again",
	t1 - t0 >= (await ids()).length - 1,
	`${t0} -> ${t1}`,
);
await p.keyboard.press("Escape");
await p.click("[data-testid=nav-panel] .tabs button:has-text('Card data')");
ok(
	"the Card data tab shows the same value",
	(
		await p
			.locator("[data-testid=nav-panel] .fld", { hasText: "name" })
			.locator("textarea")
			.inputValue()
	).startsWith("An even longer"),
);
await p.click("[data-testid=nav-panel] .tabs button:has-text('Layers')");

// The review keys work with the Card tab open.
await blur();
await p.keyboard.press("a");
await p.waitForTimeout(300);
ok(
	"A approves the card, shown in the Card tab",
	/Approved/.test(
		await panel.locator('[aria-label="Card review"]').textContent(),
	),
);
await p.waitForTimeout(500);
ok(
	"a review mark leaves the thumbnails up to date",
	(await strip.locator(".thumb.old").count()) === 0,
);
await p.keyboard.press("c");
await p.waitForTimeout(100);
ok(
	"C goes to the comment field of the Card tab",
	await p.evaluate(
		() =>
			!!document.activeElement?.closest("[data-testid=card-panel]") &&
			document.activeElement?.classList.contains("composer"),
	),
);
await blur();
await p.screenshot({ path: `${shots}/ui-watch-card-tab.png` });

// --- Closed or out of sight: nothing is rendered.
await toggle.click();
ok("closed again", (await strip.count()) === 0);
let n0 = await thumbs();
await name.fill("Changed while the strip is closed");
await name.press("Tab");
await rendered();
await p.waitForTimeout(1500);
ok(
	"an edit with the strip closed renders no thumbnail",
	(await thumbs()) === n0,
	`${n0} -> ${await thumbs()}`,
);
await toggle.click();
await filled();
ok("opened, it catches up", (await thumbs()) > n0);

n0 = await thumbs();
await name.fill("Changed before going to Data");
await name.press("Tab");
await blur();
await p.keyboard.press("3");
await p.waitForTimeout(1800);
ok(
	"on another stage no thumbnail is rendered",
	(await thumbs()) === n0,
	`${n0} -> ${await thumbs()}`,
);
await p.keyboard.press("2");
await filled();
ok("back in Design, it catches up", (await thumbs()) > n0);

// --- A component edited in its host watches the host's cards.
await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("forge")').click();
await rendered();
await p.waitForTimeout(600);
await p.locator('.pick button[aria-label="Design file"]').click();
await p.locator('[role=option]:has-text("Effect row")').first().click();
await rendered();
await strip.waitFor();
await filled();
const hostIds = await ids();
ok(
	"in its host, the strip shows the host's cards",
	hostIds.length >= 2 && hostIds.includes("foundry"),
	hostIds.join(),
);
const other = hostIds.find((id) => id !== hostIds[0]);
await cell(other).locator("[data-testid=watch-card]").click();
await rendered();
ok(
	"a click shows that host card",
	(await p
		.locator('[aria-label="Card shown in the preview"] .id')
		.first()
		.textContent()) === other,
	other,
);
ok(
	"the Card tab edits the host's card",
	(await p.locator("[data-testid=card-tab]").textContent()).includes(other),
);

ok("no page errors", logs.length === 0, logs.join("; "));
await b.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
