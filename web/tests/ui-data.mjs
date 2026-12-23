// The Data stage: the grid of a set's cards (typed editing, keys, selection,
// set on many, copy and paste as tab-separated text, sort and filter that
// leave the file alone, add, duplicate, delete, move, undo), the record
// view with its live render and review, the list editor (in the grid's
// drawer and, narrow, in Design's Card data tab), the place in the address
// bar, Ctrl+K, and the keys of the other stages. Every edit is checked in
// the saved file: unknown keys, extra CSV columns, the byte order mark and
// CRLF line ends must survive. Then 2,000 cards with 40 params must scroll
// without drawing every row. Screenshots at 1280x720 go to SHOTS (default
// ../design-mockups/shell).
//
//   node tests/ui-data.mjs [http://localhost:4173/]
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
const watch = (page) => page.on("pageerror", (e) => errors.push(e.message));
watch(p);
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
const waitHash = (re, timeout = 5000) =>
	p
		.waitForFunction(
			(src) => new RegExp(src).test(decodeURIComponent(location.hash)),
			re.source,
			{ timeout },
		)
		.then(
			() => true,
			() => false,
		);
const stage = () =>
	p
		.locator("[data-testid=stage-tabs] [aria-selected=true]")
		.getAttribute("data-stage");
const blur = () => p.evaluate(() => document.activeElement?.blur());
const shot = (name) => p.screenshot({ path: `${shots}/${name}.png` });
const grid = p.locator("[data-testid=data-grid]");
/** The text of a cell: the n-th card in view (0-based) and a column key. */
const cellText = (r, key) =>
	p.evaluate(
		([r, key]) => {
			const g = document.querySelector("[data-testid=data-grid]");
			const heads = [...g.querySelectorAll("[role=columnheader]")];
			const c = heads.findIndex(
				(h) =>
					h.querySelector("[data-testid]")?.dataset.testid === `sort-${key}` ||
					(key === "#" && h.textContent.trim() === "#"),
			);
			const el = g.querySelector(`[data-r="${r}"][data-c="${c}"]`);
			return el ? el.textContent.trim() : null;
		},
		[r, key],
	);
const cellClass = (r, key) =>
	p.evaluate(
		([r, key]) => {
			const g = document.querySelector("[data-testid=data-grid]");
			const heads = [...g.querySelectorAll("[role=columnheader]")];
			const c = heads.findIndex(
				(h) =>
					h.querySelector("[data-testid]")?.dataset.testid === `sort-${key}`,
			);
			return g.querySelector(`[data-r="${r}"][data-c="${c}"]`)?.className ?? "";
		},
		[r, key],
	);
const clickCell = async (r, key, opts = {}) => {
	const c = await p.evaluate((key) => {
		const heads = [
			...document.querySelectorAll(
				"[data-testid=data-grid] [role=columnheader]",
			),
		];
		return heads.findIndex(
			(h) => h.querySelector("[data-testid]")?.dataset.testid === `sort-${key}`,
		);
	}, key);
	await grid.locator(`[data-r="${r}"][data-c="${c}"]`).click(opts);
};
const status = () => p.locator("[data-testid=data-status]").innerText();
const rowCount = () =>
	p.evaluate(
		() =>
			document
				.querySelector("[data-testid=data-grid]")
				.getAttribute("aria-rowcount") - 1,
	);
const editor = p.locator("[data-testid=cell-editor]");
/** Types into the open cell editor and leaves with a key. */
const typeCell = async (text, key = "Enter") => {
	await editor.waitFor();
	await p.keyboard.press("Control+a");
	await p.keyboard.type(text);
	await p.keyboard.press(key);
	await p.waitForTimeout(150);
};

/** A file as saved in this browser (bytes decoded with any byte order mark kept). */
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
		return d ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(d) : null;
	}, path);
/** Waits until the saved file passes `test`; returns its text. */
async function waitStored(path, test, timeout = 8000) {
	const t0 = Date.now();
	let t = null;
	while (Date.now() - t0 < timeout) {
		t = await stored(path);
		if (t !== null && test(t)) return t;
		await p.waitForTimeout(250);
	}
	return t;
}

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
	await p.waitForTimeout(500);
}

// ------------------------------------------------------------ a project with every param type

