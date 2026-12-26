// Where exports go and what their files are called: the desktop app (with a
// fake Tauri bridge) for a linked and an unlinked project, the browser's file
// dialogs (fakes too: automation cannot answer real ones), and the download
// without either.
//
//   node tests/ui-saveto.mjs [http://localhost:4173/]
import { readFile } from "node:fs/promises";
import { strToU8, unzipSync, zipSync } from "fflate";
import { chromium } from "playwright";

const base =
	process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:4173/";
let failed = 0;
const ok = (n, c, x = "") => {
	if (!c) failed++;
	console.log(`${c ? "PASS" : "FAIL"} ${n} ${x}`);
};
const b = await chromium.launch();

async function open(init) {
	const ctx = await b.newContext({
		viewport: { width: 1500, height: 950 },
		acceptDownloads: true,
	});
	await ctx.addInitScript(init);
	const p = await ctx.newPage();
	p.setDefaultTimeout(20000);
	p.on("pageerror", (e) => {
		failed++;
		console.log(`FAIL pageerror ${e.message}`);
	});
	await load(p);
	return p;
}
async function load(p) {
	await p.goto(base);
	await p.waitForFunction(
		() =>
			/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
		null,
		{ timeout: 30000 },
	);
}
const menu = async (p, label) => {
	await clear(p);
	await p.click(".project-btn");
	await p.click(`[role="menuitem"]:has-text("${label}")`);
};
const notice = async (p) => {
	const text = await p.textContent('[data-testid="save-notice"] .where');
	await p.waitForSelector(".progress", { state: "detached" });
	return text;
};
/** The last file's line goes first, so the next one is not mistaken for it. */
const clear = async (p) => {
	if (await p.$('[data-testid="save-notice"]'))
		await p.click('[data-testid="save-notice"] .x');
};
const quick = async (p, what) => {
	await clear(p);
	await p.click(`.exports button:text-is("${what}")`);
};
const exportButton = '.exports button:has-text("Export…")';
const dialog = '[role=dialog][aria-labelledby="export-title"]';
const chooser = '[data-testid="save-chooser"]';

// ------------------------------------------------------------ desktop app
const desktop = () => {
	const disk = new Map();
	const calls = [];
	const next = { folder: undefined, file: undefined, gone: false };
	window.fake = { disk, calls, next };
	const stat = (d) => ({ size: d.length, modified: 1 });
	window.__TAURI_INTERNALS__ = {
		async invoke(cmd, args, options) {
			const h = Object.fromEntries(
				Object.entries(options?.headers ?? {}).map(([k, v]) => [
					k,
					decodeURIComponent(v),
				]),
			);
			if (cmd === "pick_folder")
				return { root: "/home/me/cards", name: "cards" };
			if (cmd === "read_folder")
				return [...disk]
					.filter(
						([k]) => k.startsWith("/home/me/cards/") && !k.includes("/out/"),
					)
					.map(([k, d]) => ({ path: k.slice(15), ...stat(d) }));
			if (cmd === "read_file") return disk.get(`${args.root}/${args.path}`);
			if (cmd === "write_file") {
				disk.set(`${h["x-root"]}/${h["x-path"]}`, args);
				return stat(args);
			}
			if (cmd === "remove_file") return null;
			if (!/export/.test(cmd)) return null;
			calls.push([cmd, args instanceof Uint8Array ? h : args]);
			if (cmd === "pick_export_folder") {
				const f = next.folder;
				if (f?.startsWith("InProject")) throw f;
				return f ?? null;
			}
			if (cmd === "pick_export_file")
				return next.file === null
					? null
					: `${args.start ?? "/home/me/Desktop"}/${next.file ?? args.name}`;
			if (cmd === "export_folder_ready") return !next.gone;
			if (cmd === "write_export") {
				if (next.fail) throw "PermissionDenied: read-only";
				const path = h["x-file"] ?? `${h["x-dir"]}/${h["x-path"]}`;
				disk.set(path, args);
				return path;
			}
			return null;
		},
	};
};
const p = await open(desktop);
const set = (o) => p.evaluate((x) => Object.assign(window.fake.next, x), o);
const last = (cmd) =>
	p.evaluate(
		(c) => window.fake.calls.filter((x) => x[0] === c).at(-1)?.[1] ?? null,
		cmd,
	);
