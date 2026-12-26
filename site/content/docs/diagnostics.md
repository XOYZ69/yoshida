+++
title = "Diagnostics"
description = "How problems are reported, and every error code with its fix."
+++

Every problem yoshida finds is a **diagnostic** with a severity, a stable numeric code, a place and a message. Loading and checking report **all** problems, not just the first, and rendering starts only when there are zero errors.

| Severity | Meaning |
| --- | --- |
| `error` | The project cannot be rendered. Fix it |
| `warning` | Rendering works but something is probably wrong (a text was cut, a font is missing) |
| `hint` | Information only |

Codes are stable and never reused. The first digit groups them: 1xxx file and format, 2xxx card data, 3xxx expressions and layout, 4xxx assets, 5xxx limits, 6xxx card review.

## Reading a message

On the command line:

```txt
designs/tour.design.json:41:17: error[3002]: unknown name 'levl'
  at /layers/4/repeat/count (expression bytes 0..4)
  hint: did you mean 'level'?
```

`file:line:column`, severity and code, the message (with `card <id>:` in front when it belongs to one card), the JSON pointer of the field, the byte range inside an expression when there is one, and a hint. Hints such as *did you mean 'color'?* come from a closest-name search over the valid names.

### Habits from other languages

Some operators and forms from other languages are not in yoshida. The error says what to write instead:

| You write | Error | Hint |
| --- | --- | --- |
| `&`, `&&` | 3001 unexpected '&' | use 'and' |
| `\|`, `\|\|` | 3001 unexpected '\|' | use 'or' |
| `!` | 3001 unexpected '!' | use 'not' |
| `^`, `**` | 3001 unexpected '^' or '**' | use pow(a, b) |
| `=` | 3001 unexpected '=' | use '==' to compare |
| `<>` | 3001 unexpected '<>' | use '!=' for not equal |
| `1e3` | 3001 unknown unit after a number | exponent notation is not supported; write 1000 |
| `.5` | 3001 unexpected '.' | write 0.5 |
| `7%3` | 3001 | put spaces around % for the remainder: 7 % 3 |
| `'a' + b` | 3003 'needs numbers' | join text with a template, e.g. "{a} {b}" |

## JSON shape

`yoshida check --format json`, `yoshida render --format json`, the server's 422 response and the WebAssembly module all use this object per diagnostic:

```json
{
  "severity": "error",
  "code": 3002,
  "file": "designs/tour.design.json",
  "path": "/layers/4/repeat/count",
  "line": 41,
  "col": 17,
  "span": [0, 4],
  "message": "unknown name 'levl'",
  "hint": "did you mean 'level'?",
  "card": null
}
```

| Field | Meaning |
| --- | --- |
| `severity` | `error`, `warning` or `hint` |
| `code` | Number from the table below |
| `file` | Project path of the file; empty for project-wide problems |
| `path` | JSON Pointer to the field (`/layers/3/box/x`; inside groups `/layers/2/layers/0/box/x`) |
| `line`, `col` | 1-based position in the file (0 when unknown) |
| `span` | `[start, end]` byte range inside the expression string, or `[0, 0]` |
| `message` | What is wrong |
| `hint` | What to try, or `null` |
| `card` | The card id for render-time problems, or `null` |

## In the editor

The [Problems panel](@/docs/builder-problems.md) collects them, groups identical problems from many cards into one block and jumps to the field, the card or the line when you click.

## Codes

### 1xxx: files and format

