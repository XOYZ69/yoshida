//! A minimal PDF writer: one page per card, the card as an image
//! (`addPage`) or as vector drawing (`addVector`, see pdf_vector.zig). The
//! page size comes from `canvas.dpi` (72 when unknown, one canvas pixel per
//! point, so a render at a larger scale keeps the page size);
//! `canvas.bleed` sets the TrimBox and BleedBox. `imageCard` and
//! `vectorCard` write a card once for print layout pages (print.zig).

const std = @import("std");
const raster = @import("raster.zig");
const vector = @import("vector.zig");
const pdf_vector = @import("pdf_vector.zig");
const Allocator = std.mem.Allocator;

/// 8-bit straight RGB and alpha from premultiplied 16-bit pixels.
pub const Pixels = struct {
    rgb: []u8,
    /// Null when every pixel is opaque.
    alpha: ?[]u8,

    pub fn init(gpa: Allocator, px: []const u16, w: u32, h: u32) Allocator.Error!Pixels {
        const n = @as(usize, w) * h;
        const rgb = try gpa.alloc(u8, n * 3);
        errdefer gpa.free(rgb);
        const alpha = try gpa.alloc(u8, n);
        errdefer gpa.free(alpha);
        var opaque_all = true;
        for (0..n) |i| {
            const p = px[i * 4 ..][0..4];
            const a: u32 = p[3];
            alpha[i] = @intCast((a * 255 + 32767) / 65535);
            if (alpha[i] != 255) opaque_all = false;
            inline for (0..3) |k| {
                const straight: u32 = if (a == 0) 0 else @min(65535, (@as(u32, p[k]) * 65535 + a / 2) / a);
                rgb[i * 3 + k] = @intCast((straight * 255 + 32767) / 65535);
            }
        }
        if (opaque_all) {
            gpa.free(alpha);
            return .{ .rgb = rgb, .alpha = null };
        }
        return .{ .rgb = rgb, .alpha = alpha };
    }

    pub fn deinit(p: *Pixels, gpa: Allocator) void {
        gpa.free(p.rgb);
        if (p.alpha) |a| gpa.free(a);
    }
};

/// One card's compressed pixels and page geometry.
pub const Page = struct {
    w: u32,
    h: u32,
    dpi: f64,
    bleed: f64,
    margin: f64,
    /// Bitmap pixels per canvas pixel (`raster.Bitmap.scale`).
    scale: f64 = 1,
    rgb: []u8,
    /// Soft mask; null when every pixel is opaque.
    alpha: ?[]u8,

    pub fn init(gpa: Allocator, b: *const raster.Bitmap) !Page {
        var px = try Pixels.init(gpa, b.px, b.w, b.h);
        defer px.deinit(gpa);
        const rgb_z = try raster.deflate(gpa, px.rgb);
        errdefer gpa.free(rgb_z);
        return .{ .w = b.w, .h = b.h, .dpi = b.dpi, .bleed = b.bleed, .margin = b.margin, .scale = b.scale, .rgb = rgb_z, .alpha = if (px.alpha) |a| try raster.deflate(gpa, a) else null };
    }

    /// PDF points per bitmap pixel: from the dpi, or one point per canvas pixel.
    pub fn pointsPerPixel(p: *const Page) f64 {
        return 72.0 / (if (p.dpi > 0) p.dpi else 72.0 * (if (p.scale > 0) p.scale else 1));
    }

    pub fn deinit(p: *Page, gpa: Allocator) void {
        gpa.free(p.rgb);
        if (p.alpha) |a| gpa.free(a);
    }
};

/// A card written once and placed on print layout pages (print.zig).
pub const Card = struct {
    /// The object number of an image XObject (drawn into the unit square)
    /// or of a form XObject (drawn in points from its bottom-left corner).
    id: u32,
    image: bool,
    /// The whole card with its bleed, and the bleed on each side, in points.
    w: f64,
    h: f64,
    bleed: f64 = 0,
};

