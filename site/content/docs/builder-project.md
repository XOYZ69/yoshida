+++
title = "Builder: Project stage"
description = "What is left to do per design and set, the project's size and render cost, and the settings of yoshida.json."
+++

The **Project** stage (key <kbd>1</kbd>) looks at the project as a whole. It has four sections: **Overview**, **Stats**, **Settings** and [**Backup**](@/docs/search-and-backup.md#backups).

## Overview

<img class="only-light" src="../images/editor-project-light.png" alt="The Project stage: every design and set with card counts, review progress and checks" width="1500" height="950">
<img class="only-dark" src="../images/editor-project-dark.png" alt="The Project stage: every design and set with card counts, review progress and checks" width="1500" height="950">

Every design with its sets, grouped and foldable. Per set it shows:

| Column | What it counts |
| --- | --- |
| **Cards** | Cards of the set |
| **Review** | Approved cards out of all, with a bar for needs changes and changed since approval |
| **Errors**, **Warns** | Problems of the set |
| **Missing** | Card values and design fields that name a file the project does not have |
| **Empty** | Text and image values left empty that are required, or that at least twice as many cards fill as leave empty |
| **Card check** | Whether every card of the set has been evaluated |

A design row adds the problems and missing files of the design itself (fonts, icons, imports, literal image paths, components), and a **Project files** row holds the rest. Click a count, or a line in the detail pane on the right, to go to the place that fixes it: the cards in **Data** with the grid filtered, the card and layer or problem in **Design**, or the cards in **Review**. <kbd>Enter</kbd> or a double-click on a set opens it in Design. **Filter** narrows the list, and **To do only** leaves the sets that have something left to do.

Some problems only show when a card is evaluated, such as text that does not fit. **Check all cards**, or **Check** on one set, does that in the background, one set at a time, and can be stopped. A check made before an edit is marked **out of date**.

## Stats

Files and bytes by kind, the number of designs, sets, cards, params, layers (as written and with components) and components, and the asset files that no other file names (marked **maybe** when a path built in an expression could still use one).

**Measure all** renders a few cards of each design's biggest set twice at full size in this browser and takes the second run, giving a median time per card and an estimate for all its cards. It also shows the most memory the render engine has needed.

## Settings

Every field of [`yoshida.json`](@/docs/project-layout-and-manifest.md): **Name**, **Note**, **UTC offset**, **Find sets** (`discover`), and the sets, which can be added, removed, moved and renamed. A set has its title (a name for people; the name stays the identifier), design, card file and group; unfolding it shows the canvas overrides, the param defaults (with fields typed by the design's params), the [sheet and back](@/docs/project-layout-and-manifest.md#sheets-and-backs). Sets that are found by their file names are listed below and can be added to the file.

<kbd>Ctrl</kbd>+<kbd>,</kbd> or the button at the end of the top bar opens the settings window from any stage. Its **Project** tab has these same fields. Its **User** tab is yours, kept in this browser for every project: the theme, the saturation and palette of the layer colours (two are safe for colour blindness), what set lists show (title, name or design file), which quick export buttons the top bar has, your name for reviews, and **Reset layout**.

The edge between two panels, and the corner of a window, can be dragged or moved with the arrow keys; a double-click gives the first size back. The sizes are remembered in this browser.

Each change is one undo step and keys the editor does not know stay as written. A `yoshida.json` that cannot be read as a JSON object, or that a rewrite would change, is shown read-only with **Open in JSON**.

The stage does not create designs or card files; use the project menu or the Design stage for that.
