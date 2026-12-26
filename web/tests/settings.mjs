// The user settings as stored text: defaults, unknown values, order; and
// the colour themes: what they tell apart must stay so with the colour
// blindness they are for, and be readable.
//
//   node --experimental-strip-types tests/settings.mjs
import { readFileSync } from "node:fs";
import { byGroup, labelOfSet, setTooltip } from "../src/lib/sets.ts";
import {
	ACCENT_TOKENS,
	defaultPrefs,
	PALETTES,
	readPrefs,
	withChroma,
} from "../src/lib/settings/prefs.ts";
import { layerTags, tagLabel } from "../src/lib/tags.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

ok("nothing stored: the defaults", same(readPrefs(null), defaultPrefs));
for (const bad of ["{", "null", "[]", "3", '{"quickExport":"png"}'])
	ok(`${bad}: the defaults`, same(readPrefs(bad), defaultPrefs));
const p = readPrefs(
	'{"quickExport":["pdf","nope","png"],"palette":"red-green","saturation":"x"}',
);
ok("known buttons, in their order", same(p.quickExport, ["png", "pdf"]));
ok("a colour theme is read", p.palette === "red-green");
for (const [old, now] of [
	["okabe-ito", "red-green"],
	["muted", "red-green"],
	["lightness", "lightness"],
	["constructor", "standard"],
])
	ok(
		`a stored palette "${old}" is now ${now}`,
		readPrefs(JSON.stringify({ palette: old })).palette === now,
	);