const count = (cmd) =>
	p.evaluate((c) => window.fake.calls.filter((x) => x[0] === c).length, cmd);
const size = (path) =>
	p.evaluate((x) => window.fake.disk.get(x)?.length ?? 0, path);

// Not linked: a save dialog, and the next one opens where the last went.
await quick(p, "PNG");
let said = await notice(p);
let ask = await last("pick_export_file");
ok(
	"unlinked: a save dialog with the card's name",
	/\.png$/.test(ask.name) && ask.start === null,
	JSON.stringify(ask),
);
ok(
	"unlinked: the full path is told",
	said === `Saved /home/me/Desktop/${ask.name}`,
	said,
);
ok(
	"unlinked: the file is written",
	(await size(`/home/me/Desktop/${ask.name}`)) > 1000,
);
await p.click('[data-testid="save-reveal"]');
ok(
	"the folder can be opened",
	(await last("reveal_export"))?.path === `/home/me/Desktop/${ask.name}`,
);

await set({ file: "../Prints/mine.pdf" });
await quick(p, "PDF");
await notice(p);
await set({ file: undefined });
await quick(p, "ZIP");
said = await notice(p);
ok(
	"the next dialog opens at the last folder",
	/Prints$/.test((await last("pick_export_file")).start),
	said,
);

const writes = await count("write_export");
await set({ file: null });
await quick(p, "PNG");
await p.waitForTimeout(500);
ok(
	"cancelled: nothing is rendered or written",
	(await count("write_export")) === writes &&
		!(await p.$(".progress")) &&
		!(await p.$('[data-testid="save-notice"]')),
);
await p.click(exportButton);
await p.click(`${dialog} button.primary`);
await p.waitForTimeout(500);
ok("cancelled from the export dialog: it stays open", !!(await p.$(dialog)));
ok(
	"the dialog says where the last export went",
	/Asks; last time .*Prints/.test(
		await p.textContent('[data-testid="export-saveto"]'),
	),
	await p.textContent('[data-testid="export-saveto"]'),
);
await p.keyboard.press("Escape");
await set({ file: undefined });

ok(
	"exporting an example does not make it a saved project",
	(await p.textContent(".project-btn")).includes("example"),
);

await menu(p, "Export project file");
said = await notice(p);
ok("a project file asks too", /Prints\/.+\.yoshida$/.test(said), said);

await set({ fail: true });
await quick(p, "PNG");
await p.waitForSelector(".progress:has-text('PermissionDenied')");
ok(
	"a failed write is an error, not a success",
	!(await p.$('[data-testid="save-notice"]')),
);
await p.keyboard.press("Escape");
await set({ fail: false });

// Linked: the choice of a folder, once.
await menu(p, "Link to folder");
await p.waitForFunction(() =>
	/in sync/.test(
		document.querySelector('[data-testid="folder-chip"]')?.textContent ?? "",
	),
);
await quick(p, "PNG");
await p.waitForSelector(chooser);
ok(
	"linked: offers the project's out folder",
	(await p.textContent(chooser)).includes("/home/me/cards/out"),
);
ok("linked: nothing runs behind the choice", !(await p.$(".progress")));
await p.keyboard.press("Escape");
await p.waitForSelector(chooser, { state: "detached" });
await quick(p, "PNG");
await p.click('[data-testid="save-own"]');
said = await notice(p);
ok(
	"linked: written into out",
	/^Saved \/home\/me\/cards\/out\/[^/]+\/[^/]+\.png$/.test(said),
	said,
);
ok(
	"linked: through the project's folder",
	(await last("write_export"))["x-dir"] === "/home/me/cards" &&
		/^out\//.test((await last("write_export"))["x-path"]),
);
await quick(p, "ZIP");
said = await notice(p);
ok(
	"linked: remembered, no question",
	/^Saved \/home\/me\/cards\/out\/.+\.zip$/.test(said),
	said,
);

