//! Vector pages for the PDF writer: a vector scene as page content (paths,
//! glyph outlines, images, transparency groups and soft masks), at the same
//! page size and boxes as the image page of the same card
//! (docs: site/content/docs/saving-images-and-privacy.md).

const std = @import("std");
const pdf = @import("pdf.zig");
const raster = @import("raster.zig");
const text = @import("text.zig");
const vector = @import("vector.zig");
const Color = @import("value.zig").Color;
const Allocator = std.mem.Allocator;
const Writer = pdf.Writer;
const Out = std.Io.Writer.Allocating;

/// Bytes that prepared pages and caches share, perhaps on several threads.
const Blob = struct {
    users: std.atomic.Value(u32) = .init(1),
    bytes: []u8,

    /// Takes over `bytes`.
    fn create(gpa: Allocator, bytes: []u8) Allocator.Error!*Blob {
        errdefer gpa.free(bytes);
        const b = try gpa.create(Blob);
        b.* = .{ .bytes = bytes };
        return b;
    }

    fn keep(b: *Blob) *Blob {
        _ = b.users.fetchAdd(1, .monotonic);
        return b;
    }

    fn release(b: *Blob, gpa: Allocator) void {
        if (b.users.fetchSub(1, .acq_rel) != 1) return;
        gpa.free(b.bytes);
        gpa.destroy(b);
    }
};

/// The number of object `object` of the same page goes in at byte `at`.
const Ref = struct { at: usize, object: u32 };

/// An object without its number (what follows `N 0 obj`), with gaps for the
/// numbers of others.
const Object = struct {
    blob: *Blob,
    refs: []const Ref = &.{},

    fn deinit(o: *const Object, gpa: Allocator) void {
        o.blob.release(gpa);
        gpa.free(o.refs);
    }
};

/// A page, or a form for a print layout, made on any thread: every object it
/// needs, compressed, in the order they are first used. `Writer.addPreparedVector`
/// gives them their numbers and leaves out those the file has already, so
/// the file does not depend on who made which page. It points at nothing of
/// the scene or its assets.
pub const Prepared = struct {
    /// Each refers to earlier ones only; the last is the page or the form.
    objects: std.ArrayList(Object) = .empty,
    page: bool,
    /// The form's size and bleed in points (`pdf.Card`).
    w: f64 = 0,
    h: f64 = 0,
    bleed: f64 = 0,

    pub fn deinit(p: *Prepared, gpa: Allocator) void {
        for (p.objects.items) |*o| o.deinit(gpa);
        p.objects.deinit(gpa);
    }

    /// Bytes it holds, with those it shares.
    pub fn size(p: *const Prepared) usize {
        var n: usize = 0;
        for (p.objects.items) |o| n += o.blob.bytes.len;
        return n;
    }

    const head_len = 40;

    /// As bytes, for another instance of the core: little-endian u64 (page,
    /// w, h, bleed, objects), then each object's length, number of refs,
    /// refs and bytes. The caller owns the result.
    pub fn pack(p: *const Prepared, gpa: Allocator) Allocator.Error![]u8 {
        var n: usize = head_len + p.size();
        for (p.objects.items) |o| n += 16 + o.refs.len * 16;
        const out = try gpa.alloc(u8, n);
        var w: std.Io.Writer = .fixed(out);
        const fields = [_]u64{ @intFromBool(p.page), @bitCast(p.w), @bitCast(p.h), @bitCast(p.bleed), p.objects.items.len };
        // The buffer has the exact size.
        for (fields) |v| w.writeInt(u64, v, .little) catch unreachable;
        for (p.objects.items) |o| {
            w.writeInt(u64, o.blob.bytes.len, .little) catch unreachable;
            w.writeInt(u64, o.refs.len, .little) catch unreachable;
            for (o.refs) |r| {
                w.writeInt(u64, r.at, .little) catch unreachable;
                w.writeInt(u64, r.object, .little) catch unreachable;
            }
            w.writeAll(o.blob.bytes) catch unreachable;
        }
        return out;
    }

    /// What `pack` wrote; null when `bytes` are something else.
    pub fn unpack(gpa: Allocator, bytes: []const u8) Allocator.Error!?Prepared {
        var in: std.Io.Reader = .fixed(bytes);
        var head: [5]u64 = undefined;
        for (&head) |*v| v.* = in.takeInt(u64, .little) catch return null;
        if (head[0] > 1 or head[4] == 0) return null;
        var p: Prepared = .{ .page = head[0] == 1, .w = @bitCast(head[1]), .h = @bitCast(head[2]), .bleed = @bitCast(head[3]) };
        var fine = false;
        defer if (!fine) p.deinit(gpa);
        for (0..std.math.cast(usize, head[4]) orelse return null) |i| {
            const len = in.takeInt(u64, .little) catch return null;
            const count = in.takeInt(u64, .little) catch return null;
            if (count > in.bufferedLen() / 16) return null;
            const refs = try gpa.alloc(Ref, @intCast(count));
            var taken = false;
            defer if (!taken) gpa.free(refs);
            var before: usize = 0;
            for (refs) |*r| {
                const at = in.takeInt(u64, .little) catch return null;
                const object = in.takeInt(u64, .little) catch return null;
                if (at < before or at > len or object >= i) return null;
                r.* = .{ .at = @intCast(at), .object = @intCast(object) };
                before = r.at;
            }
            if (len > in.bufferedLen()) return null;
            const data = in.take(@intCast(len)) catch return null;
            const blob = try Blob.create(gpa, try gpa.dupe(u8, data));
            p.objects.append(gpa, .{ .blob = blob, .refs = refs }) catch |e| {
                blob.release(gpa);
                return e;
            };
            taken = true;
        }
        if (in.bufferedLen() != 0) return null;
        fine = true;
        return p;
    }
};

/// Compressed glyph outlines and images one thread keeps for its next pages,
/// by their content, so nothing in it goes stale.
pub const Cache = struct {
    /// Above this it is emptied but for the newest.
    max_bytes: usize = 128 << 20,
    bytes: usize = 0,
    map: std.AutoHashMapUnmanaged(Key, Entry) = .empty,

    const Key = [2]u64;
    /// An object, and for an image with transparency its mask, whose number
    /// goes in at `mask_at`.
    const Entry = struct {
        blob: *Blob,
        mask: ?*Blob = null,
        mask_at: usize = 0,

        fn size(e: Entry) usize {
            return e.blob.bytes.len + if (e.mask) |m| m.bytes.len else 0;
        }
        fn release(e: Entry, gpa: Allocator) void {
            e.blob.release(gpa);
            if (e.mask) |m| m.release(gpa);
        }
    };

    pub fn deinit(c: *Cache, gpa: Allocator) void {
        c.clear(gpa);
        c.map.deinit(gpa);
    }

    pub fn clear(c: *Cache, gpa: Allocator) void {
        var it = c.map.valueIterator();
        while (it.next()) |e| e.release(gpa);
        c.map.clearRetainingCapacity();
        c.bytes = 0;
    }

    fn put(c: *Cache, gpa: Allocator, key: Key, e: Entry) Allocator.Error!void {
        if (c.bytes + e.size() > c.max_bytes) c.clear(gpa);
        try c.map.putNoClobber(gpa, key, e);
        _ = e.blob.keep();
        if (e.mask) |m| _ = m.keep();
        c.bytes += e.size();
    }
};

