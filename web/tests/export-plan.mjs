// Checks what the export dialog plans to write: file names, ZIP or single
// file, the summary line, stored settings, the scale and size of each design
// (by scale or by target dpi, within the pixel limit, with the trim size),
// the JPEG and WebP options (and the server fields they make) and the bleed
// test for crop marks.
//
//   node --experimental-strip-types tests/export-plan.mjs
import {
	cleanQuality,
	cleanSettings,
	defaultExportSettings,
	designHasBleed,
	designOutputs,
	dpiRange,
	estimateSizes,
	exportFileKey,
	exportFiles,
	exportLangs,
	fallbackSample,
	fitScale,
	followsDpi,
	formatDpi,
	formatEstimate,
	formatMm,
	formatScale,
	formatSize,
	hasBleed,
	placeFiles,
	planExport,
	planSummary,
	sampleScale,
	scaleFits,
	scaleFor,
	sizeBreakdown,
	spreadCards,
	withCardSizes,
} from "../src/lib/exportPlan.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};

const sets = [
	{ name: "number", label: "Number cards", ok: true, cards: ["7C", "8C"] },
	{ name: "court", label: "Court cards", ok: true, cards: ["KS"] },
	{ name: "broken", label: "Broken", ok: false, cards: ["x"] },
];
const plan = (scope, formats, current = "number", card = 1) =>
	planExport({ scope, formats }, "poker", sets, current, card);

let p = plan("card", ["jpeg"]);
ok(
	"one card in one format is one file",
	!p.zip && p.fileName === "8C.jpg",
	p.fileName,
);
ok(
	"its summary names the file",
	planSummary(p) === "1 file: 8C.jpg",
	planSummary(p),
);
p = plan("card", ["pdf"]);
ok("one card as PDF", !p.zip && p.fileName === "8C.pdf", p.fileName);
p = plan("design", ["pdf"]);
ok(
	"a design as PDF keeps today's name",
	!p.zip && p.fileName === "poker-number.pdf",
	p.fileName,
);
p = plan("design", ["png", "jpeg"]);
ok(
	"a design in two formats is a ZIP",
	p.zip && p.fileName === "poker-number.zip" && p.files === 4,
);
ok(
	"summary counts the files of each format",
	planSummary(p) === "4 files in poker-number.zip: 2 PNG, 2 JPEG",
	planSummary(p),
);
p = plan("design", ["jpeg", "png"]);
ok(
	"formats are counted in a fixed order",
	planSummary(p) === "4 files in poker-number.zip: 2 PNG, 2 JPEG",
	planSummary(p),
);
p = plan("design", ["png"]);
ok(
	"summary of one format names it",
	planSummary(p) === "2 PNG files in poker-number.zip",
	planSummary(p),
);
p = plan("all", ["png", "pdf"]);
ok(
	"all designs skip sets with errors",
	p.targets.length === 2 && p.skipped.join() === "Broken",
);
ok(
	"all designs: one PDF per design",
	p.files === 3 + 2 && p.fileName === "poker.zip",
	`${p.files}`,
);
ok(
	"all designs summary",
	planSummary(p) === "5 files in poker.zip: 3 PNG, 2 PDF",
	planSummary(p),
);
p = plan("design", ["png"], "broken");
ok(
	"a design with errors exports nothing",
	p.files === 0 && planSummary(p) === "Nothing to export.",
);

const c = cleanSettings({
	scale: 9,
	formats: ["gif", "webp"],
	jpegQuality: 300,
	pngDepth: 10,
	jpegBackground: "red",
});
ok(
	"stored settings are cleaned",
	c.scale === 1 &&
		c.formats.join() === "webp" &&
		c.jpegQuality === 100 &&
		c.pngDepth === 8 &&
		c.jpegBackground === "#ffffff",
);
ok(
	"garbage gives the defaults",
	JSON.stringify(cleanSettings("x")) === JSON.stringify(defaultExportSettings),
);

ok(
	"scale within the side limit",
	scaleFits({ w: 2500, h: 3500 }, 2) && !scaleFits({ w: 2500, h: 3500 }, 3),
);

const stored = cleanSettings({ scale: 2.5, dpi: 450, resolution: "dpi" });
ok(
	"in-between scales and a target dpi are kept",
	stored.scale === 2.5 && stored.dpi === 450 && stored.resolution === "dpi",
);
const bad = cleanSettings({ scale: 0.5, dpi: -3, resolution: "px" });
ok(
	"out of range ones give the defaults",
	bad.scale === 1 && bad.dpi === 300 && bad.resolution === "scale",
);

const byScale = { resolution: "scale", scale: 2, dpi: 600 };
const byDpi = { resolution: "dpi", scale: 1.5, dpi: 600 };
ok(
	"by scale every design gets the slider's scale",
	scaleFor(byScale, 300, false) === 2 && scaleFor(byScale, 0, false) === 2,
);
ok(
	"by dpi each design gets the dpi over its own; without a dpi, 1x",
	scaleFor(byDpi, 300, true) === 2 &&
		scaleFor(byDpi, 400, true) === 1.5 &&
		scaleFor(byDpi, 0, true) === 1,
);
ok(
	"the scale stays within 1 to 4",
	scaleFor({ ...byDpi, dpi: 100 }, 300, true) === 1 &&
		scaleFor({ ...byDpi, dpi: 3000 }, 300, true) === 4,
);
ok(
	"a target dpi is followed only with a design that has a dpi",
	followsDpi(byDpi, [{ w: 1, h: 1, dpi: 300 }]) &&
		!followsDpi(byDpi, [{ w: 1, h: 1, dpi: 0 }]) &&
		!followsDpi(byScale, [{ w: 1, h: 1, dpi: 300 }]),
);
const rangeOf = (...dpis) =>
	JSON.stringify(dpiRange(dpis.map((dpi) => ({ w: 1, h: 1, dpi }))));
ok(
	"dpi range: 1x to 4x, what every design reaches, else what any reaches",
	rangeOf(300, 300) === '{"min":300,"max":1200}' &&
		rangeOf(300, 150, 0) === '{"min":300,"max":600}' &&
		rangeOf(72, 600) === '{"min":72,"max":2400}' &&
		rangeOf(0) === "null",
	`${rangeOf(300, 150, 0)} ${rangeOf(72, 600)}`,
);

