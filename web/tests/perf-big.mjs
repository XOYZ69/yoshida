// Measures the editor with a big project of your own (a zip of its folder):
// opening it, going between the stages, sets and cards, typing in Data,
// picking and dragging a layer in Design, filling the Review grid, checking
// every card and measuring every design, with the size of the page and the
// memory. For each action: `paint` is the time from the key or click to the
// next frame drawn, `busy` the time the page was blocked for (tasks over
// 50 ms) until it was quiet, `worst` the longest of those tasks.
// Not part of the browser suite (run-ui.mjs runs ui*.mjs only).
//
//   node tests/perf-big.mjs project.zip [URL] [--set NAME] [--cores 0]
//     [--only open,stages,sets,data,design,review,check,measure]
//     [--each]          (prints every run of a repeated action)
//     [--profile FILE]  (writes a CPU profile of the page's main thread)
//     [--problems FILE] (writes what the card check found, to compare)
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const opt = (name, fallback) =>
	args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback;
const file = args[0];
const base =
	args.find((a) => /^https?:/.test(a)) ??
	process.env.BASE_URL ??
	"http://localhost:4173/";
const cores = Number(opt("cores", 0));
const only = opt(
	"only",
	"open,stages,sets,data,design,review,check,measure",
).split(",");
// The first three sets of the project, to go between.
const manifest = Object.entries(
	unzipSync(readFileSync(file), {
		filter: (f) => /^([^/]*\/)?yoshida\.json$/.test(f.name),
	}),
)[0][1];
const setNames = JSON.parse(new TextDecoder().decode(manifest))
	.sets.slice(0, 3)
	.map((s) => s.name);
const wantSet = opt("set", "");

/** Resident memory of a process and everything it started, in MB. */
function rss(root) {
	const kids = new Map();
	const size = new Map();
	for (const pid of readdirSync("/proc").filter((x) => /^\d+$/.test(x)))
		try {
			const s = readFileSync(`/proc/${pid}/status`, "utf8");
			const parent = Number(/PPid:\s+(\d+)/.exec(s)[1]);
			kids.set(parent, [...(kids.get(parent) ?? []), Number(pid)]);
			size.set(Number(pid), Number(/RssAnon:\s+(\d+)/.exec(s)?.[1] ?? 0));
		} catch {
			// Gone meanwhile.
		}
	const sum = (p) =>
		(size.get(p) ?? 0) + (kids.get(p) ?? []).reduce((a, k) => a + sum(k), 0);
	return Math.round(sum(root) / 1024);
}

const server = await chromium.launchServer(
	process.env.CHROME ? { executablePath: process.env.CHROME } : {},
);
const pid = server.process().pid;
const b = await chromium.connect(server.wsEndpoint());
const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
await ctx.route("**/api/capabilities", (r) =>
	r.fulfill({ status: 404, body: "" }),
);
await ctx.addInitScript(
	({ cores }) => {
		localStorage.setItem(
			"yoshida.telemetry",
			JSON.stringify({ level: "off", notice: 1 }),
		);
		localStorage.setItem("yoshida.settings", JSON.stringify({ cores }));
		window.__tasks = [];
		new PerformanceObserver((l) => {
			for (const e of l.getEntries())
				window.__tasks.push([e.startTime, e.duration]);
		}).observe({ type: "longtask" });
		// The first input after `__arm` starts the clock.
		window.__arm = () => {
			window.__tasks = [];
			window.__at = 0;
			window.__paint = 0;
			window.__preview = 0;
		};
		for (const type of ["pointerdown", "keydown", "wheel"])
			addEventListener(
				type,
				(e) => {
					if (window.__at !== 0) return;
					if (/^(Alt|Control|Shift|Meta)$/.test(e.key ?? "")) return;
					window.__at = performance.now();
					requestAnimationFrame(() =>
						setTimeout(() => (window.__paint = performance.now())),
					);
				},
				{ capture: true },
			);
		// When the preview's own picture came back.
		const W = window.Worker;
		window.Worker = class extends W {
			constructor(...a) {
				super(...a);
				const wait = new Set();
				this.addEventListener("message", (e) => {
					if (wait.delete(e.data?.id)) window.__preview = performance.now();
				});
				const post = this.postMessage.bind(this);
				this.postMessage = (m, ...r) => {
					if (m?.op === "render" && m.args.layout) wait.add(m.id);
					return post(m, ...r);
				};
			}
		};
	},
	{ cores },
);
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(p);
const say = (name, r) =>
	console.log(
		name.padEnd(34),
		Object.entries(r)
			.map(([k, v]) => `${k} ${v}`)
			.join("  "),
	);
