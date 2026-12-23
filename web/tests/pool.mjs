// The render workers (lib/pool.ts) with made-up workers, and what the
// settings come to (lib/budget.ts).
//
//   node --experimental-strip-types tests/pool.mjs
import {
	budgetFor,
	coresFor,
	isWebKit,
	likelyFiles,
	memoryFor,
	rendererThreads,
} from "../src/lib/budget.ts";
import { joinDiagnostics } from "../src/lib/diagnostics.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const eq = (name, a, b) =>
	ok(name, JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
const MB = 2 ** 20;

// ------------------------------------------------------------ the budget

eq("Auto leaves a core", coresFor(0, 4), 3);
eq("Auto stops at 8", coresFor(0, 32), 8);
eq(
	"Auto stops at 4 in WebKit, a choice does not",
	[coresFor(0, 16, true), coresFor(0, 3, true), coresFor(8, 16, true)],
	[4, 2, 8],
);
eq(
	"WebKit by its user agent",
	[
		"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15",
		"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
		"Mozilla/5.0 (X11; Linux x86_64; rv:142.0) Gecko/20100101 Firefox/142.0",
	].map(isWebKit),
	[true, false, false],
);
eq("one core is one", [coresFor(0, 1), coresFor(0, 2)], [1, 1]);
eq("a choice", coresFor(6, 16), 6);
eq("at most what there is", coresFor(12, 8), 8);
eq("a computer that does not tell", coresFor(0, undefined), 1);
eq(
	"memory: Auto",
	[0, 2, 4, 8, 32].map((g) => memoryFor(0, g)),
	[1024, 1024, 1024, 2048, 2048],
);
eq("memory: a choice", memoryFor(512, 8), 512);
eq("one core: no workers", budgetFor(1, 2048).workers, 0);
eq("as many workers as cores", budgetFor(6, 2048).workers, 6);
eq("little memory: fewer", budgetFor(16, 512).workers, 7);
ok(
	"the memory is shared out",
	budgetFor(4, 1024).workerBytes + budgetFor(4, 1024).pictureBytes <= 1024 * MB,
);
eq("the app's renderer: its own choice", rendererThreads(0, 0, 16), 0);
eq(
	"or by the settings",
	[
		rendererThreads(4, 0, 16),
		rendererThreads(0, 1024, 16),
		rendererThreads(2, 1024, 16),
		rendererThreads(32, 0, 16),
		rendererThreads(8, 128, 16),
	],
	[4, 4, 2, 16, 1],
);
const paths = ["assets/dragon.png", "assets/frame.png", "assets/orc.png"];
eq("a card's pictures: its id", likelyFiles({ art: "dragon" }, paths), [
	paths[0],
]);
eq(
	"its paths, in lists too",
	likelyFiles({ a: [{ i: "assets/orc.png" }], b: "assets/frame.png" }, paths),
	[paths[1], paths[2]],
);
eq("none", likelyFiles({ n: 3, t: "x", e: "" }, paths), []);
eq("a card that is not there", likelyFiles(undefined, paths), []);

// ------------------------------------------------------------ the pool

/** Workers that answer when told to. */
const made = [];
globalThis.Worker = class {
	constructor() {
		made.push(this);
		this.log = [];
		this.alive = true;
	}
	postMessage(m) {
		this.log.push(m);
		if (m.id !== undefined) this.card = m;
	}
	terminate() {
		this.alive = false;
	}
	answer(memory = 50 * MB, more = {}) {
		const m = this.card;
		this.card = null;
		this.onmessage({
			data: { id: m.id, ok: true, result: m.args.card, memory, ...more },
		});
	}
};
const { RenderPool, Ahead } = await import("../src/lib/pool.ts");
const live = () => made.filter((w) => w.alive);
const busy = () => live().filter((w) => w.card);
const tick = () => new Promise((r) => setTimeout(r, 0));
const big = new Uint8Array(40000);
const text = new Uint8Array(10);

function pool(workers, mb = 1024) {
	for (const w of made.splice(0)) w.terminate();
	const state = { previewBusy: false, back: [] };
	const p = new RenderPool({
		previewBusy: () => state.previewBusy,
		fallback: async (msg) => {
			state.back.push(msg.args.card);
			return `back ${msg.args.card}`;
		},
		valuesOf: (_, card) => ({ art: `art${card % 2}` }),
	});
	p.setFiles(
		new Map([
			["yoshida.json", text],
			["art0.png", big],
			["art1.png", big],
		]),
	);
	p.setBudget({ workers, workerBytes: mb * MB, pictureBytes: 0, proxies: 0 });
	return { p, state };
}
const card = (i, scale = 1) => ({
	op: "render",
	args: { set: "s", card: i, scale },
});

{
	const { p } = pool(3);
	ok("nothing runs before the engine is loaded", !p.on && p.size === 1);
	p.module = {};
	eq("then as many as the budget says", [p.on, p.size], [true, 3]);
	const done = [];
	const all = [0, 1, 2, 3, 4, 5].map((i) =>
		p.run(card(i)).then((r) => done.push(r)),
	);
	eq("the first card alone, to measure it", busy().length, 1);
	const w = live()[0];
	eq(
		"it gets the project first, pictures by name",
		w.log.map((m) => m.op),
		["init", "sync", "render"],
	);
	eq("by name", w.log[1].stubs, ["art0.png", "art1.png"]);
	eq(
		"the rest with content",
		w.log[1].put.map((x) => x[0]),
		["yoshida.json"],
	);
	eq("with the pictures it will draw", w.log[2].hint, ["art0.png"]);
	w.onmessage({ data: { need: ["art0.png", "nope.png"] } });
	eq(
		"it gets the content it asks for",
		w.log.at(-1).files.map(([n, d]) => [n, d?.length]),
		[
			["art0.png", 40000],
			["nope.png", undefined],
		],
	);
	w.answer();
	await tick();
	eq("then the others together", busy().length, 3);
	eq("a free worker takes a card whose picture it has", w.card.args.card, 2);
	while (busy().length) {
		busy().at(-1).answer();
		await tick();
	}
	await Promise.all(all);
	ok("every card is drawn once", done.sort().join() === "0,1,2,3,4,5");
	eq("no more workers than cores", made.length, 3);
	p.put("yoshida.json", new Uint8Array(3));
	p.remove("art1.png");
	void p.run(card(0));
	const sync = busy()[0].log.at(-2);
	eq(
		"only what changed is sent",
		[sync.put.map((x) => x[0]), sync.stubs, sync.remove],
		[["yoshida.json"], [], ["art1.png"]],
	);
	ok(
		"and only to the worker that draws",
		live().filter((x) => x.log.at(-1).op === "sync" || x.card).length === 1,
	);
}
{
	const { p, state } = pool(3);
	p.module = {};
	state.previewBusy = true;
	for (let i = 0; i < 6; i++) void p.run(card(i));
	made[0].answer();
	await tick();
	eq("one fewer while the preview draws", busy().length, 2);
	state.previewBusy = false;
	p.pump();
	eq("and all after", busy().length, 3);
}
{
	const { p } = pool(8, 1000);
	p.module = {};
	for (let i = 0; i < 20; i++) void p.run(card(i, 4));
	made[0].answer(300 * MB);
	await tick();
	eq("large cards: as many as fit into the memory", busy().length, 2);
	void p.run(card(0, 0.2));
	const w = busy()[0];
	w.answer(600 * MB);
	await tick();
	ok("a worker over its share is ended", !w.alive);
	eq("and another takes its place", busy().length, 2);
}
{
	const { p, state } = pool(2);
	p.module = {};
	const a = p.run(card(0));
	const b = p.run(card(1)).catch((e) => e.message);
	made[0].answer();
	await tick();
	const refused = busy()[0];
	refused.onmessage({
		data: {
			id: refused.card.id,
			ok: false,
			refused: true,
			error: "unknown set",
		},
	});
	eq("a refused request is an error", [await a, await b], [0, "unknown set"]);
	ok("the worker goes on", refused.alive);
	refused.card = null;
	const c = p.run(card(2));
	const broken = live().find((w) => w.card);
	broken.onmessage({
		data: { id: broken.card.id, ok: false, error: "out of memory" },
	});
	eq("a worker that broke: the preview's draws the card", await c, "back 2");
	ok("the broken one is gone", !broken.alive);
	eq("once", state.back, [2]);
}
{
	const { p, state } = pool(2);
	p.module = {};
	const all = [0, 1, 2].map((i) => p.run(card(i)));
	made[0].onerror({});
	eq(
		"no worker can start: everything on the preview's",
		await Promise.all(all),
		["back 0", "back 1", "back 2"],
	);
	eq("from now on", [p.on, p.size, state.back.length], [false, 1, 3]);
	p.setFiles(new Map());
	ok("until another project", p.on);
}
{
	const { p } = pool(2);
	p.module = {};
	const group = {};
	const cards = new Ahead(
		[0, 1, 2, 3, 4, 5, 6, 7].map((i) => () => p.run(card(i), group)),
		() => p.size,
		() => p.drop(group),
	);
	const got = [];
	const take = (async () => {
		for (let i = 0; i < 3; i++) got.push(await cards.next());
	})();
	made[0].answer();
	await tick();
	// The later card is done first.
	busy()
		.sort((a, b) => b.card.args.card - a.card.args.card)[0]
		.answer();
	await tick();
	eq("a later card waits for its turn", got, [0]);
	while (got.length < 3) {
		busy()[0].answer();
		await tick();
	}
	await take;
	eq("the answers come in order", got, [0, 1, 2]);
	// The next in order is still in line when the cancel comes.
	let last = "";
	const waiting = (async () => {
		while (!last) await cards.next().catch((e) => (last = e.name));
	})();
	await tick();
	cards.stop();
	while (busy().length) {
		busy()[0].answer();
		await tick();
	}
	await Promise.race([waiting, new Promise((r) => setTimeout(r, 500))]);
	eq("a cancel does not leave anyone waiting", last, "AbortError");
	const drawn = made.flatMap((w) => w.log).filter((m) => m.op === "render");
	ok(
		"a cancel drops the cards not started",
		drawn.length < 8,
		`${drawn.length}`,
	);
	p.setBudget({ workers: 0, workerBytes: 0, pictureBytes: 0, proxies: 0 });
	eq("one core: the workers end", live().length, 0);
}

{
	const { p } = pool(2);
	p.module = {};
	const check = (from, to) => ({
		op: "checkCards",
		later: true,
		args: { set: "s", card: from, from, to },
	});
	const all = [0, 2, 4, 6].map((i) => p.run(check(i, i + 2)));
	eq(
		"card checks start together",
		busy().map((w) => w.card.op),
		["checkCards", "checkCards"],
	);
	eq("with the pictures of all their cards", busy()[0].card.hint, [
		"art0.png",
		"art1.png",
	]);
	all.push(p.run(card(9)));
	busy()[0].answer();
	await tick();
	ok(
		"a card goes before the checks that wait",
		busy().some((w) => w.card.op === "render"),
	);
	while (busy().length) {
		busy()[0].answer();
		await tick();
	}
	eq("and every check is done", await Promise.all(all), [0, 2, 4, 6, 9]);
}
{
	const d = (message, card = null, hint = null) => ({
		severity: "error",
		code: 1,
		file: "f",
		path: "",
		line: 1,
		col: 1,
		span: [0, 0],
		message,
		hint,
		card,
	});
	eq(
		"the parts of a check are one list, each problem once",
		joinDiagnostics([
			[d("project"), d("a", "1")],
			[d("project", null, "x"), d("a", "2"), d("a", "1")],
		]).map((x) => x.message + (x.card ?? "")),
		["project", "a1", "a2"],
	);
}

console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
