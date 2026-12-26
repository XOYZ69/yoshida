//! The cards of a run, made on several threads and handed out in order
//! (src/ordered.zig). A thread does everything that needs only its card:
//! evaluating, drawing, encoding. The main thread does the rest, card by
//! card: messages, diagnostics, files, sheets and PDF pages.

const std = @import("std");
const y = @import("yoshida");
const ordered = @import("ordered");
const DiskFs = @import("disk.zig").DiskFs;
const Io = std.Io;
const Allocator = std.mem.Allocator;

/// The image format of `render` (PNG, `--jpg` or `--webp`) and the JPEG
/// and WebP options.
pub const ImageOutput = struct {
    format: y.raster.FileFormat = .png,
    lossy: y.raster.LossyOptions = .{},
};

pub const Task = struct {
    set: *const y.project.Set,
    index: usize,
    /// What becomes of the card.
    make: enum {
        /// Nothing: it is only evaluated (`check`).
        dry,
        /// An image file in `Card.bytes`.
        file,
        /// 8-bit pixels for a cell of a sheet in `Card.bytes`.
        cell,
        /// An SVG file in `Card.bytes`.
        svg,
        /// A page (or a card of a print layout) in `Card.page`.
        page,
        /// A vector page, or a card of a print layout as vectors (`form`),
        /// in `Card.vector`.
        vector_page,
        vector_form,
    },
};

pub const Options = struct {
    /// Date, clock and preview; `dry` and `scale` are set per task.
    render: y.render.Options,
    scale: ?f64 = null,
    crop_marks: bool = false,
    /// Keep the text sizes of evaluated cards in `Card.sizes`.
    sizes: bool = false,
    image: ImageOutput = .{},
    sixteen: bool = false,
};

/// A finished card.
pub const Card = struct {
    /// False when nothing could be drawn (the diagnostics say why).
    drawn: bool = false,
    w: u32 = 0,
    h: u32 = 0,
    /// Bytes it took to make, for vector output.
    vector_bytes: u64 = 0,
    dpi: f64 = 0,
    bytes: []const u8 = "",
    page: ?y.pdf.Page = null,
    vector: ?y.pdf_vector.Prepared = null,
    /// Too large for WebP: not encoded.
    too_large: bool = false,
    /// The sizes of its texts (`Options.sizes`), in `arena`.
    sizes: []const y.langfit.Size = &.{},
    /// Its own problems, in `arena`.
    diags: y.diag.List,
    arena: std.heap.ArenaAllocator.State = .init,
    downloads: DiskFs.Failed = &.{},
    failed: ?anyerror = null,

    pub fn deinit(c: *Card, gpa: Allocator) void {
        if (c.page) |*p| p.deinit(gpa);
        if (c.vector) |*p| p.deinit(gpa);
        gpa.free(c.bytes);
        c.arena.promote(gpa).deinit();
    }

    /// Prints the card's failed downloads and moves its problems to `diags`,
    /// as if it had been made with `diags` just now; its error, if any.
    pub fn report(c: *const Card, diags: *y.diag.List, err: *Io.Writer) !void {
        try DiskFs.tell(c.downloads, err);
        for (c.diags.items.items) |d| {
            var own = d;
            own.path = try diags.arena.dupe(u8, d.path);
            own.message = try diags.arena.dupe(u8, d.message);
            if (d.hint) |h| own.hint = try diags.arena.dupe(u8, h);
            try diags.add(own);
        }
        if (c.failed) |e| return e;
    }
};