/// Two hashes of the same data: images and outlines count as equal when
/// both are.
const Hasher = struct {
    h: [2]std.hash.Wyhash = .{ .init(0x796f7368), .init(0x6964612e) },

    fn add(s: *Hasher, bytes: []const u8) void {
        for (&s.h) |*h| h.update(bytes);
    }
    fn int(s: *Hasher, v: u32) void {
        s.add(std.mem.asBytes(&v));
    }
    fn key(s: *Hasher) Cache.Key {
        return .{ s.h[0].final(), s.h[1].final() };
    }
};

const GlyphKey = struct { font: *const text.Font, gid: u32, outline: bool };

/// A box that no content reaches out of (clipping is done with real clips).
const huge_box = "[-100000 -100000 100000 100000]";

/// The scene as a page, for `Writer.addPreparedVector`. With `crop_marks` the
/// page gets the same white margin with marks at the trim lines as
/// `raster.withCropMarks`.
pub fn preparePage(gpa: Allocator, cache: *Cache, scene: *const vector.Scene, crop_marks: bool) !Prepared {
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    var p: Prepared = .{ .page = true };
    errdefer p.deinit(gpa);
    var b: Builder = .{ .gpa = gpa, .cache = cache, .p = &p, .arena = arena_state.allocator(), .scene = scene };
    const k: f64 = 72.0 / (if (scene.dpi > 0) scene.dpi else 72.0);
    const sheet = Sheet.of(scene, crop_marks);
    const root = try b.newStream();
    // Canvas pixels, y down, inside the margin.
    try b.card(k, sheet.margin);
    if (crop_marks) try b.marks(sheet, k);

    const content = try raster.deflate(gpa, root.out.written());
    defer gpa.free(content);
    const content_id = try b.object("/Filter /FlateDecode", content);
    const resources = try b.resources(root);
    // Boxes in PDF points, origin bottom-left; the bleed box is the card, the
    // trim box is inside it by `bleed`.
    const pw = sheet.width * k;
    const ph = sheet.height * k;
    const m = sheet.margin * k;
    const bl = scene.bleed * k;
    _ = try b.object(try std.fmt.allocPrint(
        b.arena,
        "/Type /Page /Parent 2 0 R /MediaBox [0 0 {d:.4} {d:.4}] /BleedBox [{d:.4} {d:.4} {d:.4} {d:.4}] /TrimBox [{d:.4} {d:.4} {d:.4} {d:.4}] /Resources {s} /Contents " ++ ref_format ++ " 0 R",
        .{ pw, ph, m, m, pw - m, ph - m, m + bl, m + bl, pw - m - bl, ph - m - bl, resources, content_id },
    ), null);
    return p;
}

/// The page's content operators before compression, without the page
/// transform (for tests). The caller owns the result.
pub fn contentOf(gpa: Allocator, scene: *const vector.Scene) ![]u8 {
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    var cache: Cache = .{};
    defer cache.deinit(gpa);
    var p: Prepared = .{ .page = true };
    defer p.deinit(gpa);
    var b: Builder = .{ .gpa = gpa, .cache = &cache, .p = &p, .arena = arena_state.allocator(), .scene = scene };
    const root = try b.newStream();
    try b.items();
    return gpa.dupe(u8, root.out.written());
}

/// The scene as a form XObject for print layout pages (print.zig): in
/// points, from the card's bottom-left corner, the size of its page without
/// crop marks.
pub fn prepareCard(gpa: Allocator, cache: *Cache, scene: *const vector.Scene) !Prepared {
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const k: f64 = 72.0 / (if (scene.dpi > 0) scene.dpi else 72.0);
    const cw = @as(f64, @floatFromInt(scene.width)) * k;
    const ch = @as(f64, @floatFromInt(scene.height)) * k;
    var p: Prepared = .{ .page = false, .w = cw, .h = ch, .bleed = scene.bleed * k };
    errdefer p.deinit(gpa);
    var b: Builder = .{ .gpa = gpa, .cache = cache, .p = &p, .arena = arena_state.allocator(), .scene = scene };
    const root = try b.newStream();
    try b.card(k, 0);
    const bbox = try std.fmt.allocPrint(b.arena, "[0 0 {d:.4} {d:.4}]", .{ cw, ch });
    _ = try b.writeForm(bbox, try b.resources(root), root.out.written(), false);
    return p;
}

/// Writes the objects of `p` into the file and returns the number of the
/// last one. An object the file has already (a glyph, an image, a layer that
/// is the same on every card) is not written again.
pub fn addObjects(w: *Writer, p: *const Prepared) Allocator.Error!u32 {
    const ids = try w.gpa.alloc(u32, p.objects.items.len);
    defer w.gpa.free(ids);
    var filled: std.ArrayList(u8) = .empty;
    defer filled.deinit(w.gpa);
    for (p.objects.items, ids, 1..) |o, *id, n| {
        var body: []const u8 = o.blob.bytes;
        if (o.refs.len > 0) {
            filled.clearRetainingCapacity();
            try filled.ensureTotalCapacity(w.gpa, body.len + o.refs.len * 10);
            var at: usize = 0;
            for (o.refs) |r| {
                filled.appendSliceAssumeCapacity(body[at..r.at]);
                filled.printAssumeCapacity("{d}", .{ids[r.object]});
                at = r.at;
            }
            filled.appendSliceAssumeCapacity(body[at..]);
            body = filled.items;
        }
        // Every page is a page of its own, also one that looks the same.
        if (p.page and n == ids.len) {
            id.* = try w.object(body);
            continue;
        }
        const known = try w.vector_objects.getOrPut(w.gpa, std.hash.Wyhash.hash(0, body));
        if (known.found_existing and std.mem.startsWith(u8, w.objectAt(known.value_ptr.*), body)) {
            id.* = known.value_ptr.*;
            continue;
        }
        errdefer if (!known.found_existing) w.vector_objects.removeByPtr(known.key_ptr);
        id.* = try w.object(body);
        if (!known.found_existing) known.value_ptr.* = id.*;
    }
    return ids[ids.len - 1];
}

/// How an object is named in a dictionary until its page is added: a byte
/// that no dictionary has, and its place among the page's objects.
const ref_format = "\x00{x:0>8}";