const design = {
	format: 1,
	name: "Gridded",
	canvas: { width: 300, height: 420, background: "#FFFFFF" },
	params: {
		name: { type: "text", default: "Card" },
		cost: { type: "integer", default: 0, min: 0, max: 99 },
		rare: { type: "bool", default: false },
		kind: { type: "enum", options: ["a", "b", "c"], default: "a" },
		tint: { type: "color", default: "#336699" },
		rules: { type: "text", default: "" },
		tags: {
			type: "list",
			item: {
				tag: {
					type: "enum",
					options: [
						"fire",
						"water",
						"earth",
						"air",
						"light",
						"dark",
						"void",
						"metal",
						"wood",
						"ice",
					],
				},
				n: { type: "number", default: 1 },
			},
			default: [],
		},
	},
	layers: [
		{
			id: "bg",
			type: "rect",
			box: { x: 0, y: 0, w: "100%", h: "100%" },
			fill: "tint",
		},
		{
			id: "title",
			type: "text",
			at: { x: 20, y: 40 },
			text: "{name} {cost}",
			size: 24,
			color: "#FFFFFF",
		},
	],
};
const cardsJson = {
	format: 1,
	design: "designs/g.design.json",
	note: "a note the editor must keep",
	cards: [
		{ id: "c1", name: "Alpha", cost: 3, legacy: "not a param" },
		{ id: "c2", name: "Beta", kind: "b", _width: 320 },
		{ id: "c3", name: "Gamma", rare: true, tags: [{ tag: "fire", n: 2 }] },
		{ id: "c4", name: "Delta", cost: 9 },
	],
};
const csv =
	'\uFEFFid,name,cost,comment\r\nr1,One,1,"kept, with a comma"\r\nr2,Two,,"line 1\nline 2"\r\nr3,Three,5,x\r\n';
const files = {
	"yoshida.json": {
		format: 1,
		sets: [
			{
				name: "g",
				design: "designs/g.design.json",
				cards: "cards/g.cards.json",
			},
			{
				name: "csv",
				design: "designs/g.design.json",
				cards: "cards/c.cards.csv",
			},
		],
	},
	"designs/g.design.json": design,
	"cards/g.cards.json": cardsJson,
	"cards/c.cards.csv": csv,
};
const G = "cards/g.cards.json";
const C = "cards/c.cards.csv";

