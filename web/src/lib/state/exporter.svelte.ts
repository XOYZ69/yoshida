// Exporting: the quick PNG, ZIP and PDF buttons, rendering on the server,
// checking every card and the export dialog.

import { unzipSync, zipSync } from "fflate";
import type { Obj } from "../design";
import { getPath, literalNumber } from "../design";
import { hostWord, isDesktop, rendererWord } from "../desktop.ts";
import type {
	CoreLimits,
	Engine,
	NamedFile,
	NamesResult,
	RenderResult,
} from "../engine";
import { type Diagnostic, renderClock, type SetInfo } from "../engine";
import {
	type CanvasInfo,
	canEncodeLosslessWebp,
	canEncodeWebp,
	cleanSettings,
	designHasBleed,
	designOutputs,
	type ExportFormat,
	type ExportSettings,
	exportFileKey,
	exportFiles,
	fileExt,
	formatLabels,
	formatScale,
	hasBleed,
	imageOptions,
	lossyFields,
	type PlanLanguages,
	type PlanSet,
	placeFiles,
	planExport,
	planSheets,
	printRequest,
	resolveBack,
	type SampleRequest,
	type SampleSet,
	soleFile,
	withCardSizes,
} from "../exportPlan";
import type { Ahead, CardRequest } from "../pool";
import { type Destination, safeName, saver } from "../saveto/saver.svelte";
import { setLabel } from "../settings/state.svelte";
import type { ServerTelemetry } from "../telemetry/core";
import { track } from "../telemetry/state.svelte";
import { loadPref, savePref } from "../ui/drag";
import { formatBytes, formatMs, progress, Run } from "../ui/progress.svelte";
import type { Project } from "./project.svelte";

/** What the server the editor is served from says about itself. */
export type ServerInfo = {
	render: boolean;
	max_cards: number;
	max_body_mb?: number;
	/** The threads it renders with. */
	threads?: number;
	version?: string;
	limits?: CoreLimits;
	telemetry?: ServerTelemetry;
};

/** What exporting needs from the editor. */
export type ExportHost = {
	readonly project: Project;
	readonly engine: Engine;
	/** The project's languages; null without. */
	readonly languages: PlanLanguages;
	readonly doc: Obj | null;
	readonly renderMs: number;
	readonly renderScale: number;
	readonly server: ServerInfo | null;
	readonly useServer: boolean;
	/** The threads asked of the server; 0 leaves it to it. */
	readonly threads: number;
	busy: string;
	lastRender: RenderResult | null;
	/** Writes `output_name` of yoshida.json as an undo step ("" removes it). */
	setOutputName: (template: string) => Promise<void>;
};

