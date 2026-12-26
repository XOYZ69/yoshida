+++
title = "Server API"
description = "The HTTP API of yoshida-server."
+++

`yoshida-server` serves the editor and a small HTTP API. See [Server and Docker](@/docs/server-and-docker.md) for running it.

| Method and path         | Request                                                                    | Response                                                                               |
| ----------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /api/capabilities` |                                                                            | `{ "version", "channel", "format", "render", "max_cards", "max_body_mb", "threads", "limits": { "layers", "repeat", "canvas", "image_mp", "set_cards" } }`; a limit is a number or `null` for unlimited, see [Limits](@/docs/limits-and-versioning.md#raising-a-limit) |
| `POST /api/render`      | `{ "files": { path: base64 }, "set", "date", "now", "utc_offset", "lang", "format": "png" \| "png16" \| "jpg" \| "webp" \| "pdf" \| "svg", "vector", "scale", "crop_marks", "compression", "quality", "background", "sheet", "back", "manifest", "threads" }` | `application/zip` with `<set>/<card id>.png` (`.jpg`, `.webp`, `.svg` for those formats), or `application/pdf` for `pdf`, or 422 with `{ "error", "diagnostics" }` |
| `GET /api/render/progress?job=<id>` |                                                               | `{ "found", "stage", "done", "total" }` for a render sent with `x-yoshida-job: <id>` |
| `POST /api/telemetry/ping` | `{ "level": "basic" \| "advanced" }` | `204`. See [Usage Statistics](@/docs/telemetry.md) |
| `POST /api/telemetry/events` | `{ "events": [{ "k": "feature" \| "export" \| "error", "n": name }] }` | `204` |
| `GET /api/stats?days=N` |                                                                            | The stats the admin marked public, per day |
| `GET /api/stats/page` |                                                                            | The same public stats as a page for people |
| `GET /api/admin/stats`, `PUT /api/admin/public` | with `Authorization: Bearer <admin token>` | All stats; replace the public flags |
| `GET /*`                |                                                                            | Static files from `--web`                                                              |

The API also answers under `/editor/api/`, where the editor's calls land when it is served from `/editor/`. A folder asked for without its trailing slash (`/editor`) redirects to `/editor/`. A missing static file answers 404 with `--web`'s `404.html` when there is one, otherwise with a JSON error.

The editor shows the **Render on server** switch only when `capabilities.render` is `true`.

## `GET /api/capabilities`

```json
{
	"version": "0.11.0",
	"channel": "",
	"format": 1,
	"render": true,
	"max_cards": 1000,
	"max_body_mb": 200,
	"threads": 8,
	"telemetry": {
		"enabled": true,
		"default": "basic",
		"force": null,
		"retention_days": 90
	}
}
```

`threads` is the server's [`--threads`](@/docs/server-and-docker.md).

`telemetry` is `{ "enabled": false }` when the server runs with `--no-telemetry`; `force` is `null`, `"off"` or `"basic"` and `retention_days` is `null` when nothing is deleted. The editor reads it to decide whether to show the usage statistics notice.

## `POST /api/render`

Request body (JSON):

| Field    | Meaning                                                                                                                                                        |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files`  | Object of project path to **base64-encoded** file content. The whole project: manifest, designs, card files, images, fonts. Paths must stay inside the project |
| `set`    | Name of the set to render. **Required in practice**: an omitted or unknown name is 404                                                                         |
| `date`   | Used when `now` is not sent: `render.date` is this date, `render.time` is `00:00:00` and `render.now` is that date at midnight UTC. With neither `date` nor `now`, the server's current UTC instant is used. Format `YYYY-MM-DD` |
| `now`    | UTC instant `YYYY-MM-DDTHH:MM:SSZ`: `render.now`. `render.date` and `render.time` are it shifted by `utc_offset`. Overrides `date`. A malformed value is **400** |
| `utc_offset` | Hours from UTC, -14 to 14, fractions allowed. Replaces the project's `utc_offset`. Outside that range is **400** |
| `lang` | Optional. A language of the project's [`languages`](@/docs/translation.md): the cards are drawn with the strings of `lang/<code>.strings.json`, like `render --lang`. The source language draws the texts as written. A code that is not one of the project's, or a strings file with errors, is **422** with the diagnostics; not a text is **400** |
| `format` | `png` (8-bit, default), `png16`, `jpg`, `webp` (see [JPEG and WebP](@/docs/command-line.md#jpeg-and-webp)), `pdf` (one PDF, one page per card) or `svg` (one [SVG file](@/docs/command-line.md#svg) per card). Anything else is **400** |
| `vector` | Optional. `true` with `"format": "pdf"` draws the pages as vectors instead of images (see [Command Line: PDF](@/docs/command-line.md#pdf)). Default `false`. Not a boolean, or `true` with another format, is **400** |
| `scale`  | Optional, a number from 1 to 4. For `png`, `png16` and the image `pdf`: render at this many times the canvas size (default 1); the PNG dpi grows with it and PDF pages keep their size, and a side over 10000 pixels is a 422 with error 5001. For `svg` and the vector `pdf`: pixels per canvas pixel for the parts that stay pixels (layers with a convolution filter), default 2. Anything else is **400** |
| `crop_marks` | Optional, `pdf` only (image or vector). `true` puts each page on a white sheet with crop marks at the trim line, like `--crop-marks`; default `false`. Not a boolean is **400** |
| `sheet` | Optional, `png`, `jpg` or `webp`. `{ "cols": 10, "rows": 7 }` (1 to 100 each) tiles the cards into sheets like [`--sheet`](@/docs/command-line.md#sheets): the ZIP then holds `<set>.png` (`.jpg`, `.webp`), or `<set>-1.png`, `<set>-2.png` and so on when the set takes several, in place of one file per card. An optional `"last"` (`"none"`, `"blank"`, `"back"` or `"card:ID"`, like [`--sheet-last`](@/docs/command-line.md#sheets)) keeps the bottom-right cell of every sheet; without it the set's own `sheet.last` in `yoshida.json` applies, else `"none"`. `"sheet": "auto"` uses the set's [`sheet`](@/docs/project-layout-and-manifest.md#sheets-and-backs) in `yoshida.json`, or one file per card when it has none. Another shape, another format or `crop_marks` with it is **400**; so are `"last": "back"` with no back, a `"card:ID"` the set does not have and a reserved last cell on a 1x1 sheet. A sheet over 20000 pixels on a side (16383 for `webp`) is **422** |
| `back` | Optional, with `sheet`. `"SET"` or `"SET:ID"`: the card in the last cell for `"last": "back"`, like `--back`. Default: the set's `back` in `yoshida.json`. Not that shape, a set or card that does not exist or `back` without `sheet` is **400** |
| `manifest` | Optional. `true` adds `manifest.json` at the root of the ZIP: every other file of the ZIP with its set, cards, size and SHA-256, as [`--manifest`](@/docs/command-line.md#manifest) writes it, with paths relative to the root of the ZIP. With `"format": "pdf"` (no ZIP) or not a boolean it is **400** |
| `threads` | Optional, a whole number from 1 to 1024: render this request on at most so many threads, never more than the server's `--threads`. The desktop app sends it when its **Cores** or **Memory** setting is not Auto. Anything else is **400** |
| `compression` | Optional, PNG only. `fast`, `default` (default) or `smallest`: the deflate effort. The pixels are the same. Anything else is **400** |
| `quality` | Optional, `jpg` and `webp` only. A whole number from 1 to 100 (default 90), like `--quality`; 100 makes a lossless WebP. Anything else, or with another format, is **400** |
| `background` | Optional, `jpg` and `webp` only. An opaque colour such as `"#ffffff"` under the cards, like `--background`. Without it a JPEG is drawn over white and a WebP keeps the transparency. Anything else, or with another format, is **400**. A WebP card over 16383 pixels on a side is **422** |

Response:

- **200** `application/zip` (stored, not compressed) with one `<set>/<card id>.png` per card, or the names of the project's [`output_name`](@/docs/project-layout-and-manifest.md#file-names) (`.jpg`, `.webp` or `.svg` with those formats; the sheets with `"sheet"`; `manifest.json` with `"manifest": true`) and `Content-Disposition: attachment; filename="<set>.zip"`. With `"format": "pdf"`: `application/pdf`, `filename="<set>.pdf"`, one page per card (see [Command Line: PDF](@/docs/command-line.md#pdf)).
- **422** `application/json` `{ "error": "the project has errors", "diagnostics": [...] }` when loading or rendering reported errors. No zip is produced. Diagnostics are described in [Diagnostics](@/docs/diagnostics.md#json-shape).

Other statuses (all with `{ "error": "..." }`):

| Status | When                                                                                                      |
| ------ | --------------------------------------------------------------------------------------------------------- |
| 400    | Body is not JSON, `files` is missing or not an object, a file is not base64, a path leaves the project, or `format`, `now`, `utc_offset`, `lang`, `vector`, `scale`, `crop_marks`, `sheet`, `back`, `manifest`, `compression`, `quality`, `background` or `threads` is invalid |
| 403    | Rendering is disabled (`--no-render`)                                                                     |
| 404    | Unknown set, unknown `/api/...` path                                                                      |
| 405    | `POST /api/render` with another method; non-GET/HEAD for static files                                     |
| 413    | Request body above `--max-body-mb`, or the set has more cards than `--max-cards`                          |
| 500    | Out of memory while rendering, or the JPEG or WebP encoder failed (`"could not encode the <format> image"`) |

The server renders cards in parallel (`--threads`); a vector PDF is drawn on one thread, since its pages share glyphs and images. It never downloads images from URLs; an unreachable URL is error 4001, so include the images in `files`.

An optional `x-yoshida-job: <id>` header (up to 16 hex digits, not 0) makes the request's progress readable with `GET /api/render/progress`. Every request is logged on stderr, see [Server and Docker](@/docs/server-and-docker.md#using-server-rendering-from-the-editor).

## `GET /api/render/progress`

`?job=<id>` names a render sent with `x-yoshida-job: <id>`. The answer is never cached:

```json
{ "found": true, "stage": "rendering", "done": 12, "total": 120 }
```

| `stage`     | Meaning                                         |
| ----------- | ----------------------------------------------- |
| `receiving` | Reading the request body                        |
| `loading`   | Decoding the files and loading the project      |
| `rendering` | Drawing the cards; `done` of `total` are drawn  |
| `packing`   | Building the zip or the PDF                     |
| `finished`  | The response was sent                           |
| `failed`    | The request ended with an error (see its reply) |

An unknown id answers `{ "found": false }`. The server keeps the last 32 renders; a finished one stays readable until its slot is reused.

## Example

```sh
python3 - <<'EOF' > request.json
import base64, json, pathlib
root = pathlib.Path("examples/poker")
files = {str(p.relative_to(root)): base64.b64encode(p.read_bytes()).decode()
         for p in root.rglob("*") if p.is_file()}
print(json.dumps({"files": files, "set": "courts", "date": "2026-10-08"}))
EOF

curl -sS -X POST --data-binary @request.json http://localhost:8080/api/render -o cards.zip
```

## Static files

Everything else is served from `--web`. The server maps `/` to `index.html`, sends `Cache-Control: no-cache`, and sets the content type from the file extension.
