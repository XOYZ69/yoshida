// Measures the render workers (lib/pool.ts): the time to fill the Review grid
// and to export a set as ZIP, image PDF and sheets, the memory, and how long
// the preview takes to answer a click while the grid fills, for several
// "Cores" settings. The project is generated: cards with a picture, text and
// a shadow. The exported files are compared between the settings.
// Not part of the browser suite (run-ui.mjs runs ui*.mjs only).
//
//   node tests/perf-workers.mjs [URL] [--cores 1,2,4,0] [--cards 300]
//     [--art 24] [--memory 1024] [--only fill,click,zip,pdf,sheet]
//   (cores 0: Auto; art: how many different pictures; memory: MB)
import { createHash } from "node:crypto";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { unzipSync, zipSync } from "fflate";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const opt = (name, fallback) =>
	args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback;
const base =
	args.find((a) => /^https?:/.test(a)) ??
	process.env.BASE_URL ??
	"http://localhost:4173/";
const CARDS = Number(opt("cards", 300));
const ART = Number(opt("art", 24));
const MEMORY = Number(opt("memory", 0));
const only = opt("only", "fill,click,zip,pdf,sheet").split(",");
const fonts = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../examples/forge/assets/fonts",
);

// ------------------------------------------------------------ the project

const crcTable = Int32Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c;
});
function crc(b) {
	let c = -1;
	for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
	return (c ^ -1) >>> 0;
}
/** A picture of `w` × `h` pixels: waves with some noise, so it does not compress to nothing. */
function png(w, h, seed) {
	const raw = Buffer.alloc((w * 3 + 1) * h);
	let r = seed * 7919 + 1;
	let o = 0;
	for (let y = 0; y < h; y++) {
		raw[o++] = 0;
		for (let x = 0; x < w; x++) {
			r = (r * 1103515245 + 12345) & 0x7fffffff;
			const n = (r >> 16) & 15;
			raw[o++] = 120 + 100 * Math.sin((x + seed * 40) / 90) + n;
			raw[o++] = 120 + 100 * Math.sin((y + seed * 70) / 120) + n;
			raw[o++] = 120 + 100 * Math.sin((x + y) / (60 + seed)) + n;
		}
	}
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc(body), body.length + 4);
		return out;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(w, 0);
	head.writeUInt32BE(h, 4);
	head[8] = 8;
	head[9] = 2;
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", head),
		chunk("IDAT", deflateSync(raw, { level: 1 })),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

function project() {
	const words =
		"Gain one plant for each city tile you own and raise the temperature by one step".split(
			" ",
		);
	const files = {
		"yoshida.json": {
			format: 1,
			sets: [
				{
					name: "deck",
					design: "designs/deck.design.json",
					cards: "cards/deck.cards.json",
				},
			],
		},
		"designs/deck.design.json": {
			format: 1,
			name: "Deck",
			canvas: { width: 750, height: 1050, background: "#F4EDE0", dpi: 300 },
			fonts: {
				body: "assets/fonts/Poppins-Medium.ttf",
				bold: "assets/fonts/Poppins-SemiBold.ttf",
			},
			params: {
				name: { type: "text", default: "Card" },
				rules: { type: "text", default: "" },
				art: { type: "image", default: "assets/art/0.png" },
			},
			layers: [
				{
					id: "art",
					type: "image",
					src: "{art}",
					box: { x: 40, y: 140, w: 670, h: 480 },
					fit: "cover",
				},
				{
					id: "panel",
					type: "group",
					effects: [{ type: "shadow", y: 8, blur: 24 }],
					layers: [
						{
							id: "plate",
							type: "rect",
							box: { x: 40, y: 640, w: 670, h: 360 },
							radius: 24,
							fill: "#FFFFFF",
						},
					],
				},
				{
					id: "name",
					type: "text",
					font: "bold",
					text: "{name}",
					at: { x: 50, y: 50 },
					size: 56,
					color: "#222222",
					max_width: 650,
					min_size: 20,
				},
				{
					id: "rules",
					type: "text",
					font: "body",
					text: "{rules}",
					at: { x: 70, y: 670 },
					size: 34,
					color: "#222222",
					wrap: 610,
					max_height: 300,
					min_size: 12,
				},
			],
		},
		"cards/deck.cards.json": {
			format: 1,
			design: "designs/deck.design.json",
			cards: Array.from({ length: CARDS }, (_, i) => ({
				id: `C${String(i).padStart(3, "0")}`,
				name: `${words[i % words.length]} ${words[(i * 7) % words.length]}`,
				rules: words
					.slice(0, 3 + ((i * 5) % words.length))
					.join(" ")
					.repeat(1 + (i % 3)),
				art: `assets/art/${i % ART}.png`,
			})),
		},
	};
	const zip = {};
	for (const [p, d] of Object.entries(files))
		zip[`deck/${p}`] = new TextEncoder().encode(JSON.stringify(d));
	for (const f of ["Poppins-Medium.ttf", "Poppins-SemiBold.ttf"])
		zip[`deck/assets/fonts/${f}`] = readFileSync(join(fonts, f));
	for (let i = 0; i < ART; i++)
		zip[`deck/assets/art/${i}.png`] = png(1400, 1000, i);
	return Buffer.from(zipSync(zip, { level: 0 }));
}

