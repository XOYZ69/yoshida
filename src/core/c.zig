//! Bindings to the bundled stb libraries plus the tiny libc they need.
//! The C code is compiled without a libc (see src/c/include), so the allocator
//! and math functions it calls are provided here.

const std = @import("std");
const builtin = @import("builtin");

/// Allocator used by the C code. Thread-safe on native targets.
const c_allocator: std.mem.Allocator = if (builtin.cpu.arch.isWasm())
    std.heap.wasm_allocator
else
    std.heap.smp_allocator;

const header_size = 16;

export fn ystb_malloc(size: usize) ?*anyopaque {
    const total = std.math.add(usize, size, header_size) catch return null;
    const mem = c_allocator.alignedAlloc(u8, .@"16", total) catch return null;
    std.mem.writeInt(usize, mem[0..@sizeOf(usize)], size, .little);
    return mem.ptr + header_size;
}

export fn ystb_free(ptr: ?*anyopaque) void {
    const p = ptr orelse return;
    const base: [*]align(16) u8 = @alignCast(@as([*]u8, @ptrCast(p)) - header_size);
    const size = std.mem.readInt(usize, base[0..@sizeOf(usize)], .little);
    c_allocator.free(base[0 .. size + header_size]);
}

export fn ystb_realloc(ptr: ?*anyopaque, new_size: usize) ?*anyopaque {
    const p = ptr orelse return ystb_malloc(new_size);
    const base: [*]u8 = @as([*]u8, @ptrCast(p)) - header_size;
    const old_size = std.mem.readInt(usize, base[0..@sizeOf(usize)], .little);
    const fresh = ystb_malloc(new_size) orelse return null;
    const n = @min(old_size, new_size);
    @memcpy(@as([*]u8, @ptrCast(fresh))[0..n], @as([*]u8, @ptrCast(p))[0..n]);
    ystb_free(p);
    return fresh;
}

fn ystb_calloc(n: usize, size: usize) callconv(.c) ?*anyopaque {
    const total = std.math.mul(usize, n, size) catch return null;
    const p = ystb_malloc(total) orelse return null;
    @memset(@as([*]u8, @ptrCast(p))[0..total], 0);
    return p;
}

export fn ystb_strlen(s: [*:0]const u8) usize {
    return std.mem.len(s);
}

export fn ystb_strcmp(a: [*:0]const u8, b: [*:0]const u8) c_int {
    return switch (std.mem.orderZ(u8, a, b)) {
        .lt => -1,
        .eq => 0,
        .gt => 1,
    };
}

export fn ystb_strncmp(a: [*]const u8, b: [*]const u8, n: usize) c_int {
    var i: usize = 0;
    while (i < n) : (i += 1) {
        if (a[i] != b[i]) return if (a[i] < b[i]) -1 else 1;
        if (a[i] == 0) return 0;
    }
    return 0;
}

export fn ystb_pow(x: f64, y: f64) f64 {
    return std.math.pow(f64, x, y);
}

export fn ystb_fmod(x: f64, y: f64) f64 {
    return @mod(x, y);
}

export fn ystb_cos(x: f64) f64 {
    return @cos(x);
}

export fn ystb_acos(x: f64) f64 {
    return std.math.acos(x);
}

export fn ystb_ldexp(x: f64, e: c_int) f64 {
    return std.math.ldexp(x, e);
}

export fn ystb_sin(x: f64) f64 {
    return @sin(x);
}

export fn ystb_tan(x: f64) f64 {
    return @tan(x);
}

export fn ystb_atan2(y: f64, x: f64) f64 {
    return std.math.atan2(y, x);
}

export fn ystb_round(x: f64) f64 {
    return @round(x);
}

fn ystb_frexp(x: f64, e: *c_int) callconv(.c) f64 {
    const r = std.math.frexp(x);
    e.* = r.exponent;
    return r.significand;
}

fn ystb_log(x: f64) callconv(.c) f64 {
    return @log(x);
}

fn ystb_log10(x: f64) callconv(.c) f64 {
    return @log10(x);
}

fn ystb_exp(x: f64) callconv(.c) f64 {
    return @exp(x);
}

// Only libwebp and stb_image_write's HDR writer (unused) call these. The
// WebAssembly build has no libwebp, and an export there would end up in
// yoshida.wasm whether used or not.
comptime {
    if (!builtin.cpu.arch.isWasm()) {
        @export(&ystb_calloc, .{ .name = "ystb_calloc" });
        @export(&ystb_frexp, .{ .name = "ystb_frexp" });
        @export(&ystb_log, .{ .name = "ystb_log" });
        @export(&ystb_log10, .{ .name = "ystb_log10" });
        @export(&ystb_exp, .{ .name = "ystb_exp" });
    }
}