await p.goto(base);
await rendered();
await openZip("gridded", files);
await blur();
await p.keyboard.press("3");
ok("key 3 shows Data", (await stage()) === "data");
await grid.waitFor();
ok(
	"the grid shows the set's cards",
	(await rowCount()) === 4,
	String(await rowCount()),
);
ok(
	"columns: id, review, every param, and a key no param reads",
	(
		await p
			.locator("[data-testid=data-grid] [role=columnheader]")
			.allInnerTexts()
	)
		.map((t) => t.split(/\s/)[0])
		.join(",") === "#,id,QA,name,cost,rare,kind,tint,rules,tags,legacy,_width",
	(
		await p
			.locator("[data-testid=data-grid] [role=columnheader]")
			.allInnerTexts()
	).join("|"),
);
ok(
	"defaults are told apart from values set on the card",
	(await cellClass(1, "cost")).includes("def") &&
		!(await cellClass(0, "cost")).includes("def") &&
		(await cellText(1, "cost")) === "0",
);
ok(
	"the address has the stage, set and card",
	await waitHash(/^#\/data\/g\/c1$/),
	await hash(),
);
ok(
	"the sets are listed",
	(await p.locator("[data-testid=data-sets] button").count()) === 2,
);

// ------------------------------------------------------------ typed editing

await clickCell(0, "name");
await p.keyboard.type("Zed");
await editor.waitFor();
await p.keyboard.press("Enter");
await p.waitForTimeout(200);
ok(
	"typing edits a text cell",
	(await cellText(0, "name")) === "Zed",
	await cellText(0, "name"),
);
ok("Enter moves down", await waitHash(/\/g\/c2$/), await hash());

await clickCell(1, "cost");
await p.keyboard.press("Enter");
await typeCell("abc");
ok(
	"a number cell refuses text",
	/not a number/.test(await status()) && (await cellText(1, "cost")) === "0",
	await status(),
);
await clickCell(1, "cost");
await p.keyboard.press("F2");
await typeCell("7", "Tab");
ok("a number is stored", (await cellText(1, "cost")) === "7");

await clickCell(1, "rare");
await p.keyboard.press(" ");
await p.waitForTimeout(150);
ok("Space toggles a yes/no", (await cellText(1, "rare")) === "✓");

await clickCell(0, "kind");
await p.keyboard.press("Enter");
await editor.waitFor();
ok(
	"an enum offers its options",
	(await editor.locator("[role=option]").count()) === 3,
);
await p.keyboard.type("c");
await p.keyboard.press("Enter");
await p.waitForTimeout(150);
ok("an option is picked by typing", (await cellText(0, "kind")) === "c");

await clickCell(0, "tint");
await p.keyboard.press("Enter");
await typeCell("ff0000");
ok("a colour gets its #", (await cellText(0, "tint")) === "#ff0000");

await clickCell(2, "rules");
await p.keyboard.press("Enter");
await editor.waitFor();
await p.keyboard.type("first");
await p.keyboard.press("Alt+Enter");
await p.keyboard.type("second");
await p.keyboard.press("Enter");
await p.waitForTimeout(150);
ok(
	"multi-line text with Alt+Enter",
	(await cellText(2, "rules")) === "first ↵ second",
	await cellText(2, "rules"),
);

await clickCell(0, "cost");
await p.keyboard.press("Delete");
await p.waitForTimeout(150);
ok(
	"Delete goes back to the default",
	(await cellClass(0, "cost")).includes("def") &&
		(await cellText(0, "cost")) === "0",
);

let g = await waitStored(
	G,
	(t) => t.includes('"Zed"') && t.includes("first\\nsecond"),
);
let doc = JSON.parse(g);
ok(
	"the edits are in the saved file",
	doc.cards[0].name === "Zed" &&
		doc.cards[1].cost === 7 &&
		doc.cards[1].rare === true &&
		doc.cards[0].kind === "c" &&
		doc.cards[0].tint === "#ff0000" &&
		doc.cards[2].rules === "first\nsecond" &&
		!("cost" in doc.cards[0]),
	g,
);
ok(
	"keys no param reads are kept",
	doc.cards[0].legacy === "not a param" &&
		doc.cards[1]._width === 320 &&
		doc.note === "a note the editor must keep",
);

// ------------------------------------------------------------ keys of the stages

await clickCell(3, "name");
await p.keyboard.press("1");
await p.waitForTimeout(100);
ok(
	"a digit typed in the grid edits the cell, not the stage",
	(await stage()) === "data" && (await editor.count()) === 1,
);
await p.keyboard.press("Escape");
ok(
	"Esc cancels the edit",
	(await editor.count()) === 0 && (await cellText(3, "name")) === "Delta",
);
await p.keyboard.press("Alt+2");
ok("Alt+2 goes to Design from the grid", (await stage()) === "design");
await p.keyboard.press("Alt+3");
ok("Alt+3 back", (await stage()) === "data");
await blur();
await p.waitForTimeout(400);
const before = await hash();
await p.keyboard.press("j");
await p.keyboard.press("a");
await p.waitForTimeout(200);
ok(
	"Design's review keys do nothing in the grid view",
	(await hash()) === before,
);

// ------------------------------------------------------------ selection, set on many, fill

await clickCell(0, "cost");
await p.keyboard.press("Shift+ArrowDown");
await p.keyboard.press("Shift+ArrowDown");
ok(
	"Shift+arrows select cards",
	/3 selected/.test(await status()),
	await status(),
);
await p.click("[data-testid=set-many]");
await typeCell("5");
ok(
	"Set value sets one value on every selected card",
	(await cellText(0, "cost")) === "5" &&
		(await cellText(1, "cost")) === "5" &&
		(await cellText(2, "cost")) === "5" &&
		(await cellText(3, "cost")) === "9",
);
await clickCell(0, "kind");
await p.keyboard.press("Shift+ArrowDown");
await p.keyboard.press("Control+d");
await p.waitForTimeout(150);
ok("Ctrl+D fills down", (await cellText(1, "kind")) === "c");

// ------------------------------------------------------------ copy and paste

await clickCell(0, "name");
await p.keyboard.press("Shift+ArrowDown");
await p.keyboard.press("Shift+ArrowRight");
const copied = await p.evaluate(() => {
	const dt = new DataTransfer();
	document
		.querySelector("[data-testid=data-grid]")
		.dispatchEvent(
			new ClipboardEvent("copy", { clipboardData: dt, bubbles: true }),
		);
	return dt.getData("text/plain");
});
ok(
	"Ctrl+C copies the range as tab-separated text",
	copied === "Zed\t5\nBeta\t5",
	JSON.stringify(copied),
);
await clickCell(2, "name");
await p.evaluate(() => {
	const dt = new DataTransfer();
	dt.setData(
		"text/plain",
		'Pasted\t42\n"two\nlines"\tlots\nbeyond\t1\nmore\t2\n',
	);
	document
		.querySelector("[data-testid=data-grid]")
		.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }),
		);
});
await p.waitForTimeout(200);
ok(
	"pasting a range from a spreadsheet",
	(await cellText(2, "name")) === "Pasted" &&
		(await cellText(2, "cost")) === "42" &&
		(await cellText(3, "name")) === "two ↵ lines",
);
ok(
	"cells that do not fit and rows past the end are reported",
	/did not fit/.test(await status()) &&
		/past the last card/.test(await status()),
	await status(),
);
ok("a bad cell keeps its value", (await cellText(3, "cost")) === "9");

