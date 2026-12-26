//! Renders one card: evaluates every layer for the card's values (resolving
//! `@layer` references lazily, with cycle detection), draws, applies effects
//! and composites (docs: site/content/docs/layers.md and
//! site/content/docs/rendering-model.md).

const std = @import("std");
const c = @import("c.zig");
const json = @import("json.zig");
const diag = @import("diag.zig");
const value = @import("value.zig");
const bcolor = @import("builtins/color.zig");
const bdate = @import("builtins/date.zig");
const expr = @import("expr.zig");
const design_mod = @import("design.zig");
const project = @import("project.zig");
const qr_mod = @import("qr.zig");
const symbol = @import("symbol.zig");
const barcode_mod = @import("barcode.zig");
const raster = @import("raster.zig");
const svgread = @import("svgread.zig");
const text = @import("text.zig");
const vector = @import("vector.zig");
const pathdata = @import("pathdata.zig");
const limits_mod = @import("limits.zig");
const Allocator = std.mem.Allocator;
const Value = value.Value;
const Color = value.Color;
const Design = design_mod.Design;
const Layer = design_mod.Layer;
const Prop = design_mod.Prop;

pub const default_font_data = @embedFile("assets/Lato-Regular.ttf");
/// Arrows, shapes, stars, check marks, dice: the last fallback for glyphs.
pub const symbol_font_data = @embedFile("assets/NotoSansSymbols2-Subset.ttf");

/// The limits in force (limits.zig: defaults, and how a front end raises them).
pub const limits: *const limits_mod.Limits = &limits_mod.current;

/// A limit as a float, for comparing with sizes that are computed as floats.
fn limitF(v: u64) f64 {
    return @floatFromInt(v);
}

/// An expression (or template) evaluated in place of the field at `pos` of
/// design `file`, the first time the card evaluates that field, with every
/// node's value traced. The field's own value is used for the card as usual.
/// Values and the problem are copied into the trace's arena.
pub const Probe = struct {
    file: []const u8,
    pos: u32,
    root: ?*const expr.Node = null,
    tmpl: ?expr.Template = null,
    trace: expr.Trace,
    /// How often the card evaluated the field (iterations, calls, layout
    /// passes); 0 when it never did.
    hits: u32 = 0,
    value: ?Value = null,
    problem: ?expr.Problem = null,
};

pub const Options = struct {
    /// ISO date for `render.date`, chosen once by whoever starts the render.
    date: []const u8 = "1970-01-01",
    /// UTC instant of the render (`YYYY-MM-DDTHH:MM:SSZ`). When set,
    /// `render.date` and `render.time` come from it plus the UTC offset, and
    /// `date` is ignored.
    now: ?[]const u8 = null,
    /// Overrides the project's `utc_offset` (hours).
    utc_offset: ?f64 = null,
    /// Editor preview: missing images become a placeholder and a warning.
    preview: bool = false,
    /// When set, receives the resolved bounds of every layer (the editor uses
    /// them for selection and hit testing).
    outline: ?*Outline = null,
    /// Evaluate and count every layer without drawing (`yoshida check`):
    /// finds the errors that depend on card data. URL images that are not
    /// in the file system are skipped instead of reported.
    dry: bool = false,
    /// Bitmap pixels per canvas pixel. Below 1 a proxy render for the
    /// preview, above 1 a larger export; the bitmap must stay within
    /// `limits.canvas_side` per side. Layout, expressions and the outline
    /// stay in canvas pixels, so only the pixels get coarser or finer.
    scale: f64 = 1,
    /// Draw only some layers (editor drag preview). Layers that are hidden
    /// by the filter are still evaluated and outlined.
    filter: ?Filter = null,
    /// Editor live values: evaluates another expression where one field is
    /// evaluated, with the same names and layout (see `Probe`).
    probe: ?*Probe = null,
    /// Draw into this vector scene instead of pixels (see `renderVector`).
    /// The returned bitmap is then a placeholder.
    vector: ?*vector.Scene = null,

    pub const Filter = struct {
        ids: []const []const u8,
        mode: Mode,

        /// `only`: just these layers (and what is inside them), without the
        /// background. `except`: everything but these layers.
        pub const Mode = enum { only, except };
    };
};

/// Where a layer ended up on the canvas. Repeated layers appear once per
/// iteration, with `instance` set.
pub const Placed = struct {
    id: []const u8,
    instance: ?u32 = null,
    visible: bool,
    left: f64,
    top: f64,
    w: f64,
    h: f64,
    /// Degrees clockwise around (`px`, `py`).
    rotate: f64 = 0,
    px: f64 = 0,
    py: f64 = 0,
    /// Text size after auto-shrink.
    size: ?f64 = null,
    /// Polygon points in canvas pixels; empty for other layer types.
    points: []const [2]f32 = &.{},
    /// A layer from a component file: the id of the group in the design
    /// that includes it (the outermost one), which the editor selects.
    component: ?[]const u8 = null,
};

pub const Outline = struct {
    arena: Allocator,
    items: std.ArrayList(Placed) = .empty,

    fn add(o: *Outline, d: *const Design, l: *const Layer, instance: ?u32, r: *const Resolved) Allocator.Error!void {
        // A component shown on its own: the group that includes it is not
        // part of the component, and its layers are not "from a component".
        const preview = d.preview_part != null;
        if (preview and l.parent == null) return;
        var component: ?[]const u8 = null;
        var p = l.parent;
        while (p) |gi| : (p = d.layers[gi].parent) {
            if (preview and d.layers[gi].parent == null) break;
            if (d.layers[gi].include != null) component = d.layers[gi].id;
        }
        try o.items.append(o.arena, .{
            .component = component,
            .id = l.id,
            .instance = instance,
            .visible = r.visible,
            .left = r.left,
            .top = r.top,
            .w = r.w,
            .h = r.h,
            .rotate = r.rotate,
            .px = r.pivot[0],
            .py = r.pivot[1],
            .size = if (l.kind == .text) r.size else null,
            .points = try o.arena.dupe([2]f32, r.points),
        });
    }
};

/// Decoded images and fonts, shared by every card of a render. Not thread-safe:
/// use one per thread.
pub const Assets = struct {
    gpa: Allocator,
    vfs: project.Vfs,
    images: std.StringHashMapUnmanaged(ImageEntry) = .empty,
    fonts: std.StringHashMapUnmanaged(?*text.Font) = .empty,
    default_font: ?text.Font = null,
    symbol_font: ?text.Font = null,
    /// URLs that were needed but are not in the file system. The shell may
    /// fetch them, add them under the URL as path, and render again.
    missing_urls: std.ArrayList([]const u8) = .empty,
    /// SVG files among `images` (whose entry is the SVG at its own size);
    /// `sized` draws them again at the size they are used at. The value
    /// is true for a file with `<text>`, which depends on `svg_fonts`.
    svgs: std.StringHashMapUnmanaged(bool) = .empty,
    /// The fonts of the design being rendered, for `<text>` in SVG files:
    /// `font-family` is looked up among their names (see `useFonts`).
    svg_fonts: []SvgFont = &.{},
    /// Images dropped by `useFonts`. They are freed with the assets, as a
    /// vector scene or a PDF being written may still point at them.
    retired: std.ArrayList(*raster.Image) = .empty,
    /// Counts the calls of `trim`; an image keeps the turn it was last used in.
    turn: u32 = 1,
    /// While every card is only evaluated (`Options.dry`), not drawn: images
    /// are decoded as always, so broken ones are found, but only their size
    /// and average color are kept. Drawing with it off decodes them again.
    sizes_only: bool = false,

    /// A font a design declares: its name in lower case letters and digits
    /// only, and its normalized path.
    const SvgFont = struct { name: []u8, path: []u8 };

    /// How deep patterns may use patterns in an SVG file.
    const svg_pattern_depth = 4;

    pub const ImageEntry = union(enum) {
        ok: *raster.Image,
        missing,
        bad: []const u8,
    };

    pub fn init(gpa: Allocator, vfs: project.Vfs) Assets {
        return .{ .gpa = gpa, .vfs = vfs };
    }

    pub fn deinit(a: *Assets) void {
        var it = a.images.iterator();
        while (it.next()) |e| {
            switch (e.value_ptr.*) {
                .ok => |img| {
                    img.deinit(a.gpa);
                    a.gpa.destroy(img);
                },
                .bad => |msg| a.gpa.free(msg),
                .missing => {},
            }
            a.gpa.free(e.key_ptr.*);
        }
        a.images.deinit(a.gpa);
        var sit = a.svgs.keyIterator();
        while (sit.next()) |k| a.gpa.free(k.*);
        a.svgs.deinit(a.gpa);
        a.freeSvgFonts(a.svg_fonts);
        for (a.retired.items) |img| {
            img.deinit(a.gpa);
            a.gpa.destroy(img);
        }
        a.retired.deinit(a.gpa);
        var fit = a.fonts.iterator();
        while (fit.next()) |e| {
            if (e.value_ptr.*) |f| {
                f.deinit(a.gpa);
                a.gpa.destroy(f);
            }
            a.gpa.free(e.key_ptr.*);
        }
        a.fonts.deinit(a.gpa);
        if (a.default_font) |*f| f.deinit(a.gpa);
        if (a.symbol_font) |*f| f.deinit(a.gpa);
        for (a.missing_urls.items) |u| a.gpa.free(u);
        a.missing_urls.deinit(a.gpa);
    }

    /// Drops cached files, e.g. after the editor changed one.
    pub fn invalidate(a: *Assets, path: []const u8) void {
        a.dropFile(path);
        if (a.fonts.fetchRemove(path)) |kv| {
            if (kv.value) |f| {
                f.deinit(a.gpa);
                a.gpa.destroy(f);
            }
            a.gpa.free(kv.key);
        }
        // SVG text drawn with this font is stale too.
        for (a.svg_fonts) |f| if (std.mem.eql(u8, f.path, path)) {
            a.dropSvgText() catch {};
            break;
        };
    }

    /// Frees the images of files that were not used since the last call,
    /// the ones unused for longest first, until the decoded pixels take at
    /// most `max_bytes`. What the last card used always stays, so a card is
    /// never decoded twice in a row. Call it between cards, and only when
    /// nothing (a vector scene, a PDF being written) points at the images.
    pub fn trim(a: *Assets, max_bytes: usize) void {
        defer a.turn += 1;
        for (a.retired.items) |img| a.freeImage(img);
        a.retired.clearRetainingCapacity();
        while (true) {
            var total: usize = 0;
            var oldest: ?[]const u8 = null;
            var oldest_turn = a.turn;
            var it = a.images.iterator();
            while (it.next()) |e| {
                if (e.value_ptr.* != .ok) continue;
                total += e.value_ptr.ok.bytes();
                // A file's image is asked for before its sizes and parts, so
                // its own entry has the turn of them all.
                if (std.mem.indexOfScalar(u8, e.key_ptr.*, 0) != null) continue;
                if (e.value_ptr.ok.used >= oldest_turn) continue;
                oldest_turn = e.value_ptr.ok.used;
                oldest = e.key_ptr.*;
            }
            if (total <= max_bytes) return;
            // The key is freed with the entry: keep a copy.
            const path = a.gpa.dupe(u8, oldest orelse return) catch return;
            defer a.gpa.free(path);
            a.dropFile(path);
        }
    }

    /// Drops the images of a file: itself, every size and every part.
    fn dropFile(a: *Assets, path: []const u8) void {
        if (a.svgs.fetchRemove(path)) |kv| a.gpa.free(kv.key);
        {
            // Every size an SVG was drawn at, and the parts of the picture
            // layers draw (`picturePart`).
            var stale: std.ArrayList([]const u8) = .empty;
            defer stale.deinit(a.gpa);
            var it = a.images.keyIterator();
            while (it.next()) |k| if (k.len > path.len and std.mem.startsWith(u8, k.*, path) and k.*[path.len] == 0) stale.append(a.gpa, k.*) catch {};
            for (stale.items) |k| a.dropImage(k);
        }
        if (a.images.fetchRemove(path)) |kv| {
            switch (kv.value) {
                .ok => |img| {
                    img.deinit(a.gpa);
                    a.gpa.destroy(img);
                },
                .bad => |msg| a.gpa.free(msg),
                .missing => {},
            }
            a.gpa.free(kv.key);
        }
    }

    fn freeSvgFonts(a: *Assets, fonts: []SvgFont) void {
        for (fonts) |f| {
            a.gpa.free(f.name);
            a.gpa.free(f.path);
        }
        a.gpa.free(fonts);
    }

    /// Tells the assets which fonts the design declares. `<text>` in an
    /// SVG file is drawn with the declared font whose name is its
    /// `font-family` (letters and digits compared, in any case), else with
    /// the bundled default font. SVG files with text that were drawn with
    /// other fonts are drawn again when they are next used.
    pub fn useFonts(a: *Assets, fonts: []const design_mod.Font) Allocator.Error!void {
        var arena_state = std.heap.ArenaAllocator.init(a.gpa);
        defer arena_state.deinit();
        var list: std.ArrayList(SvgFont) = .empty;
        errdefer {
            for (list.items) |f| {
                a.gpa.free(f.name);
                a.gpa.free(f.path);
            }
            list.deinit(a.gpa);
        }
        for (fonts) |f| {
            const path = (try project.normalize(arena_state.allocator(), f.path)) orelse continue;
            var buf: [128]u8 = undefined;
            const name = try a.gpa.dupe(u8, plainName(&buf, &.{f.name}));
            errdefer a.gpa.free(name);
            const owned_path = try a.gpa.dupe(u8, path);
            errdefer a.gpa.free(owned_path);
            try list.append(a.gpa, .{ .name = name, .path = owned_path });
        }
        const next = try list.toOwnedSlice(a.gpa);
        const same = next.len == a.svg_fonts.len and for (next, a.svg_fonts) |x, y| {
            if (!std.mem.eql(u8, x.name, y.name) or !std.mem.eql(u8, x.path, y.path)) break false;
        } else true;
        if (same) return a.freeSvgFonts(next);
        a.freeSvgFonts(a.svg_fonts);
        a.svg_fonts = next;
        try a.dropSvgText();
    }

    /// Forgets the drawings of SVG files with `<text>`.
    fn dropSvgText(a: *Assets) Allocator.Error!void {
        var stale: std.ArrayList([]const u8) = .empty;
        defer stale.deinit(a.gpa);
        var it = a.images.keyIterator();
        while (it.next()) |k| {
            const path = k.*[0 .. std.mem.indexOfScalar(u8, k.*, 0) orelse k.len];
            if (a.svgs.get(path) orelse false) try stale.append(a.gpa, k.*);
        }
        try a.retired.ensureUnusedCapacity(a.gpa, stale.items.len);
        for (stale.items) |k| {
            const kv = a.images.fetchRemove(k).?;
            switch (kv.value) {
                .ok => |img| a.retired.appendAssumeCapacity(img),
                .bad => |msg| a.gpa.free(msg),
                .missing => {},
            }
            // The base entry goes with its mark; `image` decodes it again.
            if (a.svgs.fetchRemove(kv.key)) |sv| a.gpa.free(sv.key);
            a.gpa.free(kv.key);
        }
    }

    /// `parts` joined, lower case letters and digits only: "Bebas Neue",
    /// "bebas-neue" and "BebasNeue" are the same name.
    fn plainName(buf: []u8, parts: []const []const u8) []const u8 {
        var n: usize = 0;
        for (parts) |part| for (part) |ch| {
            if (n == buf.len) break;
            if (std.ascii.isAlphanumeric(ch)) {
                buf[n] = std.ascii.toLower(ch);
                n += 1;
            } else if (ch >= 0x80) {
                buf[n] = ch;
                n += 1;
            }
        };
        return buf[0..n];
    }

    fn svgFontNamed(a: *Assets, name: []const u8) Allocator.Error!?*text.Font {
        if (name.len == 0) return null;
        for (a.svg_fonts) |f| if (std.mem.eql(u8, f.name, name)) {
            if (try a.font(f.path)) |found| return found;
        };
        return null;
    }

    /// The font for `<text>` in an SVG file: the first family of the
    /// `font-family` list that a declared font is named after. Bold and
    /// italic look for "<family> bold", "<family> italic" and
    /// "<family> bold italic" first; bold without such a font is the
    /// regular one with an outline.
    fn findSvgFont(ptr: *anyopaque, families: []const u8, bold: bool, italic: bool) Allocator.Error!svgread.Found {
        const a: *Assets = @ptrCast(@alignCast(ptr));
        var it = std.mem.splitScalar(u8, families, ',');
        while (it.next()) |raw| {
            const family = std.mem.trim(u8, raw, " \t\r\n'\"");
            var buf: [160]u8 = undefined;
            if (bold or italic) {
                if (try a.svgFontNamed(plainName(&buf, &.{ family, if (bold) "bold" else "", if (italic) "italic" else "" }))) |f| return .{ .font = f };
            }
            if (bold and italic) {
                if (try a.svgFontNamed(plainName(&buf, &.{ family, "bold" }))) |f| return .{ .font = f };
            }
            if (try a.svgFontNamed(plainName(&buf, &.{family}))) |f| return .{ .font = f, .faux_bold = bold };
        }
        return .{ .font = try a.defaultFont(), .faux_bold = bold };
    }

    fn dropImage(a: *Assets, key: []const u8) void {
        const kv = a.images.fetchRemove(key) orelse return;
        switch (kv.value) {
            .ok => |img| {
                img.deinit(a.gpa);
                a.gpa.destroy(img);
            },
            .bad => |msg| a.gpa.free(msg),
            .missing => {},
        }
        a.gpa.free(kv.key);
    }

    pub fn image(a: *Assets, path: []const u8) Allocator.Error!ImageEntry {
        if (a.images.get(path)) |e| {
            if (e == .ok) e.ok.used = a.turn;
            if (e != .ok or e.ok.flat == null or a.sizes_only) return e;
            a.dropFile(path);
        }
        const entry = try a.decode(path);
        if (entry == .ok) {
            entry.ok.used = a.turn;
            if (a.sizes_only) entry.ok.dropPixels(a.gpa);
        }
        try a.images.put(a.gpa, try a.gpa.dupe(u8, path), entry);
        return entry;
    }

    pub fn isSvg(a: *const Assets, path: []const u8) bool {
        return a.svgs.contains(path);
    }

    /// The SVG at `path` drawn for a `w` x `h` pixel area (at least as
    /// many pixels as that; the caller scales it the rest of the way).
    /// null when it is not an SVG or cannot be drawn.
    pub fn sized(a: *Assets, path: []const u8, w: f64, h: f64) Allocator.Error!?*raster.Image {
        return a.sizedTinted(path, w, h, null);
    }

    /// `sized` with every `currentColor` in the file replaced by `tint`
    /// (`#RRGGBB`) first; each tint is drawn and kept on its own.
    pub fn sizedTinted(a: *Assets, path: []const u8, w: f64, h: f64, tint: ?[7]u8) Allocator.Error!?*raster.Image {
        if (!a.svgs.contains(path)) return null;
        const pw: u32 = @intFromFloat(std.math.clamp(@ceil(w), 1, 8192));
        const ph: u32 = @intFromFloat(std.math.clamp(@ceil(h), 1, 8192));
        const key = if (tint) |t|
            try std.fmt.allocPrint(a.gpa, "{s}\x00{d}x{d}\x00{s}", .{ path, pw, ph, t[1..] })
        else
            try std.fmt.allocPrint(a.gpa, "{s}\x00{d}x{d}", .{ path, pw, ph });
        if (a.images.get(key)) |e| {
            a.gpa.free(key);
            return if (e == .ok) e.ok else null;
        }
        errdefer a.gpa.free(key);
        const bytes = a.vfs.read(path) orelse "";
        var arena_state = std.heap.ArenaAllocator.init(a.gpa);
        defer arena_state.deinit();
        const src = if (tint) |t| try svgread.withCurrentColor(arena_state.allocator(), bytes, t) else bytes;
        const entry = try a.rasterSvg(src, @floatFromInt(pw), @floatFromInt(ph));
        try a.images.put(a.gpa, key, entry);
        return if (entry == .ok) entry.ok else null;
    }

    /// The part `src` (x, y, w, h in the picture's own pixels) of the SVG
    /// at `path` drawn on its own for a `w` x `h` pixel area, its
    /// `currentColor` replaced by `tint` when given. Kept with the file's
    /// images when `keep`, else owned by the caller (`freeImage`); null
    /// when it is not an SVG or cannot be drawn.
    pub fn svgPart(a: *Assets, path: []const u8, src: [4]f64, w: f64, h: f64, tint: ?[7]u8, keep: bool) Allocator.Error!?*raster.Image {
        if (!a.svgs.contains(path)) return null;
        const pw: u32 = @intFromFloat(std.math.clamp(@ceil(w), 1, 8192));
        const ph: u32 = @intFromFloat(std.math.clamp(@ceil(h), 1, 8192));
        const tint_hex: []const u8 = if (tint) |t| t[1..] else "";
        const key = if (keep) try std.fmt.allocPrint(a.gpa, "{s}\x00svgpart\x00{d},{d},{d},{d}\x00{d}x{d}\x00{s}", .{ path, src[0], src[1], src[2], src[3], pw, ph, tint_hex }) else null;
        if (key) |k| if (a.images.get(k)) |e| {
            a.gpa.free(k);
            return if (e == .ok) e.ok else null;
        };
        errdefer if (key) |k| a.gpa.free(k);
        const bytes = a.vfs.read(path) orelse "";
        var arena_state = std.heap.ArenaAllocator.init(a.gpa);
        defer arena_state.deinit();
        const doc = if (tint) |t| try svgread.withCurrentColor(arena_state.allocator(), bytes, t) else bytes;
        const entry: ImageEntry = switch (try a.svgPixelsOf(a.gpa, doc, src, .{ @floatFromInt(pw), @floatFromInt(ph) }, 0)) {
            .ok => |d| made: {
                defer a.gpa.free(d.rgba);
                const px = try a.gpa.alloc(u16, d.rgba.len);
                defer a.gpa.free(px);
                for (d.rgba, px) |b, *o| o.* = @as(u16, b) * 257;
                const img = try a.gpa.create(raster.Image);
                errdefer a.gpa.destroy(img);
                img.* = try raster.Image.fromStraight(a.gpa, d.w, d.h, px);
                break :made .{ .ok = img };
            },
            .bad => |msg| .{ .bad = msg },
        };
        if (key) |k| {
            try a.images.put(a.gpa, k, entry);
        } else if (entry == .bad) a.gpa.free(entry.bad);
        return if (entry == .ok) entry.ok else null;
    }

    /// Frees an image `svgPart` or `picturePart` gave without `keep`.
    pub fn freeImage(a: *Assets, img: *raster.Image) void {
        img.deinit(a.gpa);
        a.gpa.destroy(img);
    }

    /// The pixels x, y, w, h of `base` (an image of `path`), mirrored by
    /// `flip`: kept with the file's other images when `keep`, else owned
    /// by the caller (`freeImage`).
    pub fn picturePart(a: *Assets, path: []const u8, base: *raster.Image, rect: [4]u32, flip: design_mod.Flip, keep: bool) Allocator.Error!*raster.Image {
        if (!keep) {
            const img = try a.gpa.create(raster.Image);
            errdefer a.gpa.destroy(img);
            img.* = try base.part(a.gpa, rect[0], rect[1], rect[2], rect[3], flip == .x or flip == .both, flip == .y or flip == .both);
            return img;
        }
        const key = try std.fmt.allocPrint(a.gpa, "{s}\x00part\x00{x}\x00{d},{d},{d},{d},{s}", .{ path, @intFromPtr(base), rect[0], rect[1], rect[2], rect[3], @tagName(flip) });
        if (a.images.get(key)) |e| {
            a.gpa.free(key);
            if (e == .ok) return e.ok;
            return base;
        }
        errdefer a.gpa.free(key);
        const img = try a.gpa.create(raster.Image);
        errdefer a.gpa.destroy(img);
        img.* = try base.part(a.gpa, rect[0], rect[1], rect[2], rect[3], flip == .x or flip == .both, flip == .y or flip == .both);
        errdefer img.deinit(a.gpa);
        try a.images.put(a.gpa, key, .{ .ok = img });
        return img;
    }

    /// Draws SVG `bytes`; with a size, scaled so it covers w x h (keeping
    /// its proportions), else at its own size.
    fn rasterSvg(a: *Assets, bytes: []const u8, w: ?f64, h: ?f64) Allocator.Error!ImageEntry {
        const drawn = switch (try a.svgPixels(a.gpa, bytes, if (w != null and h != null) .{ w.?, h.? } else null, 0)) {
            .ok => |d| d,
            .bad => |msg| return .{ .bad = msg },
        };
        defer a.gpa.free(drawn.rgba);
        const px = try a.gpa.alloc(u16, drawn.rgba.len);
        defer a.gpa.free(px);
        for (drawn.rgba, px) |b, *o| o.* = @as(u16, b) * 257;
        const img = try a.gpa.create(raster.Image);
        errdefer a.gpa.destroy(img);
        img.* = try raster.Image.fromStraight(a.gpa, drawn.w, drawn.h, px);
        return .{ .ok = img };
    }

    const SvgPixels = union(enum) {
        /// Straight 8-bit RGBA, owned by the caller.
        ok: struct { rgba: []u8, w: u32, h: u32 },
        /// Why not, owned by the caller (allocated with `a.gpa`).
        bad: []const u8,
    };

    /// Draws SVG `bytes` into pixels allocated with `out`: scaled to cover
    /// `cover` (keeping its proportions), else at its own size. nanosvg
    /// draws the shapes; text, gradients and patterns go through
    /// svgread.zig first. `depth` counts patterns inside patterns.
    fn svgPixels(a: *Assets, out: Allocator, bytes: []const u8, cover: ?[2]f64, depth: u8) Allocator.Error!SvgPixels {
        return a.svgPixelsOf(out, bytes, null, cover, depth);
    }

    /// `svgPixels` of the part `view` (x, y, w, h in the picture's own
    /// pixels) alone, scaled to cover `cover`: the pixels hold only that
    /// part, so a small part of a large picture costs no more than its
    /// size. Over 8192 pixels a side the scale is lowered, never the part.
    fn svgPixelsOf(a: *Assets, out: Allocator, bytes: []const u8, view: ?[4]f64, cover: ?[2]f64, depth: u8) Allocator.Error!SvgPixels {
        var arena_state = std.heap.ArenaAllocator.init(a.gpa);
        defer arena_state.deinit();
        const arena = arena_state.allocator();
        // nanosvg changes the text while parsing; it needs a copy with a 0 at the end.
        var prep: ?svgread.Prepared = null;
        const text_z: [:0]u8 = if (svgread.needed(bytes)) doc: {
            prep = try svgread.prepare(arena, bytes, .{ .ptr = a, .findFn = findSvgFont }, depth < svg_pattern_depth);
            break :doc prep.?.doc;
        } else try arena.dupeZ(u8, bytes);
        const svg = c.nsvgParse(text_z.ptr, "px", 96) orelse return .{ .bad = try a.gpa.dupe(u8, "cannot parse SVG") };
        defer c.nsvgDelete(svg);
        var iw: f64 = if (svg.width > 0) svg.width else 100;
        var ih: f64 = if (svg.height > 0) svg.height else 100;
        if (view) |v| {
            c.ystb_nsvg_translate(svg, @floatCast(-v[0]), @floatCast(-v[1]));
            iw = @max(v[2], 1e-3);
            ih = @max(v[3], 1e-3);
        }
        var s: f64 = if (cover) |cv| @max(cv[0] / iw, cv[1] / ih) else 1;
        if (view != null) s = @min(s, 8192 / iw, 8192 / ih);
        if (!(s > 0) or !std.math.isFinite(s)) s = 1;
        const pw: u32 = @intFromFloat(std.math.clamp(@ceil(iw * s), 1, 8192));
        const ph: u32 = @intFromFloat(std.math.clamp(@ceil(ih * s), 1, 8192));
        if (@as(u64, pw) * ph > limits.image_pixels) return .{ .bad = try std.fmt.allocPrint(a.gpa, "SVG drawn at {d} x {d}, above the {d} megapixel limit", .{ pw, ph, limits_mod.megapixels(limits.image_pixels) }) };
        const rast = c.nsvgCreateRasterizer() orelse return error.OutOfMemory;
        defer c.nsvgDeleteRasterizer(rast);
        const rgba8 = try out.alloc(u8, @as(usize, pw) * ph * 4);
        errdefer out.free(rgba8);
        @memset(rgba8, 0);
        if (prep != null and prep.?.patterns.len > 0) {
            try a.drawSvgPatterns(arena, rast, svg, &prep.?, @floatCast(s), rgba8, pw, ph, depth);
        } else {
            c.nsvgRasterize(rast, svg, 0, 0, @floatCast(s), rgba8.ptr, @intCast(pw), @intCast(ph), @intCast(pw * 4));
        }
        return .{ .ok = .{ .rgba = rgba8, .w = pw, .h = ph } };
    }

    /// One drawn pattern tile: premultiplied 8-bit RGBA.
    const SvgTile = struct {
        pattern: *const svgread.Pattern,
        /// Tile and bounding box size it was made for.
        size: [4]f32,
        w: u32,
        h: u32,
        px: []const u8,
    };

    /// Draws an SVG with pattern fills into `dst` (straight RGBA, `pw` x
    /// `ph`). nanosvg draws the shapes in runs; a shape painted with a
    /// pattern is drawn by itself as a mask, which the pattern's tiles
    /// then fill, so the stacking order of the file is kept.
    fn drawSvgPatterns(a: *Assets, arena: Allocator, rast: *c.NSVGrasterizer, svg: *c.NSVGimage, prep: *const svgread.Prepared, s: f32, dst: []u8, pw: u32, ph: u32, depth: u8) Allocator.Error!void {
        const iw: c_int = @intCast(pw);
        const ih: c_int = @intCast(ph);
        const stride: c_int = @intCast(pw * 4);
        // The picture so far, premultiplied, and the part being added.
        const acc = try arena.alloc(u8, dst.len);
        @memset(acc, 0);
        const part = try arena.alloc(u8, dst.len);
        var tiles: std.ArrayList(SvgTile) = .empty;
        var run_start = svg.shapes;
        var cur = svg.shapes;
        while (cur) |shape| {
            const next = c.ystb_nsvg_next(shape);
            cur = next;
            const patterns: [2]?*const svgread.Pattern = .{ svgPatternOf(prep, shape, 0), svgPatternOf(prep, shape, 1) };
            if (patterns[0] == null and patterns[1] == null) continue;
            if (run_start != shape) {
                c.ystb_nsvg_draw_range(rast, svg, run_start, shape, s, part.ptr, iw, ih, stride);
                svgOver(acc, part);
            }
            run_start = next;
            // The fill, then the stroke on top of it.
            for (patterns, 0..) |pattern, stroke| {
                if (pattern) |pt| {
                    c.ystb_nsvg_draw_part(rast, svg, shape, @intCast(stroke), 1, s, part.ptr, iw, ih, stride);
                    try a.svgPatternOver(arena, &tiles, prep, pt, shape, c.ystb_nsvg_paint_xform(shape, @intCast(stroke)).?, s, acc, part, pw, ph, depth);
                } else if (c.ystb_nsvg_paint_type(shape, @intCast(stroke)) != 0) {
                    c.ystb_nsvg_draw_part(rast, svg, shape, @intCast(stroke), 0, s, part.ptr, iw, ih, stride);
                    svgOver(acc, part);
                }
            }
        }
        if (run_start != null) {
            c.ystb_nsvg_draw_range(rast, svg, run_start, null, s, part.ptr, iw, ih, stride);
            svgOver(acc, part);
        }
        var i: usize = 0;
        while (i < dst.len) : (i += 4) {
            const alpha: u32 = acc[i + 3];
            if (alpha == 0) continue;
            inline for (0..3) |k| dst[i + k] = @intCast(@min(255, (@as(u32, acc[i + k]) * 255 + alpha / 2) / alpha));
            dst[i + 3] = @intCast(alpha);
        }
    }

    /// The pattern a shape's fill (0) or stroke (1) is painted with: its
    /// paint is the marker gradient svgread.zig left under the pattern's id.
    fn svgPatternOf(prep: *const svgread.Prepared, shape: *c.NSVGshape, stroke: c_int) ?*const svgread.Pattern {
        if (c.ystb_nsvg_paint_xform(shape, stroke) == null) return null;
        return prep.pattern(std.mem.span(c.ystb_nsvg_paint_id(shape, stroke)));
    }

    /// Puts straight RGBA `src` over premultiplied `acc`.
    fn svgOver(acc: []u8, src: []const u8) void {
        var i: usize = 0;
        while (i < acc.len) : (i += 4) {
            const sa: u32 = src[i + 3];
            if (sa == 0) continue;
            inline for (0..3) |k| acc[i + k] = @intCast((@as(u32, src[i + k]) * sa + @as(u32, acc[i + k]) * (255 - sa) + 127) / 255);
            acc[i + 3] = @intCast((sa * 255 + @as(u32, acc[i + 3]) * (255 - sa) + 127) / 255);
        }
    }

    /// Fills the mask in `mask` (its alpha) with the tiles of `pattern`,
    /// over `acc`. `to_user` maps image coordinates to the coordinates of
    /// the shape, where the pattern is laid out.
    fn svgPatternOver(a: *Assets, arena: Allocator, tiles: *std.ArrayList(SvgTile), prep: *const svgread.Prepared, pattern: *const svgread.Pattern, shape: *c.NSVGshape, to_user: *const [6]f32, s: f32, acc: []u8, mask: []const u8, pw: u32, ph: u32, depth: u8) Allocator.Error!void {
        var bbox: [4]f32 = @splat(0);
        c.ystb_nsvg_bounds(shape, to_user, &bbox);
        const t = pattern.tile(bbox, prep.view) orelse return;
        // Image coordinates to the pattern's own.
        const to_pattern = svgread.then(to_user.*, svgread.inverse(pattern.transform) orelse return);
        const det = @abs(to_pattern[0] * to_pattern[3] - to_pattern[2] * to_pattern[1]);
        if (!(det > 0) or !std.math.isFinite(det)) return;
        // Bitmap pixels per pattern unit; the tile has twice as many, and
        // each pixel averages four samples of it.
        const k = s / @sqrt(det);
        const tw: u32 = @intFromFloat(std.math.clamp(@ceil(t.w * k * 2), 1, 2048));
        const th: u32 = @intFromFloat(std.math.clamp(@ceil(t.h * k * 2), 1, 2048));
        const size: [4]f32 = .{ t.w, t.h, bbox[2] - bbox[0], bbox[3] - bbox[1] };
        const tile: SvgTile = for (tiles.items) |x| {
            if (x.pattern == pattern and x.w == tw and x.h == th and std.mem.eql(f32, &x.size, &size)) break x;
        } else made: {
            const doc = try svgread.tileDoc(arena, prep, pattern, t, bbox, tw, th);
            const drawn = switch (try a.svgPixels(arena, doc, null, depth + 1)) {
                .ok => |d| d,
                .bad => |msg| {
                    a.gpa.free(msg);
                    return;
                },
            };
            if (drawn.w != tw or drawn.h != th) return;
            var i: usize = 0;
            while (i < drawn.rgba.len) : (i += 4) {
                const alpha: u32 = drawn.rgba[i + 3];
                inline for (0..3) |ch| drawn.rgba[i + ch] = @intCast((@as(u32, drawn.rgba[i + ch]) * alpha + 127) / 255);
            }
            const x: SvgTile = .{ .pattern = pattern, .size = size, .w = tw, .h = th, .px = drawn.rgba };
            try tiles.append(arena, x);
            break :made x;
        };
        const ftw: f32 = @floatFromInt(tw);
        const fth: f32 = @floatFromInt(th);
        const sub = [_]f32{ 0.25, 0.75 };
        for (0..ph) |y| for (0..pw) |x| {
            const i = (y * pw + x) * 4;
            const m: f32 = @floatFromInt(mask[i + 3]);
            if (m == 0) continue;
            var sum: [4]f32 = @splat(0);
            for (sub) |oy| for (sub) |ox| {
                const p = svgread.apply(to_pattern, (@as(f32, @floatFromInt(x)) + ox) / s, (@as(f32, @floatFromInt(y)) + oy) / s);
                var u = (p[0] - t.x) / t.w;
                var v = (p[1] - t.y) / t.h;
                u -= @floor(u);
                v -= @floor(v);
                // Between the four nearest tile pixels, around the edges too.
                const fx = u * ftw - 0.5;
                const fy = v * fth - 0.5;
                const x0 = @floor(fx);
                const y0 = @floor(fy);
                const ax = fx - x0;
                const ay = fy - y0;
                const xs = [2]usize{ wrapIndex(x0, tw), wrapIndex(x0 + 1, tw) };
                const ys = [2]usize{ wrapIndex(y0, th), wrapIndex(y0 + 1, th) };
                const ws = [2][2]f32{ .{ (1 - ax) * (1 - ay), ax * (1 - ay) }, .{ (1 - ax) * ay, ax * ay } };
                for (ys, 0..) |ty, yi| for (xs, 0..) |tx, xi| {
                    const q = tile.px[(ty * tw + tx) * 4 ..][0..4];
                    inline for (0..4) |ch| sum[ch] += @as(f32, @floatFromInt(q[ch])) * ws[yi][xi];
                };
            };
            // Premultiplied tile color, thinned by the mask, over `acc`.
            const cover = m / 255 / 4;
            const sa = sum[3] * cover / 255;
            inline for (0..4) |ch| {
                const v = sum[ch] * cover + @as(f32, @floatFromInt(acc[i + ch])) * (1 - sa);
                acc[i + ch] = @intFromFloat(std.math.clamp(@round(v), 0, 255));
            }
        };
    }

    /// Tile pixel `v` of `n`, repeating.
    fn wrapIndex(v: f32, n: u32) usize {
        const m = @mod(@as(i64, @intFromFloat(v)), @as(i64, n));
        return @intCast(m);
    }

    fn decode(a: *Assets, path: []const u8) Allocator.Error!ImageEntry {
        const bytes = a.vfs.read(path) orelse {
            if (project.isUrl(path)) {
                for (a.missing_urls.items) |u| if (std.mem.eql(u8, u, path)) return .missing;
                try a.missing_urls.append(a.gpa, try a.gpa.dupe(u8, path));
            }
            return .missing;
        };
        if (bytes.len > std.math.maxInt(c_int)) return .{ .bad = try a.gpa.dupe(u8, "file too large") };
        var w: c_int = 0;
        var h: c_int = 0;
        var ch: c_int = 0;
        if (bytes.len >= 12 and std.mem.eql(u8, bytes[0..4], "RIFF") and std.mem.eql(u8, bytes[8..12], "WEBP")) {
            return a.decodeWebp(bytes);
        }
        if (looksLikeSvg(path, bytes)) {
            const entry = try a.rasterSvg(bytes, null, null);
            if (entry == .ok) try a.svgs.put(a.gpa, try a.gpa.dupe(u8, path), std.mem.indexOf(u8, bytes, "<text") != null);
            return entry;
        }
        const px = c.stbi_load_16_from_memory(bytes.ptr, @intCast(bytes.len), &w, &h, &ch, 4) orelse {
            const reason = if (c.stbi_failure_reason()) |r| std.mem.span(r) else "unknown format";
            return .{ .bad = try std.fmt.allocPrint(a.gpa, "cannot decode image ({s}); PNG, JPEG, WebP, GIF, BMP and SVG are supported", .{reason}) };
        };
        defer c.stbi_image_free(px);
        const uw: u32 = @intCast(w);
        const uh: u32 = @intCast(h);
        if (@as(u64, uw) * uh > limits.image_pixels) {
            return .{ .bad = try std.fmt.allocPrint(a.gpa, "image is {d} x {d}, above the {d} megapixel limit", .{ uw, uh, limits_mod.megapixels(limits.image_pixels) }) };
        }
        const img = try a.gpa.create(raster.Image);
        errdefer a.gpa.destroy(img);
        img.* = try raster.Image.fromStraight(a.gpa, uw, uh, px[0 .. @as(usize, uw) * uh * 4]);
        return .{ .ok = img };
    }

    fn decodeWebp(a: *Assets, bytes: []const u8) Allocator.Error!ImageEntry {
        var webp: ?*c.simplewebp = null;
        // simplewebp reads but never writes the input; its API is not const.
        const err = c.simplewebp_load_from_memory(@constCast(bytes.ptr), bytes.len, null, &webp);
        if (err != 0 or webp == null) {
            return .{ .bad = try std.fmt.allocPrint(a.gpa, "cannot decode WebP image ({s})", .{std.mem.span(c.simplewebp_get_error_text(err))}) };
        }
        defer c.simplewebp_unload(webp.?);
        var w: usize = 0;
        var h: usize = 0;
        c.simplewebp_get_dimensions(webp.?, &w, &h);
        if (w == 0 or h == 0 or @as(u64, w) * h > limits.image_pixels) {
            return .{ .bad = try std.fmt.allocPrint(a.gpa, "image is {d} x {d}, above the {d} megapixel limit", .{ w, h, limits_mod.megapixels(limits.image_pixels) }) };
        }
        const rgba8 = try a.gpa.alloc(u8, w * h * 4);
        defer a.gpa.free(rgba8);
        const derr = c.simplewebp_decode(webp.?, rgba8.ptr, null);
        if (derr != 0) {
            return .{ .bad = try std.fmt.allocPrint(a.gpa, "cannot decode WebP image ({s})", .{std.mem.span(c.simplewebp_get_error_text(derr))}) };
        }
        const px = try a.gpa.alloc(u16, rgba8.len);
        defer a.gpa.free(px);
        for (rgba8, px) |b, *o| o.* = @as(u16, b) * 257;
        const img = try a.gpa.create(raster.Image);
        errdefer a.gpa.destroy(img);
        img.* = try raster.Image.fromStraight(a.gpa, @intCast(w), @intCast(h), px);
        return .{ .ok = img };
    }

    /// The bundled default font; it falls back to the bundled symbol font.
    pub fn defaultFont(a: *Assets) Allocator.Error!*text.Font {
        if (a.default_font == null) {
            a.symbol_font = (try text.Font.init(a.gpa, symbol_font_data)).?;
            a.default_font = (try text.Font.init(a.gpa, default_font_data)).?;
            a.default_font.?.fallback = &a.symbol_font.?;
        }
        return &a.default_font.?;
    }

    /// null when the file is missing or not a font.
    pub fn font(a: *Assets, path: []const u8) Allocator.Error!?*text.Font {
        if (a.fonts.get(path)) |f| return f;
        var result: ?*text.Font = null;
        if (a.vfs.read(path)) |bytes| {
            if (try text.Font.init(a.gpa, bytes)) |f| {
                const p = try a.gpa.create(text.Font);
                p.* = f;
                p.fallback = try a.defaultFont();
                result = p;
            }
        }
        try a.fonts.put(a.gpa, try a.gpa.dupe(u8, path), result);
        return result;
    }
};

/// An SVG file: by its extension, or text that starts with `<?xml` or `<svg`.
fn looksLikeSvg(path: []const u8, bytes: []const u8) bool {
    if (std.ascii.endsWithIgnoreCase(path, ".svg")) return true;
    var t = std.mem.trimStart(u8, bytes, " \t\r\n");
    if (std.mem.startsWith(u8, t, "\xEF\xBB\xBF")) t = t[3..];
    if (std.mem.startsWith(u8, t, "<svg")) return true;
    return std.mem.startsWith(u8, t, "<?xml") and std.mem.indexOf(u8, t[0..@min(t.len, 1024)], "<svg") != null;
}

/// A gradient for one card: colors at positions 0..1, sorted.
const ResolvedGradient = struct {
    kind: design_mod.GradientKind,
    /// Degrees: linear direction, conic start.
    angle: f64,
    stops: []const raster.GradientStop,
};

/// Everything a layer evaluates to for one card (and one repeat iteration).
const Resolved = struct {
    visible: bool = true,
    opacity: f64 = 1,
    /// Degrees clockwise around `pivot`.
    rotate: f64 = 0,
    pivot: [2]f64 = .{ 0, 0 },
    /// `anchor`, `align` and `fit` for this card (they may be expressions).
    anchor: design_mod.Anchor = .@"top-left",
    alignment: design_mod.Align = .left,
    fit: design_mod.Fit = .fill,
    smoothing: design_mod.Smoothing = .bilinear,
    /// Image: the part of the picture drawn (x, y, w, h in its own pixels,
    /// cut to the picture; w or h 0 draws nothing), null for all of it.
    source: ?[4]f64 = null,
    flip: design_mod.Flip = .none,
    // Final bounds after anchor and layout.
    left: f64 = 0,
    top: f64 = 0,
    w: f64 = 0,
    h: f64 = 0,
    box: [4]f64 = .{ 0, 0, 0, 0 },
    at: [2]f64 = .{ 0, 0 },
    fill: Color = Color.white,
    stroke: ?struct { color: Color, width: f64, dash: []const f32 = &.{} } = null,
    radius: f64 = 0,
    /// `gradient` for this card (a shape's or a text's fill).
    gradient: ?ResolvedGradient = null,
    /// `stroke.gradient` for this card.
    stroke_gradient: ?ResolvedGradient = null,
    /// Path layers: the outline in canvas pixels (before rotation).
    path: vector.Path = .{},
    /// Images: `tint` and `tint_strength` for this card; `tint_svg` when
    /// the image is an SVG with `currentColor`, which the tint sets.
    tint: ?Color = null,
    tint_strength: f64 = 1,
    tint_svg: bool = false,
    /// Image `clip` polygon on the canvas.
    clip: []const [2]f32 = &.{},
    /// Ellipse arc in degrees clockwise from the top.
    arc: ?[2]f64 = null,
    points: []const [2]f32 = &.{},
    text: []const u8 = "",
    font: ?*text.Font = null,
    size: f64 = 16,
    color: Color = Color.black,
    wrap: ?f64 = null,
    line_spacing: f64 = 4,
    /// Letter spacing in ems.
    tracking: f64 = 0,
    max_lines: ?f64 = null,
    layout: ?text.Layout = null,
    /// Text with markup: styles and icons, and each icon's image and file.
    rich: ?*const text.Rich = null,
    icons: []const ?*raster.Image = &.{},
    icon_paths: []const []const u8 = &.{},
    src: []const u8 = "",
    image: ?*raster.Image = null,
    /// QR and barcode layers: the encoded symbol, the size of one module in
    /// canvas pixels and the quiet zone in modules. The bounds are the
    /// symbol including its quiet zone.
    sym: ?*const symbol.Symbol = null,
    qr_module: f64 = 0,
    qr_margin: usize = 0,
    /// Quiet zone above and below, in modules (0 for 1D codes).
    qr_margin_y: usize = 0,
    qr_style: design_mod.QrStyle = .square,
    qr_eye: design_mod.QrEye = .square,
    /// Color of the corner squares; null means the same as `color`.
    qr_eye_color: ?Color = null,
    /// Modules per side of the cleared square in the middle (odd), 0 for none.
    qr_logo: usize = 0,
    /// 1D codes: where the bars end, and where the guard bars (EAN, UPC)
    /// end, in canvas pixels from the top of the layer; the human-readable
    /// text; the bearer bars' thickness (ITF-14).
    bc_bar_h: f64 = 0,
    bc_guard_h: f64 = 0,
    bc_bearer: f64 = 0,
    bc_labels: []const BarLabel = &.{},
    bc_label_color: Color = .{ .r = 0, .g = 0, .b = 0, .a = 255 },
};

/// A piece of human-readable text under a 1D code: its layout and where its
/// top-left corner goes, in canvas pixels.
const BarLabel = struct {
    layout: text.Layout,
    x: f64,
    y: f64,
    font: *text.Font,
};

/// What a 2D code layer draws: which modules are dark once the cleared middle
/// and the corner squares (drawn on their own when styled) are left out.
const QrView = struct {
    code: *const symbol.Symbol,
    w: usize,
    h: usize,
    logo_lo: usize,
    logo_hi: usize,
    /// The corner squares are drawn as shapes, not as modules.
    eyes: bool,

    fn init(r: *const Resolved) QrView {
        const code = r.sym.?;
        const size: usize = code.w;
        const lo = (size - r.qr_logo) / 2;
        const is_qr = code.format == .qr;
        return .{
            .code = code,
            .w = code.w,
            .h = code.h,
            .logo_lo = lo,
            .logo_hi = lo + r.qr_logo,
            .eyes = is_qr and (r.qr_style != .square or r.qr_eye != .square or r.qr_eye_color != null),
        };
    }

    fn inEye(v: QrView, x: usize, y: usize) bool {
        const far = v.w - 7;
        return (x < 7 and y < 7) or (x >= far and y < 7) or (x < 7 and y >= far);
    }

    fn dark(v: QrView, x: usize, y: usize) bool {
        if (!v.code.get(x, y)) return false;
        if (x >= v.logo_lo and x < v.logo_hi and y >= v.logo_lo and y < v.logo_hi) return false;
        if (v.eyes and v.inEye(x, y)) return false;
        return true;
    }

    /// Top-left module of the three corner squares.
    fn eyeOrigin(v: QrView, i: usize) [2]usize {
        return switch (i) {
            0 => .{ 0, 0 },
            1 => .{ v.w - 7, 0 },
            else => .{ 0, v.w - 7 },
        };
    }
};

/// Where a QR code's logo picture goes (x, y, w, h): inside the cleared
/// middle, half a module in from its edge, keeping the picture's
/// proportions. `ox`, `oy` is the top-left module and `ms` a module's size.
fn qrLogoRect(v: QrView, img: *const raster.Image, ox: f32, oy: f32, ms: f32) ?[4]f32 {
    if (v.logo_hi <= v.logo_lo) return null;
    const side = ms * @as(f32, @floatFromInt(v.logo_hi - v.logo_lo)) - ms;
    if (side <= 0) return null;
    const x0 = ox + ms * @as(f32, @floatFromInt(v.logo_lo)) + ms / 2;
    const y0 = oy + ms * @as(f32, @floatFromInt(v.logo_lo)) + ms / 2;
    const iw: f32 = @floatFromInt(img.w);
    const ih: f32 = @floatFromInt(img.h);
    const s = @min(side / iw, side / ih);
    const w = iw * s;
    const h = ih * s;
    return .{ x0 + (side - w) / 2, y0 + (side - h) / 2, w, h };
}

/// Corner radius of a data module, in module sizes.
fn qrModuleRadius(style: design_mod.QrStyle) f32 {
    return switch (style) {
        .square => 0,
        .rounded => 0.35,
        .dots => 0.5,
    };
}

/// Corner radius of the ring (along its middle) and of the 3 x 3 centre of a
/// corner square, in module sizes.
fn qrEyeRadii(eye: design_mod.QrEye) [2]f32 {
    return switch (eye) {
        .square => .{ 0, 0 },
        .rounded => .{ 1.5, 0.8 },
        .circle => .{ 3, 1.5 },
    };
}

const State = enum { todo, busy, done, failed };

/// A repeat grid as evaluated for one card.
const RepeatGrid = struct {
    columns: usize,
    rows: usize,
    /// The origin is on the right or at the bottom: columns or rows count
    /// from the other side.
    right: bool = false,
    bottom: bool = false,
    cell: bool = false,
    w: f64 = 0,
    h: f64 = 0,
    gap: f64 = 0,
    row_gap: f64 = 0,
};

const Local = struct { name: []const u8, value: Value };

/// A constant that reads layers, kept for one layer (`Ctx.const_memo`).
const ConstMemo = struct {
    gen: u64 = 0,
    current: ?usize = null,
    value: Value = .{ .number = 0 },
    valid: bool = false,
};

/// A group's coordinate frame: its `translate`, and for a repeated group the
/// loop names of the iteration being evaluated.
const Frame = struct {
    locals: []const Local = &.{},
    /// Include groups: the component's params, as the group's `args` give
    /// them (seen by the layers inside, not by the group's own fields).
    args: []const Local = &.{},
    translate: [2]f64 = .{ 0, 0 },
    /// Repeated groups: which iteration this is.
    index: usize = 0,
};

const Failed = error{ Failed, OutOfMemory };

/// A child (one iteration of it) that a layout places: its slot, where its
/// group's coordinates are, and its bounds as measured.
const FlowItem = struct { slot: *FlowMove, base: [2]f64, left: f64, top: f64, w: f64, h: f64 };

const GridTrack = union(enum) { fixed: f64, auto, fr: f64 };

/// A grid layout as evaluated for one card.
const GridSpec = struct {
    tracks: []const GridTrack = &.{},
    width: ?f64 = null,
    gap: f64 = 0,
    row_gap: f64 = 0,
};

/// Where a group's `layout` puts one child (one iteration of it): the
/// top-left corner on the canvas, and the move that takes it there as
/// measured (for the layers inside a child group).
const FlowMove = struct { target: [2]f64 = .{ 0, 0 }, delta: [2]f64 = .{ 0, 0 }, placed: bool = false };

const Ctx = struct {
    gpa: Allocator,
    arena: Allocator,
    assets: *Assets,
    d: *const Design,
    card: *const project.Card,
    index: usize,
    /// The set's language and its texts (`project.Set.lang`, `.texts`).
    lang: []const u8 = "",
    texts: []const ?design_mod.Tmpl = &.{},
    opts: Options,
    diags: *diag.List,
    clock: Clock = .{},
    canvas_w: f64 = 0,
    canvas_h: f64 = 0,
    /// Bitmap pixels per canvas pixel (`Options.scale`).
    k: f64 = 1,
    /// `canvas.dpi`, 0 when unknown.
    dpi: f64 = 0,
    /// Inside a layer that `Options.filter` selected (mode `only`).
    filter_inside: bool = false,
    states: []State,
    resolved: []Resolved,
    /// Repeated layers: every iteration, evaluated once per card.
    instances: []?[]Resolved,
    locals: []const Local = &.{},
    current: ?usize = null,
    /// Visible layers drawn so far, and per layer (for the 5001 message).
    drawn: usize = 0,
    counts: []u32 = &.{},
    /// Design constants, evaluated once per card.
    consts: []?Value = &.{},
    /// Constants that read layers: the value for the layer being evaluated,
    /// kept while nothing evaluated has changed (see `touch`).
    const_memo: []ConstMemo = &.{},
    /// Counts changes to evaluated layers, frames and flows.
    gen: u64 = 0,
    /// Groups: the current frame (a repeated group only has one while one of
    /// its iterations is evaluated or drawn).
    frames: []?Frame = &.{},
    frame_busy: []bool = &.{},
    /// Repeated groups: the frame of every iteration.
    group_iters: []?[]Frame = &.{},
    /// Groups with `layout`: how far each direct child (by index past the
    /// group) and each of its iterations is moved; null until measured.
    flows: []?[]const []const FlowMove = &.{},
    flow_busy: []bool = &.{},
    /// Repeated layers being evaluated: iterations done so far (for
    /// references to earlier iterations such as @row[i - 1]).
    partial: []?[]Resolved = &.{},
    partial_done: []usize = &.{},
    /// Nesting of references into other iterations (cycle guard).
    depth: usize = 0,
    /// Iteration of the nearest repeated group being drawn (editor outline).
    outline_instance: ?u32 = null,
    /// Text `shrink_group`: smallest size per group name, per card.
    shrink: std.StringHashMapUnmanaged(f64) = .empty,
    shrink_busy: std.StringHashMapUnmanaged(void) = .empty,
    measuring: bool = false,
    /// The scene being filled; null while drawing pixels, also inside a
    /// part of a vector render that is drawn as pixels.
    scene: ?*vector.Scene = null,
    /// Set while a part of a vector render is drawn as pixels: where
    /// `finishLayer` leaves the finished bitmap instead of compositing it.
    capture: ?*?raster.Bitmap = null,

    fn newEnv(ctx: *Ctx) expr.Env {
        return .{
            .arena = ctx.arena,
            .canvas_w = ctx.canvas_w,
            .canvas_h = ctx.canvas_h,
            .card_id = ctx.card.id,
            .render_index = @floatFromInt(ctx.index),
            .render_date = ctx.clock.date,
            .render_time = ctx.clock.time,
            .render_now = ctx.clock.now,
            .lang = ctx.lang,
            .ctx = ctx,
            .lookup = lookup,
            .layerRef = layerRef,
            .avgColor = avgColor,
            .constValue = constValue,
            .callUser = callUser,
        };
    }

    /// A text layer's text in the set's language.
    fn textOf(ctx: *Ctx, l: *const Layer) design_mod.Tmpl {
        if (ctx.texts.len > 0) if (ctx.texts[ctx.indexOf(l)]) |t| return t;
        return l.text.?;
    }

    fn report(ctx: *Ctx, sev: diag.Severity, code: u16, pos: ?u32, span: ?[2]u32, msg: []const u8, hint: ?[]const u8) Allocator.Error!void {
        return ctx.reportFor(ctx.card.id, sev, code, pos, span, msg, hint);
    }

    /// `card` null: the problem is not specific to one card (reported once).
    fn reportFor(ctx: *Ctx, card: ?[]const u8, sev: diag.Severity, code: u16, pos: ?u32, span: ?[2]u32, msg: []const u8, hint: ?[]const u8) Allocator.Error!void {
        const da = ctx.diags.arena;
        var d: diag.Diagnostic = .{
            .severity = sev,
            .code = code,
            .file = if (pos) |p| ctx.d.locate(p).file else ctx.d.file,
            .path = if (pos) |p| ctx.d.pathAt(da, p) else "",
            .message = try da.dupe(u8, msg),
            .hint = if (hint) |h| try da.dupe(u8, h) else null,
            .card = card,
        };
        if (pos) |p| {
            const loc = ctx.d.locate(p);
            const lc = json.lineCol(loc.text, loc.local);
            d.line = lc.line;
            d.col = lc.col;
        }
        if (span) |s| {
            d.span_start = s[0];
            d.span_end = s[1];
        }
        // The same problem can be found twice (a text measured for its
        // shrink group, then drawn); report it once.
        for (ctx.diags.items.items) |o| {
            if (o.code == d.code and o.line == d.line and o.col == d.col and std.mem.eql(u8, o.file, d.file) and std.mem.eql(u8, o.message, d.message) and eqlOpt(o.card, d.card)) return;
        }
        try ctx.diags.add(d);
    }

    fn layerMsg(ctx: *Ctx, layer: *const Layer, comptime f: []const u8, args: anytype) Allocator.Error![]const u8 {
        return std.fmt.allocPrint(ctx.arena, "layer '{s}': " ++ f, .{layer.id} ++ args);
    }

    /// Turns an evaluation error into a diagnostic (unless it was already
    /// reported by a referenced layer).
    fn evalFailed(ctx: *Ctx, e: expr.EvalError, env: *expr.Env, layer: ?*const Layer, pos: u32) Failed {
        if (e == error.OutOfMemory) return error.OutOfMemory;
        if (env.problem) |p| {
            const msg = if (layer) |l| ctx.layerMsg(l, "{s}", .{p.message}) catch return error.OutOfMemory else p.message;
            ctx.report(.err, p.code, pos, .{ p.start, p.end }, msg, p.hint) catch return error.OutOfMemory;
            env.problem = null;
        }
        return error.Failed;
    }

    fn eval(ctx: *Ctx, env: *expr.Env, layer: ?*const Layer, p: Prop) Failed!Value {
        env.axis = p.axis;
        try ctx.probeAt(env, p.pos);
        return env.eval(p.node) catch |e| return ctx.evalFailed(e, env, layer, p.pos);
    }

    /// Runs the probe when `pos` is its field (see `Probe`).
    fn probeAt(ctx: *Ctx, env: *const expr.Env, pos: u32) Allocator.Error!void {
        const pr = ctx.opts.probe orelse return;
        if (pr.pos != pos or !std.mem.eql(u8, pr.file, ctx.d.file)) return;
        pr.hits += 1;
        if (pr.hits > 1) return;
        var e = env.*;
        e.trace = &pr.trace;
        e.problem = null;
        const v = if (pr.tmpl) |t|
            if (e.template(t)) |out| Value{ .text = out } else |err| err
        else if (pr.root) |r| e.eval(r) else return;
        const got = v catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Eval => {
                if (e.problem) |p| pr.problem = .{
                    .code = p.code,
                    .start = p.start,
                    .end = p.end,
                    .message = try pr.trace.arena.dupe(u8, p.message),
                    .hint = if (p.hint) |h| try pr.trace.arena.dupe(u8, h) else null,
                };
                return;
            },
        };
        pr.value = try got.dupe(pr.trace.arena);
    }

    fn num(ctx: *Ctx, env: *expr.Env, layer: ?*const Layer, p: Prop) Failed!f64 {
        const v = (try ctx.eval(env, layer, p)).number;
        if (!std.math.isFinite(v)) {
            const msg = if (layer) |l| try ctx.layerMsg(l, "the value is not a finite number", .{}) else "the value is not a finite number";
            try ctx.report(.err, 3103, p.pos, null, msg, null);
            return error.Failed;
        }
        return v;
    }

    fn tmpl(ctx: *Ctx, env: *expr.Env, layer: *const Layer, t: design_mod.Tmpl) Failed![]const u8 {
        env.axis = .none;
        try ctx.probeAt(env, t.pos);
        return env.template(t.t) catch |e| return ctx.evalFailed(e, env, layer, t.pos);
    }

    /// An enum field for this card: the expression's text when there is
    /// one (it must be one of the names), else the fixed value [3109].
    fn enumValue(ctx: *Ctx, comptime E: type, env: *expr.Env, layer: *const Layer, p: ?Prop, fixed: E, what: []const u8) Failed!E {
        const prop = p orelse return fixed;
        const s = (try ctx.eval(env, layer, prop)).text;
        if (std.meta.stringToEnum(E, s)) |v| return v;
        const names = comptime blk: {
            const fields = @typeInfo(E).@"enum".fields;
            var out: [fields.len][]const u8 = undefined;
            for (fields, 0..) |f, i| out[i] = f.name;
            break :blk out;
        };
        const all = try std.mem.join(ctx.arena, ", ", &names);
        try ctx.report(.err, 3109, prop.pos, null, try ctx.layerMsg(layer, "'{s}' is not a valid {s}; expected one of {s}", .{ s, what, all }), diag.suggest(ctx.arena, s, &names));
        return error.Failed;
    }

    // ---------------------------------------------------------- env callbacks

    fn lookup(ptr: *anyopaque, name: []const u8) ?Value {
        const ctx: *Ctx = @ptrCast(@alignCast(ptr));
        var i = ctx.locals.len;
        while (i > 0) {
            i -= 1;
            if (std.mem.eql(u8, ctx.locals[i].name, name)) return ctx.locals[i].value;
        }
        const pi = ctx.d.findParam(name) orelse return null;
        return paramValue(ctx.d, ctx.card, pi);
    }

    fn layerRef(ptr: *anyopaque, id: []const u8, path: []const []const u8, index: ?f64) expr.EvalError!Value {
        const ctx: *Ctx = @ptrCast(@alignCast(ptr));
        const li = ctx.d.findLayer(id) orelse return error.Eval;
        const got = ctx.refTarget(li, index) catch |e| switch (e) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Failed => return error.Eval,
        };
        // Positions are read in the referencing layer's frame (moved by
        // translates and by the layout groups that move its group).
        const off = if (ctx.current) |cur| blk: {
            const t = ctx.offsetOf(cur) catch |e| switch (e) {
                error.OutOfMemory => return error.OutOfMemory,
                error.Failed => return error.Eval,
            };
            const f = (if (ctx.d.layers[cur].kind == .group) [2]f64{ 0, 0 } else ctx.flowShift(cur, null)) catch |e| switch (e) {
                error.OutOfMemory => return error.OutOfMemory,
                error.Failed => return error.Eval,
            };
            break :blk [2]f64{ t[0] + f[0], t[1] + f[1] };
        } else [2]f64{ 0, 0 };
        return readField(&got, path, off) orelse error.Eval;
    }

    /// The layer a reference reads: the layer itself, or one iteration of
    /// it (its own repeat, or the repeated group around it).
    fn refTarget(ctx: *Ctx, li: usize, index: ?f64) Failed!Resolved {
        const kf = index orelse return (try ctx.resolve(li)).*;
        const l = &ctx.d.layers[li];
        const k: usize = if (kf >= 0 and kf < 1e9) @intFromFloat(@floor(kf)) else std.math.maxInt(usize);
        // The repeated group around `li` that is not in an iteration now.
        var open_group: ?usize = null;
        var p = l.parent;
        while (p) |gi| : (p = ctx.d.layers[gi].parent) {
            if (ctx.d.layers[gi].repeat != null and ctx.frames[gi] == null) open_group = gi;
        }
        if (open_group == null) {
            // Its own repeat. An iteration may read the ones before it.
            if (l.repeat == null) return (try ctx.resolve(li)).*;
            if (ctx.states[li] == .busy) if (ctx.partial[li]) |part| {
                if (k < ctx.partial_done[li]) return part[k];
                try ctx.report(.err, 3004, l.pos, null, try ctx.layerMsg(l, "iteration {d} is read before it is evaluated; an iteration can only read earlier ones", .{k}), null);
                return error.Failed;
            };
            const list = try ctx.repeatInstances(li);
            if (k >= list.len) return ctx.noIteration(l, k, list.len);
            return list[k];
        }
        const g = open_group.?;
        const iters = ctx.group_iters[g] orelse blk: {
            _ = try ctx.repeatInstances(g);
            break :blk ctx.group_iters[g] orelse return error.Failed;
        };
        if (k >= iters.len) return ctx.noIteration(l, k, iters.len);
        if (ctx.depth >= 16) {
            try ctx.report(.err, 3004, l.pos, null, try ctx.layerMsg(l, "references between iterations go around in a circle", .{}), null);
            return error.Failed;
        }
        ctx.depth += 1;
        defer ctx.depth -= 1;
        var saved = try ctx.saveGroup(g);
        defer ctx.restoreGroup(g, &saved);
        ctx.enterIteration(g, k);
        return (try ctx.resolve(li)).*;
    }

    fn noIteration(ctx: *Ctx, l: *const Layer, k: usize, n: usize) Failed {
        const from: ?*const Layer = if (ctx.current) |cur| &ctx.d.layers[cur] else null;
        const pos = if (from) |x| x.pos else l.pos;
        try ctx.report(.err, 3102, pos, null, try std.fmt.allocPrint(ctx.arena, "{s}iteration {d} of '{s}' does not exist; it has {d}", .{ if (from) |x| try std.fmt.allocPrint(ctx.arena, "layer '{s}': ", .{x.id}) else "", k, l.id, n }), null);
        return error.Failed;
    }

    // ---------------------------------------------------------- frames

    /// Loop names of the repeated groups around `li` and the params of the
    /// components it is in, outermost first (per group: loop names, then
    /// params), the order the design was checked in.
    fn outerLocals(ctx: *Ctx, li: usize) Failed![]const Local {
        var n: usize = 0;
        var p = ctx.d.layers[li].parent;
        while (p) |gi| : (p = ctx.d.layers[gi].parent) {
            const g = &ctx.d.layers[gi];
            if (g.repeat == null and g.args.len == 0) continue;
            const fr = if (g.repeat != null) ctx.frames[gi] orelse return error.Failed else try ctx.frameOf(gi);
            n += fr.locals.len + fr.args.len;
        }
        if (n == 0) return &.{};
        const out = try ctx.arena.alloc(Local, n);
        var end = n;
        p = ctx.d.layers[li].parent;
        while (p) |gi| : (p = ctx.d.layers[gi].parent) {
            const g = &ctx.d.layers[gi];
            if (g.repeat == null and g.args.len == 0) continue;
            const fr = ctx.frames[gi].?;
            end -= fr.args.len;
            @memcpy(out[end..][0..fr.args.len], fr.args);
            end -= fr.locals.len;
            @memcpy(out[end..][0..fr.locals.len], fr.locals);
        }
        return out;
    }

    /// The frame of group `gi`: set by an iteration for a repeated group,
    /// computed once per card otherwise.
    fn frameOf(ctx: *Ctx, gi: usize) Failed!Frame {
        if (ctx.frames[gi]) |f| return f;
        const g = &ctx.d.layers[gi];
        if (g.repeat != null) return error.Failed;
        if (g.translate == null and g.args.len == 0) {
            ctx.touch();
            ctx.frames[gi] = .{};
            return .{};
        }
        if (ctx.frame_busy[gi]) {
            if (g.args.len > 0) {
                try ctx.report(.err, 3004, g.pos, null, try ctx.layerMsg(g, "translate or args depend on a layer inside the group", .{}), "translate and args can use params, constants and layers outside the group");
            } else try ctx.report(.err, 3004, g.pos, null, try ctx.layerMsg(g, "translate depends on a layer inside the group", .{}), "translate can use params, constants and layers outside the group");
            return error.Failed;
        }
        ctx.frame_busy[gi] = true;
        defer ctx.frame_busy[gi] = false;
        const outer = try ctx.outerLocals(gi);
        var fr: Frame = .{};
        if (g.translate) |t| fr.translate = try ctx.evalTranslate(gi, t, outer);
        if (g.args.len > 0) fr.args = try ctx.evalArgs(gi, outer);
        ctx.touch();
        ctx.frames[gi] = fr;
        return fr;
    }

    /// The values of an include group's `args`, evaluated where the group
    /// is (`locals`: the loop names it sees) [3113].
    fn evalArgs(ctx: *Ctx, gi: usize, locals: []const Local) Failed![]const Local {
        const g = &ctx.d.layers[gi];
        const saved_locals = ctx.locals;
        const saved_current = ctx.current;
        ctx.locals = locals;
        ctx.current = gi;
        defer {
            ctx.locals = saved_locals;
            ctx.current = saved_current;
        }
        var e = ctx.newEnv();
        const out = try ctx.arena.alloc(Local, g.args.len);
        var failed = false;
        for (g.args, out) |a, *o| {
            var v = if (a.literal) |lit| lit else try ctx.eval(&e, g, a.prop.?);
            const p = a.param;
            if (p.kind == .image and v == .text) {
                const path = v.text;
                v = .{ .image = path };
            }
            var bad: ?[]const u8 = null;
            if (p.kind == .integer and v.number != @trunc(v.number)) bad = "expected a whole number";
            if (p.kind == .@"enum") {
                for (p.options) |opt| {
                    if (std.mem.eql(u8, opt, v.text)) break;
                } else bad = try std.fmt.allocPrint(ctx.arena, "'{s}' is not one of {s}", .{ v.text, try std.mem.join(ctx.arena, ", ", p.options) });
            }
            if (bad == null) bad = try design_mod.checkRange(ctx.arena, p, v);
            if (bad) |msg| {
                try ctx.report(.err, 3113, a.pos, null, try ctx.layerMsg(g, "arg '{s}': {s}", .{ a.name, msg }), "change the arg, or the param's limits in the component");
                failed = true;
            }
            o.* = .{ .name = a.name, .value = v };
        }
        if (failed) return error.Failed;
        return out;
    }

    fn evalTranslate(ctx: *Ctx, gi: usize, t: design_mod.Point, locals: []const Local) Failed![2]f64 {
        const g = &ctx.d.layers[gi];
        const saved_locals = ctx.locals;
        const saved_current = ctx.current;
        ctx.locals = locals;
        ctx.current = gi;
        defer {
            ctx.locals = saved_locals;
            ctx.current = saved_current;
        }
        var e = ctx.newEnv();
        return .{ try ctx.num(&e, g, t.x), try ctx.num(&e, g, t.y) };
    }

    /// How far the groups around `li` move it.
    fn offsetOf(ctx: *Ctx, li: usize) Failed![2]f64 {
        var off = [2]f64{ 0, 0 };
        var p = ctx.d.layers[li].parent;
        while (p) |gi| : (p = ctx.d.layers[gi].parent) {
            const f = try ctx.frameOf(gi);
            off[0] += f.translate[0];
            off[1] += f.translate[1];
        }
        return off;
    }

    /// How far the `layout` groups around layer `li` move it, when its
    /// top-left corner is at `at` on the canvas. A direct child goes to its
    /// place; the layers inside a child group move with the group.
    /// `at` null: only the moves of the groups around it (what positions
    /// read by the layer are measured from), not its own place.
    fn flowShift(ctx: *Ctx, li: usize, at: ?[2]f64) Failed![2]f64 {
        var off = [2]f64{ 0, 0 };
        var child = li;
        var p = ctx.d.layers[li].parent;
        while (p) |gi| : (p = ctx.d.layers[gi].parent) {
            if (ctx.d.layers[gi].flow != null) if (try ctx.flowOf(gi)) |fl| {
                const list = fl[child - gi - 1];
                // A repeated child: the iteration being evaluated (a
                // repeated group's is in its frame).
                const cl = &ctx.d.layers[child];
                const k: usize = if (cl.repeat == null) 0 else if (cl.kind == .group) (if (ctx.frames[child]) |f| f.index else 0) else ctx.partial_done[child];
                if (k < list.len and list[k].placed) {
                    const m = list[k];
                    if (child == li) {
                        if (at) |a| {
                            off[0] += m.target[0] - a[0];
                            off[1] += m.target[1] - a[1];
                        }
                    } else {
                        off[0] += m.delta[0];
                        off[1] += m.delta[1];
                    }
                }
            };
            child = gi;
        }
        return off;
    }

    /// Measures the groups with `layout` around `li` before `li` is
    /// evaluated, so that it is evaluated in its place.
    fn ensureFlows(ctx: *Ctx, li: usize) Failed!void {
        var chain: [17]usize = undefined;
        var n: usize = 0;
        var p = ctx.d.layers[li].parent;
        while (p) |gi| : (p = ctx.d.layers[gi].parent) {
            if (ctx.d.layers[gi].flow != null and n < chain.len) {
                chain[n] = gi;
                n += 1;
            }
        }
        while (n > 0) {
            n -= 1;
            _ = try ctx.flowOf(chain[n]);
        }
    }

    /// The moves of a group's children in a row or column (see `flows`).
    /// null while the group is being measured: its children are then
    /// evaluated where they are, for their sizes.
    fn flowOf(ctx: *Ctx, gi: usize) Failed!?[]const []const FlowMove {
        if (ctx.flows[gi]) |f| return f;
        if (ctx.flow_busy[gi]) return null;
        const g = &ctx.d.layers[gi];
        const flow = g.flow.?;
        if (g.repeat != null and ctx.frames[gi] == null) return error.Failed;
        ctx.flow_busy[gi] = true;
        defer ctx.flow_busy[gi] = false;
        // gap, x and y, in the group's own scope.
        var gap: f64 = 0;
        var at = [2]f64{ 0, 0 };
        var alignment = flow.alignment;
        var cross = flow.cross;
        var grid: GridSpec = .{};
        {
            const outer = try ctx.outerLocals(gi);
            const own: []const Local = if (g.repeat != null) ctx.frames[gi].?.locals else &.{};
            const saved_locals = ctx.locals;
            const saved_current = ctx.current;
            ctx.locals = try std.mem.concat(ctx.arena, Local, &.{ outer, own });
            ctx.current = gi;
            defer {
                ctx.locals = saved_locals;
                ctx.current = saved_current;
            }
            var e = ctx.newEnv();
            if (flow.gap) |p| gap = try ctx.num(&e, g, p);
            if (flow.x) |p| at[0] = try ctx.num(&e, g, p);
            if (flow.y) |p| at[1] = try ctx.num(&e, g, p);
            alignment = try ctx.enumValue(design_mod.LayoutAlign, &e, g, flow.alignment_expr, flow.alignment, "layout align");
            cross = try ctx.enumValue(design_mod.LayoutAlign, &e, g, flow.cross_expr, flow.cross, "layout cross");
            if (flow.direction == .grid) grid = try ctx.gridSpec(&e, g, flow, gap);
        }
        var items: std.ArrayList(FlowItem) = .empty;
        const out = try ctx.arena.alloc([]const FlowMove, g.end - gi - 1);
        @memset(out, &.{});
        var ci = gi + 1;
        while (ci < g.end) : (ci += 1) {
            const child = &ctx.d.layers[ci];
            if (child.parent != gi) continue;
            const list: []const Resolved = if (child.repeat != null) try ctx.repeatInstances(ci) else (try ctx.resolve(ci))[0..1];
            const moves = try ctx.arena.alloc(FlowMove, list.len);
            @memset(moves, .{});
            out[ci - gi - 1] = moves;
            // Where the group's coordinates are on the canvas (no moves yet).
            const base = try ctx.offsetOf(ci);
            // Measured with the moves of the layouts around this group
            // already applied (once they are placed); `delta` is relative
            // to the place without them, as their own delta adds up with it.
            const outer_move = try ctx.flowShift(ci, null);
            for (list, moves) |*r, *slot| {
                // Hidden children and empty groups take no room.
                if (!r.visible or (child.kind == .group and r.w == 0 and r.h == 0)) continue;
                try items.append(ctx.arena, .{ .slot = slot, .base = base, .left = r.left - outer_move[0], .top = r.top - outer_move[1], .w = r.w, .h = r.h });
            }
        }
        if (flow.direction == .grid) {
            try ctx.placeGrid(items.items, grid, at, alignment, cross);
            ctx.resetGroup(gi);
            ctx.touch();
            ctx.flows[gi] = out;
            return out;
        }
        const row = flow.direction == .row;
        var total: f64 = 0;
        for (items.items, 0..) |it, i| total += (if (row) it.w else it.h) + (if (i > 0) gap else 0);
        var cursor = (if (row) at[0] else at[1]) - design_mod.Flow.fraction(alignment) * total;
        const cf = design_mod.Flow.fraction(cross);
        for (items.items) |it| {
            const target: [2]f64 = if (row)
                .{ it.base[0] + cursor, it.base[1] + at[1] - cf * it.h }
            else
                .{ it.base[0] + at[0] - cf * it.w, it.base[1] + cursor };
            it.slot.* = .{ .target = target, .delta = .{ target[0] - it.left, target[1] - it.top }, .placed = true };
            cursor += (if (row) it.w else it.h) + gap;
        }
        // The children are evaluated again, in their places.
        ctx.resetGroup(gi);
        ctx.touch();
        ctx.flows[gi] = out;
        return out;
    }

    /// A grid layout's columns, widths and gaps for this card [3114].
    fn gridSpec(ctx: *Ctx, e: *expr.Env, g: *const Layer, flow: design_mod.Flow, gap: f64) Failed!GridSpec {
        var spec: GridSpec = .{ .gap = gap, .row_gap = gap };
        if (flow.row_gap) |p| spec.row_gap = try ctx.num(e, g, p);
        if (flow.width) |p| spec.width = try ctx.num(e, g, p);
        if (flow.columns_n) |p| {
            const n = try ctx.gridCount(e, g, p, "layout columns");
            const tracks = try ctx.arena.alloc(GridTrack, n);
            @memset(tracks, if (spec.width != null) .{ .fr = 1 } else .auto);
            spec.tracks = tracks;
            return spec;
        }
        const tracks = try ctx.arena.alloc(GridTrack, flow.tracks.len);
        for (flow.tracks, tracks) |t, *o| o.* = switch (t) {
            .auto => .auto,
            .fr => |f| .{ .fr = f },
            .fixed => |p| blk: {
                const v = try ctx.num(e, g, p);
                if (!std.math.isFinite(v) or v < 0) {
                    try ctx.report(.err, 3114, p.pos, null, try ctx.layerMsg(g, "a grid column is {d} wide; it needs 0 or more", .{v}), null);
                    return error.Failed;
                }
                break :blk .{ .fixed = v };
            },
        };
        if (tracks.len == 0) {
            try ctx.report(.err, 3114, g.pos, null, try ctx.layerMsg(g, "a grid layout needs at least 1 column", .{}), null);
            return error.Failed;
        }
        spec.tracks = tracks;
        return spec;
    }

    /// Puts `items` in the cells of a grid, row by row: fixed columns take
    /// their width, auto ones the widest item in them, fr ones share what
    /// is left of the width (as auto without one); a row is as high as its
    /// highest item. `alignment` and `cross` place an item in its cell.
    fn placeGrid(ctx: *Ctx, items: []const FlowItem, spec: GridSpec, at: [2]f64, alignment: design_mod.LayoutAlign, cross: design_mod.LayoutAlign) Allocator.Error!void {
        const nc = spec.tracks.len;
        const nr = (items.len + nc - 1) / nc;
        const widths = try ctx.arena.alloc(f64, nc);
        const heights = try ctx.arena.alloc(f64, nr);
        @memset(heights, 0);
        const widest = try ctx.arena.alloc(f64, nc);
        @memset(widest, 0);
        for (items, 0..) |it, i| {
            widest[i % nc] = @max(widest[i % nc], it.w);
            heights[i / nc] = @max(heights[i / nc], it.h);
        }
        var used: f64 = spec.gap * @as(f64, @floatFromInt(nc - 1));
        var shares: f64 = 0;
        for (spec.tracks, widths, widest) |t, *w, wide| switch (t) {
            .fixed => |v| {
                w.* = v;
                used += v;
            },
            .auto => {
                w.* = wide;
                used += wide;
            },
            .fr => |f| shares += f,
        };
        const left = if (spec.width) |total| total - used else -1;
        for (spec.tracks, widths, widest) |t, *w, wide| switch (t) {
            .fr => |f| w.* = if (left >= 0) left * f / shares else wide,
            else => {},
        };
        const fa = design_mod.Flow.fraction(alignment);
        const fc = design_mod.Flow.fraction(cross);
        var y: f64 = at[1];
        var x: f64 = at[0];
        for (items, 0..) |it, i| {
            const col = i % nc;
            if (col == 0) {
                x = at[0];
                if (i > 0) y += heights[i / nc - 1] + spec.row_gap;
            }
            const target: [2]f64 = .{
                it.base[0] + x + fa * (widths[col] - it.w),
                it.base[1] + y + fc * (heights[i / nc] - it.h),
            };
            it.slot.* = .{ .target = target, .delta = .{ target[0] - it.left, target[1] - it.top }, .placed = true };
            x += widths[col] + spec.gap;
        }
    }

    /// Everything cached for the layers inside group `gi` (and its frame).
    const Saved = struct {
        frame: ?Frame,
        states: []State,
        resolved: []Resolved,
        instances: []?[]Resolved,
        frames: []?Frame,
        group_iters: []?[]Frame,
        partial: []?[]Resolved,
        partial_done: []usize,
        flow: ?[]const []const FlowMove,
        flows: []?[]const []const FlowMove,
    };

    fn saveGroup(ctx: *Ctx, gi: usize) Allocator.Error!Saved {
        const a = gi + 1;
        const b = ctx.d.layers[gi].end;
        return .{
            .frame = ctx.frames[gi],
            .states = try ctx.arena.dupe(State, ctx.states[a..b]),
            .resolved = try ctx.arena.dupe(Resolved, ctx.resolved[a..b]),
            .instances = try ctx.arena.dupe(?[]Resolved, ctx.instances[a..b]),
            .frames = try ctx.arena.dupe(?Frame, ctx.frames[a..b]),
            .group_iters = try ctx.arena.dupe(?[]Frame, ctx.group_iters[a..b]),
            .partial = try ctx.arena.dupe(?[]Resolved, ctx.partial[a..b]),
            .partial_done = try ctx.arena.dupe(usize, ctx.partial_done[a..b]),
            .flow = ctx.flows[gi],
            .flows = try ctx.arena.dupe(?[]const []const FlowMove, ctx.flows[a..b]),
        };
    }

    fn restoreGroup(ctx: *Ctx, gi: usize, s: *const Saved) void {
        ctx.touch();
        const a = gi + 1;
        ctx.frames[gi] = s.frame;
        @memcpy(ctx.states[a..][0..s.states.len], s.states);
        @memcpy(ctx.resolved[a..][0..s.resolved.len], s.resolved);
        @memcpy(ctx.instances[a..][0..s.instances.len], s.instances);
        @memcpy(ctx.frames[a..][0..s.frames.len], s.frames);
        @memcpy(ctx.group_iters[a..][0..s.group_iters.len], s.group_iters);
        @memcpy(ctx.partial[a..][0..s.partial.len], s.partial);
        @memcpy(ctx.partial_done[a..][0..s.partial_done.len], s.partial_done);
        ctx.flows[gi] = s.flow;
        @memcpy(ctx.flows[a..][0..s.flows.len], s.flows);
    }

    /// Forgets what was evaluated inside group `gi`.
    fn touch(ctx: *Ctx) void {
        ctx.gen +%= 1;
    }

    fn resetGroup(ctx: *Ctx, gi: usize) void {
        ctx.touch();
        const a = gi + 1;
        const b = ctx.d.layers[gi].end;
        @memset(ctx.states[a..b], .todo);
        @memset(ctx.instances[a..b], null);
        @memset(ctx.frames[a..b], null);
        @memset(ctx.group_iters[a..b], null);
        @memset(ctx.partial[a..b], null);
        @memset(ctx.flows[a..b], null);
    }

    /// Makes iteration `k` of repeated group `gi` the current one.
    fn enterIteration(ctx: *Ctx, gi: usize, k: usize) void {
        ctx.touch();
        ctx.frames[gi] = ctx.group_iters[gi].?[k];
        ctx.flows[gi] = null;
        ctx.resetGroup(gi);
    }

    fn leaveIteration(ctx: *Ctx, gi: usize) void {
        ctx.touch();
        ctx.frames[gi] = null;
        ctx.flows[gi] = null;
        ctx.resetGroup(gi);
    }

    fn constValue(ptr: *anyopaque, index: usize) expr.EvalError!Value {
        const ctx: *Ctx = @ptrCast(@alignCast(ptr));
        const k = &ctx.d.consts[index];
        if (k.value) |v| return v;
        if (!k.reads_layers) if (ctx.consts[index]) |v| return v;
        if (k.reads_layers) {
            const m = ctx.const_memo[index];
            if (m.gen == ctx.gen and m.current == ctx.current and m.valid) return m.value;
        }
        const gen0 = ctx.gen;
        const saved = ctx.locals;
        ctx.locals = &.{};
        defer ctx.locals = saved;
        var e = ctx.newEnv();
        const v = ctx.eval(&e, null, k.prop) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Failed => return error.Eval,
        };
        if (!k.reads_layers) ctx.consts[index] = v;
        // Only when the evaluation changed nothing it could have read.
        if (k.reads_layers and ctx.gen == gen0) ctx.const_memo[index] = .{ .gen = gen0, .current = ctx.current, .value = v, .valid = true };
        return v;
    }

    /// Evaluates a design function with its arguments as the only loop names.
    fn callUser(ptr: *anyopaque, index: usize, args: []const Value) expr.EvalError!Value {
        const ctx: *Ctx = @ptrCast(@alignCast(ptr));
        const f = &ctx.d.functions[index];
        const locals = try ctx.arena.alloc(Local, args.len);
        for (locals, f.args, args) |*lv, a, v| lv.* = .{ .name = a.name, .value = v };
        const saved = ctx.locals;
        ctx.locals = locals;
        defer ctx.locals = saved;
        var e = ctx.newEnv();
        try ctx.probeAt(&e, f.pos);
        return e.eval(f.body) catch |err| {
            // Report inside the function, where the expression is.
            if (ctx.evalFailed(err, &e, null, f.pos) == error.OutOfMemory) return error.OutOfMemory;
            return error.Eval;
        };
    }

    fn avgColor(ptr: *anyopaque, path: []const u8) expr.EvalError!Color {
        const ctx: *Ctx = @ptrCast(@alignCast(ptr));
        const layer: ?*const Layer = if (ctx.current) |i| &ctx.d.layers[i] else null;
        const img = ctx.loadImage(layer, path, null) catch |e| switch (e) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Failed => return error.Eval,
        };
        if (img) |i| return i.average();
        return .{ .r = 40000, .g = 40000, .b = 40000, .a = 65535 };
    }

    /// True when the image at `raw_path` is not in the project (an empty
    /// path counts as missing). Other problems are left to `loadImage`.
    fn imageMissing(ctx: *Ctx, raw_path: []const u8) Allocator.Error!bool {
        if (raw_path.len == 0) return true;
        const path = (try project.normalize(ctx.arena, raw_path)) orelse return false;
        return (try ctx.assets.image(path)) == .missing;
    }

    /// An SVG image drawn for a `w` x `h` bitmap pixel area; null for
    /// other images (draw those as they are).
    fn svgAt(ctx: *Ctx, raw_path: []const u8, w: f32, h: f32) Allocator.Error!?*raster.Image {
        const path = (try project.normalize(ctx.arena, raw_path)) orelse return null;
        return ctx.assets.sized(path, w, h);
    }

    /// The picture an image layer draws: `img` itself, or an image made
    /// for it that the caller frees when `owned` (`Assets.freeImage`).
    const Picture = struct { img: *raster.Image, owned: bool = false };

    /// The picture an image layer draws into a dw x dh rectangle: an SVG
    /// drawn at that size (tinted when `tinted`), then the part `source`
    /// names (of an SVG only that part is drawn, at dw x dh) and mirrored
    /// by `flip`. `img` is the picture at its own size. Parts and mirrored
    /// pictures are kept with the assets when `keep` (a vector scene
    /// points at them), else made for this one drawing.
    fn picture(ctx: *Ctx, r: *const Resolved, img: *raster.Image, dw: f32, dh: f32, tinted: bool, keep: bool) Allocator.Error!Picture {
        const iw: f32 = @floatFromInt(img.w);
        const ih: f32 = @floatFromInt(img.h);
        const path = (try project.normalize(ctx.arena, r.src)) orelse r.src;
        var hex: ?[7]u8 = null;
        if (tinted) {
            const t = r.tint.?;
            var buf: [7]u8 = undefined;
            _ = std.fmt.bufPrint(&buf, "#{X:0>2}{X:0>2}{X:0>2}", .{ t.r >> 8, t.g >> 8, t.b >> 8 }) catch unreachable;
            hex = buf;
        }
        const src = r.source orelse {
            const base = (try ctx.assets.sizedTinted(path, dw, dh, hex)) orelse img;
            if (r.flip == .none) return .{ .img = base };
            return .{ .img = try ctx.assets.picturePart(path, base, .{ 0, 0, base.w, base.h }, r.flip, keep), .owned = !keep };
        };
        if (try ctx.assets.svgPart(path, src, dw, dh, hex, keep)) |part| {
            if (r.flip == .none) return .{ .img = part, .owned = !keep };
            const flipped = try ctx.assets.picturePart(path, part, .{ 0, 0, part.w, part.h }, r.flip, keep);
            if (!keep) ctx.assets.freeImage(part);
            return .{ .img = flipped, .owned = !keep };
        }
        // A bitmap (or an SVG that cannot be drawn so): the part of the
        // picture at its own size.
        const x0 = std.math.clamp(@round(src[0]), 0, iw - 1);
        const y0 = std.math.clamp(@round(src[1]), 0, ih - 1);
        const x1 = std.math.clamp(@round(src[0] + src[2]), x0 + 1, iw);
        const y1 = std.math.clamp(@round(src[1] + src[3]), y0 + 1, ih);
        return .{ .img = try ctx.assets.picturePart(path, img, .{ @intFromFloat(x0), @intFromFloat(y0), @intFromFloat(x1 - x0), @intFromFloat(y1 - y0) }, r.flip, keep), .owned = !keep };
    }

    /// Loads an image for a layer. Returns null for a placeholder (preview).
    fn loadImage(ctx: *Ctx, layer: ?*const Layer, raw_path: []const u8, pos: ?u32) Failed!?*raster.Image {
        const where = if (pos) |p| p else if (layer) |l| l.pos else null;
        const lid = if (layer) |l| l.id else "?";
        const path = (try project.normalize(ctx.arena, raw_path)) orelse {
            try ctx.report(.err, 1203, where, null, try std.fmt.allocPrint(ctx.arena, "layer '{s}': path '{s}' is outside the project", .{ lid, raw_path }), "paths are relative to the project folder");
            return error.Failed;
        };
        switch (try ctx.assets.image(path)) {
            .ok => |img| return img,
            .missing => {
                if (ctx.opts.dry and project.isUrl(path)) return null;
                const sev: diag.Severity = if (ctx.opts.preview) .warning else .err;
                const hint: ?[]const u8 = if (project.isUrl(path)) "the image could not be downloaded; add it to the project and use a project path" else null;
                try ctx.report(sev, 4001, where, null, try std.fmt.allocPrint(ctx.arena, "layer '{s}': image '{s}' not found", .{ lid, path }), hint);
                if (ctx.opts.preview) return null;
                return error.Failed;
            },
            .bad => |msg| {
                try ctx.report(.err, 4002, where, null, try std.fmt.allocPrint(ctx.arena, "layer '{s}': '{s}': {s}", .{ lid, path, msg }), null);
                if (ctx.opts.preview) return null;
                return error.Failed;
            },
        }
    }

    // ---------------------------------------------------------- resolution

    /// Resolves a non-repeated layer once per card.
    fn resolve(ctx: *Ctx, li: usize) Failed!*Resolved {
        switch (ctx.states[li]) {
            .done => return &ctx.resolved[li],
            .failed => return error.Failed,
            .busy => {
                const from = if (ctx.current) |i| ctx.d.layers[i].id else "?";
                const l = &ctx.d.layers[li];
                try ctx.report(.err, 3004, l.pos, null, try std.fmt.allocPrint(ctx.arena, "reference cycle: layer '{s}' and layer '{s}' depend on each other", .{ l.id, from }), "follow the @references between these layers and break one");
                return error.Failed;
            },
            .todo => {},
        }
        try ctx.ensureFlows(li);
        if (ctx.states[li] == .done) return &ctx.resolved[li];
        const outer = try ctx.outerLocals(li);
        ctx.touch();
        ctx.states[li] = .busy;
        const saved_locals = ctx.locals;
        const saved_current = ctx.current;
        ctx.locals = outer;
        ctx.current = li;
        defer {
            ctx.locals = saved_locals;
            ctx.current = saved_current;
        }
        ctx.evalLayer(&ctx.d.layers[li], &ctx.resolved[li]) catch |e| {
            ctx.touch();
            ctx.states[li] = .failed;
            return e;
        };
        ctx.touch();
        ctx.states[li] = .done;
        return &ctx.resolved[li];
    }

    /// The colors and positions of a gradient for this card.
    fn evalGradient(ctx: *Ctx, e: *expr.Env, l: *const Layer, g: design_mod.Gradient) Failed!ResolvedGradient {
        const stops = try ctx.arena.alloc(raster.GradientStop, g.stops.len);
        const n: f32 = @floatFromInt(g.stops.len - 1);
        for (g.stops, stops, 0..) |st, *o, i| {
            const col = (try ctx.eval(e, l, st.color)).color;
            const at: f32 = if (st.at) |p| @floatCast(std.math.clamp(try ctx.num(e, l, p), 0, 1)) else @as(f32, @floatFromInt(i)) / n;
            o.* = .{ .at = at, .color = raster.paint(col, 1) };
        }
        std.mem.sort(raster.GradientStop, stops, {}, struct {
            fn lt(_: void, a: raster.GradientStop, b: raster.GradientStop) bool {
                return a.at < b.at;
            }
        }.lt);
        return .{ .kind = g.kind, .angle = if (g.angle) |p| try ctx.num(e, l, p) else 0, .stops = stops };
    }

    fn evalLayer(ctx: *Ctx, l: *const Layer, r: *Resolved) Failed!void {
        var e = ctx.newEnv();
        r.* = .{};
        if (l.visible) |p| r.visible = (try ctx.eval(&e, l, p)).bool;
        if (l.opacity) |p| r.opacity = std.math.clamp(try ctx.num(&e, l, p), 0, 1);
        if (l.rotate) |p| r.rotate = @mod(try ctx.num(&e, l, p), 360);
        r.anchor = try ctx.enumValue(design_mod.Anchor, &e, l, l.anchor_expr, l.anchor, "anchor");
        if (r.anchor.isBaseline() and l.kind != .text) {
            try ctx.report(.err, 3109, l.anchor_expr.?.pos, null, try ctx.layerMsg(l, "baseline anchors only apply to text layers", .{}), null);
            return error.Failed;
        }
        r.alignment = try ctx.enumValue(design_mod.Align, &e, l, l.align_expr, l.alignment, "align");
        r.fit = try ctx.enumValue(design_mod.Fit, &e, l, l.fit_expr, l.fit, "fit");
        r.smoothing = try ctx.enumValue(design_mod.Smoothing, &e, l, l.smoothing_expr, l.smoothing, "smoothing");
        r.flip = try ctx.enumValue(design_mod.Flip, &e, l, l.flip_expr, l.flip, "flip");
        const fx = r.anchor.fx();
        const fy = r.anchor.fy();
        switch (l.kind) {
            .group => {
                // Bounds: the union of the visible children (and their
                // repeat iterations).
                const gi = ctx.indexOf(l);
                var b = [4]f64{ std.math.inf(f64), std.math.inf(f64), -std.math.inf(f64), -std.math.inf(f64) };
                var ci = gi + 1;
                while (ci < l.end) : (ci += 1) {
                    const child = &ctx.d.layers[ci];
                    if (child.parent != gi) continue;
                    const list: []const Resolved = if (child.repeat != null) try ctx.repeatInstances(ci) else (try ctx.resolve(ci))[0..1];
                    for (list) |*cr| {
                        // An empty group has no bounds to add.
                        if (!cr.visible or (child.kind == .group and cr.w == 0 and cr.h == 0)) continue;
                        b[0] = @min(b[0], cr.left);
                        b[1] = @min(b[1], cr.top);
                        b[2] = @max(b[2], cr.left + cr.w);
                        b[3] = @max(b[3], cr.top + cr.h);
                    }
                }
                if (b[0] <= b[2]) {
                    r.left = b[0];
                    r.top = b[1];
                    r.w = b[2] - b[0];
                    r.h = b[3] - b[1];
                }
                r.pivot = .{ r.left + r.w / 2, r.top + r.h / 2 };
            },
            .rect, .ellipse, .image => try ctx.evalBox(&e, l, r),
            .qr, .barcode => try ctx.evalBarcode(&e, l, r),
            .path => try ctx.evalPath(&e, l, r),
            .polygon => if (l.shape) |shape| {
                try ctx.evalBox(&e, l, r);
                r.points = try ctx.shapePoints(&e, l, shape, r);
                if (l.fill) |p| r.fill = (try ctx.eval(&e, l, p)).color;
            } else {
                var bounds: [4]f64 = .{ std.math.inf(f64), std.math.inf(f64), -std.math.inf(f64), -std.math.inf(f64) };
                const pts = try ctx.polygonPoints(&e, l, &bounds);
                const minx, const miny, const maxx, const maxy = bounds;
                r.points = pts;
                if (pts.len > 0) {
                    r.left = minx;
                    r.top = miny;
                    r.w = maxx - minx;
                    r.h = maxy - miny;
                }
                r.pivot = .{ r.left + r.w / 2, r.top + r.h / 2 };
                if (l.fill) |p| r.fill = (try ctx.eval(&e, l, p)).color;
            },
            .text => {
                r.text = try ctx.tmpl(&e, l, ctx.textOf(l));
                if (l.size) |p| r.size = try ctx.num(&e, l, p);
                if (l.color) |p| r.color = (try ctx.eval(&e, l, p)).color;
                if (l.wrap) |p| r.wrap = try ctx.num(&e, l, p);
                if (l.line_spacing) |p| r.line_spacing = try ctx.num(&e, l, p);
                // Letter spacing stays within -1 to 10 ems.
                if (l.tracking) |p| r.tracking = std.math.clamp(try ctx.num(&e, l, p), -1, 10);
                if (l.max_lines) |p| r.max_lines = try ctx.num(&e, l, p);
                r.at[0] = try ctx.num(&e, l, l.at.?.x);
                r.at[1] = try ctx.num(&e, l, l.at.?.y);
                if (r.size <= 0) {
                    try ctx.report(.err, 3101, l.size.?.pos, null, try ctx.layerMsg(l, "font size must be above 0, got {d}", .{r.size}), null);
                    return error.Failed;
                }
                r.font = try ctx.fontFor(l);
                var base: u8 = 0;
                if (l.bold) |p| if ((try ctx.eval(&e, l, p)).bool) {
                    base |= text.bold;
                };
                if (l.italic) |p| if ((try ctx.eval(&e, l, p)).bool) {
                    base |= text.italic;
                };
                if (l.markup or base != 0) try ctx.evalStyled(&e, l, r, base);
                if (!l.markup and std.mem.indexOf(u8, r.text, "{icon:") != null) try ctx.report(.warning, 3209, l.text.?.pos, null, try ctx.layerMsg(l, "the text has {{icon:...}} but the layer has no \"markup\": true; it is shown as text", .{}), "add \"markup\": true to the layer");
                const ltext = if (r.rich) |rich| rich.base else r.text;
                const max_lines: ?usize = if (r.max_lines) |m| @intFromFloat(@max(1, @floor(m))) else null;
                var opts: text.Options = .{
                    .size = @floatCast(r.size),
                    .wrap = if (r.wrap) |w| @floatCast(@max(1, w)) else null,
                    .line_spacing = @floatCast(r.line_spacing),
                    .max_lines = max_lines,
                    .justify = r.alignment == .justify,
                    .rich = r.rich,
                    .tracking = @floatCast(r.tracking),
                };
                var lay = try text.layout(ctx.arena, r.font.?, ltext, opts);
                // Auto-shrink: largest size (in 0.5 px steps) whose block fits.
                const max_w: ?f64 = if (l.max_width) |p| try ctx.num(&e, l, p) else null;
                const max_h: ?f64 = if (l.max_height) |p| try ctx.num(&e, l, p) else null;
                // Squeezing: glyphs may get as narrow as this before the size shrinks.
                const squeeze: f64 = if (l.min_squeeze) |p| std.math.clamp(try ctx.num(&e, l, p), 0.05, 1) else 1;
                if (max_w != null or max_h != null) {
                    const fits = struct {
                        fn f(x: text.Layout, mw: ?f64, mh: ?f64, sq: f64) bool {
                            return (mw == null or x.block_w * sq <= mw.? + 0.01) and (mh == null or x.block_h <= mh.? + 0.01);
                        }
                    }.f;
                    if (!fits(lay, max_w, max_h, squeeze)) {
                        const min_size = if (l.min_size) |p| @max(1, try ctx.num(&e, l, p)) else @min(r.size, 8);
                        var lo: f64 = @floor(@min(min_size, r.size) * 2);
                        var hi: f64 = @floor(r.size * 2);
                        var best: ?text.Layout = null;
                        var best_size: f64 = lo / 2;
                        while (lo <= hi) {
                            const mid = @floor((lo + hi) / 2);
                            opts.size = @floatCast(mid / 2);
                            const t = try text.layout(ctx.arena, r.font.?, ltext, opts);
                            if (fits(t, max_w, max_h, squeeze)) {
                                best = t;
                                best_size = mid / 2;
                                lo = mid + 1;
                            } else hi = mid - 1;
                        }
                        if (best) |b| {
                            lay = b;
                        } else {
                            opts.size = @floatCast(best_size);
                            lay = try text.layout(ctx.arena, r.font.?, ltext, opts);
                            try ctx.report(.warning, 3203, l.pos, null, try ctx.layerMsg(l, "the text does not fit even at min_size {d}", .{best_size}), "allow a smaller min_size, a larger box or shorter text");
                        }
                        r.size = best_size;
                    }
                }
                if (l.shrink_group) |name| if (!ctx.measuring) {
                    const m = try ctx.shrinkMin(name);
                    if (m < r.size - 0.001) {
                        opts.size = @floatCast(m);
                        lay = try text.layout(ctx.arena, r.font.?, ltext, opts);
                        r.size = m;
                    }
                };
                if (max_w) |mw| if (squeeze < 1 and lay.block_w > mw) {
                    lay.xscale = @floatCast(@max(squeeze, mw / lay.block_w));
                };
                r.layout = lay;
                if (lay.truncated) try ctx.report(.warning, 3201, l.max_lines.?.pos, null, try ctx.layerMsg(l, "text was cut to {d} line(s)", .{max_lines.?}), null);
                if (lay.missing_glyphs) try ctx.report(.warning, 4003, l.text.?.pos, null, try ctx.layerMsg(l, "neither the font nor the bundled fallback fonts have glyphs for some characters; they are drawn as boxes", .{}), null);
                r.w = lay.block_w * lay.xscale;
                r.h = lay.block_h;
                r.left = r.at[0] - fx * r.w;
                r.top = if (r.anchor.isBaseline()) r.at[1] - lay.ascent else r.at[1] - fy * r.h;
                r.pivot = r.at;
            },
        }
        if (l.stroke) |s| {
            var dash: []f32 = &.{};
            if (s.dash.len > 0) {
                dash = try ctx.arena.alloc(f32, s.dash.len);
                for (s.dash, dash) |p, *d| d.* = @floatCast(@max(0, try ctx.num(&e, l, p)));
            }
            r.stroke = .{
                .color = (try ctx.eval(&e, l, s.color)).color,
                .width = @max(0, try ctx.num(&e, l, s.width)),
                .dash = dash,
            };
            if (s.gradient) |g| r.stroke_gradient = try ctx.evalGradient(&e, l, g);
        }
        if (l.arc) |a| r.arc = .{ try ctx.num(&e, l, a.start), try ctx.num(&e, l, a.end) };
        if (l.gradient) |g| r.gradient = try ctx.evalGradient(&e, l, g);
        if (l.clip.len > 0) {
            const pts = try ctx.arena.alloc([2]f32, l.clip.len);
            for (l.clip, pts) |p, *q| q.* = .{ @floatCast(try ctx.num(&e, l, p.x)), @floatCast(try ctx.num(&e, l, p.y)) };
            r.clip = pts;
        }
        if (l.kind == .image) if (l.radius) |p| {
            r.radius = @max(0, try ctx.num(&e, l, p));
        };
        if (l.kind == .image) if (l.tint) |p| {
            r.tint = (try ctx.eval(&e, l, p)).color;
            if (l.tint_strength) |sp| r.tint_strength = std.math.clamp(try ctx.num(&e, l, sp), 0, 1);
            if (r.image != null) if (try project.normalize(ctx.arena, r.src)) |path| {
                r.tint_svg = ctx.assets.isSvg(path) and svgread.hasCurrentColor(ctx.assets.vfs.read(path) orelse "");
            };
        };
        if (l.kind != .group) {
            // Inside translated groups: from the group's frame to the canvas;
            // then to its place in a row or column.
            const li = ctx.indexOf(l);
            var off = try ctx.offsetOf(li);
            const fs = try ctx.flowShift(li, .{ r.left + off[0], r.top + off[1] });
            off = .{ off[0] + fs[0], off[1] + fs[1] };
            if (off[0] != 0 or off[1] != 0) {
                r.left += off[0];
                r.top += off[1];
                r.box[0] += off[0];
                r.box[1] += off[1];
                r.at[0] += off[0];
                r.at[1] += off[1];
                r.pivot[0] += off[0];
                r.pivot[1] += off[1];
                if (r.points.len > 0) {
                    const pts = try ctx.arena.alloc([2]f32, r.points.len);
                    for (r.points, pts) |p, *q| q.* = .{ p[0] + @as(f32, @floatCast(off[0])), p[1] + @as(f32, @floatCast(off[1])) };
                    r.points = pts;
                }
                if (r.clip.len > 0) {
                    const pts = try ctx.arena.alloc([2]f32, r.clip.len);
                    for (r.clip, pts) |p, *q| q.* = .{ p[0] + @as(f32, @floatCast(off[0])), p[1] + @as(f32, @floatCast(off[1])) };
                    r.clip = pts;
                }
                if (r.path.cmds.len > 0) r.path = try mapPath(ctx.arena, r.path, .{ 1, 1 }, .{ @floatCast(off[0]), @floatCast(off[1]) });
            }
        }
    }

    /// The smallest size any text of `shrink_group` `name` needs, over all
    /// their iterations (each measured on its own first).
    fn shrinkMin(ctx: *Ctx, name: []const u8) Failed!f64 {
        if (ctx.shrink.get(name)) |m| return m;
        // A member read while the group is measured gets its own size.
        if (ctx.shrink_busy.contains(name)) return std.math.inf(f64);
        try ctx.shrink_busy.put(ctx.arena, name, {});
        defer _ = ctx.shrink_busy.remove(name);
        const saved = ctx.measuring;
        ctx.measuring = true;
        defer ctx.measuring = saved;
        var m: f64 = std.math.inf(f64);
        for (ctx.d.layers, 0..) |*l, li| {
            const g = l.shrink_group orelse continue;
            if (!std.mem.eql(u8, g, name)) continue;
            ctx.measure(li, &m, 0) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                error.Failed => {},
            };
        }
        try ctx.shrink.put(ctx.arena, name, m);
        return m;
    }

    /// Lowers `m` to the size of every visible iteration of text layer `li`,
    /// going through every iteration of the repeated groups around it
    /// (from `level` on, outermost first).
    fn measure(ctx: *Ctx, li: usize, m: *f64, level: usize) Failed!void {
        const l = &ctx.d.layers[li];
        var chain: [16]usize = undefined;
        var n: usize = 0;
        var p = l.parent;
        while (p) |gi| : (p = ctx.d.layers[gi].parent) {
            if (ctx.d.layers[gi].repeat == null) continue;
            std.mem.copyBackwards(usize, chain[1 .. n + 1], chain[0..n]);
            chain[0] = gi;
            n += 1;
        }
        if (level < n) {
            const g = chain[level];
            const iters = ctx.group_iters[g] orelse blk: {
                _ = try ctx.repeatInstances(g);
                break :blk ctx.group_iters[g] orelse return error.Failed;
            };
            var saved = try ctx.saveGroup(g);
            defer ctx.restoreGroup(g, &saved);
            for (0..iters.len) |k| {
                ctx.enterIteration(g, k);
                ctx.measure(li, m, level + 1) catch |err| switch (err) {
                    error.OutOfMemory => return error.OutOfMemory,
                    error.Failed => {},
                };
            }
            return;
        }
        try ctx.ensureFlows(li);
        if (l.repeat != null) {
            for (try ctx.evalRepeat(li)) |r| if (r.visible) {
                m.* = @min(m.*, r.size);
            };
            return;
        }
        const saved_locals = ctx.locals;
        const saved_current = ctx.current;
        ctx.locals = try ctx.outerLocals(li);
        ctx.current = li;
        defer {
            ctx.locals = saved_locals;
            ctx.current = saved_current;
        }
        var r: Resolved = .{};
        try ctx.evalLayer(l, &r);
        if (r.visible) m.* = @min(m.*, r.size);
    }

    /// A path layer: its data for this card [3115], placed in its box by
    /// `fit` (or in canvas coordinates without a box), and its fill.
    fn evalPath(ctx: *Ctx, e: *expr.Env, l: *const Layer, r: *Resolved) Failed!void {
        const src = l.d_path orelse blk: {
            const tm = l.d orelse return error.Failed;
            const s = try ctx.tmpl(e, l, tm);
            switch (try pathdata.parse(ctx.arena, s)) {
                .ok => |p| break :blk p,
                .err => |x| {
                    try ctx.report(.err, 3115, tm.pos, null, try ctx.layerMsg(l, "d is not valid path data at byte {d}: {s}", .{ x.at, x.msg }), "check the values put into the {…} holes of d");
                    return error.Failed;
                },
            }
        };
        if (l.fill) |p| r.fill = (try ctx.eval(e, l, p)).color;
        const evenodd = try ctx.enumValue(design_mod.FillRule, e, l, l.fill_rule_expr, l.fill_rule, "fill_rule") == .evenodd;
        const own = pathdata.bounds(src);
        if (l.box == null) {
            r.path = src;
            r.path.evenodd = evenodd;
            if (own) |b| {
                r.left = b[0];
                r.top = b[1];
                r.w = b[2];
                r.h = b[3];
            }
            r.pivot = .{ r.left + r.w / 2, r.top + r.h / 2 };
            return;
        }
        try ctx.evalBox(e, l, r);
        var frame: [4]f64 = if (own) |b| .{ b[0], b[1], b[2], b[3] } else .{ 0, 0, 0, 0 };
        if (l.view_box) |vb| {
            for (vb, 0..) |p, i| frame[i] = try ctx.num(e, l, p);
            if (!(frame[2] > 0 and frame[3] > 0)) {
                try ctx.report(.err, 3101, vb[2].pos, null, try ctx.layerMsg(l, "view_box size must be above 0, got {d} x {d}", .{ frame[2], frame[3] }), null);
                return error.Failed;
            }
        }
        const fit = try ctx.enumValue(design_mod.PathFit, e, l, l.path_fit_expr, l.path_fit, "fit");
        // A flat frame (a straight line) is scaled along its other side only.
        const kx: ?f64 = if (frame[2] > 1e-9) r.w / frame[2] else null;
        const ky: ?f64 = if (frame[3] > 1e-9) r.h / frame[3] else null;
        var sx: f64 = 1;
        var sy: f64 = 1;
        switch (fit) {
            .none => {},
            .fill => {
                sx = kx orelse ky orelse 1;
                sy = ky orelse kx orelse 1;
            },
            .contain, .cover => {
                const k = if (kx != null and ky != null)
                    (if (fit == .contain) @min(kx.?, ky.?) else @max(kx.?, ky.?))
                else
                    kx orelse ky orelse 1;
                sx = k;
                sy = k;
            },
        }
        // `none` puts the frame's top-left corner at the box's; the others centre it.
        const tx = if (fit == .none) r.left - frame[0] else r.left + (r.w - frame[2] * sx) / 2 - frame[0] * sx;
        const ty = if (fit == .none) r.top - frame[1] else r.top + (r.h - frame[3] * sy) / 2 - frame[1] * sy;
        r.path = try mapPath(ctx.arena, src, .{ @floatCast(sx), @floatCast(sy) }, .{ @floatCast(tx), @floatCast(ty) });
        r.path.evenodd = evenodd;
    }

    /// `box` with its anchor: rect, ellipse, image and shape polygons.
    fn evalBox(ctx: *Ctx, e: *expr.Env, l: *const Layer, r: *Resolved) Failed!void {
        const box = l.box orelse return error.Failed;
        const fx = r.anchor.fx();
        const fy = r.anchor.fy();
        r.box[0] = try ctx.num(e, l, box.x);
        r.box[1] = try ctx.num(e, l, box.y);
        if (box.w) |p| r.box[2] = try ctx.num(e, l, p);
        if (box.h) |p| r.box[3] = try ctx.num(e, l, p);
        if (l.kind == .image) {
            r.src = try ctx.tmpl(e, l, l.src.?);
            // A hidden image is not loaded, so a missing file is no error;
            // an optional one hides the layer when its file is missing.
            if (r.visible) {
                if (l.optional and try ctx.imageMissing(r.src)) {
                    r.visible = false;
                } else r.image = try ctx.loadImage(l, r.src, l.src.?.pos);
            }
            if (l.source) |src| {
                var sr: [4]f64 = undefined;
                for (src, &sr) |p, *o| o.* = try ctx.num(e, l, p);
                if (r.image) |img| {
                    // Cut to the picture.
                    const iw: f64 = @floatFromInt(img.w);
                    const ih: f64 = @floatFromInt(img.h);
                    const x0 = std.math.clamp(sr[0], 0, iw);
                    const y0 = std.math.clamp(sr[1], 0, ih);
                    const x1 = std.math.clamp(sr[0] + @max(0, sr[2]), 0, iw);
                    const y1 = std.math.clamp(sr[1] + @max(0, sr[3]), 0, ih);
                    if (!(x1 - x0 >= 0.5 and y1 - y0 >= 0.5)) {
                        try ctx.report(.warning, 3216, src[0].pos, null, try ctx.layerMsg(l, "the source {d} x {d} at ({d}, {d}) has nothing of the {d} x {d} picture; nothing is drawn", .{ sr[2], sr[3], sr[0], sr[1], img.w, img.h }), "x and y count from the picture's top-left corner, in its own pixels");
                        r.source = .{ 0, 0, 0, 0 };
                    } else r.source = .{ x0, y0, x1 - x0, y1 - y0 };
                }
            }
            const ratio: f64 = if (r.source) |sr| (if (sr[3] > 0) sr[2] / sr[3] else 1) else if (r.image) |img| @as(f64, @floatFromInt(img.w)) / @as(f64, @floatFromInt(img.h)) else 1;
            if (box.w == null) r.box[2] = r.box[3] * ratio;
            if (box.h == null) r.box[3] = r.box[2] / ratio;
        }
        if (r.box[2] < 0 or r.box[3] < 0) {
            const p = if (r.box[2] < 0) box.w.? else box.h.?;
            try ctx.report(.err, 3101, p.pos, null, try ctx.layerMsg(l, "negative size {d} x {d}", .{ r.box[2], r.box[3] }), null);
            return error.Failed;
        }
        r.w = r.box[2];
        r.h = r.box[3];
        r.left = r.box[0] - fx * r.w;
        r.top = r.box[1] - fy * r.h;
        r.pivot = .{ r.box[0], r.box[1] };
        if (l.kind == .rect or l.kind == .ellipse) {
            if (l.fill) |p| r.fill = (try ctx.eval(e, l, p)).color;
            if (l.radius) |p| r.radius = try ctx.num(e, l, p);
        }
    }

    /// A 1D code in pixels: bars in whole pixels, guard and bearer bars,
    /// then the label.
    fn paintLinear(ctx: *Ctx, target: *raster.Bitmap, r: *const Resolved, lf: f32, tf: f32, wf: f32, hf: f32, k: f32) Failed!void {
        const code = r.sym.?;
        if (r.fill.a > 0) raster.drawShape(target, .rect, lf, tf, wf, hf, 0, raster.paint(r.fill, 1), null);
        const ms: f32 = @floatCast(r.qr_module * ctx.k);
        const ox = @round(lf) + ms * @as(f32, @floatFromInt(r.qr_margin));
        const oy = @round(tf);
        const paint = raster.paint(r.color, 1);
        const bt: f32 = @round(@as(f32, @floatCast(r.bc_bearer)) * k);
        const bar_end: f32 = @round(@as(f32, @floatCast(r.bc_bar_h)) * k);
        const guard_end: f32 = @round(@as(f32, @floatCast(r.bc_guard_h)) * k);
        if (bt > 0) {
            raster.drawShape(target, .rect, @round(lf), oy, @round(wf), bt, 0, paint, null);
            raster.drawShape(target, .rect, @round(lf), oy + bar_end - bt, @round(wf), bt, 0, paint, null);
        }
        var x: usize = 0;
        while (x < code.w) {
            if (!code.get(x, 0)) {
                x += 1;
                continue;
            }
            const guard = guardAt(code, x);
            var end = x + 1;
            while (end < code.w and code.get(end, 0) and guardAt(code, end) == guard) end += 1;
            const y1 = if (guard) guard_end else bar_end - bt;
            raster.drawShape(target, .rect, ox + ms * @as(f32, @floatFromInt(x)), oy + bt, ms * @as(f32, @floatFromInt(end - x)), y1 - bt, 0, paint, null);
            x = end;
        }
        const lp = raster.paint(r.bc_label_color, 1);
        for (r.bc_labels) |lb| {
            try text.draw(ctx.gpa, target, lb.font, null, &lb.layout, @as(f32, @floatCast(lb.x)) * k, @as(f32, @floatCast(lb.y)) * k, .left, lp, null, k);
        }
    }

    /// A QR code or barcode layer: encodes the text and fits the symbol,
    /// whole pixels per module, in the middle of the box.
    fn evalBarcode(ctx: *Ctx, e: *expr.Env, l: *const Layer, r: *Resolved) Failed!void {
        try ctx.evalBox(e, l, r);
        r.text = try ctx.tmpl(e, l, l.text.?);
        if (l.color) |p| r.color = (try ctx.eval(e, l, p)).color;
        if (l.fill) |p| r.fill = (try ctx.eval(e, l, p)).color;
        if (l.eye_color) |p| r.qr_eye_color = (try ctx.eval(e, l, p)).color;
        r.qr_style = try ctx.enumValue(design_mod.QrStyle, e, l, l.qr_style_expr, l.qr_style, "style");
        r.qr_eye = try ctx.enumValue(design_mod.QrEye, e, l, l.qr_eye_expr, l.qr_eye, "eye");
        const qr_level = try ctx.enumValue(design_mod.QrLevel, e, l, l.qr_level_expr, l.qr_level, "level");
        const format: design_mod.BarcodeFormat = if (l.kind == .qr) .qr else try ctx.enumValue(design_mod.BarcodeFormat, e, l, l.format_expr, l.format, "format");
        const check: design_mod.BarcodeCheck = if (l.kind == .qr) .auto else try ctx.enumValue(design_mod.BarcodeCheck, e, l, l.check_expr, l.check, "check");
        const is_qr = format == .qr;
        const is_linear = format.isLinear();
        const margin: f64 = if (l.margin) |p| std.math.clamp(@floor(try ctx.num(e, l, p)), 0, 16) else @floatFromInt(format.quietZone());
        // A logo picture clears a fifth of the side unless `logo` says otherwise.
        const logo: f64 = if (!is_qr) 0 else if (l.logo) |p| std.math.clamp(try ctx.num(e, l, p), 0, 0.5) else if (l.logo_src != null) 0.2 else 0;
        if (is_qr) if (l.logo_src) |t| {
            r.src = try ctx.tmpl(e, l, t);
            if (r.src.len > 0) r.image = try ctx.loadImage(l, r.src, t.pos);
        };
        const logo_pos = if (l.logo) |p| p.pos else if (l.logo_src) |t| t.pos else l.pos;
        const level: qr_mod.Level = @enumFromInt(@intFromEnum(qr_level));
        const what: []const u8 = if (is_qr) "QR code" else "barcode";
        var prob: symbol.Problem = .{};
        const code = try ctx.arena.create(symbol.Symbol);
        const qr_mode: qr_mod.Mode = if (l.qr_mode_expr != null or l.qr_mode != null)
            @enumFromInt(@intFromEnum(try ctx.enumValue(design_mod.QrMode, e, l, l.qr_mode_expr, l.qr_mode orelse .auto, "mode")))
        else if (l.kind == .qr) .byte else .auto;
        const ecc_max: f64 = if (format == .aztec) 90 else 8;
        const ecc_default: u8 = if (format == .aztec) 23 else if (format == .pdf417) 255 else 0;
        const ecc_given: f64 = if (l.ecc) |p| @floor(try ctx.num(e, l, p)) else -1;
        // A negative value (an unset param, say) means the default.
        const ecc: u8 = if (ecc_given < 0) ecc_default else @intFromFloat(@min(ecc_given, ecc_max));
        code.* = barcode_mod.encode(ctx.arena, &prob, format, r.text, .{ .check = check, .level = level, .qr_mode = qr_mode, .ecc = ecc }) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Invalid => {
                try ctx.report(.err, prob.code, l.text.?.pos, null, try ctx.layerMsg(l, "{s}", .{prob.msg}), prob.hint);
                return error.Failed;
            },
        };
        if (code.note.len > 0) try ctx.report(.hint, 3213, l.text.?.pos, null, try ctx.layerMsg(l, "{s}", .{code.note}), null);
        const margin_modules: usize = @intFromFloat(margin);
        const margin_y: usize = if (is_linear) 0 else margin_modules;
        const modules_x: f64 = @floatFromInt(code.w + 2 * margin_modules);
        const modules_y: f64 = @floatFromInt(code.h + 2 * margin_y);
        const side = if (is_linear) r.w else @min(r.w, r.h);
        // Whole bitmap pixels per module keep the edges sharp.
        const fit_x = r.w * ctx.k / modules_x;
        const fit_y = if (is_linear) std.math.inf(f64) else r.h * ctx.k / modules_y;
        var px = @floor(@min(fit_x, fit_y));
        if (px < 1) {
            px = @min(fit_x, fit_y);
            try ctx.report(.warning, 3204, l.pos, null, try ctx.layerMsg(l, "a module of the {s} is smaller than one pixel ({d} modules in {d} px)", .{ what, if (is_linear) modules_x else modules_x, side }), "make the box larger or the text shorter");
        }
        const module = px / ctx.k;
        const total_w = module * modules_x;
        const total_h = if (is_linear) r.h else module * modules_y;
        const cx = r.left + r.w / 2;
        const cy = r.top + r.h / 2;
        r.left = @round((cx - total_w / 2) * ctx.k) / ctx.k;
        if (!is_linear) r.top = @round((cy - total_h / 2) * ctx.k) / ctx.k;
        r.w = total_w;
        r.h = total_h;
        r.sym = code;
        r.qr_module = module;
        r.qr_margin = margin_modules;
        r.qr_margin_y = margin_y;
        if (is_linear) try ctx.evalBarLabels(e, l, r, code, module);

        // The cleared middle for a logo: an odd number of modules so that it
        // sits in the centre, and clear of the corner squares.
        if (logo > 0) {
            const size: f64 = @floatFromInt(code.w);
            var n: usize = @intFromFloat(@round(logo * size));
            if (n % 2 == 0) n += 1;
            n = @min(n, code.w - 18);
            r.qr_logo = n;
            const nf: f64 = @floatFromInt(n);
            if (qr_level != .high) {
                try ctx.report(.warning, 3207, logo_pos, null, try ctx.layerMsg(l, "a logo hides modules, but the error correction level is {s}", .{@tagName(qr_level)}), "use level \"high\" (30 %) with a logo");
            } else if (nf * nf > 0.2 * size * size) {
                try ctx.report(.warning, 3207, logo_pos, null, try ctx.layerMsg(l, "the cleared middle covers {d} % of the code; 20 % is the usual limit", .{@round(100 * nf * nf / (size * size))}), "make \"logo\" smaller");
            }
        }

        // Standards: dark on light with enough contrast, modules big enough
        // to print. A transparent fill says nothing about the background.
        if (r.fill.a > 0) {
            const dark = bcolor.luminance(r.color);
            const light = bcolor.luminance(r.fill);
            if (dark > light) {
                try ctx.report(.warning, 3205, l.pos, null, try ctx.layerMsg(l, "the {s} is lighter than its background; many scanners reject inverted codes", .{what}), "use dark modules on a light fill");
            } else if (light - dark < 0.4) {
                try ctx.report(.warning, 3205, l.pos, null, try ctx.layerMsg(l, "the {s} has little contrast (luminance differs by {d} %, 40 % is the usual minimum)", .{ what, @round(100 * (light - dark)) }), "darken \"color\" or lighten \"fill\"");
            }
        }
        if (is_qr and r.fill.a > 0) if (r.qr_eye_color) |ec| {
            // Scanners find the code by its corner squares.
            if (bcolor.luminance(r.fill) - bcolor.luminance(ec) < 0.4) {
                try ctx.report(.warning, 3205, l.eye_color.?.pos, null, try ctx.layerMsg(l, "the corner squares of the QR code have little contrast against the fill; scanners find the code by them", .{}), "darken \"eye_color\"");
            }
        };
        if (ctx.dpi > 0) {
            const mm = module / ctx.dpi * 25.4;
            const min_mm: f64 = if (is_qr) 0.5 else 0.25;
            if (mm < min_mm) {
                try ctx.report(.warning, 3208, l.pos, null, try ctx.layerMsg(l, "a module of the {s} prints {d} mm wide at {d} dpi; {d} mm is the usual minimum", .{ what, @round(mm * 100) / 100, ctx.dpi, min_mm }), if (is_qr) "make the box larger, the text shorter or the level lower" else "make the box wider or the text shorter");
            }
        }
    }

    /// The human-readable text of a 1D code, and with it the heights of the
    /// bars: the label takes the bottom of the box.
    fn evalBarLabels(ctx: *Ctx, e: *expr.Env, l: *const Layer, r: *Resolved, code: *const symbol.Symbol, module: f64) Failed!void {
        r.bc_bar_h = r.h;
        r.bc_guard_h = r.h;
        if (code.bearer) r.bc_bearer = 5 * module;
        const want: bool = if (l.label) |p| (try ctx.eval(e, l, p)).bool else switch (code.format) {
            .ean13, .ean8, .upca, .itf14 => true,
            else => false,
        };
        if (!want) return;
        const own = if (l.label_text) |t| try ctx.tmpl(e, l, t) else null;
        const shown = own orelse code.normalized;
        if (shown.len == 0) return;
        const font = try ctx.fontFor(l);
        const explicit: ?f64 = if (l.size) |p| try ctx.num(e, l, p) else null;
        if (explicit) |sz| if (sz <= 0) {
            try ctx.report(.err, 3101, l.size.?.pos, null, try ctx.layerMsg(l, "font size must be above 0, got {d}", .{sz}), null);
            return error.Failed;
        };
        var size: f64 = explicit orelse std.math.clamp(module * 8, 6, r.h * 0.3);
        r.bc_label_color = if (l.label_color) |p| (try ctx.eval(e, l, p)).color else r.color;
        const bars_left = r.left + module * @as(f64, @floatFromInt(r.qr_margin));
        const bars_w = module * @as(f64, @floatFromInt(code.w));
        const groups: []const symbol.LabelGroup = if (own == null) code.groups else &.{};
        var labels: std.ArrayList(BarLabel) = .empty;

        // Plain text: shrink to the bars unless the size was asked for.
        if (groups.len == 0 and r.alignment != .justify) {
            var lay = try text.layout(ctx.arena, font, shown, .{ .size = @floatCast(size) });
            if (explicit == null and lay.block_w > bars_w) {
                size = @max(6, size * bars_w / lay.block_w);
                lay = try text.layout(ctx.arena, font, shown, .{ .size = @floatCast(size) });
            }
            if (lay.block_w > bars_w + 0.01) try ctx.report(.warning, 3214, l.pos, null, try ctx.layerMsg(l, "the label is {d} px wide, wider than the bars ({d} px)", .{ @round(lay.block_w), @round(bars_w) }), "use a smaller \"size\" or a wider box");
            const x: f64 = switch (r.alignment) {
                .left => bars_left,
                .right, .justify => bars_left + bars_w - lay.block_w,
                .center => bars_left + (bars_w - lay.block_w) / 2,
            };
            try labels.append(ctx.arena, .{ .layout = lay, .x = x, .y = 0, .font = font });
        } else {
            // Each character on its own, in a slot of the bars: the digits of
            // an EAN group under their bars, or spread over the whole code.
            const Slot = struct { text: []const u8, x0: f64, x1: f64 };
            var slots: std.ArrayList(Slot) = .empty;
            if (groups.len > 0) {
                for (groups) |g| {
                    const gx0 = bars_left + module * @as(f64, @floatFromInt(g.x0));
                    const gx1 = bars_left + module * @as(f64, @floatFromInt(g.x1));
                    const n: f64 = @floatFromInt(g.text.len);
                    for (0..g.text.len) |i| {
                        const fi: f64 = @floatFromInt(i);
                        try slots.append(ctx.arena, .{ .text = g.text[i .. i + 1], .x0 = gx0 + (gx1 - gx0) * fi / n, .x1 = gx0 + (gx1 - gx0) * (fi + 1) / n });
                    }
                }
            } else {
                const n: f64 = @floatFromInt(shown.len);
                for (0..shown.len) |i| {
                    const fi: f64 = @floatFromInt(i);
                    try slots.append(ctx.arena, .{ .text = shown[i .. i + 1], .x0 = bars_left + bars_w * fi / n, .x1 = bars_left + bars_w * (fi + 1) / n });
                }
            }
            for (slots.items) |sl| {
                const lay = try text.layout(ctx.arena, font, sl.text, .{ .size = @floatCast(size) });
                try labels.append(ctx.arena, .{ .layout = lay, .x = (sl.x0 + sl.x1) / 2 - lay.block_w / 2, .y = 0, .font = font });
            }
        }
        const text_h = labels.items[0].layout.block_h;
        const gap: f64 = if (l.label_gap) |p| @max(0, try ctx.num(e, l, p)) else size * 0.25;
        const zone = r.h - text_h - gap;
        if (zone < r.h * 0.25 or zone < 2 * r.bc_bearer + 1) {
            try ctx.report(.warning, 3214, l.pos, null, try ctx.layerMsg(l, "the box is {d} px high, too short for bars and a label of {d} px; the label is left out", .{ @round(r.h), @round(text_h + gap) }), "make the box higher or the label smaller");
            return;
        }
        for (labels.items) |*lb| lb.y = r.top + r.h - text_h;
        r.bc_labels = labels.items;
        r.bc_bar_h = zone;
        r.bc_guard_h = if (code.guards.len > 0 and groups.len > 0) r.h else zone;
    }

    /// Whether the module `x` of a 1D code is drawn with the guard height.
    fn guardAt(code: *const symbol.Symbol, x: usize) bool {
        for (code.guards) |g| if (x >= g[0] and x < g[1]) return true;
        return false;
    }

    /// Points of a preset shape filling the layer's box.
    fn shapePoints(ctx: *Ctx, e: *expr.Env, l: *const Layer, shape: design_mod.Shape, r: *const Resolved) Failed![]const [2]f32 {
        var unit: std.ArrayList([2]f64) = .empty;
        const a = ctx.arena;
        const count: f64 = if (shape.count) |p| @floor(try ctx.num(e, l, p)) else switch (shape.kind) {
            .star => 5,
            else => 6,
        };
        const inner_default: f64 = switch (shape.kind) {
            .star => 0.5,
            .arrow => 0.45,
            .cross => 0.34,
            .chevron => 0.4,
            else => 0,
        };
        const inner = std.math.clamp(if (shape.inner) |p| try ctx.num(e, l, p) else inner_default, 0.01, 1);
        // Shapes in a unit square (0..1), y down.
        switch (shape.kind) {
            .star, .polygon => {
                const n: usize = @intFromFloat(std.math.clamp(count, 3, 100));
                const steps = if (shape.kind == .star) n * 2 else n;
                for (0..steps) |i| {
                    const ang = (@as(f64, @floatFromInt(i)) / @as(f64, @floatFromInt(steps))) * 2 * std.math.pi - std.math.pi / 2.0;
                    const rad: f64 = if (shape.kind == .star and i % 2 == 1) 0.5 * inner else 0.5;
                    try unit.append(a, .{ 0.5 + rad * @cos(ang), 0.5 + rad * @sin(ang) });
                }
            },
            .triangle => try unit.appendSlice(a, &.{ .{ 0.5, 0 }, .{ 1, 1 }, .{ 0, 1 } }),
            .diamond => try unit.appendSlice(a, &.{ .{ 0.5, 0 }, .{ 1, 0.5 }, .{ 0.5, 1 }, .{ 0, 0.5 } }),
            .arrow => {
                // Pointing right; the head takes 40 % of the length.
                const t = inner / 2;
                try unit.appendSlice(a, &.{ .{ 0, 0.5 - t }, .{ 0.6, 0.5 - t }, .{ 0.6, 0 }, .{ 1, 0.5 }, .{ 0.6, 1 }, .{ 0.6, 0.5 + t }, .{ 0, 0.5 + t } });
            },
            .cross => {
                const t = inner / 2;
                try unit.appendSlice(a, &.{ .{ 0.5 - t, 0 }, .{ 0.5 + t, 0 }, .{ 0.5 + t, 0.5 - t }, .{ 1, 0.5 - t }, .{ 1, 0.5 + t }, .{ 0.5 + t, 0.5 + t }, .{ 0.5 + t, 1 }, .{ 0.5 - t, 1 }, .{ 0.5 - t, 0.5 + t }, .{ 0, 0.5 + t }, .{ 0, 0.5 - t }, .{ 0.5 - t, 0.5 - t } });
            },
            .chevron => {
                // Pointing right.
                const t = inner;
                try unit.appendSlice(a, &.{ .{ 0, 0 }, .{ t, 0 }, .{ 1, 0.5 }, .{ t, 1 }, .{ 0, 1 }, .{ 1 - t, 0.5 } });
            },
        }
        const pts = try a.alloc([2]f32, unit.items.len);
        for (unit.items, pts) |u, *p| p.* = .{ @floatCast(r.left + u[0] * r.w), @floatCast(r.top + u[1] * r.h) };
        return pts;
    }

    fn indexOf(ctx: *Ctx, l: *const Layer) usize {
        return (@intFromPtr(l) - @intFromPtr(ctx.d.layers.ptr)) / @sizeOf(Layer);
    }

    fn extendBounds(bounds: *[4]f64, x: f64, y: f64) void {
        bounds[0] = @min(bounds[0], x);
        bounds[1] = @min(bounds[1], y);
        bounds[2] = @max(bounds[2], x);
        bounds[3] = @max(bounds[3], y);
    }

    /// The points of a polygon layer: its fixed points and the runs made
    /// from a count or a list, in order.
    fn polygonPoints(ctx: *Ctx, env: *expr.Env, l: *const Layer, bounds: *[4]f64) Failed![]const [2]f32 {
        var out: std.ArrayList([2]f32) = .empty;
        for (l.points) |spec| switch (spec) {
            .fixed => |p| {
                const x = try ctx.num(env, l, p.x);
                const y = try ctx.num(env, l, p.y);
                try out.append(ctx.arena, .{ @floatCast(x), @floatCast(y) });
                extendBounds(bounds, x, y);
            },
            .run => |run| {
                var count: usize = 0;
                var list: []const []const Value = &.{};
                var pos: u32 = 0;
                if (run.count) |p| {
                    pos = p.pos;
                    const n = @floor(try ctx.num(env, l, p));
                    if (n > limitF(limits.iterations)) {
                        try ctx.report(.err, 5001, p.pos, null, try ctx.layerMsg(l, "point count {d} is above the limit of {d}", .{ n, limits.iterations }), null);
                        return error.Failed;
                    }
                    count = if (n > 0) @intFromFloat(n) else 0;
                } else if (run.each) |p| {
                    pos = p.pos;
                    list = (try ctx.eval(env, l, p)).list;
                    if (list.len > limits.iterations) {
                        try ctx.report(.err, 5001, p.pos, null, try ctx.layerMsg(l, "points over {d} items is above the limit of {d}", .{ list.len, limits.iterations }), null);
                        return error.Failed;
                    }
                    count = list.len;
                }
                const saved = ctx.locals;
                defer ctx.locals = saved;
                for (0..count) |i| {
                    const own = try ctx.arena.alloc(Local, if (run.item_name != null) 2 else 1);
                    own[0] = .{ .name = run.index_name, .value = .{ .number = @floatFromInt(i) } };
                    if (run.item_name) |name| own[1] = .{ .name = name, .value = expr.itemOf(run.each.?.node, list[i]) };
                    ctx.locals = try std.mem.concat(ctx.arena, Local, &.{ saved, own });
                    const x = try ctx.num(env, l, run.x);
                    const y = try ctx.num(env, l, run.y);
                    try out.append(ctx.arena, .{ @floatCast(x), @floatCast(y) });
                    extendBounds(bounds, x, y);
                }
            },
        };
        const min_points: usize = if (l.closed) 3 else 2;
        if (out.items.len < min_points) {
            try ctx.report(.err, 3110, l.pos, null, try ctx.layerMsg(l, "a {s} polygon needs at least {d} points, got {d}", .{ if (l.closed) "closed" else "open", min_points, out.items.len }), null);
            return error.Failed;
        }
        return out.items;
    }

    /// Evaluates every iteration of a repeated layer (once per card).
    fn repeatInstances(ctx: *Ctx, li: usize) Failed![]Resolved {
        if (ctx.instances[li]) |x| return x;
        if (ctx.states[li] == .todo) {
            try ctx.ensureFlows(li);
            if (ctx.instances[li]) |x| return x;
        }
        switch (ctx.states[li]) {
            .failed => return error.Failed,
            .busy => {
                const l = &ctx.d.layers[li];
                try ctx.report(.err, 3004, l.pos, null, try ctx.layerMsg(l, "the layer depends on itself through its group", .{}), null);
                return error.Failed;
            },
            else => {},
        }
        ctx.touch();
        ctx.states[li] = .busy;
        const out = ctx.evalRepeat(li) catch |e| {
            ctx.touch();
            ctx.states[li] = .failed;
            return e;
        };
        ctx.touch();
        ctx.states[li] = .done;
        ctx.instances[li] = out;
        return out;
    }

    fn evalRepeat(ctx: *Ctx, li: usize) Failed![]Resolved {
        const l = &ctx.d.layers[li];
        const rep = l.repeat.?;
        const outer = try ctx.outerLocals(li);
        const saved_locals = ctx.locals;
        const saved_current = ctx.current;
        const saved_partial = ctx.partial[li];
        const saved_done = ctx.partial_done[li];
        ctx.current = li;
        ctx.locals = outer;
        defer {
            ctx.locals = saved_locals;
            ctx.current = saved_current;
            ctx.partial[li] = saved_partial;
            ctx.partial_done[li] = saved_done;
        }
        var e = ctx.newEnv();
        var count: usize = 0;
        var list: []const []const Value = &.{};
        if (rep.count) |p| {
            const n = @floor(try ctx.num(&e, l, p));
            if (n > limitF(limits.iterations)) {
                try ctx.report(.err, 5001, p.pos, null, try ctx.layerMsg(l, "repeat count {d} is above the limit of {d}", .{ n, limits.iterations }), null);
                return error.Failed;
            }
            count = if (n > 0) @intFromFloat(n) else 0;
        } else if (rep.each) |p| {
            list = (try ctx.eval(&e, l, p)).list;
            if (list.len > limits.iterations) {
                try ctx.report(.err, 5001, p.pos, null, try ctx.layerMsg(l, "repeat over {d} items is above the limit of {d}", .{ list.len, limits.iterations }), null);
                return error.Failed;
            }
            count = list.len;
        }
        const grid: ?RepeatGrid = if (rep.grid) |g| try ctx.repeatGrid(&e, l, g, rep.count != null or rep.each != null, &count) else null;
        // Every iteration's loop names: the groups' around it, then its own.
        const all = try ctx.arena.alloc([]Local, count);
        for (0..count) |i| {
            var n_own: usize = if (rep.item_name != null) 2 else 1;
            if (grid) |g| n_own += if (g.cell) 3 else 2;
            const own = try ctx.arena.alloc(Local, n_own);
            own[0] = .{ .name = rep.index_name, .value = .{ .number = @floatFromInt(i) } };
            var k: usize = 1;
            if (rep.item_name) |name| {
                own[1] = .{ .name = name, .value = expr.itemOf(rep.each.?.node, list[i]) };
                k = 2;
            }
            if (grid) |g| {
                const c0 = i % g.columns;
                const r0 = i / g.columns;
                const col: f64 = @floatFromInt(if (g.right) g.columns - 1 - c0 else c0);
                const row: f64 = @floatFromInt(if (g.bottom) g.rows - 1 - r0 else r0);
                own[k] = .{ .name = "col", .value = .{ .number = col } };
                own[k + 1] = .{ .name = "row", .value = .{ .number = row } };
                if (g.cell) {
                    const cell = try ctx.arena.alloc(Value, 4);
                    cell[0] = .{ .number = col * (g.w + g.gap) };
                    cell[1] = .{ .number = row * (g.h + g.row_gap) };
                    cell[2] = .{ .number = g.w };
                    cell[3] = .{ .number = g.h };
                    own[k + 2] = .{ .name = "cell", .value = .{ .item = cell } };
                }
            }
            all[i] = try std.mem.concat(ctx.arena, Local, &.{ outer, own });
        }
        const out = try ctx.arena.alloc(Resolved, count);
        if (l.kind == .group) {
            // A repeated group: first every iteration's frame (so layers can
            // read other iterations), then the layers inside, once per iteration.
            const iters = try ctx.arena.alloc(Frame, count);
            for (iters, 0..) |*fr, i| {
                fr.* = .{ .locals = all[i][outer.len..], .index = i };
                if (l.translate) |t| fr.translate = try ctx.evalTranslate(li, t, all[i]);
                if (l.args.len > 0) fr.args = try ctx.evalArgs(li, all[i]);
            }
            ctx.group_iters[li] = iters;
            defer ctx.leaveIteration(li);
            for (0..count) |i| {
                ctx.enterIteration(li, i);
                ctx.locals = all[i];
                try ctx.evalLayer(l, &out[i]);
            }
            return out;
        }
        ctx.partial[li] = out;
        for (0..count) |i| {
            ctx.partial_done[li] = i;
            ctx.locals = all[i];
            try ctx.evalLayer(l, &out[i]);
        }
        return out;
    }

    /// A repeat grid's values for this card (`repeat.columns`). `count`:
    /// the iterations from count or each (`counted`), capped to the cells
    /// when rows are given [3215]; without them, columns x rows [3114].
    fn repeatGrid(ctx: *Ctx, e: *expr.Env, l: *const Layer, g: design_mod.RepeatGrid, counted: bool, count: *usize) Failed!RepeatGrid {
        const columns = try ctx.gridCount(e, l, g.columns, "columns");
        const rows: ?usize = if (g.rows) |p| try ctx.gridCount(e, l, p, "rows") else null;
        if (!counted) {
            const n = @as(f64, @floatFromInt(columns)) * @as(f64, @floatFromInt(rows.?));
            if (n > limitF(limits.iterations)) {
                try ctx.report(.err, 5001, g.columns.pos, null, try ctx.layerMsg(l, "repeat grid of {d} cells is above the limit of {d}", .{ n, limits.iterations }), null);
                return error.Failed;
            }
            count.* = columns * rows.?;
        } else if (rows) |r| {
            // Saturating: columns x rows can be above the usize of wasm32.
            const cells = columns *| r;
            if (count.* > cells) {
                try ctx.report(.warning, 3215, g.rows.?.pos, null, try ctx.layerMsg(l, "{d} iterations do not fit in {d} x {d} cells; the last {d} are left out", .{ count.*, columns, r, count.* - cells }), "add rows, or use fewer items");
                count.* = cells;
            }
        }
        const origin = try ctx.enumValue(design_mod.GridOrigin, e, l, g.origin_expr, g.origin, "repeat origin");
        var out: RepeatGrid = .{
            .columns = columns,
            .rows = rows orelse (count.* + columns - 1) / columns,
            .right = origin == .@"top-right" or origin == .@"bottom-right",
            .bottom = origin == .@"bottom-left" or origin == .@"bottom-right",
            .cell = g.cell,
        };
        if (g.cell) {
            out.w = try ctx.num(e, l, g.cell_w.?);
            out.h = try ctx.num(e, l, g.cell_h.?);
            if (g.gap) |p| out.gap = try ctx.num(e, l, p);
            out.row_gap = if (g.row_gap) |p| try ctx.num(e, l, p) else out.gap;
        }
        return out;
    }

    /// A repeat grid's columns or rows, or a grid layout's columns: a whole
    /// number from 1 [3114].
    fn gridCount(ctx: *Ctx, e: *expr.Env, l: *const Layer, p: Prop, what: []const u8) Failed!usize {
        const v = try ctx.num(e, l, p);
        const n = @floor(v);
        if (!std.math.isFinite(v) or n < 1) {
            try ctx.report(.err, 3114, p.pos, null, try ctx.layerMsg(l, "{s} is {d}; a grid needs at least 1", .{ what, v }), null);
            return error.Failed;
        }
        if (n > limitF(limits.iterations)) {
            try ctx.report(.err, 5001, p.pos, null, try ctx.layerMsg(l, "{s} {d} is above the limit of {d}", .{ what, n, limits.iterations }), null);
            return error.Failed;
        }
        return @intFromFloat(n);
    }

    fn fontFor(ctx: *Ctx, l: *const Layer) Failed!*text.Font {
        return ctx.fontNamed(l.font);
    }

    /// Bold, italic and icons of a text layer with markup, `bold` or
    /// `italic`. `base` (style bits) is added to every byte, so the tags of
    /// markup can only add to it.
    fn evalStyled(ctx: *Ctx, e: *expr.Env, l: *const Layer, r: *Resolved, base: u8) Failed!void {
        const a = ctx.arena;
        var m: text.Markup = undefined;
        if (l.markup) {
            m = try text.parseMarkup(a, r.text);
            if (base != 0) {
                const style = try a.alloc(u8, m.style.len);
                for (m.style, style) |st, *o| o.* = st | base;
                m.style = style;
            }
        } else {
            const style = try a.alloc(u8, r.text.len);
            @memset(style, base);
            const icon = try a.alloc(u16, r.text.len);
            @memset(icon, 0);
            m = .{ .text = r.text, .style = style, .icon = icon, .icons = &.{} };
        }
        const reg = r.font.?;
        const b: ?*text.Font = if (l.font_bold) |n| try ctx.fontNamed(n) else null;
        const it: ?*text.Font = if (l.font_italic) |n| try ctx.fontNamed(n) else null;
        const bi: ?*text.Font = if (l.font_bold_italic) |n| try ctx.fontNamed(n) else null;
        var used_italic = false;
        for (m.style) |st| if (st & text.italic != 0) {
            used_italic = true;
        };
        if (used_italic and it == null and bi == null) {
            if (base & text.italic != 0)
                try ctx.report(.warning, 3209, l.italic.?.pos, null, try ctx.layerMsg(l, "\"italic\" is on but the layer has no \"font_italic\"; it is drawn upright", .{}), "declare an italic font in \"fonts\" and name it in \"font_italic\"")
            else
                try ctx.report(.warning, 3209, l.pos, null, try ctx.layerMsg(l, "the text has <i> but the layer has no \"font_italic\"; it is drawn upright", .{}), "declare an italic font in \"fonts\" and name it in \"font_italic\"");
        }
        const rich = try a.create(text.Rich);
        rich.* = .{
            .base = m.text,
            .style = m.style,
            .icon = m.icon,
            .fonts = .{ reg, b orelse reg, it orelse reg, bi orelse b orelse it orelse reg },
            .faux = .{ false, b == null, false, bi == null and b == null },
        };
        if (l.icon_scale) |p| rich.icon_scale = @floatCast(@max(0, try ctx.num(e, l, p)));
        const ratios = try a.alloc(f32, m.icons.len);
        const imgs = try a.alloc(?*raster.Image, m.icons.len);
        const paths = try a.alloc([]const u8, m.icons.len);
        for (m.icons, ratios, imgs, paths) |name, *ratio, *img, *path| {
            ratio.* = 1;
            img.* = null;
            path.* = "";
            const p = (try ctx.d.iconPath(a, name)) orelse {
                var names: std.ArrayList([]const u8) = .empty;
                for (ctx.d.icons) |ic| try names.append(a, ic.name);
                const hint = diag.suggest(a, name, names.items) orelse "add it to \"icons\" in the design";
                try ctx.report(.warning, 3209, l.text.?.pos, null, try ctx.layerMsg(l, "unknown icon '{s}'; it is left out", .{name}), hint);
                continue;
            };
            path.* = p;
            img.* = try ctx.loadImage(l, p, l.text.?.pos);
            if (img.*) |im| ratio.* = @as(f32, @floatFromInt(im.w)) / @as(f32, @floatFromInt(@max(1, im.h)));
        }
        rich.icon_ratio = ratios;
        r.rich = rich;
        r.icons = imgs;
        r.icon_paths = paths;
    }

    fn fontNamed(ctx: *Ctx, name: []const u8) Failed!*text.Font {
        if (ctx.d.findFont(name)) |f| {
            const path = (try project.normalize(ctx.arena, f.path)) orelse {
                try ctx.report(.err, 1203, f.pos, null, try std.fmt.allocPrint(ctx.arena, "font path '{s}' is outside the project", .{f.path}), null);
                return error.Failed;
            };
            if (try ctx.assets.font(path)) |font| return font;
            try ctx.reportFor(null, .warning, 4005, f.pos, null, try std.fmt.allocPrint(ctx.arena, "font '{s}' ('{s}') is missing or not a TrueType/OpenType font; using the default font", .{ f.name, path }), "add the font file to the project");
        }
        return ctx.assets.defaultFont();
    }

    // ---------------------------------------------------------- drawing

    /// Draws a group's children into their own bitmap, then applies the
    /// group's effects, opacity and rotation like a single layer.
    fn drawGroup(ctx: *Ctx, canvas: *raster.Bitmap, l: *const Layer, gi: usize, r: *const Resolved) Failed!void {
        // Over the limit (or checking): keep counting the children.
        if (!ctx.countDrawn(gi) or ctx.opts.dry) return ctx.drawChildren(canvas, l, gi);
        const path = (try ctx.clipPath(l)) orelse return ctx.drawGroupIn(canvas, l, gi, r);
        var clip = (try ctx.beginClip(canvas, path)) orelse return;
        defer clip.deinit(ctx.gpa);
        errdefer if (ctx.scene) |sc| sc.items.shrinkRetainingCapacity(clip.mark);
        try ctx.drawGroupIn(if (clip.tmp) |*t| t else canvas, l, gi, r);
        try ctx.endClip(canvas, &clip);
    }

    fn drawGroupIn(ctx: *Ctx, canvas: *raster.Bitmap, l: *const Layer, gi: usize, r: *const Resolved) Failed!void {
        // A plain group (no effects, fully opaque, not rotated) composites
        // exactly like its children drawn one by one, so they draw straight
        // onto the target without a scratch bitmap.
        if (l.effects.len == 0 and r.opacity >= 1 and r.rotate == 0) return ctx.drawChildren(canvas, l, gi);
        if (ctx.scene) |sc| return if (hasConvolve(l)) ctx.captureGroup(sc, canvas, l, gi, r) else ctx.emitGroup(sc, canvas, l, gi, r);
        const bb = (try ctx.groupBounds(l, r)) orelse return;
        var tmp: ?raster.Bitmap = try ctx.scratch(bb[0], bb[1], bb[2], bb[3]);
        defer if (tmp) |*t| t.deinit(ctx.gpa);
        try ctx.drawChildren(&tmp.?, l, gi);
        try ctx.finishLayer(canvas, l, r, &tmp);
    }

    /// The canvas rectangle (x0, y0, x1, y1) a group's scratch bitmap
    /// covers; null when it is empty.
    fn groupBounds(ctx: *Ctx, l: *const Layer, r: *const Resolved) Failed!?[4]f64 {
        var x0: f64 = undefined;
        var y0: f64 = undefined;
        var x1: f64 = undefined;
        var y1: f64 = undefined;
        if (l.effects.len > 0) {
            // Effects work on the group's own bounds (like a single layer's).
            const g = 2 + try ctx.effectGrow(l);
            x0 = @floor(r.left - g);
            y0 = @floor(r.top - g);
            x1 = @ceil(r.left + r.w + g);
            y1 = @ceil(r.top + r.h + g);
        } else {
            // Otherwise what the children can draw (with room to spare), cut
            // to the part that can show on the canvas: the canvas itself,
            // or the canvas turned back by the group's rotation.
            const ext = (try ctx.childrenExtent(ctx.indexOf(l))) orelse return null;
            x0, y0, x1, y1 = plainGroupBox(ext, r.rotate, r.pivot, ctx.canvas_w, ctx.canvas_h);
        }
        if (x1 - x0 < 1 or y1 - y0 < 1) return null;
        if ((x1 - x0) * (y1 - y0) * ctx.k * ctx.k > limitF(limits.image_pixels)) {
            x0 = 0;
            y0 = 0;
            x1 = ctx.canvas_w;
            y1 = ctx.canvas_h;
        }
        return .{ x0, y0, x1, y1 };
    }

    /// The scratch rectangle of a group without effects: the children's
    /// extent `ext` with 64 pixels to spare, within the part of the plane
    /// that can show on the canvas once turned by `rotate` around `pivot`.
    fn plainGroupBox(ext: [4]f64, rotate: f64, pivot: [2]f64, cw: f64, ch: f64) [4]f64 {
        const view = if (rotate == 0) [4]f64{ 0, 0, cw, ch } else rotatedBox(.{ 0, 0, cw, ch }, -rotate, pivot);
        return .{
            @floor(@max(ext[0] - 64, view[0] - 2)),
            @floor(@max(ext[1] - 64, view[1] - 2)),
            @ceil(@min(ext[2] + 64, view[2] + 2)),
            @ceil(@min(ext[3] + 64, view[3] + 2)),
        };
    }

    /// The canvas rectangle the children of group `gi` can draw in: each
    /// visible child's bounds with room for strokes, glyphs and effects,
    /// turned by the child's rotation. A child group counts with its own
    /// bounds and what its children draw (their effects and rotation
    /// included, through every level; a repeated one in each iteration).
    /// Null when no child is visible; a NaN side gives the whole plane
    /// (infinite sides, which `plainGroupBox` cuts to the canvas).
    fn childrenExtent(ctx: *Ctx, gi: usize) Failed!?[4]f64 {
        const l = &ctx.d.layers[gi];
        const inf = std.math.inf(f64);
        var b = [4]f64{ inf, inf, -inf, -inf };
        var ci = gi + 1;
        while (ci < l.end) : (ci += 1) {
            const child = &ctx.d.layers[ci];
            if (child.parent != gi) continue;
            const list: []const Resolved = if (child.repeat != null) try ctx.repeatInstances(ci) else (try ctx.resolve(ci))[0..1];
            // A repeated child group's children differ per iteration: each
            // is entered in turn, and the group left as it was.
            const saved: ?Saved = if (child.kind == .group and child.repeat != null) try ctx.saveGroup(ci) else null;
            defer if (saved) |*sv| ctx.restoreGroup(ci, sv);
            for (list, 0..) |*cr, k| {
                if (!cr.visible) continue;
                var cb: [4]f64 = if (child.kind == .group) .{ cr.left, cr.top, cr.left + cr.w, cr.top + cr.h } else layerBounds(child, cr);
                if (child.kind == .group) {
                    if (saved != null) ctx.enterIteration(ci, k);
                    if (try ctx.childrenExtent(ci)) |inner| {
                        cb = .{ @min(cb[0], inner[0]), @min(cb[1], inner[1]), @max(cb[2], inner[2]), @max(cb[3], inner[3]) };
                    }
                }
                if (child.effects.len > 0) {
                    const g = try ctx.effectGrow(child);
                    cb = .{ cb[0] - g, cb[1] - g, cb[2] + g, cb[3] + g };
                }
                if (cr.rotate != 0) cb = rotatedBox(cb, cr.rotate, cr.pivot);
                b = .{ @min(b[0], cb[0]), @min(b[1], cb[1]), @max(b[2], cb[2]), @max(b[3], cb[3]) };
            }
        }
        if (std.math.isNan(b[0] + b[1] + b[2] + b[3])) return .{ -inf, -inf, inf, inf };
        if (!(b[0] <= b[2] and b[1] <= b[3])) return null;
        return b;
    }

    /// A transparent bitmap for the canvas rectangle (x0, y0)-(x1, y1), in
    /// bitmap pixels (`Options.scale`).
    /// Corners far off any canvas (or NaN) are kept to +-2^30 pixels, so a
    /// layer at 1e30 gets a small bitmap out of sight instead of a failed
    /// cast; the callers keep its size within the pixel limit.
    fn scratch(ctx: *Ctx, x0: f64, y0: f64, x1: f64, y1: f64) Allocator.Error!raster.Bitmap {
        const lim: f64 = 1 << 30;
        const px0 = std.math.clamp(@floor(x0 * ctx.k), -lim, lim);
        const py0 = std.math.clamp(@floor(y0 * ctx.k), -lim, lim);
        const px1 = std.math.clamp(@ceil(x1 * ctx.k), px0 + 1, lim + 1);
        const py1 = std.math.clamp(@ceil(y1 * ctx.k), py0 + 1, lim + 1);
        return raster.Bitmap.init(ctx.gpa, @intFromFloat(px0), @intFromFloat(py0), @intFromFloat(px1 - px0), @intFromFloat(py1 - py0));
    }

    /// Canvas points in bitmap pixels.
    fn scalePoints(ctx: *Ctx, pts: []const [2]f32) Allocator.Error![]const [2]f32 {
        if (ctx.k == 1) return pts;
        const k: f32 = @floatCast(ctx.k);
        const out = try ctx.arena.alloc([2]f32, pts.len);
        for (out, pts) |*o, q| o.* = .{ q[0] * k, q[1] * k };
        return out;
    }

    fn drawChildren(ctx: *Ctx, target: *raster.Bitmap, l: *const Layer, gi: usize) Failed!void {
        var ci = gi + 1;
        while (ci < l.end) : (ci += 1) {
            const child = &ctx.d.layers[ci];
            if (child.parent != gi) continue;
            drawOne(ctx, target, child, ci) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                error.Failed => continue,
            };
        }
    }

    /// Counts one drawn layer; false once the card is over the limit.
    fn countDrawn(ctx: *Ctx, li: usize) bool {
        ctx.drawn += 1;
        ctx.counts[li] += 1;
        return ctx.drawn <= limits.layers;
    }

    /// Error 5001 for a card over the layer limit, naming the layers that
    /// use most of it.
    fn reportLayerLimit(ctx: *Ctx) Allocator.Error!void {
        const order = try ctx.arena.alloc(usize, ctx.counts.len);
        for (order, 0..) |*o, i| o.* = i;
        std.mem.sort(usize, order, ctx.counts, struct {
            fn gt(counts: []u32, a: usize, b: usize) bool {
                return counts[a] > counts[b];
            }
        }.gt);
        var aw: std.Io.Writer.Allocating = .init(ctx.arena);
        const w = &aw.writer;
        w.print("{d} visible layers after repeat, the limit is {d}; most: ", .{ ctx.drawn, limits.layers }) catch return error.OutOfMemory;
        var shown: usize = 0;
        for (order) |li| {
            if (ctx.counts[li] == 0 or shown == 5) break;
            if (shown > 0) w.writeAll(", ") catch return error.OutOfMemory;
            w.print("'{s}' {d}", .{ ctx.d.layers[li].id, ctx.counts[li] }) catch return error.OutOfMemory;
            shown += 1;
        }
        const top = &ctx.d.layers[order[0]];
        try ctx.report(.err, 5001, top.pos, null, aw.written(), "hide variants with \"visible\" (hidden layers do not count), or draw fewer layers per item");
    }

    fn drawLayer(ctx: *Ctx, canvas: *raster.Bitmap, l: *const Layer, r: *const Resolved) Failed!void {
        if (!ctx.countDrawn(ctx.indexOf(l))) return error.Failed;
        var bb = layerBounds(l, r);
        if (l.effects.len > 0) {
            const g = try ctx.effectGrow(l);
            bb = .{ bb[0] - g, bb[1] - g, bb[2] + g, bb[3] + g };
        }
        const rotated = r.rotate != 0;
        if (!rotated and (bb[2] <= 0 or bb[3] <= 0 or bb[0] >= ctx.canvas_w or bb[1] >= ctx.canvas_h)) {
            try ctx.report(.hint, 3202, l.pos, null, try ctx.layerMsg(l, "the layer is entirely outside the canvas", .{}), null);
            return;
        }
        if (ctx.opts.dry) return;
        const path = (try ctx.clipPath(l)) orelse return ctx.drawLayerIn(canvas, l, r, bb);
        var clip = (try ctx.beginClip(canvas, path)) orelse return;
        defer clip.deinit(ctx.gpa);
        errdefer if (ctx.scene) |sc| sc.items.shrinkRetainingCapacity(clip.mark);
        try ctx.drawLayerIn(if (clip.tmp) |*t| t else canvas, l, r, bb);
        try ctx.endClip(canvas, &clip);
    }

    fn drawLayerIn(ctx: *Ctx, canvas: *raster.Bitmap, l: *const Layer, r: *const Resolved, bb: [4]f64) Failed!void {
        if (ctx.scene) |sc| return if (hasConvolve(l) or paintsAlone(l, r)) ctx.captureLayer(sc, canvas, l, r, bb) else ctx.emitLayer(sc, l, r, bb);
        return ctx.paintLayer(canvas, l, r, bb);
    }

    // ---------------------------------------------------------- clip_to

    /// The shape of the layer `l.clip_to` names, as a closed path in canvas
    /// pixels with that layer's own rotation; null when `l` has no clip.
    /// The shape layer is evaluated like any other, visible or not.
    fn clipPath(ctx: *Ctx, l: *const Layer) Failed!?vector.Path {
        const ti = l.clip_layer orelse return null;
        const t = &ctx.d.layers[ti];
        const r = try ctx.resolve(ti);
        // A vector scene outlives the card's arena: its paths live in it.
        const arena = if (ctx.scene) |sc| sc.allocator() else ctx.arena;
        var b = vector.PathBuilder.init(arena);
        const x: f32 = @floatCast(r.left);
        const y: f32 = @floatCast(r.top);
        const w: f32 = @floatCast(r.w);
        const h: f32 = @floatCast(r.h);
        switch (t.kind) {
            .rect => try b.roundRect(x, y, w, h, @floatCast(r.radius)),
            .ellipse => {
                const cx = x + w / 2;
                const cy = y + h / 2;
                if (r.arc) |a| if (!fullSweep(a)) {
                    // A part of the ellipse clips to its slice, open arc or not.
                    try b.moveTo(.{ cx, cy });
                    try b.arc(cx, cy, w / 2, h / 2, @floatCast(a[0]), @floatCast(a[1]), false);
                    try b.close();
                };
                if (b.cmds.items.len == 0) {
                    try b.arc(cx, cy, w / 2, h / 2, 0, 360, true);
                    try b.close();
                }
            },
            // Open or closed: the area the points enclose.
            .polygon => if (r.points.len >= 3) try b.polyline(r.points, true),
            .path => try b.cmds.appendSlice(arena, r.path.cmds),
            else => unreachable,
        }
        var path = b.finish();
        if (t.kind == .path) path.evenodd = r.path.evenodd;
        if (r.rotate == 0 or path.cmds.len == 0) return path;
        return try vector.rotatePath(arena, path, @floatCast(r.rotate), .{ @floatCast(r.pivot[0]), @floatCast(r.pivot[1]) });
    }

    /// A clip being drawn: a group in the vector scene (opened at item
    /// `mark`), or a bitmap the clipped layer draws into, which is masked
    /// by the shape and composited when the clip ends.
    const Clip = struct {
        mark: usize = 0,
        tmp: ?raster.Bitmap = null,
        /// The shape in bitmap pixels.
        pts: []const [2]f32 = &.{},
        /// A shape of several outlines (a path layer) in bitmap pixels,
        /// filled together; `pts` is then all their points.
        contours: []const []const [2]f32 = &.{},
        /// `contours` are filled with the even-odd rule.
        evenodd: bool = false,

        fn deinit(cl: *Clip, gpa: Allocator) void {
            if (cl.tmp) |*t| t.deinit(gpa);
            cl.tmp = null;
        }
    };

    /// Starts drawing inside `path`; null when the shape covers nothing
    /// of `canvas`, so nothing is drawn.
    fn beginClip(ctx: *Ctx, canvas: *raster.Bitmap, path: vector.Path) Failed!?Clip {
        if (path.cmds.len == 0) return null;
        if (ctx.scene) |sc| {
            const mark = sc.items.items.len;
            try sc.add(.{ .begin = .{ .clip = path } });
            return .{ .mark = mark };
        }
        var moves: usize = 0;
        for (path.cmds) |cmd| moves += @intFromBool(cmd == .move);
        var contours: []const []const [2]f32 = &.{};
        // Several outlines, or one under the even-odd rule (which differs
        // where it crosses itself), are filled as contours.
        const pts = if (moves > 1 or path.evenodd) blk: {
            const lines = try pathdata.flatten(ctx.arena, path, @floatCast(ctx.k), 0.25);
            const cs = try ctx.arena.alloc([]const [2]f32, lines.len);
            var all: std.ArrayList([2]f32) = .empty;
            for (lines, cs) |pl, *o| {
                o.* = pl.pts;
                try all.appendSlice(ctx.arena, pl.pts);
            }
            contours = cs;
            break :blk all.items;
        } else try vector.flatten(ctx.arena, path, @floatCast(ctx.k));
        if (pts.len < 3) return null;
        var bx = [4]f32{ pts[0][0], pts[0][1], pts[0][0], pts[0][1] };
        for (pts) |p| bx = .{ @min(bx[0], p[0]), @min(bx[1], p[1]), @max(bx[2], p[0]), @max(bx[3], p[1]) };
        if (!(std.math.isFinite(bx[0]) and std.math.isFinite(bx[1]) and std.math.isFinite(bx[2]) and std.math.isFinite(bx[3]))) return null;
        const lim: f32 = 1e8;
        const r = canvas.clip(@intFromFloat(@floor(std.math.clamp(bx[0], -lim, lim))), @intFromFloat(@floor(std.math.clamp(bx[1], -lim, lim))), @intFromFloat(@ceil(std.math.clamp(bx[2], -lim, lim))), @intFromFloat(@ceil(std.math.clamp(bx[3], -lim, lim)))) orelse return null;
        if (r[2] <= r[0] or r[3] <= r[1]) return null;
        return .{ .tmp = try raster.Bitmap.init(ctx.gpa, r[0], r[1], @intCast(r[2] - r[0]), @intCast(r[3] - r[1])), .pts = pts, .contours = contours, .evenodd = path.evenodd };
    }

    /// Ends a clip: closes the vector group, or keeps the part of the
    /// bitmap inside the shape and composites it onto `canvas`.
    fn endClip(ctx: *Ctx, canvas: *raster.Bitmap, cl: *Clip) Failed!void {
        if (ctx.scene) |sc| return sc.add(.end);
        const t = &cl.tmp.?;
        var mask = try raster.Bitmap.init(ctx.gpa, t.x, t.y, t.w, t.h);
        defer mask.deinit(ctx.gpa);
        if (cl.contours.len > 0) {
            try raster.fillContours(ctx.gpa, &mask, cl.contours, raster.paint(Color.white, 1), cl.evenodd);
        } else try raster.fillPolygon(ctx.gpa, &mask, cl.pts, raster.paint(Color.white, 1));
        raster.maskBy(t, &mask);
        raster.composite(canvas, t);
    }

    /// How far (canvas pixels) the soft effects of a layer reach past its
    /// bounds: a blur spreads its radius, a shadow its offset and softness.
    fn effectGrow(ctx: *Ctx, l: *const Layer) Failed!f64 {
        var e = ctx.newEnv();
        var grow: f64 = 0;
        for (l.effects) |eff| switch (eff.kind) {
            .blur => grow += @max(0, try ctx.num(&e, l, eff.radius.?)) * 1.5,
            .shadow => {
                const dx = if (eff.dx) |p| try ctx.num(&e, l, p) else 0;
                const dy = if (eff.dy) |p| try ctx.num(&e, l, p) else 4;
                const soft = if (eff.radius) |p| @max(0, try ctx.num(&e, l, p)) else 6;
                grow += @max(@abs(dx), @abs(dy)) + soft * 1.5;
            },
            else => {},
        };
        return @min(grow, 1000);
    }

    /// The box around rectangle `b` (x0, y0, x1, y1) turned `deg` degrees
    /// clockwise around `pivot`.
    fn rotatedBox(b: [4]f64, deg: f64, pivot: [2]f64) [4]f64 {
        const a = deg * std.math.pi / 180;
        const cs = @cos(a);
        const sn = @sin(a);
        var out = [4]f64{ std.math.inf(f64), std.math.inf(f64), -std.math.inf(f64), -std.math.inf(f64) };
        for ([4][2]f64{ .{ b[0], b[1] }, .{ b[2], b[1] }, .{ b[0], b[3] }, .{ b[2], b[3] } }) |q| {
            const dx = q[0] - pivot[0];
            const dy = q[1] - pivot[1];
            const x = pivot[0] + dx * cs - dy * sn;
            const y = pivot[1] + dx * sn + dy * cs;
            out = .{ @min(out[0], x), @min(out[1], y), @max(out[2], x), @max(out[3], y) };
        }
        return out;
    }

    /// The canvas rectangle (x0, y0, x1, y1) a layer can draw in: its
    /// bounds plus room for strokes and glyph overhang.
    fn layerBounds(l: *const Layer, r: *const Resolved) [4]f64 {
        var m: f64 = 2;
        if (r.stroke) |s| m += s.width / 2;
        if (l.kind == .text) m += r.size * 0.6 + (if (r.stroke) |s| s.width else 0);
        var b: [4]f64 = .{ r.left, r.top, r.left + r.w, r.top + r.h };
        // A path in a box may reach past it (fit cover or none).
        if (l.kind == .path) if (pathdata.bounds(r.path)) |pb| {
            b = .{ @min(b[0], pb[0]), @min(b[1], pb[1]), @max(b[2], pb[0] + pb[2]), @max(b[3], pb[1] + pb[3]) };
            // Arrowheads reach out sideways past the stroke.
            if (r.stroke) |s| if (l.stroke.?.arrow != .none) {
                m += headSize(@floatCast(s.width))[1];
            };
        };
        return .{ b[0] - m, b[1] - m, b[2] + m, b[3] + m };
    }

    /// Draws a layer into pixels: straight onto `canvas`, or into a scratch
    /// bitmap when it has effects, opacity or rotation.
    fn paintLayer(ctx: *Ctx, canvas: *raster.Bitmap, l: *const Layer, r: *const Resolved, bb: [4]f64) Failed!void {
        const x0 = bb[0];
        const y0 = bb[1];
        const x1 = bb[2];
        const y1 = bb[3];
        const rotated = r.rotate != 0;
        const direct = l.effects.len == 0 and r.opacity >= 1 and !rotated and ctx.capture == null and !paintsAlone(l, r);
        var tmp: ?raster.Bitmap = null;
        defer if (tmp) |*t| t.deinit(ctx.gpa);
        var target = canvas;
        if (!direct) {
            var bx0 = @floor(x0);
            var by0 = @floor(y0);
            var bx1 = @ceil(x1);
            var by1 = @ceil(y1);
            if ((l.effects.len == 0 and !rotated) or (bx1 - bx0) * (by1 - by0) * ctx.k * ctx.k > limitF(limits.image_pixels)) {
                bx0 = @max(bx0, 0);
                by0 = @max(by0, 0);
                bx1 = @min(bx1, ctx.canvas_w);
                by1 = @min(by1, ctx.canvas_h);
            }
            tmp = try ctx.scratch(bx0, by0, bx1, by1);
            target = &tmp.?;
        }
        // Everything below is in bitmap pixels: canvas pixels times k.
        const k: f32 = @floatCast(ctx.k);
        const stroke: ?raster.StrokeStyle = if (r.stroke) |s| .{
            .paint = raster.paint(s.color, 1),
            .width = @as(f32, @floatCast(s.width)) * k,
            .dash = if (k == 1 or s.dash.len == 0) s.dash else blk: {
                const dash = try ctx.arena.alloc(f32, s.dash.len);
                for (dash, s.dash) |*o, v| o.* = v * k;
                break :blk dash;
            },
        } else null;
        const lf: f32 = @as(f32, @floatCast(r.left)) * k;
        const tf: f32 = @as(f32, @floatCast(r.top)) * k;
        const wf: f32 = @as(f32, @floatCast(r.w)) * k;
        const hf: f32 = @as(f32, @floatCast(r.h)) * k;
        const radius: f32 = @as(f32, @floatCast(r.radius)) * k;
        switch (l.kind) {
            .group => unreachable,
            .rect, .ellipse, .polygon, .path => if (r.gradient) |g| {
                // The fill drawn opaque on its own, tinted, then the stroke.
                var gb = try raster.Bitmap.init(ctx.gpa, target.x, target.y, target.w, target.h);
                defer gb.deinit(ctx.gpa);
                var plain = r.*;
                plain.fill = Color.white;
                try ctx.paintShape(&gb, l, &plain, null);
                const grad = gradientIn(g, lf, tf, wf, hf);
                raster.tintGradient(&gb, &grad);
                raster.composite(target, &gb);
                if (stroke) |st| try ctx.paintStroke(target, l, r, st);
            } else if (r.stroke_gradient != null) {
                try ctx.paintShape(target, l, r, null);
                if (stroke) |st| try ctx.paintStroke(target, l, r, st);
            } else try ctx.paintShape(target, l, r, stroke),
            .qr, .barcode => if (r.sym.?.format.isLinear()) try ctx.paintLinear(target, r, lf, tf, wf, hf, k) else {
                const v = QrView.init(r);
                if (r.fill.a > 0) raster.drawShape(target, .rect, lf, tf, wf, hf, 0, raster.paint(r.fill, 1), null);
                const ms: f32 = @floatCast(r.qr_module * ctx.k);
                const ox = @round(lf) + ms * @as(f32, @floatFromInt(r.qr_margin));
                const oy = @round(tf) + ms * @as(f32, @floatFromInt(r.qr_margin_y));
                const paint = raster.paint(r.color, 1);
                const mod_r = qrModuleRadius(r.qr_style) * ms;
                // Dots are a little smaller than a module so they do not touch.
                const gap: f32 = if (r.qr_style == .dots) ms * 0.05 else 0;
                for (0..v.h) |y| {
                    var x: usize = 0;
                    while (x < v.w) : (x += 1) {
                        if (!v.dark(x, y)) continue;
                        const my = oy + ms * @as(f32, @floatFromInt(y));
                        if (r.qr_style == .square) {
                            var end = x + 1;
                            while (end < v.w and v.dark(end, y)) end += 1;
                            raster.drawShape(target, .rect, ox + ms * @as(f32, @floatFromInt(x)), my, ms * @as(f32, @floatFromInt(end - x)), ms, 0, paint, null);
                            x = end;
                        } else {
                            raster.drawShape(target, .rect, ox + ms * @as(f32, @floatFromInt(x)) + gap, my + gap, ms - 2 * gap, ms - 2 * gap, mod_r, paint, null);
                        }
                    }
                }
                if (v.eyes) {
                    const ep = raster.paint(r.qr_eye_color orelse r.color, 1);
                    const radii = qrEyeRadii(r.qr_eye);
                    for (0..3) |i| {
                        const o = v.eyeOrigin(i);
                        const ex = ox + ms * @as(f32, @floatFromInt(o[0]));
                        const ey = oy + ms * @as(f32, @floatFromInt(o[1]));
                        raster.drawShape(target, .rect, ex + ms / 2, ey + ms / 2, 6 * ms, 6 * ms, radii[0] * ms, null, .{ .paint = ep, .width = ms });
                        raster.drawShape(target, .rect, ex + 2 * ms, ey + 2 * ms, 3 * ms, 3 * ms, radii[1] * ms, ep, null);
                    }
                }
                if (r.image) |img| if (qrLogoRect(v, img, ox, oy, ms)) |q| {
                    const drawn = (try ctx.svgAt(r.src, q[2], q[3])) orelse img;
                    try raster.drawImage(ctx.gpa, target, drawn, q[0], q[1], q[2], q[3], .{ q[0], q[1], q[0] + q[2], q[1] + q[3] }, true, 1);
                };
            },
            .text => {
                const alignment: text.Align = switch (r.alignment) {
                    .left => .left,
                    .center => .center,
                    .right => .right,
                    .justify => .justify,
                };
                if (r.gradient != null or r.stroke_gradient != null) {
                    try ctx.paintTextGradient(target, r, lf, tf, alignment, k);
                } else try text.draw(ctx.gpa, target, r.font.?, r.rich, &r.layout.?, lf, tf, alignment, raster.paint(r.color, 1), if (r.stroke) |s| .{ .paint = raster.paint(s.color, 1), .width = @floatCast(s.width) } else null, k);
                if (r.icons.len > 0) {
                    var pass: IconPass = .{ .ctx = ctx, .target = target, .r = r, .k = k };
                    try text.walkRich(r.font.?, r.rich, &r.layout.?, @floatCast(r.left), @floatCast(r.top), alignment, &pass, IconPass.add);
                }
            },
            .image => {
                const img = r.image orelse {
                    raster.drawPlaceholder(target, lf, tf, wf, hf);
                    return ctx.finishLayer(canvas, l, r, &tmp);
                };
                var dx = lf;
                var dy = tf;
                var dw = wf;
                var dh = hf;
                const iw: f32 = if (r.source) |sr| @floatCast(sr[2]) else @floatFromInt(img.w);
                const ih: f32 = if (r.source) |sr| @floatCast(sr[3]) else @floatFromInt(img.h);
                if (iw <= 0 or ih <= 0) return ctx.finishLayer(canvas, l, r, &tmp);
                switch (r.fit) {
                    .fill => {},
                    .contain, .cover => {
                        const s = if (r.fit == .contain) @min(wf / iw, hf / ih) else @max(wf / iw, hf / ih);
                        dw = iw * s;
                        dh = ih * s;
                        dx = lf + (wf - dw) / 2;
                        dy = tf + (hf - dh) / 2;
                    },
                }
                const drawn = try ctx.picture(r, img, dw, dh, r.tint_svg, false);
                defer if (drawn.owned) ctx.assets.freeImage(drawn.img);
                try raster.drawImage(ctx.gpa, target, drawn.img, dx, dy, dw, dh, .{ lf, tf, lf + wf, tf + hf }, r.smoothing == .bilinear, 1);
                // The image is alone on `target` (see `paintsAlone`).
                if (r.tint) |t| if (!r.tint_svg) raster.tintReplace(target, t, @floatCast(r.tint_strength));
                if (r.clip.len < 3 and r.radius > 0) {
                    // Clip to the rounded box: only its edge needs a look.
                    raster.maskRoundRect(target, lf, tf, wf, hf, radius);
                } else if (r.clip.len >= 3) {
                    // Clip to the polygon: keep only the pixels it covers.
                    var mask = try raster.Bitmap.init(ctx.gpa, target.x, target.y, target.w, target.h);
                    defer mask.deinit(ctx.gpa);
                    const white = raster.paint(Color.white, 1);
                    try raster.fillPolygon(ctx.gpa, &mask, try ctx.scalePoints(r.clip), white);
                    raster.maskBy(target, &mask);
                }
            },
        }
        try ctx.finishLayer(canvas, l, r, &tmp);
    }

    /// Only the stroke of a shape (any kind `paintShape` draws), in bitmap
    /// pixels: in its color, or drawn white on its own and tinted by
    /// `stroke.gradient` (arrowheads included).
    fn paintStroke(ctx: *Ctx, target: *raster.Bitmap, l: *const Layer, r: *const Resolved, st: raster.StrokeStyle) Failed!void {
        var plain = r.*;
        plain.fill = Color.transparent;
        const g = r.stroke_gradient orelse return ctx.paintShape(target, l, &plain, st);
        var sb = try raster.Bitmap.init(ctx.gpa, target.x, target.y, target.w, target.h);
        defer sb.deinit(ctx.gpa);
        var white = st;
        white.paint = raster.paint(Color.white, 1);
        try ctx.paintShape(&sb, l, &plain, white);
        ctx.tintComposite(target, &sb, g, r);
    }

    /// Tints `b` (drawn white) by a gradient across the layer's bounds and
    /// adds it to `target`.
    fn tintComposite(ctx: *Ctx, target: *raster.Bitmap, b: *raster.Bitmap, g: ResolvedGradient, r: *const Resolved) void {
        const k: f32 = @floatCast(ctx.k);
        const grad = gradientIn(g, @as(f32, @floatCast(r.left)) * k, @as(f32, @floatCast(r.top)) * k, @as(f32, @floatCast(r.w)) * k, @as(f32, @floatCast(r.h)) * k);
        raster.tintGradient(b, &grad);
        raster.composite(target, b);
    }

    /// Text with a gradient fill or outline: the outline first (in its
    /// color or tinted), then the glyphs (in `color` or tinted). Icons are
    /// drawn afterwards, untinted.
    fn paintTextGradient(ctx: *Ctx, target: *raster.Bitmap, r: *const Resolved, lf: f32, tf: f32, alignment: text.Align, k: f32) Failed!void {
        const white = raster.paint(Color.white, 1);
        if (r.stroke) |s| if (s.width > 0) {
            const o: text.Outline = .{ .paint = raster.paint(s.color, 1), .width = @floatCast(s.width) };
            if (r.stroke_gradient) |g| {
                var sb = try raster.Bitmap.init(ctx.gpa, target.x, target.y, target.w, target.h);
                defer sb.deinit(ctx.gpa);
                try text.drawStroke(ctx.gpa, &sb, r.font.?, r.rich, &r.layout.?, lf, tf, alignment, .{ .paint = white, .width = o.width }, k);
                ctx.tintComposite(target, &sb, g, r);
            } else try text.drawStroke(ctx.gpa, target, r.font.?, r.rich, &r.layout.?, lf, tf, alignment, o, k);
        };
        if (r.gradient) |g| {
            var gb = try raster.Bitmap.init(ctx.gpa, target.x, target.y, target.w, target.h);
            defer gb.deinit(ctx.gpa);
            try text.drawFill(ctx.gpa, &gb, r.font.?, r.rich, &r.layout.?, lf, tf, alignment, white, k);
            ctx.tintComposite(target, &gb, g, r);
        } else try text.drawFill(ctx.gpa, target, r.font.?, r.rich, &r.layout.?, lf, tf, alignment, raster.paint(r.color, 1), k);
    }

    /// The fill and stroke of a rect, ellipse or polygon, in bitmap pixels.
    fn paintShape(ctx: *Ctx, target: *raster.Bitmap, l: *const Layer, r: *const Resolved, stroke: ?raster.StrokeStyle) Failed!void {
        const k: f32 = @floatCast(ctx.k);
        const lf: f32 = @as(f32, @floatCast(r.left)) * k;
        const tf: f32 = @as(f32, @floatCast(r.top)) * k;
        const wf: f32 = @as(f32, @floatCast(r.w)) * k;
        const hf: f32 = @as(f32, @floatCast(r.h)) * k;
        const radius: f32 = @as(f32, @floatCast(r.radius)) * k;
        switch (l.kind) {
            .rect => if (stroke != null and stroke.?.dash.len > 0) {
                raster.drawShape(target, .rect, lf, tf, wf, hf, radius, raster.paint(r.fill, 1), null);
                raster.strokePolyline(target, try raster.roundRectPath(ctx.arena, lf, tf, wf, hf, radius), true, stroke.?);
            } else raster.drawShape(target, .rect, lf, tf, wf, hf, radius, raster.paint(r.fill, 1), stroke),
            .ellipse => if (r.arc) |arc| {
                const cx = lf + wf / 2;
                const cy = tf + hf / 2;
                const pie = l.arc.?.pie;
                if (fullSweep(arc)) {
                    // A whole turn is a closed ring (no spoke at the seam), still starting at the arc's start angle.
                    const turn = try raster.ellipsePath(ctx.arena, cx, cy, wf / 2, hf / 2, @floatCast(arc[0]), @floatCast(turnEnd(arc)));
                    const ring = turn[0 .. turn.len - 1];
                    if (pie) try raster.fillPolygon(ctx.gpa, target, ring, raster.paint(r.fill, 1));
                    if (stroke) |s| raster.strokePolyline(target, ring, true, s);
                    return;
                }
                const curve = try raster.ellipsePath(ctx.arena, cx, cy, wf / 2, hf / 2, @floatCast(arc[0]), @floatCast(arc[1]));
                if (pie) {
                    const slice = try ctx.arena.alloc([2]f32, curve.len + 1);
                    slice[0] = .{ cx, cy };
                    @memcpy(slice[1..], curve);
                    try raster.fillPolygon(ctx.gpa, target, slice, raster.paint(r.fill, 1));
                    if (stroke) |s| raster.strokePolyline(target, slice, true, s);
                } else if (stroke) |s| raster.strokePolyline(target, curve, false, s);
            } else if (stroke != null and stroke.?.dash.len > 0) {
                raster.drawShape(target, .ellipse, lf, tf, wf, hf, 0, raster.paint(r.fill, 1), null);
                raster.strokePolyline(target, try raster.ellipsePath(ctx.arena, lf + wf / 2, tf + hf / 2, wf / 2, hf / 2, 0, 360), true, stroke.?);
            } else raster.drawShape(target, .ellipse, lf, tf, wf, hf, 0, raster.paint(r.fill, 1), stroke),
            .polygon => {
                const pts = try ctx.scalePoints(r.points);
                if (l.closed) try raster.fillPolygon(ctx.gpa, target, pts, raster.paint(r.fill, 1));
                if (stroke) |s| try ctx.strokeWithArrows(target, l, pts, s);
            },
            .path => {
                const lines = try pathdata.flatten(ctx.arena, r.path, k, 0.25);
                const contours = try ctx.arena.alloc([]const [2]f32, lines.len);
                for (lines, contours) |pl, *o| o.* = pl.pts;
                try raster.fillContours(ctx.gpa, target, contours, raster.paint(r.fill, 1), r.path.evenodd);
                if (stroke) |s| {
                    const a = try ctx.pathArrows(l, r.path, s.width / k);
                    const line = if (a.ends.len == 0) lines else try pathdata.flatten(ctx.arena, a.path, k, 0.25);
                    for (line) |pl| raster.strokePolyline(target, pl.pts, pl.closed, s);
                    for (a.ends) |end| {
                        const tri = pathHead(end, s.width / k);
                        var px: [3][2]f32 = undefined;
                        for (tri, &px) |q, *o| o.* = .{ q[0] * k, q[1] * k };
                        try raster.fillPolygon(ctx.gpa, target, &px, s.paint);
                    }
                }
            },
            else => unreachable,
        }
    }

    /// A polygon's stroke; open polygons may end in arrowheads, and the line
    /// stops at the base of each head so it does not poke through the tip.
    fn strokeWithArrows(ctx: *Ctx, target: *raster.Bitmap, l: *const Layer, pts_in: []const [2]f32, s: raster.StrokeStyle) Failed!void {
        const a = try ctx.arrows(l, pts_in, s.width);
        raster.strokePolyline(target, a.pts, a.closed, s);
        for (a.heads) |h| if (h) |tri| try raster.fillPolygon(ctx.gpa, target, &tri, s.paint);
    }

    const Arrows = struct {
        /// The line to stroke (shortened where a head sits).
        pts: []const [2]f32,
        closed: bool,
        /// Triangles at the end and at the start.
        heads: [2]?[3][2]f32 = .{ null, null },
    };

    fn arrows(ctx: *Ctx, l: *const Layer, pts_in: []const [2]f32, width: f32) Allocator.Error!Arrows {
        const arrow = l.stroke.?.arrow;
        if (arrow == .none or l.closed or pts_in.len < 2) return .{ .pts = pts_in, .closed = l.closed };
        const pts = try ctx.arena.dupe([2]f32, pts_in);
        // `width` is in bitmap pixels (canvas pixels for a vector scene), so
        // the minimum head size of 6 by 4 canvas pixels is scaled to match.
        const k: f32 = @floatCast(ctx.k);
        const len = @max(6 * k, width * 4);
        const half = @max(4 * k, width * 2.2);
        const n = pts.len;
        var out: Arrows = .{ .pts = pts, .closed = false };
        if (arrow == .end or arrow == .both) {
            out.heads[0] = raster.arrowHead(pts[n - 1], pts[n - 2], len, half);
            pts[n - 1] = pullBack(pts[n - 1], pts[n - 2], len * 0.8);
        }
        if (arrow == .start or arrow == .both) {
            out.heads[1] = raster.arrowHead(pts[0], pts[1], len, half);
            pts[0] = pullBack(pts[0], pts[1], len * 0.8);
        }
        return out;
    }

    /// A path's stroke with arrowheads, in canvas pixels (`width` too): the
    /// outlines with every arrowed end pulled back, and those ends.
    fn pathArrows(ctx: *Ctx, l: *const Layer, path: vector.Path, width: f32) Allocator.Error!pathdata.Arrowed {
        const arrow = l.stroke.?.arrow;
        if (arrow == .none) return .{ .path = path, .ends = &.{} };
        return pathdata.arrowEnds(ctx.arena, path, arrow == .start or arrow == .both, arrow == .end or arrow == .both, headSize(width)[0] * 0.8);
    }

    fn finishLayer(ctx: *Ctx, canvas: *raster.Bitmap, l: *const Layer, r: *const Resolved, tmp: *?raster.Bitmap) Failed!void {
        const t = if (tmp.*) |*t| t else return;
        var e = ctx.newEnv();
        for (l.effects) |eff| {
            switch (eff.kind) {
                .crop, .fade => {
                    const len: f32 = @floatCast(try ctx.num(&e, l, eff.length.?) * ctx.k);
                    const side: raster.Side = switch (eff.side) {
                        .top => .top,
                        .bottom => .bottom,
                        .left => .left,
                        .right => .right,
                    };
                    if (eff.kind == .crop) {
                        try raster.crop(ctx.gpa, t, side, len, @floatCast(r.anchor.fx()), @floatCast(r.anchor.fy()));
                    } else raster.fade(t, side, len);
                },
                .blur => try raster.blur(ctx.gpa, t, @floatCast(@max(0, try ctx.num(&e, l, eff.radius.?)) * ctx.k / 2)),
                .shadow => {
                    const dx = if (eff.dx) |p| try ctx.num(&e, l, p) else 0;
                    const dy = if (eff.dy) |p| try ctx.num(&e, l, p) else 4;
                    const soft = if (eff.radius) |p| @max(0, try ctx.num(&e, l, p)) else 6;
                    const color: Color = if (eff.color) |p| (try ctx.eval(&e, l, p)).color else .{ .r = 0, .g = 0, .b = 0, .a = 32768 };
                    try raster.shadow(ctx.gpa, t, @intFromFloat(@round(dx * ctx.k)), @intFromFloat(@round(dy * ctx.k)), @floatCast(soft * ctx.k / 2), color);
                },
                else => {
                    const strength: f32 = if (eff.strength) |p| @floatCast(try ctx.num(&e, l, p)) else 1;
                    try raster.convolve(ctx.gpa, t, switch (eff.kind) {
                        .sharpen => .sharpen,
                        .detail => .detail,
                        .edge_enhance => .edge_enhance,
                        .find_edges => .find_edges,
                        else => unreachable,
                    }, strength);
                },
            }
        }
        // A vector render takes the pixels as they are and places them
        // (rotated, translucent) itself.
        if (ctx.capture) |out| {
            out.* = t.*;
            tmp.* = null;
            return;
        }
        if (r.rotate != 0) {
            raster.compositeRotated(canvas, t, @floatCast(r.rotate * std.math.pi / 180), @floatCast(r.pivot[0] * ctx.k), @floatCast(r.pivot[1] * ctx.k), @floatCast(r.opacity));
            return;
        }
        raster.multiplyOpacity(t, @floatCast(r.opacity));
        raster.composite(canvas, t);
    }

    // ---------------------------------------------------------- vector output

    /// A group's children as items between begin and end items.
    fn emitGroup(ctx: *Ctx, sc: *vector.Scene, canvas: *raster.Bitmap, l: *const Layer, gi: usize, r: *const Resolved) Failed!void {
        const bb = (try ctx.groupBounds(l, r)) orelse return;
        const mark = sc.items.items.len;
        errdefer sc.items.shrinkRetainingCapacity(mark);
        const n = try ctx.openFrame(sc, l, r, scratchRect(bb)) orelse return;
        try ctx.drawChildren(canvas, l, gi);
        try closeFrame(sc, n);
    }

    /// A layer as items: shapes, glyphs or an image, inside the groups of
    /// its effects, rotation and opacity.
    fn emitLayer(ctx: *Ctx, sc: *vector.Scene, l: *const Layer, r: *const Resolved, bb: [4]f64) Failed!void {
        const mark = sc.items.items.len;
        errdefer sc.items.shrinkRetainingCapacity(mark);
        const n = try ctx.openFrame(sc, l, r, scratchRect(bb)) orelse return;
        switch (l.kind) {
            .group => unreachable,
            .rect, .ellipse => try ctx.emitBox(sc, l, r),
            .polygon => try ctx.emitPolygon(sc, l, r),
            .path => try ctx.emitPath(sc, l, r),
            .text => try ctx.emitText(sc, l, r),
            .image => try ctx.emitImage(sc, l, r),
            .qr, .barcode => try ctx.emitBarcode(sc, r),
        }
        try closeFrame(sc, n);
    }

    /// Opens the groups that the layer's crop and fade effects, its
    /// rotation and its opacity become, outermost first. `rect` is the
    /// layer's scratch bitmap, which the effects work on (see
    /// `raster.crop` and `raster.fade`). Returns how many groups were
    /// opened, null when the crop leaves nothing.
    fn openFrame(ctx: *Ctx, sc: *vector.Scene, l: *const Layer, r: *const Resolved, rect: vector.IRect) Failed!?usize {
        var effects: std.ArrayList(vector.Begin) = .empty;
        var cur = rect;
        var e = ctx.newEnv();
        for (l.effects) |eff| {
            const len: f32 = @floatCast(try ctx.num(&e, l, eff.length.?));
            const side: raster.Side = switch (eff.side) {
                .top => .top,
                .bottom => .bottom,
                .left => .left,
                .right => .right,
            };
            if (eff.kind == .crop) {
                const g = vector.cropGeometry(cur, side, len, @floatCast(r.anchor.fx()), @floatCast(r.anchor.fy())) orelse continue;
                if (g.keep.w == 0 or g.keep.h == 0) return null;
                try effects.append(ctx.arena, .{ .crop = .{
                    .clip = rectCorners(g.keep),
                    .dx = @floatFromInt(g.to.x - g.keep.x),
                    .dy = @floatFromInt(g.to.y - g.keep.y),
                } });
                cur = g.to;
            } else if (len > 0) {
                try effects.append(ctx.arena, .{ .fade = .{ .side = side, .len = len, .rect = rectCorners(cur) } });
            }
        }
        var opened: usize = 0;
        if (r.rotate != 0 or r.opacity < 1) {
            try sc.add(.{ .begin = .{ .transform = .{
                .rotate = @floatCast(r.rotate),
                .pivot = .{ @floatCast(r.pivot[0]), @floatCast(r.pivot[1]) },
                .opacity = @floatCast(r.opacity),
            } } });
            opened += 1;
        }
        // The last effect works on the result of the ones before it.
        var i = effects.items.len;
        while (i > 0) : (i -= 1) {
            try sc.add(.{ .begin = effects.items[i - 1] });
            opened += 1;
        }
        return opened;
    }

    fn emitBox(ctx: *Ctx, sc: *vector.Scene, l: *const Layer, r: *const Resolved) Failed!void {
        _ = ctx;
        var b = vector.PathBuilder.init(sc.allocator());
        const x: f32 = @floatCast(r.left);
        const y: f32 = @floatCast(r.top);
        const w: f32 = @floatCast(r.w);
        const h: f32 = @floatCast(r.h);
        var fill = true;
        if (l.kind == .rect) {
            try b.roundRect(x, y, w, h, @floatCast(r.radius));
        } else if (r.arc) |a| {
            // The slice is closed through the centre; a plain arc is only a curve.
            const pie = l.arc.?.pie;
            const cx = x + w / 2;
            const cy = y + h / 2;
            if (fullSweep(a)) {
                // A whole turn is a closed ring: no spoke at the seam.
                try b.arc(cx, cy, w / 2, h / 2, @floatCast(a[0]), @floatCast(turnEnd(a)), true);
                try b.close();
            } else {
                if (pie) try b.moveTo(.{ cx, cy });
                try b.arc(cx, cy, w / 2, h / 2, @floatCast(a[0]), @floatCast(a[1]), !pie);
                if (pie) try b.close();
            }
            fill = pie;
        } else {
            try b.arc(x + w / 2, y + h / 2, w / 2, h / 2, 0, 360, true);
            try b.close();
        }
        const path = b.finish();
        if (fill) try addFill(sc, path, r.fill);
        try addStroke(sc, path, r);
    }

    fn emitPolygon(ctx: *Ctx, sc: *vector.Scene, l: *const Layer, r: *const Resolved) Failed!void {
        var b = vector.PathBuilder.init(sc.allocator());
        if (l.closed and r.points.len >= 3) {
            try b.polyline(r.points, true);
            try addFill(sc, b.finish(), r.fill);
        }
        const s = r.stroke orelse return;
        if (s.width <= 0 or r.points.len < 2) return;
        const a = try ctx.arrows(l, r.points, @floatCast(s.width));
        var line = vector.PathBuilder.init(sc.allocator());
        try line.polyline(a.pts, a.closed);
        try addStroke(sc, line.finish(), r);
        for (a.heads) |head| if (head) |tri| {
            var hb = vector.PathBuilder.init(sc.allocator());
            try hb.polyline(&tri, true);
            try addFill(sc, hb.finish(), s.color);
        };
    }

    /// A path layer: its fill (nonzero or even-odd), stroke and
    /// arrowheads, as vector paths.
    fn emitPath(ctx: *Ctx, sc: *vector.Scene, l: *const Layer, r: *const Resolved) Failed!void {
        if (r.path.cmds.len == 0) return;
        // The scene outlives the card's arena.
        const path: vector.Path = .{ .cmds = try sc.allocator().dupe(vector.Cmd, r.path.cmds), .evenodd = r.path.evenodd };
        try addFill(sc, path, r.fill);
        const s = r.stroke orelse return;
        const a = if (s.width > 0) try ctx.pathArrows(l, r.path, @floatCast(s.width)) else pathdata.Arrowed{ .path = path, .ends = &.{} };
        if (a.ends.len == 0) return addStroke(sc, path, r);
        try addStroke(sc, .{ .cmds = try sc.allocator().dupe(vector.Cmd, a.path.cmds) }, r);
        for (a.ends) |end| {
            var hb = vector.PathBuilder.init(sc.allocator());
            try hb.polyline(&pathHead(end, @floatCast(s.width)), true);
            try addFill(sc, hb.finish(), s.color);
        }
    }

    /// The background square, then every dark run of modules as one path.
    fn emitBarcode(ctx: *Ctx, sc: *vector.Scene, r: *const Resolved) Failed!void {
        if (r.sym.?.format.isLinear()) return ctx.emitLinear(sc, r);
        const v = QrView.init(r);
        const left: f32 = @floatCast(r.left);
        const top: f32 = @floatCast(r.top);
        const total: f32 = @floatCast(r.w);
        const total_h: f32 = @floatCast(r.h);
        var bg = vector.PathBuilder.init(sc.allocator());
        try bg.polyline(&.{ .{ left, top }, .{ left + total, top }, .{ left + total, top + total_h }, .{ left, top + total_h } }, true);
        try addFill(sc, bg.finish(), r.fill);
        const ms: f32 = @floatCast(r.qr_module);
        const ox = left + ms * @as(f32, @floatFromInt(r.qr_margin));
        const oy = top + ms * @as(f32, @floatFromInt(r.qr_margin_y));
        const mod_r = qrModuleRadius(r.qr_style) * ms;
        const gap: f32 = if (r.qr_style == .dots) ms * 0.05 else 0;
        var b = vector.PathBuilder.init(sc.allocator());
        for (0..v.h) |y| {
            var x: usize = 0;
            while (x < v.w) : (x += 1) {
                if (!v.dark(x, y)) continue;
                const y0 = oy + ms * @as(f32, @floatFromInt(y));
                if (r.qr_style == .square) {
                    var end = x + 1;
                    while (end < v.w and v.dark(end, y)) end += 1;
                    const x0 = ox + ms * @as(f32, @floatFromInt(x));
                    const x1 = ox + ms * @as(f32, @floatFromInt(end));
                    try b.polyline(&.{ .{ x0, y0 }, .{ x1, y0 }, .{ x1, y0 + ms }, .{ x0, y0 + ms } }, true);
                    x = end;
                } else {
                    try b.roundRect(ox + ms * @as(f32, @floatFromInt(x)) + gap, y0 + gap, ms - 2 * gap, ms - 2 * gap, mod_r);
                }
            }
        }
        try addFill(sc, b.finish(), r.color);
        if (v.eyes) {
            const ec = r.qr_eye_color orelse r.color;
            const radii = qrEyeRadii(r.qr_eye);
            for (0..3) |i| {
                const o = v.eyeOrigin(i);
                const ex = ox + ms * @as(f32, @floatFromInt(o[0]));
                const ey = oy + ms * @as(f32, @floatFromInt(o[1]));
                var ring = vector.PathBuilder.init(sc.allocator());
                try ring.roundRect(ex + ms / 2, ey + ms / 2, 6 * ms, 6 * ms, radii[0] * ms);
                if (ec.a > 0) try sc.add(.{ .stroke = .{ .path = ring.finish(), .color = ec, .width = ms, .dash = &.{} } });
                var core = vector.PathBuilder.init(sc.allocator());
                try core.roundRect(ex + 2 * ms, ey + 2 * ms, 3 * ms, 3 * ms, radii[1] * ms);
                try addFill(sc, core.finish(), ec);
            }
        }
        if (r.image) |img| if (qrLogoRect(v, img, ox, oy, ms)) |q| {
            const path = (try project.normalize(ctx.arena, r.src)) orelse "";
            var drawn = img;
            var bytes = ctx.assets.vfs.read(path) orelse "";
            if (try ctx.assets.sized(path, q[2] * sc.raster_scale, q[3] * sc.raster_scale)) |sv| {
                drawn = sv;
                bytes = "";
            }
            try sc.add(.{ .image = .{ .image = drawn, .bytes = bytes, .rect = q, .clip = .{ q[0], q[1], q[0] + q[2], q[1] + q[3] }, .smooth = true } });
        };
    }

    /// A 1D code: the background, every bar of one height as one path, the
    /// guard and bearer bars, then the text.
    fn emitLinear(ctx: *Ctx, sc: *vector.Scene, r: *const Resolved) Failed!void {
        _ = ctx;
        const code = r.sym.?;
        const left: f32 = @floatCast(r.left);
        const top: f32 = @floatCast(r.top);
        const total: f32 = @floatCast(r.w);
        const total_h: f32 = @floatCast(r.h);
        var bg = vector.PathBuilder.init(sc.allocator());
        try bg.polyline(&.{ .{ left, top }, .{ left + total, top }, .{ left + total, top + total_h }, .{ left, top + total_h } }, true);
        try addFill(sc, bg.finish(), r.fill);
        const ms: f32 = @floatCast(r.qr_module);
        const ox = left + ms * @as(f32, @floatFromInt(r.qr_margin));
        const bt: f32 = @floatCast(r.bc_bearer);
        const bar_end: f32 = @floatCast(r.bc_bar_h);
        const guard_end: f32 = @floatCast(r.bc_guard_h);
        var b = vector.PathBuilder.init(sc.allocator());
        if (bt > 0) {
            try b.polyline(&.{ .{ left, top }, .{ left + total, top }, .{ left + total, top + bt }, .{ left, top + bt } }, true);
            try b.polyline(&.{ .{ left, top + bar_end - bt }, .{ left + total, top + bar_end - bt }, .{ left + total, top + bar_end }, .{ left, top + bar_end } }, true);
        }
        var x: usize = 0;
        while (x < code.w) {
            if (!code.get(x, 0)) {
                x += 1;
                continue;
            }
            const guard = guardAt(code, x);
            var end = x + 1;
            while (end < code.w and code.get(end, 0) and guardAt(code, end) == guard) end += 1;
            const x0 = ox + ms * @as(f32, @floatFromInt(x));
            const x1 = ox + ms * @as(f32, @floatFromInt(end));
            const y0 = top + bt;
            const y1 = top + (if (guard) guard_end else bar_end - bt);
            try b.polyline(&.{ .{ x0, y0 }, .{ x1, y0 }, .{ x1, y1 }, .{ x0, y1 } }, true);
            x = end;
        }
        try addFill(sc, b.finish(), r.color);
        if (r.bc_label_color.a > 0) for (r.bc_labels) |lb| {
            var pass: GlyphPass = .{ .scene = sc, .color = r.bc_label_color, .size = lb.layout.size };
            try text.walkRich(lb.font, null, &lb.layout, @floatCast(lb.x), @floatCast(lb.y), .left, &pass, GlyphPass.add);
        };
    }

    fn emitText(ctx: *Ctx, sc: *vector.Scene, l: *const Layer, r: *const Resolved) Failed!void {
        _ = l;
        const alignment: text.Align = switch (r.alignment) {
            .left => .left,
            .center => .center,
            .right => .right,
            .justify => .justify,
        };
        const left: f32 = @floatCast(r.left);
        const top: f32 = @floatCast(r.top);
        // The outline pass comes first, for every glyph, then the fill.
        if (r.stroke) |s| if (s.width > 0 and s.color.a > 0) {
            var pass: GlyphPass = .{ .scene = sc, .color = s.color, .stroke = @floatCast(s.width * 2), .size = r.layout.?.size };
            try text.walkRich(r.font.?, r.rich, &r.layout.?, left, top, alignment, &pass, GlyphPass.add);
        };
        if (r.color.a > 0) {
            var pass: GlyphPass = .{ .scene = sc, .color = r.color, .size = r.layout.?.size };
            try text.walkRich(r.font.?, r.rich, &r.layout.?, left, top, alignment, &pass, GlyphPass.add);
        }
        if (r.icons.len > 0) {
            var pass: IconScenePass = .{ .ctx = ctx, .scene = sc, .r = r };
            try text.walkRich(r.font.?, r.rich, &r.layout.?, left, top, alignment, &pass, IconScenePass.add);
        }
    }

    fn emitImage(ctx: *Ctx, sc: *vector.Scene, l: *const Layer, r: *const Resolved) Failed!void {
        _ = l;
        const img = r.image orelse return;
        const lf: f32 = @floatCast(r.left);
        const tf: f32 = @floatCast(r.top);
        const wf: f32 = @floatCast(r.w);
        const hf: f32 = @floatCast(r.h);
        var rect: [4]f32 = .{ lf, tf, wf, hf };
        const iw: f32 = if (r.source) |sr| @floatCast(sr[2]) else @floatFromInt(img.w);
        const ih: f32 = if (r.source) |sr| @floatCast(sr[3]) else @floatFromInt(img.h);
        if (iw <= 0 or ih <= 0) return;
        if (r.fit != .fill) {
            const s = if (r.fit == .contain) @min(wf / iw, hf / ih) else @max(wf / iw, hf / ih);
            rect = .{ lf + (wf - iw * s) / 2, tf + (hf - ih * s) / 2, iw * s, ih * s };
        }
        if (rect[2] <= 0 or rect[3] <= 0) return;
        const path = (try project.normalize(ctx.arena, r.src)) orelse "";
        var drawn = img;
        var bytes = ctx.assets.vfs.read(path) orelse "";
        if (r.source != null or r.flip != .none) {
            // A part of the picture, or a mirrored one, goes in as pixels.
            drawn = (try ctx.picture(r, img, rect[2] * sc.raster_scale, rect[3] * sc.raster_scale, false, true)).img;
            bytes = "";
        } else if (try ctx.assets.sized(path, rect[2] * sc.raster_scale, rect[3] * sc.raster_scale)) |sv| {
            // An SVG goes in as pixels at the scene's raster scale.
            drawn = sv;
            bytes = "";
        }
        try sc.add(.{ .image = .{
            .image = drawn,
            .bytes = bytes,
            .rect = rect,
            .clip = .{ lf, tf, lf + wf, tf + hf },
            .smooth = r.smoothing == .bilinear,
        } });
    }

    /// A layer with a convolve effect: drawn as pixels at the scene's
    /// raster scale, placed with its rotation and opacity as vector groups.
    fn captureLayer(ctx: *Ctx, sc: *vector.Scene, canvas: *raster.Bitmap, l: *const Layer, r: *const Resolved, bb: [4]f64) Failed!void {
        var cap: ?raster.Bitmap = null;
        errdefer if (cap) |*b| b.deinit(ctx.gpa);
        var k: f64 = 1;
        {
            const saved = ctx.pixelMode(sc, bb[2] - bb[0], bb[3] - bb[1]);
            defer ctx.restoreMode(saved);
            k = ctx.k;
            ctx.capture = &cap;
            try ctx.paintLayer(canvas, l, r, bb);
        }
        try placeCaptured(sc, r, &cap, @floatCast(k));
    }

    /// The same for a group: its children are drawn as pixels.
    fn captureGroup(ctx: *Ctx, sc: *vector.Scene, canvas: *raster.Bitmap, l: *const Layer, gi: usize, r: *const Resolved) Failed!void {
        const bb = (try ctx.groupBounds(l, r)) orelse return;
        var cap: ?raster.Bitmap = null;
        errdefer if (cap) |*b| b.deinit(ctx.gpa);
        var k: f64 = 1;
        {
            const saved = ctx.pixelMode(sc, bb[2] - bb[0], bb[3] - bb[1]);
            defer ctx.restoreMode(saved);
            k = ctx.k;
            var tmp: ?raster.Bitmap = try ctx.scratch(bb[0], bb[1], bb[2], bb[3]);
            defer if (tmp) |*t| t.deinit(ctx.gpa);
            try ctx.drawChildren(&tmp.?, l, gi);
            // Only the group's own bitmap is taken, not the children's.
            ctx.capture = &cap;
            try ctx.finishLayer(canvas, l, r, &tmp);
        }
        try placeCaptured(sc, r, &cap, @floatCast(k));
    }

    const Mode = struct { scene: ?*vector.Scene, k: f64, capture: ?*?raster.Bitmap };

    /// Switches to drawing pixels for an area of `w` x `h` canvas pixels, at
    /// the scene's raster scale (lowered for a large area to bound memory).
    fn pixelMode(ctx: *Ctx, sc: *const vector.Scene, w: f64, h: f64) Mode {
        const saved: Mode = .{ .scene = ctx.scene, .k = ctx.k, .capture = ctx.capture };
        const budget: f64 = 8_000_000;
        ctx.k = @min(sc.raster_scale, @sqrt(budget / @max(1, w * h)));
        ctx.scene = null;
        return saved;
    }

    fn restoreMode(ctx: *Ctx, m: Mode) void {
        ctx.scene = m.scene;
        ctx.k = m.k;
        ctx.capture = m.capture;
    }

    /// Adds the pixels `finishLayer` left, inside the layer's rotation and
    /// opacity.
    fn placeCaptured(sc: *vector.Scene, r: *const Resolved, cap: *?raster.Bitmap, k: f32) Failed!void {
        const b = cap.* orelse return;
        const wrapped = r.rotate != 0 or r.opacity < 1;
        if (wrapped) try sc.add(.{ .begin = .{ .transform = .{
            .rotate = @floatCast(r.rotate),
            .pivot = .{ @floatCast(r.pivot[0]), @floatCast(r.pivot[1]) },
            .opacity = @floatCast(r.opacity),
        } } });
        try sc.add(.{ .raster = .{ .bitmap = b, .scale = k } });
        cap.* = null;
        if (wrapped) try sc.add(.end);
    }
};

/// Layers drawn on a bitmap of their own and then combined: a gradient
/// (fill, text or stroke), an image clipped to a shape or tinted. A vector render
/// keeps them as pixels.
fn paintsAlone(l: *const Layer, r: *const Resolved) bool {
    return r.gradient != null or r.stroke_gradient != null or (l.kind == .image and (r.clip.len >= 3 or r.radius > 0 or r.tint != null));
}

/// The gradient across the box (x, y, w, h) in bitmap pixels: linear along
/// `angle` (degrees clockwise, 0 from left to right), corner to corner as in
/// CSS; radial from the centre to the corners; conic around the centre,
/// starting at `angle` (degrees clockwise from the top).
fn gradientIn(g: ResolvedGradient, x: f32, y: f32, w: f32, h: f32) raster.Gradient {
    const angle = g.angle;
    const stops = g.stops;
    const cx = x + w / 2;
    const cy = y + h / 2;
    if (g.kind == .radial) return .{ .kind = .radial, .origin = .{ cx, cy }, .radius = @max(0.5, @sqrt(w * w + h * h) / 2), .stops = stops };
    if (g.kind == .conic) return .{ .kind = .conic, .origin = .{ cx, cy }, .start = @floatCast(angle * std.math.pi / 180), .stops = stops };
    const a: f32 = @floatCast(angle * std.math.pi / 180);
    const dx = @cos(a);
    const dy = @sin(a);
    const len = @max(0.5, @abs(w * dx) + @abs(h * dy));
    return .{ .origin = .{ cx - dx * len / 2, cy - dy * len / 2 }, .dir = .{ dx / len, dy / len }, .stops = stops };
}

/// `path` scaled by `k` and then moved by `d`.
fn mapPath(arena: Allocator, path: vector.Path, k: [2]f32, d: [2]f32) Allocator.Error!vector.Path {
    const M = struct {
        k: [2]f32,
        d: [2]f32,
        fn at(m: @This(), p: vector.Point) vector.Point {
            return .{ p[0] * m.k[0] + m.d[0], p[1] * m.k[1] + m.d[1] };
        }
    };
    const m: M = .{ .k = k, .d = d };
    const out = try arena.alloc(vector.Cmd, path.cmds.len);
    for (path.cmds, out) |cmd, *o| o.* = switch (cmd) {
        .move => |p| .{ .move = m.at(p) },
        .line => |p| .{ .line = m.at(p) },
        .quad => |q| .{ .quad = .{ m.at(q[0]), m.at(q[1]) } },
        .cubic => |q| .{ .cubic = .{ m.at(q[0]), m.at(q[1]), m.at(q[2]) } },
        .close => .close,
    };
    return .{ .cmds = out, .evenodd = path.evenodd };
}

fn hasConvolve(l: *const Layer) bool {
    for (l.effects) |eff| switch (eff.kind) {
        .crop, .fade => {},
        else => return true,
    };
    return false;
}

/// The pixel rectangle `Ctx.scratch` makes for a canvas rectangle at scale 1.
fn scratchRect(bb: [4]f64) vector.IRect {
    // Kept within 1e8 pixels of the origin (as clips are), so it fits in
    // integers however far out the shape reaches.
    const lim = 1e8;
    const keep = struct {
        fn f(v: f64) f64 {
            return if (std.math.isNan(v)) 0 else std.math.clamp(v, -lim, lim);
        }
    }.f;
    const x0 = @floor(keep(bb[0]));
    const y0 = @floor(keep(bb[1]));
    const x1 = @max(x0 + 1, @ceil(keep(bb[2])));
    const y1 = @max(y0 + 1, @ceil(keep(bb[3])));
    return .{ .x = @intFromFloat(x0), .y = @intFromFloat(y0), .w = @intFromFloat(x1 - x0), .h = @intFromFloat(y1 - y0) };
}

fn rectCorners(r: vector.IRect) [4]f32 {
    return .{ @floatFromInt(r.x), @floatFromInt(r.y), @floatFromInt(@as(i64, r.x) + r.w), @floatFromInt(@as(i64, r.y) + r.h) };
}

fn closeFrame(sc: *vector.Scene, n: usize) Allocator.Error!void {
    for (0..n) |_| try sc.add(.end);
}

fn addFill(sc: *vector.Scene, path: vector.Path, color: Color) Allocator.Error!void {
    if (color.a == 0) return;
    try sc.add(.{ .fill = .{ .path = path, .color = color } });
}

/// An arc of a whole turn or more is a ring, not a slice with a seam.
fn fullSweep(arc: [2]f64) bool {
    return @abs(arc[1] - arc[0]) >= 360;
}

/// Where a whole turn from the arc's start ends (clockwise or not, as the arc runs).
fn turnEnd(arc: [2]f64) f64 {
    return if (arc[1] < arc[0]) arc[0] - 360 else arc[0] + 360;
}

/// The layer's stroke along `path`. Dash patterns are even in length (an
/// odd pattern repeats twice, as in SVG), and empty when they are all 0.
fn addStroke(sc: *vector.Scene, path: vector.Path, r: *const Resolved) Allocator.Error!void {
    const s = r.stroke orelse return;
    if (s.width <= 0 or s.color.a == 0) return;
    var period: f32 = 0;
    for (s.dash) |d| period += d;
    var dash: []const f32 = &.{};
    if (s.dash.len > 0 and period > 0.01) {
        dash = if (s.dash.len % 2 == 1) try std.mem.concat(sc.allocator(), f32, &.{ s.dash, s.dash }) else try sc.allocator().dupe(f32, s.dash);
    }
    try sc.add(.{ .stroke = .{ .path = path, .color = s.color, .width = @floatCast(s.width), .dash = dash } });
}

/// Adds every glyph of a text walk to the scene in one color.
const GlyphPass = struct {
    scene: *vector.Scene,
    color: Color,
    stroke: f32 = 0,
    /// Font size, for faux bold.
    size: f32 = 0,

    fn add(p: *GlyphPass, g: text.Placed) Allocator.Error!void {
        if (g.icon != null) return;
        const thick: f32 = if (g.faux_bold) 2 * text.fauxBoldWidth(p.size) else 0;
        const glyph: vector.Item = .{ .glyph = .{
            .font = g.font,
            .gid = g.font.glyphIndex(g.cp),
            .x = g.x,
            .y = g.baseline,
            .scale = g.scale,
            .xscale = g.xscale,
            .color = p.color,
            .stroke = if (p.stroke > 0) p.stroke + thick else 0,
        } };
        try p.scene.add(glyph);
        // Faux bold: the glyph again as an outline in the same color.
        if (p.stroke == 0 and thick > 0) {
            var o = glyph;
            o.glyph.stroke = thick;
            try p.scene.add(o);
        }
    }
};

/// Draws the inline icons of rich text into pixels.
const IconPass = struct {
    ctx: *Ctx,
    target: *raster.Bitmap,
    r: *const Resolved,
    k: f32,

    fn add(p: *IconPass, g: text.Placed) Allocator.Error!void {
        const idx = g.icon orelse return;
        const k = p.k;
        const img = (try p.ctx.svgAt(p.r.icon_paths[idx], g.w * k, g.h * k)) orelse p.r.icons[idx] orelse return;
        const top = g.iconTop(p.r.layout.?.size);
        try raster.drawImage(p.ctx.gpa, p.target, img, g.x * k, top * k, g.w * k, g.h * k, .{ g.x * k, top * k, (g.x + g.w) * k, (top + g.h) * k }, true, 1);
    }
};

/// Adds the inline icons of rich text to a vector scene.
const IconScenePass = struct {
    ctx: *Ctx,
    scene: *vector.Scene,
    r: *const Resolved,

    fn add(p: *IconScenePass, g: text.Placed) Allocator.Error!void {
        const idx = g.icon orelse return;
        var img = p.r.icons[idx] orelse return;
        const top = g.iconTop(p.r.layout.?.size);
        const path = (try project.normalize(p.ctx.arena, p.r.icon_paths[idx])) orelse "";
        var bytes = p.ctx.assets.vfs.read(path) orelse "";
        // An SVG goes in as pixels at the scene's raster scale.
        if (try p.ctx.assets.sized(path, g.w * p.scene.raster_scale, g.h * p.scene.raster_scale)) |sv| {
            img = sv;
            bytes = "";
        }
        try p.scene.add(.{ .image = .{
            .image = img,
            .bytes = bytes,
            .rect = .{ g.x, top, g.w, g.h },
            .clip = .{ g.x, top, g.x + g.w, top + g.h },
            .smooth = true,
        } });
    }
};

/// `p` moved `d` pixels toward `toward` (not past it).
/// Length and half width of an arrowhead on a line `width` canvas pixels
/// wide (at least 6 by 4 pixels).
fn headSize(width: f32) [2]f32 {
    return .{ @max(6, width * 4), @max(4, width * 2.2) };
}

/// The arrowhead of a path end, in canvas pixels.
fn pathHead(end: pathdata.ArrowEnd, width: f32) [3][2]f32 {
    const hs = headSize(width);
    return raster.arrowHead(end.tip, end.from, hs[0], hs[1]);
}

fn pullBack(p: [2]f32, toward: [2]f32, d: f32) [2]f32 {
    const dx = toward[0] - p[0];
    const dy = toward[1] - p[1];
    const l = @sqrt(dx * dx + dy * dy);
    if (l < 1e-6) return p;
    const k = @min(d, l) / l;
    return .{ p[0] + dx * k, p[1] + dy * k };
}

/// The card's value for a param, or the default, or the type's zero value.
pub fn paramValue(d: *const Design, card: *const project.Card, pi: usize) Value {
    if (pi < card.values.len) if (card.values[pi]) |v| return v;
    const p = &d.params[pi];
    if (p.default) |v| return v;
    return switch (p.kind) {
        .number, .integer => .{ .number = 0 },
        .bool => .{ .bool = false },
        .text, .@"enum" => .{ .text = if (p.options.len > 0) p.options[0] else "" },
        .color => .{ .color = Color.transparent },
        .image => .{ .image = "" },
        .list => .{ .list = &.{} },
    };
}

fn eqlOpt(a: ?[]const u8, b: ?[]const u8) bool {
    if (a == null or b == null) return a == null and b == null;
    return std.mem.eql(u8, a.?, b.?);
}

/// A field of a resolved layer. Positions are moved by `-off` into the
/// frame of the layer that reads them.
fn readField(r: *const Resolved, path: []const []const u8, off: [2]f64) ?Value {
    const eq = std.mem.eql;
    if (path.len == 2) {
        const a = path[0];
        const b = path[1];
        if (eq(u8, a, "bounds")) {
            const left = r.left - off[0];
            const top = r.top - off[1];
            const v: f64 = if (eq(u8, b, "left")) left else if (eq(u8, b, "top")) top else if (eq(u8, b, "right")) left + r.w else if (eq(u8, b, "bottom")) top + r.h else if (eq(u8, b, "w")) r.w else if (eq(u8, b, "h")) r.h else if (eq(u8, b, "cx")) left + r.w / 2 else if (eq(u8, b, "cy")) top + r.h / 2 else return null;
            return .{ .number = v };
        }
        if (eq(u8, a, "box")) {
            const i: usize = if (eq(u8, b, "x")) 0 else if (eq(u8, b, "y")) 1 else if (eq(u8, b, "w")) 2 else 3;
            return .{ .number = if (i < 2) r.box[i] - off[i] else r.box[i] };
        }
        if (eq(u8, a, "at")) return .{ .number = if (eq(u8, b, "x")) r.at[0] - off[0] else r.at[1] - off[1] };
        if (eq(u8, a, "stroke")) {
            const s = r.stroke orelse return if (eq(u8, b, "width")) Value{ .number = 0 } else Value{ .color = Color.transparent };
            return if (eq(u8, b, "width")) .{ .number = s.width } else .{ .color = s.color };
        }
        return null;
    }
    const f = path[0];
    if (eq(u8, f, "opacity")) return .{ .number = r.opacity };
    if (eq(u8, f, "rotate")) return .{ .number = r.rotate };
    if (eq(u8, f, "visible")) return .{ .bool = r.visible };
    if (eq(u8, f, "fill")) return .{ .color = r.fill };
    if (eq(u8, f, "radius")) return .{ .number = r.radius };
    if (eq(u8, f, "color")) return .{ .color = r.color };
    if (eq(u8, f, "text")) return .{ .text = r.text };
    if (eq(u8, f, "size")) return .{ .number = r.size };
    if (eq(u8, f, "line_spacing")) return .{ .number = r.line_spacing };
    if (eq(u8, f, "tracking")) return .{ .number = r.tracking };
    if (eq(u8, f, "wrap")) return .{ .number = r.wrap orelse 0 };
    if (eq(u8, f, "max_lines")) return .{ .number = r.max_lines orelse 0 };
    if (eq(u8, f, "src")) return .{ .text = r.src };
    return null;
}

/// What `render.date`, `render.time` and `render.now` read.
pub const Clock = struct {
    date: []const u8 = "1970-01-01",
    time: []const u8 = "00:00:00",
    now: []const u8 = "1970-01-01T00:00:00Z",
};

/// The render's clock: `opts.now` shifted by the UTC offset, or `opts.date`
/// at midnight when there is no (valid) instant.
pub fn clockFor(arena: Allocator, opts: Options, project_offset: f64) Allocator.Error!Clock {
    const at_midnight: Clock = .{ .date = opts.date, .now = try std.fmt.allocPrint(arena, "{s}T00:00:00Z", .{opts.date}) };
    const now = opts.now orelse return at_midnight;
    const p = bdate.parse(now) catch return at_midnight;
    if (p.kind != .datetime) return at_midnight;
    const offset = opts.utc_offset orelse project_offset;
    const local = bdate.localFromUtc(arena, now, offset) catch |e| switch (e) {
        error.OutOfMemory => return error.OutOfMemory,
        error.BadDate, error.TooLong => return at_midnight,
    };
    const utc = bdate.localFromUtc(arena, now, 0) catch |e| switch (e) {
        error.OutOfMemory => return error.OutOfMemory,
        error.BadDate, error.TooLong => return at_midnight,
    };
    return .{ .date = local.date, .time = local.time, .now = try std.fmt.allocPrint(arena, "{s}T{s}Z", .{ utc.date, utc.time }) };
}

/// The pixels of the bitmap `renderCard` makes of a card at `scale`, or null
/// when the canvas size is an expression, which is only known once the card
/// is evaluated.
pub fn cardPixels(set: *const project.Set, index: usize, scale: f64) ?u64 {
    const own = set.cards[index].canvas;
    const size = struct {
        fn of(v: ?f64, p: ?design_mod.Prop) ?f64 {
            if (v) |x| return x;
            const n = (p orelse return null).node;
            return if (n.data == .number) n.data.number else null;
        }
    }.of;
    const w = (size(own.width, set.design.canvas_w) orelse return null) * scale;
    const h = (size(own.height, set.design.canvas_h) orelse return null) * scale;
    const max = limitF(limits.canvas_side);
    // Out of range (NaN too): nothing is drawn.
    if (!(w >= 0 and h >= 0 and w <= max and h <= max)) return 0;
    // Without a limit on the canvas the product can be past a u64.
    return std.math.lossyCast(u64, w * h);
}

/// Renders card `index` of `set`. Returns null when nothing could be drawn
/// (the reasons are in `diags`). The caller owns the returned bitmap.
pub fn renderCard(gpa: Allocator, assets: *Assets, set: *const project.Set, index: usize, opts: Options, diags: *diag.List) Allocator.Error!?raster.Bitmap {
    const d = set.design;
    if (!d.ok or index >= set.cards.len) return null;
    try assets.useFonts(d.fonts);
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const states = try arena.alloc(State, d.layers.len);
    @memset(states, .todo);
    const resolved = try arena.alloc(Resolved, d.layers.len);
    const instances = try arena.alloc(?[]Resolved, d.layers.len);
    @memset(instances, null);
    var ctx: Ctx = .{
        .gpa = gpa,
        .arena = arena,
        .assets = assets,
        .d = d,
        .card = &set.cards[index],
        .index = index,
        .lang = set.lang,
        .texts = set.texts,
        .opts = opts,
        .diags = diags,
        .states = states,
        .resolved = resolved,
        .instances = instances,
        .counts = try arena.alloc(u32, d.layers.len),
        .consts = try arena.alloc(?Value, d.consts.len),
        .const_memo = try arena.alloc(ConstMemo, d.consts.len),
        .frames = try arena.alloc(?Frame, d.layers.len),
        .frame_busy = try arena.alloc(bool, d.layers.len),
        .group_iters = try arena.alloc(?[]Frame, d.layers.len),
        .flows = try arena.alloc(?[]const []const FlowMove, d.layers.len),
        .flow_busy = try arena.alloc(bool, d.layers.len),
        .partial = try arena.alloc(?[]Resolved, d.layers.len),
        .partial_done = try arena.alloc(usize, d.layers.len),
    };
    @memset(ctx.counts, 0);
    @memset(ctx.consts, null);
    @memset(ctx.const_memo, .{});
    @memset(ctx.frames, null);
    @memset(ctx.frame_busy, false);
    @memset(ctx.group_iters, null);
    @memset(ctx.flows, null);
    @memset(ctx.flow_busy, false);
    @memset(ctx.partial, null);
    @memset(ctx.partial_done, 0);
    ctx.clock = try clockFor(arena, opts, set.utc_offset);

    // Canvas
    var e = ctx.newEnv();
    // A card's own `_width` and `_height` replace the design's; the rest of
    // the render, `canvas.w` and `canvas.h` included, sees the card's size.
    const own = ctx.card.canvas;
    const cw = own.width orelse ctx.num(&e, null, d.canvas_w.?) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Failed => return null,
    };
    const ch = own.height orelse ctx.num(&e, null, d.canvas_h.?) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Failed => return null,
    };
    const w = @round(cw);
    const h = @round(ch);
    if (!(w >= 1 and h >= 1)) {
        try ctx.report(.err, 3101, d.canvas_w.?.pos, null, try std.fmt.allocPrint(arena, "the canvas is {d} x {d}; both sides must be at least 1", .{ w, h }), null);
        return null;
    }
    if (w > limitF(limits.canvas_side) or h > limitF(limits.canvas_side)) {
        try ctx.report(.err, 5001, d.canvas_w.?.pos, null, try std.fmt.allocPrint(arena, "the canvas is {d} x {d}; the limit is {d} x {d}", .{ w, h, limits.canvas_side, limits.canvas_side }), null);
        return null;
    }
    ctx.canvas_w = w;
    ctx.canvas_h = h;
    var dpi: f64 = 0;
    var bleed: f64 = 0;
    if (own.dpi) |v| dpi = v else if (d.dpi) |p| dpi = ctx.num(&e, null, p) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Failed => 0,
    };
    if (own.bleed) |v| bleed = v else if (d.bleed) |p| bleed = ctx.num(&e, null, p) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Failed => 0,
    };
    if (!(dpi >= 0 and dpi <= 10000)) dpi = 0;
    ctx.dpi = dpi;
    bleed = std.math.clamp(bleed, 0, @min(w, h) / 2);
    e = ctx.newEnv();
    // A vector render has no pixels of its own: it works in canvas pixels,
    // and the parts it draws as pixels use the scene's raster scale.
    ctx.scene = if (opts.dry) null else opts.vector;
    ctx.k = if (ctx.scene == null and opts.scale > 0 and std.math.isFinite(opts.scale)) opts.scale else 1;
    const pw = @max(1, @round(w * ctx.k));
    const ph = @max(1, @round(h * ctx.k));
    if (ctx.scene == null and (pw > limitF(limits.canvas_side) or ph > limitF(limits.canvas_side))) {
        try ctx.report(.err, 5001, d.canvas_w.?.pos, null, try std.fmt.allocPrint(arena, "at {d}x the image would be {d} x {d} pixels; the limit is {d} x {d}", .{ ctx.k, pw, ph, limits.canvas_side, limits.canvas_side }), "choose a lower resolution");
        return null;
    }
    // With a raised canvas limit: the bitmap's size in bytes has to fit the
    // address space, which is 4 GB in the browser.
    if (ctx.scene == null and !opts.dry and pw * ph > limitF(limits_mod.max_bitmap_pixels)) {
        try ctx.report(.err, 5001, d.canvas_w.?.pos, null, try std.fmt.allocPrint(arena, "an image of {d} x {d} pixels is more than this program can hold in memory", .{ pw, ph }), "choose a lower resolution or a smaller canvas");
        return null;
    }
    var canvas = if (opts.dry or ctx.scene != null) try raster.Bitmap.init(gpa, 0, 0, 1, 1) else try raster.Bitmap.init(gpa, 0, 0, @intFromFloat(pw), @intFromFloat(ph));
    errdefer canvas.deinit(gpa);
    const filter_only = if (opts.filter) |f| f.mode == .only else false;
    if (d.background != null and !filter_only) {
        const bg = d.background.?;
        const v = ctx.eval(&e, null, bg) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Failed => Value{ .color = Color.transparent },
        };
        if (ctx.scene) |sc| {
            sc.background = if (v.color.a > 0) v.color else null;
        } else canvas.fill(raster.paint(v.color, 1));
    }
    if (ctx.scene) |sc| {
        sc.width = @intFromFloat(w);
        sc.height = @intFromFloat(h);
        sc.dpi = dpi;
        sc.bleed = bleed;
    }

    for (d.layers, 0..) |*l, li| {
        if (l.parent != null) continue;
        drawOne(&ctx, &canvas, l, li) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Failed => continue,
        };
    }
    if (ctx.drawn > limits.layers) try ctx.reportLayerLimit();
    canvas.dpi = dpi * ctx.k;
    canvas.bleed = bleed * ctx.k;
    canvas.scale = ctx.k;
    canvas.canvas_w = @intFromFloat(w);
    canvas.canvas_h = @intFromFloat(h);
    return canvas;
}

/// Renders card `index` of `set` into `scene` (a fresh one) as vectors, in
/// canvas pixels. Everything else about the render is as `renderCard`.
/// Returns false when nothing could be drawn (the reasons are in `diags`).
pub fn renderVector(gpa: Allocator, assets: *Assets, set: *const project.Set, index: usize, opts: Options, scene: *vector.Scene, diags: *diag.List) Allocator.Error!bool {
    var o = opts;
    o.vector = scene;
    var placeholder = (try renderCard(gpa, assets, set, index, o, diags)) orelse return false;
    placeholder.deinit(gpa);
    return true;
}

fn drawOne(ctx: *Ctx, canvas: *raster.Bitmap, l: *const Layer, li: usize) Failed!void {
    // Options.filter: hidden layers are evaluated and outlined, not drawn.
    var hide = false;
    const saved_inside = ctx.filter_inside;
    defer ctx.filter_inside = saved_inside;
    if (ctx.opts.filter) |f| {
        var listed = false;
        for (f.ids) |id| if (std.mem.eql(u8, id, l.id)) {
            listed = true;
            break;
        };
        switch (f.mode) {
            .except => hide = listed,
            .only => if (!ctx.filter_inside) {
                if (listed) ctx.filter_inside = true else hide = l.kind != .group;
            },
        }
    }
    if (l.repeat == null) {
        const r = try ctx.resolve(li);
        if (ctx.opts.outline) |o| try o.add(ctx.d, l, ctx.outline_instance, r);
        if (!r.visible or hide) return;
        if (l.kind == .group) return ctx.drawGroup(canvas, l, li, r);
        return ctx.drawLayer(canvas, l, r);
    }
    const list = try ctx.repeatInstances(li);
    if (l.kind == .group) {
        // Draw the layers inside once per iteration, in that iteration.
        const saved_instance = ctx.outline_instance;
        defer ctx.outline_instance = saved_instance;
        defer ctx.leaveIteration(li);
        for (list, 0..) |*r, i| {
            if (ctx.opts.outline) |o| try o.add(ctx.d, l, @intCast(i), r);
            if (!r.visible or hide) continue;
            ctx.enterIteration(li, i);
            ctx.outline_instance = @intCast(i);
            ctx.drawGroup(canvas, l, li, r) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                error.Failed => {},
            };
        }
        return;
    }
    for (list, 0..) |*r, i| {
        if (ctx.opts.outline) |o| try o.add(ctx.d, l, @intCast(i), r);
        if (r.visible and !hide) ctx.drawLayer(canvas, l, r) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Failed => {},
        };
    }
}

const test_design =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
    \\  "layers": [
    \\    { "id": "g", "type": "group", "layers": [
    \\      { "id": "a", "type": "rect", "box": { "x": 10, "y": 10, "w": 60, "h": 40 }, "fill": "#FF0000", "radius": 6 },
    \\      { "id": "zig", "type": "polygon", "closed": false, "points": [[10, 90], [60, 60], [110, 90], [160, 60]], "stroke": { "color": "#0000FF", "width": 5 } }
    \\    ] },
    \\    { "id": "h", "type": "group", "opacity": 0.5, "layers": [
    \\      { "id": "b", "type": "ellipse", "box": { "x": 120, "y": 10, "w": 60, "h": 40 }, "fill": "#00FF00" }
    \\    ] }
    \\  ]
    \\}
;

fn testRender(gpa: Allocator, opts: Options) !raster.Bitmap {
    return (try testRenderDesign(gpa, test_design, opts, null)).?;
}

/// Renders the one card of `design`; null (and the first error code in
/// `code`) when the card is not drawn.
fn testRenderDesign(gpa: Allocator, design: []const u8, opts: Options, code: ?*u16) !?raster.Bitmap {
    return testRenderFiles(gpa, design, &.{}, opts, code);
}

/// `testRenderDesign` with more files (path, bytes) in the project.
fn testRenderFiles(gpa: Allocator, design: []const u8, files: []const [2][]const u8, opts: Options, code: ?*u16) !?raster.Bitmap {
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("t.design.json", design);
    for (files) |f| try fs.put(f[0], f[1]);
    try fs.put("t.cards.json", "{ \"format\": 1, \"design\": \"t.design.json\", \"cards\": [{ \"id\": \"one\" }] }");
    var diags = diag.List.init(arena);
    const proj = try project.load(arena, fs.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    const b = try renderCard(gpa, &assets, &proj.sets[0], 0, opts, &diags);
    if (code) |out| for (diags.items.items) |d| if (d.severity == .err) {
        out.* = d.code;
        break;
    };
    return b;
}

fn pixel(b: *const raster.Bitmap, x: usize, y: usize) [4]u16 {
    return b.px[(y * b.w + x) * 4 ..][0..4].*;
}

test "proxy render is the full render at a smaller size" {
    const gpa = std.testing.allocator;
    var full = try testRender(gpa, .{});
    defer full.deinit(gpa);
    var half = try testRender(gpa, .{ .scale = 0.5 });
    defer half.deinit(gpa);
    try std.testing.expectEqual(@as(u32, 100), half.w);
    try std.testing.expectEqual(@as(u32, 50), half.h);
    try std.testing.expectEqual(@as(u32, 200), half.canvas_w);
    try std.testing.expectEqual(@as(u32, 100), half.canvas_h);
    // Each proxy pixel is close to the average of the 2 x 2 full pixels.
    var worst: f32 = 0;
    for (0..half.h) |y| for (0..half.w) |x| for (0..4) |ch| {
        var sum: f32 = 0;
        for ([_][2]usize{ .{ 0, 0 }, .{ 1, 0 }, .{ 0, 1 }, .{ 1, 1 } }) |o| sum += @floatFromInt(pixel(&full, x * 2 + o[0], y * 2 + o[1])[ch]);
        const d = @abs(sum / 4 - @as(f32, @floatFromInt(pixel(&half, x, y)[ch])));
        // Edges differ a little (coverage is sampled at the coarser grid);
        // flat areas must match.
        worst = @max(worst, d);
    };
    try std.testing.expect(worst < 65535 * 0.35);
    try std.testing.expectEqual(pixel(&full, 40, 30), pixel(&half, 20, 15));
}

test "export at a larger scale is the full render at a larger size" {
    const gpa = std.testing.allocator;
    var full = try testRender(gpa, .{});
    defer full.deinit(gpa);
    var double = try testRender(gpa, .{ .scale = 2 });
    defer double.deinit(gpa);
    try std.testing.expectEqual(@as(u32, 400), double.w);
    try std.testing.expectEqual(@as(u32, 200), double.h);
    try std.testing.expectEqual(@as(u32, 200), double.canvas_w);
    try std.testing.expectEqual(@as(f64, 2), double.scale);
    // Each 1x pixel is close to the average of the 2 x 2 pixels at 2x.
    var worst: f32 = 0;
    for (0..full.h) |y| for (0..full.w) |x| for (0..4) |ch| {
        var sum: f32 = 0;
        for ([_][2]usize{ .{ 0, 0 }, .{ 1, 0 }, .{ 0, 1 }, .{ 1, 1 } }) |o| sum += @floatFromInt(pixel(&double, x * 2 + o[0], y * 2 + o[1])[ch]);
        worst = @max(worst, @abs(sum / 4 - @as(f32, @floatFromInt(pixel(&full, x, y)[ch]))));
    };
    try std.testing.expect(worst < 65535 * 0.35);
    // Flat areas match: the rect, the stroke's middle, the translucent ellipse.
    try std.testing.expectEqual(pixel(&full, 40, 30), pixel(&double, 80, 60));
    try std.testing.expectEqual(pixel(&full, 60, 60), pixel(&double, 120, 120));
    try std.testing.expectEqual(pixel(&full, 150, 30), pixel(&double, 300, 60));
}

test "export scale keeps the print size and scales text" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50, "dpi": 300, "bleed": 4, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "t", "type": "text", "text": "Hi", "at": { "x": 10, "y": 10 }, "size": 20, "color": "#000000" }
        \\  ]
        \\}
    ;
    var one = (try testRenderDesign(gpa, design, .{}, null)).?;
    defer one.deinit(gpa);
    var three = (try testRenderDesign(gpa, design, .{ .scale = 3 }, null)).?;
    defer three.deinit(gpa);
    try std.testing.expectEqual(@as(u32, 300), three.w);
    try std.testing.expectEqual(@as(f64, 900), three.dpi);
    try std.testing.expectEqual(@as(f64, 12), three.bleed);
    // The ink of the text: three times as wide and tall, give or take the
    // pixel rounding at the edges.
    const ink = struct {
        fn box(b: *const raster.Bitmap) [4]usize {
            var r: [4]usize = .{ b.w, b.h, 0, 0 };
            for (0..b.h) |y| for (0..b.w) |x| if (pixel(b, x, y)[0] < 32768) {
                r = .{ @min(r[0], x), @min(r[1], y), @max(r[2], x + 1), @max(r[3], y + 1) };
            };
            return r;
        }
    }.box;
    const a = ink(&one);
    const b = ink(&three);
    try std.testing.expect(a[2] > a[0] and a[3] > a[1]);
    for (0..4) |i| {
        const want: f64 = @floatFromInt(a[i] * 3);
        const got: f64 = @floatFromInt(b[i]);
        try std.testing.expect(@abs(got - want) <= 4);
    }
}

test "the layer and repeat limits follow limits.current" {
    const gpa = std.testing.allocator;
    const saved = limits_mod.current;
    defer limits_mod.current = saved;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 60, "height": 40, "background": "#FFFFFF" },
        \\  "params": { "n": { "type": "integer", "default": 600 } },
        \\  "layers": [
        \\    { "id": "dot", "type": "rect", "repeat": { "count": "n" }, "box": { "x": "i % 60", "y": "floor(i / 60)", "w": 1, "h": 1 }, "fill": "#000000" }
        \\  ]
        \\}
    ;
    const run = struct {
        fn code(g: Allocator, d: []const u8) !u16 {
            var found: u16 = 0;
            if (try testRenderDesign(g, d, .{}, &found)) |bmp| {
                var b = bmp;
                b.deinit(g);
            }
            return found;
        }
    }.code;
    // 600 layers: over the default of 500, the unchanged error.
    try std.testing.expectEqual(@as(u16, 5001), try run(gpa, design));
    // Raised, and unlimited.
    limits_mod.current.layers = 1000;
    try std.testing.expectEqual(@as(u16, 0), try run(gpa, design));
    limits_mod.current.layers = limits_mod.no_count_limit;
    try std.testing.expectEqual(@as(u16, 0), try run(gpa, design));
    // Lowered below the design.
    limits_mod.current.layers = 599;
    try std.testing.expectEqual(@as(u16, 5001), try run(gpa, design));
    // One repeat of 1500: the repeat limit of 1000 stops it until that is raised too.
    const big = try std.mem.replaceOwned(u8, gpa, design, "\"default\": 600", "\"default\": 1500");
    defer gpa.free(big);
    limits_mod.current.layers = limits_mod.no_count_limit;
    try std.testing.expectEqual(@as(u16, 5001), try run(gpa, big));
    limits_mod.current.iterations = 2000;
    try std.testing.expectEqual(@as(u16, 0), try run(gpa, big));
}

test "export scale over the side limit is an error" {
    const gpa = std.testing.allocator;
    var code: u16 = 0;
    // 200 x 100 at 60x would be 12000 pixels wide.
    try std.testing.expect(try testRenderDesign(gpa, test_design, .{ .scale = 60 }, &code) == null);
    try std.testing.expectEqual(@as(u16, 5001), code);
    // 50x is exactly 10000 x 5000: allowed (checked without drawing).
    code = 0;
    var b = (try testRenderDesign(gpa, test_design, .{ .scale = 50, .dry = true }, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
}

test "layer filter" {
    const gpa = std.testing.allocator;
    var only = try testRender(gpa, .{ .filter = .{ .ids = &.{"g"}, .mode = .only } });
    defer only.deinit(gpa);
    // No background, the group's rect is there, the other group is not.
    try std.testing.expectEqual([4]u16{ 0, 0, 0, 0 }, pixel(&only, 190, 5));
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&only, 40, 30));
    try std.testing.expectEqual(@as(u16, 0), pixel(&only, 150, 30)[3]);
    var except = try testRender(gpa, .{ .filter = .{ .ids = &.{"a"}, .mode = .except } });
    defer except.deinit(gpa);
    try std.testing.expectEqual([4]u16{ 65535, 65535, 65535, 65535 }, pixel(&except, 40, 30));
    try std.testing.expect(pixel(&except, 150, 30)[0] < 65535);
}

test "look hash: a refactor that draws the same pixels keeps it, a changed image does not" {
    const gpa = std.testing.allocator;
    var plain = try testRender(gpa, .{});
    defer plain.deinit(gpa);
    // The same picture through a constant, a function and a param.
    const refactored =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
        \\  "params": { "red": { "type": "color", "default": "#FF0000" } },
        \\  "consts": { "left": 10 },
        \\  "functions": { "twice": { "args": ["v"], "expr": "v * 2" } },
        \\  "layers": [
        \\    { "id": "g", "type": "group", "layers": [
        \\      { "id": "a", "type": "rect", "box": { "x": "left", "y": 10, "w": "twice(30)", "h": 40 }, "fill": "red", "radius": 6 },
        \\      { "id": "zig", "type": "polygon", "closed": false, "points": [[10, 90], [60, 60], [110, 90], [160, 60]], "stroke": { "color": "#0000FF", "width": 5 } }
        \\    ] },
        \\    { "id": "h", "type": "group", "opacity": 0.5, "layers": [
        \\      { "id": "b", "type": "ellipse", "box": { "x": 120, "y": 10, "w": 60, "h": 40 }, "fill": "#00FF00" }
        \\    ] }
        \\  ]
        \\}
    ;
    var same = (try testRenderDesign(gpa, refactored, .{}, null)).?;
    defer same.deinit(gpa);
    try std.testing.expectEqual(plain.lookHash(), same.lookHash());

    const with_image =
        \\{ "format": 1, "name": "t", "canvas": { "width": 4, "height": 4 },
        \\  "layers": [{ "id": "i", "type": "image", "src": "a.svg", "box": { "x": 0, "y": 0, "w": 4, "h": 4 } }] }
    ;
    const red_svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"4\" height=\"4\"><rect width=\"4\" height=\"4\" fill=\"#f00\"/></svg>";
    const blue_svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"4\" height=\"4\"><rect width=\"4\" height=\"4\" fill=\"#00f\"/></svg>";
    var red = (try testRenderFiles(gpa, with_image, &.{.{ "a.svg", red_svg }}, .{}, null)).?;
    defer red.deinit(gpa);
    var blue = (try testRenderFiles(gpa, with_image, &.{.{ "a.svg", blue_svg }}, .{}, null)).?;
    defer blue.deinit(gpa);
    try std.testing.expect(red.lookHash() != blue.lookHash());
    try std.testing.expect(red.lookHash() != plain.lookHash());
}

test "a rotated group without effects gets a scratch bitmap of its children, not of the canvas" {
    // A 50 x 50 child on a 2000 x 2000 canvas, turned 30 degrees.
    const box = Ctx.plainGroupBox(.{ 100, 100, 150, 150 }, 30, .{ 125, 125 }, 2000, 2000);
    try std.testing.expect(box[2] - box[0] <= 50 + 2 * 64 + 2);
    try std.testing.expect(box[3] - box[1] <= 50 + 2 * 64 + 2);
    // Children far off the canvas are cut to what can turn into view.
    const far = Ctx.plainGroupBox(.{ -5000, 0, 100, 100 }, 90, .{ 50, 50 }, 200, 200);
    try std.testing.expect(far[0] >= -200 and far[2] <= 166);
    // Not turned: never more than the canvas.
    const flat = Ctx.plainGroupBox(.{ -500, -500, 5000, 5000 }, 0, .{ 0, 0 }, 300, 200);
    try std.testing.expectEqual([4]f64{ -2, -2, 302, 202 }, flat);
}

test "layers at huge coordinates are drawn or left out, never a failed cast" {
    const gpa = std.testing.allocator;
    var b = (try testRenderDesign(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "r", "type": "rect", "radius": 5, "fill": "#FF0000", "box": { "x": -3e9, "y": 0, "w": 6e9, "h": 50 } },
        \\    { "id": "t", "type": "rect", "rotate": 30, "opacity": 0.5, "fill": "#00FF00", "box": { "x": 1e30, "y": 0, "w": 10, "h": 10 } },
        \\    { "id": "s", "type": "rect", "fill": "#0000FF", "box": { "x": -1e20, "y": 0, "w": 10, "h": 10 }, "effects": [{ "type": "shadow", "x": 2, "y": 2, "blur": 2 }] }
        \\  ] }
    , .{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 100, 25));
}

test "a translucent or rotated group keeps what grandchildren draw past their group" {
    // A shadow 150 pixels to the right, a wide stroke and a turned bar,
    // each inside a plain group inside a translucent (or turned) group:
    // the outer group's scratch bitmap must reach them all.
    const gpa = std.testing.allocator;
    var b = (try testRenderDesign(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 400, "height": 300, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "g1", "type": "group", "opacity": 0.8, "layers": [
        \\      { "id": "inner", "type": "group", "layers": [
        \\        { "id": "sh", "type": "rect", "box": { "x": 20, "y": 20, "w": 40, "h": 40 }, "fill": "#FF0000", "effects": [{ "type": "shadow", "x": 150, "y": 0, "blur": 0, "color": "#0000FF" }] },
        \\        { "id": "ln", "type": "polygon", "closed": false, "points": [[150, 250], [250, 250]], "stroke": { "color": "#00FF00", "width": 200 } }
        \\      ] }
        \\    ] },
        \\    { "id": "g2", "type": "group", "rotate": 1, "layers": [
        \\      { "id": "inner2", "type": "group", "layers": [
        \\        { "id": "bar", "type": "rect", "rotate": 90, "box": { "x": 340, "y": -100, "w": 280, "h": 10 }, "fill": "#000000" }
        \\      ] }
        \\    ] },
        \\    { "id": "g3", "type": "group", "opacity": 0.9, "layers": [
        \\      { "id": "rep", "type": "group", "repeat": { "count": 2, "index": "k" }, "translate": { "x": "k * 20", "y": 0 }, "layers": [
        \\        { "id": "dot", "type": "rect", "box": { "x": 20, "y": 270, "w": 10, "h": 10 }, "fill": "#FF0000", "effects": [{ "type": "shadow", "x": 300, "y": 0, "blur": 0, "color": "#0000FF" }] }
        \\      ] }
        \\    ] }
        \\  ] }
    , .{}, null)).?;
    defer b.deinit(gpa);
    // The shadow (blue under 0.8 opacity).
    const sh = pixel(&b, 190, 40);
    try std.testing.expect(sh[2] > 60000 and sh[0] < 20000);
    // The stroke 100 pixels above its line (green).
    const st = pixel(&b, 200, 160);
    try std.testing.expect(st[1] > 60000 and st[0] < 20000);
    // The bar turned down around its corner: x = 330 to 340, y = -100 to 180.
    const bar = pixel(&b, 335, 50);
    try std.testing.expect(bar[0] < 10000 and bar[1] < 10000);
    // The shadow of the second iteration of a repeated group: x = 340 to 350.
    const rep = pixel(&b, 345, 275);
    try std.testing.expect(rep[2] > 60000 and rep[0] < 20000);
}

/// Renders `design` with a 2 x 1 picture "p.png" (red, blue) and "p.svg"
/// (40 x 20: red left half, blue right half); the first warning code goes
/// to `warn`.
fn testRenderPicture(gpa: Allocator, design: []const u8, warn: ?*u16) !?raster.Bitmap {
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var pic = try raster.Bitmap.init(gpa, 0, 0, 2, 1);
    defer pic.deinit(gpa);
    @memcpy(pic.px, &[8]u16{ 65535, 0, 0, 65535, 0, 0, 65535, 65535 });
    const png = try raster.encodePng(gpa, &pic, false);
    defer gpa.free(png);
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("t.design.json", design);
    try fs.put("p.png", png);
    try fs.put("p.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"20\"><rect width=\"20\" height=\"20\" fill=\"#f00\"/><rect x=\"20\" width=\"20\" height=\"20\" fill=\"#00f\"/></svg>");
    try fs.put("t.cards.json", "{ \"format\": 1, \"design\": \"t.design.json\", \"cards\": [{ \"id\": \"one\" }] }");
    var diags = diag.List.init(arena);
    const proj = try project.load(arena, fs.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    const b = try renderCard(gpa, &assets, &proj.sets[0], 0, .{}, &diags);
    if (warn) |out| for (diags.items.items) |d| if (d.severity == .warning) {
        out.* = d.code;
        break;
    };
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    return b;
}

test "image source: one cell of a sprite sheet, with auto size, from a PNG and an SVG" {
    const gpa = std.testing.allocator;
    var b = (try testRenderPicture(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 40, "height": 20 },
        \\  "layers": [
        \\    { "id": "p", "type": "image", "src": "p.png", "smoothing": "nearest", "source": { "x": 1, "y": 0, "w": 1, "h": 1 }, "box": { "x": 0, "y": 0, "w": 10, "h": "auto" } },
        \\    { "id": "s", "type": "image", "src": "p.svg", "source": { "x": "10 + 10", "y": 0, "w": 20, "h": 20 }, "box": { "x": 20, "y": 0, "w": 10, "h": 10 } }
        \\  ] }
    , null)).?;
    defer b.deinit(gpa);
    // Blue only, and 10 x 10: the cell is square.
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 1, 1));
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 8, 8));
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 5, 12)[3]);
    // The right half of the SVG.
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 21, 1));
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 28, 8));
}

test "image source of an SVG draws only that part, sharp and tinted at any zoom, and keeps nothing" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    // Eight stripes of 50 x 200: red, green, blue, yellow, cyan, magenta,
    // black, grey; and a currentColor field with a dot at (1, 1).
    try fs.put("s.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"400\" height=\"200\"><rect x=\"0\" width=\"50\" height=\"200\" fill=\"#ff0000\"/><rect x=\"50\" width=\"50\" height=\"200\" fill=\"#00ff00\"/><rect x=\"100\" width=\"50\" height=\"200\" fill=\"#0000ff\"/><rect x=\"150\" width=\"50\" height=\"200\" fill=\"#ffff00\"/><rect x=\"200\" width=\"50\" height=\"200\" fill=\"#00ffff\"/><rect x=\"250\" width=\"50\" height=\"200\" fill=\"#ff00ff\"/><rect x=\"300\" width=\"50\" height=\"200\" fill=\"#000000\"/><rect x=\"350\" width=\"50\" height=\"200\" fill=\"#888888\"/></svg>");
    try fs.put("c.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"400\" height=\"200\"><rect width=\"400\" height=\"200\" fill=\"currentColor\"/><circle cx=\"1\" cy=\"1\" r=\"0.5\" fill=\"#000\"/></svg>");
    try fs.put("t.design.json",
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "params": { "src": { "type": "text", "default": "s.svg" }, "sx": { "type": "number", "default": 0 }, "sw": { "type": "number", "default": 4 } },
        \\  "layers": [
        \\    { "id": "s", "type": "image", "src": "s.svg", "visible": "src == 's.svg'", "source": { "x": "sx", "y": 0, "w": "sw", "h": "sw" }, "box": { "x": 0, "y": 0, "w": 100, "h": 100 } },
        \\    { "id": "c", "type": "image", "src": "c.svg", "visible": "src == 'c.svg'", "tint": "#00FF00", "source": { "x": "sx", "y": 0, "w": "sw", "h": "sw" }, "box": { "x": 0, "y": 0, "w": 100, "h": 100 } }
        \\  ] }
    );
    try fs.put("t.cards.json",
        \\{ "format": 1, "design": "t.design.json", "cards": [
        \\  { "id": "black", "sx": 302, "sw": 4 }, { "id": "grey", "sx": 380, "sw": 4 },
        \\  { "id": "dot", "src": "c.svg", "sw": 2 }, { "id": "near", "sx": 302, "sw": 4.5 } ] }
    );
    var diags = diag.List.init(arena);
    const proj = try project.load(arena, fs.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    const want = [_]struct { card: usize, px: [2]usize, rgb: [3]u16 }{
        // 4 x 4 pixels at x 302 of 400, zoomed 25 times: inside the black stripe.
        .{ .card = 0, .px = .{ 50, 50 }, .rgb = .{ 0, 0, 0 } },
        .{ .card = 1, .px = .{ 50, 50 }, .rgb = .{ 0x8888, 0x8888, 0x8888 } },
        // 50 times: tinted green around the dot, which is sharp in the middle.
        .{ .card = 2, .px = .{ 2, 2 }, .rgb = .{ 0, 65535, 0 } },
        .{ .card = 2, .px = .{ 50, 50 }, .rgb = .{ 0, 0, 0 } },
        .{ .card = 3, .px = .{ 50, 50 }, .rgb = .{ 0, 0, 0 } },
    };
    for (want) |wnt| {
        var b = (try renderCard(gpa, &assets, &proj.sets[0], wnt.card, .{}, &diags)).?;
        defer b.deinit(gpa);
        const p = pixel(&b, wnt.px[0], wnt.px[1]);
        try std.testing.expectEqual(wnt.rgb, [3]u16{ p[0], p[1], p[2] });
        // Only the two files themselves are kept, not a picture per zoom.
        try std.testing.expect(assets.images.count() <= 2);
    }
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
}

test "image flip mirrors the picture, also an expression, and source outside the picture is warning 3216" {
    const gpa = std.testing.allocator;
    var b = (try testRenderPicture(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 40, "height": 20 },
        \\  "layers": [
        \\    { "id": "a", "type": "image", "src": "p.png", "smoothing": "nearest", "flip": "x", "box": { "x": 0, "y": 0, "w": 20, "h": 10 } },
        \\    { "id": "b", "type": "image", "src": "p.png", "smoothing": "nearest", "flip": "1 > 0 ? 'both' : 'none'", "box": { "x": 20, "y": 0, "w": 20, "h": 10 } },
        \\    { "id": "c", "type": "image", "src": "p.png", "smoothing": "nearest", "flip": "y", "box": { "x": 0, "y": 10, "w": 20, "h": 10 } }
        \\  ] }
    , null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 2, 5));
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 17, 5));
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 22, 5));
    // Top to bottom only: a picture one pixel high looks the same.
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 2, 15));

    var warn: u16 = 0;
    var out = (try testRenderPicture(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 40, "height": 20 },
        \\  "layers": [
        \\    { "id": "p", "type": "image", "src": "p.png", "source": { "x": 5, "y": 0, "w": 1, "h": 1 }, "box": { "x": 0, "y": 0, "w": 10, "h": 10 } }
        \\  ] }
    , &warn)).?;
    defer out.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 3216), warn);
    try std.testing.expectEqual(@as(u16, 0), pixel(&out, 5, 5)[3]);
}

test "image source and flip in a vector scene" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var pic = try raster.Bitmap.init(gpa, 0, 0, 2, 1);
    defer pic.deinit(gpa);
    @memcpy(pic.px, &[8]u16{ 65535, 0, 0, 65535, 0, 0, 65535, 65535 });
    const png = try raster.encodePng(gpa, &pic, false);
    defer gpa.free(png);
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("t.design.json",
        \\{ "format": 1, "name": "t", "canvas": { "width": 40, "height": 20 },
        \\  "layers": [{ "id": "p", "type": "image", "src": "p.png", "flip": "x", "source": { "x": 0, "y": 0, "w": 2, "h": 1 }, "box": { "x": 0, "y": 0, "w": 20, "h": 10 } }] }
    );
    try fs.put("p.png", png);
    try fs.put("t.cards.json", "{ \"format\": 1, \"design\": \"t.design.json\", \"cards\": [{ \"id\": \"one\" }] }");
    var diags = diag.List.init(arena);
    const proj = try project.load(arena, fs.vfs(), &diags);
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    var scene = vector.Scene.init(gpa);
    defer scene.deinit();
    try std.testing.expect(try renderVector(gpa, &assets, &proj.sets[0], 0, .{}, &scene, &diags));
    var found = false;
    for (scene.items.items) |it| if (it == .image) {
        found = true;
        // Mirrored pixels, not the file's bytes.
        try std.testing.expectEqualStrings("", it.image.bytes);
        try std.testing.expectEqual(@as(u16, 65535), it.image.image.px[2]);
    };
    try std.testing.expect(found);
}

test "plain and translucent groups" {
    const gpa = std.testing.allocator;
    var b = try testRender(gpa, .{});
    defer b.deinit(gpa);
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 40, 30));
    // Half-transparent green over white.
    const p = pixel(&b, 150, 30);
    try std.testing.expect(p[0] > 32000 and p[0] < 33500);
    try std.testing.expectEqual(@as(u16, 65535), p[1]);
}

/// A project with one design and one card, and the vector scene of the card.
/// The scene points into the assets (fonts, images), so they live together.
const VectorRig = struct {
    arena_state: std.heap.ArenaAllocator,
    fs: project.MemFs,
    assets: Assets,
    scene: vector.Scene,

    fn init(rig: *VectorRig, gpa: Allocator, design: []const u8) !void {
        return rig.initWithFiles(gpa, design, &.{});
    }

    /// `files` are more project files: path, content.
    fn initWithFiles(rig: *VectorRig, gpa: Allocator, design: []const u8, files: []const [2][]const u8) !void {
        rig.arena_state = std.heap.ArenaAllocator.init(gpa);
        rig.fs = project.MemFs.init(gpa);
        for (files) |f| try rig.fs.put(f[0], f[1]);
        try rig.fs.put("t.design.json", design);
        try rig.fs.put("t.cards.json", "{ \"format\": 1, \"design\": \"t.design.json\", \"cards\": [{ \"id\": \"one\" }] }");
        const arena = rig.arena_state.allocator();
        var diags = diag.List.init(arena);
        const proj = try project.load(arena, rig.fs.vfs(), &diags);
        try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
        rig.assets = Assets.init(gpa, rig.fs.vfs());
        rig.scene = vector.Scene.init(gpa);
        try std.testing.expect(try renderVector(gpa, &rig.assets, &proj.sets[0], 0, .{}, &rig.scene, &diags));
    }

    fn deinit(rig: *VectorRig) void {
        rig.scene.deinit();
        rig.assets.deinit();
        rig.fs.deinit();
        rig.arena_state.deinit();
    }
};

test "vector scene of a path with huge coordinates" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 200, "height": 100 },
        \\  "layers": [
        \\    { "id": "far", "type": "path", "d": "M0 0 L 900000000000000 900000000000000 L -900000000000000 5 Z", "fill": "#FF0000", "rotate": 30 },
        \\    { "id": "cover", "type": "path", "d": "M0 0 L0.0000001 0 L0 0.0000001 Z M 900000000000000 900000000000000 L -900000000000000 5 Z", "box": { "x": 0, "y": 0, "w": 100, "h": 100 }, "fit": "cover", "fill": "#00FF00", "effects": [ { "type": "fade", "side": "left", "length": 10 } ] },
        \\    { "id": "arc", "type": "path", "d": "M0 0 A 900000000000000 900000000000000 0 1 1 1 0 Z", "fill": "#0000FF", "opacity": 0.5 }
        \\  ] }
    );
    defer rig.deinit();
    var fills: usize = 0;
    for (rig.scene.items.items) |it| fills += @intFromBool(it == .fill);
    try std.testing.expect(fills >= 3);
}

test "vector scene of a plain design" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa, test_design);
    defer rig.deinit();
    const scene = &rig.scene;
    try std.testing.expectEqual(@as(u32, 200), scene.width);
    try std.testing.expect(scene.background.?.eql(Color.white));
    const items = scene.items.items;
    // Rect, polyline, then the translucent group around the ellipse.
    try std.testing.expectEqual(@as(usize, 5), items.len);
    try std.testing.expect(items[0] == .fill);
    // Move, four corner cubics joined by three lines, close (the fourth line is implied).
    try std.testing.expectEqual(@as(usize, 9), items[0].fill.path.cmds.len);
    try std.testing.expect(items[1] == .stroke);
    try std.testing.expectEqual(@as(f32, 5), items[1].stroke.width);
    try std.testing.expectEqual(@as(usize, 4), items[1].stroke.path.cmds.len);
    try std.testing.expectApproxEqAbs(@as(f32, 0.5), items[2].begin.transform.opacity, 0.0001);
    try std.testing.expect(items[3] == .fill);
    try std.testing.expect(items[4] == .end);
}

const shapes_design =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 300, "height": 200 },
    \\  "layers": [
    \\    { "id": "pie", "type": "ellipse", "box": { "x": 10, "y": 10, "w": 60, "h": 60 }, "fill": "#00FF00", "arc": { "start": 0, "end": 90 }, "stroke": { "color": "#000000", "width": 2 } },
    \\    { "id": "curve", "type": "ellipse", "box": { "x": 80, "y": 10, "w": 60, "h": 60 }, "fill": "#00FF00", "arc": { "start": 0, "end": 270, "pie": false }, "stroke": { "color": "#000000", "width": 2, "dash": [5, 3, 2] } },
    \\    { "id": "line", "type": "polygon", "closed": false, "points": [[10, 100], [100, 100], [100, 150]], "stroke": { "color": "#FF0000", "width": 4, "arrow": "both" } },
    \\    { "id": "turn", "type": "rect", "box": { "x": 150, "y": 100, "w": 60, "h": 40 }, "fill": "#0000FF", "rotate": 30, "opacity": 0.5 },
    \\    { "id": "cut", "type": "rect", "box": { "x": 10, "y": 20, "w": 100, "h": 50 }, "fill": "#FF00FF", "effects": [{ "type": "crop", "side": "left", "length": 20 }, { "type": "fade", "side": "right", "length": 30 }] },
    \\    { "id": "sharp", "type": "rect", "box": { "x": 200, "y": 20, "w": 40, "h": 40 }, "fill": "#FF8800", "rotate": 10, "effects": [{ "type": "sharpen" }] },
    \\    { "id": "words", "type": "text", "text": "Hi ⚄", "at": { "x": 20, "y": 160 }, "size": 24, "stroke": { "color": "#FFFFFF", "width": 2 } }
    \\  ]
    \\}
;

test "vector scene of arcs, dashes, arrows and effects" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa, shapes_design);
    defer rig.deinit();
    const scene = &rig.scene;
    const items = scene.items.items;
    // The pie is filled, closed through the centre; the curve is only stroked.
    try std.testing.expect(items[0] == .fill and items[0].fill.path.cmds[0] == .move and items[0].fill.path.cmds[items[0].fill.path.cmds.len - 1] == .close);
    try std.testing.expect(items[1] == .stroke);
    try std.testing.expect(items[2] == .stroke);
    try std.testing.expect(items[2].stroke.dash.len == 6);
    try std.testing.expectEqualSlices(f32, &.{ 5, 3, 2, 5, 3, 2 }, items[2].stroke.dash);
    // The polyline with two arrowheads: its stroke, then a triangle at each end.
    try std.testing.expect(items[3] == .stroke and items[4] == .fill and items[5] == .fill);
    try std.testing.expectEqual(@as(usize, 4), items[4].fill.path.cmds.len);
    // Rotation and opacity wrap the rectangle.
    const turn = items[6].begin.transform;
    try std.testing.expectEqual(@as(f32, 30), turn.rotate);
    try std.testing.expectEqual(@as(f32, 0.5), turn.opacity);
    try std.testing.expectEqual(@as(f32, 150), turn.pivot[0]);
    try std.testing.expect(items[7] == .fill and items[8] == .end);
    // The fade is outside the crop (it works on what the crop left): the
    // scratch bitmap is 104 x 54 at (8, 18); 20 pixels go from the left.
    const fade = items[9].begin.fade;
    try std.testing.expectEqual(raster.Side.right, fade.side);
    try std.testing.expectEqual(@as(f32, 30), fade.len);
    try std.testing.expectEqualSlices(f32, &.{ 8, 18, 92, 72 }, &fade.rect);
    const crop = items[10].begin.crop;
    try std.testing.expectEqualSlices(f32, &.{ 28, 18, 112, 72 }, &crop.clip);
    try std.testing.expectEqual(@as(f32, -20), crop.dx);
    try std.testing.expectEqual(@as(f32, 0), crop.dy);
    try std.testing.expect(items[11] == .fill and items[12] == .end and items[13] == .end);
    // The convolve effect cannot be a vector: pixels at the raster scale,
    // still inside the layer's rotation.
    try std.testing.expect(items[14].begin == .transform);
    const px = items[15].raster;
    try std.testing.expectEqual(@as(f32, 2), px.scale);
    try std.testing.expect(px.bitmap.w > 40 * 2);
    try std.testing.expect(items[16] == .end);
    // Text: every glyph's outline pass comes before any fill pass, and the
    // die face comes from the symbol font.
    var strokes: usize = 0;
    var fills: usize = 0;
    var seen_fill = false;
    var fonts: [2]?*const text.Font = .{ null, null };
    for (items[17..]) |it| {
        const g = it.glyph;
        if (g.stroke > 0) {
            try std.testing.expect(!seen_fill);
            try std.testing.expectEqual(@as(f32, 4), g.stroke);
            strokes += 1;
        } else {
            seen_fill = true;
            fills += 1;
        }
        if (fonts[0] == null) fonts[0] = g.font else if (fonts[0] != g.font) fonts[1] = g.font;
    }
    try std.testing.expectEqual(@as(usize, 3), strokes);
    try std.testing.expectEqual(@as(usize, 3), fills);
    try std.testing.expect(fonts[1] != null);
}

fn ringDesign(comptime arc: []const u8) []const u8 {
    return
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 120, "height": 120 },
    \\  "layers": [
    \\    { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": 120, "h": 120 }, "fill": "#FFFFFF" },
    \\    { "id": "ring", "type": "ellipse", "box": { "x": 10, "y": 10, "w": 100, "h": 100 }, "fill": "#00000000", "arc":
    ++ arc ++
        \\, "stroke": { "color": "#000000", "width": 6 } }
        \\  ]
        \\}
    ;
}

test "an arc of a whole turn is a ring without a spoke" {
    const gpa = std.testing.allocator;
    const arcs = [_][]const u8{
        "{ \"start\": 0, \"end\": 360 }",
        "{ \"start\": 0, \"end\": 360, \"pie\": false }",
        "{ \"start\": 90, \"end\": 540 }",
        "{ \"start\": 0, \"end\": -360 }",
    };
    inline for (arcs) |arc| {
        var b = (try testRenderDesign(gpa, comptime ringDesign(arc), .{}, null)).?;
        defer b.deinit(gpa);
        // The seam is at 12 o'clock for the first, second and fourth: the old
        // slice drew a line from the centre to it.
        try std.testing.expect(pixel(&b, 60, 60)[0] > 60000);
        try std.testing.expect(pixel(&b, 60, 35)[0] > 60000);
        try std.testing.expect(pixel(&b, 85, 60)[0] > 60000);
        // The ring itself is there: the top and the right.
        try std.testing.expect(pixel(&b, 60, 10)[0] < 5000);
        try std.testing.expect(pixel(&b, 109, 60)[0] < 5000);
        var rig: VectorRig = undefined;
        try rig.init(gpa, comptime ringDesign(arc));
        defer rig.deinit();
        const strokes = rig.scene.items.items;
        try std.testing.expect(strokes[1] == .stroke);
        const cmds = strokes[1].stroke.path.cmds;
        // One move, curves only, closed: no line to the centre.
        try std.testing.expect(cmds[0] == .move and cmds[cmds.len - 1] == .close);
        for (cmds[1 .. cmds.len - 1]) |cmd| try std.testing.expect(cmd == .cubic);
    }
}

test "a slice that is less than a turn keeps its spokes, an open arc has none" {
    const gpa = std.testing.allocator;
    var slice = (try testRenderDesign(gpa, comptime ringDesign("{ \"start\": 0, \"end\": 90 }"), .{}, null)).?;
    defer slice.deinit(gpa);
    try std.testing.expect(pixel(&slice, 60, 35)[0] < 5000);
    var open = (try testRenderDesign(gpa, comptime ringDesign("{ \"start\": 0, \"end\": 90, \"pie\": false }"), .{}, null)).?;
    defer open.deinit(gpa);
    try std.testing.expect(pixel(&open, 60, 35)[0] > 60000);
    try std.testing.expect(pixel(&open, 60, 10)[0] < 5000);
}

test "svg of a vector scene is well formed and repeatable" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa, shapes_design);
    defer rig.deinit();
    const scene = &rig.scene;
    const a = try @import("svg.zig").write(gpa, scene);
    defer gpa.free(a);
    const b = try @import("svg.zig").write(gpa, scene);
    defer gpa.free(b);
    try std.testing.expectEqualStrings(a, b);
    try @import("svg.zig").expectBalanced(a);
    try std.testing.expect(std.mem.indexOf(u8, a, "<image x=") != null);
    // Glyphs are defined once and used per placement.
    try std.testing.expectEqual(@as(usize, 6), std.mem.count(u8, a, "<use xlink:href=\"#g"));
    try std.testing.expect(std.mem.count(u8, a, "<path id=\"g") <= 3);
}

const point_run_fixed =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
    \\  "layers": [
    \\    { "id": "p", "type": "polygon", "points": [[10, 90], [60, 20], [110, 80], [170, 15]], "fill": "#2266CC", "stroke": { "color": "#000000", "width": 3 } }
    \\  ]
    \\}
;

const point_run_list =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
    \\  "params": { "pts": { "type": "list", "item": { "px": "number", "py": "number" }, "default": [
    \\    { "px": 60, "py": 20 }, { "px": 110, "py": 80 }, { "px": 170, "py": 15 }
    \\  ] } },
    \\  "layers": [
    \\    { "id": "p", "type": "polygon", "points": [[10, 90], { "each": "pts", "item": "q", "x": "q.px", "y": "q.py" }], "fill": "#2266CC", "stroke": { "color": "#000000", "width": 3 } }
    \\  ]
    \\}
;

test "polygon points from a list draw like the same fixed points" {
    const gpa = std.testing.allocator;
    var a = (try testRenderDesign(gpa, point_run_fixed, .{}, null)).?;
    defer a.deinit(gpa);
    var b = (try testRenderDesign(gpa, point_run_list, .{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqualSlices(u8, std.mem.sliceAsBytes(a.px), std.mem.sliceAsBytes(b.px));
    // Vector output: the same scene, so the same SVG (and PDF, which reads the scene).
    var ra: VectorRig = undefined;
    try ra.init(gpa, point_run_fixed);
    defer ra.deinit();
    var rb: VectorRig = undefined;
    try rb.init(gpa, point_run_list);
    defer rb.deinit();
    const sa = try @import("svg.zig").write(gpa, &ra.scene);
    defer gpa.free(sa);
    const sb = try @import("svg.zig").write(gpa, &rb.scene);
    defer gpa.free(sb);
    try std.testing.expectEqualStrings(sa, sb);
    try std.testing.expect(std.mem.indexOf(u8, sb, "<path") != null);
}

test "polygon points from a count make a star, and runs follow fixed points in order" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 200, "background": "#FFFFFF" },
        \\  "params": { "n": { "type": "integer", "default": 5 } },
        \\  "layers": [
        \\    { "id": "star", "type": "polygon", "points": [
        \\      { "count": "n * 2", "index": "k", "x": "100 + (k % 2 == 0 ? 80 : 35) * sin(k * pi / n)", "y": "100 - (k % 2 == 0 ? 80 : 35) * cos(k * pi / n)" }
        \\    ], "fill": "#FFD166" }
        \\  ]
        \\}
    ;
    var rig: VectorRig = undefined;
    try rig.init(gpa, design);
    defer rig.deinit();
    const fill = rig.scene.items.items[0].fill;
    // A move, nine lines and a close for ten points.
    try std.testing.expectEqual(@as(usize, 11), fill.path.cmds.len);
    try std.testing.expectApproxEqAbs(@as(f32, 100), fill.path.cmds[0].move[0], 0.001);
    try std.testing.expectApproxEqAbs(@as(f32, 20), fill.path.cmds[0].move[1], 0.001);
}

test "polygon with too few generated points is an error at render time" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100 },
        \\  "params": { "pts": { "type": "list", "item": { "px": "number", "py": "number" }, "default": [{ "px": 5, "py": 5 }] } },
        \\  "layers": [
        \\    { "id": "p", "type": "polygon", "points": [{ "each": "pts", "x": "pts[i].px", "y": "pts[i].py" }] }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    // The card is still drawn, without the layer.
    if (try testRenderDesign(gpa, design, .{}, &code)) |bmp| {
        var b = bmp;
        b.deinit(gpa);
    }
    try std.testing.expectEqual(@as(u16, 3110), code);
}

const media_design =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 200, "height": 100 },
    \\  "layers": [
    \\    { "id": "photo", "type": "image", "src": "p.png", "box": { "x": 10, "y": 10, "w": 80, "h": 40 }, "fit": "cover", "smoothing": "nearest" },
    \\    { "id": "pair", "type": "group", "opacity": 0.5, "rotate": 90, "layers": [
    \\      { "id": "a", "type": "rect", "box": { "x": 100, "y": 10, "w": 20, "h": 20 }, "fill": "#FF0000" },
    \\      { "id": "b", "type": "image", "src": "p.png", "box": { "x": 130, "y": 10, "w": 40, "h": 40 }, "fit": "contain" }
    \\    ] }
    \\  ]
    \\}
;

test "vector scene of images and groups" {
    const gpa = std.testing.allocator;
    var px = try raster.Bitmap.init(gpa, 0, 0, 2, 2);
    defer px.deinit(gpa);
    px.fill(raster.paint(.{ .r = 0, .g = 0, .b = 65535, .a = 65535 }, 1));
    const png = try raster.encodePng(gpa, &px, false);
    defer gpa.free(png);
    var rig: VectorRig = undefined;
    try rig.initWithFiles(gpa, media_design, &.{.{ "p.png", png }});
    defer rig.deinit();
    const items = rig.scene.items.items;
    try std.testing.expectEqual(@as(usize, 5), items.len);
    // Cover: the 2 x 2 image grows to 80 x 80, centred, clipped to the box;
    // the writers get the file to embed.
    const photo = items[0].image;
    try std.testing.expectEqualSlices(f32, &.{ 10, -10, 80, 80 }, &photo.rect);
    try std.testing.expectEqualSlices(f32, &.{ 10, 10, 90, 50 }, &photo.clip);
    try std.testing.expect(!photo.smooth);
    try std.testing.expectEqualSlices(u8, png, photo.bytes);
    // The group's opacity and rotation (about the centre of its bounds) wrap
    // its layers.
    const t = items[1].begin.transform;
    try std.testing.expectEqual(@as(f32, 90), t.rotate);
    try std.testing.expectEqual(@as(f32, 0.5), t.opacity);
    try std.testing.expectEqualSlices(f32, &.{ 135, 30 }, &t.pivot);
    try std.testing.expect(items[2] == .fill);
    try std.testing.expect(items[3].image.smooth);
    try std.testing.expectEqualSlices(f32, &.{ 130, 10, 40, 40 }, &items[3].image.rect);
    try std.testing.expect(items[4] == .end);
}

const qr_design =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
    \\  "layers": [
    \\    { "id": "code", "type": "qr", "text": "HELLO WORLD", "box": { "x": 0, "y": 0, "w": 100, "h": 100 }, "level": "quartile" }
    \\  ]
    \\}
;

test "qr layer draws whole pixels per module, centred in its box" {
    const gpa = std.testing.allocator;
    var b = (try testRenderDesign(gpa, qr_design, .{}, null)).?;
    defer b.deinit(gpa);
    // Version 1 is 21 modules, plus a quiet zone of 4 on each side: 29
    // modules in 100 px is 3 px each, 87 px in all, centred (rounded to 7).
    // Every pixel is black or white: no anti-aliasing between modules.
    for (0..b.w * b.h) |i| {
        const v = b.px[i * 4];
        try std.testing.expect(v == 0 or v == 65535);
    }
    // The top-left finder pattern starts at the quiet zone: 7 + 4 * 3.
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 19, 19)[0]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 20, 20)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 18, 19)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 22, 22)[0]);
}

test "qr layer bounds are the symbol with its quiet zone" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100 },
        \\  "layers": [
        \\    { "id": "code", "type": "qr", "text": "HELLO WORLD", "box": { "x": 0, "y": 0, "w": 100, "h": 100 }, "level": "quartile" },
        \\    { "id": "mark", "type": "rect", "box": { "x": "@code.bounds.left", "y": "@code.bounds.bottom", "w": "@code.bounds.w", "h": 2 }, "fill": "#FF0000" }
        \\  ]
        \\}
    ;
    var b = (try testRenderDesign(gpa, design, .{}, null)).?;
    defer b.deinit(gpa);
    // 87 px square at 7, so the bar starts at (7, 94).
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 7, 94)[0]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 7, 94)[1]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 93, 94)[1]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 94, 94)[3]);
}

test "qr layer: text that does not fit is error 3108" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100 },
        \\  "layers": [
        \\    { "id": "code", "type": "qr", "text": "{repeat('a', 3000)}", "box": { "x": 0, "y": 0, "w": 100, "h": 100 } }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    if (try testRenderDesign(gpa, design, .{}, &code)) |*b| {
        var bb = b.*;
        bb.deinit(gpa);
    }
    try std.testing.expectEqual(@as(u16, 3108), code);
}

test "vector scene of a qr layer" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa, qr_design);
    defer rig.deinit();
    const items = rig.scene.items.items;
    // The white square, then the dark modules as one path.
    try std.testing.expectEqual(@as(usize, 2), items.len);
    try std.testing.expect(items[0] == .fill and items[1] == .fill);
    try std.testing.expect(items[1].fill.color.eql(Color.black));
    try std.testing.expect(items[1].fill.path.cmds.len > 100);
}

const barcode_design =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
    \\  "layers": [
    \\    { "id": "code", "type": "barcode", "format": "code128", "text": "Yoshida", "box": { "x": 0, "y": 0, "w": 200, "h": 100 } }
    \\  ]
    \\}
;

test "barcode layer with format qr and mode byte is identical to a qr layer" {
    const gpa = std.testing.allocator;
    var a = (try testRenderDesign(gpa, qr_styled_design, .{}, null)).?;
    defer a.deinit(gpa);
    const same = try std.mem.replaceOwned(u8, gpa, qr_styled_design, "\"type\": \"qr\"", "\"type\": \"barcode\", \"format\": \"qr\", \"mode\": \"byte\"");
    defer gpa.free(same);
    var b = (try testRenderDesign(gpa, same, .{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqualSlices(u16, a.px[0 .. a.w * a.h * 4], b.px[0 .. b.w * b.h * 4]);
}

test "barcode layer draws code 128 in whole pixels, all bars as tall as the box" {
    const gpa = std.testing.allocator;
    var b = (try testRenderDesign(gpa, barcode_design, .{}, null)).?;
    defer b.deinit(gpa);
    for (0..b.w * b.h) |i| {
        const v = b.px[i * 4];
        try std.testing.expect(v == 0 or v == 65535);
    }
    var arena = std.heap.ArenaAllocator.init(gpa);
    defer arena.deinit();
    var prob: symbol.Problem = .{};
    const sy = try barcode_mod.encode(arena.allocator(), &prob, .code128, "Yoshida", .{});
    // 11 * 9 + 13 modules plus a quiet zone of 10 on each side: 132 modules
    // in 200 px, 1 px each, centred at 34.
    const modules = sy.w + 20;
    try std.testing.expectEqual(@as(usize, 132), modules);
    const x0 = (200 - modules) / 2;
    for (0..sy.w) |m| {
        const want: u16 = if (sy.get(m, 0)) 0 else 65535;
        try std.testing.expectEqual(want, pixel(&b, x0 + 10 + m, 0)[0]);
        try std.testing.expectEqual(want, pixel(&b, x0 + 10 + m, 99)[0]);
    }
}

test "barcode layer: a wrong check digit is error 3112, a missing one is added" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 100 },
        \\  "layers": [
        \\    { "id": "code", "type": "barcode", "format": "ean13", "text": "{digits}", "box": { "x": 0, "y": 0, "w": 200, "h": 100 } }
        \\  ],
        \\  "params": { "digits": { "type": "text", "default": "4006381333932" } }
        \\}
    ;
    var code: u16 = 0;
    if (try testRenderDesign(gpa, design, .{}, &code)) |*b| {
        var bb = b.*;
        bb.deinit(gpa);
    }
    try std.testing.expectEqual(@as(u16, 3112), code);
    const good = try std.mem.replaceOwned(u8, gpa, design, "4006381333932", "400638133393");
    defer gpa.free(good);
    code = 0;
    var b = (try testRenderDesign(gpa, good, .{}, &code)).?;
    b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
}

test "vector scene of a barcode layer" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa, barcode_design);
    defer rig.deinit();
    const items = rig.scene.items.items;
    // The white background, then the bars as one path.
    try std.testing.expectEqual(@as(usize, 2), items.len);
    try std.testing.expect(items[1] == .fill and items[1].fill.color.eql(Color.black));
}

const qr_styled_design =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 100, "height": 100 },
    \\  "layers": [
    \\    { "id": "code", "type": "qr", "text": "HELLO WORLD", "box": { "x": 0, "y": 0, "w": 100, "h": 100 },
    \\      "level": "high", "style": "dots", "eye": "circle", "eye_color": "#FF0000", "logo": 0.3 }
    \\  ]
    \\}
;

test "qr layer: circle corner squares lose their corners" {
    const gpa = std.testing.allocator;
    var b = (try testRenderDesign(gpa, qr_styled_design, .{}, null)).?;
    defer b.deinit(gpa);
    // The first corner square starts at (19, 19); a circle leaves that pixel
    // white, but its centre (module 3 of 7, at 19 + 10) is the eye colour.
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 19, 19)[1]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 29, 29)[0]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 29, 29)[1]);
}

test "qr layer: the middle is cleared for a logo" {
    const gpa = std.testing.allocator;
    var b = (try testRenderDesign(gpa, qr_styled_design, .{}, null)).?;
    defer b.deinit(gpa);
    // Version 2 (25 modules, 33 with the quiet zone) at 3 px: the middle
    // module is lit by data in a plain code but must be white here.
    var lit: usize = 0;
    for (45..55) |y| for (45..55) |x| {
        if (pixel(&b, x, y)[0] != 65535 or pixel(&b, x, y)[1] != 65535) lit += 1;
    };
    try std.testing.expectEqual(@as(usize, 0), lit);
}

test "vector scene of a styled qr layer" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa, qr_styled_design);
    defer rig.deinit();
    const items = rig.scene.items.items;
    // Background, data modules, then a ring and a centre for each of the
    // three corner squares.
    try std.testing.expectEqual(@as(usize, 8), items.len);
    try std.testing.expect(items[2] == .stroke);
    try std.testing.expect(items[2].stroke.color.eql(Color{ .r = 65535, .g = 0, .b = 0, .a = 65535 }));
}

test "hidden and optional images do not need their file" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 40, "height": 20, "background": "#FFFFFF" },
        \\  "params": { "art": { "type": "image", "default": "" } },
        \\  "layers": [
        \\    { "id": "hidden", "type": "image", "src": "missing.png", "visible": false, "box": { "x": 0, "y": 0, "w": 10, "h": "auto" } },
        \\    { "id": "maybe", "type": "image", "src": "{art}", "optional": true, "box": { "x": 0, "y": 0, "w": 10, "h": 10 } },
        \\    { "id": "after", "type": "rect", "visible": "not @maybe.visible", "box": { "x": 20, "y": 0, "w": 10, "h": 10 }, "fill": "#FF0000" }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderDesign(gpa, design, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    // The optional image is hidden, which other layers can read.
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 25, 5));
    try std.testing.expectEqual([4]u16{ 65535, 65535, 65535, 65535 }, pixel(&b, 5, 5));
    // A visible image that is not optional still needs its file.
    const strict =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 40, "height": 20 },
        \\  "layers": [ { "id": "img", "type": "image", "src": "missing.png", "box": { "x": 0, "y": 0, "w": 10, "h": 10 } } ]
        \\}
    ;
    var s = (try testRenderDesign(gpa, strict, .{}, &code)).?;
    defer s.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 4001), code);
}

test "anchor, align and fit as expressions" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 40, "height": 20, "background": "#FFFFFF" },
        \\  "params": { "side": { "type": "enum", "options": ["left", "right"], "default": "right" } },
        \\  "layers": [
        \\    { "id": "a", "type": "rect", "anchor": "side == 'right' ? 'top-right' : 'top-left'", "box": { "x": 40, "y": 0, "w": 10, "h": 10 }, "fill": "#FF0000" },
        \\    { "id": "b", "type": "rect", "anchor": "center", "box": { "x": 20, "y": 15, "w": 4, "h": 4 }, "fill": "#0000FF" },
        \\    { "id": "t", "type": "text", "text": "x", "at": { "x": 0, "y": 0 }, "align": "side", "visible": false }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderDesign(gpa, design, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 35, 5));
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 19, 14));
    // An expression that gives a word that is not an anchor.
    const bad =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 40, "height": 20 },
        \\  "params": { "where": { "type": "text", "default": "middle" } },
        \\  "layers": [ { "id": "a", "type": "rect", "anchor": "where", "box": { "x": 0, "y": 0, "w": 10, "h": 10 } } ]
        \\}
    ;
    var x = (try testRenderDesign(gpa, bad, .{}, &code)).?;
    defer x.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 3109), code);
}

/// A PNG of `w` x `h` pixels in one color.
fn testPng(gpa: Allocator, w: u32, h: u32, p: raster.Paint) ![]u8 {
    var b = try raster.Bitmap.init(gpa, 0, 0, w, h);
    defer b.deinit(gpa);
    b.fill(p);
    return raster.encodePng(gpa, &b, false);
}

test "text markup: inline icons and bold" {
    const gpa = std.testing.allocator;
    const png = try testPng(gpa, 20, 10, .{ 0, 0, 65535, 65535 });
    defer gpa.free(png);
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 40, "background": "#FFFFFF" },
        \\  "icons": "icons/*.png",
        \\  "params": { "effect": { "type": "text", "default": "Gain 2 {icon:steel}" } },
        \\  "layers": [
        \\    { "id": "plain", "type": "text", "text": "Gain 2", "at": { "x": 0, "y": 0 }, "size": 20, "color": "#000000", "visible": false },
        \\    { "id": "t", "type": "text", "markup": true, "text": "{effect}", "at": { "x": 0, "y": 0 }, "size": 20, "color": "#000000" },
        \\    { "id": "b", "type": "text", "markup": true, "text": "<b>Gain</b> {icon:steel}", "at": { "x": 0, "y": 20 }, "size": 20, "color": "#000000", "visible": false },
        \\    { "id": "w", "type": "rect", "box": { "x": 150, "y": 0, "w": "@t.bounds.w - @plain.bounds.w", "h": 1 }, "visible": false }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &.{.{ "icons/steel.png", png }}, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    // Somewhere right of the words, the blue icon is drawn.
    var blue = false;
    for (0..20) |y| for (60..140) |x| {
        const p = pixel(&b, x, y);
        if (p[2] == 65535 and p[0] == 0) blue = true;
    };
    try std.testing.expect(blue);

    // An unknown icon is a warning and is left out.
    const unknown =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 40 },
        \\  "icons": { "steel": "icons/steel.png" },
        \\  "layers": [ { "id": "t", "type": "text", "markup": true, "text": "x {icon:stel}", "at": { "x": 0, "y": 0 } } ]
        \\}
    ;
    code = 0;
    var u = (try testRenderFiles(gpa, unknown, &.{.{ "icons/steel.png", png }}, .{}, &code)).?;
    defer u.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
}

test "text markup in a vector scene" {
    const gpa = std.testing.allocator;
    const png = try testPng(gpa, 10, 10, .{ 0, 0, 65535, 65535 });
    defer gpa.free(png);
    var rig: VectorRig = undefined;
    try rig.initWithFiles(gpa,
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 40 },
        \\  "icons": { "steel": "steel.png" },
        \\  "layers": [ { "id": "t", "type": "text", "markup": true, "text": "<b>A</b> {icon:steel}", "at": { "x": 0, "y": 0 }, "size": 20 } ]
        \\}
    , &.{.{ "steel.png", png }});
    defer rig.deinit();
    var glyphs: usize = 0;
    var images: usize = 0;
    for (rig.scene.items.items) |it| switch (it) {
        .glyph => glyphs += 1,
        .image => images += 1,
        else => {},
    };
    // The bold A twice (fill and the thickening outline), and the icon.
    try std.testing.expectEqual(@as(usize, 2), glyphs);
    try std.testing.expectEqual(@as(usize, 1), images);
}

/// The outline of the one card of `design` (bounds of every layer).
/// The project lives in `arena`, so the ids stay valid.
fn testOutline(gpa: Allocator, arena: Allocator, design: []const u8) ![]const Placed {
    // The files live in the arena too: ids point into the design text.
    var fs = project.MemFs.init(arena);
    try fs.put("t.design.json", design);
    try fs.put("t.cards.json", "{ \"format\": 1, \"design\": \"t.design.json\", \"cards\": [{ \"id\": \"one\" }] }");
    var diags = diag.List.init(arena);
    const proj = try project.load(arena, fs.vfs(), &diags);
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    const o = try arena.create(Outline);
    o.* = .{ .arena = arena };
    var b = (try renderCard(gpa, &assets, &proj.sets[0], 0, .{ .outline = o }, &diags)).?;
    b.deinit(gpa);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    return o.items.items;
}

fn findPlaced(items: []const Placed, id: []const u8, instance: ?u32) Placed {
    for (items) |p| if (std.mem.eql(u8, p.id, id) and p.instance == instance) return p;
    unreachable;
}

test "row and column layout" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 400, "height": 200 },
        \\  "params": { "n": { "type": "integer", "default": 3 } },
        \\  "layers": [
        \\    { "id": "bg", "type": "rect", "box": { "x": "@row.bounds.left - 4", "y": 0, "w": "@row.bounds.w + 8", "h": 10 } },
        \\    { "id": "row", "type": "group", "translate": { "x": 100, "y": 0 }, "layout": { "gap": 10, "x": 100, "y": 50, "align": "center", "cross": "center" }, "layers": [
        \\      { "id": "a", "type": "rect", "box": { "x": 999, "y": 999, "w": 20, "h": 40 } },
        \\      { "id": "hidden", "type": "rect", "visible": false, "box": { "x": 0, "y": 0, "w": 500, "h": 40 } },
        \\      { "id": "t", "type": "text", "text": "Gain", "at": { "x": 0, "y": 0 }, "size": 20 },
        \\      { "id": "dots", "type": "ellipse", "repeat": { "count": "n" }, "box": { "x": 0, "y": 0, "w": 10, "h": 10 } },
        \\      { "id": "empty", "type": "group", "layers": [ { "id": "gone", "type": "rect", "visible": false, "box": { "x": 0, "y": 0, "w": 5, "h": 5 } } ] },
        \\      { "id": "after", "type": "rect", "box": { "x": "@a.bounds.right", "y": 0, "w": 30, "h": 20 } }
        \\    ] },
        \\    { "id": "col", "type": "group", "layout": { "direction": "column", "gap": 5, "x": 300, "y": 10, "cross": "end" }, "layers": [
        \\      { "id": "c1", "type": "rect", "box": { "x": 0, "y": 0, "w": 20, "h": 10 } },
        \\      { "id": "c2", "type": "rect", "box": { "x": 0, "y": 0, "w": 40, "h": 10 } }
        \\    ] }
        \\  ]
        \\}
    ;
    const items = try testOutline(gpa, a, design);
    const ra = findPlaced(items, "a", null);
    const t = findPlaced(items, "t", null);
    const d0 = findPlaced(items, "dots", 0);
    const d2 = findPlaced(items, "dots", 2);
    const after = findPlaced(items, "after", null);
    const row = findPlaced(items, "row", null);
    // a, t, three dots and after, 10 apart, centred on x 200 (100 + translate).
    try std.testing.expectApproxEqAbs(ra.left + 20 + 10, t.left, 0.001);
    try std.testing.expectApproxEqAbs(t.left + t.w + 10, d0.left, 0.001);
    try std.testing.expectApproxEqAbs(d0.left + 40, d2.left, 0.001);
    try std.testing.expectApproxEqAbs(d2.left + 10 + 10, after.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 200), row.left + row.w / 2, 0.001);
    // Centred across the row on y 50.
    try std.testing.expectApproxEqAbs(@as(f64, 30), ra.top, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 45), d0.top, 0.001);
    // References read the placed layers.
    const bg = findPlaced(items, "bg", null);
    try std.testing.expectApproxEqAbs(row.left - 4, bg.left, 0.001);
    // A column, right-aligned on x 300.
    const c1 = findPlaced(items, "c1", null);
    const c2 = findPlaced(items, "c2", null);
    try std.testing.expectApproxEqAbs(@as(f64, 280), c1.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 260), c2.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 25), c2.top, 0.001);
}

test "layouts nested three deep and a repeated group inside two layouts" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 400, "height": 300 },
        \\  "layers": [
        \\    { "id": "outer", "type": "group", "layout": { "direction": "column", "gap": 10, "x": 50, "y": 50 }, "layers": [
        \\      { "id": "mid", "type": "group", "layout": { "gap": 8, "x": 0, "y": 0 }, "layers": [
        \\        { "id": "reps", "type": "group", "repeat": { "count": 3 }, "layers": [
        \\          { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 20, "h": 20 } }
        \\        ] }
        \\      ] },
        \\      { "id": "n1", "type": "group", "layout": { "gap": 3, "x": 0, "y": 0 }, "layers": [
        \\        { "id": "n2", "type": "group", "layout": { "gap": 3, "x": 0, "y": 0 }, "layers": [
        \\          { "id": "n3", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 } }
        \\        ] }
        \\      ] }
        \\    ] }
        \\  ]
        \\}
    ;
    const items = try testOutline(gpa, a, design);
    // The repeated group's iterations sit in a row at the corner of the outer layout.
    for (0..3) |i| {
        const r = findPlaced(items, "r", @intCast(i));
        try std.testing.expectApproxEqAbs(@as(f64, 50) + 28 * @as(f64, @floatFromInt(i)), r.left, 0.001);
        try std.testing.expectApproxEqAbs(@as(f64, 50), r.top, 0.001);
    }
    // The next child of the column goes below them, and its nested layouts keep the corner.
    const n3 = findPlaced(items, "n3", null);
    try std.testing.expectApproxEqAbs(@as(f64, 50), n3.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 80), n3.top, 0.001);
}

test "gradient fills and clipped images" {
    const gpa = std.testing.allocator;
    const png = try testPng(gpa, 10, 10, .{ 0, 65535, 0, 65535 });
    defer gpa.free(png);
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "lin", "type": "rect", "box": { "x": 0, "y": 0, "w": 100, "h": 50 }, "gradient": { "stops": ["#FF0000", "#0000FF"] }, "stroke": { "color": "#000000", "width": 2 } },
        \\    { "id": "rad", "type": "ellipse", "box": { "x": 100, "y": 0, "w": 100, "h": 100 }, "gradient": { "type": "radial", "stops": [{ "color": "#000000", "at": 0 }, { "color": "#FFFFFF", "at": 0.5 }] } },
        \\    { "id": "img", "type": "image", "src": "g.png", "radius": 25, "box": { "x": 0, "y": 50, "w": 50, "h": 50 } },
        \\    { "id": "tri", "type": "image", "src": "g.png", "clip": [[50, 50], [100, 100], [50, 100]], "box": { "x": 50, "y": 50, "w": 50, "h": 50 } }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &.{.{ "g.png", png }}, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    // Red on the left, blue on the right, a mix in the middle.
    const left = pixel(&b, 5, 25);
    const right = pixel(&b, 95, 25);
    const mid = pixel(&b, 50, 25);
    try std.testing.expect(left[0] > 60000 and left[2] < 6000);
    try std.testing.expect(right[2] > 60000 and right[0] < 6000);
    try std.testing.expect(mid[0] > 25000 and mid[0] < 40000);
    // The stroke is drawn over the gradient.
    try std.testing.expect(pixel(&b, 0, 25)[0] < 20000);
    // Radial: black in the middle, white from half way out.
    try std.testing.expect(pixel(&b, 150, 50)[0] < 3000);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 150, 5)[0]);
    // The image in a circle: green in the middle, white in its corner.
    try std.testing.expectEqual([4]u16{ 0, 65535, 0, 65535 }, pixel(&b, 25, 75));
    try std.testing.expectEqual([4]u16{ 65535, 65535, 65535, 65535 }, pixel(&b, 1, 51));
    // The triangle: green below the diagonal, white above it.
    try std.testing.expectEqual([4]u16{ 0, 65535, 0, 65535 }, pixel(&b, 55, 95));
    try std.testing.expectEqual([4]u16{ 65535, 65535, 65535, 65535 }, pixel(&b, 95, 55));
}

test "gradients stay pixels in a vector scene" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa,
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "layers": [ { "id": "lin", "type": "rect", "box": { "x": 0, "y": 0, "w": 100, "h": 50 }, "gradient": { "angle": 90, "stops": ["#FF0000", "#0000FF"] } } ]
        \\}
    );
    defer rig.deinit();
    try std.testing.expectEqual(@as(usize, 1), rig.scene.items.items.len);
    try std.testing.expect(rig.scene.items.items[0] == .raster);
}

const test_svg =
    \\<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10" viewBox="0 0 20 10">
    \\  <rect x="0" y="0" width="10" height="10" fill="#FF0000"/>
    \\  <circle cx="15" cy="5" r="5" fill="rgb(0, 0, 255)"/>
    \\</svg>
;

test "SVG images are drawn at the size they are used at" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 120, "background": "#FFFFFF" },
        \\  "icons": "icons/*.svg",
        \\  "layers": [
        \\    { "id": "img", "type": "image", "src": "art.svg", "box": { "x": 0, "y": 0, "w": 200, "h": "auto" } },
        \\    { "id": "t", "type": "text", "markup": true, "text": "a {icon:dot}", "at": { "x": 0, "y": 100 }, "size": 16 }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &.{ .{ "art.svg", test_svg }, .{ "icons/dot.svg", test_svg } }, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    // "auto" keeps the 2:1 proportions: 200 x 100.
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 50, 50));
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 150, 50));
    // Drawn at 200 x 100 rather than scaled up from 20 x 10: the edge of
    // the red square is sharp.
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 98, 50));
    try std.testing.expectEqual([4]u16{ 65535, 65535, 65535, 65535 }, pixel(&b, 101, 2));
    // The icon in the text is there too (red and blue below y 100).
    var red = false;
    for (100..120) |y| for (0..200) |x| {
        const p = pixel(&b, x, y);
        if (p[0] > 60000 and p[1] < 5000) red = true;
    };
    try std.testing.expect(red);
}

test "a file that is no image, SVG included, is error 4002" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 20, "height": 20 },
        \\  "layers": [ { "id": "img", "type": "image", "src": "bad.png", "box": { "x": 0, "y": 0, "w": 10, "h": 10 } } ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &.{.{ "bad.png", "not an image" }}, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 4002), code);
}

test "SVG images in a vector scene are pixels at the raster scale" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.initWithFiles(gpa,
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "layers": [ { "id": "img", "type": "image", "src": "art.svg", "box": { "x": 0, "y": 0, "w": 100, "h": 50 } } ]
        \\}
    , &.{.{ "art.svg", test_svg }});
    defer rig.deinit();
    const im = rig.scene.items.items[0].image;
    try std.testing.expectEqual(@as(usize, 0), im.bytes.len);
    try std.testing.expectEqual(@as(u32, 200), im.image.w);
}

test "SVG gradients with bounding box fractions run across the shape" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 200, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "img", "type": "image", "src": "g.svg", "box": { "x": 0, "y": 0, "w": 200, "h": 200 } } ]
        \\}
    ;
    var b = (try testRenderFiles(gpa, design, &.{.{ "g.svg", @embedFile("testdata/svg-gradient.svg") }}, .{}, null)).?;
    defer b.deinit(gpa);
    // x2="1" is the right edge of the shape, not one pixel: red on the
    // left, blue on the right, both halfway.
    const left = pixel(&b, 5, 50);
    const mid = pixel(&b, 100, 50);
    const right = pixel(&b, 195, 50);
    try std.testing.expect(left[0] > 60000 and left[2] < 5000);
    try std.testing.expect(mid[0] > 25000 and mid[0] < 40000 and mid[2] > 25000 and mid[2] < 40000);
    try std.testing.expect(right[0] < 5000 and right[2] > 60000);
    // The second gradient takes its stops from the first (href) and runs down.
    const top = pixel(&b, 100, 105);
    const bottom = pixel(&b, 100, 195);
    try std.testing.expect(top[0] > 60000 and top[2] < 5000);
    try std.testing.expect(bottom[0] < 5000 and bottom[2] > 60000);
    try std.testing.expectEqual(pixel(&b, 20, 150), pixel(&b, 180, 150));
}

test "SVG pattern fills are tiled, in the stacking order of the file" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 200, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "img", "type": "image", "src": "p.svg", "box": { "x": 0, "y": 0, "w": 200, "h": 200 } } ]
        \\}
    ;
    var b = (try testRenderFiles(gpa, design, &.{.{ "p.svg", @embedFile("testdata/svg-pattern.svg") }}, .{}, null)).?;
    defer b.deinit(gpa);
    const black = [4]u16{ 0, 0, 0, 65535 };
    const yellow = [4]u16{ 65535, 65535, 0, 65535 };
    const green = [4]u16{ 0, 65535, 0, 65535 };
    const white = [4]u16{ 65535, 65535, 65535, 65535 };
    // 10 unit tiles, 50 pixels each: the left half black, the right half
    // open to the yellow rectangle below.
    try std.testing.expectEqual(black, pixel(&b, 12, 10));
    try std.testing.expectEqual(yellow, pixel(&b, 37, 10));
    try std.testing.expectEqual(black, pixel(&b, 62, 10));
    try std.testing.expectEqual(yellow, pixel(&b, 187, 90));
    // The shape after the pattern is on top of it.
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 100, 50));
    // Bounding box units: two tiles across the 40 x 20 shape, each with a
    // 10 unit wide green bar.
    try std.testing.expectEqual(green, pixel(&b, 25, 150));
    try std.testing.expectEqual(white, pixel(&b, 75, 150));
    try std.testing.expectEqual(green, pixel(&b, 125, 150));
    try std.testing.expectEqual(white, pixel(&b, 175, 190));
}

/// The box around the pixels of `b` that are mostly red: x0, y0, x1, y1.
fn redBox(b: *const raster.Bitmap) ?[4]usize {
    var box: ?[4]usize = null;
    for (0..b.h) |y| for (0..b.w) |x| {
        const p = pixel(b, x, y);
        if (p[0] < 50000 or p[1] > 20000) continue;
        if (box) |*r| {
            r.* = .{ @min(r[0], x), @min(r[1], y), @max(r[2], x), @max(r[3], y) };
        } else box = .{ x, y, x, y };
    };
    return box;
}

test "SVG text is drawn with the default font" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "img", "type": "image", "src": "t.svg", "box": { "x": 0, "y": 0, "w": 200, "h": 100 } } ]
        \\}
    ;
    var b = (try testRenderFiles(gpa, design, &.{.{ "t.svg", @embedFile("testdata/svg-text.svg") }}, .{}, null)).?;
    defer b.deinit(gpa);
    // A 16 unit "H" at 5 pixels per unit: about 57 pixels high, standing
    // on the baseline y = 80 and centred on x = 100 (text-anchor).
    const box = redBox(&b).?;
    try std.testing.expect(box[3] >= 78 and box[3] <= 80);
    try std.testing.expect(box[1] >= 20 and box[1] <= 26);
    try std.testing.expect(box[0] + box[2] >= 196 and box[0] + box[2] <= 204);
    try std.testing.expect(box[2] - box[0] > 40 and box[2] - box[0] < 60);
}

test "SVG text uses the declared font named like its font-family" {
    const gpa = std.testing.allocator;
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("fonts/chip.ttf", default_font_data);
    try fs.put("fonts/chip-bold.ttf", default_font_data);
    try fs.put("t.svg", @embedFile("testdata/svg-text.svg"));
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    try assets.useFonts(&.{
        .{ .name = "chip-sans", .path = "fonts/chip.ttf", .pos = 0 },
        .{ .name = "Chip Sans Bold", .path = "fonts/chip-bold.ttf", .pos = 0 },
    });
    const regular = (try assets.font("fonts/chip.ttf")).?;
    const bold = (try assets.font("fonts/chip-bold.ttf")).?;
    // The first family a font is declared for; letters and digits count.
    var found = try Assets.findSvgFont(&assets, "Nope, 'Chip Sans', sans-serif", false, false);
    try std.testing.expect(found.font == regular and !found.faux_bold);
    found = try Assets.findSvgFont(&assets, "chip sans", true, false);
    try std.testing.expect(found.font == bold and !found.faux_bold);
    // No italic font: the bold one, or the regular one.
    found = try Assets.findSvgFont(&assets, "chip sans", true, true);
    try std.testing.expect(found.font == bold);
    found = try Assets.findSvgFont(&assets, "chip sans", false, true);
    try std.testing.expect(found.font == regular);
    // Unknown families: the default font, bold as an outline.
    found = try Assets.findSvgFont(&assets, "Nope", true, false);
    try std.testing.expect(found.font == try assets.defaultFont() and found.faux_bold);

    // A drawing with text is made again when the fonts change.
    try std.testing.expect((try assets.image("t.svg")) == .ok);
    try std.testing.expect(assets.images.contains("t.svg"));
    try assets.useFonts(&.{.{ .name = "chip-sans", .path = "fonts/chip.ttf", .pos = 0 }});
    try std.testing.expect(!assets.images.contains("t.svg"));
    try std.testing.expect((try assets.image("t.svg")) == .ok);
    // The same fonts again change nothing.
    try assets.useFonts(&.{.{ .name = "Chip Sans", .path = "fonts/chip.ttf", .pos = 0 }});
    try std.testing.expect(assets.images.contains("t.svg"));
}

test "groups include shared components" {
    const gpa = std.testing.allocator;
    const component =
        \\{
        \\  "format": 1,
        \\  "name": "effect row",
        \\  "layers": [
        \\    { "id": "row_bg", "type": "rect", "box": { "x": 0, "y": 0, "w": "w", "h": 10 }, "fill": "#FF0000" },
        \\    { "id": "row_mark", "type": "rect", "box": { "x": "@row_bg.bounds.right", "y": 0, "w": 5, "h": 10 }, "fill": "#0000FF" }
        \\  ]
        \\}
    ;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 40, "background": "#FFFFFF" },
        \\  "params": { "w": { "type": "number", "default": 30 } },
        \\  "layers": [
        \\    { "id": "effects", "type": "group", "include": "parts/effect-row.json", "translate": { "x": 10, "y": 20 } },
        \\    { "id": "after", "type": "rect", "extends": "row_mark", "box": { "y": 0 } }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &.{.{ "parts/effect-row.json", component }}, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    // The component sees the design's params and is moved by the group.
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 25, 25));
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 42, 25));
    // A layer of the design can extend a layer of the component (it reads
    // @row_bg in its own frame: right edge at 40).
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 42, 5));
}

test "component params: args of each type, defaults, and params that hide the design's names" {
    const gpa = std.testing.allocator;
    const component =
        \\{ "format": 1,
        \\  "params": {
        \\    "w": { "type": "number", "default": 10 },
        \\    "c": { "type": "color", "default": "#FF0000" },
        \\    "on": { "type": "bool", "default": true },
        \\    "k": { "type": "enum", "options": ["a", "b"], "default": "a" },
        \\    "n": { "type": "integer" },
        \\    "rows": { "type": "list", "item": { "x": "number" }, "default": [ { "x": 0 } ] }
        \\  },
        \\  "layers": [
        \\    { "id": "bar", "type": "rect", "box": { "x": 0, "y": 0, "w": "w", "h": "k == 'a' ? 10 : 20" }, "fill": "on ? c : #0000FF" },
        \\    { "id": "dot", "type": "rect", "repeat": { "each": "rows", "item": "r" }, "box": { "x": "r.x", "y": "30 + n", "w": 4, "h": 4 }, "fill": "#00FF00" }
        \\  ] }
    ;
    const design =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "params": { "w": { "type": "number", "default": 50 }, "pick": { "type": "text", "default": "b" } },
        \\  "layers": [
        \\    { "id": "one", "type": "group", "include": "c.component.json", "id_prefix": "a_", "args": { "n": 0 } },
        \\    { "id": "two", "type": "group", "include": "c.component.json", "id_prefix": "b_", "translate": { "x": 0, "y": 50 },
        \\      "args": { "w": "w / 2", "c": "#00FF00", "on": false, "k": "pick", "n": 10, "rows": [ { "x": 60 }, { "x": 70 } ] } }
        \\  ] }
    ;
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &.{.{ "c.component.json", component }}, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    const white = [4]u16{ 65535, 65535, 65535, 65535 };
    const red = [4]u16{ 65535, 0, 0, 65535 };
    const green = [4]u16{ 0, 65535, 0, 65535 };
    const blue = [4]u16{ 0, 0, 65535, 65535 };
    // Defaults: the component's own w (10) hides the design's w (50).
    try std.testing.expectEqual(red, pixel(&b, 5, 5));
    try std.testing.expectEqual(white, pixel(&b, 15, 5));
    try std.testing.expectEqual(white, pixel(&b, 5, 15));
    try std.testing.expectEqual(green, pixel(&b, 1, 31));
    // Args: w from the design's w, enum from a design param, a list literal.
    try std.testing.expectEqual(blue, pixel(&b, 20, 65));
    try std.testing.expectEqual(white, pixel(&b, 30, 55));
    try std.testing.expectEqual(green, pixel(&b, 61, 91));
    try std.testing.expectEqual(green, pixel(&b, 71, 91));
    try std.testing.expectEqual(white, pixel(&b, 1, 91));
}

test "component params: nested components, loop names in args, limits and cycles" {
    const gpa = std.testing.allocator;
    const inner =
        \\{ "format": 1, "params": { "s": { "type": "number", "min": 1, "max": 20 } },
        \\  "layers": [ { "id": "sq", "type": "rect", "box": { "x": 0, "y": 0, "w": "s", "h": "s" }, "fill": "#FF0000" } ] }
    ;
    const outer =
        \\{ "format": 1, "params": { "size": { "type": "number", "default": 5 } },
        \\  "layers": [ { "id": "in", "type": "group", "include": "inner.component.json", "args": { "s": "size * 2" } } ] }
    ;
    const design =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 40, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "row", "type": "group", "repeat": { "count": 3 }, "translate": { "x": "i * 30", "y": 0 },
        \\      "layers": [ { "id": "o", "type": "group", "include": "outer.component.json", "args": { "size": "i + 2" } } ] }
        \\  ] }
    ;
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &.{ .{ "inner.component.json", inner }, .{ "outer.component.json", outer } }, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    const red = [4]u16{ 65535, 0, 0, 65535 };
    const white = [4]u16{ 65535, 65535, 65535, 65535 };
    // Iteration i: a square of (i + 2) * 2 pixels at x = i * 30.
    try std.testing.expectEqual(red, pixel(&b, 3, 3));
    try std.testing.expectEqual(white, pixel(&b, 4, 4));
    try std.testing.expectEqual(red, pixel(&b, 35, 5));
    try std.testing.expectEqual(white, pixel(&b, 36, 6));
    try std.testing.expectEqual(red, pixel(&b, 67, 7));
    try std.testing.expectEqual(white, pixel(&b, 68, 8));

    // An arg outside the param's limits [3113].
    const big = try std.mem.replaceOwned(u8, std.testing.allocator, design, "\"i + 2\"", "\"i + 20\"");
    defer std.testing.allocator.free(big);
    code = 0;
    if (try testRenderFiles(gpa, big, &.{ .{ "inner.component.json", inner }, .{ "outer.component.json", outer } }, .{}, &code)) |bb| {
        var x = bb;
        x.deinit(gpa);
    }
    try std.testing.expectEqual(@as(u16, 3113), code);

    // An arg that reads a layer inside its own group [3004].
    const self_ref =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 40 },
        \\  "layers": [ { "id": "o", "type": "group", "include": "outer.component.json", "args": { "size": "@in.bounds.w" } } ] }
    ;
    code = 0;
    if (try testRenderFiles(gpa, self_ref, &.{ .{ "inner.component.json", inner }, .{ "outer.component.json", outer } }, .{}, &code)) |bb| {
        var x = bb;
        x.deinit(gpa);
    }
    try std.testing.expectEqual(@as(u16, 3004), code);
}

test "component args are reported where they are written [1117, 1118, 1101, 3003]" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(a);
    try fs.put("c.component.json",
        \\{ "format": 1,
        \\  "params": { "label": { "type": "text" }, "pic": { "type": "image", "default": "a.png" }, "rows": { "type": "list", "item": { "x": "number" }, "default": [] } },
        \\  "layers": [ { "id": "t", "type": "text", "text": "{label}", "at": { "x": 0, "y": 0 } } ] }
    );
    try fs.put("t.design.json",
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 40 },
        \\  "consts": { "words": ["a", "b"] },
        \\  "params": { "path": { "type": "text", "default": "b.png" } },
        \\  "layers": [
        \\    { "id": "a", "type": "group", "include": "c.component.json", "id_prefix": "a_" },
        \\    { "id": "b", "type": "group", "include": "c.component.json", "id_prefix": "b_", "args": { "label": "'x'", "lable": "'y'" } },
        \\    { "id": "c", "type": "group", "args": { "label": "'x'" }, "layers": [] },
        \\    { "id": "d", "type": "group", "include": "c.component.json", "id_prefix": "d_", "args": { "label": "Fire", "rows": "words" } },
        \\    { "id": "e", "type": "group", "include": "c.component.json", "id_prefix": "e_", "args": { "label": "'ok'", "pic": "path", "rows": [ { "x": 1 } ] } }
        \\  ] }
    );
    var diags = diag.List.init(a);
    _ = try project.load(a, fs.vfs(), &diags);
    var seen: [4]bool = .{ false, false, false, false };
    for (diags.items.items) |d| {
        if (d.severity != .err) continue;
        switch (d.code) {
            1118 => {
                seen[0] = true;
                try std.testing.expectEqualStrings("/layers/0/include", d.path);
            },
            1117 => {
                seen[1] = true;
                try std.testing.expectEqualStrings("/layers/1/args/lable", d.path);
                try std.testing.expectEqualStrings("did you mean 'label'?", d.hint.?);
            },
            1101 => {
                seen[2] = true;
                try std.testing.expectEqualStrings("/layers/2/args", d.path);
            },
            3001, 3002 => try std.testing.expectEqualStrings("/layers/3/args/label", d.path),
            3003 => {
                seen[3] = true;
                try std.testing.expectEqualStrings("/layers/3/args/rows", d.path);
            },
            else => return error.TestUnexpectedResult,
        }
    }
    for (seen) |s| try std.testing.expect(s);
    try std.testing.expectEqual(@as(usize, 5), diags.errorCount());
}

test "problems inside a component name the component file" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(a);
    try fs.put("t.design.json",
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 40 },
        \\  "layers": [
        \\    { "id": "g", "type": "group", "include": "c.json" },
        \\    { "id": "h", "type": "group", "include": "missing.json" },
        \\    { "id": "k", "type": "group", "include": "loop.json" }
        \\  ]
        \\}
    );
    try fs.put("c.json",
        \\{
        \\  "format": 1,
        \\  "layers": [
        \\    { "id": "x", "type": "rect", "box": { "x": "nope", "y": 0, "w": 1, "h": 1 } }
        \\  ]
        \\}
    );
    try fs.put("loop.json", "{ \"format\": 1, \"layers\": [ { \"id\": \"again\", \"type\": \"group\", \"include\": \"loop.json\" } ] }");
    var diags = diag.List.init(a);
    _ = try project.load(a, fs.vfs(), &diags);
    var unknown = false;
    var missing = false;
    var cycle = false;
    for (diags.items.items) |d| switch (d.code) {
        3002 => {
            unknown = true;
            try std.testing.expectEqualStrings("c.json", d.file);
            try std.testing.expectEqualStrings("/layers/0/box/x", d.path);
            try std.testing.expectEqual(@as(u32, 4), d.line);
        },
        1201 => missing = true,
        3004 => {
            cycle = true;
            try std.testing.expectEqualStrings("loop.json", d.file);
        },
        else => {},
    };
    try std.testing.expect(unknown and missing and cycle);
}

test "qr layer: a logo picture in the cleared middle" {
    const gpa = std.testing.allocator;
    const png = try testPng(gpa, 8, 8, .{ 65535, 0, 0, 65535 });
    defer gpa.free(png);
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "params": { "brand": { "type": "image", "default": "logo.png" } },
        \\  "layers": [
        \\    { "id": "code", "type": "qr", "text": "https://example.com/some/longer/path", "level": "high", "logo_src": "{brand}", "box": { "x": 0, "y": 0, "w": 100, "h": 100 } }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &.{.{ "logo.png", png }}, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    // The red picture sits in the middle of the code.
    try std.testing.expectEqual([4]u16{ 65535, 0, 0, 65535 }, pixel(&b, 50, 50));
    // A missing logo file is error 4001, like any image.
    var x = (try testRenderFiles(gpa, design, &.{}, .{}, &code)).?;
    defer x.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 4001), code);
}

test "qr layer: a logo picture in a vector scene" {
    const gpa = std.testing.allocator;
    const png = try testPng(gpa, 8, 8, .{ 65535, 0, 0, 65535 });
    defer gpa.free(png);
    var rig: VectorRig = undefined;
    try rig.initWithFiles(gpa,
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100 },
        \\  "layers": [ { "id": "code", "type": "qr", "text": "hello", "level": "high", "logo_src": "logo.png", "box": { "x": 0, "y": 0, "w": 100, "h": 100 } } ]
        \\}
    , &.{.{ "logo.png", png }});
    defer rig.deinit();
    var images: usize = 0;
    for (rig.scene.items.items) |it| if (it == .image) {
        images += 1;
    };
    try std.testing.expectEqual(@as(usize, 1), images);
}

test "qr style, eye and level as expressions" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const items = try testOutline(gpa, arena_state.allocator(),
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100 },
        \\  "params": { "fancy": { "type": "bool", "default": true } },
        \\  "layers": [ { "id": "code", "type": "qr", "text": "hi", "style": "fancy ? 'dots' : 'square'", "eye": "fancy ? 'circle' : 'square'", "level": "fancy ? 'high' : 'low'", "box": { "x": 0, "y": 0, "w": 100, "h": 100 } } ]
        \\}
    );
    try std.testing.expectEqual(@as(usize, 1), items.len);
}

test "icon markup in a text without markup is a warning" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 40 },
        \\  "layers": [ { "id": "t", "type": "text", "text": "Pay 2 {icon:gold}", "at": { "x": 0, "y": 0 } } ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderDesign(gpa, design, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
}

test "a repeated group in a row: one item per iteration" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const items = try testOutline(gpa, arena_state.allocator(),
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 400, "height": 100 },
        \\  "params": { "words": { "type": "list", "item": { "w": "number" }, "default": [ { "w": 10 }, { "w": 30 }, { "w": 20 } ] } },
        \\  "layers": [
        \\    { "id": "row", "type": "group", "layout": { "gap": 5, "x": 100, "y": 10 }, "layers": [
        \\      { "id": "chip", "type": "group", "repeat": { "each": "words", "item": "c" }, "layers": [
        \\        { "id": "chip_bg", "type": "rect", "box": { "x": 50, "y": 50, "w": "c.w", "h": 10 } },
        \\        { "id": "chip_dot", "type": "rect", "box": { "x": "@chip_bg.bounds.right", "y": 50, "w": 4, "h": 4 } }
        \\      ] }
        \\    ] }
        \\  ]
        \\}
    );
    // Each iteration of chip_bg and its dot, 5 apart, from x 100.
    var lefts: [3]f64 = undefined;
    var dots: [3]f64 = undefined;
    var n: usize = 0;
    var m: usize = 0;
    for (items) |p| {
        if (std.mem.eql(u8, p.id, "chip_bg")) {
            lefts[n] = p.left;
            n += 1;
            try std.testing.expectApproxEqAbs(@as(f64, 10), p.top, 0.001);
        }
        if (std.mem.eql(u8, p.id, "chip_dot")) {
            dots[m] = p.left;
            m += 1;
        }
    }
    try std.testing.expectEqual(@as(usize, 3), n);
    try std.testing.expectApproxEqAbs(@as(f64, 100), lefts[0], 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 100 + 14 + 5), lefts[1], 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 119 + 34 + 5), lefts[2], 0.001);
    // The dot moves with its iteration.
    try std.testing.expectApproxEqAbs(lefts[1] + 30, dots[1], 0.001);
}

test "min_squeeze squeezes a line sideways before the size shrinks" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const items = try testOutline(gpa, arena_state.allocator(),
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 800, "height": 400 },
        \\  "layers": [
        \\    { "id": "plain", "type": "text", "text": "Squeeze me please", "at": { "x": 10, "y": 10 }, "size": 40 },
        \\    { "id": "fits", "type": "text", "text": "Squeeze me please", "at": { "x": 10, "y": 60 }, "size": 40, "max_width": 1000, "min_squeeze": 0.5 },
        \\    { "id": "squeezed", "type": "text", "text": "Squeeze me please", "at": { "x": 10, "y": 110 }, "size": 40, "max_width": 300, "min_squeeze": 0.7 },
        \\    { "id": "clamped", "type": "text", "text": "Squeeze me please", "at": { "x": 10, "y": 160 }, "size": 40, "max_width": 200, "min_squeeze": 0.7 },
        \\    { "id": "off", "type": "text", "text": "Squeeze me please", "at": { "x": 10, "y": 210 }, "size": 40, "max_width": 300 }
        \\  ]
        \\}
    );
    const plain = findPlaced(items, "plain", null);
    try std.testing.expect(plain.w > 300 and plain.w < 450);
    // Already fits: untouched.
    const fits = findPlaced(items, "fits", null);
    try std.testing.expectApproxEqAbs(plain.w, fits.w, 0.001);
    try std.testing.expectEqual(@as(f64, 40), fits.size.?);
    // Needs a little: same size, squeezed to the box (not below 0.7).
    const sq = findPlaced(items, "squeezed", null);
    try std.testing.expectEqual(@as(f64, 40), sq.size.?);
    try std.testing.expect(sq.w <= 300.01 and sq.w >= plain.w * 0.7 - 0.01);
    try std.testing.expectApproxEqAbs(@as(f64, 300), sq.w, 0.01);
    // Needs more than the minimum: squeezed to the minimum, then the size shrinks.
    const cl = findPlaced(items, "clamped", null);
    try std.testing.expect(cl.size.? < 40);
    try std.testing.expect(cl.w <= 200.01);
    // Without min_squeeze the size shrinks as before.
    const off = findPlaced(items, "off", null);
    try std.testing.expect(off.size.? < 40);
    try std.testing.expect(off.w <= 300.01);
    try std.testing.expect(cl.size.? > off.size.? * 0.99 - 8);
}

test "squeezed text draws narrower in pixels, SVG and PDF" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 400, "height": 80 },
        \\  "layers": [
        \\    { "id": "t", "type": "text", "text": "Squeeze me please", "at": { "x": 0, "y": 10 }, "size": 40, "max_width": 200, "min_squeeze": 0.4, "color": "#000000" }
        \\  ]
        \\}
    ;
    var b = (try testRenderDesign(gpa, design, .{}, null)).?;
    defer b.deinit(gpa);
    // Ink only inside the 200 px box, and reaching most of it.
    var max_x: usize = 0;
    var y: usize = 0;
    while (y < b.h) : (y += 1) {
        var x: usize = 0;
        while (x < b.w) : (x += 1) if (pixel(&b, x, y)[3] > 0) {
            max_x = @max(max_x, x);
        };
    }
    try std.testing.expect(max_x > 150 and max_x <= 201);
    // The vector scene carries the scale, and both writers apply it.
    var rig: VectorRig = undefined;
    try rig.init(gpa, design);
    defer rig.deinit();
    var seen: usize = 0;
    for (rig.scene.items.items) |it| if (it == .glyph) {
        try std.testing.expect(it.glyph.xscale < 1 and it.glyph.xscale >= 0.4);
        seen += 1;
    };
    try std.testing.expect(seen > 0);
    const svg = try @import("svg.zig").write(gpa, &rig.scene);
    defer gpa.free(svg);
    const g0 = for (rig.scene.items.items) |it| {
        if (it == .glyph) break it.glyph;
    } else unreachable;
    // The first glyph's matrix: x factor squeezed, y factor not.
    const at = std.mem.indexOf(u8, svg, "matrix(").? + "matrix(".len;
    var parts = std.mem.tokenizeAny(u8, svg[at..], " )");
    const a = try std.fmt.parseFloat(f32, parts.next().?);
    _ = parts.next();
    _ = parts.next();
    const d = try std.fmt.parseFloat(f32, parts.next().?);
    try std.testing.expectApproxEqAbs(g0.xscale, a / d, 0.001);
    try std.testing.expect(a < d);
}

test "blur softens the edge of a layer and keeps its ink" {
    const gpa = std.testing.allocator;
    const plain =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "r", "type": "rect", "box": { "x": 40, "y": 40, "w": 20, "h": 20 }, "fill": "#000000" } ] }
    ;
    const blurred =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "r", "type": "rect", "box": { "x": 40, "y": 40, "w": 20, "h": 20 }, "fill": "#000000",
        \\    "effects": [{ "type": "blur", "radius": 8 }] } ] }
    ;
    var a = (try testRenderDesign(gpa, plain, .{}, null)).?;
    defer a.deinit(gpa);
    var b = (try testRenderDesign(gpa, blurred, .{}, null)).?;
    defer b.deinit(gpa);
    // Outside the rect the plain card is white; the blurred one has grey spilled over.
    try std.testing.expectEqual(@as(u16, 65535), pixel(&a, 35, 50)[0]);
    try std.testing.expect(pixel(&b, 35, 50)[0] < 60000);
    // The middle stays dark and the far corner untouched.
    try std.testing.expect(pixel(&b, 50, 50)[0] < 20000);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 5, 5)[0]);
    // The edge pixel is between the two.
    const edge = pixel(&b, 40, 50)[0];
    try std.testing.expect(edge > 10000 and edge < 55000);
}

test "shadow draws a soft offset copy under the layer" {
    const gpa = std.testing.allocator;
    const d =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "r", "type": "rect", "box": { "x": 30, "y": 30, "w": 20, "h": 20 }, "fill": "#FF0000",
        \\    "effects": [{ "type": "shadow", "x": 10, "y": 10, "blur": 4, "color": "#000000" }] } ] }
    ;
    var b = (try testRenderDesign(gpa, d, .{}, null)).?;
    defer b.deinit(gpa);
    // The layer itself is still red on top.
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 40, 40)[0]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 40, 40)[1]);
    // Below and right of it the shadow darkens the white card.
    try std.testing.expect(pixel(&b, 55, 55)[1] < 30000);
    // Above and left of it nothing was drawn.
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 20, 20)[1]);
    // A shadow without options still draws (default offset 4 down, softness 6).
    const d2 =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "g", "type": "group", "effects": [{ "type": "shadow" }], "layers": [
        \\    { "id": "r", "type": "rect", "box": { "x": 30, "y": 30, "w": 20, "h": 20 }, "fill": "#FF0000" } ] } ] }
    ;
    var soft = (try testRenderDesign(gpa, d2, .{}, null)).?;
    defer soft.deinit(gpa);
    try std.testing.expect(pixel(&soft, 40, 52)[1] < 60000);
}

test "blur and shadow have no vector form: a vector scene still renders them" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const d =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100 },
        \\  "layers": [ { "id": "r", "type": "rect", "box": { "x": 30, "y": 30, "w": 20, "h": 20 }, "fill": "#FF0000",
        \\    "effects": [{ "type": "blur", "radius": 3 }, { "type": "shadow" }] } ] }
    ;
    const items = try testOutline(gpa, a, d);
    try std.testing.expect(items.len >= 1);
}

test "a constant can read a layer's bounds" {
    const gpa = std.testing.allocator;
    const d =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 40, "background": "#FFFFFF" },
        \\  "consts": { "gap": 5, "edge": "@a.bounds.right + gap", "twice": "edge * 2" },
        \\  "layers": [
        \\    { "id": "a", "type": "rect", "box": { "x": 10, "y": 0, "w": 20, "h": 40 }, "fill": "#FF0000" },
        \\    { "id": "b", "type": "rect", "box": { "x": "edge", "y": 0, "w": 10, "h": 40 }, "fill": "#0000FF" },
        \\    { "id": "c", "type": "rect", "box": { "x": "twice", "y": 0, "w": 10, "h": 40 }, "fill": "#00FF00" }
        \\  ] }
    ;
    var b = (try testRenderDesign(gpa, d, .{}, null)).?;
    defer b.deinit(gpa);
    // a ends at 30, b starts at 35, c at 70.
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 20, 10)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 32, 10)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 40, 10)[2]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 40, 10)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 75, 10)[1]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 60, 10)[0]);
}

test "a list constant drives repeat and lookups" {
    const gpa = std.testing.allocator;
    const d =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 20, "background": "#FFFFFF" },
        \\  "consts": { "widths": [10, 30, 20], "cols": [{ "name": "a", "w": 4 }, { "name": "b", "w": 6 }], "first_col": "cols[0].w + cols.b" },
        \\  "layers": [
        \\    { "id": "bar", "type": "rect", "repeat": { "each": "widths", "item": "n", "index": "i" },
        \\      "box": { "x": "i * 30", "y": 0, "w": "n.value", "h": 20 }, "fill": "#000000" },
        \\    { "id": "mark", "type": "rect", "box": { "x": 0, "y": 15, "w": "first_col", "h": 5 }, "fill": "#FF0000" }
        \\  ] }
    ;
    var b = (try testRenderDesign(gpa, d, .{}, null)).?;
    defer b.deinit(gpa);
    // Bars: x 0..10, 30..60, 60..80 (the second reaches the third).
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 5, 5)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 20, 5)[0]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 45, 5)[0]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 70, 5)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 90, 5)[0]);
    // The red mark is first_col = 4 + 6 = 10 wide.
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 5, 17)[0]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 9, 17)[1]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 12, 17)[1]);
    try std.testing.expectEqual(@as(u16, 0), pixel(&b, 5, 17)[1]);
}

const clip_design =
    \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
    \\  "layers": [
    \\    { "id": "disc", "type": "ellipse", "box": { "x": 10, "y": 10, "w": 80, "h": 80 }, "visible": false },
    \\    { "id": "band", "type": "rect", "anchor": "center", "box": { "x": 50, "y": 50, "w": 100, "h": 20 }, "rotate": 90, "visible": false },
    \\    { "id": "red", "type": "rect", "box": { "x": 0, "y": 0, "w": 100, "h": 100 }, "fill": "#FF0000", "clip_to": "disc" },
    \\    { "id": "g", "type": "group", "clip_to": "band", "layers": [
    \\      { "id": "green", "type": "rect", "box": { "x": 0, "y": 0, "w": 100, "h": 100 }, "fill": "#00FF00" }
    \\    ] }
    \\  ] }
;

test "clip_to: a layer and a group draw only inside their shape" {
    const gpa = std.testing.allocator;
    inline for (.{ 1, 2 }) |scale| {
        var b = (try testRenderDesign(gpa, clip_design, .{ .scale = scale }, null)).?;
        defer b.deinit(gpa);
        const s: usize = scale;
        const white = [4]u16{ 65535, 65535, 65535, 65535 };
        const red = [4]u16{ 65535, 0, 0, 65535 };
        const green = [4]u16{ 0, 65535, 0, 65535 };
        // Inside the disc, outside the band: red.
        try std.testing.expectEqual(red, pixel(&b, 25 * s, 50 * s));
        // The box corner is outside the disc: the rect is cut away there.
        try std.testing.expectEqual(white, pixel(&b, 12 * s, 12 * s));
        try std.testing.expectEqual(white, pixel(&b, 95 * s, 50 * s));
        // The band turned upright: the group shows from top to bottom in it,
        // also where the disc does not reach, and nowhere else.
        try std.testing.expectEqual(green, pixel(&b, 50 * s, 50 * s));
        try std.testing.expectEqual(green, pixel(&b, 50 * s, 3 * s));
        try std.testing.expectEqual(green, pixel(&b, 45 * s, 97 * s));
        try std.testing.expectEqual(white, pixel(&b, 35 * s, 3 * s));
        try std.testing.expectEqual(red, pixel(&b, 35 * s, 50 * s));
    }
}

test "clip_to inside a repeated group takes the shape of the same iteration" {
    const gpa = std.testing.allocator;
    const d =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 30, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "cells", "type": "group", "repeat": { "count": 2, "index": "i" }, "translate": { "x": "i * 50", "y": 0 }, "layers": [
        \\      { "id": "hole", "type": "polygon", "points": [[5, 5], [25, 5], [25, 25], [5, 25]], "visible": false },
        \\      { "id": "fill", "type": "rect", "box": { "x": 0, "y": 0, "w": 50, "h": 30 }, "fill": "#0000FF", "clip_to": "hole" }
        \\    ] }
        \\  ] }
    ;
    var b = (try testRenderDesign(gpa, d, .{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 15, 15));
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 65, 15));
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 40, 15)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 90, 15)[0]);
    try std.testing.expectEqual(@as(u16, 65535), pixel(&b, 15, 2)[0]);
}

test "clip_to in a vector scene, SVG and PDF is a real clip path" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    try rig.init(gpa, clip_design);
    defer rig.deinit();
    const items = rig.scene.items.items;
    // The hidden shapes draw nothing; each clipped layer sits in a clip group.
    try std.testing.expectEqual(@as(usize, 6), items.len);
    const disc = items[0].begin.clip;
    try std.testing.expect(disc.cmds[0] == .move and disc.cmds[disc.cmds.len - 1] == .close);
    try std.testing.expect(items[1] == .fill and items[2] == .end);
    // The band's rotation is in its path: its corners now span x 40..60.
    const band = items[3].begin.clip;
    for (band.cmds) |cmd| if (cmd == .move or cmd == .line) {
        const p = if (cmd == .move) cmd.move else cmd.line;
        try std.testing.expect(@abs(p[0] - 40) < 0.01 or @abs(p[0] - 60) < 0.01);
    };
    try std.testing.expect(items[4] == .fill and items[5] == .end);

    const out = try @import("svg.zig").write(gpa, &rig.scene);
    defer gpa.free(out);
    try @import("svg.zig").expectBalanced(out);
    try std.testing.expect(std.mem.indexOf(u8, out, "<clipPath id=\"c0\"><path d=\"M") != null);
    try std.testing.expect(std.mem.indexOf(u8, out, "<clipPath id=\"c1\"><path d=\"M") != null);
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, out, "<g clip-path=\"url(#c"));

    const content = try @import("pdf_vector.zig").contentOf(gpa, &rig.scene);
    defer gpa.free(content);
    // Two clips: a path, `W n` inside a saved state, closed with `Q`.
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, content, " W n\n"));
    try std.testing.expect(std.mem.indexOf(u8, content, " c ") != null);
}

test "clip_to around a layer drawn as pixels in a vector scene" {
    const gpa = std.testing.allocator;
    const d =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 100 },
        \\  "layers": [
        \\    { "id": "disc", "type": "ellipse", "box": { "x": 10, "y": 10, "w": 80, "h": 80 }, "visible": false },
        \\    { "id": "soft", "type": "rect", "box": { "x": 0, "y": 0, "w": 100, "h": 100 }, "fill": "#FF0000", "clip_to": "disc", "effects": [{ "type": "blur", "radius": 4 }] }
        \\  ] }
    ;
    var rig: VectorRig = undefined;
    try rig.init(gpa, d);
    defer rig.deinit();
    const items = rig.scene.items.items;
    try std.testing.expect(items[0] == .begin and items[0].begin == .clip);
    try std.testing.expect(items[1] == .raster);
    try std.testing.expect(items[2] == .end);
}

test "a card's _width and _height replace the design's canvas size" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("t.design.json",
        \\{ "format": 1, "name": "t", "canvas": { "width": 200, "height": 100, "dpi": 300, "bleed": 4, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "bar", "type": "rect", "box": { "x": 0, "y": 0, "w": "canvas.w", "h": "50%" }, "fill": "#FF0000" } ] }
    );
    try fs.put("t.cards.json",
        \\{ "format": 1, "design": "t.design.json", "cards": [
        \\  { "id": "plain" },
        \\  { "id": "wide", "_width": 300 },
        \\  { "id": "tall", "_width": 120, "_height": 240, "_dpi": 600, "_bleed": 0 }
        \\] }
    );
    var diags = diag.List.init(arena);
    const proj = try project.load(arena, fs.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    const set = &proj.sets[0];
    var plain = (try renderCard(gpa, &assets, set, 0, .{}, &diags)).?;
    defer plain.deinit(gpa);
    var wide = (try renderCard(gpa, &assets, set, 1, .{}, &diags)).?;
    defer wide.deinit(gpa);
    var tall = (try renderCard(gpa, &assets, set, 2, .{}, &diags)).?;
    defer tall.deinit(gpa);
    // No override: the design's size, dpi and bleed.
    try std.testing.expectEqual(@as(u32, 200), plain.w);
    try std.testing.expectEqual(@as(u32, 100), plain.h);
    try std.testing.expectEqual(@as(f64, 300), plain.dpi);
    try std.testing.expectEqual(@as(f64, 4), plain.bleed);
    // One side overridden, the other inherited.
    try std.testing.expectEqual(@as(u32, 300), wide.w);
    try std.testing.expectEqual(@as(u32, 100), wide.h);
    try std.testing.expectEqual(@as(u32, 300), wide.canvas_w);
    try std.testing.expectEqual(@as(f64, 300), wide.dpi);
    // Both, and dpi and bleed.
    try std.testing.expectEqual(@as(u32, 120), tall.w);
    try std.testing.expectEqual(@as(u32, 240), tall.h);
    try std.testing.expectEqual(@as(f64, 600), tall.dpi);
    try std.testing.expectEqual(@as(f64, 0), tall.bleed);
    // Layers sized from the canvas follow the card: `canvas.w` and `50%`.
    try std.testing.expect(pixel(&wide, 299, 10)[1] == 0);
    try std.testing.expect(pixel(&wide, 299, 60)[1] != 0);
    try std.testing.expect(pixel(&tall, 119, 100)[1] == 0);
    try std.testing.expect(pixel(&tall, 119, 130)[1] != 0);
}

/// What `testStyled` saw of card `index`: glyph items in the vector scene,
/// the outline of every layer and whether warning 3209 came.
const StyledCard = struct { glyphs: usize, items: []const Placed, warned_italic: bool };

/// Renders card `index` of `design` with cards `cards` (a JSON array) and
/// the symbol font at `sym.ttf`, as a vector scene with an outline.
fn testStyled(gpa: Allocator, arena: Allocator, design: []const u8, cards: []const u8, index: usize) !StyledCard {
    var fs = project.MemFs.init(arena);
    try fs.put("t.design.json", design);
    try fs.put("sym.ttf", symbol_font_data);
    try fs.put("t.cards.json", try std.fmt.allocPrint(arena, "{{ \"format\": 1, \"design\": \"t.design.json\", \"cards\": {s} }}", .{cards}));
    var diags = diag.List.init(arena);
    const proj = try project.load(arena, fs.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    var scene = vector.Scene.init(gpa);
    defer scene.deinit();
    const o = try arena.create(Outline);
    o.* = .{ .arena = arena };
    try std.testing.expect(try renderVector(gpa, &assets, &proj.sets[0], index, .{ .outline = o }, &scene, &diags));
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var glyphs: usize = 0;
    for (scene.items.items) |it| if (it == .glyph) {
        glyphs += 1;
    };
    var warned = false;
    for (diags.items.items) |d| if (d.code == 3209) {
        warned = true;
    };
    return .{ .glyphs = glyphs, .items = o.items.items, .warned_italic = warned };
}

test "text bold: a literal true draws faux bold without font_bold, at the regular width" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 300, "height": 60 },
        \\  "layers": [
        \\    { "id": "plain", "type": "text", "text": "AB <b>", "at": { "x": 0, "y": 0 }, "size": 20 },
        \\    { "id": "bold", "type": "text", "text": "AB <b>", "at": { "x": 0, "y": 30 }, "size": 20, "bold": true }
        \\  ]
        \\}
    ;
    const got = try testStyled(gpa, a, design, "[{ \"id\": \"one\" }]", 0);
    // 4 + 1 glyphs plain ("<b>" is text without markup), each twice when bold.
    try std.testing.expectEqual(@as(usize, 5 + 10), got.glyphs);
    try std.testing.expectEqual(findPlaced(got.items, "plain", null).w, findPlaced(got.items, "bold", null).w);
}

test "text bold and italic: expressions per card, font_bold, measuring and auto-shrink" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    // U+25CB is wider in the symbol font than in Lato, so the bold font
    // shows in the width.
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 400, "height": 100 },
        \\  "fonts": { "sym": "sym.ttf" },
        \\  "params": { "rare": { "type": "bool", "default": false } },
        \\  "layers": [
        \\    { "id": "t", "type": "text", "text": "○○○○", "at": { "x": 0, "y": 0 }, "size": 20, "bold": "rare", "font_bold": "sym" },
        \\    { "id": "fit", "type": "text", "text": "○○○○", "at": { "x": 0, "y": 30 }, "size": 20, "bold": "rare", "font_bold": "sym", "max_width": 54, "min_size": 4 },
        \\    { "id": "fit_size", "type": "rect", "box": { "x": 0, "y": 60, "w": "@fit.size", "h": 1 } },
        \\    { "id": "it", "type": "text", "text": "x", "at": { "x": 0, "y": 70 }, "italic": "rare" }
        \\  ]
        \\}
    ;
    const cards = "[{ \"id\": \"common\", \"rare\": false }, { \"id\": \"rare\", \"rare\": true }]";
    const common = try testStyled(gpa, a, design, cards, 0);
    const rare = try testStyled(gpa, a, design, cards, 1);
    const wc = findPlaced(common.items, "t", null).w;
    const wr = findPlaced(rare.items, "t", null).w;
    // Lato: 0.663 em, the symbol font: 0.894 em per circle.
    try std.testing.expectApproxEqAbs(@as(f64, 4 * 0.663 * 20), wc, 0.1);
    try std.testing.expectApproxEqAbs(@as(f64, 4 * 0.894 * 20), wr, 0.1);
    // A bold font of its own: no thickening outline.
    try std.testing.expectEqual(common.glyphs, rare.glyphs);
    // Auto-shrink measures the bold font: 54 px fits the regular text at
    // 20 px (53 px wide), the bold one only at 15 px.
    try std.testing.expectEqual(@as(f64, 20), findPlaced(common.items, "fit_size", null).w);
    try std.testing.expectEqual(@as(f64, 15), findPlaced(rare.items, "fit_size", null).w);
    try std.testing.expect(findPlaced(rare.items, "fit", null).w <= 54.01);
    // Italic without font_italic: upright, with warning 3209 on the card
    // that turns it on.
    try std.testing.expect(!common.warned_italic);
    try std.testing.expect(rare.warned_italic);
}

test "text bold with markup: the tags add to the base style" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 300, "height": 60 },
        \\  "layers": [
        \\    { "id": "t", "type": "text", "markup": true, "bold": true, "text": "A<b>B</b><i>C</i>", "at": { "x": 0, "y": 0 }, "size": 20 }
        \\  ]
        \\}
    ;
    const got = try testStyled(gpa, a, design, "[{ \"id\": \"one\" }]", 0);
    // Every letter is bold (twice), C bold italic, drawn upright (3209).
    try std.testing.expectEqual(@as(usize, 6), got.glyphs);
    try std.testing.expect(got.warned_italic);
}

/// `testOutline` that also gives the problems found while drawing.
fn testOutlineDiags(gpa: Allocator, arena: Allocator, design: []const u8, diags: *diag.List) ![]const Placed {
    var fs = project.MemFs.init(arena);
    try fs.put("t.design.json", design);
    try fs.put("t.cards.json", "{ \"format\": 1, \"design\": \"t.design.json\", \"cards\": [{ \"id\": \"one\" }] }");
    const proj = try project.load(arena, fs.vfs(), diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    const o = try arena.create(Outline);
    o.* = .{ .arena = arena };
    if (try renderCard(gpa, &assets, &proj.sets[0], 0, .{ .outline = o }, diags)) |bmp| {
        var b = bmp;
        b.deinit(gpa);
    }
    return o.items.items;
}

test "repeat grid: cells from each origin corner, rows as a cap, columns and rows alone [3114, 3215]" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    // Iteration -> (col, row) for 5 iterations in 3 columns (2 rows).
    const origins = [_][]const u8{ "top-left", "top-right", "bottom-left", "bottom-right" };
    const want = [_][5][2]f64{
        .{ .{ 0, 0 }, .{ 1, 0 }, .{ 2, 0 }, .{ 0, 1 }, .{ 1, 1 } },
        .{ .{ 2, 0 }, .{ 1, 0 }, .{ 0, 0 }, .{ 2, 1 }, .{ 1, 1 } },
        .{ .{ 0, 1 }, .{ 1, 1 }, .{ 2, 1 }, .{ 0, 0 }, .{ 1, 0 } },
        .{ .{ 2, 1 }, .{ 1, 1 }, .{ 0, 1 }, .{ 2, 0 }, .{ 1, 0 } },
    };
    for (origins, want) |origin, cells| {
        const design = try std.fmt.allocPrint(a,
            \\{{ "format": 1, "name": "t", "canvas": {{ "width": 200, "height": 200 }}, "layers": [
            \\  {{ "id": "c", "type": "rect", "repeat": {{ "count": 5, "columns": 3, "cell": {{ "w": 20, "h": 10, "gap": 5, "row_gap": 2 }}, "origin": "{s}" }},
            \\    "box": {{ "x": "10 + cell.x", "y": "cell.y", "w": "cell.w", "h": "cell.h + col * 0 + row * 0" }} }}
            \\] }}
        , .{origin});
        const items = try testOutline(gpa, a, design);
        for (cells, 0..) |cr, i| {
            const p = findPlaced(items, "c", @intCast(i));
            try std.testing.expectApproxEqAbs(10 + cr[0] * 25, p.left, 0.001);
            try std.testing.expectApproxEqAbs(cr[1] * 12, p.top, 0.001);
            try std.testing.expectApproxEqAbs(@as(f64, 20), p.w, 0.001);
        }
    }

    // rows caps the iterations; columns and rows alone give every cell.
    var diags = diag.List.init(a);
    const items = try testOutlineDiags(gpa, a,
        \\{ "format": 1, "name": "t", "canvas": { "width": 200, "height": 200 }, "layers": [
        \\  { "id": "capped", "type": "rect", "repeat": { "count": 7, "columns": 2, "rows": 3 }, "box": { "x": "col * 10", "y": "row * 10", "w": 5, "h": 5 } },
        \\  { "id": "all", "type": "rect", "repeat": { "columns": "1 + 1", "rows": 2.5 }, "box": { "x": "col * 10", "y": "100 + row * 10", "w": 5, "h": 5 } }
        \\] }
    , &diags);
    var capped: usize = 0;
    var all: usize = 0;
    for (items) |p| {
        if (std.mem.eql(u8, p.id, "capped")) capped += 1;
        if (std.mem.eql(u8, p.id, "all")) all += 1;
    }
    try std.testing.expectEqual(@as(usize, 6), capped);
    try std.testing.expectEqual(@as(usize, 4), all);
    try std.testing.expectEqual(@as(usize, 1), diags.items.items.len);
    try std.testing.expectEqual(@as(u16, 3215), diags.items.items[0].code);
    try std.testing.expectApproxEqAbs(@as(f64, 110), findPlaced(items, "all", 3).top, 0.001);

    // Fewer than 1 column is an error when the card is drawn.
    var code: u16 = 0;
    if (try testRenderDesign(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 20, "height": 20 }, "params": { "n": { "type": "number", "default": 0 } }, "layers": [
        \\  { "id": "c", "type": "rect", "repeat": { "count": 3, "columns": "n" }, "box": { "x": 0, "y": 0, "w": 5, "h": 5 } }
        \\] }
    , .{}, &code)) |*b| {
        var bb = b.*;
        bb.deinit(gpa);
    }
    try std.testing.expectEqual(@as(u16, 3114), code);
}

test "repeat grid: a group per cell, rotated in place, with a nested grid that hides the outer names" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const items = try testOutline(gpa, a,
        \\{ "format": 1, "name": "t", "canvas": { "width": 300, "height": 300 }, "layers": [
        \\  { "id": "face", "type": "group", "repeat": { "count": 6, "index": "f", "columns": 3, "cell": { "w": 100, "h": 100 } },
        \\    "translate": { "x": "cell.x", "y": "100 + cell.y" }, "rotate": "f + 1 in [4, 6] ? 180 : 0", "layers": [
        \\    { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": "cell.w", "h": "cell.h" } },
        \\    { "id": "pip", "type": "ellipse", "repeat": { "count": 2, "columns": 2, "cell": { "w": 10, "h": 10, "gap": 5 } },
        \\      "box": { "x": "10 + cell.x + f", "y": "10 + cell.y", "w": "cell.w", "h": "cell.h" } }
        \\  ] }
        \\] }
    );
    // Face 4 (f 3) sits at col 0, row 1, turned 180 degrees around its own centre.
    var seen: usize = 0;
    for (items) |p| if (std.mem.eql(u8, p.id, "face")) {
        const f: f64 = @floatFromInt(p.instance.?);
        const col = @mod(f, 3);
        const row = @floor(f / 3);
        try std.testing.expectApproxEqAbs(col * 100, p.left, 0.001);
        try std.testing.expectApproxEqAbs(100 + row * 100, p.top, 0.001);
        try std.testing.expectApproxEqAbs(p.left + 50, p.px, 0.001);
        try std.testing.expectApproxEqAbs(p.top + 50, p.py, 0.001);
        try std.testing.expectApproxEqAbs(@as(f64, if (p.instance.? == 3 or p.instance.? == 5) 180 else 0), p.rotate, 0.001);
        seen += 1;
    };
    try std.testing.expectEqual(@as(usize, 6), seen);
    // The pips use the inner cell (10 wide, 15 apart) and the outer index.
    var pips: usize = 0;
    for (items) |p| if (std.mem.eql(u8, p.id, "pip")) {
        try std.testing.expectApproxEqAbs(@as(f64, 10), p.w, 0.001);
        if (p.left > 100 and p.left < 200 and p.top > 200) {
            // Face 5 (f 4): col 1, row 1.
            try std.testing.expect(p.left == 100 + 10 + 4 or p.left == 100 + 25 + 4);
            try std.testing.expectApproxEqAbs(@as(f64, 210), p.top, 0.001);
            pips += 1;
        }
    };
    try std.testing.expectEqual(@as(usize, 2), pips);
}

test "grid layout: fixed, auto and fr columns, row heights, align and cross, a repeated child" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const items = try testOutline(gpa, a,
        \\{ "format": 1, "name": "t", "canvas": { "width": 400, "height": 400 }, "layers": [
        \\  { "id": "g", "type": "group", "layout": { "direction": "grid", "columns": [30, "auto", "1fr", "3fr"], "w": 230, "gap": 10, "row_gap": 4, "x": 5, "y": 7, "align": "end", "cross": "center" }, "layers": [
        \\    { "id": "a", "type": "rect", "box": { "x": 999, "y": 999, "w": 10, "h": 20 } },
        \\    { "id": "hidden", "type": "rect", "visible": false, "box": { "x": 0, "y": 0, "w": 500, "h": 500 } },
        \\    { "id": "b", "type": "rect", "box": { "x": 0, "y": 0, "w": 25, "h": 10 } },
        \\    { "id": "dots", "type": "ellipse", "repeat": { "count": 3 }, "box": { "x": 0, "y": 0, "w": 8, "h": 8 } },
        \\    { "id": "z", "type": "rect", "box": { "x": 0, "y": 0, "w": 15, "h": 30 } }
        \\  ] },
        \\  { "id": "h", "type": "group", "layout": { "direction": "grid", "columns": 2, "x": 300, "y": 0 }, "layers": [
        \\    { "id": "h1", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 } },
        \\    { "id": "h2", "type": "rect", "box": { "x": 0, "y": 0, "w": 20, "h": 5 } },
        \\    { "id": "h3", "type": "rect", "box": { "x": 0, "y": 0, "w": 15, "h": 5 } }
        \\  ] }
        \\] }
    );
    // Columns: 30, auto (widest of b and z: 25), then 230 - 30 - 25 - 30
    // = 145 shared 1:3 (36.25, 108.75). Row 0 is 20 high, row 1 is 30.
    const xs = [_]f64{ 5, 45, 80, 126.25 };
    const ws = [_]f64{ 30, 25, 36.25, 108.75 };
    const ra = findPlaced(items, "a", null);
    try std.testing.expectApproxEqAbs(xs[0] + ws[0] - 10, ra.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 7), ra.top, 0.001);
    const rb = findPlaced(items, "b", null);
    try std.testing.expectApproxEqAbs(xs[1], rb.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 12), rb.top, 0.001);
    const d0 = findPlaced(items, "dots", 0);
    try std.testing.expectApproxEqAbs(xs[2] + ws[2] - 8, d0.left, 0.001);
    const d1 = findPlaced(items, "dots", 1);
    try std.testing.expectApproxEqAbs(xs[3] + ws[3] - 8, d1.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 13), d1.top, 0.001);
    const d2 = findPlaced(items, "dots", 2);
    try std.testing.expectApproxEqAbs(xs[0] + ws[0] - 8, d2.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 7 + 20 + 4 + 11), d2.top, 0.001);
    const z = findPlaced(items, "z", null);
    try std.testing.expectApproxEqAbs(xs[1] + ws[1] - 15, z.left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 31), z.top, 0.001);
    // columns: 2 without w: auto columns, start aligned.
    try std.testing.expectApproxEqAbs(@as(f64, 300 + 15), findPlaced(items, "h2", null).left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 300), findPlaced(items, "h3", null).left, 0.001);
    try std.testing.expectApproxEqAbs(@as(f64, 10), findPlaced(items, "h3", null).top, 0.001);
}

test "tracking: auto-shrink, wrap, bold and the vector scene" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const items = try testOutline(gpa, arena_state.allocator(),
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 800, "height": 400 },
        \\  "layers": [
        \\    { "id": "plain", "type": "text", "text": "Spaced out", "at": { "x": 10, "y": 10 }, "size": 40 },
        \\    { "id": "wide", "type": "text", "text": "Spaced out", "at": { "x": 10, "y": 60 }, "size": 40, "tracking": 0.1 },
        \\    { "id": "fit", "type": "text", "text": "Spaced out", "at": { "x": 10, "y": 110 }, "size": 40, "tracking": "0.05 * 2", "max_width": 200 },
        \\    { "id": "bold", "type": "text", "text": "Spaced out", "at": { "x": 10, "y": 160 }, "size": 40, "bold": true },
        \\    { "id": "boldwide", "type": "text", "text": "Spaced out", "at": { "x": 10, "y": 210 }, "size": 40, "bold": true, "tracking": 0.1 },
        \\    { "id": "wrapped", "type": "text", "text": "Spaced out", "at": { "x": 10, "y": 260 }, "size": 40, "wrap": 250 },
        \\    { "id": "wrapwide", "type": "text", "text": "Spaced out", "at": { "x": 10, "y": 310 }, "size": 40, "wrap": 250, "tracking": 0.4 }
        \\  ]
        \\}
    );
    const plain = findPlaced(items, "plain", null);
    // Ten code points: nine gaps of 4 px.
    try std.testing.expectApproxEqAbs(plain.w + 36, findPlaced(items, "wide", null).w, 0.01);
    // Auto-shrink measures with the tracking, which scales with the size.
    const fit = findPlaced(items, "fit", null);
    try std.testing.expect(fit.size.? < 40);
    try std.testing.expect(fit.w <= 200.01);
    try std.testing.expectApproxEqAbs((plain.w + 36) * fit.size.? / 40, fit.w, 2);
    try std.testing.expectApproxEqAbs(findPlaced(items, "bold", null).w + 36, findPlaced(items, "boldwide", null).w, 0.01);
    // Fits on one line without tracking, wraps with it.
    const wr = findPlaced(items, "wrapped", null);
    const ww = findPlaced(items, "wrapwide", null);
    try std.testing.expect(ww.h > wr.h * 1.5);

    // The vector scene places glyphs from the same walk.
    var rigs: [2]VectorRig = undefined;
    const designs = [2][]const u8{
        \\{ "format": 1, "name": "t", "canvas": { "width": 400, "height": 80 },
        \\  "layers": [ { "id": "t", "type": "text", "text": "AVA", "at": { "x": 200, "y": 10 }, "anchor": "top", "size": 40 } ] }
        ,
        \\{ "format": 1, "name": "t", "canvas": { "width": 400, "height": 80 },
        \\  "layers": [ { "id": "t", "type": "text", "text": "AVA", "at": { "x": 200, "y": 10 }, "anchor": "top", "size": 40, "tracking": -0.1 } ] }
        ,
    };
    var xs: [2][3]f32 = undefined;
    for (&rigs, designs, &xs) |*rig, d, *x| {
        try rig.init(gpa, d);
        var n: usize = 0;
        for (rig.scene.items.items) |it| if (it == .glyph) {
            x[n] = it.glyph.x;
            n += 1;
        };
        try std.testing.expectEqual(@as(usize, 3), n);
    }
    defer for (&rigs) |*rig| rig.deinit();
    // -4 px between glyphs, centred: the outer glyphs move 4 px in each.
    try std.testing.expectApproxEqAbs(xs[0][0] + 4, xs[1][0], 0.01);
    try std.testing.expectApproxEqAbs(xs[0][1], xs[1][1], 0.01);
    try std.testing.expectApproxEqAbs(xs[0][2] - 4, xs[1][2], 0.01);
}

test "tracking 0 draws the same pixels as no tracking" {
    const gpa = std.testing.allocator;
    const a =
        \\{ "format": 1, "name": "t", "canvas": { "width": 300, "height": 120, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "t", "type": "text", "markup": true, "text": "<b>Hello</b> there, a long line", "at": { "x": 150, "y": 10 }, "anchor": "top", "align": "justify", "wrap": 200, "size": 24, "max_lines": 2
    ;
    var b0 = (try testRenderDesign(gpa, a ++ " } ] }", .{}, null)).?;
    defer b0.deinit(gpa);
    var b1 = (try testRenderDesign(gpa, a ++ ", \"tracking\": 0 } ] }", .{}, null)).?;
    defer b1.deinit(gpa);
    try std.testing.expectEqualSlices(u16, b0.px, b1.px);
}

test "huge tracking is clamped to 10 ems and still draws" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const items = try testOutline(gpa, arena_state.allocator(),
        \\{ "format": 1, "name": "t", "canvas": { "width": 400, "height": 200 },
        \\  "layers": [
        \\    { "id": "ten", "type": "text", "text": "AB", "at": { "x": 10, "y": 10 }, "size": 20, "tracking": 10 },
        \\    { "id": "big", "type": "text", "text": "AB", "at": { "x": 10, "y": 50 }, "size": 20, "tracking": 1e9 },
        \\    { "id": "digits", "type": "text", "text": "AB", "at": { "x": 10, "y": 90 }, "size": 20, "tracking": "1234567890123456789012345678901234567890" },
        \\    { "id": "neg", "type": "text", "text": "AB", "at": { "x": 10, "y": 130 }, "size": 20, "tracking": -1e9 },
        \\    { "id": "minus1", "type": "text", "text": "AB", "at": { "x": 10, "y": 170 }, "size": 20, "tracking": -1 }
        \\  ] }
    );
    const ten = findPlaced(items, "ten", null).w;
    try std.testing.expectApproxEqAbs(ten, findPlaced(items, "big", null).w, 0.01);
    try std.testing.expectApproxEqAbs(ten, findPlaced(items, "digits", null).w, 0.01);
    try std.testing.expectApproxEqAbs(findPlaced(items, "minus1", null).w, findPlaced(items, "neg", null).w, 0.01);

    const design =
        \\{ "format": 1, "name": "t", "canvas": { "width": 100, "height": 40 },
        \\  "layers": [ { "id": "t", "type": "text", "text": "Hello", "at": { "x": 0, "y": 0 }, "size": 20, "tracking": "1234567890123456789012345678901234567890" },
        \\    { "id": "u", "type": "text", "text": "Hello", "at": { "x": 0, "y": 20 }, "size": 20, "tracking": 1e9 } ] }
    ;
    var b = (try testRenderDesign(gpa, design, .{}, null)).?;
    defer b.deinit(gpa);
    var rig: VectorRig = undefined;
    try rig.init(gpa, design);
    defer rig.deinit();
}

test "conic gradients with hard stops" {
    const gpa = std.testing.allocator;
    // Four quarters, clockwise from the top: red, green, blue, black.
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "pie", "type": "rect", "box": { "x": 0, "y": 0, "w": 100, "h": 100 }, "gradient": { "type": "conic", "stops": [
        \\      { "color": "#FF0000", "at": 0 }, { "color": "#FF0000", "at": 0.25 }, { "color": "#00FF00", "at": 0.25 }, { "color": "#00FF00", "at": 0.5 },
        \\      { "color": "#0000FF", "at": 0.5 }, { "color": "#0000FF", "at": 0.75 }, { "color": "#000000", "at": 0.75 }, { "color": "#000000", "at": 1 } ] } },
        \\    { "id": "turned", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "gradient": { "type": "conic", "angle": 90, "stops": [
        \\      { "color": "#FF0000", "at": 0 }, { "color": "#FF0000", "at": 0.5 }, { "color": "#0000FF", "at": 0.5 }, { "color": "#0000FF", "at": 1 } ] } }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderDesign(gpa, design, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    const red = [4]u16{ 65535, 0, 0, 65535 };
    const green = [4]u16{ 0, 65535, 0, 65535 };
    const blue = [4]u16{ 0, 0, 65535, 65535 };
    const black = [4]u16{ 0, 0, 0, 65535 };
    try std.testing.expectEqual(red, pixel(&b, 75, 25));
    try std.testing.expectEqual(green, pixel(&b, 75, 75));
    try std.testing.expectEqual(blue, pixel(&b, 25, 75));
    try std.testing.expectEqual(black, pixel(&b, 25, 25));
    // Hard stops: every pixel is one of the four colors, none a blend.
    var y: usize = 10;
    while (y < 100) : (y += 1) {
        var x: usize = 10;
        while (x < 100) : (x += 1) {
            const p = pixel(&b, x, y);
            const pure = std.meta.eql(p, red) or std.meta.eql(p, green) or std.meta.eql(p, blue) or std.meta.eql(p, black);
            if (!pure) return error.TestUnexpectedResult;
        }
    }
    // angle 90 starts on the right: red sweeps through the bottom half, blue the top.
    try std.testing.expectEqual(red, pixel(&b, 5, 8));
    try std.testing.expectEqual(blue, pixel(&b, 5, 1));
}

test "stroke and text gradients" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 300, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "box", "type": "rect", "box": { "x": 10, "y": 10, "w": 80, "h": 80 }, "fill": "#00FF00", "stroke": { "width": 10, "gradient": { "stops": ["#FF0000", "#0000FF"] } } },
        \\    { "id": "word", "type": "text", "text": "HI", "at": { "x": 120, "y": 10 }, "size": 80, "color": "#00FF00", "gradient": { "angle": 90, "stops": ["#FF0000", "#0000FF"] } },
        \\    { "id": "rim", "type": "text", "text": "I", "at": { "x": 250, "y": 10 }, "size": 80, "color": "#00FF00", "stroke": { "width": 4, "gradient": { "stops": ["#FF0000", "#FF0000"] } } }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderDesign(gpa, design, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    // The fill keeps its color; the stroke runs red to blue.
    try std.testing.expectEqual([4]u16{ 0, 65535, 0, 65535 }, pixel(&b, 50, 50));
    const sl = pixel(&b, 10, 50);
    const sr = pixel(&b, 90, 50);
    try std.testing.expect(sl[0] > 55000 and sl[1] == 0 and sl[2] < 10000);
    try std.testing.expect(sr[2] > 55000 and sr[1] == 0 and sr[0] < 10000);
    // Text: no green anywhere, and every pixel off the white background
    // lies inside the glyphs drawn plain.
    var plain = (try testRenderDesign(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 300, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [ { "id": "word", "type": "text", "text": "HI", "at": { "x": 120, "y": 10 }, "size": 80, "color": "#000000" } ] }
    , .{}, null)).?;
    defer plain.deinit(gpa);
    var inked: usize = 0;
    var top_red = false;
    var bottom_blue = false;
    var y: usize = 0;
    while (y < 100) : (y += 1) {
        var x: usize = 110;
        while (x < 240) : (x += 1) {
            const p = pixel(&b, x, y);
            if (std.meta.eql(p, [4]u16{ 65535, 65535, 65535, 65535 })) continue;
            inked += 1;
            try std.testing.expect(pixel(&plain, x, y)[0] < 65535);
            try std.testing.expect(p[1] <= @min(p[0], p[2]) + 1 or p[1] < 65535 / 2);
            const solid = p[1] == 0;
            if (solid and y < 35 and p[0] > 50000) top_red = true;
            if (solid and y > 65 and p[2] > 40000) bottom_blue = true;
        }
    }
    try std.testing.expect(inked > 500);
    try std.testing.expect(top_red and bottom_blue);
    // Outline gradient: red rim, the glyph itself still green.
    var rim_red = false;
    var body_green = false;
    y = 0;
    while (y < 100) : (y += 1) {
        var x: usize = 245;
        while (x < 300) : (x += 1) {
            const p = pixel(&b, x, y);
            if (std.meta.eql(p, [4]u16{ 65535, 0, 0, 65535 })) rim_red = true;
            if (std.meta.eql(p, [4]u16{ 0, 65535, 0, 65535 })) body_green = true;
        }
    }
    try std.testing.expect(rim_red and body_green);

    // SVG and PDF keep these layers as pixels.
    var rig: VectorRig = undefined;
    try rig.init(gpa, design);
    defer rig.deinit();
    var rasters: usize = 0;
    for (rig.scene.items.items) |it| switch (it) {
        .raster => rasters += 1,
        .glyph, .fill, .stroke => return error.TestUnexpectedResult,
        else => {},
    };
    try std.testing.expectEqual(@as(usize, 3), rasters);
}

// ------------------------------------------------------------------ path layers and image tint

/// Renders card `index` of `cards` (the "cards" array of a cards file);
/// null (and the first error code in `code`) when it is not drawn.
fn testRenderCard(gpa: Allocator, design: []const u8, cards: []const u8, index: usize, files: []const [2][]const u8, code: ?*u16) !?raster.Bitmap {
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("t.design.json", design);
    for (files) |f| try fs.put(f[0], f[1]);
    try fs.put("t.cards.json", try std.fmt.allocPrint(arena, "{{ \"format\": 1, \"design\": \"t.design.json\", \"cards\": {s} }}", .{cards}));
    var diags = diag.List.init(arena);
    const proj = try project.load(arena, fs.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    const b = try renderCard(gpa, &assets, &proj.sets[0], index, .{}, &diags);
    if (code) |out| for (diags.items.items) |d| if (d.severity == .err) {
        out.* = d.code;
        break;
    };
    return b;
}

const red_px = [4]u16{ 65535, 0, 0, 65535 };
const white_px = [4]u16{ 65535, 65535, 65535, 65535 };

test "path layer: fit contain, fill, cover and none in a box" {
    const gpa = std.testing.allocator;
    // A 10 x 20 frame in 100 x 100 boxes at y 50.
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 400, "height": 200, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "contain", "type": "path", "d": "M0 0 H10 V20 H0 Z", "box": { "x": 0, "y": 50, "w": 100, "h": 100 }, "fill": "#FF0000" },
        \\    { "id": "fill", "type": "path", "d": "M0 0 H10 V20 H0 Z", "box": { "x": 100, "y": 50, "w": 100, "h": 100 }, "fit": "fill", "fill": "#FF0000" },
        \\    { "id": "cover", "type": "path", "d": "M0 0 H10 V20 H0 Z", "box": { "x": 200, "y": 50, "w": 100, "h": 100 }, "fit": "cover", "fill": "#FF0000" },
        \\    { "id": "none", "type": "path", "d": "M0 0 H10 V20 H0 Z", "box": { "x": 300, "y": 50, "w": 100, "h": 100 }, "fit": "1 > 0 ? 'none' : 'fill'", "fill": "#FF0000" }
        \\  ]
        \\}
    ;
    var code: u16 = 0;
    var b = (try testRenderDesign(gpa, design, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    // contain: 50 x 100, centred (x 25 to 75).
    try std.testing.expectEqual(red_px, pixel(&b, 30, 100));
    try std.testing.expectEqual(white_px, pixel(&b, 20, 100));
    // fill: the whole box.
    try std.testing.expectEqual(red_px, pixel(&b, 102, 52));
    try std.testing.expectEqual(red_px, pixel(&b, 197, 147));
    // cover: 100 x 200, centred, reaching past the box.
    try std.testing.expectEqual(red_px, pixel(&b, 250, 10));
    try std.testing.expectEqual(red_px, pixel(&b, 250, 190));
    // none: 10 x 20 at the box's top-left corner.
    try std.testing.expectEqual(red_px, pixel(&b, 305, 55));
    try std.testing.expectEqual(white_px, pixel(&b, 315, 55));
    try std.testing.expectEqual(white_px, pixel(&b, 305, 75));
}

test "path layer: nonzero fill, a reversed inner outline is a hole" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "hole", "type": "path", "d": "M10 10 H90 V90 H10 Z M30 30 V70 H70 V30 Z", "fill": "#FF0000" },
        \\    { "id": "same", "type": "path", "d": "M110 10 H190 V90 H110 Z M130 30 H170 V70 H130 Z", "fill": "#FF0000" }
        \\  ]
        \\}
    ;
    var b = (try testRenderDesign(gpa, design, .{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(red_px, pixel(&b, 20, 50));
    try std.testing.expectEqual(white_px, pixel(&b, 50, 50));
    try std.testing.expectEqual(red_px, pixel(&b, 150, 50));
    try std.testing.expectEqual(white_px, pixel(&b, 5, 5));
}

test "path layer: d with holes per card, and a bad one" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "params": { "w": { "type": "text", "default": "50" } },
        \\  "layers": [
        \\    { "id": "p", "type": "path", "d": "M0 0 H{w} V10 H0 Z", "fill": "#FF0000" },
        \\    { "id": "r", "type": "rect", "box": { "x": 0, "y": 50, "w": "@p.bounds.w", "h": 10 }, "fill": "#FF0000" }
        \\  ]
        \\}
    ;
    const cards =
        \\[{ "id": "a", "w": "30" }, { "id": "b", "w": "80" }, { "id": "bad", "w": "8 0 Q" }]
    ;
    var a = (try testRenderCard(gpa, design, cards, 0, &.{}, null)).?;
    defer a.deinit(gpa);
    try std.testing.expectEqual(red_px, pixel(&a, 25, 5));
    try std.testing.expectEqual(white_px, pixel(&a, 35, 5));
    try std.testing.expectEqual(white_px, pixel(&a, 35, 55));
    var b = (try testRenderCard(gpa, design, cards, 1, &.{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(red_px, pixel(&b, 75, 5));
    try std.testing.expectEqual(red_px, pixel(&b, 75, 55));
    var code: u16 = 0;
    var bad = try testRenderCard(gpa, design, cards, 2, &.{}, &code);
    if (bad) |*x| x.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 3115), code);
}

test "path layer: literal d is read when the design loads" {
    const arena_state = std.testing.allocator;
    var arena = std.heap.ArenaAllocator.init(arena_state);
    defer arena.deinit();
    const a = arena.allocator();
    const bad =
        \\{ "format": 1, "name": "t", "canvas": { "width": 10, "height": 10 },
        \\  "layers": [{ "id": "p", "type": "path", "d": "M0 0 L5" }] }
    ;
    var diags = diag.List.init(a);
    _ = try design_mod.load(a, &diags, "t.design.json", bad);
    try std.testing.expect(diags.items.items.len > 0);
    try std.testing.expectEqual(@as(u16, 1120), diags.items.items[0].code);
    const nobox =
        \\{ "format": 1, "name": "t", "canvas": { "width": 10, "height": 10 },
        \\  "layers": [{ "id": "p", "type": "path", "d": "M0 0 L5 5", "fit": "cover" },
        \\    { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": "@p.box.w", "h": 1 } }] }
    ;
    var d2 = diag.List.init(a);
    _ = try design_mod.load(a, &d2, "t.design.json", nobox);
    var codes: [2]u16 = .{ 0, 0 };
    for (d2.items.items, 0..) |d, i| if (i < 2) {
        codes[i] = d.code;
    };
    try std.testing.expectEqual(@as(usize, 2), d2.errorCount());
    try std.testing.expectEqual([2]u16{ 1101, 3002 }, codes);
}

test "path layer: vector scene has its fill and stroke as paths" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "p", "type": "path", "d": "M0 0 C10 0 20 10 20 20 Z", "box": { "x": 10, "y": 10, "w": 40, "h": 40 }, "fill": "#FF0000", "stroke": { "color": "#0000FF", "width": 2 } }
        \\  ]
        \\}
    ;
    var rig: VectorRig = undefined;
    try rig.init(gpa, design);
    defer rig.deinit();
    const items = rig.scene.items.items;
    try std.testing.expectEqual(@as(usize, 2), items.len);
    try std.testing.expect(items[0] == .fill);
    try std.testing.expect(items[1] == .stroke);
    const cmds = items[0].fill.path.cmds;
    try std.testing.expectEqual(@as(usize, 3), cmds.len);
    // The 20 x 20 frame scaled by 2 into the box.
    try std.testing.expectEqual(vector.Point{ 10, 10 }, cmds[0].move);
    try std.testing.expectEqual(vector.Point{ 50, 50 }, cmds[1].cubic[2]);
}

test "path layer: clip_to a path and a stroke gradient" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "ring", "type": "path", "d": "M10 10 H90 V90 H10 Z M30 30 V70 H70 V30 Z", "visible": false },
        \\    { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 100, "h": 100 }, "fill": "#FF0000", "clip_to": "ring" },
        \\    { "id": "s", "type": "path", "d": "M110 50 H190", "fill": "#00000000", "stroke": { "width": 10, "gradient": { "stops": ["#FF0000", "#0000FF"] } } }
        \\  ]
        \\}
    ;
    var b = (try testRenderDesign(gpa, design, .{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(red_px, pixel(&b, 20, 50));
    try std.testing.expectEqual(white_px, pixel(&b, 50, 50));
    try std.testing.expectEqual(white_px, pixel(&b, 5, 5));
    const left = pixel(&b, 112, 50);
    const right = pixel(&b, 188, 50);
    try std.testing.expect(left[0] > 60000 and left[2] < 5000);
    try std.testing.expect(right[2] > 60000 and right[0] < 5000);
    try std.testing.expectEqual(white_px, pixel(&b, 150, 40));
    // In a vector scene the clip is a path; the gradient stroke is pixels.
    var rig: VectorRig = undefined;
    try rig.init(gpa, design);
    defer rig.deinit();
    var clip = false;
    var ras = false;
    for (rig.scene.items.items) |it| switch (it) {
        .begin => |bg| if (bg == .clip) {
            clip = true;
        },
        .raster => ras = true,
        else => {},
    };
    try std.testing.expect(clip and ras);
}

test "path layer: arrowheads at both ends of an open path, none on a closed one" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 200, "height": 100, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "p", "type": "path", "d": "M20 50 H180", "fill": "#00000000", "stroke": { "color": "#FF0000", "width": 4, "arrow": "both" } },
        \\    { "id": "box", "type": "path", "d": "M20 70 H60 V90 H20 Z", "fill": "#00000000", "stroke": { "color": "#FF0000", "width": 4, "arrow": "both" } }
        \\  ]
        \\}
    ;
    var b = (try testRenderDesign(gpa, design, .{}, null)).?;
    defer b.deinit(gpa);
    // Heads 16 long and 17.6 wide: wider than the 4 pixel line near each end.
    try std.testing.expectEqual(red_px, pixel(&b, 30, 47));
    try std.testing.expectEqual(red_px, pixel(&b, 170, 47));
    try std.testing.expectEqual(red_px, pixel(&b, 30, 52));
    try std.testing.expectEqual(white_px, pixel(&b, 100, 47));
    // The line is pulled back, so nothing reaches past the tips.
    try std.testing.expectEqual(white_px, pixel(&b, 17, 50));
    try std.testing.expectEqual(white_px, pixel(&b, 182, 50));
    // The closed outline has no heads at its corner.
    try std.testing.expectEqual(white_px, pixel(&b, 26, 64));

    var rig: VectorRig = undefined;
    try rig.init(gpa, design);
    defer rig.deinit();
    const items = rig.scene.items.items;
    // The line, its two heads (end, then start), then the closed outline.
    try std.testing.expectEqual(@as(usize, 4), items.len);
    try std.testing.expect(items[0] == .stroke and items[1] == .fill and items[2] == .fill and items[3] == .stroke);
    const line = items[0].stroke.path.cmds;
    try std.testing.expect(@abs(line[0].move[0] - 32.8) < 0.01);
    try std.testing.expect(@abs(line[1].line[0] - 167.2) < 0.01);
    const end = items[1].fill.path.cmds;
    try std.testing.expectEqual(vector.Point{ 180, 50 }, end[0].move);
    try std.testing.expect(@abs(end[1].line[0] - 164) < 0.01 and @abs(@abs(end[1].line[1] - 50) - 8.8) < 0.01);
    try std.testing.expectEqual(vector.Point{ 20, 50 }, items[2].fill.path.cmds[0].move);
    try std.testing.expectEqual(Color{ .r = 65535, .g = 0, .b = 0, .a = 65535 }, items[1].fill.color);
}

test "path layer: arrowheads follow the control points of curves" {
    const gpa = std.testing.allocator;
    var rig: VectorRig = undefined;
    // The first curve leaves and arrives straight down; the second's first
    // control point is its start, so its start head follows the next one.
    try rig.init(gpa,
        \\{ "format": 1, "name": "t", "canvas": { "width": 200, "height": 100 },
        \\  "layers": [
        \\    { "id": "a", "type": "path", "d": "M100 90 C100 10 180 10 180 90", "fill": "#00000000", "stroke": { "color": "#000000", "width": 2, "arrow": "both" } },
        \\    { "id": "b", "type": "path", "d": "M20 20 C20 20 60 20 60 60", "fill": "#00000000", "stroke": { "color": "#000000", "width": 2, "arrow": "start" } }
        \\  ] }
    );
    defer rig.deinit();
    const items = rig.scene.items.items;
    try std.testing.expectEqual(@as(usize, 5), items.len);
    // Heads of a 2 pixel line: 8 long, 4.4 wide on each side.
    const curve = items[0].stroke.path.cmds;
    const last = curve[curve.len - 1].cubic[2];
    try std.testing.expect(@abs(@sqrt((last[0] - 180) * (last[0] - 180) + (last[1] - 90) * (last[1] - 90)) - 6.4) < 0.01);
    try std.testing.expect(@abs(@sqrt((curve[0].move[0] - 100) * (curve[0].move[0] - 100) + (curve[0].move[1] - 90) * (curve[0].move[1] - 90)) - 6.4) < 0.01);
    const end = items[1].fill.path.cmds;
    try std.testing.expectEqual(vector.Point{ 180, 90 }, end[0].move);
    try std.testing.expect(@abs(end[1].line[1] - 82) < 0.01 and @abs(@abs(end[1].line[0] - 180) - 4.4) < 0.01);
    const start = items[2].fill.path.cmds;
    try std.testing.expectEqual(vector.Point{ 100, 90 }, start[0].move);
    try std.testing.expect(@abs(start[1].line[1] - 82) < 0.01);
    try std.testing.expect(items[3] == .stroke);
    const side = items[4].fill.path.cmds;
    try std.testing.expectEqual(vector.Point{ 20, 20 }, side[0].move);
    try std.testing.expect(@abs(side[1].line[0] - 28) < 0.01 and @abs(@abs(side[1].line[1] - 20) - 4.4) < 0.01);
}

const evenodd_design =
    \\{
    \\  "format": 1,
    \\  "name": "t",
    \\  "canvas": { "width": 220, "height": 110, "background": "#FFFFFF" },
    \\  "params": { "rule": { "type": "text", "default": "evenodd" } },
    \\  "layers": [
    \\    { "id": "eo", "type": "path", "d": "M10 10 H70 V70 H10 Z M40 40 H100 V100 H40 Z", "fill": "#FF0000", "fill_rule": "evenodd" },
    \\    { "id": "nz", "type": "path", "d": "M110 10 H170 V70 H110 Z M140 40 H200 V100 H140 Z", "fill": "#FF0000", "fill_rule": "rule == 'evenodd' ? 'nonzero' : rule" }
    \\  ]
    \\}
;

test "path layer: even-odd fill leaves the overlap of two outlines empty" {
    const gpa = std.testing.allocator;
    var b = (try testRenderDesign(gpa, evenodd_design, .{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(red_px, pixel(&b, 20, 20));
    try std.testing.expectEqual(white_px, pixel(&b, 55, 55));
    try std.testing.expectEqual(red_px, pixel(&b, 90, 90));
    // The same outlines with the nonzero rule are filled where they overlap.
    try std.testing.expectEqual(red_px, pixel(&b, 155, 55));
    try std.testing.expectEqual(red_px, pixel(&b, 120, 20));

    var rig: VectorRig = undefined;
    try rig.init(gpa, evenodd_design);
    defer rig.deinit();
    const items = rig.scene.items.items;
    try std.testing.expectEqual(@as(usize, 2), items.len);
    try std.testing.expect(items[0].fill.path.evenodd and !items[1].fill.path.evenodd);
    const out = try @import("svg.zig").write(gpa, &rig.scene);
    defer gpa.free(out);
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, out, " fill-rule=\"evenodd\""));
    const content = try @import("pdf_vector.zig").contentOf(gpa, &rig.scene);
    defer gpa.free(content);
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, content, " f* Q\n"));
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, content, " f Q\n"));
}

test "path layer: a bad fill_rule is an error per card, and clip_to follows the rule" {
    const gpa = std.testing.allocator;
    var code: u16 = 0;
    var bad = try testRenderCard(gpa, evenodd_design, "[{ \"id\": \"x\", \"rule\": \"x\" }]", 0, &.{}, &code);
    if (bad) |*x| x.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 3109), code);

    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 110, "height": 110, "background": "#FFFFFF" },
        \\  "layers": [
        \\    { "id": "shape", "type": "path", "d": "M10 10 H70 V70 H10 Z M40 40 H100 V100 H40 Z", "fill_rule": "evenodd", "visible": false },
        \\    { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 110, "h": 110 }, "fill": "#FF0000", "clip_to": "shape" }
        \\  ]
        \\}
    ;
    var b = (try testRenderDesign(gpa, design, .{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(red_px, pixel(&b, 20, 20));
    try std.testing.expectEqual(white_px, pixel(&b, 55, 55));
    try std.testing.expectEqual(red_px, pixel(&b, 90, 90));
    var rig: VectorRig = undefined;
    try rig.init(gpa, design);
    defer rig.deinit();
    try std.testing.expect(rig.scene.items.items[0].begin.clip.evenodd);
    const out = try @import("svg.zig").write(gpa, &rig.scene);
    defer gpa.free(out);
    try std.testing.expect(std.mem.indexOf(u8, out, "\" clip-rule=\"evenodd\"/></clipPath>") != null);
    const content = try @import("pdf_vector.zig").contentOf(gpa, &rig.scene);
    defer gpa.free(content);
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, content, " W* n\n"));
}

test "typed constants: a color list as a fill per card, text and item fields" {
    const gpa = std.testing.allocator;
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 100, "background": "#FFFFFF" },
        \\  "params": { "k": { "type": "integer", "default": 0 } },
        \\  "consts": {
        \\    "types": { "type": "list", "item": "color", "value": ["#F00", "#00FF00", "#0000FF"], "note": "One per kind" },
        \\    "label": { "type": "text", "value": "a" },
        \\    "on": { "type": "bool", "value": true },
        \\    "size": { "type": "number", "value": 20 },
        \\    "rows": { "type": "list", "item": { "name": "text", "tint": { "type": "color", "default": "#0000FF" } }, "value": [{ "name": "x", "tint": "#FF0000" }, { "name": "y" }] }
        \\  },
        \\  "layers": [
        \\    { "id": "a", "type": "rect", "box": { "x": 0, "y": 0, "w": "size", "h": 20 }, "fill": "types[k]", "visible": "on and label == 'a'" },
        \\    { "id": "b", "type": "rect", "box": { "x": 0, "y": 30, "w": "len(types) * 10", "h": 20 }, "fill": "last(types)" },
        \\    { "id": "c", "type": "rect", "box": { "x": 0, "y": 60, "w": 20, "h": 20 }, "fill": "rows[1].tint" },
        \\    { "id": "d", "type": "rect", "box": { "x": 30, "y": 60, "w": 20, "h": 20 }, "fill": "rows.x" },
        \\    { "id": "e", "type": "group", "repeat": { "each": "types", "item": "c" }, "layers": [
        \\      { "id": "dot", "type": "rect", "box": { "x": "60 + i * 10", "y": 90, "w": 10, "h": 10 }, "fill": "c" }
        \\    ] }
        \\  ]
        \\}
    ;
    const cards =
        \\[{ "id": "a", "k": 0 }, { "id": "b", "k": 2 }]
    ;
    const blue = [4]u16{ 0, 0, 65535, 65535 };
    const green = [4]u16{ 0, 65535, 0, 65535 };
    var a = (try testRenderCard(gpa, design, cards, 0, &.{}, null)).?;
    defer a.deinit(gpa);
    try std.testing.expectEqual(red_px, pixel(&a, 10, 10));
    try std.testing.expectEqual(white_px, pixel(&a, 25, 10));
    try std.testing.expectEqual(blue, pixel(&a, 25, 40));
    try std.testing.expectEqual(white_px, pixel(&a, 35, 40));
    try std.testing.expectEqual(blue, pixel(&a, 10, 70));
    try std.testing.expectEqual(red_px, pixel(&a, 40, 70));
    try std.testing.expectEqual(red_px, pixel(&a, 65, 95));
    try std.testing.expectEqual(green, pixel(&a, 75, 95));
    try std.testing.expectEqual(blue, pixel(&a, 85, 95));
    var b = (try testRenderCard(gpa, design, cards, 1, &.{}, null)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(blue, pixel(&b, 10, 10));
}

const tint_svg_src =
    \\<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10">
    \\  <rect x="0" y="0" width="10" height="10" fill="currentColor"/>
    \\</svg>
;

test "image tint: currentColor SVG, PNG by strength, untinted unchanged" {
    const gpa = std.testing.allocator;
    // Half-transparent white.
    const png = try testPng(gpa, 10, 10, .{ 32768, 32768, 32768, 32768 });
    defer gpa.free(png);
    const design =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 40, "background": "#00000000" },
        \\  "layers": [
        \\    { "id": "svg", "type": "image", "src": "icon.svg", "box": { "x": 0, "y": 0, "w": 20, "h": 20 }, "tint": "#12AB34" },
        \\    { "id": "svg2", "type": "image", "src": "icon.svg", "box": { "x": 20, "y": 0, "w": 20, "h": 20 }, "tint": "#0000FF" },
        \\    { "id": "png", "type": "image", "src": "dot.png", "box": { "x": 40, "y": 0, "w": 20, "h": 20 }, "tint": "#FF0000", "tint_strength": 0.5 },
        \\    { "id": "plain", "type": "image", "src": "dot.png", "box": { "x": 60, "y": 0, "w": 20, "h": 20 } },
        \\    { "id": "plainsvg", "type": "image", "src": "art.svg", "box": { "x": 0, "y": 20, "w": 20, "h": 10 } },
        \\    { "id": "tintsvg", "type": "image", "src": "art.svg", "box": { "x": 20, "y": 20, "w": 20, "h": 10 }, "tint": "#00FF00" }
        \\  ]
        \\}
    ;
    const files = [_][2][]const u8{ .{ "icon.svg", tint_svg_src }, .{ "dot.png", png }, .{ "art.svg", test_svg } };
    var code: u16 = 0;
    var b = (try testRenderFiles(gpa, design, &files, .{}, &code)).?;
    defer b.deinit(gpa);
    try std.testing.expectEqual(@as(u16, 0), code);
    try std.testing.expectEqual([4]u16{ 0x1212, 0xABAB, 0x3434, 65535 }, pixel(&b, 10, 10));
    try std.testing.expectEqual([4]u16{ 0, 0, 65535, 65535 }, pixel(&b, 30, 10));
    // Premultiplied: alpha kept, colour half way to red.
    const p = pixel(&b, 50, 10);
    const plain = pixel(&b, 70, 10);
    try std.testing.expect(plain[3] > 32000 and plain[3] < 33500 and plain[0] == plain[3] and plain[1] == plain[3]);
    try std.testing.expectEqual(plain[3], p[3]);
    try std.testing.expect(@abs(@as(i32, p[0]) - p[3]) <= 2);
    try std.testing.expect(@abs(@as(i32, p[1]) - p[3] / 2) <= 2);
    try std.testing.expect(@abs(@as(i32, p[2]) - p[3] / 2) <= 2);
    // An SVG without currentColor: untinted as it is, tinted as a whole.
    try std.testing.expectEqual(red_px, pixel(&b, 5, 25));
    try std.testing.expectEqual([4]u16{ 0, 65535, 0, 65535 }, pixel(&b, 25, 25));
}

test "image tint: each tint of an SVG is cached on its own" {
    const gpa = std.testing.allocator;
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("icon.svg", tint_svg_src);
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    try std.testing.expect((try assets.image("icon.svg")) == .ok);
    const a = (try assets.sizedTinted("icon.svg", 10, 10, "#FF0000".*)).?;
    const b = (try assets.sizedTinted("icon.svg", 10, 10, "#0000FF".*)).?;
    const c2 = (try assets.sized("icon.svg", 10, 10)).?;
    try std.testing.expect(a != b and a != c2 and b != c2);
    try std.testing.expect(a == (try assets.sizedTinted("icon.svg", 10, 10, "#FF0000".*)).?);
    assets.invalidate("icon.svg");
    try std.testing.expectEqual(@as(usize, 0), assets.images.count());
}

test "sizes_only keeps the size and average color, and drawing decodes again" {
    const gpa = std.testing.allocator;
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("a.svg", tint_svg_src);
    try fs.put("bad.png", "not a picture");
    var plain = Assets.init(gpa, fs.vfs());
    defer plain.deinit();
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    const want = (try plain.image("a.svg")).ok;
    assets.sizes_only = true;
    for (0..2) |_| {
        const got = (try assets.image("a.svg")).ok;
        try std.testing.expectEqual(@as(usize, 0), got.bytes());
        try std.testing.expectEqual([2]u32{ want.w, want.h }, [2]u32{ got.w, got.h });
        try std.testing.expectEqual(want.average(), got.average());
    }
    try std.testing.expect((try assets.image("bad.png")) == .bad);
    try std.testing.expect((try assets.image("none.png")) == .missing);
    assets.sizes_only = false;
    try std.testing.expectEqualSlices(u16, want.px, (try assets.image("a.svg")).ok.px);
    try std.testing.expect(assets.isSvg("a.svg"));
    // An image that was drawn already stays as it is.
    assets.sizes_only = true;
    try std.testing.expectEqualSlices(u16, want.px, (try assets.image("a.svg")).ok.px);
}

test "trim frees the images unused for longest and keeps the last card's" {
    const gpa = std.testing.allocator;
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    const svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"10\" height=\"10\"><rect width=\"10\" height=\"10\" fill=\"red\"/></svg>";
    for ([_][]const u8{ "a.svg", "b.svg", "c.svg" }) |p| try fs.put(p, svg);
    var assets = Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    _ = try assets.image("a.svg");
    _ = try assets.sized("a.svg", 20, 20);
    assets.trim(1 << 20);
    _ = try assets.image("b.svg");
    assets.trim(1 << 20);
    _ = try assets.image("a.svg");
    _ = try assets.image("c.svg");
    try std.testing.expectEqual(@as(usize, 4), assets.images.count());
    // One picture is 800 bytes, a's larger size 3200. b is the oldest.
    assets.trim(5000);
    try std.testing.expectEqual(@as(usize, 3), assets.images.count());
    try std.testing.expect(!assets.images.contains("b.svg") and !assets.isSvg("b.svg"));
    // Nothing was used since: both go, with every size, until it fits.
    _ = try assets.image("c.svg");
    assets.trim(0);
    try std.testing.expectEqual(@as(usize, 1), assets.images.count());
    try std.testing.expect(assets.images.contains("c.svg"));
    try std.testing.expect((try assets.image("a.svg")) == .ok);
    try std.testing.expect((try assets.sized("a.svg", 20, 20)) != null);
}