// Another folder, from the notice; one that mixes with the project is refused.
await p.click('[data-testid="save-change"]');
await set({ folder: "InProject: /home/me/cards/designs" });
await p.click('[data-testid="save-other"]');
await p.waitForSelector(`${chooser} [role=alert]`);
ok(
	"a folder among the project's files is refused",
	/would become files of the project/.test(
		await p.textContent(`${chooser} [role=alert]`),
	),
);
await set({ folder: "/mnt/print" });
await p.click('[data-testid="save-other"]');
await p.waitForSelector(chooser, { state: "detached" });
await quick(p, "PNG");
said = await notice(p);
ok(
	"the other folder is used",
	/^Saved \/mnt\/print\/.+\.png$/.test(said),
	said,
);
await p.click(exportButton);
await p.waitForFunction(
	() =>
		document.querySelector('[data-testid="export-saveto"]')?.textContent ===
		"/mnt/print",
);
ok("the export dialog names it", true);
await p.click('[data-testid="export-saveto-change"]');
await p.waitForSelector(chooser);
await p.keyboard.press("Escape");
await p.waitForSelector(chooser, { state: "detached" });
ok("Escape closes the choice, not the export dialog", !!(await p.$(dialog)));
await p.keyboard.press("Escape");
await p.waitForSelector(dialog, { state: "detached" });
await set({ gone: true });
await quick(p, "PNG");
await p.waitForSelector(`${chooser} [role=alert]`);
ok(
	"a folder that is gone: asks again and says why",
	/\/mnt\/print cannot be written to/.test(await p.textContent(chooser)),
);
await p.keyboard.press("Escape");
await set({ gone: false });

// --------------------------------------------------------------- file names
await p.click(exportButton);
const noteSel = '[data-testid="export-names-note"]';
const noteIs = (re) =>
	p.waitForFunction(
		([s, r]) =>
			new RegExp(r).test(document.querySelector(s)?.textContent ?? ""),
		[noteSel, re.source],
	);
await noteIs(/^[^,/]+\/[^,/]+\.png, /);
ok("names: the default ones are shown", true, await p.textContent(noteSel));
await p.fill('[data-testid="export-names"]', "{set}_{id}_{lang}");
await noteIs(/^[^,/]+_[^,/]+\.png, /);
const example = (await p.textContent(noteSel)).split(", ")[0];
ok("names: a live example of the template", true, await p.textContent(noteSel));
await p.fill('[data-testid="export-names"]', "{set}");
await noteIs(/would both be written as/);
ok(
	"names: a clash blocks the export",
	(await p.getAttribute(`${dialog} button.primary`, "aria-disabled")) ===
		"true",
	await p.textContent(noteSel),
);
await p
	.screenshot({ path: process.env.SHOT ?? "/dev/null", type: "png" })
	.catch(() => {});
await p.fill('[data-testid="export-names"]', "{sett}");
await noteIs(/did you mean 'set'/);
ok(
	"names: a wrong placeholder gets a hint",
	true,
	await p.textContent(noteSel),
);
await p.fill('[data-testid="export-names"]', "{set}_{id}_{lang}");
await noteIs(/^[^,/]+_[^,/]+\.png, /);
await p.click(`${dialog} button.primary`);
said = await notice(p);
const zipPath = said.replace("Saved ", "");
const entries = Object.keys(
	unzipSync(
		new Uint8Array(
			await p.evaluate((x) => [...window.fake.disk.get(x)], zipPath),
		),
	),
);
ok(
	"names: the ZIP has them",
	entries[0] === example && entries.every((e) => !e.includes("/")),
	entries.slice(0, 3).join(),
);
await p.waitForFunction(() =>
	new TextDecoder()
		.decode(window.fake.disk.get("/home/me/cards/yoshida.json"))
		.includes('"output_name": "{set}_{id}_{lang}"'),
);
ok("names: kept in yoshida.json", true);
await quick(p, "PNG");
said = await notice(p);
ok(
	"names: the quick PNG follows the template",
	said.endsWith(`/${example}`),
	said,
);
await quick(p, "PDF");
said = await notice(p);
ok(
	"names: and the quick PDF",
	said === `Saved /mnt/print/${example.split("_")[0]}.pdf`,
	said,
);
await p.context().close();

