/// <reference lib="webworker" />
// Runs yoshida.wasm off the main thread. Messages: { id, op, ...args }.

type Exports = {
	memory: WebAssembly.Memory;
	alloc(len: number): number;
	free(ptr: number, len: number): void;
	vfs_put(
		pathPtr: number,
		pathLen: number,
		dataPtr: number,
		dataLen: number,
	): number;
	vfs_remove(pathPtr: number, pathLen: number): void;
	vfs_clear(): void;
	request(ptr: number, len: number): number;
	result_json_ptr(): number;
	result_json_len(): number;
	result_bin_ptr(): number;
	result_bin_len(): number;
};

let wasm: Exports | null = null;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** URLs that failed to download, so they are not retried on every render. */
const failedUrls = new Set<string>();

/** What the engine answers; ops add their own fields. */
type Reply = {
	error?: string;
	missing_urls?: string[];
	diagnostics?: unknown[];
	[key: string]: unknown;
};

type Msg = { id: number } & (
	| { op: "init"; url: string }
	| { op: "limits"; limits: object }
	| { op: "files"; files: [string, Uint8Array][] }
	| { op: "put"; path: string; data: Uint8Array }
	| { op: "remove"; path: string }
	| { op: "check"; lang?: string }
	| { op: "strings"; lang?: string }
	| { op: "names"; args: object }
	| { op: "memory" }
	| { op: "render"; args: object }
	| { op: "encode"; args: object; encodings: Encoding[] }
	| { op: "pdfBegin"; print?: object }
	| { op: "pdfBack"; args: object }
	| { op: "pdfPage"; args: object }
	| { op: "pdfFinish" }
	| { op: "sheetBegin"; cols: number; rows: number }
	| { op: "sheetCard"; args: object }
	| { op: "sheetFinish"; file?: SheetFile }
	| { op: "svg"; args: object }
	| { op: "renderAll"; args: object; ids: string[] }
	| { op: "measure"; args: object; cards: number[] }
	| {
			op: "checkCards";
			set: string;
			date: string;
			now: string;
			lang?: string;
	  }
	| { op: "scope"; set: string; path: string; component_preview?: object }
	| {
			op: "barcode";
			format: string;
			text: string;
			check?: string;
			level?: string;
			mode?: string;
			ecc?: number;
			modules?: boolean;
	  }
	| {
			op: "eval";
			set: string;
			path: string;
			src: string;
			card: number;
			date: string;
			now: string;
			component_preview?: object;
	  }
	| {
			op: "pdf";
			set: string;
			date: string;
			now: string;
			crop_marks: boolean;
			cards: number;
			vector?: boolean;
			scale?: number;
			lang?: string;
	  }
);

/** A browser image format for the `encode` op. */
type Encoding = {
	type: "image/jpeg" | "image/webp";
	/** 0 to 1; 1 makes Chromium write lossless WebP. */
	quality: number;
	/** Painted under the card first (JPEG has no transparency). */
	background?: string;
};

/** The file of sheetFinish: PNG and JPEG come from the core, WebP from the browser. */
type SheetFile = {
	format: "png" | "jpg" | "webp";
	/** 1 to 100. */
	quality?: number;
	background?: string;
};

/** Encodes straight RGBA pixels with the browser's image encoders. */
async function encodeRgba(
	rgba: Uint8Array,
	w: number,
	h: number,
	encodings: Encoding[],
): Promise<Uint8Array[]> {
	const pixels = new ImageData(
		new Uint8ClampedArray(
			rgba.buffer as ArrayBuffer,
			rgba.byteOffset,
			rgba.length,
		),
		w,
		h,
	);
	const canvas = new OffscreenCanvas(w, h);
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("images cannot be encoded here");
	// drawImage blends over the background; putImageData would replace it.
	const bitmap = await createImageBitmap(pixels);
	const out: Uint8Array[] = [];
	try {
		for (const e of encodings) {
			ctx.clearRect(0, 0, w, h);
			if (e.background) {
				ctx.fillStyle = e.background;
				ctx.fillRect(0, 0, w, h);
				ctx.drawImage(bitmap, 0, 0);
			} else ctx.putImageData(pixels, 0, 0);
			const blob = await canvas.convertToBlob({
				type: e.type,
				quality: e.quality,
			});
			if (blob.type !== e.type)
				throw new Error(`${e.type} cannot be encoded here`);
			out.push(new Uint8Array(await blob.arrayBuffer()));
		}
	} finally {
		bitmap.close();
	}
	return out;
}

