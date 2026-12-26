//! Pixels: premultiplied 16-bit RGBA bitmaps, anti-aliased shapes, image
//! sampling, effects, compositing and PNG encoding
//! (docs: site/content/docs/rendering-model.md).

const std = @import("std");
const Color = @import("value.zig").Color;
const Allocator = std.mem.Allocator;

/// Premultiplied RGBA, each channel 0..65535.
pub const Paint = [4]f32;

pub fn paint(c: Color, opacity: f64) Paint {
    const a = @as(f32, @floatFromInt(c.a)) * @as(f32, @floatCast(std.math.clamp(opacity, 0, 1)));
    const k = a / 65535.0;
    return .{
        @as(f32, @floatFromInt(c.r)) * k,
        @as(f32, @floatFromInt(c.g)) * k,
        @as(f32, @floatFromInt(c.b)) * k,
        a,
    };
}

pub const Bitmap = struct {
    /// Position of the top-left pixel on the canvas.
    x: i32 = 0,
    y: i32 = 0,
    w: u32,
    h: u32,
    /// Premultiplied RGBA, row-major, 4 values per pixel.
    px: []u16,
    /// Print resolution (`canvas.dpi`), 0 when unknown. Written to PNG and PDF.
    dpi: f64 = 0,
    /// Bleed in pixels on every side (`canvas.bleed`); the trim box is inside it.
    bleed: f64 = 0,
    /// White margin added around the card for crop marks, in pixels.
    margin: f64 = 0,
    /// Bitmap pixels per canvas pixel (`render.Options.scale`). Without a
    /// dpi, the PDF page and the crop marks use it to keep their size.
    scale: f64 = 1,
    /// Canvas size in canvas pixels; larger than w x h for a proxy render
    /// (`render.Options.scale`). 0 when unknown.
    canvas_w: u32 = 0,
    canvas_h: u32 = 0,
    /// Canvas rectangle (x0, y0, x1, y1) that holds every pixel drawn so
    /// far; empty while x0 >= x1. Compositing only walks this part.
    ink: [4]i32 = .{ std.math.maxInt(i32), std.math.maxInt(i32), std.math.minInt(i32), std.math.minInt(i32) },

    pub fn init(gpa: Allocator, x: i32, y: i32, w: u32, h: u32) Allocator.Error!Bitmap {
        const px = try gpa.alloc(u16, @as(usize, w) * h * 4);
        @memset(px, 0);
        return .{ .x = x, .y = y, .w = w, .h = h, .px = px };
    }

    pub fn deinit(b: *Bitmap, gpa: Allocator) void {
        gpa.free(b.px);
        b.* = undefined;
    }

    /// A hash of what the bitmap looks like: its size and its pixels, so two
    /// renders that differ in any pixel (almost surely) differ here, and
    /// equal pixels always give the same hash. The review (`qa.json`) keeps
    /// it so a change of a design that draws the same card does not count as
    /// an edit. Not cryptographic.
    pub fn lookHash(b: *const Bitmap) u64 {
        var h = std.hash.Wyhash.init(0x796f736869646131);
        h.update(std.mem.asBytes(&b.w));
        h.update(std.mem.asBytes(&b.h));
        h.update(std.mem.sliceAsBytes(b.px));
        return h.final();
    }

    pub fn fill(b: *Bitmap, p: Paint) void {
        const v = [4]u16{ q16(p[0]), q16(p[1]), q16(p[2]), q16(p[3]) };
        var i: usize = 0;
        while (i < b.px.len) : (i += 4) @memcpy(b.px[i..][0..4], &v);
        b.inkAll();
    }

    /// Grows the ink rectangle to include canvas rectangle `r`.
    pub fn touch(b: *Bitmap, r: [4]i32) void {
        b.ink = .{ @min(b.ink[0], r[0]), @min(b.ink[1], r[1]), @max(b.ink[2], r[2]), @max(b.ink[3], r[3]) };
    }

    /// Marks the whole bitmap as drawn (after a change that is not tracked).
    pub fn inkAll(b: *Bitmap) void {
        b.ink = .{ b.x, b.y, b.x + @as(i32, @intCast(b.w)), b.y + @as(i32, @intCast(b.h)) };
    }

    /// The drawn part, clipped to the bitmap; null when nothing was drawn.
    pub fn inkRect(b: *const Bitmap) ?[4]i32 {
        return b.clip(b.ink[0], b.ink[1], b.ink[2], b.ink[3]);
    }

    /// Blends `p` scaled by coverage onto canvas pixel (cx, cy), source-over.
    pub inline fn blend(b: *Bitmap, cx: i32, cy: i32, p: Paint, cov: f32) void {
        const lx = cx - b.x;
        const ly = cy - b.y;
        if (lx < 0 or ly < 0 or lx >= b.w or ly >= b.h) return;
        if (cov <= 0) return;
        if (cx < b.ink[0]) b.ink[0] = cx;
        if (cy < b.ink[1]) b.ink[1] = cy;
        if (cx >= b.ink[2]) b.ink[2] = cx + 1;
        if (cy >= b.ink[3]) b.ink[3] = cy + 1;
        blendAt(b.px[(@as(usize, @intCast(ly)) * b.w + @as(usize, @intCast(lx))) * 4 ..][0..4], p, cov);
    }

    /// Pixel rectangle (canvas coordinates) clipped to this bitmap.
    pub fn clip(b: *const Bitmap, x0: i64, y0: i64, x1: i64, y1: i64) ?[4]i32 {
        const cx0 = @max(x0, b.x);
        const cy0 = @max(y0, b.y);
        const cx1 = @min(x1, @as(i64, b.x) + b.w);
        const cy1 = @min(y1, @as(i64, b.y) + b.h);
        if (cx0 >= cx1 or cy0 >= cy1) return null;
        return .{ @intCast(cx0), @intCast(cy0), @intCast(cx1), @intCast(cy1) };
    }
};

inline fn q16(v: f32) u16 {
    return @intFromFloat(clampf(v + 0.5, 0, 65535));
}

// Float min/max/clamp for the per-pixel loops: plain comparisons, because
// @min/@max on floats become calls in WebAssembly (NaN rules). NaN clamps
// to `lo`.
inline fn minf(a: f32, b: f32) f32 {
    return if (a < b) a else b;
}

inline fn maxf(a: f32, b: f32) f32 {
    return if (a > b) a else b;
}

inline fn clampf(v: f32, lo: f32, hi: f32) f32 {
    return if (!(v >= lo)) lo else if (v > hi) hi else v;
}

inline fn blendAt(d: *[4]u16, p: Paint, cov: f32) void {
    if (cov <= 0) return;
    const c = minf(cov, 1);
    const sa = p[3] * c;
    if (sa <= 0) return;
    const inv = 1 - sa / 65535.0;
    if (inv == 0) {
        // Opaque: nothing of the destination shows (d * 0 is exactly 0).
        inline for (0..4) |i| d[i] = q16(p[i] * c);
        return;
    }
    inline for (0..4) |i| {
        d[i] = q16(p[i] * c + @as(f32, @floatFromInt(d[i])) * inv);
    }
}

/// Source-over of `src` onto `dst` at their canvas positions.
pub fn composite(dst: *Bitmap, src: *const Bitmap) void {
    const ink = src.inkRect() orelse return;
    const r = dst.clip(ink[0], ink[1], ink[2], ink[3]) orelse return;
    dst.touch(r);
    var y = r[1];
    while (y < r[3]) : (y += 1) {
        const sy: usize = @intCast(y - src.y);
        const dy: usize = @intCast(y - dst.y);
        var x = r[0];
        while (x < r[2]) : (x += 1) {
            const s = src.px[(sy * src.w + @as(usize, @intCast(x - src.x))) * 4 ..][0..4];
            if (s[3] == 0) continue;
            const d = dst.px[(dy * dst.w + @as(usize, @intCast(x - dst.x))) * 4 ..][0..4];
            if (s[3] == 65535) {
                @memcpy(d, s);
                continue;
            }
            const inv: u32 = 65535 - s[3];
            inline for (0..4) |i| {
                d[i] = @intCast(@min(65535, @as(u32, s[i]) + (@as(u32, d[i]) * inv + 32767) / 65535));
            }
        }
    }
}

/// Composites `src` rotated by `angle` radians (clockwise on screen) around
/// the canvas point (`pivot_x`, `pivot_y`), sampling bilinearly, with
/// `opacity` applied.
pub fn compositeRotated(dst: *Bitmap, src: *const Bitmap, angle: f32, pivot_x: f32, pivot_y: f32, opacity: f32) void {
    const cs = @cos(angle);
    const sn = @sin(angle);
    // Destination bounds: the rotated corners of the drawn source rectangle.
    const ink = src.inkRect() orelse return;
    const sx0: f32 = @floatFromInt(src.x);
    const sy0: f32 = @floatFromInt(src.y);
    const ix0: f32 = @floatFromInt(ink[0] - 1);
    const iy0: f32 = @floatFromInt(ink[1] - 1);
    const ix1: f32 = @floatFromInt(ink[2] + 1);
    const iy1: f32 = @floatFromInt(ink[3] + 1);
    var min_x: f32 = std.math.inf(f32);
    var min_y: f32 = std.math.inf(f32);
    var max_x: f32 = -std.math.inf(f32);
    var max_y: f32 = -std.math.inf(f32);
    for ([_][2]f32{ .{ ix0, iy0 }, .{ ix1, iy0 }, .{ ix0, iy1 }, .{ ix1, iy1 } }) |p| {
        const dx = p[0] - pivot_x;
        const dy = p[1] - pivot_y;
        const x = pivot_x + cs * dx - sn * dy;
        const y = pivot_y + sn * dx + cs * dy;
        min_x = @min(min_x, x);
        min_y = @min(min_y, y);
        max_x = @max(max_x, x);
        max_y = @max(max_y, y);
    }
    const r = dst.clip(pxFloor(min_x), pxFloor(min_y), pxCeil(max_x), pxCeil(max_y)) orelse return;
    dst.touch(r);
    const op = std.math.clamp(opacity, 0, 1);
    const sw: i32 = @intCast(src.w);
    const sh: i32 = @intCast(src.h);
    var y = r[1];
    while (y < r[3]) : (y += 1) {
        var x = r[0];
        while (x < r[2]) : (x += 1) {
            // Inverse rotation of the destination pixel centre into source pixels.
            const dx = @as(f32, @floatFromInt(x)) + 0.5 - pivot_x;
            const dy = @as(f32, @floatFromInt(y)) + 0.5 - pivot_y;
            const fx = pivot_x + cs * dx + sn * dy - sx0 - 0.5;
            const fy = pivot_y - sn * dx + cs * dy - sy0 - 0.5;
            if (fx <= -1 or fy <= -1 or fx >= @as(f32, @floatFromInt(sw)) or fy >= @as(f32, @floatFromInt(sh))) continue;
            const ix: i32 = @intFromFloat(@floor(fx));
            const iy: i32 = @intFromFloat(@floor(fy));
            const tx = fx - @as(f32, @floatFromInt(ix));
            const ty = fy - @as(f32, @floatFromInt(iy));
            var acc = [4]f32{ 0, 0, 0, 0 };
            inline for (.{ .{ 0, 0 }, .{ 1, 0 }, .{ 0, 1 }, .{ 1, 1 } }) |o| {
                const px = ix + o[0];
                const py = iy + o[1];
                if (px >= 0 and py >= 0 and px < sw and py < sh) {
                    const wgt = (if (o[0] == 0) 1 - tx else tx) * (if (o[1] == 0) 1 - ty else ty);
                    const s = src.px[(@as(usize, @intCast(py)) * src.w + @as(usize, @intCast(px))) * 4 ..][0..4];
                    inline for (0..4) |i| acc[i] += wgt * @as(f32, @floatFromInt(s[i]));
                }
            }
            if (acc[3] < 0.5) continue;
            const d = dst.px[(@as(usize, @intCast(y - dst.y)) * dst.w + @as(usize, @intCast(x - dst.x))) * 4 ..][0..4];
            const sa = acc[3] * op;
            const inv = 1 - sa / 65535;
            inline for (0..4) |i| {
                const v = acc[i] * op + @as(f32, @floatFromInt(d[i])) * inv;
                d[i] = @intFromFloat(std.math.clamp(@round(v), 0, 65535));
            }
        }
    }
}

// ------------------------------------------------------------------ shapes

pub const StrokeStyle = struct {
    paint: Paint,
    width: f32,
    /// Dash pattern in pixels: on, off, on, off... Empty draws a solid line.
    dash: []const f32 = &.{},
};

/// Pixel coordinates as whole numbers, for clipping: rounded down (up),
/// with values far outside any bitmap (and NaN) kept to +-2^30 instead of
/// overflowing the cast.
fn pxFloor(v: f32) i32 {
    return @intFromFloat(clampf(@floor(v), -px_lim, px_lim));
}

fn pxCeil(v: f32) i32 {
    return @intFromFloat(clampf(@ceil(v), -px_lim, px_lim));
}

const px_lim: f32 = 1 << 30;

/// Rounded rectangle via a signed distance field. Covers rect and ellipse
/// (ellipse uses an approximate distance).
pub fn drawShape(b: *Bitmap, kind: enum { rect, ellipse }, x: f32, y: f32, w: f32, h: f32, radius: f32, fill: ?Paint, stroke: ?StrokeStyle) void {
    const sw = if (stroke) |s| s.width else 0;
    const m = sw / 2 + 1;
    const r = b.clip(pxFloor(x - m), pxFloor(y - m), pxCeil(x + w + m), pxCeil(y + h + m)) orelse return;
    const hw = w / 2;
    const hh = h / 2;
    const cx = x + hw;
    const cy = y + hh;
    const rad = std.math.clamp(radius, 0, @min(hw, hh));
    // Rect pixels at least `inset` inside every edge are fully covered by
    // the fill and out of the stroke's reach: those spans are filled flat.
    const inset = rad + sw / 2 + 1.5;
    const flat = kind == .rect and hw > inset and hh > inset;
    const sx0: i32 = if (flat) @max(r[0], pxCeil(cx - (hw - inset) - 0.5)) else r[2];
    const sx1: i32 = if (flat) @min(r[2], pxFloor(cx + (hw - inset) - 0.5) + 1) else r[2];
    var py = r[1];
    while (py < r[3]) : (py += 1) {
        const fy = @as(f32, @floatFromInt(py)) + 0.5 - cy;
        const row_flat = flat and @abs(fy) <= hh - inset and sx0 < sx1;
        var px = r[0];
        while (px < r[2]) : (px += 1) {
            if (row_flat and px == sx0) {
                if (fill) |f| fillSpan(b, py, sx0, sx1, f);
                px = sx1 - 1;
                continue;
            }
            const fx = @as(f32, @floatFromInt(px)) + 0.5 - cx;
            const d = switch (kind) {
                .rect => sdRoundBox(fx, fy, hw, hh, rad),
                .ellipse => sdEllipse(fx, fy, hw, hh),
            };
            if (fill) |f| b.blend(px, py, f, clampf(0.5 - d, 0, 1));
            if (stroke) |s| if (s.width > 0) {
                b.blend(px, py, s.paint, clampf(s.width / 2 + 0.5 - @abs(d), 0, 1) * minf(1, s.width));
            };
        }
    }
}