/// The page in canvas pixels: the card and the margin for crop marks.
const Sheet = struct {
    width: f64,
    height: f64,
    margin: f64,
    /// Marks: pixels per mm, gap, length, and line width.
    unit: f64,

    fn of(scene: *const vector.Scene, crop_marks: bool) Sheet {
        const unit: f64 = if (scene.dpi > 0) scene.dpi / 25.4 else 300.0 / 25.4;
        const m: f64 = if (crop_marks) @round(2 * unit) + @round(5 * unit) else 0;
        return .{
            .width = @as(f64, @floatFromInt(scene.width)) + 2 * m,
            .height = @as(f64, @floatFromInt(scene.height)) + 2 * m,
            .margin = m,
            .unit = unit,
        };
    }
};

/// One content stream and the resources it names.
const Stream = struct {
    out: Out,
    /// Resource entries: `/G1 << ... >>` (graphics states).
    states: std.ArrayList([]const u8) = .empty,
    /// The XObjects used; named `/X<index>`.
    xobjects: std.ArrayList(u32) = .empty,
};

/// What a group does when it closes.
const Frame = union(enum) {
    /// Closes with `Q`.
    save,
    /// A transparency group: its own stream, drawn as a whole with
    /// `opacity` under `matrix` (a `cm` operand list), and through the soft
    /// mask object `mask` when there is one. A soft mask replaces the one
    /// before it and is ignored by images that have their own, so a fade
    /// always works on a group.
    group: struct { stream: *Stream, opacity: f32, matrix: [6]f64, mask: ?u32 = null },
};