| Code | Severity | Meaning |
| --- | --- | --- |
| 1001 | error | JSON syntax error |
| 1101 | error | Unknown field (also: `id_prefix` or `args` on a group without `include`; `rows`, `cell` or `origin` in a `repeat` without `columns`; `columns`, `w` or `row_gap` in a `layout` that is not a grid; `item` on a typed constant that is not a list) |
| 1102 | error | Missing required field (also: a CSV file that no set uses is a *warning* with this code) |
| 1103 | error | Wrong JSON type for the field's kind, or a word that is not one of an enum's options (also: a [typed constant](@/docs/expressions-constants-and-functions.md#typed-constants) whose value, or an item of it, does not have the declared type, or an unknown constant or item type) |
| 1104 | error | `format` missing |
| 1105 | error | Unsupported `format` version |
| 1106 | error | Param, constant or function name is invalid, is a reserved word, or collides with another param, constant or function name |
| 1107 | error | Param has neither `default` nor `required` (not reported for a component's params: those without a default must be given by `args`) |
| 1108 | error | Duplicate or invalid layer id |
| 1109 | error | Polygon has fewer than 3 points (2 for an open polygon); only checked when every point is written out |
| 1110 | error | Image `w` and `h` both `auto` |
| 1111 | error | `repeat` needs exactly one of `count` / `each`, or `columns` and `rows`; a polygon needs exactly one of `points` / `shape`; a point run needs exactly one of `count` / `each` |
| 1112 | error | `extends` across different layer types (including a group), or of a divider |
| 1113 | warning | A design function has the name of a built-in function; the design's function is used in this design instead of the built-in |
| 1114 | warning | A rect, ellipse, path or closed polygon has a `stroke` but no `fill` (and no `gradient`), so it is filled opaque white. Add `"fill": "#00000000"` for an outline, or a color to fill it on purpose. Not reported for an open polygon or an arc with `"pie": false`, which have no fill |
| 1115 | warning | A `barcode` layer sets a field its `format` does not read (for example `logo` on a Code 128, or `label` on a QR code) |
| 1116 | error | `clip_to` names the layer itself, or a layer that is not a `rect`, `ellipse`, `polygon` or `path` |
| 1117 | error | `args` of an include group names a param the component does not declare |
| 1118 | error | A component param without `default` gets no value in the include group's `args` |
| 1119 | error | Two shared files (definitions files or components) define a function or font of the same name differently; names both files |
| 1120 | error | A path layer's `d` (without `{…}` placeholders) is not valid SVG path data; the message gives the byte where reading stopped |
| 1121 | error | A set's `back` or `sheet.last` in yoshida.json names a set or card that does not exist (or a back set without cards), `last: "back"` with no `back`, or a reserved `last` on a 1x1 sheet |
| 1122 | error | A language code in `languages` or a strings file is not valid or is listed twice, a strings file's `lang` does not match its name, or `--lang` names a language the project does not have (or the project has no `languages`); see [Translation](@/docs/translation.md) |
| 1123 | warning | A string in a strings file matches no text of the project (unknown card file, card or layer, or a field that is not translated), or a target language has no strings file |
| 1124 | hint | `check --lang`: a text has no string in that language, so it is drawn in the source language. `check` without `--lang`: how many such texts a language has |
| 1125 | warning | `output_name` in yoshida.json gives two cards the same file name, so they cannot be exported together; add `{id}`, `{n}` or `{set}`. See [File names](@/docs/project-layout-and-manifest.md#file-names) |
| 1201 | error | File not found |
| 1202 | error | CSV syntax error (also a missing header row, or a row with the wrong number of fields) |
| 1203 | error | Path escapes the project root |

### 2xxx: card data

| Code | Severity | Meaning |
| --- | --- | --- |
| 2001 | warning | Card sets an unknown param |
| 2002 | error | Value outside `min` / `max` / `max_length`. A warning for a string in a strings file that is longer than `max_length`: it is still drawn |
| 2003 | error | Required param missing |
| 2004 | error | Duplicate card id |
| 2005 | error | Card id not safe as a file name |
| 2006 | error | Card value has the wrong type, or is not an enum option |

### 3xxx: expressions and layout

| Code | Severity | Meaning |
| --- | --- | --- |
| 3001 | error | Expression syntax error |
| 3002 | error | Unknown name or function |
| 3003 | error | Type mismatch or wrong function arguments |
| 3004 | error | Reference or `extends` cycle (also: an iteration reading a later one, a group's `translate` or `args` reading a layer inside it, a component that includes itself) |
| 3005 | error | Reference to a repeated layer without an iteration index, or into nested repeats; `clip_to` naming a repeated layer, or a layer in a repeated group that does not hold the clipped layer |
| 3006 | error | Unit not valid in this field |
| 3101 | error | Negative width or height (at render time) |
| 3102 | error | List index or iteration index out of range, or `last()` of an empty list (at render time) |
| 3103 | error | Math error (division by zero, empty list average/min/max, result not a finite number, value outside a function's domain) (at render time) |
| 3104 | error | List lookup by a key no item has (at render time) |
| 3105 | error | Text is not a valid date, time or date-time, or a date token is used on a time-only value (at render time) |
| 3106 | error | Text result over 10 000 bytes (at render time) |
| 3107 | error | Argument out of range: `roman` outside 1 to 3999, an empty `part` separator, `rand_int` with `lo` greater than `hi` (at render time) |
| 3108 | error | QR code text too long for its error correction level (at render time) |
| 3109 | error | An `anchor`, `align`, `fit` or `flip` expression gives a word that is not one of the options, or a baseline anchor on a layer that is not text (at render time) |
| 3110 | error | A polygon whose points come from point runs has fewer than 3 points (2 for an open polygon) (at render time) |
| 3111 | error | A `barcode` layer's text cannot be encoded: characters the format does not hold, text too long for the symbol (at render time) |
| 3112 | error | An EAN, UPC or ITF-14 text has the wrong number of digits, or a wrong check digit (at render time) |
| 3113 | error | An arg does not fit its component param: not one of the `options`, not a whole number for an `integer`, outside `min`/`max` or longer than `max_length` (at render time) |
| 3114 | error | A repeat grid's `columns` or `rows` is below 1 or not a finite number, or a grid layout has fewer than 1 column or a column narrower than 0 (at render time) |
| 3115 | error | A path layer's `d` for this card (built from `{…}` placeholders) is not valid SVG path data; the message gives the byte where reading stopped (at render time) |
| 3201 | warning | Text truncated by `max_lines` |
| 3202 | hint | Layer entirely outside the canvas |
| 3203 | warning | Text does not fit `max_width` / `max_height` even at `min_size` |
| 3204 | warning | A module of a QR code or barcode is smaller than one pixel |
| 3205 | warning | A QR code or barcode has little contrast against its fill, or is lighter than it |
| 3207 | warning | A QR code with `logo` is not at level `high`, or the cleared middle covers more than 20 % |
| 3208 | warning | A module of a QR code prints narrower than 0.5 mm, of another code narrower than 0.25 mm, at the canvas `dpi` |
| 3209 | warning | Text with `markup` uses an icon the design does not know (left out), or `<i>` or `italic` without `font_italic` (drawn upright) |
| 3213 | hint | A `barcode` text was changed to fit its format: a leading 0 added to ITF digits, start and stop added to Codabar |
| 3214 | warning | A 1D code's label is wider than its bars, or the box is too short for bars and label (the label is left out) |
| 3215 | warning | A repeat grid has more iterations than `columns` x `rows` cells; the rest are left out |
| 3216 | warning | An image layer's `source` rectangle has nothing of the picture in it; nothing is drawn |
| 3217 | warning | A text is drawn below 80 % of its size in the source language, because auto-shrink had to make a longer string fit (`check`, and the editor's [language check](@/docs/translation.md#language-check)) |

### 4xxx: assets

| Code | Severity | Meaning |
| --- | --- | --- |
| 4001 | error | Image not found or unreachable (placeholder in preview) |
| 4002 | error | Image could not be decoded |
| 4003 | warning | Neither the font nor the bundled fallback fonts have glyphs for some characters (drawn as boxes) |
| 4004 | error | Font name not declared in `fonts` |
| 4005 | warning | Font file missing or not a TrueType/OpenType font; the default font is used |

### 5xxx: limits

| Code | Severity | Meaning |
| --- | --- | --- |
| 5001 | error | A limit was exceeded: canvas size, layers after repeat (the message names the layers that use most of it), repeat iterations, group nesting, cards per set, image size. Most can be [raised](@/docs/limits-and-versioning.md#raising-a-limit). See [Limits and Versioning](@/docs/limits-and-versioning.md) |

### 6xxx: card review

Only from `yoshida check`, in a project with a [`qa.json`](@/docs/qa-review.md#on-the-command-line).

| Code | Severity | Meaning |
| --- | --- | --- |
| 6001 | error | A card is marked as needing changes in `qa.json`, or has an open comment |
| 6002 | warning | The card or its design changed since it was approved; more than 5 such cards are one message with the count per set |
| 6003 | warning | The card is not reviewed; more than 5 such cards are one message with the count per set |

## Common fixes

| You see | Usually means | Try |
| --- | --- | --- |
| `1101 unknown field 'colour'` | A typo | Use the hint: `color` |
| `1107` | A param with no default | Add `"default"` or `"required": true` |
| `1108` | Two layers with the same id, maybe in different groups | Rename one (the editor updates references) |
| `3002 unknown name` | Typo in a param or `@layer` | Check [Names and references](@/docs/expressions-names-and-references.md) |
| `3003` in a text | A list or item inside `{...}` | Use a field or an index |
| `3003` on a list constant | An empty list, or an expression that gives a list | Write the items as a JSON array; for an empty list, or items with colors, enums or defaults, write a [typed list constant](@/docs/expressions-constants-and-functions.md#typed-constants) |
| `3002` in `args` | Fixed text without quotes, `"label": "Fire"` | Quote it inside the string: `"'Fire'"` |
| `1118` | An include without a value for a component param | Add it to the group's `args`, or give the param a `default` in the component |
| `3005` | Referencing a layer that uses `repeat` | Pick an iteration, `@layer[0].bounds.cx`, or reference a group around it |
| `5001 ... visible layers after repeat` | A card draws more layers than the limit (500 by default) | Hide variants with `visible`, see [the layer limit](@/docs/repeat.md#the-layer-limit), or raise the limit with [`YOSHIDA_MAX_LAYERS`](@/docs/limits-and-versioning.md#raising-a-limit) |
| `3006` | `%` in `size`, `radius`, ... | Use `vw` or `vh` |
| `3104` | `stats.Speed` on a card without that key | Add the item, or check spelling and case; `get(stats, 'Speed', 0)` gives a fallback |
| `3103` from `avg`, `min` or `max` | An empty list | Guard with `len(list) > 0`, or give a fallback in the expression |
| `3105` | A date that is not `YYYY-MM-DD` | Use the ISO form; see [Dates and times](@/docs/expressions-functions-dates.md#accepted-text) |
| `1113` | A design function named like a built-in | Rename the function, or keep the name on purpose: the design's function is used in this design |
| `4001` | Image path wrong, URL unreachable | Fix the path; with `--preview` you get a placeholder |
| `4005` | Font file missing | Add the file, or fix the `fonts` path |