p.on("crash", async () => {
	console.log("the page crashed");
	await server.close();
	process.exit(1);
});
const wait = (fn, arg, timeout = 600000) =>
	p.waitForFunction(fn, arg, { timeout, polling: 50 });
/** Until no long task ran for `ms`. */
const quiet = (ms = 700) =>
	wait((ms) => {
		const t = window.__tasks.at(-1);
		const from = Math.max(window.__at, t ? t[0] + t[1] : 0);
		return window.__paint && performance.now() - from > ms;
	}, ms);
async function act(name, fn, { show = true, ms } = {}) {
	await p.evaluate(() => window.__arm());
	await fn();
	await quiet(ms);
	const r = await p.evaluate(() => {
		const t = window.__tasks.filter(([s, d]) => s + d > window.__at);
		return {
			paint: Math.round(window.__paint - window.__at),
			busy: Math.round(t.reduce((a, [, d]) => a + d, 0)),
			worst: Math.round(Math.max(0, ...t.map(([, d]) => d))),
			...(window.__preview > window.__at
				? { preview: Math.round(window.__preview - window.__at) }
				: {}),
		};
	});
	if (show) say(name, r);
	return r;
}
/** The median of several runs of an action. */
async function many(name, list) {
	const rs = [];
	for (const fn of list)
		rs.push(await act(name, fn, { show: args.includes("--each") }));
	const mid = (k) =>
		rs.map((r) => r[k] ?? 0).sort((a, b) => a - b)[rs.length >> 1];
	const out = {};
	for (const k of ["paint", "busy", "worst", "preview"])
		if (rs.some((r) => r[k] !== undefined)) out[k] = mid(k);
	out.max = Math.max(...rs.map((r) => r.busy));
	say(`${name} (${rs.length}x)`, out);
}
const size = async (name) => {
	const { metrics } = await cdp.send("Performance.getMetrics");
	const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
	say(`  size: ${name}`, {
		elements: await p.evaluate(() => document.querySelectorAll("*").length),
		nodes: m.Nodes,
		heapMB: Math.round(m.JSHeapUsedSize / 2 ** 20),
		rssMB: rss(pid),
	});
};
const blur = () => p.evaluate(() => document.activeElement?.blur());
await cdp.send("Performance.enable");
await p.goto(base);
await wait(() =>
	/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
);
if (opt("profile")) {
	await cdp.send("Profiler.enable");
	await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
	await cdp.send("Profiler.start");
}

// ---------------------------------------------------------------- open
await p.click(".project-btn");
const chooser = p.waitForEvent("filechooser");
await p.locator('.menu [role=menuitem]:has-text("Open project file")').click();
const picked = await chooser;
await p.evaluate(() => {
	window.__arm();
	window.__at = performance.now();
	window.__paint = 1;
	window.__old = document.querySelector(".status").textContent;
});
await picked.setFiles(file);
await wait(() => window.__preview > window.__at);
const opened = await p.evaluate(() =>
	Math.round(window.__preview - window.__at),
);
await quiet(1500);
say("open the project", {
	preview: opened,
	...(await p.evaluate(() => ({
		busy: Math.round(window.__tasks.reduce((a, [, d]) => a + d, 0)),
		worst: Math.round(Math.max(0, ...window.__tasks.map(([, d]) => d))),
	}))),
});
await size("Design");
if (wantSet) {
	await p.evaluate((s) => (location.hash = `#/design/${s}`), wantSet);
	await p.waitForTimeout(3000);
}
await blur();
const stageNames = ["", "Project", "Design", "Data", "Translate", "Review"];
const goStage = (n) => p.keyboard.press(`Alt+${n}`);
const go = async (n) => {
	await blur();
	await p.evaluate(() => window.__arm());
	await goStage(n);
	await quiet();
};

