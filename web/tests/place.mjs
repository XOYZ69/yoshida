// Checks the editor's URL hash (src/lib/place.ts).
//
//   node --experimental-strip-types tests/place.mjs
import { hashToPlace, placeToHash, STAGES } from "../src/lib/place.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const same = (a, b) =>
	["stage", "set", "card", "layer", "host"].every((k) => a[k] === b[k]);
const round = (p) => {
	const hash = placeToHash(p);
	const back = hashToPlace(hash);
	ok(`round trip ${hash}`, same(p, back), JSON.stringify(back));
};

for (const stage of STAGES) round({ stage });
round({
	stage: "design",
	set: "base-project",
	card: "BAS-092",
	layer: "band_name",
});
round({
	stage: "data",
	set: "a/b ?#&=%",
	card: "#/?&=% ü 漢 🎴",
	layer: "x\n&layer=y",
});
round({ stage: "data", card: "1" });
round({ stage: "review", set: "s" });
round({ stage: "design", layer: "l" });
round({ stage: "design", set: "..", card: "." });

ok(
	"the form of the design doc",
	placeToHash({ stage: "design", set: "s", card: "c", layer: "l" }) ===
		"#/design/s/c?layer=l",
);
round({
	stage: "design",
	set: "component:components/tag row.component.json",
	card: "BAS-092",
	host: "base & project",
	layer: "tag_disc",
});
ok(
	"a component in a host",
	placeToHash({
		stage: "design",
		set: "component:c.json",
		card: "1",
		host: "h",
		layer: "l",
	}) === "#/design/component%3Ac.json/1?host=h&layer=l",
);
ok("the # is optional", hashToPlace("/data/s").set === "s");
ok(
	"unknown query keys are ignored",
	same(hashToPlace("#/data/s/c?mode=x&layer=l"), {
		stage: "data",
		set: "s",
		card: "c",
		layer: "l",
	}),
);
ok(
	"the language of the Translate stage",
	placeToHash({ stage: "translate", set: "s", card: "c", lang: "pt-BR" }) ===
		"#/translate/s/c?lang=pt-BR" &&
		same(hashToPlace("#/translate/s/c?lang=pt-BR"), {
			stage: "translate",
			set: "s",
			card: "c",
			lang: "pt-BR",
		}),
);
ok(
	"a lone surrogate does not throw",
	hashToPlace(placeToHash({ stage: "data", set: "a\uD800" })).set === "a�",
);
for (const bad of [
	"",
	"#",
	"#/",
	"garbage",
	"#/nowhere/s",
	"#design",
	"#/data/a/b/c",
	"#/data/%zz",
	"#/data/s?layer=%E0%A4%A",
])
	ok(
		`garbage ${JSON.stringify(bad)} gives Design`,
		same(hashToPlace(bad), { stage: "design" }),
		JSON.stringify(hashToPlace(bad)),
	);

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
