// Editing gradients and grid layout columns as data (the inspector's helpers).
// Run: node --experimental-strip-types tests/gradient-edit.mjs
import assert from "node:assert/strict";
import {
	addStop,
	cssGradient,
	cssHex,
	hardStop,
	mixHex,
	newGradient,
	outOfOrder,
	positions,
	removeStop,
	setStopAt,
	setStopColor,
	shade,
	sortStops,
	stopsOf,
	typeOf,
	withAngle,
	withType,
} from "../src/lib/builder/gradient.ts";
import {
	makeTrack,
	trackKind,
	tracksOf,
	trackText,
} from "../src/lib/builder/gridTracks.ts";

// Reading: strings are stops without `at`, spread evenly as the core does.
const two = { angle: 90, stops: ["#2B5876", "#4E4376"] };
assert.deepEqual(stopsOf(two), [
	{ color: "#2B5876", at: undefined },
	{ color: "#4E4376", at: undefined },
]);
assert.equal(typeOf(two), "linear");
assert.equal(typeOf({ type: "conic", stops: [] }), "conic");
assert.deepEqual(positions(stopsOf({ stops: ["#000", "#111", "#222"] })), [0, 0.5, 1]);
assert.deepEqual(
	positions(stopsOf({ stops: [{ color: "#000", at: 2 }, { color: "#111", at: "k" }] })),
	[1, null],
);

// A new gradient: the color, then a shade of it.
assert.deepEqual(newGradient("#FFFFFF"), { type: "linear", stops: ["#FFFFFF", "#808080"] });
assert.deepEqual(newGradient("#000000"), { type: "linear", stops: ["#000000", "#808080"] });
assert.deepEqual(newGradient("tint"), { type: "linear", stops: ["tint", "#000000"] });
assert.deepEqual(newGradient(undefined).stops[0], "#FFFFFF");
assert.equal(shade("#20202080"), "#90909080");

// Type and angle: radial has no angle (error 1101), linear is the default and not written.
assert.deepEqual(withType({ type: "conic", angle: 45, stops: ["#000", "#fff"] }, "radial"), {
	type: "radial",
	stops: ["#000", "#fff"],
});
assert.deepEqual(withType({ type: "conic", angle: 45, stops: [] }, "linear"), { angle: 45, stops: [] });
assert.deepEqual(withAngle(two, "spin * 2"), { angle: "spin * 2", stops: two.stops });
assert.deepEqual(withAngle(two, undefined), { stops: two.stops });

// Colors: literals and expressions; empty text keeps the stop.
assert.deepEqual(setStopColor(two, 1, "accent").stops, ["#2B5876", "accent"]);
assert.deepEqual(setStopColor(two, 1, "  ").stops, ["#2B5876", "#4E4376"]);

// Positions: setting one writes the others' current positions, so nothing moves.
assert.deepEqual(setStopAt({ stops: ["#000", "#111", "#222"] }, 1, "0.25").stops, [
	{ color: "#000", at: 0 },
	{ color: "#111", at: 0.25 },
	{ color: "#222", at: 1 },
]);
assert.deepEqual(setStopAt(two, 0, "1.5").stops[0], { color: "#2B5876", at: 1 });
assert.deepEqual(setStopAt(two, 0, "-1").stops[0], { color: "#2B5876", at: 0 });
assert.deepEqual(setStopAt(two, 1, "i / 4").stops[1], { color: "#4E4376", at: "i / 4" });
assert.deepEqual(setStopAt({ stops: ["#000", "#111", "#222"] }, 1, "").stops[1], { color: "#111", at: 0.5 });

// Adding: at the end without positions, else in the middle of the widest gap
// with the color the gradient has there.
assert.deepEqual(addStop(two).stops, ["#2B5876", "#4E4376", "#4E4376"]);
const placed = {
	type: "radial",
	stops: [
		{ color: "#000000", at: 0 },
		{ color: "#FFFFFF", at: 0.2 },
		{ color: "#FF0000", at: 1 },
	],
};
assert.deepEqual(addStop(placed), {
	type: "radial",
	stops: [
		{ color: "#000000", at: 0 },
		{ color: "#FFFFFF", at: 0.2 },
		{ color: "#FF8080", at: 0.6 },
		{ color: "#FF0000", at: 1 },
	],
});
assert.equal(mixHex("#000000", "#FFFFFF80"), "#808080C0");
assert.equal(mixHex("#000", "accent"), null);

// Removing keeps at least two stops.
assert.deepEqual(removeStop(two, 0).stops, two.stops);
assert.deepEqual(removeStop(placed, 1).stops, [placed.stops[0], placed.stops[2]]);

// A hard stop: a copy right after, at the same position.
assert.deepEqual(hardStop({ type: "conic", stops: ["#E4572E", "#29335C", "#F3A712"] }, 1), {
	type: "conic",
	stops: [
		{ color: "#E4572E", at: 0 },
		{ color: "#29335C", at: 0.5 },
		{ color: "#29335C", at: 0.5 },
		{ color: "#F3A712", at: 1 },
	],
});

// Sorting by position; stops with an expression keep their place.
const mixed = {
	stops: [
		{ color: "#000", at: 0.8 },
		{ color: "#111", at: "k" },
		{ color: "#222", at: 0.1 },
	],
};
assert.equal(outOfOrder(stopsOf(mixed)), true);
assert.equal(outOfOrder(stopsOf(placed)), false);
assert.deepEqual(sortStops(mixed).stops, [
	{ color: "#222", at: 0.1 },
	{ color: "#111", at: "k" },
	{ color: "#000", at: 0.8 },
]);

// The CSS preview.
assert.equal(cssGradient(two), "linear-gradient(180deg, #2B5876 0%, #4E4376 100%)");
assert.equal(
	cssGradient({ type: "conic", angle: 45, stops: ["#F00", { color: "c", at: 0.5 }, "#00F"] }),
	"conic-gradient(from 45deg at 50% 50%, #FF0000 0%, #808080 50%, #0000FF 100%)",
);
assert.equal(
	cssGradient({ type: "radial", stops: [{ color: "#FFF", at: 1 }, { color: "#000", at: 0 }] }),
	"radial-gradient(farthest-corner at 50% 50%, #000000 0%, #FFFFFF 100%)",
);
assert.equal(cssGradient(undefined), "none");
assert.equal(cssHex("#FFFF00000000"), "#FF0000");

// Grid tracks.
assert.equal(trackKind("auto"), "auto");
assert.equal(trackKind("2.5fr"), "fr");
assert.equal(trackKind("2 fr"), "width");
assert.equal(trackKind(100), "width");
assert.equal(trackKind("side * 2"), "width");
assert.equal(trackText("2.5fr"), "2.5");
assert.equal(trackText(48), "48");
assert.equal(trackText("auto"), "");
assert.equal(makeTrack("fr", "2"), "2fr");
assert.equal(makeTrack("fr", ""), "1fr");
assert.equal(makeTrack("fr", "-1"), "1fr");
assert.equal(makeTrack("auto", "12"), "auto");
assert.equal(makeTrack("width", "120"), 120);
assert.equal(makeTrack("width", "side + 4"), "side + 4");
assert.equal(makeTrack("width", ""), 100);
assert.deepEqual(tracksOf(3), ["1fr", "1fr", "1fr"]);
assert.deepEqual(tracksOf([48, "auto"]), [48, "auto"]);
assert.equal(tracksOf("n"), null);

console.log("gradient-edit: ok");
