+++
title = "Builder: Project stage"
description = "What is left to do per design and set, the project's size and render cost, and the settings of yoshida.json."
+++

The **Project** stage (key <kbd>1</kbd>) looks at the project as a whole. It has four sections: **Overview**, **Stats**, **Settings** and [**Backup**](@/docs/search-and-backup.md#backups).

## Overview

<img class="only-light" src="../images/editor-project-light.png" alt="The Project stage: every design and set with card counts, review progress and checks" width="1500" height="950">
<img class="only-dark" src="../images/editor-project-dark.png" alt="The Project stage: every design and set with card counts, review progress and checks" width="1500" height="950">

Every design with its sets, grouped and foldable (all at once with the buttons in the column header). Per set it shows:

| Column | What it counts |
| --- | --- |
| **Cards** | Cards of the set |
| **Review** | Approved cards out of all, with a bar for needs changes and changed since approval |
| **Errors**, **Warns** | Problems of the set |
| **Missing** | Card values and design fields that name a file the project does not have |
| **Empty** | Text and image values left empty that are required, or that at least twice as many cards fill as leave empty |
| **Card check** | Whether every card of the set has been evaluated |

A design row adds the problems and missing files of the design itself (fonts, icons, imports, literal image paths, components), and a **Project files** row holds the rest. Click a count, or a line in the detail pane on the right, to go to the place that fixes it: the cards in **Data** with the grid filtered, the card and layer or problem in **Design**, or the cards in **Review**. <kbd>Enter</kbd> or a double-click on a set opens it in Design. **Filter** narrows the list, and **To do only** leaves the sets that have something left to do.

Some problems only show when a card is evaluated, such as text that does not fit. **Check all cards**, or **Check** on one set, does that in the background, on as many cores as **Performance** in the settings allows, and can be stopped. A check made before an edit is marked **out of date**.

## Stats

Files and bytes by kind, the number of designs, sets, cards, params, layers (as written and with components) and components, and the asset files that no other file names (marked **maybe** when a path built in an expression could still use one).

**Measure all** renders a few cards of each design's biggest set twice at full size in this browser and takes the second run, giving a median time per card and an estimate for all its cards. It also shows the most memory the render engine has needed.

## Settings

Every field of [`yoshida.json`](@/docs/project-layout-and-manifest.md): **Name**, **Note**, **File names** (`output_name`, see [File names](@/docs/project-layout-and-manifest.md#file-names)), **UTC offset**, **Find sets** (`discover`), and the sets, which can be added, removed, moved and renamed. A set has its title (a name for people; the name stays the identifier), design, card file and group; unfolding it (or all of them with **Expand all**) shows the canvas overrides, the param defaults (with fields typed by the design's params), its own **File names** and the [sheet and back](@/docs/project-layout-and-manifest.md#sheets-and-backs). **Use this browser's** (in the desktop app **Use this computer's**) under the UTC offset fills in the offset of where you are. Sets that are found by their file names are listed below and can be added to the file.

### The settings window

<kbd>Ctrl</kbd>+<kbd>,</kbd> or the button at the end of the top bar opens it from any stage (also **User settings** and **Project settings** in the jump palette, and **Project settings…** in the project menu); <kbd>Esc</kbd> closes it. Its categories fold.

<img class="only-light" src="../images/editor-settings-light.png" alt="The settings window on its User tab: theme, colour themes, saturation, set lists, quick export buttons and performance" width="754" height="970">
<img class="only-dark" src="../images/editor-settings-dark.png" alt="The settings window on its User tab: theme, colour themes, saturation, set lists, quick export buttons and performance" width="754" height="970">

The **Project** tab has the same fields as this section. The **User** tab is yours, kept in this browser (in the desktop app, on this computer) for every project:

| Category | Settings |
| --- | --- |
| **Appearance** | **Theme**: system, light or dark (the same as the theme button). **Colours**: the colour theme of the whole editor, for errors, warnings, approvals, layer tags and components, file types and code: **Standard**, **Red-green safe** (protanopia and deuteranopia: approved is blue), **Blue-yellow safe** (tritanopia) or **By lightness** (told apart by light and dark alone, for full colour blindness and grey screens). Cards are not affected, and a design file keeps the tag's name whatever it looks like. **Saturation**: low, medium or full, for the accent, layer, file and code colours; error, warning and review colours stay |
| **Set lists** | What lists, pickers and search call a set: its **Title** (the name when it has none), its **Name** or its **Design file** |
| **Top bar** | Which quick export buttons show: **PNG**, **ZIP**, **PDF**, **Export…**, or none |
| **Review** | [Your name](@/docs/qa-review.md#your-name) |
| **Panels and windows** | **Reset layout** |
| **Draft translations** | The service for [draft translations](@/docs/translation.md#drafts-from-a-service): whether Translate offers them (off by default), its address, the model and an API key |
| **Performance** | **Cores**: how many cards are drawn at a time (Review, Translate, the card browser, card checks and exports). **Auto** is one fewer than the computer reports, at most 8 (4 in Safari and in the desktop app on Linux and macOS, where more are often slower); with 1 they take turns with the preview. **Memory**: **Auto** (1 to 2 GB), 512 MB, 1, 2, 4 or 8 GB, a target and not a hard limit for the cards drawn at a time and the pictures kept; large cards then draw fewer at a time. In the [desktop app](@/docs/desktop-app.md) both also limit the threads of exports |
| **Privacy** | **Privacy and usage statistics…** |

Each change is one undo step and keys the editor does not know stay as written. A `yoshida.json` that cannot be read as a JSON object, or that a rewrite would change, is shown read-only with **Open in JSON**.

The stage does not create designs or card files; use the project menu or the Design stage for that.
