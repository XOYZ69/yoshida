# Vendored C libraries

These files are third-party source code copied into the repository. They are
not written or maintained by this project. Do not edit them by hand; update
them as described below.

| File             | Library                                                 | Version  | License                        | Upstream                                     |
| ---------------- | ------------------------------------------------------- | -------- | ------------------------------ | -------------------------------------------- |
| `stb_image.h`    | stb_image: PNG, JPEG, GIF and BMP decoding              | 2.30     | Public domain / MIT (dual)     | <https://github.com/nothings/stb>            |
| `stb_truetype.h` | stb_truetype: TrueType font parsing and glyph rendering | 1.26     | Public domain / MIT (dual)     | <https://github.com/nothings/stb>            |
| `stb_image_write.h` | stb_image_write: JPEG encoding                       | 1.19, commit 6b5799b (2026-11-19) | Public domain / MIT (dual) | <https://github.com/nothings/stb> |
| `simplewebp.h`   | simplewebp: WebP decoding                               | 20260718 | BSD-3-Clause (see end of file) | <https://github.com/MikuAuahDark/simplewebp> |
| `nanosvg.h`, `nanosvgrast.h` | nanosvg: SVG parsing and rasterising          | commit 239e102 (2026-07-09) | zlib (`nanosvg-LICENSE.txt`) | <https://github.com/memononen/nanosvg> |
| `libwebp/`       | libwebp: WebP encoding (encoder part only)              | 1.6.0 (tag commit 4fa2191) | BSD-3-Clause (`libwebp/COPYING`) and a patent grant (`libwebp/PATENTS`) | <https://github.com/webmproject/libwebp> |

## Why they are so large

Each library is a "single-header" library: the whole implementation lives in
one `.h` file so that it can be dropped into a project without a package
manager. Most of the size is decoder logic and, in the stb files, license text
and comments. Only the code that is actually used ends up in the compiled
binaries.

## How they are built

- `stb_impl.c` is the only place the libraries are compiled. It sets the
  feature switches (for example `STBI_ONLY_PNG`, `STBI_NO_HDR`,
  `STBI_NO_SIMD`) and then includes each header with its `*_IMPLEMENTATION`
  define.
- The binaries are built without a libc. The small headers in `include/`
  (`stdlib.h`, `string.h`, `math.h`, `assert.h`, `stdio.h`) are stubs that map
  the few libc functions the libraries need to yoshida's own implementations.
- nanosvg also needs `sscanf`, `strtol`, `strtoll`, `qsort`, `strchr`, `strstr` and `strncpy`; `stb_impl.c` has small versions written for exactly its uses. Its file functions (`nsvgParseFromFile`) compile against the stub `stdio.h` and always fail; yoshida does not use them.
- nanosvg has no `<text>` and no `<pattern>`. `../core/svgread.zig` rewrites an SVG file before nanosvg parses it (text becomes glyph outlines, patterns are taken out), and `stb_impl.c` has a few `ystb_nsvg_*` functions that let `../core/render.zig` draw single shapes for the pattern fills. They use the `NSVGshape` fields `fill`, `stroke`, `fillGradient`, `strokeGradient` and `next`; check them when updating nanosvg.
- stb_image_write is compiled in `stb_impl.c` too, for JPEG only in
  practice (`ystb_write_jpg`); yoshida writes PNG itself. Its output goes
  through a callback (`STBI_WRITE_NO_STDIO`).
- libwebp is not a single header. `build.zig` compiles the files in
  `libwebp/` (listed in `libwebp_sources`) for native targets only, with the
  same stub headers and without threads (`WEBP_USE_THREAD` is not defined).
  The WebAssembly build of the editor leaves it out, and
  `raster.encodeWebp` returns `error.Unsupported` there. The SIMD code
  (SSE2, SSE4.1, AVX2, NEON) is chosen at compile time from the target's CPU
  features. `include/inttypes.h` and the `log`, `log10`, `logf`, `expf`,
  `frexp` and `calloc` stubs exist for libwebp and stb_image_write.
- Format switches live in `stb_impl.c`. Removing a format there (for example
  GIF or BMP) makes the binaries smaller without touching the vendored files.

## How to update a library

1. Download the new version of the header from the upstream link above.
2. Replace the file in this directory with the downloaded one, unmodified.
3. Update the version in the table above.
4. Run `zig build test`, then render an example (`yoshida render examples/poker --out out`) and check that images and text still look right.
5. If the new version needs additional libc functions, add them to the stubs in `include/`.

## libwebp: what is vendored and how to update it

`libwebp/` holds the parts of a libwebp release that the encoder needs,
unmodified: `COPYING`, `PATENTS`, `AUTHORS`, `src/enc/`, `src/utils/`,
`sharpyuv/` (the `.c` and `.h` files), `src/dsp/` without the MIPS and MSA
files, five headers of `src/webp/` (`types.h`, `encode.h`, `decode.h`,
`format_constants.h`, `mux_types.h`) and five headers of `src/dec/` that
the encoder includes (`common_dec.h`, `vp8_dec.h`, `vp8i_dec.h`,
`vp8li_dec.h`, `webpi_dec.h`). The decoder, the mux and demux libraries,
the examples and the build files are left out.

To update:

1. Download the release tarball of the new tag,
   `https://github.com/webmproject/libwebp/archive/refs/tags/vX.Y.Z.tar.gz`,
   and check it against the tag on GitHub (for example compare each file's
   `git hash-object` with the tree of the tag commit).
2. Replace the files listed above with the new ones; add new `.c` files of
   those folders to `libwebp_sources` in `build.zig` and drop removed ones.
3. Update the version in the table above and in
   `site/content/docs/third-party-notices.md`.
4. Run `zig build test` (it encodes and decodes WebP) and build every
   release target (`zig build -Dtarget=x86_64-windows-gnu` and the others in
   `.github/workflows/ci.yml`). Missing libc functions show up as compile
   errors; add them to `include/` and `../core/c.zig`.

## Other bundled third-party files

- `../core/assets/Lato-Regular.ttf`: default font, SIL Open Font License 1.1 (`../core/assets/OFL.txt`), <https://www.latofonts.com>.
- `../core/assets/NotoSansSymbols2-Subset.ttf`: fallback font for arrows, shapes, stars and other symbols (a subset of Noto Sans Symbols 2), SIL Open Font License 1.1 (`../core/assets/NotoSansSymbols2-OFL.txt`), <https://github.com/notofonts/symbols>.
