// Editing gradients (`gradient`, `stroke.gradient`) as data. Pure: the
// inspector calls these and writes the result back as one edit
// (docs: layer-rect.md#gradient).

import { isObj, type Json, literalNumber, type Obj } from "../design.ts";
import { expandHex, HEX_COLOR } from "../hexcolor.ts";

export type GradientType = "linear" | "radial" | "conic";
export const GRADIENT_TYPES: GradientType[] = ["linear", "radial", "conic"];

/** One stop as the editor shows it: `at` is undefined when the file leaves it out. */
export type Stop = { color: string; at: Json | undefined };

/** The stops of a gradient; a plain string is a stop without `at`. */
export function stopsOf(g: Json | undefined): Stop[] {
	if (!isObj(g) || !Array.isArray(g.stops)) return [];
	return g.stops.map((s) =>
		isObj(s)
			? { color: typeof s.color === "string" ? s.color : "", at: s.at }
			: { color: typeof s === "string" ? s : String(s), at: undefined },
	);
}

export function typeOf(g: Json | undefined): GradientType {
	const t = isObj(g) ? g.type : undefined;
	return t === "radial" || t === "conic" ? t : "linear";
}

/**
 * Where each stop sits, from 0 to 1, as the core places it: a literal `at`
 * (clamped), or i / (n - 1) for a stop without one. Null for an expression.
 */
export function positions(stops: Stop[]): (number | null)[] {
	const n = Math.max(1, stops.length - 1);
	return stops.map((s, i) => {
		if (s.at === undefined) return i / n;
		const v = literalNumber(s.at);
		return v === undefined ? null : Math.min(1, Math.max(0, v));
	});
}

/** Stops written back: plain strings while no stop has an `at`, else objects. */
function writeStops(stops: Stop[]): Json[] {
	if (stops.every((s) => s.at === undefined)) return stops.map((s) => s.color);
	return stops.map((s): Obj =>
		s.at === undefined ? { color: s.color } : { color: s.color, at: s.at },
	);
}

