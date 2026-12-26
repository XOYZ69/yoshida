// Measures what the watch strip costs on a big project: a generated design
// with about 500 layers on an A4 canvas at 300 dpi and 200 cards. It times
// the main preview after each edit (a nudge of a layer with the arrow keys,
// at uneven intervals so some edits land while a thumbnail renders), with the
// strip closed and open, and reads the engine's memory after each run.
// Not part of the browser suite (run-ui.mjs runs ui*.mjs only).
//
//   node tests/perf-watch.mjs [http://localhost:4173/] [--edits 30] [--heavy]
//   VW=1280 VH=720 node tests/perf-watch.mjs   (another window size)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const base =
	args.find((a) => /^https?:/.test(a)) ??
	process.env.BASE_URL ??
	"http://localhost:4173/";
const edits = Number(args[args.indexOf("--edits") + 1]) || 30;
/** --heavy: every label wraps and shrinks the card's rules, so each card costs much more to lay out. */
const heavy = args.includes("--heavy");
const root = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../examples/forge/assets/fonts",
);

/** The generated project: 500 layers, 200 cards, kind and cost change the look. */
function project() {
	const kinds = ["base", "event", "active", "automated"];
	const layers = [
		{
			id: "bg",
			type: "rect",
			box: { x: 0, y: 0, w: 2480, h: 3508 },
			fill: "frame",
		},
		{
			id: "name",
			type: "text",
			font: "bold",
			text: "{name}",
			at: { x: 160, y: 220 },
			size: 120,
			color: "#FFFFFF",
			max_width: 1800,
			min_size: 40,
		},
		{
			id: "rules",
			type: "text",
			font: "body",
			text: "{rules}",
			at: { x: 200, y: 2400 },
			size: 64,
			color: "#222222",
			wrap: 2000,
			max_height: 800,
			min_size: 24,
		},
		{
			id: "tags",
			type: "text",
			font: "body",
			text: "{join(tags, 'name', ' · ')}",
			at: { x: 200, y: 3300 },
			size: 56,
			color: "#333333",
			max_width: 2000,
		},
	];
	// 18 groups of 26 layers: panels, pips and labels (490 layers, under the core's 500).
	for (let g = 0; g < 18; g++) {
		const inner = [];
		for (let i = 0; i < 26; i++) {
			const x = 120 + (i % 9) * 250;
			const y = 400 + g * 105 + Math.floor(i / 9) * 30;
			const id = `g${g}_l${i}`;
			if (i % 3 === 0)
				inner.push({
					id,
					type: "rect",
					box: { x, y, w: 220, h: 26 },
					radius: 8,
					fill: i % 2 ? "accent" : "#E9DDC8",
					visible: `cost > ${i % 10}`,
				});
			else if (i % 3 === 1)
				inner.push({
					id,
					type: "ellipse",
					box: { x, y, w: 26, h: 26 },
					fill: "accent",
				});
			else if (heavy)
				// The card's rules wrapped and shrunk into a small box: text layout dominates.
				inner.push({
					id,
					type: "text",
					font: "body",
					text: "{rules}",
					at: { x: x + 34, y },
					size: 22,
					color: "#444444",
					wrap: 180,
					max_height: 60,
					min_size: 6,
				});
			else
				inner.push({
					id,
					type: "text",
					font: "body",
					text: `{name} ${g}.${i}`,
					at: { x: x + 34, y },
					size: 22,
					color: "#444444",
					max_width: 180,
				});
		}
		// Every other group has a shadow: drawn through a scratch bitmap.
		layers.push({
			id: `group${g}`,
			type: "group",
			...(g % 2 ? { effects: [{ type: "shadow", y: 8, blur: 12 }] } : {}),
			layers: inner,
		});
	}
	const design = {
		format: 1,
		name: "Big",
		canvas: { width: 2480, height: 3508, background: "#F4EDE0", dpi: 300 },
		fonts: {
			body: "assets/fonts/Poppins-Medium.ttf",
			bold: "assets/fonts/Poppins-SemiBold.ttf",
		},
		params: {
			name: { type: "text", default: "Card" },
			rules: { type: "text", default: "" },
			kind: { type: "enum", options: kinds, default: "base" },
			cost: { type: "integer", default: 0, min: -5, max: 20 },
			tags: { type: "list", item: { name: "text" }, default: [] },
		},
		consts: {
			frame:
				"kind == 'event' ? #B8232F : kind == 'active' ? #2B5876 : kind == 'automated' ? #2F8A3E : #6B655A",
			accent: "kind == 'event' ? #F0B429 : #3B6CF6",
		},
		layers,
	};
	const words =
		"Gain one plant for each city tile you own and raise the temperature by one step".split(
			" ",
		);
	const cards = Array.from({ length: 200 }, (_, i) => ({
		id: `C${String(i).padStart(3, "0")}`,
		name: `${words[i % words.length]} ${words[(i * 7) % words.length]}${i === 137 ? " from a Thorium Asteroid Belt" : ""}`,
		rules: words
			.slice(0, 3 + ((i * 5) % words.length))
			.join(" ")
			.repeat(1 + (i % 3)),
		kind: kinds[i % 4],
		cost: ((i * 3) % 17) - 2,
		tags: Array.from({ length: i % 5 }, (_, k) => ({
			name: words[(i + k) % words.length],
		})),
	}));
	const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
	const n = layers.length + 18 * 26;
	return {
		layers: n,
		zip: Buffer.from(
			zipSync({
				"big/yoshida.json": enc({
					format: 1,
					sets: [
						{
							name: "big",
							design: "designs/big.design.json",
							cards: "cards/big.cards.json",
						},
					],
				}),
				"big/designs/big.design.json": enc(design),
				"big/cards/big.cards.json": enc({
					format: 1,
					design: "designs/big.design.json",
					cards,
				}),
				"big/assets/fonts/Poppins-Medium.ttf": readFileSync(
					join(root, "Poppins-Medium.ttf"),
				),
				"big/assets/fonts/Poppins-SemiBold.ttf": readFileSync(
					join(root, "Poppins-SemiBold.ttf"),
				),
			}),
		),
	};
}