// ------------------------------------------------------------ the browser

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

async function run(cores, file) {
	const server = await chromium.launchServer(
		process.env.CHROME ? { executablePath: process.env.CHROME } : {},
	);
	const pid = server.process().pid;
	const b = await chromium.connect(server.wsEndpoint());
	const ctx = await b.newContext({
		viewport: { width: 1700, height: 2400 },
		acceptDownloads: true,
	});
	await ctx.route("**/api/capabilities", (r) =>
		r.fulfill({ status: 404, body: "" }),
	);
	await ctx.addInitScript(
		({ cores, memory }) => {
			localStorage.setItem(
				"yoshida.telemetry",
				JSON.stringify({ level: "off", notice: 1 }),
			);
			localStorage.setItem("yoshida.watch", JSON.stringify({ open: false }));
			localStorage.setItem(
				"yoshida.review-stage",
				JSON.stringify({ size: "s" }),
			);
			localStorage.setItem(
				"yoshida.settings",
				JSON.stringify({ cores, memory }),
			);
			// Every worker, and when the main preview's renders were asked and done.
			window.__workers = [];
			window.__main = [];
			window.__gap = 0;
			let last = 0;
			const frame = (t) => {
				if (last) window.__gap = Math.max(window.__gap, t - last);
				last = t;
				requestAnimationFrame(frame);
			};
			requestAnimationFrame(frame);
			const W = window.Worker;
			window.Worker = class extends W {
				constructor(...a) {
					super(...a);
					window.__workers.push(this);
					const wait = new Map();
					this.addEventListener("message", (e) => {
						const t0 = wait.get(e.data?.id);
						if (t0 === undefined || e.data.progress !== undefined) return;
						wait.delete(e.data.id);
						window.__main.push({ t0, end: performance.now() });
					});
					const post = this.postMessage.bind(this);
					this.postMessage = (m, ...r) => {
						if (m?.op === "render" && m.args.layout)
							wait.set(m.id, performance.now());
						return post(m, ...r);
					};
				}
				terminate() {
					window.__workers = window.__workers.filter((w) => w !== this);
					super.terminate();
				}
			};
			window.__memory = () =>
				Promise.all(
					window.__workers.map(
						(w, i) =>
							new Promise((res) => {
								const id = 1e9 + i;
								const on = (e) => {
									if (e.data?.id !== id) return;
									w.removeEventListener("message", on);
									res(e.data.result.bytes);
								};
								w.addEventListener("message", on);
								w.postMessage({ id, op: "memory" });
								setTimeout(() => res(0), 5000);
							}),
					),
				);
		},
		{ cores, memory: MEMORY },
	);
	const p = await ctx.newPage();
	p.on("pageerror", (e) => console.log("pageerror", e.message));
	const out = { cores: cores || "auto" };
	const ready = () =>
		p.waitForFunction(
			() =>
				/750 × 1050.*rendered in/.test(
					document.querySelector(".status .status-text")?.textContent ?? "",
				),
			null,
			{ timeout: 120000 },
		);
	await p.goto(base);
	await p.waitForFunction(() =>
		/rendered in/.test(document.querySelector(".status")?.textContent ?? ""),
	);
	await p.click(".project-btn");
	const chooser = p.waitForEvent("filechooser");
	await p
		.locator('.menu [role=menuitem]:has-text("Open project file")')
		.click();
	await (await chooser).setFiles(file);
	await p.waitForFunction(
		() => document.querySelector(".project-btn")?.textContent.includes("deck"),
		null,
		{ timeout: 60000 },
	);
	await ready();
	await p.waitForTimeout(1500);
	out.rssStart = rss(pid);
	const memory = async (key) => {
		const m = await p.evaluate(() => window.__memory());
		out[`${key}Workers`] = m.length;
		out[`${key}WasmMB`] = Math.round(m.reduce((a, x) => a + x, 0) / 2 ** 20);
		out[`${key}RssMB`] = rss(pid);
	};
	if (only.includes("click")) {
		// Pick cards while the grid fills, and time their preview.
		const waits = [];
		await p.keyboard.press("5");
		await p.waitForTimeout(300);
		for (let i = 0; i < 6; i++) {
			const n = await p.evaluate(() => {
				addEventListener(
					"pointerdown",
					() => (window.__down = performance.now()),
					{ capture: true, once: true },
				);
				return window.__main.length;
			});
			await p
				.locator("[data-testid=review-thumb]")
				.nth(3 + i)
				.click();
			const r = await p
				.waitForFunction((n) => window.__main[n], n, { timeout: 5000 })
				.then((h) => h.jsonValue())
				.catch(() => null);
			if (r) waits.push(r.end - (await p.evaluate(() => window.__down)));
			await p.waitForTimeout(350);
		}
		const mid = [...waits].sort((x, y) => x - y)[waits.length >> 1];
		out.clicks = waits.length;
		out.clickToPreviewMs = Math.round(mid ?? 0);
		out.clickToPreviewMaxMs = Math.round(Math.max(0, ...waits));
		await p.keyboard.press("2");
		await p.reload();
		await ready();
		await p.waitForTimeout(1500);
	}
	if (only.includes("fill")) {
		const full = () =>
			p.waitForFunction(
				() => {
					const t = [
						...document.querySelectorAll("[data-testid=review-thumb]"),
					].filter((e) => {
						const r = e.getBoundingClientRect();
						return r.bottom > 0 && r.top < innerHeight;
					});
					return (
						t.length > 5 &&
						t.every((e) => e.dataset.rendered === "true") &&
						t.length
					);
				},
				null,
				{ timeout: 180000, polling: 20 },
			);
		await p.evaluate(() => (window.__gap = 0));
		const t0 = Date.now();
		await p.keyboard.press("5");
		out.proxies = await (await full()).jsonValue();
		out.fillMs = Date.now() - t0;
		out.fillMaxFrameMs = Math.round(await p.evaluate(() => window.__gap));
		await memory("fill");
	}
	const sums = {};
	const digest = (d) =>
		createHash("sha256").update(d).digest("hex").slice(0, 16);
	const saved = async (act) => {
		const t0 = Date.now();
		const [dl] = await Promise.all([
			p.waitForEvent("download", { timeout: 600000 }),
			act(),
		]);
		const ms = Date.now() - t0;
		await dl.saveAs(`${file}.out`);
		return { ms, bytes: readFileSync(`${file}.out`) };
	};
	const close = async () => {
		await p.waitForTimeout(500);
		await p
			.locator(".progress button:has-text('Close')")
			.click({ timeout: 2000 })
			.catch(() => {});
	};
	if (only.includes("zip")) {
		const { ms, bytes } = await saved(() =>
			p.click('.exports button:has-text("ZIP")'),
		);
		out.zipMs = ms;
		await memory("zip");
		// The order of the files, and every file.
		sums.zip = digest(
			Object.entries(unzipSync(bytes))
				.map(([n, d]) => `${n}:${digest(d)}`)
				.join("\n"),
		);
		await close();
	}
	for (const kind of ["pdf", "sheet"]) {
		if (!only.includes(kind)) continue;
		await p.evaluate(
			(kind) =>
				localStorage.setItem(
					"yoshida.export",
					JSON.stringify({
						formats: [kind],
						scope: "design",
						pdfVector: false,
						sheetCols: 10,
						sheetRows: 7,
					}),
				),
			kind,
		);
		await p.reload();
		await ready();
		await p.waitForTimeout(800);
		await p.click('.exports button:has-text("Export")');
		await p.waitForTimeout(1500);
		const { ms, bytes } = await saved(() =>
			p.click('[role=dialog] button.primary:has-text("Export")'),
		);
		out[`${kind}Ms`] = ms;
		await memory(kind);
		sums[kind] =
			kind === "sheet" && bytes[0] === 0x50
				? digest(
						Object.entries(unzipSync(bytes))
							.map(([n, d]) => `${n}:${digest(d)}`)
							.join("\n"),
					)
				: digest(bytes);
		await close();
	}
	await b.close();
	await server.close();
	return { out, sums };
}

const zip = project();
// Playwright takes files over 50 MB as a path only.
const dir = mkdtempSync(join(tmpdir(), "yoshida-perf-"));
const file = join(dir, "deck.yoshida");
writeFileSync(file, zip);
console.log(
	`${CARDS} cards of 750 × 1050 px, ${ART} pictures, project of ${(zip.length / 2 ** 20).toFixed(1)} MB`,
);
let first = null;
let failed = 0;
for (const c of opt("cores", "1,2,4,0").split(",").map(Number)) {
	const { out, sums } = await run(c, file);
	console.log(JSON.stringify(out));
	first ??= sums;
	for (const [k, v] of Object.entries(sums))
		if (v !== first[k]) {
			failed++;
			console.log(`FAIL ${k} differs: ${v}, first ${first[k]}`);
		}
}
if (first) console.log("files", JSON.stringify(first));
rmSync(dir, { recursive: true });
process.exit(failed ? 1 : 0);
