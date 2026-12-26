// Checks what the render workers rely on, through the core (yoshida.wasm)
// without a browser: a PDF or sheet put together from cards drawn by another
// instance has the same bytes as one drawn in one go, and pictures known by
// name only are asked for and give the same picture. A card check in parts
// finds what one of the whole set finds (in a project of your own, too).
//
//   node --experimental-strip-types tests/prepared.mjs [path/to/yoshida.wasm] [project folder]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { joinDiagnostics } from "../src/lib/diagnostics.ts";

const wasmPath =
	process.argv[2] ??
	fileURLToPath(new URL("../public/yoshida.wasm", import.meta.url));
const module = new WebAssembly.Module(readFileSync(wasmPath));
const examples = fileURLToPath(new URL("../../examples/", import.meta.url));
const enc = new TextEncoder();
const dec = new TextDecoder();

let failed = 0;
const ok = (name, cond, extra = "") => {
	if (!cond) failed++;
	console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
};
const same = (a, b) =>
	a.length > 0 && a.length === b.length && a.every((v, i) => v === b[i]);

const isPicture = (p) => /\.(png|svg)$/.test(p);
const files = (example, root = examples) =>
	readdirSync(join(root, example), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => {
			const full = join(e.parentPath, e.name);
			return [
				full.slice(join(root, example).length + 1).replaceAll("\\", "/"),
				readFileSync(full),
			];
		});

/** An instance with a project; `stub`: its pictures by name only. */
function open(list, stub = false) {
	const x = new WebAssembly.Instance(module, {}).exports;
	const give = (d) => {
		const p = x.alloc(d.length);
		new Uint8Array(x.memory.buffer, p, d.length).set(d);
		return p;
	};
	const put = (path, d, fn = x.vfs_put) => {
		const p = enc.encode(path);
		const pp = give(p);
		const dp = give(d);
		const rc = fn(pp, p.length, dp, d.length);
		x.free(pp, p.length);
		x.free(dp, d.length);
		return rc;
	};
	for (const [path, d] of list) {
		if (!stub || !isPicture(path)) put(path, d);
		else {
			const p = enc.encode(path);
			const pp = give(p);
			x.vfs_stub(pp, p.length);
			x.free(pp, p.length);
		}
	}
	const call = (req, input) => {
		if (input) x.request_input(give(input), input.length);
		const b = enc.encode(JSON.stringify(req));
		const p = give(b);
		const rc = x.request(p, b.length);
		x.free(p, b.length);
		const read = (at, n) => new Uint8Array(x.memory.buffer, at >>> 0, n);
		return {
			rc,
			json: JSON.parse(
				dec.decode(read(x.result_json_ptr(), x.result_json_len())),
			),
			bin: read(x.result_bin_ptr(), x.result_bin_len()).slice(),
		};
	};
	return { x, put, call };
}

const clock = { date: "2026-10-07", now: "2026-10-07T12:00:00Z" };