const mixed = [
	{
		name: "a",
		label: "A",
		ok: true,
		cards: ["1"],
		canvas: { w: 750, h: 1050, dpi: 300 },
	},
	{
		name: "b",
		label: "B",
		ok: true,
		cards: ["1"],
		canvas: { w: 3000, h: 1000, dpi: 400 },
	},
	{
		name: "c",
		label: "C",
		ok: true,
		cards: ["1"],
		canvas: { w: 600, h: 600, dpi: 0 },
	},
	{ name: "d", label: "D", ok: true, cards: ["1"], canvas: null },
];
const all = planExport({ scope: "all", formats: ["png"] }, "p", mixed, "a", 0);
let outs = designOutputs(all, mixed, byDpi);
ok(
	"design outputs at 600 dpi: own scales, sizes, dpi and print size",
	JSON.stringify(outs.map((o) => [o.scale, o.size, o.dpi])) ===
		JSON.stringify([
			[2, { w: 1500, h: 2100 }, 600],
			[1.5, { w: 4500, h: 1500 }, 600],
			[1, { w: 600, h: 600 }, 0],
			[1, null, 0],
		]) &&
		formatMm(outs[0].mm) === "63.5 × 88.9 mm" &&
		outs[2].mm === null &&
		outs[0].trim === null,
	JSON.stringify(outs.map((o) => [o.scale, o.size, o.dpi])),
);
outs = designOutputs(all, mixed, { ...byDpi, dpi: 5000 });
ok(
	"a target dpi beyond what the designs reach is kept within it",
	outs[0].dpi === 1200 && outs[1].dpi === 1200,
	`${outs[0].dpi} ${outs[1].dpi}`,
);
outs = designOutputs(all, mixed, { ...byScale, scale: 4 });
ok(
	"at 4x B is over the limit, an unknown canvas is not",
	outs.map((o) => o.fits).join() === "true,false,true,true",
	outs.map((o) => o.fits).join(),
);
const canvases = mixed.filter((x) => x.canvas).map((x) => x.canvas);
const board = { w: 4961, h: 3508, dpi: 300, bleed: 35 };
const quarter = (k) => Math.floor(k / 0.25 + 1e-9) * 0.25;
ok(
	"the highest scale that fits all: 2x for 4961 px, 3.25x for 3000 px",
	quarter(fitScale([board], false, 300)) === 2 &&
		quarter(fitScale(canvases, false, 300)) === 3.25 &&
		fitScale([{ w: 750, h: 1050, dpi: 300 }], false, 300) > 4,
);
const one = [{ name: "x", label: "X", ok: true, cards: ["1"], canvas: board }];
const fitsAt = (dpi) =>
	designOutputs(
		planExport({ scope: "all", formats: ["png"] }, "p", one, "x", 0),
		one,
		{ resolution: "dpi", scale: 1, dpi },
	)[0].fits;
const top = fitScale([board], true, 300) * 300;
ok(
	"by dpi: up to 604.7 dpi fits for 4961 px at 300 dpi; the slider stop is 600",
	fitsAt(604) &&
		!fitsAt(605) &&
		Math.abs(top - 604.7) < 0.05 &&
		quarter(top / 300) * 300 === 600,
	String(top),
);
ok(
	"by dpi, a design without a dpi (at 1x) does not limit the slider",
	fitScale([{ w: 5000, h: 100, dpi: 0 }], true, 300) ===
		Number.POSITIVE_INFINITY,
);
ok(
	"a design over the limit at 1x already is below 1",
	fitScale([{ w: 12000, h: 100, dpi: 0 }], false, 300) < 1 &&
		fitScale([{ w: 12000, h: 100, dpi: 300 }], true, 300) < 1,
);
ok(
	"by dpi the slider shows the design at refDpi: a 150 dpi one may go further",
	Math.abs(
		fitScale([board, { w: 1000, h: 1000, dpi: 150 }], true, 150) - 4.031,
	) < 0.001,
);
outs = designOutputs(
	planExport({ scope: "all", formats: ["png"] }, "p", one, "x", 0),
	one,
	byScale,
);
ok(
	"with a bleed: the printed size and the trim size inside it",
	formatMm(outs[0].mm) === "420 × 297 mm" &&
		formatMm(outs[0].trim) === "414.1 × 291.1 mm",
	`${formatMm(outs[0].mm)} ${formatMm(outs[0].trim)}`,
);
ok(
	"labels: scale, dpi",
	formatScale(2) === "2x" &&
		formatScale(10 / 3) === "3.33x" &&
		formatScale(1.25) === "1.25x" &&
		formatDpi(600) === "600" &&
		formatDpi(317.5) === "317.5",
);

ok(
	"bleed is found: above 0, or an expression",
	designHasBleed('{"canvas":{"bleed":12}}') &&
		!designHasBleed('{"canvas":{}}') &&
		!designHasBleed('{"canvas":{"bleed":0}}') &&
		!designHasBleed('{"canvas":{"bleed":"0"}}') &&
		!designHasBleed('{"canvas":{"bleed":null}}') &&
		hasBleed({ bleed: "3 * param.mm" }) &&
		hasBleed({ bleed: "12" }) &&
		!designHasBleed("{"),
);
ok(
	"typed qualities: clamped, else the fallback",
	cleanQuality(150, 90) === 100 &&
		cleanQuality(0, 90) === 1 &&
		cleanQuality(null, 90) === 90 &&
		cleanQuality(72.4, 90) === 72,
);

