+++
title = "Testing"
description = "The test suites, what each one covers and how to run a single one."
+++

There are five kinds of checks. CI runs all of them (see [CI and Deployment](@/docs/ci-and-deployment.md)).

## Core: `zig build test`

Unit tests inside the Zig sources: parsers, the formatter, the loader, expressions and rendering.

## Examples

```sh
zig build
./zig-out/bin/yoshida fmt --check examples
./zig-out/bin/yoshida check examples/poker
./zig-out/bin/yoshida render examples/poker --offline --out out/poker
```

The examples must be in canonical format (`yoshida fmt examples/<name>` fixes them), check without errors and render.

## Editor unit tests: `npm run test:unit`

Run in `web/`. These need no browser, only the built WASM modules (`npm run wasm`).

| File | Covers |
| --- | --- |
| `tests/export-plan.mjs` | the export dialog's plan: file names, ZIP or one file, the summary line, stored settings, each design's scale, size and dpi (by scale or by target dpi), the pixel limit, the JPEG dpi |
| `tests/expr-core.mjs` | the expression core: tokens, problems, tree, templates, formatter |
| `tests/expr-edit.mjs` | edits made by the formula panel |
| `tests/expr-rewrite.mjs` | the quick actions on expressions |
| `tests/filetypes.mjs` | file kinds and descriptions in the Files tab |
| `tests/components.mjs` | components in the builder: filling includes in, splitting edits back into files, detached copies |
| `tests/folder.mjs` | linking a project to a folder: finding outside changes, reconnecting, the browser backend on an in-memory folder, the desktop app's native backend over a fake Tauri bridge |
| `tests/fonts.mjs` | font readers and the Google Fonts catalog |
| `tests/hexcolor.mjs` | the hex colour helper against the core's rules |
| `tests/progress-math.mjs` | export progress and time left |
| `tests/project-stage.mjs` | the Project stage: what is still to do per design and set, files and layers and unused assets, edits of `yoshida.json` that keep unknown keys |
| `tests/search.mjs` | search and replace across the project: the core's JSON rules, plain and regex queries, file kinds, byte order marks, CRLF and files that are not UTF-8, refusing a replace that breaks a file (a translation's strings file included) or moves CSV cells, where a match leads |
| `tests/backup.mjs` | snapshots and backups: the bounds, content keys, what a restore changes, backup files with the translations and the browser's data, the backup of all projects |
| `tests/review-stage.mjs` | the Review stage: card statuses, the status, set and problem filters with their counts, stepping through what a filter keeps, the thumbnail grid's rows, the pixel and value diff, which kept approval pictures go (by last use, the latest of a reviewed card staying) |

Run one with the command at the top of the file, for example `node tests/expr-core.mjs`.

## Editor end-to-end tests: `npm run test:ui`

Chromium driven by Playwright against the built editor. `test:ui` (`tests/run-ui.mjs`) runs every `tests/ui*.mjs` file one after another and lists every file that failed at the end; CI runs three groups in parallel with `--shard 1/3`. Run a single file while you work:

```sh
cd web
npx playwright install chromium   # once; npm ci does not download a browser
npm run wasm && npm run examples && npm run build
npx vite preview --port 4173 --strictPort &
node tests/ui-organise.mjs http://localhost:4173/
```

| File | Covers |
| --- | --- |
| `ui.mjs` | the editor in a real browser: loading, editing, saving, reload |
| `ui-organise.mjs` | param groups, the Files tab, the card browser, splitters, list rows |
| `ui-view.mjs` | zoom, pan and keeping the card in view |
| `ui-features.mjs` | repeat groups, design functions, enum lists, PDF export, strokes, preset shapes |
| `ui-hover.mjs` | hover info and go to definition in expression fields |
| `ui-review.mjs` | list fields, tabs, tooltips, export progress, rendering on the server |
| `ui-perf.mjs` | proxy renders and export progress on the board game |
| `ui-expr.mjs` | the expression editor: marks, breadcrumb, wrapping, reformat |
| `ui-paths.mjs` | JSON pointers of the inspector fields |
| `ui-formula.mjs` | the formula editor window |
| `ui-fonts.mjs` | the Fonts window, Google Fonts import, uploads |
| `ui-rename.mjs` | renaming fonts and design functions |
| `ui-files.mjs` | the Files panel layout on a short window |
| `ui-export.mjs` | the quick PNG / ZIP / PDF buttons and the export dialog: keyboard, one card as JPEG at 2x, a design as PNG + JPEG, all designs, vector and image PDF with and without crop marks, 16-bit PNG, WebP, remembered settings, one card as SVG compared with its PNG, a design as SVG, the target dpi and the resolution slider, the resolution limit, designs with and without a dpi |
| `ui-folder.mjs` | linking a project to a folder: writing as you work, outside changes, keeping either version, reconnecting after a reload or a lost permission, unlinking (the folder picker is replaced by a folder in the browser's private file system) |
| `ui-file-types.mjs` | the Files tab: icons per file kind, selected file details, upload target, size column |
| `ui-components.mjs` | components (create, include, edit in place, detach, duplicate) and colour tags |
| `ui-project.mjs` | the Project stage: the to-do overview and its links, card checks in the background (each set keeps its own problems), stats and render cost (a render that draws nothing shows as failed), every setting of `yoshida.json` with undo (also of the change that makes the file), renamed sets and their backs, a manifest left alone when it is broken, has a key twice or is not UTF-8, 100 sets with 2,000 cards |
| `ui-search.mjs` | search and replace across the project: Ctrl+Shift+F and Ctrl+K, CodeMirror's Ctrl+F and the expression field's key left alone, kinds and options, going to a card, layer or line, replace all and selected as one undo step, a refused change, byte order mark and CRLF kept, the snapshot first |
| `ui-backup.mjs` | backups and snapshots: the Backup section, snapshots by hand and before a replace or an import that deletes cards, restore with undo, a backup file with reviews and pictures opened again, the backup of all projects |
| `ui-translate.mjs` | the Translate stage: setting up languages and undoing it, adding (bad codes refused) and removing languages with unknown keys kept, the table (keyboard editing, Delete, undo and redo, a digit edits instead of switching stages), filters by text and status, max_length and fit problems, the fit check, unused strings removed, CSV export and TSV import as one undo step, copy and paste back for a translation tool, PNG export in the language, the review of a card in a language (its own key, stale after a string changes, the source review untouched), a strings file the core cannot read, the language in the address, 2,000 cards with only the rows in view drawn, dark mode |
| `ui-image-source.mjs` | an image's `source` rectangle in the inspector (all four sides written, removed again) and `flip` |
| `ui-review-stage.mjs` | the Review stage: thumbnails with status, filters by status, set and problems, keyboard review, the large view, export, the before/after of a changed card (and the message when no approved picture is kept), the guards of marking and the keys (refused marks, held keys, hidden cards, floating windows, Enter after J), shared ids, broken designs, the kept pictures after needs changes, pruning, failing storage, a slow load and a deleted card, 100 sets with 2,000 cards with only the cards in view drawn |
| `ui-editor-undo.mjs` | the code editor's own undo: never the text of the same path in the project shown before, never a change made from outside |

A failed run writes screenshots to `web/test-results/`; CI uploads them as the `ui-test-results` artifact. When you change an example, update the tests that read it: several look for specific cards, layers and values of the poker and board game examples.

## Website

`cd site && zola build --output-dir ../public` fails on a broken internal link or anchor.
