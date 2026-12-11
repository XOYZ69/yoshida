+++
title = "Layer: path"
description = "Any outline from SVG path data: icons, hearts, curved banners, shapes with holes."
+++

A shape from SVG path data, the `d` of an SVG `<path>`: lines, curves and arcs, several outlines in one layer, holes. Paste the path of an icon and place it in a box, or build the data from params.

```json
{
  "id": "heart",
  "type": "path",
  "d": "M12 21 C12 21 3 14 3 8.5 A4.5 4.5 0 0 1 12 6 A4.5 4.5 0 0 1 21 8.5 C21 14 12 21 12 21 Z",
  "box": { "x": "50%", "y": 120, "w": 64, "h": 64 },
  "anchor": "center",
  "fill": "#D1495B"
}
```

Plus the [fields every layer has](@/docs/layers.md).

| Field | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `d` | text with `{…}` placeholders | required | SVG path data, see below |
| `box` | `{ x, y, w, h }` | none | Places the path in a box. Without it the path is drawn in canvas coordinates |
| `fit` | `contain`, `fill`, `cover`, `none` | `contain` | Only with `box`: how the path's frame is mapped into the box |
| `view_box` | `[x, y, w, h]` | the path's bounds | Only with `box`: the frame, in the path's own coordinates |
| `fill` | color | `#FFFFFFFF` | Fill colour. `"#00000000"` for an outline only |
| `fill_rule` | `nonzero`, `evenodd` | `nonzero` | Which parts of overlapping outlines are filled, see [holes](#holes-and-several-outlines) |
| `gradient` | object | none | Fills with blended colors instead of `fill`, see [gradients](@/docs/layer-rect.md#gradient) (`linear`, `radial`, `conic`) |
| `stroke` | `{ color, width, dash, arrow, gradient }` | none | As on a [rect](@/docs/layer-rect.md#stroke). Every outline of the path is stroked; joins and line ends are round. `arrow` puts [arrowheads](#arrowheads) on open outlines |

`fit`, `view_box` and every number of `box` accept expressions; `fit` and `fill_rule` may be expressions that give one of the names. `fit` or `view_box` without a `box` is error 1101.

## Path data

`d` uses the commands of SVG path data. Upper case takes absolute coordinates, lower case coordinates relative to the current point.

| Command | Numbers | Draws |
| --- | --- | --- |
| `M` `m` | x y | Starts an outline at the point. More pairs after it are lines |
| `L` `l` | x y | A line to the point |
| `H` `h`, `V` `v` | x, y | A horizontal or vertical line |
| `C` `c` | x1 y1 x2 y2 x y | A cubic curve with two control points |
| `S` `s` | x2 y2 x y | A cubic curve whose first control point mirrors the last one |
| `Q` `q` | x1 y1 x y | A quadratic curve |
| `T` `t` | x y | A quadratic curve whose control point mirrors the last one |
| `A` `a` | rx ry rotation large-arc sweep x y | An elliptical arc |
| `Z` `z` | | Closes the outline back to its start |

Numbers are separated by spaces or commas, or not at all where the sign or a second decimal point makes it clear (`M10-5`, `0.5.5`). A command letter may be left out when the same command repeats. This is the format icon sets and drawing programs export, so the `d` of an SVG file can be pasted as it is.

Data without `{…}` placeholders is read when the design loads; a mistake there is error 1120, with the byte where reading stopped. With placeholders the data is built and read for each card; a card whose data is not valid is error 3115.

```json
{ "id": "bar", "type": "path", "d": "M20 300 H{20 + power * 10} V316 H20 Z", "fill": "#3A86FF" }
```

## Without a box

The path's coordinates are canvas pixels, like a [polygon's points](@/docs/layer-polygon.md); `anchor` does not apply. `rotate` turns the path around the centre of its bounds. `@id.bounds` gives the bounds of what the path draws, curves included.

Inside a [translated group](@/docs/layer-group.md#translate) the coordinates are relative to its origin. The data is not an expression: `%` and units do not work in it, but a placeholder can compute any number, `{canvas.w / 2}`.

## In a box

With `box`, the path's frame is fitted into the box, which is placed with `anchor` like a [rect](@/docs/layer-rect.md). The frame is `view_box` when given (the `viewBox` of the SVG file an icon came from, such as `[0, 0, 24, 24]`), else the tight bounds of the path.

| `fit` | The frame is |
| --- | --- |
| `contain` | Scaled evenly to fit inside the box, centred |
| `fill` | Stretched to the box on both sides |
| `cover` | Scaled evenly to cover the box, centred. It may reach past the box |
| `none` | Not scaled; its top-left corner at the box's top-left corner |

The stroke width is not scaled. `rotate` turns the path around the anchor point. `@id.box.x`, `.y`, `.w` and `.h` read the box (only on a path that has one, error 3002 otherwise); `@id.bounds` is the box.

## Holes and several outlines

Every `M` starts another outline; all of them are filled together. With the default `"fill_rule": "nonzero"`, an outline inside another one is a hole when it runs the other way round, and filled when it runs the same way:

```json
{ "id": "ring", "type": "path", "d": "M0 0 H100 V100 H0 Z M30 30 V70 H70 V30 Z", "fill": "#222222" }
```

With `"fill_rule": "evenodd"` the direction does not matter: a point inside an odd number of outlines is filled, inside an even number it is not. An outline inside another one is always a hole, where two outlines overlap is empty, and so is the middle of a star drawn in one line:

```json
{ "id": "star", "type": "path", "d": "M50 0 L79 90 L2 35 H98 L21 90 Z", "fill": "#E8A33D", "fill_rule": "evenodd" }
```

The rule also applies when the path is the shape of a [`clip_to`](#clipping).

## Arrowheads

`"arrow"` in the stroke draws arrowheads, as on an [open polygon](@/docs/layer-polygon.md): `"start"`, `"end"`, `"both"` or `"none"` (the default). Every open outline (one without `Z`) gets them at its start or end; closed outlines get none.

```json
{
  "id": "flow",
  "type": "path",
  "d": "M20 160 C60 60 120 60 140 120",
  "fill": "#00000000",
  "stroke": { "color": "#222222", "width": 4, "arrow": "end" }
}
```

- A head points the way the line arrives: along the last segment, or for a curve toward its last control point (the next point along the curve when that one is the end itself). At the start it points the other way, along the first segment.
- A head is 4 stroke widths long and 4.4 wide (at least 6 by 8 pixels) and has the stroke's colour; the line stops under the head so its round end does not show past the tip.
- A head can reach past `@id.bounds`, which are the bounds of the path itself.

## Clipping

A path layer can be the shape of another layer's [`clip_to`](@/docs/layers.md#clip-to), holes included, and can be clipped itself.

## Output

In PNG, JPEG and WebP the path is drawn as pixels. In SVG and vector PDF its fill, stroke and arrowheads are vector paths (with `fill-rule="evenodd"` in SVG and the `f*` operator in PDF for the even-odd rule), except when it has a gradient (fill or stroke), which is embedded as pixels like every gradient.