// Sheets: the cards of a design tiled into PNG files.
{
	const mod = await import("../src/lib/exportPlan.ts");
	const sets = [
		{
			name: "a",
			label: "A",
			ok: true,
			cards: Array.from({ length: 40 }, (_, i) => `c${i}`),
		},
		{ name: "b", label: "B", ok: true, cards: ["x", "y", "z"] },
	];
	const plan = (over) =>
		mod.planExport(
			{
				scope: "design",
				formats: ["sheet"],
				sheetCols: 10,
				sheetRows: 7,
				...over,
			},
			"game",
			sets,
			"a",
			0,
		);
	let pl = plan();
	ok(
		"sheet: one file for a design that fits",
		pl.sheet &&
			pl.sheets === 1 &&
			pl.files === 1 &&
			!pl.zip &&
			pl.fileName === "game-a.png" &&
			pl.imageFormats.length === 0,
	);
	pl = plan({ sheetCols: 5, sheetRows: 3 });
	ok(
		"sheet: 40 cards on 5 x 3 take three sheets in a zip",
		pl.sheets === 3 &&
			pl.zip &&
			pl.fileName === "game-a.zip" &&
			mod.planSummary(pl) === "3 Sheet files in game-a.zip",
		mod.planSummary(pl),
	);
	pl = plan({ scope: "all", formats: ["png", "sheet"] });
	ok(
		"sheet: with PNG and every design",
		pl.files === 43 + 2 &&
			mod.planSummary(pl) === "45 files in game.zip: 43 PNG, 2 Sheet",
		mod.planSummary(pl),
	);
	pl = mod.planExport(
		{ scope: "design", formats: ["sheet"] },
		"game",
		sets,
		"a",
		0,
	);
	ok("sheet: 10 x 7 without a grid", pl.sheets === 1);
	ok(
		"sheet: count",
		mod.sheetCount(0, 10, 7) === 0 &&
			mod.sheetCount(70, 10, 7) === 1 &&
			mod.sheetCount(71, 10, 7) === 2,
	);
	ok(
		"sheet: the size limits",
		mod.sheetProblem({ w: 750, h: 1050 }, 10, 7) === "" &&
			mod.sheetProblem(null, 100, 100) === "" &&
			mod.sheetProblem({ w: 2000, h: 2500 }, 10, 8) === "" &&
			/22500 x 1050 px; the limit is 20000/.test(
				mod.sheetProblem({ w: 750, h: 1050 }, 30, 1),
			),
	);
	const c = mod.cleanSettings({
		sheetCols: 0,
		sheetRows: 250,
		formats: ["sheet", "nope"],
	});
	ok(
		"sheet: stored grid is kept within 1 to 100",
		c.sheetCols === 1 &&
			c.sheetRows === 100 &&
			c.formats.join() === "sheet" &&
			mod.cleanSettings({}).sheetCols === 10 &&
			mod.cleanSettings({}).sheetRows === 7 &&
			mod.cleanGrid("x", 4) === 4 &&
			mod.cleanGrid(2.6, 4) === 3,
	);

	// JPEG and WebP sheets: the names and limits of `--sheet --jpg` / `--webp`.
	pl = plan({ sheetFormat: "jpeg" });
	ok(
		"sheet: a JPEG sheet is <project>-<set>.jpg",
		!pl.zip && pl.fileName === "game-a.jpg",
		pl.fileName,
	);
	pl = plan({ sheetFormat: "webp" });
	ok(
		"sheet: a WebP sheet is <project>-<set>.webp",
		!pl.zip && pl.fileName === "game-a.webp",
		pl.fileName,
	);
	// The files the core is asked to name: as many as the plan counts.
	const filesOf = (over) => {
		const st = { ...mod.defaultExportSettings, ...over };
		const q = mod.planExport(st, "game", sets, "a", 0);
		return {
			n: q.files,
			keys: mod.exportFiles(q, st, sets).map(mod.exportFileKey),
		};
	};
	let ef = filesOf({
		formats: ["sheet"],
		sheetCols: 5,
		sheetRows: 3,
		sheetFormat: "jpeg",
	});
	ok(
		"files: numbered sheets",
		ef.n === 3 && ef.keys.join() === "a||jpg|1,a||jpg|2,a||jpg|3",
		ef.keys.join(),
	);
	ef = filesOf({ scope: "all", formats: ["png", "webp", "pdf", "sheet"] });
	ok(
		"files: every format of every design",
		ef.keys.length === ef.n &&
			new Set(ef.keys).size === ef.n &&
			ef.keys.includes("b|2|webp|") &&
			ef.keys.includes("b||pdf|") &&
			ef.keys.includes("b||png|"),
		`${ef.keys.length} of ${ef.n}`,
	);
	ef = filesOf({
		scope: "all",
		formats: ["pdf", "sheet"],
		pdfLayout: "print",
		printBack: "b",
		sheetLast: "back",
		sheetBack: "b",
	});
	ok(
		"files: none for the backs",
		ef.keys.length === ef.n && ef.keys.every((k) => k.startsWith("a|")),
		ef.keys.join(),
	);
	ok(
		"sheet: a WebP sheet is at most 16383 px a side",
		mod.sheetProblem({ w: 750, h: 1050 }, 20, 1, "webp") === "" &&
			/the limit of WebP is 16383 px/.test(
				mod.sheetProblem({ w: 750, h: 1050 }, 22, 1, "webp"),
			) &&
			mod.sheetProblem({ w: 750, h: 1050 }, 22, 1, "jpeg") === "" &&
			mod.WEBP_MAX_SIDE === 16383,
	);
	const d = mod.cleanSettings({});
	ok(
		"settings: PNG sheets, quality 90 and no background to start with",
		d.sheetFormat === "png" &&
			d.sheetQuality === 90 &&
			d.sheetBackground === "" &&
			d.webpQuality === 90 &&
			d.webpBackground === "" &&
			d.jpegBackground === "#ffffff" &&
			!("webpLossless" in d),
	);
	const st = mod.cleanSettings({
		sheetFormat: "gif",
		sheetQuality: 0,
		sheetBackground: "#ABCDEF",
		webpBackground: "blue",
		jpegBackground: "",
	});
	ok(
		"settings: a stored sheet format, quality and backgrounds are cleaned",
		st.sheetFormat === "png" &&
			st.sheetQuality === 1 &&
			st.sheetBackground === "#abcdef" &&
			st.webpBackground === "" &&
			st.jpegBackground === "#ffffff",
		JSON.stringify([
			st.sheetFormat,
			st.sheetQuality,
			st.sheetBackground,
			st.webpBackground,
			st.jpegBackground,
		]),
	);
	ok(
		"settings: a WebP sheet and a WebP background are kept",
		mod.cleanSettings({ sheetFormat: "webp", webpBackground: "#102030" })
			.sheetFormat === "webp" &&
			mod.cleanSettings({ webpBackground: "#102030" }).webpBackground ===
				"#102030",
	);
	ok(
		"settings: the old Lossless switch is WebP quality 100",
		mod.cleanSettings({ webpLossless: true, webpQuality: 70 }).webpQuality ===
			100 &&
			mod.cleanSettings({ webpLossless: false, webpQuality: 70 })
				.webpQuality === 70,
	);
	ok(
		"colors: #rrggbb in lower case, or empty where allowed",
		mod.cleanColor("#FFAA00", "#ffffff") === "#ffaa00" &&
			mod.cleanColor("", "#ffffff") === "#ffffff" &&
			mod.cleanColor("", "#ffffff", true) === "" &&
			mod.cleanColor("#ffaa0080", "", true) === "" &&
			mod.cleanColor(12, "#000000") === "#000000",
	);
}

