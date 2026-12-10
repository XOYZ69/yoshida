+++
title = "Third-Party Notices"
description = "Licences of the fonts and libraries yoshida ships with."
+++

> This page is the authoritative list. Every release bundle carries a copy as `THIRD_PARTY.md`.

## Components

| Component | Used for | License |
| --- | --- | --- |
| stb_image, stb_truetype, stb_image_write (Sean Barrett) | PNG, JPEG, GIF and BMP decoding; font rendering; JPEG encoding | Public domain or MIT |
| simplewebp (Miku AuahDark) | WebP decoding | BSD-3-Clause (notice in `src/c/simplewebp.h`) |
| libwebp 1.6.0 (Google), encoder only | WebP encoding in the command line and the server | BSD-3-Clause (`src/c/libwebp/COPYING`, text [below](#libwebp-license)), with the WebM patent grant (`src/c/libwebp/PATENTS`) |
| nanosvg (Mikko Mononen) | SVG images | zlib license (`src/c/nanosvg-LICENSE.txt`) |
| Lato (Łukasz Dziedzic) | Bundled default font | SIL Open Font License 1.1 (`src/core/assets/OFL.txt`) |
| Noto Sans Symbols 2 (The Noto Project Authors), subset | Bundled fallback font for arrows, shapes, stars and other symbols | SIL Open Font License 1.1 (`src/core/assets/NotoSansSymbols2-OFL.txt`) |
| Inter (The Inter Project Authors), Fraunces (The Fraunces Project Authors), JetBrains Mono (The JetBrains Mono Project Authors) | Fonts of this website (`site/static/fonts`) | SIL Open Font License 1.1 (`site/static/fonts/*-OFL.txt` in the repository, `/fonts/*-OFL.txt` on the website, `web/fonts/*-OFL.txt` in the release bundle) |
| Svelte | Web editor UI | MIT |
| CodeMirror 6, Lezer | Code editor in the Advanced view and the expression fields | MIT |
| fflate | Zip files in the browser | MIT |

The JavaScript packages are bundled by Vite into the editor's `assets/*.js` (`web/dist/assets/` in a source build, `web/editor/assets/` in the release bundle, `/editor/assets/` on the website). Their full license texts are in `web/node_modules/<package>/LICENSE` after `npm install`.

## Example fonts

Used by the projects in `examples/`. They are not part of yoshida itself, and all of them may be redistributed with the examples.

| Font | Example | License |
| --- | --- | --- |
| DM Serif Display (Colophon Foundry, based on Source Serif by Adobe) | poker | SIL Open Font License 1.1, `examples/poker/assets/fonts/DMSerifDisplay-Regular-license.txt` |
| Cinzel Decorative Bold (Natanael Gama) | poker | SIL Open Font License 1.1, `examples/poker/assets/fonts/CinzelDecorative-Bold-license.txt` |
| Bebas Neue (Dharma Type) | board-game | SIL Open Font License 1.1, `examples/board-game/assets/fonts/BebasNeue-Regular-license.txt` |

The suit symbols on the poker cards come from the bundled Noto Sans Symbols 2 subset listed above.

The GitHub Pages build copies the examples with `npm run examples -- --public`, which skips the files listed in `examples/.public-exclude` (empty for now). See [CI and Deployment](@/docs/ci-and-deployment.md).

## libwebp license

The command line and the server contain the WebP encoder of libwebp, under this license:

```txt
Copyright (c) 2010, Google Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in
    the documentation and/or other materials provided with the
    distribution.

  * Neither the name of Google nor the names of its contributors may
    be used to endorse or promote products derived from this software
    without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

The WebM Project also grants a patent license for its codec implementations; the full text is `src/c/libwebp/PATENTS` in the source code and at <https://github.com/webmproject/libwebp/blob/main/PATENTS>.

## Your own fonts and images

The [Fonts window](@/docs/builder-fonts.md) shows the license of each font and warns about missing or restrictive ones, but that is not legal advice. If you add fonts or images to a project, make sure you may use them and, before you share a project or export, that you may redistribute them.