// ------------------------------------------------- the browser's dialogs
const w = await open(() => {
	window.asked = [];
	window.showDirectoryPicker = async () =>
		(await navigator.storage.getDirectory()).getDirectoryHandle("linked", {
			create: true,
		});
	window.showSaveFilePicker = async (o) => {
		window.asked.push({ ...o, startIn: o.startIn?.name });
		if (window.mode === "cancel") throw new DOMException("no", "AbortError");
		if (window.mode === "refuse")
			throw new DOMException("no gesture", "SecurityError");
		return (await navigator.storage.getDirectory()).getFileHandle(
			o.suggestedName,
			{ create: true },
		);
	};
});
await quick(w, "PNG");
said = await notice(w);
const first = await w.evaluate(() => window.asked[0]);
ok(
	"browser: the save dialog, and the name told",
	said === `Saved ${first.suggestedName}` && !first.startIn,
	said,
);
ok(
	"browser: written",
	(await w.evaluate(
		async (n) =>
			(
				await (
					await (await navigator.storage.getDirectory()).getFileHandle(n)
				).getFile()
			).size,
		first.suggestedName,
	)) > 1000,
);
await quick(w, "PDF");
await notice(w);
ok(
	"browser: the next dialog starts at the last file",
	(await w.evaluate(() => window.asked[1].startIn)) === first.suggestedName,
);
await w.evaluate(() => (window.mode = "cancel"));
await quick(w, "PNG");
await w.waitForTimeout(400);
ok(
	"browser: cancelled, nothing happens",
	!(await w.$(".progress")) && !(await w.$('[data-testid="save-notice"]')),
);
await w.evaluate(() => (window.mode = "refuse"));
const [refused] = await Promise.all([
	w.waitForEvent("download"),
	quick(w, "PNG"),
]);
said = await notice(w);
ok(
	"browser: a refused dialog falls back to a download",
	said === `${refused.suggestedFilename()} went to this browser's downloads`,
	said,
);
await w.evaluate(() => (window.mode = ""));
await menu(w, "Link to folder");
await w.waitForFunction(() =>
	/in sync/.test(
		document.querySelector('[data-testid="folder-chip"]')?.textContent ?? "",
	),
);
await quick(w, "PNG");
await w.click('[data-testid="save-own"]');
said = await notice(w);
ok(
	"browser: a linked project exports into its out folder",
	/^Saved linked\/out\/.+\.png$/.test(said),
	said,
);
await load(w);
await quick(w, "PNG");
said = await notice(w);
ok(
	"browser: remembered after a reload",
	/^Saved linked\/out\//.test(said),
	said,
);
await w.context().close();

// ------------------------------------------------------------ neither
const d = await open(() => delete window.showSaveFilePicker);
const [dl] = await Promise.all([d.waitForEvent("download"), quick(d, "PNG")]);
said = await notice(d);
ok(
	"download: told that it went to the downloads",
	said === `${dl.suggestedFilename()} went to this browser's downloads`,
	said,
);
ok("download: the file", (await readFile(await dl.path())).length > 1000);