// JPEG and WebP options, and the fields of a server request (like --jpg,
// --webp, --quality and --background).
{
	const mod = await import("../src/lib/exportPlan.ts");
	const st = {
		...defaultExportSettings,
		jpegQuality: 80,
		jpegBackground: "#000000",
		webpQuality: 100,
		webpBackground: "",
		sheetFormat: "jpeg",
		sheetQuality: 70,
		sheetBackground: "",
	};
	const jpeg = mod.imageOptions(st, "jpeg");
	ok(
		"options: JPEG cards",
		jpeg.format === "jpeg" &&
			jpeg.quality === 80 &&
			jpeg.background === "#000000",
		JSON.stringify(jpeg),
	);
	ok(
		"options: JPEG fields",
		JSON.stringify(mod.lossyFields(jpeg)) ===
			'{"format":"jpg","quality":80,"background":"#000000"}',
		JSON.stringify(mod.lossyFields(jpeg)),
	);
	const webp = mod.imageOptions(st, "webp");
	ok(
		"options: WebP at 100 is lossless and keeps the transparency",
		mod.webpLossless(webp) &&
			JSON.stringify(mod.lossyFields(webp)) ===
				'{"format":"webp","quality":100}',
		JSON.stringify(mod.lossyFields(webp)),
	);
	ok(
		"options: WebP below 100 is lossy",
		!mod.webpLossless(mod.imageOptions({ ...st, webpQuality: 99 }, "webp")),
	);
	ok(
		"options: a WebP background is sent",
		mod.lossyFields(
			mod.imageOptions({ ...st, webpBackground: "#102030" }, "webp"),
		).background === "#102030",
	);
	const sheet = mod.lossyFields(mod.imageOptions(st, "sheet"));
	ok(
		"options: a JPEG sheet without a background is drawn over white",
		JSON.stringify(sheet) === '{"format":"jpg","quality":70}',
		JSON.stringify(sheet),
	);
	ok(
		"options: a PNG sheet has no quality",
		JSON.stringify(
			mod.lossyFields(mod.imageOptions({ ...st, sheetFormat: "png" }, "sheet")),
		) === '{"format":"png"}',
	);
	ok(
		"options: a WebP sheet",
		JSON.stringify(
			mod.lossyFields(
				mod.imageOptions(
					{ ...st, sheetFormat: "webp", sheetBackground: "#ffffff" },
					"sheet",
				),
			),
		) === '{"format":"webp","quality":70,"background":"#ffffff"}',
	);
	ok(
		"options: typed values out of range are cleaned",
		mod.imageOptions({ ...st, jpegQuality: 250, jpegBackground: "red" }, "jpeg")
			.quality === 100 &&
			mod.imageOptions(
				{ ...st, jpegQuality: 250, jpegBackground: "red" },
				"jpeg",
			).background === "#ffffff" &&
			mod.imageOptions({ ...st, sheetQuality: null }, "sheet").quality === 90,
	);
	const fbSheet = (f, q) =>
		fallbackSample("sheet", 1000, 1000, {
			...defaultExportSettings,
			sheetFormat: f,
			sheetQuality: q,
		}).bytes;
	ok(
		"fallback: a JPEG sheet is smaller than a PNG sheet",
		fbSheet("jpeg", 90) < fbSheet("png", 90) &&
			fbSheet("jpeg", 50) < fbSheet("jpeg", 90),
	);
	ok(
		"fallback: a lossless WebP is larger than a lossy one",
		fallbackSample("webp", 100, 100, {
			...defaultExportSettings,
			webpQuality: 100,
		}).bytes >
			fallbackSample("webp", 100, 100, {
				...defaultExportSettings,
				webpQuality: 90,
			}).bytes,
	);
}