const Builder = struct {
    gpa: Allocator,
    cache: *Cache,
    /// Gets the objects. In here an object is named by its place in it.
    p: *Prepared,
    /// The glyphs, and the outlines and images, of this page.
    glyphs: std.AutoHashMapUnmanaged(GlyphKey, u32) = .empty,
    seen: std.AutoHashMapUnmanaged(Cache.Key, u32) = .empty,
    /// Scratch for streams and resource text; freed after the page.
    arena: Allocator,
    scene: *const vector.Scene,
    /// The streams being written: the page's, then one per open group.
    streams: std.ArrayList(*Stream) = .empty,
    frames: std.ArrayList(Frame) = .empty,

    fn newStream(b: *Builder) !*Stream {
        const s = try b.arena.create(Stream);
        s.* = .{ .out = .init(b.arena) };
        try b.streams.append(b.arena, s);
        return s;
    }

    fn cur(b: *Builder) *Stream {
        return b.streams.items[b.streams.items.len - 1];
    }

    fn out(b: *Builder) *std.Io.Writer {
        return &b.cur().out.writer;
    }

    /// The card in canvas pixels, y down, `margin` pixels in from the
    /// bottom-left of the page or form, at `k` points per pixel.
    fn card(b: *Builder, k: f64, margin: f64) !void {
        const o = b.out();
        const scene = b.scene;
        try o.writeAll("q ");
        try num(o, k);
        try o.writeAll(" 0 0 ");
        try num(o, -k);
        try o.writeByte(' ');
        try num(o, margin * k);
        try o.writeByte(' ');
        try num(o, (@as(f64, @floatFromInt(scene.height)) + margin) * k);
        try o.writeAll(" cm\n");
        if (scene.background) |bg| try b.fillRect(.{ 0, 0, @floatFromInt(scene.width), @floatFromInt(scene.height) }, bg);
        try b.items();
        try b.out().writeAll("Q\n");
    }

    fn items(b: *Builder) !void {
        const list = b.scene.items.items;
        var i: usize = 0;
        while (i < list.len) : (i += 1) {
            switch (list[i]) {
                .fill => |f| {
                    // Opaque fill and stroke of one path: one operator.
                    if (i + 1 < list.len and list[i + 1] == .stroke and samePath(f.path, list[i + 1].stroke.path) and f.color.a == 65535 and list[i + 1].stroke.color.a == 65535) {
                        try b.paint(f.path, f.color, list[i + 1].stroke);
                        i += 1;
                    } else try b.paint(f.path, f.color, null);
                },
                .stroke => |s| try b.paint(s.path, null, s),
                .glyph => |g| try b.glyph(g),
                .image => |im| try b.image(im),
                .raster => |r| try b.rasterImage(r),
                .begin => |g| try b.begin(g),
                .end => try b.end(),
            }
        }
        while (b.frames.items.len > 0) try b.end();
    }

    // ------------------------------------------------------------ painting

    fn fillRect(b: *Builder, r: [4]f32, c: Color) !void {
        const o = b.out();
        const alpha = c.a < 65535;
        if (alpha) try b.setAlpha(c.a, c.a);
        try setColor(o, c, "rg");
        try rect(o, r[0], r[1], r[2] - r[0], r[3] - r[1]);
        try o.writeAll(" f\n");
        if (alpha) try o.writeAll("Q\n");
    }

    /// Starts `q` and sets the fill and stroke alpha (`ca`, `CA`).
    fn setAlpha(b: *Builder, fill_a: u16, stroke_a: u16) !void {
        const o = b.out();
        try o.writeAll("q ");
        const entry = try std.fmt.allocPrint(b.arena, "<< /ca {d:.4} /CA {d:.4} >>", .{ alphaOf(fill_a), alphaOf(stroke_a) });
        try o.print("/G{d} gs\n", .{try b.stateName(entry)});
    }

    fn stateName(b: *Builder, entry: []const u8) !usize {
        const s = b.cur();
        for (s.states.items, 0..) |e, i| if (std.mem.eql(u8, e, entry)) return i;
        try s.states.append(b.arena, entry);
        return s.states.items.len - 1;
    }

    fn xobjectName(b: *Builder, id: u32) !usize {
        const s = b.cur();
        for (s.xobjects.items, 0..) |e, i| if (e == id) return i;
        try s.xobjects.append(b.arena, id);
        return s.xobjects.items.len - 1;
    }

    fn paint(b: *Builder, path: vector.Path, fill: ?Color, stroke: ?vector.Stroke) !void {
        const o = b.out();
        const fa: u16 = if (fill) |c| c.a else 65535;
        const sa: u16 = if (stroke) |s| s.color.a else 65535;
        if (fill) |c| if (c.a == 0) return;
        const shaded = fa < 65535 or sa < 65535;
        if (shaded) try b.setAlpha(fa, sa) else try o.writeAll("q ");
        if (fill) |c| try setColor(o, c, "rg");
        if (stroke) |s| {
            try setColor(o, s.color, "RG");
            try num(o, s.width);
            try o.writeAll(" w 1 j 1 J ");
            if (s.dash.len > 0) {
                try o.writeByte('[');
                for (s.dash, 0..) |d, i| {
                    if (i > 0) try o.writeByte(' ');
                    try num(o, d);
                }
                try o.writeAll("] 0 d ");
            }
        }
        try pathOps(o, path);
        const eo = path.evenodd and fill != null;
        try o.writeAll(if (fill != null and stroke != null) (if (eo) " B*" else " B") else if (fill != null) (if (eo) " f*" else " f") else " S");
        try o.writeAll(" Q\n");
    }

    fn glyph(b: *Builder, g: vector.Glyph) !void {
        if (g.color.a == 0) return;
        const outline = g.stroke > 0;
        const id = try b.glyphForm(g.font, g.gid, outline);
        const o = b.out();
        const shaded = g.color.a < 65535;
        if (shaded) try b.setAlpha(g.color.a, g.color.a) else try o.writeAll("q ");
        try matrix(o, .{ g.scale * g.xscale, 0, 0, g.scale, g.x, g.y });
        try o.writeAll(" cm ");
        try setColor(o, g.color, "rg");
        if (outline) {
            try setColor(o, g.color, "RG");
            // The stroke width is in glyph units, which the matrix scales.
            try num(o, g.stroke / g.scale);
            try o.writeAll(" w 1 j ");
        }
        try o.print("/X{d} Do Q\n", .{try b.xobjectName(id)});
    }

    /// The glyph outline as a form that paints with the current colors.
    fn glyphForm(b: *Builder, font: *const text.Font, gid: u32, outline: bool) !u32 {
        const glyph_key: GlyphKey = .{ .font = font, .gid = gid, .outline = outline };
        if (b.glyphs.get(glyph_key)) |id| return id;
        const path = try vector.glyphPath(b.arena, font, gid);
        var h: Hasher = .{};
        h.int(if (outline) 1 else 0);
        for (path.cmds) |cmd| {
            h.int(@intFromEnum(cmd));
            switch (cmd) {
                .move, .line => |q| h.add(std.mem.asBytes(&q)),
                .quad => |q| h.add(std.mem.asBytes(&q)),
                .cubic => |q| h.add(std.mem.asBytes(&q)),
                .close => {},
            }
        }
        const key = h.key();
        const id = try b.known(key) orelse blk: {
            var content = Out.init(b.arena);
            try pathOps(&content.writer, path);
            try content.writer.writeAll(if (outline) " B" else " f");
            const id = try b.writeForm(huge_box, "<< >>", content.written(), false);
            try b.remember(key, id, null);
            break :blk id;
        };
        try b.glyphs.put(b.arena, glyph_key, id);
        return id;
    }

    /// The object of `key`: one of this page, or added from the cache.
    fn known(b: *Builder, key: Cache.Key) !?u32 {
        if (b.seen.get(key)) |id| return id;
        const e = b.cache.map.get(key) orelse return null;
        var refs: []Ref = &.{};
        if (e.mask) |m| {
            const mask_id = try b.append(m, &.{});
            refs = try b.gpa.dupe(Ref, &.{.{ .at = e.mask_at, .object = mask_id }});
        }
        errdefer b.gpa.free(refs);
        const id = try b.append(e.blob, refs);
        try b.seen.put(b.arena, key, id);
        return id;
    }

    /// Adds an object that `blob` holds; takes over `refs`.
    fn append(b: *Builder, blob: *Blob, refs: []const Ref) !u32 {
        try b.p.objects.append(b.gpa, .{ .blob = blob, .refs = refs });
        _ = blob.keep();
        return @intCast(b.p.objects.items.len - 1);
    }

    /// Keeps object `id` for `known`, with the mask it refers to.
    fn remember(b: *Builder, key: Cache.Key, id: u32, mask: ?u32) !void {
        try b.seen.put(b.arena, key, id);
        const o = b.p.objects.items[id];
        try b.cache.put(b.gpa, key, .{
            .blob = o.blob,
            .mask = if (mask) |m| b.p.objects.items[m].blob else null,
            .mask_at = if (mask != null) o.refs[0].at else 0,
        });
    }

    /// Adds an object with the dictionary entries `dict` (`ref_format` for
    /// others of this page) and, for a stream, its data.
    fn object(b: *Builder, dict: []const u8, data: ?[]const u8) !u32 {
        var refs: std.ArrayList(Ref) = .empty;
        defer refs.deinit(b.gpa);
        var o: Out = try .initCapacity(b.gpa, dict.len + 64 + if (data) |d| d.len else 0);
        defer o.deinit();
        const w = &o.writer;
        try w.writeAll("<< ");
        var rest = dict;
        while (std.mem.indexOfScalar(u8, rest, 0)) |i| {
            try w.writeAll(rest[0..i]);
            try refs.append(b.gpa, .{ .at = o.written().len, .object = std.fmt.parseInt(u32, rest[i + 1 ..][0..8], 16) catch unreachable });
            rest = rest[i + 9 ..];
        }
        try w.writeAll(rest);
        if (data) |d| {
            try w.print(" /Length {d} >>\nstream\n", .{d.len});
            try w.writeAll(d);
            try w.writeAll("\nendstream\nendobj\n");
        } else try w.writeAll(" >>\nendobj\n");
        const blob = try Blob.create(b.gpa, try o.toOwnedSlice());
        defer blob.release(b.gpa);
        const own = try refs.toOwnedSlice(b.gpa);
        errdefer b.gpa.free(own);
        return b.append(blob, own);
    }

    // ------------------------------------------------------------ images

    fn image(b: *Builder, im: vector.Image) !void {
        const id = try b.imageObject(im);
        const o = b.out();
        const clipped = !(im.clip[0] == im.rect[0] and im.clip[1] == im.rect[1] and im.clip[2] == im.rect[0] + im.rect[2] and im.clip[3] == im.rect[1] + im.rect[3]);
        try o.writeAll("q ");
        if (clipped) {
            try rect(o, im.clip[0], im.clip[1], im.clip[2] - im.clip[0], im.clip[3] - im.clip[1]);
            try o.writeAll(" W n ");
        }
        try b.placeImage(id, im.rect);
    }

    /// `cm` and `Do` for an image that fills `r` (x, y, w, h); closes the `q`.
    fn placeImage(b: *Builder, id: u32, r: [4]f32) !void {
        const o = b.out();
        // The image's unit square has y up, the page space here y down.
        try matrix(o, .{ r[2], 0, 0, -r[3], r[0], r[1] + r[3] });
        try o.print(" cm /X{d} Do Q\n", .{try b.xobjectName(id)});
    }

    fn rasterImage(b: *Builder, r: vector.Raster) !void {
        const id = try b.pixels(r.bitmap.px, r.bitmap.w, r.bitmap.h, true);
        const k = r.scale;
        try b.out().writeAll("q ");
        try b.placeImage(id, .{
            @as(f32, @floatFromInt(r.bitmap.x)) / k,
            @as(f32, @floatFromInt(r.bitmap.y)) / k,
            @as(f32, @floatFromInt(r.bitmap.w)) / k,
            @as(f32, @floatFromInt(r.bitmap.h)) / k,
        });
    }

    /// The image object for a source image. JPEG files go in as their image
    /// data (`vector.embeddable`), the rest as Flate-compressed pixels.
    fn imageObject(b: *Builder, im: vector.Image) !u32 {
        return try b.jpegImage(im) orelse b.pixels(im.image.px, im.image.w, im.image.h, im.smooth);
    }

    /// The image object of 16-bit pixels.
    fn pixels(b: *Builder, px: []const u16, w: u32, h: u32, smooth: bool) !u32 {
        var hash: Hasher = .{};
        for ([_]u32{ 2, w, h, @intFromBool(smooth) }) |v| hash.int(v);
        hash.add(std.mem.sliceAsBytes(px));
        const key = hash.key();
        if (try b.known(key)) |id| return id;
        var px8 = try pdf.Pixels.init(b.gpa, px, w, h);
        defer px8.deinit(b.gpa);
        return b.rgbImage(key, px8, w, h, smooth);
    }

    /// A gray or RGB JPEG file of the decoded size as a DCTDecode image;
    /// null for anything else.
    fn jpegImage(b: *Builder, im: vector.Image) !?u32 {
        const info = vector.jpegInfo(im.bytes) orelse return null;
        const gray = info.components == 1;
        if (!(gray or info.components == 3) or info.w != im.image.w or info.h != im.image.h) return null;
        var hash: Hasher = .{};
        for ([_]u32{ 3, @intFromBool(im.smooth) }) |v| hash.int(v);
        hash.add(im.bytes);
        const key = hash.key();
        if (try b.known(key)) |id| return id;
        const e = (try vector.embeddable(b.gpa, im.bytes)) orelse return null;
        defer b.gpa.free(e.bytes);
        if (!std.mem.eql(u8, e.mime, "image/jpeg")) return null;
        const dict = try std.fmt.allocPrint(b.arena, "/Type /XObject /Subtype /Image /Width {d} /Height {d} /ColorSpace /{s} /BitsPerComponent 8 /Interpolate {} /Filter /DCTDecode", .{ info.w, info.h, if (gray) "DeviceGray" else "DeviceRGB", im.smooth });
        const id = try b.object(dict, e.bytes);
        try b.remember(key, id, null);
        return id;
    }

    fn rgbImage(b: *Builder, key: Cache.Key, px: pdf.Pixels, w: u32, h: u32, smooth: bool) !u32 {
        var mask_id: ?u32 = null;
        if (px.alpha) |a| {
            const z = try raster.deflate(b.gpa, a);
            defer b.gpa.free(z);
            const dict = try std.fmt.allocPrint(b.arena, "/Type /XObject /Subtype /Image /Width {d} /Height {d} /ColorSpace /DeviceGray /BitsPerComponent 8 /Interpolate {} /Filter /FlateDecode", .{ w, h, smooth });
            mask_id = try b.object(dict, z);
        }
        const z = try raster.deflate(b.gpa, px.rgb);
        defer b.gpa.free(z);
        const sm = if (mask_id) |m| try std.fmt.allocPrint(b.arena, " /SMask " ++ ref_format ++ " 0 R", .{m}) else "";
        const dict = try std.fmt.allocPrint(b.arena, "/Type /XObject /Subtype /Image /Width {d} /Height {d} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate {} /Filter /FlateDecode{s}", .{ w, h, smooth, sm });
        const id = try b.object(dict, z);
        try b.remember(key, id, mask_id);
        return id;
    }

    // ------------------------------------------------------------ groups

    fn begin(b: *Builder, g: vector.Begin) !void {
        switch (g) {
            .transform => |t| {
                const m = rotation(t.rotate, t.pivot);
                if (t.opacity >= 1) {
                    const o = b.out();
                    try o.writeAll("q ");
                    try matrix(o, m);
                    try o.writeAll(" cm\n");
                    return b.frames.append(b.arena, .save);
                }
                // Opacity applies to the group as a whole: its own stream.
                const s = try b.newStream();
                try b.frames.append(b.arena, .{ .group = .{ .stream = s, .opacity = t.opacity, .matrix = m } });
            },
            .crop => |c| {
                const o = b.out();
                try o.writeAll("q ");
                if (c.dx != 0 or c.dy != 0) {
                    try matrix(o, .{ 1, 0, 0, 1, c.dx, c.dy });
                    try o.writeAll(" cm ");
                }
                try rect(o, c.clip[0], c.clip[1], c.clip[2] - c.clip[0], c.clip[3] - c.clip[1]);
                try o.writeAll(" W n\n");
                try b.frames.append(b.arena, .save);
            },
            .clip => |path| {
                const o = b.out();
                try o.writeAll("q ");
                try pathOps(o, path);
                try o.writeAll(if (path.evenodd) " W* n\n" else " W n\n");
                try b.frames.append(b.arena, .save);
            },
            .fade => |f| {
                const mask = try b.fadeMask(f);
                const s = try b.newStream();
                try b.frames.append(b.arena, .{ .group = .{ .stream = s, .opacity = 1, .matrix = .{ 1, 0, 0, 1, 0, 0 }, .mask = mask } });
            },
        }
    }

    fn end(b: *Builder) !void {
        const f = b.frames.pop() orelse return;
        switch (f) {
            .save => try b.out().writeAll("Q\n"),
            .group => |g| {
                _ = b.streams.pop();
                const id = try b.writeForm(huge_box, try b.resources(g.stream), g.stream.out.written(), true);
                const entry = if (g.mask) |m|
                    try std.fmt.allocPrint(b.arena, "<< /SMask << /Type /Mask /S /Luminosity /G " ++ ref_format ++ " 0 R >> >>", .{m})
                else
                    try std.fmt.allocPrint(b.arena, "<< /ca {d:.4} /CA {d:.4} >>", .{ g.opacity, g.opacity });
                const o = b.out();
                try o.writeAll("q ");
                try matrix(o, g.matrix);
                try o.print(" cm /G{d} gs /X{d} Do Q\n", .{ try b.stateName(entry), try b.xobjectName(id) });
            },
        }
    }

    /// The luminosity mask form of a fade: 0 at the faded side of the
    /// rectangle, 1 `len` pixels in, and 0 outside the rectangle.
    fn fadeMask(b: *Builder, f: vector.Begin.Fade) !u32 {
        const r = f.rect;
        const line: [4]f32 = switch (f.side) {
            .top => .{ r[0], r[1], r[0], r[1] + f.len },
            .bottom => .{ r[0], r[3], r[0], r[3] - f.len },
            .left => .{ r[0], r[1], r[0] + f.len, r[1] },
            .right => .{ r[2], r[1], r[2] - f.len, r[1] },
        };
        var res = Out.init(b.arena);
        const rw = &res.writer;
        try rw.writeAll("<< /Shading << /Sh0 << /ShadingType 2 /ColorSpace /DeviceGray /Coords [");
        for (line, 0..) |v, i| {
            if (i > 0) try rw.writeByte(' ');
            try num(rw, v);
        }
        try rw.writeAll("] /Function << /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [1] /N 1 >> /Extend [true true] >> >> >>");
        var content = Out.init(b.arena);
        try rect(&content.writer, r[0], r[1], r[2] - r[0], r[3] - r[1]);
        try content.writer.writeAll(" W n /Sh0 sh");
        var box = Out.init(b.arena);
        try box.writer.writeAll("[");
        for (r, 0..) |v, i| {
            if (i > 0) try box.writer.writeByte(' ');
            try num(&box.writer, v);
        }
        try box.writer.writeAll("]");
        return b.writeFormWithColorSpace(box.written(), res.written(), content.written(), "DeviceGray");
    }

    /// A form XObject; `group` makes it an isolated transparency group.
    fn writeForm(b: *Builder, bbox: []const u8, res: []const u8, content: []const u8, group: bool) !u32 {
        return b.writeFormWithColorSpace(bbox, res, content, if (group) "DeviceRGB" else null);
    }

    fn writeFormWithColorSpace(b: *Builder, bbox: []const u8, res: []const u8, content: []const u8, group_cs: ?[]const u8) !u32 {
        const z = try raster.deflate(b.gpa, content);
        defer b.gpa.free(z);
        const grp = if (group_cs) |cs| try std.fmt.allocPrint(b.arena, " /Group << /S /Transparency /CS /{s} /I true >>", .{cs}) else "";
        const dict = try std.fmt.allocPrint(b.arena, "/Type /XObject /Subtype /Form /BBox {s} /Resources {s}{s} /Filter /FlateDecode", .{ bbox, res, grp });
        return b.object(dict, z);
    }

    /// The resource dictionary of a stream.
    fn resources(b: *Builder, s: *const Stream) ![]const u8 {
        var o = Out.init(b.arena);
        const w = &o.writer;
        try w.writeAll("<<");
        if (s.states.items.len > 0) {
            try w.writeAll(" /ExtGState <<");
            for (s.states.items, 0..) |e, i| try w.print(" /G{d} {s}", .{ i, e });
            try w.writeAll(" >>");
        }
        if (s.xobjects.items.len > 0) {
            try w.writeAll(" /XObject <<");
            for (s.xobjects.items, 0..) |id, i| try w.print(" /X{d} " ++ ref_format ++ " 0 R", .{ i, id });
            try w.writeAll(" >>");
        }
        try w.writeAll(" >>");
        return o.written();
    }

    // ------------------------------------------------------------ crop marks

    /// Marks at the trim lines, in the margin, like `raster.withCropMarks`.
    fn marks(b: *Builder, sheet: Sheet, k: f64) !void {
        const unit = sheet.unit;
        const len = @round(5 * unit);
        const lw = @max(1, @round(unit * 0.1));
        const bleed = b.scene.bleed;
        const t0 = sheet.margin + bleed;
        const t1x = sheet.margin + @as(f64, @floatFromInt(b.scene.width)) - bleed;
        const t1y = sheet.margin + @as(f64, @floatFromInt(b.scene.height)) - bleed;
        const o = b.out();
        // Sheet pixels, y down.
        try o.writeAll("q ");
        try matrix(o, .{ k, 0, 0, -k, 0, sheet.height * k });
        try o.writeAll(" cm 0 0 0 RG ");
        try num(o, lw);
        try o.writeAll(" w 1 J\n");
        for ([_]f64{ t0, t1x }) |x| {
            try markLine(o, x, 0, x, len);
            try markLine(o, x, sheet.height - len, x, sheet.height);
        }
        for ([_]f64{ t0, t1y }) |y| {
            try markLine(o, 0, y, len, y);
            try markLine(o, sheet.width - len, y, sheet.width, y);
        }
        try o.writeAll("Q\n");
    }
};