// ------------------------------------------------------------ sort and filter leave the file alone

const fileBefore = await waitStored(G, (t) => t.includes('"Pasted"'));
await p.click("[data-testid=sort-name]");
ok(
	"a click on a header sorts",
	(await cellText(0, "name")) === "Beta" &&
		(await p.locator("[data-testid=sort-chip]").count()) === 1,
);
await p.click("[data-testid=sort-name]");
ok("again: the other way", (await cellText(0, "name")) === "Zed");
await p.waitForTimeout(600);
ok("sorting never changes the file", (await stored(G)) === fileBefore);
await p.fill("[data-testid=data-filter]", "name:pas");
ok(
	"a filter by column",
	(await rowCount()) === 1 && /1 shown/.test(await status()),
);
await p.fill("[data-testid=data-filter]", "");
await p.click("[data-testid=sort-chip] button");
ok("back to the file's order", (await cellText(0, "name")) === "Zed");

// ------------------------------------------------------------ add, duplicate, delete, move, undo

await clickCell(0, "name");
await p.click("[data-testid=add-card]");
await p.waitForTimeout(200);
ok(
	"+ Card adds a card after the current one",
	(await rowCount()) === 5 && (await cellText(1, "id")) === "005",
	await cellText(1, "id"),
);
await p.click("[data-testid=duplicate-cards]");
await p.waitForTimeout(200);
ok(
	"Duplicate",
	(await rowCount()) === 6 && (await cellText(2, "id")) === "005_copy",
);
await p.click("[data-testid=delete-cards]");
await p.locator('[role=dialog] button:has-text("Delete")').click();
await p.waitForTimeout(200);
ok("Delete asks, then removes", (await rowCount()) === 5);
await clickCell(4, "name");
await p.keyboard.press("Alt+ArrowUp");
await p.waitForTimeout(200);
ok(
	"Alt+Up moves the card up in the file",
	(await cellText(3, "id")) === "c4",
	await cellText(3, "id"),
);
await p.keyboard.press("Control+z");
await p.waitForTimeout(300);
ok("Ctrl+Z undoes it", (await cellText(4, "id")) === "c4");
await p.keyboard.press("Control+y");
await p.waitForTimeout(300);
ok("Ctrl+Y redoes it", (await cellText(3, "id")) === "c4");
await clickCell(0, "id");
await p.keyboard.press("Enter");
await typeCell("c2");
ok(
	"a card id that is taken is refused",
	/already a card/.test(await status()),
	await status(),
);
await clickCell(0, "id");
await p.keyboard.press("Enter");
await typeCell("first");
ok("renaming a card", (await cellText(0, "id")) === "first");