// Sheets with a kept last cell (--sheet-last): blank, back or a card of the set.
{
	const mod = await import("../src/lib/exportPlan.ts");
	const sets = [
		{
			name: "numbers",
			label: "Numbers",
			ok: true,
			cards: Array.from({ length: 40 }, (_, i) => `n${i}`),
			sheet: { cols: 10, rows: 7, last: "back" },
			back: "back",
		},
		{ name: "back", label: "Back", ok: true, cards: ["red", "blue"] },
		{ name: "empty", label: "Empty", ok: true, cards: [] },
		{ name: "broken", label: "Broken", ok: false, cards: ["x"] },
	];
	const plan = (over, current = "numbers", card = 0) =>
		mod.planExport(
			{
				scope: "design",
				formats: ["sheet"],
				sheetCols: 10,
				sheetRows: 7,
				...over,
			},
			"poker",
			sets,
			current,
			card,
		);
	let pl = plan({ sheetLast: "back", sheetBack: "back" });
	ok(
		"last: 40 cards and the back fit one 10 x 7 sheet",
		pl.sheets === 1 &&
			pl.files === 1 &&
			pl.fileName === "poker-numbers.png" &&
			pl.sheetIssue === "",
		JSON.stringify(pl),
	);
	pl = plan({ sheetCols: 5, sheetRows: 2, sheetLast: "blank" });
	ok(
		"last: blank keeps a cell, 9 cards a sheet: 40 cards take five",
		pl.sheets === 5 &&
			mod.planSummary(pl) === "5 Sheet files in poker-numbers.zip",
		mod.planSummary(pl),
	);
	pl = plan({ sheetCols: 5, sheetRows: 2 });
	ok("last: none fills every cell: four sheets", pl.sheets === 4);
	pl = plan({ sheetCols: 3, sheetRows: 3, sheetLast: "card:n0" });
	ok(
		"last: card:ID leaves the card out of the fronts: 39 on 8 a sheet",
		pl.sheets === 5 && pl.sheetIssue === "",
		JSON.stringify(pl.sheets),
	);
	ok(
		"last: 1 x 1 with a kept cell is refused",
		/1 x 1/.test(
			plan({ sheetCols: 1, sheetRows: 1, sheetLast: "blank" }).sheetIssue,
		),
	);
	ok(
		"last: 1 x 1 without is fine",
		plan({ sheetCols: 1, sheetRows: 1 }).sheetIssue === "" &&
			plan({ sheetCols: 1, sheetRows: 1 }).sheets === 40,
	);
	ok(
		"last: back needs a back",
		/choose the back/.test(
			plan({ sheetLast: "back", sheetBack: "" }).sheetIssue,
		),
	);
	ok(
		"last: an unknown back set",
		/'nope' is not a design/.test(
			plan({ sheetLast: "back", sheetBack: "nope" }).sheetIssue,
		),
	);
	ok(
		"last: an unknown back card",
		/Back has no card 'green'/.test(
			plan({ sheetLast: "back", sheetBack: "back:green" }).sheetIssue,
		),
	);
	ok(
		"last: a back without cards",
		/Empty has no cards/.test(
			plan({ sheetLast: "back", sheetBack: "empty" }).sheetIssue,
		),
	);
	ok(
		"last: a back with errors",
		/Broken has errors/.test(
			plan({ sheetLast: "back", sheetBack: "broken" }).sheetIssue,
		),
	);
	ok(
		"last: an unknown card:ID",
		/Numbers has no card 'zz'/.test(plan({ sheetLast: "card:zz" }).sheetIssue),
	);
	ok(
		"last: a known back card",
		plan({ sheetLast: "back", sheetBack: "back:blue" }).sheetIssue === "",
	);
	pl = plan({ scope: "all", sheetLast: "back", sheetBack: "back" });
	ok(
		"last: the back design gets no sheets of its own",
		pl.noSheet.join() === "back" &&
			pl.sheets === 1 &&
			pl.files === 1 &&
			pl.fileName === "poker-numbers.png",
		JSON.stringify(pl),
	);
	pl = plan({ scope: "all", sheetLast: "back", sheetBack: "back" }, "back");
	ok(
		"last: every design from the back's view too",
		pl.noSheet.join() === "back" && pl.sheets === 1,
	);
	pl = plan({ sheetLast: "back", sheetBack: "back" }, "back");
	ok(
		"last: the back design alone is drawn",
		pl.noSheet.length === 0 && pl.sheets === 1,
	);
	pl = plan({ scope: "all", sheetLast: "card:n0" });
	ok(
		"last: card:ID in every design needs the card in each",
		/Back has no card 'n0'/.test(pl.sheetIssue),
		pl.sheetIssue,
	);
	ok(
		"last: the card itself alone gives no sheet",
		plan({ scope: "card", sheetLast: "card:n0" }).sheets === 0,
	);
	ok(
		"last: settings keep a valid last and back",
		mod.cleanSettings({ sheetLast: "card:a", sheetBack: " back:blue " })
			.sheetLast === "card:a" &&
			mod.cleanSettings({ sheetBack: " back:blue " }).sheetBack ===
				"back:blue" &&
			mod.cleanSettings({ sheetLast: "card:" }).sheetLast === "none" &&
			mod.cleanSettings({ sheetLast: "Back" }).sheetLast === "none" &&
			mod.cleanSettings({}).sheetBack === "",
	);
	ok(
		"sheetCount with a kept cell",
		mod.sheetCount(69, 10, 7, true) === 1 &&
			mod.sheetCount(70, 10, 7, true) === 2 &&
			mod.sheetCount(5, 1, 1, true) === 0 &&
			mod.sheetCount(5, 1, 1) === 5,
	);
	ok(
		"parseBack",
		JSON.stringify(mod.parseBack("back")) === '{"set":"back","card":""}' &&
			JSON.stringify(mod.parseBack("back:a:b")) ===
				'{"set":"back","card":"a:b"}' &&
			mod.parseBack("") === null &&
			mod.parseBack(":a") === null &&
			mod.parseBack("a:") === null,
	);
	ok(
		"resolveBack",
		JSON.stringify(mod.resolveBack("back", sets)) ===
			'{"set":"back","card":0}' &&
			JSON.stringify(mod.resolveBack("back:blue", sets)) ===
				'{"set":"back","card":1}' &&
			mod.resolveBack("back:green", sets) === null &&
			mod.resolveBack("empty", sets) === null,
	);
	// The slots each sheet gets, as core/sheetplan.zig places them.
	let sp = mod.planSheets(
		[0, 1, 2, 3, 4],
		["a", "b", "c", "d", "e"],
		2,
		2,
		"back",
	);
	ok(
		"planSheets: back, three fronts a sheet, last cell 3",
		JSON.stringify(sp.sheets) === "[[0,1,2],[3,4]]" &&
			sp.per === 3 &&
			sp.lastSlot === 3 &&
			sp.reserved === -1,
		JSON.stringify(sp),
	);
	sp = mod.planSheets(
		[0, 1, 2, 3, 4],
		["a", "b", "c", "d", "e"],
		2,
		2,
		"card:b",
	);
	ok(
		"planSheets: card:ID is skipped and reserved",
		JSON.stringify(sp.sheets) === "[[0,2,3],[4]]" && sp.reserved === 1,
		JSON.stringify(sp),
	);
	sp = mod.planSheets([0, 1, 2, 3, 4], ["a", "b", "c", "d", "e"], 2, 2, "none");
	ok(
		"planSheets: none fills every cell",
		JSON.stringify(sp.sheets) === "[[0,1,2,3],[4]]",
	);
	sp = mod.planSheets([0, 1], ["a", "b"], 1, 1, "blank");
	ok(
		"planSheets: 1 x 1 with a kept cell has no room",
		sp.sheets.length === 0 && sp.per === 0,
	);
	const est = mod.estimateSizes(
		plan({ scope: "all", sheetLast: "back", sheetBack: "back" }),
		[
			{ set: "numbers", size: { w: 100, h: 100 } },
			{ set: "back", size: { w: 100, h: 100 } },
		],
		{ sheet: { bytes: 1000, w: 100, h: 100 } },
	);
	ok(
		"estimate: the back design's cards are not counted as sheets",
		est.perFormat.sheet === 40000,
		JSON.stringify(est),
	);
}

