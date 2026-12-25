<script lang="ts">
	import { unzipSync, zipSync } from "fflate";
	import { onMount, setContext, tick, untrack } from "svelte";
	import type { GotoTarget } from "./lib/builder/complete";
	import Inspector from "./lib/builder/Inspector.svelte";
	import LayerTree from "./lib/builder/LayerTree.svelte";
	import { pictureSize } from "./lib/builder/picture";
	import ParamsPanel from "./lib/builder/ParamsPanel.svelte";
	import Stage, { type Sprite } from "./lib/builder/Stage.svelte";
	import { hostWord, isDesktop, keptWhere, rendererWord } from "./lib/desktop.ts";
	import CardForm from "./lib/CardForm.svelte";
	import TelemetryNotice from "./lib/telemetry/TelemetryNotice.svelte";
	import TelemetryWindow from "./lib/telemetry/TelemetryWindow.svelte";
	import {
		initTelemetry,
		noticeDue,
		openSettings as openPrivacy,
		telemetry,
		track,
		trackOnce,
	} from "./lib/telemetry/state.svelte";
	import Logo from "./lib/ui/Logo.svelte";
	import ThemeToggle from "./lib/ui/ThemeToggle.svelte";
	import {
		type AlignMode,
		alignLayers,
		ancestorsOf,
		childrenOf,
		clone,
		deleteLayer,
		distributeLayers,
		effectiveLayer,
		findLayer,
		type Gesture,
		getPath,
		groupLayers,
		type HandleMode,
		hasPointRun,
		identRe,
		insertLayer,
		isDivider,
		isGroup,
		isObj,
		type Json,
		type LayerType,
		layerAtPointer,
		layerPointer,
		layersOf,
		layerTypes,
		literalNumber,
		moveIntoGroup,
		moveLayers,
		movePoint,
		newContainer,
		newLayer,
		type Obj,
		type Placed,
		paramsOf,
		parentOf,
		pasteLayers,
		referencesTo,
		renameEnumOption,
		renameItemOption,
		renameItemValueInCards,
		renameLayer,
		renameParam,
		renameParamInCards,
		renameValueInCards,
		reorderLayer,
		resizeLayer,
		rotateLayer,
		stepLayer,
		ungroupLayer,
		uniqueId,
		usesName,
	} from "./lib/design";
	import {
		componentAround,
		componentDetail,
		componentLabel,
		componentPath,
		componentSummaries,
		detached,
		expandIncludes,
		extractPlan,
		freePrefix,
		includeBlocker,
		includedPaths,
		includeOf,
		includersOf,
		newComponent,
		type ReadText,
		renameArgEverywhere,
		sharedNeeds,
		splitIncludes,
	} from "./lib/components";
	import ComponentsWindow from "./lib/components/ComponentsWindow.svelte";
	import ComponentHost from "./lib/components/ComponentHost.svelte";
	import {
		type Borrowed,
		borrowedNames,
		focusBox,
		hostLayout,
		hostSpot,
		type Missing,
		missingNames,
		paramDefaults,
		paramFromHost,
		passArgEverywhere,
	} from "./lib/components/host";
	import { type LayerTag, layerTags, tagLabel } from "./lib/tags";
	import {
		type CheckResult,
		type ComponentPreview,
		type ComponentSummary,
		componentSetName,
		type CoreLimits,
		type Diagnostic,
		Engine,
		type Param,
		renderClock,
		type RenderResult,
		type SetInfo,
	} from "./lib/engine";
	import { listKeys as listKeysOf } from "./lib/expr/catalog";
	import { LIVE_CONTEXT, type LiveContext } from "./lib/expr/live";
	import { describeFile } from "./lib/filetypes";
	import Problems from "./lib/Problems.svelte";
	import {
		baseOf,
		dirOf,
		findRefs,
		freePath,
		isKeep,
		join,
		keepName,
		pathsUnder,
		rewriteRefs,
		usedBy,
	} from "./lib/paths";
	import {
		blankCards,
		blankDesign,
		bytesOf,
		type CardListOp,
		cardIdRe,
		type Example,
		editCardList,
		type Files,
		filesFromInput,
		filesFromZip,
		formatJson,
		importPath,
		isImage,
		isPicture,
		pictureUrl,
		isText,
		listExamples,
		loadExample,
		MANIFEST,
		PROJECT_EXT,
		PROJECT_MIME,
		projectFileRe,
		projectZip,
		slug,
		textOf,
		newProjectFiles,
		withSet,
		cardsCsv,
	} from "./lib/project";
	import {
		type QaDoc,
		type QaMark,
		QA_FILE,
		cardHash,
		contentHash,
		designFingerprint,
		parseQa,
		reconcileQa,
		statusOf,
		openComments,
		withComment,
		withCommentEdit,
		withMark,
		withoutComment,
		needsReview,
		type QaComment,
		writeQa,
	} from "./lib/qa";
	import {
		activeBackend,
		backendById,
		type FolderLink,
	} from "./lib/folder/backend";
	import type { Sigs } from "./lib/folder/sync";
	// The desktop app's backend first: it wins wherever both are supported.
	import "./lib/folder/native";
	import "./lib/folder/browser";
	import { Project } from "./lib/state/project.svelte";
	import { Review } from "./lib/state/review.svelte";
	import { THUMB_H, THUMB_W, Watch } from "./lib/state/watch.svelte";
	import { paramsThatChangeLook, setCanvas } from "./lib/watch";
	import WatchStrip from "./lib/ui/WatchStrip.svelte";
	import {
		createExporter,
		type ServerInfo,
	} from "./lib/state/exporter.svelte";
	import { Autosave } from "./lib/state/autosave.svelte";
	import { FolderSync } from "./lib/state/folder.svelte";
	import { withValue } from "./lib/projectstage/manifest";
	import SaveHost from "./lib/saveto/SaveHost.svelte";
	import { saver } from "./lib/saveto/saver.svelte";
	import { History, type Snapshot } from "./lib/state/history.svelte";
	import { DesignPanels } from "./lib/state/layout.svelte";
	import SettingsWindow from "./lib/settings/SettingsWindow.svelte";
	import { appThreads, budget, closeSettings, computer, openSettings, prefs, setLabel, setLabelByName, settingsWindow } from "./lib/settings/state.svelte";
	import {
		deleteProject,
		formatAge,
		formatSize,
		lastProject,
		listProjects,
		loadFolder,
		loadProject,
		newProjectId,
		type ProjectMeta,
		setLastProject,
	} from "./lib/store";
	import CardBrowser from "./lib/ui/CardBrowser.svelte";
	import CardList from "./lib/ui/CardList.svelte";
	import QaControl from "./lib/ui/QaControl.svelte";
	import QaBadge from "./lib/ui/QaBadge.svelte";
	import CardPicker from "./lib/ui/CardPicker.svelte";
	import SetPicker from "./lib/ui/SetPicker.svelte";
	import DialogHost from "./lib/ui/DialogHost.svelte";
	import ExportDialog from "./lib/ui/ExportDialog.svelte";
	import {
		type CanvasInfo,
		canEncodeLosslessWebp,
		canEncodeWebp,
		cleanSettings,
		designHasBleed,
		designOutputs,
		type ExportFormat,
		type ExportSettings,
		formatLabels,
		formatScale,
		hasBleed,
		imageOptions,
		lossyFields,
		printRequest,
		type PlanSet,
		type SampleRequest,
		type SampleSet,
		planExport,
		setMaxSide,
		planSheets,
		resolveBack,
		withCardSizes,
	} from "./lib/exportPlan";
	import {
		type DragPreview,
		dragLabels,
		type PreviewQuality,
		previewScale,
		qualityLabels,
		thumbScale,
	} from "./lib/quality";
	import { loadPref, savePref } from "./lib/ui/drag";
	import FileBrowser from "./lib/ui/FileBrowser.svelte";
	import Icon, { layerIcon } from "./lib/ui/Icon.svelte";
	import MenuHost from "./lib/ui/MenuHost.svelte";
	import {
		askText,
		askTextChecks,
		chooseAction,
		confirmAction,
		type MenuItem,
		openMenu,
		overlay,
	} from "./lib/ui/overlay.svelte";
	import ProgressHost from "./lib/ui/ProgressHost.svelte";
	import {
		formatBytes,
		formatMs,
		progress,
		Run,
	} from "./lib/ui/progress.svelte";
	import Select from "./lib/ui/Select.svelte";
	import PanelSplit from "./lib/ui/PanelSplit.svelte";
	import TooltipHost from "./lib/ui/TooltipHost.svelte";
	import Window from "./lib/ui/Window.svelte";
	import JumpPalette from "./lib/ui/JumpPalette.svelte";
	import type { CheckRow } from "./lib/translate/langcheck";
	import { TranslateUi } from "./lib/translate/state.svelte";
	import { ProjectStageUi } from "./lib/projectstage/state.svelte";
	import { ReviewStageUi } from "./lib/review/state.svelte";
	import { forgetPictures } from "./lib/review/approved";
	import { SearchUi } from "./lib/search/state.svelte";
	import type { ReplacePlan, Spot as MatchSpot } from "./lib/search/find";
	import { Backups, restoreBrowserData } from "./lib/backup/state.svelte";
	import { readBrowserData } from "./lib/backup/archive";
	import type { Go as ProjectGo } from "./lib/projectstage/go";
	import { cardText, hasBom, setCardValueById } from "./lib/data/cardsfile";
	import { DataUi } from "./lib/data/state.svelte";
	import StageTabs from "./lib/ui/StageTabs.svelte";
	import { type JumpItem, jumpItems } from "./lib/jump";
	import { type Place as Spot, STAGES, type Stage as StageName } from "./lib/place";
	import { Address } from "./lib/state/address.svelte";
	import FunctionsWindow from "./lib/expr/FunctionsWindow.svelte";
	import {
		closeFunctions,
		functionsRef,
		openFunctions,
	} from "./lib/expr/functionsRef.svelte";
	import FontsWindow, {
		type FontAdd,
		type FontsTarget,
	} from "./lib/fonts/FontsWindow.svelte";
	import {
		findLicense,
		fontEntryPath,
		licenseKind,
		previewFace,
		previewTextOf,
	} from "./lib/fonts/project";

	// CodeMirror is only needed in the Advanced view; load it on demand.
	const loadEditor = () => import("./lib/Editor.svelte");

	// The stages other than Design and the search window are loaded on first
	// use (and in the background once the engine has started), so the code the
	// editor needs to start stays small.
	type Comp<T extends { default: unknown }> = T["default"];
	let DataStage = $state<Comp<typeof import("./lib/data/DataStage.svelte")>>();
	let ProjectStage =
		$state<Comp<typeof import("./lib/projectstage/ProjectStage.svelte")>>();
	let ReviewStage = $state<Comp<typeof import("./lib/review/ReviewStage.svelte")>>();
	let TranslateStage =
		$state<Comp<typeof import("./lib/translate/TranslateStage.svelte")>>();
	let SearchWindow = $state<Comp<typeof import("./lib/search/SearchWindow.svelte")>>();
	let LangCheckWindow =
		$state<Comp<typeof import("./lib/translate/LangCheckWindow.svelte")>>();
	const lazyParts = {
		data: () =>
			import("./lib/data/DataStage.svelte").then((m) => (DataStage = m.default)),
		project: () =>
			import("./lib/projectstage/ProjectStage.svelte").then(
				(m) => (ProjectStage = m.default),
			),
		review: () =>
			import("./lib/review/ReviewStage.svelte").then(
				(m) => (ReviewStage = m.default),
			),
		translate: () =>
			import("./lib/translate/TranslateStage.svelte").then(
				(m) => (TranslateStage = m.default),
			),
		search: () =>
			import("./lib/search/SearchWindow.svelte").then(
				(m) => (SearchWindow = m.default),
			),
		langcheck: () =>
			import("./lib/translate/LangCheckWindow.svelte").then(
				(m) => (LangCheckWindow = m.default),
			),
	};
	const lazyAsked = new Set<string>();
	function loadPart(name: string) {
		const load = lazyParts[name as keyof typeof lazyParts];
		if (!load || lazyAsked.has(name)) return;
		lazyAsked.add(name);
		load().catch((e) => {
			lazyAsked.delete(name);
			console.error(e);
		});
	}

	const engine = new Engine();
	$effect(() => engine.setBudget(budget()));
	// "dev" for a preview build, known once the engine has loaded.
	let channel = $state("");

	/** The open project and the place in it (see lib/state/project). */
	const project = new Project(() => componentSets);
	/** The place in the address bar (see lib/state/address). */
	const address = new Address(project, goPlace);
	/** The place the page was opened at, until the first check of its project. */
	let arriving: Spot | null = null;
	/**
	 * A project being opened: its name and the step it is in. Shown over the
	 * preview until the first card is drawn (see refresh).
	 */
	let loading = $state<{ name: string; step: number; label: string } | null>(
		null,
	);
	const loadSteps = ["Reading files", "Checking designs", "Drawing the first card"];
	function loadStep(step: number) {
		if (loading) loading = { ...loading, step, label: loadSteps[step] };
	}
	let fatal = $state("");
	let examples: Example[] = $state([]);
	let selected: string | null = $state(null);
	let lastRender = $state.raw<RenderResult | null>(null);
	let renderMs = $state(0);
	/** Proxy scale of the render that took `renderMs`. */
	let renderScale = 1;
	let jump: { line: number; col: number; nonce: number } | null =
		$state(null);
	let sidePanel: "card" | "files" = $state("card");
	let server = $state<ServerInfo | null>(null);
	let useServer = $state(false);
	let busy = $state("");

	// Builder state
	let mode: "build" | "code" = $state("build");
	let leftTab: "layers" | "params" | "card" | "files" = $state("layers");
	/** Beside the canvas: the inspector (layer or design) or the current card. Kept in this browser. */
	const rightTabKey = "yoshida.rightTab";
	let rightTab = $state<"inspect" | "card">(
		loadPref(rightTabKey, { tab: "inspect" as "inspect" | "card" }).tab === "card" ? "card" : "inspect",
	);
	function setRightTab(t: "inspect" | "card") {
		rightTab = t;
		savePref(rightTabKey, { tab: t });
	}
	// Go to definition from an expression field (Ctrl/Cmd+click, F12): which
	// param, inspector part or layer to bring into view; `n` makes each request new.
	let paramFocus: { name: string; n: number } | null = $state(null);
	let inspectorFocus: { key: string; n: number } | null = $state(null);
	let layerReveal: { id: string; n: number } | null = $state(null);
	let gotoCount = 0;

	function goto(t: GotoTarget) {
		const n = ++gotoCount;
		if (t.kind === "param") {
			leftTab = "params";
			paramFocus = { name: t.name, n };
		} else if (t.kind === "layer") {
			project.selectedLayers = [t.id];
			leftTab = "layers";
			layerReveal = { id: t.id, n };
		} else if (t.kind === "repeat") {
			project.selectedLayers = [t.layer];
			inspectorFocus = { key: "repeat", n };
			if (leftTab === "layers") layerReveal = { id: t.layer, n };
		} else {
			project.selectedLayers = [];
			inspectorFocus = { key: `${t.kind}:${t.name}`, n };
		}
	}
	setContext("yoshida-goto", goto);
	// Live values in the formula panel: the field evaluated for the card on
	// the stage.
	const live: LiveContext = {
		card: () => {
			const s = currentSet;
			const c = currentCard;
			return s && c ? `${c.id} (${project.cardIndex + 1}/${s.cards.length})` : null;
		},
		eval: (path, src) => {
			const t = exprTarget(path);
			return t
				? engine.eval(t.set, t.path, src, t.card, renderClock(), t.preview)
				: Promise.resolve(null);
		},
		scope: (path) => {
			const t = exprTarget(path);
			return t ? engine.scope(t.set, t.path, t.preview) : Promise.resolve(null);
		},
		design: () => doc,
		extract: (next, path, text) =>
			editDoc((d) => {
				for (const key of ["consts", "functions"])
					if (next[key] !== undefined) d[key] = next[key] as Json;
				setPointer(d, path, text);
			}, "extract"),
	};

	/** Sets the value at a JSON pointer of `d` (the parents exist: it is a field being edited). */
	function setPointer(d: Obj, path: string, v: string) {
		const segs = path
			.split("/")
			.slice(1)
			.map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
		let cur: unknown = d;
		for (const seg of segs.slice(0, -1))
			cur = (cur as Record<string, unknown> | undefined)?.[seg];
		if (cur && typeof cur === "object")
			(cur as Record<string, unknown>)[segs[segs.length - 1]] = v;
	}
	setContext(LIVE_CONTEXT, live);
	const selectedLayer = $derived(
		project.selectedLayers.length === 1 ? project.selectedLayers[0] : null,
	);
	let locked = $state.raw(new Set<string>());
	let image = $state.raw<ImageData | null>(null);
	/** Counts design picks, so a pick still waiting for its frame yields to a newer one. */
	let pickId = 0;
	/** The design just picked, shown in the picker until the editor has switched to it. */
	let pickedName = $state<string | null>(null);
	/** The label of the design being switched to, while the editor swaps and draws it. */
	let switching = $state<string | null>(null);
	/** Canvas size of the last render (the image is smaller for a proxy render). */
	let imageSize = $state.raw<{ w: number; h: number } | null>(null);
	let layout = $state.raw<Placed[]>([]);
	let stale = $state(false);
	/** Preview renders in flight: shows the "Drawing…" chip over the stage. */
	let drawing = $state(0);
	/** Files being put into the worker by writeFiles: a thumbnail render waits. */
	let writing = 0;

	// Proxy renders: the preview renders as many pixels as the screen shows.
	const qualityKey = "yoshida.preview";
	let previewQuality = $state<PreviewQuality>(
		loadPref(qualityKey, { quality: "auto" as PreviewQuality }).quality,
	);
	/** Screen (CSS) pixels per canvas pixel on the stage; 0 until it is laid out. */
	let stageShown = $state(0);
	/** The stage's size and whether the card is fitted to it (zoom not set by hand). */
	let stageBox = $state({ w: 0, h: 0, fit: true });
	/** The scale of the picture on the stage. */
	let shownScale = 1;
	/** The scale of the newest preview render asked for (it may still be on its way). */
	let requestedScale = 0;
	const dpr = () =>
		typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
	const wantedScale = $derived.by(() => {
		const c = canvasSize;
		// A fitted card is sized by the design it is switched to, not by the
		// picture still on the stage: its fit zoom is known before it is drawn,
		// so a switch renders once instead of twice. The design's own canvas
		// numbers stand in for the card's (a card with its own size renders
		// again after the first picture, as before).
		const canvasDoc = inHost ? hostDoc : doc;
		const lit = {
			w: literalNumber(getPath(canvasDoc ?? undefined, ["canvas", "width"])),
			h: literalNumber(getPath(canvasDoc ?? undefined, ["canvas", "height"])),
		};
		const target =
			(!editingComponent || inHost) && lit.w && lit.h ? { w: lit.w, h: lit.h } : c;
		// Before the stage is laid out, assume it is about 1400 pixels wide.
		const shown =
			stageBox.fit && stageBox.w > 0
				? Math.min(
						(stageBox.w - 32) / target.w,
						(stageBox.h - 32) / target.h,
						4,
					)
				: stageShown || Math.min(1, 1400 / Math.max(c.w, c.h, 1));
		return previewScale(previewQuality, shown, dpr());
	});
	// A zoom or quality change that needs a sharper (or allows a cheaper) picture.
	// Only the picture changes, no file: draw it again without the project
	// check a refresh starts (the check queues in front of the render).
	let rescaleTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const k = wantedScale;
		// Also not while a render at this very scale is on its way.
		if (!image || k === shownScale || k === requestedScale) return;
		clearTimeout(rescaleTimer);
		rescaleTimer = setTimeout(() => {
			if (running) scheduleRefresh();
			else
				renderPreview().catch((e) => {
					project.status = `Error: ${(e as Error).message}`;
				});
		}, 250);
	});

	function setPreviewQuality(q: PreviewQuality) {
		previewQuality = q;
		savePref(qualityKey, { quality: q });
	}

	// What the stage shows while a layer is dragged (see Stage's drag preview).
	const dragKey = "yoshida.dragPreview";
	let dragPreview = $state<DragPreview>(
		loadPref(dragKey, { mode: "live" as string }).mode === "fast"
			? "fast"
			: "live",
	);

	function setDragPreview(m: DragPreview) {
		dragPreview = m;
		savePref(dragKey, { mode: m });
	}

	const panels = new DesignPanels();
	/** The problems panel has a height for each of the two views. */
	const bottomPanel = $derived(mode === "build" ? panels.bottom : panels.codeBottom);
	let appEl: HTMLDivElement | undefined = $state();
	/** Current size of a grid area, for a splitter that starts dragging. */
	const fileList = $derived(
		[...project.files.keys()].filter((p) => !isKeep(p)).sort(),
	);
	const imageFiles = $derived(fileList.filter(isImage));
	const fontFiles = $derived(
		fileList.filter((f) => /\.(ttf|otf|ttc)$/i.test(f)),
	);
	// CSS font-family of each project font, loaded from its bytes for previews.
	let fontFaces = $state<Record<string, string | null>>({});
	$effect(() => {
		for (const p of fontFiles) {
			const data = project.files.get(p);
			if (!data) continue;
			previewFace(data).then((name) => {
				if (fontFaces[p] !== name) fontFaces = { ...fontFaces, [p]: name };
			});
		}
	});
	// License tag of each project font: "" when no license file is next to it.
	const fontLicenses = $derived(
		Object.fromEntries(
			fontFiles.map((p) => {
				const lp = findLicense(project.files, p);
				const kind = lp ? licenseKind(textOf(project.files.get(lp)!)) : "";
				const tags: Record<string, string> = {
					OFL: "OFL",
					APACHE2: "Apache",
					UFL: "UFL",
					restricted: "limited",
					other: "license",
				};
				return [p, kind ? tags[kind] : ""];
			}),
		),
	);
	const sets = $derived(project.sets);
	const readText: ReadText = (p) => {
		const d = project.files.get(p);
		return d ? textOf(d) : undefined;
	};

	// Components on their own: the set "component:<path>" shows a component
	// file alone, on an empty card (see editingComponent).
	const componentInfos: ComponentSummary[] = $derived(project.check?.components ?? []);
	/** The project's components, sorted by name, with their users. */
	const componentRows = $derived(
		componentSummaries(fileList, readText, componentInfos),
	);
	/** The component being edited on its own, or null for a design. */
	const editingComponent = $derived(
		project.setName.startsWith("component:") ? project.setName.slice("component:".length) : null,
	);
	// Preview size and values of each component, per project, in this browser.
	const previewKey = "yoshida.componentPreview";
	let previewPrefs = $state<Record<string, ComponentPreview>>(
		loadPref(previewKey, {} as Record<string, ComponentPreview>),
	);
	const previewSlot = (path: string) => `${project.id ?? project.name}|${path}`;
	/** The canvas of the first design that includes the component, else 750 × 1050. */
	function hostCanvas(path: string): { width: number; height: number } {
		for (const s of sets) {
			const t = readText(s.design);
			if (!t) continue;
			try {
				const d = JSON.parse(t);
				if (!isObj(d) || !includedPaths(d, readText).includes(path)) continue;
				const w = literalNumber(getPath(d, ["canvas", "width"]));
				const h = literalNumber(getPath(d, ["canvas", "height"]));
				if (w && h) return { width: w, height: h };
			} catch {
				// A broken design is skipped.
			}
		}
		return { width: 750, height: 1050 };
	}
	function previewOf(path: string): ComponentPreview {
		const p = previewPrefs[previewSlot(path)];
		return p ? $state.snapshot(p) : { ...hostCanvas(path), values: {} };
	}
	function setPreview(path: string, next: ComponentPreview) {
		previewPrefs = { ...previewPrefs, [previewSlot(path)]: next };
		savePref(previewKey, previewPrefs);
		renderPreview();
	}
	/** The request field that shows the component being edited (nothing for a design). */
	const previewArgs = (): { component_preview?: ComponentPreview } =>
		editingComponent ? { component_preview: previewOf(editingComponent) } : {};
	const componentSets: SetInfo[] = $derived(
		componentInfos.map(
			(c): SetInfo => ({
				name: componentSetName(c.path),
				design: c.path,
				design_name: c.name,
				group: "Components",
				cards_file: null,
				ok: c.ok,
				params: c.params,
				cards: [
					{
						id: "preview",
						values:
							previewPrefs[previewSlot(c.path)]?.values ?? {},
					},
				],
			}),
		),
	);
	const currentSet = $derived(project.currentSet);
	const currentCard = $derived(project.currentCard);

	// A component inside a design that includes it (its host): the host's
	// card is drawn, the component's layers are the ones that can be picked
	// and the rest of the card is dimmed. Edits go to the component file.
	/** Sets whose design includes the component being edited, one per design. */
	const componentHosts: SetInfo[] = $derived(
		editingComponent ? hostSetsOf(editingComponent) : [],
	);
	/** Sets whose design includes `path`, one per design (the shown host's set for its design). */
	function hostSetsOf(path: string): SetInfo[] {
		const out: SetInfo[] = [];
		const seen = new Map<string, boolean>();
		for (const s of sets) {
			let hit = seen.get(s.design);
			if (hit === undefined) {
				hit = false;
				try {
					const d = JSON.parse(readText(s.design) ?? "");
					hit = isObj(d) && includedPaths(d, readText).includes(path);
				} catch {
					// A broken design is no host.
				}
				seen.set(s.design, hit);
				if (hit) out.push(s);
			} else if (hit && s.name === project.host)
				out[out.findIndex((o) => o.design === s.design)] = s;
		}
		return out;
	}
	/** The host design with its components filled in. */
	const hostDoc = $derived.by((): Obj | null => {
		const h = project.hostSet;
		if (!h || !editingComponent) return null;
		try {
			const d = JSON.parse(readText(h.design) ?? "");
			return isObj(d) ? expandIncludes(d, readText) : null;
		} catch {
			return null;
		}
	});
	/** Where the host draws the component, or null: then it is shown on its own. */
	const hostAt = $derived(
		hostDoc && editingComponent ? hostSpot(hostDoc, editingComponent) : null,
	);
	const inHost = $derived(!!hostAt);
	/** The component's info from the check (ok: it can be drawn on its own). */
	const editingInfo = $derived(
		editingComponent ? componentInfos.find((c) => c.path === editingComponent) : undefined,
	);
	/** The names the component takes from its host. */
	const borrowed: Borrowed[] = $derived.by(() => {
		if (!hostDoc || !hostAt || !doc) return [];
		return borrowedNames(doc, hostDoc, loopNames(hostDoc, hostAt.group), usesName);
	});
	/** Names the component on its own reads and nothing gives it (filled in by drawPreview). */
	let missing = $state.raw<Missing[]>([]);
	/** The host's card values, constants and fonts, as one line for the host panel. */
	function borrowedValue(b: Borrowed): string {
		const short = (v: unknown) => {
			const t = typeof v === "string" ? v : JSON.stringify(v);
			return t === undefined ? "" : t.length > 60 ? `${t.slice(0, 59)}…` : t;
		};
		if (b.kind === "param") {
			const v = project.hostCardInfo?.values[b.name];
			if (v !== undefined && v !== null) return short(v);
			const d = isObj(b.decl) ? b.decl.default : undefined;
			return d === undefined ? "(no value)" : `${short(d)} (default)`;
		}
		if (b.kind === "const") return short(isObj(b.decl) ? b.decl.value : b.decl);
		if (b.kind === "font") {
			const f = isObj(hostDoc?.fonts) ? hostDoc.fonts[b.name] : undefined;
			return short(isObj(f) ? (f.file ?? f.google ?? f) : f);
		}
		if (b.kind === "loop") return "per repeat";
		return "";
	}
	/** The set, card and path an expression field of the edited file is evaluated in. */
	function exprTarget(path: string) {
		const h = project.hostSet;
		if (inHost && h && hostAt && path.startsWith("/layers/"))
			return { set: h.name, path: hostAt.pointer + path, card: project.hostCard, preview: undefined };
		return currentSet
			? { set: currentSet.name, path, card: project.cardIndex, preview: previewArgs().component_preview }
			: null;
	}
	/** The set and card the preview draws: the host's when the component is shown in one. */
	function drawTarget(): { set: string; card: number; component_preview?: ComponentPreview } {
		const h = project.hostSet;
		return inHost && h
			? { set: h.name, card: project.hostCard }
			: { set: project.setName, card: project.cardIndex, ...previewArgs() };
	}
	/** A layout from the core as the stage shows it: only the component's layers, in a host. */
	function viewLayout(l: Placed[]): Placed[] {
		const d = doc;
		return hostAt && d ? hostLayout(l, hostAt, (id) => !!findLayer(d, id)) : l;
	}
	/** The box of the component's layers in the host card, for dimming the rest. */
	const hostFocus = $derived(inHost ? focusBox(layout) : null);

	/** The Data stage's view state, kept while other stages are shown. */
	const dataUi = new DataUi();
	/** The Project stage's section, filters, card checks and render times. */
	const projectUi = new ProjectStageUi({ project, engine });
	/** The search window's query and choices (Ctrl+Shift+F). */
	const searchUi = new SearchUi();
	/** The Translate stage's texts, filters and fit checks. */
	const translateUi = new TranslateUi({ engine, project });
	// In every stage: an example gets its id a moment after its first draft.
	$effect(() => translateUi.drafts.sync());
	/** Backups, and the snapshots kept before bulk changes. */
	const backups = new Backups({
		project,
		write: async (changes) => {
			history.recordMany(changes.map((c) => snap(c.path)));
			await writeFiles(changes);
		},
		blocked: () => folderBlocked(),
		listChanged: () => autosave.list(),
		openSaved: (id) => openSaved(id),
		linked: () => sync.link?.name ?? null,
	});
	const review = new Review({
		project,
		write: (next) => writeQaDoc(next),
		approved: (a) => reviewUi.keep(a),
	});
	/** The Review stage's filters, thumbnails and the pictures kept at approval. */
	const reviewUi = new ReviewStageUi({
		project,
		engine,
		review,
		shown: () => project.stage === "review" && !loading,
		idle: () =>
			drawing === 0 &&
			writing === 0 &&
			!running &&
			timer === undefined &&
			gestureBase === null &&
			!liveRunning &&
			!busy &&
			!switching,
		checked: () => checkedKeys,
		diagnosticKey: (d) => diagnosticKey(d),
	});

	// Keys of each list param (for `list.Key` suggestions): the current card's
	// first, then the other cards', then the default's.
	const listKeys = $derived.by(() => {
		const out: Record<string, string[]> = {};
		for (const p of currentSet?.params ?? []) {
			if (p.type !== "list") continue;
			const values = [
				currentCard?.values[p.name],
				...(currentSet?.cards ?? []).map((c) => c.values[p.name]),
				p.default,
			];
			out[p.name] = listKeysOf(p.item, values);
		}
		return out;
	});
	/** Same identity as the Problems list uses to show a problem once. */
	const diagnosticKey = (d: Diagnostic) =>
		[d.severity, d.code, d.file, d.path, d.line, d.col, d.message].join("\u0000");
	// The project check covers every file; the preview render adds what the
	// current card reports on top of it.
	// Error codes that showed up, counted once per session and code (advanced telemetry).
	$effect(() => {
		for (const d of project.check?.diagnostics ?? [])
			if (d.severity === "error")
				trackOnce("error", String(d.code).padStart(4, "0"));
	});

	const diagnostics: Diagnostic[] = $derived.by(() => {
		const seen = new Set<string>();
		const out: Diagnostic[] = [];
		for (const d of [
			...(project.check?.diagnostics ?? []),
			...(lastRender?.diagnostics ?? []),
		]) {
			const key = diagnosticKey(d);
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(d);
		}
		return out;
	});
	// The watch strip under the canvas (lib/state/watch): small renders of
	// telling cards of the set, made only while the editor is idle.
	/** Keys of the project check's problems: a thumbnail counts only its card's own. */
	const checkedKeys = $derived(new Set((project.check?.diagnostics ?? []).map(diagnosticKey)));
	/** The enum and number params the design uses for more than words (a colour, `visible`, a position). */
	const lookParams = $derived.by(() => {
		const s = inHost ? project.hostSet : currentSet;
		const kinds = new Set(["enum", "number", "integer"]);
		const names = (s?.params ?? []).filter((p) => kinds.has(p.type)).map((p) => p.name);
		if (!names.length) return new Set<string>();
		// With the layers of included components, which can use the params too.
		const d = inHost ? hostDoc : doc && isObj(doc) ? expandIncludes(doc, readText) : null;
		return paramsThatChangeLook(d, names);
	});
	/** The id on the Card tab beside the inspector. */
	const rightCardId = $derived(
		inHost ? (project.hostCardInfo?.id ?? "") : editingComponent ? "" : (currentCard?.id ?? ""),
	);
	// A jump to an inspector field shows the inspector.
	$effect(() => {
		if (inspectorFocus) untrack(() => (rightTab = "inspect"));
	});
	/** The canvas of the watched set's cards (the set's override, else the design's), for the thumbnail scale. */
	const watchCanvas = $derived.by(() => {
		const s = inHost ? project.hostSet : currentSet;
		if (!s) return { w: 0, h: 0 };
		let m: unknown = null;
		try {
			m = JSON.parse(manifestText() ?? "");
		} catch {
			// No overrides.
		}
		const c = setCanvas(m, inHost ? hostDoc : doc, s.name);
		if (c.w && c.h) return c;
		// An expression: the size the preview drew, unless that card has its own.
		const card = inHost ? project.hostCardInfo : currentCard;
		const seen = card && !card.canvas ? imageSize : null;
		return { w: c.w || seen?.w || 0, h: c.h || seen?.h || 0 };
	});
	const watch = new Watch({
		project,
		engine,
		target: () => {
			const h = project.hostSet;
			if (inHost && h)
				return {
					set: h,
					current: project.hostCard,
					pick: (i) => {
						project.hostCard = i;
						renderPreview();
					},
				};
			if (editingComponent || !currentSet) return null;
			return {
				set: currentSet,
				current: project.cardIndex,
				pick: (i) => goToCard(project.setName, i),
			};
		},
		canvas: () => watchCanvas,
		shown: () => project.stage === "design" && mode === "build" && !loading,
		idle: () =>
			drawing === 0 &&
			writing === 0 &&
			!running &&
			timer === undefined &&
			gestureBase === null &&
			!liveRunning &&
			!busy &&
			!switching,
		looks: () => lookParams,
		checked: () => checkedKeys,
		diagnosticKey,
	});
	// Also while closed, so pins follow a project that gets its id meanwhile.
	const watchTarget = $derived(inHost && project.hostSet ? project.hostSet : editingComponent ? undefined : currentSet);
	$effect(() => watch.syncPins(watchTarget));
	// Out-of-date thumbnails, or the preview just finished: render later, when idle.
	$effect(() => {
		if (watch.wanted.length && watch.live && drawing === 0) untrack(() => watch.poke());
	});
	$effect(() => {
		if (!watch.open) return;
		void watch.picks;
		untrack(() => watch.prune());
	});
	/** Problems of the watched cards, for the strip's toggle. */
	const watchProblems = $derived.by(() => {
		let errors = 0;
		let warnings = 0;
		if (!watch.open) return { errors, warnings };
		for (const p of watch.picks) {
			const t = watch.thumbs.get(p.id);
			if (!t) continue;
			if (t.errors || t.failed) errors++;
			else if (t.warnings) warnings++;
		}
		return { errors, warnings };
	});
	const watchNote = $derived.by(() => {
		if (editingComponent && !inHost)
			return "A component on its own has no cards to watch. Pick a design that includes it to watch its cards.";
		const s = inHost ? project.hostSet : currentSet;
		if (!s) return "No set to watch.";
		if (!s.cards.length) return "This set has no cards.";
		if (!s.ok) return "Fix the errors to see the watched cards.";
		return "";
	});
	/** A card's name for a thumbnail's title: its id and first text value. */
	function watchLabel(i: number) {
		const s = inHost ? project.hostSet : currentSet;
		const c = s?.cards[i];
		if (!c) return "";
		const t = s?.params.find((p) => p.type === "text" && typeof c.values[p.name] === "string");
		return t ? `${c.id} ${c.values[t.name]}` : c.id;
	}

	/** Errors and warnings per file, for the Files tab. Hints do not count. */
	const fileProblems = $derived.by(() => {
		const m = new Map<string, { errors: number; warnings: number }>();
		for (const d of diagnostics) {
			if (!d.file || d.severity === "hint") continue;
			const c = m.get(d.file) ?? { errors: 0, warnings: 0 };
			if (d.severity === "error") c.errors++;
			else c.warnings++;
			m.set(d.file, c);
		}
		return m;
	});
	const fileDiagnostics = $derived(
		diagnostics.filter((d) => d.file === selected),
	);
	const selectedText = $derived(
		selected && isText(selected)
			? textOf(project.files.get(selected) ?? new Uint8Array())
			: "",
	);
	const imageUrl = $derived.by(() => {
		if (!selected || !isPicture(selected)) return "";
		const data = project.files.get(selected);
		return data ? pictureUrl(selected, data) : "";
	});
	$effect(() => {
		const u = imageUrl;
		return () => u && URL.revokeObjectURL(u);
	});

	// The design the builder edits: the current set's, else the first one.
	const designPath = $derived(
		currentSet?.design ??
			fileList.find((p) => p.endsWith(".design.json")) ??
			null,
	);
	const designText = $derived(
		designPath && project.files.has(designPath)
			? textOf(project.files.get(designPath)!)
			: "",
	);
	const rawParsed = $derived.by((): { doc: Obj | null; error: string } => {
		if (!designPath) return { doc: null, error: "" };
		try {
			const d = JSON.parse(designText);
			return isObj(d)
				? { doc: d, error: "" }
				: { doc: null, error: "the design file is not a JSON object" };
		} catch (e) {
			return { doc: null, error: (e as Error).message };
		}
	});
	// The component files the design includes, as one string: the design is
	// only filled in again when one of them changes, not on every file edit.
	const includeTexts = $derived.by(() => {
		const d = rawParsed.doc;
		const out: Record<string, string> = {};
		if (d)
			for (const p of includedPaths(d, readText)) {
				const t = readText(p);
				if (t !== undefined) out[p] = t;
			}
		return JSON.stringify(out);
	});
	// The builder works on the design with its components filled in: a group
	// with "include" also has the component's layers (see lib/components.ts).
	const parsed = $derived.by((): { doc: Obj | null; error: string } => {
		const d = rawParsed.doc;
		if (!d) return rawParsed;
		const texts = JSON.parse(includeTexts) as Record<string, string>;
		return { doc: expandIncludes(d, (p) => texts[p]), error: "" };
	});
	const doc = $derived(parsed.doc);
	/** The layer a problem belongs to: one of the design, or one inside an included component. */
	function diagnosticLayer(d: Diagnostic): string | null {
		if (!doc || !d.file) return null;
		if (d.file === designPath) return layerAtPointer(doc, d.path);
		const g = layersOf(doc).find(
			(l) => includeOf(l) === d.file && Array.isArray(l.layers),
		);
		return g ? (layerAtPointer(g, d.path) ?? String(g.id)) : null;
	}
	const canvasSize = $derived.by(() => {
		if (image && imageSize) return imageSize;
		if (editingComponent && !inHost) {
			const p = previewOf(editingComponent);
			return { w: p.width, h: p.height };
		}
		const cd = inHost ? hostDoc : doc;
		const w =
			literalNumber(getPath(cd ?? undefined, ["canvas", "width"])) ??
			1000;
		const h =
			literalNumber(getPath(cd ?? undefined, ["canvas", "height"])) ??
			1400;
		return { w, h };
	});
	const layerProblems = $derived.by(() => {
		const m = new Map<string, "error" | "warning">();
		if (!doc || !Array.isArray(doc.layers)) return m;
		for (const d of diagnostics) {
			if (d.severity === "hint") continue;
			const id = diagnosticLayer(d);
			if (!id) continue;
			// A group shows the worst problem of the layers inside it.
			for (const x of [id, ...ancestorsOf(doc, id)])
				if (m.get(x) !== "error") m.set(x, d.severity);
		}
		return m;
	});

	$effect(() => {
		if (!doc || !project.selectedLayers.length) return;
		const keep = project.selectedLayers.filter((id) => findLayer(doc, id));
		if (keep.length !== project.selectedLayers.length) project.selectedLayers = keep;
	});

	$effect(() => loadPart(project.stage));
	$effect(() => {
		if (searchUi.open) loadPart("search");
		if (translateUi.listOpen) loadPart("langcheck");
	});
	onMount(async () => {
		try {
			await engine.init();
		} catch (e) {
			fatal = `Could not load yoshida.wasm: ${(e as Error).message}`;
			return;
		}
		// The other stages in the background, while the first project loads,
		// so a stage switch right after the start does not wait for them.
		setTimeout(() => Object.keys(lazyParts).forEach(loadPart), 0);
		channel = engine.channel;
		examples = await listExamples();
		try {
			const res = await fetch("api/capabilities");
			if (
				res.ok &&
				(res.headers.get("content-type") ?? "").includes("json")
			)
				server = await res.json();
			// The app starts its own renderer: always use it (it is the fast one).
			if (server?.render && isDesktop()) useServer = true;
			// WebKit tells 8 cores at most; the renderer knows how many there are.
			if (isDesktop() && server?.threads)
				computer.cores = Math.max(computer.cores, server.threads);
		} catch {
			server = null;
		}
		// A server that raised its limits (YOSHIDA_MAX_LAYERS and the others):
		// the editor's own engine follows, so both accept the same designs.
		if (server?.limits && typeof server.limits === "object") {
			try {
				// A plain copy: the state proxy cannot be posted to the worker.
				const allowed = $state.snapshot(server.limits) as CoreLimits;
				setMaxSide((await engine.setLimits(allowed)).canvas);
			} catch {
				// An engine without the request keeps its defaults.
			}
		}
		// Without a yoshida server there is nothing to send to: no notice, no requests.
		initTelemetry(server?.telemetry);
		await autosave.list();
		const last = lastProject();
		if (last && (await openSaved(last))) return;
		// Closed before the project just opened was saved: the one changed last.
		const newest = last ? (await listProjects())[0]?.id : null;
		if (newest && newest !== last && (await openSaved(newest))) return;
		const first = examples.find((e) => e.name === "poker") ?? examples[0];
		if (first) await openExample(first.name);
		else project.status = "Open a project folder to start.";
	});

	/**
	 * Shows a project. `id`: where it is saved in this browser; a new id saves
	 * it right away, null (an example) saves it on the first change.
	 */
	async function openProject(
		name: string,
		f: Files,
		link: FolderLink | null = null,
		id: string | null = null,
		saved = false,
		sigs: Sigs = new Map(),
	) {
		await leaveProject();
		// Nothing goes to the address bar until the project shows its place.
		address.opening();
		loading = { name, step: 0, label: loadSteps[0] };
		switchProject(name, f, id, saved, link, sigs);
		// The first project opened goes to the place in the address bar; a
		// name it does not have falls back to its first design (see refresh).
		arriving = address.takeStart();
		if (arriving?.set) project.setName = arriving.set;
		if (arriving?.host) project.host = arriving.host;
		if (arriving?.lang) project.lang = arriving.lang;
		if (id) setLastProject(id);
		try {
			await engine.setFiles(f);
		} catch (e) {
			loading = null;
			throw e;
		}
		selected =
			fileList.find((p) => p.endsWith(".design.json")) ??
			fileList[0] ??
			null;
		if (link && id) sync.persist();
		const gen = projectGen;
		await refresh();
		// Another project opened meanwhile shows its own place.
		if (gen === projectGen) address.ready = true;
	}

	async function openExample(name: string) {
		const ex = examples.find((e) => e.name === name);
		if (!ex) return;
		track("feature", "example.open");
		project.status = `Loading ${ex.title}…`;
		await openProject(ex.name, await loadExample(ex));
	}

	async function openSaved(id: string): Promise<boolean> {
		try {
			const p = await loadProject(id);
			if (!p) return false;
			await openProject(p.meta.name, p.files, null, id, true);
			await sync.reopen(id);
			return true;
		} catch (e) {
			project.status = `Could not open the saved project: ${(e as Error).message}`;
			return false;
		}
	}

	/** Lets the user pick files; resolves to [] when cancelled. */
	function pickFiles(
		accept: string,
		opts: { multiple?: boolean; directory?: boolean } = {},
	): Promise<File[]> {
		return new Promise((resolve) => {
			const input = document.createElement("input");
			input.type = "file";
			input.accept = accept;
			input.multiple = !!opts.multiple;
			if (opts.directory) input.webkitdirectory = true;
			input.onchange = () => resolve(Array.from(input.files ?? []));
			input.oncancel = () => resolve([]);
			input.click();
		});
	}

	async function openFolder() {
		const backend = activeBackend();
		if (backend) {
			try {
				const link = await backend.pick();
				const { files: f, sigs } = await link.read();
				await openProject(link.name, f, link, newProjectId(), false, sigs);
			} catch (e) {
				if ((e as Error).name !== "AbortError")
					project.status = `Could not open the folder: ${(e as Error).message}`;
			}
			return;
		}
		await openFolderCopy();
	}

	/**
	 * Copies a folder into the project in this browser (the browser's upload
	 * dialog): the folder on disk is not linked and never written to.
	 */
	async function openFolderCopy() {
		const list = await pickFiles("", { directory: true });
		if (!list.length) return;
		const { name, files: f } = await filesFromInput(list);
		await openProject(name, f, null, newProjectId());
	}

	/** Opens a .yoshida project file; plain .zip projects from older exports still work. */
	async function openProjectFile() {
		const [file] = await pickFiles(
			`${PROJECT_EXT},.zip,${PROJECT_MIME},application/zip`,
		);
		if (file) await openProjectFileFrom(file);
	}

	async function openProjectFileFrom(file: File) {
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			// A backup of every project (Project › Backup): each comes back as a new project.
			if (await backups.restoreMany(bytes)) return;
			const { name, files: f, editor } = filesFromZip(bytes);
			if (!f.size) throw new Error("the project file is empty");
			const id = newProjectId();
			// A backup's pictures of approved cards and pins, before the project shows.
			const extra = readBrowserData(editor);
			if (extra) await restoreBrowserData(id, extra);
			await openProject(
				name ?? file.name.replace(projectFileRe, ""),
				f,
				null,
				id,
			);
		} catch (e) {
			project.status = `Could not open ${file.name}: ${(e as Error).message}`;
		}
	}

	/** The whole project, images and fonts included, as one .yoshida file. */
	async function exportProject() {
		track("feature", "project.export");
		const fileName = `${slug(project.name)}${PROJECT_EXT}`;
		const dest = await saver.open(fileName, "file");
		if (!dest) return;
		try {
			const where = await dest.save(fileName, projectZip(project.name, project.files), PROJECT_MIME);
			project.status = `Exported ${project.files.size} file(s). ${where}.`;
		} catch (e) {
			project.status = `Could not export the project: ${(e as Error).message ?? e}`;
		} finally {
			await dest.close();
		}
	}

	// ---------------------------------------------------------------- saving in the browser

	const autosave = new Autosave(project);

	function onHide() {
		if (document.visibilityState === "hidden" && autosave.state === "unsaved")
			autosave.save();
		if (document.visibilityState === "visible") sync.check();
	}

	async function renameProject() {
		const name = (
			await askText({
				title: "Rename project",
				value: project.name,
				confirm: "Rename",
				validate: needName,
			})
		)?.trim();
		if (!name || name === project.name) return;
		project.name = name;
		autosave.forget();
		project.id ??= newProjectId();
		await autosave.save();
	}

	async function forgetProject(meta: ProjectMeta) {
		// A linked project: the folder on disk is not touched, only the copy in
		// this browser and the link to the folder go.
		let linked: string | null = null;
		if (meta.id === project.id && sync.link) linked = sync.link.name;
		else {
			const rec = await loadFolder(meta.id).catch(() => null);
			if (rec) {
				try {
					linked = backendById(rec.backend)?.open(rec.ref).name ?? "a folder";
				} catch {
					linked = "a folder";
				}
			}
		}
		const ok = await confirmAction({
			title: `Delete '${meta.name}' from ${hostWord()}?`,
			message: linked
				? `Its copy (images included) and the link to the folder '${linked}' are removed from ${hostWord()}. The files in that folder stay exactly as they are: nothing on disk is deleted, and you can open the folder again later with Open folder…`
				: `Its files (images included) are removed from ${hostWord()}. Export it as a .yoshida file first if you want to keep it.`,
			confirm: "Delete",
			danger: true,
		});
		if (!ok) return;
		if (meta.id === project.id) {
			// A save still waiting would bring the deleted copy back.
			await sync.flush();
			autosave.stop();
			sync.reset();
		}
		await deleteProject(meta.id);
		Watch.forget(meta.id);
		void forgetPictures(meta.id);
		Backups.forget(meta.id);
		saver.forget(meta.id);
		await autosave.list();
		if (meta.id === project.id) {
			await closeProject();
			project.status = `Deleted '${meta.name}' from ${hostWord()}. Open a project to continue.`;
		}
	}

	/**
	 * Puts every state module back for another project (or none), in one
	 * place. `files`: only the files were replaced (the linked folder was
	 * reloaded), so the place in the project stays.
	 */
	function resetState(scope: "project" | "files") {
		history.reset();
		backups.reset();
		if (scope === "files") {
			if (filesSelected && !project.files.has(filesSelected))
				filesSelected = null;
			return;
		}
		exporter.reset();
		searchUi.reset();
		translateUi.reset();
		review.reset();
		review.overviewOpen = false;
		review.keysOpen = false;
		lastCard.clear();
		missing = [];
		cardIdError = "";
		problemFocus = null;
		lastRender = null;
		watch.reset();
		locked = new Set();
		image = null;
		layout = [];
		uploadFolder = "";
		filesSelected = null;
		filesHighlight = null;
		browsing = false;
	}

	/** Shows another project's files (or none) and starts it with a clean state. */
	function switchProject(
		name: string,
		f: Files,
		id: string | null,
		saved: boolean,
		link: FolderLink | null,
		sigs: Sigs = new Map(),
	) {
		projectGen++;
		editorSession++;
		project.reset(name, f, id);
		autosave.reset(saved);
		sync.reset(link, sigs);
		resetState("project");
	}

	/** Writes what is still waiting, before another project takes its place. */
	async function leaveProject() {
		await autosave.flush();
		await sync.flush();
	}

	/** Leaves the open project: the editor goes back to "No project". */
	async function closeProject() {
		await leaveProject();
		switchProject("", new Map(), null, false, null);
		selected = null;
		await engine.setFiles(project.files);
		await refresh();
	}

	function projectMenu(e: MouseEvent | HTMLElement) {
		const r = (
			e instanceof HTMLElement ? e : (e.currentTarget as HTMLElement)
		).getBoundingClientRect();
		const current = autosave.projects.find((p) => p.id === project.id);
		const open = !!project.files.size;
		const items: MenuItem[] = [
			{ heading: "Start" },
			{ label: "New project…", icon: "plus", action: newProject },
			{
				label: "Open folder…",
				icon: "folder",
				detail: activeBackend()
					? "edit the files on disk in place"
					: `copies it into ${hostWord()}`,
				action: openFolder,
			},
			...(activeBackend()
				? [
						{
							label: "Open folder as a copy…",
							icon: "upload",
							detail: "upload it, the folder is left alone",
							action: openFolderCopy,
						} satisfies MenuItem,
					]
				: []),
			{
				label: "Open project file…",
				icon: "file",
				detail: ".yoshida",
				action: openProjectFile,
			},
			{ separator: true },
			{ heading: "This project" },
			{
				label: "New design…",
				icon: "design",
				detail: "with its own card file",
				disabled: !project.name,
				action: newDesign,
			},
			{
				label: "Add set…",
				icon: "table",
				detail: "a card file for a design, in the manifest",
				disabled: !project.name,
				action: () => addSet(),
			},
			{
				label: "Fonts…",
				icon: "text",
				detail: "preview, upload, Google Fonts",
				disabled: !project.name || !doc,
				action: () => openFonts(),
			},
			{
				label: "Add files…",
				icon: "files",
				detail: uploadFolder
					? `to ${uploadFolder}/`
					: "images, fonts, data",
				disabled: !project.name,
				action: addFiles,
			},
			sync.link
				? {
						label: `Unlink from ${sync.link.name}`,
						icon: "folder",
						detail: "keeps the files, stops writing to them",
						action: sync.unlink,
					}
				: {
						label: "Link to folder…",
						icon: "folder",
						detail: activeBackend()
							? "edit the files on disk, saved as you work"
							: `not available in ${hostWord()}, click to see why`,
						disabled: !open,
						action: sync.linkTo,
					},
			...(sync.link
				? [
						{
							label: "Reload from folder",
							icon: "folder",
							detail: "after changes outside the editor",
							action: sync.reload,
						} satisfies MenuItem,
					]
				: []),
			{
				label: "Export project file",
				icon: "download",
				detail: ".yoshida, with images and fonts",
				disabled: !open,
				action: exportProject,
			},
			{
				label: "Backup and snapshots…",
				icon: "download",
				detail: "with reviews; restore an earlier state",
				disabled: !open,
				action: () => runCommand("snapshots"),
			},
			{
				label: "Export cards…",
				icon: "download",
				disabled: !!busy || !sets.length || !!editingComponent,
				action: exporter.openExport,
			},
			{
				label: "Project settings…",
				icon: "settings",
				detail: "name, sets, sheets, UTC offset",
				disabled: !open,
				action: () => openSettings("project"),
			},
			{
				label: "Rename…",
				icon: "pencil",
				disabled: !open,
				action: renameProject,
			},
		];
		if (current)
			items.push({
				label: `Delete from ${hostWord()}…`,
				icon: "trash",
				danger: true,
				action: () => forgetProject(current),
			});
		items.push({ separator: true }, { heading: `Saved ${keptWhere()}` });
		if (!autosave.projects.length)
			items.push({
				label: "Nothing yet: changes are saved here automatically",
				disabled: true,
				action: () => {},
			});
		for (const p of autosave.projects)
			items.push({
				label: p.name,
				icon: p.id === project.id ? "check" : undefined,
				detail: `${formatAge(p.updated)} · ${formatSize(p.size)}`,
				action: () =>
					p.id === project.id ? undefined : openSaved(p.id),
			});
		items.push({ separator: true }, { heading: "Examples" });
		for (const ex of examples)
			items.push({
				label: ex.title,
				icon: !project.id && ex.name === project.name ? "check" : undefined,
				detail: "opens a fresh copy",
				action: () => openExample(ex.name),
			});
		openMenu(r.left, r.bottom + 4, items);
	}

	/**
	 * Adds an image from the user's computer: to the folder chosen in the
	 * Files tab, else to assets/images/.
	 */
	async function uploadImage(): Promise<string | null> {
		const [file] = await pickFiles(
			"image/png,image/jpeg,image/webp,image/gif,image/bmp,.png,.jpg,.jpeg,.webp,.gif,.bmp",
		);
		if (!file) return null;
		const added = await importFiles([file], uploadFolder || null);
		return added[0] ?? null;
	}

	const needName = (v: string) =>
		v.trim() && slug(v.trim())
			? ""
			: "Enter a name with at least one letter or digit.";

	async function newProject() {
		const name = (
			await askText({
				title: "New project",
				message:
					"Starts an empty project with a manifest, one design and one card file.",
				value: "My cards",
				confirm: "Create",
				validate: needName,
			})
		)?.trim();
		if (!name) return;
		const stem = slug(name);
		const f: Files = newProjectFiles(name, stem);
		openProject(stem, f, null, newProjectId()).then(() => {
			sync.dirty = new Set(f.keys());
			mode = "build";
		});
	}

	/** Adds a blank design with its own card file to the open project. */
	async function newDesign() {
		track("feature", "design.new");
		const name = (
			await askText({
				title: "New design",
				message:
					"Adds a blank design and its own card file to this project.",
				value: "New design",
				confirm: "Add design",
				validate: needName,
			})
		)?.trim();
		if (!name) return;
		let stem = slug(name);
		for (let n = 2; project.files.has(`designs/${stem}.design.json`); n++)
			stem = `${slug(name)}-${n}`;
		const design = `designs/${stem}.design.json`;
		await updateFile(design, blankDesign(name));
		await updateFile(`cards/${stem}.cards.json`, blankCards(design, name));
		await refresh();
		const s = sets.find((x) => x.design === design);
		if (s) {
			project.setName = s.name;
			project.cardIndex = 0;
			await renderPreview();
		}
		mode = "build";
		leftTab = "layers";
	}

	/** The design's own defaults, keyed by param name (params without one are left out). */
	function sampleCard(params: Param[]): Record<string, unknown> {
		const card: Record<string, unknown> = {};
		for (const p of params)
			if (p.default !== undefined) card[p.name] = p.default;
		return card;
	}

	/**
	 * Adds a card file for a design to the open project and switches to it.
	 * Without a design, a menu asks which design it is for.
	 */
	async function newCardFile(
		design?: string,
		at?: { x: number; y: number },
		asSet = false,
	) {
		const named = new Map<string, string>();
		for (const s of sets)
			if (!named.has(s.design))
				named.set(s.design, s.design_name || baseOf(s.design));
		if (!named.size) return;
		if (!design) {
			const pos = at ?? {
				x: window.innerWidth / 2,
				y: window.innerHeight / 3,
			};
			const items: MenuItem[] = [{ heading: "Design" }];
			for (const [path, label] of named)
				items.push({
					label,
					icon: "design",
					detail: path,
					action: () => newCardFile(path, undefined, asSet),
				});
			openMenu(pos.x, pos.y, items);
			return;
		}
		if (!project.files.has(design)) return;
		const label = named.get(design) ?? baseOf(design);
		const name = (
			await askText({
				title: asSet ? "Add set" : "New card file",
				message: asSet
					? `Adds a set for ${label}: a card file listed in ${MANIFEST}.`
					: `Adds a card file for ${label}.`,
				value: `${label} cards`,
				confirm: asSet ? "Add set" : "Add card file",
				validate: needName,
			})
		)?.trim();
		if (!name) return;
		let stem = slug(name);
		for (let n = 2; project.files.has(`cards/${stem}.cards.json`); n++)
			stem = `${slug(name)}-${n}`;
		const cards = `cards/${stem}.cards.json`;
		const params = sets.find((x) => x.design === design)?.params ?? [];
		await updateFile(cards, blankCards(design, name, sampleCard(params)));
		if (asSet) {
			track("feature", "set.add");
			try {
				await updateFile(
					MANIFEST,
					withSet(manifestText(), { name: stem, design, cards }),
					true,
				);
			} catch (e) {
				project.status = `Could not update ${MANIFEST}: ${(e as Error).message}`;
			}
		}
		await refresh();
		const s = sets.find((x) => x.cards_file === cards);
		if (s) {
			project.setName = s.name;
			project.cardIndex = 0;
			await renderPreview();
		}
	}

	/** Adds a set (a card file for a design, listed in the manifest). */
	const addSet = (at?: { x: number; y: number }) =>
		newCardFile(undefined, at, true);

	/**
	 * Stem for a new card file of a design: the design's file name without
	 * ".design.json", kept as is when it is plain, else slugged; a number is
	 * added when the name is taken.
	 */
	function sampleStem(design: string): string {
		const base = baseOf(design).replace(/\.design\.json$/i, "");
		const first = /^[a-z0-9_-]+$/i.test(base) ? base : slug(base);
		let stem = first;
		for (let n = 2; project.files.has(`cards/${stem}.cards.json`); n++)
			stem = `${first}-${n}`;
		return stem;
	}

	/** Where "Create card file" writes for the open design, when it has no card file. */
	const sampleCardsPath = $derived(
		currentSet && !currentSet.cards_file
			? `cards/${sampleStem(currentSet.design)}.cards.json`
			: undefined,
	);

	/** Writes one sample card (the design's defaults) for the open design, without a dialog. */
	async function createSampleCards() {
		const set = currentSet;
		if (!set || set.cards_file) return;
		const stem = sampleStem(set.design);
		const cards = `cards/${stem}.cards.json`;
		await updateFile(
			cards,
			blankCards(set.design, set.design_name || stem, sampleCard(set.params)),
		);
		await refresh();
		const s = sets.find((x) => x.cards_file === cards);
		if (s) {
			project.setName = s.name;
			project.cardIndex = 0;
			await renderPreview();
		}
		project.status = `Created ${cards} with one sample card.`;
	}

	/**
	 * Copies dropped or picked files into the project: into `folder` when
	 * given, else by kind (images to assets/images, fonts to assets/fonts...).
	 * A name that is taken gets a number instead of replacing the file.
	 */
	async function importFiles(
		list: FileList | File[],
		folder: string | null = null,
	): Promise<string[]> {
		const changes: Snapshot = [];
		const taken = new Map(project.files);
		for (const f of Array.from(list)) {
			const data = new Uint8Array(await f.arrayBuffer());
			const want =
				folder !== null
					? join(folder, baseOf(f.name))
					: importPath(f.name);
			const same = taken.get(want);
			if (
				same &&
				same.length === data.length &&
				same.every((b, i) => b === data[i])
			)
				continue;
			const path = freePath(taken, want);
			taken.set(path, data);
			changes.push({ path, data });
		}
		if (!changes.length) {
			project.status = "Already in the project.";
			return [];
		}
		history.recordMany(changes.map((c) => snap(c.path)));
		await writeFiles(changes);
		const added = changes.map((c) => c.path);
		filesHighlight = added[0];
		project.status = `Added ${added.join(", ")}${leftTab !== "files" && mode === "build" ? " (see the Files tab)" : ""}`;
		return added;
	}

	// ---------------------------------------------------------------- file browser

	/** Folder chosen in the Files tab; uploads go there ('' = by kind). */
	let uploadFolder = $state("");
	let filesSelected: string | null = $state(null);
	let filesHighlight: string | null = $state(null);
	const fileUsedBy = $derived(usedBy(project.files));
	const fileUses = $derived(
		new Map([...fileUsedBy].map(([p, by]) => [p, by.length])),
	);

	async function uploadTo(folder: string) {
		const list = await pickFiles("", { multiple: true });
		if (list.length) await importFiles(list, folder);
	}

	/**
	 * Renames or moves files and folders and rewrites every reference to
	 * them in designs and card data, as one undo step. Path templates that
	 * may point at a moved file are listed first. `edit` can change a moved
	 * file's content in the same step. False when nothing was moved.
	 */
	async function movePaths(
		moves: [string, string][],
		edit?: (to: string, data: Uint8Array) => Uint8Array,
	): Promise<boolean> {
		const renames = new Map<string, string>();
		for (const [from, to] of moves) {
			for (const p of pathsUnder(project.files, from))
				renames.set(p, to + p.slice(from.length));
		}
		if (!renames.size) return false;
		for (const [from, to] of renames)
			if (project.files.has(to) && !renames.has(to)) {
				project.status = `Not moved: '${to}' already exists.`;
				return false;
			}
		const refs = findRefs(project.files, [...renames.keys()]);
		const templates = [
			...new Set(
				[...refs.values()].flatMap((r) =>
					r.templates.map((t) => `"${t.template}" in ${t.file}`),
				),
			),
		];
		if (templates.length) {
			const ok = await confirmAction({
				title:
					renames.size === 1
						? `Move '${[...renames.keys()][0]}'?`
						: `Move ${renames.size} files?`,
				message: `These path templates may use ${renames.size === 1 ? "this file" : "these files"} and cannot be updated automatically:\n${templates.slice(0, 6).join("\n")}${templates.length > 6 ? `\n… and ${templates.length - 6} more` : ""}\nCards that build this path will show a missing file until you fix the template or the name.`,
				confirm: "Move anyway",
			});
			if (!ok) return false;
		}
		const rewritten = rewriteRefs(project.files, renames);
		const changes: Snapshot = [];
		for (const [path, data] of rewritten)
			if (!renames.has(path)) changes.push({ path, data });
		for (const [from, to] of renames) {
			changes.push({ path: from, data: null });
			const data = rewritten.get(from) ?? project.files.get(from)!;
			changes.push({ path: to, data: edit ? edit(to, data) : data });
		}
		history.recordMany(changes.map((c) => snap(c.path)));
		await writeFiles(changes);
		const n = [...refs.values()].reduce((a, r) => a + r.files.size, 0);
		if (selected && renames.has(selected))
			selected = renames.get(selected)!;
		if (filesSelected && renames.has(filesSelected))
			filesSelected = renames.get(filesSelected)!;
		filesHighlight = [...renames.values()][0];
		project.status = `Moved ${renames.size} file${renames.size === 1 ? "" : "s"}${n ? `; updated references in ${new Set([...refs.values()].flatMap((r) => [...r.files.keys()])).size} file(s)` : ""}.`;
		return true;
	}

	async function deletePath(path: string) {
		const gone = pathsUnder(project.files, path);
		if (!gone.length) return;
		const refs = findRefs(project.files, gone);
		const users = [
			...new Set([...refs.values()].flatMap((r) => [...r.files.keys()])),
		].filter((f) => !gone.includes(f));
		const ok = await confirmAction({
			title:
				gone.length === 1 && project.files.has(path)
					? `Delete '${path}'?`
					: `Delete folder '${path}' (${gone.filter((p) => !isKeep(p)).length} files)?`,
			message: users.length
				? `Used by ${users.join(", ")}. Those will show a missing file. Undo brings it back.`
				: "Undo brings it back.",
			confirm: "Delete",
			danger: true,
		});
		if (!ok) return;
		const changes: Snapshot = gone.map((p) => ({ path: p, data: null }));
		// Keep the folder itself when its last file goes.
		const dir = dirOf(path);
		if (
			dir &&
			![...project.files.keys()].some(
				(p) => p.startsWith(`${dir}/`) && !gone.includes(p),
			)
		)
			changes.push({ path: join(dir, keepName), data: new Uint8Array() });
		history.recordMany(changes.map((c) => snap(c.path)));
		await writeFiles(changes);
		if (selected && gone.includes(selected)) selected = null;
		if (filesSelected && gone.includes(filesSelected)) filesSelected = null;
		project.status = `Deleted ${gone.length === 1 ? path : `${gone.length} files`}.`;
	}

	async function newFolder(parent: string, name: string) {
		const path = join(join(parent, name), keepName);
		history.recordMany([snap(path)]);
		await writeFiles([{ path, data: new Uint8Array() }]);
	}

	async function duplicateFile(path: string) {
		const data = project.files.get(path);
		if (!data) return;
		const to = freePath(project.files, path);
		history.recordMany([snap(to)]);
		await writeFiles([{ path: to, data }]);
		filesSelected = to;
		filesHighlight = to;
	}

	function copyPath(path: string) {
		navigator.clipboard?.writeText(path).catch(() => {});
		project.status = `Copied '${path}'. Paste it into an image or font field.`;
	}

	/** Opening a file from the browser: text files go to the Advanced view in builder mode only on request. */
	function openFromBrowser(path: string) {
		filesSelected = path;
		if (mode === "code") selected = path;
	}

	const filesPreviewUrl = $derived.by(() => {
		const p = filesSelected;
		if (!p || !isPicture(p)) return "";
		const d = project.files.get(p);
		return d ? pictureUrl(p, d) : "";
	});
	$effect(() => {
		const u = filesPreviewUrl;
		return () => u && URL.revokeObjectURL(u);
	});
	const isSvg = (path: string) => /\.svg$/i.test(path);
	/** Sample text for a font preview. */
	const fontSample = "The quick brown fox jumps over the lazy dog";
	/** Pixel size of the previewed image, once the browser has decoded it. */
	let filesPreviewSize = $state<{ url: string; w: number; h: number } | null>(
		null,
	);
	/** What the selected file is, e.g. "Card data, 40 cards"; images show their pixel size instead. */
	const filesSelectedKind = $derived.by(() => {
		const p = filesSelected;
		const d = p ? project.files.get(p) : undefined;
		if (!p || !d) return "";
		// An SVG has no pixel size of its own; it is drawn at the size it is used at.
		if (filesPreviewUrl && !isSvg(p)) {
			const s = filesPreviewSize;
			return s?.url === filesPreviewUrl ? `${s.w} × ${s.h} px` : "Image";
		}
		return describeFile(p, d);
	});

	// ---------------------------------------------------------------- card browser

	let browsing = $state(false);

	// ---------------------------------------------------------------- fonts window

	let fontsTarget = $state<FontsTarget | null>(null);

	/**
	 * The design's functions, for the Functions window: its own, then those
	 * of the definitions files it imports and of the components it includes
	 * (read only, with the file they come from).
	 */
	const designFunctions = $derived.by(() => {
		const out: {
			name: string;
			args: string;
			expr: string;
			note?: string;
			source?: string;
		}[] = [];
		const add = (fns: unknown, source?: string) => {
			if (!isObj(fns)) return;
			for (const [name, f] of Object.entries(fns)) {
				if (!isObj(f) || out.some((o) => o.name === name)) continue;
				const fn = f as { args?: unknown; expr?: unknown; note?: unknown };
				const args = isObj(fn.args)
					? Object.entries(fn.args)
							.map(([a, t]) => `${a}: ${t}`)
							.join(", ")
					: "";
				const note = typeof fn.note === "string" ? fn.note : undefined;
				out.push({ name, args, expr: String(fn.expr ?? ""), note, source });
			}
		};
		const raw = rawParsed.doc;
		add(raw?.functions);
		const shared = [
			...(Array.isArray(raw?.import)
				? (raw.import as Json[]).filter((x): x is string => typeof x === "string")
				: []),
			...(raw ? includedPaths(raw, readText) : []),
		];
		for (const p of shared) {
			try {
				const d = JSON.parse(readText(p) ?? "");
				if (isObj(d)) add(d.functions, p);
			} catch {
				// A broken file is reported by the core.
			}
		}
		return out;
	});

	/** The selected text layer, for the Fonts window's preview and "use". */
	const fontLayer = $derived.by(() => {
		if (!doc || !selectedLayer) return null;
		const l = effectiveLayer(doc, selectedLayer);
		if (l?.type !== "text") return null;
		const values: Record<string, unknown> = {};
		for (const p of currentSet?.params ?? []) values[p.name] = p.default;
		const text = previewTextOf(String(l.text ?? ""), { ...values, ...currentCard?.values });
		return { id: selectedLayer, font: String(l.font ?? "default"), text };
	});

	function openFonts(target: FontsTarget = {}) {
		track("feature", "fonts.open");
		fontsTarget = { ...target };
	}

	function manifestText(): string | undefined {
		const d = project.files.get(MANIFEST);
		return d ? textOf(d) : undefined;
	}

	/**
	 * Adds font and license files, declares font names in the design and
	 * switches the selected text layer to `use`, all as one undo step.
	 */
	async function applyFonts(
		add: FontAdd[],
		declare: Record<string, string>,
		use: string | null,
	) {
		const changes: Snapshot = add.map((a) => ({ path: a.path, data: a.data }));
		if (designPath && doc && (Object.keys(declare).length || use)) {
			const next = clone(doc);
			if (Object.keys(declare).length) {
				const fonts: Record<string, Json> = isObj(next.fonts)
					? next.fonts
					: {};
				// A name already declared for the same file keeps its note.
				for (const [n, path] of Object.entries(declare))
					if (fontEntryPath(fonts[n]) !== path) fonts[n] = path;
				next.fonts = fonts;
			}
			if (use && selectedLayer) {
				const l = findLayer(next, selectedLayer);
				if (l) l.font = use;
			}
			for (const c of docChanges(next))
				changes.push({ path: c.path, data: bytesOf(c.text) });
		}
		if (!changes.length) return;
		history.recordMany(changes.map((c) => snap(c.path)));
		await writeFiles(changes);
	}
	const thumbCache = new Map<string, Promise<string | null>>();
	let thumbFiles: Files | null = null;

	/** A small render of card `i` of the current set, cached until a file changes. */
	function cardThumb(i: number): Promise<string | null> {
		if (thumbFiles !== project.files) {
			for (const p of thumbCache.values())
				p.then((u) => u && URL.revokeObjectURL(u));
			thumbCache.clear();
			thumbFiles = project.files;
		}
		const key = `${project.setName}\u0000${i}`;
		let p = thumbCache.get(key);
		if (!p) {
			p = engine
				.background({
					set: project.setName,
					card: i,
					...renderClock(),
					preview: true,
					format: "png",
					// Tiles are at most 320 x 448 screen pixels.
					scale: thumbScale(canvasSize, 448 * dpr()),
				})
				.then((r) =>
					r.bin.length
						? URL.createObjectURL(
								new Blob([r.bin as BlobPart], {
									type: "image/png",
								}),
							)
						: null,
				)
				.catch(() => null);
			thumbCache.set(key, p);
		}
		return p;
	}

	async function addFiles() {
		const list = await pickFiles("", { multiple: true });
		if (list.length) await importFiles(list, uploadFolder || null);
	}

	let dropping = $state(false);

	function onDragOver(e: DragEvent) {
		if (!e.dataTransfer?.types.includes("Files")) return;
		e.preventDefault();
		dropping = true;
	}

	function onDrop(e: DragEvent) {
		// A drop on a folder in the Files tab was already handled there.
		if (e.defaultPrevented) {
			dropping = false;
			return;
		}
		if (!e.dataTransfer?.files.length) return;
		e.preventDefault();
		dropping = false;
		const list = Array.from(e.dataTransfer.files);
		// A dropped project file (.yoshida, or an older plain .zip) opens as a project; anything else is added to this one.
		if (list.length === 1 && projectFileRe.test(list[0].name))
			openProjectFileFrom(list[0]);
		else importFiles(list);
	}

	const sync: FolderSync = new FolderSync({
		project,
		addFiles: async (list) => {
			const next = new Map(project.files);
			for (const [p, d] of list) {
				next.set(p, d);
				await engine.put(p, d);
			}
			project.edit(next);
		},
		beforeReplace: async () => {
			// What the editor had goes away: kept as a snapshot first, and
			// when that fails the user decides.
			if (!project.files.size) return true;
			const why = await backups.take("before reloading from the linked folder");
			if (!why) return true;
			return confirmAction({
				title: `Reload from '${sync.link?.name ?? "the folder"}' without a snapshot?`,
				message: `No snapshot of the project could be kept: ${why}. Reloading replaces the project's files ${keptWhere()} with the folder's, and Undo does not take a reload back. Export the project as a .yoshida file first to keep its current state.`,
				confirm: "Reload anyway",
				danger: true,
			});
		},
		replaceFiles: async (f) => {
			project.files = f;
			resetState("files");
			await engine.setFiles(f);
			if (!selected || !f.has(selected))
				selected =
					fileList.find((p) => p.endsWith(".design.json")) ??
					fileList[0] ??
					null;
			await refresh();
		},
		save: () => autosave.save(),
		refresh: () => refresh(),
	});

	// ---------------------------------------------------------------- refresh

	let running = false;
	let again = false;
	/** Callers of a refresh that had to wait for the one running: they resolve after the next. */
	let waiting: (() => void)[] = [];
	/** Counts the projects opened: a check of the one before is dropped. */
	let projectGen = 0;
	/** Counts the projects shown, for the code editor's undo history (one per project). */
	let editorSession = $state(0);
	let timer: ReturnType<typeof setTimeout> | undefined;

	function scheduleRefresh() {
		clearTimeout(timer);
		timer = setTimeout(refresh, 250);
	}

	async function refresh() {
		clearTimeout(timer);
		timer = undefined;
		if (running) {
			again = true;
			return new Promise<void>((r) => waiting.push(r));
		}
		running = true;
		const gen = projectGen;
		try {
			loadStep(1);
			const check = await engine.check();
			// Another project was opened while this ran: its files are checked next.
			if (gen !== projectGen) {
				again = true;
				return;
			}
			project.check = check;
			loadStep(2);
			const s = project.check.project.sets;
			const comp = project.setName.startsWith("component:")
				? (project.check.components ?? []).some(
						(c) => componentSetName(c.path) === project.setName,
					)
				: false;
			if (!comp && !s.find((x) => x.name === project.setName)) {
				project.setName = s[0]?.name ?? "";
				project.cardIndex = 0;
			}
			const cs = s.find((x) => x.name === project.setName);
			if (arriving) {
				const at = arriving;
				arriving = null;
				const i = at.card ? (cs?.cards.findIndex((c) => c.id === at.card) ?? -1) : -1;
				if (i >= 0) project.cardIndex = i;
				const hs = at.host ? s.find((x) => x.name === at.host) : undefined;
				const hi = hs && at.card ? hs.cards.findIndex((c) => c.id === at.card) : -1;
				if (hi >= 0) project.hostCard = hi;
				// A layer the design does not have is dropped (see selectedLayers).
				if (at.layer) project.selectedLayers = [at.layer];
			}
			if (cs && project.cardIndex >= cs.cards.length)
				project.cardIndex = Math.max(0, cs.cards.length - 1);
			// A host that is gone, or no longer includes the component: on its own.
			if (project.host) {
				const hs = s.find((x) => x.name === project.host);
				if (!comp || !hs) project.host = "";
				else if (project.hostCard >= hs.cards.length)
					project.hostCard = Math.max(0, hs.cards.length - 1);
			}
			await renderPreview();
		} catch (e) {
			project.status = `Error: ${(e as Error).message}`;
		} finally {
			running = false;
			const w = waiting;
			waiting = [];
			if (again) {
				again = false;
				refresh().then(() => w.forEach((f) => f()));
			} else {
				loading = null;
				w.forEach((f) => f());
			}
		}
	}

	/** Puts a rendered picture (drawn at `scale`) on the stage; returns the canvas size. */
	function showPicture(r: RenderResult, scale: number) {
		shownScale = scale;
		const size = {
			w: r.canvas_width || r.width,
			h: r.canvas_height || r.height,
		};
		imageSize = size;
		image = new ImageData(
			new Uint8ClampedArray(
				r.bin.buffer as ArrayBuffer,
				r.bin.byteOffset,
				r.bin.byteLength,
			),
			r.width,
			r.height,
		);
		layout = viewLayout(r.layout ?? []);
		stale = false;
		return size;
	}

	async function renderPreview() {
		drawing++;
		try {
			await drawPreview();
		} finally {
			drawing--;
		}
	}

	async function drawPreview() {
		const shown = inHost ? project.hostSet : currentSet;
		if (editingComponent && !inHost) {
			// The names a component on its own cannot find, for the host panel.
			const path = editingComponent;
			if (editingInfo && !editingInfo.ok) {
				const r = await engine.checkCards(componentSetName(path), renderClock());
				if (editingComponent === path) missing = missingNames(r.diagnostics, path);
			} else missing = [];
		}
		if (!shown?.cards.length) {
			lastRender = null;
			stale = !!image;
			project.status = sets.length
				? "This set has no cards."
				: "No designs found.";
			return;
		}
		if (!shown.ok) {
			// Keep the last good picture (dimmed) so the canvas does not jump away
			// while a field is being typed.
			lastRender = null;
			if (editingComponent && !inHost) {
				// Not errors: the component uses names that only the design
				// including it has, and none is picked (or none includes it).
				image = null;
				stale = false;
				project.status = componentHosts.length
					? "This component uses names of the design that includes it. Pick a design to show it in, or add the missing names as params."
					: "This component uses names of the design that includes it, and no design includes it. Add the missing names as params.";
				return;
			}
			stale = !!image;
			project.status = "Fix the errors to see the preview.";
			return;
		}
		const t0 = performance.now();
		const scale = wantedScale;
		requestedScale = scale;
		const target = drawTarget();
		// Taken now: an edit while it renders makes the picture older than the card.
		const watchKey = target.component_preview || writing ? "" : watch.keyBefore(target.set, target.card);
		const r = await engine.render({
			...target,
			...renderClock(),
			preview: true,
			format: "rgba",
			layout: true,
			scale,
		});
		renderMs = Math.round(performance.now() - t0);
		renderScale = scale;
		lastRender = r;
		if (gestureBase !== null) {
			// A drag started while this render ran: its picture and layout are
			// older than what the stage shows. The release renders again.
			previewSkipped = true;
			return;
		}
		if (r.width) {
			const size = showPicture(r, scale);
			dragSprite = null;
			// The same card in the watch strip needs no render of its own.
			if (!target.component_preview) watch.offer(target.set, target.card, watchKey, r);
			project.status =
				(inHost ? `In ${setLabelByName(project.host, sets)}: ` : "") +
				`${size.w} × ${size.h} px` +
				(scale < 1 ? ` (preview at ${r.width} × ${r.height})` : "") +
				`, rendered in ${renderMs} ms`;
		} else {
			stale = !!image;
			project.status = "Nothing could be drawn; see the problems below.";
		}
	}

	// ---------------------------------------------------------------- files and undo

	async function updateFile(path: string, text: string, immediate = false) {
		const data = bytesOf(text);
		project.edit(new Map(project.files).set(path, data));
		sync.touch(path);
		await engine.put(path, data);
		if (immediate) refresh();
		else scheduleRefresh();
	}

	const history = new History({
		current: (path) => snap(path),
		write: (changes) => writeFiles(changes),
	});

	function currentText(path: string) {
		const d = project.files.get(path);
		return d ? textOf(d) : "";
	}

	/** A card file's text to change; throws for one that is not UTF-8 (writing it would garble it). */
	function cardFileText(path: string) {
		return cardText(path, project.files.get(path));
	}

	/** The current state of a file, for an undo step. */
	function snap(path: string) {
		return { path, data: project.files.get(path) ?? null };
	}

	/**
	 * Writes several files at once (null deletes) and re-checks the project.
	 * A folder's .keep marker goes away once the folder has other files.
	 */
	async function writeFiles(changes: Snapshot) {
		const next = new Map(project.files);
		const d = new Set(sync.dirty);
		for (const c of changes) {
			if (c.data) next.set(c.path, c.data);
			else next.delete(c.path);
			d.add(c.path);
		}
		for (const c of changes) {
			const keep = join(dirOf(c.path), keepName);
			if (c.data && !isKeep(c.path) && next.has(keep)) {
				next.delete(keep);
				d.add(keep);
			}
		}
		project.edit(next);
		sync.dirty = d;
		writing++;
		try {
			for (const c of changes) {
				if (c.data) await engine.put(c.path, c.data);
				else await engine.remove(c.path);
			}
		} finally {
			writing--;
		}
		await refresh();
	}

	function editText(path: string, text: string) {
		history.record(path, currentText(path), `text:${path}`);
		updateFile(path, text);
	}

	function setCard(param: string, value: unknown) {
		const cf = currentSet?.cards_file;
		if (!cf) return;
		try {
			const text = cardFileText(cf);
			const next = setCardValueById(cf, text, { id: currentCard?.id ?? "", index: project.cardIndex }, param, value, hasBom(project.files.get(cf)));
			history.record(cf, text, `card:${project.cardIndex}:${param}`);
			updateFile(cf, next, true);
		} catch (e) {
			project.status = `Could not update ${cf}: ${(e as Error).message}`;
		}
	}

	function writeQaDoc(next: QaDoc) {
		const before = currentText(QA_FILE);
		const text = writeQa(next);
		if (text === before) return;
		// The first review makes qa.json: undoing it removes the file again.
		history.record(QA_FILE, project.files.has(QA_FILE) ? before : null);
		updateFile(QA_FILE, text, true);
	}

	/** The card last looked at in each set, so switching designs comes back to it. */
	const lastCard = new Map<string, number>();

	function goToCard(set: string, index: number | null) {
		if (set !== project.setName) lastCard.set(project.setName, project.cardIndex);
		index ??= lastCard.get(set) ?? 0;
		// A remembered card can be gone (cards deleted, another project).
		const n = [...sets, ...componentSets].find((s) => s.name === set)?.cards.length;
		if (n !== undefined) index = Math.max(0, Math.min(index, n - 1));
		if (set !== project.setName) {
			project.setName = set;
			project.selectedLayers = [];
			if (!set.startsWith("component:")) project.host = "";
		}
		project.cardIndex = index;
		cardIdError = "";
		renderPreview();
	}

	// ---------------------------------------------------------------- stages, address bar and jumping

	function setStage(next: StageName) {
		if (next === project.stage) return;
		project.stage = next;
		if (next !== "design") {
			// Nothing of Design keeps the keys while it is out of sight.
			const a = document.activeElement as HTMLElement | null;
			if (a && appEl?.querySelector(".design-stage")?.contains(a)) a.blur();
		}
	}

	/** Goes to a place read from the address bar; names that are not there stay as they are. */
	function goPlace(p: Spot) {
		setStage(p.stage);
		if (p.lang) project.lang = p.lang;
		const all = [...sets, ...componentSets];
		const target = p.set ? all.find((s) => s.name === p.set) : undefined;
		const set = target ?? currentSet;
		if (!set) return;
		const i = p.card ? set.cards.findIndex((c) => c.id === p.card) : -1;
		if (set.name.startsWith("component:")) {
			// A component, in a host or on its own; the card is the host's.
			// An address without a set (#/review) keeps the host shown now.
			const h = p.host ? sets.find((s) => s.name === p.host) : p.set ? undefined : project.hostSet;
			const hi = h && p.card ? h.cards.findIndex((c) => c.id === p.card) : -1;
			const moved = set.name !== project.setName || (h?.name ?? "") !== project.host || (hi >= 0 && hi !== project.hostCard);
			project.host = h?.name ?? "";
			hostPicks.set(`${project.id ?? project.name}|${set.name.slice("component:".length)}`, project.host);
			if (hi >= 0) project.hostCard = hi;
			if (set.name !== project.setName) goToCard(set.name, 0);
			else if (moved) renderPreview();
		} else if (set.name !== project.setName) goToCard(set.name, i >= 0 ? i : null);
		else if (i >= 0 && i !== project.cardIndex) goToCard(set.name, i);
		const d = doc;
		project.selectedLayers =
			p.layer && d && findLayer(d, p.layer) ? [p.layer] : [];
	}

	/** A modal dialog or a menu is open: the jump palette and stage keys wait. */
	function overlayOpen() {
		return !!(
			overlay.dialog ||
			overlay.menu ||
			exporter.open ||
			document.querySelector(
				// A Select's or the barcode picker's open list, the colour picker.
				'[aria-modal="true"], [role="menu"], .pop [role="listbox"], .picker [role="listbox"], [role="dialog"][aria-label="Color picker"]',
			)
		);
	}

	/** The quick export buttons shown in the top bar (a user setting). */
	const quick = $derived(prefs.get("quickExport"));

	let jumpOpen = $state(false);
	let projectBtn: HTMLButtonElement | undefined = $state();

	const jumpCommands = [
		...STAGES.map((s, i) => ({
			id: `stage:${s}`,
			label: `Go to ${s[0].toUpperCase()}${s.slice(1)}`,
			keywords: `stage ${i + 1}`,
		})),
		{ id: "builder", label: "Builder view", keywords: "visual design" },
		{ id: "json", label: "Advanced (JSON) view", keywords: "code source" },
		{ id: "open", label: "Open project…", keywords: "project menu saved new" },
		{ id: "export", label: "Export…", keywords: "png zip pdf svg download" },
		{ id: "export-project", label: "Export project file", keywords: "save backup yoshida" },
		{ id: "lang-check", label: "Language check", keywords: "translation languages overflow missing strings fit problems" },
		{ id: "search", label: "Search and replace in project", detail: "Ctrl+Shift+F", keywords: "find replace all files grep" },
		{ id: "backup", label: "Download backup", keywords: "backup archive save yoshida zip" },
		{ id: "backup-all", label: "Back up all projects", keywords: "backup archive every saved projects zip" },
		{ id: "snapshots", label: "Snapshots and restore", keywords: "backup restore history undo project" },
		{ id: "functions", label: "Function reference", keywords: "help expressions f1" },
		{ id: "settings-user", label: "User settings", detail: "Ctrl+,", keywords: "preferences options theme colours reset layout" },
		{ id: "settings-project", label: "Project settings", keywords: "yoshida.json options sets sheet utc offset" },
		{ id: "privacy", label: "Privacy and usage statistics", keywords: "telemetry" },
	];

	const jumpList = $derived.by((): JumpItem[] =>
		jumpOpen
			? jumpItems({
					sets,
					setLabel: (s) => setLabelByName(s.name, sets),
					components: componentRows,
					layers: doc
						? layersOf(doc)
								.filter((l) => typeof l.id === "string" && l.type !== "divider")
								.map((l) => ({ id: String(l.id), type: String(l.type ?? "") }))
						: [],
					files: fileList,
					commands: jumpCommands,
				})
			: [],
	);

	function onJump(item: JumpItem, how?: { alt: boolean }) {
		if (item.kind === "command") return runCommand(item.id);
		// Designs, sets and cards open in Data with Ctrl+Enter, and stay in
		// Data when picked there; everything else is Design's.
		const cardish = item.kind === "design" || item.kind === "set" || item.kind === "card";
		setStage(cardish && (how?.alt || project.stage === "data") ? "data" : "design");
		if (item.kind === "design") {
			const s =
				sets.find((x) => x.design === item.id && x.name === project.setName) ??
				sets.find((x) => x.design === item.id);
			if (s) goToCard(s.name, null);
		} else if (item.kind === "set") goToCard(item.id, null);
		else if (item.kind === "card") {
			const s = sets.find((x) => x.name === item.set);
			const i = s?.cards.findIndex((c) => c.id === item.id) ?? -1;
			if (s && i >= 0) goToCard(s.name, i);
		} else if (item.kind === "component") openComponent(item.id);
		else if (item.kind === "layer") {
			if (mode !== "build") switchMode("build");
			project.selectedLayers = [item.id];
			leftTab = "layers";
			layerReveal = { id: item.id, n: ++gotoCount };
		} else if (item.kind === "file") {
			if (mode === "code" || /\.(json|md|txt|csv)$/i.test(item.id)) openFileInCode(item.id);
			else {
				leftTab = "files";
				filesSelected = item.id;
				filesHighlight = item.id;
			}
		}
	}

	/** Carries out a link of the Project stage: the stage and place that fix what it lists. */
	function projectGo(g: ProjectGo) {
		if (g.set && (g.set !== project.setName || g.card !== undefined)) goToCard(g.set, g.card ?? null);
		if (g.stage === "data" && g.set && (g.filter !== undefined || g.qa)) {
			const v = dataUi.of(`${project.id ?? project.name}|${g.set}`);
			if (g.filter !== undefined) v.filter = g.filter;
			v.qa = g.qa ?? "all";
		}
		if (g.stage === "review") reviewUi.show(g.set, g.qa ?? "all");
		setStage(g.stage);
		if (g.stage !== "design") return;
		if (g.diagnostic) {
			if (mode !== "build") switchMode("build");
			openDiagnostic(g.diagnostic);
		} else if (g.layer) onJump({ kind: "layer", id: g.layer, label: g.layer });
		else if (g.file) onJump({ kind: "file", id: g.file, label: g.file });
	}

	/**
	 * Goes to a card and language of the language check, in the stage shown
	 * when it has languages, else in Review; a design's texts and a strings
	 * file are Translate's.
	 */
	function showLang(r: CheckRow, stage?: "review" | "translate") {
		const to = stage ?? (project.stage === "translate" ? "translate" : "review");
		if (r.set) goToCard(r.set, r.index);
		if (to === "review" && r.index !== null) {
			reviewUi.showLang(r.set, r.lang);
			return setStage("review");
		}
		project.lang = r.lang;
		const text = r.findings.find((f) => f.text)?.text;
		const s = sets.find((x) => x.name === r.set);
		if (!r.set) translateUi.show(null, r.findings.some((f) => f.code === 1123) ? "unused" : "all");
		else translateUi.show(text ?? translateUi.textOf(r.lang, r.set, s?.cards[r.index ?? -1]?.id));
		setStage("translate");
	}

	function runCommand(id: string) {
		if (id.startsWith("stage:")) return setStage(id.slice(6) as StageName);
		if (id === "builder" || id === "json") {
			setStage("design");
			switchMode(id === "json" ? "code" : "build");
		} else if (id === "open") {
			if (projectBtn) projectMenu(projectBtn);
		} else if (id === "export") {
			// The same rule as the Export… button.
			if (busy || !sets.length || editingComponent)
				project.status = "Nothing to export right now.";
			else exporter.openExport();
		} else if (id === "export-project") {
			if (project.files.size) exportProject();
			else project.status = "Open a project first.";
		}
		else if (id === "functions") openFunctions();
		else if (id === "privacy") openPrivacy();
		else if (id === "settings-user") openSettings("user");
		else if (id === "settings-project") openSettings("project");
		else if (id === "lang-check") {
			if (review.languages?.targets.length) translateUi.listOpen = true;
			else project.status = "This project has no language to translate into yet (Translate stage).";
		} else if (id === "search") {
			if (project.files.size) searchUi.show();
			else project.status = "Open a project first.";
		} else if (id === "backup") {
			if (project.files.size) void backups.downloadProject();
			else project.status = "Open a project first.";
		} else if (id === "backup-all") void backups.downloadAll();
		else if (id === "snapshots") {
			projectUi.setSection("backup");
			setStage("project");
		}
	}

	/** Why the project's files must not be replaced in bulk now, or "". */
	function folderBlocked(): string {
		const n = sync.notice;
		if (!n || n.kind === "error" || n.kind === "permission") return "";
		return `the linked folder '${sync.link?.name ?? ""}' changed outside the editor. Reload from it or keep the project's version (the notice in the top bar) first, so nothing written there is lost.`;
	}

	/** Writes a search's replacements: a snapshot, then one undo step. */
	async function replaceInProject(
		replan: (files: ReadonlyMap<string, Uint8Array>) => ReplacePlan,
		what: string,
	): Promise<string> {
		const blocked = folderBlocked();
		if (blocked) return `Nothing replaced: ${blocked}`;
		if (!replan(project.files).changes.length) return "Nothing to replace.";
		track("feature", "search.replace");
		const gen = projectGen;
		const kept = await backups.take(`before ${what}`);
		// The files may have changed while the snapshot was kept (an edit, a
		// change in the linked folder, another project): planned again now.
		if (gen !== projectGen) return "Nothing replaced: another project was opened.";
		const blockedNow = folderBlocked();
		if (blockedNow) return `Nothing replaced: ${blockedNow}`;
		const plan = replan(project.files);
		if (!plan.changes.length)
			return plan.refused.length
				? `Nothing replaced: ${plan.refused.map((r) => `${r.path} ${r.why}`).join("; ")}.`
				: "Nothing replaced: the files changed and nothing is left to replace.";
		const changes = plan.changes.map((c) => ({ path: c.path, data: c.data }));
		history.recordMany(changes.map((c) => snap(c.path)));
		await writeFiles(changes);
		const files = plan.changes.length;
		const parts = [
			`Replaced ${plan.count} match${plan.count === 1 ? "" : "es"} in ${files} file${files === 1 ? "" : "s"}.`,
			plan.refused.length
				? `Left as ${plan.refused.length === 1 ? "it is" : "they are"}: ${plan.refused.map((r) => `${r.path} (${r.why})`).join("; ")}.`
				: "",
			plan.changes.some((c) => c.warning)
				? `Not readable before: ${plan.changes.filter((c) => c.warning).map((c) => c.path).join(", ")}.`
				: "",
			`Undo (Ctrl+Z) takes it back${kept ? ` (no snapshot kept: ${kept})` : "; a snapshot is in Project › Backup"}.`,
		];
		const msg = parts.filter(Boolean).join(" ");
		project.status = msg;
		return msg;
	}

	/** Shows where a search match is: the card in Data, the layer in Design, else the line in the JSON view. */
	async function goSpot(s: MatchSpot) {
		if (!project.files.has(s.path)) return;
		if (s.kind === "card") {
			const set =
				(currentSet?.cards_file === s.path ? currentSet : undefined) ??
				sets.find((x) => x.cards_file === s.path);
			if (set && s.index < set.cards.length) {
				setStage("data");
				goToCard(set.name, s.index);
				project.status = `Card ${set.cards[s.index]?.id ?? s.index + 1} of ${setLabel(set, sets)}${s.key ? `, ${s.key}` : ""}.`;
				return;
			}
		} else if (s.kind === "layer" || s.kind === "params") {
			const isComponent = /\.component\.json$/i.test(s.path);
			const set = isComponent
				? undefined
				: ((currentSet?.design === s.path ? currentSet : undefined) ?? sets.find((x) => x.design === s.path));
			if (set || isComponent) {
				setStage("design");
				if (isComponent) {
					if (project.setName !== `component:${s.path}`) await openComponent(s.path);
				} else if (set && set.name !== project.setName) goToCard(set.name, null);
				if (mode !== "build") switchMode("build");
				await tick();
				if (s.kind === "params") {
					leftTab = "params";
					project.status = s.param ? `Param ${s.param}.` : "The design's params.";
					return;
				}
				const d = doc;
				const id = d ? layerAtPointer(d, s.pointer) : null;
				if (id) {
					project.selectedLayers = [id];
					leftTab = "layers";
					layerReveal = { id, n: ++gotoCount };
					project.status = `Layer ${id}${s.field ? `, field ${s.field}` : ""} (line ${s.line}).`;
					return;
				}
			}
		}
		setStage("design");
		mode = "code";
		selected = s.path;
		sidePanel = "files";
		jump = { line: s.line, col: s.col, nonce: Math.random() };
	}

	/** Writes a file from a settings field, as an undo step. */
	function writeSettings(path: string, text: string, key?: string) {
		// A file the change makes goes again on undo.
		const before = project.files.has(path) ? currentText(path) : null;
		history.record(path, before, key ?? "");
		updateFile(path, text, true);
	}

	/** Ctrl/Cmd+K, Ctrl/Cmd+, and Ctrl/Cmd+Shift+F, before any field (CodeMirror included) sees them. */
	function onKeyCapture(e: KeyboardEvent) {
		if (
			(e.ctrlKey || e.metaKey) &&
			e.shiftKey &&
			!e.altKey &&
			e.code === "KeyF" &&
			// An expression field formats its expression with this key.
			!(e.target as HTMLElement | null)?.closest?.(".expr") &&
			!overlayOpen() &&
			project.files.size
		) {
			e.preventDefault();
			e.stopPropagation();
			jumpOpen = false;
			searchUi.show();
			return;
		}
		if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === "," && !jumpOpen && !overlayOpen()) {
			e.preventDefault();
			e.stopPropagation();
			if (settingsWindow.open) closeSettings();
			else openSettings();
			return;
		}
		if (
			!(e.ctrlKey || e.metaKey) ||
			e.altKey ||
			e.shiftKey ||
			e.key.toLowerCase() !== "k" ||
			jumpOpen ||
			overlayOpen()
		)
			return;
		e.preventDefault();
		e.stopPropagation();
		jumpOpen = true;
	}

	function stepCard(by: number) {
		const n = currentSet?.cards.length ?? 0;
		if (!n) return;
		goToCard(project.setName, Math.min(n - 1, Math.max(0, project.cardIndex + by)));
	}

	function stepSet(by: number) {
		if (sets.length < 2) return;
		const i = sets.findIndex((s) => s.name === project.setName);
		goToCard(sets[(i + by + sets.length) % sets.length].name, null);
	}

	/** The next card, in the sets' order after this one and wrapping round, that still needs review. */
	function nextToReview() {
		const flat = sets.flatMap((s, si) =>
			s.cards.map((c, i) => ({
				set: s.name,
				i,
				st: statusOf(review.doc.cards[review.sets[si]?.key]?.[c.id], review.sets[si].cards[i].hash),
			})),
		);
		const at = flat.findIndex((x) => x.set === project.setName && x.i === project.cardIndex);
		for (let k = 1; k <= flat.length; k++) {
			const x = flat[(at + k) % flat.length];
			if (needsReview(x.st)) {
				goToCard(x.set, x.i);
				return;
			}
		}
		project.status = "No card needs review.";
	}

	/**
	 * The comment field of the card's review on screen: the Card tab beside
	 * the inspector first, then the Card data tab (both can be open).
	 */
	function visibleComposer(): HTMLInputElement | null {
		const all = [...(appEl?.querySelectorAll<HTMLInputElement>(".design-stage input.composer") ?? [])];
		const shown = all.filter((el) => el.offsetParent !== null);
		return shown.find((el) => el.closest(".right")) ?? shown[0] ?? null;
	}

	/** The review keys; true when the key was one of them. */
	function reviewKey(e: KeyboardEvent): boolean {
		const k = e.key;
		if (k === "?" || (k === "/" && e.shiftKey)) review.keysOpen = !review.keysOpen;
		else if (k === "Escape" && (review.pinTarget || review.keysOpen || review.overviewOpen)) {
			review.pinTarget = null;
			review.keysOpen = false;
			review.overviewOpen = false;
		} else if (!currentCard || editingComponent) return false;
		else if (k === "j") stepCard(1);
		else if (k === "k") stepCard(-1);
		else if (k === "]") stepSet(1);
		else if (k === "[") stepSet(-1);
		else if (k === "a") review.mark("approved");
		else if (k === "n") review.mark("needs-changes");
		else if (k === "x") review.mark(null);
		else if (k === "u") nextToReview();
		else if (k === "o") review.overviewOpen = !review.overviewOpen;
		else if (k === "c") queueMicrotask(() => visibleComposer()?.focus());
		else if (k === "p") {
			const target =
				review.active ??
				[...(review.entry?.comments ?? [])].reverse().find((c) => !c.resolved)?.id ??
				null;
			review.pinTarget = review.pinTarget || !target ? null : target;
		} else return false;
		return true;
	}

	function editCards(op: CardListOp) {
		const cf = currentSet?.cards_file;
		if (!cf || !currentSet) return;
		try {
			const text = cardFileText(cf);
			const r = editCardList(
				cf,
				text,
				op,
				currentSet.cards.map((c) => c.id),
			);
			history.record(cf, text);
			project.cardIndex = r.index;
			updateFile(cf, r.text, true);
		} catch (e) {
			project.status = `Could not update ${cf}: ${(e as Error).message}`;
		}
	}

	let cardIdError = $state("");

	function renameCard(id: string) {
		if (!currentSet || !currentCard || id === currentCard.id) {
			cardIdError = "";
			return cardIdError;
		}
		if (!cardIdRe.test(id)) {
			cardIdError = "Use letters, digits, ., _ and - only.";
			return cardIdError;
		}
		if (currentSet.cards.some((c) => c.id === id)) {
			cardIdError = `There is already a card '${id}'.`;
			return cardIdError;
		}
		cardIdError = "";
		watch.renamePin(currentSet.name, currentCard.id, id);
		editCards({ op: "rename", index: project.cardIndex, id });
	}

	/**
	 * Renames a param in the design and in every card file of its sets. A
	 * component's param is renamed in the args of every group that includes
	 * it instead. Components that declare a param of that name keep theirs.
	 */
	function renameParamEverywhere(from: string, to: string) {
		if (!designPath || !doc) return;
		const shadowed = (path: string) => {
			try {
				const c = JSON.parse(readText(path) ?? "");
				return isObj(c) && isObj(c.params) && from in c.params;
			} catch {
				return false;
			}
		};
		const args = editingComponent
			? renameArgEverywhere(fileList, readText, editingComponent, from, to)
			: new Map<string, Obj>();
		editDesignAndCards(
			(d) => renameParam(d, from, to, shadowed),
			(path, text) =>
				renameParamInCards(
					path,
					text,
					from,
					to,
					cardsCsv,
					formatJson,
				),
			args,
		);
	}

	/** Renames an enum option in the design (options, default) and in every card that uses it. */
	function renameOptionEverywhere(param: string, from: string, to: string) {
		editDesignAndCards(
			(d) => renameEnumOption(d, param, from, to),
			(path, text) =>
				renameValueInCards(
					path,
					text,
					param,
					from,
					to,
					cardsCsv,
					formatJson,
				),
		);
	}

	/** Renames an option of a list param's enum item field in the design and in every card. */
	function renameItemOptionEverywhere(
		param: string,
		field: string,
		from: string,
		to: string,
	) {
		editDesignAndCards(
			(d) => renameItemOption(d, param, field, from, to),
			(path, text) =>
				renameItemValueInCards(
					path,
					text,
					param,
					field,
					from,
					to,
					cardsCsv,
					formatJson,
				),
		);
	}

	/** One undo step that changes the design and the card files of its sets. */
	function editDesignAndCards(
		design: (d: Obj) => void,
		cards: (path: string, text: string) => string,
		others: Map<string, Obj> = new Map(),
	) {
		if (!designPath || !doc) return;
		const next = clone(doc);
		design(next);
		const changes: Snapshot = docChanges(next).map((c) => ({
			path: c.path,
			data: bytesOf(c.text),
		}));
		for (const [path, d] of others)
			if (!changes.some((c) => c.path === path))
				changes.push({ path, data: bytesOf(formatJson(d)) });
		const left: string[] = [];
		for (const s of sets) {
			if (
				s.design !== designPath ||
				!s.cards_file ||
				!project.files.has(s.cards_file)
			)
				continue;
			try {
				const text = cardFileText(s.cards_file);
				const out = cards(s.cards_file, text);
				if (out !== text)
					changes.push({ path: s.cards_file, data: bytesOf(out) });
			} catch (e) {
				// A card file with a syntax error (or not UTF-8) is left alone; the core reports it.
				left.push(`${s.cards_file} (${(e as Error).message})`);
			}
		}
		if (left.length)
			project.status = `Not changed: ${left.join("; ")}. Change it by hand to match.`;
		if (!changes.length) return;
		history.recordMany(changes.map((c) => snap(c.path)));
		writeFiles(changes);
	}

	/** Cards of every set drawn with the design being edited. */
	const designCards = $derived(
		sets.filter((s) => s.design === designPath).flatMap((s) => s.cards),
	);

	// ---------------------------------------------------------------- design edits

	/** Applies `fn` to a copy of the design and writes it back formatted. */
	function editDoc(fn: (d: Obj) => void, key = "") {
		if (!designPath || !doc) return;
		const next = clone(doc);
		fn(next);
		writeDoc(next, key ? `design:${key}` : "");
	}

	type TextChange = { path: string; text: string };

	/**
	 * The files an edited design changes: the design file, and the component
	 * file of each including group whose layers changed. `named` gives a
	 * component file made by this edit its name.
	 */
	function docChanges(
		next: Obj,
		named?: { path: string; name: string },
	): TextChange[] {
		const { design, components } = splitIncludes(next, readText);
		const out: TextChange[] = [];
		const text = formatJson(design);
		if (text !== designText) out.push({ path: designPath!, text });
		for (const [path, c] of components) {
			if (named?.path === path) c.name = named.name;
			out.push({ path, text: formatJson(c) });
		}
		return out;
	}

	/** Writes an edited design as one undo step. False when nothing changed. */
	function writeDoc(
		next: Obj,
		key = "",
		named?: { path: string; name: string },
	): boolean {
		const changes = docChanges(next, named);
		if (!changes.length) return false;
		const only = changes.length === 1 ? changes[0] : null;
		if (only && project.files.has(only.path)) {
			history.record(only.path, currentText(only.path), key);
			updateFile(only.path, only.text, true);
		} else {
			history.recordMany(changes.map((c) => snap(c.path)));
			writeFiles(changes.map((c) => ({ path: c.path, data: bytesOf(c.text) })));
		}
		return true;
	}

	function editLayer(fn: (own: Obj) => void, key = "") {
		const id = selectedLayer;
		if (!id) return;
		editDoc(
			(d) => {
				const l = findLayer(d, id);
				if (l) fn(l);
			},
			key ? `${id}.${key}` : "",
		);
	}

	function renameSelected(from: string, to: string): string {
		if (!doc) return "";
		if (!identRe.test(to))
			return "Use letters, digits and _, not starting with a digit.";
		if (findLayer(doc, to)) return `There is already a layer '${to}'.`;
		editDoc((d) => renameLayer(d, from, to));
		if (locked.has(from))
			locked = new Set([...locked].map((x) => (x === from ? to : x)));
		project.selectedLayers = [to];
		return "";
	}

	function addLayer(type: LayerType) {
		if (!doc) return;
		track("feature", `layer.add.${type}`);
		const imageParams = paramsOf(doc)
			.filter(([, p]) => p.type === "image")
			.map(([n]) => n);
		const layer = newLayer(doc, type, {
			canvas: canvasSize,
			imageFiles,
			imageParams,
		});
		editDoc((d) => insertLayer(d, layer, selectedLayer));
		project.selectedLayers = [String(layer.id)];
		leftTab = "layers";
	}

	/** Adds an empty group or a divider above the selection (or on top). */
	async function addContainer(type: "group" | "divider") {
		if (!doc) return;
		let label = "";
		if (type === "divider") {
			const v = await askText({
				title: "New divider",
				message:
					"A titled line in the layer list. It is not drawn on the card.",
				placeholder: "Monster stats",
				confirm: "Add divider",
				validate: () => "",
			}).catch(() => null);
			if (v === null) return;
			label = v.trim();
		}
		const layer = newContainer(doc, type, label);
		editDoc((d) => insertLayer(d, layer, selectedLayer));
		project.selectedLayers = [String(layer.id)];
		leftTab = "layers";
	}

	async function removeLayers(ids: string[]) {
		if (!doc || !ids.length) return;
		const gone = new Set(ids.flatMap((id) => [id, ...descendantsOf(id)]));
		const refs = [
			...new Set([...gone].flatMap((id) => referencesTo(doc!, id))),
		].filter((r) => !gone.has(r));
		if (refs.length) {
			const ok = await confirmAction({
				title:
					ids.length > 1
						? `Delete ${ids.length} layers?`
						: `Delete '${ids[0]}'?`,
				message: `${refs.map((r) => `'${r}'`).join(", ")} ${refs.length > 1 ? "refer" : "refers"} to ${ids.length > 1 ? "these layers" : "it"} and will show errors.`,
				confirm: "Delete",
				danger: true,
			});
			if (!ok) return;
		}
		editDoc((d) => {
			for (const id of ids)
				if (!ancestorsOf(d, id).some((a) => ids.includes(a)))
					deleteLayer(d, id);
		});
		project.selectedLayers = project.selectedLayers.filter((x) => !gone.has(x));
	}

	function descendantsOf(id: string): string[] {
		const l = doc ? findLayer(doc, id) : undefined;
		return l && isGroup(l) ? layersOf(l).map((x) => String(x.id)) : [];
	}

	// ---------------------------------------------------------------- groups

	function groupSelected() {
		if (!doc || !project.selectedLayers.length) return;
		let g: string | null = null;
		editDoc((d) => (g = groupLayers(d, project.selectedLayers)));
		if (g) project.selectedLayers = [g];
	}

	function ungroupSelected() {
		if (!doc) return;
		const groups = project.selectedLayers.filter((id) =>
			isGroup(findLayer(doc!, id)),
		);
		if (!groups.length) return;
		let kids: string[] = [];
		editDoc((d) => (kids = groups.flatMap((g) => ungroupLayer(d, g))));
		project.selectedLayers = kids;
	}

	/** Drag and drop in the layer list; `ids` keep their stacking order. */
	function moveInTree(
		ids: string[],
		target: string | null,
		where: "above" | "below" | "into",
	) {
		const order = inStackOrder(ids).filter(
			(id) => !ancestorsOf(doc!, id).some((a) => ids.includes(a)),
		);
		editDoc((d) => {
			if (where === "into" && target)
				for (const id of order) moveIntoGroup(d, id, target);
			else if (where === "below" && target)
				for (const id of order) reorderLayer(d, id, target, true);
			else
				for (const id of [...order].reverse())
					reorderLayer(d, id, target);
		});
	}

	/**
	 * The layer a canvas click on `id` selects: the outermost group around
	 * it, unless that group (or a layer next to it in a group) is already
	 * being edited. `deep` (double click) picks the layer itself.
	 */
	function pickOnCanvas(id: string, deep: boolean): string | null {
		if (!doc) return id;
		// A layer of a component that could not be filled in (included
		// twice, say) is not in this design: a click picks its group.
		if (!findLayer(doc, id)) {
			const group = layout.find((b) => b.id === id)?.component;
			return group && findLayer(doc, group) ? pickOnCanvas(group, false) : null;
		}
		const chain = [...ancestorsOf(doc, id).reverse(), id];
		if (locked.has(chain[0])) return null;
		if (deep) return id;
		for (const s of project.selectedLayers) {
			if (chain.includes(s)) return s;
			const p = parentOf(doc, s);
			const k = p ? chain.indexOf(p) : -1;
			if (k >= 0) return chain[k + 1];
		}
		return chain[0];
	}

	function renameAsk(id: string) {
		askText({
			title: `Rename '${id}'`,
			message: "References like @old.bounds are updated too.",
			value: id,
			confirm: "Rename",
			validate: (v) =>
				v.trim() === id
					? ""
					: identRe.test(v.trim())
						? findLayer(doc!, v.trim())
							? `There is already a layer '${v.trim()}'.`
							: ""
						: "Use letters, digits and _, not starting with a digit.",
		}).then((v) => {
			if (v && v.trim() !== id) renameSelected(id, v.trim());
		});
	}

	// ---------------------------------------------------------------- components

	/** The Components window is open. */
	let componentsOpen = $state(false);

	/** The host picked for each component, per project, while the page is open ("": on its own). */
	const hostPicks = new Map<string, string>();

	/**
	 * Opens a component in Design, with its own layers, params and inspector.
	 * One that can be drawn on its own is shown on its own, as before, unless
	 * a host was picked for it. One that uses names of the design around it
	 * is drawn inside a design that includes it (its host): `host` when
	 * given, else the design being edited when it includes it, the host it
	 * was last shown in, or the first design that includes it.
	 */
	async function openComponent(path: string, host?: string) {
		pickId++;
		pickedName = null;
		switching = null;
		const info = componentInfos.find((c) => c.path === path);
		const hosts = hostSetsOf(path);
		const from = editingComponent ? project.hostSet : currentSet;
		const slot = `${project.id ?? project.name}|${path}`;
		const cameFrom =
			!editingComponent && from && hosts.some((h) => h.design === from.design) ? from.name : undefined;
		// One that is drawn on its own opens on its own, as always, unless a
		// host was picked for it.
		const alone = !info || info.ok;
		const pick =
			host ??
			(alone
				? (hostPicks.get(slot) ?? "")
				: (cameFrom ?? hostPicks.get(slot) ?? hosts[0]?.name ?? ""));
		const h = pick ? sets.find((s) => s.name === pick) : undefined;
		mode = "build";
		track("feature", "component.edit");
		if (from && h && from.name === h.name && !editingComponent) project.hostCard = project.cardIndex;
		else if (h && h.name !== project.host) project.hostCard = lastCard.get(h.name) ?? 0;
		if (project.hostCard >= (h?.cards.length ?? 0)) project.hostCard = 0;
		if (!editingComponent) lastCard.set(project.setName, project.cardIndex);
		project.host = h ? h.name : "";
		hostPicks.set(slot, project.host);
		project.setName = componentSetName(path);
		project.cardIndex = 0;
		project.selectedLayers = [];
		missing = [];
		leftTab = "layers";
		await renderPreview();
	}

	/** Shows the component being edited in another host ("": on its own). */
	function pickHost(set: string) {
		if (!editingComponent) return;
		hostPicks.set(`${project.id ?? project.name}|${editingComponent}`, set);
		openComponent(editingComponent, set);
	}

	/** Back from a component to its host design, with the group that includes it selected. */
	async function backToHost() {
		const h = project.hostSet;
		const at = hostAt;
		if (!h || !at) return;
		lastCard.set(h.name, project.hostCard);
		project.host = "";
		goToCard(h.name, project.hostCard);
		await tick();
		project.selectedLayers = doc && findLayer(doc, at.group) ? [at.group] : [];
		leftTab = "layers";
		if (project.selectedLayers.length)
			layerReveal = { id: at.group, n: ++gotoCount };
	}

	/** Sets a card value of the host card the component is shown with. */
	function setHostCard(param: string, value: unknown) {
		const h = project.hostSet;
		const cf = h?.cards_file;
		if (!cf) return;
		try {
			const text = cardFileText(cf);
			const next = setCardValueById(cf, text, { id: project.hostCardInfo?.id ?? "", index: project.hostCard }, param, value, hasBom(project.files.get(cf)));
			history.record(cf, text, `card:${project.hostCard}:${param}`);
			updateFile(cf, next, true);
		} catch (e) {
			project.status = `Could not update ${cf}: ${(e as Error).message}`;
		}
	}

	/**
	 * Adds a param to the component being edited, as one undo step. Every
	 * design or component that includes it and has a param or constant of
	 * that name passes it on with args, so its cards stay the same.
	 */
	async function addComponentParam(name: string, decl: Obj) {
		const path = editingComponent;
		if (!path || !doc) return;
		const own = readText(path);
		let comp: Json;
		try {
			comp = JSON.parse(own ?? "");
		} catch {
			return;
		}
		if (!isObj(comp)) return;
		const params = isObj(comp.params) ? comp.params : {};
		if (name in params) return;
		comp.params = { ...params, [name]: decl };
		const changes: Snapshot = [{ path, data: bytesOf(formatJson(comp)) }];
		for (const [p, d] of passArgEverywhere(fileList, readText, path, name))
			changes.push({ path: p, data: bytesOf(formatJson(d)) });
		history.recordMany(changes.map((c) => snap(c.path)));
		track("feature", "component.param");
		await writeFiles(changes);
		const passed = changes.length - 1;
		project.status = `'${name}' is a param of the component now${passed ? `, passed on by ${passed} file${passed === 1 ? "" : "s"}` : ""}.`;
	}

	/** Shows where a missing name is first used: the layer, or the field in the inspector. */
	function showMissing(m: Missing) {
		const id = doc ? layerAtPointer(doc, m.path) : null;
		if (id) goto({ kind: "layer", id });
		else project.status = `'${m.name}' is used at ${m.path || "the top"} of the component file.`;
	}

	/** Asks for a name and makes an empty component file, then opens it. */
	async function newComponentFile() {
		const name = (
			await askText({
				title: "New component",
				message:
					"A file of layers that several designs can include. It opens on its own, so you can add layers and params.",
				value: "New component",
				confirm: "Create component",
				validate: (v) => (v.trim() ? "" : "Give the component a name."),
			})
		)?.trim();
		if (!name) return;
		track("feature", "component.new");
		const path = componentPath(name, (p) => project.files.has(p));
		history.recordMany([snap(path)]);
		await writeFiles([
			{ path, data: bytesOf(formatJson(newComponent(name))) },
		]);
		await openComponent(path);
		project.status = `Component '${name}' saved as ${path}.`;
	}

	/** Loop index names of the repeated groups around a layer, and of its own repeat. */
	function loopNames(d: Obj, id: string): string[] {
		const out: string[] = [];
		for (const a of [...ancestorsOf(d, id).reverse(), id]) {
			const l = findLayer(d, a);
			const rep = isObj(l?.repeat) ? (l!.repeat as Obj) : null;
			if (rep) out.push(String(rep.index ?? "i"));
		}
		return out;
	}

	/**
	 * Moves a group's layers (or several selected layers, grouped first)
	 * into a new component file that the group then includes. Names of the
	 * design that the layers use can become params of the component, passed
	 * on by the group's args, so the card stays the same.
	 */
	async function extractComponent(ids: string[]) {
		if (!doc || !ids.length) return;
		const next = clone(doc);
		let id: string | null = ids.length === 1 ? ids[0] : null;
		const one = id ? findLayer(next, id) : undefined;
		if (!id || !isGroup(one) || includeOf(one)) {
			id = groupLayers(next, ids);
			if (!id) return;
		}
		const g = findLayer(next, id);
		if (!isGroup(g) || !childrenOf(g).length) return;
		const plan = extractPlan(g, next, loopNames(next, id), usesName);
		const answer = await askTextChecks({
			title: "Extract to component",
			message:
				"The layers move into a component file that other designs can include too. Changing them later changes every design that uses the component.",
			value: id.replace(/_/g, " "),
			confirm: "Extract",
			validate: (v) => (v.trim() ? "" : "Give the component a name."),
			checksTitle: "Make these into component params",
			checks: plan.map((c) => ({
				label: c.name,
				detail: c.detail,
				checked: c.checked,
			})),
		});
		if (!answer || !doc) return;
		const name = answer.value.trim();
		track("feature", "component.extract");
		const path = componentPath(name, (p) => project.files.has(p));
		const picked = plan.filter((_, i) => answer.checked[i]);
		const layers = g.layers ?? [];
		const needs = sharedNeeds(layers as Json[], next, usesName);
		delete g.layers;
		g.include = path;
		if (picked.length)
			g.args = Object.fromEntries(picked.map((c) => [c.name, c.name]));
		g.layers = layers;
		const changes = docChanges(next, { path, name });
		// The new component file gets its params.
		for (const c of changes)
			if (c.path === path) {
				const comp = JSON.parse(c.text) as Obj;
				const out: Obj = { format: comp.format ?? 1, name };
				if (picked.length)
					out.params = Object.fromEntries(
						picked.map((p) => [p.name, p.decl]),
					);
				// Fonts and functions of the design it uses come along, so it
				// works on its own too; in the design its own still win.
				if (Object.keys(needs.functions).length) out.functions = needs.functions;
				if (Object.keys(needs.fonts).length) out.fonts = needs.fonts;
				for (const [k, v] of Object.entries(comp))
					if (!(k in out)) out[k] = v;
				c.text = formatJson(out);
			}
		history.recordMany(changes.map((c) => snap(c.path)));
		project.selectedLayers = [id];
		leftTab = "layers";
		project.status = `Component '${name}' saved as ${path}.`;
		await writeFiles(
			changes.map((c) => ({ path: c.path, data: bytesOf(c.text) })),
		);
	}

	/** What the core knows about a component file (its params), if anything. */
	function componentInfo(path: string) {
		return componentInfos.find((c) => c.path === path);
	}

	/**
	 * Includes a component: in the empty group `into`, or as a new group
	 * above the selection. A component that is already in the design gets an
	 * `id_prefix`, so its layer ids stay unique.
	 */
	function includeComponent(path: string, into: string | null) {
		if (!doc) return;
		if (path === editingComponent) return;
		track("feature", "component.include");
		const base = componentLabel(path).replace(/[^A-Za-z0-9_]+/g, "_");
		const stem = identRe.test(base) ? base : "component";
		const id = into ?? (findLayer(doc, stem) ? uniqueId(doc, `${stem}_`) : stem);
		const prefix = includeBlocker(doc, path, readText)
			? freePrefix(doc, path, readText, id)
			: null;
		const required = (componentInfo(path)?.params ?? []).some(
			(p) => p.required,
		);
		if (into) {
			editDoc((d) => {
				const g = findLayer(d, into);
				if (!isGroup(g)) return;
				delete g.layers;
				g.include = path;
				if (prefix) g.id_prefix = prefix;
			});
		} else {
			const layer: Obj = { id, type: "group", include: path };
			if (prefix) layer.id_prefix = prefix;
			editDoc((d) => insertLayer(d, layer, selectedLayer));
		}
		project.selectedLayers = [id];
		leftTab = "layers";
		mode = "build";
		if (required) inspectorFocus = { key: "args", n: ++gotoCount };
		if (prefix)
			project.status = `Included ${componentLabel(path)} again, with id_prefix '${prefix}'.`;
	}

	/** Renames a component (its `name`) and moves its file to match, as one undo step. */
	async function renameComponent(path: string) {
		const row = componentRows.find((r) => r.path === path);
		const old = row?.name ?? componentLabel(path);
		const name = (
			await askText({
				title: `Rename component '${old}'`,
				message:
					"The file moves to match the name, and every design that includes it follows.",
				value: old,
				confirm: "Rename",
				validate: (v) => (v.trim() ? "" : "Give the component a name."),
			})
		)?.trim();
		if (!name || name === old) return;
		const named = (data: Uint8Array) => {
			try {
				const c = JSON.parse(textOf(data));
				if (!isObj(c)) return data;
				return bytesOf(formatJson({ ...c, name }));
			} catch {
				return data;
			}
		};
		const wanted = componentPath(name, (p) => p !== path && project.files.has(p));
		const to = join(dirOf(path), baseOf(wanted));
		const wasOpen = editingComponent === path;
		if (to === path) {
			const data = project.files.get(path);
			if (!data) return;
			history.recordMany([snap(path)]);
			await writeFiles([{ path, data: named(data) }]);
		} else {
			if (!(await movePaths([[path, to]], (p, d) => (p === to ? named(d) : d))))
				return;
			if (wasOpen) {
				project.setName = componentSetName(to);
				await renderPreview();
			}
		}
		project.status = `Component renamed to '${name}'${to === path ? "" : ` (${to})`}.`;
	}

	/** Deletes a component file, after saying which files include it. */
	async function deleteComponent(path: string) {
		const users = includersOf(path, fileList, readText);
		const ok = await confirmAction({
			title: `Delete component '${componentRows.find((r) => r.path === path)?.name ?? componentLabel(path)}'?`,
			message: users.length
				? `Included by ${users.join(", ")}. Their groups will show error 1201 (missing file). Undo brings it back.`
				: "No file includes it. Undo brings it back.",
			confirm: "Delete",
			danger: true,
		});
		if (!ok) return;
		const wasOpen = editingComponent === path;
		const changes: Snapshot = [{ path, data: null }];
		history.recordMany(changes.map((c) => snap(c.path)));
		await writeFiles(changes);
		if (wasOpen) {
			project.setName = sets[0]?.name ?? "";
			await renderPreview();
		}
		project.status = `Deleted ${path}.`;
	}

	/** Shows a file in the Files tab. */
	function showInFiles(path: string) {
		mode = "build";
		leftTab = "files";
		filesSelected = path;
		filesHighlight = path;
	}

	/** The group keeps a copy of the component's layers and no longer follows the file. */
	function detachComponent(id: string) {
		editDoc((d) => {
			const g = findLayer(d, id);
			if (g) delete g.include;
		});
	}

	/** Menu of the project's components, to include one. */
	function componentMenu(x: number, y: number, into: string | null = null) {
		if (!doc) return;
		const items: MenuItem[] = [{ heading: "Include a component" }];
		for (const r of componentRows) {
			const p = r.path;
			let why = p === editingComponent ? "the component being edited" : "";
			if (!why) {
				why = includeBlocker(doc, p, readText);
				// Already in the design: it fits again with an id_prefix.
				if (why && freePrefix(doc, p, readText, "x")) why = "";
			}
			const again = !why && includeBlocker(doc, p, readText) !== "";
			items.push({
				label: r.name,
				icon: "component",
				detail:
					why ||
					`${componentDetail(r)}${again ? " · again, with an id_prefix" : ""}`,
				disabled: !!why,
				action: () => includeComponent(p, into),
			});
		}
		if (!componentRows.length)
			items.push({
				label: "No components yet",
				detail: "right-click a group, Extract to component",
				disabled: true,
				action: () => {},
			});
		items.push(
			{ separator: true },
			{
				label: "New component…",
				icon: "plus",
				action: () => newComponentFile(),
			},
			{
				label: "Manage components…",
				icon: "component",
				action: () => (componentsOpen = true),
			},
		);
		openMenu(x, y, items);
	}

	/** Designs and components that include a component file, other than the open design. */
	function componentUsers(path: string): string[] {
		return includersOf(path, fileList, readText).filter(
			(p) => p !== designPath,
		);
	}

	function setTag(ids: string[], tag: LayerTag | null) {
		editDoc((d) => {
			for (const id of ids) {
				const l = findLayer(d, id);
				if (!l) continue;
				if (tag) l.tag = tag;
				else delete l.tag;
			}
		});
	}

	/** The row of colour dots at the top of the layer menu: one click sets the tag. */
	function tagRow(ids: string[]): MenuItem {
		// The current colour is marked when every selected layer has the same one.
		const tags = new Set(ids.map((id) => findLayer(doc!, id)?.tag ?? null));
		const cur = tags.size === 1 ? [...tags][0] : undefined;
		return {
			label: "Colour in the layer list",
			swatches: [
				{
					label: "No colour",
					color: null,
					current: cur === null,
					action: () => setTag(ids, null),
				},
				...layerTags.map((t) => ({
					label: tagLabel(t, prefs.get("palette") === "standard"),
					color: `var(--tag-${t})`,
					current: cur === t,
					action: () => setTag(ids, t),
				})),
			],
		};
	}

	/** Right-click menu for the layer list and the canvas. */
	function layerMenu(e: MouseEvent, id: string | null) {
		if (!doc) return;
		const ids = id && !project.selectedLayers.includes(id) ? [id] : project.selectedLayers;
		if (id && !project.selectedLayers.includes(id)) project.selectedLayers = [id];
		const one = ids.length === 1 ? ids[0] : null;
		const l = one ? findLayer(doc, one) : undefined;
		const anyGroup = ids.some((x) => isGroup(findLayer(doc!, x)));
		const items: MenuItem[] = [];
		// Empty space: adding layers (above the selection, if any), paste, select all.
		if (id === null) {
			items.push({
				heading: selectedLayer ? `Add above '${selectedLayer}'` : "Add",
			});
			for (const t of layerTypes)
				items.push({
					label: typeLabels[t],
					icon: layerIcon(t),
					action: () => addLayer(t),
				});
			items.push(
				{
					label: "Group",
					icon: "group",
					detail: "empty",
					action: () => addContainer("group"),
				},
				{
					label: "Divider…",
					icon: "divider",
					detail: "only in this list",
					action: () => addContainer("divider"),
				},
				{
					label: "Component…",
					icon: "component",
					detail: "shared layers",
					action: () => componentMenu(e.clientX + 8, e.clientY + 8),
				},
				{ separator: true },
			);
			items.push(
				{
					label: "Paste",
					icon: "paste",
					shortcut: "Ctrl+V",
					disabled: !clipboard.length,
					action: () => pasteFromMemory(),
				},
				{
					label: "Select all",
					icon: "select-all",
					shortcut: "Ctrl+A",
					action: () =>
						(project.selectedLayers = layersOf(doc!)
							.filter((x) => !parentOf(doc!, String(x.id)))
							.map((x) => String(x.id))),
				},
			);
			openMenu(e.clientX, e.clientY, items);
			return;
		}
		// Colour tags first: the dots are picked with one click.
		if (ids.length) items.push(tagRow(ids), { separator: true });
		if (one)
			items.push({
				label: "Rename…",
				icon: "pencil",
				action: () => renameAsk(one),
			});
		if (one && isDivider(l))
			items.push({
				label: "Edit title…",
				icon: "pencil",
				action: () => editDividerLabel(one),
			});
		if (one)
			items.push({
				label: "Add above",
				icon: "plus",
				detail: "layer, group or divider",
				action: () => {
					project.selectedLayers = [one];
					layerMenu(
						{
							clientX: e.clientX + 8,
							clientY: e.clientY + 8,
						} as MouseEvent,
						null,
					);
				},
			});
		items.push(
			{
				label: "Duplicate",
				icon: "copy",
				shortcut: "Ctrl+D",
				action: () => duplicateMany(ids),
			},
			{
				label: "Copy",
				icon: "clipboard",
				shortcut: "Ctrl+C",
				action: () => copyToMemory(ids),
			},
			{
				label: "Cut",
				icon: "scissors",
				shortcut: "Ctrl+X",
				action: () => {
					copyToMemory(ids);
					removeLayers(ids);
				},
			},
			{
				label: "Paste above",
				icon: "paste",
				shortcut: "Ctrl+V",
				disabled: !clipboard.length,
				action: () => pasteFromMemory(),
			},
			{ separator: true },
			{
				label: "Group",
				icon: "group",
				shortcut: "Ctrl+G",
				action: groupSelected,
			},
			{
				label: "Ungroup",
				icon: "ungroup",
				shortcut: "Ctrl+Shift+G",
				disabled: !anyGroup,
				action: ungroupSelected,
			},
		);
		if (ids.length > 1)
			items.push({
				label: "Extract to component…",
				icon: "component",
				detail: "groups them first",
				action: () => extractComponent(ids),
			});
		if (one) {
			const at = parentOf(doc, one);
			items.push(
				{
					label: "Bring forward",
					icon: "up",
					shortcut: "Ctrl+↑",
					action: () => editDoc((d) => stepLayer(d, one, 1)),
				},
				{
					label: "Send backward",
					icon: "down",
					shortcut: "Ctrl+↓",
					action: () => editDoc((d) => stepLayer(d, one, -1)),
				},
			);
			if (at)
				items.push({
					label: `Move out of '${at}'`,
					icon: "move-out",
					action: () => editDoc((d) => reorderLayer(d, one, at)),
				});
		}
		if (one && isGroup(l)) {
			const inc = includeOf(l);
			items.push({ separator: true });
			if (inc)
				items.push(
					{
						label: "Edit component",
						icon: "component",
						detail: "on its own",
						action: () => openComponent(inc),
					},
					{
						label: "Detach from component",
						icon: "ungroup",
						detail: "keeps a copy here",
						action: () => detachComponent(one),
					},
					{
						label: "Open component file",
						icon: "braces",
						action: () => openFileInCode(inc),
					},
				);
			else if (childrenOf(l).length)
				items.push({
					label: "Extract to component…",
					icon: "component",
					detail: "share with other designs",
					action: () => extractComponent([one]),
				});
			else
				items.push({
					label: "Include a component…",
					icon: "component",
					action: () => componentMenu(e.clientX + 8, e.clientY + 8, one),
				});
		}
		items.push({ separator: true });
		if (l) {
			items.push(
				{
					label: l.visible === false ? "Show" : "Hide",
					icon: l.visible === false ? "eye" : "eye-off",
					action: () => toggleVisible(one!),
				},
				{
					label: locked.has(one!) ? "Unlock" : "Lock",
					icon: locked.has(one!) ? "lock" : "unlock",
					action: () => toggleLock(one!),
				},
			);
		}
		items.push({
			label: ids.length > 1 ? `Delete ${ids.length} layers` : "Delete",
			icon: "trash",
			shortcut: "Del",
			danger: true,
			action: () => removeLayers(ids),
		});
		openMenu(e.clientX, e.clientY, items);
	}

	async function editDividerLabel(id: string) {
		const cur = doc ? findLayer(doc, id) : undefined;
		const v = await askText({
			title: "Divider title",
			value: typeof cur?.label === "string" ? cur.label : "",
			placeholder: id,
			confirm: "Save",
			validate: () => "",
		});
		if (v === null) return;
		editDoc((d) => {
			const l = findLayer(d, id);
			if (!l) return;
			if (v.trim()) l.label = v.trim();
			else delete l.label;
		});
	}

	function copyToMemory(ids: string[]) {
		clipboard = inStackOrder(ids).map((id) => detached(findLayer(doc!, id)!));
		navigator.clipboard
			?.writeText(JSON.stringify({ yoshida_layers: clipboard }, null, 2))
			.catch(() => {});
		project.status = `Copied ${clipboard.length} layer(s).`;
	}

	function pasteFromMemory() {
		if (!clipboard.length) return;
		const above = project.selectedLayers.length
			? inStackOrder(project.selectedLayers).at(-1)!
			: null;
		let made: string[] = [];
		editDoc((d) => (made = pasteLayers(d, clipboard, above)));
		project.selectedLayers = made;
	}

	/** Layers in design order (bottom first), so copies keep their stacking. */
	function inStackOrder(ids: string[]) {
		return layersOf(doc ?? {})
			.map((l) => String(l.id))
			.filter((id) => ids.includes(id));
	}

	function duplicateMany(ids: string[]) {
		if (!doc || !ids.length) return;
		const order = inStackOrder(ids);
		// A design can include a component once: the copy of an including
		// group is a plain group with its own copy of the layers.
		const layers = order.map((id) => detached(findLayer(doc!, id)!));
		if (order.some((id) => includeOf(findLayer(doc!, id))))
			project.status = "The copy is a plain group: a design can include a component once.";
		let made: string[] = [];
		editDoc((d) => (made = pasteLayers(d, layers, order.at(-1)!)));
		project.selectedLayers = made;
	}

	// Copy and paste use the system clipboard (JSON, so layers can move
	// between tabs and projects) with an in-memory fallback.
	let clipboard: Obj[] = [];

	function canUseClipboard(e: ClipboardEvent) {
		// A text field handled it (CodeMirror cuts the whole line when
		// nothing is selected, which also removes the event's target from
		// the page, so the target alone cannot tell).
		if (e.defaultPrevented) return false;
		const editable =
			"input, textarea, select, [contenteditable], .cm-editor";
		const t = e.target as HTMLElement | null;
		const focused = document.activeElement as HTMLElement | null;
		return (
			project.stage === "design" &&
			mode === "build" &&
			!!doc &&
			!!t?.isConnected &&
			!t.closest(editable) &&
			!focused?.closest(editable)
		);
	}

	function onCopy(e: ClipboardEvent, cut = false) {
		if (!canUseClipboard(e) || !project.selectedLayers.length) return;
		e.preventDefault();
		clipboard = inStackOrder(project.selectedLayers).map((id) =>
			detached(findLayer(doc!, id)!),
		);
		e.clipboardData?.setData(
			"text/plain",
			JSON.stringify({ yoshida_layers: clipboard }, null, 2),
		);
		project.status = `${cut ? "Cut" : "Copied"} ${clipboard.length} layer(s).`;
		if (cut) removeLayers([...project.selectedLayers]);
	}

	function onPaste(e: ClipboardEvent) {
		if (!canUseClipboard(e)) return;
		let layers = clipboard;
		try {
			const data = JSON.parse(
				e.clipboardData?.getData("text/plain") ?? "",
			);
			if (Array.isArray(data?.yoshida_layers))
				layers = data.yoshida_layers.filter(isObj);
			else if (isObj(data) && typeof data.type === "string")
				layers = [data];
		} catch {
			// Not our JSON: use the in-memory copy.
		}
		if (!layers.length) return;
		e.preventDefault();
		const above = project.selectedLayers.length
			? inStackOrder(project.selectedLayers).at(-1)!
			: null;
		let made: string[] = [];
		editDoc((d) => (made = pasteLayers(d, layers, above)));
		project.selectedLayers = made;
		leftTab = "layers";
	}

	function align(m: AlignMode) {
		editDoc((d) => alignLayers(d, project.selectedLayers, m, layout, canvasSize));
	}

	function distribute(axis: "x" | "y") {
		editDoc((d) =>
			distributeLayers(d, project.selectedLayers, axis, layout, canvasSize),
		);
	}

	function toggleVisible(id: string) {
		editDoc((d) => {
			const l = findLayer(d, id);
			if (!l) return;
			if (l.visible === false) delete l.visible;
			else l.visible = false;
		});
	}

	function toggleLock(id: string) {
		const next = new Set(locked);
		if (!next.delete(id)) next.add(id);
		locked = next;
	}

	function handlesFor(id: string): HandleMode {
		const l = doc ? effectiveLayer(doc, id) : undefined;
		if (!l) return "none";
		switch (l.type) {
			case "divider":
				return "none";
			case "group":
				return "group";
			case "text":
				return "text";
			case "polygon":
				return isObj(l.shape) ? "box" : hasPointRun(l) ? "outline" : "polygon";
			case "path":
				// Without a box the path data holds canvas coordinates.
				return isObj(l.box) ? "box" : "none";
			case "qr":
				return "aspect";
			case "barcode": {
				// Square symbols keep their shape; bars take any box.
				const f = typeof l.format === "string" ? l.format : "";
				return ["qr", "aztec", "datamatrix"].includes(f) ? "aspect" : "box";
			}
			case "image": {
				const box = isObj(l.box) ? l.box : {};
				return box.w === "auto" || box.h === "auto" ? "aspect" : "box";
			}
			default:
				return "box";
		}
	}

	// Canvas gestures are applied to the design as it was when the gesture
	// started, so every move recomputes from the same base.
	let gestureBase: string | null = null;
	/** Files a live preview put into the worker with the gesture applied. */
	let liveTouched = new Set<string>();

	/** Puts the files of a candidate design into the worker (not into the project). */
	async function putCandidate(d: Obj) {
		const changes = docChanges(d);
		const now = new Set(changes.map((c) => c.path));
		for (const c of changes) {
			liveTouched.add(c.path);
			await engine.put(c.path, bytesOf(c.text));
		}
		// A file an earlier step changed and this one does not.
		for (const p of liveTouched)
			if (!now.has(p) && project.files.has(p)) await engine.put(p, project.files.get(p)!);
	}

	function applyGesture(d: Obj, g: Gesture) {
		if (g.mode === "move") moveLayers(d, g.ids, g.dx, g.dy, canvasSize);
		else if (g.mode === "resize")
			resizeLayer(d, g.id, g.from, g.to, canvasSize, g.angle);
		else if (g.mode === "rotate") rotateLayer(d, g.id, g.angle);
		else movePoint(d, g.id, g.index, g.dx, g.dy, canvasSize);
	}

	// Moving layers, Fast drag preview: at the start the card is rendered as
	// three pictures, the layers below the moved ones (with the card), the moved
	// ones alone, and the layers above them alone. The stage slides the moved
	// picture over the first and draws the last over it. The real render
	// follows on release. (Layers that depend on the moved ones by expression
	// do not follow until then.)
	let dragSprite = $state.raw<Sprite | null>(null);
	let spriteToken: object | null = null;

	/**
	 * Layers drawn above the layers `ids` (in card order), at every level, not
	 * including them. A later sibling inside a group is listed as it is (the
	 * render filter takes nested ids); a group listed covers its children, so
	 * only the outermost of those are listed.
	 */
	function layersAbove(ids: string[]): string[] {
		const d = doc;
		if (!d || !Array.isArray(d.layers)) return [];
		const order = layersOf(d).map((l) => String(l.id));
		const cut = Math.max(-1, ...ids.map((id) => order.indexOf(id)));
		if (cut < 0) return [];
		const moved = new Set(ids);
		const out: string[] = [];
		const listed = new Set<string>();
		for (const id of order.slice(cut + 1)) {
			// Inside a moved layer (it moves with the layer) or inside a listed group.
			if (ancestorsOf(d, id).some((a) => moved.has(a) || listed.has(a))) continue;
			out.push(id);
			listed.add(id);
		}
		return out;
	}

	/**
	 * Whether Fast cannot draw the moved layers exactly, so the gesture uses
	 * Live: an ancestor group with a repeat, effects, opacity below 1 or a
	 * rotation (rendered through a scratch bitmap, or once per iteration), or a
	 * layer that is not moved lying between moved layers in card order.
	 */
	function needsLive(ids: string[]): boolean {
		const d = doc;
		// In a host the pictures would need the host's ids and layers: Live.
		if (!d || !Array.isArray(d.layers) || inHost) return true;
		const all = layersOf(d);
		const byId = new Map(all.map((l) => [String(l.id), l]));
		const moved = new Set(ids);
		const composites = (g: Obj) =>
			g.repeat != null ||
			(Array.isArray(g.effects) ? g.effects.length > 0 : g.effects != null) ||
			(typeof g.opacity === "number" ? g.opacity < 1 : g.opacity != null) ||
			(typeof g.rotate === "number" ? g.rotate !== 0 : g.rotate != null);
		for (const id of ids)
			for (const a of ancestorsOf(d, id))
				if (byId.has(a) && composites(byId.get(a)!)) return true;
		const pos = ids.map((id) => all.findIndex((l) => String(l.id) === id));
		if (pos.some((i) => i < 0)) return true;
		for (let i = Math.min(...pos) + 1; i < Math.max(...pos); i++) {
			const id = String(all[i].id);
			if (!moved.has(id) && !ancestorsOf(d, id).some((a) => moved.has(a)))
				return true;
		}
		return false;
	}

	async function prepareSprite(ids: string[]) {
		const token = {};
		spriteToken = token;
		const args = {
			...drawTarget(),
			...renderClock(),
			preview: true,
			format: "rgba" as const,
			scale: wantedScale,
		};
		const above = layersAbove(ids);
		try {
			const [bg, fg, top] = await Promise.all([
				engine.render({ ...args, except: [...ids, ...above] }),
				engine.render({ ...args, only: ids }),
				above.length
					? engine.render({ ...args, only: above })
					: Promise.resolve(null),
			]);
			if (spriteToken !== token || !bg.width || !fg.width) return;
			// async: a throw here becomes a rejection, so the others are still closed.
			const bitmap = async (r: RenderResult) =>
				createImageBitmap(
					new ImageData(
						new Uint8ClampedArray(
							r.bin.buffer as ArrayBuffer,
							r.bin.byteOffset,
							r.bin.byteLength,
						),
						r.width,
						r.height,
					),
				);
			const settled = await Promise.allSettled([
				bitmap(bg),
				bitmap(fg),
				top?.width ? bitmap(top) : Promise.resolve(null),
			]);
			// Close the bitmaps that were made, also when a later one failed.
			const made: ImageBitmap[] = [];
			for (const s of settled)
				if (s.status === "fulfilled" && s.value) made.push(s.value);
			if (
				settled.some((s) => s.status === "rejected") ||
				spriteToken !== token
			) {
				for (const m of made) m.close();
				return;
			}
			const [b, f, t] = settled.map((s) =>
				s.status === "fulfilled" ? s.value : null,
			) as [ImageBitmap, ImageBitmap, ImageBitmap | null];
			dragSprite = {
				bg: b,
				fg: f,
				top: t,
				dx: spriteMove.dx,
				dy: spriteMove.dy,
			};
		} catch {
			// No sprite: the boxes still follow the pointer, the render comes on release.
		}
	}
	let spriteMove = { dx: 0, dy: 0 };

	// Live gesture preview (moving in Live mode, resizing, rotating, moving a
	// point): the whole card is re-rendered with the gesture applied, without
	// checking the project or touching the open files. One render runs at a
	// time; gestures that arrive meanwhile are skipped, the latest is rendered next.
	let liveToken: object | null = null;
	let liveWant: Gesture | null = null;
	let liveRunning = false;
	/** A preview render finished during a gesture and was not shown. */
	let previewSkipped = false;

	async function liveRender(token: object) {
		if (liveRunning) return;
		liveRunning = true;
		try {
			while (liveWant && liveToken === token) {
				const want = liveWant;
				liveWant = null;
				const d = JSON.parse(gestureBase!) as Obj;
				applyGesture(d, want);
				// The worker reads the design from its file system: put the candidate there.
				await putCandidate(d);
				if (liveToken !== token) break;
				const scale = wantedScale;
				const r = await engine.render({
					...drawTarget(),
					...renderClock(),
					preview: true,
					format: "rgba",
					layout: true,
					scale,
				});
				if (liveToken !== token) break;
				if (r.width) showPicture(r, scale);
			}
		} catch (err) {
			// The last picture stays; the release renders again.
			project.status = `Live preview failed: ${err instanceof Error ? err.message : err}`;
		} finally {
			liveRunning = false;
			// A newer gesture may have asked for a render while this one ran.
			if (liveWant && liveToken) void liveRender(liveToken);
		}
	}

	$effect(() => {
		const sp = dragSprite;
		return () => {
			// Free the bitmaps once the next picture replaces them.
			if (sp && dragSprite?.bg !== sp.bg) {
				sp.bg.close();
				sp.fg.close();
				sp.top?.close();
			}
		};
	});

	function onGesture(g: Gesture, phase: "start" | "move" | "end") {
		if (!designPath || !doc) return;
		if (phase === "start") {
			gestureBase = JSON.stringify(doc);
			liveTouched = new Set();
			previewSkipped = false;
			spriteMove = { dx: 0, dy: 0 };
			if (g.mode === "move" && dragPreview === "fast" && !needsLive(g.ids)) {
				// A plain copy: the ids may be reactive state, which cannot be posted.
				prepareSprite([...g.ids]);
			} else {
				liveToken = {};
				liveWant = null;
			}
			return;
		}
		if (gestureBase === null) return;
		if (phase === "move") {
			if (liveToken) {
				// A plain copy, for the same reason.
				liveWant = $state.snapshot(g) as Gesture;
				void liveRender(liveToken);
			} else if (g.mode === "move") {
				spriteMove = { dx: g.dx, dy: g.dy };
				if (dragSprite) dragSprite = { ...dragSprite, dx: g.dx, dy: g.dy };
			}
			return;
		}
		// phase "end"
		const live = liveToken !== null;
		spriteToken = null;
		liveToken = null;
		liveWant = null;
		let d: Obj;
		try {
			d = JSON.parse(gestureBase);
		} catch {
			return;
		}
		applyGesture(d, g);
		gestureBase = null;
		const changed = new Set(docChanges(d).map((c) => c.path));
		// A live preview left changed files in the worker: put back the ones
		// that stay as they were.
		for (const p of liveTouched)
			if (!changed.has(p) && project.files.has(p)) engine.put(p, project.files.get(p)!);
		liveTouched = new Set();
		const wrote = writeDoc(d);
		history.breakRun();
		if (!wrote) {
			dragSprite = null;
			if (live || previewSkipped) refresh();
		}
	}

	function nudge(ids: string[], dx: number, dy: number) {
		editDoc(
			(d) => moveLayers(d, ids, dx, dy, canvasSize),
			`nudge:${ids.join(",")}`,
		);
	}

	function onKey(e: KeyboardEvent) {
		const t = e.target as HTMLElement | null;
		const typing = !!t?.closest(
			"input, textarea, select, [contenteditable]",
		);
		const mod = e.ctrlKey || e.metaKey;
		const k = e.key.toLowerCase();
		// A dialog, a menu or an open list has the keys: nothing behind it moves.
		if (overlayOpen()) return;
		if (k === "f1" && !mod && !e.shiftKey && !e.altKey) {
			e.preventDefault();
			if (functionsRef.open) closeFunctions();
			else openFunctions();
			return;
		}
		const digit = "12345".indexOf(e.key);
		// A grid (data-keys="own") types digits into its cells; Alt+1 to 5 works there too.
		const ownKeys = !!t?.closest("[data-keys=own]");
		if (e.key.length === 1 && digit >= 0 && !typing && !ownKeys && !mod && !e.altKey && !overlayOpen()) {
			e.preventDefault();
			setStage(STAGES[digit]);
			return;
		}
		const altDigit = /^Digit[1-5]$/.test(e.code) ? Number(e.code[5]) - 1 : -1;
		if (altDigit >= 0 && e.altKey && !mod && !e.shiftKey && !typing) {
			e.preventDefault();
			setStage(STAGES[altDigit]);
			return;
		}
		// The keys below are Design's.
		if (project.stage !== "design") return;
		if (mod && !typing && (k === "z" || k === "y")) {
			e.preventDefault();
			if (k === "y" || e.shiftKey) history.redo();
			else history.undo();
			return;
		}
		if (k === "escape" && browsing && !typing) {
			browsing = false;
			return;
		}
		if (!typing && !mod && !e.altKey && reviewKey(e)) {
			e.preventDefault();
			return;
		}
		if (mode !== "build" || typing || !doc) return;
		if (k === "escape" && !project.selectedLayers.length && inHost && !overlayOpen()) {
			e.preventDefault();
			backToHost();
			return;
		}
		if (k === "escape") project.selectedLayers = [];
		if (mod && k === "a") {
			e.preventDefault();
			project.selectedLayers = childrenOf(doc)
				.map((l) => String(l.id))
				.filter((id) => !locked.has(id));
			return;
		}
		const ids = project.selectedLayers.filter((id) => !locked.has(id));
		if (!ids.length) return;
		if (mod && k === "d") {
			e.preventDefault();
			duplicateMany(ids);
		} else if (mod && k === "g") {
			e.preventDefault();
			if (e.shiftKey) ungroupSelected();
			else groupSelected();
		} else if (k === "delete" || k === "backspace") {
			e.preventDefault();
			removeLayers(ids);
		} else if (k.startsWith("arrow")) {
			e.preventDefault();
			const step = e.shiftKey ? 10 : 1;
			const dx =
				k === "arrowleft" ? -step : k === "arrowright" ? step : 0;
			const dy = k === "arrowup" ? -step : k === "arrowdown" ? step : 0;
			if (mod) {
				// Ctrl+Up/Down moves the layer in the stack.
				if (dy && ids.length === 1)
					editDoc((d) => stepLayer(d, ids[0], dy < 0 ? 1 : -1));
			} else nudge(ids, dx, dy);
		}
	}

	// ---------------------------------------------------------------- problems

	/** Problems panel filter set from the inspector: a layer id, or '' for the design itself. */
	let problemFocus: string | null = $state(null);

	const focus = $derived.by(() => {
		if (problemFocus === null || !doc) return null;
		const id = problemFocus;
		if (!id)
			return {
				label: "design settings",
				match: (d: Diagnostic) =>
					d.file === designPath && !layerAtPointer(doc!, d.path),
			};
		const ids = new Set([id, ...descendantsOf(id)]);
		return {
			label: `layer '${id}'`,
			match: (d: Diagnostic) => ids.has(diagnosticLayer(d) ?? ""),
		};
	});

	$effect(() => {
		if (problemFocus && doc && !findLayer(doc, problemFocus))
			problemFocus = null;
	});

	/** Readable location of a problem: layer path then field, or the card. */
	function crumbsOf(d: Diagnostic): string[] {
		const steps = (ptr: string) =>
			ptr
				.split("/")
				.filter(Boolean)
				.filter((x) => x !== "layers");
		if (d.file === designPath && doc) {
			const id = layerAtPointer(doc, d.path);
			if (id)
				return [
					...ancestorsOf(doc, id).reverse(),
					id,
					...steps(d.path.slice(layerPointer(doc, id)?.length ?? 0)),
				];
			return steps(d.path);
		}
		return [...(d.card ? [`card ${d.card}`] : []), ...steps(d.path)];
	}

	function openDiagnostic(d: Diagnostic) {
		if (!d.file || !project.files.has(d.file)) return;
		if (d.card && currentSet) {
			const i = currentSet.cards.findIndex((c) => c.id === d.card);
			if (i >= 0 && i !== project.cardIndex) {
				project.cardIndex = i;
				renderPreview();
			}
		}
		if (mode === "build" && doc) {
			const id = diagnosticLayer(d);
			if (id) {
				project.selectedLayers = [id];
				leftTab = "layers";
				layerReveal = { id, n: ++gotoCount };
				return;
			}
		}
		if (mode === "build" && d.file === designPath && doc) {
			if (d.path.startsWith("/params")) {
				leftTab = "params";
				return;
			}
			if (d.path.startsWith("/canvas") || d.path === "/name") {
				project.selectedLayers = [];
				return;
			}
		}
		if (mode === "build" && d.file === currentSet?.cards_file) {
			leftTab = "card";
			return;
		}
		mode = "code";
		selected = d.file;
		sidePanel = "files";
		jump = { line: d.line || 1, col: d.col || 1, nonce: Math.random() };
	}

	/** Shows a project file in the Advanced view, e.g. a component file. */
	function openFileInCode(path: string) {
		if (!project.files.has(path)) {
			project.status = `'${path}' is not in the project.`;
			return;
		}
		mode = "code";
		selected = path;
		sidePanel = "files";
	}

	// The left tab across the Builder / Advanced switch: Files stays Files
	// and Card data stays Card. Layers and Params have no counterpart: the
	// Advanced view keeps its own tab, and the builder gets its tab back
	// unless another one was picked in the Advanced view.
	/** The Advanced view's tab when it was last opened. */
	let sideOnEntry: "card" | "files" = "card";
	$effect.pre(() => {
		if (mode === "code") sideOnEntry = untrack(() => sidePanel);
	});

	/** The Builder / Advanced buttons. */
	function switchMode(next: "build" | "code") {
		if (next === mode) return;
		if (next === "code" && (leftTab === "files" || leftTab === "card"))
			sidePanel = leftTab;
		if (next === "build" && sidePanel !== sideOnEntry) leftTab = sidePanel;
		mode = next;
	}

	function openJson() {
		mode = "code";
		if (designPath) selected = designPath;
		sidePanel = "files";
	}

	/** The quick exports of the top bar draw the source language, whatever Review or Translate shows. */
	const inSource = $derived(
		review.languages?.targets.length
			? ` in the source language (${review.languages.source})`
			: "",
	);
	const exporter = createExporter({
		project,
		engine,
		get languages() {
			return review.languages;
		},
		get doc() {
			return doc;
		},
		get renderMs() {
			return renderMs;
		},
		get renderScale() {
			return renderScale;
		},
		get server() {
			return server;
		},
		get useServer() {
			return useServer;
		},
		get threads() {
			return isDesktop() ? appThreads() : 0;
		},
		get busy() {
			return busy;
		},
		set busy(v) {
			busy = v;
		},
		get lastRender() {
			return lastRender;
		},
		set lastRender(v) {
			lastRender = v;
		},
		setOutputName: async (template) => {
			const before = project.files.has(MANIFEST) ? currentText(MANIFEST) : null;
			const next = withValue(before ?? undefined, ["output_name"], template || undefined);
			history.record(MANIFEST, before, "");
			await updateFile(MANIFEST, next, true);
		},
	});
	saver.attach({
		project,
		get link() {
			return sync.link;
		},
	});

	const typeLabels: Record<LayerType, string> = {
		rect: "Rect",
		ellipse: "Ellipse",
		text: "Text",
		image: "Image",
		qr: "QR code",
		barcode: "Barcode / QR",
		polygon: "Polygon",
		path: "Path",
	};