/// Source-over of `p` at full coverage on pixels x0..x1 of row y (canvas
/// coordinates, already inside the bitmap).
fn fillSpan(b: *Bitmap, y: i32, x0: i32, x1: i32, p: Paint) void {
    if (x1 <= x0 or p[3] <= 0) return;
    b.touch(.{ x0, y, x1, y + 1 });
    const row = (@as(usize, @intCast(y - b.y)) * b.w + @as(usize, @intCast(x0 - b.x))) * 4;
    const px = b.px[row .. row + @as(usize, @intCast(x1 - x0)) * 4];
    if (p[3] >= 65535) {
        const v = [4]u16{ q16(p[0]), q16(p[1]), q16(p[2]), q16(p[3]) };
        var i: usize = 0;
        while (i < px.len) : (i += 4) @memcpy(px[i..][0..4], &v);
        return;
    }
    var i: usize = 0;
    while (i < px.len) : (i += 4) blendAt(px[i..][0..4], p, 1);
}

fn sdRoundBox(px: f32, py: f32, hw: f32, hh: f32, r: f32) f32 {
    const qx = @abs(px) - (hw - r);
    const qy = @abs(py) - (hh - r);
    const ox = maxf(qx, 0);
    const oy = maxf(qy, 0);
    return @sqrt(ox * ox + oy * oy) + minf(maxf(qx, qy), 0) - r;
}

fn sdEllipse(px: f32, py: f32, a: f32, b: f32) f32 {
    if (a <= 0 or b <= 0) return 1e9;
    const k1 = @sqrt((px / a) * (px / a) + (py / b) * (py / b));
    const k2 = @sqrt((px / (a * a)) * (px / (a * a)) + (py / (b * b)) * (py / (b * b)));
    if (k2 == 0) return -@min(a, b);
    return k1 * (k1 - 1) / k2;
}

/// Polygon fill with the nonzero rule, anti-aliased with 16 sub-scanlines.
pub fn fillPolygon(gpa: Allocator, b: *Bitmap, pts: []const [2]f32, p: Paint) Allocator.Error!void {
    if (pts.len < 3) return;
    var minx: f32 = pts[0][0];
    var maxx: f32 = pts[0][0];
    var miny: f32 = pts[0][1];
    var maxy: f32 = pts[0][1];
    for (pts) |q| {
        minx = @min(minx, q[0]);
        maxx = @max(maxx, q[0]);
        miny = @min(miny, q[1]);
        maxy = @max(maxy, q[1]);
    }
    const r = b.clip(pxFloor(minx), pxFloor(miny), pxCeil(maxx), pxCeil(maxy)) orelse return;
    const width: usize = @intCast(r[2] - r[0]);
    const cov = try gpa.alloc(f32, width);
    defer gpa.free(cov);
    const Cross = struct { x: f32, dir: i32 };
    var xs: std.ArrayList(Cross) = .empty;
    defer xs.deinit(gpa);
    // The edges that cross some scanline, with their vertical extent; each
    // pixel row only walks the ones that reach into it.
    const Edge = struct { a: [2]f32, c: [2]f32, lo: f32, hi: f32 };
    var edges: std.ArrayList(Edge) = .empty;
    defer edges.deinit(gpa);
    for (pts, 0..) |a, i| {
        const c = pts[(i + 1) % pts.len];
        if (a[1] == c[1]) continue;
        try edges.append(gpa, .{ .a = a, .c = c, .lo = @min(a[1], c[1]), .hi = @max(a[1], c[1]) });
    }
    var row: std.ArrayList(Edge) = .empty;
    defer row.deinit(gpa);
    const subs = 16;
    const x0f: f32 = @floatFromInt(r[0]);
    var py = r[1];
    while (py < r[3]) : (py += 1) {
        const ry0: f32 = @floatFromInt(py);
        row.clearRetainingCapacity();
        for (edges.items) |e| if (e.hi > ry0 and e.lo < ry0 + 1) try row.append(gpa, e);
        if (row.items.len == 0) continue;
        @memset(cov, 0);
        var any = false;
        for (0..subs) |s| {
            const sy = ry0 + (@as(f32, @floatFromInt(s)) + 0.5) / subs;
            xs.clearRetainingCapacity();
            for (row.items) |e| {
                if ((e.a[1] <= sy) == (e.c[1] <= sy)) continue;
                const t = (sy - e.a[1]) / (e.c[1] - e.a[1]);
                try xs.append(gpa, .{ .x = e.a[0] + t * (e.c[0] - e.a[0]), .dir = if (e.c[1] > e.a[1]) 1 else -1 });
            }
            std.mem.sort(Cross, xs.items, {}, struct {
                fn lt(_: void, l: Cross, rr: Cross) bool {
                    return l.x < rr.x;
                }
            }.lt);
            var wind: i32 = 0;
            for (xs.items, 0..) |cr, i| {
                const prev = wind;
                wind += cr.dir;
                if (prev != 0 or wind == 0 or i + 1 >= xs.items.len) continue;
                // Span from cr.x to the point where the winding returns to zero.
                var j = i + 1;
                var w2 = wind;
                while (j < xs.items.len) : (j += 1) {
                    w2 += xs.items[j].dir;
                    if (w2 == 0) break;
                }
                if (j >= xs.items.len) j = xs.items.len - 1;
                addSpan(cov, cr.x - x0f, xs.items[j].x - x0f, 1.0 / @as(f32, subs));
                any = true;
            }
        }
        if (!any) continue;
        for (cov, 0..) |c, i| {
            if (c > 0) b.blend(r[0] + @as(i32, @intCast(i)), py, p, c);
        }
    }
}

/// Several closed outlines filled together with the nonzero rule (a hole
/// is an outline running the other way), or with the even-odd rule when
/// `evenodd` is set (a hole is any outline inside an odd number of
/// others), anti-aliased with 16 sub-scanlines. Each outline is closed
/// from its last point to its first.
pub fn fillContours(gpa: Allocator, b: *Bitmap, contours: []const []const [2]f32, p: Paint, evenodd: bool) Allocator.Error!void {
    if (p[3] <= 0) return;
    const Edge = struct { a: [2]f32, c: [2]f32, lo: f32, hi: f32 };
    var edges: std.ArrayList(Edge) = .empty;
    defer edges.deinit(gpa);
    var minx: f32 = std.math.inf(f32);
    var maxx: f32 = -std.math.inf(f32);
    var miny: f32 = std.math.inf(f32);
    var maxy: f32 = -std.math.inf(f32);
    for (contours) |pts| {
        if (pts.len < 2) continue;
        for (pts, 0..) |a, i| {
            const c = pts[(i + 1) % pts.len];
            if (!(std.math.isFinite(a[0]) and std.math.isFinite(a[1]))) return;
            minx = @min(minx, a[0]);
            maxx = @max(maxx, a[0]);
            miny = @min(miny, a[1]);
            maxy = @max(maxy, a[1]);
            if (a[1] == c[1]) continue;
            try edges.append(gpa, .{ .a = a, .c = c, .lo = @min(a[1], c[1]), .hi = @max(a[1], c[1]) });
        }
    }
    if (edges.items.len == 0) return;
    const lim: f32 = 1e8;
    const r = b.clip(@intFromFloat(@floor(clampf(minx, -lim, lim))), @intFromFloat(@floor(clampf(miny, -lim, lim))), @intFromFloat(@ceil(clampf(maxx, -lim, lim))), @intFromFloat(@ceil(clampf(maxy, -lim, lim)))) orelse return;
    const width: usize = @intCast(r[2] - r[0]);
    const cov = try gpa.alloc(f32, width);
    defer gpa.free(cov);
    const Cross = struct { x: f32, dir: i32 };
    var xs: std.ArrayList(Cross) = .empty;
    defer xs.deinit(gpa);
    // The edges that reach into the current pixel row.
    var row: std.ArrayList(Edge) = .empty;
    defer row.deinit(gpa);
    const subs = 16;
    const x0f: f32 = @floatFromInt(r[0]);
    var py = r[1];
    while (py < r[3]) : (py += 1) {
        const ry0: f32 = @floatFromInt(py);
        row.clearRetainingCapacity();
        for (edges.items) |e| if (e.hi > ry0 and e.lo < ry0 + 1) try row.append(gpa, e);
        if (row.items.len == 0) continue;
        @memset(cov, 0);
        var any = false;
        for (0..subs) |s| {
            const sy = ry0 + (@as(f32, @floatFromInt(s)) + 0.5) / subs;
            xs.clearRetainingCapacity();
            for (row.items) |e| {
                if ((e.a[1] <= sy) == (e.c[1] <= sy)) continue;
                const t = (sy - e.a[1]) / (e.c[1] - e.a[1]);
                try xs.append(gpa, .{ .x = e.a[0] + t * (e.c[0] - e.a[0]), .dir = if (e.c[1] > e.a[1]) 1 else -1 });
            }
            std.mem.sort(Cross, xs.items, {}, struct {
                fn lt(_: void, l: Cross, rr: Cross) bool {
                    return l.x < rr.x;
                }
            }.lt);
            var wind: i32 = 0;
            var start: f32 = 0;
            for (xs.items) |cr| {
                const prev = wind;
                wind += cr.dir;
                const was_in = if (evenodd) prev & 1 != 0 else prev != 0;
                const is_in = if (evenodd) wind & 1 != 0 else wind != 0;
                if (!was_in and is_in) {
                    start = cr.x;
                } else if (was_in and !is_in) {
                    addSpan(cov, start - x0f, cr.x - x0f, 1.0 / @as(f32, subs));
                    any = true;
                }
            }
        }
        if (!any) continue;
        for (cov, 0..) |c, i| {
            if (c > 0) b.blend(r[0] + @as(i32, @intCast(i)), py, p, c);
        }
    }
}

fn addSpan(cov: []f32, a: f32, c: f32, weight: f32) void {
    const lo = @max(a, 0);
    const hi = @min(c, @as(f32, @floatFromInt(cov.len)));
    if (hi <= lo) return;
    const ia: usize = @intFromFloat(@floor(lo));
    const ib: usize = @min(cov.len - 1, @as(usize, @intFromFloat(@floor(hi))));
    if (ia == ib) {
        cov[ia] += (hi - lo) * weight;
        return;
    }
    cov[ia] += (@as(f32, @floatFromInt(ia + 1)) - lo) * weight;
    for (cov[ia + 1 .. ib]) |*v| v.* += weight;
    if (ib < cov.len) cov[ib] += (hi - @as(f32, @floatFromInt(ib))) * weight;
}

/// Polyline stroke with round joins and caps, solid or dashed (round dash
/// ends). Each pixel takes its nearest point on the line.
pub fn strokePolyline(b: *Bitmap, pts: []const [2]f32, closed: bool, s: StrokeStyle) void {
    if (pts.len < 2 or s.width <= 0) return;
    const hw = s.width / 2;
    var minx: f32 = pts[0][0];
    var maxx: f32 = pts[0][0];
    var miny: f32 = pts[0][1];
    var maxy: f32 = pts[0][1];
    for (pts) |q| {
        minx = @min(minx, q[0]);
        maxx = @max(maxx, q[0]);
        miny = @min(miny, q[1]);
        maxy = @max(maxy, q[1]);
    }
    const m = hw + 1;
    const nseg = if (closed) pts.len else pts.len - 1;
    var period: f32 = 0;
    for (s.dash) |d| period += @max(0, d);
    const dashed = s.dash.len > 0 and period > 0.01;
    // Odd patterns repeat twice, as in SVG.
    const reps: f32 = if (s.dash.len % 2 == 1) 2 else 1;
    // Length along the line at the start of every segment.
    var starts: [2048]f32 = undefined;
    const long = nseg > starts.len;
    if (dashed and !long) {
        var acc: f32 = 0;
        for (0..nseg) |i| {
            starts[i] = acc;
            const a = pts[i];
            const c = pts[(i + 1) % pts.len];
            acc += @sqrt((c[0] - a[0]) * (c[0] - a[0]) + (c[1] - a[1]) * (c[1] - a[1]));
        }
    }
    const r = b.clip(pxFloor(minx - m), pxFloor(miny - m), pxCeil(maxx + m), pxCeil(maxy + m)) orelse return;
    // Row by row, only the segments that pass within `m` of the row are
    // tested, and only over the x range where they can reach a pixel.
    var spans: [512]Span = undefined;
    var py = r[1];
    while (py < r[3]) : (py += 1) {
        const fy = @as(f32, @floatFromInt(py)) + 0.5;
        var n: usize = 0;
        var crowded = false;
        for (0..nseg) |i| {
            const a = pts[i];
            const c = pts[(i + 1) % pts.len];
            if (fy < @min(a[1], c[1]) - m or fy > @max(a[1], c[1]) + m) continue;
            if (n == spans.len) {
                crowded = true;
                break;
            }
            // x range of the part of the segment with y in [fy - m, fy + m].
            var t0: f32 = 0;
            var t1: f32 = 1;
            const dy = c[1] - a[1];
            if (@abs(dy) > 1e-6) {
                const ta = (fy - m - a[1]) / dy;
                const tb = (fy + m - a[1]) / dy;
                t0 = std.math.clamp(@min(ta, tb), 0, 1);
                t1 = std.math.clamp(@max(ta, tb), 0, 1);
            }
            const xa = a[0] + (c[0] - a[0]) * t0;
            const xb = a[0] + (c[0] - a[0]) * t1;
            spans[n] = .{ .lo = @min(xa, xb) - m, .hi = @max(xa, xb) + m, .seg = i };
            n += 1;
        }
        if (crowded) {
            // Too many segments on this row: test them all over the row.
            strokeRow(b, pts, nseg, py, fy, @floatFromInt(r[0]), @floatFromInt(r[2]), null, s, hw, dashed and !long, &starts, period * reps);
            continue;
        }
        if (n == 0) continue;
        std.mem.sort(Span, spans[0..n], {}, Span.lessThan);
        // Merge overlapping x ranges, then shade each merged range once.
        var k: usize = 0;
        while (k < n) {
            var hi = spans[k].hi;
            var j = k + 1;
            while (j < n and spans[j].lo <= hi + 1) : (j += 1) hi = @max(hi, spans[j].hi);
            strokeRow(b, pts, nseg, py, fy, @max(spans[k].lo, @as(f32, @floatFromInt(r[0]))), @min(hi, @as(f32, @floatFromInt(r[2]))), spans[0..n], s, hw, dashed and !long, &starts, period * reps);
            k = j;
        }
    }
}

