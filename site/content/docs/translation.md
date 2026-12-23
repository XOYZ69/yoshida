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

## In the editor

The **Translate** stage (key 4) does all of this in the browser:

- **Languages.** Without `languages` it offers to set them up (the source and a first target); then targets are added and removed in the left column and the source can be changed. The set list below is the [Data stage's](@/docs/builder-data.md#set-list). Each change is one undo step in `yoshida.json`; other keys of `languages` stay. A `yoshida.json` that cannot be rewritten as it is (not JSON, a key given twice) is shown and not changed, as in the Project stage. Removing a target keeps its strings file.
- **The table.** Every text a strings file can translate, beside its string in the shown language, with its length (against the param's `max_length`) and its status: missing (the source is drawn), translated, `= source`, or problems. Filter by set, by status (missing, missing or `= source`, translated, drafts, problems, repeated source, unused strings) and by words; texts without letters and design texts can be hidden. A click on a column header (where, field, source, the language, length, status) sorts by it, again reverses, a third time returns to the project's order; texts without a string stay last when sorting by the language. A row keeps its place while you type into it. Up and Down move, Enter, F2 or typing edits, Enter or Tab writes and goes on, Esc cancels, Delete removes the string, Alt+Down goes to the next missing text, Ctrl+Z and Ctrl+Y undo and redo. Each string is written to `lang/<code>.strings.json` (made with the first one) as one undo step; everything else in the file stays. A strings file the core cannot read is shown with the reason and never rewritten; **Open in JSON** fixes it.
- **Identical texts.** A source text that is in several places has **×N** in its row; **Repeated source** shows only those, identical ones together. Under the picked text, **show** filters to them, **Fill N missing** writes its string into those without one, and **Overwrite…** replaces different strings too, after listing what would be replaced. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> (in the table, or in the cell editor) writes the string into the identical texts without one. **Fill N from identical** on the left fills every missing string, in all sets, whose identical texts agree on one; it overwrites nothing. Each of these is one undo step. Identical means exactly the same source text.
- **On the card.** The picked text's card, as it looks in the source and in the language, and what the language does to it: text that shrank (with the sizes) and problems the source does not have, such as text that does not fit its `max_width` or is longer than `max_length`. **Check fit** evaluates every card of the set (or of all sets) in both languages and puts what the language brings into the table; **All languages…** next to it opens the [language check](#language-check).
- **Preview layouts.** The three buttons above the card put source and language **side by side**, the **source above the translation**, or **every language in a grid**; the choice is remembered in the browser. Each card has the language code and, when something is off, a note: `2 missing`, `shows de` (no strings at all, so the source text is drawn), `strings not read`, `smaller text` or `1 problem`; hover it for the details. In the grid a click on a card shows that language in the table, and with two or more target languages the **N of M languages** button leaves some out (until the page is reloaded or another project is opened). Drag the edges of the preview for bigger cards.
- **Unused strings** lists the strings that match no text [1123], each with **Remove**.
- **For translators.** **CSV** and **TSV** export the texts shown (`file`, `card`, `key`, `set`, `source` and a column named after the language); the editor [asks for the place](@/docs/saving-images-and-privacy.md#where-exported-files-go) each time; **Import…** reads such a table back (a file or cells pasted from a spreadsheet), matched by file, card and key, shows what would change and writes it as one undo step. The strings are read from the column named after the language shown (or `text`, `translation` or `target`); a table without one, such as a table for another language, is refused. A cell that a spreadsheet would read as a formula (it starts with `=`, `+`, `-` or `@`) is exported with a `'` in front, which the import takes off again, and a card id of digits that a spreadsheet wrote without its leading zeros (`7` for `007`) is still found. Empty cells leave a string alone unless you ask them to remove it.
- **Translation tool.** **Copy N missing** puts the missing texts shown on the clipboard as numbered lines, identical ones once (what you paste back goes into all of them); give them to any translation tool or assistant and paste its answer into **Paste back…**. Lines are matched by their numbers, and the strings go into the language the texts were copied in, also when another language is shown by then. A number given on two lines is reported and written only when both lines agree, and numbers that go back are pointed out, so nothing is overwritten unseen. This sends nothing anywhere.
- **Drafts** (off until you set a service up) asks a language model for a first translation of the missing texts, see [Drafts from a service](#drafts-from-a-service).
- **Export** PNG of the current card, or ZIP and PDF of its set, in the shown language (file names end in `-<code>`; the ZIP holds `<code>/<set>/`, unless an [`output_name`](@/docs/project-layout-and-manifest.md#file-names) names the files). **Export…** opens the [export dialog](@/docs/builder.md#export-dialog) with this language chosen: there several or all languages go into one export, in every format.
- **Review** a card in the language: here under the picked text, or in the [Review stage](@/docs/qa-review.md#languages), side by side with the other languages.

### Language check

One list of every card with something to look at in any target language. Open it with **All languages…** under **Fit** in the Translate stage, **Check languages…** under **Problems** in the [Review stage](@/docs/qa-review.md), or as a command in the jump palette. It is a window that floats over the stages, so it stays open while you work through the list.

- **Missing** strings, and problems in the strings files, are listed at once. **Check cards** evaluates the cards of the chosen languages and sets for the rest: **Does not fit** (text that does not fit its box, is cut after `max_lines` or is longer than `max_length`), **Much smaller** (below 80 % of its size in the source language) and **Other problems**. Problems the source language has too are not listed.
- The languages, the kinds and **Set** filter the list; each counts the rows it would show. A design's own texts are a row per design.
- A click on a row shows the card in that language, in Review or, from the Translate stage, beside its strings; the arrow keys go through the list. **Open in Review** and **Open in Translate** switch between the two.
- The check runs on the render workers in the background, with its progress; **Stop** ends it and keeps what was found so far. After a change the list says that it may be out of date, and **Check again** does only the languages and sets the change can affect: a new string checks its language again, a review nothing.

The rules are those of `yoshida check`, which evaluates the cards in every language that has a strings file and prints the same warnings with the language in front.

The language shown is part of the address: `#/translate/<set>/<card>?lang=en`.

<img class="only-light" src="../images/editor-translate-light.png" alt="The Translate stage: each text beside its German string, and the card in both languages" width="1500" height="950">
<img class="only-dark" src="../images/editor-translate-dark.png" alt="The Translate stage: each text beside its German string, and the card in both languages" width="1500" height="950">

<img class="only-light" src="../images/editor-translate-grid-light.png" alt="The Translate stage with the preview as a grid: the card in English, German, French and Spanish" width="1500" height="950">
<img class="only-dark" src="../images/editor-translate-grid-dark.png" alt="The Translate stage with the preview as a grid: the card in English, German, French and Spanish" width="1500" height="950">

### Drafts from a service

The editor can ask a language model for a first translation of missing strings. It works with any service that speaks the OpenAI chat completions protocol: a program on your computer (Ollama, llama.cpp, LM Studio) or a hosted one. There is none built in, and nothing is sent until you set one up.

**Set it up** in the [settings window](@/docs/builder-project.md#the-settings-window), under **User**, **Draft translations** (**Use a service instead…** in Translate opens it):

| Setting | Meaning |
| --- | --- |
| **Offer drafts in Translate** | Off by default |
| **Address** | The base address, for example `http://localhost:11434/v1` for Ollama, or the whole `…/chat/completions`. The address used is shown below it. `http://` is only accepted for this computer (`localhost`, `127.x.x.x`, `[::1]`); anything else needs `https://` |
| **Model** | The model's name as the service calls it |
| **API key** | Only if the service needs one |
| **Remember the key on this computer** | Off by default: the key is kept in memory and is gone when the page is closed or reloaded. On, it is stored unencrypted with the editor's data |

**Draft N missing** in Translate then sends the missing texts shown, identical ones once, about 20 at a time, with a progress bar and **Cancel**. The first time for each address it says what goes where and asks.

- **What is sent:** the source texts of those missing strings, the codes of the two languages, the model's name and a fixed instruction. No file, name, card id or picture. The key goes only to the address set, in the request's `Authorization` header; redirects are not followed, and setting another server forgets the key. It is never in a project file, backup, snapshot or log.
- **Only missing strings are filled**, never overwritten, as one undo step for the whole run. After a cancel or an error the drafts that had already come back are kept.
- **Drafts are marked** in the table (**draft**, **to accept**) and counted under **Drafts**, which filters to them. **Accept** under the picked text, or <kbd>Alt</kbd>+<kbd>Enter</kbd> in the table (which goes on to the next draft), takes a draft as it is, in the identical texts too; **Accept N shown** takes all in the table. Editing a string ends its draft as well.
- **Where the marks are:** in this browser, not in the strings file, whose format does not change. A draft is an ordinary string there, so exports, `yoshida render` and other people's editors draw it and do not know it is one. Backups [with what only this browser has](@/docs/search-and-backup.md#backups) carry the marks.
- **Markup is checked.** A draft that loses, adds or changes a tag (`<b>`), an icon (`{icon:gold}`) or a `{…}` is not written; it is listed above the table with the reason and what came back. So are texts without an answer. A draft that is too long for its `max_length` is written and shows as a problem, like any string.

Read the drafts before you print them: a model can be wrong and still sound right.

**When there is no answer.** The editor is a web page, also in the desktop app, so the service must allow its origin (CORS). The error message names the origin to allow:

| Service | What it needs |
| --- | --- |
| Ollama | Pages on `localhost` and `127.0.0.1` are allowed by default, which covers the desktop app and an editor you serve yourself. For the online editor, set `OLLAMA_ORIGINS=https://yoshida.xoyz.dev` and restart it |
| LM Studio | Switch **Enable CORS** on in its server settings |
| llama.cpp | `llama-server` allows every page |
| Hosted | Some do not allow calls from web pages at all; then only a proxy of your own that adds the headers helps |

An online editor (`https://`) asking a program on your computer is also up to the browser: some ask for permission to reach the local network first, and some refuse. The [desktop app](@/docs/desktop-app.md) or an editor on `localhost` avoids that.

## On the command line

```sh
yoshida render cocktails --lang en        # into cocktails/out/en/<set>/
yoshida check cocktails --lang en         # also a hint for every text without a string
yoshida check cocktails                   # every strings file, its cards evaluated, missing strings counted
```

`render --lang` writes into a folder named after the language below `--out`, so the languages do not overwrite each other. `--lang` with the source language draws the source texts and also writes into `out/<source>/`. Without `--lang`, everything is drawn in the source language and written where it always was.

A text without a string is drawn in the source language. `check --lang` gives a hint for each one [1124], at the place in the card data or design where the source text is written; `check` without `--lang` gives one hint per language with their number. Texts without letters need no translation and get no hint: numbers, symbols, and texts that are only `{…}` and markup.

## Diagnostics

| Code | Severity | Meaning |
|---|---|---|
| 1122 | error | `languages` or a strings file names a language that is not valid, listed twice, or not one of the project's languages; `--lang` with an unknown language or in a project without `languages` |
| 1123 | warning | A string matches no text of the project (a card, file or layer that does not exist, or a field that is not translated), or a target language has no strings file |
| 1124 | hint | `check --lang`: a text has no string in that language, so the source text is drawn. `check`: how many such texts a language has |
| 2002 | warning | A string is longer than the param's `max_length` (the string is still drawn; in the card data this is an error) |
| 3217 | warning | A text is drawn below 80 % of its size in the source language, because auto-shrink had to make a longer string fit |
