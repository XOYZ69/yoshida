+++
title = "Builder: Layers"
description = "The layer tree: reorder, group, hide and lock layers."
+++

The **Layers** tab lists the design's layers **topmost first**, as a tree.

## The tree

- **Groups** fold open and closed (▸ / ▾) and show how many layers they hold; the buttons above the tree fold or unfold all of them.
- **Dividers** (`"type": "divider"`) show as titled lines that organise the list and are never drawn. See [Layer: divider](@/docs/layer-divider.md).
- **Components** are groups whose layers come from a shared component file. They have their own icon and colour (groups are blue), show the component's name, and fold like groups. The layers inside have a coloured rail: they are shared with every design that includes the component. See [Components](#components).
- The **eye** sets `visible`. The **lock** stops canvas clicks (editor only).
- **Badges** show the group size, repeat, extends, effects and problems. A group shows the worst problem inside it.

## Selecting and reordering

- <kbd>Ctrl</kbd>+click and <kbd>Shift</kbd>+click select several layers.
- **Drag rows** to reorder, or drop onto the **middle of a group row** to move layers into that group.
- <kbd>Ctrl</kbd>+<kbd>Up</kbd> / <kbd>Down</kbd> moves the selected layer in the stack (see [Shortcuts](@/docs/builder-shortcuts.md)).

## Adding

- The toolbar adds a rect, ellipse, text, image, barcode, polygon or path (a heart in a box, to replace with your own path data), centred and above the selected layer.
- **Right-click on empty space** (in the list or on the canvas) to add a layer, an empty group, a divider or a component.
- The **Component** button at the end of the Add bar lists the project's components and includes the one you pick.

## Layer menu

Right-click a layer or use the ⋯ button:

| Item | Does |
| --- | --- |
| Rename | Renames the layer and updates every `@id` reference and `extends` |
| Duplicate | Copies the layer (new id with a suffix) |
| Copy / Cut / Paste | Through the system clipboard, see below |
| Group / Ungroup | Wraps the selected layers in a group, or dissolves a group |
| Bring forward / Send backward | Moves one step in the stack |
| Move out of the group | Takes a layer out of its group |
| Extract to component | On a group, or on several selected layers: moves the layers into a component file, see [Components](#components) |
| Include a component | On an empty group: fills it from a component file |
| Edit component / Detach from component / Open component file | On a component, see [Components](#components) |
| Colour | Tints the row in the layer list, see [Colour tags](#colour-tags) |
| Show / Hide | Toggles `visible` |
| Lock / Unlock | Editor-only lock |
| Delete | Removes the layer; asks first when other layers refer to it |

## Groups

<kbd>Ctrl</kbd>+<kbd>G</kbd> groups the selected layers: the group goes where the topmost of them was, and keeps their order. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> ungroups. Moving a group moves every layer in it. See [Layer: group](@/docs/layer-group.md).

## Components

A component is a set of layers kept in its own file, so several designs can share it (an effect row, a cost badge). In the design it is a group with [`include`](@/docs/layer-group.md#shared-components-include). A component can declare params, which the group gives with [`args`](@/docs/layer-group.md#params-and-args-args), so each include can show other values.

- **Extract**: right-click a group (or several selected layers) and choose **Extract to component…**, or use **Extract component** in the inspector. Name it, and choose which params, constants and loop names of the design the layers use become params of the component; the group passes them on with `args`. The layers move to `components/<name>.component.json` and the group includes that file. The card looks the same as before. See [Builder: Components](@/docs/builder-components.md#extract-to-component).
- **Include**: use the **Component** button of the Add bar, **Component…** in the empty-space menu, or **Include a component…** on an empty group. The menu shows each component's params and how many files use it. A component already in the design is included again with an `id_prefix`; one whose layer ids are already used is greyed out with the reason.
- **Args**: the inspector of the including group has an **Args** section with a row for each param of the component. See [Builder: Components](@/docs/builder-components.md#args-in-the-inspector).
- **Edit on its own**: **Edit component** (layer menu, inspector) opens the component alone, with its params and a preview. See [Builder: Components](@/docs/builder-components.md#editing-a-component-on-its-own).
- **Edit**: the component's layers are listed inside its group. Select one in the list, or double-click it on the card, and change it in the inspector or on the canvas like any layer. The change is written to the component file, so it shows in **every design that includes the component**; the inspector says how many other files use it. Undo covers these edits.
- **Move, hide, repeat, lay out**: changes to the component's group itself (its `translate`, `visible`, `repeat`, `layout`, effects) stay in this design. Dragging a component on the card changes the group's `translate`, never the shared layers.
- **Detach**: **Detach from component** turns the group into a plain group with its own copy of the layers, for a one-off variation. The component file stays.
- **Duplicate or copy** a component and the copy is a detached, plain group with renamed layers. To show a component twice, include it again: the second include gets an `id_prefix`, which keeps layer ids unique in the design. The layers of a second include are not listed in the tree; edit them through the first include or on their own.

Fields of layers inside a component show their live values and their errors, as for the design's own layers. Problems in a component also mark its layers in the list and show in the Problems panel.

## Colour tags

The layer menu (right-click a layer) starts with a row of colour dots: one click gives the selected layers one of nine colours, and the empty dot with a stroke removes it. The dot of the current colour has a ring. The colour tints the row's background faintly and adds a stripe on its left edge, so it does not compete with the icon colours. It is saved in the design as the layer's `tag` (for example `"tag": "green"`), travels with the project, and is never drawn on the card. What a colour looks like follows the **Colours** [setting](@/docs/builder-project.md#settings) of whoever looks at it.

## Copy, cut and paste

<kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>X</kbd> and <kbd>Ctrl</kbd>+<kbd>V</kbd> work on the selected layers through the **system clipboard**, so layers move between designs, projects and even browser tabs. Pasted ids get `_copy` added, and `@` references among the pasted layers follow the new ids.

<img class="only-light" src="../images/editor-layers-group-light.png" alt="Layers in a group" width="1500" height="950">
<img class="only-dark" src="../images/editor-layers-group-dark.png" alt="Layers in a group" width="1500" height="950">
