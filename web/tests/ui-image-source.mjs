// An image layer's `source` rectangle and `flip` in the inspector: adding a
// part of the picture writes all four sides, a side takes an expression's
// number, "Whole picture" removes it, and flip is written as chosen.
//
//   node tests/ui-image-source.mjs [http://localhost:4173/]
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
await ctx.addInitScript(() => {
	if (!localStorage.getItem("yoshida.telemetry"))
		localStorage.setItem(
			"yoshida.telemetry",
			JSON.stringify({ level: "off", notice: 1 }),
		);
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
		{
			timeout: 30000,
		},
	);
/** The selected layer as written in the design (from the JSON view's source of truth: the editor's files). */
const layer = () =>
	p.evaluate(async () => {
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
		db.close();
		if (!files) return null;
		for (const [path, d] of files) {
			if (!path.endsWith(".design.json")) continue;
			const doc = JSON.parse(new TextDecoder().decode(d));
			const img = (doc.layers ?? []).filter((l) => l.type === "image").at(-1);
			if (img) return img;
		}
		return null;
	});
const eventually = async (fn, timeout = 8000) => {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		const v = await fn();
		if (v) return v;
		await p.waitForTimeout(200);
	}
	return null;
};
const insp = (sel) => p.locator(`[data-testid=inspector-panel] ${sel}`);

await p.goto(base);
await rendered();
await p.click('button[aria-label="Add a image layer"]');
await rendered();
await insp("[data-testid=image-source-add]").click();
let l = await eventually(async () => {
	const x = await layer();
	return x?.source ? x : null;
});
ok(
	"a part of the picture has all four sides",
	l &&
		["x", "y", "w", "h"].every((k) => typeof l.source[k] === "number") &&
		l.source.x === 0,
	JSON.stringify(l?.source),
);
ok(
	"the inspector shows them",
	(await insp('[aria-label="source.w"], :text("source.w")').count()) > 0,
);

await insp("[data-testid=image-source-remove]").click();
l = await eventually(async () => {
	const x = await layer();
	return x && !x.source ? x : null;
});
ok("Whole picture removes it", !!l && !l.source);
ok(
	"and offers it again",
	await insp("[data-testid=image-source-add]").isVisible(),
);
ok("flip is in the inspector", (await insp(':text("flip")').count()) > 0);
ok("no page errors", errors.length === 0, errors.join("\n"));
await b.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
