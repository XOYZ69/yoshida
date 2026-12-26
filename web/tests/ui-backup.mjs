// Backup and restore in the browser: the Project stage's Backup section
// (from Ctrl+K too), snapshots taken by hand and before bulk changes (a
// replace in many files, an import that deletes cards, a restore), restore
// with the current state kept first and Undo taking it back, a backup file
// with the reviews and the pictures of approved cards that "Open project
// file" brings back, and a backup of all projects that adds them back as
// new projects. Screenshots at 1280x720 go to SHOTS (default
// ../design-mockups/shell).
//
//   node tests/ui-backup.mjs [http://localhost:4173/]
import { mkdirSync, readFileSync } from "node:fs";
import { unzipSync, zipSync } from "fflate";
import { chromium } from "playwright";
import "./downloads.mjs";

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
const shot = (name) => p.screenshot({ path: `${shots}/${name}.png` });
const eventually = async (fn, timeout = 8000) => {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		if (await fn()) return true;
		await p.waitForTimeout(150);
	}
	return false;
};
const blur = () => p.evaluate(() => document.activeElement?.blur());

/** Reads every record of an IndexedDB store. */
const idbAll = (db, store) =>
	p.evaluate(
		async ([name, store]) => {
			const db = await new Promise((res, rej) => {
				const r = indexedDB.open(name);
				r.onsuccess = () => res(r.result);
				r.onerror = () => rej(r.error);
			});
			if (!db.objectStoreNames.contains(store)) {
				db.close();
				return [];
			}
			const all = await new Promise((r) => {
				const q = db.transaction(store).objectStore(store).getAll();
				q.onsuccess = () => r(q.result);
			});
			db.close();
			return all.map((x) =>
				x instanceof Map
					? [...x.keys()]
					: { ...x, blob: undefined, files: x.files?.length },
			);
		},
		[db, store],
	);
const savedProjects = () => idbAll("yoshida", "meta");
const pictures = () => idbAll("yoshida-approved", "pictures");
const snapshotReasons = async () =>
	(await idbAll("yoshida-snapshots", "snapshots")).map((s) => s.reason);
/** A file of the open project as saved in this browser. */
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

const enc = (o) =>
	o instanceof Uint8Array
		? o
		: new TextEncoder().encode(
				typeof o === "string" ? o : JSON.stringify(o, null, 2),
			);
async function openFile(name, bytes) {
	await p.click(".project-btn");
	const chooser = p.waitForEvent("filechooser");
	await p
		.locator('.menu [role=menuitem]:has-text("Open project file")')
		.click();
	await (await chooser).setFiles({
		name,
		mimeType: "application/zip",
		buffer: Buffer.from(bytes),
	});
}
async function downloadOf(click) {
	const dl = p.waitForEvent("download");
	await click();
	const d = await dl;
	return { name: d.suggestedFilename(), bytes: readFileSync(await d.path()) };
}
const rows = () => p.locator("[data-testid=snapshot-row]");
const confirm = () => p.locator('[aria-modal="true"] button.primary').click();
const command = async (text) => {
	await blur();
	await p.keyboard.press("Control+k");
	await p.keyboard.type(text);
	await p.keyboard.press("Enter");
};

// ------------------------------------------------------------ a project with an approval

await p.goto(base);
await rendered();

