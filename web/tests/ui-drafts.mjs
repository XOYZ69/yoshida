// Draft translations in the Translate stage, against a fake service this
// file starts on 127.0.0.1 (nothing leaves the computer, the key is made
// up): off by default, the settings (addresses refused, the key in memory
// only or remembered, forgotten for another server), the question before the
// first use, only missing texts sent and written, one undo step, the draft
// marks (accepted, edited, undone, after a reload, in a backup), drafts that
// lose markup, icons or {…}, cancel, errors in words, and that the key is in
// no storage, file, backup or console line. With SHOTS set, screenshots go
// there.
//
//   node tests/ui-drafts.mjs [http://localhost:4173/]
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { chromium } from "playwright";
import "./downloads.mjs";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};

// ------------------------------------------------------------ the fake service

const KEY = "sk-fake-key-for-tests";
const WORDS = {
	Apfel: "Apple",
	Birne: "Pear",
	Kirsche: "Cherry",
	"Zahle <b>2 {icon:gold}</b>": "Pay <b>2 {icon:gold}</b>",
	"Verliere {icon:gold}": "Lose {icon:oro}",
	"noch {title} da": "{title} left",
};
/** How the service answers: "ok", "slow", "401", "nocors", "redirect". */
let mode = "ok";
const asked = [];
function service() {
	return new Promise((resolve) => {
		const s = createServer((req, res) => {
			if (mode !== "nocors") {
				res.setHeader("Access-Control-Allow-Origin", req.headers.origin ?? "*");
				res.setHeader(
					"Access-Control-Allow-Headers",
					"content-type, authorization",
				);
			}
			if (req.method === "OPTIONS") return res.writeHead(204).end();
			let raw = "";
			req.on("data", (d) => (raw += d));
			req.on("end", () => {
				const body = JSON.parse(raw);
				const texts = JSON.parse(body.messages[1].content);
				const port = s.address().port;
				asked.push({ port, url: req.url, headers: req.headers, body, texts });
				if (mode === "401")
					return res
						.writeHead(401)
						.end(JSON.stringify({ error: { message: `Bad key ${KEY}` } }));
				if (mode === "redirect")
					return res.writeHead(307, { Location: "/elsewhere" }).end();
				const out = {};
				for (const [k, v] of Object.entries(texts))
					out[k] = WORDS[v] ?? `EN ${v}`;
				const send = () =>
					res.end(
						JSON.stringify({
							choices: [{ message: { content: JSON.stringify(out) } }],
						}),
					);
				// The first request of a slow run is quick, the second never ends.
				if (mode === "slow" && asked.length > 1) return;
				send();
			});
		});
		s.listen(0, "127.0.0.1", () => resolve(s));
	});
}
const one = await service();
const two = await service();
const addr = (s) => `http://127.0.0.1:${s.address().port}/v1`;

