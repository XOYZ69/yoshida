# Working on yoshida as an agent

yoshida makes cards from JSON designs and card data. One I/O-free core in Zig (`src/core`) is used by three front ends: the CLI (`src/cli`), a small server (`src/server`) and the browser editor (`web/`, Svelte, with the core as WebAssembly from `src/wasm`), which is also the window of the desktop app (`desktop/`, Tauri). The editor works in five stages (Project, Design, Data, Translate, Review); [Architecture](site/content/docs/architecture.md) says where each one lives.

## Writing or changing yoshida files (designs, card data)

Read [`llms-full.txt`](llms-full.txt) first. It is the whole file format on one page: every layer type and field, the expression language with all functions, the command line and the diagnostic codes, generated from the JSON Schemas and the sources. [`llms.txt`](llms.txt) is the index of the longer docs pages in `site/content/docs/`.

Then check your work, the tool tells you what is wrong and where:

```sh
zig build                                   # builds zig-out/bin/yoshida
./zig-out/bin/yoshida check examples/forge   # every problem with file, line, code and a hint
./zig-out/bin/yoshida fmt examples/forge     # canonical JSON layout (CI runs fmt --check)
./zig-out/bin/yoshida render examples/forge --out out
```

`examples/forge` is the smallest complete project; copy it to start a new one.

## Changing the code

Needs Zig 0.16.0, Node 22 and, for the website, Zola 0.23.

```sh
zig fmt --check build.zig src && zig build test && zig build
node scripts/version.mjs check      # the version lives in build.zig.zon
node scripts/llms.mjs check         # llms.txt and llms-full.txt are generated
cd web && npm ci && npm run wasm && npm run examples
npm run check && npm run test:unit && npm run build
```

The browser tests (`npm run test:ui`) need `npx vite preview --port 4173 --strictPort` running in `web/`. [CONTRIBUTING.md](CONTRIBUTING.md) has the full list and the pull request rules.

Things that must change together:

- A new or changed **field**: `src/core/design.zig`, `schema/design.schema.json`, the page in `site/content/docs/`, then `node scripts/llms.mjs`.
- A new or changed **expression function**: `src/core/builtins/`, `web/src/lib/expr/catalog.ts`, the functions page in `site/content/docs/`, then `node scripts/llms.mjs`.
- A changed **example**: `yoshida fmt examples`, its `README.md`, and `node scripts/llms.mjs` if it is `examples/forge`.
- A new or changed **editor feature, key or screen**: the page in `site/content/docs/` (`builder*.md`, `qa-review.md`, `translation.md`, `search-and-backup.md`), `builder-shortcuts.md`, the in-app hint or keys window that names it, and the screenshots (`npm run docs:screenshots` in `web/`, see `web/scripts/docs-screenshots/README.md`).
- **Rules the editor repeats from the core**, change both: the JSON and CSV reading in `web/src/lib/search/check.ts` (`src/core/json.zig`, `project.zig`), the unread barcode fields in `web/src/lib/barcode.ts` (`barcodeIgnores` in `design.zig`), hex colours in `web/src/lib/hexcolor.ts` (`value.zig`).
- The **strings file or `qa.json`**: `schema/strings.schema.json` or `schema/qa.schema.json`, with `src/core/lang.zig` or `web/src/lib/qa.ts`, and their docs pages.
- The **version**: only with `node scripts/version.mjs <version>`.

Do not edit `llms.txt`, `llms-full.txt` or their copies in `site/static/` by hand. Commits and pull request titles are conventional: `type(scope): description`.
