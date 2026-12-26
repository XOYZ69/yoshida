+++
title = "Architecture"
description = "One I/O-free core, three front ends, and how they fit together."
+++

One **I/O-free core** implements the file format and the renderer. Three front ends wrap it. All of them produce the same pixels.

```txt
                 +-----------------------------+
                 |  core (src/core, Zig)       |
                 |  load, check, evaluate,     |
                 |  rasterize, encode PNG      |
                 +--+-----------+-----------+--+
                    |           |           |
              src/cli      src/server   src/wasm
              yoshida      yoshida-     WebAssembly in a
              (native)     server       Web Worker (web/)
                           (native)
```

## The core

The core never touches the disk or the network. Each front end hands it a `project.Vfs` (read a path, list paths): the CLI reads the project folder, the browser and the server keep files in a `MemFs` (an in-memory file system).

```txt
build.zig, build.zig.zon
src/core/        the I/O-free core (module "yoshida")
  root.zig         public API
  json.zig         JSON parser that keeps byte positions (for line:col in diagnostics)
  diag.zig         diagnostics list, text and JSON output, "did you mean" suggestions
  value.zig        values, types, colors
  expr.zig         expression lexer, Pratt parser, type checker, evaluator, templates
  exprprint.zig    canonical printer for expressions (minimal parentheses, line breaking)
  exprjson.zig     JSON views of expressions for editors: tokens, tree, problems, catalog
  exprapi.zig      editor queries about one field: its scope and live values
  design.zig       design loader: params, layers, extends, compile-time checks
  project.zig      virtual file system, manifest, sets, JSON and CSV card data
  render.zig       per-card evaluation (lazy @layer references, cycle detection), drawing
  raster.zig       16-bit premultiplied bitmaps, anti-aliased shapes, images, effects, PNG, JPEG and WebP encoders
  text.zig         stb_truetype fonts, wrapping, alignment, justify, max_lines
  pathdata.zig     SVG path data parser for the path layer
  vector.zig       vector scene: what a card draws as paths, glyphs, images and groups
  svg.zig          SVG writer for a vector scene
  pdf.zig          PDF writer: one page per card, as an image or (pdf_vector.zig) as vectors
  api.zig          JSON project summary and layer layout shared by WASM and server
  sheetplan.zig    which card goes into which cell of a sheet (reserved last cell)
  manifest.zig     the JSON list of written files (--manifest)
  outname.zig      the names of the written files (output_name, --name)
  lang.zig         translation: the languages, strings files and a project drawn in a language
  langfit.zig      text sizes in a language compared with the source language
  limits.zig       the size limits and how a front end raises them
  symbol.zig       what every barcode encoder returns; barcode.zig picks one
  qr.zig, linear.zig, datamatrix.zig, aztec.zig, pdf417.zig (pdf417_table.zig)   the barcode encoders
  svgread.zig      prepares an SVG file (text, patterns) for the SVG image reader
  qa.zig           card review for yoshida check: the hashes and statuses of web/src/lib/qa.ts
  fmt.zig          canonical JSON formatter (yoshida fmt)
  c.zig            bindings and the libc shims the C code needs
  assets/          bundled fonts: Lato (default) and a Noto Sans Symbols 2 subset (symbol fallback), both OFL
src/c/           stb_image, stb_image_write, stb_truetype (public domain / MIT), simplewebp and the libwebp encoder
                 (BSD-3-Clause; libwebp only on native targets), compiled without libc
src/cli/         CLI: main.zig, cards.zig (makes cards on several threads), disk.zig (project files and downloads)
src/ordered.zig  runs jobs on threads and hands out the results in order, within a memory limit
src/crew.zig     threads that share one large job: the PNG of a sheet, compressed in blocks
src/server/      HTTP server and zip writer
src/wasm/        WebAssembly exports: main.zig (yoshida.wasm) and expr.zig (expr.wasm, parser and printer only)
schema/          JSON Schemas for the three file kinds
scripts/         release.sh (cross-compiled bundle) and the start scripts it ships;
                 version.mjs (bump and check the version, see Releases in CI and Deployment);
                 releases-to-zola.py (release pages for the website, run by deploy.yml);
                 wiki-to-zola.py (one-off migration of the former GitHub wiki, kept for reference);
                 gh-labels.sh (creates the repository labels);
                 font-catalog.mjs (rebuilds web/public/fonts/google-fonts.json)
web/             Svelte 5 + Vite + TypeScript editor
desktop/         Tauri 2 shell: the editor in a native window, native folder access, yoshida-server as a sidecar
examples/        the example projects (forge, poker, board game, cocktails, Tabletop Simulator dice)
```