fn markLine(o: *std.Io.Writer, x0: f64, y0: f64, x1: f64, y1: f64) !void {
    try num(o, x0);
    try o.writeByte(' ');
    try num(o, y0);
    try o.writeAll(" m ");
    try num(o, x1);
    try o.writeByte(' ');
    try num(o, y1);
    try o.writeAll(" l S\n");
}

fn samePath(a: vector.Path, b: vector.Path) bool {
    return a.cmds.ptr == b.cmds.ptr and a.cmds.len == b.cmds.len;
}

fn alphaOf(a: u16) f32 {
    return @as(f32, @floatFromInt(a)) / 65535.0;
}

fn rect(o: *std.Io.Writer, x: f32, y: f32, w: f32, h: f32) !void {
    for ([_]f32{ x, y, w, h }) |v| {
        try num(o, v);
        try o.writeByte(' ');
    }
    try o.writeAll("re");
}

/// Operands for `cm`: a rotation clockwise on screen about `pivot`, in a
/// page space with y down.
fn rotation(deg: f32, pivot: vector.Point) [6]f64 {
    const a: f64 = @as(f64, deg) * std.math.pi / 180.0;
    const c = @cos(a);
    const s = @sin(a);
    const px: f64 = pivot[0];
    const py: f64 = pivot[1];
    return .{ c, s, -s, c, px - c * px + s * py, py - s * px - c * py };
}