export function createExporter(host: ExportHost) {
	const project = host.project;
	/** Time per card of the last export in this browser, for the next estimate. */
	let perCardMs = 0;

	/**
	 * Expected time to render one card at full size here: the last export, or
	 * the preview scaled up to the full pixel count (render time is roughly
	 * proportional to the pixels).
	 */
	function fullCardEstimate(): number | null {
		if (perCardMs) return perCardMs;
		if (!host.renderMs) return null;
		return (
			(host.renderMs /
				Math.max(host.renderScale * host.renderScale, 1 / 4096)) *
			1.2
		);
	}
	/** The time per card of an export that draws several at a time. */
	const inParallel = (ms: number | null) => ms && ms / host.engine.lanes;
	/** ZIP and PDF exports go to the server (the switch next to the export buttons). */
	const onServer = $derived(host.useServer && !!host.server?.render);
	const errorCount = (ds: Diagnostic[]) =>
		ds.filter((d) => d.severity === "error").length;
	/**
	 * A language of the project to export in (the Review and Translate stages
	 * pass the one they show); anything else, such as the click event of a
	 * button, is none.
	 */
	const langOf = (l: unknown) => (typeof l === "string" && l ? l : undefined);
	/** "-en" after a file name for an export in a language. */
	const langTail = (l: string | undefined) => (l ? `-${l}` : "");

	/**
	 * The names of an export's files from the core, as `yoshida render` gives
	 * them. The export dialog asks for the same ones while a template is
	 * typed, so the last answer is kept until the dialog opens again.
	 */
	let lastNames: { key: string; names: Promise<NamesResult> } | null = null;
	function fileNames(files: NamedFile[], template: string) {
		const key = JSON.stringify([template, files]);
		if (lastNames?.key !== key)
			lastNames = { key, names: host.engine.names(files, template) };
		return lastNames.names;
	}

	/** The names for a quick export, or null after saying what is wrong with them. */
	async function quickNames(files: NamedFile[], lang: string | undefined) {
		try {
			const r = await host.engine.names(files, undefined, lang);
			if (!r.problem) return r;
			project.say(`Not exported: ${r.problem.message}.`);
		} catch (e) {
			project.say(`Could not export: ${(e as Error).message}`);
		}
		return null;
	}

	/** The name of a file on its own: from the template when there is one, else `plain`. */
	function ownName(r: NamesResult, plain: string, lang: string | undefined) {
		if (!r.custom[0]) return plain;
		return soleFile(r.names[0], lang);
	}

	/** After a save: the size, and where the file is. */
	const savedLine = (where: string, bytes: number) =>
		`${where} (${formatBytes(bytes)})`;

	async function exportPng(language?: unknown) {
		if (!project.currentSet || !project.currentCard) return;
		track("export", "png");
		const lang = langOf(language);
		const card = project.currentCard;
		const named = await quickNames(
			[{ set: project.setName, card: project.cardIndex, ext: "png" }],
			lang,
		);
		if (!named) return;
		const file = ownName(named, `${card.id}${langTail(lang)}.png`, lang);
		const at = { set: project.setName, card: project.cardIndex };
		const dest = await saver.open(file, "export");
		if (!dest) return;
		const run = new Run(`Exporting ${file}`, []);
		const clock = renderClock();
		host.busy = "Rendering PNG…";
		try {
			run.log(`Rendering card '${card.id}' at full size in ${hostWord()}`);
			// One call with no progress inside: the bar stays indeterminate and
			// the estimate is shown as text only.
			run.estimate(fullCardEstimate());
			const t0 = Date.now();
			const r = await host.engine.render({
				...at,
				...clock,
				preview: false,
				format: "png",
				lang,
			});
			perCardMs = Date.now() - t0;
			const where = r.bin.length
				? // In a folder with its set's folder: other sets may have a card of that id.
					await dest.save(file, r.bin, "image/png", named.names[0])
				: "";
			host.lastRender = { ...r, bin: new Uint8Array() };
			const errs = errorCount(r.diagnostics);
			if (errs) {
				project.say(
					`Exported with ${errs} error(s); see the problems.${where && ` ${where}.`}`,
				);
				run.log(`${errs} error(s); see the problems panel`, "error");
			} else if (where) project.say(`${where}.`);
			if (where) run.finish(savedLine(where, r.bin.length));
			else run.fail("Nothing was drawn; see the problems panel.");
		} catch (e) {
			run.fail(`Could not export: ${(e as Error).message ?? e}`);
		} finally {
			await dest.close();
			host.busy = "";
		}
	}

	async function exportZip(language?: unknown) {
		if (!project.currentSet) return;
		track("export", "zip");
		const lang = langOf(language);
		const set = project.currentSet;
		const name = project.setName;
		const n = set.cards.length;
		const named = await quickNames(
			set.cards.map((_, card) => ({ set: name, card, ext: "png" })),
			lang,
		);
		if (!named) return;
		const fileName = `${project.name}-${name}${langTail(lang)}.zip`;
		const dest = await saver.open(fileName, "export");
		if (!dest) return;
		if (onServer)
			return exportOnServer(
				"png",
				fileName,
				dest,
				set,
				name,
				lang,
				named.names,
			);
		const clock = renderClock();
		// Weights: rendering is nearly all of the time; the zip is stored, not compressed.
		const run = new Run(`Exporting ${n} card${n === 1 ? "" : "s"} as a ZIP`, [
			["Render the cards", 94],
			["Pack the zip", 4],
			["Save", 2],
		]);
		let stop = false;
		let stopCards = () => {};
		run.onCancel(() => {
			stop = true;
			stopCards();
		});
		host.busy = "Exporting…";
		try {
			run.step(0, `0 / ${n}`);
			run.log(
				`Rendering ${n} card(s) of '${setLabel(set, project.sets)}' in ${hostWord()}`,
			);
			const zip: Record<string, Uint8Array> = {};
			const diagnostics: Diagnostic[] = [];
			const t0 = Date.now();
			run.perUnit(inParallel(fullCardEstimate()));
			const cards = host.engine.ahead(
				set.cards.map((_, card) => ({
					op: "render",
					args: {
						set: name,
						card,
						...clock,
						preview: false,
						format: "png",
						lang,
					},
				})),
			);
			stopCards = () => cards.stop();
			for (let i = 0; i < n; i++) {
				run.count(i, n);
				const r = await cards.next();
				if (stop) {
					project.say("Export cancelled.");
					return;
				}
				diagnostics.push(...r.diagnostics);
				// In a language: <lang>/<set>/, as `yoshida render --lang` writes.
				if (r.bin.length) zip[named.names[i]] = r.bin;
				run.count(i + 1, n);
				run.detail(0, `${i + 1} / ${n}`);
			}
			const each = (Date.now() - t0) / Math.max(1, n);
			perCardMs = each * Math.min(host.engine.lanes, Math.max(1, n));
			run.log(
				`Rendered ${n} card(s) in ${formatMs(Date.now() - t0)} (${(each / 1000).toFixed(2)} s per card)`,
			);
			run.step(1);
			// Let the bar show the step before the (blocking) packing.
			await new Promise((r) => setTimeout(r, 0));
			if (stop) {
				project.say("Export cancelled.");
				return;
			}
			// From here on the file is written.
			run.onCancel(null);
			const bytes = zipSync(zip, { level: 0 });
			run.step(2, formatBytes(bytes.length));
			const where = await dest.save(fileName, bytes, "application/zip");
			const errs = errorCount(diagnostics);
			project.say(
				`Exported ${Object.keys(zip).length} card(s)` +
					(errs ? ` with ${errs} error(s)` : "") +
					`. ${where}.`,
			);
			if (errs) {
				showDiagnostics(diagnostics);
				run.log(`${errs} error(s); see the problems panel`, "error");
			}
			run.finish(savedLine(where, bytes.length));
		} catch (e) {
			if (stop) project.say("Export cancelled.");
			else run.fail(`Could not export: ${(e as Error).message ?? e}`);
		} finally {
			stopCards();
			await dest.close();
			host.busy = "";
		}
	}

	/** Shows diagnostics found outside the preview render in the problems panel. */
	function showDiagnostics(diagnostics: Diagnostic[]) {
		host.lastRender = {
			width: 0,
			height: 0,
			missing_urls: [],
			bin: new Uint8Array(),
			diagnostics,
		};
	}

	/**
	 * Every card in one PDF, the pages drawn as vectors (sharp at any zoom,
	 * small files); with `canvas.bleed`, with crop marks. The export dialog
	 * offers pages as images instead.
	 */
	async function exportPdf(language?: unknown) {
		if (!project.currentSet) return;
		track("export", "pdf");
		const lang = langOf(language);
		const info = project.currentSet;
		const set = project.setName;
		const n = info.cards.length;
		const bleed = hasBleed(host.doc?.canvas);
		const named = await quickNames([{ set, ext: "pdf" }], lang);
		if (!named) return;
		const fileName = ownName(
			named,
			`${project.name}-${set}${langTail(lang)}.pdf`,
			lang,
		);
		const dest = await saver.open(fileName, "export");
		if (!dest) return;
		if (onServer)
			return exportOnServer(
				"pdf",
				fileName,
				dest,
				info,
				set,
				lang,
				undefined,
				named.custom[0] ? named.names[0] : undefined,
			);
		host.busy = "Rendering PDF…";
		await sampleIdle;
		const clock = renderClock();
		const run = new Run(
			`Exporting ${n} page${n === 1 ? "" : "s"} as a PDF`,
			[
				["Render the pages", 97],
				["Save", 3],
			],
			"pages",
		);
		try {
			run.step(0, `0 / ${n}`);
			const per = inParallel(fullCardEstimate());
			run.perUnit(per);
			run.count(0, n);
			run.log(
				`Rendering ${n} page(s) in ${hostWord()}${bleed ? " with crop marks" : ""}` +
					(per ? `; about ${formatMs(per * n)} expected` : ""),
			);
			const t0 = Date.now();
			const r = await host.engine.pdf(
				set,
				clock,
				bleed,
				n,
				(done) => {
					run.count(done, n);
					run.detail(0, `${done} / ${n}`);
				},
				{},
				lang,
			);
			const each = (Date.now() - t0) / Math.max(1, n);
			perCardMs = each * Math.min(host.engine.lanes, Math.max(1, n));
			run.log(
				`Rendered ${r.pages} page(s) in ${formatMs(Date.now() - t0)} (${(each / 1000).toFixed(2)} s per page)`,
			);
			run.step(1, formatBytes(r.bin.length));
			const where = r.bin.length
				? await dest.save(
						fileName,
						r.bin,
						"application/pdf",
						named.custom[0] ? named.names[0] : undefined,
					)
				: "";
			const errs = errorCount(r.diagnostics);
			project.say(
				`Exported ${r.pages} page(s)` +
					(bleed ? " with crop marks" : "") +
					(errs ? ` with ${errs} error(s)` : "") +
					(where && `. ${where}.`),
			);
			if (errs) {
				showDiagnostics(r.diagnostics);
				run.log(`${errs} error(s); see the problems panel`, "error");
			}
			if (where) run.finish(savedLine(where, r.bin.length));
			else run.fail("No page was drawn; see the problems panel.");
		} catch (e) {
			run.fail(`Could not export: ${(e as Error).message ?? e}`);
		} finally {
			await dest.close();
			host.busy = "";
		}
	}

	/** Evaluates every card (without drawing) to find errors that depend on card data. */
	async function checkAllCards() {
		if (!project.currentSet) return;
		const n = project.currentSet.cards.length;
		const run = new Run(`Checking ${n} card${n === 1 ? "" : "s"}`, []);
		const doneTitle = `Checked ${n} card${n === 1 ? "" : "s"}`;
		host.busy = "Checking every card…";
		try {
			run.log(
				`Evaluating every card of '${setLabel(project.currentSet, project.sets)}'`,
			);
			const r = await host.engine.checkCards(project.setName, renderClock());
			const errs = errorCount(r.diagnostics);
			const warns = r.diagnostics.filter(
				(d) => d.severity === "warning",
			).length;
			const hints = r.diagnostics.filter((d) => d.severity === "hint").length;
			const plural = (k: number, word: string) =>
				`${k} ${word}${k === 1 ? "" : "s"}`;
			const line = `Checked ${n} card(s): ${errs} error(s), ${warns} warning(s)`;
			project.say(line);
			showDiagnostics(r.diagnostics);
			run.finish(
				line,
				`Checked ${plural(n, "card")}: ${plural(errs, "error")}, ${plural(warns, "warning")}, ${plural(hints, "hint")}.`,
			);
			if (run.live && progress.task) progress.task.title = doneTitle;
		} catch (e) {
			run.fail(`Could not check the cards: ${(e as Error).message}`);
		} finally {
			host.busy = "";
		}
	}

	function b64(data: Uint8Array) {
		let s = "";
		for (let i = 0; i < data.length; i += 0x8000)
			s += String.fromCharCode(...data.subarray(i, i + 0x8000));
		return btoa(s);
	}

	/** `rendererWord()` at the start of a sentence. */
	const Renderer = () => rendererWord().replace(/^t/, "T");
	const serverStages: Record<string, string> = {
		receiving: "receiving the project",
		loading: "loading the project",
		rendering: "rendering the cards",
		packing: "packing the result",
		finished: "finished",
		failed: "stopped with an error",
	};

	/**
	 * Posts one render request (`body`, for a set of `n` cards) to the
	 * server and follows its progress on `run`: `at` are the run's upload,
	 * render and download steps. `ctl.abort` cancels it.
	 */
	function postRender(
		run: Run,
		body: string,
		n: number,
		at: [number, number, number],
		ctl: { abort?: () => void },
	): Promise<{ status: number; blob: Blob }> {
		const [upStep, renderStep, downStep] = at;
		const url = new URL("api/render", document.baseURI).href;
		const job = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
			b.toString(16).padStart(2, "0"),
		).join("");
		const xhr = new XMLHttpRequest();
		let poll: ReturnType<typeof setInterval> | undefined;
		const stopPoll = () => clearInterval(poll);
		ctl.abort = () => {
			stopPoll();
			xhr.abort();
		};
		run.step(upStep, formatBytes(body.length));
		run.log(`Uploading ${formatBytes(body.length)} to ${url} (job ${job})`);
		const t0 = Date.now();
		let tRender = 0;
		let lastStage = "";
		/** The upload is complete: the server works now (upload events, or the server's own stage, say so). */
		const uploaded = () => {
			if (tRender) return;
			tRender = Date.now();
			run.log(`Uploaded in ${formatMs(tRender - t0)}`);
			run.step(renderStep, `0 / ${n}`);
			run.log(`${Renderer()} is rendering ${n} card(s)`);
		};
		const startPoll = () => {
			poll = setInterval(async () => {
				try {
					const res = await fetch(`api/render/progress?job=${job}`, {
						cache: "no-store",
					});
					if (!res.ok) return;
					const p = await res.json();
					if (!p.found || !run.live || xhr.readyState >= 2) return;
					if (p.stage !== "receiving") uploaded();
					if (p.stage !== lastStage) {
						lastStage = p.stage;
						run.log(`${Renderer()}: ${serverStages[p.stage] ?? p.stage}`);
					}
					if (p.total) {
						run.count(p.done, p.total);
						run.detail(renderStep, `${p.done} / ${p.total}`);
					}
				} catch {
					// Progress is optional (older servers do not report it).
				}
			}, 400);
		};
		return new Promise<{ status: number; blob: Blob }>((resolve, reject) => {
			xhr.open("POST", "api/render");
			xhr.responseType = "blob";
			xhr.setRequestHeader("content-type", "application/json");
			xhr.setRequestHeader("x-yoshida-job", job);
			xhr.upload.onprogress = (e) => {
				if (!e.lengthComputable) return;
				run.fraction(e.loaded / e.total);
				run.detail(
					upStep,
					`${formatBytes(e.loaded)} of ${formatBytes(e.total)}`,
				);
			};
			xhr.upload.onload = uploaded;
			xhr.onreadystatechange = () => {
				if (xhr.readyState !== XMLHttpRequest.HEADERS_RECEIVED) return;
				stopPoll();
				if (tRender)
					run.log(
						`${Renderer()} answered ${xhr.status} after ${formatMs(Date.now() - tRender)} of rendering`,
					);
				if (xhr.status === 200) run.step(downStep);
			};
			xhr.onprogress = (e) => {
				if (xhr.status !== 200) return;
				if (e.lengthComputable) {
					run.fraction(e.loaded / e.total);
					run.detail(
						downStep,
						`${formatBytes(e.loaded)} of ${formatBytes(e.total)}`,
					);
				}
			};
			xhr.onload = () => resolve({ status: xhr.status, blob: xhr.response });
			xhr.onerror = () =>
				reject(new Error(`could not reach ${rendererWord()} at ${url}`));
			xhr.onabort = () => reject(new DOMException("cancelled", "AbortError"));
			xhr.send(body);
			startPoll();
		}).finally(stopPoll);
	}

	/** The message (and problems) of a server answer that is not 200. */
	async function serverFailure(res: { status: number; blob: Blob }) {
		const text = await res.blob.text();
		let err: { error?: string; diagnostics?: Diagnostic[] };
		try {
			err = JSON.parse(text);
		} catch {
			err = { error: text.slice(0, 200) || `HTTP ${res.status}` };
		}
		if (err.diagnostics) showDiagnostics(err.diagnostics);
		return (
			`${Renderer()} could not render: ${err.error ?? res.status}` +
			(err.diagnostics?.length
				? ` (${err.diagnostics.length} problem(s), see the problems panel)`
				: "")
		);
	}

	/** The project's files as the JSON of a render request's "files". */
	const filesJson = () =>
		JSON.stringify(
			Object.fromEntries([...project.files].map(([p, d]) => [p, b64(d)])),
		);

	/**
	 * A render request for the project (`fj`: its files from `filesJson`);
	 * null (and the run failed) when it is too big for the server.
	 */
	function serverBody(run: Run, req: object, fj = filesJson()): string | null {
		const threads = host.threads;
		const all = threads ? { ...req, threads } : req;
		const body = `{"files":${fj},${JSON.stringify(all).slice(1)}`;
		const limit = (host.server?.max_body_mb ?? 0) * 1024 * 1024;
		if (limit && body.length > limit) {
			run.fail(
				isDesktop()
					? `The project would be ${formatBytes(body.length)}; the built-in renderer takes up to ${host.server?.max_body_mb} MB.`
					: `The upload would be ${formatBytes(body.length)}; this server accepts up to ${host.server?.max_body_mb} MB (its --max-body-mb setting).`,
			);
			project.say(
				`Render refused: the project is too big for ${isDesktop() ? "the built-in renderer" : "this server"}.`,
			);
			return null;
		}
		return body;
	}

	/**
	 * Renders the whole set on the yoshida server this editor is served from:
	 * uploads the project, follows the server's progress, downloads the result.
	 * The set is the one the export was asked for: another may be shown by the
	 * time the save dialog is answered.
	 */
	async function exportOnServer(
		format: "png" | "pdf",
		fileName: string,
		dest: Destination,
		set: SetInfo,
		name: string,
		lang?: string,
		/** The paths of a ZIP's files, with the language's folder. */
		paths?: string[],
		/** The file's path in a folder, when it is not just its name. */
		path?: string,
	) {
		const n = set.cards.length;
		const clock = renderClock();
		const what = format === "pdf" ? "PDF" : "ZIP";
		// Weights: a rough share of the time on a local network; the bar moves
		// with the bytes sent, the cards the server reports and the bytes received.
		const run = new Run(
			`Rendering ${n} card${n === 1 ? "" : "s"} with ${rendererWord()} (${what})`,
			[
				["Pack the project", 3],
				[isDesktop() ? "Hand the project over" : "Upload to the server", 10],
				[isDesktop() ? "Render" : "Render on the server", 77],
				["Download the result", 8],
				["Save", 2],
			],
		);
		const ctl: { abort?: () => void } = {};
		let stop = false;
		run.onCancel(() => {
			stop = true;
			ctl.abort?.();
		});
		host.busy = isDesktop() ? "Rendering…" : "Rendering on the server…";
		try {
			run.step(0);
			const raw = [...project.files.values()].reduce((a, d) => a + d.length, 0);
			run.log(
				`Packing ${project.files.size} file(s) (${formatBytes(raw)}) of '${project.name}'`,
			);
			// Let the overlay draw before the (blocking) encoding.
			await new Promise((r) => setTimeout(r, 30));
			// The quick PDF has vector pages, like the one made in this browser.
			const body = serverBody(run, {
				set: name,
				...clock,
				format,
				...(format === "pdf" ? { vector: true } : {}),
				...(lang ? { lang } : {}),
			});
			if (!body) return;
			const cancelled = () => project.say("Render cancelled.");
			if (stop) return cancelled();
			const t0 = Date.now();
			const res = await postRender(run, body, n, [1, 2, 3], ctl);
			if (stop) return cancelled();
			if (res.status !== 200) {
				const msg = await serverFailure(res);
				project.say(msg);
				run.fail(msg);
				return;
			}
			const took = Date.now() - t0;
			run.step(4, formatBytes(res.blob.size));
			let data: Blob | Uint8Array = res.blob;
			if (lang && paths) {
				// The server does not put a language's files into its folder.
				const files: Record<string, Uint8Array> = {};
				placeFiles(
					files,
					unzipSync(new Uint8Array(await res.blob.arrayBuffer())),
					new Set(paths),
					lang,
				);
				data = zipSync(files, { level: 0 });
				if (stop) return cancelled();
			}
			run.onCancel(null);
			const where = await dest.save(
				fileName,
				data,
				format === "pdf" ? "application/pdf" : "application/zip",
				path,
			);
			project.say(
				`Rendered ${n} card(s) ${isDesktop() ? "with the built-in renderer" : "on the server"} in ${formatMs(took)}. ${where}.`,
			);
			run.finish(savedLine(where, res.blob.size));
		} catch (e) {
			if ((e as Error).name === "AbortError") project.say("Render cancelled.");
			else {
				const msg = `Could not export: ${(e as Error).message ?? e}`;
				project.say(msg);
				run.fail(msg);
			}
		} finally {
			await dest.close();
			host.busy = "";
		}
	}

	// ------------------------------------------------------- export dialog

	const EXPORT_PREF = "yoshida.export";
	let exportOpen = $state(false);
	/** The language the dialog was opened for (the one Review or Translate shows). */
	let exportLang = $state("");
	let exportButton: HTMLButtonElement | undefined = $state();
	let exportSettings = $state(cleanSettings(loadPref(EXPORT_PREF, {})));
	/** Whether this browser can write WebP, and lossless WebP; null until checked. */
	let webpOk = $state<boolean | null>(null);
	let webpLosslessOk = $state<boolean | null>(null);
	/** Each design's canvas (size, dpi and bleed), measured when the dialog opens. */
	let exportCanvases = $state<Record<string, CanvasInfo>>({});
	let exportMeasuring = $state(false);
	const planSets = $derived<PlanSet[]>(
		project.sets.map((x) => ({
			name: x.name,
			label: setLabel(x, project.sets),
			ok: x.ok,
			cards: x.cards.map((c) => c.id),
			canvas: exportCanvases[x.name] ?? null,
			sheet: x.sheet ?? null,
			back: x.back ?? null,
		})),
	);

	/**
	 * Measures the canvas of every design that can be exported: its size and
	 * dpi can be expressions, so the core evaluates them, at a tiny scale and
	 * without drawing a layer. The shown design is measured on the shown card.
	 */
	async function measureCanvases() {
		const clock = renderClock();
		const k = 1 / 64;
		const out: Record<string, CanvasInfo> = {};
		exportMeasuring = true;
		try {
			for (const x of project.sets) {
				if (!x.ok || !x.cards.length) continue;
				try {
					const r = await host.engine.render({
						set: x.name,
						card: x.name === project.setName ? project.cardIndex : 0,
						...clock,
						preview: true,
						format: "rgba",
						scale: k,
						only: [],
					});
					if (r.canvas_width && r.canvas_height)
						out[x.name] = withCardSizes(
							{
								w: r.canvas_width,
								h: r.canvas_height,
								dpi: (r.dpi ?? 0) / k,
								bleed: (r.bleed ?? 0) / k,
							},
							x.cards,
						);
				} catch {
					// Not measured: the dialog shows its size as unknown.
				}
			}
		} finally {
			exportCanvases = out;
			exportMeasuring = false;
		}
	}

	function openExport(language?: unknown) {
		exportLang = langOf(language) ?? "";
		// Until the measurement is back, the shown design's canvas comes from
		// its last render and its literal dpi and bleed.
		const dpi = getPath(host.doc ?? undefined, ["canvas", "dpi"]);
		const literal = dpi === undefined ? 0 : literalNumber(dpi);
		const bleed = getPath(host.doc ?? undefined, ["canvas", "bleed"]);
		if (
			host.lastRender?.canvas_width &&
			host.lastRender.canvas_height &&
			literal !== undefined &&
			!exportCanvases[project.setName]
		)
			exportCanvases = {
				...exportCanvases,
				[project.setName]: {
					w: host.lastRender.canvas_width,
					h: host.lastRender.canvas_height,
					dpi: literal,
					bleed: (bleed === undefined ? 0 : literalNumber(bleed)) ?? 0,
				},
			};
		exportOpen = true;
		lastNames = null;
		void saver.refresh();
		measureCanvases();
		if (webpOk === null) canEncodeWebp().then((ok) => (webpOk = ok));
		if (webpLosslessOk === null)
			canEncodeLosslessWebp().then((ok) => (webpLosslessOk = ok));
	}

	function closeExport() {
		exportOpen = false;
		requestAnimationFrame(() => exportButton?.focus());
	}

	/** The last estimate's renders; exports wait for them (the PDF builder is shared). */
	let sampleIdle: Promise<unknown> = Promise.resolve();

	/**
	 * One card in each requested format with the dialog's settings, for the
	 * size estimate. Runs one at a time and after a running export is done.
	 */
	function sampleExport(r: SampleRequest): Promise<SampleSet> {
		const run = sampleIdle.then(() => renderSample(r));
		sampleIdle = run.catch(() => {});
		return run;
	}

	async function renderSample(r: SampleRequest): Promise<SampleSet> {
		if (host.busy) throw new Error("an export is running");
		const clock = renderClock();
		const st = r.settings;
		const base = { set: r.set, ...clock, scale: r.scale };
		const out: SampleSet = {};
		const info = project.sets.find((x) => x.name === r.set);
		const want = (f: ExportFormat) => r.formats.includes(f);
		const mean = (v: number[]) =>
			Math.round(v.reduce((a, b) => a + b, 0) / Math.max(1, v.length));
		/** A PNG of each card: the mean size and the pixels. */
		const png = async (
			depth: 8 | 16,
			compression: ExportSettings["pngCompression"],
		) => {
			const bytes: number[] = [];
			let w = 0;
			let h = 0;
			for (const card of r.cards) {
				const x = await host.engine.render({
					...base,
					card,
					preview: false,
					format: depth === 16 ? "png16" : "png",
					compression,
				});
				if (!x.bin.length) return undefined;
				bytes.push(x.bin.length);
				w = x.width;
				h = x.height;
			}
			return { bytes: mean(bytes), w, h };
		};
		if (want("png")) out.png = await png(st.pngDepth, st.pngCompression);
		if (want("sheet")) {
			// The cards on one sheet: it compresses a little better than the cards alone.
			const n = r.cards.length;
			await host.engine.sheetBegin(n, 1);
			for (const card of r.cards)
				await host.engine.sheetCard({ ...base, card });
			const x = await host.engine.sheetFinish(sheetFile(st));
			if (x.bin.length)
				out.sheet = { bytes: x.bin.length, w: x.width, h: x.height };
		}
		if (want("jpeg")) {
			const bytes: number[] = [];
			let w = 0;
			let h = 0;
			for (const card of r.cards) {
				const x = await host.engine.render({
					...base,
					card,
					preview: false,
					...jpegArgs(st),
				});
				if (!x.bin.length) break;
				bytes.push(x.bin.length);
				w = x.width;
				h = x.height;
			}
			if (bytes.length === r.cards.length)
				out.jpeg = { bytes: mean(bytes), w, h };
		}
		if (want("webp")) {
			const bytes: number[] = [];
			let w = 0;
			let h = 0;
			for (const card of r.cards) {
				const x = await host.engine.encode({ ...base, card, preview: false }, [
					webpEncoding(st),
				]);
				w = x.width;
				h = x.height;
				bytes.push(x.files[0]?.length ?? 0);
			}
			if (bytes.every((n) => n > 0)) out.webp = { bytes: mean(bytes), w, h };
		}
		if (want("svg")) {
			const bytes: number[] = [];
			for (const card of r.cards) {
				const x = await host.engine.svg({ ...base, card });
				if (x.bin.length) bytes.push(x.bin.length);
			}
			if (bytes.length === r.cards.length)
				out.svg = { bytes: mean(bytes), w: r.size.w, h: r.size.h };
		}
		if (want("pdf") && info) {
			const marks = cropMarksFor(info, st.cropMarks);
			const pdf = async (cards: number[]) => {
				await host.engine.pdfBegin();
				for (const card of cards)
					await host.engine.pdfPage({
						set: r.set,
						card,
						...clock,
						crop_marks: marks,
						scale: r.scale,
						...(st.pdfVector ? { vector: true } : {}),
					});
				return (await host.engine.pdfFinish()).bin.length;
			};
			// One page, and all the sample cards: what each page adds is the difference.
			const first = await pdf(r.cards.slice(0, 1));
			const all = r.cards.length > 1 ? await pdf(r.cards) : undefined;
			if (first)
				out.pdf = {
					bytes: first,
					w: r.size.w,
					h: r.size.h,
					...(all ? { more: all, pages: r.cards.length } : {}),
					...(st.pdfVector ? {} : { pixels: true }),
				};
		}
		return out;
	}

	type LossySettings = Pick<
		ExportSettings,
		| "jpegQuality"
		| "jpegBackground"
		| "webpQuality"
		| "webpBackground"
		| "sheetFormat"
		| "sheetQuality"
		| "sheetBackground"
	>;

	/** The render arguments of a JPEG card from the core's encoder, as `--jpg` writes it. */
	const jpegArgs = (st: LossySettings) => {
		const o = imageOptions(st, "jpeg");
		return {
			format: "jpg" as const,
			quality: o.quality,
			background: o.background,
		};
	};

	/**
	 * A WebP card from the browser's encoder: its quality 1 (the dialog's 100)
	 * is lossless where the browser writes lossless WebP (Chromium does).
	 */
	const webpEncoding = (st: LossySettings) => {
		const o = imageOptions(st, "webp");
		return {
			type: "image/webp" as const,
			quality: o.quality / 100,
			...(o.background ? { background: o.background } : {}),
		};
	};

	/** The file type of the sheets with its quality and background. */
	const sheetFile = (st: LossySettings) =>
		lossyFields(imageOptions(st, "sheet"));

	/** Crop marks for a set's PDF: the dialog's choice, or on when the design has a bleed. */
	function cropMarksFor(set: SetInfo, mode: ExportSettings["cropMarks"]) {
		if (mode !== "auto") return mode === "on";
		const d = project.files.get(set.design);
		return designHasBleed(d ? new TextDecoder().decode(d) : undefined);
	}

	const mimeOf: Record<string, string> = {
		png: "image/png",
		jpg: "image/jpeg",
		webp: "image/webp",
		svg: "image/svg+xml",
		pdf: "application/pdf",
	};

	/**
	 * Exports with the dialog's settings: card images, PDFs and sheets,
	 * rendered in this browser or (whole designs, every format but the print
	 * layout) on the server; one file downloads as it is, more go into one
	 * ZIP. `template` names the files; a changed one goes into yoshida.json.
	 */
	async function exportWith(st: ExportSettings, template: string) {
		const plan = planExport(
			st,
			project.name,
			planSets,
			project.setName,
			project.cardIndex,
			host.languages,
		);
		if (!plan.files) return;
		const files = exportFiles(plan, st, planSets);
		let named: NamesResult;
		try {
			named = await fileNames(files, template);
		} catch (e) {
			project.say(`Could not export: ${(e as Error).message}`);
			return;
		}
		// The dialog says what is wrong with the names.
		if (named.problem) return;
		const paths = new Map(
			files.map((f, i) => [exportFileKey(f), named.names[i]]),
		);
		const pathOf = (f: NamedFile) => paths.get(exportFileKey(f)) ?? "";
		const pathSet = new Set(named.names);
		const inLang = (l: string | undefined) => (l ? ` in ${l}` : "");
		const fileName = plan.zip
			? plan.fileName
			: ownName(named, plan.fileName, plan.langs[0]);
		// Where a file on its own goes in a folder. The default name of a card's
		// file is just its id, so it goes into its set's folder.
		const pathInFolder = plan.zip
			? undefined
			: named.custom[0] || plan.imageFormats.length
				? named.names[0]
				: plan.pdf && st.scope === "card"
					? named.names[0].replace(/\.pdf$/, `/${safeName(fileName)}`)
					: undefined;
		// Cancelled: the dialog stays, to try again.
		const dest = await saver.open(fileName, "export");
		if (!dest) return;
		exportSettings = st;
		savePref(EXPORT_PREF, st);
		closeExport();
		host.busy = "Exporting…";
		if (template !== (project.outputName ?? ""))
			try {
				await host.setOutputName(template);
			} catch (e) {
				project.say(
					`Not exported: the file names could not be written into yoshida.json (${(e as Error).message}).`,
				);
				await dest.close();
				host.busy = "";
				return;
			}
		await sampleIdle;
		for (const f of st.formats) track("export", f);
		const clock = renderClock();
		// With a target dpi, each design renders at the scale that gives it
		// that dpi. The dialog measures the canvases when it opens; an export
		// started before that is done waits for it.
		if (
			st.resolution === "dpi" &&
			plan.targets.some((t) => !exportCanvases[t.set])
		)
			await measureCanvases();
		const scales = new Map(
			designOutputs(plan, planSets, st).map((o) => [o.set, o.scale]),
		);
		const scaleOf = (set: string) => scales.get(set) ?? st.scale;
		const oneScale = new Set(scales.values()).size === 1;
		// Whole designs go to the server as one request per set and format.
		const viaServer = onServer && st.scope !== "card";
		const remote: ExportFormat[] = viaServer
			? (["png", "jpeg", "webp", "svg", "pdf", "sheet"] as const).filter(
					// The print layout is made in this browser only.
					(f) =>
						st.formats.includes(f) &&
						!(f === "pdf" && st.pdfLayout === "print"),
				)
			: [];
		const local = (f: ExportFormat) =>
			plan.imageFormats.includes(f) && !remote.includes(f);
		const localPng = local("png");
		// JPEG from the core's encoder (the same file as `--jpg`), WebP from
		// the browser's: the core has no WebP encoder in the browser.
		const localJpeg = local("jpeg");
		const localWebp = local("webp");
		const localSvg = local("svg");
		const localPdf = plan.pdf && !remote.includes("pdf");
		const localSheet = plan.sheet && !remote.includes("sheet");
		const passes =
			(localPng ? 1 : 0) +
			(localJpeg ? 1 : 0) +
			(localWebp ? 1 : 0) +
			(localSvg ? 1 : 0) +
			(localPdf ? 1 : 0) +
			(localSheet ? 1 : 0);
		const units = plan.cards * passes;
		const steps: [string, number][] = [
			...(remote.length
				? ([
						["Pack the project", 3],
						[
							isDesktop() ? "Hand the project over" : "Upload to the server",
							10,
						],
						[isDesktop() ? "Render" : "Render on the server", passes ? 50 : 77],
						["Download the result", 8],
					] as [string, number][])
				: []),
			...(passes
				? ([[`Render in ${hostWord()}`, remote.length ? 27 : 94]] as [
						string,
						number,
					][])
				: []),
			["Pack the zip", plan.zip ? 4 : 0.5],
			["Save", 2],
		];
		const at = { local: remote.length ? 4 : 0, pack: steps.length - 2 };
		const run = new Run(
			plan.zip
				? `Exporting ${plan.files} files into ${fileName}`
				: `Exporting ${fileName}`,
			steps,
			// Each card is rendered once per pass (PNG, JPEG, WebP, SVG, PDF, sheet).
			passes > 1 ? "renders" : "cards",
		);
		let stop = false;
		const ctl: { abort?: () => void } = {};
		/** Cards being drawn ahead (`Engine.ahead`). */
		const drawing = new Set<{ stop: () => void }>();
		const ahead = <T>(list: CardRequest[]) => {
			const a = host.engine.ahead<T>(list);
			drawing.add(a);
			return a;
		};
		/** The next card drawn ahead; undefined after a cancel. */
		const taken = (a: Ahead<RenderResult> | null) =>
			a?.next().catch((e) => {
				if (stop) return undefined;
				throw e;
			});
		run.onCancel(() => {
			stop = true;
			ctl.abort?.();
			for (const a of drawing) a.stop();
		});
		const cancelled = () => {
			project.say("Export cancelled.");
		};
		const out: Record<string, Uint8Array> = {};
		const diagnostics: Diagnostic[] = [];
		const t0 = Date.now();
		try {
			if (plan.skipped.length)
				run.log(`Skipped (they have errors): ${plan.skipped.join(", ")}`);
			if (remote.length) {
				run.step(0);
				run.log(`Packing ${project.files.size} file(s) of '${project.name}'`);
				await new Promise((r) => setTimeout(r, 30));
				const fj = filesJson();
				for (const [ti, t] of plan.targets.entries()) {
					const info = project.sets.find((x) => x.name === t.set);
					if (!info) continue;
					for (const f of remote) {
						if (stop) return cancelled();
						if (f === "sheet" && plan.noSheet.includes(t.set)) continue;
						const req = {
							set: t.set,
							...clock,
							...(t.lang ? { lang: t.lang } : {}),
							format: f === "png" && st.pngDepth === 16 ? "png16" : f,
							// JPEG and WebP: "jpg" or "webp" with "quality" and "background".
							...(f === "jpeg" || f === "webp"
								? lossyFields(imageOptions(st, f))
								: f === "sheet"
									? sheetFile(st)
									: {}),
							scale: scaleOf(t.set),
							...(f === "png" ? { compression: st.pngCompression } : {}),
							...(f === "sheet"
								? {
										sheet: {
											cols: st.sheetCols,
											rows: st.sheetRows,
											last: st.sheetLast,
										},
										...(st.sheetLast === "back" && st.sheetBack
											? { back: st.sheetBack }
											: {}),
									}
								: {}),
							...(f === "pdf"
								? {
										crop_marks: cropMarksFor(info, st.cropMarks),
										vector: st.pdfVector,
									}
								: {}),
						};
						run.log(
							`Design ${ti + 1} of ${plan.targets.length}: '${setLabel(info, project.sets)}'${inLang(t.lang)} as ${formatLabels[f]} at ${formatScale(scaleOf(t.set))} with ${rendererWord()}`,
						);
						const body = serverBody(run, req, fj);
						if (!body) return;
						const res = await postRender(
							run,
							body,
							t.cards.length,
							[1, 2, 3],
							ctl,
						);
						if (res.status !== 200) {
							const msg = await serverFailure(res);
							project.say(msg);
							run.fail(msg);
							return;
						}
						const bytes = new Uint8Array(await res.blob.arrayBuffer());
						if (f === "pdf")
							out[pathOf({ set: t.set, lang: t.lang, ext: "pdf" })] = bytes;
						// The server names the files of its ZIP with the same core.
						else placeFiles(out, unzipSync(bytes), pathSet, t.lang);
					}
				}
			}
			if (passes) {
				run.step(at.local, `0 / ${units}`);
				run.log(
					oneScale
						? `Rendering ${plan.cards} card(s) at ${formatScale(scaleOf(plan.targets[0].set))} in ${hostWord()}`
						: `Rendering ${plan.cards} card(s) in ${hostWord()}, each design at the scale for ${st.dpi} dpi`,
				);
				// Time grows with the pixels: the scale squared, per card.
				const area =
					plan.targets.reduce(
						(a, t) => a + t.cards.length * scaleOf(t.set) ** 2,
						0,
					) / Math.max(1, plan.cards);
				const per = fullCardEstimate();
				run.perUnit(inParallel(per ? per * area : null));
				let done = 0;
				const tick = () => {
					done++;
					run.count(done, units);
					run.detail(at.local, `${done} / ${units}`);
				};
				run.count(0, units);
				for (const t of plan.targets) {
					const info = project.sets.find((x) => x.name === t.set);
					if (!info) continue;
					const scale = scaleOf(t.set);
					const { lang } = t;
					if (!oneScale || lang)
						run.log(
							`'${setLabel(info, project.sets)}'${inLang(lang)} at ${formatScale(scale)}`,
						);
					const base = { set: t.set, lang, ...clock, preview: false, scale };
					// Each card in each format, in the order the loop takes them.
					const images = ahead<RenderResult & { files?: Uint8Array[] }>(
						t.cards.flatMap((card): CardRequest[] => [
							...(localPng
								? [
										{
											op: "render" as const,
											args: {
												...base,
												card,
												format: st.pngDepth === 16 ? "png16" : "png",
												compression: st.pngCompression,
											},
										},
									]
								: []),
							...(localJpeg
								? [
										{
											op: "render" as const,
											args: { ...base, card, ...jpegArgs(st) },
										},
									]
								: []),
							...(localWebp
								? [
										{
											op: "encode" as const,
											args: { ...base, card },
											encodings: [webpEncoding(st)],
										},
									]
								: []),
							...(localSvg
								? [
										{
											op: "svg" as const,
											args: { set: t.set, lang, card, ...clock, scale },
										},
									]
								: []),
						]),
					);
					for (const i of t.cards) {
						const one = { set: t.set, lang, card: i };
						if (localPng) {
							const r = await images.next();
							if (stop) return cancelled();
							diagnostics.push(...r.diagnostics);
							if (r.bin.length) out[pathOf({ ...one, ext: "png" })] = r.bin;
							tick();
						}
						if (localJpeg) {
							const r = await images.next();
							if (stop) return cancelled();
							diagnostics.push(...r.diagnostics);
							if (r.bin.length) out[pathOf({ ...one, ext: "jpg" })] = r.bin;
							tick();
						}
						if (localWebp) {
							const r = await images.next();
							if (stop) return cancelled();
							diagnostics.push(...r.diagnostics);
							const data = r.files?.[0];
							if (data?.length) out[pathOf({ ...one, ext: "webp" })] = data;
							tick();
						}
						if (localSvg) {
							const r = await images.next();
							if (stop) return cancelled();
							diagnostics.push(...r.diagnostics);
							if (r.bin.length) out[pathOf({ ...one, ext: "svg" })] = r.bin;
							tick();
						}
					}
					if (localPdf && !plan.noPdf.includes(t.set)) {
						const marks = cropMarksFor(info, st.cropMarks);
						const print = st.pdfLayout === "print";
						await host.engine.pdfBegin(
							print ? printRequest(st, marks) : undefined,
						);
						const back = print
							? project.sets.find(
									(x) => x.name === st.printBack && x.ok && x.cards.length,
								)
							: undefined;
						if (back) {
							const r = await host.engine.pdfBack({
								set: back.name,
								lang,
								card: 0,
								...clock,
								scale,
								...(st.pdfVector ? { vector: true } : {}),
							});
							diagnostics.push(...r.diagnostics);
						}
						let misfits = 0;
						// The pages are drawn and compressed ahead.
						const pages = host.engine.parallel
							? ahead<RenderResult>(
									t.cards.map((card) => ({
										op: "render",
										args: {
											...base,
											card,
											format: "page",
											crop_marks: marks && !print,
											...(st.pdfVector ? { vector: true, print } : {}),
										},
									})),
								)
							: null;
						for (const i of t.cards) {
							const drawn = await taken(pages);
							if (stop) {
								await host.engine.pdfFinish();
								return cancelled();
							}
							// Nothing was drawn: asked again, for the same answer as ever.
							const page = drawn?.bin.length ? drawn : null;
							const r = await host.engine.pdfPage(
								{
									set: t.set,
									lang,
									card: i,
									...clock,
									crop_marks: marks,
									scale,
									...(st.pdfVector ? { vector: true } : {}),
								},
								page?.bin,
							);
							if (stop) {
								await host.engine.pdfFinish();
								return cancelled();
							}
							diagnostics.push(...(page ?? r).diagnostics);
							if (r.fits === false) misfits++;
							tick();
						}
						const r = await host.engine.pdfFinish();
						if (r.bin.length)
							out[pathOf({ set: t.set, lang, ext: "pdf" })] = r.bin;
						if (print && r.cols)
							run.log(
								`Print layout of '${setLabel(info, project.sets)}': ${r.cols} × ${r.rows} cards a page, ${r.pages} page(s)${back ? `, backs from '${setLabel(back, project.sets)}' for flip on ${st.duplex} edge` : ""}`,
							);
						if (misfits)
							run.log(
								`${misfits} card(s) of '${setLabel(info, project.sets)}' are not the size of the first one: centred on their place and cut to it`,
							);
					}
					if (localSheet && plan.noSheet.includes(t.set)) {
						// The back of the other sets' sheets: no sheets of its own.
						for (const _ of t.cards) tick();
					} else if (localSheet) {
						// Each sheet takes its fronts in order, then the kept last
						// cell (core/sheetplan.zig): the back, a card of the set, or
						// nothing for blank.
						const last = st.sheetLast;
						const layout = planSheets(
							t.cards,
							info.cards.map((c) => c.id),
							st.sheetCols,
							st.sheetRows,
							last,
						);
						const back =
							last === "back" ? resolveBack(st.sheetBack, planSets) : null;
						const many = layout.sheets.length > 1;
						const lastNote =
							last === "none"
								? ""
								: `, last cell ${last === "back" ? `back ${st.sheetBack}` : last}`;
						const fronts = host.engine.parallel
							? ahead<RenderResult>(
									layout.sheets.flat().map((card) => ({
										op: "render",
										args: { ...base, card, format: "rgba" },
									})),
								)
							: null;
						for (const [k, cards] of layout.sheets.entries()) {
							await host.engine.sheetBegin(st.sheetCols, st.sheetRows);
							for (const i of cards) {
								const drawn = await taken(fronts);
								if (stop) {
									await host.engine.sheetFinish();
									return cancelled();
								}
								const card = drawn?.bin.length ? drawn : null;
								const r = await host.engine.sheetCard(
									{
										set: t.set,
										lang,
										card: i,
										...clock,
										scale,
										...(card
											? {
													width: card.width,
													height: card.height,
													dpi: card.dpi,
												}
											: {}),
									},
									card?.bin,
								);
								if (stop) {
									await host.engine.sheetFinish();
									return cancelled();
								}
								diagnostics.push(...(card ?? r).diagnostics);
								tick();
							}
							const extra = back
								? back
								: layout.reserved >= 0
									? { set: t.set, card: layout.reserved }
									: null;
							if (extra) {
								const r = await host.engine.sheetCard({
									...extra,
									lang,
									...clock,
									scale,
									slot: layout.lastSlot,
								});
								diagnostics.push(...r.diagnostics);
							}
							const r = await host.engine.sheetFinish(sheetFile(st));
							if (!r.bin.length) continue;
							out[
								pathOf({
									set: t.set,
									lang,
									ext: fileExt(st.sheetFormat),
									...(many ? { sheet: k + 1 } : {}),
								})
							] = r.bin;
							run.log(
								`Sheet ${k + 1} of '${setLabel(info, project.sets)}': ${r.cards} card(s)${lastNote}, ${r.width} × ${r.height} px`,
							);
						}
						// The reserved card is not drawn as a front.
						if (layout.reserved >= 0 && t.cards.includes(layout.reserved))
							tick();
					}
				}
				if (area === 1 && localPng && passes === 1)
					perCardMs =
						((Date.now() - t0) / Math.max(1, plan.cards)) *
						Math.min(host.engine.lanes, Math.max(1, plan.cards));
				run.log(`Rendered in ${formatMs(Date.now() - t0)}`);
			}
			// Problems in a design come back with every card; keep one of each.
			const seen = new Set<string>();
			const problems = diagnostics.filter((d) => {
				const key = JSON.stringify(d);
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			});
			const names = Object.keys(out);
			if (!names.length) {
				if (problems.length) showDiagnostics(problems);
				run.fail("Nothing was drawn; see the problems panel.");
				return;
			}
			run.step(at.pack);
			await new Promise((r) => setTimeout(r, 0));
			// Pressed while the last sheet or PDF was made, or its answer came in.
			if (stop) return cancelled();
			// From here on the file is written.
			run.onCancel(null);
			const bytes = plan.zip ? zipSync(out, { level: 0 }) : out[names[0]];
			run.step(at.pack + 1, formatBytes(bytes.length));
			const ext = fileName.slice(fileName.lastIndexOf(".") + 1);
			const where = await dest.save(
				fileName,
				bytes,
				mimeOf[ext] ?? "application/zip",
				pathInFolder,
			);
			const errs = errorCount(problems);
			project.say(
				`Exported ${names.length} file(s)` +
					(errs ? ` with ${errs} error(s)` : "") +
					(plan.skipped.length
						? `; skipped ${plan.skipped.length} design(s) with errors`
						: "") +
					`. ${where}.`,
			);
			if (errs) {
				showDiagnostics(problems);
				run.log(`${errs} error(s); see the problems panel`, "error");
			}
			run.finish(savedLine(where, bytes.length));
		} catch (e) {
			if ((e as Error).name === "AbortError") cancelled();
			else run.fail(`Could not export: ${(e as Error).message ?? e}`);
		} finally {
			// After an error or a cancel, what was still to be drawn.
			for (const a of drawing) a.stop();
			await dest.close();
			host.busy = "";
		}
	}

	/**
	 * One export at a time: they share the builders of PDFs and sheets, and a
	 * second click can come before anything shows that the first one runs.
	 */
	let exporting = false;
	const alone =
		<A extends unknown[]>(run: (...args: A) => Promise<void>) =>
		async (...args: A) => {
			if (exporting) return;
			exporting = true;
			try {
				await run(...args);
			} finally {
				exporting = false;
			}
		};

	/** Another project: what was measured belongs to the previous one. */
	function reset() {
		exportCanvases = {};
		perCardMs = 0;
		lastNames = null;
	}

	return {
		reset,
		get onServer() {
			return onServer;
		},
		get open() {
			return exportOpen;
		},
		get button() {
			return exportButton;
		},
		set button(el) {
			exportButton = el;
		},
		get settings() {
			return exportLang
				? { ...exportSettings, langs: [exportLang] }
				: exportSettings;
		},
		get webpOk() {
			return webpOk;
		},
		get webpLosslessOk() {
			return webpLosslessOk;
		},
		get measuring() {
			return exportMeasuring;
		},
		get planSets() {
			return planSets;
		},
		exportPng: alone(exportPng),
		exportZip: alone(exportZip),
		exportPdf: alone(exportPdf),
		checkAllCards,
		openExport,
		closeExport,
		sampleExport,
		exportWith: alone(exportWith),
		fileNames,
	};
}
