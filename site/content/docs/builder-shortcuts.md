+++
title = "Builder: Shortcuts"
description = "Keyboard shortcuts for the editor."
+++

On macOS use <kbd>Cmd</kbd> where the tables say <kbd>Ctrl</kbd>. Single-key shortcuts work when the focus is not in a text field.

## Everywhere

| Keys | Does |
| --- | --- |
| <kbd>1</kbd> to <kbd>5</kbd> | Project, Design, Data, Translate, Review (in the card grid: <kbd>Alt</kbd>+<kbd>1</kbd> to <kbd>5</kbd>) |
| <kbd>Ctrl</kbd>+<kbd>,</kbd> | The [settings](@/docs/builder-project.md#settings), yours and the project's |
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | [Jump](@/docs/builder.md#finding-things) to a design, set, card, component, layer, file or command |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> | [Search and replace in the whole project](@/docs/search-and-backup.md) (in an expression field: format the expression) |
| <kbd>Ctrl</kbd>+<kbd>Z</kbd> | Undo |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> or <kbd>Ctrl</kbd>+<kbd>Y</kbd> | Redo |
| <kbd>F1</kbd> | The function reference |
| Arrow keys on a focused panel edge or window corner | Resize (<kbd>Shift</kbd>: bigger steps; on an edge <kbd>Home</kbd> / <kbd>End</kbd>: smallest, largest); <kbd>Enter</kbd> or a double-click: the first size |
| <kbd>Esc</kbd> | Close the window in front, one at a time |

## Design stage

Shortcuts that edit layers work in Builder view.

| Keys | Does |
| --- | --- |
| <kbd>Ctrl</kbd>+<kbd>C</kbd> / <kbd>X</kbd> / <kbd>V</kbd> | Copy, cut, paste layers (system clipboard) |
| <kbd>Ctrl</kbd>+<kbd>A</kbd> | Select all unlocked top-level layers |
| <kbd>Ctrl</kbd>+<kbd>D</kbd> | Duplicate the selection |
| <kbd>Ctrl</kbd>+<kbd>G</kbd> | Group the selection |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> | Ungroup |
| <kbd>Delete</kbd> / <kbd>Backspace</kbd> | Delete the selection |
| Arrow keys | Nudge by 1 px (<kbd>Shift</kbd>: 10 px) |
| <kbd>Ctrl</kbd>+<kbd>Up</kbd> / <kbd>Down</kbd> | Move the layer in the stack (one layer selected) |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> | Search the open file (JSON view) |
| <kbd>Esc</kbd> | Deselect; in a component's host with nothing selected, back to the host; close the card browser |

The [card review keys](@/docs/qa-review.md#keys) (<kbd>J</kbd>/<kbd>K</kbd> cards, <kbd>A</kbd> approve, <kbd>N</kbd> needs changes, <kbd>C</kbd> comment, <kbd>?</kbd> list of keys) work here too.

## Other stages

| Stage | Keys |
| --- | --- |
| Data | [The grid keys](@/docs/builder-data.md#grid); in the record view <kbd>J</kbd>/<kbd>K</kbd>, <kbd>A</kbd>, <kbd>N</kbd>, <kbd>X</kbd>, <kbd>C</kbd> |
| Translate | [The string table](@/docs/translation.md#in-the-editor): arrows, <kbd>Enter</kbd>, <kbd>Delete</kbd>, <kbd>Ctrl</kbd>+<kbd>Enter</kbd> fill identical texts, <kbd>Alt</kbd>+<kbd>Down</kbd> next missing, <kbd>Alt</kbd>+<kbd>Enter</kbd> accept a draft and go to the next |
| Review | [The review keys](@/docs/qa-review.md#keys), with <kbd>L</kbd> / <kbd>Shift</kbd>+<kbd>L</kbd> for the next or previous language |
| Project | Arrows move through the overview, <kbd>Enter</kbd> opens a set |

## Mouse

| Action | Does |
| --- | --- |
| Click | Select (inside a group: the group; double-click: the layer) |
| <kbd>Shift</kbd>/<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+click | Add or remove from the selection |
| Drag on empty space | Select by rectangle |
| <kbd>Alt</kbd>+click | Pick the layer underneath |
| Hold <kbd>Ctrl</kbd> while dragging | Move without snapping |
| <kbd>Shift</kbd> while rotating | 15° steps |
| <kbd>Ctrl</kbd>+wheel or pinch | Zoom toward the pointer |
| Middle mouse button drag | Move the view (also over layers) |
| Wheel / <kbd>Shift</kbd>+wheel | Move the view up and down / sideways (when not fitted) |
| Right-click | Layer menu, or add menu on empty space |
| Drag a number label sideways | Scrub the value |

In expression fields: <kbd>Ctrl</kbd>+<kbd>Space</kbd> opens suggestions, <kbd>Enter</kbd> / <kbd>Tab</kbd> inserts, <kbd>Esc</kbd> closes or reverts. See [Expression editor](@/docs/builder-expression-editor.md).

A drag, a scrub or a run of nudges is **one** undo step; so is a param rename across several files.