/// The six operands of `cm` (numbers of any type).
fn matrix(o: *std.Io.Writer, m: anytype) !void {
    inline for (m, 0..) |v, i| {
        if (i > 0) try o.writeByte(' ');
        // Scales need more digits than positions.
        try numP(o, if (@typeInfo(@TypeOf(v)) == .float) @as(f64, v) else @as(f64, @floatFromInt(v)), if (i < 4) 8 else 3);
    }
}

/// Sets a color from its 8-bit value as the PNG and SVG outputs have it.
/// The middle of the 8-bit step is written, so a viewer that rounds and one
/// that truncates both land on the same value; 0 and 1 stay exact.
fn setColor(o: *std.Io.Writer, c: Color, op: []const u8) !void {
    for ([_]u16{ c.r, c.g, c.b }) |v| {
        const v8: f64 = @floatFromInt(@import("svg.zig").to8(v));
        try numP(o, if (v8 == 0) 0 else if (v8 == 255) 1 else (v8 + 0.5) / 255.0, 5);
        try o.writeByte(' ');
    }
    try o.print("{s} ", .{op});
}

fn pathOps(o: *std.Io.Writer, path: vector.Path) !void {
    var cur: vector.Point = .{ 0, 0 };
    for (path.cmds, 0..) |cmd, i| {
        if (i > 0) try o.writeByte(' ');
        switch (cmd) {
            .move => |p| {
                try point(o, p);
                try o.writeAll(" m");
                cur = p;
            },
            .line => |p| {
                try point(o, p);
                try o.writeAll(" l");
                cur = p;
            },
            .quad => |q| {
                // PDF has cubics only: the same curve with its control points.
                const c1: vector.Point = .{ cur[0] + 2.0 / 3.0 * (q[0][0] - cur[0]), cur[1] + 2.0 / 3.0 * (q[0][1] - cur[1]) };
                const c2: vector.Point = .{ q[1][0] + 2.0 / 3.0 * (q[0][0] - q[1][0]), q[1][1] + 2.0 / 3.0 * (q[0][1] - q[1][1]) };
                try point(o, c1);
                try o.writeByte(' ');
                try point(o, c2);
                try o.writeByte(' ');
                try point(o, q[1]);
                try o.writeAll(" c");
                cur = q[1];
            },
            .cubic => |q| {
                try point(o, q[0]);
                try o.writeByte(' ');
                try point(o, q[1]);
                try o.writeByte(' ');
                try point(o, q[2]);
                try o.writeAll(" c");
                cur = q[2];
            },
            .close => try o.writeAll("h"),
        }
    }
}

