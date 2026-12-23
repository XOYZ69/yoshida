+++
title = "Builder: Card Data"
description = "Edit the cards of the design you are working on: the list, the form and the Card tab."
+++

The **Card data** tab of the Design stage edits the cards of the design's set, in JSON or CSV files. See [Card Data](@/docs/card-data.md) for the formats. To work through many cards at once, use the [Data stage](@/docs/builder-data.md). With a component open on its own, the tab holds the component's preview values and size instead (see [Builder: Components](@/docs/builder-components.md#editing-a-component-on-its-own)).

<img class="only-light" src="../images/editor-card-form-light.png" alt="The card form" width="1500" height="950">
<img class="only-dark" src="../images/editor-card-form-dark.png" alt="The card form" width="1500" height="950">

## The list

- Search by id or any text value. Only the visible rows are drawn, so hundreds or thousands of cards are fine.
- **Add**, **duplicate**, **reorder**, **rename the id** and **delete**.
- Under the form of the card are its [review](@/docs/qa-review.md) controls.
- Rows show the card's name (the `title` or `name` param, else the first text param), its id and a few other values.
- Drag the line under the list to make it taller.

## The card form

Below the list is the form for the selected card, built from the params and shown in sections by param group, which fold (also all at once).

- A param's note shows as ⓘ next to its name, and under the field while it is being edited.
- Color params open the color picker, enums a dropdown, image params the image picker (choose an existing file or upload one).
- List params with item fields are edited in the [list editor](#list-params); enum item fields are dropdowns, and new rows start with the fields' defaults.
- When a list param has a default with items and the card keeps that number of items, the editor saves only the changed items, as an object of positions (`{"11": {"kind": "safe"}}`); otherwise the whole list. See [Params](@/docs/params.md#changing-single-items-of-the-default).
- Changes are written back into the JSON or CSV card file.

### List params

A list with item fields is a table when there is room for its columns, and one block of labelled fields per item when there is not. **+ Row** adds an item, <kbd>Enter</kbd> in a field moves to the same field of the next item and adds one after the last, <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> moves an item, and rows copied from a spreadsheet paste from the field you paste into (a header row naming the fields is skipped).

## The Card tab

The right panel of the Design stage has two tabs: the inspector (**Design**, or **Layer** with a selection) and **Card**, which shows the current card's fields and review beside the layer list, without the card list. A change there is the same as one in the Card data tab.

## Browse

**Browse** (also at the bottom of the Card picker in the toolbar) opens a window over the Design stage with every card as:

- a sortable **table**, with a choice of columns, or
- a **grid of rendered thumbnails**, drawn only for the cards in view, on the background workers.

<img class="only-light" src="../images/editor-card-browser-light.png" alt="The card browser" width="1500" height="950">
<img class="only-dark" src="../images/editor-card-browser-dark.png" alt="The card browser" width="1500" height="950">

## Picking the preview card

The **Card** picker in the toolbar steps through cards with the arrows; the middle opens a searchable list that stays fast with thousands of cards.

<img class="only-light" src="../images/editor-card-picker-light.png" alt="The card picker" width="470" height="279">
<img class="only-dark" src="../images/editor-card-picker-dark.png" alt="The card picker" width="470" height="279">