ok("an unknown value has its default", p.saturation === "full");
ok(
	"no buttons is a choice",
	readPrefs('{"quickExport":[]}').quickExport.length === 0,
);
ok(
	"chroma scales, the rest stays",
	withChroma("light-dark(#fff, #000)", 0.5) ===
		"oklch(from light-dark(#fff, #000) l calc(c * 0.5) h)",
);
ok("a tag's name", tagLabel("red", true) === "Red");
ok("in another palette", /^Colour 1 \("red"/.test(tagLabel("red", false)));

// ------------------------------------------------------------ the colour themes in app.css

const css = readFileSync(new URL("../src/app.css", import.meta.url), "utf8");
for (const t of ACCENT_TOKENS)
	ok(`--${t} is in app.css`, css.includes(`\t--${t}: `));

/** What a theme sets: name to [light, dark]. A later block wins, as in CSS. */
function theme(id) {
	const found = {};
	for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		const base = /(^|\s):root\s*(,|$)/.test(m[1]);
		if (!base && !m[1].includes(`[data-palette="${id}"]`)) continue;
		for (const [, name, value] of m[2].matchAll(/--([\w-]+):\s*([^;]+);/g)) {
			const hex = value.match(/#[0-9a-f]{6}/g);
			if (hex) found[name] = [hex[0], hex[1] ?? hex[0]];
		}
	}
	return found;
}
const linear = (hex) =>
	[1, 3, 5].map((i) => {
		const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	});
const times = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
// Machado, Oliveira and Fernandes 2009, severity 1.
const vision = {
	protanopia: [
		[0.152286, 1.052583, -0.204868],
		[0.114503, 0.786281, 0.099216],
		[-0.003882, -0.048116, 1.051998],
	],
	deuteranopia: [
		[0.367322, 0.860646, -0.227968],
		[0.280085, 0.672501, 0.047413],
		[-0.01182, 0.04294, 0.968881],
	],
	tritanopia: [
		[1.255528, -0.076749, -0.178779],
		[-0.078411, 0.930809, 0.147602],
		[0.004733, 0.691367, 0.3039],
	],
	// No colour at all: the luminance alone.
	achromatopsia: [0, 1, 2].map(() => [0.2126, 0.7152, 0.0722]),
	"full colour vision": [0, 1, 2].map((i) => [0, 1, 2].map((k) => +(i === k))),
};
const oklab = (rgb) => {
	const [l, m, s] = times(
		[
			[0.4122214708, 0.5363325363, 0.0514459929],
			[0.2119034982, 0.6806995451, 0.1073969566],
			[0.0883024619, 0.2817188376, 0.6299787005],
		],
		rgb.map((v) => Math.max(0, v)),
	).map(Math.cbrt);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	];
};
/** The smallest distance between two of the named colours, as seen. */
function closest(named, seen) {
	const labs = Object.entries(named).map(([n, c]) => [
		n,
		oklab(times(seen, linear(c))),
	]);
	let min = [9, ""];
	labs.forEach(([n, a], i) => {
		for (const [o, b] of labs.slice(0, i)) {
			const d = Math.hypot(...a.map((v, k) => v - b[k]));
			if (d < min[0]) min = [d, `${o}/${n}`];
		}
	});
	return min;
}
const contrast = (a, b) => {
	const [x, y] = [a, b].map(
		(c) => times(vision.achromatopsia, linear(c))[0] + 0.05,
	);
	return Math.max(x, y) / Math.min(x, y);
};
/** Whom each theme is for. */
const seenBy = {
	standard: ["full colour vision"],
	"red-green": ["protanopia", "deuteranopia", "full colour vision"],
	"blue-yellow": ["tritanopia", "full colour vision"],
	lightness: Object.keys(vision),
};
const tagNames = layerTags.map((t) => `tag-${t}`);
const group = (prefix) => ACCENT_TOKENS.filter((t) => t.startsWith(prefix));
/** Colours that must be told apart, and by how much (OKLab). */
const GROUPS = [
	["status text", ["err", "warn-text", "ok"], 0.07],
	["status fills", ["err", "warn", "ok"], 0.07],
	["tags", tagNames, 0.04],
	["file types", group("file-").filter((t) => t !== "file-component"), 0.04],
	["code", group("syn-").filter((t) => t !== "syn-hole"), 0.04],
];
ok(
	"every theme says whom it is for",
	same(
		Object.keys(seenBy),
		PALETTES.map((p) => p.id),
	),
);
for (const { id } of PALETTES) {
	const all = theme(id);
	for (const dark of [0, 1]) {
		const at = `${id} ${dark ? "dark" : "light"}`;
		const pick = (names) =>
			Object.fromEntries(names.map((n) => [n, all[n]?.[dark]]));
		ok(
			`${at}: every status and tag has a colour`,
			Object.values(pick(["err", "warn", "ok", ...tagNames])).every(Boolean),
		);
		for (const sight of seenBy[id])
			for (const [what, names, least] of GROUPS) {
				// The standard theme is as it always was; files and code by
				// lightness alone is more than the last theme says it does.
				if (id === "standard" && !what.startsWith("status")) continue;
				if (sight === "achromatopsia" && /file|code/.test(what)) continue;
				if (
					id === "lightness" &&
					/file|code/.test(what) &&
					sight === "tritanopia"
				)
					continue;
				const [d, pair] = closest(pick(names), vision[sight]);
				ok(
					`${at}: ${what} told apart with ${sight}`,
					d >= least,
					`${d.toFixed(3)} ${pair}`,
				);
			}
		for (const [front, back, least] of [
			...["err", "warn-text", "ok", ...group("syn-").slice(0, 6)].map((t) => [
				t,
				"bg",
				4.5,
			]),
			["on-status", "err", 4.5],
			["on-status", "ok", 4.5],
			["on-warn", "warn", 4.5],
			...group("file-")
				.filter((t) => t !== "file-component")
				.map((t) => [t, "bg", 3]),
		]) {
			const c = contrast(all[front][dark], all[back][dark]);
			ok(
				`${at}: --${front} on --${back} can be read`,
				c >= least,
				c.toFixed(2),
			);
		}
	}
}
// Why the themes are there: the standard colours do run together.
ok(
	"standard: error and warning run together with deuteranopia",
	closest(
		{
			err: theme("standard").err[0],
			"warn-text": theme("standard")["warn-text"][0],
		},
		vision.deuteranopia,
	)[0] < 0.04,
);

ok("set lists show titles unless chosen", readPrefs(null).setLabel === "title");
ok(
	"a set label choice is read",
	readPrefs('{"setLabel":"file"}').setLabel === "file",
);
const sets = [
	{
		name: "a",
		title: " Red monsters ",
		design: "designs/m.design.json",
		group: "x",
	},
	{ name: "b", title: "", design: "designs/m.design.json", group: "y" },
	{ name: "c", title: null, design: "designs/back.design.json", group: "x" },
];
const labels = (mode) => sets.map((x) => labelOfSet(x, sets, mode));
ok(
	"by title, else the name",
	same(labels("title"), ["Red monsters", "b", "c"]),
);
ok("by name", same(labels("name"), ["a", "b", "c"]));
ok(
	"by design file, shared designs told apart",
	same(labels("file"), ["m · a", "m · b", "back"]),
);
ok(
	"the tooltip names everything",
	setTooltip({ ...sets[0], cards_file: "cards/a.cards.json" }) ===
		"Red monsters (a)\nDesign: designs/m.design.json\nCards: cards/a.cards.json",
);
ok(
	"groups in order of first appearance",
	same(
		byGroup(sets).map((g) => [g.group, g.sets.map((x) => x.name)]),
		[
			["x", ["a", "c"]],
			["y", ["b"]],
		],
	),
);

if (failed) console.log(`${failed} failed`);
process.exit(failed ? 1 : 0);
