// The size of a picture in its own pixels (src/lib/builder/picture.ts), for
// the inspector's first `source` rectangle: PNG, JPEG, GIF, WebP and SVG
// (width and height, else the viewBox), and the rectangle with every side.
//
//   node --experimental-strip-types tests/picture.mjs
import { pictureSize, sourceRect } from "../src/lib/builder/picture.ts";

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const u8 = (a) => new Uint8Array(a);
const be32 = (n) => [
	(n >>> 24) & 255,
	(n >>> 16) & 255,
	(n >>> 8) & 255,
	n & 255,
];
const txt = (s) => new TextEncoder().encode(s);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const png = u8([
	137,
	80,
	78,
	71,
	13,
	10,
	26,
	10,
	0,
	0,
	0,
	13,
	73,
	72,
	68,
	82,
	...be32(640),
	...be32(480),
	8,
	6,
	0,
	0,
	0,
]);
ok(
	"PNG",
	eq(pictureSize(png), { w: 640, h: 480 }),
	JSON.stringify(pictureSize(png)),
);
const gif = u8([...txt("GIF89a"), 32, 1, 200, 0, 0, 0, 0]);
ok(
	"GIF",
	eq(pictureSize(gif), { w: 288, h: 200 }),
	JSON.stringify(pictureSize(gif)),
);
const jpg = u8([
	0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 1, 44, 2, 88, 3, 0,
	0, 0, 0, 0,
]);
ok(
	"JPEG",
	eq(pictureSize(jpg), { w: 600, h: 300 }),
	JSON.stringify(pictureSize(jpg)),
);
const vp8x = u8([
	...txt("RIFF"),
	0,
	0,
	0,
	0,
	...txt("WEBPVP8X"),
	10,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	99,
	0,
	0,
	49,
	0,
	0,
]);
ok(
	"WebP (VP8X)",
	eq(pictureSize(vp8x), { w: 100, h: 50 }),
	JSON.stringify(pictureSize(vp8x)),
);
ok(
	"SVG width and height",
	eq(
		pictureSize(
			txt(
				'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="120px" height="80" viewBox="0 0 12 8"></svg>',
			),
		),
		{ w: 120, h: 80 },
	),
);
ok(
	"SVG viewBox",
	eq(
		pictureSize(
			txt(
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 32.5"><circle/></svg>',
			),
		),
		{ w: 64, h: 32.5 },
	),
);
ok(
	"SVG in percent: the viewBox",
	eq(
		pictureSize(txt('<svg width="100%" height="100%" viewBox="0,0,10,20"/>')),
		{ w: 10, h: 20 },
	),
);
ok(
	"not a picture",
	pictureSize(txt("hello")) === null && pictureSize(u8([])) === null,
);

ok(
	"a new rectangle is the whole picture",
	eq(sourceRect(null, { w: 640, h: 480 }, null), {
		x: 0,
		y: 0,
		w: 640,
		h: 480,
	}),
);
ok(
	"without the picture's size: the fallback",
	eq(sourceRect(null, null, { w: 100, h: 50 }), { x: 0, y: 0, w: 100, h: 50 }),
);
ok(
	"missing sides are filled",
	eq(sourceRect({ x: 16, w: 32 }, { w: 640, h: 480 }, null), {
		x: 16,
		y: 0,
		w: 32,
		h: 480,
	}),
);
ok(
	"sides as expressions stay",
	eq(sourceRect({ x: "{col * 32}", y: 0, w: 32, h: 32 }, null, null), {
		x: "{col * 32}",
		y: 0,
		w: 32,
		h: 32,
	}),
);
ok(
	"without anything: 64",
	eq(sourceRect({}, null, null), { x: 0, y: 0, w: 64, h: 64 }),
);

console.log(failed ? `\n${failed} check(s) failed` : "\nall passed");
process.exit(failed ? 1 : 0);
