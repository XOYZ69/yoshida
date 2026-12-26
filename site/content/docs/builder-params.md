+++
title = "Builder: Params"
description = "Add and edit the params a card can set, in groups."
+++

The **Params** tab of the Design stage edits the design's [params](@/docs/params.md).

<img class="only-light" src="../images/editor-params-light.png" alt="The Params tab in sections" width="1500" height="950">
<img class="only-dark" src="../images/editor-params-dark.png" alt="The Params tab in sections" width="1500" height="950">

## Views

- **Groups**: sections by each param's `group` field (folding, one at a time or all with the buttons above; rename or ungroup from the section's ⋯ menu). Params without a group come first.
- **A to Z**.
- **Type**.
- A **filter box** narrows the list.

## Editing

- **Drag** a param to reorder the file (that order is the card form's order), or into another group.
- **Add** a param with the name box and type menu at the bottom; **rename**, **retype** and **delete** existing ones.
- Edit label, note, group, default, required, min/max, max_length and the item fields of list params.
- Renaming a param updates every layer field and every card file of the design in one undo step. A component that declares a param of the same name keeps its own: its layers are left alone, and only the `args` of the group that includes it are updated.
- With a component open on its own, the tab edits the component's params. A param without a default is required: every include must give it. Renaming one also renames the arg in every group that includes the component. See [Builder: Components](@/docs/builder-components.md).

## Enum options

Enum options are edited **one per row**:

- <kbd>Enter</kbd> adds a row; pasting several lines adds several.
- Drag to reorder; **A→Z** sorts.
- Each row shows how many cards use that option.
- Renaming an option also updates the default and every card that uses it (one undo step). If a param builds a file path such as `cards/{card_type}.png`, the editor warns, because those files then need renaming.

## List params

List params with item fields are edited as a table in the card form. Their item fields are edited in the param: name, type (`text`, `number`, `integer`, `bool`, `color` or `enum`), the options of an enum field (comma separated) and a default for items that leave the field out. See [Params: item fields](@/docs/params.md#item-fields).

## Related

[Params](@/docs/params.md), [Card data](@/docs/builder-card-data.md), [Expression editor](@/docs/builder-expression-editor.md)
