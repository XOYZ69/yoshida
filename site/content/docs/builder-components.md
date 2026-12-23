+++
title = "Builder: Components"
description = "Make, edit, include and manage components, with their params and the args of each include."
+++

A [component](@/docs/layer-group.md#shared-components-include) is a file of layers that groups in several designs include. The builder edits a component in two ways: in place, inside a design that includes it (see [Layers: Components](@/docs/builder-layers.md#components)), and by itself as a file, either drawn on its own or inside a host design. This page is about the second, about the args of each include and about the **Components** window.

## Where components show

- **Design picker**: below the designs, a **Components** group lists every `*.component.json` file of the project, sorted by name. The line under each says how many params it has and how many files use it ("2 params · used by 3", or "unused"). At the end of the list, **New component…** and **Manage components…**.
- **Components window**: **Manage components…** opens it, from the design picker or from the end of the **Component** menu of the Add bar. It is a floating window like the Fonts and Functions windows.
- **Files tab**: a right-click on a `*.component.json` file has **Edit component** and **Rename component…**. With the file selected, the panel under the tree says how many params it has and which files use it.

## Editing a component on its own

Pick a component in the design picker, or **Edit** in the Components window. A component that has everything it needs is drawn alone on an empty card, and the tabs work on the component file:

- **Layers** lists the component's layers. Everything works as in a design: select, drag, the inspector, undo.
- **Params** edits the component's `params`, as for a design. A param without a default is required: every include must give it. Renaming a param also renames the arg in every group that includes the component, in one undo step.
- **Card data** is the **preview**: one card, "preview", with a field for each param. Its values only change what you see here; they are kept in this browser, not in the project. An empty field uses the param's default. **Preview size** sets the size of the empty card (it starts at the canvas size of the first design that includes the component, else 750 × 1050).

Live values in expression fields use the preview values. Exports, the card browser, card review and sample cards are off for a component; pick a design to use them.

## Editing a component in a host

A component that uses names of the design that includes it (a param, constant, font, function or layer it does not have itself) cannot be drawn alone. It then opens with its own layers, drawn inside a design that includes it, the **host**: the one you came from, the one you picked last, or the first. The top of the left panel has:

- **Shown in**: the host design, or **On its own**. A component that can be drawn alone can also be shown in a host from here.
- **From the host**: the names the component takes from the design around it, with their values. **Param** next to a param, constant or loop index makes it a param of the component; designs that have the name pass it on with args, so their cards stay the same.
- A button with the host's name (or <kbd>Esc</kbd> with nothing selected) goes back to the host design, with the including group selected.

The canvas shows the host's card, with everything outside the component dimmed. The **Card** picker chooses among the host's cards, and the Card data tab and Card tab edit them. Changes to layers go to the component file, so they show in every design that includes it. The address holds the host (`?host=`).

A component that no design includes and that cannot be drawn alone lists the missing names instead, and **Add param** makes each a param of the component. The Components window marks components that use names of their host with **needs host**.

<img class="only-light" src="../images/editor-component-host-light.png" alt="A component edited inside a design that includes it, with the names it takes from that design" width="1500" height="950">
<img class="only-dark" src="../images/editor-component-host-dark.png" alt="A component edited inside a design that includes it, with the names it takes from that design" width="1500" height="950">

## New component

**New component…** (design picker, Components window) asks for a name and makes an empty `components/<name>.component.json`, then opens it on its own. Add layers and params as in a design.

## Extract to component

Right-click a group, or select several layers (they are grouped first), and choose **Extract to component…**; the inspector of a group has the same command as **Extract component**. Name the component. When the layers use params of the design, constants with a fixed value or the loop index of repeated groups around them, the dialog lists them with a check box each under **Make these into component params**. Params and loop names start checked, constants unchecked. Each checked name becomes a param of the component (a design param keeps its type, default, options and limits; a typed number, text, bool or color constant becomes a param of that type with its value as the default; typed lists are not offered), and the group passes it on with an arg of the same name (`"args": { "title": "title" }`), so the card looks the same as before. Unchecked names stay names of the design; the component then needs a design that has them.

The fonts and functions of the design that the layers use are copied into the component, so it can be drawn on its own too. In the design (and in every other design that has the same names) its own fonts and functions still win, so nothing changes there.

The design and the new component file are written in one undo step.

## Including a component

The **Component** button of the Add bar (and **Include a component…** in the layer menu) lists the project's components with their params count and users. A component that is already in the design is included again with an `id_prefix` (the new group's id and `_`), so its layer ids stay unique; a component whose layer ids clash with the design's is greyed out with the reason. After including a component with required params, the new group is selected and its args are shown.

## Args in the inspector

The inspector of a group that includes a component has an **Args** section, made from the component's params:

- One row per param, in the order of the component file. Numbers, colours and true/false use the same fields as layer fields; text and enum params take fixed text (written quoted, `'Fire'`) or, with the **fx** switch, an expression evaluated where the group is. An image param takes an image from the project; a list param takes an expression.
- An empty row uses the param's default, shown as the placeholder. A required param (no default) is marked with `*` and shows error 1118 until it has a value.
- Errors of an arg (a wrong type, a value outside the param's range) show under its row.
- An arg the component does not declare (error 1117), for example after a param was removed, gets a **Remove** button.
- **id_prefix** sets the text put before the component's layer ids, for a second include of the same component.

## Components window

- A search box filters by name and path. <kbd>Esc</kbd> clears it, then closes the window.
- One row per component, sorted by name: its name and path, how many params it has, and how many files use it. **used by** opens the list of those files under the row. A component no file includes is marked **unused**; one that cannot be shown alone is marked **needs host**.
- Row actions: **Edit** (opens it on its own), **Insert** (includes it in the design being edited, greyed out with the reason when it cannot be), **Rename…** (changes its name and moves the file to match, updating every include, in one undo step), **Duplicate**, **Delete…** (lists the files that include it: their groups will show error 1201) and **Show in Files**.
- **New component…** at the top.

The Components window is to components what the [Fonts window](@/docs/builder-fonts.md) is to fonts: an overview of what the project has and where it is used. Functions that the design's components and definitions files bring are listed in the Functions window under "This design", after the design's own, each with the file it comes from.