fn point(o: *std.Io.Writer, p: vector.Point) !void {
    try num(o, p[0]);
    try o.writeByte(' ');
    try num(o, p[1]);
}

/// A number with up to 3 decimals, without trailing zeros.
fn num(o: *std.Io.Writer, v: anytype) !void {
    try numP(o, @as(f64, if (@typeInfo(@TypeOf(v)) == .float) v else @floatFromInt(v)), 3);
}

fn numP(o: *std.Io.Writer, v: f64, decimals: usize) !void {
    var buf: [64]u8 = undefined;
    const s = std.fmt.bufPrint(&buf, "{d:.[1]}", .{ v, decimals }) catch unreachable;
    var end = s.len;
    if (std.mem.indexOfScalar(u8, s, '.') != null) {
        while (end > 0 and s[end - 1] == '0') end -= 1;
        if (end > 0 and s[end - 1] == '.') end -= 1;
    }
    const t = s[0..end];
    try o.writeAll(if (std.mem.eql(u8, t, "-0")) "0" else t);
}

// ------------------------------------------------------------------ tests

/// Checks the file's structure: every xref offset points at its object,
/// every reference points at an existing object, every Flate stream
/// inflates, and returns the number of objects.
pub fn expectWellFormed(gpa: Allocator, pdf_bytes: []const u8) !usize {
    try std.testing.expect(std.mem.startsWith(u8, pdf_bytes, "%PDF-1.4"));
    try std.testing.expect(std.mem.endsWith(u8, pdf_bytes, "%%EOF\n"));
    const sx = std.mem.lastIndexOf(u8, pdf_bytes, "startxref\n") orelse return error.NoStartxref;
    const xref_at = try std.fmt.parseInt(usize, std.mem.trim(u8, pdf_bytes[sx + 10 ..][0..std.mem.indexOfScalar(u8, pdf_bytes[sx + 10 ..], '\n').?], " "), 10);
    try std.testing.expect(std.mem.startsWith(u8, pdf_bytes[xref_at..], "xref\n0 "));
    var lines = std.mem.splitScalar(u8, pdf_bytes[xref_at + 5 ..], '\n');
    const count = try std.fmt.parseInt(usize, lines.next().?["0 ".len..], 10);
    _ = lines.next(); // the free entry
    for (1..count) |n| {
        const entry = lines.next().?;
        const off = try std.fmt.parseInt(usize, entry[0..10], 10);
        var want: [32]u8 = undefined;
        const head = try std.fmt.bufPrint(&want, "{d} 0 obj\n", .{n});
        try std.testing.expect(std.mem.startsWith(u8, pdf_bytes[off..], head));
        const end = std.mem.indexOfPos(u8, pdf_bytes, off, "endobj") orelse return error.NoEndobj;
        const obj = pdf_bytes[off..end];
        // References.
        var i: usize = 0;
        while (std.mem.indexOfPos(u8, obj, i, " 0 R")) |r| : (i = r + 4) {
            var s = r;
            while (s > 0 and std.ascii.isDigit(obj[s - 1])) s -= 1;
            const target = try std.fmt.parseInt(usize, obj[s..r], 10);
            try std.testing.expect(target >= 1 and target < count);
        }
        // Streams.
        if (std.mem.indexOf(u8, obj, "/FlateDecode") != null) {
            const lp = std.mem.indexOf(u8, obj, "/Length ").? + 8;
            const len = try std.fmt.parseInt(usize, obj[lp..][0..std.mem.indexOfScalar(u8, obj[lp..], ' ').?], 10);
            const data = obj[std.mem.indexOf(u8, obj, "stream\n").? + 7 ..][0..len];
            var in: std.Io.Reader = .fixed(data);
            var dec = std.compress.flate.Decompress.init(&in, .zlib, &.{});
            const inflated = try dec.reader.allocRemaining(gpa, .unlimited);
            gpa.free(inflated);
        }
    }
    return count - 1;
}

test "a clip group is a path with W n in a saved state" {
    const gpa = std.testing.allocator;
    var sc = vector.Scene.init(gpa);
    defer sc.deinit();
    sc.width = 100;
    sc.height = 100;
    var pb = vector.PathBuilder.init(sc.allocator());
    try pb.arc(50, 50, 40, 40, 0, 360, true);
    try pb.close();
    const disc = pb.finish();
    var rb = vector.PathBuilder.init(sc.allocator());
    try rb.roundRect(0, 0, 100, 100, 0);
    try sc.add(.{ .begin = .{ .clip = disc } });
    try sc.add(.{ .fill = .{ .path = rb.finish(), .color = .{ .r = 65535, .g = 0, .b = 0, .a = 65535 } } });
    try sc.add(.end);
    const content = try contentOf(gpa, &sc);
    defer gpa.free(content);
    // q, the disc (a move and four curves), W n; the fill; Q.
    try std.testing.expect(std.mem.startsWith(u8, content, "q 50 10 m "));
    try std.testing.expectEqual(@as(usize, 4), std.mem.count(u8, content[0..std.mem.indexOf(u8, content, "W n").?], " c"));
    try std.testing.expect(std.mem.indexOf(u8, content, " h W n\n") != null);
    try std.testing.expect(std.mem.endsWith(u8, content, "Q\n"));
    var w = try Writer.init(gpa);
    defer w.deinit();
    try w.addVector(&sc, false);
    const bytes = try w.finish();
    defer gpa.free(bytes);
    _ = try expectWellFormed(gpa, bytes);
}

