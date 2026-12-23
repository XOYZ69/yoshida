// Opening another project and keys that belong to something else: the
// address bar gets one entry per project (a check of the project before is
// dropped, not shown in the new one), nothing of the project before stays
// (the card each set was at, the review windows), two quick edits of
// different card files are two undo steps, and a dialog or an open list
// keeps the keys from the card and the layers behind it.
//
//   node tests/ui-place-guards.mjs [http://localhost:4173/]
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { chromium } from "playwright";
import "./downloads.mjs";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const b = await chromium.launch();
const ctx = await b.newContext({
	viewport: { width: 1280, height: 720 },
	acceptDownloads: true,
});
await ctx.route("**/api/capabilities", (r) =>
	r.fulfill({ status: 404, body: "" }),
);
await ctx.addInitScript(() => {
	if (!localStorage.getItem("yoshida.telemetry"))
		localStorage.setItem(
			"yoshida.telemetry",
			JSON.stringify({ level: "off", notice: 1 }),
		);
	// Every address bar write, in order.
	window.__writes = [];
	for (const k of ["pushState", "replaceState"]) {
		const f = history[k].bind(history);
		history[k] = (s, t, u) => {
			window.__writes.push(
				`${k === "pushState" ? "push" : "replace"} ${decodeURIComponent(u)}`,
			);
			f(s, t, u);
		};
	}
	// window.__slowCheck = n: the answers to the next n checks of the
	// engine come late, as for a big project.
	window.__slowCheck = 0;
	const late = new Set();
	const W = window.Worker;
	window.Worker = class extends W {
		set onmessage(f) {
			super.onmessage = (e) => {
				if (!late.has(e.data?.id)) return f(e);
				late.delete(e.data.id);
				setTimeout(() => f(e), 2500);
			};
		}
		get onmessage() {
			return super.onmessage;
		}
		postMessage(m, t) {
			if (m?.op === "check" && window.__slowCheck > 0) {
				window.__slowCheck--;
				late.add(m.id);
			}
			super.postMessage(m, t);
		}
	};
});
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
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
const waitHash = (re) =>
	p
		.waitForFunction(
			(src) => new RegExp(src).test(decodeURIComponent(location.hash)),
			re.source,
			{ timeout: 8000 },
		)
		.then(
			() => true,
			() => false,
		);
const writes = () => p.evaluate(() => window.__writes);
const position = () =>
	p
		.locator('[aria-label="Card shown in the preview"] span.of')
		.first()
		.textContent();
const blur = () => p.evaluate(() => document.activeElement?.blur());
const stage = () =>
	p
		.locator("[data-testid=stage-tabs] [aria-selected=true]")
		.getAttribute("data-stage");
const settle = () => p.waitForTimeout(700);

const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
/** A project of sets [name, number of cards], each with a text param `label`. */
function projectZip(name, sets) {
	const f = {
		[`${name}/yoshida.json`]: enc({
			format: 1,
			name,
			sets: sets.map(([s]) => ({
				name: s,
				design: `designs/${s}.design.json`,
				cards: `cards/${s}.cards.json`,
			})),
		}),
	};
	for (const [s, n] of sets) {
		f[`${name}/designs/${s}.design.json`] = enc({
			format: 1,
			name: `Design ${s}`,
			canvas: { width: 100, height: 100, background: "#ffffff" },
			params: { label: { type: "text", default: "" } },
			layers: [
				{
					id: "box",
					type: "rect",
					box: { x: 10, y: 10, w: 50, h: 50 },
					fill: "#cc0000",
				},
				{
					id: "lbl",
					type: "text",
					text: "{label}",
					at: { x: "@box.bounds.left", y: 70 },
					size: 10,
					color: "#000000",
				},
			],
		});
		f[`${name}/cards/${s}.cards.json`] = enc({
			format: 1,
			design: `designs/${s}.design.json`,
			cards: Array.from({ length: n }, (_, i) => ({
				id: `${s}${i + 1}`,
				label: `${s} ${i + 1}`,
			})),
		});
	}
	return Buffer.from(zipSync(f));
}
async function openZip(name, sets) {
	await p.click(".project-btn");
	const chooser = p.waitForEvent("filechooser");
	await p
		.locator('.menu [role=menuitem]:has-text("Open project file")')
		.click();
	await (await chooser).setFiles({
		name: `${name}.yoshida`,
		mimeType: "application/zip",
		buffer: projectZip(name, sets),
	});
}
/** The project's files, from "Export project file". */
async function exportFiles() {
	await blur();
	const dl = p.waitForEvent("download");
	await p.keyboard.press("Control+k");
	await p.keyboard.type(">Export project file");
	await p.waitForTimeout(150);
	await p.keyboard.press("Enter");
	const zip = unzipSync(
		new Uint8Array(await readFile(await (await dl).path())),
	);
	const out = {};
	for (const [k, v] of Object.entries(zip))
		if (!k.endsWith("/")) out[k.split("/").slice(1).join("/")] = strFromU8(v);
	return out;
}