### Pipeline

1. **`project.load`** reads the manifest, finds card files and designs, and loads each design once. Parsing keeps byte positions so every diagnostic has file, line and column.
2. **`design.load`** parses params and layers, resolves `extends`, type-checks every expression against the params and layers it can see, and reports problems with codes (see [Diagnostics](@/docs/diagnostics.md)).
3. **`render.renderCard`** evaluates a card: layer fields are evaluated lazily by dependency so `@layer` references work in any order; cycles are detected. Then it draws.
4. **`raster`** draws anti-aliased shapes, text and images into 16-bit premultiplied bitmaps, applies effects, composites, and encodes PNG (8- or 16-bit). For SVG and vector PDF output, `render.renderVector` records the same drawing as a **`vector`** scene instead, which `svg` and `pdf` write out (see [Rendering Model](@/docs/rendering-model.md#vectors)).

The C code (`stb_image`, `stb_truetype`, `simplewebp`) is compiled freestanding with small libc shims, so the binaries are static and the same code runs in WebAssembly. Notes for contributors: Zig `@min(65535, x)` narrows to `u16`, which overflows in `ReleaseSmall` WebAssembly builds, so cast first.

## Front ends

| Front end | Source | Role |
| --- | --- | --- |
| `yoshida` CLI | `src/cli/main.zig` | `check`, `render`, `fmt`; reads a project folder; downloads `https://` images |
| `yoshida-server` | `src/server/` | Static server for the editor plus `POST /api/render` ([Server API](@/docs/server-api.md)) |
| WebAssembly | `src/wasm/main.zig` | A module with a JSON request interface ([WASM Interface](@/docs/wasm-interface.md)) |
| Web editor | `web/` | Svelte 5 app; runs the module in a Web Worker so the UI never blocks and card data never leaves the browser |
| Desktop app | `desktop/` | The web editor in a Tauri window, with folders on disk (`web/src/lib/folder/native.ts`), saving exports (`web/src/lib/saveto/`) and the server as a sidecar ([Building from Source](@/docs/building-from-source.md#desktop-app)) |

## The web editor

`web/src/` is organised as:

- `App.svelte`: the application shell: the top bar, the Design stage, the other stages (loaded on demand), the keyboard.
- `lib/ui/StageTabs.svelte`, `lib/place.ts`: the five stages and the place (stage, set, card, layer, language) in the address; `lib/jump.ts` and `lib/ui/JumpPalette.svelte`: <kbd>Ctrl</kbd>+<kbd>K</kbd>.
- `lib/watch.ts`, `lib/ui/WatchStrip.svelte`: which cards the watch strip shows, and the strip.
- `lib/components/host.ts`, `lib/components/ComponentHost.svelte`: a component edited inside a design that includes it.
- `lib/qa.ts`: the card review helpers (`qa.json`).
- `lib/engine.ts`, `lib/worker.ts`: talk to the WASM module in a Web Worker; the worker fetches `https://` images the core reports as missing.
- `lib/pool.ts`, `lib/budget.ts`: render workers beside the preview's, each with its own WASM instance, for what can wait (Review proxies, the watch strip, Translate pictures, the card browser, exports, card checks), and how many cores and how much memory they may use. See [Several instances](@/docs/wasm-interface.md#several-instances).
- `lib/saveto/`: where exported files go (the desktop app's commands, the browser's file dialogs, or a download) and what is remembered of it.
- `lib/design.ts`, `lib/cards.ts`, `lib/project.ts`, `lib/paths.ts`: reading and editing designs, card files and project files (renames rewrite references).
- `lib/store.ts`: IndexedDB autosave.
- `lib/state/`: the open project and the place in it (stage, set, card, layer, kept in the address bar), undo, folder sync, autosave, review, export and the watch strip.
- `lib/builder/`: layer tree, stage (canvas overlay), inspector, params panel, fields.
- `lib/data/`: the Data stage (card grid, record view, list editor, card import).
- `lib/projectstage/`: the Project stage (what is still to do per design and set, stats with the render cost per design, the settings of `yoshida.json`).
- `lib/translate/`: the Translate stage (the project's languages, every text beside its string in a language from the core's `strings` op, filters, keyboard editing, the card in both languages with what the language does to it, the CSV/TSV table for translators, copy and paste for a translation tool, export in a language, the review of a card in a language, the language check's list of all languages (`langcheck.ts`, `LangCheckWindow.svelte`); `strings.ts` writes `lang/<code>.strings.json` and refuses files the core cannot read; `drafts.ts` asks a chat completions service for draft translations and refuses those that lose markup, `drafts.svelte.ts` keeps the draft marks and the API key in the browser).
- `lib/review/`: the Review stage (every card as a thumbnail with its review status, filters, keyboard review, export, the before/after of a card changed since its approval; the pictures kept at approval live in this browser's IndexedDB, not in `qa.json`).
- `lib/search/`: search and replace across the project (`find.ts`: matches, replacements, where a match leads; `check.ts`: the core's JSON and CSV rules, so a replace never writes a file the core cannot read; `SearchWindow.svelte`).
- `lib/backup/`: backups and snapshots (`snapshots.ts`: snapshots in IndexedDB, each file content stored once, bounded per project and in bytes; `archive.ts`: backup files with the browser's own data in `.yoshida/editor/`, and the backup of all projects; the Project stage's Backup section).
- `lib/expr/`: the expression editor (highlighting, completion, signature help, reference, breadcrumb, formula panel, rewrites). `core.ts` loads `expr.wasm` on the main thread for tokens, syntax trees and formatting; `live.ts` describes the live values the panel asks the worker for.
- `lib/fonts/`: the Fonts window's data. `sfnt.ts` reads font files, `catalog.ts` the Google Fonts catalog and its downloads, `project.ts` the project's fonts and their licenses.
- `lib/fonts/FontsWindow.svelte`: the [Fonts window](@/docs/builder-fonts.md).
- `lib/components.ts`, `lib/components/ComponentsWindow.svelte`, `lib/builder/ComponentArgs.svelte`: components (include expansion, args, extract), the [Components window](@/docs/builder-components.md) and the inspector's args form.
- `web/public/fonts/google-fonts.json`: the Google Fonts catalog, built by `scripts/font-catalog.mjs`. It is loaded only when the Google Fonts source is opened.
- `lib/ui/`: dialogs, menus, select, color picker, file browser, the Set and Card pickers (`Picker.svelte`, `PickList.svelte`), card browser and card list, splitters.

The editor never parses expressions itself for rendering; it asks the core. The `layout` option of the `render` request returns the resolved bounds of every layer for the canvas overlay.

## Testing

- `zig build test`: unit tests in the core (parsers, formatter, loader, expressions, rendering).
- `npm run test:unit` and `npm run test:ui` in `web/`: unit checks and end-to-end tests in Chromium with Playwright, see [Testing](@/docs/testing.md).
- CI also checks that the examples format, check and render. See [CI and Deployment](@/docs/ci-and-deployment.md).
