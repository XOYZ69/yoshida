# Tabletop Simulator dice

Six-sided dice as images for Tabletop Simulator's custom dice: one 1024 x 1024 image per die, with the six faces laid out by a repeat grid. Four dice, one per card: classic pips, red pips, numbers, and a damage die with words on two faces.

```sh
yoshida check examples/tts-die
yoshida render examples/tts-die --out out
```

Each die is one PNG in `out/dice/`. In Tabletop Simulator, add a custom die (Objects, Components, Custom, Dice), pick the six-sided type and use the PNG as its image. The image follows the six-sided template:

- the top third is not used (it is filled with the die's colour);
- faces 1, 2 and 3 fill the middle row, faces 4, 5 and 6 the bottom row, each a third of the width;
- faces 4 and 6 are upside down, as the template expects.

| Card | Look |
| --- | --- |
| `classic` | Black pips on off-white, the defaults |
| `red` | White pips on red |
| `numbered` | Numbers instead of pips (`"style": "numbers"`) |
| `damage` | Its own labels per face, from the `faces` list param: MISS, 1, 1, 2, 2, CRIT |

What it shows:

- **Repeat grid**: the face group has `"repeat": { "count": 6, "index": "f", "columns": 3, "cell": { "w": "side", "h": "side" } }` and moves each face into its cell with `"translate": { "x": "cell.x", "y": "side + cell.y" }`.
- **A group turned per iteration**: `"rotate": "f + 1 in [4, 6] ? 180 : 0"`. A group turns around the centre of its bounds, and the face background fills the cell, so faces 4 and 6 turn in place.
- **A grid inside a grid**: the pips are one ellipse repeated over a 3 x 3 grid (`columns` and `rows` without `count`). Its `col`, `row` and `cell` hide the face's; the face number is still there as `f`.
- **A design function**: `pip_on(n, k)` says whether face `n` has a pip at spot `k` of the 3 x 3 grid, and is the pips' `visible`.
- **Constants**: `side` is a third of the canvas width; the pip size and spacing follow from it.
- **Enum and list params**: `style` switches between pips and numbers; `faces` holds a label per face, read as `faces[f].label`. Long labels shrink to fit (`max_width`).
- **No font files**: the labels use the bundled default font.