// ---------------------------------------------------------------- stb_image

pub extern fn stbi_load_from_memory(buffer: [*]const u8, len: c_int, x: *c_int, y: *c_int, channels_in_file: *c_int, desired_channels: c_int) ?[*]u8;
pub extern fn stbi_load_16_from_memory(buffer: [*]const u8, len: c_int, x: *c_int, y: *c_int, channels_in_file: *c_int, desired_channels: c_int) ?[*]u16;
pub extern fn stbi_is_16_bit_from_memory(buffer: [*]const u8, len: c_int) c_int;
pub extern fn stbi_image_free(data: ?*anyopaque) void;
pub extern fn stbi_failure_reason() ?[*:0]const u8;

// ---------------------------------------------------------------- stb_image_write

/// Receives the encoded bytes in pieces.
pub const stbi_write_func = fn (context: ?*anyopaque, data: ?*anyopaque, size: c_int) callconv(.c) void;
/// JPEG from 8-bit pixels with `comp` channels (1 to 4; alpha is ignored),
/// quality 1 to 100. 0 on failure.
pub extern fn ystb_write_jpg(func: *const stbi_write_func, context: ?*anyopaque, w: c_int, h: c_int, comp: c_int, data: [*]const u8, quality: c_int) c_int;

// ---------------------------------------------------------------- stb_truetype

pub extern fn ystb_fontinfo_size() c_int;
pub extern fn stbtt_GetFontOffsetForIndex(data: [*]const u8, index: c_int) c_int;
pub extern fn stbtt_InitFont(info: *anyopaque, data: [*]const u8, offset: c_int) c_int;
pub extern fn stbtt_ScaleForMappingEmToPixels(info: *const anyopaque, pixels: f32) f32;
pub extern fn stbtt_GetFontVMetrics(info: *const anyopaque, ascent: *c_int, descent: *c_int, line_gap: *c_int) void;
pub extern fn stbtt_GetCodepointHMetrics(info: *const anyopaque, codepoint: c_int, advance: *c_int, lsb: *c_int) void;
pub extern fn stbtt_GetCodepointKernAdvance(info: *const anyopaque, ch1: c_int, ch2: c_int) c_int;
pub extern fn stbtt_FindGlyphIndex(info: *const anyopaque, codepoint: c_int) c_int;
pub extern fn stbtt_GetCodepointBitmapBoxSubpixel(info: *const anyopaque, codepoint: c_int, scale_x: f32, scale_y: f32, shift_x: f32, shift_y: f32, ix0: *c_int, iy0: *c_int, ix1: *c_int, iy1: *c_int) void;
pub extern fn stbtt_MakeCodepointBitmapSubpixel(info: *const anyopaque, output: [*]u8, out_w: c_int, out_h: c_int, out_stride: c_int, scale_x: f32, scale_y: f32, shift_x: f32, shift_y: f32, codepoint: c_int) void;
pub extern fn stbtt_GetCodepointSDF(info: *const anyopaque, scale: f32, codepoint: c_int, padding: c_int, onedge_value: u8, pixel_dist_scale: f32, width: *c_int, height: *c_int, xoff: *c_int, yoff: *c_int) ?[*]u8;
pub extern fn stbtt_FreeSDF(bitmap: [*]u8, userdata: ?*anyopaque) void;

/// One outline command of a glyph, in font units with y up.
pub const stbtt_vertex = extern struct {
    x: i16,
    y: i16,
    cx: i16,
    cy: i16,
    cx1: i16,
    cy1: i16,
    kind: u8,
    padding: u8,

    pub const move = 1;
    pub const line = 2;
    pub const quad = 3;
    pub const cubic = 4;
};
pub extern fn stbtt_GetGlyphShape(info: *const anyopaque, glyph_index: c_int, vertices: *?[*]stbtt_vertex) c_int;
pub extern fn stbtt_FreeShape(info: *const anyopaque, vertices: ?[*]stbtt_vertex) void;

// ---------------------------------------------------------------- simplewebp