// ------------------------------------------------------------ the browser

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1366, height: 800 } });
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
const lines = [];
p.on("pageerror", (e) => errors.push(e.message));
p.on("console", (m) => lines.push(m.text()));
const id = (t) => p.locator(`[data-testid="${t}"]`);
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
const shot = async (name) => {
	if (process.env.SHOTS)
		await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
/** Every project saved in this browser, as text by path. */
const saved = () =>
	p.evaluate(async () => {
		const db = await new Promise((res, rej) => {
			const r = indexedDB.open("yoshida");
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const get = (req) =>
			new Promise((r) => (req.onsuccess = () => r(req.result)));
		const all = {};
		const names = [...db.objectStoreNames];
		const tx = db.transaction(names, "readonly");
		for (const n of names)
			for (const [i, v] of (await get(tx.objectStore(n).getAll())).entries()) {
				if (v instanceof Map)
					for (const [k, d] of v)
						all[`${n}/${i}/${k}`] = new TextDecoder().decode(d);
				else
					all[`${n}/${i}`] = JSON.stringify(v, (_, x) =>
						x instanceof Uint8Array || x instanceof ArrayBuffer
							? new TextDecoder().decode(x)
							: x,
					);
			}
		db.close();
		return all;
	});
const strings = async () => {
	const all = await saved();
	const k = Object.keys(all).find((x) => x.endsWith("/lang/en.strings.json"));
	return k ? JSON.parse(all[k]) : null;
};
const local = () => p.evaluate(() => JSON.stringify({ ...localStorage }));
const row = (where, field) =>
	p.locator(
		`[data-testid=strings-row]:has(.where:text-is("${where}")):has(.field:text-is("${field}"))`,
	);
const draftOf = (where, field) =>
	row(where, field).locator("[data-testid=draft-badge]");
const dialog = p.locator('.dialog[role="dialog"]');

async function openFile(name, buffer) {
	await p.click(".project-btn");
	const chooser = p.waitForEvent("filechooser");
	await p
		.locator('.menu [role=menuitem]:has-text("Open project file")')
		.click();
	await (await chooser).setFiles({
		name,
		mimeType: "application/zip",
		buffer: Buffer.from(buffer),
	});
	await rendered();
	await p.waitForTimeout(500);
}
async function translate() {
	await p.evaluate(() => document.activeElement?.blur());
	if (!(await id("stage-translate").isVisible())) await p.keyboard.press("4");
	await id("stage-translate").waitFor({ timeout: 8000 });
	await p.locator("[data-testid=strings-row]").first().waitFor();
}

const text = (tid, y, t) => ({
	id: tid,
	type: "text",
	markup: true,
	text: t,
	at: { x: 10, y },
	size: 16,
});
const files = {
	"yoshida.json": {
		format: 1,
		name: "Drafts test",
		languages: { source: "de", targets: ["en"] },
		sets: [
			{
				name: "fruit",
				design: "designs/f.design.json",
				cards: "cards/f.cards.json",
			},
		],
	},
	"designs/f.design.json": {
		format: 1,
		name: "Fruit",
		canvas: { width: 300, height: 200, background: "#FFFFFF" },
		params: {
			title: { type: "text", default: "" },
			effect: { type: "text", default: "" },
		},
		layers: [
			text("t", 10, "{title}"),
			text("e", 60, "{effect}"),
			text("rest", 120, "noch {title} da"),
		],
	},
	"cards/f.cards.json": {
		format: 1,
		cards: [
			{ id: "a", title: "Apfel", effect: "Zahle <b>2 {icon:gold}</b>" },
			{ id: "b", title: "Birne", effect: "Verliere {icon:gold}" },
			{ id: "c", title: "Birne" },
			{ id: "d", title: "Kirsche" },
		],
	},
	"lang/en.strings.json": {
		format: 1,
		lang: "en",
		cards: { "cards/f.cards.json": { d: { title: "Mine" } } },
	},
};
const zip = (name, o) =>
	zipSync(
		Object.fromEntries(
			Object.entries(o).map(([k, v]) => [
				`${name}/${k}`,
				new TextEncoder().encode(JSON.stringify(v, null, 2)),
			]),
		),
	);

try {
	await p.goto(base);
	await rendered();
	await openFile("drafts.yoshida", zip("drafts", files));
	await translate();

	// ------------------------------------------------------------ off by default, the settings

	ok("off by default", (await id("draft-missing").count()) === 0);
	await id("drafts-setup").click();
	await id("setting-drafts").waitFor();
	ok(
		"the settings open there, switched off",
		!(await id("setting-drafts").isChecked()) &&
			(await id("setting-drafts-url").count()) === 0,
	);
	await id("setting-drafts").check();
	const set = async (tid, v) => {
		await id(tid).fill(v);
		await id(tid).blur();
	};
	await set("setting-drafts-url", "http://192.168.0.9:11434/v1");
	ok(
		"plain http over the network is refused",
		/only for this computer/.test(await id("setting-drafts-where").innerText()),
	);
	ok("no key without an address", await id("setting-drafts-key").isDisabled());
	await set("setting-drafts-url", addr(one));
	ok(
		"the whole address is shown",
		(await id("setting-drafts-where").innerText()).includes(
			`${addr(one)}/chat/completions`,
		),
	);
	await set("setting-drafts-model", "fake-1");
	await set("setting-drafts-key", KEY);
	ok("the key is not stored", !(await local()).includes(KEY));
	await shot("drafts-settings");
	await p.keyboard.press("Escape");

	// ------------------------------------------------------------ the question

	const button = id("draft-missing");
	ok(
		"identical texts are asked once",
		/Draft 5 missing/.test(await button.innerText()),
		await button.innerText(),
	);
	await button.click();
	const question = await dialog.innerText();
	ok(
		"the first use asks: what, where",
		question.includes(`${addr(one)}/chat/completions`) &&
			question.includes("5 text(s)") &&
			question.includes("fake-1") &&
			question.includes("API key"),
		question,
	);
	ok("not the key itself", !question.includes(KEY));
	await shot("drafts-question");
	await dialog.locator("button.ghost").click();
	await p.waitForTimeout(300);
	ok("nothing is sent before a yes", asked.length === 0);
	await button.click();
	await dialog.locator("button.primary").click();
	ok(
		"the drafts are there",
		await eventually(async () => (await draftOf("a", "title").count()) === 1),
	);

	// ------------------------------------------------------------ what was sent and written

	ok(
		"one request, with the key, to the set address",
		asked.length === 1 &&
			asked[0].url === "/v1/chat/completions" &&
			asked[0].headers.authorization === `Bearer ${KEY}`,
	);
	ok(
		"only the missing source texts",
		JSON.stringify(Object.values(asked[0].texts).sort()) ===
			JSON.stringify(
				[
					"Apfel",
					"Birne",
					"Verliere {icon:gold}",
					"Zahle <b>2 {icon:gold}</b>",
					"noch {title} da",
				].sort(),
			) && !JSON.stringify(asked[0].body).includes("Drafts test"),
		JSON.stringify(asked[0].texts),
	);
	await eventually(
		async () =>
			(await strings())?.cards?.["cards/f.cards.json"]?.a?.title === "Apple",
	);
	const s = await strings();
	const c = s.cards["cards/f.cards.json"];
	ok(
		"written into every place, the existing string kept",
		c.b.title === "Pear" &&
			c.c.title === "Pear" &&
			c.d.title === "Mine" &&
			c.a.effect === "Pay <b>2 {icon:gold}</b>" &&
			s.designs["designs/f.design.json"]["rest.text"] === "{title} left",
		JSON.stringify(s),
	);
	ok(
		"the strings file has only what it always had",
		JSON.stringify(Object.keys(s)) === '["format","lang","cards","designs"]',
	);
	ok("a draft that lost its icon is not written", !c.b.effect);
	ok(
		"it is listed with the reason",
		/Verliere \{icon:gold\}.*lost \{icon:gold\}/s.test(
			await id("drafts-flagged").innerText(),
		),
		await id("drafts-flagged").innerText(),
	);
	ok(
		"drafts are marked, the user's string is not",
		(await draftOf("c", "title").count()) === 1 &&
			(await draftOf("d", "title").count()) === 0 &&
			/to accept/.test(await row("a", "title").locator(".st").innerText()),
	);
	await p.waitForTimeout(900);
	await shot("drafts-table");

	// ------------------------------------------------------------ accept, edit, undo

	await row("b", "title").click();
	await p.keyboard.press("Alt+Enter");
	ok(
		"Alt+Enter accepts, with the identical text",
		(await draftOf("b", "title").count()) === 0 &&
			(await draftOf("c", "title").count()) === 0 &&
			(await draftOf("a", "title").count()) === 1,
	);
	await row("a", "title").click();
	await p.keyboard.press("Enter");
	await p.keyboard.press("Control+a");
	await p.keyboard.type("An apple");
	await p.keyboard.press("Enter");
	ok(
		"an edit ends the draft",
		await eventually(async () => (await draftOf("a", "title").count()) === 0),
	);
	await p.keyboard.press("Escape");
	await p.keyboard.press("Control+z");
	ok(
		"its undo brings the draft back",
		await eventually(async () => (await draftOf("a", "title").count()) === 1),
	);
	await id("translate-show-drafts").click();
	ok(
		"the Drafts filter",
		(await p.locator("[data-testid=strings-row]").count()) === 3,
		String(await p.locator("[data-testid=strings-row]").count()),
	);
	await id("translate-show-all").click();

	// One undo step for the whole batch.
	await row("d", "title").click();
	await p.keyboard.press("Control+z");
	ok(
		"one undo takes the whole batch",
		await eventually(async () => {
			const now = await strings();
			return (
				!now.designs &&
				JSON.stringify(now.cards) ===
					JSON.stringify(files["lang/en.strings.json"].cards)
			);
		}),
		JSON.stringify(await strings()),
	);
	await row("a", "title").click();
	await p.keyboard.type("Apple");
	await p.keyboard.press("Enter");
	ok(
		"the same words typed by hand are no draft",
		await eventually(async () =>
			/^Apple$/.test(
				(await row("a", "title").locator(".tgt").innerText()).trim(),
			),
		),
	);
	await p.keyboard.press("Escape");
	await row("a", "effect").click();
	await p.keyboard.type("Pay <b>2 {icon:gold}</b>");
	await p.keyboard.press("Control+Enter");
	await eventually(async () =>
		/Pay/.test(await row("a", "effect").locator(".tgt").innerText()),
	);
	ok(
		"nor with Ctrl+Enter",
		/Pay/.test(await row("a", "effect").locator(".tgt").innerText()) &&
			(await id("draft-badge").count()) === 0,
	);
	await p.keyboard.press("Escape");
	await openFile("drafts.yoshida", zip("drafts", files));
	await translate();
	await button.click();
	ok(
		"a second run does not ask again",
		await eventually(async () => (await draftOf("a", "title").count()) === 1),
	);
	await p.waitForTimeout(900);
	await row("b", "title").click();
	await p.keyboard.press("Alt+Enter");
	await p.keyboard.press("Control+z");
	await eventually(async () => (await draftOf("a", "title").count()) === 0);
	await p.keyboard.press("Control+y");
	ok(
		"and a redo brings it back, still marked",
		await eventually(async () => (await draftOf("a", "title").count()) === 1),
	);

	// ------------------------------------------------------------ after a reload

	await eventually(
		async () =>
			(await strings())?.cards?.["cards/f.cards.json"]?.a?.title === "Apple",
	);
	await p.waitForTimeout(600);
	await p.reload();
	await rendered();
	await translate();
	ok(
		"the marks are there after a reload, and the accepted stays accepted",
		(await eventually(
			async () => (await draftOf("a", "title").count()) === 1,
		)) && (await draftOf("b", "title").count()) === 0,
	);
	await id("drafts-settings").click();
	ok(
		"the key is gone after a reload",
		(await id("setting-drafts-key").inputValue()) === "",
	);
	await id("setting-drafts-key").fill(KEY);
	await id("setting-drafts-key").blur();
	await id("setting-drafts-remember").check();
	ok("remembered when asked to", (await local()).includes(KEY));

	// ------------------------------------------------------------ a backup: marks, no key

	await p.keyboard.press("Escape");
	await p.evaluate(() => document.activeElement?.blur());
	await p.keyboard.press("1");
	await id("project-section-backup").click();
	const dl = p.waitForEvent("download");
	await id("backup-download").click();
	const backup = new Uint8Array(readFileSync(await (await dl).path()));
	const inside = Object.entries(unzipSync(backup)).map(
		([k, v]) => `${k}\n${strFromU8(v, true)}`,
	);
	ok(
		"a backup has the marks and not the key",
		inside.some((t) => /backup\.json/.test(t) && /"drafts"/.test(t)) &&
			!inside.some((t) => t.includes(KEY) || t.includes("sk-fake")),
	);
	ok(
		"neither has any saved project or snapshot",
		!Object.values(await saved()).some((t) => t.includes(KEY)),
	);
	await openFile("back.yoshida", backup);
	await translate();
	ok(
		"the marks come back with it",
		await eventually(async () => (await draftOf("a", "title").count()) === 1),
	);

	// ------------------------------------------------------------ another server

	await id("drafts-settings").click();
	await set("setting-drafts-url", addr(two));
	ok(
		"another server: the key is forgotten, in the storage too",
		(await id("setting-drafts-key").inputValue()) === "" &&
			!(await local()).includes(KEY) &&
			/forgotten/.test(await id("setting-drafts-where").innerText()),
	);
	await p.keyboard.press("Escape");
	asked.length = 0;
	await button.click();
	ok("it is asked about anew", (await dialog.innerText()).includes(addr(two)));
	await dialog.locator("button.primary").click();
	await eventually(() => asked.length === 1);
	ok(
		"without a key",
		asked[0]?.port === two.address().port && !asked[0].headers.authorization,
	);
	await eventually(async () => (await id("drafts-flagged").count()) === 1);
	await p.waitForTimeout(900);

	// ------------------------------------------------------------ errors in words

	await id("drafts-settings").click();
	await set("setting-drafts-key", KEY);
	await p.keyboard.press("Escape");
	const body = p.locator("body");
	const fails = async (name, m, want) => {
		mode = m;
		await button.click();
		ok(
			name,
			await eventually(async () => want.test(await body.innerText())),
			((await body.innerText()).match(want) ?? ["not shown"])[0],
		);
		ok(`${name}: without the key`, !(await body.innerText()).includes(KEY));
		if (m === "401") await shot("drafts-error");
		await p.locator('button:text-is("Close")').last().click();
		await p.waitForTimeout(200);
	};
	await fails("a refused key", "401", /refused the request \(401\)[^\n]*/);
	await fails("no CORS", "nocors", /does not let this page ask \(CORS\)[^\n]*/);
	await fails("a redirect", "redirect", /which is not followed[^\n]*/);

	// ------------------------------------------------------------ many texts, cancelled

	const many = structuredClone(files);
	delete many["lang/en.strings.json"];
	many["cards/f.cards.json"].cards = Array.from({ length: 60 }, (_, i) => ({
		id: `n${i}`,
		title: `Wort ${i}`,
	}));
	await openFile("many.yoshida", zip("many", many));
	await translate();
	mode = "slow";
	asked.length = 0;
	await button.click();
	ok("a second request runs", await eventually(() => asked.length === 2));
	ok(
		"the progress is shown",
		await eventually(async () => /20.*61/s.test(await body.innerText())),
	);
	await shot("drafts-progress");
	await p.locator('button:text-is("Cancel")').last().click();
	ok(
		"a cancel keeps what came before it",
		await eventually(async () =>
			/Accept 20 shown/.test(await id("drafts").innerText()),
		),
		await id("drafts").innerText(),
	);
	await p.waitForTimeout(400);
	ok("and stops asking", asked.length === 2);
	ok(
		"the overlay is gone",
		(await p.locator('button:text-is("Cancel")').count()) === 0,
	);
	await id("accept-drafts").click();
	ok(
		"Accept shown takes them all",
		await eventually(async () => (await id("draft-badge").count()) === 0),
	);

	ok("the key is in no console line", !lines.some((l) => l.includes(KEY)));
	ok("no page errors", errors.length === 0, errors.join("; "));
} catch (e) {
	failed++;
	console.error(e);
	await shot("drafts-failed");
} finally {
	await b.close();
	for (const s of [one, two]) {
		s.closeAllConnections();
		s.close();
	}
}
console.log(failed ? `\n${failed} check(s) failed` : "\nall passed");
process.exit(failed ? 1 : 0);