const Span = struct {
    lo: f32,
    hi: f32,
    seg: usize,

    fn lessThan(_: void, a: Span, b: Span) bool {
        return a.lo < b.lo;
    }
};

/// Shades pixels x0..x1 of row `py` with the stroke: the distance is the
/// nearest of the segments in `only` (all segments when null).
fn strokeRow(b: *Bitmap, pts: []const [2]f32, nseg: usize, py: i32, fy: f32, x0: f32, x1: f32, only: ?[]const Span, s: StrokeStyle, hw: f32, dashed: bool, starts: *const [2048]f32, period: f32) void {
    const m = hw + 1;
    var px: i32 = pxFloor(x0);
    const end: i32 = pxCeil(x1);
    while (px < end) : (px += 1) {
        const fx = @as(f32, @floatFromInt(px)) + 0.5;
        var best: f32 = 1e9;
        const count = if (only) |o| o.len else nseg;
        for (0..count) |k| {
            const i = if (only) |o| o[k].seg else k;
            if (only) |o| if (fx < o[k].lo or fx > o[k].hi) continue;
            const a = pts[i];
            const c = pts[(i + 1) % pts.len];
            // Quick reject by segment bounding box.
            if (fx < @min(a[0], c[0]) - m or fx > @max(a[0], c[0]) + m or fy < @min(a[1], c[1]) - m or fy > @max(a[1], c[1]) + m) continue;
            const sd = segDistT(fx, fy, a, c);
            var d = sd.d;
            if (dashed) {
                const along = dashGap(starts[i] + sd.along, s.dash, period);
                if (along > 0) d = @sqrt(d * d + along * along);
            }
            best = minf(best, d);
        }
        const cov = clampf(hw + 0.5 - best, 0, 1) * minf(1, s.width);
        if (cov > 0) b.blend(px, py, s.paint, cov);
    }
}

/// Distance along the line from position `pos` to the nearest dash ("on"
/// part) of the pattern; 0 inside a dash.
fn dashGap(pos: f32, dash: []const f32, period: f32) f32 {
    const p = @mod(pos, period);
    var at: f32 = 0;
    var k: usize = 0;
    var prev_end: f32 = -1e9;
    while (at < period) : (k += 1) {
        const len = @max(0, dash[k % dash.len]);
        if (k % 2 == 0) {
            if (p >= at and p <= at + len) return 0;
            if (p < at) return @min(p - prev_end, at - p);
            prev_end = at + len;
        }
        at += len;
    }
    // After the last dash: the next one starts the next period at 0.
    return @min(p - prev_end, period - p);
}

/// Points along a rounded rectangle, clockwise from the top-left corner.
pub fn roundRectPath(arena: Allocator, x: f32, y: f32, w: f32, h: f32, radius: f32) Allocator.Error![]const [2]f32 {
    const r = std.math.clamp(radius, 0, @min(w, h) / 2);
    var pts: std.ArrayList([2]f32) = .empty;
    if (r < 0.5) {
        try pts.appendSlice(arena, &.{ .{ x, y }, .{ x + w, y }, .{ x + w, y + h }, .{ x, y + h } });
        return pts.items;
    }
    const steps: usize = @intFromFloat(std.math.clamp(@ceil(r / 2), 4, 32));
    const corners = [_][3]f32{ .{ x + w - r, y + r, -90 }, .{ x + w - r, y + h - r, 0 }, .{ x + r, y + h - r, 90 }, .{ x + r, y + r, 180 } };
    for (corners) |cn| {
        for (0..steps + 1) |i| {
            const a = (cn[2] + 90 * @as(f32, @floatFromInt(i)) / @as(f32, @floatFromInt(steps))) * std.math.pi / 180;
            try pts.append(arena, .{ cn[0] + r * @cos(a), cn[1] + r * @sin(a) });
        }
    }
    return pts.items;
}

/// Points along an ellipse from angle `start` to `end` in degrees, clockwise
/// from the top (12 o'clock). A full turn when they are 0 and 360.
pub fn ellipsePath(arena: Allocator, cx: f32, cy: f32, rx: f32, ry: f32, start: f32, end: f32) Allocator.Error![]const [2]f32 {
    const sweep = end - start;
    const steps: usize = @intFromFloat(std.math.clamp(@ceil(@abs(sweep) / 360 * @max(rx, ry) * 0.8), 8, 720));
    const pts = try arena.alloc([2]f32, steps + 1);
    for (pts, 0..) |*p, i| {
        const deg = start + sweep * @as(f32, @floatFromInt(i)) / @as(f32, @floatFromInt(steps));
        const a = (deg - 90) * std.math.pi / 180;
        p.* = .{ cx + rx * @cos(a), cy + ry * @sin(a) };
    }
    return pts;
}

/// An arrowhead with its tip at `tip`, pointing away from `from`.
pub fn arrowHead(tip: [2]f32, from: [2]f32, len: f32, half_w: f32) [3][2]f32 {
    var dx = tip[0] - from[0];
    var dy = tip[1] - from[1];
    const l = @sqrt(dx * dx + dy * dy);
    if (l < 1e-6) {
        dx = 1;
        dy = 0;
    } else {
        dx /= l;
        dy /= l;
    }
    const bx = tip[0] - dx * len;
    const by = tip[1] - dy * len;
    return .{ tip, .{ bx - dy * half_w, by + dx * half_w }, .{ bx + dy * half_w, by - dx * half_w } };
}