const hero = {
	format: 1,
	name: "Hero",
	canvas: { width: 300, height: 420, background: "#FFFFFF" },
	params: { name: { type: "text", default: "" } },
	layers: [
		{
			id: "title",
			type: "text",
			text: "{name}",
			at: { x: 20, y: 200 },
			size: 30,
		},
	],
};
const project = {
	"yoshida.json": {
		format: 1,
		name: "Backup test",
		sets: [
			{
				name: "heroes",
				design: "designs/hero.design.json",
				cards: "cards/heroes.cards.json",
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
			{ id: "h3", name: "Cy" },
		],
	},
};
const zip = {};
for (const [k, v] of Object.entries(project)) zip[`backup/${k}`] = enc(v);
await openFile("backup.yoshida", zipSync(zip));
await rendered();
await p.waitForTimeout(400);

await p.evaluate(() => {
	location.hash = "#/review/heroes/h1";
});
await p.waitForTimeout(800);
await blur();
await p.keyboard.press("a");
ok(
	"an approval keeps a picture",
	await eventually(async () => (await pictures()).length >= 1, 20000),
);
ok(
	"and the review is in qa.json",
	await eventually(async () =>
		/approved/.test((await stored("qa.json")) ?? ""),
	),
);

// ------------------------------------------------------------ the Backup section

await command(">snapshots");
await p.locator("[data-testid=project-backup]").waitFor();
ok(
	"Ctrl+K leads to Project › Backup",
	await p
		.locator("[data-testid=project-section-backup][aria-selected=true]")
		.isVisible(),
);
ok(
	"no snapshot yet",
	await p.locator("[data-testid=snapshot-empty]").isVisible(),
);
await p.click("[data-testid=snapshot-take]");
ok(
	"a snapshot taken by hand is listed",
	await eventually(async () => (await rows().count()) === 1),
);
ok("with why", /taken by hand/.test(await rows().first().innerText()));

// A replace in many files keeps a snapshot, but the same files are kept once.
await blur();
await p.keyboard.press("Control+Shift+F");
await p.fill("[data-testid=search-find]", "Bo");
await p.fill("[data-testid=search-replace]", "Zed");
await p.waitForTimeout(400);
await p.click("[data-testid=search-replace-all]");
await p.waitForTimeout(300);
await p.locator('.win[aria-label="Search in project"] .x').click();
ok(
	"the replace is written",
	await eventually(async () =>
		/"Zed"/.test((await stored("cards/heroes.cards.json")) ?? ""),
	),
);
ok(
	"the same files are not kept twice",
	(await snapshotReasons()).length === 1,
	JSON.stringify(await snapshotReasons()),
);

// ------------------------------------------------------------ restore

await rows().first().locator("[data-testid=snapshot-restore]").click();
ok(
	"restore asks first and says what changes",
	/put back/.test(await p.locator('[aria-modal="true"]').innerText()),
);
await p.waitForTimeout(400);
await shot("backup-restore");
await confirm();
ok(
	"restore puts the files back",
	await eventually(async () =>
		/"Bo"/.test((await stored("cards/heroes.cards.json")) ?? ""),
	),
);
ok(
	"and keeps the state before it as a snapshot",
	(await eventually(async () => (await rows().count()) === 2)) &&
		/before restoring/.test(await rows().first().innerText()),
);
await blur();
await p.keyboard.press("Control+z");
ok(
	"undo takes the restore back",
	await eventually(async () =>
		/"Zed"/.test((await stored("cards/heroes.cards.json")) ?? ""),
	),
);
await p.keyboard.press("Control+y");
ok(
	"and redo does it again",
	await eventually(async () =>
		/"Bo"/.test((await stored("cards/heroes.cards.json")) ?? ""),
	),
);
await shot("backup");
await p.emulateMedia({ colorScheme: "dark" });
await p.waitForTimeout(300);
await shot("backup-dark");
await p.emulateMedia({ colorScheme: "light" });

// ------------------------------------------------------------ a backup file

ok(
	"browser data is included by default",
	await p.locator("[data-testid=backup-browser-data]").isChecked(),
);
const one = await downloadOf(() => p.click("[data-testid=backup-download]"));
ok(
	"the backup is a .yoshida file",
	/^backup-backup-\d{4}-\d\d-\d\d\.yoshida$/.test(one.name),
	one.name,
);
const inside = Object.keys(unzipSync(new Uint8Array(one.bytes))).sort();
ok("with the reviews", inside.includes("backup/qa.json"), inside.join(", "));
ok(
	"and the pictures of approved cards",
	inside.includes("backup/.yoshida/editor/backup.json") &&
		inside.some((n) =>
			/^backup\/\.yoshida\/editor\/approved\/1\.(webp|png)$/.test(n),
		),
	inside.join(", "),
);
const before = (await pictures()).length;
await openFile(one.name, one.bytes);
await rendered();
ok(
	"it opens as a new project",
	await eventually(async () => (await savedProjects()).length >= 1),
);
ok(
	"with its pictures of approved cards back",
	await eventually(async () => (await pictures()).length >= before + 1),
	`${before} -> ${(await pictures()).length}`,
);

// ------------------------------------------------------------ an import that deletes cards

await p.evaluate(() => {
	location.hash = "#/data/heroes/h1";
});
await p.waitForTimeout(600);
await p.click("[data-testid=import-cards]");
const panel = p.locator("[data-testid=import]");
await panel.waitFor();
await panel.locator("[data-testid=import-file]").setInputFiles({
	name: "new.csv",
	mimeType: "text/csv",
	buffer: Buffer.from("id,name\nh1,Ann Two\n", "utf8"),
});
await p.waitForTimeout(400);
await panel.locator('button[aria-label="Cards not in the import"]').click();
await p
	.locator('[role=listbox] [role=option]:has-text("Delete")')
	.first()
	.click();
await p.waitForTimeout(200);
await panel.locator("[data-testid=import-apply]").click();
ok(
	"an import that deletes cards keeps a snapshot first",
	await eventually(async () =>
		(await snapshotReasons()).some((r) =>
			/import into .* deletes 2 cards/.test(r),
		),
	),
	JSON.stringify(await snapshotReasons()),
);

// ------------------------------------------------------------ all projects

const saved = (await savedProjects()).length;
const all = await downloadOf(() => command(">back up all"));
ok(
	"all projects as one zip",
	/^yoshida-projects-backup-.*\.zip$/.test(all.name),
	all.name,
);
const entries = Object.keys(unzipSync(new Uint8Array(all.bytes)));
ok(
	"one project file each, with an index",
	entries.filter((n) => n.endsWith(".yoshida")).length === saved &&
		entries.includes("index.json"),
	`${entries.join(", ")} for ${saved}`,
);
await openFile(all.name, all.bytes);
ok(
	"opening it adds them back as new projects",
	await eventually(
		async () => (await savedProjects()).length === saved * 2,
		15000,
	),
	`${saved} -> ${(await savedProjects()).length}`,
);

// Every file a snapshot names is stored: taking and pruning share one
// transaction, so neither deletes what the other counts on.
ok(
	"every snapshot's files are stored",
	await p.evaluate(async () => {
		const db = await new Promise((res, rej) => {
			const r = indexedDB.open("yoshida-snapshots");
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const tx = db.transaction(["snapshots", "blobs"]);
		const get = (q) => new Promise((r) => (q.onsuccess = () => r(q.result)));
		const snaps = await get(tx.objectStore("snapshots").getAll());
		const keys = new Set(
			(await get(tx.objectStore("blobs").getAllKeys())).map(String),
		);
		db.close();
		return (
			snaps.length > 0 &&
			snaps.every((s) => s.files.every(([, h]) => keys.has(h)))
		);
	}),
);

ok("no page errors", !errors.length, errors.join("; "));
await b.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