pub const Writer = struct {
    gpa: Allocator,
    out: std.Io.Writer.Allocating,
    /// Byte offset of every object, by object number - 1.
    offsets: std.ArrayList(usize) = .empty,
    pages: std.ArrayList(u32) = .empty,
    /// The objects of vector pages, by the hash of their content: pages share
    /// what is the same (glyph outlines, images).
    vector_objects: std.AutoHashMapUnmanaged(u64, u32) = .empty,
    /// For the vector pages made here (`addVector`, `vectorCard`).
    cache: pdf_vector.Cache = .{},

    pub fn init(gpa: Allocator) Allocator.Error!Writer {
        var w: Writer = .{ .gpa = gpa, .out = .init(gpa) };
        errdefer w.out.deinit();
        w.out.writer.writeAll("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n") catch return error.OutOfMemory;
        // Objects 1 (catalog) and 2 (pages) are written by `finish`.
        try w.offsets.appendSlice(gpa, &.{ 0, 0 });
        return w;
    }

    pub fn deinit(w: *Writer) void {
        w.out.deinit();
        w.offsets.deinit(w.gpa);
        w.pages.deinit(w.gpa);
        w.vector_objects.deinit(w.gpa);
        w.cache.deinit(w.gpa);
    }

    pub fn begin(w: *Writer) Allocator.Error!u32 {
        try w.offsets.append(w.gpa, w.out.written().len);
        const n: u32 = @intCast(w.offsets.items.len);
        w.out.writer.print("{d} 0 obj\n", .{n}) catch return error.OutOfMemory;
        return n;
    }

    fn beginReserved(w: *Writer, n: u32) Allocator.Error!void {
        w.offsets.items[n - 1] = w.out.written().len;
        w.out.writer.print("{d} 0 obj\n", .{n}) catch return error.OutOfMemory;
    }

    /// Adds an object from what follows its number line; its number.
    pub fn object(w: *Writer, body: []const u8) Allocator.Error!u32 {
        const n = try w.begin();
        w.out.writer.writeAll(body) catch return error.OutOfMemory;
        return n;
    }

    /// The file from the content of object `n` on.
    pub fn objectAt(w: *Writer, n: u32) []const u8 {
        const from = w.out.written()[w.offsets.items[n - 1]..];
        return from[std.mem.indexOfScalar(u8, from, '\n').? + 1 ..];
    }

    pub fn stream(w: *Writer, dict: []const u8, data: []const u8) Allocator.Error!void {
        const o = &w.out.writer;
        o.print("<< {s} /Length {d} >>\nstream\n", .{ dict, data.len }) catch return error.OutOfMemory;
        o.writeAll(data) catch return error.OutOfMemory;
        o.writeAll("\nendstream\nendobj\n") catch return error.OutOfMemory;
    }

    /// Adds one page showing `b` (with its dpi, bleed and crop-mark margin).
    pub fn addPage(w: *Writer, b: *const raster.Bitmap) !void {
        var page = try Page.init(w.gpa, b);
        defer page.deinit(w.gpa);
        try w.addPrepared(&page);
    }

    /// Adds a page prepared (perhaps on another thread) with `Page.init`.
    pub fn addPrepared(w: *Writer, pg: *const Page) !void {
        const img = try w.imageObject(pg);
        const k = pg.pointsPerPixel();
        const pw = @as(f64, @floatFromInt(pg.w)) * k;
        const ph = @as(f64, @floatFromInt(pg.h)) * k;
        const content = blk: {
            var buf: [128]u8 = undefined;
            const text = try std.fmt.bufPrint(&buf, "q {d:.4} 0 0 {d:.4} 0 0 cm /Im0 Do Q", .{ pw, ph });
            const id = try w.begin();
            try w.stream("", text);
            break :blk id;
        };
        const page = try w.begin();
        // Boxes in PDF points, origin bottom-left; the bleed box is the card,
        // the trim box is inside it by `bleed`.
        const m = pg.margin * k;
        const bl = pg.bleed * k;
        w.out.writer.print(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {d:.4} {d:.4}] /BleedBox [{d:.4} {d:.4} {d:.4} {d:.4}] /TrimBox [{d:.4} {d:.4} {d:.4} {d:.4}] /Resources << /XObject << /Im0 {d} 0 R >> >> /Contents {d} 0 R >>\nendobj\n",
            .{ pw, ph, m, m, pw - m, ph - m, m + bl, m + bl, pw - m - bl, ph - m - bl, img, content },
        ) catch return error.OutOfMemory;
        try w.pages.append(w.gpa, page);
    }

    /// The image XObject of a page (and its soft mask); its object number.
    fn imageObject(w: *Writer, pg: *const Page) !u32 {
        var smask: ?u32 = null;
        if (pg.alpha) |z| {
            smask = try w.begin();
            var buf: [160]u8 = undefined;
            try w.stream(try std.fmt.bufPrint(&buf, "/Type /XObject /Subtype /Image /Width {d} /Height {d} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode", .{ pg.w, pg.h }), z);
        }
        const img = try w.begin();
        var buf: [200]u8 = undefined;
        var sm: [32]u8 = undefined;
        const sm_text = if (smask) |sid| try std.fmt.bufPrint(&sm, " /SMask {d} 0 R", .{sid}) else "";
        try w.stream(try std.fmt.bufPrint(&buf, "/Type /XObject /Subtype /Image /Width {d} /Height {d} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode{s}", .{ pg.w, pg.h, sm_text }), pg.rgb);
        return img;
    }

    /// `b` as an image to place on print layout pages (`print.Sheets`); the
    /// bitmap has no crop-mark margin.
    pub fn imageCard(w: *Writer, b: *const raster.Bitmap) !Card {
        var pg = try Page.init(w.gpa, b);
        defer pg.deinit(w.gpa);
        return w.preparedCard(&pg);
    }

    /// `imageCard` for a page prepared (perhaps on another thread) with
    /// `Page.init`.
    pub fn preparedCard(w: *Writer, pg: *const Page) !Card {
        const id = try w.imageObject(pg);
        const k = pg.pointsPerPixel();
        return .{ .id = id, .image = true, .w = @as(f64, @floatFromInt(pg.w)) * k, .h = @as(f64, @floatFromInt(pg.h)) * k, .bleed = pg.bleed * k };
    }

    /// A vector scene as a form to place on print layout pages.
    pub fn vectorCard(w: *Writer, scene: *const vector.Scene) !Card {
        var p = try pdf_vector.prepareCard(w.gpa, &w.cache, scene);
        defer p.deinit(w.gpa);
        return w.preparedVectorCard(&p);
    }

    /// `vectorCard` for a form prepared (perhaps on another thread) with
    /// `pdf_vector.prepareCard`.
    pub fn preparedVectorCard(w: *Writer, p: *const pdf_vector.Prepared) !Card {
        return .{ .id = try pdf_vector.addObjects(w, p), .image = false, .w = p.w, .h = p.h, .bleed = p.bleed };
    }

    /// Adds one page drawn from a vector scene, with crop marks in a margin
    /// when asked. The page is the size of the image page for the same card.
    pub fn addVector(w: *Writer, scene: *const vector.Scene, crop_marks: bool) !void {
        var p = try pdf_vector.preparePage(w.gpa, &w.cache, scene, crop_marks);
        defer p.deinit(w.gpa);
        try w.addPreparedVector(&p);
    }

    /// Adds a page prepared (perhaps on another thread) with
    /// `pdf_vector.preparePage`.
    pub fn addPreparedVector(w: *Writer, p: *const pdf_vector.Prepared) !void {
        try w.pages.append(w.gpa, try pdf_vector.addObjects(w, p));
    }

    /// The finished file. The writer can be deinitialised afterwards.
    pub fn finish(w: *Writer) Allocator.Error![]u8 {
        const o = &w.out.writer;
        try w.beginReserved(1);
        o.writeAll("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n") catch return error.OutOfMemory;
        try w.beginReserved(2);
        o.writeAll("<< /Type /Pages /Kids [") catch return error.OutOfMemory;
        for (w.pages.items, 0..) |p, i| o.print("{s}{d} 0 R", .{ if (i > 0) " " else "", p }) catch return error.OutOfMemory;
        o.print("] /Count {d} >>\nendobj\n", .{w.pages.items.len}) catch return error.OutOfMemory;
        const xref = w.out.written().len;
        o.print("xref\n0 {d}\n0000000000 65535 f \n", .{w.offsets.items.len + 1}) catch return error.OutOfMemory;
        for (w.offsets.items) |off| o.print("{d:0>10} 00000 n \n", .{off}) catch return error.OutOfMemory;
        o.print("trailer\n<< /Size {d} /Root 1 0 R >>\nstartxref\n{d}\n%%EOF\n", .{ w.offsets.items.len + 1, xref }) catch return error.OutOfMemory;
        return w.out.toOwnedSlice() catch return error.OutOfMemory;
    }
};