const { zip, layers } = project();
console.log(
	`project: ${layers} layers, 200 cards, 2480 × 3508 px${heavy ? ", heavy text" : ""}`,
);

async function run(open, width, height) {
	const b = await chromium.launch();
	const ctx = await b.newContext({ viewport: { width, height } });
	await ctx.addInitScript((open) => {
		localStorage.setItem(
			"yoshida.telemetry",
			JSON.stringify({ level: "off", notice: 1 }),
		);
		localStorage.setItem("yoshida.watch", JSON.stringify({ open }));
		// The preview's worker (the first), for its memory and for timing the renders.
		const W = window.Worker;
		window.__renders = [];
		window.Worker = class extends W {
			constructor(...a) {
				super(...a);
				window.__worker ??= this;
				const pending = new Map();
				const post = this.postMessage.bind(this);
				this.postMessage = (m, ...r) => {
					if (m?.op === "render")
						pending.set(m.id, {
							t0: performance.now(),
							scale: m.args.scale,
							layout: !!m.args.layout,
						});
					return post(m, ...r);
				};
				this.addEventListener("message", (e) => {
					const p = pending.get(e.data?.id);
					if (!p || e.data.progress !== undefined) return;
					pending.delete(e.data.id);
					window.__renders.push({
						...p,
						ms: performance.now() - p.t0,
						end: performance.now(),
					});
				});
			}
		};
		window.__memory = () =>
			new Promise((res) => {
				const w = window.__worker;
				const id = 1e9 + Math.floor(Math.random() * 1e6);
				const on = (e) => {
					if (e.data?.id !== id) return;
					w.removeEventListener("message", on);
					res(e.data.result.bytes);
				};
				w.addEventListener("message", on);
				w.postMessage({ id, op: "memory" });
			});
	}, open);
	await ctx.route("**/api/capabilities", (r) =>
		r.fulfill({ status: 404, body: "" }),
	);
	const p = await ctx.newPage();
	const errors = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const rendered = () =>
		p.waitForFunction(
			() =>
				/rendered in/.test(
					document.querySelector(".status .status-text")?.textContent ?? "",
				),
			null,
			{ timeout: 120000 },
		);
	await p.goto(base);
	await rendered();
	await p.click(".project-btn");
	const chooser = p.waitForEvent("filechooser");
	await p
		.locator('.menu [role=menuitem]:has-text("Open project file")')
		.click();
	await (await chooser).setFiles({
		name: "big.yoshida",
		mimeType: "application/zip",
		buffer: zip,
	});
	await p
		.waitForFunction(
			() =>
				/2480 × 3508/.test(
					document.querySelector(".status")?.textContent ?? "",
				),
			null,
			{ timeout: 120000 },
		)
		.catch(async (e) => {
			console.log(
				(await p.textContent("[data-testid=problems-panel]")).slice(0, 600),
			);
			throw e;
		});
	// Let the strip fill (all its cards rendered once).
	await p.waitForTimeout(open ? 8000 : 2000);
	const memStart = await p.evaluate(() => window.__memory());
	const thumbs = await p.locator("[data-testid=watch-card] canvas").count();
	if (process.env.DEBUG)
		console.log(
			await p.evaluate(() =>
				[...document.querySelectorAll("[data-testid=watch-card]")]
					.map((e) => e.title)
					.join("\n"),
			),
		);
	// Select the top group and nudge it; time from the key to the new picture.
	await p.screenshot({
		path: `test-results/perf-watch-${open ? "open" : "closed"}.png`,
	});
	await p
		.locator('[data-testid=nav-panel] li[data-id="group17"] .row')
		.click({ timeout: 5000 });
	const times = [];
	for (let i = 0; i < edits; i++) {
		// 200 to 1400 ms apart, a fixed sequence so both runs see the same.
		await p.waitForTimeout(200 + ((i * 397) % 1200));
		const before = await p.evaluate(() => window.__renders.length);
		const t0 = await p.evaluate(() => performance.now());
		await p.keyboard.press(i % 2 ? "ArrowLeft" : "ArrowRight");
		const t1 = await p.evaluate(
			({ before }) =>
				new Promise((res) => {
					const look = () => {
						const main = window.__renders.slice(before).find((r) => r.layout);
						if (main) res(main.end);
						else setTimeout(look, 5);
					};
					look();
				}),
			{ before },
		);
		times.push(t1 - t0);
	}
	await p.waitForTimeout(open ? 6000 : 1000);
	const endEdits = await p.evaluate(() => performance.now());
	const memEnd = await p.evaluate(() => window.__memory());
	// Closed run: open the strip now; the memory only grows if it needs more.
	let memOpened = memEnd;
	if (!open) {
		await p.click("[data-testid=watch-toggle]");
		await p.waitForTimeout(8000);
		memOpened = await p.evaluate(() => window.__memory());
	}
	const renders = await p.evaluate(() => window.__renders);
	const small = renders.filter(
		(r) => !r.layout && r.scale < 0.2 && (open || r.end < endEdits),
	);
	const mainR = renders.filter((r) => r.layout);
	await b.close();
	const sorted = [...times].sort((a, b) => a - b);
	const q = (f) =>
		Math.round(
			sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))],
		);
	const avg = (xs) =>
		xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0;
	return {
		open,
		viewport: `${width}x${height}`,
		edits,
		median: q(0.5),
		p90: q(0.9),
		max: Math.round(sorted.at(-1)),
		mainRenderMs: avg(mainR.map((r) => r.ms)),
		thumbs,
		thumbRenders: small.length,
		thumbMs: avg(small.map((r) => r.ms)),
		thumbMaxMs: Math.round(Math.max(0, ...small.map((r) => r.ms))),
		memStartMiB: +(memStart / 2 ** 20).toFixed(1),
		memEndMiB: +(memEnd / 2 ** 20).toFixed(1),
		...(open ? {} : { memAfterOpeningMiB: +(memOpened / 2 ** 20).toFixed(1) }),
		errors,
	};
}

const vw = Number(process.env.VW) || 1600;
const vh = Number(process.env.VH) || 1000;
for (const open of [false, true])
	console.log(JSON.stringify(await run(open, vw, vh)));