// The side limit follows the server's canvas limit (YOSHIDA_MAX_CANVAS).
{
	const mod = await import("../src/lib/exportPlan.ts");
	ok(
		"side limit: 10000 by default",
		mod.MAX_SIDE === 10000 && !mod.scaleFits({ w: 6000, h: 100 }, 2),
	);
	mod.setMaxSide(undefined);
	mod.setMaxSide("big");
	mod.setMaxSide(0);
	ok("side limit: nonsense keeps it", mod.MAX_SIDE === 10000);
	mod.setMaxSide(20000);
	ok(
		"side limit: raised",
		mod.MAX_SIDE === 20000 &&
			mod.scaleFits({ w: 6000, h: 100 }, 2) &&
			!mod.scaleFits({ w: 6000, h: 100 }, 4),
	);
	mod.setMaxSide(null);
	ok("side limit: unlimited is the core's ceiling", mod.MAX_SIDE === 65535);
	mod.setMaxSide(10000);
}

// The PDF print layout: paper, the request for the core, the grid and the backs.
{
	const mod = await import("../src/lib/exportPlan.ts");
	const d = mod.defaultExportSettings;
	ok(
		"print: off by default",
		d.pdfLayout === "card" &&
			d.paper === "a4" &&
			d.printBack === "" &&
			d.duplex === "long",
	);
	const a4 = mod.paperSize(d);
	const land = mod.paperSize({ ...d, paper: "letter", landscape: true });
	const custom = mod.paperSize({
		...d,
		paper: "custom",
		paperW: 330,
		paperH: 482.6,
	});
	ok(
		"print: paper sizes",
		a4.w === 210 &&
			a4.h === 297 &&
			land.w === 279.4 &&
			land.h === 215.9 &&
			custom.w === 330 &&
			custom.h === 482.6,
	);
	const req = mod.printRequest(
		{ ...d, landscape: true, printGap: 3, duplex: "short" },
		true,
	);
	ok(
		"print: request",
		req.page === "a4-landscape" &&
			req.gap === 3 &&
			req.margin === 5 &&
			req.crop_marks &&
			req.duplex === "short",
	);
	ok(
		"print: custom request",
		mod.printRequest(
			{ ...d, paper: "custom", paperW: 100, paperH: 150.5 },
			false,
		).page === "100x150.5",
	);
	const poker = { w: 63.5, h: 88.9 };
	const g = mod.printGrid(a4, poker, 0, 5);
	const gl = mod.printGrid(
		mod.paperSize({ ...d, paper: "letter", landscape: true }),
		poker,
		0,
		5,
	);
	ok(
		"print: grid as the core lays it out",
		g.cols === 3 && g.rows === 3 && gl.cols === 4 && gl.rows === 2,
	);
	ok(
		"print: a gap can cost a column",
		mod.printGrid(a4, poker, 5, 5).cols === 2 &&
			mod.printGrid(a4, poker, 4, 5).cols === 3,
	);
	ok(
		"print: a card that does not fit",
		mod.printGrid({ w: 50, h: 50 }, poker, 0, 5).cols === 0 &&
			mod.printGrid(a4, poker, 0, 75).rows === 0,
	);
	// Every paper changes the page, the request and the grid (the summary follows).
	const sz = (paper, landscape = false) =>
		mod.paperSize({ ...d, paper, landscape });
	ok(
		"print: more papers",
		sz("a3").h === 420 &&
			sz("a5").w === 148 &&
			sz("a6").h === 148 &&
			sz("legal").h === 355.6 &&
			sz("tabloid").w === 279.4 &&
			sz("tabloid", true).w === 431.8,
	);
	ok(
		"print: paper requests",
		["a3", "a5", "a6", "legal", "tabloid"].every(
			(p) =>
				mod.printRequest({ ...d, paper: p, landscape: true }, false).page ===
				`${p}-landscape`,
		),
	);
	ok(
		"print: every option is a paper",
		mod.PAPER_OPTIONS.every((o) => o.value === "custom" || sz(o.value).w > 0),
	);
	const grid = (paper, over = {}) =>
		mod.printGrid(mod.paperSize({ ...d, paper, ...over }), poker, 0, 5);
	ok(
		"print: the grid follows the paper",
		grid("a3").cols === 4 &&
			grid("a3").rows === 4 &&
			grid("a5").cols === 2 &&
			grid("a6").cols === 1 &&
			grid("tabloid", { landscape: true }).cols === 6,
	);
	const pset = [
		{
			name: "p",
			label: "P",
			ok: true,
			cards: ["a"],
			canvas: { w: 750, h: 1050, bleed: 0, dpi: 300 },
		},
	];
	const tg = [{ set: "p", cards: [0] }];
	const sum = (over) => mod.printSummary({ ...d, ...over }, pset, tg);
	ok(
		"print: summary has the printed size and the count",
		sum({}).text === "Cards print at 63.5 × 88.9 mm, 3 × 3 a page" &&
			sum({}).note.includes("100%"),
	);
	ok(
		"print: summary follows paper, orientation, size, margin and gap",
		sum({ paper: "a3" }).text.endsWith("4 × 4 a page") &&
			sum({ landscape: true }).text.endsWith("4 × 2 a page") &&
			sum({ paper: "custom", paperW: 100, paperH: 100 }).text.endsWith(
				"1 × 1 a page",
			) &&
			sum({ printMargin: 40 }).text.endsWith("2 × 2 a page") &&
			sum({ printGap: 5 }).text.endsWith("2 × 3 a page"),
	);
	ok(
		"print: summary says a card does not fit",
		sum({ paper: "custom", paperW: 60, paperH: 60 }).problem.includes(
			"does not fit",
		) && sum({ paper: "custom", paperW: 60, paperH: 60 }).text === "",
	);
	const c = mod.cleanSettings({
		pdfLayout: "print",
		paper: "foolscap",
		paperW: 5,
		paperH: 9999,
		printGap: -1,
		printMargin: 7.25,
		printBack: "back",
		duplex: "sideways",
	});
	ok(
		"print: stored settings are cleaned",
		c.pdfLayout === "print" &&
			c.paper === "a4" &&
			c.paperW === 20 &&
			c.paperH === 2000 &&
			c.printGap === 0 &&
			c.printMargin === 7.3 &&
			c.printBack === "back" &&
			c.duplex === "long",
	);
	// The back set gets no PDF of its own, unless it is all that is exported.
	const deck = [
		{ name: "numbers", label: "Numbers", ok: true, cards: ["AS", "2S"] },
		{ name: "back", label: "Back", ok: true, cards: ["back"] },
	];
	const all = mod.planExport(
		{ scope: "all", formats: ["pdf"], pdfLayout: "print", printBack: "back" },
		"poker",
		deck,
		"numbers",
		0,
	);
	ok(
		"print: no PDF of the backs",
		all.noPdf.join() === "back" &&
			all.files === 1 &&
			!all.zip &&
			all.fileName === "poker-numbers.pdf",
		JSON.stringify(all),
	);
	const withPng = mod.planExport(
		{
			scope: "all",
			formats: ["png", "pdf"],
			pdfLayout: "print",
			printBack: "back",
		},
		"poker",
		deck,
		"numbers",
		0,
	);
	ok(
		"print: the backs still get their PNG",
		withPng.files === 4 &&
			mod.planSummary(withPng) === "4 files in poker.zip: 3 PNG, 1 PDF",
		mod.planSummary(withPng),
	);
	const only = mod.planExport(
		{
			scope: "design",
			formats: ["pdf"],
			pdfLayout: "print",
			printBack: "back",
		},
		"poker",
		deck,
		"back",
		0,
	);
	ok(
		"print: the back design alone",
		only.noPdf.length === 0 && only.files === 1,
	);
	const plain = mod.planExport(
		{ scope: "all", formats: ["pdf"], pdfLayout: "card", printBack: "back" },
		"poker",
		deck,
		"numbers",
		0,
	);
	ok(
		"print: a card a page prints every design",
		plain.noPdf.length === 0 && plain.files === 2,
	);
}