await p.goto(base);
await rendered();

// ------------------------------------------------------------ the address bar

const before = await p.evaluate(() => history.length);
await p.evaluate(() => {
	window.__writes = [];
});
await openZip("one", [
	["s", 5],
	["t", 1],
]);
ok(
	"a project opens at its first card",
	await waitHash(/^#\/design\/s\/s1$/),
	await hash(),
);
await settle();
ok(
	"opening a project replaces the entry, once",
	(await p.evaluate(() => history.length)) === before &&
		(await writes()).join() === "replace #/design/s/s1",
	`${before} -> ${await p.evaluate(() => history.length)}: ${(await writes()).join(", ")}`,
);
await blur();
await p.keyboard.press("3");
ok(
	"a stage is a new entry after that",
	await waitHash(/^#\/data\/s\/s1$/),
	await hash(),
);
await p.goBack();
ok(
	"and Back comes back to the project's place",
	(await waitHash(/^#\/design\/s\/s1$/)) && (await stage()) === "design",
	await hash(),
);

// ------------------------------------------------------------ nothing of the project before stays

await blur();
for (let i = 0; i < 4; i++) await p.keyboard.press("j");
ok("at the last card", (await position()) === "5 / 5", await position());
await p.keyboard.press("]");
await settle();
ok("in the next set", await waitHash(/^#\/design\/t\/t1$/), await hash());
await p.keyboard.press("o");
await p.keyboard.press("?");
ok(
	"the review windows are open",
	(await p.locator('.win:has-text("Card review overview")').count()) === 1 &&
		(await p.locator('.win:has-text("Card review keys")').count()) === 1,
);
await openZip("two", [
	["t", 1],
	["s", 2],
]);
ok(
	"the next project opens",
	await waitHash(/^#\/design\/t\/t1$/),
	await hash(),
);
await rendered();
await settle();
ok(
	"the review windows of the project before are closed",
	(await p.locator('.win:has-text("Card review overview")').count()) === 0 &&
		(await p.locator('.win:has-text("Card review keys")').count()) === 0,
);
await blur();
await p.keyboard.press("]");
await settle();
ok(
	"a set of the same name starts at its first card, not where the project before was",
	(await waitHash(/^#\/design\/s\/s1$/)) && (await position()) === "1 / 2",
	`${await hash()} ${await position()}`,
);

// ------------------------------------------------------------ a check of the project before

await p.evaluate(() => {
	window.__writes = [];
	window.__slowCheck = 1;
});
await openZip("three", [
	["x", 3],
	["y", 1],
]);
await p.waitForTimeout(400);
await openZip("four", [
	["a", 2],
	["b", 1],
]);
ok(
	"the project opened last shows",
	await waitHash(/^#\/design\/a\/a1$/),
	await hash(),
);
await p.waitForTimeout(3000);
ok(
	"the late check of the project before is not shown in it",
	(await hash()) === "#/design/a/a1" &&
		!(await writes()).some((w) => /\/[xy]\//.test(w)),
	(await writes()).join(", "),
);
ok(
	"and the address bar got one entry for it",
	(await writes()).join() === "replace #/design/a/a1",
	(await writes()).join(", "),
);

// ------------------------------------------------------------ undo of quick card edits

const label = () => p.locator("[data-testid=nav-panel] textarea").first();
await p.click('[data-testid=nav-panel] .tabs button:has-text("Card")');
await label().fill("first edit");
await blur();
await p.keyboard.press("]");
await settle();
ok("in set b", await waitHash(/^#\/design\/b\/b1$/), await hash());
await label().fill("second edit");
await blur();
await p.keyboard.press("Control+z");
await settle();
ok(
	"one undo takes back the last edit",
	(await label().inputValue()) === "b 1",
	await label().inputValue(),
);
await blur();
await p.keyboard.press("[");
await settle();
ok(
	"and leaves the other file alone",
	(await waitHash(/^#\/design\/a\/a1$/)) &&
		(await label().inputValue()) === "first edit",
	await label().inputValue(),
);
await blur();
await p.keyboard.press("Control+z");
await settle();
ok(
	"a second undo takes back the first",
	(await label().inputValue()) === "a 1",
	await label().inputValue(),
);

// ------------------------------------------------------------ keys behind a dialog or a list

await p.click('[data-testid=nav-panel] .tabs button:has-text("Layers")');
await p.click('[data-testid=nav-panel] li[data-id="box"]');
const boxOf = async () =>
	JSON.parse((await exportFiles())["designs/a.design.json"]).layers[0].box;
const box0 = JSON.stringify(await boxOf());
// `lbl` reads `@box`, so deleting the box asks first.
await p.keyboard.press("Delete");
const dialog = p.locator('[aria-modal="true"]');
ok("a dialog asks first", await dialog.isVisible().catch(() => false));
const at = [await hash(), await position()];
for (const k of ["j", "a", "ArrowRight", "Delete", "Control+z", "3"])
	await p.keyboard.press(k);
await settle();
ok(
	"keys do not reach the card, the stage or the layers behind it",
	(await hash()) === at[0] &&
		(await position()) === at[1] &&
		(await dialog.count()) > 0,
	`${at.join(" ")} -> ${await hash()} ${await position()}`,
);
await dialog.locator('button:has-text("Cancel")').click();
await settle();
ok(
	"the layer is where it was",
	JSON.stringify(await boxOf()) === box0,
	JSON.stringify(await boxOf()),
);

// An open Select: its arrows and digits are its own.
await p.click('[data-testid=nav-panel] li[data-id="box"]');
const quality = p.locator('button:has-text("Sharp on screen")').first();
await quality.click();
await p.waitForSelector('.pop [role="listbox"]');
await p.keyboard.press("ArrowDown");
await p.keyboard.press("3");
ok(
	"a digit in an open list stays on the stage",
	(await stage()) === "design",
	await stage(),
);
await p.keyboard.press("Escape");
await settle();
ok(
	"an arrow in an open list does not move the layer",
	JSON.stringify(await boxOf()) === box0,
	JSON.stringify(await boxOf()),
);

// ------------------------------------------------------------ an address without a set

// forge's effect row is shown in the design that includes it.
await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("forge")').click();
await rendered();
await settle();
await blur();
await p.keyboard.press("Control+k");
await p.keyboard.type("Effect row");
await p.waitForTimeout(200);
await p.keyboard.press("Enter");
ok(
	"a component opens in its host",
	await waitHash(
		/^#\/design\/component:components\/effect-row\.component\.json\/.*host=/,
	),
	await hash(),
);
await p.evaluate(() => {
	location.hash = "#/review";
});
ok(
	"#/review keeps the host",
	await waitHash(
		/^#\/review\/component:components\/effect-row\.component\.json\/.*host=/,
	),
	await hash(),
);
await p.evaluate(() => {
	location.hash = "#/design";
});
await rendered().catch(() => {});
ok(
	"and the component is still drawn in it",
	(await waitHash(/^#\/design\/component:.*host=/)) &&
		/^In /.test(await p.textContent(".status")),
	`${await hash()} ${await p.textContent(".status")}`,
);

ok("no page errors", !errors.length, errors.join("; "));
await b.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