/** Gives every stop without `at` the position it has now, so later edits keep the look. */
function pinned(stops: Stop[]): Stop[] {
	const pos = positions(stops);
	return stops.map((s, i) =>
		s.at === undefined ? { ...s, at: round3(pos[i] ?? 0) } : s,
	);
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** A copy of the gradient with new stops; the other fields stay as they are. */
export function withStops(g: Json | undefined, stops: Stop[]): Obj {
	const out: Obj = isObj(g) ? { ...g } : {};
	out.stops = writeStops(stops);
	return out;
}

/** A gradient of the given type; `angle` is dropped for radial (error 1101 there). */
export function withType(g: Json | undefined, type: GradientType): Obj {
	const out: Obj = isObj(g) ? { ...g } : { stops: [] };
	if (type === "linear") delete out.type;
	else out.type = type;
	if (type === "radial") delete out.angle;
	return out;
}

/** Sets or removes (undefined) the angle. */
export function withAngle(g: Json | undefined, angle: Json | undefined): Obj {
	const out: Obj = isObj(g) ? { ...g } : { stops: [] };
	if (angle === undefined) delete out.angle;
	else out.angle = angle;
	return out;
}

/** Sets the color of stop `i`; empty text leaves the stop as it was. */
export function setStopColor(g: Json | undefined, i: number, color: string): Obj {
	const stops = stopsOf(g);
	const c = color.trim();
	if (stops[i] && c) stops[i] = { ...stops[i], color: c };
	return withStops(g, stops);
}

/**
 * Sets the position of stop `i`: a number from 0 to 1 (clamped) or an
 * expression. The other stops get their current positions written out, so
 * giving one stop an `at` does not move the others.
 */
export function setStopAt(g: Json | undefined, i: number, raw: string): Obj {
	const stops = pinned(stopsOf(g));
	const s = raw.trim();
	if (!stops[i]) return withStops(g, stops);
	if (s === "") {
		stops[i] = { ...stops[i], at: round3(positions(stopsOf(g))[i] ?? 0) };
	} else {
		const v = literalNumber(s);
		stops[i] = {
			...stops[i],
			at: v === undefined ? s : Math.min(1, Math.max(0, v)),
		};
	}
	return withStops(g, stops);
}

/**
 * Adds a stop in the middle of the widest gap between two stops, with the
 * color the gradient has there, so the look does not change. A gradient
 * whose stops have no `at` gets a stop at the end instead.
 */
export function addStop(g: Json | undefined): Obj {
	const stops = stopsOf(g);
	if (stops.every((s) => s.at === undefined)) {
		const last = stops[stops.length - 1]?.color ?? "#000000";
		return withStops(g, [...stops, { color: last, at: undefined }]);
	}
	const pos = positions(stops);
	const order = stops
		.map((_, i) => i)
		.filter((i) => pos[i] !== null)
		.sort((a, b) => (pos[a] as number) - (pos[b] as number));
	let best = -1;
	let width = -1;
	for (let k = 0; k + 1 < order.length; k++) {
		const w = (pos[order[k + 1]] as number) - (pos[order[k]] as number);
		if (w > width) {
			width = w;
			best = k;
		}
	}
	const p = pinned(stops);
	if (best < 0) {
		const last = p[p.length - 1];
		return withStops(g, [...p, { color: last?.color ?? "#000000", at: 1 }]);
	}
	const a = order[best];
	const b = order[best + 1];
	const at = round3(((pos[a] as number) + (pos[b] as number)) / 2);
	const color = mixHex(p[a].color, p[b].color) ?? p[a].color;
	p.splice(b > a ? b : a + 1, 0, { color, at });
	return withStops(g, p);
}

/** Removes stop `i`; a gradient keeps at least two stops. */
export function removeStop(g: Json | undefined, i: number): Obj {
	const stops = stopsOf(g);
	if (stops.length <= 2) return withStops(g, stops);
	stops.splice(i, 1);
	return withStops(g, stops);
}

/**
 * A hard stop: a copy of stop `i` right after it, at the same position.
 * Changing the color of either one makes a hard edge there.
 */
export function hardStop(g: Json | undefined, i: number): Obj {
	const stops = pinned(stopsOf(g));
	if (!stops[i]) return withStops(g, stops);
	stops.splice(i + 1, 0, { ...stops[i] });
	return withStops(g, stops);
}

/** True when the stops are not in the order of their positions (expressions aside). */
export function outOfOrder(stops: Stop[]): boolean {
	const pos = positions(stops).filter((p): p is number => p !== null);
	return pos.some((p, i) => i > 0 && p < pos[i - 1]);
}

/** Sorts the stops by position (stable; stops with an expression keep their place). */
export function sortStops(g: Json | undefined): Obj {
	const stops = pinned(stopsOf(g));
	const pos = positions(stops);
	const idx = stops.map((_, i) => i).filter((i) => pos[i] !== null);
	const sorted = [...idx].sort((a, b) => (pos[a] as number) - (pos[b] as number) || a - b);
	const out = [...stops];
	idx.forEach((slot, k) => (out[slot] = stops[sorted[k]]));
	return withStops(g, out);
}

/** A new two-stop gradient from a color: the color, then a lighter or darker shade of it. */
export function newGradient(color: Json | undefined): Obj {
	const c = typeof color === "string" && color.trim() ? color.trim() : "#FFFFFF";
	const hex = HEX_COLOR.test(c) ? cssHex(c) : null;
	return { type: "linear", stops: [c, hex ? shade(hex) : "#000000"] };
}

// ---------------------------------------------------------------- colors

/** A hex color as CSS (#RRGGBB or #RRGGBBAA; 16-bit channels reduced), or null. */
export function cssHex(c: string): string | null {
	const t = expandHex(c.trim()).replace(/^#/, "");
	if (!/^[0-9a-f]+$/i.test(t)) return null;
	if (t.length === 6 || t.length === 8) return `#${t.toUpperCase()}`;
	if (t.length === 12 || t.length === 16) {
		let out = "#";
		for (let i = 0; i < t.length; i += 4)
			out += Math.round(parseInt(t.slice(i, i + 4), 16) / 257)
				.toString(16)
				.padStart(2, "0");
		return out.toUpperCase();
	}
	return null;
}

function channels(hex: string): number[] {
	const t = hex.slice(1);
	const out = [];
	for (let i = 0; i < t.length; i += 2) out.push(parseInt(t.slice(i, i + 2), 16));
	if (out.length === 3) out.push(255);
	return out;
}

function hexFrom(ch: number[]): string {
	const parts = ch.map((v) => Math.round(v).toString(16).padStart(2, "0"));
	if (ch[3] === 255) parts.pop();
	return `#${parts.join("").toUpperCase()}`;
}

/** Halfway between two hex colors, or null when either is not one. */
export function mixHex(a: string, b: string): string | null {
	const x = HEX_COLOR.test(a.trim()) ? cssHex(a) : null;
	const y = HEX_COLOR.test(b.trim()) ? cssHex(b) : null;
	if (!x || !y) return null;
	const ca = channels(x);
	const cb = channels(y);
	return hexFrom(ca.map((v, i) => (v + cb[i]) / 2));
}

/** A dark color made lighter, a light one darker (halfway to white or black). */
export function shade(hex: string): string {
	const ch = channels(hex);
	const light = 0.299 * ch[0] + 0.587 * ch[1] + 0.114 * ch[2] > 128;
	const to = light ? 0 : 255;
	return hexFrom(ch.map((v, i) => (i === 3 ? v : (v + to) / 2)));
}

/**
 * A CSS gradient that looks like the core's, for a preview: linear angle 0
 * runs left to right (CSS: 90deg), conic starts at the top as in CSS.
 * Colors that are expressions show grey; stop positions that are
 * expressions are left to CSS.
 */
export function cssGradient(g: Json | undefined): string {
	const stops = stopsOf(g);
	if (stops.length === 0) return "none";
	const pos = positions(stops);
	const order = stops.map((_, i) => i);
	// The core sorts the stops by position; expressions keep their place.
	if (pos.every((p) => p !== null))
		order.sort((a, b) => (pos[a] as number) - (pos[b] as number) || a - b);
	const list = order
		.map((i) => {
			const c = HEX_COLOR.test(stops[i].color.trim()) ? cssHex(stops[i].color) : null;
			const p = pos[i];
			return `${c ?? "#808080"}${p === null ? "" : ` ${round3(p * 100)}%`}`;
		})
		.join(", ");
	const angle = isObj(g) ? literalNumber(g.angle) ?? 0 : 0;
	switch (typeOf(g)) {
		case "radial":
			return `radial-gradient(farthest-corner at 50% 50%, ${list})`;
		case "conic":
			return `conic-gradient(from ${angle}deg at 50% 50%, ${list})`;
		default:
			return `linear-gradient(${angle + 90}deg, ${list})`;
	}
}
