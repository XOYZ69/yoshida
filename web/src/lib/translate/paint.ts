// A Svelte action that draws a picture of the language previews into its
// canvas.
export type Drawing = { img: ImageData; w: number; h: number };

/**
 * Draws a picture into its canvas, shown at `w` × `h`. One much finer than
 * that (made for a larger panel) is made smaller here: the browser's own
 * scaling leaves holes in small text.
 */
export function paint(c: HTMLCanvasElement, first: Drawing) {
	let was: Drawing | undefined;
	const draw = (d: Drawing) => {
		if (was && was.img === d.img && was.w === d.w && was.h === d.h) return;
		was = d;
		const { img } = d;
		const k = Math.min(
			1,
			(d.w * Math.max(2, window.devicePixelRatio || 1)) / img.width,
		);
		const ctx = c.getContext("2d");
		if (!ctx) return;
		if (k > 0.8) {
			c.width = img.width;
			c.height = img.height;
			ctx.putImageData(img, 0, 0);
			return;
		}
		const full = new OffscreenCanvas(img.width, img.height);
		full.getContext("2d")?.putImageData(img, 0, 0);
		c.width = Math.round(img.width * k);
		c.height = Math.round(img.height * k);
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(full, 0, 0, c.width, c.height);
	};
	draw(first);
	return { update: draw };
}
