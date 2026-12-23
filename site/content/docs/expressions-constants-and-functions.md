+++
title = "Expressions: Constants and Functions"
description = "Name a value or formula once and reuse it in every layer."
+++

A design can give names to values and formulas that several layers use, so a formula is written once instead of being pasted into every layer.

```json
"consts": {
  "tile": 170,
  "gap": "tile / 10",
  "pale": "mix(accent, #FFFFFF, 0.6)"
},
"functions": {
  "tile_x": { "args": { "i": "number" }, "expr": "65 + (i <= 12 ? i : 12) * tile" },
  "has_n": { "args": { "k": "text" }, "expr": "k == 'back' or k == 'forward' or k == 'shortcut'", "note": "Tiles that show a number" }
}
```

Layers use them like params and built-in functions:

```json
"translate": { "x": "tile_x(i)", "y": 40 },
"visible": "has_n(t.kind)",
"box": { "x": 0, "y": 0, "w": "tile - gap", "h": "tile - gap" }
```

## Constants

| Value | Means |
| --- | --- |
| a JSON number | a number |
| `true` / `false` | a bool |
| a string | an [expression](@/docs/expressions.md); the constant has the expression's type (number, bool, text, color, image) |
| a JSON array | a [list constant](#list-constants) |
| an object with `type` and `value` | a [typed constant](#typed-constants) |

- A constant can use params, `canvas.w`, `canvas.h`, `card.id`, `render.*` and the constants **above** it. Not loop names. It can also read a layer's bounds, see [Constants that read layers](#constants-that-read-layers).
- It is evaluated once per card (a constant that reads a layer, at each use).
- A text constant is an expression too, so it needs quotes inside: `"title_prefix": "'No. '"`.
- An expression cannot give a list or a list item (error 3003); write the list as a JSON array or a [typed list](#typed-constants).

### List constants

A constant can be a list, for values every card shares, such as column widths or a table of costs. It is written as a JSON array, and used like a list param: by index, by key, in `repeat` and with `len()`.

```json
"consts": {
  "widths": [120, 80, 80],
  "rows": [{ "name": "Attack", "cost": 2 }, { "name": "Defense", "cost": 3 }]
}
```

- An array of numbers, true/false values or texts becomes a list whose items have one field, `value`: `widths[1].value`, or `"repeat": { "each": "widths", "item": "w" }` and `w.value`.
- An array of objects becomes a list of items. Every item has the same fields as the first, with the same types (number, true/false or text; no colors, images or nested lists). Field names are lowercase letters, digits and `_`.
- The first field is the key: `rows.Defense` is `3` (see [List lookup by key](@/docs/expressions-list-lookup.md)).
- An empty array is error 3003, because the fields of its items are not known. Items with other fields or types than the first are error 1103.
- A list constant has fixed values. It cannot use expressions; to compute a list from params use a list param.
- A list constant's items get their types from the first item, so it cannot have enum or color fields, or defaults. For those, and for an empty list, write a [typed list](#typed-constants).

### Typed constants

A constant written as an object declares its type, and its `value` is fixed, written as it is (not an expression):

```json
"consts": {
  "accent": { "type": "color", "value": "#D1495B" },
  "prefix": { "type": "text", "value": "No. " },
  "types": { "type": "list", "item": "color", "value": ["#E33", "#3A3", "#36C"], "note": "One colour per kind" }
}
```

| Field | Meaning |
| --- | --- |
| `type` | `number`, `text`, `bool`, `color` or `list` |
| `value` | A JSON number, `true`/`false`, a text, a color (`"#RRGGBB"`, `"#RGB"`, with alpha or 16 bit), or for a list an array of items |
| `item` | Lists only: the type of every item, or the fields of the items (see below) |
| `note` | A description, for people and editors; not used when drawing |

- A text value needs no inner quotes: `"value": "No. "` is the text `No. `.
- A value of another type than declared is error 1103 at the value. `"c": { "type": "color", "value": "accent" }` gives `the value of 'c' must be a color like "#RRGGBB", found 'accent'`. For a computed value write the constant as an expression string.
- An unknown `type` or `item` type is error 1103; a missing `type`, `value` or (for a list) `item` is error 1102.

With `item` a type name (`number`, `text`, `bool` or `color`), the list's items are plain values of that type. An item read from the list is the value itself:

```json
"fill": "types[kind]",
"visible": "len(types) > 2",
"repeat": { "each": "types", "item": "c" }
```

Here `types[kind]` is a color and the loop name `c` is a color; `last(types)` and, for a text list, `names.Fire` (the text itself) work the same way. List functions read the items' values: `sum(costs)`, `join(names, ', ')`, `has(names, 'Fire')`. Every item must have the item's type ("item 1 of 'types' must be a color", error 1103), and an empty list, `"value": []`, is allowed.

With `item` an object, the items are objects with those fields, written as in a [list param's `item`](@/docs/params.md#item-fields): a type name per field, or `{ "type", "options", "default" }` for an enum field or a field with a default:

```json
"rows": {
  "type": "list",
  "item": {
    "name": "text",
    "kind": { "type": "enum", "options": ["attack", "defense"] },
    "tint": { "type": "color", "default": "#888888" }
  },
  "value": [{ "name": "Strike", "kind": "attack", "tint": "#D1495B" }, { "name": "Guard", "kind": "defense" }]
}
```

The items are read like those of a list param: `rows[0].tint`, `rows.Guard.kind`, `"repeat": { "each": "rows", "item": "r" }` and `r.name`. A field an item leaves out gets its default (an enum field without one, its first option). An unknown field, a value of the wrong type or a word that is not one of the options is error 1103 at that field.

Typed constants work in designs and in [definitions files](@/docs/params.md#sharing-params-and-constants-between-designs), like other constants.

### Constants that read layers

A constant may read a layer, such as `"edge": "@frame.bounds.right + gap"`, so a number is named once and used wherever it is needed:

- The constant is worked out where it is used, in the same frame as the layer that uses it, so it follows `translate` and layouts like a direct `@frame...` would.
- A constant that uses such a constant is handled the same way. Constants that do neither stay ordinary constants, wherever they are in the list.
- A constant that reads a layer also sees the ordinary constants below it.
- These constants can be used by layers, but not by `functions` and not by `canvas` (a function cannot read layers, and the canvas comes before them).
- A layer that reads the constant must not be one the constant reads, even through other layers: that cycle is error 3004 when the card is drawn.

## Functions

| Field | Meaning |
| --- | --- |
| `args` | The arguments: an object of name to type (`number`, `text`, `bool`, `color`), in order, or an array of names (all numbers): `["i", "j"]` |
| `expr` | The body: an expression with the arguments, params, constants and the functions **above** this one |
| `note` | A description of the function, shown in the editor |

- Call a function like a built-in one: `tile_x(i)`. The number and types of the arguments are checked when the design loads (error 3003). Nothing is converted: with `"args": { "k": "text" }`, `has_n(2)` is "argument 1 of has_n() must be a text, got a number". An argument type that is not one of the four is error 1103.
- The return type is the type of `expr`.
- The body cannot read layers or loop names; pass what it needs as arguments. A function cannot call itself or a function below it, so there is no recursion.
- A function may take a built-in's name. Its body sees only the functions above it, so inside its own body the name is still the built-in. For example, `"round": { "args": { "v": "number" }, "expr": "round(v * 2) / 2" }` rounds to halves, and every later `round(...)` in the design calls this function. The loader gives warning 1113.
- An error while a body is evaluated (such as a division by zero) is reported at the body, `/functions/<name>/expr`, with the card's id.
- Functions can also come from [definitions files](@/docs/params.md#sharing-params-and-constants-between-designs) and [components](@/docs/layer-group.md#functions-and-fonts-in-components). They come before the design's own, so the design's functions can call them; a design function of the same name replaces a shared one. Two shared files that define one name differently are error 1119.
- A function never sees a component's params, not even a function written in that component: give it the value as an argument.

## Names

Constant and function names follow the identifier rule `[a-z_][a-z0-9_]*` and must not be a param, a reserved word, or another constant or function (error 1106). A loop name in a layer can hide a constant inside that layer.

A name may equal a built-in function's name. A constant with such a name works, because a bare name is a value and calls of the built-in still work. A **function** with a built-in's name replaces that built-in in this design, and the design gets warning 1113: calls to it run the design's function. See [Functions](@/docs/expressions-functions.md#names-of-functions-and-other-names).

## In the editor

With nothing selected, the inspector lists the design's constants and functions with fields to change them, and **Add** buttons. Expression fields suggest them as you type. See [Builder: Inspector](@/docs/builder-inspector.md).

A function's `note` is its description in expression fields: the suggestion list, the tooltip when you hover a call and the signature help show it. Without a note they show "A design function".