g = await waitStored(G, (t) => t.includes('"first"'));
doc = JSON.parse(g);
ok(
	"the saved file after the card edits",
	doc.cards.map((c) => c.id).join() === "first,005,c2,c4,c3",
	doc.cards.map((c) => c.id).join(),
);
ok(
	"and nothing else was lost",
	doc.cards[0].legacy === "not a param" &&
		doc.note === "a note the editor must keep" &&
		doc.cards[2]._width === 320,
);

// ------------------------------------------------------------ the list editor under the grid

await clickCell(4, "tags");
await p.keyboard.press("Enter");
const drawer = p.locator("[data-testid=list-drawer]");
await drawer.waitFor();
ok(
	"Enter on a list opens its editor under the grid",
	(await drawer.locator("[data-testid=list-editor] [data-row]").count()) === 1,
);
ok(
	"wide enough, it is a table",
	!(
		await drawer.locator("[data-testid=list-editor]").getAttribute("class")
	).includes("narrow"),
);
await drawer.locator("button:has-text('Row')").click();
await p.waitForTimeout(200);
const n2 = drawer.locator('[data-row="1"] [data-field="n"] input');
await n2.fill("4");
await n2.press("Enter");
await p.waitForTimeout(250);
ok(
	"Enter in the last row adds one",
	(await drawer.locator("[data-testid=list-editor] [data-row]").count()) === 3,
);
await shot("data-list");
await p.keyboard.press("Escape");
ok(
	"Esc goes back to the grid",
	(await drawer.count()) === 0 &&
		(await p.evaluate(() => document.activeElement?.dataset.testid)) ===
			"data-grid",
);
g = await waitStored(G, (t) => JSON.parse(t).cards[4].tags?.length === 3);
doc = JSON.parse(g);
ok(
	"list rows keep only what they set",
	JSON.stringify(doc.cards[4].tags) ===
		JSON.stringify([
			{ tag: "fire", n: 2 },
			{ tag: "fire", n: 4 },
			{ tag: "fire" },
		]),
	JSON.stringify(doc.cards[4].tags),
);

// ------------------------------------------------------------ record view

await clickCell(2, "name");
await p.waitForTimeout(400);
await p.click("[data-testid=view-record]");
const record = p.locator("[data-testid=record-view]");
await record.waitFor();
ok(
	"the record view shows the current card",
	(await record.locator("input[aria-label='Card id']").inputValue()) === "c2",
);
ok(
	"with its place in the grid's order",
	(await p.locator("[data-testid=record-position]").innerText()) === "3 / 5",
);
ok(
	"and its render",
	await p.locator("[data-testid=data-preview] canvas").isVisible(),
);
const nameField = record.locator("textarea").first();
await nameField.fill("Beta prime");
await nameField.press("Tab");
await p.waitForTimeout(300);
await blur();
await p.keyboard.press("j");
ok(
	"J goes to the next card",
	(await record.locator("input[aria-label='Card id']").inputValue()) === "c4" &&
		(await waitHash(/\/g\/c4$/)),
);
await p.keyboard.press("k");
await p.waitForTimeout(300);
await blur();
await p.keyboard.press("a");
await p.waitForTimeout(300);
ok(
	"A approves the card",
	/Approved/.test(
		await p.locator("[data-testid=stage-data] .qa-control").innerText(),
	),
);
await shot("data-record");
await p.click("[data-testid=view-grid]");
await grid.waitFor();
ok(
	"the grid shows the record's change",
	(await cellText(2, "name")) === "Beta prime",
);
ok(
	"and the review",
	(await p
		.locator('[data-testid=data-grid] [data-r="2"] [role=img]')
		.getAttribute("aria-label")) === "Approved",
);

// ------------------------------------------------------------ the place and Ctrl+K

