+++
title = "Project Layout and Manifest"
description = "A project folder, its paths and the yoshida.json manifest."
+++

A **project** is a folder. All paths inside project files are relative to the project root, use `/` as separator and must not escape the root (a `..` that climbs above the root is error 1203).

```txt
my-cards/
  yoshida.json                 project manifest (optional)
  designs/<name>.design.json   designs
  cards/<name>.cards.json      card data (JSON)
  cards/<name>.cards.csv       card data (CSV)
  assets/...                   images and fonts, any structure
  qa.json                      card review state, written by the editor (optional)
  .yoshida/                    caches, never committed
```

The tool finds files by their endings (`.design.json`, `.cards.json`, `.cards.csv`), wherever they are in the project, so the `designs/` and `cards/` folders are a convention, not a requirement. The editor creates and uses them.

Folders named `.git`, `.yoshida`, `node_modules` or `out` are skipped at any depth when a project is read, by the command line and by the editor (opening a folder, a `.yoshida` file or a `.zip`). Files in them are not listed, so designs and card files there are not found by their endings, and cards rendered to the default `out/` folder are not read back. The editor leaves these files out of the project entirely. The command line still reads a file there when `yoshida.json` or a design names its path, so keep fonts, images and set files out of these folders. The command line also skips `zig-out` and `.zig-cache`.

All files are UTF-8 without a byte-order mark. JSON follows RFC 8259: no comments and no trailing commas. Use the `note` field (any object accepts one) for comments.

Every JSON file has `"format": 1`. Missing is error 1104, an unsupported version is 1105. A `"$schema"` key is allowed at the top of a file and ignored (see [Formatting and Schemas](@/docs/formatting-and-schemas.md)).

## Sets

A **set** is one card file rendered with one design. Output files are written to `<out>/<set name>/<card id>.png`.

How sets are found:

1. Every entry in the manifest's `sets` array is a set.
2. Every `*.cards.json` file not already listed names its own design (`"design": "designs/x.design.json"`) and becomes a set, named after the file (`monster.cards.json` becomes `monster`; the name is the file name up to the first dot).
3. A `*.cards.csv` file must be listed in the manifest, because CSV cannot name its design. An unlisted CSV file is warning 1102.
4. A design that no set uses becomes a set with no card data: it renders **one** card with all defaults. That is how the hello-world project in [Getting Started](@/docs/getting-started.md) works.

## The manifest `yoshida.json`

Optional. Needed for CSV card data and for naming sets explicitly.