// ------------------------------------------- a project called "a/b", and a switch
const n = await open(() => {
	window.calls = [];
	window.__TAURI_INTERNALS__ = {
		async invoke(cmd, args) {
			if (!/export/.test(cmd)) return null;
			window.calls.push(cmd);
			if (cmd === "pick_export_file") {
				if (window.wait) await new Promise((r) => (window.answer = r));
				return `/tmp/${args.name}`;
			}
			return cmd === "write_export" ? "/tmp/x" : true;
		},
	};
	const invoke = window.__TAURI_INTERNALS__.invoke;
	window.__TAURI_INTERNALS__.invoke = (cmd, args, o) => {
		if (cmd === "pick_export_file") window.name1 = args.name;
		return invoke(cmd, args, o);
	};
});
await menu(n, "Rename…");
await n.fill("[role=dialog] input", "Red/Blue: 2");
await n.keyboard.press("Enter");
await n.waitForFunction(() =>
	document.querySelector(".project-btn")?.textContent.includes("Red/Blue: 2"),
);
await quick(n, "ZIP");
await notice(n);
ok(
	"a project's name makes no folders and no refused names",
	/^Red-Blue- 2-[^/:]+\.zip$/.test(await n.evaluate(() => window.name1)),
	await n.evaluate(() => window.name1),
);
const before = await n.evaluate(
	() => window.calls.filter((c) => c === "write_export").length,
);
await n.evaluate(() => (window.wait = true));
await quick(n, "PNG");
await n.waitForFunction(() => window.answer);
await menu(n, "forge");
await n.waitForFunction(() =>
	/forge/.test(document.querySelector(".project-btn")?.textContent),
);
await n.waitForFunction(() =>
	/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
);
await n.evaluate(() => window.answer());
await n.waitForFunction(() =>
	/another project was opened/.test(
		document.querySelector(".status")?.textContent ?? "",
	),
);
ok(
	"another project opened behind the dialog: nothing is exported",
	(await n.evaluate(
		() => window.calls.filter((c) => c === "write_export").length,
	)) === before,
);
// The same project saved for the first time behind the dialog is no other one.
await n.evaluate(() => (window.answer = null));
await quick(n, "PNG");
await n.waitForFunction(() => window.answer);
await menu(n, "Rename…");
await n.fill("[role=dialog] input", "Forge two");
await n.keyboard.press("Enter");
await n.waitForSelector(".saved.saved");
await n.waitForTimeout(800);
await n.evaluate(() => window.answer());
await notice(n);
ok(
	"the project got its id behind the dialog: exported",
	(await n.evaluate(
		() => window.calls.filter((c) => c === "write_export").length,
	)) ===
		before + 1,
);
await n.context().close();

// ----------------------------------------------- a set with names of its own
const o = await open(() => {});
const json = (v) => strToU8(JSON.stringify(v));
const zip = zipSync({
	"yoshida.json": json({
		format: 1,
		name: "own",
		output_name: "{set}-{id}",
		sets: [
			{
				design: "designs/d.design.json",
				cards: "cards/a.cards.json",
				output_name: "mine-{id}",
			},
			{ design: "designs/d.design.json", cards: "cards/b.cards.json" },
		],
	}),
	"designs/d.design.json": json({
		format: 1,
		name: "D",
		canvas: { width: 50, height: 70 },
		layers: [],
	}),
	"cards/a.cards.json": json({
		format: 1,
		design: "designs/d.design.json",
		cards: [{ id: "x" }],
	}),
	"cards/b.cards.json": json({
		format: 1,
		design: "designs/d.design.json",
		cards: [{ id: "x" }],
	}),
});
const picking = o.waitForEvent("filechooser");
await menu(o, "Open project file");
await (await picking).setFiles({
	name: "own.yoshida",
	mimeType: "application/zip",
	buffer: Buffer.from(zip),
});
await o.waitForFunction(() =>
	document.querySelector(".project-btn")?.textContent.includes("own"),
);
await o.click(exportButton);
const own = await o.textContent('[data-testid="export-names-own"]');
ok(
	"a set with file names of its own is named in the dialog",
	/^set1 has file names of its own/.test(own),
	own,
);
await o.context().close();