for (const [example, set, cards, scale] of [
	["forge", "projects", 4, 0.5],
	["cocktails", "cocktails", 3, 0.25],
]) {
	const list = files(example);
	const one = open(list);
	const other = open(list, true);
	const main = open(list);
	const cardOf = (i, more) => ({ set, card: i, ...clock, scale, ...more });
	/** A render on the instance with stubs, with the files it asks for. */
	const draw = (i, more, op = "render") => {
		let r = other.call({ op, ...cardOf(i, { preview: false, ...more }) });
		let rounds = 0;
		while (r.json.missing_files?.length && rounds++ < 5) {
			for (const p of r.json.missing_files)
				other.put(p, list.find(([q]) => q === p)[1], other.x.vfs_fill);
			r = other.call({ op, ...cardOf(i, { preview: false, ...more }) });
		}
		return { ...r, rounds };
	};

	const first = draw(0, { format: "png" });
	const plain = one.call({
		op: "render",
		...cardOf(0, { preview: false, format: "png" }),
	});
	ok(`${example}: the same picture with stubs`, same(first.bin, plain.bin));
	if (example === "forge")
		ok("the pictures were asked for", first.rounds > 0, `${first.rounds}`);
	ok(
		`${example}: the same problems`,
		JSON.stringify(first.json.diagnostics) ===
			JSON.stringify(plain.json.diagnostics),
	);
	ok("then they are there", draw(0, { format: "png" }).rounds === 0);
	ok("nothing to drop below the limit", other.x.trim(2 ** 30) === 0);
	if (example === "forge") {
		ok("dropped above it", other.x.trim(0) === 1);
		const again = draw(0, { format: "png" });
		ok(
			"and asked for again, for the same picture",
			again.rounds > 0 && same(again.bin, plain.bin),
		);
	}

	for (const marks of [false, true]) {
		const pdf = (at, prepared) => {
			at.call({ op: "pdf_begin" });
			for (let i = 0; i < cards; i++) {
				const page = prepared && draw(i, { format: "page", crop_marks: marks });
				at.call(
					{
						op: "pdf_page",
						...cardOf(i, { crop_marks: marks, prepared: !!prepared }),
					},
					page?.bin,
				);
			}
			return at.call({ op: "pdf_finish" });
		};
		ok(
			`${example}: the same PDF${marks ? " with crop marks" : ""}`,
			same(pdf(main, true).bin, pdf(one, false).bin),
		);
	}
	for (const marks of [false, true]) {
		const pdf = (at, prepared) => {
			at.call({ op: "pdf_begin" });
			for (let i = 0; i < cards; i++) {
				const more = { crop_marks: marks, vector: true, scale: 1.5 };
				const page = prepared && draw(i, { ...more, format: "page" });
				at.call(
					{ op: "pdf_page", ...cardOf(i, { ...more, prepared }) },
					page?.bin,
				);
			}
			return at.call({ op: "pdf_finish" });
		};
		ok(
			`${example}: the same vector PDF${marks ? " with crop marks" : ""}`,
			same(pdf(main, true).bin, pdf(one, false).bin),
		);
	}
	const print = (at, prepared, vector) => {
		at.call({
			op: "pdf_begin",
			print: { page: "a4", gap: 2, margin: 5, crop_marks: true },
		});
		for (let i = 0; i < cards; i++)
			at.call(
				{
					op: "pdf_page",
					...cardOf(i, { crop_marks: true, prepared, vector }),
				},
				prepared
					? draw(i, { format: "page", vector, print: true }).bin
					: undefined,
			);
		return at.call({ op: "pdf_finish" });
	};
	ok(
		`${example}: the same print layout`,
		same(print(main, true, false).bin, print(one, false, false).bin),
	);
	ok(
		`${example}: the same print layout of vectors`,
		same(print(main, true, true).bin, print(one, false, true).bin),
	);
	const sheet = (at, prepared, format) => {
		at.call({ op: "sheet_begin", cols: 2, rows: 2 });
		for (let i = 0; i < cards; i++) {
			const c = prepared && draw(i, { format: "rgba" });
			const { width, height, dpi } = c?.json ?? {};
			at.call(
				{ op: "sheet_card", ...cardOf(i, { width, height, dpi, prepared }) },
				c?.bin,
			);
		}
		return at.call({ op: "sheet_finish", format });
	};
	for (const f of ["png", "jpg"])
		ok(
			`${example}: the same ${f} sheet`,
			same(sheet(main, true, f).bin, sheet(one, false, f).bin),
		);
	main.call({ op: "pdf_begin" });
	ok(
		"a page that is not one is refused",
		main.call(
			{ op: "pdf_page", ...cardOf(0, { prepared: true }) },
			new Uint8Array(80).fill(7),
		).rc === 1,
	);
	ok(
		"a vector page that is not one is refused",
		main.call(
			{ op: "pdf_page", ...cardOf(0, { prepared: true, vector: true }) },
			new Uint8Array(80).fill(7),
		).rc === 1,
	);
	ok(
		"and one for a print layout",
		main.call(
			{ op: "pdf_page", ...cardOf(0, { prepared: true, vector: true }) },
			draw(0, { format: "page", vector: true, print: true }).bin,
		).rc === 1,
	);
	ok(
		"and so is none",
		main.call({ op: "pdf_page", ...cardOf(0, { prepared: true }) }).rc === 1,
	);
	main.call({ op: "sheet_begin", cols: 2, rows: 2 });
	ok(
		"pixels of another size are refused",
		main.call(
			{
				op: "sheet_card",
				...cardOf(0, { prepared: true, width: 10, height: 10 }),
			},
			new Uint8Array(12),
		).rc === 1,
	);
}

/** Every set of a project checked whole, and in parts of `size` by instances that take turns. */
function sameChecks(name, list, size) {
	const one = open(list);
	const others = [open(list, true), open(list, true)];
	const sets = one.call({ op: "check" }).json.project.sets;
	let differ = 0;
	let found = 0;
	let turn = 0;
	for (const s of sets) {
		const whole = one.call({ op: "check_cards", set: s.name, ...clock });
		const parts = [];
		for (let from = 0; from === 0 || from < s.cards.length; from += size) {
			const to = from + size < s.cards.length ? { to: from + size } : {};
			const at = others[turn++ % 2];
			const req = { op: "check_cards", set: s.name, ...clock, from, ...to };
			let r = at.call(req);
			while (r.json.missing_files?.length) {
				for (const p of r.json.missing_files)
					at.put(p, list.find(([q]) => q === p)[1], at.x.vfs_fill);
				r = at.call(req);
			}
			at.x.trim(2 ** 26);
			parts.push(r.json.diagnostics);
		}
		found += whole.json.diagnostics.filter((d) => d.card).length;
		if (
			JSON.stringify(joinDiagnostics(parts)) !==
			JSON.stringify(whole.json.diagnostics)
		)
			differ++;
	}
	ok(
		`${name}: a card check in parts finds the same`,
		differ === 0,
		`${sets.length} sets, ${found} problems of cards`,
	);
	return found;
}
const forge = files("forge");
sameChecks("forge", forge, 1);
sameChecks("cocktails", files("cocktails"), 2);
ok(
	"also with pictures missing",
	sameChecks(
		"forge without pictures",
		forge.filter(([p]) => !isPicture(p)),
		2,
	) > 0,
);
if (process.argv[3])
	sameChecks(process.argv[3], files("", process.argv[3]), 16);

console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
