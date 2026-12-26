<script lang="ts">
// Code editor for the Advanced view (CodeMirror 6): JSON highlighting,
// folding, search, bracket matching, problem markers from the core, and
// `jump` to move the cursor to a line and column.

import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import {
	defaultKeymap,
	history,
	historyKeymap,
	indentWithTab,
} from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import {
	bracketMatching,
	foldGutter,
	foldKeymap,
	HighlightStyle,
	indentOnInput,
	syntaxHighlighting,
} from "@codemirror/language";
import {
	type Diagnostic as CmDiagnostic,
	lintGutter,
	setDiagnostics,
} from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension, Transaction } from "@codemirror/state";
import {
	drawSelection,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { onMount } from "svelte";
import type { Diagnostic } from "./engine";
import { searchPanel } from "./searchPanel";

let {
	text,
	path,
	session = 0,
	diagnostics = [],
	jump = null,
	readonly = false,
	onchange,
}: {
	text: string;
	path: string;
	/** Changes when another project is shown: its files get a fresh editor. */
	session?: number | string;
	diagnostics?: Diagnostic[];
	jump?: { line: number; col: number; nonce: number } | null;
	readonly?: boolean;
	onchange: (text: string) => void;
} = $props();

let host: HTMLDivElement | undefined = $state();
let view: EditorView | null = null;
/** The text last given to or reported by the editor, to tell outside changes apart. */
let known = "";

const highlight = HighlightStyle.define([
	{ tag: tags.propertyName, color: "var(--syn-key)" },
	{ tag: tags.string, color: "var(--syn-string)" },
	{ tag: tags.number, color: "var(--syn-number)" },
	{ tag: [tags.bool, tags.null], color: "var(--syn-keyword)" },
	{ tag: tags.punctuation, color: "var(--muted)" },
]);

const searchRoot = ".cm-panel.cm-search.ys-search";
const theme = EditorView.theme({
	"&": {
		height: "100%",
		fontSize: "13px",
		backgroundColor: "var(--bg-code)",
		color: "var(--fg)",
	},
	".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.5" },
	".cm-gutters": {
		backgroundColor: "var(--bg-bar)",
		color: "var(--muted)",
		borderRight: "1px solid var(--line)",
	},
	// Translucent so the selection layer, drawn beneath the text, shows through.
	".cm-activeLine": {
		backgroundColor: "color-mix(in srgb, var(--hover) 55%, transparent)",
	},
	".cm-activeLineGutter": { backgroundColor: "var(--hover)" },
	"&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
		backgroundColor:
			"color-mix(in srgb, var(--accent) 30%, var(--bg-code)) !important",
	},
	".cm-cursor": { borderLeftColor: "var(--fg)" },
	".cm-tooltip": {
		backgroundColor: "var(--bg)",
		color: "var(--fg)",
		border: "1px solid var(--line)",
	},
	// Problems: the lint package's own colours are fixed ones.
	".cm-lintRange-error": {
		backgroundImage: "none",
		textDecoration: "underline wavy var(--err)",
	},
	".cm-lintRange-warning": {
		backgroundImage: "none",
		textDecoration: "underline dashed var(--warn-text)",
	},
	".cm-diagnostic-error": { borderLeftColor: "var(--err)" },
	".cm-diagnostic-warning": { borderLeftColor: "var(--warn)" },
	".cm-lintPoint-error:after": { borderBottomColor: "var(--err)" },
	".cm-lintPoint-warning:after": { borderBottomColor: "var(--warn)" },
	".cm-lint-marker-error, .cm-lint-marker-warning": {
		content: "normal",
		textAlign: "center",
		lineHeight: "1",
	},
	".cm-lint-marker-error": { color: "var(--err)" },
	".cm-lint-marker-warning": { color: "var(--warn-text)" },
	".cm-lint-marker-error:before": { content: "'●'" },
	".cm-lint-marker-warning:before": { content: "'▲'" },
	".cm-panels": { backgroundColor: "var(--bg-bar)", color: "var(--fg)" },
	// The search panel (Ctrl+F), built in searchPanel.ts.
	[searchRoot]: {
		display: "flex",
		flexDirection: "column",
		gap: "6px",
		padding: "6px 8px",
		fontSize: "12px",
		backgroundColor: "var(--bg-bar)",
		color: "var(--fg)",
	},
	[`${searchRoot} .ys-row`]: {
		display: "flex",
		alignItems: "center",
		gap: "6px",
	},
	[`${searchRoot} .ys-field`]: {
		flex: "1",
		minWidth: "0",
		maxWidth: "420px",
		height: "26px",
		boxSizing: "border-box",
		display: "flex",
		alignItems: "center",
		gap: "2px",
		padding: "0 3px 0 8px",
		backgroundColor: "var(--bg)",
		border: "1px solid var(--line)",
		borderRadius: "6px",
	},
	[`${searchRoot} .ys-field:focus-within`]: { borderColor: "var(--accent)" },
	[`${searchRoot} .ys-field.ys-invalid`]: { borderColor: "var(--err)" },
	[`${searchRoot} .ys-input`]: {
		flex: "1",
		minWidth: "0",
		height: "100%",
		margin: "0",
		padding: "0",
		border: "none",
		outline: "none",
		background: "transparent",
		color: "var(--fg)",
		font: "inherit",
		fontSize: "12px",
	},
	[`${searchRoot} .ys-toggles`]: { display: "flex", flex: "none", gap: "2px" },
	[`${searchRoot} .ys-toggle`]: {
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		flex: "none",
		minWidth: "22px",
		height: "20px",
		margin: "0",
		padding: "0 3px",
		border: "none",
		borderRadius: "4px",
		background: "transparent",
		color: "var(--muted)",
		cursor: "pointer",
		font: "inherit",
		fontSize: "12px",
		fontWeight: "600",
		lineHeight: "1",
	},
	[`${searchRoot} .ys-toggle-word`]: {
		textDecoration: "underline",
		textUnderlineOffset: "2px",
	},
	[`${searchRoot} .ys-toggle:hover`]: {
		background: "var(--hover)",
		color: "var(--fg)",
	},
	[`${searchRoot} .ys-toggle[aria-pressed="true"]`]: {
		background: "color-mix(in srgb, var(--accent) 16%, transparent)",
		color: "var(--accent)",
	},
	[`${searchRoot} .ys-btn`]: {
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		flex: "none",
		width: "24px",
		height: "24px",
		margin: "0",
		padding: "0",
		border: "none",
		borderRadius: "4px",
		background: "transparent",
		color: "var(--muted)",
		cursor: "pointer",
	},
	[`${searchRoot} .ys-btn:hover`]: {
		background: "var(--hover)",
		color: "var(--fg)",
	},
	[`${searchRoot} .ys-count`]: {
		flex: "none",
		minWidth: "3.5em",
		textAlign: "center",
		whiteSpace: "nowrap",
		fontVariantNumeric: "tabular-nums",
		color: "var(--muted)",
	},
});