// ------------------------- two sets with a card "x", and exports by the server
const t = await open(desktop);
const asked = [];
await t.route("**/api/capabilities", (r) =>
	r.fulfill({ json: { render: true, max_cards: 100 } }),
);
await t.route("**/api/render/progress*", (r) =>
	r.fulfill({ json: { found: false } }),
);
await t.route("**/api/render", (r) => {
	asked.push(r.request().postDataJSON().set);
	return r.fulfill({
		contentType: "application/zip",
		body: Buffer.from(zipSync({ "x.png": strToU8("x") })),
	});
});
const twoSets = zipSync({
	"yoshida.json": json({
		format: 1,
		name: "two",
		sets: [
			{ name: "a", design: "d.design.json", cards: "a.cards.json" },
			{ name: "b", design: "d.design.json", cards: "b.cards.json" },
		],
	}),
	"d.design.json": json({
		format: 1,
		name: "D",
		canvas: { width: 50, height: 70 },
		layers: [],
	}),
	"a.cards.json": json({
		format: 1,
		design: "d.design.json",
		cards: [{ id: "x" }],
	}),
	"b.cards.json": json({
		format: 1,
		design: "d.design.json",
		cards: [{ id: "x" }],
	}),
});
await load(t);
const picks = t.waitForEvent("filechooser");
await menu(t, "Open project file");
await (await picks).setFiles({
	name: "two.yoshida",
	mimeType: "application/zip",
	buffer: Buffer.from(twoSets),
});
await t.waitForFunction(() =>
	document.querySelector(".project-btn")?.textContent.includes("two"),
);
const goSet = async (name) => {
	const picker = "[data-testid=design-toolbar] [data-testid=set-picker]";
	await t.click(picker);
	await t.click(`.pop [role=option]:has(.name:text-is("${name}"))`);
	await t.waitForSelector(`${picker} .id:text-is("${name}")`);
	await t.waitForTimeout(300);
};
const written = () =>
	t.evaluate(() =>
		window.fake.calls
			.filter((x) => x[0] === "write_export")
			.map((x) => x[1]["x-path"] ?? x[1]["x-file"]),
	);
// Another set shown behind the save dialog: the one asked for is exported.
await t.evaluate(() => {
	const invoke = window.__TAURI_INTERNALS__.invoke;
	window.__TAURI_INTERNALS__.invoke = async (cmd, ...rest) => {
		if (cmd === "pick_export_file" && window.wait)
			await new Promise((r) => (window.answer = r));
		return invoke(cmd, ...rest);
	};
	window.wait = true;
});
await quick(t, "ZIP");
await t.waitForFunction(() => window.answer);
await goSet("b");
await t.evaluate(() => {
	window.wait = false;
	window.answer();
});
await notice(t);
ok(
	"another set shown behind the dialog: the one asked for is exported",
	asked.join() === "a" && /two-a\.zip$/.test((await written()).at(-1)),
	`${asked} ${await written()}`,
);
// Cancel while the server's answer is read, after its last byte came.
const done = (await written()).length;
await t.click(exportButton);
await t.waitForSelector(dialog);
await t.waitForTimeout(600);
await t.evaluate(() => {
	const real = Blob.prototype.arrayBuffer;
	Blob.prototype.arrayBuffer = async function () {
		window.reading = true;
		await new Promise((r) => (window.go = r));
		Blob.prototype.arrayBuffer = real;
		return real.call(this);
	};
});
await t.click(`${dialog} button.primary:not([aria-disabled="true"])`);
await t.waitForFunction(() => window.reading);
await t.click('.progress button:has-text("Cancel")');
await t.evaluate(() => window.go());
await t.waitForFunction(() =>
	/Export cancelled/.test(document.querySelector(".status")?.textContent ?? ""),
);
ok(
	"cancelled at the very end: nothing is written",
	(await written()).length === done,
);
// Linked, with a folder remembered: cards of one name in two sets.
await menu(t, "Link to folder");
await t.waitForFunction(() =>
	/in sync/.test(
		document.querySelector('[data-testid="folder-chip"]')?.textContent ?? "",
	),
);
await quick(t, "PNG");
await t.click('[data-testid="save-own"]');
await notice(t);
await goSet("a");
await quick(t, "PNG");
await notice(t);
ok(
	"cards of one name in two sets are two files",
	(await written()).slice(-2).join() === "out/b/x.png,out/a/x.png",
	(await written()).slice(-2).join(),
);
const once = (await written()).length;
await clear(t);
await t.evaluate(() => {
	const png = [...document.querySelectorAll(".exports button")].find(
		(x) => x.textContent.trim() === "PNG",
	);
	png.click();
	png.click();
});
await notice(t);
await t.waitForTimeout(500);
ok("a double click exports once", (await written()).length === once + 1);
await t.context().close();

await b.close();
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
