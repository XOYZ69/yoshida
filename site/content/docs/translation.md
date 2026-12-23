+++
title = "Translation"
description = "Make the same cards in several languages: languages in yoshida.json, one strings file per language, render --lang."
+++

A project can be made in more than one language. The designs and card data stay in one language, the *source*. Every other language, a *target*, has its texts in one file, `lang/<code>.strings.json`. `yoshida render --lang en` draws the cards with those texts in place of the source texts. A project without `languages` works exactly as before.

## Languages in `yoshida.json`

```json
{
  "format": 1,
  "name": "Cocktails",
  "languages": { "source": "de", "targets": ["en", "fr"] }
}
```

| Field | Meaning |
|---|---|
| `source` | Required. The language the designs and card data are written in |
| `targets` | The languages the project is translated into. Each one may have `lang/<code>.strings.json` |
| `note` | Free text, ignored |

A language code is 2 or 3 lowercase letters, optionally followed by parts after `-`: `en`, `de`, `fil`, `pt-BR`, `zh-Hant`. yoshida does not check that the code is a real language. A code listed twice (the source counts too) is an error [1122].

## The strings file

`lang/en.strings.json` holds the English texts of the project:

```json
{
  "format": 1,
  "lang": "en",
  "cards": {
    "cards/cocktails.cards.json": {
      "002": { "cocktail_name": "Bird of Paradise", "tagline": "alcohol-free, tropical" }
    }
  },
  "designs": {
    "designs/cocktail.design.json": { "strength_label.text": "STRENGTH" }
  }
}
```

| Field | Meaning |
|---|---|
| `format` | `1` |
| `lang` | The language of the file. It must match the code in the file name [1122] |
| `cards` | Card texts: card file, then card id, then field to text |
| `designs` | The text of text layers: design or component file, then `"<layer id>.text"` to text |
| `note` | Free text, ignored |

The file is plain JSON so that other tools can write it: a translation service, an agent or a spreadsheet export. `yoshida check` validates it, and `yoshida fmt` formats it like every JSON file. The schema is `schema/strings.schema.json`.

### Card texts

Cards are keyed by the file their values are written in: the `*.cards.json` or `*.csv` file of the set. A set without card data has one card, `preview`, keyed by its design file. Then comes the card `id`, then the field:

- A **text param** by its name: `"cocktail_name": "Bird of Paradise"`. A card that leaves the param out shows its `default`, and the string translates that default for this card.
- A **text field of a list item** by `param.<index>.field`, the index counted from 0: `"steps.0.name": "Shake"`. Instead of the index, the item's key works too: `"steps.Rühren.name": "Stir"`. The key is the item's first text field, as written in the source language. The index wins when both are given, and a key made only of digits is read as an index, never as a key.

Only text is translated. Numbers, colors, bools, images and enum params (and enum fields of list items) are the same in every language. To switch an enum option per language, use [`lang`](#lang-in-expressions).

### Design texts

The `text` of a text layer is keyed by the file the layer is written in and its id as written there: `"strength_label.text"`. A layer of a [component](@/docs/layer-group.md) is keyed under the component file, with the id from the component (not with the include's `id_prefix`). So one string translates the component everywhere it is included.

A design string is a [template](@/docs/expressions-templates.md) like the source text. It can use `{…}` with the same names as the layer's own text, and `<b>` markup. A string that is not a valid template is an error at its place in the strings file, and the layer draws the source text.

Only the `text` of text layers is translated. Other fields that show words (a barcode's `text`, `alt`) are not. Use `lang` in an expression for them.

### `translate: false`

A text param that is never translated (an id, a URL, a product code) says so:

```json
"params": {
  "sku": { "type": "text", "default": "", "translate": false }
}
```

A list item field says it in its object form: `"item": { "name": "text", "url": { "type": "text", "translate": false } }`. Strings for such fields are reported as unused [1123].

## `lang` in expressions

The name `lang` is the language the card is drawn in, as text: the target with `--lang`, the source language without it, and `""` in a project without `languages`. A design can switch on it, for example to pick a column of a catalog:

```json
{ "id": "glass", "type": "text", "text": "{lang == 'de' ? glass.de : glass.en}" }
```

A param, constant, function argument or loop name called `lang` takes its place in that design, as for [`pi`](@/docs/expressions-names-and-references.md).

## On the command line

```sh
yoshida render cocktails --lang en        # into cocktails/out/en/<set>/
yoshida check cocktails --lang en         # also a hint for every text without a string
yoshida check cocktails                   # every strings file, its cards evaluated, no hints
```

`render --lang` writes into a folder named after the language below `--out`, so the languages do not overwrite each other. `--lang` with the source language draws the source texts and also writes into `out/<source>/`. Without `--lang`, everything is drawn in the source language and written where it always was.

A text without a string is drawn in the source language. `check --lang` gives a hint for each one [1124], at the place in the card data or design where the source text is written. Texts without letters need no translation and get no hint: numbers, symbols, and texts that are only `{…}` and markup.

## Diagnostics

| Code | Severity | Meaning |
|---|---|---|
| 1122 | error | `languages` or a strings file names a language that is not valid, listed twice, or not one of the project's languages; `--lang` with an unknown language or in a project without `languages` |
| 1123 | warning | A string matches no text of the project (a card, file or layer that does not exist, or a field that is not translated), or a target language has no strings file |
| 1124 | hint | `check --lang`: a text has no string in that language, so the source text is drawn |