function withBytes<T>(bytes: Uint8Array, fn: (ptr: number) => T): T {
	const x = wasm!;
	const ptr = x.alloc(bytes.length);
	if (!ptr) throw new Error("out of memory");
	// Pointers come back as signed 32-bit numbers: past 2 GiB (a big board
	// render grows the memory that far) they would be negative.
	new Uint8Array(x.memory.buffer, ptr >>> 0, bytes.length).set(bytes);
	try {
		return fn(ptr);
	} finally {
		x.free(ptr, bytes.length);
	}
}

function put(path: string, data: Uint8Array) {
	const p = encoder.encode(path);
	withBytes(p, (pp) =>
		withBytes(data, (dp) => wasm!.vfs_put(pp, p.length, dp, data.length)),
	);
}

function request(req: object): { json: Reply; bin: Uint8Array } {
	const x = wasm!;
	const body = encoder.encode(JSON.stringify(req));
	const rc = withBytes(body, (ptr) => x.request(ptr, body.length));
	if (rc < 0) throw new Error("the render engine ran out of memory");
	const json: Reply = JSON.parse(
		decoder.decode(
			new Uint8Array(
				x.memory.buffer,
				x.result_json_ptr() >>> 0,
				x.result_json_len(),
			),
		),
	);
	if (rc > 0) throw new Error(json.error ?? "request failed");
	const bin = new Uint8Array(
		x.memory.buffer,
		x.result_bin_ptr() >>> 0,
		x.result_bin_len(),
	).slice();
	return { json, bin };
}

async function fetchMissing(urls: string[]): Promise<boolean> {
	let any = false;
	for (const url of urls) {
		if (failedUrls.has(url)) continue;
		try {
			const res = await fetch(url, { mode: "cors" });
			if (!res.ok) throw new Error(String(res.status));
			put(url, new Uint8Array(await res.arrayBuffer()));
			any = true;
		} catch {
			failedUrls.add(url);
		}
	}
	return any;
}

async function render(args: object, op: "render" | "svg" = "render") {
	let r = request({ op, ...args });
	if (
		r.json.missing_urls?.length &&
		(await fetchMissing(r.json.missing_urls))
	) {
		r = request({ op, ...args });
	}
	return r;
}

