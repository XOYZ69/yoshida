+++
title = "Builder"
description = "The visual editor that runs in your browser: its five stages, and how its panels fit together."
+++

The editor works in five **stages**, one tab each in the top bar. All of them show the same project and the same current set, card and layer, so you can switch at any time:

| Key | Stage | For | Page |
| --- | --- | --- | --- |
| <kbd>1</kbd> | **Project** | Every design and set with what is left to do, stats, the settings of `yoshida.json`, backups | [Project stage](@/docs/builder-project.md) |
| <kbd>2</kbd> | **Design** | The visual builder (or the JSON): layers, params, card data, files | this page |
| <kbd>3</kbd> | **Data** | All cards of a set in a grid or one at a time, and card import | [Data stage](@/docs/builder-data.md) |
| <kbd>4</kbd> | **Translate** | The texts of the cards in other languages | [Translation](@/docs/translation.md#in-the-editor) |
| <kbd>5</kbd> | **Review** | Approve cards, see what changed, export | [Card review](@/docs/qa-review.md) |

The number keys work outside text fields; in the card grid, where a digit starts typing into a cell, use <kbd>Alt</kbd>+<kbd>1</kbd> to <kbd>5</kbd>.

## Finding things

<kbd>Ctrl</kbd>+<kbd>K</kbd> opens a jump palette: type to find a design, set, card, component, layer (of the design in view), file or command. Start the query with `#` for cards only, `@` layers, `/` files or `>` commands. <kbd>Enter</kbd> picks; <kbd>Ctrl</kbd>+<kbd>Enter</kbd> opens a design, set or card in the **Data** stage. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> [searches and replaces](@/docs/search-and-backup.md) the text of every file.

The place you are at is part of the page address: the stage, set, card and selected layer, for example `#/design/numbers/AS?layer=index_rank` (a [component in its host](@/docs/builder-components.md) adds `host=`, the Translate stage `lang=`). Reloading the page and the browser's back and forward buttons keep it, and an address can be bookmarked. It names a place in the project you have open; it does not carry the project.

## The Design stage

Design opens in **Builder** view: a visual editor for designs and card data. Everything it does is written back to ordinary project files, so the JSON is always one click away under **Advanced (JSON)**, for anything the builder does not cover (a code editor with JSON highlighting, folding, search, bracket matching and problem markers).

<img class="only-light" src="../images/editor-params-light.png" alt="The editor with the Params tab open" width="1500" height="950">
<img class="only-dark" src="../images/editor-params-dark.png" alt="The editor with the Params tab open" width="1500" height="950">

## Screen layout

| Area | What it is | Page |
| --- | --- | --- |
| Top bar (all stages) | The [project menu](@/docs/saving-images-and-privacy.md#the-project-menu), whether it is saved, the five stage tabs, **Export** as **PNG**, **ZIP** or **PDF** and the **Export…** dialog, **Render on server** (when the server offers it), the folder chip of a linked project, **ƒ** (the function reference, <kbd>F1</kbd>), **Privacy**, the theme, **Settings** (<kbd>Ctrl</kbd>+<kbd>,</kbd>). Which export buttons show is a [user setting](@/docs/builder-project.md#settings) | [Saving, Images and Privacy](@/docs/saving-images-and-privacy.md) |
| Toolbar (Design) | **Add** a layer, pick the **Set** and the **Card**, **Builder / Advanced (JSON)**, undo and redo | below |
| Left panel | **Layers**, **Params**, **Card data**, **Files** tabs | [Layers](@/docs/builder-layers.md), [Params](@/docs/builder-params.md), [Card data](@/docs/builder-card-data.md), [Files](@/docs/builder-files.md) |
| Canvas | The live card with selection, move, resize, rotate; under it the status line and the **watch strip** | [Canvas](@/docs/builder-canvas.md) |
| Right panel | The inspector for the selected layers, or the design settings; the **Card** tab has the current card's fields and review | [Inspector](@/docs/builder-inspector.md), [Card data](@/docs/builder-card-data.md#the-card-tab) |
| Problems panel | Every error, warning and hint, and **Check all cards** | [Problems](@/docs/builder-problems.md) |

The panels of every stage can be resized: drag the line between two of them (in Design: the left panel, the canvas, the right panel and the problems panel; in Advanced view the files, editor and preview columns), or focus it and use the arrow keys (<kbd>Shift</kbd>: bigger steps, <kbd>Home</kbd> / <kbd>End</kbd>: smallest and largest). A double-click or <kbd>Enter</kbd> gives the first size back. Floating windows and the card browser move by their title bar and resize from the corner (floating windows also from their right and bottom edges), and so do dialogs, the export dialog included. Sizes are remembered in the browser (confirm and prompt dialogs start at their own size each time); **Reset layout** in the [settings](@/docs/builder-project.md#settings) gives all of them back.

Where sections or a tree fold (the layer tree, params, card form, inspector, file tree, set lists, project overview and set settings, settings and search results), two small buttons **collapse all** and **expand all**.

## Toolbar

- **Add a layer**: rect, ellipse, text, image, barcode, polygon or path, or **Component** to include one. The new layer is centred and placed above the selected layer.
- **Set** picks the set being edited (a design with its cards), shown in every stage. It works like **Card** beside it: **‹** and **›** step to the previous and next set, the middle shows the position (`2 / 9`) and the name and opens a searchable list. Each row has the set's name (its title; a [user setting](@/docs/builder-project.md#settings) can show the name or the design file instead) over its design and card count, and its tooltip the card file. With several groups (a set's `group` in the manifest, by default its design) the list has foldable headings, sharing the folds of the other set lists; a search also looks into folded groups. The project's [components](@/docs/builder-components.md) are a last group, **Components**, and **‹ ›** step into them. **New design…**, **New component…** and **Manage components…** are at the foot of the list (reached with <kbd>Tab</kbd>).
- **Card** picks the card shown in the preview. The arrows step through the cards; the middle opens a searchable list that stays fast with thousands of cards (the arrow keys move through it). At its bottom, **Browse** opens the [card browser](@/docs/builder-card-data.md#browse).
- **Export** (in the top bar, so it is there in every stage; **Export cards…** in the project menu opens the dialog too): **PNG** exports the card you see; **ZIP** exports all cards of the set as PNG files; **PDF** exports all cards of the set as one PDF, one page per card, with crop marks when the design has a `canvas.bleed`. The pages are drawn as vectors, so shapes and text stay sharp at any zoom and the file is small; the **Export…** dialog can make pages as images instead (see [SVG and vector PDF](@/docs/saving-images-and-privacy.md#svg-and-vector-pdf)).
- **Export…** opens the [export dialog](#export-dialog) for everything else: other formats, other languages, a higher resolution, crop marks, or every design at once. The three quick buttons of the top bar export the source language; those in Translate and Review export the language shown there.
- **Render on server** appears when the editor is served by `yoshida-server` with rendering on. A switch next to the export buttons; switched on, **ZIP** and **PDF** are rendered by the server instead of the browser (see [Server and Docker](@/docs/server-and-docker.md#using-server-rendering-from-the-editor)). **PNG** always renders in the browser.

<img class="only-light" src="../images/editor-set-picker-light.png" alt="The Set picker in the toolbar, with its search field, the grouped sets and the links to make a design or component" width="451" height="321">
<img class="only-dark" src="../images/editor-set-picker-dark.png" alt="The Set picker in the toolbar, with its search field, the grouped sets and the links to make a design or component" width="451" height="321">

Exports of card images, image PDF pages and sheets draw several cards at a time on background workers, as many as the [Performance settings](@/docs/builder-project.md#settings) allow; the files are the same whatever that number is. Vector PDF pages (the **PDF** button's) are drawn one after the other. [Where the files go](@/docs/saving-images-and-privacy.md#where-exported-files-go) depends on the browser or app, and on whether the project is linked to a folder.

While an export or a check runs, a progress window covers the editor (the editor behind it is blurred): the steps, how many cards are done, the time left (from the average time per card so far; for a PDF rendered in the browser it is an estimate from the last export) and an activity log. **Cancel** stops a ZIP export, an export from the dialog, or a server render. When something fails, the window stays open with the reason until you close it.

### Export dialog

**Export…** at the end of the export buttons opens a dialog. **Enter** exports, **Escape** closes it; when a typed value is out of range (a quality above 100, a dpi the designs cannot reach), the first **Enter** puts the nearest one in the field and the next exports. It remembers its settings in this browser. A format's settings show while the format is chosen; the others show what they are for.

<img class="only-light" src="../images/editor-export-light.png" alt="The export dialog with PNG and PDF chosen for the poker number cards, at 600 dpi" width="692" height="693">
<img class="only-dark" src="../images/editor-export-dark.png" alt="The export dialog with PNG and PDF chosen for the poker number cards, at 600 dpi" width="692" height="693">

- **What**: **This card**, **This design** (all its cards) or **All designs** (every design of the project; designs with errors are skipped and named in the dialog). The line below says which card or design, and how many cards. When the design in view has errors, the dialog starts with **All designs**.
- **Languages**, in a project with [languages](@/docs/translation.md): the source, any others, or **All** (also languages added later). The source alone is exported as in a project without languages; with any other choice each language goes into a folder of its own (`en/<set>/<card id>.png`), like `yoshida render --lang`, unless the file names use `{lang}`. A ZIP or a single file in one target language ends in its code (`<project>-<set>-en.zip`). Texts without a string are drawn in the source language.
- **Formats**, one or more:
  - **PNG**: **Bit depth** **8 bit** or **16 bit** per channel (16 bit keeps smooth gradients for print and editing, in files about twice as large; PNG has no 10 bit mode), and **Compression**: **Fast**, **Default** (what the PNG button uses) or **Smallest**. The pixels are the same at every level; only the file size and the time change.
  - **JPEG**: **Quality** 1 to 100 (default 90): the slider moves in steps of 5, the field next to it takes any value. JPEG has no transparency, so transparent parts are shown on the **Background** color (default white). The file is made by yoshida's own encoder, the same file as [`yoshida render --jpg`](@/docs/command-line.md#jpeg-and-webp) with `--quality` and `--background` writes. It carries the dpi of the export (the design's dpi times the scale), so it prints at the design's size.
  - **WebP**: **Quality** 1 to 100 (default 90, a slider and a field like JPEG's). 100 is lossless, the same pixels as the PNG, like `--webp --quality 100`. **Background** is off to start with, so the file keeps the transparency; switched on, transparent parts are shown on its color. WebP files carry no dpi and are at most 16383 pixels on each side. The file is made by the browser's own WebP encoder (yoshida's is left out of the editor to keep it small), so it is not the same file as the command line's. A browser without lossless WebP (Chrome, Edge and WebKitGTK 2.54 have it; the dialog checks) writes near-lossless WebP at 100, not lossless, and the dialog says so under the quality; with **Render on server** the server writes lossless WebP for whole designs. A browser that cannot write WebP at all gets WebP turned off with the reason ("use a yoshida server or the command line"), unless whole designs render on the server.
  - **SVG**: one vector file per card, sharp at any size, with text as letter outlines and the printed size when the design has a `canvas.dpi` (see [Command Line: SVG](@/docs/command-line.md#svg)).
  - **PDF**: one PDF per design, one page per card. **Pages as**: **Vector** (the default: shapes and text stay sharp at any size, and the file is much smaller) or **Image** (each card as an image, like the PNG). The **PDF** button makes vector pages. **Crop marks**: **Auto** (when the design has a `canvas.bleed`, like the PDF button), **On** or **Off**. **Layout**: **A card a page**, or **Print sheets**: the cards side by side on paper pages, to print at home or at a copy shop, like [`yoshida render --pdf --page`](@/docs/command-line.md#print-layout). **Paper** is **A3**, **A4**, **A5**, **A6**, **Letter**, **Legal**, **Tabloid** (each **Portrait** or **Landscape**) or **Custom** (width and height in mm); **Gap** is the room between cards and **Margin** the least room at the edges of the page, in mm. As many cards as fit are centred on the page, and the line next to the settings says the printed size of the cards and how many fit ("Cards print at 63.5 × 88.9 mm, 3 × 3 a page"). Print the PDF at 100 % (actual size), not "fit to page", or the cards come out the wrong size. Crop marks go around the grid at every trim line. **Backs** picks a design whose first card is shown behind every card: after each page of fronts comes a page of backs, placed for the printer's **Duplex** setting (**Flip on long edge** or **Flip on short edge**) so each back lands behind its front. That design then gets no PDF of its own (its PNG and other files are still written). The print layout always renders in this browser.
  - **Sheet**: the cards of a design tiled left to right, top to bottom into one image, a deck image for a tabletop simulator. **Columns** and **Rows** set the grid (10 x 7 to start with, 1 to 100 each). **File** is **PNG** (the default, every pixel kept), **JPEG** or **WebP**: much smaller files, which some simulators load faster, with their own **Quality** (default 90) and **Background**, as for the card formats above. A design with more cards than one sheet holds gets several, `<design>-1.png`, `<design>-2.png` and so on (`.jpg`, `.webp`); every sheet has the full grid, with empty cells transparent in a PNG or WebP sheet and white (or the background) in a JPEG sheet. A sheet can be at most 20000 pixels on each side, a WebP sheet 16383; the dialog says so when the grid or the resolution makes it larger. **Last cell** keeps the bottom-right cell of every sheet, like `--sheet-last`: **A card** (no kept cell), **Empty**, **The back** (a card of another design: pick the design and its card, the first by default) or **One card** of the design (left out of the others). With a kept cell each sheet holds one card less, and a line under the settings says how many. A design used as the back gets no sheets of its own when other designs are exported with it. The grid, the last cell and the back start from the design's [`sheet` and `back`](@/docs/project-layout-and-manifest.md#sheets-and-backs) in `yoshida.json` when it has them. A PNG or JPEG sheet is the same file as [`yoshida render --sheet`](@/docs/command-line.md#sheets) (with `--jpg`) writes; a WebP sheet comes from the browser's encoder, like WebP cards.
- **Resolution**: a slider from **1x** (the design's own size) to **4x** in quarter steps (the arrow keys move a step, **Page Up** and **Page Down** jump to the next whole multiple). For a design with a `canvas.dpi`, the slider's marks show dpi (300, 600, 900 and 1200 for a 300 dpi design) and a field next to it the **dpi** the slider gives. Type a dpi to target it: 600 on a 300 dpi design is 2x, 450 is 1.5x. The field takes the design's own dpi up to four times it and shows that range when a typed dpi is outside. Below, the size in pixels and the printed size, which does not change: PNG and JPEG files carry the dpi, SVG files and PDF pages keep their size. With a `canvas.bleed`, the size inside the bleed (where the card is cut) is shown as the trim size.
  - With only SVG and vector PDF chosen, the resolution folds into one line: they use it only for the parts that stay pixels (layers with a `sharpen`, `detail`, `edge_enhance` or `find_edges` [effect](@/docs/effects.md)). **Change** opens the slider.
  - With **All designs** and designs of different dpi, a line under the slider chooses between **same dpi** and **same scale**. Same dpi gives each design the scale that reaches the dpi (a 400 dpi design at 600 dpi is 1.5x; a design without a `canvas.dpi` stays at 1x). Same scale renders every design at the slider's scale, so their dpi differs. Typing a dpi picks same dpi, moving the slider picks same scale. When the designs come out differently, a table lists the size of each, with the scale and the dpi where they differ; designs that come out the same share a row.
  - A side of an image can be at most 10000 pixels (see [Limits](@/docs/limits-and-versioning.md#limits)). The slider marks the part of its track over the limit, and when a design goes over, the dialog names it, turns **Export** off and offers the highest resolution that fits (**Use 2x, the largest that fits**, or a dpi). SVG and vector PDF have no such limit.

- **File names**: a [template](@/docs/project-layout-and-manifest.md#file-names) such as `{set}_{id}_{lang}` for the names of the files; empty for the default names. The line under it shows the first names it gives, or what is wrong with it (**Export** then waits). A changed template is written to `output_name` in `yoshida.json` when you export (one undo step), so the quick buttons and `yoshida render` use it too. A set with a template of its own (**File names** in the [project settings](@/docs/builder-project.md#settings)) keeps it, and the dialog says which sets do.
- **Save to** says where the files will go; for a project linked to a folder, **Change…** picks [another folder](@/docs/saving-images-and-privacy.md#where-exported-files-go).

One file (one card in one format, or one PDF) is saved as it is. Anything more is one ZIP: by default card images at `<set>/<card id>.<ext>` and PDFs at `<set>.pdf`, named `<project>-<set>.zip` for one set and `<project>.zip` for all of them. A template names the files inside the ZIP (its `/` makes folders there), not the ZIP itself; a file saved on its own takes the last part of its name. The line next to the **Export** button says what will be written, for example "80 files in poker-numbers.zip: 40 PNG, 40 JPEG", or why nothing can be exported yet (no format chosen, a design over the pixel limit).

Under that line and to the right of each format is the estimated size, for example "≈ 48 MB"; hover it for the share of each format. It is worked out from a few cards of the design in view (spread over the design, not just the card shown) that the dialog renders in each chosen format with your settings, half a second after the last change and in the background, so **Export** is never held up; it says "estimating…" until then. The mean of those cards is scaled to each design's pixels and multiplied by its cards (a PDF by its pages, a sheet by the cards on it). It is a guide, usually within about a fifth for PNG, JPEG, WebP and SVG, and can be off by half for PDFs and sheets or for designs whose cards differ a lot. If the cards cannot be rendered it falls back to a guess from the pixel count and says "rough guess".

JPEG files are made by yoshida's own encoder, in the browser; WebP files by the browser's encoder, from the pixels yoshida renders. With **Render on server** on, whole designs are rendered on the server in every format, one request per design, language and format: JPEG and WebP with their quality and background, sheets with their file type (see the [server API](@/docs/server-api.md#post-api-render)). Only the PDF print layout always renders in the browser. **This card** always renders in the browser. When the editor comes from `yoshida-server` with rendering on, the dialog has the **Render on server** switch under **Rendering**; it is the same setting as the switch next to the export buttons, and the line below it says what runs where.

Hovering a button or a field shows what it does in a tooltip drawn like the expression suggestions.

## How edits are written

- The builder changes the parsed design and writes it back with the [canonical formatter](@/docs/formatting-and-schemas.md), so the JSON view always matches.
- Every property field takes a literal or an [expression](@/docs/expressions.md). Number labels can be dragged sideways to scrub the value. The `value` / `expr` switch turns colors and booleans into an expression. The `param` menu binds a field to a param of the right type (`accent`, or `{title}` in text). Colors use a built-in picker (saturation/value square, hue, alpha, hex).
- All dialogs, menus and dropdowns are drawn by the editor in its own light or dark theme; there are no browser `prompt` / `confirm` boxes or native `<select>` lists.
- Canvas moves and resizes keep how a value is written: `120` stays a number, `50%` stays a percentage, `@panel.bounds.top + 60` becomes `@panel.bounds.top + 70`, and any other expression gets `+ 10` appended (in parentheses when needed). Resizing moves the anchor point by the right amount for the layer's `anchor`.
- Fields a layer inherits through [`extends`](@/docs/extends.md) are marked with ↳; editing one adds an override to this layer.
- Renaming a layer updates every `@id` reference and `extends`. Renaming a param updates every layer field and every card file of the design, in one undo step.
- While the design has errors, the last good picture stays on the canvas, dimmed, and the problems show next to the fields they belong to.
- Undo and redo cover builder, card form and text edits. A drag, a scrub or a run of nudges is one step, and a param rename across several files is one step too, as is a [replace across the project](@/docs/search-and-backup.md).

## Pages

- [Project stage](@/docs/builder-project.md): what is left to do, stats, project settings
- [Data stage](@/docs/builder-data.md): the card grid, the record view, import
- [Canvas](@/docs/builder-canvas.md): selecting, moving, resizing, rotating, snapping, zoom and pan, the watch strip
- [Layers](@/docs/builder-layers.md): the layer tree, groups, dividers, the layer menu
- [Inspector](@/docs/builder-inspector.md): fields, align and distribute, design settings
- [Fonts](@/docs/builder-fonts.md): finding, previewing and importing fonts, and their licenses
- [Params](@/docs/builder-params.md): editing params, groups, enum options
- [Components](@/docs/builder-components.md): editing a component on its own, args, the Components window
- [Card data](@/docs/builder-card-data.md): the card list, the form and the Card tab in Design
- [Files](@/docs/builder-files.md): the project's files, uploads, renames
- [Problems](@/docs/builder-problems.md): the problems panel
- [Expression editor](@/docs/builder-expression-editor.md): highlighting, completion, reference
- [Card review](@/docs/qa-review.md): approve cards, see what changed, export
- [Translate stage](@/docs/translation.md#in-the-editor): strings per language
- [Search, replace and backups](@/docs/search-and-backup.md): search and replace in every file, backups, snapshots
- [Shortcuts](@/docs/builder-shortcuts.md)

<img class="only-light" src="../images/editor-project-menu-light.png" alt="The project menu" width="577" height="793">
<img class="only-dark" src="../images/editor-project-menu-dark.png" alt="The project menu" width="577" height="793">