```json
{
  "format": 1,
  "name": "My Cards",
  "sets": [
    { "name": "core", "design": "designs/monster.design.json", "cards": "cards/core.cards.csv" }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `format` | yes | `1` |
| `name` | no | Display name of the project |
| `note` | no | Comment |
| `sets` | no | Array of sets, below |
| `discover` | no | `true` (default) finds sets by file ending, as listed under [Sets](#sets). `false` uses only the sets listed in `sets`: a card file or design that is not listed is not a set |
| `utc_offset` | no | Hours from UTC for `render.date` and `render.time`: a number from -14 to 14, fractions allowed. Default `0`. See [Time zone](#time-zone) |
| `output_name` | no | A template for the names of the written files, such as `"{set}_{id}_{lang}"`. Default: `{set}/{id}`. See [File names](#file-names) |
| `languages` | no | `{ "source": "de", "targets": ["en"] }`: the languages the cards are made in, with the texts of each target in `lang/<code>.strings.json`. See [Translation](@/docs/translation.md) |

| Set field | Required | Meaning |
| --- | --- | --- |
| `design` | yes | Path to the design file |
| `cards` | no | Path to a `.cards.json` or `.cards.csv` file. Without it the set renders one card with defaults |
| `name` | no | Set name, used for the output folder and `--set`. Default: `set1`, `set2`, ... by position |
| `title` | no | A name for people, shown in the editor's set lists (for example `"Red monsters"`). `name` stays the identifier: folders, `--set`, `back` and `qa.json` use it. Has no effect on rendering or output |
| `canvas` | no | Replaces canvas fields of the design for this set only: any of `width`, `height`, `dpi`, `bleed` (plain numbers) and `background` (a color string). See [Set overrides](#set-overrides) |
| `params` | no | Replaces param defaults of the design for this set only: an object of param name to value. See [Set overrides](#set-overrides) |
| `group` | no | Heading of the set in the editor's **Set** picker and set lists. Default: the design's name, so the sets of one design sit together. Has no effect on rendering or output |
| `output_name` | no | Names this set's files instead of the project's `output_name`. See [File names](#file-names) |
| `sheet` | no | The set's deck sheets: `{ "cols": 10, "rows": 7, "last": "back" }`. See [Sheets and backs](#sheets-and-backs) |
| `back` | no | The set's back card: `"SET"` (the first card of that set) or `"SET:ID"`. See [Sheets and backs](#sheets-and-backs) |

With `"discover": false` rules 2 and 4 above are off, so a project with a manifest can keep spare designs and card files that are not rendered. A `discover` that is not `true` or `false` is error 1103.

Unknown manifest fields are error 1101 with a "did you mean" hint. A path that leaves the project is 1203; a missing file is 1201.

## File names

`output_name` names the files a render or an export writes, without the extension. The project's applies to every set; a set's own replaces it, and [`--name`](@/docs/command-line.md#where-the-files-go) replaces both for one run. A `/` makes folders. Without a template a card is `<set>/<card id>` and a PDF or sheet is `<set>`.

```json
{ "format": 1, "output_name": "{set}_{id}_{lang}" }
```

| Placeholder | Stands for |
| --- | --- |
| `{project}` | The manifest's `name` |
| `{set}`, `{set_title}` | The set's name; its `title`, or its name without one |
| `{design}` | The design's name |
| `{id}` | The card's id |
| `{n}` | The card's number in the set from 1, padded with zeros to the same length (`01` to `12`) |
| `{lang}` | The language the cards are drawn in; empty in a project without `languages` |
| any other name | That param of the design: text, number, bool or enum |

- An empty value takes the `_`, `-`, `.` or space before it along (or the one after it, at the start of a name): `{set}_{id}_{lang}` is `forge_fire` in a project without languages.
- A PDF or a sheet holds many cards, so `{id}`, `{n}` and params are empty for it. A template without `{set}` or `{set_title}` leaves it the set's name. Sheets add `-1`, `-2` and so on when a set takes several.
- Characters that file systems refuse (`/ \ : * ? " < > |`) become `-` in a value, a name Windows reserves (`con`, `nul`, `com1`) gets a `_`, and a name longer than 150 bytes is cut. A name never leaves the output folder: `..`, `\` and a leading `/` in the template are error 1103, like an unknown placeholder.
- Two cards with the same name are an error before anything is written (upper and lower case count as the same); `yoshida check` warns about them [1125].
- With `--lang`, files go into a folder named after the language, unless the template has `{lang}`.

## Set overrides

Two sets can use one design with small differences, for example the same card layout in two sizes or with another default title. A set's `canvas` and `params` replace those parts of the design **for that set only**; the design file is not changed and other sets of it keep their own values.

```json
{
  "format": 1,
  "sets": [
    { "name": "standard", "design": "designs/monster.design.json", "cards": "cards/monsters.cards.json" },
    {
      "name": "mini",
      "design": "designs/monster.design.json",
      "cards": "cards/monsters.cards.json",
      "canvas": { "width": 375, "height": 525 },
      "params": { "frame": "#B08D57" }
    }
  ]
}
```

- Canvas values are plain numbers (and a color string for `background`), not expressions. `width` and `height` must be more than 0; `dpi` and `bleed` 0 or more. Other canvas fields keep the design's value, which may be an expression of the params.
- A param value is checked like a value in card data (type, `min`, `max`, `max_length`, enum options): a wrong one is error 2006 or 2002. A name that is not a param of the design is error 1101. A card still replaces the default with its own value.
- An override makes the set load its own copy of the design, so layer sizes that depend on the canvas follow it.

## Sheets and backs

