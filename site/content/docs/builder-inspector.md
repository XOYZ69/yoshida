+++
title = "Builder: Inspector"
description = "Every field of the selected layer, with multi-select editing."
+++

The right panel shows every field of the selected layer.

## One layer selected

Each section folds with the arrow at its heading, or all of them with **collapse all**; the folds are remembered and apply to every layer. The errors of a folded section's fields are hidden with them, and stay listed in the [problems panel](@/docs/builder-problems.md).

Fields are grouped as:

1. **Layer**: id, type, note, visible, opacity, `clip_to`, anchor and so on.
2. **Position and size**, with align-to-canvas buttons and `rotate`.
3. **Appearance**: fill, stroke, radius, font (with an **Aa** button that opens the [Fonts](@/docs/builder-fonts.md) window), size, color... For text this includes auto-shrink (`max_width`, `max_height`, `min_size`, `min_squeeze`, `shrink_group`) and the **outline** (`stroke`). Strokes of rects, ellipses and polygons take a **dash** pattern (type `12, 6`); open polygons and paths an **arrow** (start, end, both). Ellipses have an **arc** switch with start, end and pie. Text has **tracking** (letter spacing in ems, may be negative). Images have **tint** and, once a tint is set, **tint_strength**.
4. **Repeat** and **Effects**.

**Repeat** has the modes *count*, *each* and *grid*; changing the mode keeps the index name and the grid fields (*columns* x *rows* cells, once per cell). *count* and *each* get a **grid** switch that adds *columns* and an optional *rows* limit. With a grid, **origin** picks the corner the first iteration sits in (its `value` / `expr` switch takes an expression that gives one) and the **cell** switch adds `cell.w`, `cell.h`, `cell.gap` and `cell.row_gap`; the layer's expression fields then suggest `col`, `row` and `cell` (with `cell.x`, `cell.y`, `cell.w`, `cell.h`). See [Grids](@/docs/repeat.md#grids).

A path has **placed**: *in a box* (with **fit** and the four numbers of **view_box**) or *on the canvas* (the numbers in `d` are canvas pixels; such a path has no handles on the card). `d` is a template field. **fill_rule** is *nonzero* (the default) or *even-odd* (every outline inside another is a hole), or with its `value` / `expr` switch an expression that gives one. See [Layer: path](@/docs/layer-path.md).

