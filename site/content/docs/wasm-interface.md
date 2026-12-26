+++
title = "WASM Interface"
description = "How the editor talks to the WASM core."
+++

The core is built as `yoshida.wasm` (`zig build wasm`, target `wasm32-freestanding`, `ReleaseSmall`) and copied to the editor's `public/` folder. The editor runs it in a Web Worker (`web/src/lib/worker.ts`, wrapped by `web/src/lib/engine.ts`). You can use the module from your own JavaScript too.

## Exports

| Export                                            | Purpose                                                      |
| ------------------------------------------------- | ------------------------------------------------------------ |
| `alloc(len)`, `free(ptr, len)`                    | Allocate and free memory in the module                       |
| `vfs_put(path_ptr, path_len, data_ptr, data_len)` | Put a file into the module's virtual file system             |
| `vfs_remove(path_ptr, path_len)`                  | Remove a file                                                |
| `vfs_clear()`                                     | Remove all files                                             |
| `vfs_stub(path_ptr, path_len)`                    | Name a file without its content, see [Several instances](#several-instances) |
| `vfs_fill(path_ptr, path_len, data_ptr, data_len)` | The content of a file named by `vfs_stub`                   |
| `trim(limit)`                                     | Drop decoded images and filled stubs when together they take more than `limit` bytes; returns 1 when it did |
| `request_input(ptr, len)`                         | Hand bytes from `alloc` to the next request, which frees them |
| `request(ptr, len)`                               | Send a JSON request; returns 0 on success, non-zero on error |
| `result_json_ptr()`, `result_json_len()`          | Read the JSON answer                                         |
| `result_bin_ptr()`, `result_bin_len()`            | Read the binary answer (an image, an SVG or a PDF file)      |

Typical use: put the project files with `vfs_put`, call `request` with a UTF-8 JSON string, read the JSON (and the binary, for renders) from the result pointers.

## Requests

```json
{ "op": "info" }
{ "op": "check" }
{ "op": "render", "set": "name", "card": 0, "date": "2026-10-07",
  "preview": true, "format": "rgba", "layout": true }
{ "op": "svg", "set": "name", "card": 0, "date": "2026-10-07", "scale": 2 }
{ "op": "check_cards", "set": "name", "date": "2026-10-07" }
{ "op": "pdf", "set": "name", "date": "2026-10-07", "crop_marks": false,
  "vector": false }
{ "op": "scope", "set": "name", "path": "/layers/3/fill" }
{ "op": "eval", "set": "name", "card": 0, "date": "2026-10-07",
  "path": "/layers/3/fill", "src": "kind == 'dare' ? c_dare : c_plain" }
{ "op": "look", "set": "name", "card": 0, "date": "2026-10-07" }
{ "op": "strings", "lang": "en" }
{ "op": "names", "files": [{ "set": "name", "card": 0, "ext": "png" }] }
{ "op": "check_langs", "set": "name", "card": 0, "langs": ["en"], "date": "2026-10-07" }
```

### `info`

Returns `{ "version": "0.11.0", "format": 1, "channel": "" }`. `channel` is `"dev"` in a preview build (see [dev builds](@/docs/building-from-source.md#dev-builds)) and empty in a release build; the editor shows it as a red stamp beside the version.

### `check`

Returns `{ "diagnostics": [...], "project": {...}, "components": [...] }`. The project summary lists the sets with their designs, params, cards (a card that sets its own canvas has `"canvas": { "width"?, "height"?, "dpi"?, "bleed"? }` next to its `values`) and layers; it is written by `src/core/api.zig`, which the editor reads. Each set also has `sheet`, its [sheet](@/docs/project-layout-and-manifest.md#sheets-and-backs) in `yoshida.json` as `{ "cols", "rows", "last" }` (`last` is `"none"`, `"blank"`, `"back"` or `"card:ID"`), and `back`, its back card as written (`"SET"` or `"SET:ID"`); both are `null` when the set has none, and the editor's sheet export starts from them. A list param's `item` maps field names to a type name, or to `{ "type", "options", "default" }` for enum fields and fields with a default. Each diagnostic has the shape described in [Diagnostics](@/docs/diagnostics.md#json-shape).

`components` lists every `*.component.json` file of the project, sorted by path:

```json
[{ "path": "components/pill.component.json", "name": "Pill", "ok": true,
   "params": [{ "name": "label", "type": "text", "required": true }],
   "functions": ["half"], "fonts": ["badge"] }]
```

`params` have the shape of a set's params (a param without a default is `"required": true`). `functions` and `fonts` are the names the file defines. `ok` is false when the component has errors on its own, usually because it uses names of the design that includes it; such a component can only be previewed inside a design. The diagnostics of these checks are not in `diagnostics`.

### Components on their own

A set name `component:<path>`, such as `"set": "component:components/pill.component.json"`, shows one component file alone. It works in `render`, `svg`, `scope`, `eval`, `check_cards`, `pdf`, `pdf_page`, `pdf_back` and `sheet_card`. The set has one card, `preview`, and the component's params are its params. The request may add:

```json
"component_preview": { "width": 600, "height": 600, "values": { "label": "Fire", "size": 30 } }
```

| Field | Default | Meaning |
| --- | --- | --- |
| `width`, `height` | `600` | Canvas size in pixels (1 to the canvas limit; other values use the default) |
| `values` | none | Values of the params by name, as in a card of [JSON card data](@/docs/card-data.md); params left out get their defaults. Unknown names are ignored, a wrong value is error 2006 or 2002 |

In this mode `path` of `scope` and `eval` is a JSON Pointer into the component file, and the `layout` of `render` lists the component's layers without the group that includes it (layers of components it includes have `component` set as usual). A file that is not there answers `{ "error": "unknown set" }`.

### `render`

| Field     | Default        | Meaning                                                                            |
| --------- | -------------- | ---------------------------------------------------------------------------------- |
| `set`     | `""`           | Set name (set it: an omitted or unknown name answers `{ "error": "unknown set" }`) |
| `card`    | `0`            | 0-based card index in the set                                                      |
| `date`    | `"1970-01-01"` | Used when `now` is not given: `render.date` is this date, `render.time` is `00:00:00` and `render.now` is that date at midnight UTC. The editor sends today's date |
| `now`     | none | UTC instant `YYYY-MM-DDTHH:MM:SSZ`: `render.now`. `render.date` and `render.time` are it shifted by the offset. Overrides `date`. An invalid value is ignored, so the render falls back to `date` at midnight |
| `utc_offset` | project's | Hours from UTC, -14 to 14, replaces the project's `utc_offset`. Other values are ignored |
| `preview` | `true`         | Missing or undecodable images become a placeholder and a warning                   |
| `format`  | `"rgba"`       | `rgba` (raw 8-bit RGBA for a canvas), `png`, `png16` or `jpg` (a JPEG file, the same as [`yoshida render --jpg`](@/docs/command-line.md#jpeg-and-webp) writes, with the dpi); `page` is a page for `pdf_page` of [another instance](#several-instances) |
| `layout`  | `false`        | Also return the resolved bounds of every layer                                     |
| `scale`   | `1`            | Bitmap pixels per canvas pixel. Below 1 a smaller preview render; above 1 a larger export. Each side of the bitmap must stay within 10000 pixels (else error 5001 and no image). Layout and expressions stay in canvas pixels |
| `compression` | `"default"` | PNG deflate effort: `fast`, `default` or `smallest`. The pixels are the same      |
| `quality` | `90`           | With `jpg`: a whole number from 1 to 100, like `--quality`. Anything else answers `{ "error": ... }` |
| `background` | white       | With `jpg`: the opaque colour (`"#rrggbb"`) under transparent pixels, like `--background`. Anything else answers `{ "error": ... }` |

The answer's JSON is:

```json
{
	"width": 842,
	"height": 1228,
	"canvas_width": 842,
	"canvas_height": 1228,
	"dpi": 300,
	"bleed": 0,
	"diagnostics": [],
	"missing_urls": [],
	"layout": []
}
```

and the binary result holds the pixels or the PNG file. `width` and `height` are the bitmap's size (the canvas of the card, with its own `_width` and `_height` if it has them, times `scale`), `dpi` is `canvas.dpi` times `scale` (0 when the design has none) and `bleed` is `canvas.bleed` times `scale`, in bitmap pixels. `layout` is present only when requested: for each layer and each repeat iteration, the resolved bounds with rotation, pivot, polygon points and the text size after auto-shrink. Layers inside a repeated group appear once per group iteration, with `instance` set to the iteration. The editor draws its selection overlay from it.

### `svg`

The card as an [SVG file](@/docs/command-line.md#svg) (the binary result). `set`, `card`, `date`, `now` and `utc_offset` work as for `render`; missing images are errors, as in an export. `scale` (a number from 1 to 4, default 2, clamped) is the resolution in pixels per canvas pixel of the parts that stay pixels: layers and groups with a `sharpen`, `detail`, `edge_enhance` or `find_edges` effect. The answer's JSON is `{ "width", "height", "diagnostics", "missing_urls" }`, with the canvas size in pixels.

### `check_cards`

Evaluates every card of the set without drawing (like `yoshida check`) and returns `{ "pages": 0, "diagnostics": [...] }`. URL images that are not in the file system are skipped. `"from"` and `"to"` (not included, counted from 0) check only those cards, so a page can split a large set over [several instances](#several-instances): the diagnostics of the parts one after another, without repeats, are those of the whole set.

### `pdf`

Renders every card of the set into one PDF (the binary result) and returns `{ "pages": n, "diagnostics": [...] }`. With `"crop_marks": true`, each page gets a margin with crop marks at the trim line. By default each card is an image on its page, and `"scale"` (default 1) renders the page images that many times larger. With `"vector": true` the pages are drawn as vectors, like the `svg` request, and `scale` works as there. The page size does not change with the scale.

The same PDF can be built one page per request, so the page can show progress and stop between cards (the editor does this): `{ "op": "pdf_begin" }`, then `{ "op": "pdf_page", "set", "card", "date", "now", "crop_marks", "vector", "scale" }` per card (answers `{ "pages", "diagnostics" }`), then `{ "op": "pdf_finish" }` (the PDF as the binary result).

### Sheets

A [deck sheet](@/docs/command-line.md#sheets) is built one card per request: `{ "op": "sheet_begin", "cols": 10, "rows": 7 }` (1 to 100 each), then `{ "op": "sheet_card", "set", "card", "date", "now", "utc_offset", "scale" }` per card, then `{ "op": "sheet_finish" }`, which returns the sheet as a PNG (the binary result) and `{ "cards", "filled", "width", "height" }`. The cell size is the size of the first card placed.

`sheet_finish` takes an optional `"format"`: `"png"` (the default), `"jpg"` (a JPEG file with `quality` and `background` as for `render`, the same as `--sheet --jpg` writes) or `"rgba"` (the raw 8-bit RGBA pixels, straight alpha, `width` x `height`). The module has no WebP encoder, which would make it much larger: the editor asks for `"rgba"` and makes a WebP sheet with the browser's encoder. Another format answers `{ "error": ... }`.

`sheet_card` puts the card into the first free cell, counted left to right, top to bottom from 0. With `"slot": n` (0 to `cols x rows - 1`) it goes into cell `n` instead: that is how the back (a card of another set) or the reserved card of `last` goes into the last cell, `cols x rows - 1`. A slot that already holds a card is an error, and a card without a slot skips the cells that hold one, so no card is drawn over another. A `blank` last cell needs no request. The answer is `{ "cards", "filled", "full", "diagnostics" }`: `cards` counts the cards placed without a slot, `filled` the cells that hold a card, and `full` is true when every cell holds one (a card without a slot is then an error until `sheet_finish`). With a reserved last cell a sheet holds `cols x rows - 1` cards in order; the editor counts them and starts the next sheet itself (`core/sheetplan.zig` has the rules).

### Several instances

An instance runs on one thread. To draw an export on several, as the editor's render workers do (`web/src/lib/pool.ts`), give each instance the project and let them render cards; one instance puts the PDF or the sheet together. The files are the same, byte for byte, as from one instance.

- **PDF pages**: `render` with `"format": "page"` (and `"crop_marks"` as for `pdf_page`; leave it out for a print layout) answers with the page as opaque bytes. Pass them with `request_input` to a `pdf_page` with `"prepared": true` and the same `set` and `card`. With `"vector": true` in both, the page is drawn as vectors, with `"scale"` as for `pdf_page`; for a print layout the `render` takes `"print": true` as well. What pages have in common (glyphs, images, layers that stay pixels) goes into the file once.
- **Sheets**: pass the pixels of a `render` with `"format": "rgba"` with `request_input` to a `sheet_card` with `"prepared": true` and the `width`, `height` and `dpi` of that render.

The diagnostics of the card are in the answer of its `render`.

`vfs_stub` keeps large images out of instances that do not draw them: a `render`, `svg` or `check_cards` that reads such a file lists it in `"missing_files"` (left out when there are none). Add the content with `vfs_fill`, which keeps the loaded project, and send the request again.

### `scope`

What the expression field at `path` (a JSON Pointer into the set's design file, as in diagnostics) can use. The pointer goes on into the component a group includes: `/layers/2/layers/0/text` is the `text` of the first layer of the component that the third layer includes. Fields inside a component list its params under `locals`. A path that is not an expression or template field answers `{ "error": "no expression field at path" }`.

```json
{
	"want": "color",
	"template": false,
	"axis": "none",
	"units": true,
	"builtins": true,
	"layers": true,
	"params": [{ "name": "kind", "type": "text", "kind": "enum", "options": ["start", "dare"] }],
	"consts": [{ "name": "gap", "type": "number" }],
	"functions": [{ "name": "tile_x", "args": [{ "name": "i", "type": "number" }], "ret": "number" }],
	"locals": [{ "name": "t", "type": "list item", "fields": [{ "name": "kind", "type": "text" }] }],
	"layer_refs": [{ "id": "tile", "kind": "rect", "ref": "index" }]
}
```

`want` is the type the field needs (`null` for constants, function bodies and `repeat.each`). `axis` says what `%` means there. `layers` is false where layer references are not allowed. Each layer reference has `ref`: `ok` (`@id` works), `index` (needs `@id[i]`) or `none` (cannot be referenced from this field).

### `eval`

Evaluates `src` in place of the field at `path` while the card is rendered without drawing, so it sees the card's params, repeat names, function arguments and layer positions. The design itself is not changed.

```json
{
	"hits": 1,
	"value": "#C04A3BFF",
	"type": "color",
	"problems": [],
	"trace": ["#C04A3BFF", "dare", "dare", true, "#C04A3BFF", null]
}
```

- `hits` counts how often the card evaluated the field (repeat iterations, function calls and layout passes); 0 when it never did, for example in a hidden layer or an unused constant. The value and trace come from the first evaluation.
- `trace` holds the value of every syntax tree node in pre-order (the node ids of `expr.wasm`'s `parse`), `null` for nodes that were not evaluated, such as the branch not taken.
- `problems` lists parse and type errors of `src` in this field, or the error that stopped the evaluation. Spans are UTF-16 offsets into `src`.

### `look`

`{ "op": "look", "set", "card", "date", "now", "utc_offset" }` renders the card at scale 1 without preview placeholders and returns `{ "look": "<16 hex digits>", "diagnostics": [...] }`, a hash of its pixels: two renders with the same pixels have the same look. `look` is `""` when the card is not drawn. The review can store it in `qa.json` to tell a refactor that draws the same card from a real change.

### `names`

The paths of files below an output folder, as [`output_name`](@/docs/project-layout-and-manifest.md#file-names) and the default names give them. A file is `{ "set", "card", "ext" }` for a card, `{ "set", "ext" }` for a PDF or the only sheet of a set, and with `"sheet": 2` for one of several sheets. `"output_name"` stands in for the project's template (`""` for the default names; a set's own stays), and `"folder": true` puts files in `"lang"` into a folder of that name, like `--lang`. A file with its own `"lang"` is named the same way in that language, so one request names (and checks for equal names) an export in several languages.

Returns `{ "names": ["forge_fire.png"], "custom": [true], "problem": null }`: `custom` says which names come from a template, and `problem` is `{ "message", "hint" }` for a wrong template or two files of one name.

### Languages

In a project with [languages](@/docs/translation.md), every request that draws or evaluates cards (`render`, `svg`, `look`, `check_cards`, `pdf`, `pdf_page`, `pdf_back`, `sheet_card`, `scope`, `eval`) takes `"lang": "en"` and is answered in that language: card texts and text layers come from `lang/en.strings.json`, and the name `lang` is `"en"`. The translated project is made once per language and kept until a file changes. Without `"lang"` the cards are in the source language. A language the project does not have is error 1122 in the diagnostics, and the cards are drawn in the source language. A component on its own (`component:<path>`) gets `lang` but keeps its texts.

`check` with `"lang"` adds a hint [1124] for every text without a string in that language. Without `"lang"` it reads the strings file of every target and reports its problems, with one hint per language for the number of texts without a string.

`{ "op": "check_langs", "set", "card", "langs": ["en", "fr"], "date", "now", "utc_offset" }` evaluates one card in the source language and in each of these without drawing it, and returns `{ "langs": [{ "lang": "en", "diagnostics": [...] }] }`: only the problems the source does not have, among them text drawn much smaller than in the source [3217], as `yoshida check` finds them.

`{ "op": "strings", "lang": "en" }` lists every text the strings file can translate, for a translation view:

```json
{
	"languages": { "source": "de", "targets": ["en", "fr"] },
	"lang": "en",
	"file": "lang/en.strings.json",
	"entries": [
		{ "kind": "card", "file": "cards/drinks.cards.json", "card": "a", "key": "title", "item_key": null,
		  "source": "Apfel", "text": "Apple", "needed": true,
		  "at": { "file": "cards/drinks.cards.json", "path": "/cards/0/title" }, "set": "drinks", "index": 0 },
		{ "kind": "design", "file": "designs/d.design.json", "card": null, "key": "label.text", "item_key": null,
		  "source": "STÄRKE {len(steps)}", "text": null, "needed": true,
		  "at": { "file": "designs/d.design.json", "path": "/layers/1/text" }, "set": "drinks", "index": 1 }
	],
	"diagnostics": []
}
```

- `file`, `card` and `key` are where the string goes in the strings file: `cards` → `file` → `card` → `key`, or `designs` → `file` → `key`. A list item field is keyed by index, `steps.0.name`. `item_key` is the item's key (its first text field), under which a string can be written instead of the index, `steps.Rühren.name`; it is `null` for other texts, for an item without a key, and for a key of digits only (it would read as an index). A string at the index comes first.
- `source` is the text in the source language (for a design text the template as written), `text` the string of the strings file, `null` when it has none.
- `needed` is false for a text without letters (numbers, symbols, only `{…}`), which needs no string.
- `at` is where the source text is written: the card data, or the param's `default` for a card that leaves it out, or the layer's `text`.
- `set` is the set's name, `index` the card (card texts) or the layer (design texts). A design text drawn by several sets is listed once.
- Without `"lang"` (or with the source language) every `text` is `null`. `languages` is `null` in a project without languages; the texts are listed all the same.
- `diagnostics` has the problems of the project and of the strings file, among them strings that match no text [1123].

### `https://` images

The core never downloads anything. Images given as URLs come back in `missing_urls`; the worker fetches them (when the remote server allows CORS), adds them with `vfs_put` **under the URL as the path**, and renders again.

## The expression module

`expr.wasm` (built by the same `zig build wasm` step) holds only the expression parser and printer. It needs no project, so the editor loads it on the main thread and calls it on every keystroke (a parse takes about 0.1 ms). It exports `alloc`, `free`, `request`, `result_ptr` and `result_len`, and answers:

```json
{ "op": "parse", "src": "max(a, 1) * 2", "template": false }
{ "op": "format", "src": "max(a,1)*2", "width": 72 }
{ "op": "catalog" }
```

- `parse` never fails: it returns `tokens` (`[start, end, kind]`), up to 8 `problems` with `code`, `span`, `message` and `hint`, and the syntax tree as `root` (or `holes` for a template). Broken parts become `err` nodes, so the rest of the tree is still there. Every node has an `id` (pre-order), a kind `k` and a `span`.
- `format` returns the canonical text (`{ "text": ... }`) with minimal parentheses and line breaks at `width`, or `"text": null` with the problems when the source does not parse. Number and color literals keep their spelling.
- `catalog` lists the built-in functions with their argument and return types, the built-in names, the fields of each layer kind and the reserved words.

All spans are UTF-16 offsets, the way JavaScript counts string positions.

## Notes

- The module is deterministic: the same files, set, card and date give the same bytes as the CLI and the server, for SVG and vector PDF files too.
- Unknown `op` values answer `{ "error": "unknown op" }`.
