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
| `tests/barcode-fields.mjs` | the fields a barcode format does not read, as warning 1115 sees them |
| `tests/clip-to.mjs` | renaming a layer that `clip_to` names |
| `tests/component-host.mjs` | a component shown in a host design: where it is drawn, the names it takes, the names it misses, the params those become |
| `tests/data.mjs` | the Data stage: reading and writing card files without losing anything, cell values by type, clipboard ranges, filter and sort |
| `tests/gradient-edit.mjs` | editing gradients and grid columns |
| `tests/import.mjs` | card import: CSV, TSV and JSON, decimal commas, the column mapping, the preview's counts and problems, applying it |
| `tests/jump.mjs` | the jump palette's search |
| `tests/lang.mjs` | translation through the core (WASM): the strings op, check and render in a language |
| `tests/manifest.mjs` | the editor's helpers for `yoshida.json` |
| `tests/picture.mjs` | the pixel size of a picture, for an image's `source` rectangle |
| `tests/place.mjs` | the place in the address bar |
| `tests/polygon-points.mjs` | polygon points made by runs |
| `tests/qa.mjs` | the card review helpers |
| `tests/qa-core.mjs` | the review status of the cards in `src/core/testdata/qa.json`, which `src/core/qa.zig` is tested with too; `--write` updates the file |
| `tests/telemetry.mjs` | the rules of the usage statistics: levels, the notice, request bodies |
| `tests/drafts.mjs` | draft translations with a fake `fetch`: addresses allowed, the request, reading answers, drafts that lose markup, errors without the key, cancel, the marks |
| `tests/translate.mjs` | the Translate stage: the string table, writing strings files, the translators' table |
| `tests/typed-consts.mjs` | typed constants in the builder |
| `tests/watch.mjs` | which cards the watch strip picks |
| `tests/settings.mjs` | the stored user settings, and the colour themes under simulated colour blindness |
| `tests/pool.mjs` | the render workers with made-up workers, and what the Performance settings come to |
| `tests/prepared.mjs` | a PDF or sheet put together from cards drawn by another instance is byte for byte the same; pictures known by name are asked for; a card check in parts finds the same as one of the whole set |

Run one with the command at the top of the file, for example `node tests/expr-core.mjs`. `tests/perf-workers.mjs`, `tests/perf-watch.mjs` and `tests/perf-big.mjs` (the whole editor with a big project of your own) are benchmarks, not part of the suite.

## Editor end-to-end tests: `npm run test:ui`

Chromium driven by Playwright against the built editor. Tests that wait for a download import `tests/downloads.mjs`, which hides the browser's save dialog (automation cannot answer it). `test:ui` (`tests/run-ui.mjs`) runs every `tests/ui*.mjs` file one after another and lists every file that failed at the end; CI runs three groups in parallel with `--shard 1/3`. Run a single file while you work:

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
| `ui-shell.mjs` | the five stage tabs and keys 1 to 5, the place in the address bar (reload, paste, back and forward), the jump palette |
| `ui-data.mjs` | the Data stage: grid editing and keys, copy and paste, sort and filter, the record view, the list editor, keeping unknown keys and CSV columns, 2,000 cards |
| `ui-import.mjs` | card import in the Data stage: mapping, preview, update and delete, one undo step, 5,000 rows |
| `ui-watch.mjs` | the watch strip and the Card tab |
| `ui-review-lang.mjs` | review per language, side by side, and the Set picker |
| `ui-saveto.mjs` | file names and where exports go: a fake desktop bridge, fake browser file dialogs, the plain download |
| `ui-settings.mjs` | the settings window: themes, set lists, quick export buttons, performance |
| `ui-set-list.mjs` | the grouped, foldable set lists |
| `ui-drafts.mjs` | draft translations against a fake service the test starts on `127.0.0.1`: off by default, the settings and the key (in memory, remembered, forgotten for another server), the question before the first use, only missing texts sent and written, one undo step, the marks (accept, edit, undo, reload, backup), refused drafts, cancel, errors |
| `ui-translate-preview.mjs` | the layouts of the Translate preview |
| `ui-panel-fit.mjs` | panels that fit their content without scrolling |
| `ui-component-host.mjs` | a component edited inside a design that includes it |
| `ui-component-params.mjs` | components with params and their args |
| `ui-components-window.mjs` | the Components window |
| `ui-barcode.mjs` | the barcode layer in the builder |
| `ui-gradient-layout.mjs` | the gradient editor and the layout section of the inspector |
| `ui-polygon-runs.mjs` | a polygon with a point run |
| `ui-tabletop.mjs` | path layers, tracking, repeat grids, image tint, gradients and a sheet with a last cell |
| `ui-typed-consts.mjs` | typed constants and path fields |
| `ui-tree-window.mjs` | the layer list of a big design builds only the rows in view |
| `ui-qa.mjs` | card review: marks, comments, pins, keys, overview, filter |
| `ui-sets.mjs` | sets in a new project and **Add set** |
| `ui-switch.mjs` | switching projects right after an edit |
| `ui-left-tab.mjs` | the left tab across Builder and JSON view |
| `ui-place-guards.mjs` | what must not survive opening another project, and keys behind dialogs |
| `ui-telemetry.mjs` | the usage statistics notice, levels and the live view |
| `ui-translate-edge.mjs` | edge cases of the Translate stage |

A failed run writes screenshots to `web/test-results/`; CI uploads them as the `ui-test-results` artifact. When you change an example, update the tests that read it: several look for specific cards, layers and values of the poker and board game examples.

## Website

`cd site && zola build --output-dir ../public` fails on a broken internal link or anchor.