// ---------------------------------------------------------------- stages
if (only.includes("stages")) {
	for (const round of ["first", "again"])
		for (const n of [1, 3, 4, 5, 2]) {
			await blur();
			await act(`to ${stageNames[n]} (${round})`, () => goStage(n));
			if (round === "first") await size(stageNames[n]);
		}
}

// ---------------------------------------------------------------- sets, cards
if (only.includes("sets")) {
	await go(2);
	await many(
		"next set in Design",
		Array.from(
			{ length: 7 },
			(_, i) => () => p.keyboard.press(i % 2 ? "[" : "]"),
		),
	);
	for (const n of [2, 3, 4, 5]) {
		await go(n);
		await many(
			`another set in ${stageNames[n]}`,
			Array.from(
				{ length: 6 },
				(_, i) => () =>
					p.evaluate(
						([stage, set]) => {
							window.__at = performance.now();
							requestAnimationFrame(() =>
								setTimeout(() => (window.__paint = performance.now())),
							);
							location.hash = `#/${stage}/${set}`;
						},
						[stageNames[n].toLowerCase(), setNames[(i + 1) % 3]],
					),
			),
		);
	}
	await go(2);
	await many(
		"next card in Design",
		Array.from(
			{ length: 7 },
			(_, i) => () => p.keyboard.press(i % 2 ? "k" : "j"),
		),
	);
	await go(3);
	await many(
		"next card in Data",
		Array.from(
			{ length: 7 },
			(_, i) => () => p.keyboard.press(i % 2 ? "k" : "j"),
		),
	);
}

// ---------------------------------------------------------------- data
if (only.includes("data")) {
	await go(3);
	const grid = p.locator("[data-testid=data-grid]");
	const col = await p.evaluate(() => {
		const heads = [
			...document.querySelectorAll(
				"[data-testid=data-grid] [role=columnheader]",
			),
		];
		return heads.findIndex((h) =>
			/^sort-(name|title|text)/.test(
				h.querySelector("[data-testid]")?.dataset.testid ?? "",
			),
		);
	});
	const cell = grid.locator(`[data-r="1"][data-c="${Math.max(col, 2)}"]`);
	await act("pick a cell", () => cell.click());
	await many(
		"arrow key in the grid",
		Array.from(
			{ length: 6 },
			(_, i) => () => p.keyboard.press(i % 2 ? "ArrowUp" : "ArrowDown"),
		),
	);
	await cell.dblclick();
	await p.waitForTimeout(500);
	await many(
		"a key in the cell editor",
		[..."abcdef"].map((c) => () => p.keyboard.type(c)),
	);
	await act("Enter: the edit is saved", () => p.keyboard.press("Enter"), {
		ms: 2500,
	});
	await blur();
	await act("undo", () => p.keyboard.press("Control+z"), { ms: 2500 });
	const box = await grid.boundingBox();
	await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await many(
		"scroll the grid",
		Array.from(
			{ length: 6 },
			(_, i) => () => p.mouse.wheel(0, i < 3 ? 600 : -600),
		),
	);
}

// ---------------------------------------------------------------- design
if (only.includes("design")) {
	await go(2);
	const rows = p.locator(".tree li:not(.spacer) button.row:not(.divider)");
	const n = Math.min(await rows.count(), 8);
	await many(
		"pick a layer in the tree",
		Array.from({ length: n }, (_, i) => () => rows.nth(i).click()),
	);
	// A drag of what is under the middle of the card.
	const c = await p.locator(".stage svg").boundingBox();
	const x = c.x + c.width / 2;
	const y = c.y + c.height * 0.3;
	await act("pick on the canvas", () => p.mouse.click(x, y));
	await p.mouse.move(x, y);
	const frames = await p.evaluate(() => {
		window.__arm();
		window.__frames = [];
		let last = performance.now();
		const f = (t) => {
			window.__frames.push(t - last);
			last = t;
			window.__raf = requestAnimationFrame(f);
		};
		window.__raf = requestAnimationFrame(f);
		return 0;
	});
	void frames;
	await p.mouse.down();
	for (let i = 1; i <= 60; i++) {
		await p.mouse.move(x + i, y + i / 2);
		await p.waitForTimeout(12);
	}
	const f = await p.evaluate(() => {
		cancelAnimationFrame(window.__raf);
		const l = window.__frames.slice(1).sort((a, b) => a - b);
		return {
			frames: l.length,
			median: Math.round(l[l.length >> 1]),
			p95: Math.round(l[Math.floor(l.length * 0.95)]),
			worst: Math.round(l.at(-1)),
		};
	});
	say("drag a layer (ms per frame)", f);
	await act("drop it", () => p.mouse.up(), { ms: 2500 }).catch(() => {});
	await blur();
	await act("undo the drag", () => p.keyboard.press("Control+z"), { ms: 2500 });
	await act("nudge with an arrow key", () => p.keyboard.press("ArrowRight"), {
		ms: 2500,
	});
	await p.keyboard.press("Control+z");
	await p.waitForTimeout(3000);
}

