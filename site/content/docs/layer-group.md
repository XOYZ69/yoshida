+++
title = "Layer: group"
description = "Draw several layers as one picture: move, fade and clip them together."
+++

A group holds other layers and draws them as one picture, so they can be organised, moved, hidden, faded and rotated together.

```json
{
  "id": "badge",
  "type": "group",
  "opacity": 0.9,
  "rotate": -8,
  "layers": [
    { "id": "badge_bg", "type": "ellipse", "box": { "x": 820, "y": 60, "w": 120, "h": 120 }, "fill": "accent" },
    { "id": "badge_text", "type": "text", "text": "{level}", "anchor": "center",
      "at": { "x": "@badge_bg.bounds.cx", "y": "@badge_bg.bounds.cy" } }
  ]
}
```

| Field | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `layers` | array of layers | required (error 1102) | Drawn in array order inside the group, first is bottom. Groups may contain groups |
| `translate` | `{ x, y }`, number | `{ 0, 0 }` | The group's origin: everything inside moves by it, and coordinates inside are relative to it. See [translate](#translate) |
| `repeat` | object | none | Draw the layers inside once per iteration, as one unit. See [repeat](#repeat) |
| `id`, `note`, `visible`, `opacity`, `rotate`, `effects`, `clip_to` | | | As in [Layers](@/docs/layers.md), applied to the group's picture (per iteration in a repeated group) |

## How it works

- A group has **no position or size of its own**. `@group.bounds.*` is the union of the bounds of its visible layers, including all [repeat](@/docs/repeat.md) iterations. An empty or fully hidden group has zero bounds at the origin. `@group.opacity`, `@group.visible` and `@group.rotate` can be referenced too.
- The layers inside are drawn into a separate picture. Then the group's [effects](@/docs/effects.md) (relative to the group's bounds, so `fade` and `crop` work on the group's edges), `opacity` and `rotate` (around the centre of the bounds) are applied, and the picture is composited at the group's place in the stack.
- Layers inside a group are ordinary layers: ids are unique across the whole design (error 1108), they can be referenced from anywhere, and they can use `repeat` and `extends`.
- A group itself cannot have `anchor` or `extends` (error 1101). Nesting deeper than 16 levels is error 5001.
- A hidden layer (`visible: false`) is not drawn, but it can still be referenced with `@` and used as an [`extends`](@/docs/extends.md) base, inside a group or not. A hidden group's layers can be referenced too.
- Diagnostics inside a group use nested pointers, such as `/layers/2/layers/0/box/x`.

## Translate

Without `translate`, coordinates inside a group are canvas coordinates. With it, they are **relative to the group's origin**:

```json
{ "id": "badge", "type": "group", "translate": { "x": 820, "y": 60 }, "layers": [
  { "id": "badge_bg", "type": "ellipse", "box": { "x": 0, "y": 0, "w": 120, "h": 120 }, "fill": "accent" },
  { "id": "badge_text", "type": "text", "text": "{level}", "anchor": "center",
    "at": { "x": "@badge_bg.bounds.cx", "y": "@badge_bg.bounds.cy" } }
] }
```

- Moving the badge means changing only the translate. Translates of nested groups add up.
- `@layer` positions (`bounds.*`, `box.x`, `box.y`, `at.x`, `at.y`) are given **in the frame of the layer that reads them**: inside the group, `@badge_bg.bounds.cx` is 60; outside it, 880. So references work the same everywhere.
- `%`, `vw` and `vh` stay relative to the canvas size.
- `translate.x` and `translate.y` are expressions; they can use params, constants, the group's own loop names and layers outside the group. A layer inside the group is a cycle (error 3004).

## Repeat

A group can [repeat](@/docs/repeat.md): the layers inside are drawn once per iteration, as one unit, and every layer inside can use the group's loop names. With `translate`, each iteration gets its own origin:

```json
{ "id": "tile", "type": "group",
  "repeat": { "each": "tiles", "item": "t", "index": "i" },
  "translate": { "x": "tile_x(i)", "y": "tile_y(i)" },
  "layers": [
    { "id": "tile_bg", "type": "rect", "box": { "x": 6, "y": 6, "w": 158, "h": 158 }, "fill": "t.kind == 'safe' ? c_safe : c_plain" },
    { "id": "tile_text", "type": "text", "text": "{t.text}", "anchor": "center",
      "at": { "x": "@tile_bg.bounds.cx", "y": "@tile_bg.bounds.cy + 30" } }
  ] }
```

- References between layers inside the same repeated group mean **the same iteration**: in the example, each text is centred on its own tile.
- From outside, pick an iteration with an index: `@tile_bg[3].bounds.cx` is the background of tile 4, `@tile[3].bounds` the whole tile. See [Repeat](@/docs/repeat.md#reading-one-iteration).
- `visible`, `opacity` and `rotate` of the group can use the loop names, so single iterations can be hidden.
- The group counts as one layer per visible iteration toward the [layer limit](@/docs/repeat.md#the-layer-limit), plus its visible layers.
- With `columns`, the iterations fill a [grid](@/docs/repeat.md#grids) and `translate` can read `cell.x` and `cell.y`: `"translate": { "x": "40 + cell.x", "y": "200 + cell.y" }`. A group turns (`rotate`) around the centre of its bounds, so each iteration turns in its own cell.

The [board game example](@/docs/example-board-game.md) draws its 40 tiles this way.

## Layout: rows and columns

`layout` places the group's children one after another, measured by their bounds, so a row of text and icons grows and shrinks with the text. The children's own positions are replaced; only their sizes count. Hidden children take no room, and every iteration of a repeated child is one item.

```json
{
  "id": "cost", "type": "group",
  "layout": { "direction": "row", "gap": 8, "x": "50%", "y": 900, "align": "center", "cross": "center" },
  "layers": [
    { "id": "label", "type": "text", "text": "{name}", "at": { "x": 0, "y": 0 }, "size": 28 },
    { "id": "coin", "type": "image", "src": "icons/gold.png", "repeat": { "count": "cost" }, "box": { "x": 0, "y": 0, "w": 28, "h": 28 } }
  ]
}
```

| Field | Default | Meaning |
|---|---|---|
| `direction` | `row` | `row` (left to right), `column` (top to bottom) or `grid` (see [below](#layout-grid)) |
| `gap` | `0` | Space between children |
| `x`, `y` | `0` | Where the line goes, in the group's coordinates (after `translate`) |
| `align` | `start` | Along the line: `start` puts its first child at x (row) or y (column), `center` centres it there, `end` ends it there |
| `cross` | `start` | Across the line: `start` puts every child's top (row) or left (column) at y (x), `center` centres it, `end` puts its bottom (right) there |

`align` and `cross` may be expressions that give one of the words, as with [`anchor`](@/docs/layers.md#anchor).

A shared background for adjacent items is a layer that reads the group's bounds, for example a rect before the group with `"box": { "x": "@cost.bounds.left - 12", "w": "@cost.bounds.w + 24", ... }`. A child can be a group, which moves as a whole; every iteration of a repeated group is one item, so a row of chips can be one repeated group (or one included component) inside a layout group.

## Layout: grid

`"direction": "grid"` puts the children in the cells of a grid, row by row, in the same order a row would have them. Each column has a track that says how wide it is:

```json
{
  "id": "stats", "type": "group",
  "layout": { "direction": "grid", "columns": [48, "auto", "1fr"], "w": 600, "gap": 12, "row_gap": 6, "x": 60, "y": 700, "cross": "center" },
  "layers": [
    { "id": "stat_icon", "type": "image", "repeat": { "each": "stats", "item": "s" }, "src": "icons/{s.icon}.png", "box": { "x": 0, "y": 0, "w": 40, "h": 40 } }
  ]
}
```

| Field | Default | Meaning |
|---|---|---|
| `columns` | required | A number of columns, or a list with one track per column (below). A number gives that many `1fr` columns with `w`, `auto` ones without |
| `w` | none | The width the `fr` columns share. Without it, `fr` columns are `auto` |
| `gap` | `0` | Space between columns |
| `row_gap` | `gap` | Space between rows |
| `x`, `y` | `0` | The grid's top-left corner, in the group's coordinates |
| `align` | `start` | Where a child sits across its cell: `start` (left), `center`, `end` (right) |
| `cross` | `start` | Where a child sits down its cell: `start` (top), `center`, `end` (bottom) |

A track is one of:

- a number or an expression: the column is that wide;
- `"auto"`: as wide as the widest child in the column;
- `"<n>fr"`, such as `"1fr"` or `"2.5fr"`: a share of what is left of `w` after the other columns and the gaps. `["1fr", "2fr"]` gives the second column twice the room of the first. When `w` is missing or too small, `fr` columns are `auto`.

A row is as high as its highest child. Hidden children and empty groups take no cell; every iteration of a repeated child takes one. A child wider than a fixed or `fr` column is not cut; it overlaps its neighbours.

`columns` without `"direction": "grid"` is error 1101, a grid without `columns` error 1102, a track that is not a number or a string, or a malformed share such as `"2 fr"`, error 1103. Fewer than 1 column, or a column narrower than 0, is error 3114 when the card is drawn.

To repeat one layer in fixed cells without measuring it, a [repeat grid](@/docs/repeat.md#grids) is simpler.

## Shared components (`include`)

Layers that several designs share, such as an effect row, can live in one component file. A group takes them with `include` instead of `layers`:

```json
{ "id": "effects", "type": "group", "include": "components/effect-row.json", "translate": { "x": 40, "y": 820 } }
```

`components/effect-row.json`:

```json
{
  "format": 1,
  "name": "Effect row",
  "layers": [
    { "id": "effect_bg", "type": "rect", "box": { "x": 0, "y": 0, "w": 670, "h": 90 }, "radius": 12, "fill": "#EEE6D8" },
    { "id": "effect_text", "type": "text", "markup": true, "text": "{effect}", "at": { "x": 16, "y": 16 }, "wrap": 638 }
  ]
}
```

- The path is from the project folder. Any name works; `*.component.json` keeps them apart from designs, and `schema/component.schema.json` checks them in an editor.
- The layers are compiled as part of the design that includes them: they use that design's params, constants, functions, fonts and icons, and the design's layers can reference them (`@effect_bg.bounds.bottom`) and `extends` them. Every design that includes the component needs the names it uses, unless the component declares them as [params](#params-and-args-args) of its own.
- The group works like any group: `translate`, `layout`, `visible`, `repeat` and effects apply to the included layers. Components can include other components (a cycle is error 3004).
- Ids must be unique in the design, so a second include of the same component is error 1108 unless it has an `id_prefix` (below).
- Problems inside a component name the component file and its line.

### Params and args (`args`)

A component can declare `params`, like a design. The group that includes it gives their values with `args`, so each include can show something else:

```json
{
  "format": 1,
  "name": "Pill",
  "params": {
    "label": { "type": "text" },
    "tint": { "type": "color", "default": "#3366CC" },
    "size": { "type": "number", "default": 40, "min": 10, "max": 200 }
  },
  "layers": [
    { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": "size * 4", "h": "size" }, "radius": "size / 2", "fill": "tint" },
    { "id": "text", "type": "text", "text": "{label}", "at": { "x": "size / 2", "y": "size / 4" }, "size": "size / 2" }
  ]
}
```

```json
{ "id": "cost", "type": "group", "include": "components/pill.component.json", "id_prefix": "cost_",
  "args": { "label": "'Cost'", "size": 30 } },
{ "id": "kind", "type": "group", "include": "components/pill.component.json", "id_prefix": "kind_",
  "args": { "label": "upper(kind)", "tint": "kind == 'fire' ? #CC3300 : #3366CC" }, "translate": { "x": 0, "y": 40 } }
```

- Params are declared as in a design ([Params](@/docs/params.md)), every type included (`list` with `item`). A param without `default` must be given by every include (error 1118); `required` is not needed. Names follow the rules of design params (error 1106).
- In `args`, numbers and `true`/`false` are fixed values, and strings are expressions, evaluated where the group is: they see the design's params, constants, functions and layers, and the loop names of repeated groups around the group and of the group's own `repeat` (`"args": { "label": "row.name" }`). Fixed text is quoted inside the string: `"'Fire'"`. A word without quotes is a name, so `"Fire"` is an error with that hint. An arg for an `image` param may give text (a path) or an image.
- An arg for a `list` param is a JSON array of items (or an object that changes items of the param's default, as in card data), or an expression that gives a list whose items have the same fields, with the same types, in the same order (error 3003 otherwise).
- An arg the component does not declare is error 1117; `args` on a group without `include` is error 1101. A value outside the param's `options`, `min`, `max` or `max_length`, or a fraction for an `integer`, is error 3113 when the card is drawn. An arg that reads a layer inside its own group is error 3004.
- Inside the component, a param hides a param, constant or loop name of the design with the same name. Everything else of the design stays visible, so a component with params can still use other names of the design. A component without params works as before.
- The group's own fields (`visible`, `translate`, `layout`, `repeat` and `args`) are evaluated where the group is and do not see the component's params.
- Functions do not see a component's params, even the component's own functions (they see their arguments, the design's params and constants). Pass the value as an argument: `half(size)`.
- A component included inside a component gets its args from the outer component's names, so params can be passed on: `"args": { "label": "label" }`.

### Functions and fonts in components

A component can bring `functions` and `fonts`, written as in a design. They are added to the design that includes it, so its layers (and the design's) can use them:

```json
{
  "format": 1,
  "name": "Badge",
  "params": { "label": { "type": "text" } },
  "functions": { "half": { "args": { "x": "number" }, "expr": "x / 2" } },
  "fonts": { "badge": "assets/fonts/Badge.ttf" },
  "layers": [ { "id": "t", "type": "text", "text": "{label}", "font": "badge", "at": { "x": 0, "y": 0 } } ]
}
```

- Font paths are from the project folder, as everywhere else, not from the component file.
- The design's own function or font of the same name wins. When two shared files (components or [definitions files](@/docs/params.md#sharing-params-and-constants-between-designs)) define a function or font of the same name differently, that is error 1119; the same definition twice is fine.

### Including a component twice (`id_prefix`)

`id_prefix` puts text in front of the id of every layer the component brings, so the same component can be included more than once:

```json
{ "id": "left_pill", "type": "group", "include": "components/pill.component.json", "id_prefix": "l_" },
{ "id": "right_pill", "type": "group", "include": "components/pill.component.json", "id_prefix": "r_",
  "translate": { "x": 300, "y": 0 } }
```

With the component of the example above, the layers are `l_effect_bg` and `r_effect_bg`. The design refers to them by the new ids (`@l_effect_bg.bounds.bottom`).

- The prefix is lowercase letters, digits and `_`, starting with a letter or `_`; anything else is error 1103. It applies to groups with `include` only (error 1101 elsewhere).
- Inside the component, `@id` references to the component's own layers and its `extends` follow the new ids, so the component keeps working. A reference to the design's params, constants and other layers is not changed. References are renamed by matching `@` and the exact id, in every string of the component.
- Components the component includes get the prefix too; if they have an `id_prefix` of their own, the two are joined (outer first). A reference from the outer component to a layer of an included component is not renamed.
- Each include can give the component other [args](#params-and-args-args), so two copies can differ.
- In the builder, a group becomes a component with **Extract to component**, a component's layers are edited in place, and a component can be opened on its own; see [Builder: Components](@/docs/builder-components.md) and [Builder: Layers](@/docs/builder-layers.md#components).

## Moving a group

In the editor, moving a group with a `translate` changes the translate; moving a group without one moves every layer in it. Group a set of layers with <kbd>Ctrl</kbd>+<kbd>G</kbd> (the group takes the place of the topmost selected layer and keeps the order) and ungroup with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd>. See [Builder: Layers](@/docs/builder-layers.md).

## Known limits

In the editor, layers inside a *rotated* group show unrotated selection boxes on the canvas, and groups have no resize handles (their size comes from their layers). Layers inside a repeated group are outlined once per iteration. See [Known Gaps](@/docs/known-gaps.md).

<img class="only-light" src="../images/editor-layers-group-light.png" alt="Layers in a group in the editor" width="1500" height="950">
<img class="only-dark" src="../images/editor-layers-group-dark.png" alt="Layers in a group in the editor" width="1500" height="950">
