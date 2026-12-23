// The user settings as stored text: defaults, unknown values, order; and
// the palettes, which must stay told apart with colour blindness.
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
	'{"quickExport":["pdf","nope","png"],"palette":"okabe-ito","saturation":"x"}',
);
ok("known buttons, in their order", same(p.quickExport, ["png", "pdf"]));
ok("a palette is read", p.palette === "okabe-ito");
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

// ------------------------------------------------------------ the palettes in app.css

const css = readFileSync(new URL("../src/app.css", import.meta.url), "utf8");
for (const t of ACCENT_TOKENS)
	ok(`--${t} is in app.css`, css.includes(`\t--${t}: `));

/** The tag colours of a palette, for the light (0) or the dark (1) theme. */
function tags(id, dark) {
	const block = css
		.slice(css.indexOf(`[data-palette="${id}"] {`))
		.split("}")[0];
	return layerTags.map((t) => {
		const hex = [
			...(block.match(new RegExp(`--tag-${t}: (.*);`))?.[1] ?? "").matchAll(
				/#[0-9a-f]{6}/g,
			),
		].map((m) => m[0]);
		return hex[dark] ?? hex[0];
	});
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
/** The smallest distance between two of the colours, as seen. */
function closest(colours, seen) {
	const labs = colours.map((c) => oklab(times(seen, linear(c))));
	let min = [9, ""];
	labs.forEach((a, i) => {
		for (let j = 0; j < i; j++) {
			const d = Math.hypot(...a.map((v, k) => v - labs[j][k]));
			if (d < min[0]) min = [d, `${layerTags[j]}/${layerTags[i]}`];
		}
	});
	return min;
}
for (const { id } of PALETTES) {
	for (const dark of [0, 1]) {
		const list = tags(id, dark);
		ok(`${id}: every tag has a colour`, list.every(Boolean));
		if (id === "standard") continue;
		for (const [name, m] of Object.entries(vision)) {
			const [d, pair] = closest(list, m);
			ok(
				`${id} ${dark ? "dark" : "light"}: told apart with ${name}`,
				d > 0.04,
				`${d.toFixed(3)} ${pair}`,
			);
		}
	}
}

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