pub const simplewebp = opaque {};
pub extern fn simplewebp_load_from_memory(data: [*]u8, size: usize, allocator: ?*const anyopaque, out: *?*simplewebp) c_int;
pub extern fn simplewebp_get_dimensions(webp: *simplewebp, width: *usize, height: *usize) void;
pub extern fn simplewebp_decode(webp: *simplewebp, buffer: [*]u8, settings: ?*anyopaque) c_int;
pub extern fn simplewebp_unload(webp: *simplewebp) void;
pub extern fn simplewebp_get_error_text(err: c_int) [*:0]const u8;

// ---------------------------------------------------------------- libwebp

/// The WebP encoder is compiled for native targets only (build.zig).
pub const has_webp_encoder = !builtin.cpu.arch.isWasm();
/// Largest width and height of a WebP image.
pub const webp_max_side = 16383;
// The simple encoding API: the size of the file in `output` (free it with
// WebPFree), 0 on failure. Lossy quality is 0 to 100.
pub extern fn WebPEncodeRGB(rgb: [*]const u8, width: c_int, height: c_int, stride: c_int, quality: f32, output: *?[*]u8) usize;
pub extern fn WebPEncodeRGBA(rgba: [*]const u8, width: c_int, height: c_int, stride: c_int, quality: f32, output: *?[*]u8) usize;
pub extern fn WebPEncodeLosslessRGB(rgb: [*]const u8, width: c_int, height: c_int, stride: c_int, output: *?[*]u8) usize;
pub extern fn WebPEncodeLosslessRGBA(rgba: [*]const u8, width: c_int, height: c_int, stride: c_int, output: *?[*]u8) usize;
pub extern fn WebPFree(ptr: ?*anyopaque) void;

// ---------------------------------------------------------------- nanosvg

pub const NSVGimage = extern struct {
    width: f32,
    height: f32,
    shapes: ?*NSVGshape,
};
pub const NSVGshape = opaque {};
pub const NSVGrasterizer = opaque {};
/// Parses a NUL-terminated SVG document; it changes the text while parsing.
pub extern fn nsvgParse(input: [*:0]u8, units: [*:0]const u8, dpi: f32) ?*NSVGimage;
pub extern fn nsvgDelete(image: *NSVGimage) void;
pub extern fn nsvgCreateRasterizer() ?*NSVGrasterizer;
pub extern fn nsvgDeleteRasterizer(r: *NSVGrasterizer) void;
/// Draws `image` scaled by `scale` and moved by (tx, ty) into straight
/// 8-bit RGBA pixels.
pub extern fn nsvgRasterize(r: *NSVGrasterizer, image: *NSVGimage, tx: f32, ty: f32, scale: f32, dst: [*]u8, w: c_int, h: c_int, stride: c_int) void;

// Helpers in stb_impl.c for the pattern fills (render.zig draws those).
// `stroke` picks the stroke paint (1) or the fill paint (0).
pub extern fn ystb_nsvg_next(shape: *NSVGshape) ?*NSVGshape;
/// 0 none, 1 color, 2 linear gradient, 3 radial gradient.
pub extern fn ystb_nsvg_paint_type(shape: *NSVGshape, stroke: c_int) c_int;
pub extern fn ystb_nsvg_paint_id(shape: *NSVGshape, stroke: c_int) [*:0]const u8;
/// From image coordinates to the gradient's; null for other paints.
pub extern fn ystb_nsvg_paint_xform(shape: *NSVGshape, stroke: c_int) ?*const [6]f32;
pub extern fn ystb_nsvg_bounds(shape: *NSVGshape, xform: *const [6]f32, bounds: *[4]f32) void;
/// Moves every shape (and gradient or pattern paint) by (dx, dy) image pixels.
pub extern fn ystb_nsvg_translate(image: *NSVGimage, dx: f32, dy: f32) void;
pub extern fn ystb_nsvg_draw_range(r: *NSVGrasterizer, image: *NSVGimage, first: ?*NSVGshape, end: ?*NSVGshape, scale: f32, dst: [*]u8, w: c_int, h: c_int, stride: c_int) void;
pub extern fn ystb_nsvg_draw_part(r: *NSVGrasterizer, image: *NSVGimage, shape: *NSVGshape, stroke: c_int, solid: c_int, scale: f32, dst: [*]u8, w: c_int, h: c_int, stride: c_int) void;

test "ystb_malloc refuses sizes that overflow with its header" {
    try std.testing.expect(ystb_malloc(std.math.maxInt(usize)) == null);
    try std.testing.expect(ystb_malloc(std.math.maxInt(usize) - header_size + 1) == null);
    const p = ystb_malloc(8) orelse return error.OutOfMemory;
    ystb_free(p);
}