{
	const base = { w: 750, h: 1050, dpi: 300, bleed: 36 };
	const same = withCardSizes(base, [{}, { canvas: { dpi: 600 } }]);
	ok(
		"card sizes: none set keeps the canvas",
		same.w === 750 && same.h === 1050 && same.dpi === 300 && same.bleed === 36,
	);
	const grown = withCardSizes(base, [
		{ canvas: { width: 1000 } },
		{ canvas: { height: 400 } },
		{ canvas: { width: 100, height: 1200 } },
	]);
	ok(
		"card sizes: the largest card in each direction",
		grown.w === 1000 && grown.h === 1200 && grown.dpi === 300,
	);
	const small = withCardSizes(base, [{ canvas: { width: 100, height: 100 } }]);
	ok(
		"card sizes: smaller cards do not shrink it",
		small.w === 750 && small.h === 1050,
	);
}

{
	ok(
		"size: bytes",
		formatSize(0) === "0 B" &&
			formatSize(812) === "812 B" &&
			formatSize(999) === "999 B",
	);
	ok(
		"size: KB",
		formatSize(1000) === "1.0 KB" &&
			formatSize(4300) === "4.2 KB" &&
			formatSize(49152) === "48 KB",
	);
	ok(
		"size: MB",
		formatSize(1.2 * 1048576) === "1.2 MB" &&
			formatSize(48 * 1048576) === "48 MB" &&
			formatSize(1020 * 1024) === "1.0 MB",
	);
	ok(
		"size: GB",
		formatSize(3.45 * 1073741824) === "3.45 GB" &&
			formatSize(12.34 * 1073741824) === "12.3 GB" &&
			formatSize(150 * 1073741824) === "150 GB",
	);
	ok("size: estimate sign", formatEstimate(48 * 1048576) === "≈\u00a048 MB");

	const sz = (set, w, h) => ({ set, size: { w, h } });
	const p = (formats, scope = "design", cur = "number") =>
		planExport({ scope, formats }, "poker", sets, cur, 0);
	const one = p(["png"]);
	// 2 cards of a 100 x 100 sample of 10 000 bytes, shown at 200 x 200: 4x the pixels.
	const e1 = estimateSizes(one, [sz("number", 200, 200)], {
		png: { bytes: 10000, w: 100, h: 100 },
	});
	ok(
		"estimate: png scales with pixels and cards",
		e1.perFormat.png === 80000 &&
			e1.missing.length === 0 &&
			e1.total === 80000 + 2 * 120 + 22,
		JSON.stringify(e1),
	);
	const single = planExport(
		{ scope: "card", formats: ["png"] },
		"poker",
		sets,
		"number",
		0,
	);
	ok(
		"estimate: one file has no zip headers",
		estimateSizes(single, [sz("number", 100, 100)], {
			png: { bytes: 5000, w: 100, h: 100 },
		}).total === 5000,
	);
	const all = p(["png", "svg"], "all");
	const e2 = estimateSizes(
		all,
		[sz("number", 100, 100), sz("court", 200, 100)],
		{
			png: { bytes: 1000, w: 100, h: 100 },
			svg: { bytes: 300, w: 100, h: 100 },
		},
	);
	ok(
		"estimate: each design at its own size",
		e2.perFormat.png === 1000 * 2 + 2000 * 1 && e2.perFormat.svg === 900,
		JSON.stringify(e2),
	);
	ok(
		"estimate: missing sample is left out",
		estimateSizes(all, [sz("number", 100, 100), sz("court", 100, 100)], {
			svg: { bytes: 300, w: 1, h: 1 },
		}).missing.join() === "png",
	);
	ok(
		"estimate: unknown size leaves a raster out",
		estimateSizes(one, [{ set: "number", size: null }], {
			png: { bytes: 1, w: 1, h: 1 },
		}).missing.join() === "png",
	);
	const pdf = p(["pdf"]);
	const v = estimateSizes(pdf, [sz("number", 100, 100)], {
		pdf: { bytes: 50000, w: 100, h: 100, more: 60000 },
	});
	ok(
		"estimate: vector pdf is a first page plus what each adds",
		v.perFormat.pdf === 50000 + 10000,
		JSON.stringify(v),
	);
	const v3 = estimateSizes(
		planExport({ scope: "all", formats: ["pdf"] }, "poker", sets, "number", 0),
		[sz("number", 1, 1), sz("court", 1, 1)],
		{ pdf: { bytes: 50000, w: 1, h: 1, more: 60000 } },
	);
	ok(
		"estimate: a pdf for each design",
		v3.perFormat.pdf === 60000 + 50000,
		JSON.stringify(v3),
	);
	const img = estimateSizes(pdf, [sz("number", 200, 100)], {
		pdf: { bytes: 1000, w: 100, h: 100, pixels: true },
	});
	ok(
		"estimate: image pdf scales with pixels",
		img.perFormat.pdf === 4000,
		JSON.stringify(img),
	);
	const sheet = planExport(
		{ scope: "design", formats: ["sheet"], sheetCols: 2, sheetRows: 2 },
		"poker",
		sets,
		"number",
		0,
	);
	ok(
		"estimate: sheet is the cards' pixels",
		estimateSizes(sheet, [sz("number", 100, 100)], {
			sheet: { bytes: 1000, w: 100, h: 100 },
		}).perFormat.sheet === 2000,
	);
	const v5 = estimateSizes(pdf, [sz("number", 1, 1)], {
		pdf: { bytes: 50000, w: 1, h: 1, more: 70000, pages: 3 },
	});
	ok(
		"estimate: pdf pages added by the sample's pages",
		v5.perFormat.pdf === 60000,
		JSON.stringify(v5),
	);
	ok(
		"spread: cards over the design",
		spreadCards(40).join() === "6,20,33" &&
			spreadCards(2).join() === "0,1" &&
			spreadCards(1).join() === "0" &&
			spreadCards(0).length === 0,
	);
	ok(
		"estimate: breakdown in the dialog's order",
		sizeBreakdown({ jpeg: 8.2 * 1048576, png: 30 * 1048576 }) ===
			"PNG 30 MB · JPEG 8.2 MB",
	);
	ok(
		"sample scale: small cards at the export's scale",
		sampleScale({ w: 750, h: 1050 }, 2) === 2,
	);
	const k = sampleScale({ w: 3000, h: 4200 }, 4);
	ok(
		"sample scale: capped near 3 megapixels",
		k < 4 && Math.abs(3000 * 4200 * (k / 4) ** 2 - 3_000_000) < 1,
		String(k),
	);
	const fb = fallbackSample("jpeg", 1000, 1000, {
		...defaultExportSettings,
		jpegQuality: 90,
	});
	ok(
		"fallback: jpeg by quality",
		fb.bytes > 100000 &&
			fb.bytes < 1000000 &&
			fallbackSample("jpeg", 1000, 1000, {
				...defaultExportSettings,
				jpegQuality: 30,
			}).bytes < fb.bytes,
	);
	ok(
		"fallback: 16 bit png is bigger",
		fallbackSample("png", 100, 100, { ...defaultExportSettings, pngDepth: 16 })
			.bytes >
			fallbackSample("png", 100, 100, { ...defaultExportSettings, pngDepth: 8 })
				.bytes,
	);
}

