+++
title = "Layer: rect"
description = "Rectangles with rounded corners, fill and stroke."
+++

A rectangle, optionally with rounded corners, a fill and a stroke.

```json
{
  "id": "panel",
  "type": "rect",
  "box": { "x": "5%", "y": "5%", "w": "90%", "h": "90%" },
  "fill": "mix(accent, #FFFFFF, 0.85)",
  "radius": 40,
  "stroke": { "color": "accent", "width": 8 }
}
```

Plus the [fields every layer has](@/docs/layers.md).

| Field | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `box` | `{ x, y, w, h }`, all number | required | Position and size. `x`, `y` refer to the point chosen by `anchor` |
| `fill` | color | `#FFFFFFFF` (opaque white) | Use `#00000000` for no fill |
| `radius` | number | `0` | Corner radius in pixels |
| `stroke` | `{ color, width, dash, gradient }` | none | Outline |

## Box

`x` and `w` can use `%` of the canvas width; `y` and `h` use `%` of the canvas height. `vw` and `vh` work in any number field. See [Literals and units](@/docs/expressions-literals-and-units.md).

A negative width or height is error 3101 at render time.

## Gradient

`gradient` fills the layer with colors blended across its bounds, instead of `fill`. It works on rect, ellipse and polygon layers, on [text](@/docs/layer-text.md#gradient) (instead of `color`) and on strokes (`stroke.gradient`, [below](#gradient-strokes)).

```json
"gradient": { "type": "linear", "angle": 90, "stops": ["#2B5876", "#4E4376"] }
```

```json
"gradient": { "type": "radial", "stops": [{ "color": "#FFE29F", "at": 0 }, { "color": "#FFE29F00", "at": 1 }] }
```

| Field | Default | Meaning |
|---|---|---|
| `type` | `linear` | `linear`, `radial` or `conic` |
| `angle` | `0` | Linear: degrees clockwise, 0 runs left to right, 90 top to bottom. The gradient reaches the corners, as in CSS. Conic: the direction the gradient starts in, degrees clockwise from the top (as for an [arc](@/docs/layer-ellipse.md#arcs-and-pie-slices)). Not for radial gradients (error 1101) |
| `stops` | — | Two or more colors, or `{ "color", "at" }` with `at` from 0 to 1. Stops without `at` are spread evenly |

A radial gradient runs from the centre of the bounds to their corners. A conic gradient sweeps once around the centre of the bounds, clockwise from `angle`; position 0 and 1 meet there. Colors and positions may be expressions. The stroke is drawn over the gradient. In SVG and vector PDF output a gradient layer stays pixels (at the `--scale` resolution).

### Hard stops

Two stops at the same `at` make a hard edge: the color changes there without a blend. A conic gradient with hard stops is a pie chart or a color wheel in sections:

```json
"gradient": { "type": "conic", "stops": [
  { "color": "#E4572E", "at": 0 }, { "color": "#E4572E", "at": 0.25 },
  { "color": "#29335C", "at": 0.25 }, { "color": "#29335C", "at": 0.6 },
  { "color": "#F3A712", "at": 0.6 }, { "color": "#F3A712", "at": 1 }
] }
```

Stops are sorted by `at`; stops with the same `at` keep their order.

### Gradient strokes

`stroke.gradient` paints the stroke with a gradient instead of its `color`, with the same fields. It runs across the layer's bounds like a fill gradient, and works on rect, ellipse and polygon strokes (dashes and arrowheads included) and on [text outlines](@/docs/layer-text.md#outline). The fill is not changed.

```json
"stroke": { "width": 6, "gradient": { "type": "conic", "stops": ["#FFD166", "#EF476F", "#FFD166"] } }
```

Gradients are not available for QR code and barcode colors, the [`shadow`](@/docs/effects.md) color, the canvas `background` (use a rect that covers the canvas) or inline icons in text.

## Stroke

The stroke is drawn **centred on the edge**, so half of the width lies outside the box. `color` defaults to opaque black and `width` to `1` when left out.

A rect with only a stroke (an outline frame) needs `"fill": "#00000000"`. Without a `fill` the default white fills the rect, hiding what is behind it; `yoshida check` reports a stroke without a fill as warning 1114. The same holds for ellipses and closed polygons.

`dash` makes the stroke dashed: lengths in pixels, on, off, on, off... (`[12, 6]`; a list with an odd number of values repeats twice). Dash ends are round, and dashes follow rounded corners. Every value can be an expression.

```json
"stroke": { "color": "#2B2B3A", "width": 4, "dash": [14, 8] }
```

## Reading values

Other layers can read `@panel.box.x`, `@panel.box.w`, `@panel.fill`, `@panel.radius`, `@panel.stroke.width`, `@panel.stroke.color` and the resolved bounds `@panel.bounds.left` ... `@panel.bounds.cy`. See [Names and references](@/docs/expressions-names-and-references.md).