fn segDistT(px: f32, py: f32, a: [2]f32, c: [2]f32) struct { d: f32, along: f32 } {
    const dx = c[0] - a[0];
    const dy = c[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = if (l2 == 0) 0 else std.math.clamp(((px - a[0]) * dx + (py - a[1]) * dy) / l2, 0, 1);
    const ex = px - (a[0] + t * dx);
    const ey = py - (a[1] + t * dy);
    return .{ .d = @sqrt(ex * ex + ey * ey), .along = t * @sqrt(l2) };
}

/// Blends an 8-bit coverage mask (a glyph) at canvas position (x, y).
pub fn blitMask(b: *Bitmap, x: i32, y: i32, mask: []const u8, w: usize, h: usize, p: Paint) void {
    for (0..h) |j| {
        for (0..w) |i| {
            const m = mask[j * w + i];
            if (m == 0) continue;
            b.blend(x + @as(i32, @intCast(i)), y + @as(i32, @intCast(j)), p, @as(f32, @floatFromInt(m)) / 255.0);
        }
    }
}

// ------------------------------------------------------------------ images

/// A decoded image, premultiplied RGBA 16-bit, with a chain of halved copies
/// for good-quality downscaling.
pub const Image = struct {
    w: u32,
    h: u32,
    px: []u16,
    half: ?*Image = null,
    /// When the assets last gave it out (`render.Assets.trim`).
    used: u32 = 0,
    /// Set when the pixels were dropped (`dropPixels`): their average.
    flat: ?Color = null,

    /// Keeps only the size and the average color, for cards that are
    /// evaluated without being drawn.
    pub fn dropPixels(img: *Image, gpa: Allocator) void {
        img.flat = img.average();
        img.deinit(gpa);
        img.px = &.{};
        img.half = null;
    }

    /// The bytes of its pixels and of the halved copies.
    pub fn bytes(img: *const Image) usize {
        return img.px.len * 2 + if (img.half) |h| h.bytes() else 0;
    }

    pub fn deinit(img: *Image, gpa: Allocator) void {
        if (img.half) |h| {
            h.deinit(gpa);
            gpa.destroy(h);
        }
        gpa.free(img.px);
    }

    /// A copy of the pixels x, y, w, h (inside the image), mirrored left to
    /// right with `flip_x` and top to bottom with `flip_y`.
    pub fn part(img: *const Image, gpa: Allocator, x: u32, y: u32, w: u32, h: u32, flip_x: bool, flip_y: bool) Allocator.Error!Image {
        std.debug.assert(x + w <= img.w and y + h <= img.h and w > 0 and h > 0);
        const px = try gpa.alloc(u16, @as(usize, w) * h * 4);
        for (0..h) |row| {
            const sy = y + (if (flip_y) h - 1 - row else row);
            const from = img.px[(@as(usize, sy) * img.w + x) * 4 ..][0 .. @as(usize, w) * 4];
            const to = px[row * w * 4 ..][0 .. @as(usize, w) * 4];
            if (!flip_x) {
                @memcpy(to, from);
            } else for (0..w) |col| @memcpy(to[col * 4 ..][0..4], from[(w - 1 - col) * 4 ..][0..4]);
        }
        return .{ .w = w, .h = h, .px = px };
    }

    /// Builds from straight-alpha 16-bit RGBA.
    pub fn fromStraight(gpa: Allocator, w: u32, h: u32, straight: []const u16) Allocator.Error!Image {
        const px = try gpa.alloc(u16, @as(usize, w) * h * 4);
        var i: usize = 0;
        while (i < px.len) : (i += 4) {
            const a: u32 = straight[i + 3];
            inline for (0..3) |k| px[i + k] = @intCast((@as(u32, straight[i + k]) * a + 32767) / 65535);
            px[i + 3] = @intCast(a);
        }
        return .{ .w = w, .h = h, .px = px };
    }

    fn halved(img: *Image, gpa: Allocator) Allocator.Error!?*Image {
        if (img.half) |h| return h;
        if (img.w < 2 or img.h < 2) return null;
        const nw = img.w / 2;
        const nh = img.h / 2;
        const px = try gpa.alloc(u16, @as(usize, nw) * nh * 4);
        for (0..nh) |y| for (0..nw) |x| {
            inline for (0..4) |k| {
                const s = @as(u32, img.at(x * 2, y * 2)[k]) + img.at(x * 2 + 1, y * 2)[k] + img.at(x * 2, y * 2 + 1)[k] + img.at(x * 2 + 1, y * 2 + 1)[k];
                px[(y * nw + x) * 4 + k] = @intCast((s + 2) / 4);
            }
        };
        const h = try gpa.create(Image);
        h.* = .{ .w = nw, .h = nh, .px = px };
        img.half = h;
        return h;
    }

    inline fn at(img: *const Image, x: usize, y: usize) *const [4]u16 {
        return img.px[(y * img.w + x) * 4 ..][0..4];
    }

    /// Alpha-weighted average color.
    pub fn average(img: *const Image) Color {
        if (img.flat) |f| return f;
        var sum: [4]f64 = .{ 0, 0, 0, 0 };
        var i: usize = 0;
        while (i < img.px.len) : (i += 4) {
            inline for (0..4) |k| sum[k] += @floatFromInt(img.px[i + k]);
        }
        if (sum[3] == 0) return Color.transparent;
        return .{
            .r = @intFromFloat(@round(sum[0] / sum[3] * 65535)),
            .g = @intFromFloat(@round(sum[1] / sum[3] * 65535)),
            .b = @intFromFloat(@round(sum[2] / sum[3] * 65535)),
            .a = 65535,
        };
    }
};

/// Draws `img` stretched to the destination rectangle, clipped to `clip_rect`.
pub fn drawImage(gpa: Allocator, b: *Bitmap, img: *Image, dx: f32, dy: f32, dw: f32, dh: f32, clip_rect: [4]f32, bilinear: bool, opacity: f32) Allocator.Error!void {
    if (dw <= 0 or dh <= 0) return;
    // Pick a pre-shrunk copy so each step scales down by at most 2x.
    var src: *Image = img;
    if (bilinear) {
        while (@as(f32, @floatFromInt(src.w)) > dw * 2 and @as(f32, @floatFromInt(src.h)) > dh * 2) {
            src = (try src.halved(gpa)) orelse break;
        }
    }
    const cx0 = @max(dx, clip_rect[0]);
    const cy0 = @max(dy, clip_rect[1]);
    const cx1 = @min(dx + dw, clip_rect[2]);
    const cy1 = @min(dy + dh, clip_rect[3]);
    if (cx1 <= cx0 or cy1 <= cy0) return;
    const r = b.clip(pxFloor(cx0), pxFloor(cy0), pxCeil(cx1), pxCeil(cy1)) orelse return;
    const sxk = @as(f32, @floatFromInt(src.w)) / dw;
    const syk = @as(f32, @floatFromInt(src.h)) / dh;
    // The source column of every destination column is the same on every row:
    // work it out once. The arithmetic is that of `Image.sample`.
    const Col = struct { x0: usize, x1: usize, tx: f32, covx: f32 };
    const width: usize = @intCast(r[2] - r[0]);
    const cols = try gpa.alloc(Col, width);
    defer gpa.free(cols);
    const fw: f32 = @floatFromInt(src.w);
    const fh: f32 = @floatFromInt(src.h);
    for (cols, 0..) |*c, i| {
        const fx = @as(f32, @floatFromInt(r[0] + @as(i32, @intCast(i))));
        c.covx = maxf(0, minf(fx + 1, cx1) - maxf(fx, cx0));
        const u = (fx + 0.5 - dx) * sxk;
        if (bilinear) {
            const sx = std.math.clamp(u - 0.5, 0, fw - 1);
            c.x0 = @intFromFloat(@floor(sx));
            c.x1 = @min(c.x0 + 1, src.w - 1);
            c.tx = sx - @as(f32, @floatFromInt(c.x0));
        } else {
            c.x0 = @intFromFloat(std.math.clamp(@floor(u), 0, fw - 1));
            c.x1 = c.x0;
            c.tx = 0;
        }
    }
    const stride: usize = src.w * 4;
    var ink = b.ink;
    var py = r[1];
    while (py < r[3]) : (py += 1) {
        const fy = @as(f32, @floatFromInt(py));
        const covy = maxf(0, minf(fy + 1, cy1) - maxf(fy, cy0));
        const v = (fy + 0.5 - dy) * syk;
        var y0: usize = undefined;
        var y1: usize = undefined;
        var ty: f32 = 0;
        if (bilinear) {
            const sy = std.math.clamp(v - 0.5, 0, fh - 1);
            y0 = @intFromFloat(@floor(sy));
            y1 = @min(y0 + 1, src.h - 1);
            ty = sy - @as(f32, @floatFromInt(y0));
        } else {
            y0 = @intFromFloat(std.math.clamp(@floor(v), 0, fh - 1));
            y1 = y0;
        }
        const row0 = src.px[y0 * stride ..][0..stride];
        const row1 = src.px[y1 * stride ..][0..stride];
        const dst_row = @as(usize, @intCast(py - b.y)) * b.w;
        const oty = 1 - ty;
        var first: i32 = r[2];
        var last: i32 = r[0] - 1;
        for (cols, 0..) |c, i| {
            const cov = c.covx * covy * opacity;
            if (cov <= 0) continue;
            const px = r[0] + @as(i32, @intCast(i));
            if (px < first) first = px;
            last = px;
            var s: Paint = undefined;
            if (bilinear) {
                const otx = 1 - c.tx;
                inline for (0..4) |k| {
                    const a = @as(f32, @floatFromInt(row0[c.x0 * 4 + k])) * otx + @as(f32, @floatFromInt(row0[c.x1 * 4 + k])) * c.tx;
                    const d = @as(f32, @floatFromInt(row1[c.x0 * 4 + k])) * otx + @as(f32, @floatFromInt(row1[c.x1 * 4 + k])) * c.tx;
                    s[k] = a * oty + d * ty;
                }
            } else {
                inline for (0..4) |k| s[k] = @floatFromInt(row0[c.x0 * 4 + k]);
            }
            blendAt(b.px[(dst_row + @as(usize, @intCast(px - b.x))) * 4 ..][0..4], s, cov);
        }
        if (first <= last) {
            if (first < ink[0]) ink[0] = first;
            if (py < ink[1]) ink[1] = py;
            if (last >= ink[2]) ink[2] = last + 1;
            if (py >= ink[3]) ink[3] = py + 1;
        }
    }
    b.ink = ink;
}

/// Grey checkerboard used in previews for images that are missing.
pub fn drawPlaceholder(b: *Bitmap, x: f32, y: f32, w: f32, h: f32) void {
    const r = b.clip(pxFloor(x), pxFloor(y), pxCeil(x + w), pxCeil(y + h)) orelse return;
    const light = paint(.{ .r = 52000, .g = 52000, .b = 52000, .a = 65535 }, 1);
    const dark = paint(.{ .r = 38000, .g = 38000, .b = 38000, .a = 65535 }, 1);
    const cell: i32 = @max(8, @as(i32, @intFromFloat(clampf(@min(w, h) / 8, 0, px_lim))));
    var py = r[1];
    while (py < r[3]) : (py += 1) {
        var px = r[0];
        while (px < r[2]) : (px += 1) {
            const odd = @mod(@divFloor(px - r[0], cell) + @divFloor(py - r[1], cell), 2) == 1;
            b.blend(px, py, if (odd) dark else light, 1);
        }
    }
}

// ------------------------------------------------------------------ effects

pub fn multiplyOpacity(b: *Bitmap, opacity: f32) void {
    const k = std.math.clamp(opacity, 0, 1);
    if (k >= 1) return;
    // Pixels outside the ink rectangle are transparent already.
    const r = b.inkRect() orelse return;
    var y = r[1];
    while (y < r[3]) : (y += 1) {
        const row = (@as(usize, @intCast(y - b.y)) * b.w + @as(usize, @intCast(r[0] - b.x))) * 4;
        for (b.px[row .. row + @as(usize, @intCast(r[2] - r[0])) * 4]) |*v| v.* = @intFromFloat(@as(f32, @floatFromInt(v.*)) * k + 0.5);
    }
}

/// Colors blended across an area, in bitmap pixels.
pub const Gradient = struct {
    kind: Kind = .linear,
    /// Linear: t = dot(p - origin, dir) (dir already divided by the
    /// gradient's length). Radial: t = |p - origin| / radius. Conic: t is
    /// the turn around origin, clockwise from `start`.
    origin: [2]f32,
    dir: [2]f32 = .{ 1, 0 },
    radius: f32 = 1,
    /// Conic: where t = 0, in radians clockwise from the top.
    start: f32 = 0,
    /// Sorted by `at`; colors premultiplied (blended as in CSS), 0..65535.
    stops: []const GradientStop,

    fn at(g: *const Gradient, x: f32, y: f32) [4]f32 {
        const dx = x - g.origin[0];
        const dy = y - g.origin[1];
        const t = switch (g.kind) {
            .linear => dx * g.dir[0] + dy * g.dir[1],
            .radial => @sqrt(dx * dx + dy * dy) / g.radius,
            .conic => conicTurn(dx, dy, g.start),
        };
        const st = g.stops;
        if (t <= st[0].at) return st[0].color;
        for (st[1..], 1..) |b, i| {
            if (t <= b.at) {
                const a = st[i - 1];
                const span = b.at - a.at;
                const f = if (span <= 1e-6) 1 else (t - a.at) / span;
                var c: [4]f32 = undefined;
                for (0..4) |k| c[k] = a.color[k] + (b.color[k] - a.color[k]) * f;
                return c;
            }
        }
        return st[st.len - 1].color;
    }

    pub const Kind = enum { linear, radial, conic };
};

/// The turn (0 to 1) of (dx, dy) around the origin, clockwise from the
/// direction `start` (radians clockwise from the top; y points down).
fn conicTurn(dx: f32, dy: f32, start: f32) f32 {
    const turn = (std.math.atan2(dx, -dy) - start) / (2 * std.math.pi);
    return turn - @floor(turn);
}

pub const GradientStop = struct { at: f32, color: [4]f32 };

/// Colors every pixel of `b` by the gradient, keeping its coverage: draw
/// the shape opaque first, then tint it.
pub fn tintGradient(b: *Bitmap, g: *const Gradient) void {
    const r = b.inkRect() orelse return;
    var y = r[1];
    while (y < r[3]) : (y += 1) {
        var x = r[0];
        while (x < r[2]) : (x += 1) {
            const o = b.px[(@as(usize, @intCast(y - b.y)) * b.w + @as(usize, @intCast(x - b.x))) * 4 ..][0..4];
            if (o[3] == 0) continue;
            const cov = @as(f32, @floatFromInt(o[3])) / 65535.0;
            const c = g.at(@as(f32, @floatFromInt(x)) + 0.5, @as(f32, @floatFromInt(y)) + 0.5);
            o.* = .{ q16(c[0] * cov), q16(c[1] * cov), q16(c[2] * cov), q16(c[3] * cov) };
        }
    }
}

/// Replaces the colour of every pixel of `b` by `c`, keeping its alpha:
/// blended by `strength` (0 to 1) times the alpha of `c`.
pub fn tintReplace(b: *Bitmap, c: Color, strength: f32) void {
    const s = clampf(strength, 0, 1) * @as(f32, @floatFromInt(c.a)) / 65535.0;
    if (s <= 0) return;
    const rgb = [3]f32{ @as(f32, @floatFromInt(c.r)) / 65535.0, @as(f32, @floatFromInt(c.g)) / 65535.0, @as(f32, @floatFromInt(c.b)) / 65535.0 };
    const r = b.inkRect() orelse return;
    var y = r[1];
    while (y < r[3]) : (y += 1) {
        const row = (@as(usize, @intCast(y - b.y)) * b.w + @as(usize, @intCast(r[0] - b.x))) * 4;
        const px = b.px[row .. row + @as(usize, @intCast(r[2] - r[0])) * 4];
        var i: usize = 0;
        while (i < px.len) : (i += 4) {
            const o = px[i..][0..4];
            if (o[3] == 0) continue;
            const a: f32 = @floatFromInt(o[3]);
            inline for (0..3) |k| {
                const v: f32 = @floatFromInt(o[k]);
                o[k] = q16(v + (rgb[k] * a - v) * s);
            }
        }
    }
}

/// Multiplies every pixel of `b` by the coverage of `mask` (a bitmap of
/// the same position and size).
/// `maskBy` with the mask `drawShape(mask, .rect, x, y, w, h, radius,
/// white, null)` would draw, without drawing it: the same pixels come out,
/// but the inside of the rounded box, which the mask keeps as it is, is
/// skipped. Pixels outside the shape's reach are cleared.
pub fn maskRoundRect(b: *Bitmap, x: f32, y: f32, w: f32, h: f32, radius: f32) void {
    const white = paint(Color.white, 1);
    const bx1 = b.x + @as(i32, @intCast(b.w));
    const r = b.clip(pxFloor(x - 1), pxFloor(y - 1), pxCeil(x + w + 1), pxCeil(y + h + 1)) orelse {
        @memset(b.px, 0);
        return;
    };
    const hw = w / 2;
    const hh = h / 2;
    const cx = x + hw;
    const cy = y + hh;
    const rad = std.math.clamp(radius, 0, @min(hw, hh));
    // As in drawShape: pixels this far inside every edge are fully covered.
    const inset = rad + 1.5;
    const flat = hw > inset and hh > inset;
    const sx0: i32 = if (flat) @max(r[0], pxCeil(cx - (hw - inset) - 0.5)) else r[2];
    const sx1: i32 = if (flat) @min(r[2], pxFloor(cx + (hw - inset) - 0.5) + 1) else r[2];
    var py = b.y;
    while (py < b.y + @as(i32, @intCast(b.h))) : (py += 1) {
        const row = b.px[@as(usize, @intCast(py - b.y)) * b.w * 4 ..][0 .. b.w * 4];
        if (py < r[1] or py >= r[3]) {
            @memset(row, 0);
            continue;
        }
        @memset(row[0 .. @as(usize, @intCast(r[0] - b.x)) * 4], 0);
        @memset(row[@as(usize, @intCast(r[2] - b.x)) * 4 .. @as(usize, @intCast(bx1 - b.x)) * 4], 0);
        const fy = @as(f32, @floatFromInt(py)) + 0.5 - cy;
        const row_flat = flat and @abs(fy) <= hh - inset and sx0 < sx1;
        var px = r[0];
        while (px < r[2]) : (px += 1) {
            if (row_flat and px == sx0) {
                px = sx1 - 1;
                continue;
            }
            const fx = @as(f32, @floatFromInt(px)) + 0.5 - cx;
            const cov = clampf(0.5 - sdRoundBox(fx, fy, hw, hh, rad), 0, 1);
            var q = [4]u16{ 0, 0, 0, 0 };
            if (cov > 0) blendAt(&q, white, cov);
            const m: u32 = q[3];
            if (m == 65535) continue;
            const o = row[@as(usize, @intCast(px - b.x)) * 4 ..][0..4];
            inline for (0..4) |k| o[k] = @intCast((@as(u32, o[k]) * m + 32767) / 65535);
        }
    }
}

pub fn maskBy(b: *Bitmap, mask: *const Bitmap) void {
    std.debug.assert(b.x == mask.x and b.y == mask.y and b.w == mask.w and b.h == mask.h);
    var i: usize = 0;
    while (i < b.px.len) : (i += 4) {
        const m: u32 = mask.px[i + 3];
        if (m == 65535) continue;
        inline for (0..4) |k| b.px[i + k] = @intCast((@as(u32, b.px[i + k]) * m + 32767) / 65535);
    }
}

pub const Side = enum { top, bottom, left, right };

/// Alpha ramps to transparent over the last `len` pixels toward `side`.
pub fn fade(b: *Bitmap, side: Side, len: f32) void {
    if (len <= 0) return;
    for (0..b.h) |y| for (0..b.w) |x| {
        const dist: f32 = switch (side) {
            .top => @floatFromInt(y),
            .bottom => @floatFromInt(b.h - 1 - y),
            .left => @floatFromInt(x),
            .right => @floatFromInt(b.w - 1 - x),
        };
        const t = (dist + 0.5) / len;
        if (t >= 1) continue;
        const p = b.px[(y * b.w + x) * 4 ..][0..4];
        for (p) |*v| v.* = @intFromFloat(@as(f32, @floatFromInt(v.*)) * @max(0, t) + 0.5);
    };
}

/// Removes `len` pixels from `side`; the rest keeps the anchor point (fx, fy).
pub fn crop(gpa: Allocator, b: *Bitmap, side: Side, len_f: f32, fx: f32, fy: f32) Allocator.Error!void {
    const full = if (side == .left or side == .right) b.w else b.h;
    const len: u32 = @intFromFloat(std.math.clamp(@round(len_f), 0, @as(f32, @floatFromInt(full))));
    if (len == 0) return;
    const nw = if (side == .left or side == .right) b.w - len else b.w;
    const nh = if (side == .top or side == .bottom) b.h - len else b.h;
    const ox: u32 = if (side == .left) len else 0;
    const oy: u32 = if (side == .top) len else 0;
    const px = try gpa.alloc(u16, @as(usize, nw) * nh * 4);
    for (0..nh) |y| {
        const s = b.px[((y + oy) * b.w + ox) * 4 ..][0 .. nw * 4];
        @memcpy(px[y * nw * 4 ..][0 .. nw * 4], s);
    }
    const ax = @as(f32, @floatFromInt(b.x)) + fx * @as(f32, @floatFromInt(b.w));
    const ay = @as(f32, @floatFromInt(b.y)) + fy * @as(f32, @floatFromInt(b.h));
    gpa.free(b.px);
    b.px = px;
    b.w = nw;
    b.h = nh;
    b.x = @intFromFloat(@round(ax - fx * @as(f32, @floatFromInt(nw))));
    b.y = @intFromFloat(@round(ay - fy * @as(f32, @floatFromInt(nh))));
    b.inkAll();
}

/// Blurs the pixels with a Gaussian of standard deviation `sigma` (bitmap
/// pixels), as three box blurs. Nothing outside the bitmap counts as ink, so
/// the caller leaves room around the picture.
pub fn blur(gpa: Allocator, b: *Bitmap, sigma: f32) Allocator.Error!void {
    if (sigma <= 0.05 or b.w == 0 or b.h == 0) return;
    const n = @as(usize, b.w) * b.h * 4;
    const a = try gpa.alloc(f32, n);
    defer gpa.free(a);
    const t = try gpa.alloc(f32, n);
    defer gpa.free(t);
    for (a, b.px) |*o, v| o.* = @floatFromInt(v);
    // Box sizes whose three passes approximate the Gaussian.
    const wi = @sqrt(12 * sigma * sigma / 3 + 1);
    var wl: i32 = @intFromFloat(@floor(wi));
    if (@mod(wl, 2) == 0) wl -= 1;
    const wu = wl + 2;
    const mi = (12 * sigma * sigma - 3 * @as(f32, @floatFromInt(wl * wl)) - 12 * @as(f32, @floatFromInt(wl)) - 9) / (-4 * @as(f32, @floatFromInt(wl)) - 12);
    const m: i32 = @intFromFloat(@round(mi));
    var pass: i32 = 0;
    while (pass < 3) : (pass += 1) {
        const size = if (pass < m) wl else wu;
        const r: i32 = @divTrunc(size - 1, 2);
        boxPass(a, t, b.w, b.h, r, true);
        boxPass(t, a, b.w, b.h, r, false);
    }
    for (b.px, a) |*o, v| o.* = @intFromFloat(std.math.clamp(@round(v), 0, 65535));
    // The color channels cannot exceed the alpha of premultiplied pixels.
    var i: usize = 0;
    while (i < b.px.len) : (i += 4) {
        const al = b.px[i + 3];
        inline for (0..3) |c| b.px[i + c] = @min(b.px[i + c], al);
    }
    b.inkAll();
}

/// One box blur of radius `r` along the rows (`horizontal`) or the columns.
fn boxPass(src: []const f32, dst: []f32, w: u32, h: u32, r: i32, horizontal: bool) void {
    const len: i32 = @intCast(if (horizontal) w else h);
    const lines: usize = if (horizontal) h else w;
    const norm: f32 = 1.0 / @as(f32, @floatFromInt(2 * r + 1));
    const step: usize = if (horizontal) 4 else @as(usize, w) * 4;
    for (0..lines) |line| {
        const base: usize = if (horizontal) line * @as(usize, w) * 4 else line * 4;
        inline for (0..4) |c| {
            var acc: f32 = 0;
            var i: i32 = -r;
            while (i <= r) : (i += 1) {
                if (i >= 0 and i < len) acc += src[base + @as(usize, @intCast(i)) * step + c];
            }
            var x: i32 = 0;
            while (x < len) : (x += 1) {
                dst[base + @as(usize, @intCast(x)) * step + c] = acc * norm;
                const add = x + r + 1;
                const del = x - r;
                if (add < len) acc += src[base + @as(usize, @intCast(add)) * step + c];
                if (del >= 0) acc -= src[base + @as(usize, @intCast(del)) * step + c];
            }
        }
    }
}

/// Puts a soft shadow of the picture's shape under it: the alpha shifted by
/// (dx, dy) bitmap pixels, tinted with `color`, blurred by `sigma`.
pub fn shadow(gpa: Allocator, b: *Bitmap, dx: i32, dy: i32, sigma: f32, color: Color) Allocator.Error!void {
    var s = try Bitmap.init(gpa, b.x, b.y, b.w, b.h);
    defer s.deinit(gpa);
    const ca: f32 = @as(f32, @floatFromInt(color.a)) / 65535.0;
    for (0..b.h) |y| for (0..b.w) |x| {
        const sx = @as(i64, @intCast(x)) - dx;
        const sy = @as(i64, @intCast(y)) - dy;
        if (sx < 0 or sy < 0 or sx >= b.w or sy >= b.h) continue;
        const a: f32 = @floatFromInt(b.px[(@as(usize, @intCast(sy)) * b.w + @as(usize, @intCast(sx))) * 4 + 3]);
        if (a == 0) continue;
        const k = a / 65535.0 * ca;
        const o = (y * b.w + x) * 4;
        s.px[o] = @intFromFloat(@round(@as(f32, @floatFromInt(color.r)) * k));
        s.px[o + 1] = @intFromFloat(@round(@as(f32, @floatFromInt(color.g)) * k));
        s.px[o + 2] = @intFromFloat(@round(@as(f32, @floatFromInt(color.b)) * k));
        s.px[o + 3] = @intFromFloat(@round(65535.0 * k));
    };
    try blur(gpa, &s, sigma);
    // The picture over its shadow.
    var i: usize = 0;
    while (i < b.px.len) : (i += 4) {
        const inv: u32 = 65535 - b.px[i + 3];
        inline for (0..4) |c| {
            b.px[i + c] = @intCast(@min(65535, @as(u32, b.px[i + c]) + (@as(u32, s.px[i + c]) * inv + 32767) / 65535));
        }
    }
    b.inkAll();
}

pub const Filter = enum { sharpen, detail, edge_enhance, find_edges };

/// 3x3 convolutions with the kernels of Pillow's ImageFilter, blended with the
/// original by `strength` (1 = the plain filter).
pub fn convolve(gpa: Allocator, b: *Bitmap, f: Filter, strength: f32) Allocator.Error!void {
    const k: [9]f32, const div: f32 = switch (f) {
        .sharpen => .{ .{ -2, -2, -2, -2, 32, -2, -2, -2, -2 }, 16 },
        .detail => .{ .{ 0, -1, 0, -1, 10, -1, 0, -1, 0 }, 6 },
        .edge_enhance => .{ .{ -1, -1, -1, -1, 10, -1, -1, -1, -1 }, 2 },
        .find_edges => .{ .{ -1, -1, -1, -1, 8, -1, -1, -1, -1 }, 1 },
    };
    const src = try gpa.dupe(u16, b.px);
    defer gpa.free(src);
    const w: i64 = b.w;
    const h: i64 = b.h;
    for (0..b.h) |yu| for (0..b.w) |xu| {
        const y: i64 = @intCast(yu);
        const x: i64 = @intCast(xu);
        const o = (yu * b.w + xu) * 4;
        const a = src[o + 3];
        var acc: [3]f32 = .{ 0, 0, 0 };
        var ki: usize = 0;
        var dy: i64 = -1;
        while (dy <= 1) : (dy += 1) {
            var dx: i64 = -1;
            while (dx <= 1) : (dx += 1) {
                const sx: usize = @intCast(std.math.clamp(x + dx, 0, w - 1));
                const sy: usize = @intCast(std.math.clamp(y + dy, 0, h - 1));
                const so = (sy * b.w + sx) * 4;
                inline for (0..3) |c| acc[c] += @as(f32, @floatFromInt(src[so + c])) * k[ki];
                ki += 1;
            }
        }
        inline for (0..3) |c| {
            const orig: f32 = @floatFromInt(src[o + c]);
            const filtered = acc[c] / div;
            const v = orig + (filtered - orig) * strength;
            b.px[o + c] = @intFromFloat(std.math.clamp(v, 0, @as(f32, @floatFromInt(a))) + 0.0);
        }
    };
}

// ------------------------------------------------------------------ PNG

/// Straight-alpha 8-bit RGBA, e.g. for an HTML canvas ImageData.
pub fn toRgba8(gpa: Allocator, b: *const Bitmap) Allocator.Error![]u8 {
    const out = try gpa.alloc(u8, @as(usize, b.w) * b.h * 4);
    var i: usize = 0;
    while (i < out.len) : (i += 4) {
        const a: u32 = b.px[i + 3];
        if (a == 0) {
            @memset(out[i..][0..4], 0);
            continue;
        }
        inline for (0..3) |k| {
            const straight: u32 = @min(65535, (@as(u32, b.px[i + k]) * 65535 + a / 2) / a);
            out[i + k] = @intCast((straight * 255 + 32767) / 65535);
        }
        out[i + 3] = @intCast((a * 255 + 32767) / 65535);
    }
    return out;
}

/// Deflate effort for PNG: smaller files take longer to write. The pixels
/// are the same at every level.
pub const Compression = enum {
    fast,
    default,
    smallest,

    fn options(c: Compression) std.compress.flate.Compress.Options {
        return switch (c) {
            .fast => .level_1,
            .default => .level_4,
            .smallest => .level_9,
        };
    }
};

/// Encodes a bitmap as RGBA PNG, 8 or 16 bits per channel.
pub fn encodePng(gpa: Allocator, b: *const Bitmap, sixteen: bool) ![]u8 {
    return encodePngLevel(gpa, b, sixteen, .default);
}

/// `encodePng` with a chosen compression level.
pub fn encodePngLevel(gpa: Allocator, b: *const Bitmap, sixteen: bool, compression: Compression) ![]u8 {
    const Rows = struct {
        b: *const Bitmap,
        sixteen: bool,

        fn row(r: @This(), y: usize, cur: []u8) void {
            const bpp: usize = if (r.sixteen) 8 else 4;
            for (0..r.b.w) |x| {
                const p = r.b.px[(y * r.b.w + x) * 4 ..][0..4];
                const a: u32 = p[3];
                var st: [4]u16 = undefined;
                if (a == 0) {
                    st = .{ 0, 0, 0, 0 };
                } else {
                    inline for (0..3) |k| st[k] = @intCast(@min(65535, (@as(u32, p[k]) * 65535 + a / 2) / a));
                    st[3] = p[3];
                }
                const o = x * bpp;
                if (r.sixteen) {
                    inline for (0..4) |k| std.mem.writeInt(u16, cur[o + k * 2 ..][0..2], st[k], .big);
                } else {
                    inline for (0..4) |k| cur[o + k] = @intCast((@as(u32, st[k]) * 255 + 32767) / 65535);
                }
            }
        }
    };
    return encodeRows(gpa, b.w, b.h, sixteen, b.dpi, compression, Rows{ .b = b, .sixteen = sixteen }, @max(1, b.h), .serial);
}

/// Runs jobs that do not depend on each other. The core starts no threads;
/// a shell that has some gives its own (src/crew.zig).
pub const Runner = struct {
    ptr: ?*anyopaque = null,
    /// Calls `job(jobs, i)` once for every i below `count`, on any thread
    /// and in any order, and returns when all are done.
    runFn: *const fn (ptr: ?*anyopaque, count: usize, jobs: *anyopaque, job: Job) void = oneByOne,

    pub const Job = *const fn (jobs: *anyopaque, i: usize) void;
    pub const serial: Runner = .{};

    pub fn oneByOne(_: ?*anyopaque, count: usize, jobs: *anyopaque, job: Job) void {
        for (0..count) |i| job(jobs, i);
    }
};

/// Encodes straight-alpha 8-bit RGBA pixels (`w` x `h`, row-major) as PNG,
/// a block of rows at a time. The blocks are the same whoever runs them, so
/// the file is too.
pub fn encodePngRgba8(gpa: Allocator, w: u32, h: u32, rgba: []const u8, dpi: f64, runner: Runner) ![]u8 {
    const Rows = struct {
        px: []const u8,
        w: usize,

        fn row(r: @This(), y: usize, cur: []u8) void {
            @memcpy(cur, r.px[y * r.w * 4 ..][0 .. r.w * 4]);
        }
    };
    return encodeRows(gpa, w, h, false, dpi, .default, Rows{ .px = rgba, .w = w }, @max(1, png_block / (@as(usize, w) * 4 + 1)), runner);
}

/// Bytes of scanlines in a block of a sheet's PNG.
const png_block = 1 << 20;

/// Writes the scanline of `cur` with its filter byte (Paeth for every row).
fn paethRow(out: []u8, cur: []const u8, prev: []const u8, bpp: usize) void {
    const n = cur.len;
    out[0] = 4;
    const o = out[1..][0..n];
    // Without a pixel to the left the predictor is the one above.
    for (o[0..bpp], cur[0..bpp], prev[0..bpp]) |*d, c, up| d.* = c -% up;
    // The predictor of a byte needs no output, so whole vectors go at once.
    const lanes = 16;
    const V8 = @Vector(lanes, u8);
    const V16 = @Vector(lanes, i16);
    var i = bpp;
    while (i + lanes <= n) : (i += lanes) {
        const c: V8 = cur[i..][0..lanes].*;
        const l: V8 = cur[i - bpp ..][0..lanes].*;
        const u: V8 = prev[i..][0..lanes].*;
        const q: V8 = prev[i - bpp ..][0..lanes].*;
        const left: V16 = l;
        const up: V16 = u;
        const ul: V16 = q;
        const pa = @abs(up - ul);
        const pb = @abs(left - ul);
        const pc = @abs(left + up - ul - ul);
        const pick: V8 = @select(u8, pa <= @min(pb, pc), l, @select(u8, pb <= pc, u, q));
        o[i..][0..lanes].* = c -% pick;
    }
    while (i < n) : (i += 1) {
        const left: i16 = cur[i - bpp];
        const up: i16 = prev[i];
        const ul: i16 = prev[i - bpp];
        const pa = @abs(up - ul);
        const pb = @abs(left - ul);
        const pc = @abs(left + up - 2 * ul);
        o[i] = cur[i] -% (if (pa <= pb and pa <= pc) cur[i - bpp] else if (pb <= pc) prev[i] else prev[i - bpp]);
    }
}

/// PNG from rows that `src.row(y, out)` writes, RGBA at 8 or 16 bits. Every
/// `block_rows` rows are compressed on their own, by `runner`, into an IDAT
/// chunk each; matches still reach into the rows before.
fn encodeRows(gpa: Allocator, width: u32, height: u32, sixteen: bool, dpi: f64, compression: Compression, src: anytype, block_rows: usize, runner: Runner) ![]u8 {
    const flate = std.compress.flate;
    const Block = struct {
        /// Compressed bytes, once done.
        data: ?[]u8 = null,
        crc: std.hash.Crc32 = undefined,
        adler: u32 = 1,
        /// Bytes before compression.
        len: usize = 0,
    };
    const Blocks = struct {
        gpa: Allocator,
        height: usize,
        stride: usize,
        bpp: usize,
        rows: usize,
        options: flate.Compress.Options,
        src: @TypeOf(src),
        blocks: []Block,

        fn job(ptr: *anyopaque, i: usize) void {
            const s: *@This() = @ptrCast(@alignCast(ptr));
            s.make(i) catch {}; // `data` stays null
        }

        fn make(s: *@This(), i: usize) !void {
            const line = s.stride + 1;
            const first = i * s.rows;
            const end = @min(first + s.rows, s.height);
            // The rows before the block that fill the window.
            const from = first -| (flate.history_len + line - 1) / line;
            const raw = try s.gpa.alloc(u8, line * (end - from));
            defer s.gpa.free(raw);
            const two = try s.gpa.alloc(u8, s.stride * 2);
            defer s.gpa.free(two);
            var prev = two[0..s.stride];
            var cur = two[s.stride..];
            if (from > 0) s.src.row(from - 1, prev) else @memset(prev, 0);
            for (from..end, 0..) |y, n| {
                s.src.row(y, cur);
                paethRow(raw[n * line ..][0..line], cur, prev, s.bpp);
                std.mem.swap([]u8, &prev, &cur);
            }
            const own = raw[(first - from) * line ..];
            const before = raw[0 .. raw.len - own.len];

            var z: std.Io.Writer.Allocating = try .initCapacity(s.gpa, own.len / 2 + 64);
            defer z.deinit();
            const window = try s.gpa.alloc(u8, flate.max_window_len);
            defer s.gpa.free(window);
            var comp = try flate.Compress.init(&z.writer, window, .raw, s.options);
            if (before.len > 0) {
                // The block before writes these bytes: here they only fill
                // the window. A flush ends on a whole byte.
                try comp.writer.writeAll(before[before.len -| flate.history_len..]);
                try comp.writer.flush();
                z.writer.end = 0;
            } else try z.writer.writeAll(flate.Container.header(.zlib));
            try comp.writer.writeAll(own);
            if (end == s.height) try comp.finish() else try comp.writer.flush();
            const b = &s.blocks[i];
            b.len = own.len;
            b.adler = std.hash.Adler32.hash(own);
            b.crc = .init();
            b.crc.update("IDAT");
            b.crc.update(z.written());
            b.data = try z.toOwnedSlice();
        }
    };
    const blocks = try gpa.alloc(Block, (height + block_rows - 1) / block_rows);
    @memset(blocks, .{});
    defer {
        for (blocks) |b| if (b.data) |d| gpa.free(d);
        gpa.free(blocks);
    }
    const bpp: usize = if (sixteen) 8 else 4;
    var all: Blocks = .{ .gpa = gpa, .height = height, .stride = @as(usize, width) * bpp, .bpp = bpp, .rows = block_rows, .options = compression.options(), .src = src, .blocks = blocks };
    runner.runFn(runner.ptr, blocks.len, &all, Blocks.job);
    var size: usize = 128;
    for (blocks) |b| size += (b.data orelse return error.OutOfMemory).len + 16;

    var out: std.Io.Writer.Allocating = try .initCapacity(gpa, size);
    errdefer out.deinit();
    const w = &out.writer;
    try w.writeAll("\x89PNG\r\n\x1a\n");
    var ihdr: [13]u8 = undefined;
    std.mem.writeInt(u32, ihdr[0..4], width, .big);
    std.mem.writeInt(u32, ihdr[4..8], height, .big);
    ihdr[8] = if (sixteen) 16 else 8;
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    try chunk(w, "IHDR", &ihdr);
    if (dpi > 0) {
        // Pixels per metre, unit 1 (metre).
        const ppm: u32 = @intFromFloat(@round(dpi / 0.0254));
        var phys: [9]u8 = undefined;
        std.mem.writeInt(u32, phys[0..4], ppm, .big);
        std.mem.writeInt(u32, phys[4..8], ppm, .big);
        phys[8] = 1;
        try chunk(w, "pHYs", &phys);
    }
    var adler: u32 = 1;
    for (blocks, 1..) |*b, n| {
        const data = b.data.?;
        adler = adlerJoin(adler, b.adler, b.len);
        // The last one ends the zlib stream with its checksum.
        var sum: [4]u8 = undefined;
        std.mem.writeInt(u32, &sum, adler, .big);
        const tail: []const u8 = if (n == blocks.len) &sum else "";
        try w.writeInt(u32, @intCast(data.len + tail.len), .big);
        try w.writeAll("IDAT");
        try w.writeAll(data);
        try w.writeAll(tail);
        b.crc.update(tail);
        try w.writeInt(u32, b.crc.final(), .big);
        gpa.free(data);
        b.data = null;
    }
    try chunk(w, "IEND", "");
    return out.toOwnedSlice();
}

/// The Adler-32 checksum of two parts in a row, from theirs and the length
/// of the second.
fn adlerJoin(first: u32, second: u32, second_len: usize) u32 {
    const base = 65521;
    const n: u64 = second_len % base;
    const a1: u64 = first & 0xffff;
    const b1: u64 = first >> 16;
    const a2: u64 = second & 0xffff;
    const b2: u64 = second >> 16;
    // The second part was summed from 1, not from `a1`.
    const a = (a1 + a2 + base - 1) % base;
    const b = (b1 + b2 + n * ((a1 + base - 1) % base)) % base;
    return @intCast(b << 16 | a);
}

test "blocks of a PNG hold the same pixels, whoever compresses them" {
    const c = @import("c.zig");
    const gpa = std.testing.allocator;
    const Backwards = struct {
        fn run(_: ?*anyopaque, count: usize, jobs: *anyopaque, job: Runner.Job) void {
            var i = count;
            while (i > 0) {
                i -= 1;
                job(jobs, i);
            }
        }
    };
    var random = std.Random.DefaultPrng.init(7);
    // Rows shorter and longer than the window, one block and several, one
    // row left over, and pixels that compress well, badly and not at all.
    for ([_][2]u32{ .{ 700, 1000 }, .{ 9000, 130 }, .{ 3, 5 }, .{ 1, 1 }, .{ 1023, 257 } }) |size| for (0..3) |kind| {
        const px = try gpa.alloc(u8, @as(usize, size[0]) * size[1] * 4);
        defer gpa.free(px);
        random.fill(px);
        if (kind < 2) for (px, 0..) |*v, i| {
            v.* = if (kind == 0) 200 else @truncate(i / 4096 *% 31 + (v.* & 3));
        };
        const png = try encodePngRgba8(gpa, size[0], size[1], px, 300, .serial);
        defer gpa.free(png);
        const other = try encodePngRgba8(gpa, size[0], size[1], px, 300, .{ .runFn = Backwards.run });
        defer gpa.free(other);
        try std.testing.expectEqualSlices(u8, png, other);
        // The checksums, which stb_image does not look at.
        var stream: std.ArrayList(u8) = .empty;
        defer stream.deinit(gpa);
        var at: usize = 8;
        while (at < png.len) {
            const len = std.mem.readInt(u32, png[at..][0..4], .big);
            const body = png[at + 4 ..][0 .. len + 4];
            try std.testing.expectEqual(std.hash.Crc32.hash(body), std.mem.readInt(u32, png[at + 8 + len ..][0..4], .big));
            if (std.mem.eql(u8, body[0..4], "IDAT")) try stream.appendSlice(gpa, body[4..]);
            at += len + 12;
        }
        var in: std.Io.Reader = .fixed(stream.items);
        const window = try gpa.alloc(u8, std.compress.flate.max_window_len);
        defer gpa.free(window);
        var dec = std.compress.flate.Decompress.init(&in, .zlib, window);
        const raw = try dec.reader.allocRemaining(gpa, .unlimited);
        defer gpa.free(raw);
        try std.testing.expectEqual((@as(usize, size[0]) * 4 + 1) * size[1], raw.len);
        try std.testing.expectEqual(std.hash.Adler32.hash(raw), std.mem.readInt(u32, stream.items[stream.items.len - 4 ..][0..4], .big));
        var w: c_int = 0;
        var h: c_int = 0;
        var ch: c_int = 0;
        const back = c.stbi_load_from_memory(png.ptr, @intCast(png.len), &w, &h, &ch, 4) orelse return error.DecodeFailed;
        defer c.stbi_image_free(back);
        try std.testing.expectEqualSlices(u8, px, back[0..px.len]);
    };
}

// ------------------------------------------------------------------ JPEG and WebP

/// The image file formats a bitmap or a sheet can be written as.
pub const FileFormat = enum {
    png,
    jpg,
    webp,

    pub fn extension(f: FileFormat) []const u8 {
        return @tagName(f);
    }
};

/// Options of the JPEG and WebP encoders.
pub const LossyOptions = struct {
    /// 1 to 100: higher is better and larger. For WebP, 100 is lossless.
    quality: u8 = default_quality,
    /// An opaque colour under the image: transparent and semi-transparent
    /// pixels show it. JPEG has no alpha channel, so it uses white when
    /// this is null; WebP keeps the alpha channel.
    background: ?Color = null,
};

pub const default_quality = 90;

/// Encodes a bitmap as baseline JPEG (`o.quality` 1 to 100). The JFIF
/// header carries the bitmap's dpi when it has one.
pub fn encodeJpeg(gpa: Allocator, b: *const Bitmap, o: LossyOptions) ![]u8 {
    const rgb = try flatRgb8(gpa, b, o.background orelse Color.white);
    defer gpa.free(rgb);
    return jpegFromRgb8(gpa, b.w, b.h, rgb, b.dpi, o.quality);
}

/// Encodes a bitmap as WebP: lossy at `o.quality` below 100, lossless at
/// 100. error.Unsupported on WebAssembly, where the encoder is not built;
/// error.TooLarge above 16383 pixels per side.
pub fn encodeWebp(gpa: Allocator, b: *const Bitmap, o: LossyOptions) ![]u8 {
    if (o.background) |bg| {
        const rgb = try flatRgb8(gpa, b, bg);
        defer gpa.free(rgb);
        return webpFromPixels(gpa, b.w, b.h, rgb, 3, o.quality);
    }
    const rgba = try toRgba8(gpa, b);
    defer gpa.free(rgba);
    return webpFromPixels(gpa, b.w, b.h, rgba, 4, o.quality);
}

/// Encodes straight-alpha 8-bit RGBA pixels as JPEG over `o.background`
/// (white when null).
pub fn encodeJpegRgba8(gpa: Allocator, w: u32, h: u32, rgba: []const u8, dpi: f64, o: LossyOptions) ![]u8 {
    const rgb = try flattenRgba8(gpa, rgba, o.background orelse Color.white);
    defer gpa.free(rgb);
    return jpegFromRgb8(gpa, w, h, rgb, dpi, o.quality);
}

/// Encodes straight-alpha 8-bit RGBA pixels as WebP, over `o.background`
/// when it is set. Errors as `encodeWebp`.
pub fn encodeWebpRgba8(gpa: Allocator, w: u32, h: u32, rgba: []const u8, o: LossyOptions) ![]u8 {
    if (o.background) |bg| {
        const rgb = try flattenRgba8(gpa, rgba, bg);
        defer gpa.free(rgb);
        return webpFromPixels(gpa, w, h, rgb, 3, o.quality);
    }
    return webpFromPixels(gpa, w, h, rgba, 4, o.quality);
}

/// 8-bit RGB of a premultiplied bitmap drawn over the opaque `bg`.
fn flatRgb8(gpa: Allocator, b: *const Bitmap, bg: Color) Allocator.Error![]u8 {
    const n = @as(usize, b.w) * b.h;
    const out = try gpa.alloc(u8, n * 3);
    const under = [3]u32{ bg.r, bg.g, bg.b };
    for (0..n) |i| {
        const p = b.px[i * 4 ..][0..4];
        const rest: u32 = 65535 - @as(u32, p[3]);
        inline for (0..3) |k| {
            const v: u32 = @min(65535, @as(u32, p[k]) + (under[k] * rest + 32767) / 65535);
            out[i * 3 + k] = @intCast((v * 255 + 32767) / 65535);
        }
    }
    return out;
}

/// 8-bit RGB of straight-alpha 8-bit RGBA drawn over the opaque `bg`.
fn flattenRgba8(gpa: Allocator, rgba: []const u8, bg: Color) Allocator.Error![]u8 {
    const n = rgba.len / 4;
    const out = try gpa.alloc(u8, n * 3);
    const under = [3]u32{ bg.r >> 8, bg.g >> 8, bg.b >> 8 };
    for (0..n) |i| {
        const a: u32 = rgba[i * 4 + 3];
        inline for (0..3) |k| {
            out[i * 3 + k] = @intCast((@as(u32, rgba[i * 4 + k]) * a + under[k] * (255 - a) + 127) / 255);
        }
    }
    return out;
}

/// The largest JPEG side in pixels.
pub const jpeg_max_side = 65535;

fn jpegFromRgb8(gpa: Allocator, w: u32, h: u32, rgb: []const u8, dpi: f64, quality: u8) ![]u8 {
    if (w == 0 or h == 0 or w > jpeg_max_side or h > jpeg_max_side) return error.TooLarge;
    const c = @import("c.zig");
    const Sink = struct {
        list: std.ArrayList(u8) = .empty,
        gpa: Allocator,
        failed: bool = false,

        fn write(ctx: ?*anyopaque, data: ?*anyopaque, size: c_int) callconv(.c) void {
            const sink: *@This() = @ptrCast(@alignCast(ctx.?));
            if (sink.failed or size <= 0) return;
            const bytes = @as([*]const u8, @ptrCast(data.?))[0..@intCast(size)];
            sink.list.appendSlice(sink.gpa, bytes) catch {
                sink.failed = true;
            };
        }
    };
    var sink: Sink = .{ .gpa = gpa };
    errdefer sink.list.deinit(gpa);
    const ok = c.ystb_write_jpg(&Sink.write, &sink, @intCast(w), @intCast(h), 3, rgb.ptr, std.math.clamp(quality, 1, 100));
    if (sink.failed) return error.OutOfMemory;
    if (ok == 0) return error.EncodeFailed;
    const out = sink.list.items;
    // stb_image_write writes a JFIF APP0 segment with a 1:1 aspect ratio
    // and no unit; with a dpi of at least 1 (rounded), set the unit to dots
    // per inch.
    const dpi_r = @round(dpi);
    if (dpi_r >= 1 and dpi_r <= 65535 and out.len > 18 and std.mem.eql(u8, out[0..4], "\xFF\xD8\xFF\xE0") and std.mem.eql(u8, out[6..11], "JFIF\x00")) {
        const d: u16 = @intFromFloat(dpi_r);
        out[13] = 1;
        std.mem.writeInt(u16, out[14..16], d, .big);
        std.mem.writeInt(u16, out[16..18], d, .big);
    }
    return sink.list.toOwnedSlice(gpa);
}

/// Runs the one-time setup of the WebP encoder (its tables and the choice
/// of CPU code), which is not thread-safe, by encoding a pixel in each
/// mode. A program that encodes from several threads calls this once
/// before it starts them. Does nothing where the encoder is not built.
pub fn initEncoders(gpa: Allocator) void {
    const c = @import("c.zig");
    if (!c.has_webp_encoder) return;
    const px = [4]u8{ 0, 0, 0, 255 };
    for ([_]u8{ default_quality, 100 }) |q| for ([_]u8{ 3, 4 }) |ch| {
        const out = webpFromPixels(gpa, 1, 1, px[0..ch], ch, q) catch continue;
        gpa.free(out);
    };
}

/// WebP from 8-bit RGB (`channels` 3) or straight RGBA (4).
fn webpFromPixels(gpa: Allocator, w: u32, h: u32, px: []const u8, channels: u8, quality: u8) ![]u8 {
    const c = @import("c.zig");
    if (!c.has_webp_encoder) return error.Unsupported;
    if (w == 0 or h == 0 or w > c.webp_max_side or h > c.webp_max_side) return error.TooLarge;
    const iw: c_int = @intCast(w);
    const ih: c_int = @intCast(h);
    const stride: c_int = @intCast(@as(usize, w) * channels);
    var data: ?[*]u8 = null;
    const q = std.math.clamp(quality, 1, 100);
    const len = if (q == 100)
        (if (channels == 4) c.WebPEncodeLosslessRGBA(px.ptr, iw, ih, stride, &data) else c.WebPEncodeLosslessRGB(px.ptr, iw, ih, stride, &data))
    else if (channels == 4)
        c.WebPEncodeRGBA(px.ptr, iw, ih, stride, @floatFromInt(q), &data)
    else
        c.WebPEncodeRGB(px.ptr, iw, ih, stride, @floatFromInt(q), &data);
    defer c.WebPFree(data);
    if (len == 0 or data == null) return error.EncodeFailed;
    return gpa.dupe(u8, data.?[0..len]);
}

test "maskRoundRect gives the pixels of drawShape and maskBy" {
    const gpa = std.testing.allocator;
    var prng = std.Random.DefaultPrng.init(7);
    const rnd = prng.random();
    const boxes = [_][5]f32{
        .{ 3.3, 2.7, 80.4, 50.2, 12.5 }, .{ 0, 0, 90, 60, 30 },      .{ -5.5, 4.25, 120, 40, 8 },
        .{ 10, 10, 6, 6, 2 },            .{ 1.5, 1.5, 70, 55, 0.5 }, .{ 20, -30, 40, 200, 100 },
    };
    for (boxes) |bx| {
        var a = try Bitmap.init(gpa, -3, 2, 96, 64);
        defer a.deinit(gpa);
        for (a.px) |*v| v.* = rnd.int(u16);
        var b = try Bitmap.init(gpa, -3, 2, 96, 64);
        defer b.deinit(gpa);
        @memcpy(b.px, a.px);
        var mask = try Bitmap.init(gpa, a.x, a.y, a.w, a.h);
        defer mask.deinit(gpa);
        drawShape(&mask, .rect, bx[0], bx[1], bx[2], bx[3], bx[4], paint(Color.white, 1), null);
        maskBy(&a, &mask);
        maskRoundRect(&b, bx[0], bx[1], bx[2], bx[3], bx[4]);
        try std.testing.expectEqualSlices(u16, a.px, b.px);
    }
}

test "jpeg over a background" {
    const c = @import("c.zig");
    const gpa = std.testing.allocator;
    var b = try Bitmap.init(gpa, 0, 0, 32, 16);
    defer b.deinit(gpa);
    b.dpi = 300;
    // Left half opaque red, right half transparent.
    for (0..16) |yy| for (0..16) |xx| {
        b.px[(yy * 32 + xx) * 4 ..][0..4].* = .{ 65535, 0, 0, 65535 };
    };
    const jpg = try encodeJpeg(gpa, &b, .{ .quality = 95, .background = .{ .r = 0, .g = 0, .b = 65535, .a = 65535 } });
    defer gpa.free(jpg);
    // JFIF density: 300 dots per inch.
    try std.testing.expectEqual(@as(u8, 1), jpg[13]);
    try std.testing.expectEqual(@as(u16, 300), std.mem.readInt(u16, jpg[14..16], .big));
    var w: c_int = 0;
    var h: c_int = 0;
    var ch: c_int = 0;
    const px = c.stbi_load_from_memory(jpg.ptr, @intCast(jpg.len), &w, &h, &ch, 3).?;
    defer c.stbi_image_free(px);
    try std.testing.expectEqual(@as(c_int, 32), w);
    try std.testing.expectEqual(@as(c_int, 16), h);
    const near = struct {
        fn f(p: [*]const u8, x: usize, y: usize, want: [3]u8) !void {
            for (0..3) |k| try std.testing.expect(@abs(@as(i32, p[(y * 32 + x) * 3 + k]) - want[k]) <= 12);
        }
    }.f;
    try near(px, 4, 8, .{ 255, 0, 0 });
    try near(px, 28, 8, .{ 0, 0, 255 });
    // Without a background, transparent pixels are white.
    const white = try encodeJpegRgba8(gpa, 2, 1, &.{ 0, 0, 0, 0, 0, 0, 0, 0 }, 0, .{});
    defer gpa.free(white);
    const wpx = c.stbi_load_from_memory(white.ptr, @intCast(white.len), &w, &h, &ch, 3).?;
    defer c.stbi_image_free(wpx);
    for (0..6) |k| try std.testing.expect(wpx[k] >= 250);
}

test "jpeg density below 1 dpi is left as a plain 1:1 aspect" {
    const gpa = std.testing.allocator;
    var b = try Bitmap.init(gpa, 0, 0, 2, 2);
    defer b.deinit(gpa);
    for ([_]f64{ 0.3, 0.6 }) |dpi| {
        b.dpi = dpi;
        const jpg = try encodeJpeg(gpa, &b, .{});
        defer gpa.free(jpg);
        const want: [3]u16 = if (dpi < 0.5) .{ 0, 1, 1 } else .{ 1, 1, 1 };
        try std.testing.expectEqual(want[0], jpg[13]);
        try std.testing.expectEqual(want[1], std.mem.readInt(u16, jpg[14..16], .big));
        try std.testing.expectEqual(want[2], std.mem.readInt(u16, jpg[16..18], .big));
    }
}

test "initEncoders can run more than once" {
    initEncoders(std.testing.allocator);
    initEncoders(std.testing.allocator);
}

test "webp keeps alpha, lossless at quality 100" {
    const c = @import("c.zig");
    if (!c.has_webp_encoder) return error.SkipZigTest;
    const gpa = std.testing.allocator;
    var b = try Bitmap.init(gpa, 0, 0, 32, 16);
    defer b.deinit(gpa);
    for (0..16) |yy| for (0..16) |xx| {
        b.px[(yy * 32 + xx) * 4 ..][0..4].* = .{ 0, 65535, 0, 65535 };
    };
    for ([_]u8{ 80, 100 }) |q| {
        const webp = try encodeWebp(gpa, &b, .{ .quality = q });
        defer gpa.free(webp);
        try std.testing.expectEqualStrings("RIFF", webp[0..4]);
        try std.testing.expectEqualStrings("WEBP", webp[8..12]);
        var sw: ?*c.simplewebp = null;
        try std.testing.expectEqual(@as(c_int, 0), c.simplewebp_load_from_memory(webp.ptr, webp.len, null, &sw));
        defer c.simplewebp_unload(sw.?);
        var w: usize = 0;
        var h: usize = 0;
        c.simplewebp_get_dimensions(sw.?, &w, &h);
        try std.testing.expectEqual(@as(usize, 32), w);
        try std.testing.expectEqual(@as(usize, 16), h);
        const px = try gpa.alloc(u8, w * h * 4);
        defer gpa.free(px);
        try std.testing.expectEqual(@as(c_int, 0), c.simplewebp_decode(sw.?, px.ptr, null));
        const green = px[(8 * 32 + 4) * 4 ..][0..4];
        const clear = px[(8 * 32 + 28) * 4 ..][0..4];
        if (q == 100) {
            try std.testing.expectEqual([4]u8{ 0, 255, 0, 255 }, green.*);
        } else {
            try std.testing.expect(green[1] > 240 and green[0] < 16 and green[2] < 16 and green[3] == 255);
        }
        try std.testing.expectEqual(@as(u8, 0), clear[3]);
    }
    // Over a background the result is opaque.
    const flat = try encodeWebpRgba8(gpa, 1, 1, &.{ 0, 0, 0, 0 }, .{ .quality = 100, .background = Color.black });
    defer gpa.free(flat);
    var sw: ?*c.simplewebp = null;
    try std.testing.expectEqual(@as(c_int, 0), c.simplewebp_load_from_memory(flat.ptr, flat.len, null, &sw));
    defer c.simplewebp_unload(sw.?);
    var px: [4]u8 = undefined;
    try std.testing.expectEqual(@as(c_int, 0), c.simplewebp_decode(sw.?, &px, null));
    try std.testing.expectEqual([4]u8{ 0, 0, 0, 255 }, px);
    var big = try Bitmap.init(gpa, 0, 0, 16384, 1);
    defer big.deinit(gpa);
    try std.testing.expectError(error.TooLarge, encodeWebp(gpa, &big, .{}));
}

/// Cards tiled left to right, top to bottom on one image, e.g. a deck sheet
/// for a tabletop simulator. 8-bit straight RGBA, so a large sheet takes
/// half the memory of a bitmap; empty cells stay transparent.
pub const Sheet = struct {
    cols: u32,
    rows: u32,
    cell_w: u32,
    cell_h: u32,
    w: u32,
    h: u32,
    px: []u8,
    dpi: f64 = 0,

    /// Largest side and pixel count of a sheet.
    pub const max_side = 20000;
    pub const max_pixels = 400_000_000;

    pub fn init(gpa: Allocator, cols: u32, rows: u32, cell_w: u32, cell_h: u32) error{ OutOfMemory, TooLarge }!Sheet {
        const w = @as(u64, cols) * cell_w;
        const h = @as(u64, rows) * cell_h;
        if (w == 0 or h == 0 or w > max_side or h > max_side or w * h > max_pixels) return error.TooLarge;
        const px = try gpa.alloc(u8, @intCast(w * h * 4));
        @memset(px, 0);
        return .{ .cols = cols, .rows = rows, .cell_w = cell_w, .cell_h = cell_h, .w = @intCast(w), .h = @intCast(h), .px = px };
    }

    pub fn deinit(s: *Sheet, gpa: Allocator) void {
        gpa.free(s.px);
        s.* = undefined;
    }

    pub fn capacity(s: *const Sheet) usize {
        return @as(usize, s.cols) * s.rows;
    }

    /// Puts `b` into cell `i` (counted along the rows), at the cell's
    /// top-left corner and cut to the cell.
    pub fn put(s: *Sheet, i: usize, b: *const Bitmap) void {
        const cx: usize = (i % s.cols) * s.cell_w;
        const cy: usize = (i / s.cols) * s.cell_h;
        const w = @min(b.w, s.cell_w);
        const h = @min(b.h, s.cell_h);
        for (0..h) |y| {
            for (0..w) |x| {
                const p = b.px[(y * b.w + x) * 4 ..][0..4];
                const o = s.px[((cy + y) * s.w + cx + x) * 4 ..][0..4];
                const a: u32 = p[3];
                if (a == 0) {
                    @memset(o, 0);
                    continue;
                }
                inline for (0..3) |k| {
                    const straight: u32 = @min(65535, (@as(u32, p[k]) * 65535 + a / 2) / a);
                    o[k] = @intCast((straight * 255 + 32767) / 65535);
                }
                o[3] = @intCast((a * 255 + 32767) / 65535);
            }
        }
    }

    /// Like `put`, for a card that is already 8-bit RGBA with straight
    /// alpha (a decoded PNG), `w` x `h` pixels.
    pub fn putRgba8(s: *Sheet, i: usize, px: []const u8, w: u32, h: u32) void {
        const cx: usize = (i % s.cols) * s.cell_w;
        const cy: usize = (i / s.cols) * s.cell_h;
        const cw: usize = @min(w, s.cell_w);
        const ch: usize = @min(h, s.cell_h);
        for (0..ch) |y| {
            const from = px[(y * w) * 4 ..][0 .. cw * 4];
            @memcpy(s.px[((cy + y) * s.w + cx) * 4 ..][0 .. cw * 4], from);
        }
    }

    pub fn encodePng(s: *const Sheet, gpa: Allocator, runner: Runner) ![]u8 {
        return encodePngRgba8(gpa, s.w, s.h, s.px, s.dpi, runner);
    }

    /// The sheet as a PNG, JPEG or WebP file; `o` is for JPEG and WebP,
    /// `runner` for PNG.
    pub fn encode(s: *const Sheet, gpa: Allocator, format: FileFormat, o: LossyOptions, runner: Runner) ![]u8 {
        return switch (format) {
            .png => s.encodePng(gpa, runner),
            .jpg => encodeJpegRgba8(gpa, s.w, s.h, s.px, s.dpi, o),
            .webp => encodeWebpRgba8(gpa, s.w, s.h, s.px, o),
        };
    }

    /// The name of sheet `n` (from 1) of a set: `<set>.<ext>` when the set
    /// fits one sheet, `<set>-<n>.<ext>` when it takes `many`.
    pub fn fileName(arena: Allocator, set: []const u8, n: usize, many: bool, format: FileFormat) Allocator.Error![]u8 {
        const ext = format.extension();
        return if (many) std.fmt.allocPrint(arena, "{s}-{d}.{s}", .{ set, n, ext }) else std.fmt.allocPrint(arena, "{s}.{s}", .{ set, ext });
    }

    /// Columns and rows of a sheet: 1 to 100 each.
    pub fn validGrid(cols: f64, rows: f64) bool {
        return cols >= 1 and cols <= 100 and rows >= 1 and rows <= 100 and cols == @floor(cols) and rows == @floor(rows);
    }
};

test "sheet tiles cards along rows" {
    const c = @import("c.zig");
    const gpa = std.testing.allocator;
    var red = try Bitmap.init(gpa, 0, 0, 4, 3);
    defer red.deinit(gpa);
    red.fill(.{ 65535, 0, 0, 65535 });
    var blue = try Bitmap.init(gpa, 0, 0, 4, 3);
    defer blue.deinit(gpa);
    blue.fill(.{ 0, 0, 65535, 65535 });
    var sheet = try Sheet.init(gpa, 2, 2, 4, 3);
    defer sheet.deinit(gpa);
    try std.testing.expectEqual(@as(usize, 4), sheet.capacity());
    sheet.put(0, &red);
    sheet.put(1, &blue);
    sheet.put(2, &blue);
    // A decoded card goes in as it is; here over the third cell.
    sheet.putRgba8(2, &(.{ 0, 0, 255, 255 } ** 12), 4, 3);
    try std.testing.expect(Sheet.validGrid(10, 7) and !Sheet.validGrid(0, 7) and !Sheet.validGrid(2.5, 7) and !Sheet.validGrid(101, 1));
    const png = try sheet.encodePng(gpa, .serial);
    defer gpa.free(png);
    var w: c_int = 0;
    var h: c_int = 0;
    var ch: c_int = 0;
    const px = c.stbi_load_from_memory(png.ptr, @intCast(png.len), &w, &h, &ch, 4).?;
    defer c.stbi_image_free(px);
    try std.testing.expectEqual(@as(c_int, 8), w);
    try std.testing.expectEqual(@as(c_int, 6), h);
    const at = struct {
        fn f(p: [*]const u8, x: usize, y: usize) [4]u8 {
            return p[(y * 8 + x) * 4 ..][0..4].*;
        }
    }.f;
    try std.testing.expectEqual([4]u8{ 255, 0, 0, 255 }, at(px, 1, 1));
    try std.testing.expectEqual([4]u8{ 0, 0, 255, 255 }, at(px, 5, 1));
    try std.testing.expectEqual([4]u8{ 0, 0, 255, 255 }, at(px, 1, 4));
    // The fourth cell is empty.
    try std.testing.expectEqual([4]u8{ 0, 0, 0, 0 }, at(px, 5, 4));
    try std.testing.expectError(error.TooLarge, Sheet.init(gpa, 100, 100, 1000, 1000));
}

/// zlib-compresses `data` (PNG IDAT and PDF FlateDecode streams).
pub fn deflate(gpa: Allocator, data: []const u8) ![]u8 {
    var z: std.Io.Writer.Allocating = try .initCapacity(gpa, data.len / 2 + 64);
    errdefer z.deinit();
    const window = try gpa.alloc(u8, std.compress.flate.max_window_len);
    defer gpa.free(window);
    var comp = try std.compress.flate.Compress.init(&z.writer, window, .zlib, .level_4);
    try comp.writer.writeAll(data);
    try comp.finish();
    return z.toOwnedSlice();
}

/// A copy of `b` on a white sheet with crop marks at the trim lines (`bleed`
/// inside the card's edge). The marks sit in a margin around the card.
pub fn withCropMarks(gpa: Allocator, b: *const Bitmap) Allocator.Error!Bitmap {
    // Pixels per mm (300 dpi without a dpi). The marks are rounded at scale
    // 1 and then scaled, so a larger render keeps the page size.
    const s: f64 = if (b.scale > 0) b.scale else 1;
    const unit1: f64 = (if (b.dpi > 0) b.dpi / s else 300.0) / 25.4;
    const unit = unit1 * s;
    const gap = @round(@round(2 * unit1) * s);
    const len = @round(@round(5 * unit1) * s);
    const m = gap + len;
    const mi: u32 = @intFromFloat(m);
    var out = try Bitmap.init(gpa, 0, 0, b.w + 2 * mi, b.h + 2 * mi);
    out.dpi = b.dpi;
    out.bleed = b.bleed;
    out.margin = m;
    out.scale = b.scale;
    out.fill(.{ 65535, 65535, 65535, 65535 });
    // Card pixels over the white sheet.
    for (0..b.h) |y| {
        for (0..b.w) |x| {
            const src = b.px[(y * b.w + x) * 4 ..][0..4];
            const p: Paint = .{ @floatFromInt(src[0]), @floatFromInt(src[1]), @floatFromInt(src[2]), @floatFromInt(src[3]) };
            out.blend(@intCast(x + mi), @intCast(y + mi), p, 1);
        }
    }
    const lw: f32 = @floatCast(@max(1, @round(unit * 0.1)));
    const black: Paint = .{ 0, 0, 0, 65535 };
    const t0x: f32 = @floatCast(m + b.bleed);
    const t0y: f32 = @floatCast(m + b.bleed);
    const t1x: f32 = @floatCast(m + @as(f64, @floatFromInt(b.w)) - b.bleed);
    const t1y: f32 = @floatCast(m + @as(f64, @floatFromInt(b.h)) - b.bleed);
    const lf: f32 = @floatCast(len);
    const W: f32 = @floatFromInt(out.w);
    const H: f32 = @floatFromInt(out.h);
    const style: StrokeStyle = .{ .paint = black, .width = lw };
    for ([_]f32{ t0x, t1x }) |x| {
        strokePolyline(&out, &.{ .{ x, 0 }, .{ x, lf } }, false, style);
        strokePolyline(&out, &.{ .{ x, H - lf }, .{ x, H } }, false, style);
    }
    for ([_]f32{ t0y, t1y }) |y| {
        strokePolyline(&out, &.{ .{ 0, y }, .{ lf, y } }, false, style);
        strokePolyline(&out, &.{ .{ W - lf, y }, .{ W, y } }, false, style);
    }
    return out;
}

fn chunk(w: *std.Io.Writer, kind: *const [4]u8, data: []const u8) !void {
    try w.writeInt(u32, @intCast(data.len), .big);
    try w.writeAll(kind);
    try w.writeAll(data);
    var crc = std.hash.Crc32.init();
    crc.update(kind);
    crc.update(data);
    try w.writeInt(u32, crc.final(), .big);
}

test "png roundtrip through stb_image" {
    const c = @import("c.zig");
    const gpa = std.testing.allocator;
    var b = try Bitmap.init(gpa, 0, 0, 20, 10);
    defer b.deinit(gpa);
    b.fill(paint(.{ .r = 65535, .g = 0, .b = 0, .a = 65535 }, 1));
    drawShape(&b, .ellipse, 2, 2, 10, 6, 0, paint(Color.white, 0.5), null);
    const png = try encodePng(gpa, &b, false);
    defer gpa.free(png);
    var w: c_int = 0;
    var h: c_int = 0;
    var ch: c_int = 0;
    const px = c.stbi_load_from_memory(png.ptr, @intCast(png.len), &w, &h, &ch, 4) orelse return error.DecodeFailed;
    defer c.stbi_image_free(px);
    try std.testing.expectEqual(@as(c_int, 20), w);
    try std.testing.expectEqual(@as(u8, 255), px[0]);
    try std.testing.expectEqual(@as(u8, 0), px[1]);
    // Centre of the ellipse: half white over red.
    const o: usize = (5 * 20 + 7) * 4;
    try std.testing.expect(px[o + 1] > 120 and px[o + 1] < 135);
}

test "png compression levels decode to the same pixels" {
    const c = @import("c.zig");
    const gpa = std.testing.allocator;
    var b = try Bitmap.init(gpa, 0, 0, 40, 30);
    defer b.deinit(gpa);
    b.fill(paint(.{ .r = 0, .g = 30000, .b = 65535, .a = 65535 }, 1));
    drawShape(&b, .ellipse, 4, 3, 30, 20, 0, paint(Color.white, 0.5), null);
    // The default level is the one encodePng has always used.
    const plain = try encodePng(gpa, &b, false);
    defer gpa.free(plain);
    const default = try encodePngLevel(gpa, &b, false, .default);
    defer gpa.free(default);
    try std.testing.expectEqualSlices(u8, plain, default);
    // Per bit depth: stb_image reduces 16 bits by truncating, not rounding.
    var first: [2]?[]u8 = .{ null, null };
    defer for (first) |f| if (f) |x| gpa.free(x);
    for ([_]Compression{ .fast, .default, .smallest }) |level| for ([_]bool{ false, true }) |sixteen| {
        const png = try encodePngLevel(gpa, &b, sixteen, level);
        defer gpa.free(png);
        var w: c_int = 0;
        var h: c_int = 0;
        var ch: c_int = 0;
        const px = c.stbi_load_from_memory(png.ptr, @intCast(png.len), &w, &h, &ch, 4) orelse return error.DecodeFailed;
        defer c.stbi_image_free(px);
        try std.testing.expectEqual(@as(c_int, 40), w);
        try std.testing.expectEqual(@as(c_int, 30), h);
        const got = px[0 .. 40 * 30 * 4];
        const slot = &first[@intFromBool(sixteen)];
        if (slot.*) |f| try std.testing.expectEqualSlices(u8, f, got) else slot.* = try gpa.dupe(u8, got);
    };
}

test "rgba8 output" {
    const gpa = std.testing.allocator;
    var b = try Bitmap.init(gpa, 0, 0, 2, 1);
    defer b.deinit(gpa);
    b.fill(paint(Color.white, 1));
    const out = try toRgba8(gpa, &b);
    defer gpa.free(out);
    try std.testing.expectEqualSlices(u8, &.{ 255, 255, 255, 255, 255, 255, 255, 255 }, out);
}

test "stroke spans match testing every segment" {
    const gpa = std.testing.allocator;
    const pts = [_][2]f32{ .{ 3, 40 }, .{ 30, 5 }, .{ 31, 60 }, .{ 70, 20 }, .{ 70, 21 }, .{ 95, 55 }, .{ 12, 58 } };
    for ([_]bool{ false, true }) |closed| for ([_][]const f32{ &.{}, &.{ 7, 4 } }) |dash| {
        const s: StrokeStyle = .{ .paint = .{ 0, 0, 65535, 65535 }, .width = 6, .dash = dash };
        var a = try Bitmap.init(gpa, 0, 0, 100, 64);
        defer a.deinit(gpa);
        strokePolyline(&a, &pts, closed, s);
        // Reference: every pixel of the box against every segment.
        var b = try Bitmap.init(gpa, 0, 0, 100, 64);
        defer b.deinit(gpa);
        var starts: [2048]f32 = undefined;
        const nseg = if (closed) pts.len else pts.len - 1;
        var acc: f32 = 0;
        var period: f32 = 0;
        for (dash) |d| period += d;
        for (0..nseg) |i| {
            starts[i] = acc;
            const p = pts[i];
            const q = pts[(i + 1) % pts.len];
            acc += @sqrt((q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1]));
        }
        for (0..64) |y| strokeRow(&b, &pts, nseg, @intCast(y), @as(f32, @floatFromInt(y)) + 0.5, 0, 100, null, s, 3, dash.len > 0, &starts, period);
        try std.testing.expectEqualSlices(u16, b.px, a.px);
    };
}