**Gradients**: rects, ellipses, polygons and paths have a **gradient** row under the fill, text under the color, and every stroke (text outline included) a **stroke.gradient** row. **+ gradient** adds a linear gradient from the current color to a lighter or darker shade of it; × removes it, and the fill, color or stroke color is used again. A gradient has a **type** (*linear*, *radial* or *conic*), an **angle** for linear and conic ones, and a list of **stops**, each a color (picker or expression) and a position **at** from 0 to 1 (a number or an expression; empty: spread evenly). **+ stop** adds a stop in the middle of the widest gap, with the color the gradient has there; × removes one (a gradient keeps two). The **⫶** button of a stop adds a copy of it at the same position: change the color of one of them for a [hard stop](@/docs/layer-rect.md#hard-stops). Stops are drawn in the order of their positions; **Sort by position** shows when the list is not in that order. The strip next to the name is a preview (drawn by the browser, close to the card). Giving one stop a position writes the positions of the others, so they stay where they were. See [Gradient](@/docs/layer-rect.md#gradient).

A polygon has **drawn from**: *points* (your own corners, listed with + point, or **+ run** for a [run of points](@/docs/layer-polygon.md#points-from-a-list-or-a-count) made from a count or a list) or *shape* (a preset star, polygon, triangle, diamond, arrow, cross or chevron in a box, with `count` and `inner`). Switching to a shape keeps the polygon's area as the box.

Every field takes a literal or an expression, see [Expression editor](@/docs/builder-expression-editor.md). The `value` / `expr` switch and the `param` menu bind a field to an expression or a param. Number labels can be dragged sideways to scrub the value. Colors use the built-in color picker.

Fields a layer inherits through [`extends`](@/docs/extends.md) are marked ↳; editing one adds an override.

Instead of listing problems inside the inspector, each section shows a small chip such as "● 2 errors ▲ 1 warning, show ›" that filters the [Problems panel](@/docs/builder-problems.md) to that layer.

## Several layers selected

- **Align**: left, centre, right, top, middle, bottom.
- **Distribute** with equal gaps (3 or more layers).
- **Duplicate** and **delete**.

## A group selected

A group shows rotate, visible, opacity, `clip_to`, effects and **Ungroup**, its **Origin** (`translate.x`, `translate.y`), **Layout** and **Repeat**. A group has no size of its own; with a translate, the layers inside use coordinates relative to it, and moving the group on the canvas changes only the translate. See [Layer: group](@/docs/layer-group.md).

**Layout** places the group's children by their sizes, replacing their own positions (see [Layout](@/docs/layer-group.md#layout-rows-and-columns)). **direction** is *none* (no layout), *row*, *column* or *grid*; *none* removes the layout. A row or column has **gap**, **x**, **y**, **align** and **cross**. A grid has **columns**: *a number* of equal columns, or *one per column*, where each column is a *width* (a number or an expression), *auto* (as wide as its widest child) or *fr* (a share of what is left of **w**, such as 1fr), with buttons to move and remove columns and **+ column**; then **w**, **gap**, **row_gap**, **x**, **y**, **align** (across a cell) and **cross** (down a cell). `align` and `cross` take an expression with their `value` / `expr` switch. Leaving the grid removes `columns`, `w` and `row_gap`. See [Layout: grid](@/docs/layer-group.md#layout-grid).

**Extract component** moves the group's layers into a shared component file. A group that includes a component says so, with how many other files use it, and has **Edit component**, **Detach** and **Open component file**; a layer inside a component shows a note that its changes reach every design that includes it. Below, the **Args** section has a row for each param of the component (required ones marked `*`, defaults as placeholders), plus `id_prefix`. See [Components](@/docs/builder-layers.md#components) and [Builder: Components](@/docs/builder-components.md#args-in-the-inspector).

With a component open on its own, the inspector without a selection shows the component's name, note, functions and fonts instead of the design settings: a component has no canvas and no constants.

Expression fields of layers inside a repeated group suggest the group's loop names (`i`, the item and its fields).

## Nothing selected: the design

- name
- canvas width and height (expressions allowed, for example `421 * scale`), background, **dpi** and **bleed** (see [Saving, Images and Privacy](@/docs/saving-images-and-privacy.md#sizing-a-card-for-print))
- **constants** and **functions**: add one with a name, change its expression, arguments (`i: number, kind: text`) and body, or remove it. See [Constants and functions](@/docs/expressions-constants-and-functions.md)
- **typed constants**: the menu next to **Add** makes an *expression*, a typed *number*, *text*, *bool* or *color*, or an empty *list of* one of them. A typed number, text, bool or color has a field for its value (not an expression) with its type next to it. A typed list shows a summary, such as "list of 5 colors", and its note; **Edit as JSON** opens the whole constant as JSON, and **Apply** (or Ctrl+Enter) saves it as one undo step, or says why the JSON cannot be read. Expression fields suggest typed constants with their type: an item of a list of plain values, such as `types[k]`, is that value, so no fields are offered after it. See [Typed constants](@/docs/expressions-constants-and-functions.md#typed-constants)
- fonts: one row per font name, with a preview, the font file and its license. **Browse fonts…** and **Upload…** add fonts; a missing font file is marked. See [Fonts](@/docs/builder-fonts.md)
- a link to the JSON editor for anything the builder does not cover

<img class="only-light" src="../images/editor-design-settings-light.png" alt="The design settings" width="1500" height="950">
<img class="only-dark" src="../images/editor-design-settings-dark.png" alt="The design settings" width="1500" height="950">
