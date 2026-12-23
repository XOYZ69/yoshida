// Backups and snapshots (src/lib/backup/): which snapshots are dropped for
// the bounds (per project, total bytes with shared files counted once, the
// new one never), content keys, what a restore changes, and backup files:
// the project with its browser-only data in .yoshida/editor/ read back by
// "Open project file", and a backup of many projects.
//
//   node --experimental-strip-types tests/backup.mjs
import { unzipSync, zipSync } from "fflate";
import {
	backupName,
	backupZip,
	browserDataFiles,
	projectsInZip,
	projectsZip,
	readBrowserData,
	uniqueNames,
} from "../src/lib/backup/archive.ts";
import {
	contentKey,
	planPrune,
	prunePlan,
	restoreDiff,
	sameFiles,
	storedBytes,
} from "../src/lib/backup/snapshots.ts";
import {
	filesFromInput,
	filesFromZip,
	projectZip,
} from "../src/lib/project.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const eq = (name, got, want) =>
	ok(
		name,
		JSON.stringify(got) === JSON.stringify(want),
		JSON.stringify(got) === JSON.stringify(want)
			? ""
			: `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`,
	);
const enc = (s) => new TextEncoder().encode(s);

// ------------------------------------------------------------ bounds

{
	const snap = (id, project, at, files) => ({ id, project, at, files });
	const big = ["img.png", "h-img", 100];
	const list = [
		snap("a1", "A", 1, [big, ["d.json", "h1", 10]]),
		snap("a2", "A", 2, [big, ["d.json", "h2", 10]]),
		snap("a3", "A", 3, [big, ["d.json", "h3", 10]]),
		snap("b1", "B", 4, [["x", "hx", 50]]),
	];
	eq("stored bytes count a shared file once", storedBytes(list), 100 + 30 + 50);
	eq("per project: the oldest go", prunePlan(list, "", 2).sort(), ["a1"]);
	eq("under both bounds: nothing goes", prunePlan(list, "", 20, 1000), []);
	eq(
		"bytes: oldest of all first, until under",
		prunePlan(list, "", 20, 165).sort(),
		["a1", "a2"],
	);
	eq(
		"the new one and the newest of each project are never dropped",
		prunePlan(list, "b1", 20, 10).sort(),
		["a1", "a2"],
	);
	// One large project must not take every other project's snapshots.
	const huge = [
		snap("c1", "C", 1, [["c", "hc", 40]]),
		snap("c2", "C", 2, [["c", "hc2", 40]]),
		snap("d1", "D", 3, [["d", "hd", 30]]),
		snap("e1", "E", 4, [["big", "hbig", 1000]]),
	];
	eq(
		"bytes: the newest of each project stays, the rest go oldest first",
		planPrune(huge, "e1", 20, 500),
		{ count: [], bytes: ["c1"] },
	);
	ok("same files", sameFiles(list[0].files, [["d.json", "h1", 10], big]));
	ok("not the same files", !sameFiles(list[0].files, list[1].files));
}

// ------------------------------------------------------------ content keys and restore

{
	const a = await contentKey(enc("hello"));
	ok(
		"content key: SHA-256 with the length",
		/^s256:[0-9a-f]{64}:5$/.test(a),
		a,
	);
	ok(
		"content key: same bytes, same key",
		a === (await contentKey(enc("hello"))),
	);
	ok(
		"content key: other bytes, other key",
		a !== (await contentKey(enc("hellp"))),
	);
	const from = new Map([
		["a", enc("1")],
		["b", enc("2")],
		["c", enc("3")],
	]);
	const to = new Map([
		["a", enc("1")],
		["b", enc("two")],
		["d", enc("4")],
	]);
	eq("restore: changed, added back, deleted", restoreDiff(from, to), {
		changed: ["b"],
		added: ["d"],
		removed: ["c"],
	});
}

// ------------------------------------------------------------ backup files