A set can say how its cards go on deck sheets (the images a tabletop simulator loads, see [Sheets](@/docs/command-line.md#sheets)) and which card is its back. `yoshida render --sheet auto` and the editor's sheet export use these values.

```json
{
  "format": 1,
  "sets": [
    {
      "name": "numbers",
      "design": "designs/card.design.json",
      "cards": "cards/numbers.cards.json",
      "sheet": { "cols": 10, "rows": 7, "last": "back" },
      "back": "back"
    },
    { "name": "back", "design": "designs/back.design.json", "cards": "cards/back.cards.json" }
  ]
}
```

| `sheet` field | Required | Meaning |
| --- | --- | --- |
| `cols` | yes | Cells across, a whole number from 1 to 100 |
| `rows` | yes | Cells down, 1 to 100 |
| `last` | no | The bottom-right cell of every sheet: `"none"` (a card like the others, the default), `"blank"` (empty), `"back"` (the set's `back`) or `"card:ID"` (the card `ID` of this set, which is then not also placed as a front) |

- With a `last` other than `none`, each sheet holds `cols x rows - 1` cards and the last cell is the same on every sheet.
- `back` names a set and optionally one of its cards: `"back"` is the first card of the set `back`, `"back:blue"` its card `blue`. Besides `last: "back"`, it is the back of the set's cards in a [print layout](@/docs/command-line.md#print-layout) when `--back` is not given. A set used as another set's back is not rendered as sheets or print pages of its own unless `--set` names it.
- A `sheet` that is not an object, a `cols` or `rows` that is missing or not a whole number from 1 to 100, a `last` that is not one of the four forms, or a `back` that is not `SET` or `SET:ID` is error 1103; an unknown field in `sheet` is 1101.
- A `back` that names a set or card that does not exist (or a set without cards), a `last: "card:ID"` for a card the set does not have, `last: "back"` in a set without `back`, and a reserved `last` on a 1x1 sheet are error 1121.
- The command line's `--sheet COLSxROWS`, `--sheet-last` and `--back` replace these values for one run.

## Time zone

`utc_offset` sets the project's time zone for the expressions `render.date` and `render.time`, as a **fixed offset in hours** from UTC. `render.now` is not affected: it is always UTC.

```json
{
  "format": 1,
  "utc_offset": 5.5
}
```

- The default is `0`, UTC. A value outside -14 to 14 is error 1103 when the project loads.
- A fixed offset does not follow daylight saving time, and named zones such as `Europe/Berlin` are not supported. For a zone with summer time, change the number when the clocks change (for example `2` in summer and `1` in winter for Central European Time).
- In the editor, the project settings show the offset with a **use my browser's offset** button, which fills in the offset of the browser's time zone. Previews use the current time, and an export uses the time it started.
- On the command line, `--utc-offset HOURS` replaces the value for one run. See [Command Line](@/docs/command-line.md#yoshida-render).

The functions that use the date and time are on [Dates and times](@/docs/expressions-functions-dates.md).

## Assets

Images and fonts can live anywhere. Reference them by project path, for example `"src": "assets/images/art.png"` or `"fonts": { "body": "assets/fonts/Body.ttf" }`. Paths in image fields can also be templates (`"src": "assets/{card_type}.png"`) or `https://` URLs. See [Layer: image](@/docs/layer-image.md) and [Designs](@/docs/designs.md).

## Several designs in one project

Put each design in `designs/`, give each its own card file, and the project has one set per pair. The editor's **New design…** command (in the project menu, or at the foot of the **Set** picker in the toolbar) creates a blank design together with its card file. The **Set** picker switches between them.

The project menu's **Add set…** adds a card file for a design and lists it in `yoshida.json` under its own name. **New project…** starts with a manifest that lists its one set.

## `.yoshida/`

Reserved for caches. Do not commit it. A backup downloaded from the editor keeps what only the browser had (pictures of approved cards, watch pins) in `.yoshida/editor/`; the command line ignores it (see [Search, replace and backups](@/docs/search-and-backup.md#backups)).

## Card review: `qa.json`

The editor can record a review per card: unreviewed (the default), approved or needs changes, plus any number of comments, each optionally pinned to a spot on the card. The state is kept in `qa.json` at the project root, so commit it with the rest. `yoshida check` [reports it](@/docs/qa-review.md#on-the-command-line), `yoshida render` ignores it and `yoshida fmt` formats it like any JSON file. The schema is `schema/qa.schema.json`. Format 1 files (one note per card) are read and rewritten as format 2 the next time the editor saves.

```json
{
  "format": 2,
  "cards": {
    "cards/forge.cards.json": {
      "bs-01": { "status": "approved", "hash": "1f3a9c0b7d2e45", "by": "yuki", "at": "2026-11-23T04:30Z" },
      "bs-02": {
        "hash": "0a7c3e91b4d2f8",
        "comments": [
          { "id": "c1", "text": "Title is too long", "x": 120, "y": 64, "by": "yuki", "at": "2026-11-23T04:31Z" },
          { "id": "c2", "text": "Check the icon", "resolved": true }
        ]
      }
    }
  }
}
```

Reviews are listed by the path of the set's card file and then by card id. In a project with [languages](@/docs/translation.md), each target language has its own marks, comments and pins under that path followed by `#` and the language (`cards/drinks.cards.json#de`). An approval stores a hash of what the card's render depends on: the card's values, the design file and the components it includes, and the card id when the design reads `card.id`. If any of them changes, the approval shows as **Changed since approval** and the card is listed again under **Needs review** until it is approved again. Images and fonts are not part of the hash. Renamed cards and cards moved to another set keep their review while their content is unchanged. [Card review](@/docs/qa-review.md) explains the workflow.