await p.reload();
await rendered();
await grid.waitFor();
ok(
	"a reload comes back to Data and the card",
	(await stage()) === "data" && (await hash()) === "#/data/g/c2",
);
await p.keyboard.press("Control+k");
await p.keyboard.type("#c4");
await p.keyboard.press("Enter");
ok(
	"Ctrl+K in Data stays in Data",
	(await stage()) === "data" && (await waitHash(/\/g\/c4$/)),
);
await p.waitForTimeout(300);
ok(
	"with the cursor on that card",
	(await p.evaluate(() =>
		document
			.querySelector("[data-testid=data-grid] .row.cur [role=gridcell].k-id")
			?.textContent.trim(),
	)) === "c4",
);
await p.keyboard.press("Alt+2");
await p.keyboard.press("Control+k");
await p.keyboard.type("#first");
await p.keyboard.press("Control+Enter");
ok(
	"Ctrl+Enter opens a card in Data",
	(await stage()) === "data" && (await waitHash(/^#\/data\/g\/first$/)),
);

// ------------------------------------------------------------ CSV keeps its bytes

await p.click("[data-testid=data-sets] button:has-text('csv')");
await p.waitForTimeout(400);
ok(
	"another set",
	(await rowCount()) === 3 && (await waitHash(/^#\/data\/csv\//)),
);
ok(
	"its extra column is shown and kept",
	(await cellText(1, "comment")) === "line 1 ↵ line 2",
);
await clickCell(1, "cost");
await p.keyboard.type("8");
await p.keyboard.press("Enter");
await clickCell(0, "tags");
await p.keyboard.press("Enter");
await drawer.waitFor();
await drawer.locator("button:has-text('Row')").click();
await p.keyboard.press("Escape");
const c = await waitStored(C, (t) => t.includes(",8,") && t.includes("tags"));
ok(
	"CSV: byte order mark kept",
	c.startsWith("\uFEFF"),
	JSON.stringify(c.slice(0, 20)),
);
ok(
	"CSV: CRLF kept, the line break inside a cell stays",
	c.includes('\r\nr2,Two,8,"line 1\nline 2",\r\n'),
	JSON.stringify(c),
);
ok(
	"CSV: quoted cells and the extra column kept",
	c.includes('"kept, with a comma"') &&
		c.startsWith("\uFEFFid,name,cost,comment,tags\r\n"),
);
ok(
	"CSV: a list is a JSON cell",
	c.includes('"[{""tag"":""fire""}]"'),
	JSON.stringify(c),
);

// ------------------------------------------------------------ the list editor, narrow, in Design

await p.click("[data-testid=data-sets] button:has-text('g')");
await clickCell(4, "name");
await p.waitForTimeout(400);
await p.keyboard.press("Alt+2");
await p.click("[data-testid=nav-panel] .tabs button:has-text('Card data')");
const narrowList = p.locator(
	"[data-testid=nav-panel] [data-testid=list-editor]",
);
await narrowList.waitFor();
ok(
	"in Design's Card data tab the list is narrow",
	(await narrowList.getAttribute("class")).includes("narrow"),
);
ok(
	"with each field labelled",
	(await narrowList.locator(".lbl:visible").count()) >= 2,
);
const nField = narrowList.locator('[data-row="0"] [data-field="n"] input');
const nBox = await nField.boundingBox();
ok(
	"and wide enough to type in",
	nBox && nBox.width >= 60,
	JSON.stringify(nBox),
);
await nField.fill("6");
await nField.press("Tab");
g = await waitStored(
	G,
	(t) => JSON.parse(t).cards.find((x) => x.id === "c3")?.tags?.[0]?.n === 6,
);
ok(
	"Design's card form writes through the same list editor",
	JSON.parse(g).cards.find((x) => x.id === "c3").tags.length === 3,
);

// ------------------------------------------------------------ files the core reads, never garbled

{
	const small = {
		format: 1,
		name: "Small",
		canvas: { width: 200, height: 280, background: "#FFFFFF" },
		params: {
			name: { type: "text", default: "Card" },
			cost: { type: "integer", default: 0 },
		},
		layers: [
			{
				id: "t",
				type: "text",
				at: { x: 10, y: 30 },
				text: "{name}",
				size: 16,
				color: "#000000",
			},
		],
	};
	const sets = [
		["j", "cards/j.cards.json"],
		["q", "cards/q.cards.csv"],
		["w", "cards/w.cards.csv"],
		["r", "cards/r.cards.json"],
	];
	const quoted = 'id,name,cost\na,5" tall,1\nb,B,2\nc,C,3\n';
	await openZip("safe", {
		"yoshida.json": {
			format: 1,
			sets: sets.map(([name, cards]) => ({
				name,
				design: "designs/s.design.json",
				cards,
			})),
		},
		"designs/s.design.json": small,
		"cards/j.cards.json": {
			format: 1,
			cards: [
				"garbage",
				{ id: "b", name: "B", cost: 2 },
				{ id: "c", name: "C", cost: 3 },
			],
		},
		"cards/q.cards.csv": quoted,
		"cards/w.cards.csv": Uint8Array.from([
			...Buffer.from("id,name\na,Caf"),
			0xe9,
			...Buffer.from("\nb,B\n"),
		]),
		"cards/r.cards.json": {
			format: 1,
			cards: ["c1", "c2", "c3", "c4"].map((id, i) => ({ id, name: `N${i}` })),
		},
	});
	await p.keyboard.press("Alt+3");
	await grid.waitFor();
	await clickCell(0, "name");
	await clickCell(2, "cost", { modifiers: ["Shift"] });
	await p.keyboard.press("Control+d");
	await p.waitForTimeout(400);
	const j = JSON.parse(
		await waitStored("cards/j.cards.json", (t) => !!t),
	).cards;
	ok(
		"fill down from an unreadable card clears nothing",
		j[1].name === "B" &&
			j[2].cost === 3 &&
			/cannot be read/.test(await status()),
		JSON.stringify(j),
	);

	await p.click("[data-testid=data-sets] button:has-text('q')");
	await p.waitForTimeout(400);
	const main = p.locator("[data-testid=stage-data] .main");
	ok(
		"a CSV the core rejects cannot be read, and shows where",
		/cannot be read: line 2: quote inside an unquoted field/.test(
			await main.innerText(),
		) && (await grid.count()) === 0,
	);
	ok("and is left as it is", (await stored("cards/q.cards.csv")) === quoted);

	await p.click("[data-testid=data-sets] button:has-text('w')");
	await p.waitForTimeout(400);
	ok(
		"a card file that is not UTF-8 is not edited here",
		/not UTF-8/.test(await main.innerText()) && (await grid.count()) === 0,
	);

	// The review filter hides a card while its next cell is being typed:
	// the value still goes to the card the editor opened on.
	await p.click("[data-testid=data-sets] button:has-text('r')");
	await grid.waitFor();
	await p.click("[data-testid=view-record]");
	await p.waitForTimeout(300);
	for (let i = 0; i < 4; i++) {
		await blur();
		await p.keyboard.press("a");
		await p.waitForTimeout(250);
		await p.keyboard.press("j");
		await p.waitForTimeout(400);
	}
	await p.click("[data-testid=view-grid]");
	await p.waitForTimeout(300);
	await p
		.locator("[data-testid=stage-data] .tools button.select")
		.first()
		.click();
	await p.locator('[role=option]:has-text("Approved")').click();
	await p.waitForTimeout(500);
	await clickCell(0, "name");
	await p.keyboard.type("EDIT0");
	await p.keyboard.press("Enter");
	await p.keyboard.type("SECOND");
	await p.waitForTimeout(2500);
	await p.keyboard.press("Enter");
	const r = JSON.parse(
		await waitStored("cards/r.cards.json", (t) => t.includes("SECOND")),
	).cards.map((x) => x.name);
	ok(
		"an edit lands on its card when the order changes while typing",
		JSON.stringify(r) === '["EDIT0","SECOND","N2","N3"]',
		JSON.stringify(r),
	);
	await p
		.locator("[data-testid=stage-data] .tools button.select")
		.first()
		.click();
	await p.locator('[role=option]:has-text("All cards")').click();

	// Undo in one set takes back the last change, made in another: it is shown.
	await p.click("[data-testid=data-sets] button:has-text('j')");
	await grid.waitFor();
	await grid.focus();
	await p.keyboard.press("Control+z");
	await p.waitForTimeout(500);
	ok(
		"undo of a change in another set goes there",
		(
			await p.locator("[data-testid=data-sets] [aria-current=true]").innerText()
		).startsWith("r") &&
			/Undid a change to the cards of r/.test(await status()),
		await status(),
	);
}

// ------------------------------------------------------------ the cocktails, for the screenshots

await p.click(".project-btn");
await p.locator('.menu [role=menuitem]:has-text("Cocktail")').click();
await rendered();
await p.keyboard.press("Alt+3");
await grid.waitFor();
await p.waitForTimeout(600);
await shot("data-grid");
await clickCell(3, "ingredients");
await p.keyboard.press("Enter");
await drawer.waitFor();
await p.waitForTimeout(300);
await shot("data-cocktail-list");
await p.keyboard.press("Escape");
await p.click("[data-testid=view-record]");
await p.waitForTimeout(800);
await shot("data-cocktail-record");
await p.evaluate(() =>
	document.documentElement.setAttribute("data-theme", "dark"),
);
await p.click("[data-testid=view-grid]");
await p.waitForTimeout(500);
await shot("data-dark");
await p.evaluate(() => document.documentElement.removeAttribute("data-theme"));

// ------------------------------------------------------------ 2,000 cards with 40 params

const many = {
	format: 1,
	name: "Many",
	canvas: { width: 200, height: 280 },
	params: {},
	layers: [
		{
			id: "t",
			type: "text",
			at: { x: 10, y: 20 },
			text: "{p0}",
			size: 12,
			color: "#000000",
		},
	],
};
for (let k = 0; k < 40; k++)
	many.params[`p${k}`] =
		k % 4 === 1
			? { type: "number", default: 0 }
			: k % 4 === 2
				? { type: "enum", options: ["x", "y", "z"], default: "x" }
				: k % 4 === 3
					? { type: "bool", default: false }
					: { type: "text", default: "" };
const big = [];
for (let i = 0; i < 2000; i++) {
	const c = { id: `m${i}` };
	for (let k = 0; k < 40; k++)
		if ((i + k) % 3)
			c[`p${k}`] =
				k % 4 === 1
					? i * k
					: k % 4 === 2
						? "xyz"[(i + k) % 3]
						: k % 4 === 3
							? (i + k) % 2 === 0
							: `card ${i} text ${k}`;
	big.push(c);
}
await openZip("many", {
	"designs/m.design.json": many,
	"cards/m.cards.json": {
		format: 1,
		design: "designs/m.design.json",
		cards: big,
	},
});
let t0 = Date.now();
await p.keyboard.press("Alt+3");
await grid.waitFor();
await p.waitForFunction(
	() => document.querySelectorAll("[data-testid=data-grid] .row").length > 0,
);
const openMs = Date.now() - t0;
ok("2,000 cards: the grid opens quickly", openMs < 3000, `${openMs} ms`);
const drawn = await p.evaluate(
	() => document.querySelectorAll("[data-testid=data-grid] .row").length,
);
ok("only the rows in view are drawn", drawn > 10 && drawn < 80, String(drawn));
const frames = await p.evaluate(async () => {
	const g = document.querySelector("[data-testid=data-grid]");
	const times = [];
	let last = performance.now();
	for (let i = 0; i < 60; i++) {
		g.scrollTop += 400;
		await new Promise((r) => requestAnimationFrame(r));
		const now = performance.now();
		times.push(now - last);
		last = now;
	}
	times.sort((a, b) => a - b);
	return {
		median: times[30],
		p90: times[54],
		rows: document.querySelectorAll("[data-testid=data-grid] .row").length,
	};
});
ok(
	"scrolling stays smooth",
	frames.median < 50 && frames.rows < 80,
	JSON.stringify(frames),
);
await p.fill("[data-testid=data-filter]", "text 7");
t0 = Date.now();
await p.waitForFunction(() =>
	/shown/.test(
		document.querySelector("[data-testid=data-status]")?.textContent ?? "",
	),
);
ok("filtering 2,000 cards", Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
await p.fill("[data-testid=data-filter]", "");
t0 = Date.now();
await p.click("[data-testid=sort-p1]");
await p.waitForTimeout(50);
ok("sorting 2,000 cards", Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
await p.click("[data-testid=sort-chip] button");
await grid.evaluate((g) => (g.scrollTop = 0));
await clickCell(0, "p0");
t0 = Date.now();
await p.keyboard.type("x");
await p.keyboard.press("Enter");
await p.waitForFunction(() =>
	document
		.querySelector(
			"[data-testid=data-grid] [data-r='0'].row, [data-testid=data-grid] .row",
		)
		?.textContent.includes("x"),
);
ok(
	"an edit in a 2,000-card file",
	Date.now() - t0 < 2000,
	`${Date.now() - t0} ms`,
);

ok("no page errors", errors.length === 0, errors.join(" | "));
await b.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