</script>

<svelte:document onvisibilitychange={onHide} />
<svelte:window
	onfocus={sync.check}
	onkeydown={onKey}
	onkeydowncapture={onKeyCapture}
	oncopy={(e) => onCopy(e)}
	oncut={(e) => onCopy(e, true)}
	onpaste={onPaste}
/>

{#snippet previewBar()}
	<span class="pick">
		<SetPicker
			{sets}
			components={componentRows}
			value={pickedName ?? project.setName}
			project={project.id ?? project.name}
			busy={!!switching}
			links={[
				{ label: "New design…", action: newDesign },
				{ label: "New component…", action: newComponentFile },
				{ label: "Manage components…", action: () => (componentsOpen = true) },
			]}
			onpick={(v) => {
				if (v.startsWith("component:")) {
					openComponent(v.slice("component:".length));
					return;
				}
				// Show the pick and the chip before the editor swaps its content
				// (that takes a moment on a big project): wait for one painted
				// frame. A later pick, of a design or a component, wins.
				const id = ++pickId;
				pickedName = v;
				switching = setLabelByName(v, sets);
				drawing++;
				requestAnimationFrame(() =>
					setTimeout(() => {
						if (id !== pickId) {
							drawing--;
							return;
						}
						pickedName = null;
						project.setName = v;
						project.cardIndex = 0;
						project.selectedLayers = [];
						renderPreview().finally(() => {
							drawing--;
							if (id === pickId) switching = null;
						});
					}),
				);
			}}
		/>
		{#if inHost && project.hostSet}
			<CardPicker
				cards={project.hostSet.cards}
				params={project.hostSet.params}
				index={project.hostCard}
				disabled={!project.hostSet.cards.length}
				onpick={(i) => {
					project.hostCard = i;
					renderPreview();
				}}
			/>
		{:else}
		<CardPicker
			cards={currentSet?.cards ?? []}
			params={currentSet?.params ?? []}
			qa={review.statusesIn(reviewUi.lang)}
			qaLang={review.languages?.targets.includes(reviewUi.lang) ? reviewUi.lang : ""}
			onbrowse={() => (browsing = true)}
			index={project.cardIndex}
			disabled={!currentSet?.cards.length || !!editingComponent}
			onpick={(i) => {
				project.cardIndex = i;
				cardIdError = "";
				renderPreview();
			}}
		/>
		{/if}
	</span>
	<span class="edit">
		<div class="btn-group mode" role="tablist" aria-label="View">
			<button
				role="tab"
				aria-selected={mode === "build"}
				class:active={mode === "build"}
				onclick={() => switchMode("build")}
				title="Build the design visually">Builder</button
			>
			<button
				role="tab"
				aria-selected={mode === "code"}
				class:active={mode === "code"}
				onclick={() => switchMode("code")}
				title="Raw files, for everything the builder does not cover"
				>Advanced (JSON)</button
			>
		</div>
		<div class="btn-group history" role="group" aria-label="History">
			<button
				onclick={() => history.undo()}
				disabled={!history.canUndo}
				aria-label="Undo"
				title="Undo (Ctrl+Z)"><Icon name="undo" /></button
			>
			<button
				onclick={() => history.redo()}
				disabled={!history.canRedo}
				aria-label="Redo"
				title="Redo (Ctrl+Shift+Z)"><Icon name="redo" /></button
			>
		</div>
	</span>
{/snippet}

{#snippet filesPanel()}
	<FileBrowser
		files={project.files}
		dirty={sync.dirty}
		saveTarget={sync.link?.name ?? null}
		uses={fileUses}
		usedBy={fileUsedBy}
		problems={fileProblems}
		bind:selected={filesSelected}
		bind:folder={uploadFolder}
		highlight={filesHighlight}
		onopen={openFromBrowser}
		onrename={(from, to) => movePaths([[from, to]])}
		ondelete={deletePath}
		onmove={(paths, folder) =>
			movePaths(paths.map((p) => [p, join(folder, baseOf(p))]))}
		onnewfolder={newFolder}
		onnewdesign={newDesign}
		onnewcards={newCardFile}
		onupload={uploadTo}
		onduplicate={duplicateFile}
		ondropfiles={(list, folder) => importFiles(list, folder)}
		oneditcomponent={openComponent}
		onrenamecomponent={renameComponent}
	/>
	{#if mode === "build" && filesSelected && project.files.has(filesSelected)}
		{@const f = filesSelected}
		{@const n = fileUses.get(f) ?? 0}
		{@const crow = componentRows.find((r) => r.path === f)}
		<div class="file-info">
			<div class="file-name mono" title={f}>{f}</div>
			{#if fontFaces[f]}
				<div
					class="font-preview"
					style:font-family={`"${fontFaces[f]}"`}
					title="Preview of the font"
				>
					<span class="font-preview-big">AaBbCc 123</span>
					<span>{fontSample}</span>
				</div>
			{/if}
			{#if filesPreviewUrl}<img
					class="file-preview"
					class:vector={isSvg(f)}
					src={filesPreviewUrl}
					alt={f}
					onload={(e) => {
						const img = e.currentTarget as HTMLImageElement;
						filesPreviewSize = {
							url: img.src,
							w: img.naturalWidth,
							h: img.naturalHeight,
						};
					}}
				/>{/if}
			<div class="muted small file-details">
				{filesSelectedKind} · <span
					>{formatSize(project.files.get(f)?.length ?? 0)}</span
				>{#if n}{" · "}<span
						class="used-by"
						title={`Used by:\n${(fileUsedBy.get(f) ?? []).join("\n")}`}
						>used by {n} file{n === 1 ? "" : "s"}</span
					>{/if}
			</div>
			{#if crow}
				<div class="muted small file-details component-info">
					Component <b>{crow.name}</b> · <span>{componentDetail(crow)}</span>{#if !crow.standalone}{" · "}<span
							title="It uses names of the design that includes it">needs host</span
						>{/if}
				</div>
			{/if}
			<div class="row-btns">
				{#if crow}<button onclick={() => openComponent(f)}
						title="Edit the component, drawn in a design that includes it when it needs one">Edit component</button
					>{/if}
				<button
					onclick={() => copyPath(f)}
					title="Copy the path, for use in a field">Copy path</button
				>
				{#if isText(f)}<button
						onclick={() => {
							mode = "code";
							selected = f;
							sidePanel = "files";
						}}>Open in JSON</button
					>{/if}
			</div>
		</div>
	{/if}
{/snippet}

{#snippet componentPreview(path: string)}
	{@const pv = previewOf(path)}
	<div class="cards component-preview">
		<div class="cards-head">
			<span>Preview of <b>{currentSet?.design_name}</b></span>
			<button
				class="mini"
				disabled={!Object.keys(pv.values).length}
				onclick={() => setPreview(path, { ...pv, values: {} })}
				title="Use the default of every param again">Defaults</button
			>
		</div>
		<p class="muted small">
			Values to see the component with. They are kept {keptWhere()}, not in
			the project; an empty field uses the param's default.
		</p>
		<div class="preview-size">
			<span>Preview size</span>
			{#each ["width", "height"] as const as k}
				<input
					type="number"
					min="1"
					max="10000"
					aria-label="Preview {k}"
					value={pv[k]}
					onchange={(e) => {
						const n = Math.round(Number(e.currentTarget.value));
						if (n >= 1 && n <= 10000) setPreview(path, { ...pv, [k]: n });
						else e.currentTarget.value = String(pv[k]);
					}}
				/>{#if k === "width"}<span aria-hidden="true">×</span>{/if}
			{/each}
			<span class="muted">px</span>
		</div>
	</div>
	{#if currentSet?.params.length}
		<CardForm
			params={currentSet.params}
			card={currentCard}
			editable
			{imageFiles}
			upload={uploadImage}
			onchange={(name, value) => {
				const values = { ...pv.values };
				if (value === undefined) delete values[name];
				else values[name] = value;
				setPreview(path, { ...pv, values });
			}}
		/>
	{:else}
		<p class="muted pad">
			This component has no params yet. Add them in the Params tab; each
			include then gives their values with args.
		</p>
	{/if}
{/snippet}

<!-- The current card: the left Card data tab (with the list of cards) and
     the Card tab beside the inspector show the same form and review. -->
{#snippet cardPane(list = false)}
	{#if inHost && project.hostSet}
		{@const h = project.hostSet}
		<div class="cards">
			<div class="cards-head">
				<span>Card of <b>{setLabel(h, sets)}</b>
					<span class="muted">({project.hostCard + 1}/{h.cards.length})</span></span>
			</div>
			<p class="muted small">The host's card the component is shown with. Changes go to {h.cards_file ?? "the host's cards"}.</p>
		</div>
		<CardForm
			params={h.params}
			card={project.hostCardInfo}
			editable={!!h.cards_file}
			{imageFiles}
			upload={uploadImage}
			onchange={setHostCard}
		/>
	{:else if editingComponent && currentSet}
		{@render componentPreview(editingComponent)}
	{:else if currentSet}
		{#if list}
			{@render cardList()}
		{:else}
			<div class="cards">{@render cardTools()}</div>
		{/if}
		<CardForm
			params={currentSet.params}
			card={currentCard}
			editable={!!currentSet.cards_file}
			{imageFiles}
			upload={uploadImage}
			onchange={setCard}
			oncreate={createSampleCards}
			createPath={sampleCardsPath}
		/>
	{:else}
		<p class="muted pad">No card to show.</p>
	{/if}
{/snippet}

{#snippet cardList()}
	{#if currentSet}
		<div class="cards">
			<div class="cards-head">
				<span
					>Cards of <b>{setLabel(currentSet, sets)}</b>
					<span class="muted">({currentSet.cards.length})</span></span
				>
				<button
					class="mini"
					onclick={() => (browsing = true)}
					title="Browse all cards in a big window, as a table or as pictures"
					><Icon name="expand" /> Browse</button
				>
			</div>
			<CardList
				cards={currentSet.cards}
				params={currentSet.params}
				qa={review.statuses}
				index={project.cardIndex}
				height={Math.max(
					60,
					Math.min(panels.cardList.px ?? 0, currentSet.cards.length * 34 + 8),
				)}
				onpick={(i) => {
					project.cardIndex = i;
					cardIdError = "";
					renderPreview();
				}}
			/>
			{#if currentSet.cards.length > 3}
				<div class="list-split">
					<PanelSplit panel={panels.cardList} axis="y" label="Card list height" />
				</div>
			{/if}
			{@render cardTools()}
		</div>
	{/if}
{/snippet}

{#snippet cardTools()}
	{#if currentSet}
			{#if currentSet.cards_file}
				<div class="card-tools">
					<button
						onclick={() =>
							editCards({ op: "add", after: project.cardIndex })}
						title="Add a card after this one">+ Card</button
					>
					<button
						disabled={!currentCard}
						onclick={() =>
							editCards({ op: "duplicate", index: project.cardIndex })}
						title="Duplicate this card"
						aria-label="Duplicate this card"
						><Icon name="copy" /></button
					>
					<button
						disabled={!currentCard || project.cardIndex === 0}
						onclick={() =>
							editCards({
								op: "move",
								index: project.cardIndex,
								to: project.cardIndex - 1,
							})}
						title="Move up"
						aria-label="Move the card up"><Icon name="up" /></button
					>
					<button
						disabled={!currentCard ||
							project.cardIndex >= currentSet.cards.length - 1}
						onclick={() =>
							editCards({
								op: "move",
								index: project.cardIndex,
								to: project.cardIndex + 1,
							})}
						title="Move down"
						aria-label="Move the card down"
						><Icon name="down" /></button
					>
					<button
						disabled={!currentCard}
						onclick={async () =>
							(await confirmAction({
								title: `Delete card '${currentCard?.id}'?`,
								message:
									"The card is removed from the card file. Undo brings it back.",
								confirm: "Delete",
								danger: true,
							})) &&
							editCards({ op: "delete", index: project.cardIndex })}
						title="Delete this card"
						aria-label="Delete this card"
						><Icon name="trash" /></button
					>
				</div>
				{#if currentCard}
					<label class="card-id">
						<span>id</span>
						<input
							value={currentCard.id}
							onchange={(e) =>
								renameCard(e.currentTarget.value.trim())}
							onkeydown={(e) =>
								e.key === "Enter" && e.currentTarget.blur()}
						/>
					</label>
					{#if cardIdError}<p class="err">{cardIdError}</p>{/if}
				{/if}
			{/if}
			{#if currentCard && !editingComponent}
				<QaControl
					card={`${project.setName}\u0000${project.cardIndex}\u0000${currentCard.id}`}
					status={review.statuses[project.cardIndex] ?? "unreviewed"}
					entry={review.entry}
					onmark={review.mark}
					oncomment={review.add}
					onedit={review.edit}
					onremove={review.remove}
					pinTarget={review.pinTarget}
					onpin={(id) => {
						review.pinTarget = id;
						if (id) review.active = id;
					}}
					active={review.active}
					onactive={(id) => (review.active = id)}
					onkeys={() => (review.keysOpen = true)}
					onoverview={() => (review.overviewOpen = true)}
				/>
			{/if}
	{/if}
{/snippet}

{#if fatal}
	<div class="fatal">{fatal}</div>
{:else}
	<div
		bind:this={appEl}
		class="app"
		style:--left-w={panels.left.css()}
		style:--right-w={panels.right.css()}
		style:--bottom-h={bottomPanel.css()}
		style:--files-w={panels.files.css()}
		style:--preview-w={panels.preview.css("minmax(320px, 1fr)")}
		class:build={mode === "build"}
		class:covered={project.stage !== "design"}
		class:dropping
		ondragover={onDragOver}
		ondragleave={(e) => {
			if (!e.relatedTarget) dropping = false;
		}}
		ondrop={onDrop}
		role="application"
	>
		{#if sync.notice}
			<div class="folder-toast" role="alert" data-testid="folder-notice">
				<Icon name="alert" />
				<span class="msg">{sync.noticeText}</span>
				<span class="actions">
					{#if sync.notice.kind === "permission"}
						<button onclick={sync.allow}>Allow access</button>
					{:else if sync.notice.kind === "changed"}
						<button onclick={sync.reload}>Reload from folder</button>
						<button onclick={sync.keepProjectVersion}>Keep project version</button>
					{:else if sync.notice.kind === "conflict"}
						<button onclick={sync.reload}>Use folder version</button>
						<button onclick={sync.keepProjectVersion}>Use project version</button>
					{:else}
						<button onclick={sync.flush}>Try again</button>
					{/if}
					<button onclick={sync.unlink}>Unlink</button>
				</span>
			</div>
		{/if}
		<header class="top" data-testid="top-bar">
			<span class="brand"><Logo size={26} /></span>
			<span class="ver">{engine.version}</span>
			{#if channel}
				<span
					class="channel"
					title="Preview build from the {channel} branch: newer than the latest release and not as well tested"
					>{channel.toUpperCase()}</span
				>
			{/if}
			<button
				bind:this={projectBtn}
				class="project-btn"
				onclick={projectMenu}
				aria-haspopup="menu"
				title="Project: new, open, add designs and files, save, export, saved projects and examples"
			>
				<span class="pname">{project.name || "No project"}</span>
				{#if !project.id && project.name}<span class="tag">example</span
					>{/if}
				<svg viewBox="0 0 10 6" aria-hidden="true"
					><path
						d="M1 1l4 4 4-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
					/></svg
				>
			</button>
			<span
				class="saved {autosave.state}"
				title={sync.link
					? `Linked to the folder '${sync.link.name}': changes are written to the files in it. ${isDesktop() ? `The folder is ${(sync.link.ref as { root?: string }).root ?? "on disk"}.` : "The browser does not reveal where that folder is (a network drive works too), so check the folder itself."} A copy is also kept ${keptWhere()}. Saving sends nothing to a server.`
					: `Projects are saved ${keptWhere()} only; saving sends nothing to a server. Use Export project file in the project menu to keep a copy elsewhere.`}
			>
				{#if autosave.state === "saved"}<Icon name="check" />{:else if autosave.state === "unsaved"}<span class="dot" aria-hidden="true"></span>{:else if autosave.state === "error"}<Icon name="alert" />{/if}
				<span class="text"
					>{autosave.state === "saving"
						? "Saving…"
						: autosave.state === "saved"
							? "Saved"
							: autosave.state === "unsaved"
								? "Unsaved"
								: autosave.state === "error"
									? "Not saved"
									: "Example"}<span class="more"
						>{autosave.state === "saved"
							? sync.link
								? ` to folder ${sync.link.name}`
								: ` ${keptWhere()}`
							: ["saving", "unsaved", "error"].includes(autosave.state)
								? ""
								: " (saved once you change it)"}</span
					></span
				>
			</span>
			<StageTabs stage={project.stage} onstage={setStage} />
			<span class="spacer"></span>
			<span class="exports" class:none={!quick.length}>
				{#if quick.length}
				<span class="btn-group" role="group" aria-label="Export">
					<span class="group-cap" aria-hidden="true"
						><Icon name="download" /> <span class="lbl">Export</span></span
					>
					{#if quick.includes("png")}
					<button
						onclick={exporter.exportPng}
						title="Export the card shown ({currentCard?.id ??
							'none'}) as a PNG image{inSource}, rendered in {hostWord()}"
						disabled={!!busy || !currentSet?.ok || !currentCard || !!editingComponent}>PNG</button
					>
					{/if}
					{#if quick.includes("zip")}
					<button
						onclick={exporter.exportZip}
						disabled={!!busy || !currentSet?.ok || !!editingComponent}
						title="Export all {currentSet?.cards.length ??
							0} cards of this design as PNG images in one ZIP{inSource}{exporter.onServer
							? ', rendered on the server'
							: ''}">ZIP</button
					>
					{/if}
					{#if quick.includes("pdf")}
					<button
						onclick={exporter.exportPdf}
						disabled={!!busy || !currentSet?.ok || !!editingComponent}
						title="Export all {currentSet?.cards.length ??
							0} cards of this design in one PDF, one vector page per card, sharp at any zoom (with crop marks when the design has a bleed){inSource}{exporter.onServer
							? ', rendered on the server'
							: ''}">PDF</button
					>
					{/if}
					{#if quick.includes("more")}
					<button
						bind:this={exporter.button}
						onclick={exporter.openExport}
						disabled={!!busy || !sets.length || !!editingComponent}
						aria-haspopup="dialog"
						title="More formats and options: JPEG, WebP, SVG, vector PDF, 16-bit PNG, a higher resolution, crop marks, or every design at once"
						>Export…</button
					>
					{/if}
				</span>
				{/if}
				{#if server?.render && !isDesktop() && quick.some((b) => b !== "png")}
					<label
						class="switch server"
						title="ZIP and PDF exports are rendered by the yoshida server this editor comes from, instead of in {hostWord()}. The project files are uploaded, the server renders with all its CPU cores and the result is downloaded; the progress window shows each step. PNG always renders here."
					>
						<input type="checkbox" role="switch" bind:checked={useServer} />
						<Icon name="cloud" />
						<span class="lbl">Render on server</span>
					</label>
				{/if}
			</span>
			{#if sync.link}
				<span
					class="folder-chip"
					class:warn={!!sync.notice}
					data-testid="folder-chip"
					title="Linked to the folder {sync.link.name}: changes are written there as you make them, and changes made outside the editor are offered for reload"
				>
					<Icon name={sync.notice ? "alert" : "folder"} />
					<span class="text"
						>{sync.link.name} · {sync.notice
							? "needs attention"
							: sync.writing || sync.dirty.size
								? "writing…"
								: "in sync"}</span
					>
				</span>
			{/if}
			<button
				class="fn-btn"
				onclick={() =>
					functionsRef.open ? closeFunctions() : openFunctions()}
				aria-pressed={functionsRef.open}
				title="Function reference: every function with a short example (F1)"
				><span class="fn-mark" aria-hidden="true">ƒ</span> <span class="lbl">Functions</span></button
			>
			<button
				class="fn-btn"
				onclick={openPrivacy}
				aria-pressed={telemetry.settingsOpen}
				data-testid="privacy-button"
				title="Privacy and usage statistics: what is counted on the server that hosts this editor, and what {hostWord()} sent"
				><Icon name="lock" /> <span class="lbl">Privacy</span></button
			>
			<ThemeToggle />
			<button
				class="fn-btn icon-btn"
				onclick={() => (settingsWindow.open ? closeSettings() : openSettings())}
				aria-pressed={settingsWindow.open}
				aria-label="Settings"
				data-testid="settings-button"
				title="Settings: yours and the project's (Ctrl+,)"><Icon name="settings" /></button
			>
		</header>

		<!-- Design: today's whole editor. Kept in place (not unmounted) while
		     another stage covers it, so nothing is lost or re-laid out. -->
		<div class="design-stage" inert={project.stage !== "design"}>
		{#if mode === "build"}
			<aside class="left" data-testid="nav-panel">
				<div class="tabs tabbar" role="tablist">
					<button
						role="tab"
						aria-selected={leftTab === "layers"}
						class:active={leftTab === "layers"}
						onclick={() => (leftTab = "layers")}>Layers</button
					>
					<button
						role="tab"
						aria-selected={leftTab === "params"}
						class:active={leftTab === "params"}
						onclick={() => (leftTab = "params")}>Params</button
					>
					<button
						role="tab"
						aria-selected={leftTab === "card"}
						class:active={leftTab === "card"}
						onclick={() => (leftTab = "card")}>Card data</button
					>
					<button
						role="tab"
						aria-selected={leftTab === "files"}
						class:active={leftTab === "files"}
						onclick={() => (leftTab = "files")}
						title="Project files: images, fonts, designs and card data"
						>Files</button
					>
				</div>
				{#if editingComponent && leftTab !== "files" && doc && (componentHosts.length || (editingInfo && !editingInfo.ok))}
					<ComponentHost
						name={currentSet?.design_name ?? componentLabel(editingComponent)}
						ok={!!editingInfo?.ok}
						hosts={componentHosts.map((h) => ({
							value: h.name,
							label: setLabel(h, sets),
							detail: `${h.cards.length} card${h.cards.length === 1 ? "" : "s"} · ${h.design}`,
						}))}
						host={inHost ? project.host : ""}
						hostLabel={project.hostSet ? setLabel(project.hostSet, sets) : ""}
						{borrowed}
						{missing}
						showValue={borrowedValue}
						onhost={pickHost}
						onback={inHost ? backToHost : null}
						onparam={(b) => {
							const decl = paramFromHost(b);
							if (decl) addComponentParam(b.name, decl);
						}}
						onaddparam={(name, type) =>
							addComponentParam(name, { type, default: paramDefaults[type] ?? "" })}
						onjump={showMissing}
					/>
				{/if}
				{#if leftTab === "files"}
					{@render filesPanel()}
				{:else if !doc}
					<p class="muted pad">
						{#if parsed.error}The design file has a syntax error ({parsed.error}).
							<button onclick={openJson}>Fix it in JSON</button
							>{:else}No design in this project.{/if}
					</p>
				{:else if leftTab === "layers"}
					<div class="fill">
						<LayerTree
							layers={childrenOf(doc)}
							selected={project.selectedLayers}
							{locked}
							problems={layerProblems}
							onselect={(ids) => (project.selectedLayers = ids)}
							onvisible={toggleVisible}
							onlock={toggleLock}
							onmove={moveInTree}
							oncontext={layerMenu}
							reveal={layerReveal}
						/>
					</div>
				{:else if leftTab === "params"}
					<ParamsPanel
						{doc}
						{imageFiles}
						upload={uploadImage}
						{diagnostics}
						designFile={designPath ?? ""}
						{editDoc}
						onrename={renameParamEverywhere}
						cards={designCards}
						onrenameoption={renameOptionEverywhere}
						onrenameitemoption={renameItemOptionEverywhere}
						focus={paramFocus}
					/>
				{:else}
					{@render cardPane(true)}
				{/if}
			</aside>
			<div class="split-l" data-testid="nav-splitter">
				<PanelSplit panel={panels.left} label="Left panel width" />
			</div>

			<main class="center">
				<div class="toolbar" data-testid="design-toolbar">
					<span class="adds">
						<span
							class="btn-group group"
							role="group"
							aria-label="Add layer"
						>
							<span class="group-cap" aria-hidden="true"
								><Icon name="plus" /> Add</span
							>
							{#each layerTypes as t}
								{@const ic = layerIcon(t)}
								<button
									disabled={!doc}
									onclick={() => addLayer(t)}
									aria-label="Add a {t} layer"
									title="Add a {t} layer"
									>{#if ic}<Icon name={ic} />{/if}<span
										class="lbl"
										aria-hidden="true">{typeLabels[t]}</span
									></button
								>
							{/each}
							<button
								class="add-component"
								disabled={!doc}
								onclick={(e) => {
									const b = e.currentTarget.getBoundingClientRect();
									componentMenu(b.left, b.bottom + 4);
								}}
								aria-label="Include a component"
								title="Include a component: layers shared between designs"
								><Icon name="component" /><span
									class="lbl"
									aria-hidden="true">Component</span
								></button
							>
						</span>
					</span>
					<span class="sep"></span>
					{@render previewBar()}
				</div>
				<Stage
					{image}
					size={imageSize}
					sprite={dragSprite}
					onview={(v) => (stageShown = v)}
					onbox={(b) => (stageBox = b)}
					{layout}
					selected={project.selectedLayers}
					handles={handlesFor}
					{locked}
					{stale}
					staleNote={project.status}
					interactive={!!doc}
					onselect={(ids) => (project.selectedLayers = ids)}
					ongesture={onGesture}
					pick={pickOnCanvas}
					oncontext={layerMenu}
					pins={review.pins}
					pinning={!!review.pinTarget}
					onpin={review.placePin}
					onpinselect={(id) => (review.active = id)}
					focus={hostFocus}
				/>
				{#if loading}
					<div class="loading" role="status" aria-live="polite">
						<span class="spinner" aria-hidden="true"></span>
						<strong>Opening {loading.name}…</strong>
						<span class="muted"
							>Step {loading.step + 1} of {loadSteps.length}: {loading.label}</span
						>
						<span
							class="loadbar"
							role="progressbar"
							aria-valuemin="0"
							aria-valuemax={loadSteps.length}
							aria-valuenow={loading.step}
							><span
								style:width="{((loading.step + 0.5) / loadSteps.length) * 100}%"
							></span></span
						>
					</div>
				{/if}
				{#if switching && !loading}
					<div class="switching" role="status" aria-live="polite">
						<div class="switch-card">
							<span class="spinner" aria-hidden="true"></span>
							<span>Loading <b>{switching}</b>…</span>
						</div>
					</div>
				{:else if drawing && !loading}
					<div class="drawing" role="status" aria-live="polite">
						<span class="spinner" aria-hidden="true"></span>Drawing…
					</div>
				{/if}
				<div class="status">
					<span class="status-text">{busy || project.status}</span>
					<button
						class="watch-toggle"
						class:on={watch.open}
						onclick={watch.toggle}
						aria-expanded={watch.open}
						data-testid="watch-toggle"
						title={watch.open
							? "Hide the watched cards (nothing is rendered for them while hidden)"
							: "Show real cards of the set below the canvas: the current one and the ones that test the design hardest"}
						><Icon name={watch.open ? "down" : "up"} /> Watch{#if watch.open && watch.picks.length}<span class="muted">&nbsp;{watch.picks.length}</span>{/if}{#if watchProblems.errors}<span
								class="watch-count failing"
								title="{watchProblems.errors} watched card(s) with errors">{watchProblems.errors}</span
							>{/if}{#if watchProblems.warnings}<span
								class="watch-count"
								title="{watchProblems.warnings} watched card(s) with warnings">{watchProblems.warnings}</span
							>{/if}</button
					>
					<Select
						compact
						caption="Preview"
						label="Preview quality"
						title="How many pixels the preview renders. Sharp on screen matches the zoom; exports always render at full size."
						value={previewQuality}
						options={(
							Object.keys(qualityLabels) as PreviewQuality[]
						).map((q) => ({ value: q, label: qualityLabels[q] }))}
						onchange={(v) => setPreviewQuality(v as PreviewQuality)}
					/>
					<Select
						compact
						caption="Drag"
						label="Drag preview"
						title="What the picture shows while layers are dragged. Live re-renders the whole card at the pointer, so layers above and below and layers that depend on the moved ones are right. Fast keeps the card still and moves only the dragged layers, drawn in their place in the stack; layers that depend on them follow on release. Fast switches to Live automatically for layers inside repeated or effect groups."
						value={dragPreview}
						options={(Object.keys(dragLabels) as DragPreview[]).map((m) => ({
							value: m,
							label: dragLabels[m],
						}))}
						onchange={(v) => setDragPreview(v as DragPreview)}
					/>
				</div>
				{#if watch.open}
					<WatchStrip
						picks={watch.picks}
						thumbs={watch.thumbs}
						current={inHost ? project.hostCard : project.cardIndex}
						height={THUMB_H}
						width={THUMB_W}
						aspect={watchCanvas.w && watchCanvas.h ? watchCanvas.w / watchCanvas.h : 0.7}
						stale={(id, i) => watch.stale(id, i)}
						label={watchLabel}
						note={watchNote}
						onpick={watch.pick}
						onpin={watch.togglePin}
					/>
				{/if}
			</main>

			<div class="split-r">
				<PanelSplit panel={panels.right} label="Right panel width" after />
			</div>
			<aside class="right" data-testid="inspector-panel">
				<div class="tabs tabbar" role="tablist">
					<button
						role="tab"
						aria-selected={rightTab === "inspect"}
						class:active={rightTab === "inspect"}
						onclick={() => setRightTab("inspect")}
						title="The selected layers, or the design when none is selected"
						>{project.selectedLayers.length > 1
							? `${project.selectedLayers.length} layers`
							: project.selectedLayers.length
								? "Layer"
								: "Design"}</button
					>
					<button
						role="tab"
						aria-selected={rightTab === "card"}
						class:active={rightTab === "card"}
						onclick={() => setRightTab("card")}
						data-testid="card-tab"
						title="The current card's data and review, beside the layers"
						>Card{#if rightCardId}<span class="tab-id">{rightCardId}</span>{/if}</button
					>
				</div>
				{#if rightTab === "card"}
					<div class="right-card" data-testid="card-panel">
						{@render cardPane()}
					</div>
				{:else if doc}
					<Inspector
						{doc}
						ids={project.selectedLayers}
						{imageFiles}
						upload={uploadImage}
						{fontFiles}
						{fontFaces}
						{fontLicenses}
						fontText={fontLayer?.text ?? ""}
						onfonts={openFonts}
						onopenfile={openFileInCode}
						{componentUsers}
						ondetach={detachComponent}
						oncreatecomponent={(id) => extractComponent([id])}
						{componentInfo}
						onopencomponent={openComponent}
						component={!!editingComponent}
						host={inHost && project.hostSet ? setLabel(project.hostSet, sets) : ""}
						{diagnostics}
						designFile={designPath ?? ""}
						{editLayer}
						{editDoc}
						rename={renameSelected}
						onalign={align}
						ondistribute={distribute}
						onduplicate={() => duplicateMany(project.selectedLayers)}
						ondelete={() => removeLayers(project.selectedLayers)}
						ongroup={groupSelected}
						onungroup={ungroupSelected}
						onproblems={(id) => (problemFocus = id ?? "")}
						onback={() => (project.selectedLayers = [])}
						{listKeys}
						cardValues={inHost ? project.hostCardInfo?.values : currentCard?.values}
						barcodeInfo={(r) => engine.barcode(r)}
						pictureSize={(path) => {
							const bytes = project.files.get(path);
							return bytes ? pictureSize(bytes) : null;
						}}
						focus={inspectorFocus}
					/>
					<p class="advanced">
						Need something the builder does not cover? <button
							class="link"
							onclick={openJson}>Edit the JSON</button
						>
					</p>
				{/if}
			</aside>
		{:else}
			<aside class="files" data-testid="side-panel">
				<div class="tabs tabbar" role="tablist">
					<button
						role="tab"
						aria-selected={sidePanel === "card"}
						class:active={sidePanel === "card"}
						onclick={() => (sidePanel = "card")}>Card</button
					>
					<button
						role="tab"
						aria-selected={sidePanel === "files"}
						class:active={sidePanel === "files"}
						onclick={() => (sidePanel = "files")}>Files</button
					>
				</div>
				{#if sidePanel === "files"}
					{@render filesPanel()}
				{:else if editingComponent && currentSet}
					{@render componentPreview(editingComponent)}
				{:else if currentSet}
					<CardForm
						params={currentSet.params}
						card={currentCard}
						editable={!!currentSet.cards_file}
						{imageFiles}
						upload={uploadImage}
						onchange={setCard}
						oncreate={createSampleCards}
						createPath={sampleCardsPath}
					/>
				{/if}
			</aside>

			<div class="split-f">
				<PanelSplit panel={panels.files} label="Files panel width" />
			</div>
			<main class="editor-pane">
				<div class="pane-title">{selected ?? "No file"}</div>
				{#if selected && isText(selected)}
					{#await loadEditor()}
						<p class="muted pad">Loading the editor…</p>
					{:then { default: Editor }}
						<Editor
							text={selectedText}
							path={selected}
							session={editorSession}
							diagnostics={fileDiagnostics}
							{jump}
							onchange={(t) => editText(selected!, t)}
						/>
					{/await}
				{:else if imageUrl}
					<div class="image-view">
						<img
							class:vector={isSvg(selected!)}
							src={imageUrl}
							alt={selected}
						/>
					</div>
				{:else if selected && fontFaces[selected]}
					<div
						class="font-view"
						style:font-family={`"${fontFaces[selected]}"`}
					>
						<p class="font-view-name">
							{describeFile(
								selected,
								project.files.get(selected) ?? new Uint8Array(),
							)}
						</p>
						<p class="font-view-glyphs">
							ABCDEFGHIJKLMNOPQRSTUVWXYZ<br />
							abcdefghijklmnopqrstuvwxyz<br />
							0123456789 .,:;!?&amp;@#%()+-=/
						</p>
						{#each [48, 32, 24, 16] as size (size)}
							<p style:font-size={`${size}px`}>{fontSample}</p>
						{/each}
					</div>
				{:else if selected}
					<p class="muted pad">
						Binary file ({project.files.get(selected)?.length ?? 0} bytes).
					</p>
				{/if}
			</main>

			<div class="split-p">
				<PanelSplit panel={panels.preview} label="Preview width" after />
			</div>
			<section class="preview-pane">
				<div class="pane-title row">{@render previewBar()}</div>
				<Stage
					{image}
					size={imageSize}
					onview={(v) => (stageShown = v)}
					onbox={(b) => (stageBox = b)}
					{layout}
					selected={[]}
					handles={() => "none"}
					{locked}
					{stale}
					staleNote={project.status}
					interactive={false}
					onselect={() => {}}
					ongesture={() => {}}
					pins={review.pins}
					pinning={!!review.pinTarget}
					onpin={review.placePin}
					onpinselect={(id) => (review.active = id)}
				/>
				<div class="status">{busy || project.status}</div>
			</section>
		{/if}

		<div class="split-b">
			<PanelSplit panel={bottomPanel} axis="y" label="Problems panel height" after />
		</div>
		<footer class="problems-pane" data-testid="problems-panel">
			<Problems
				{diagnostics}
				onselect={openDiagnostic}
				crumbs={crumbsOf}
				focus={mode === "build" ? focus : null}
				onclearfocus={() => (problemFocus = null)}
				oncheckall={exporter.checkAllCards}
				checkDisabled={!!busy || !currentSet?.ok || !!editingComponent}
				cardCount={currentSet?.cards.length ?? 0}
			/>
		</footer>
		</div>
		{#if project.stage === "data"}
			{#if !DataStage}<p class="muted pad stage-loading">Loading…</p>{:else}
			<DataStage
				{project}
				{review}
				ui={dataUi}
				text={currentText}
				write={(path, text, key) => {
					// A file the change makes goes again on undo.
					const before = project.files.has(path) ? currentText(path) : null;
					history.record(path, before, key ?? "");
					updateFile(path, text, true);
				}}
				undo={() => history.undo()}
				redo={() => history.redo()}
				{goToCard}
				renamed={(set, from, to) => watch.renamePin(set, from, to)}
				{imageFiles}
				upload={uploadImage}
				{image}
				{stale}
				createCards={createSampleCards}
				createPath={sampleCardsPath}
				snapshot={(why) => void backups.take(why)}
			/>
			{/if}
		{:else if project.stage === "project"}
			{#if !ProjectStage}<p class="muted pad stage-loading">Loading…</p>{:else}
			<ProjectStage
				{project}
				{review}
				ui={projectUi}
				text={currentText}
				write={writeSettings}
				undo={() => history.undo()}
				redo={() => history.redo()}
				go={projectGo}
				{backups}
				saved={autosave.projects}
			/>
			{/if}
		{:else if project.stage === "review"}
			{#if !ReviewStage}<p class="muted pad stage-loading">Loading…</p>{:else}
			<ReviewStage
				{project}
				{review}
				ui={reviewUi}
				langs={translateUi}
				checks={projectUi}
				{image}
				canvas={imageSize}
				{stale}
				{exporter}
				exportBusy={!!busy || !!editingComponent}
				{goToCard}
				go={projectGo}
				undo={() => history.undo()}
				redo={() => history.redo()}
			/>
			{/if}
		{:else if project.stage === "translate"}
			{#if !TranslateStage}<p class="muted pad stage-loading">Loading…</p>{:else}
			<TranslateStage
				{project}
				{review}
				ui={translateUi}
				text={currentText}
				write={(path, text, key) => {
					// A file the change makes goes again on undo.
					const before = project.files.has(path) ? currentText(path) : null;
					history.record(path, before, key ?? "");
					updateFile(path, text, true);
				}}
				undo={() => history.undo()}
				redo={() => history.redo()}
				{goToCard}
				go={projectGo}
				{exporter}
				exportBusy={!!busy || !!editingComponent}
				idle={() =>
					drawing === 0 &&
					writing === 0 &&
					!running &&
					timer === undefined &&
					gestureBase === null &&
					!liveRunning &&
					!busy &&
					!switching}
			/>
			{/if}
		{/if}
	</div>
	{#if searchUi.open && project.files.size && SearchWindow}
		<SearchWindow
			ui={searchUi}
			files={project.files}
			go={goSpot}
			apply={replaceInProject}
			linked={sync.link?.name ?? null}
		/>
	{/if}
	{#if translateUi.listOpen && review.languages?.targets.length && LangCheckWindow}
		<LangCheckWindow ui={translateUi} {project} languages={review.languages} show={showLang} />
	{/if}
	{#if jumpOpen}
		<JumpPalette
			items={jumpList}
			onpick={onJump}
			onclose={() => (jumpOpen = false)}
		/>
	{/if}
{/if}

{#if exporter.open}
	<ExportDialog
		initial={exporter.settings}
		project={project.name}
		sets={exporter.planSets}
		current={project.setName}
		card={project.cardIndex}
		languages={review.languages}
		webp={exporter.webpOk}
		webpLossless={exporter.webpLosslessOk}
		canServer={!!server?.render}
		measuring={exporter.measuring}
		sample={exporter.sampleExport}
		bind:useServer
		template={project.outputName}
		ownNames={project.ownNames}
		names={exporter.fileNames}
		onexport={exporter.exportWith}
		onclose={exporter.closeExport}
	/>
{/if}

{#if settingsWindow.open}
	<SettingsWindow
		{project}
		reviewer={review.reviewer}
		text={currentText}
		write={writeSettings}
		go={projectGo}
	/>
{/if}

{#if review.keysOpen}
	<Window
		key="qa-keys"
		title="Card review keys"
		width={380}
		fit
		onclose={() => (review.keysOpen = false)}
	>
		<div class="qa-keys">
			<p class="note">Work when the focus is not in a text field.</p>
			<table>
				<tbody>
					<tr><td><kbd>J</kbd> / <kbd>K</kbd></td><td>Next / previous card</td></tr>
					<tr><td><kbd>]</kbd> / <kbd>[</kbd></td><td>Next / previous set</td></tr>
					<tr><td><kbd>U</kbd></td><td>Next card that needs review</td></tr>
					<tr><td><kbd>A</kbd></td><td>Approve (needs no open comments)</td></tr>
					<tr><td><kbd>N</kbd></td><td>Needs changes</td></tr>
					<tr><td><kbd>X</kbd></td><td>Remove the mark</td></tr>
					<tr><td><kbd>C</kbd></td><td>Write a comment</td></tr>
					<tr><td><kbd>P</kbd></td><td>Pin the selected comment: then click the card</td></tr>
					<tr><td><kbd>O</kbd></td><td>Overview of all comments</td></tr>
					<tr><td><kbd>?</kbd></td><td>This list</td></tr>
					<tr><td><kbd>Esc</kbd></td><td>Cancel pinning, close this window</td></tr>
				</tbody>
			</table>
		</div>
	</Window>
{/if}

{#if review.overviewOpen}
	<Window
		key="qa-overview"
		title="Card review overview"
		width={620}
		height={440}
		onclose={() => (review.overviewOpen = false)}
	>
		<div class="qa-overview">
			{#if !review.rows.length}
				<p class="note">Nothing reviewed yet. Approve a card or write a comment on it.</p>
			{/if}
			{#each review.rows as r (r.set + "/" + r.id)}
				<button
					class="row"
					onclick={() => {
						goToCard(r.set, r.index);
						review.overviewOpen = false;
					}}
				>
					<span class="head"
						><QaBadge status={r.status} text />
						<strong>{r.id}</strong>
						<span class="muted">{r.setLabel}</span></span
					>
					{#each r.entry.comments ?? [] as c, i}
						<span class="c" class:done={c.resolved}
							>{i + 1}. {c.text}
							{#if c.by}<span class="muted">· {c.by}</span>{/if}</span
						>
					{/each}
				</button>
			{/each}
		</div>
	</Window>
{/if}

{#if browsing && currentSet}
	<Window
		key="cards"
		title="Cards of {setLabel(currentSet, sets)} ({currentSet.cards.length})"
		width={860}
		height={560}
		onclose={() => (browsing = false)}
	>
		<CardBrowser
			cards={currentSet.cards}
			params={currentSet.params}
			index={project.cardIndex}
			canRender={currentSet.ok}
			thumb={cardThumb}
			onpick={(i) => {
				project.cardIndex = i;
				cardIdError = "";
				renderPreview();
			}}
		/>
	</Window>
{/if}

{#if fontsTarget && doc}
	{#key fontsTarget}
	<FontsWindow
		files={project.files}
		{doc}
		layer={fontLayer}
		target={fontsTarget}
		onapply={applyFonts}
		onclose={() => (fontsTarget = null)}
	/>
	{/key}
{/if}

{#if componentsOpen}
	<ComponentsWindow
		rows={componentRows}
		current={editingComponent}
		insertBlocker={(p) => {
			if (!doc) return "no design open";
			if (p === editingComponent) return "it is the component being edited";
			const why = includeBlocker(doc, p, readText);
			return why && !freePrefix(doc, p, readText, "x") ? why : "";
		}}
		onedit={(p) => openComponent(p)}
		oninsert={(p) => includeComponent(p, null)}
		onrename={renameComponent}
		onduplicate={duplicateFile}
		ondelete={deleteComponent}
		onshow={showInFiles}
		onnew={newComponentFile}
		onclose={() => (componentsOpen = false)}
	/>
{/if}

{#if telemetry.settingsOpen}
	<TelemetryWindow />
{/if}

{#if server?.telemetry?.enabled && noticeDue() && !telemetry.settingsOpen}
	<TelemetryNotice />
{/if}

{#if functionsRef.open}
	{#key functionsRef.nonce}
		<FunctionsWindow
			query={functionsRef.query}
			userFunctions={designFunctions}
			onclose={closeFunctions}
		/>
	{/key}
{/if}

<DialogHost />
<MenuHost />
<SaveHost />
<ProgressHost />
<TooltipHost />

<style>
	/* Splitters are the 1px lines between the panels (their own grid
	   tracks); the panels draw no border on those sides. */
	.app {
		display: grid;
		grid-template-columns: var(--files-w) 1px minmax(300px, 1fr) 1px var(
				--preview-w
			);
		grid-template-rows: auto minmax(0, 1fr) 1px var(--bottom-h);
		grid-template-areas:
			"top top top top top"
			"files fsplit editor psplit preview"
			"files fsplit bsplit bsplit bsplit"
			"files fsplit problems problems problems";
		/* Fixed to the window, not 100vh tall in the page: whatever makes the
		   page itself scroll, or a web view that keeps an old height after a
		   resize, must not move the editor up and leave a blank below. */
		position: fixed;
		inset: 0;
	}
	.design-stage {
		display: contents;
	}
	.app.build {
		grid-template-columns: var(--left-w) 1px minmax(360px, 1fr) 1px var(
				--right-w
			);
		grid-template-areas:
			"top top top top top"
			"left lsplit center rsplit right"
			"left lsplit bsplit rsplit right"
			"left lsplit problems rsplit right";
	}
	.split-l {
		grid-area: lsplit;
	}
	.split-r {
		grid-area: rsplit;
	}
	.split-f {
		grid-area: fsplit;
	}
	.split-p {
		grid-area: psplit;
	}
	.split-b {
		grid-area: bsplit;
	}
	.split-l,
	.split-r,
	.split-f,
	.split-p,
	.split-b {
		min-width: 0;
		min-height: 0;
	}
	/* Panels are columns, so the Files panel can fill the free height and
	   scroll its tree only. */
	.files,
	.left {
		display: flex;
		flex-direction: column;
	}
	.fill {
		flex: 1 0 auto;
		display: flex;
		flex-direction: column;
	}
	.fill > :global(.tree) {
		flex: 1;
	}
	.list-split {
		height: 6px;
		margin: -2px 0 0;
	}
	.cards-head .mini {
		padding: 1px 8px;
		font-size: 12px;
		display: inline-flex;
		align-items: center;
		gap: 4px;
	}
	.cards-head {
		align-items: center;
	}
	.file-info {
		border-top: 1px solid var(--line);
		padding: 8px 12px 12px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		flex: none;
		background: var(--bg);
	}
	.file-name {
		font-size: 12px;
		word-break: break-all;
	}
	.file-preview {
		max-width: 100%;
		/* Leaves room for the file tree on short windows. */
		max-height: min(180px, 25vh);
		object-fit: contain;
		align-self: center;
		background: repeating-conic-gradient(#ccc 0 25%, #eee 0 50%) 0 0 / 12px
			12px;
	}
	/* An SVG has no pixel size to show it at: it fills the preview area. */
	.file-preview.vector {
		width: 100%;
		height: min(180px, 25vh);
	}
	.font-preview {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 6px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		font-size: 14px;
		line-height: 1.3;
		overflow: hidden;
	}
	.font-preview span {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.font-preview-big {
		font-size: 26px;
	}
	.small {
		font-size: 11px;
	}
	/* Keeps "61 KB" and "used by 3 files" whole when the line wraps. */
	.file-details span {
		white-space: nowrap;
	}
	.mono {
		font-family: var(--mono);
	}
	.row-btns {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.row-btns button {
		font-size: 12px;
		padding: 2px 8px;
	}
	/* One row: with less room the bar drops what it can do without (see the
	   media queries below) and the project's name shortens. */
	.top {
		grid-area: top;
		display: flex;
		align-items: center;
		gap: 6px 8px;
		padding: 6px 12px;
		border-bottom: 1px solid var(--line);
		background: var(--bg-bar);
		min-width: 0;
	}
	.top > button,
	.top .btn-group {
		flex: none;
		white-space: nowrap;
		height: var(--ctl-h);
		box-sizing: border-box;
	}
	.top > button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}
	.history > button {
		width: 32px;
		padding: 0;
	}
	.top > .project-btn {
		flex: 0 1 auto;
		min-width: 70px;
	}
	.brand {
		display: inline-flex;
		align-items: center;
		flex: none;
		color: var(--fg);
	}
	.project-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		max-width: 260px;
		font-weight: 600;
	}
	.project-btn svg {
		width: 10px;
		height: 6px;
		flex: none;
		color: var(--muted);
	}
	.pname {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tag {
		font-size: 10px;
		font-weight: 500;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 0 5px;
		border-radius: 4px;
		background: var(--hover);
		color: var(--muted);
	}
	.fn-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: var(--ctl-h);
		box-sizing: border-box;
		font-size: 12px;
	}
	.fn-btn[aria-pressed="true"] {
		border-color: var(--accent);
		background: var(--sel);
	}
	.fn-mark {
		font: italic 600 14px var(--mono);
		color: var(--accent);
	}
	.folder-chip {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 12px;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		flex: 100 1 0;
		min-width: 18px;
		max-width: fit-content;
	}
	.folder-chip .text {
		max-width: 14em;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.folder-chip.warn {
		color: var(--warn-text);
	}
	.folder-toast {
		position: fixed;
		left: 50%;
		bottom: 40px;
		transform: translateX(-50%);
		z-index: 60;
		display: flex;
		align-items: center;
		gap: 10px;
		max-width: min(92vw, 720px);
		padding: 8px 12px;
		border: 1px solid var(--warn);
		border-radius: 8px;
		background: var(--bg);
		color: var(--fg);
		font-size: 12px;
		box-shadow: 0 6px 24px rgba(0, 0, 0, 0.25);
	}
	.folder-toast .msg {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.folder-toast .actions {
		display: flex;
		gap: 6px;
		flex: none;
	}
	/* The save state and the folder chip take the room that is left (up to
	   their whole text) and shorten first, so they never wrap the top bar. */
	.saved {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 12px;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		flex: 100 1 0;
		min-width: 18px;
		max-width: fit-content;
	}
	.saved .text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.saved .dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: currentColor;
		flex: none;
	}
	.saved.unsaved {
		color: var(--warn-text);
	}
	.saved.error {
		color: var(--err);
	}
	.ver {
		color: var(--muted);
		font-size: 12px;
	}
	/* Marks a preview build; release builds have no channel. */
	.channel {
		margin-left: -4px;
		padding: 1px 5px;
		border-radius: 4px;
		background: var(--err);
		color: var(--on-status);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.06em;
		line-height: 1.4;
		cursor: default;
	}
	.spacer {
		flex: 1;
	}
	/* Below this width the stage tabs would push the top bar onto a second
	   row: the labels of Functions, Privacy and Render on server go (their
	   tooltips and screen readers keep them) and the save state is shorter. */
	@media (max-width: 1600px) {
		.fn-btn .lbl,
		.switch.server .lbl {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
	}
	.files,
	.left {
		overflow: auto;
		min-height: 0;
	}
	.files {
		grid-area: files;
	}
	.left {
		grid-area: left;
	}
	/* Over the preview while a project opens. It fades in after a moment, so
	   a project that opens at once never flashes it. */
	.loading {
		position: absolute;
		inset: 0;
		z-index: 5;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		background: color-mix(in srgb, var(--bg) 82%, transparent);
		opacity: 0;
		animation: load-in 0.2s ease 0.35s forwards;
	}
	.loading .spinner {
		width: 28px;
		height: 28px;
		border: 3px solid var(--line);
		border-top-color: var(--accent);
		border-radius: 50%;
		animation: load-spin 0.8s linear infinite;
	}
	/* A render in flight: a small chip, shown only when it takes a moment. */
	.drawing {
		position: absolute;
		top: 10px;
		right: 10px;
		z-index: 4;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px 10px;
		font-size: 12px;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: color-mix(in srgb, var(--bg) 90%, transparent);
		box-shadow: var(--shadow-pop);
		pointer-events: none;
		opacity: 0;
		animation: load-in 0.2s ease 0.15s forwards;
	}
	/* Switching design: shown at once, over the old card, until the new one is drawn. */
	.switching {
		position: absolute;
		inset: 0;
		z-index: 5;
		display: grid;
		place-items: center;
		background: color-mix(in srgb, var(--bg) 55%, transparent);
		pointer-events: none;
	}
	.switch-card {
		display: flex;
		align-items: center;
		gap: 10px;
		max-width: 80%;
		padding: 10px 16px;
		font-size: 13px;
		border: 1px solid var(--line);
		border-radius: 10px;
		background: var(--bg);
		box-shadow: var(--shadow-pop);
	}
	.switch-card .spinner {
		flex: none;
		width: 16px;
		height: 16px;
		border: 2px solid var(--line);
		border-top-color: var(--accent);
		border-radius: 50%;
		animation: load-spin 0.8s linear infinite;
	}
	.drawing .spinner {
		width: 12px;
		height: 12px;
		border-width: 2px;
		border: 2px solid var(--line);
		border-top-color: var(--accent);
		border-radius: 50%;
		animation: load-spin 0.8s linear infinite;
	}
	.loadbar {
		width: 220px;
		height: 4px;
		border-radius: 2px;
		background: var(--line);
		overflow: hidden;
	}
	.loadbar > span {
		display: block;
		height: 100%;
		background: var(--accent);
		transition: width 0.25s ease;
	}
	@keyframes load-in {
		to {
			opacity: 1;
		}
	}
	@keyframes load-spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.loading .spinner,
		.switch-card .spinner,
		.drawing .spinner {
			animation: none;
		}
		.loading {
			animation-duration: 0.01s;
		}
	}
	.right {
		grid-area: right;
		overflow: auto;
		min-height: 0;
	}
	.right > .tabbar {
		position: sticky;
		top: 0;
		z-index: 3;
		background: var(--bg);
	}
	.tab-id {
		margin-left: 6px;
		font-family: var(--mono);
		font-size: 11px;
		color: var(--muted);
		max-width: 12em;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.center {
		grid-area: center;
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 0;
		min-width: 0;
		overflow: hidden;
		container-type: inline-size;
	}
	/* Toolbars wrap whole groups, never single buttons; the editing
	   switch and undo/redo stay on the right. Same height as the tab
	   strip beside them (.tabbar). */
	.toolbar,
	.pane-title.row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
		min-height: var(--bar-h);
		box-sizing: border-box;
		padding: 6px 10px;
		border-bottom: 1px solid var(--line);
	}
	.adds,
	.pick,
	.edit,
	.exports {
		display: flex;
		gap: 8px;
		align-items: center;
		flex: none;
	}
	.toolbar :global(.btn-group),
	.pane-title.row :global(.btn-group) {
		height: var(--ctl-h);
		box-sizing: border-box;
	}
	.pick {
		gap: 6px;
		flex: 0 1 auto;
		flex-wrap: wrap;
		min-width: 0;
	}
	.edit {
		margin-left: auto;
	}
	.exports {
		gap: 12px;
	}
	/* Every button in a group has the same padding, icon box and gap. */
	.toolbar .group button {
		padding: 0 10px;
		gap: 6px;
	}
	.exports.none {
		display: none;
	}
	.exports .btn-group button {
		padding: 0 11px;
		font-weight: 500;
	}
	.group-cap {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 0 9px 0 8px;
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--muted);
		background: var(--bg-bar);
	}
	/* A narrow stage keeps the layer buttons as icons (names in the tooltip). */
	@container (max-width: 1180px) {
		.toolbar .group .lbl {
			display: none;
		}
		.toolbar .group button {
			padding: 0 8px;
		}
	}
	.sep {
		width: 1px;
		align-self: stretch;
		background: var(--line);
		margin: 0 4px;
	}
	.editor-pane {
		grid-area: editor;
		display: flex;
		flex-direction: column;
		min-height: 0;
		min-width: 0;
	}
	.editor-pane > :global(.editor) {
		flex: 1;
	}
	/* Same height as the tab strips beside it, so the lines under them meet. */
	.pane-title {
		flex: none;
		height: var(--bar-h);
		box-sizing: border-box;
		padding: 0 12px;
		font: 12px/calc(var(--bar-h) - 1px) var(--mono);
		border-bottom: 1px solid var(--line);
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.pane-title.row {
		height: auto;
		font: inherit;
		color: inherit;
		padding: 6px 12px;
		white-space: normal;
		overflow: visible;
	}
	.image-view {
		overflow: auto;
		padding: 12px;
	}
	.image-view img {
		max-width: 100%;
		background: repeating-conic-gradient(#ccc 0 25%, #eee 0 50%) 0 0 / 16px
			16px;
	}
	.image-view img.vector {
		width: 100%;
		max-height: 70vh;
		object-fit: contain;
	}
	.font-view {
		overflow: auto;
		padding: 16px 20px;
		line-height: 1.25;
	}
	.font-view p {
		margin: 0 0 14px;
	}
	.font-view-name {
		font-family: system-ui, sans-serif;
		font-size: 12px;
		color: var(--muted);
	}
	.font-view-glyphs {
		font-size: 28px;
		word-break: break-all;
	}
	.preview-pane {
		grid-area: preview;
		display: flex;
		flex-direction: column;
		min-height: 0;
		min-width: 0;
		overflow: hidden;
	}
	.status {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px 12px;
		font-size: 12px;
		color: var(--muted);
		border-top: 1px solid var(--line);
	}
	.watch-toggle {
		all: unset;
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 22px;
		padding: 0 7px;
		border-radius: 4px;
		cursor: pointer;
		color: var(--muted);
		white-space: nowrap;
	}
	.watch-toggle:hover {
		background: var(--hover);
		color: var(--fg);
	}
	.watch-toggle.on {
		color: var(--fg);
	}
	.watch-toggle:focus-visible {
		outline: 2px solid var(--accent);
	}
	.watch-toggle :global(svg) {
		width: 12px;
		height: 12px;
	}
	.watch-count {
		min-width: 14px;
		padding: 0 3px;
		box-sizing: border-box;
		border-radius: 7px;
		font-size: 10px;
		line-height: 14px;
		text-align: center;
		color: var(--on-warn);
		background: var(--warn);
	}
	.watch-count::before {
		content: "▲ ";
		font-size: 8px;
	}
	.watch-count.failing::before {
		content: "● ";
	}
	.watch-count.failing {
		color: var(--on-status);
		background: var(--err);
	}
	.status-text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.problems-pane {
		grid-area: problems;
		min-height: 0;
	}
	.server :global(svg) {
		color: var(--muted);
	}
	.advanced {
		font-size: 12px;
		color: var(--muted);
		padding: 10px 12px;
		margin: 0;
	}
	.link {
		all: unset;
		color: var(--accent);
		cursor: pointer;
		text-decoration: underline;
	}
	.muted {
		color: var(--muted);
	}
	.pad {
		padding: 12px;
	}
	.fatal {
		padding: 24px;
		color: var(--err);
	}
	@media (max-width: 900px) {
		.split-l,
		.split-r,
		.split-f,
		.split-p,
		.split-b {
			display: none;
		}
		.app,
		.app.build {
			/* Stacked panels are taller than the window: the page scrolls. */
			position: static;
			/* minmax(0, …): a wide code line must not widen the page. */
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: auto auto 60vh auto 240px;
			grid-template-areas: "top" "files" "preview" "editor" "problems";
			height: auto;
		}
		.app.build {
			grid-template-areas: "top" "center" "left" "right" "problems";
			grid-template-rows: auto 60vh auto auto 240px;
		}
		/* Another stage fills the window: Design's stacked panels behind it
		   must not make the page as tall as they are. */
		.app.covered {
			height: 100vh;
			overflow: hidden;
			grid-template-rows: auto minmax(0, 1fr) 0 0 0;
		}
		.files,
		.left,
		.right {
			max-height: 50vh;
		}
		/* The Files panel takes its whole share, so its tree has room to
		   scroll between the bar and the footer. */
		.files:has(:global(.browser)),
		.left:has(:global(.browser)) {
			height: 50vh;
		}
		.file-preview {
			max-height: 10vh;
		}
		.file-preview.vector {
			height: 10vh;
		}
		/* Without splitters the stacked panels need their own dividers. */
		.files,
		.left,
		.right,
		.editor-pane,
		.problems-pane {
			border-top: 1px solid var(--line);
		}
	}
	/* "Saved" without where, "EXPORT" as its icon. */
	@media (max-width: 1380px) {
		.saved .more,
		.group-cap .lbl {
			display: none;
		}
		.saved {
			flex: none;
		}
		.group-cap {
			padding: 0 7px;
		}
	}
	@media (max-width: 1100px) {
		.ver,
		.group-cap,
		.switch.server :global(svg),
		.project-btn .tag,
		.top :global(.stages .key) {
			display: none;
		}
		.top {
			gap: 6px;
		}
		.exports {
			gap: 6px;
		}
		.top > .fn-btn,
		.top > :global(.theme),
		.exports .btn-group button {
			padding: 0 7px;
		}
	}
	/* The logo's mark alone. */
	@media (max-width: 1000px) {
		.brand {
			width: 26px;
			overflow: hidden;
		}
	}
	@media (max-width: 860px) {
		.top {
			flex-wrap: wrap;
		}
	}
	.app.dropping {
		outline: 3px dashed var(--accent);
		outline-offset: -3px;
	}
	.cards {
		padding: 8px 12px 4px;
		border-bottom: 1px solid var(--line);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.cards-head {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
	}
	.card-tools {
		display: flex;
		gap: 4px;
	}
	.component-preview p {
		margin: 0;
	}
	.preview-size {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
	}
	.preview-size input {
		width: 72px;
	}
	.card-tools button {
		min-width: 30px;
		min-height: 28px;
	}
	.card-id {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--muted);
	}
	.card-id input {
		flex: 1;
		font-family: var(--mono);
	}
	.err {
		color: var(--err);
		font-size: 12px;
		margin: 0;
	}
	.qa-keys {
		padding: 14px 18px 16px;
	}
	.qa-keys .note {
		margin: 0 0 10px;
	}
	.qa-keys table {
		width: 100%;
		border-collapse: collapse;
		font-size: 13px;
	}
	.qa-keys td {
		padding: 5px 8px;
	}
	.qa-keys td:first-child {
		white-space: nowrap;
		padding-right: 16px;
	}
	.qa-keys kbd {
		border: 1px solid var(--muted);
		border-radius: 3px;
		padding: 0 5px;
	}
	.qa-overview {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px;
		font-size: 13px;
	}
	.qa-overview .row {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		text-align: left;
		padding: 6px 8px;
	}
	.qa-overview .head {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	.qa-overview .c.done {
		text-decoration: line-through;
		color: var(--muted);
	}
</style>
