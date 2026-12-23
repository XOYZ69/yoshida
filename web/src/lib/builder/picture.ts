// The size of a picture in its own pixels, read from the first bytes of
// the file (PNG, JPEG, GIF, WebP) or an SVG's width and height (else its
// viewBox): the units an image layer's `source` rectangle is written in.

export type Size = { w: number; h: number };

const be16 = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const le16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const le24 = (b: Uint8Array, i: number) =>
	b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const be32 = (b: Uint8Array, i: number) =>
	((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const ascii = (b: Uint8Array, i: number, n: number) =>
	String.fromCharCode(...b.subarray(i, i + n));
const size = (w: number, h: number): Size | null =>
	w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h) ? { w, h } : null;

function jpegSize(b: Uint8Array): Size | null {
	let i = 2;
	while (i + 9 < b.length) {
		if (b[i] !== 0xff) return null;
		const m = b[i + 1];
		// Fill bytes and markers without a length.
		if (m === 0xff) {
			i++;
			continue;
		}
		if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
			i += 2;
			continue;
		}
		// The frame header: SOF0 to SOF15, not DHT (C4), JPG (C8) or DAC (CC).
		if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
			return size(be16(b, i + 7), be16(b, i + 5));
		i += 2 + be16(b, i + 2);
	}
	return null;
}

function webpSize(b: Uint8Array): Size | null {
	const kind = ascii(b, 12, 4);
	if (kind === "VP8X" && b.length >= 30)
		return size(1 + le24(b, 24), 1 + le24(b, 27));
	if (kind === "VP8 " && b.length >= 30)
		return size(le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff);
	if (kind === "VP8L" && b.length >= 25) {
		const [b0, b1, b2, b3] = [b[21], b[22], b[23], b[24]];
		return size(
			1 + (((b1 & 0x3f) << 8) | b0),
			1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
		);
	}
	return null;
}

function svgSize(b: Uint8Array): Size | null {
	const text = new TextDecoder().decode(b.subarray(0, 4096));
	const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
	if (!tag) return null;
	const attr = (n: string) =>
		new RegExp(`\\s${n}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1]?.trim();
	const px = (v: string | undefined) => {
		const m = v ? /^(\d+(?:\.\d+)?)(px)?$/.exec(v) : null;
		return m ? Number(m[1]) : null;
	};
	const w = px(attr("width"));
	const h = px(attr("height"));
	if (w !== null && h !== null) return size(w, h);
	const vb = attr("viewBox")
		?.split(/[\s,]+/)
		.map(Number);
	return vb && vb.length === 4 ? size(vb[2], vb[3]) : null;
}

/** The picture's size in its own pixels; null when the bytes are no picture this knows. */
export function pictureSize(b: Uint8Array): Size | null {
	if (b.length >= 24 && be32(b, 0) === 0x89504e47 && ascii(b, 12, 4) === "IHDR")
		return size(be32(b, 16), be32(b, 20));
	if (b.length >= 10 && ascii(b, 0, 4) === "GIF8")
		return size(le16(b, 6), le16(b, 8));
	if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return jpegSize(b);
	if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP")
		return webpSize(b);
	return svgSize(b);
}

type Side = number | string;
/**
 * An image's `source` rectangle with all four sides: those given stay
 * (numbers or expressions); a missing x or y is 0, a missing w or h the
 * picture's size, else `fallback`'s, else 64.
 */
export function sourceRect(
	given: Record<string, unknown> | null,
	picture: Size | null,
	fallback: Partial<Size> | null,
): Record<"x" | "y" | "w" | "h", Side> {
	const side = (k: string, d: number): Side => {
		const v = given?.[k];
		return typeof v === "number" || typeof v === "string" ? v : d;
	};
	const dim = (k: "w" | "h") => picture?.[k] ?? fallback?.[k] ?? 64;
	return {
		x: side("x", 0),
		y: side("y", 0),
		w: side("w", dim("w")),
		h: side("h", dim("h")),
	};
}
