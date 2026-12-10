+++
title = "Layer: text"
description = "Text with wrapping, alignment, line limits and auto-shrink."
+++

Text with word wrapping, alignment, line limits and auto-shrink.

```json
{
  "id": "title",
  "type": "text",
  "text": "{upper(title)}",
  "at": { "x": "50%", "y": "@art.bounds.bottom + 90" },
  "anchor": "baseline",
  "align": "center",
  "size": 72,
  "color": "accent",
  "max_width": "80%",
  "min_size": 36
}
```

Plus the [fields every layer has](@/docs/layers.md).

| Field | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `text` | text ([template](@/docs/expressions-templates.md)) | required | Content. A newline forces a line break, also when it comes from a param value (see [line breaks in values](@/docs/expressions-templates.md#line-breaks-in-values)) |
| `at` | `{ x, y }`, number | required | The anchor point |
| `font` | ident | `default` | Key of the design's [`fonts`](@/docs/designs.md#fonts) (error 4004 if missing) |
| `size` | number | `16` | Font size in pixels (em height) |
| `color` | color | `#000000FF` | |
| `gradient` | gradient | none | The letters are filled with colors blended across the block, instead of `color`, see [gradient](#gradient) |
| `align` | enum | `left` | `left`, `center`, `right`, `justify` |
| `wrap` | number | none | Wrap width in pixels. Greedy word wrap on spaces. `%` is of the canvas width |
| `line_spacing` | number | `4` | Extra pixels between lines |
| `max_lines` | number | none | Lines beyond it are dropped and the last line ends in `…` (warning 3201) |
| `max_width` | number (x axis) | none | Auto-shrink: the text block may be at most this wide |
| `max_height` | number (y axis) | none | Auto-shrink: the text block may be at most this tall |
| `min_size` | number | `8` (or `size` if smaller) | Auto-shrink never goes below this size |
| `tracking` | number | `0` | Letter spacing in ems (font sizes), added between characters; may be negative, kept between `-1` and `10`, see [letter spacing](#letter-spacing) |
| `min_squeeze` | number | `1` (off) | Squeeze sideways: the narrowest horizontal scale (0.05 to 1) the glyphs may get to fit `max_width`, see [squeeze](#squeeze-sideways) |
| `stroke` | `{ color, width, gradient }` | none | An outline around the letters, `width` pixels wide, drawn outside them |
| `shrink_group` | text literal | none | Texts with the same name use one size, see [auto-shrink](#auto-shrink) |
| `bold` | bool | `false` | The whole text is bold, see [bold and italic](#bold-and-italic) |
| `italic` | bool | `false` | The whole text is italic, see [bold and italic](#bold-and-italic) |

## Anchor and block size

The anchor refers to the bounding box of the **whole text block** (all lines). `baseline-left`, `baseline` and `baseline-right` use the first line's baseline.

- With `wrap`, the block is `wrap` pixels wide and alignment happens inside it.
- Without `wrap`, the block is as wide as the longest line.
- A line is as tall as the font's ascent minus its descent; `line_spacing` is added between lines.

## Alignment

`left`, `center` and `right` align lines inside the block. `justify` stretches every line but the last to the wrap width, so it needs `wrap`.

## Wrapping

`wrap` wraps greedily at spaces. A `\n` in the text always breaks the line. Without `wrap` only `\n` breaks lines.

## Letter spacing

`tracking` adds space between characters, in ems: `0.1` at size 40 is 4 pixels between every two characters (spaces and inline icons count as characters). A negative value moves them closer. It can be an expression.

```json
{ "id": "kicker", "type": "text", "text": "{upper(type)}", "at": { "x": "50%", "y": 80 }, "anchor": "top", "size": 28, "tracking": 0.15 }
```

- The space goes between characters only, not after the last one, so centred and right-aligned text stays where it should.
- Every measurement includes it: the block width, wrapping, `justify`, the `…` of `max_lines`, auto-shrink and `min_squeeze`. Because it is in ems, auto-shrink scales it with the size.
- It is kept between `-1` and `10` ems: a smaller or larger value counts as `-1` or `10` (`@layer.tracking` gives the kept value). A value that is not a finite number is an error (3103).
- A line is never narrower than 0, however negative the tracking.
- It works the same in PNG, SVG and vector PDF output.

## Auto-shrink

With `max_width` or `max_height`, the size shrinks from `size` in steps of 0.5 px (a binary search) until the text block fits, but not below `min_size`. Wrapping is redone at every size. If the text still does not fit at `min_size`, it is drawn at `min_size` and warning 3203 is reported. `@layer.size` gives the size that was actually used.

Use it for titles that must stay on one line: `"max_width": "80%"` with a `min_size` you can live with.

The size is found for each text on its own. In a [repeated](@/docs/repeat.md) text layer every iteration shrinks separately, so a long label next to a short one ends up smaller, and a label that wraps to two lines with `max_height` may shrink while a one-line label keeps `size`.

To make them match, give the layers the same `shrink_group`. Every text layer with that name, and every iteration of them (also inside [repeated groups](@/docs/layer-group.md#repeat)), then uses the **smallest** size any of them needed:

```json
{ "id": "tile_text", "type": "text", "text": "{t.text}", "size": 38, "max_width": 144, "max_height": 66, "min_size": 18, "shrink_group": "tiles" }
```

`@layer.size` gives the shared size. Hidden iterations do not count.

## Squeeze sideways

`min_squeeze` lets a line that is too wide for `max_width` get narrower letters instead of a smaller size. The glyphs are scaled in x only (their height, the line height and the size stay), by `max_width` over the block width, but never below `min_squeeze`. `0.8` allows at most a 20 % squeeze; `1` (the default) is off. Values outside 0.05 to 1 are clamped to that range, so `2` behaves like `1`.

```json
{ "id": "name", "type": "text", "text": "{name}", "at": { "x": 40, "y": 60 }, "size": 40, "max_width": 300, "min_squeeze": 0.75, "min_size": 24 }
```

- Squeezing comes first: when the squeezed block fits, the size is not touched, and a text that already fits is not changed.
- If even `min_squeeze` is not enough, the glyphs are squeezed by `min_squeeze` and [auto-shrink](#auto-shrink) lowers the size until the squeezed block fits (down to `min_size`, then warning 3203).
- It needs `max_width` and does nothing without it. With `wrap` the block is `wrap` wide, so the whole block is squeezed when `max_width` is smaller than `wrap`.
- The block's width (`@layer.w`, the anchor and the alignment) is the squeezed width. It works the same in PNG, SVG and vector PDF output. The outline (`stroke`) of squeezed text is a little thinner on the left and right of the glyphs.

## Outline

`stroke` draws an outline around every letter, outside it, so the letters keep their shape and the outline makes them stand out on busy backgrounds:

```json
"color": "#FFD166", "stroke": { "color": "#2B2B3A", "width": 5 }
```

`color` defaults to opaque black and `width` to `1`. Text outlines cannot be dashed (error 1101). `@layer.stroke.width` and `@layer.stroke.color` can be read. `stroke.gradient` paints the outline with a [gradient](@/docs/layer-rect.md#gradient-strokes) instead of `color`.

## Gradient

`gradient` fills the letters with colors blended across the text block (its bounds), instead of `color`. It takes the same fields as a [shape's gradient](@/docs/layer-rect.md#gradient): `linear`, `radial` or `conic`, with hard stops.

```json
"text": "Legendary", "size": 64, "gradient": { "angle": 90, "stops": ["#FFE29F", "#FF719A"] }
```

The outline is drawn first, then the letters. Inline icons (`{icon:name}`) keep their own colors. In SVG and vector PDF output a text with a gradient is embedded as pixels (see [known gaps](@/docs/known-gaps.md#output)).

## Truncation with `max_lines`

Text that needs more lines than `max_lines` is cut after that many lines and the last line ends in `…`. Warning 3201 tells you which card was cut, so nobody misses it.

## Fonts

`font` names an entry in the design's `fonts`. See [Designs](@/docs/designs.md#fonts). In the editor, the [Fonts window](@/docs/builder-fonts.md) finds and imports fonts and sets them on the layer. Characters the font has no glyph for are drawn with the bundled default font (Lato), then with the bundled symbol font (a subset of Noto Sans Symbols 2: arrows, geometric shapes, stars ★, check marks ✓, dice faces ⚀ to ⚅, card suits, dingbats). So `"GO → ★"` works with a font that only has letters. Characters none of the three has (emoji, for example) are drawn as boxes and warning 4003 is reported.

## Bold and italic

`bold` and `italic` style the whole text. Each is `true`, `false` or an expression, evaluated for every card:

```json
{
  "id": "name", "type": "text", "text": "{name}", "at": { "x": 40, "y": 60 }, "size": 32,
  "font": "body", "font_bold": "body_bold", "bold": "rarity == 'rare'"
}
```

- Bold text is drawn with `font_bold`. Without it, the regular glyphs are thickened, as for `<b>` in [markup](#bold-italic-and-icons-markup).
- Italic text is drawn with `font_italic`. Without it, the text is drawn upright and warning 3209 is reported.
- With both, `font_bold_italic` is used, then `font_bold`, then `font_italic` (thickened when it is not a bold font).
- Wrapping, alignment, auto-shrink and `max_lines` measure the bold or italic font, so the text still fits. Thickened glyphs keep the width of the regular ones.
- With `markup`, `bold` and `italic` are the base style and the tags add to it: with `"bold": true` all of the text is bold and `<i>` makes a part bold italic. A tag cannot turn the base style off.
- `font_bold`, `font_italic` and `font_bold_italic` need `markup`, or the matching `bold` and `italic`; otherwise they are warning 1101.

## Bold, italic and icons (`markup`)

With `"markup": true` the text (after its `{...}` placeholders are filled in) can use:

- `<b>...</b>` for bold and `<i>...</i>` for italic, nested as you like;
- `{icon:name}` for an inline icon from the design's [`icons`](@/docs/designs.md#icons).

```json
{
  "id": "effect", "type": "text", "markup": true,
  "font": "body", "font_bold": "body_bold", "font_italic": "body_italic",
  "text": "{effect}", "at": { "x": 40, "y": 600 }, "wrap": 670, "size": 28
}
```

with card data such as `"effect": "Gain <b>2 {icon:steel}</b>, then <i>draw</i>."`.

| Field | Default | Meaning |
|---|---|---|
| `markup` | `false` | Turns the markup on |
| `font_bold` | — | Font for bold runs (and for `bold`). Without it, bold is drawn by thickening the regular glyphs |
| `font_italic` | — | Font for italic runs (and for `italic`). Without it, italic runs are drawn upright (warning 3209) |
| `font_bold_italic` | `font_bold`, then `font_italic` | Font for runs that are both |
| `icon_scale` | `1` | Icon height in font sizes |

Icons keep their aspect ratio, sit centred on the capital letters, and wrap with the word they are attached to (`2{icon:steel}` stays together). They are drawn in their own colors. An icon name the design does not know is warning 3209 and is left out; a missing icon file is error 4001. Unknown tags such as `<3` are plain text.

In a design's own template text, `{icon:name}` is kept as it is (it is never an expression), so `"text": "Pay 2 {icon:gold}"` works too. Wrapping, alignment, justification, auto-shrink and `max_lines` all measure the styled text and the icons.

## Text in templates

The `text` value is a [template](@/docs/expressions-templates.md): literal text with `{expression}` holes.

```json
"text": "Level {level} {foil ? '(foil)' : ''}"
"text": "{ing.amount} {ing.unit} {ing.name}"
```

{% raw %}Use `{{` and `}}` for literal braces.{% endraw %}

## Reading values

`@title.at.x`, `@title.at.y`, `@title.text`, `@title.size`, `@title.color`, `@title.line_spacing`, `@title.tracking`, `@title.wrap`, `@title.max_lines` and the bounds (`@title.bounds.*`, which include the effect of wrapping and auto-shrink). See [Names and references](@/docs/expressions-names-and-references.md).

<img class="only-light" src="../images/editor-text-layer-light.png" alt="A text layer selected in the editor" width="1500" height="950">
<img class="only-dark" src="../images/editor-text-layer-dark.png" alt="A text layer selected in the editor" width="1500" height="950">