// ---------------------------------------------------------------- review
if (only.includes("review")) {
	await blur();
	await p.evaluate(() => window.__arm());
	const t0 = Date.now();
	await goStage(5);
	const all = await wait(() => {
		const t = [
			...document.querySelectorAll("[data-testid=review-thumb]"),
		].filter((e) => {
			const r = e.getBoundingClientRect();
			return r.bottom > 0 && r.top < innerHeight;
		});
		return (
			t.length > 5 && t.every((e) => e.dataset.rendered === "true") && t.length
		);
	});
	say("Review: the view is filled", {
		ms: Date.now() - t0,
		cards: await all.jsonValue(),
	});
	await size("Review");
	const box = await p
		.locator("[data-testid=review-thumb]")
		.first()
		.boundingBox();
	await p.mouse.move(box.x + 20, box.y + 20);
	await many(
		"scroll Review",
		Array.from({ length: 6 }, () => () => p.mouse.wheel(0, 900)),
	);
}

// ---------------------------------------------------------------- whole-project passes
if (only.includes("check") || only.includes("measure")) await go(1);
if (only.includes("check")) {
	await p.evaluate(() => window.__arm());
	const t0 = Date.now();
	await p.locator("[data-testid=project-check-all]").click();
	await wait(() =>
		/Checked the cards|Could not check/.test(
			document.querySelector(".status")?.textContent ?? "",
		),
	);
	say("check every card", {
		s: ((Date.now() - t0) / 1000).toFixed(1),
		...(await p.evaluate(() => ({
			busy: Math.round(window.__tasks.reduce((a, [, d]) => a + d, 0)),
			worst: Math.round(Math.max(0, ...window.__tasks.map(([, d]) => d))),
		}))),
	});
	await size("Project, checked");
	// What the check says of each set, for comparing two builds.
	const rows = await p.evaluate(async () => {
		const box = document.querySelector("[data-testid=project-table]");
		const out = {};
		const scroller = [box, ...box.querySelectorAll("*")].find(
			(e) =>
				e.scrollHeight > e.clientHeight + 50 &&
				/auto|scroll/.test(getComputedStyle(e).overflowY),
		);
		for (let y = 0; ; y += 300) {
			if (scroller) scroller.scrollTop = y;
			await new Promise((r) => setTimeout(r, 60));
			for (const r of document.querySelectorAll(
				"[data-testid=project-row-set]",
			))
				out[r.dataset.set] = `${r.title}|${r.innerText.replace(/\s+/g, " ")}`;
			if (!scroller || y > scroller.scrollHeight) break;
		}
		return out;
	});
	const text = JSON.stringify(rows, null, 1);
	say("  result", {
		sets: Object.keys(rows).length,
		sha: createHash("sha256").update(text).digest("hex").slice(0, 16),
	});
	if (opt("problems")) writeFileSync(opt("problems"), text);
}
if (only.includes("measure")) {
	await p.locator("[data-testid=project-section-stats]").click();
	const t0 = Date.now();
	await p.click("[data-testid=project-measure-all]");
	await p.waitForTimeout(500);
	await wait(
		() => !document.querySelector("[data-testid=project-measure-progress]"),
	);
	say("measure every design", { s: ((Date.now() - t0) / 1000).toFixed(1) });
	await size("Project, measured");
}
if (opt("profile")) {
	const { profile } = await cdp.send("Profiler.stop");
	writeFileSync(opt("profile"), JSON.stringify(profile));
}
await b.close();
await server.close();