test "pdf with one page" {
    const gpa = std.testing.allocator;
    var b = try raster.Bitmap.init(gpa, 0, 0, 4, 2);
    defer b.deinit(gpa);
    b.fill(.{ 65535, 0, 0, 65535 });
    b.dpi = 144;
    var w = try Writer.init(gpa);
    defer w.deinit();
    try w.addPage(&b);
    const out = try w.finish();
    defer gpa.free(out);
    try std.testing.expect(std.mem.startsWith(u8, out, "%PDF-1.4"));
    try std.testing.expect(std.mem.indexOf(u8, out, "/MediaBox [0 0 2.0000 1.0000]") != null);
    try std.testing.expect(std.mem.endsWith(u8, out, "%%EOF\n"));
}

fn mediaBox(gpa: Allocator, b: *const raster.Bitmap, want: []const u8) !void {
    var w = try Writer.init(gpa);
    defer w.deinit();
    try w.addPage(b);
    const out = try w.finish();
    defer gpa.free(out);
    try std.testing.expect(std.mem.indexOf(u8, out, want) != null);
}

test "page size does not change with the render scale" {
    const gpa = std.testing.allocator;
    // With a dpi: the dpi grows with the scale.
    var b = try raster.Bitmap.init(gpa, 0, 0, 8, 4);
    defer b.deinit(gpa);
    b.fill(.{ 65535, 0, 0, 65535 });
    b.dpi = 288;
    b.scale = 2;
    try mediaBox(gpa, &b, "/MediaBox [0 0 2.0000 1.0000]");
    // Without one: one canvas pixel per point, as at scale 1.
    b.dpi = 0;
    try mediaBox(gpa, &b, "/MediaBox [0 0 4.0000 2.0000]");
    // Crop marks without a dpi: the same page at 1x and 2x.
    var one = try raster.Bitmap.init(gpa, 0, 0, 4, 2);
    defer one.deinit(gpa);
    var m1 = try raster.withCropMarks(gpa, &one);
    defer m1.deinit(gpa);
    var m2 = try raster.withCropMarks(gpa, &b);
    defer m2.deinit(gpa);
    try std.testing.expectEqual(m1.margin * 2, m2.margin);
    var buf: [64]u8 = undefined;
    const pt = 4 + 2 * m1.margin;
    try mediaBox(gpa, &m2, try std.fmt.bufPrint(&buf, "/MediaBox [0 0 {d:.4} ", .{pt}));
    try mediaBox(gpa, &m1, try std.fmt.bufPrint(&buf, "/MediaBox [0 0 {d:.4} ", .{pt}));
}
