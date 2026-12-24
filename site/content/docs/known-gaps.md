+++
title = "Known Gaps"
description = "What does not work yet."
+++

What does not work yet, so you do not have to find out the hard way.

## Format

- **Rich text** is limited to bold, italic and inline icons ([`markup`](@/docs/layer-text.md#bold-italic-and-icons-markup)); there are no mixed sizes or colors inside one text layer, and italic needs an italic font.
- **SVG images** are drawn by a small renderer: filters, masks, clip paths, `<use>`, embedded images and text on a path inside an SVG are not supported. Text is drawn with a font the design declares or the default font, never a system font; see [Fonts for SVG text](@/docs/layer-image.md#fonts-for-svg-text).
- **Shared components** ([`include`](@/docs/layer-group.md#shared-components-include)) take values with [`args`](@/docs/layer-group.md#params-and-args-args), but they are not isolated: a component still sees every name of the design that includes it that its own params do not hide, so a typo can find a design param instead of being reported. There is no mode that limits a component to its own params.
- A component's **functions do not see its params**, not even the functions written in the component; pass the value as an argument.
- **Per-card layer overrides** are not in the format; cards change params only. (Single items of a default list can be changed, see [Params](@/docs/params.md#changing-single-items-of-the-default).)
- The **layer limit** is 500 visible layers per card unless it is raised with `YOSHIDA_MAX_LAYERS` ([Limits](@/docs/limits-and-versioning.md#raising-a-limit)); a project cannot raise it from its own files. `yoshida check` finds cards over it. See [Repeat](@/docs/repeat.md#the-layer-limit).
- A layer inside **two nested repeats** cannot be referenced from outside both (error 3005); an index picks one level only. See [Repeat](@/docs/repeat.md#reading-one-iteration).
- **Functions** cannot read layers or loop names (pass them as arguments) and cannot call themselves. See [Constants and functions](@/docs/expressions-constants-and-functions.md).
- A typo in a word compared with an **enum** value inside an expression (`t.kind == 'saef'`) is not reported; card values of enum params and enum item fields are checked.
- **Percentages are always of the canvas**: `%`, `vw` and `vh` inside a group moved with `translate` still refer to the canvas, so a group cannot be laid out in its own percentages.
- Functions **cannot build lists**. There are no `map`, `filter` or `sort`; lists come only from list params and `repeat`. See [List functions](@/docs/expressions-functions-lists.md).

## Drawing

- **Emoji** and color fonts are not drawn; characters without a glyph in the font, the default font and the bundled symbol font are boxes (warning 4003).
- Polygon and path strokes always have **round joins and ends**; there are no miter or bevel joins and no square caps.
- An image [`tint`](@/docs/layer-image.md#tint-and-currentcolor) replaces an SVG's `currentColor` with the tint's colour only (its alpha and `tint_strength` do not apply); an SVG's own `color` attribute is ignored when a tint is set. Without a tint, `currentColor` is drawn grey.
- Text outlines cannot be dashed.
- Gradients are not available for QR code and barcode colors, the `shadow` effect color, the canvas `background` or inline icons in text; a text gradient does not tint its icons.

## Output

- Image PDFs hold the card as an 8-bit image (no 16-bit). For sharper print or zoom, export at a higher resolution (2x to 4x; see [Resolution](@/docs/saving-images-and-privacy.md#resolution)) or as a vector file. [Vector PDFs and SVG files](@/docs/command-line.md#svg) draw the card as vectors, except:
  - A layer with a gradient (a fill, a text `gradient` or a `stroke.gradient`; linear, radial or conic), or an image with `radius`, `clip` or `tint`, is embedded as pixels at the export resolution.
  - A layer or group with a `sharpen`, `detail`, `edge_enhance`, `find_edges`, `blur` or `shadow` [effect](@/docs/effects.md) is embedded as pixels, at the export resolution (the export dialog's **Resolution**, `--scale` or `"scale"`; 2x when not given).
  - Text becomes the outlines of its letters; it cannot be selected, searched or edited in the file.
  - Images are embedded with the pixels they have, and the viewer scales them, so a small image looks as soft (or as blocky, with `"smoothing": "nearest"`) as in the PNG.
- The viewer anti-aliases a vector file, so edges, thin lines and small text differ slightly from the PNG, and a `fade` is a smooth ramp where the PNG has one step per pixel.
- SVG files have no crop marks and no trim box; use a PDF for print. Crop marks are drawn in a white margin; there are no color bars or registration marks.

## Dates and times

- **Named time zones** such as `Europe/Berlin` are not supported. A project has one fixed offset from UTC (`utc_offset`, in hours), and it does not follow daylight saving time. See [Time zone](@/docs/project-layout-and-manifest.md#time-zone).
- **Month and day names are English only**: `MMMM`, `MMM`, `dddd` and `ddd` in `date_fmt` write English names, and there is no locale setting.

## Wishes

Not planned or implemented yet:

- A layer limit set in the project's files (it is set with an environment variable).
- Checking words compared with enum values in expressions.
- Emoji and color font support.
- Miter and bevel line joins.
- Mixed sizes and colors in text.
- A strict mode for components, in which a component sees only its own params, constants and functions.
- **Card merging in the files:** a card file that takes cards from another one (`"import": "cards/extra.cards.json"`, or `yoshida import`), with a rule for cards that have the same id. The editor can [import cards](@/docs/builder-data.md#import) into a set's card file, but the format has no such reference and the command line no import.
- Named time zones and month and day names in other languages.

These are candidates for a later 1.x or 2 format. See [Limits and Versioning](@/docs/limits-and-versioning.md).

## Images

- In the browser, `https://` images only load when the remote server sends CORS headers.
- The server does not download images at all; upload them with the project.
- The CLI downloads images; behind a TLS-intercepting proxy the download can fail. Use `--offline` and local files then.

## Editor

- **Linking a project to a folder** works in Chromium browsers only (Chrome, Edge, Brave, Opera). Firefox and Safari cannot write to a folder from a web page; there the project lives in the browser and in `.yoshida` files. Changes made outside the editor are found by looking at the folder every few seconds and when the window gets focus, not by a file watcher, and the browser may ask again for access to the folder in a new session.
- Layers inside a **rotated group** show unrotated selection boxes on the canvas.
- **Groups have no resize handles**; their size comes from their layers.
- **Repeated layers** are moved as a whole: the offset applies to every iteration. A repeated group with a `translate` is moved by changing the translate.
- **Polygons** rotate around their bounds centre, which moves when points change.
- Children of a group with a **layout** can still be dragged on the canvas, but the layout places them, so the drag has no effect; move them with the layout fields or their order.
- **WebP** from the export dialog uses the browser's encoder: a browser that cannot write WebP gets it only through a yoshida server or the CLI. The dialog checks and says so. (The desktop app on Linux can, with WebKitGTK 2.54.)
- **Import** fills a set that has a card file only, does not remember column mappings, and does not import rows as items of a card's list.
- The **watch strip** shows cards, but there is no "fit across the watched cards", and no check of a whole set in the background while you design.
- **Translation** in the editor: the Design canvas always shows the source language.
- **Review:** there is no sheet view and the grid does not mark what changed in the thumbnails; the before/after needs an approval made in this browser. The overview of all comments (<kbd>O</kbd> in Design) lists the source language only.
- **Very large projects** use a lot of memory: every background worker loads the project on its own, so a project of thousands of cards can take several GB and then draws on fewer workers than **Cores** allows.
- **Layer limit:** the editor has no setting for it. The desktop app's built-in renderer takes `YOSHIDA_MAX_LAYERS` from the environment the app is started in, so an app started from the menu exports with the default limit.
- **Backups** of a project linked to a folder can be saved inside that folder, where they become files of the project.
- **Search** does not look into SVG files.
- **Snapshots** are not part of a backup file, and opening a backup makes a new project instead of restoring into the open one.

See [Builder: Canvas](@/docs/builder-canvas.md).

## Distribution

- The **macOS binaries are unsigned**. `start.sh` clears the quarantine flag; if that is not possible, Gatekeeper may ask once (right-click, Open).
- On **Windows**, only x86_64 is prebuilt. `zig build -Dtarget=aarch64-windows` works from source.

## CLI

- The JPEG or WebP file of a **sheet** is encoded on one thread (each sheet on its own), and in the editor so is its PNG; `yoshida render` and the server compress a PNG sheet on all cores.
- `yoshida migrate` is not implemented (there is only format 1).
- There is no option to pick a design for CSV card data on the command line; list the file in a set of `yoshida.json`. See [Project Layout and Manifest](@/docs/project-layout-and-manifest.md).
