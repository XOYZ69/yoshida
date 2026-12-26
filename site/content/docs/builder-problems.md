+++
title = "Builder: Problems"
description = "Every error, warning and hint in one panel, with jump-to-source."
+++

The **Problems** panel of the Design stage lists every [diagnostic](@/docs/diagnostics.md): errors, warnings and hints for the design, the card files and the manifest. For the whole project at once, set by set, use the [Project stage](@/docs/builder-project.md#overview).

## Reading it

- **Identical problems on several cards** are shown once, with the list of cards.
- Each problem is a **block colored by severity**, with:
  - the message (names set as code),
  - the fix (the hint),
  - the code (for example `3002`),
  - `file:line`,
  - where it is: `group › layer › field`.
- Toggle **errors**, **warnings** and **hints** at the top of the panel.

## Check all cards

The preview only evaluates the card you see. **Check all cards** (top right of the panel) evaluates every card of the set without drawing it and lists what it finds: problems that only some cards have, such as text that does not fit, too many layers or a missing image.

## Jumping

Click a block to jump to the layer, the param, the card, or (in Advanced view) the line in the code editor.

## Filtering to one layer

The [inspector](@/docs/builder-inspector.md) shows a small chip such as "● 2 errors ▲ 1 warning, show ›" in each section. Click it to filter the panel to that layer (a group includes everything inside it).

## While there are errors

The canvas keeps showing the last good picture, dimmed. Fix the errors and it refreshes.

## Preview versus final render

The preview is forgiving: a missing image is drawn as a checkered placeholder. The same project is still an error for a final render (`yoshida render`, **ZIP**), see error 4001 in [Diagnostics](@/docs/diagnostics.md).