test "composite walks only the drawn part" {
    const gpa = std.testing.allocator;
    var dst = try Bitmap.init(gpa, 0, 0, 50, 50);
    defer dst.deinit(gpa);
    var src = try Bitmap.init(gpa, 0, 0, 50, 50);
    defer src.deinit(gpa);
    try std.testing.expect(src.inkRect() == null);
    drawShape(&src, .rect, 10, 12, 5, 4, 0, .{ 65535, 0, 0, 65535 }, null);
    const ink = src.inkRect().?;
    try std.testing.expect(ink[0] <= 10 and ink[1] <= 12 and ink[2] >= 15 and ink[3] >= 16);
    composite(&dst, &src);
    try std.testing.expectEqualSlices(u16, src.px, dst.px);
}

test "shapes, images and masks far off the bitmap do not overflow the pixel cast" {
    const gpa = std.testing.allocator;
    var b = try Bitmap.init(gpa, 0, 0, 20, 10);
    defer b.deinit(gpa);
    const red = paint(Color{ .r = 65535, .g = 0, .b = 0, .a = 65535 }, 1);
    const line: StrokeStyle = .{ .paint = red, .width = 2 };
    for ([_]f32{ 3e9, -3e9, 1e30, -3e38, std.math.nan(f32) }) |v| {
        drawShape(&b, .rect, v, 0, @abs(v) * 2, 5, 4, red, line);
        drawShape(&b, .ellipse, 0, v, 5, @abs(v), 0, red, null);
        maskRoundRect(&b, v, 0, @abs(v) * 2, 5, 3);
        drawPlaceholder(&b, v, 0, @abs(v), @abs(v));
        strokePolyline(&b, &.{ .{ v, 1 }, .{ -v, 2 } }, false, line);
        var img = try Image.fromStraight(gpa, 1, 1, &.{ 65535, 0, 0, 65535 });
        defer img.deinit(gpa);
        try drawImage(gpa, &b, &img, v, 0, @abs(v) * 2, 5, .{ -3e38, -3e38, 3e38, 3e38 }, true, 1);
    }
    // A rect from -3e9 to 3e9 covers the bitmap.
    drawShape(&b, .rect, -3e9, 0, 6e9, 10, 0, red, null);
    try std.testing.expectEqual(@as(u16, 65535), b.px[(5 * 20 + 10) * 4]);
}