function language(p: string): Extension[] {
	return p.endsWith(".json") ? [json()] : [];
}

function makeState(doc: string) {
	return EditorState.create({
		doc,
		extensions: [
			lineNumbers(),
			EditorView.lineWrapping,
			foldGutter(),
			lintGutter(),
			highlightActiveLineGutter(),
			highlightActiveLine(),
			drawSelection(),
			history(),
			indentOnInput(),
			bracketMatching(),
			closeBrackets(),
			highlightSelectionMatches(),
			syntaxHighlighting(highlight),
			keymap.of([
				...closeBracketsKeymap,
				...defaultKeymap,
				...searchKeymap,
				...historyKeymap,
				...foldKeymap,
				indentWithTab,
			]),
			EditorState.tabSize.of(2),
			EditorState.readOnly.of(readonly),
			theme,
			searchPanel(),
			language(path),
			EditorView.updateListener.of((u) => {
				if (!u.docChanged || outside) return;
				known = u.state.doc.toString();
				onchange(known);
			}),
		],
	});
}

onMount(() => {
	known = text;
	view = new EditorView({ state: makeState(text), parent: host! });
	return () => view?.destroy();
});

/** A change from outside is being shown (not typed). */
let outside = false;

// A different file, or the same path in another project: fresh state (own
// undo history and language), so Ctrl+Z never brings back another file's text.
let shown = "";
$effect(() => {
	const key = `${session}\u0000${path}`;
	if (!view || key === shown) return;
	if (shown) {
		known = text;
		view.setState(makeState(text));
	}
	shown = key;
});

// The same file changed from outside (builder, card form, undo): replace
// the text but keep the editor. Only the part that differs is replaced, and
// not as a step of the editor's own undo history: that is the app's (Ctrl+Z
// outside the editor), and undoing it here would write it back as an edit.
$effect(() => {
	const t = text;
	if (!view || t === known) return;
	known = t;
	// Not an edit: writing it back would put the text of another project's
	// file (or nothing, for a file that is gone) into this one.
	outside = true;
	try {
		view.dispatch({
			changes: difference(view.state.doc.toString(), t),
			annotations: Transaction.addToHistory.of(false),
		});
	} finally {
		outside = false;
	}
});

/** The one change that turns `a` into `b`: what lies between their common start and end. */
function difference(a: string, b: string) {
	let from = 0;
	const short = Math.min(a.length, b.length);
	while (from < short && a.charCodeAt(from) === b.charCodeAt(from)) from++;
	let end = 0;
	while (
		end < short - from &&
		a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)
	)
		end++;
	return { from, to: a.length - end, insert: b.slice(from, b.length - end) };
}

function offset(line: number, col: number) {
	const doc = view!.state.doc;
	const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
	return Math.min(l.to, l.from + Math.max(0, col - 1));
}

$effect(() => {
	const ds = diagnostics;
	void text;
	if (!view) return;
	const out: CmDiagnostic[] = [];
	for (const d of ds) {
		if (!d.line) continue;
		const from = offset(d.line, d.col);
		const lineEnd = view.state.doc.lineAt(from).to;
		out.push({
			from,
			to: Math.max(from + 1, Math.min(lineEnd, from + 60)),
			severity: d.severity === "hint" ? "info" : d.severity,
			message: `${d.code}: ${d.message}${d.hint ? `\n${d.hint}` : ""}`,
		});
	}
	view.dispatch(setDiagnostics(view.state, out));
});

$effect(() => {
	if (!jump || !view) return;
	const pos = offset(jump.line, jump.col);
	view.dispatch({
		selection: { anchor: pos },
		effects: EditorView.scrollIntoView(pos, { y: "center" }),
	});
	view.focus();
});
</script>

<div class="editor" bind:this={host}></div>

<style>
  .editor {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .editor :global(.cm-editor) {
    height: 100%;
  }
  .editor :global(.cm-editor.cm-focused) {
    outline: none;
  }
</style>