// ------------------------------------------------------------ languages
{
	const langs = { source: "de", targets: ["en", "fr"] };
	const inLangs = (l, scope = "design", formats = ["png"], more = {}) =>
		planExport(
			{ scope, formats, langs: l, ...more },
			"poker",
			sets,
			"number",
			1,
			langs,
		);
	ok(
		"languages: source alone is the export without languages",
		exportLangs(["de"], langs).length === 0 &&
			exportLangs([], langs).length === 0 &&
			exportLangs(["en"], null).length === 0 &&
			exportLangs(["xx"], langs).length === 0,
	);
	ok(
		"languages: all, the source first",
		exportLangs(["*"], langs).join() === "de,en,fr" &&
			exportLangs(["fr", "de"], langs).join() === "de,fr",
	);
	let q = inLangs([]);
	ok(
		"languages: source names nothing",
		q.fileName === "poker-number.zip" &&
			q.targets.length === 1 &&
			q.targets[0].lang === undefined,
	);
	q = inLangs(["en"]);
	ok(
		"languages: one is in the name",
		q.fileName === "poker-number-en.zip" &&
			q.files === 2 &&
			q.targets[0].lang === "en",
		JSON.stringify(q),
	);
	q = inLangs(["en"], "card");
	ok("languages: one card", !q.zip && q.fileName === "8C-en.png", q.fileName);
	q = inLangs(["*"], "card");
	ok(
		"languages: one card in all is a ZIP",
		q.zip && q.files === 3 && q.fileName === "poker-number.zip",
	);
	q = inLangs(["*"], "all", ["png", "pdf", "sheet"]);
	ok(
		"languages: every file once per language",
		q.cards === 9 && q.files === 9 + 6 + 6,
		JSON.stringify(q),
	);
	ok(
		"languages: summary",
		planSummary(q).endsWith(", in de, en, fr"),
		planSummary(q),
	);
	const st = { ...defaultExportSettings };
	const list = exportFiles(q, st, sets);
	ok(
		"languages: files and keys",
		list.length === q.files &&
			new Set(list.map(exportFileKey)).size === q.files,
	);
	ok(
		"languages: a design has one size",
		designOutputs(q, sets, st).length === 2,
	);
	q = inLangs(["en", "fr"], "all", ["pdf"], {
		pdfLayout: "print",
		printBack: "court",
	});
	ok(
		"languages: no PDF of the backs in any",
		q.files === 2 && exportFiles(q, st, sets).every((f) => f.set === "number"),
		JSON.stringify(q),
	);
	ok(
		"languages: settings",
		cleanSettings({ langs: ["en", 3, "", "en"] }).langs.join() === "en" &&
			cleanSettings({}).langs.length === 0,
	);
	const out = {};
	placeFiles(out, { "number/8C.png": 1 }, new Set(["en/number/8C.png"]), "en");
	placeFiles(out, { "en_8C.png": 2 }, new Set(["en_8C.png"]), "en");
	placeFiles(out, { "number/8C.png": 3 }, new Set(["number/8C.png"]));
	ok(
		"languages: a server's files get the folder",
		JSON.stringify(out) ===
			'{"en/number/8C.png":1,"en_8C.png":2,"number/8C.png":3}',
		JSON.stringify(out),
	);
	const both = {};
	const paths = new Set(["en/a.png", "en/en/a.png", "de/en/a.png"]);
	placeFiles(both, { "a.png": 1 }, paths, "en");
	placeFiles(both, { "en/a.png": 2 }, paths, "en");
	ok(
		"languages: also with a set named like a language",
		JSON.stringify(both) === '{"en/a.png":1,"en/en/a.png":2}',
		JSON.stringify(both),
	);
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
