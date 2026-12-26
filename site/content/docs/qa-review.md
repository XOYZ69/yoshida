+++
title = "Card review (QA)"
description = "Approve cards, mark the ones that need changes, and see what changed since you looked."
+++

Card review lets you go through a set card by card and record what you decided. It lives in the editor and keeps its state in [`qa.json`](@/docs/project-layout-and-manifest.md#card-review-qa-json) next to the rest of the project, so a reviewer's work is committed, diffed and shared like any other file. [`yoshida check`](#on-the-command-line) reports it.

## The Review stage

The **Review** tab in the top bar (key <kbd>5</kbd>) shows every card of every set as a thumbnail with its status, under a heading per set:

<img class="only-light" src="../images/editor-review-light.png" alt="The Review stage: every card as a thumbnail with its status, and the current card large" width="1500" height="950">
<img class="only-dark" src="../images/editor-review-dark.png" alt="The Review stage: every card as a thumbnail with its status, and the current card large" width="1500" height="950">

- **Status** on the left filters the cards: all, still to review, unreviewed, changed since approval, needs changes, approved. Each line counts the cards it would show.
- **Problems** keeps the cards with errors, or with errors or warnings: from the project check, the cards' own thumbnails and, after **Check cards**, every card of the sets shown (text that does not fit, missing images). In a project with languages, **Check languages…** opens the [language check](@/docs/translation.md#language-check): one list of every card whose text does not fit, is much smaller or is missing in any language. What it finds counts here too while that language is shown.
- **Sets** shows one set, or all of them (with a filter when there are many, which matches names and titles). Groups fold as in the [Data stage](@/docs/builder-data.md#set-list).
- **Grid**, **Large** and **Diff** at the top switch between the thumbnails, the current card large, and its before and after.
- **S**, **M**, **L** and **XL** set the thumbnail size (the proxy size). Each card is rendered once and scaled, so changing the size renders nothing again; XL, about 2.3 times L, then draws the cards on screen once more where scaling up would blur them. While proxies are missing, the bar beside the sizes says **rendered N of M proxies**, counting the cards in and near view, not the whole project.

Click a thumbnail to make it the current card (the same card as in Design and Data); the panel on the right shows it with the review controls and **Open in Data** / **Open in Design**. Thumbnails are drawn only for the cards in and near view and only while the editor is otherwise idle, several at a time on background workers (**Cores** and **Memory** under [Performance](@/docs/builder-project.md#settings)), so a project with thousands of cards stays quick.

**Export** on the left exports the current card (PNG), the current set (ZIP, PDF) or opens the export dialog, and says how many cards of the set are approved. The export always holds every card. In a project with languages it is in the language the stage shows (the heading says which); **Export…** can take several at once.

With **Next after a mark** ticked, <kbd>A</kbd> and <kbd>N</kbd> go on to the next card the filters keep, once the mark is made (a refused approval stays on the card). There is no "approve all": every approval is a look at one card, and holding <kbd>A</kbd> down marks one card, not one per key repeat. The keys mark the current card only while the grid shows it: after a filter hides it, pick a card first. A card whose design has errors cannot be approved until they are fixed. Two cards of a set with the same id share one review; the panel on the right says so.

## Languages

In a project with [languages](@/docs/translation.md), a **Language** chooser in the Review bar picks the language the grid shows. The statuses, their counts and filters, the preview on the right, the keys and the comments are then those of that [language's own review](#reviews-per-language). <kbd>L</kbd> goes to the next language, <kbd>Shift</kbd>+<kbd>L</kbd> to the one before.

The **Large** view shows the card in all languages side by side, each with **Approve**, **Needs changes**, **Clear** and its comments. The panel on the right makes way for them; the card's id, **‹ ›**, **Open in Data** and **Open in Design** are in a line above. Clicking a picture picks that language.

<img class="only-light" src="../images/editor-review-languages-light.png" alt="The large view of the Review stage: the card in English and German side by side, each with its own review" width="1500" height="950">
<img class="only-dark" src="../images/editor-review-languages-dark.png" alt="The large view of the Review stage: the card in English and German side by side, each with its own review" width="1500" height="950">

[Before and after](#before-and-after) and [comment pins](#comments-and-pins) are per language too. The **Card** picker in the Design toolbar follows the chosen language: its badges and **Needs review** filter are that language's, and it names the language beside the badge. The card drawn in Design, its review controls there and their keys stay those of the source.

The problems of **Check cards** are the source's too; the thumbnails add what drawing them in the chosen language finds. The chosen language is not kept over a reload.

## Before and after

For a card that **changed since approval**, **Show what changed** (or <kbd>D</kbd>) compares the card as approved with the card as it renders now:

- **Side by side**, **Swipe** (drag across the card or use the slider) and **Changed pixels** (the changed pixels in magenta on a dimmed card), with the share of pixels that changed. <kbd>M</kbd> goes from one to the next.
- The card values that changed (old and new value) and whether the design changed.
- In a target language, also the translations that changed: the card's and those of the design's texts. The picture and the comparison are of the card in that language.

`qa.json` only stores a hash, not a picture. So the editor keeps a small picture of the card (at most 480 pixels on its longest side) in this browser when you approve it here, in Review, Data, Design or Translate. Each language has its own picture. An approval made elsewhere (another browser, a teammate, an older version of the editor) has no picture, and the diff says so; the status still works as before. A card marked **Needs changes** after it changed is compared with its last approved picture. The pictures stay in this browser only, are never written to the project, and are deleted with the project; a picture that no review has used for a week goes (while `qa.json` cannot be read, none goes). When the browser cannot keep the pictures (its storage is full or not available), the status bar says so once.

## Reviewing a set in Design

1. In the Design stage, pick the design and a card, and open the **Card** tab on the right (or the **Card data** tab on the left; the Data stage has the same controls beside its grid). Every card shows a badge: **Unreviewed**, **Approved**, **Needs changes** or **Changed since approval**.
2. Look at the card, then use the review controls under it:
   - **Approve** records the card as it is now. It is disabled while the card has open comments.
   - **Needs changes** flags the card.
   - **Clear** removes the mark (the comments stay).
3. To say what is wrong, write a **comment** (the field at the bottom, key <kbd>C</kbd>). A card can have as many as you like, and a card with an open comment counts as **Needs changes**, shown as "5 open".
4. Open the card list and tick **Needs review (n)** to see what is left: unreviewed cards, cards that changed since you approved them, and cards that need changes. A set is done when the filter says "No card needs review."

Reviews are saved like any other edit, so they take part in undo and in saving to a linked folder.

## Comments and pins

Each comment has a text, an optional pin, and **Resolve** / **Reopen**. Press **Pin** (or <kbd>P</kbd>) on a comment and click the card to put a numbered bubble on the spot it is about; **Move** places it again. In Review the picture to click is the one in the panel on the right, or the large view, where every language has its own pins; Design has those of the source. Click a bubble to highlight its comment. The bubbles only exist in the editor: they are never part of a render or an export.

Resolve a comment once it is fixed. When all comments are resolved, the card is back to its mark: approve it again if it was marked as needing changes. Pins are positions on the card, so if you move layers later a pin can point at the wrong spot; resolve or delete such a comment.

The **Overview** (button or <kbd>O</kbd>) lists every card of the project that has a mark or a comment, with all its comments. Click a row to go to the card.

## Keys

These work in the Design stage when the focus is not in a text field. <kbd>?</kbd> shows the list in the editor; in the Data stage, the record view takes <kbd>J</kbd>, <kbd>K</kbd>, <kbd>A</kbd>, <kbd>N</kbd>, <kbd>X</kbd> and <kbd>C</kbd>.

| Keys | Does |
| --- | --- |
| <kbd>J</kbd> / <kbd>K</kbd> | Next / previous card |
| <kbd>]</kbd> / <kbd>[</kbd> | Next / previous set |
| <kbd>U</kbd> | Next card that needs review, also in other sets |
| <kbd>A</kbd> | Approve |
| <kbd>N</kbd> | Needs changes |
| <kbd>X</kbd> | Remove the mark |
| <kbd>C</kbd> | Write a comment |
| <kbd>P</kbd> | Pin the selected comment, then click the card |
| <kbd>O</kbd> | Overview |
| <kbd>?</kbd> | The list of keys |
| <kbd>Esc</kbd> | Cancel pinning, close the windows |

A fast pass through a set: <kbd>U</kbd> to the first card, look, <kbd>A</kbd> to approve or <kbd>C</kbd> to comment, <kbd>U</kbd> again.

In the Review stage the same keys work on the current card, plus:

| Keys | Does |
| --- | --- |
| <kbd>J</kbd> / <kbd>K</kbd>, <kbd>→</kbd> / <kbd>←</kbd> | Next / previous card the filters keep |
| <kbd>↓</kbd> / <kbd>↑</kbd> | The card a row below / above in the grid |
| <kbd>U</kbd> | Next card still to review in the sets shown |
| <kbd>P</kbd> | Pin the highlighted comment, or else the last open one, then click the card (<kbd>Esc</kbd> cancels) |
| <kbd>L</kbd> / <kbd>Shift</kbd>+<kbd>L</kbd> | Next / previous language (projects with languages) |
| <kbd>Enter</kbd> | Large view (again: back to the grid) |
| <kbd>D</kbd> | Before and after |
| <kbd>M</kbd> | Next way to compare (side by side, swipe, changed pixels) |
| <kbd>G</kbd> / <kbd>Esc</kbd> | Back to the grid |
| <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd> | Undo / redo a review |

## Your name

In the [settings window](@/docs/builder-project.md#the-settings-window), under **User**, you can set **Your name**: a username is enough, it is optional, and it is kept in this browser only. When set, it is written next to the marks and comments you add, with the date. It is a label in a file that anyone can edit, not a login.

## What counts as a change

An approval stores a hash of what the card's render depends on, so it only turns into **Changed since approval** when the card could look different:

- **The card's values.** Editing any field of the card changes it. Reordering keys or reformatting the card file does not.
- **The design it uses**, and the components that design includes (also through other components). Editing a component only affects the designs that include it, so cards of other designs keep their approval. Reformatting a design or component file does not count; changing its content does.
- **The card id**, only if the design reads `card.id`. Otherwise the id is just a name.

Images and fonts are not part of the hash. After a change to a design, every card of that design (and only those) needs another look; that is the price of being sure, since the editor cannot tell which cards a changed layer touches.

**Needs changes** stays until you clear it or approve the card again, even if the card has been edited since, and comments stay with the card whatever changes. Fix the card, resolve the comments, then press **Approve**.

## Renaming and moving cards

A review follows the card, not its name. If you rename a card id, move a card to another set, or rename a card file, the review is found again by matching the card's content, and the mark and comments come with it. If the design draws the card id (`card.id`), a renamed card looks different, so its approval shows as **Changed since approval** while its marks and comments stay. Matching only works while the card's values and its design are unchanged; if you rename and edit a card in one step, it counts as a new card. Two cards with identical content share one review once: the first one in the set gets it.

The file is brought up to date the next time you record a review. Until then the old entry just sits in `qa.json`.

## Reviews per language

In a project with [languages](@/docs/translation.md), a card can be reviewed in each target language on its own, in the [Review stage](#languages) or in the Translate stage (the **review** line under the picked text: **Approve**, **Needs changes**, **clear**). Such a review is kept in `qa.json` under the set's key followed by `#` and the language, `cards/drinks.cards.json#en`, so approving a card in English approves nothing in German, its comments and their pins are English's alone, and the reviews of the source language stay where they always were. Its hash adds the language, the card's strings and the design strings of that language for the files the set's design uses (the design and its components), so changing a translation the card shows makes the approval **Changed since approval**, and a string of another design leaves it as it is.

## On the command line

`yoshida check` reads `qa.json` and reports the review with the other [problems](@/docs/diagnostics.md#6xxx-card-review). It agrees with the editor on what counts as changed.

- A card that **needs changes** (marked so, or with an open comment) is an error, 6001, with the first comments. `check` then exits with status 1.
- A card **changed since its approval** (6002) or **unreviewed** (6003) is a warning. More than 5 of a kind are one message with the number per set.

```txt
qa.json:10:22: error[6001]: card tower: needs changes: "title too long"
qa.json: warning[6003]: 38 cards are not reviewed: 38 in set numbers
```

A project without a `qa.json` has no review and gets none of these. A target language counts once one of its cards has a review; `--lang`, `--set` and `--card` limit the report. A `qa.json` that cannot be read (a merge conflict, say) is an error. `yoshida render` never looks at the review: you can build with open points.

## Working in a team

- Commit `qa.json` with the cards. A reviewer's approvals then show up in the diff of the pull request.
- Entries are sorted by card file and card id, so two people reviewing different cards usually merge without conflicts.
- To start over, delete `qa.json` or press **Clear** on a card.

See [Project layout and manifest](@/docs/project-layout-and-manifest.md#card-review-qa-json) for the file format.
