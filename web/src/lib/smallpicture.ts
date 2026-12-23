// Small picture files of renders, made in the render workers (worker.ts) and
// on the page (the pictures kept at approval).

/** Pixels drawn at `w` × `h` and encoded as WebP (PNG where the browser cannot). */
export async function encodeSmall(
	img: ImageData,
	w: number,
	h: number,
	quality = 0.85,
): Promise<Blob | null> {
	try {
		const src = new OffscreenCanvas(img.width, img.height);
		src.getContext("2d")?.putImageData(img, 0, 0);
		let out = src;
		if (w !== img.width || h !== img.height) {
			out = new OffscreenCanvas(w, h);
			const ctx = out.getContext("2d");
			if (!ctx) return null;
			ctx.imageSmoothingQuality = "high";
			ctx.drawImage(src, 0, 0, w, h);
		}
		return await out.convertToBlob({ type: "image/webp", quality });
	} catch {
		return null;
	}
}