{
	const files = new Map([
		["yoshida.json", enc('{"format": 1}\n')],
		["qa.json", enc('{"format": 2, "cards": {}}\n')],
		["lang/en.strings.json", enc('{"format": 1, "lang": "en"}\n')],
		["assets/a.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])],
	]);
	const browser = {
		pins: { heroes: ["h1", "h2"] },
		drafts: { en: { "/cards/a/1/t": "x.y" } },
		pictures: [
			{
				hash: "abc",
				set: "heroes",
				id: "h1",
				values: { name: "Ann" },
				print: "p",
				lang: "de",
				texts: { name: "Anna" },
				width: 2,
				height: 3,
				scale: 0.5,
				at: 5,
				type: "image/webp",
				bytes: new Uint8Array([1, 2, 3, 4]),
			},
		],
	};
	const zip = backupZip("My Game", files, browser);
	const names = Object.keys(unzipSync(zip)).sort();
	eq("backup: one folder with the files and the editor data", names, [
		"my-game/.yoshida/editor/approved/1.webp",
		"my-game/.yoshida/editor/backup.json",
		"my-game/assets/a.png",
		"my-game/lang/en.strings.json",
		"my-game/qa.json",
		"my-game/yoshida.json",
	]);
	const back = filesFromZip(zip);
	eq("open: the project files only", [...back.files.keys()].sort(), [
		"assets/a.png",
		"lang/en.strings.json",
		"qa.json",
		"yoshida.json",
	]);
	eq("open: name from the folder", back.name, "my-game");
	const data = readBrowserData(back.editor);
	eq("open: pins back", data?.pins, browser.pins);
	eq("open: draft marks back", data?.drafts, browser.drafts);
	eq(
		"open: picture back",
		[data?.pictures[0].hash, [...(data?.pictures[0].bytes ?? [])]],
		["abc", [1, 2, 3, 4]],
	);
	eq("open: picture fields", data?.pictures[0].values, { name: "Ann" });
	eq(
		"open: the language of a picture and its texts",
		[data?.pictures[0].lang, data?.pictures[0].texts],
		["de", { name: "Anna" }],
	);
	eq(
		"a plain project file has no editor data",
		readBrowserData(filesFromZip(projectZip("x", files)).editor),
		null,
	);
	eq(
		"without browser data: the same as a project file",
		Object.keys(unzipSync(backupZip("x", files, null))).sort(),
		Object.keys(unzipSync(projectZip("x", files))).sort(),
	);
	eq(
		"editor data files",
		[...browserDataFiles({ pins: {}, pictures: [] }).keys()],
		["backup.json"],
	);

	const many = projectsZip([
		{ name: "Game", data: zip, updated: 0 },
		{ name: "game", data: projectZip("game", files), updated: 0 },
	]);
	const inner = projectsInZip(many);
	eq(
		"many: names from the index",
		inner?.map((p) => p.name),
		["Game", "game"],
	);
	eq(
		"many: each a project file",
		inner?.map((p) => filesFromZip(p.data).files.size),
		[4, 4],
	);
	eq("a single project is not many", projectsInZip(zip), null);
	eq("unique names", uniqueNames(["A b", "a-b", "c"]), [
		"a-b.yoshida",
		"a-b-2.yoshida",
		"c.yoshida",
	]);
	eq(
		"backup name",
		backupName("My Game", new Date(2026, 11, 3)),
		"my-game-backup-2026-12-03.yoshida",
	);
}

// ------------------------------------------------------------ archives from elsewhere

{
	const z = (o) =>
		zipSync(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)])));
	const r = filesFromZip(
		z({
			"p/yoshida.json": "{}",
			"p/docs/out": "a file named out",
			"p/notes/.yoshida": "a file named .yoshida",
			"p/out/x.png": "render output",
			"p/node_modules/a.js": "x",
		}),
	);
	eq(
		"only folders are skipped by name, not files",
		[...r.files.keys()].sort(),
		["docs/out", "notes/.yoshida", "yoshida.json"],
	);
	const picked = (rel) => {
		const f = new File(["x"], rel.split("/").at(-1));
		Object.defineProperty(f, "webkitRelativePath", { value: rel });
		return f;
	};
	const fromInput = await filesFromInput(
		["p/yoshida.json", "p/docs/out", "p/out/x.png", "p/.git/HEAD"].map(picked),
	);
	eq(
		"a picked folder: only folders are skipped by name",
		[...fromInput.files.keys()].sort(),
		["docs/out", "yoshida.json"],
	);
	const throws = (name, f) => {
		try {
			f();
			ok(name, false, "did not throw");
		} catch (e) {
			ok(name, true, e.message);
		}
	};
	for (const bad of [
		"/abs.json",
		"C:/x.json",
		"p/a\\b.json",
		"p//x.json",
		"p/./x.json",
		"p/../x.json",
	])
		throws(`refused: ${bad}`, () =>
			filesFromZip(z({ "p/yoshida.json": "{}", [bad]: "x" })),
		);
	throws("refused: unpacks to more than the bound", () =>
		filesFromZip(z({ "p/a.json": "x".repeat(100) }), { maxBytes: 50 }),
	);
	throws("refused: more files than the bound", () =>
		filesFromZip(z({ "p/a": "1", "p/b": "2", "p/c": "3" }), { maxFiles: 2 }),
	);
	const inner = projectsZip([
		{
			name: "One",
			data: projectZip("one", new Map([["yoshida.json", enc("{}")]])),
			updated: 0,
		},
		{
			name: "Two",
			data: projectZip("two", new Map([["yoshida.json", enc("{}")]])),
			updated: 0,
		},
	]);
	const all = unzipSync(inner);
	all["index.json"] = enc(
		JSON.stringify({
			format: 1,
			kind: "yoshida-projects",
			projects: [
				{ file: "one.yoshida", name: 5 },
				{ file: "two.yoshida", name: { x: 1 } },
				{ file: { y: 1 }, name: "Three" },
			],
		}),
	);
	eq(
		"index names that are not strings: names from the files",
		projectsInZip(zipSync(all))?.map((p) => p.name),
		["one", "two"],
	);
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
