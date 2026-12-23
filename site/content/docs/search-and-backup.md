+++
title = "Search, replace and backups"
description = "Search and replace across every file of a project, download backups, and go back to a snapshot."
+++

The editor can search every text file of a project at once and replace what it finds, and it keeps the project safe while you do: a backup file you download, and snapshots it keeps in the browser before changes that touch many files.

## Search in project

<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> on macOS), or **Search and replace in project** in the jump palette (<kbd>Ctrl</kbd>+<kbd>K</kbd>), opens the search window. It stays open while you move around the editor, and keeps the last query.

- **What is searched**: designs, components, card files (JSON and CSV), `yoshida.json`, the strings files of [translations](@/docs/translation.md) (`lang/<code>.strings.json`) and other text files (`.json`, `.csv`, `.tsv`, `.md`, `.txt`). Images, fonts and PDFs are not. The chips under the fields limit the search to some kinds (**Designs**, **Components**, **Card files**, **yoshida.json**, **Translations**, **Other text**) and show how many matches each kind has.
- **Options**: **Aa** match case (<kbd>Alt</kbd>+<kbd>C</kbd>), **ab** whole word (<kbd>Alt</kbd>+<kbd>W</kbd>), **.\*** regular expression (<kbd>Alt</kbd>+<kbd>R</kbd>), as in the JSON view's own search. In a regular expression's replacement, `$1`, `$<name>` and `$&` insert what the groups matched, `` $` `` and `$'` the text before and after the match, `$$` is a dollar sign (all as in JavaScript), and `\n` and `\t` are a line break and a tab.
- **Results** are grouped by file, in path order, each match with its line and the text around it. Once something is typed in **Replace with**, each match shows the text that goes (struck through) and what replaces it. A file that is not UTF-8 text is named above the results and never searched, because rewriting it would garble its letters; save it as UTF-8 (in Excel: "CSV UTF-8") to search it. The first 10,000 matches are listed (the summary says when there are more), and the first 1,500 drawn.
- **Going to a match**: click it, or move with the arrow keys and press <kbd>Enter</kbd>. A match in a card file opens that card in the **Data** stage; a match in a layer of a design or component selects the layer in **Design** (the status bar names the field); a match in a design's params opens the **Params** tab; anything else opens the file in the JSON view at the line. <kbd>Enter</kbd> in the search field goes to the first match.
- **Replacing**: **Replace all** replaces every match in the files searched (also the ones past the list's limit). **Replace selected** replaces only the ticked ones: untick a match, or a whole file with the box next to its name. A file that changes after you untick matches in it (an edit, an undo, a reload) has all its matches unticked, and the window says so: tick again the ones to replace. Either way all changed files are written as **one undo step** (<kbd>Ctrl</kbd>+<kbd>Z</kbd> takes back every file at once), and a [snapshot](#snapshots) of the project is kept first; the replace is worked out again after the snapshot, so an edit made meanwhile is kept.

Replacing never leaves a file the command line cannot read. Every changed JSON and CSV file is read again the way `yoshida check` reads it (strict JSON without duplicate keys, trailing commas or comments; card files with their `cards` array; CSV with its quoting rules). A file that would break is left as it is, marked in the results before you replace (**⚠ stays**) and named in the message afterwards; the other files are still replaced. A CSV file is also left alone when a replacement would add a cell or a row to a record (a comma, quote or line break in the replacement), because every value after it would move to another column. A file that was already unreadable may still be changed, with a warning. A file's byte order mark, its line endings (a line break typed in a replacement becomes CRLF in a CRLF file; text a group captured keeps its own) and everything between the matches stay exactly as they were.

When the project is [linked to a folder](@/docs/saving-images-and-privacy.md), the changed files are written there too. While the folder has changes made outside the editor that you have not answered yet (the notice in the top bar), replacing waits, so nothing written there is lost.

In the JSON view, <kbd>Ctrl</kbd>+<kbd>F</kbd> still searches the open file. In an expression field, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> formats the expression, as before; press it outside the field to search the project.

## Backups

The **Project** stage's **Backup** section (also **Backup and snapshots…** in the project menu, or **Snapshots and restore** in the jump palette) saves the project as one file, [where you choose](@/docs/saving-images-and-privacy.md#where-exported-files-go).

- **Download backup** saves `<project>-backup-<date>.yoshida`: the same [project file](@/docs/saving-images-and-privacy.md) as **Export project file**, with every file of the project, images, fonts, the strings files of [translations](@/docs/translation.md) in `lang/` and the card reviews in `qa.json` included. **Open project file…** opens it as a new project (the one in the browser is not replaced); renamed to `.zip` and unpacked, it is a folder the command line reads. An archive with an unsafe path inside (absolute, a drive, a backslash, an empty, `.` or `..` part) or one that unpacks to more than 1 GB or 50,000 files is refused before anything is unpacked.
- **Include what only this browser has** (on by default) adds the pictures of approved cards that the [before/after diff](@/docs/qa-review.md) compares with, the watch strip's pins and which translations are still [drafts](@/docs/translation.md#drafts-from-a-service). They go in `.yoshida/editor/` inside the file, a folder the command line and the editor never read as project files, and come back when the backup is opened.
- **Back up all projects** saves `yoshida-projects-backup-<date>.zip` with every project saved in this browser, each as its own `.yoshida` file, plus an `index.json`. Opening that zip with **Open project file…** adds every project in it as a new project; nothing saved in the browser is replaced.

## Snapshots

A snapshot is the whole project as it was, kept in this browser. The editor takes one by itself before:

- replacing from the search window,
- an import into the Data stage that deletes cards (**Cards not in the import: Delete**),
- restoring a snapshot,
- **Reload from folder** on a linked project (when no snapshot can be kept, the editor asks before reloading).

**Take snapshot now** takes one by hand. The list shows when each was taken, why, and its number of files and size. **Restore…** says how many files go back, come back or are deleted (files added since), keeps the project as it is now as a new snapshot first, and then restores as one undo step. If the current state cannot be kept (the browser refuses the storage), nothing is restored. **Download** saves a snapshot as a `.yoshida` file; **Delete** removes it.

A snapshot that holds the same files as the newest one is not kept twice. Each file content is stored once however many snapshots hold it, so snapshots of a project with large images cost the images once. At most 20 snapshots are kept per project and 256 MB in all; past that, the oldest go first, but the newest snapshot of each project always stays (so a large project cannot push out every other project's snapshots), and the Backup section says which projects lost how many. Snapshots are deleted with their project. They live in the browser's storage (IndexedDB) like the project itself: clearing the site's data deletes them, so download a backup to keep a copy elsewhere.

Snapshots and undo complement each other: undo works while the page is open and goes back step by step; a snapshot survives a reload, a closed tab and the end of the undo history.
