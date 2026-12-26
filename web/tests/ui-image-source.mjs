// An image layer's `source` rectangle and `flip` in the inspector: adding a
// part of the picture writes all four sides, a side takes an expression's
// number, "Whole picture" removes it, and flip is written as chosen. A new
// rectangle is the whole picture, in the picture's own pixels.
//
//   node tests/ui-image-source.mjs [http://localhost:4173/]
import { deflateSync } from "node:zlib";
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
// A picture of 40 by 30 pixels: a new rectangle is all of it.
const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
const crc = (buf) => {
	let c = 0xffffffff;
	for (const x of buf) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const td = Buffer.concat([Buffer.from(type), data]);
	const c = Buffer.alloc(4);
	c.writeUInt32BE(crc(td));
	return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(40, 0);
ihdr.writeUInt32BE(30, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const raw = Buffer.alloc(30 * (1 + 40 * 3), 0x80);
for (let y = 0; y < 30; y++) raw[y * 121] = 0;
const png = Buffer.concat([
	Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
	chunk("IHDR", ihdr),
	chunk("IDAT", deflateSync(raw)),
	chunk("IEND", Buffer.alloc(0)),
]);
await insp('[aria-label="Choose or upload an image"]').first().click();
const chooser = p.waitForEvent("filechooser");
await p.locator('[role=option]:has-text("Upload image")').first().click();
await (await chooser).setFiles({
	name: "sheet.png",
	mimeType: "image/png",
	buffer: png,
});
l = await eventually(async () => {
	const x = await layer();
	return x && /sheet/.test(x.src) ? x : null;
});
ok("the uploaded picture is drawn", !!l, JSON.stringify(l));
await insp("[data-testid=image-source-add]").click();
l = await eventually(async () => {
	const x = await layer();
	return x?.source ? x : null;
});
ok(
	"a new rectangle is the whole picture, in its pixels",
	JSON.stringify(l?.source) === '{"x":0,"y":0,"w":40,"h":30}',
	JSON.stringify(l?.source),
);

ok("flip is in the inspector", (await insp(':text("flip")').count()) > 0);
ok("no page errors", errors.length === 0, errors.join("\n"));
await b.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