test "vector page structure" {
    const gpa = std.testing.allocator;
    var font = (try text.Font.init(gpa, @import("root.zig").default_font)).?;
    defer font.deinit(gpa);
    var sc = vector.Scene.init(gpa);
    defer sc.deinit();
    sc.width = 200;
    sc.height = 100;
    sc.dpi = 300;
    sc.bleed = 4;
    sc.background = Color.white;
    var pb = vector.PathBuilder.init(sc.allocator());
    try pb.roundRect(10, 10, 80, 40, 6);
    const rr = pb.finish();
    const red: Color = .{ .r = 65535, .g = 0, .b = 0, .a = 65535 };
    try sc.add(.{ .fill = .{ .path = rr, .color = red } });
    try sc.add(.{ .stroke = .{ .path = rr, .color = Color.black, .width = 3, .dash = &.{ 4, 2 } } });
    try sc.add(.{ .fill = .{ .path = rr, .color = .{ .r = 0, .g = 0, .b = 65535, .a = 30000 } } });
    try sc.add(.{ .glyph = .{ .font = &font, .gid = font.glyphIndex('A'), .x = 20, .y = 80, .scale = font.scale(30), .color = Color.black } });
    try sc.add(.{ .glyph = .{ .font = &font, .gid = font.glyphIndex('A'), .x = 60, .y = 80, .scale = font.scale(30), .color = Color.white, .stroke = 4 } });
    var img = try raster.Image.fromStraight(gpa, 2, 2, &.{ 65535, 0, 0, 65535, 0, 65535, 0, 30000, 0, 0, 65535, 65535, 0, 0, 0, 65535 });
    defer img.deinit(gpa);
    try sc.add(.{ .image = .{ .image = &img, .bytes = "", .rect = .{ 120, 10, 40, 40 }, .clip = .{ 120, 10, 160, 40 }, .smooth = false } });
    try sc.add(.{ .begin = .{ .transform = .{ .rotate = 20, .pivot = .{ 100, 50 }, .opacity = 0.5 } } });
    try sc.add(.{ .begin = .{ .fade = .{ .side = .right, .len = 20, .rect = .{ 100, 40, 180, 90 } } } });
    try sc.add(.{ .begin = .{ .crop = .{ .clip = .{ 110, 50, 170, 90 }, .dx = -4, .dy = 0 } } });
    try sc.add(.{ .fill = .{ .path = rr, .color = red } });
    try sc.add(.end);
    try sc.add(.end);
    try sc.add(.end);
    var bm = try raster.Bitmap.init(gpa, 20, 20, 8, 8);
    bm.fill(.{ 65535, 0, 0, 65535 });
    try sc.add(.{ .raster = .{ .bitmap = bm, .scale = 2 } });

    var w = try Writer.init(gpa);
    defer w.deinit();
    try w.addVector(&sc, false);
    try w.addVector(&sc, true);
    const bytes = try w.finish();
    defer gpa.free(bytes);
    const objects = try expectWellFormed(gpa, bytes);
    try std.testing.expect(objects > 10);
    // Two pages, the second with the crop-mark margin (83 px at 300 dpi: 2 mm gap and 5 mm marks).
    try std.testing.expect(std.mem.indexOf(u8, bytes, "/Count 2") != null);
    try std.testing.expect(std.mem.indexOf(u8, bytes, "/MediaBox [0 0 48.0000 24.0000]") != null);
    try std.testing.expect(std.mem.indexOf(u8, bytes, "/MediaBox [0 0 87.8400 63.8400]") != null);
    // Shared by both pages: one outline form per glyph look, one image and
    // one raster layer; the image has a mask.
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, bytes, "/BBox " ++ huge_box ++ " /Resources << >> /Filter"));
    try std.testing.expectEqual(@as(usize, 3), std.mem.count(u8, bytes, "/Subtype /Image"));
    const again = blk: {
        var w2 = try Writer.init(gpa);
        defer w2.deinit();
        try w2.addVector(&sc, false);
        try w2.addVector(&sc, true);
        break :blk try w2.finish();
    };
    defer gpa.free(again);
    try std.testing.expectEqualSlices(u8, bytes, again);
}

test "pages prepared apart, packed or not, make the same file" {
    const gpa = std.testing.allocator;
    var font = (try text.Font.init(gpa, @import("root.zig").default_font)).?;
    defer font.deinit(gpa);
    // The same font and picture as another thread has them: other pointers.
    var font2 = (try text.Font.init(gpa, @import("root.zig").default_font)).?;
    defer font2.deinit(gpa);
    const straight = [_]u16{ 65535, 0, 0, 65535, 0, 65535, 0, 30000, 0, 0, 65535, 65535, 0, 0, 0, 65535 };
    var img = try raster.Image.fromStraight(gpa, 2, 2, &straight);
    defer img.deinit(gpa);
    var img2 = try raster.Image.fromStraight(gpa, 2, 2, &straight);
    defer img2.deinit(gpa);
    const page = struct {
        fn make(sc: *vector.Scene, i: usize, f: *const text.Font, im: *const raster.Image) !void {
            sc.width = 100;
            sc.height = 80;
            sc.background = Color.white;
            for (0..3) |k| try sc.add(.{ .glyph = .{ .font = f, .gid = f.glyphIndex(@intCast('A' + (i + k) % 5)), .x = 20, .y = 60, .scale = f.scale(30), .color = Color.black } });
            if (i % 2 == 1) try sc.add(.{ .begin = .{ .transform = .{ .rotate = 20, .pivot = .{ 50, 40 }, .opacity = 0.5 } } });
            if (i > 0) try sc.add(.{ .image = .{ .image = im, .bytes = "", .rect = .{ 20, 10, 40, 40 }, .clip = .{ 20, 10, 60, 40 }, .smooth = i % 3 == 0 } });
        }
    }.make;
    for ([_]bool{ true, false }) |pages| {
        var one = try Writer.init(gpa);
        defer one.deinit();
        var many = try Writer.init(gpa);
        defer many.deinit();
        // The second one keeps next to nothing.
        var caches: [2]Cache = .{ .{}, .{ .max_bytes = 600 } };
        defer for (&caches) |*c| c.deinit(gpa);
        for (0..10) |i| {
            var a = vector.Scene.init(gpa);
            defer a.deinit();
            try page(&a, i, &font, &img);
            var b = vector.Scene.init(gpa);
            defer b.deinit();
            const second = i % 3 == 1;
            try page(&b, i, if (second) &font2 else &font, if (second) &img2 else &img);
            const cache = &caches[@intFromBool(second)];
            var p = if (pages) try preparePage(gpa, cache, &b, false) else try prepareCard(gpa, cache, &b);
            defer p.deinit(gpa);
            const packed_page = try p.pack(gpa);
            defer gpa.free(packed_page);
            var q = (try Prepared.unpack(gpa, packed_page)).?;
            defer q.deinit(gpa);
            for ([_]usize{ 0, 8, 39, 40, 60, packed_page.len - 1 }) |n| try std.testing.expect(try Prepared.unpack(gpa, packed_page[0..n]) == null);
            const from = if (i % 4 == 0) &q else &p;
            if (pages) {
                try one.addVector(&a, false);
                try many.addPreparedVector(from);
            } else try std.testing.expectEqual(try one.vectorCard(&a), try many.preparedVectorCard(from));
        }
        const x = try one.finish();
        defer gpa.free(x);
        const y = try many.finish();
        defer gpa.free(y);
        try std.testing.expectEqualSlices(u8, x, y);
        _ = try expectWellFormed(gpa, x);
        // The five glyphs, once each; the picture smooth and not, with masks.
        try std.testing.expectEqual(@as(usize, 5), std.mem.count(u8, x, "/BBox " ++ huge_box ++ " /Resources << >> /Filter"));
        try std.testing.expectEqual(@as(usize, 4), std.mem.count(u8, x, "/Subtype /Image"));
    }
}
