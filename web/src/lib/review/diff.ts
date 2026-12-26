// Before/after of a card: which pixels changed between the picture kept at
// approval and the card as it renders now, and which of its values changed.
// Pure functions over RGBA bytes and plain values.
import { stableJson } from "../qa.ts";

export type PixelDiff = {
	/** Pixels that differ by more than the threshold. */
	changed: number;
	total: number;
	/** The smallest box around the changed pixels; null when none changed. */
	box: { x: number; y: number; w: number; h: number } | null;
	/** RGBA: changed pixels in the highlight colour, the rest transparent. */
	mask: Uint8ClampedArray;
};

/** The highlight colour of changed pixels (magenta, visible on most cards). */
export const HIGHLIGHT: [number, number, number] = [236, 0, 140];

/**
 * Compares two RGBA pictures of `w` × `h` pixels. Colours are compared as
 * if each picture lay on white, so a change of a fully transparent pixel's
 * colour does not count; `threshold` is the largest channel difference
 * (0 to 255) that still counts as the same, to ignore resampling noise.
 */
export function pixelDiff(
	a: Uint8ClampedArray | Uint8Array,
	b: Uint8ClampedArray | Uint8Array,
	w: number,
	h: number,
	threshold = 24,
): PixelDiff {
	const total = w * h;
	if (a.length < total * 4 || b.length < total * 4)
		throw new Error("The pictures are smaller than their size says.");
	const mask = new Uint8ClampedArray(total * 4);
	let changed = 0;
	let x0 = w;
	let y0 = h;
	let x1 = -1;
	let y1 = -1;
	const [hr, hg, hb] = HIGHLIGHT;
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			const aa = a[i + 3];
			const ba = b[i + 3];
			let d = 0;
			for (let c = 0; c < 3; c++) {
				// Over white: v * alpha + 255 * (1 - alpha).
				const av = (a[i + c] * aa + 255 * (255 - aa)) / 255;
				const bv = (b[i + c] * ba + 255 * (255 - ba)) / 255;
				const e = Math.abs(av - bv);
				if (e > d) d = e;
			}
			if (d <= threshold) continue;
			changed++;
			mask[i] = hr;
			mask[i + 1] = hg;
			mask[i + 2] = hb;
			mask[i + 3] = 255;
			if (x < x0) x0 = x;
			if (y < y0) y0 = y;
			if (x > x1) x1 = x;
			if (y > y1) y1 = y;
		}
	return {
		changed,
		total,
		box: x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 },
		mask,
	};
}

export type ValueChange = { key: string; before: unknown; after: unknown };

/** The card values that differ (added, removed or changed), by key in order. */
export function valueChanges(
	before: Record<string, unknown>,
	after: Record<string, unknown>,
): ValueChange[] {
	const keys = [
		...new Set([...Object.keys(before), ...Object.keys(after)]),
	].sort();
	const out: ValueChange[] = [];
	for (const key of keys) {
		const b = before[key];
		const a = after[key];
		if (stableJson(b) !== stableJson(a)) out.push({ key, before: b, after: a });
	}
	return out;
}

/** A value in one short line for the list of changes. */
export function shortValue(v: unknown, max = 40): string {
	if (v === undefined) return "(not set)";
	let s: string;
	if (typeof v === "string") s = JSON.stringify(v);
	else if (Array.isArray(v)) s = `${v.length} item${v.length === 1 ? "" : "s"}`;
	else s = JSON.stringify(v) ?? String(v);
	return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** The share of changed pixels as text: "0.4 %", "< 0.1 %", "none". */
export function changedShare(d: Pick<PixelDiff, "changed" | "total">): string {
	if (!d.changed) return "none";
	const p = (d.changed / Math.max(1, d.total)) * 100;
	return p < 0.1 ? "< 0.1 %" : `${p < 10 ? p.toFixed(1) : Math.round(p)} %`;
}