/// Makes the cards of `tasks`.
pub const Source = struct {
    gpa: Allocator,
    tasks: []const Task,
    options: Options,
    files: union(enum) { disk: *DiskFs, vfs: y.project.Vfs },
    /// Decoded images a thread keeps for its next cards.
    image_bytes: u64 = std.math.maxInt(u64),

    pub const Result = Card;
    pub const Worker = struct {
        view: ?*DiskFs.View,
        assets: y.render.Assets,
        /// Compressed glyphs and images for its next vector pages.
        cache: y.pdf_vector.Cache,

        fn init(s: *Source, view: ?*DiskFs.View, vfs: y.project.Vfs) Worker {
            return .{ .view = view, .assets = .init(s.gpa, vfs), .cache = .{ .max_bytes = std.math.lossyCast(usize, s.image_bytes / 4) } };
        }
    };

    pub fn startWorker(s: *Source) Worker {
        switch (s.files) {
            .vfs => |v| return .init(s, null, v),
            .disk => |d| {
                // The assets point at it.
                const view = d.arena.create(DiskFs.View) catch @panic("out of memory");
                view.* = .{ .disk = d };
                return .init(s, view, view.vfs());
            },
        }
    }

    pub fn stopWorker(s: *Source, w: *Worker) void {
        w.assets.deinit();
        w.cache.deinit(s.gpa);
    }

    pub fn make(s: *Source, w: *Worker, i: usize) Card {
        var arena = std.heap.ArenaAllocator.init(s.gpa);
        var card: Card = .{ .diags = .init(arena.allocator()) };
        s.draw(w, s.tasks[i], &card) catch |e| {
            card.failed = e;
        };
        card.arena = arena.state;
        if (w.view) |v| card.downloads = v.takeFailed();
        w.assets.trim(std.math.lossyCast(usize, s.image_bytes -| w.cache.bytes));
        return card;
    }

    fn draw(s: *Source, w: *Worker, t: Task, card: *Card) !void {
        const gpa = s.gpa;
        const o = s.options;
        var ro = o.render;
        const vector_page = t.make == .vector_page or t.make == .vector_form;
        if (t.make == .svg or vector_page) {
            var scene = y.vector.Scene.init(gpa);
            defer scene.deinit();
            scene.raster_scale = @floatCast(o.scale orelse 2);
            if (!try y.render.renderVector(gpa, &w.assets, t.set, t.index, ro, &scene, &card.diags)) return;
            // Its layers that are pixels, and drawing one of them.
            const scale: f64 = scene.raster_scale;
            const drawing = @as(f64, @floatFromInt(@as(u64, scene.width) * scene.height)) * scale * scale * work_bytes;
            card.vector_bytes = scene.pixelBytes() +| std.math.lossyCast(u64, drawing);
            card.w = scene.width;
            card.h = scene.height;
            if (t.make == .svg) {
                card.bytes = try y.svg.write(gpa, &scene);
            } else card.vector = if (t.make == .vector_page) try y.pdf_vector.preparePage(gpa, &w.cache, &scene, o.crop_marks) else try y.pdf_vector.prepareCard(gpa, &w.cache, &scene);
            card.drawn = true;
            return;
        }
        if (t.make == .dry) ro.dry = true else ro.scale = o.scale orelse 1;
        var outline: y.render.Outline = .{ .arena = card.diags.arena };
        if (t.make == .dry and o.sizes) ro.outline = &outline;
        var bmp = (try y.render.renderCard(gpa, &w.assets, t.set, t.index, ro, &card.diags)) orelse return;
        defer bmp.deinit(gpa);
        card.drawn = true;
        if (t.make == .dry) {
            card.sizes = try y.langfit.sizes(card.diags.arena, outline.items.items);
            return;
        }
        if (o.crop_marks) {
            const marked = try y.raster.withCropMarks(gpa, &bmp);
            bmp.deinit(gpa);
            bmp = marked;
        }
        card.w = bmp.w;
        card.h = bmp.h;
        card.dpi = bmp.dpi;
        switch (t.make) {
            .dry, .svg, .vector_page, .vector_form => unreachable,
            .cell => card.bytes = try y.raster.toRgba8(gpa, &bmp),
            .page => card.page = try y.pdf.Page.init(gpa, &bmp),
            .file => switch (o.image.format) {
                .png => card.bytes = try y.raster.encodePng(gpa, &bmp, o.sixteen),
                .jpg => card.bytes = try y.raster.encodeJpeg(gpa, &bmp, o.image.lossy),
                .webp => {
                    card.too_large = bmp.w > y.c.webp_max_side or bmp.h > y.c.webp_max_side;
                    if (!card.too_large) card.bytes = try y.raster.encodeWebp(gpa, &bmp, o.image.lossy);
                },
            },
        }
    }

    /// Bytes per pixel while a card is drawn and encoded: the bitmap (8), a
    /// layer drawn apart (8), and the pixels and rows of the encoder (8).
    const work_bytes = 24;

    pub fn cost(s: *Source, i: usize) ?u64 {
        const t = s.tasks[i];
        const scale = switch (t.make) {
            // Next to nothing: no pixels are drawn.
            .dry => return 0,
            // How many layers stay pixels shows when it is drawn: the first
            // card is made alone, the others are taken to be like it.
            .svg, .vector_page, .vector_form => return null,
            else => s.options.scale orelse 1,
        };
        return (y.render.cardPixels(t.set, t.index, scale) orelse return null) *| work_bytes;
    }

    pub fn took(_: *Source, c: *const Card) u64 {
        return if (c.vector_bytes > 0) c.vector_bytes else @as(u64, c.w) * c.h * work_bytes;
    }

    pub fn held(_: *Source, c: *const Card) u64 {
        const page = if (c.page) |p| p.rgb.len + if (p.alpha) |a| a.len else 0 else 0;
        return c.bytes.len + page + if (c.vector) |p| p.size() else 0;
    }

    pub fn drop(s: *Source, c: *Card) void {
        c.deinit(s.gpa);
    }
};

