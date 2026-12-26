+++
title = "Builder: Data stage"
description = "All cards of a set in a grid or one at a time, with filtering, range editing and import from a spreadsheet."
+++

The **Data** stage (key <kbd>3</kbd>) is for working on the cards themselves. The list on the left picks the set, with its number of cards; the middle shows its cards; on the right is the current card, rendered, with its [review](@/docs/qa-review.md) controls (the picture button in the toolbar hides it). The current card is the same as in the other stages.

Every change is written into the set's card file, JSON or CSV, as an undo step (<kbd>Ctrl</kbd>+<kbd>Z</kbd>). A CSV file keeps its byte order mark, line endings and extra columns, rows that cannot be read stay as written, and keys that no param reads are shown read-only and kept. A set without a card file offers **Create card file**.

<img class="only-light" src="../images/editor-data-light.png" alt="The Data stage: the cards of a set in a grid, with the current card and its review beside it" width="1500" height="950">
<img class="only-dark" src="../images/editor-data-dark.png" alt="The Data stage: the cards of a set in a grid, with the current card and its review beside it" width="1500" height="950">

## Set list

With more than one group (a set's `group` in the [manifest](@/docs/project-layout-and-manifest.md), by default its design), the sets are listed under group headings. A click on a heading folds it, and the buttons above the list fold or unfold all of them; a folded group shows how many sets it has and still lists the picked set. The folds are remembered per project and shared with [Translate](@/docs/translation.md#in-the-editor) and [Review](@/docs/qa-review.md), which use the same list.

A set is called by its `title`, else its name (give titles in the [project settings](@/docs/builder-project.md#settings), or choose names or design files under **User** there). Hover a set for its title, name, design file and card file.

## Grid

One row per card and one column per param, with the row number, the id and the review status in front. Only the rows in view are drawn, so thousands of cards are fine. A value the card does not set is shown as the param's default, and a value that does not fit its param is marked. Column widths can be dragged.

| Keys | Does |
| --- | --- |
| Arrow keys, <kbd>Page Up</kbd> / <kbd>Down</kbd>, <kbd>Home</kbd> / <kbd>End</kbd> | Move (<kbd>Shift</kbd>: select a range, <kbd>Ctrl</kbd>: to the edge) |
| <kbd>Enter</kbd>, <kbd>F2</kbd> or typing | Edit the cell |
| <kbd>Enter</kbd> / <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> while editing | Keep the value and move down / right / left |
| <kbd>Alt</kbd>+<kbd>Enter</kbd> while editing text | A new line |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Set one value on every selected card (also **Set value…**) |
| <kbd>Space</kbd> | Switch a bool cell |
| <kbd>Delete</kbd> / <kbd>Backspace</kbd> | Back to the default |
| <kbd>Ctrl</kbd>+<kbd>C</kbd> / <kbd>X</kbd> / <kbd>V</kbd> | Copy, cut and paste ranges as tab-separated text (to and from spreadsheets) |
| <kbd>Ctrl</kbd>+<kbd>D</kbd> | Fill the top value of the selection down |
| <kbd>Ctrl</kbd>+<kbd>A</kbd> | Select all |
| <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Move the cards in the file |

Enum and image cells complete as you type. A **list** cell opens the [list editor](@/docs/builder-card-data.md#list-params) under the grid (<kbd>Esc</kbd> returns to the grid).

The toolbar adds a card, duplicates and deletes the selected ones, and moves them up and down.

## Filter and sort

- The **filter** field keeps the cards that contain every word. `name:dragon` looks only in the column `name`, `name:` with nothing after it finds the cards that leave it empty, and quotes keep spaces together.
- The **review** list next to it keeps one status, or everything that needs review.
- A click on a column header sorts by it, again reverses, a third time returns to the file's order.

Neither changes the file. To store the order of a sort, press **Apply to file** (with no filter). Cards cannot be moved while a sort or filter is on.

## Record view

**Record** shows one card as a form with the id at the top, and the render beside it. <kbd>J</kbd> / <kbd>K</kbd> go to the next and previous card of the grid's order; <kbd>A</kbd> approves, <kbd>N</kbd> marks needs changes, <kbd>X</kbd> removes the mark and <kbd>C</kbd> writes a comment.

## Import

**Import…**, or a file dropped on the grid, adds or updates cards from:

- a **CSV**, **TSV** or **JSON** file (a yoshida card file or an array of objects),
- or **cells pasted** from a spreadsheet.

A file that is not UTF-8 is read as Windows-1252, and you are told so. Columns are matched to the id and the params by name or label; change any of them, ignore one, or keep an unknown one as a key on the cards. Choose whether rows are **added as new** cards or **update by id** (then whether cards not in the import are kept or deleted, and whether empty cells clear a value or leave it). For numbers there is one **Decimal** setting for the whole import, detected and changeable; a number written the other way is a problem, not a different number.

The preview lists every row as new, changed, same or left out, with problem cells marked and left out, before anything is written. **Import** (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>) is one undo step; an import that deletes cards also keeps a [snapshot](@/docs/search-and-backup.md#snapshots) first.

Import does not fill a set that has no card file (create the file first), does not remember column mappings, and does not import rows as items of one card's list (paste those into the list editor).

<img class="only-light" src="../images/editor-import-light.png" alt="The import preview: columns mapped to params, new and changed cards and a cell with a problem" width="1500" height="950">
<img class="only-dark" src="../images/editor-import-dark.png" alt="The import preview: columns mapped to params, new and changed cards and a cell with a problem" width="1500" height="950">

## Related

[Card Data](@/docs/card-data.md), [Card data in the Design stage](@/docs/builder-card-data.md), [Card review](@/docs/qa-review.md)