async function handle(
	msg: Msg,
): Promise<{ result: unknown; transfer?: Transferable[] }> {
	switch (msg.op) {
		case "init": {
			const { instance } = await WebAssembly.instantiateStreaming(
				fetch(msg.url),
				{},
			);
			wasm = instance.exports as unknown as Exports;
			return { result: request({ op: "info" }).json };
		}
		case "limits":
			return { result: request({ op: "limits", limits: msg.limits }).json };
		case "files": {
			wasm!.vfs_clear();
			for (const [path, data] of msg.files) put(path, data);
			return { result: null };
		}
		case "put":
			put(msg.path, msg.data);
			return { result: null };
		case "remove": {
			const p = encoder.encode(msg.path);
			withBytes(p, (pp) => wasm!.vfs_remove(pp, p.length));
			return { result: null };
		}
		case "check":
			return {
				result: request({
					op: "check",
					...(msg.lang ? { lang: msg.lang } : {}),
				}).json,
			};
		case "strings":
			return {
				result: request({
					op: "strings",
					...(msg.lang ? { lang: msg.lang } : {}),
				}).json,
			};
		case "names":
			return { result: request({ op: "names", ...msg.args }).json };
		case "memory":
			// The engine's memory never shrinks: this is the most any request needed.
			return { result: { bytes: wasm?.memory.buffer.byteLength ?? 0 } };
		case "render": {
			const r = await render(msg.args);
			return { result: { ...r.json, bin: r.bin }, transfer: [r.bin.buffer] };
		}
		case "encode": {
			// One render as pixels, then every browser format from them.
			const r = await render({ ...msg.args, format: "rgba" });
			const w = Number(r.json.width);
			const h = Number(r.json.height);
			const files =
				r.bin.length && w && h
					? await encodeRgba(r.bin, w, h, msg.encodings)
					: [];
			return {
				result: { ...r.json, files },
				transfer: files.map((f) => f.buffer),
			};
		}
		case "pdfBegin":
			return {
				result: request({
					op: "pdf_begin",
					...(msg.print ? { print: msg.print } : {}),
				}).json,
			};
		case "pdfBack":
			return { result: request({ op: "pdf_back", ...msg.args }).json };
		case "pdfPage":
			return { result: request({ op: "pdf_page", ...msg.args }).json };
		case "pdfFinish": {
			const r = request({ op: "pdf_finish" });
			return { result: { ...r.json, bin: r.bin }, transfer: [r.bin.buffer] };
		}
		case "sheetBegin":
			return {
				result: request({ op: "sheet_begin", cols: msg.cols, rows: msg.rows })
					.json,
			};
		case "sheetCard":
			return { result: request({ op: "sheet_card", ...msg.args }).json };
		case "sheetFinish": {
			const f = msg.file ?? { format: "png" };
			if (f.format !== "webp") {
				const r = request({ op: "sheet_finish", ...f });
				return { result: { ...r.json, bin: r.bin }, transfer: [r.bin.buffer] };
			}
			// The core has no WebP encoder here: the sheet's pixels go to the browser's.
			const r = request({ op: "sheet_finish", format: "rgba" });
			const w = Number(r.json.width);
			const h = Number(r.json.height);
			const [bin] =
				r.bin.length && w && h
					? await encodeRgba(r.bin, w, h, [
							{
								type: "image/webp",
								quality: (f.quality ?? 90) / 100,
								background: f.background,
							},
						])
					: [new Uint8Array()];
			return { result: { ...r.json, bin }, transfer: [bin.buffer] };
		}
		case "svg": {
			const r = await render(msg.args, "svg");
			return { result: { ...r.json, bin: r.bin }, transfer: [r.bin.buffer] };
		}
		case "renderAll": {
			// Renders every card of a set as PNG files for a zip.
			const out: { id: string; png: Uint8Array }[] = [];
			const diagnostics: unknown[] = [];
			for (let i = 0; i < msg.ids.length; i++) {
				const r = await render({ ...msg.args, card: i });
				diagnostics.push(...(r.json.diagnostics ?? []));
				if (r.bin.length) out.push({ id: msg.ids[i], png: r.bin });
				(self as unknown as Worker).postMessage({
					id: msg.id,
					progress: (i + 1) / msg.ids.length,
				});
			}
			return {
				result: { files: out, diagnostics },
				transfer: out.map((f) => f.png.buffer),
			};
		}
		case "measure": {
			// Renders cards only to time them: nothing is sent back but the
			// times (each card twice; the first run fills caches such as fonts
			// and decoded images, the second is what an export pays per card).
			const times: number[] = [];
			const cold: number[] = [];
			let width = 0;
			let height = 0;
			let errors = 0;
			// Cards that drew no bitmap: their time says nothing of the cost.
			let failed = 0;
			for (const card of msg.cards) {
				let t0 = performance.now();
				let r = await render({ ...msg.args, card });
				const first = performance.now() - t0;
				t0 = performance.now();
				r = await render({ ...msg.args, card });
				const warm = performance.now() - t0;
				if (r.bin.length) {
					cold.push(first);
					times.push(warm);
				} else failed++;
				width = Math.max(width, Number(r.json.width) || 0);
				height = Math.max(height, Number(r.json.height) || 0);
				errors += (r.json.diagnostics ?? []).filter(
					(d) => (d as { severity?: string }).severity === "error",
				).length;
			}
			return {
				result: {
					times,
					cold,
					width,
					height,
					errors,
					failed,
					memory: wasm?.memory.buffer.byteLength ?? 0,
				},
			};
		}
		case "checkCards":
			return {
				result: request({
					op: "check_cards",
					set: msg.set,
					date: msg.date,
					now: msg.now,
					...(msg.lang ? { lang: msg.lang } : {}),
				}).json,
			};
		case "barcode":
		case "scope":
		case "eval": {
			const { id: _, ...req } = msg;
			return { result: request(req).json };
		}
		case "pdf": {
			// One page per request, so the page can show real progress.
			request({ op: "pdf_begin" });
			const lang = msg.lang ? { lang: msg.lang } : {};
			const diagnostics: unknown[] = [];
			const seen = new Set<string>();
			for (let i = 0; i < msg.cards; i++) {
				const page = request({
					op: "pdf_page",
					set: msg.set,
					card: i,
					date: msg.date,
					now: msg.now,
					crop_marks: msg.crop_marks,
					vector: msg.vector,
					scale: msg.scale,
					...lang,
				});
				// Problems in the design come back with every page; keep one of each.
				for (const d of page.json.diagnostics ?? []) {
					const key = JSON.stringify(d);
					if (!seen.has(key)) {
						seen.add(key);
						diagnostics.push(d);
					}
				}
				(self as unknown as Worker).postMessage({
					id: msg.id,
					progress: i + 1,
				});
			}
			const r = request({ op: "pdf_finish" });
			return {
				result: { ...r.json, diagnostics, bin: r.bin },
				transfer: [r.bin.buffer],
			};
		}
		default:
			throw new Error(`unknown op ${(msg as { op: string }).op}`);
	}
}

self.onmessage = async (e: MessageEvent) => {
	const msg: Msg = e.data;
	try {
		const { result, transfer } = await handle(msg);
		(self as unknown as Worker).postMessage(
			{ id: msg.id, ok: true, result },
			transfer ?? [],
		);
	} catch (err) {
		(self as unknown as Worker).postMessage({
			id: msg.id,
			ok: false,
			error: String((err as Error)?.message ?? err),
		});
	}
};