pub const Cards = ordered.Ordered(Source);

/// Memory the cards of a run may take: a quarter of the computer's, at most
/// 4 GB. Half is for cards being made or waiting to be written, half for the
/// decoded images the threads keep.
pub fn memory() u64 {
    const total: u64 = std.process.totalSystemMemory() catch 4 << 30;
    return std.math.clamp(total / 4, 256 << 20, 4 << 30);
}

/// The part of `memory` for the decoded images one thread keeps.
pub fn imageMemory(total: u64, jobs: usize) u64 {
    return @min(total / 2 / jobs, 512 << 20);
}

test "cards made on several threads are those made on one" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = y.project.MemFs.init(gpa);
    defer mem.deinit();
    // Every fifth card divides by zero; every card misses the same font.
    try mem.put("d.design.json",
        \\{ "format": 1, "name": "d", "canvas": { "width": 40, "height": "20 + n - n" },
        \\  "fonts": { "f": "none.ttf" },
        \\  "params": { "n": { "type": "integer", "default": 0 }, "art": { "type": "image", "default": "a.svg" } },
        \\  "layers": [
        \\    { "id": "art", "type": "image", "src": "{art}", "box": { "x": 0, "y": 0, "w": "20 + n", "h": 20 } },
        \\    { "id": "t", "type": "text", "font": "f", "text": "{10 / (n % 5)} {n}", "at": { "x": 2, "y": 2 }, "size": 8 } ] }
    );
    for ([_][]const u8{ "a.svg", "b.svg" }, [_][]const u8{ "red", "blue" }) |path, color|
        try mem.put(path, try std.fmt.allocPrint(a, "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"9\" height=\"9\"><circle cx=\"4\" cy=\"4\" r=\"4\" fill=\"{s}\"/></svg>", .{color}));
    var data: std.ArrayList(u8) = .empty;
    try data.appendSlice(a, "{\"format\":1,\"design\":\"d.design.json\",\"cards\":[{\"id\":\"c0\"}");
    for (1..24) |i| try data.print(a, ",{{\"id\":\"c{d}\",\"n\":{d},\"art\":\"{s}.svg\"}}", .{ i, i, if (i % 3 == 0) "a" else if (i % 11 == 0) "missing" else "b" });
    try data.appendSlice(a, "]}");
    try mem.put("c.cards.json", data.items);
    var load = y.diag.List.init(a);
    const proj = try y.project.load(a, mem.vfs(), &load);
    try std.testing.expectEqual(@as(usize, 0), load.errorCount());
    const set = &proj.sets[0];
    var tasks: std.ArrayList(Task) = .empty;
    for ([_]@FieldType(Task, "make"){ .dry, .file, .cell, .svg, .page, .vector_page, .vector_form }) |make| for (0..set.cards.len) |i|
        try tasks.append(a, .{ .set = set, .index = i, .make = make });

    var first: []const u8 = "";
    for ([_]usize{ 1, 4, 4 }, [_]u64{ 1 << 30, 1 << 30, 0 }) |jobs, bytes| {
        var source: Source = .{ .gpa = gpa, .tasks = tasks.items, .options = .{ .render = .{ .date = "2026-01-01" } }, .files = .{ .vfs = mem.vfs() }, .image_bytes = bytes };
        var made = Cards.init(std.testing.io, gpa, &source, tasks.items.len, .{ .jobs = jobs, .bytes = bytes });
        defer made.deinit();
        made.start();
        var out: Io.Writer.Allocating = .init(a);
        var diags = y.diag.List.init(a);
        for (tasks.items) |_| {
            var c = made.next();
            defer c.deinit(gpa);
            try c.report(&diags, &out.writer);
            try out.writer.print("{} {d}x{d} {d} ", .{ c.drawn, c.w, c.h, diags.items.items.len });
            try out.writer.writeAll(c.bytes);
            if (c.page) |p| try out.writer.writeAll(p.rgb);
            if (c.vector) |p| try out.writer.writeAll(try p.pack(a));
        }
        try diags.writeText(&out.writer);
        if (jobs == 1) first = out.written() else try std.testing.expectEqualSlices(u8, first, out.written());
        try std.testing.expect(diags.errorCount() >= 5);
    }
}
