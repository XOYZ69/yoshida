//! SVG path data (the `d` of a path layer) read into a `vector.Path`:
//! moves, lines and cubics only (quadratics and arcs become cubics), in the
//! path's own coordinates. Also the tight bounds of such a path and its
//! outline cut into polylines for the raster renderer.

const std = @import("std");
const vector = @import("vector.zig");
const Allocator = std.mem.Allocator;
const Point = vector.Point;
const Cmd = vector.Cmd;

pub const Error = struct {
    /// Byte offset into the path data.
    at: u32,
    msg: []const u8,
};

pub const Result = union(enum) {
    ok: vector.Path,
    err: Error,
};

/// Reads SVG path data. Every subpath starts with a move; a subpath that is
/// only a move draws nothing and is left out, so empty data (or only moves)
/// gives a path without commands. After `Z` the next drawing command starts
/// a new subpath with a move to where the closed one started.
pub fn parse(arena: Allocator, s: []const u8) Allocator.Error!Result {
    var p: Parser = .{ .arena = arena, .s = s };
    p.run() catch |e| switch (e) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Syntax => return .{ .err = .{ .at = @intCast(@min(p.fail_at, std.math.maxInt(u32))), .msg = p.fail_msg } },
    };
    return .{ .ok = .{ .cmds = p.cmds.items } };
}

const ParseError = error{ Syntax, OutOfMemory };

/// Numbers larger than this are refused, so the path stays finite in f32.
const max_number = 1e15;

const P2 = [2]f64;

const Parser = struct {
    arena: Allocator,
    s: []const u8,
    i: usize = 0,
    fail_at: usize = 0,
    fail_msg: []const u8 = "",
    /// The separator after the last argument had a comma, so another
    /// argument must follow.
    comma: bool = false,
    cmds: std.ArrayList(Cmd) = .empty,
    cur: P2 = .{ 0, 0 },
    /// Where the current subpath started (and where `Z` goes back to).
    start: P2 = .{ 0, 0 },
    /// A move not written yet: written before the next drawing command.
    pending: ?P2 = null,
    /// The second control point of the last C/S, for S.
    last_cubic: ?P2 = null,
    /// The control point of the last Q/T, for T.
    last_quad: ?P2 = null,

    fn fail(p: *Parser, at: usize, msg: []const u8) ParseError {
        p.fail_at = at;
        p.fail_msg = msg;
        return error.Syntax;
    }

    fn run(p: *Parser) ParseError!void {
        p.ws();
        if (p.i == p.s.len) return;
        if (p.s[p.i] != 'M' and p.s[p.i] != 'm') return p.fail(p.i, "path must start with M");
        while (p.i < p.s.len) {
            const at = p.i;
            const ch = p.s[at];
            if (!std.ascii.isAlphabetic(ch)) return p.fail(at, "expected a command");
            p.i += 1;
            p.ws();
            const rel = std.ascii.isLower(ch);
            switch (std.ascii.toUpper(ch)) {
                'Z' => {
                    try p.close();
                    continue;
                },
                'M', 'L', 'H', 'V', 'C', 'S', 'Q', 'T', 'A' => {},
                else => return p.fail(at, try std.fmt.allocPrint(p.arena, "unknown command '{c}'", .{ch})),
            }
            var first = true;
            while (true) {
                try p.args(std.ascii.toUpper(ch), rel, first);
                first = false;
                if (!p.comma and !p.startsNumber()) break;
            }
        }
    }

    /// One set of arguments of command `c` (upper case) and what it draws.
    fn args(p: *Parser, c: u8, rel: bool, first: bool) ParseError!void {
        const o: P2 = if (rel) p.cur else .{ 0, 0 };
        switch (c) {
            'M' => {
                const pt = try p.point(o);
                if (first) {
                    p.pending = pt;
                    p.start = pt;
                    p.cur = pt;
                    p.last_cubic = null;
                    p.last_quad = null;
                } else try p.line(pt);
            },
            'L' => try p.line(try p.point(o)),
            'H' => try p.line(.{ try p.number() + o[0], p.cur[1] }),
            'V' => try p.line(.{ p.cur[0], try p.number() + o[1] }),
            'C' => {
                const c1 = try p.point(o);
                const c2 = try p.point(o);
                try p.cubic(c1, c2, try p.point(o));
            },
            'S' => {
                const c1 = reflect(p.last_cubic, p.cur);
                const c2 = try p.point(o);
                try p.cubic(c1, c2, try p.point(o));
            },
            'Q' => {
                const q = try p.point(o);
                try p.quad(q, try p.point(o));
            },
            'T' => {
                const q = reflect(p.last_quad, p.cur);
                try p.quad(q, try p.point(o));
            },
            'A' => {
                const rx = try p.number();
                const ry = try p.number();
                const rot = try p.number();
                const large = try p.flag();
                const sweep = try p.flag();
                try p.arc(rx, ry, rot, large, sweep, try p.point(o));
            },
            else => unreachable,
        }
    }

    fn point(p: *Parser, o: P2) ParseError!P2 {
        const x = try p.number();
        const y = try p.number();
        return .{ x + o[0], y + o[1] };
    }

    // Drawing.

    fn flush(p: *Parser) Allocator.Error!void {
        if (p.pending) |m| {
            try p.cmds.append(p.arena, .{ .move = f32p(m) });
            p.pending = null;
        }
    }

    fn line(p: *Parser, to: P2) Allocator.Error!void {
        try p.flush();
        try p.cmds.append(p.arena, .{ .line = f32p(to) });
        p.cur = to;
        p.last_cubic = null;
        p.last_quad = null;
    }

    fn cubic(p: *Parser, c1: P2, c2: P2, to: P2) Allocator.Error!void {
        try p.flush();
        try p.cmds.append(p.arena, .{ .cubic = .{ f32p(c1), f32p(c2), f32p(to) } });
        p.cur = to;
        p.last_cubic = c2;
        p.last_quad = null;
    }

    /// A quadratic as the cubic that draws the same curve.
    fn quad(p: *Parser, q: P2, to: P2) Allocator.Error!void {
        const f = p.cur;
        const c1: P2 = .{ f[0] + 2.0 / 3.0 * (q[0] - f[0]), f[1] + 2.0 / 3.0 * (q[1] - f[1]) };
        const c2: P2 = .{ to[0] + 2.0 / 3.0 * (q[0] - to[0]), to[1] + 2.0 / 3.0 * (q[1] - to[1]) };
        try p.cubic(c1, c2, to);
        p.last_cubic = null;
        p.last_quad = q;
    }

    fn close(p: *Parser) Allocator.Error!void {
        try p.flush();
        try p.cmds.append(p.arena, .close);
        p.cur = p.start;
        p.pending = p.start;
        p.last_cubic = null;
        p.last_quad = null;
    }

    /// An elliptical arc (SVG endpoint parameters) as cubics of at most a
    /// quarter turn each, converted to centre parameters as in SVG 1.1
    /// appendix F.6. Radii too small to reach the end point are scaled up;
    /// a zero radius draws a line; an arc ending where it starts draws
    /// nothing.
    fn arc(p: *Parser, rx_in: f64, ry_in: f64, rot: f64, large: bool, sweep: bool, to: P2) Allocator.Error!void {
        const from = p.cur;
        if (from[0] == to[0] and from[1] == to[1]) {
            p.last_cubic = null;
            p.last_quad = null;
            return;
        }
        var rx = @abs(rx_in);
        var ry = @abs(ry_in);
        if (rx == 0 or ry == 0) return p.line(to);
        const phi = @mod(rot, 360) * std.math.pi / 180.0;
        const cs = @cos(phi);
        const sn = @sin(phi);
        const dx2 = (from[0] - to[0]) / 2;
        const dy2 = (from[1] - to[1]) / 2;
        const x1 = cs * dx2 + sn * dy2;
        const y1 = -sn * dx2 + cs * dy2;
        const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
        if (lambda > 1) {
            const k = @sqrt(lambda);
            rx *= k;
            ry *= k;
        }
        const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
        const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
        var coef = @sqrt(@max(0, num / den));
        if (large == sweep) coef = -coef;
        const cxp = coef * rx * y1 / ry;
        const cyp = -coef * ry * x1 / rx;
        const cx = cs * cxp - sn * cyp + (from[0] + to[0]) / 2;
        const cy = sn * cxp + cs * cyp + (from[1] + to[1]) / 2;
        const a1 = std.math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx);
        const a2 = std.math.atan2((-y1 - cyp) / ry, (-x1 - cxp) / rx);
        var da = a2 - a1;
        if (sweep and da < 0) da += 2 * std.math.pi;
        if (!sweep and da > 0) da -= 2 * std.math.pi;

        const E = struct {
            cx: f64,
            cy: f64,
            rx: f64,
            ry: f64,
            cs: f64,
            sn: f64,
            fn at(e: @This(), a: f64) P2 {
                const x = e.rx * @cos(a);
                const y = e.ry * @sin(a);
                return .{ e.cx + e.cs * x - e.sn * y, e.cy + e.sn * x + e.cs * y };
            }
            /// Derivative of `at` with respect to the angle.
            fn d(e: @This(), a: f64) P2 {
                const x = -e.rx * @sin(a);
                const y = e.ry * @cos(a);
                return .{ e.cs * x - e.sn * y, e.sn * x + e.cs * y };
            }
        };
        const e: E = .{ .cx = cx, .cy = cy, .rx = rx, .ry = ry, .cs = cs, .sn = sn };
        const n: usize = @intFromFloat(std.math.clamp(@ceil(@abs(da) / (std.math.pi / 2.0) - 1e-9), 1, 4));
        const step = da / @as(f64, @floatFromInt(n));
        const t = 4.0 / 3.0 * @tan(step / 4);
        var a = a1;
        var q0 = from;
        for (0..n) |i| {
            const b = a + step;
            const d0 = e.d(a);
            const d1 = e.d(b);
            const q1 = if (i == n - 1) to else e.at(b);
            const c1: P2 = .{ q0[0] + t * d0[0], q0[1] + t * d0[1] };
            const c2: P2 = .{ q1[0] - t * d1[0], q1[1] - t * d1[1] };
            try p.cubic(c1, c2, q1);
            q0 = q1;
            a = b;
        }
        p.last_cubic = null;
    }

    // Lexing.

    fn ws(p: *Parser) void {
        while (p.i < p.s.len) : (p.i += 1) switch (p.s[p.i]) {
            ' ', '\t', '\n', '\r', 0x0c => {},
            else => return,
        };
    }

    /// Skips whitespace with at most one comma.
    fn sep(p: *Parser) void {
        p.ws();
        p.comma = p.i < p.s.len and p.s[p.i] == ',';
        if (p.comma) {
            p.i += 1;
            p.ws();
        }
    }

    fn startsNumber(p: *const Parser) bool {
        if (p.i >= p.s.len) return false;
        return switch (p.s[p.i]) {
            '0'...'9', '+', '-', '.' => true,
            else => false,
        };
    }

    fn digits(p: *Parser) usize {
        const from = p.i;
        while (p.i < p.s.len and std.ascii.isDigit(p.s[p.i])) p.i += 1;
        return p.i - from;
    }

    /// A number and the separator after it. `1.5.5` is 1.5 and .5, `-1-2`
    /// is -1 and -2.
    fn number(p: *Parser) ParseError!f64 {
        const from = p.i;
        if (p.i < p.s.len and (p.s[p.i] == '+' or p.s[p.i] == '-')) p.i += 1;
        var n = p.digits();
        if (p.i < p.s.len and p.s[p.i] == '.') {
            p.i += 1;
            n += p.digits();
        }
        if (n == 0) {
            p.i = from;
            return p.fail(from, "expected a number");
        }
        // An exponent only when digits follow, so `1e` leaves the `e`.
        if (p.i < p.s.len and (p.s[p.i] == 'e' or p.s[p.i] == 'E')) {
            const mark = p.i;
            p.i += 1;
            if (p.i < p.s.len and (p.s[p.i] == '+' or p.s[p.i] == '-')) p.i += 1;
            if (p.digits() == 0) p.i = mark;
        }
        const v = std.fmt.parseFloat(f64, p.s[from..p.i]) catch return p.fail(from, "expected a number");
        if (!std.math.isFinite(v) or @abs(v) > max_number) return p.fail(from, "number out of range");
        p.sep();
        return v;
    }

    /// An arc flag: one `0` or `1`, which needs no separator after it.
    fn flag(p: *Parser) ParseError!bool {
        if (p.i < p.s.len and (p.s[p.i] == '0' or p.s[p.i] == '1')) {
            const v = p.s[p.i] == '1';
            p.i += 1;
            p.sep();
            return v;
        }
        return p.fail(p.i, "expected a flag (0 or 1)");
    }
};

/// The control point mirrored around `cur`, or `cur` when there is none.
fn reflect(ctrl: ?P2, cur: P2) P2 {
    const c = ctrl orelse return cur;
    return .{ 2 * cur[0] - c[0], 2 * cur[1] - c[1] };
}

fn f32p(v: P2) Point {
    return .{ @floatCast(v[0]), @floatCast(v[1]) };
}

/// The tight bounds (x, y, w, h) of what the path draws, curve extrema
/// included (exact, from the roots of each curve's derivative); null for a
/// path without commands. Moves count only as the start of what follows.
pub fn bounds(path: vector.Path) ?[4]f32 {
    var lo: P2 = .{ std.math.inf(f64), std.math.inf(f64) };
    var hi: P2 = .{ -std.math.inf(f64), -std.math.inf(f64) };
    var cur: P2 = .{ 0, 0 };
    var start: P2 = .{ 0, 0 };
    var any = false;
    const B = struct {
        fn add(l: *P2, h: *P2, q: P2) void {
            for (0..2) |k| {
                l[k] = @min(l[k], q[k]);
                h[k] = @max(h[k], q[k]);
            }
        }
    };
    for (path.cmds, 0..) |cmd, i| switch (cmd) {
        .move => |m| {
            cur = f64p(m);
            start = cur;
            // A move followed by drawing counts; one followed by nothing
            // or another move does not, except a closed dot (`M Z`).
            if (i + 1 < path.cmds.len and path.cmds[i + 1] != .move) {
                B.add(&lo, &hi, cur);
                any = true;
            }
        },
        .line => |l| {
            B.add(&lo, &hi, cur);
            cur = f64p(l);
            B.add(&lo, &hi, cur);
            any = true;
        },
        .quad => |q| {
            const c = f64p(q[0]);
            const e = f64p(q[1]);
            B.add(&lo, &hi, cur);
            B.add(&lo, &hi, e);
            for (0..2) |k| {
                const den = cur[k] - 2 * c[k] + e[k];
                if (den == 0) continue;
                const t = (cur[k] - c[k]) / den;
                if (t > 0 and t < 1) B.add(&lo, &hi, quadAt(cur, c, e, t));
            }
            cur = e;
            any = true;
        },
        .cubic => |q| {
            const c1 = f64p(q[0]);
            const c2 = f64p(q[1]);
            const e = f64p(q[2]);
            B.add(&lo, &hi, cur);
            B.add(&lo, &hi, e);
            for (0..2) |k| {
                // The derivative over 3: a t^2 + b t + c.
                const a = -cur[k] + 3 * c1[k] - 3 * c2[k] + e[k];
                const b = 2 * (cur[k] - 2 * c1[k] + c2[k]);
                const c = c1[k] - cur[k];
                var roots: [2]f64 = undefined;
                var nr: usize = 0;
                if (@abs(a) < 1e-12) {
                    if (b != 0) {
                        roots[0] = -c / b;
                        nr = 1;
                    }
                } else {
                    const disc = b * b - 4 * a * c;
                    if (disc >= 0) {
                        const sq = @sqrt(disc);
                        roots = .{ (-b + sq) / (2 * a), (-b - sq) / (2 * a) };
                        nr = 2;
                    }
                }
                for (roots[0..nr]) |t| if (t > 0 and t < 1) B.add(&lo, &hi, cubicAt(cur, c1, c2, e, t));
            }
            cur = e;
            any = true;
        },
        .close => cur = start,
    };
    if (!any) return null;
    return .{ @floatCast(lo[0]), @floatCast(lo[1]), @floatCast(hi[0] - lo[0]), @floatCast(hi[1] - lo[1]) };
}

fn f64p(v: Point) P2 {
    return .{ v[0], v[1] };
}

fn quadAt(a: P2, b: P2, c: P2, t: f64) P2 {
    const u = 1 - t;
    return .{ u * u * a[0] + 2 * u * t * b[0] + t * t * c[0], u * u * a[1] + 2 * u * t * b[1] + t * t * c[1] };
}

fn cubicAt(a: P2, b: P2, c: P2, d: P2, t: f64) P2 {
    const u = 1 - t;
    const b0 = u * u * u;
    const b1 = 3 * u * u * t;
    const b2 = 3 * u * t * t;
    const b3 = t * t * t;
    return .{ b0 * a[0] + b1 * b[0] + b2 * c[0] + b3 * d[0], b0 * a[1] + b1 * b[1] + b2 * c[1] + b3 * d[1] };
}

/// One subpath as points joined by lines.
pub const Polyline = struct {
    pts: []const Point,
    /// Ended with `Z`: the last point joins the first.
    closed: bool,
};

/// The path's subpaths as polylines, scaled by `k` (canvas to bitmap
/// pixels): lines as they are, curves cut into enough pieces that no point
/// of the curve is further than `tolerance` (in scaled pixels) from them.
/// A closed subpath does not repeat its first point at the end. Fill the
/// polylines together with the nonzero rule; stroke each one on its own.
pub fn flatten(arena: Allocator, path: vector.Path, k: f32, tolerance: f32) Allocator.Error![]const Polyline {
    var out: std.ArrayList(Polyline) = .empty;
    var pts: std.ArrayList(Point) = .empty;
    var cur: P2 = .{ 0, 0 };
    var start: P2 = .{ 0, 0 };
    const kk: f64 = k;
    const tol: f64 = if (tolerance > 0) tolerance else 0.25;
    const S = struct {
        fn end(a: Allocator, o: *std.ArrayList(Polyline), ps: *std.ArrayList(Point), closed: bool) Allocator.Error!void {
            if (ps.items.len == 0) return;
            var list = ps.items;
            if (closed and list.len > 1 and list[0][0] == list[list.len - 1][0] and list[0][1] == list[list.len - 1][1]) list = list[0 .. list.len - 1];
            try o.append(a, .{ .pts = list, .closed = closed });
            ps.* = .empty;
        }
        fn put(a: Allocator, ps: *std.ArrayList(Point), q: P2, scale: f64) Allocator.Error!void {
            try ps.append(a, .{ @floatCast(q[0] * scale), @floatCast(q[1] * scale) });
        }
        /// Pieces for a curve whose second differences are at most `dd`
        /// (unscaled): the error of n chords is at most `m dd / n^2`.
        fn count(dd: f64, m: f64, scale: f64, t: f64) usize {
            const n = @ceil(@sqrt(m * dd * @abs(scale) / t));
            if (!std.math.isFinite(n)) return 1;
            return @intFromFloat(std.math.clamp(n, 1, 1024));
        }
    };
    for (path.cmds) |cmd| switch (cmd) {
        .move => |m| {
            try S.end(arena, &out, &pts, false);
            cur = f64p(m);
            start = cur;
            try S.put(arena, &pts, cur, kk);
        },
        .line => |l| {
            if (pts.items.len == 0) try S.put(arena, &pts, cur, kk);
            cur = f64p(l);
            try S.put(arena, &pts, cur, kk);
        },
        .quad => |q| {
            if (pts.items.len == 0) try S.put(arena, &pts, cur, kk);
            const c = f64p(q[0]);
            const e = f64p(q[1]);
            const dd = len(.{ cur[0] - 2 * c[0] + e[0], cur[1] - 2 * c[1] + e[1] });
            const n = S.count(dd, 0.25, kk, tol);
            for (1..n) |i| try S.put(arena, &pts, quadAt(cur, c, e, @as(f64, @floatFromInt(i)) / @as(f64, @floatFromInt(n))), kk);
            try S.put(arena, &pts, e, kk);
            cur = e;
        },
        .cubic => |q| {
            if (pts.items.len == 0) try S.put(arena, &pts, cur, kk);
            const c1 = f64p(q[0]);
            const c2 = f64p(q[1]);
            const e = f64p(q[2]);
            const dd = @max(
                len(.{ cur[0] - 2 * c1[0] + c2[0], cur[1] - 2 * c1[1] + c2[1] }),
                len(.{ c1[0] - 2 * c2[0] + e[0], c1[1] - 2 * c2[1] + e[1] }),
            );
            const n = S.count(dd, 0.75, kk, tol);
            for (1..n) |i| try S.put(arena, &pts, cubicAt(cur, c1, c2, e, @as(f64, @floatFromInt(i)) / @as(f64, @floatFromInt(n))), kk);
            try S.put(arena, &pts, e, kk);
            cur = e;
        },
        .close => {
            if (pts.items.len == 0) try S.put(arena, &pts, cur, kk);
            try S.end(arena, &out, &pts, true);
            cur = start;
        },
    };
    try S.end(arena, &out, &pts, false);
    return out.items;
}

/// One arrowhead of an open subpath: its tip, and a point it points away
/// from (the direction the line arrives in).
pub const ArrowEnd = struct { tip: Point, from: Point };

pub const Arrowed = struct {
    /// The path with every arrowed end pulled back along its segment.
    path: vector.Path,
    ends: []const ArrowEnd,
};

/// The ends of the open subpaths of `path` that get arrowheads (`at_start`,
/// `at_end`), each with the direction of its first or last segment: toward
/// the nearest control point of a curve, or the next point that differs
/// when that one is the same as the end. Closed subpaths and subpaths that
/// draw nothing get none. In the path returned each such end is pulled
/// back by `back` along its segment (at most to the segment's other end),
/// so a round line end does not reach past the tip of its head.
pub fn arrowEnds(arena: Allocator, path: vector.Path, at_start: bool, at_end: bool, back: f32) Allocator.Error!Arrowed {
    const cmds = try arena.dupe(Cmd, path.cmds);
    var ends: std.ArrayList(ArrowEnd) = .empty;
    var pts: std.ArrayList(P2) = .empty;
    const bk: f64 = back;
    var s: usize = 0;
    while (s < cmds.len) {
        var e = s + 1;
        while (e < cmds.len and cmds[e] != .move) e += 1;
        defer s = e;
        if (cmds[s] != .move or e - s < 2) continue;
        const closed = for (cmds[s + 1 .. e]) |c| {
            if (c == .close) break true;
        } else false;
        if (closed) continue;
        // Every point of the subpath in order, control points included.
        pts.clearRetainingCapacity();
        try pts.append(arena, f64p(cmds[s].move));
        for (cmds[s + 1 .. e]) |c| switch (c) {
            .line => |q| try pts.append(arena, f64p(q)),
            .quad => |q| for (q) |v| try pts.append(arena, f64p(v)),
            .cubic => |q| for (q) |v| try pts.append(arena, f64p(v)),
            .move, .close => {},
        };
        const all = pts.items;
        if (at_end) {
            const tip = all[all.len - 1];
            var from = tip;
            var i = all.len - 1;
            while (i > 0) {
                i -= 1;
                if (distinct(all[i], tip)) {
                    from = all[i];
                    break;
                }
            }
            try ends.append(arena, .{ .tip = f32p(tip), .from = f32p(from) });
            const a = endOf(cmds[e - 2]);
            cmds[e - 1] = switch (cmds[e - 1]) {
                .line => |q| .{ .line = f32p(pullBack(f64p(q), f64p(a), bk)) },
                else => |c| blk: {
                    const cb = asCubic(f64p(a), c);
                    const t = cutAt(cb, bk, true);
                    break :blk .{ .cubic = splitCubic(cb, t, true) };
                },
            };
        }
        if (at_start) {
            const tip = all[0];
            const from = for (all[1..]) |q| {
                if (distinct(q, tip)) break q;
            } else tip;
            try ends.append(arena, .{ .tip = f32p(tip), .from = f32p(from) });
            const a = f64p(cmds[s].move);
            switch (cmds[s + 1]) {
                .line => |q| cmds[s] = .{ .move = f32p(pullBack(a, f64p(q), bk)) },
                else => |c| {
                    const cb = asCubic(a, c);
                    const t = cutAt(cb, bk, false);
                    const rest = splitCubic(cb, t, false);
                    cmds[s] = .{ .move = f32p(cubicAt(cb[0], cb[1], cb[2], cb[3], t)) };
                    cmds[s + 1] = .{ .cubic = rest };
                },
            }
        }
    }
    return .{ .path = .{ .cmds = cmds, .evenodd = path.evenodd }, .ends = ends.items };
}

fn distinct(a: P2, b: P2) bool {
    return @abs(a[0] - b[0]) > 1e-6 or @abs(a[1] - b[1]) > 1e-6;
}

/// Where a command leaves the current point.
fn endOf(c: Cmd) Point {
    return switch (c) {
        .move, .line => |q| q,
        .quad => |q| q[1],
        .cubic => |q| q[2],
        .close => .{ 0, 0 },
    };
}

/// `p` moved toward `toward` by `d`, at most all the way.
fn pullBack(p: P2, toward: P2, d: f64) P2 {
    const v: P2 = .{ toward[0] - p[0], toward[1] - p[1] };
    const l = len(v);
    if (l < 1e-9) return p;
    const k = @min(d, l) / l;
    return .{ p[0] + v[0] * k, p[1] + v[1] * k };
}

/// A curve segment from `a` as the four points of a cubic.
fn asCubic(a: P2, c: Cmd) [4]P2 {
    return switch (c) {
        .quad => |q| blk: {
            const ctl = f64p(q[0]);
            const e = f64p(q[1]);
            break :blk .{ a, .{ a[0] + (ctl[0] - a[0]) * 2 / 3, a[1] + (ctl[1] - a[1]) * 2 / 3 }, .{ e[0] + (ctl[0] - e[0]) * 2 / 3, e[1] + (ctl[1] - e[1]) * 2 / 3 }, e };
        },
        .cubic => |q| .{ a, f64p(q[0]), f64p(q[1]), f64p(q[2]) },
        .move, .line => |q| .{ a, a, f64p(q), f64p(q) },
        .close => .{ a, a, a, a },
    };
}

/// The curve parameter `d` away (in a straight line) from the curve's end
/// (`from_end`) or start; 0 or 1 when the whole curve is closer than that.
fn cutAt(cb: [4]P2, d: f64, from_end: bool) f64 {
    const ref = if (from_end) cb[3] else cb[0];
    const far = if (from_end) cb[0] else cb[3];
    if (len(.{ far[0] - ref[0], far[1] - ref[1] }) <= d) return if (from_end) 0 else 1;
    // Bisection between the far end (more than d away) and the near end.
    var lo: f64 = 0;
    var hi: f64 = 1;
    for (0..40) |_| {
        const mid = (lo + hi) / 2;
        const t = if (from_end) mid else 1 - mid;
        const p = cubicAt(cb[0], cb[1], cb[2], cb[3], t);
        if (len(.{ p[0] - ref[0], p[1] - ref[1] }) > d) lo = mid else hi = mid;
    }
    return if (from_end) lo else 1 - lo;
}

/// The part of a cubic before `t` (`first`) or after it, as the control
/// points and end of a cubic command (de Casteljau).
fn splitCubic(cb: [4]P2, t: f64, first: bool) [3]Point {
    const L = struct {
        fn lerp(a: P2, b: P2, k: f64) P2 {
            return .{ a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k };
        }
    };
    const p01 = L.lerp(cb[0], cb[1], t);
    const p12 = L.lerp(cb[1], cb[2], t);
    const p23 = L.lerp(cb[2], cb[3], t);
    const p012 = L.lerp(p01, p12, t);
    const p123 = L.lerp(p12, p23, t);
    const mid = L.lerp(p012, p123, t);
    return if (first) .{ f32p(p01), f32p(p012), f32p(mid) } else .{ f32p(p123), f32p(p23), f32p(cb[3]) };
}

fn len(v: P2) f64 {
    return @sqrt(v[0] * v[0] + v[1] * v[1]);
}

// Tests.

const testing = std.testing;

fn parseOk(arena: Allocator, s: []const u8) !vector.Path {
    return switch (try parse(arena, s)) {
        .ok => |path| path,
        .err => |e| {
            std.debug.print("unexpected error at {d}: {s}\n", .{ e.at, e.msg });
            return error.TestUnexpectedResult;
        },
    };
}

fn expectErr(s: []const u8, at: u32, msg: []const u8) !void {
    var a = std.heap.ArenaAllocator.init(testing.allocator);
    defer a.deinit();
    switch (try parse(a.allocator(), s)) {
        .ok => return error.TestUnexpectedResult,
        .err => |e| {
            try testing.expectEqualStrings(msg, e.msg);
            try testing.expectEqual(at, e.at);
        },
    }
}

fn near(a: Point, b: Point, tol: f32) bool {
    return @abs(a[0] - b[0]) <= tol and @abs(a[1] - b[1]) <= tol;
}

fn expectCmds(s: []const u8, want: []const Cmd) !void {
    var a = std.heap.ArenaAllocator.init(testing.allocator);
    defer a.deinit();
    const path = try parseOk(a.allocator(), s);
    errdefer std.debug.print("path {s}: got {any}\n", .{ s, path.cmds });
    try testing.expectEqual(want.len, path.cmds.len);
    for (want, path.cmds) |w, g| {
        try testing.expectEqual(std.meta.activeTag(w), std.meta.activeTag(g));
        const ok = switch (w) {
            .move => |p| near(p, g.move, 1e-4),
            .line => |p| near(p, g.line, 1e-4),
            .quad => |q| near(q[0], g.quad[0], 1e-4) and near(q[1], g.quad[1], 1e-4),
            .cubic => |q| near(q[0], g.cubic[0], 1e-4) and near(q[1], g.cubic[1], 1e-4) and near(q[2], g.cubic[2], 1e-4),
            .close => true,
        };
        if (!ok) return error.TestExpectedEqual;
    }
}

/// The point at `t` along the first cubic of the path, which starts at `from`.
fn cubicPoint(path: vector.Path, from: Point, t: f64) Point {
    var cur = from;
    for (path.cmds) |cmd| switch (cmd) {
        .move, .line => |p| cur = p,
        .cubic => |q| return f32p(cubicAt(f64p(cur), f64p(q[0]), f64p(q[1]), f64p(q[2]), t)),
        else => {},
    };
    return cur;
}

/// The point halfway along an arc drawn as cubics: the end of the middle
/// cubic when there is an even number, else the middle of the middle one.
fn arcMid(path: vector.Path) Point {
    var segs: [8][4]P2 = undefined;
    var n: usize = 0;
    var cur: P2 = .{ 0, 0 };
    for (path.cmds) |cmd| switch (cmd) {
        .move, .line => |p| cur = f64p(p),
        .cubic => |q| {
            segs[n] = .{ cur, f64p(q[0]), f64p(q[1]), f64p(q[2]) };
            n += 1;
            cur = f64p(q[2]);
        },
        else => {},
    };
    if (n % 2 == 0) return f32p(segs[n / 2 - 1][3]);
    const s = segs[n / 2];
    return f32p(cubicAt(s[0], s[1], s[2], s[3], 0.5));
}

fn last(path: vector.Path) Point {
    return switch (path.cmds[path.cmds.len - 1]) {
        .move, .line => |p| p,
        .cubic => |q| q[2],
        .quad => |q| q[1],
        .close => unreachable,
    };
}

test "empty and whitespace only" {
    try expectCmds("", &.{});
    try expectCmds(" \t\r\n", &.{});
    // Only moves draw nothing.
    try expectCmds("M1 1", &.{});
    try expectCmds("M1 1 M2 2", &.{});
}

test "move and line, absolute and relative" {
    try expectCmds("M10 20 L30 40", &.{ .{ .move = .{ 10, 20 } }, .{ .line = .{ 30, 40 } } });
    try expectCmds("m10 20 l30 40", &.{ .{ .move = .{ 10, 20 } }, .{ .line = .{ 40, 60 } } });
    // A second relative move is relative to the current point.
    try expectCmds("M10 10 L20 10 m5 5 l1 1", &.{ .{ .move = .{ 10, 10 } }, .{ .line = .{ 20, 10 } }, .{ .move = .{ 25, 15 } }, .{ .line = .{ 26, 16 } } });
}

test "implicit repeats" {
    // Pairs after M are lines; after m relative lines.
    try expectCmds("M0 0 10 0 10 10", &.{ .{ .move = .{ 0, 0 } }, .{ .line = .{ 10, 0 } }, .{ .line = .{ 10, 10 } } });
    try expectCmds("m1 1 10 0 0 10", &.{ .{ .move = .{ 1, 1 } }, .{ .line = .{ 11, 1 } }, .{ .line = .{ 11, 11 } } });
    try expectCmds("M0 0L1 1 2 2,3 3", &.{ .{ .move = .{ 0, 0 } }, .{ .line = .{ 1, 1 } }, .{ .line = .{ 2, 2 } }, .{ .line = .{ 3, 3 } } });
    try expectCmds("M0 0h1 2v3 4", &.{ .{ .move = .{ 0, 0 } }, .{ .line = .{ 1, 0 } }, .{ .line = .{ 3, 0 } }, .{ .line = .{ 3, 3 } }, .{ .line = .{ 3, 7 } } });
    try expectCmds("M0 0C1 1 2 2 3 3 4 4 5 5 6 6", &.{ .{ .move = .{ 0, 0 } }, .{ .cubic = .{ .{ 1, 1 }, .{ 2, 2 }, .{ 3, 3 } } }, .{ .cubic = .{ .{ 4, 4 }, .{ 5, 5 }, .{ 6, 6 } } } });
}

test "horizontal and vertical" {
    try expectCmds("M1 2 H10 V20 H5", &.{ .{ .move = .{ 1, 2 } }, .{ .line = .{ 10, 2 } }, .{ .line = .{ 10, 20 } }, .{ .line = .{ 5, 20 } } });
    try expectCmds("M1 2 h10 v20 h-5", &.{ .{ .move = .{ 1, 2 } }, .{ .line = .{ 11, 2 } }, .{ .line = .{ 11, 22 } }, .{ .line = .{ 6, 22 } } });
}

test "cubic absolute and relative" {
    try expectCmds("M0 0 C10 0 20 10 20 20", &.{ .{ .move = .{ 0, 0 } }, .{ .cubic = .{ .{ 10, 0 }, .{ 20, 10 }, .{ 20, 20 } } } });
    try expectCmds("M5 5 c10 0 20 10 20 20", &.{ .{ .move = .{ 5, 5 } }, .{ .cubic = .{ .{ 15, 5 }, .{ 25, 15 }, .{ 25, 25 } } } });
}

test "smooth cubic reflects the last control point" {
    try expectCmds("M0 0 C0 10 10 10 10 0 S20 -10 20 0", &.{
        .{ .move = .{ 0, 0 } },
        .{ .cubic = .{ .{ 0, 10 }, .{ 10, 10 }, .{ 10, 0 } } },
        .{ .cubic = .{ .{ 10, -10 }, .{ 20, -10 }, .{ 20, 0 } } },
    });
    try expectCmds("M0 0 c0 10 10 10 10 0 s10 -10 10 0", &.{
        .{ .move = .{ 0, 0 } },
        .{ .cubic = .{ .{ 0, 10 }, .{ 10, 10 }, .{ 10, 0 } } },
        .{ .cubic = .{ .{ 10, -10 }, .{ 20, -10 }, .{ 20, 0 } } },
    });
    // Repeated S reflects the previous S.
    try expectCmds("M0 0 S10 10 20 0 30 -10 40 0", &.{
        .{ .move = .{ 0, 0 } },
        .{ .cubic = .{ .{ 0, 0 }, .{ 10, 10 }, .{ 20, 0 } } },
        .{ .cubic = .{ .{ 30, -10 }, .{ 30, -10 }, .{ 40, 0 } } },
    });
    // After a line, the first control point is the current point.
    try expectCmds("M0 0 L10 0 S20 10 30 0", &.{
        .{ .move = .{ 0, 0 } },
        .{ .line = .{ 10, 0 } },
        .{ .cubic = .{ .{ 10, 0 }, .{ 20, 10 }, .{ 30, 0 } } },
    });
    // A quadratic before S is not reflected.
    try expectCmds("M0 0 Q5 5 10 0 S20 10 30 0", &.{
        .{ .move = .{ 0, 0 } },
        .{ .cubic = .{ .{ 10.0 / 3.0, 10.0 / 3.0 }, .{ 20.0 / 3.0, 10.0 / 3.0 }, .{ 10, 0 } } },
        .{ .cubic = .{ .{ 10, 0 }, .{ 20, 10 }, .{ 30, 0 } } },
    });
}

test "quadratic as cubic, absolute and relative" {
    const want = [_]Cmd{ .{ .move = .{ 0, 0 } }, .{ .cubic = .{ .{ 20, 0 }, .{ 30, 10 }, .{ 30, 30 } } } };
    try expectCmds("M0 0 Q30 0 30 30", &want);
    try expectCmds("M0 0 q30 0 30 30", &want);
}

test "smooth quadratic reflects the last control point" {
    // Q control (10,-10) to (20,0); T reflects it to (30,10).
    try expectCmds("M0 0 Q10 -10 20 0 T40 0", &.{
        .{ .move = .{ 0, 0 } },
        .{ .cubic = .{ .{ 20.0 / 3.0, -20.0 / 3.0 }, .{ 40.0 / 3.0, -20.0 / 3.0 }, .{ 20, 0 } } },
        .{ .cubic = .{ .{ 20 + 20.0 / 3.0, 20.0 / 3.0 }, .{ 40 - 20.0 / 3.0, 20.0 / 3.0 }, .{ 40, 0 } } },
    });
    try expectCmds("m0 0 q10 -10 20 0 t20 0 20 0", &.{
        .{ .move = .{ 0, 0 } },
        .{ .cubic = .{ .{ 20.0 / 3.0, -20.0 / 3.0 }, .{ 40.0 / 3.0, -20.0 / 3.0 }, .{ 20, 0 } } },
        .{ .cubic = .{ .{ 20 + 20.0 / 3.0, 20.0 / 3.0 }, .{ 40 - 20.0 / 3.0, 20.0 / 3.0 }, .{ 40, 0 } } },
        .{ .cubic = .{ .{ 40 + 20.0 / 3.0, -20.0 / 3.0 }, .{ 60 - 20.0 / 3.0, -20.0 / 3.0 }, .{ 60, 0 } } },
    });
    // T without a quadratic before it is a straight curve.
    try expectCmds("M0 0 T30 0", &.{ .{ .move = .{ 0, 0 } }, .{ .cubic = .{ .{ 0, 0 }, .{ 10, 0 }, .{ 30, 0 } } } });
    // A cubic before T is not reflected.
    try expectCmds("M0 0 C0 10 10 10 10 0 T40 0", &.{
        .{ .move = .{ 0, 0 } },
        .{ .cubic = .{ .{ 0, 10 }, .{ 10, 10 }, .{ 10, 0 } } },
        .{ .cubic = .{ .{ 10, 0 }, .{ 20, 0 }, .{ 40, 0 } } },
    });
}

test "close returns to the subpath start" {
    try expectCmds("M0 0 L10 0 L10 10 Z", &.{ .{ .move = .{ 0, 0 } }, .{ .line = .{ 10, 0 } }, .{ .line = .{ 10, 10 } }, .close });
    // Drawing after Z starts a new subpath where the closed one started.
    try expectCmds("M5 5 l10 0 z l0 10 Z", &.{ .{ .move = .{ 5, 5 } }, .{ .line = .{ 15, 5 } }, .close, .{ .move = .{ 5, 5 } }, .{ .line = .{ 5, 15 } }, .close });
    try expectCmds("M0 0 h1zm2 2h1z", &.{ .{ .move = .{ 0, 0 } }, .{ .line = .{ 1, 0 } }, .close, .{ .move = .{ 2, 2 } }, .{ .line = .{ 3, 2 } }, .close });
    // A closed dot keeps its move.
    try expectCmds("M3 4 Z", &.{ .{ .move = .{ 3, 4 } }, .close });
}

test "compact numbers" {
    try expectCmds("M1.5.5L-1-2", &.{ .{ .move = .{ 1.5, 0.5 } }, .{ .line = .{ -1, -2 } } });
    try expectCmds("M1e-3,2E2l+1 .5e1", &.{ .{ .move = .{ 0.001, 200 } }, .{ .line = .{ 1.001, 205 } } });
    try expectCmds("M0,0L10,10,20,20", &.{ .{ .move = .{ 0, 0 } }, .{ .line = .{ 10, 10 } }, .{ .line = .{ 20, 20 } } });
    try expectCmds("  M 0 , 0 \n L 5. 6  ", &.{ .{ .move = .{ 0, 0 } }, .{ .line = .{ 5, 6 } } });
    try expectCmds("M.1.2.3.4", &.{ .{ .move = .{ 0.1, 0.2 } }, .{ .line = .{ 0.3, 0.4 } } });
}

test "errors and their offsets" {
    try expectErr("L1 1", 0, "path must start with M");
    try expectErr("  10 10", 2, "path must start with M");
    try expectErr("M", 1, "expected a number");
    try expectErr("M1", 2, "expected a number");
    try expectErr("M1 x", 3, "expected a number");
    try expectErr("M1 1 x", 5, "unknown command 'x'");
    try expectErr("M0 0 X1 1", 5, "unknown command 'X'");
    try expectErr("M0 0 L", 6, "expected a number");
    try expectErr("M0 0 L1 1,", 10, "expected a number");
    try expectErr("M0 0 L1 1,,2 2", 10, "expected a number");
    try expectErr("M0 0 L,1 1", 6, "expected a number");
    try expectErr("M0 0 L1 1 # ", 10, "expected a command");
    try expectErr("M0 0 Z 1 1", 7, "expected a command");
    try expectErr("M0 0 A1 1 0 2 0 5 5", 12, "expected a flag (0 or 1)");
    try expectErr("M0 0 L1e999 0", 6, "number out of range");
    try expectErr("M0 0 L1 1e", 9, "unknown command 'e'");
    try expectErr("M0 0 L- 1", 6, "expected a number");
}

test "arc quarter circle, both centres and large arc" {
    var a = std.heap.ArenaAllocator.init(testing.allocator);
    defer a.deinit();
    const arena = a.allocator();
    const r2 = 10.0 * std.math.sqrt1_2;

    // Small arc, sweep 1 (clockwise on screen): centre (0, 0).
    var path = try parseOk(arena, "M10 0 A10 10 0 0 1 0 10");
    try testing.expectEqual(@as(usize, 2), path.cmds.len);
    try testing.expect(near(last(path), .{ 0, 10 }, 1e-5));
    try testing.expect(near(cubicPoint(path, .{ 10, 0 }, 0.5), .{ r2, r2 }, 0.01));

    // Small arc, sweep 0: centre (10, 10).
    path = try parseOk(arena, "M10 0 A10 10 0 0 0 0 10");
    try testing.expect(near(last(path), .{ 0, 10 }, 1e-5));
    try testing.expect(near(cubicPoint(path, .{ 10, 0 }, 0.5), .{ 10 - r2, 10 - r2 }, 0.01));

    // Large arc, sweep 1: three quarters around (10, 10).
    path = try parseOk(arena, "M10 0 A10 10 0 1 1 0 10");
    try testing.expectEqual(@as(usize, 4), path.cmds.len);
    try testing.expect(near(last(path), .{ 0, 10 }, 1e-5));
    try testing.expect(near(arcMid(path), .{ 10 + r2, 10 + r2 }, 0.01));

    // Large arc, sweep 0: three quarters around (0, 0).
    path = try parseOk(arena, "M10 0 A10 10 0 1 0 0 10");
    try testing.expect(near(arcMid(path), .{ -r2, -r2 }, 0.01));

    // Relative, with flags packed without separators.
    path = try parseOk(arena, "M10 0a10 10 0 0110-10");
    try testing.expect(near(last(path), .{ 20, -10 }, 1e-5));
    // The small clockwise arc goes around (20, 0).
    const mid = cubicPoint(path, .{ 10, 0 }, 0.5);
    const dx = mid[0] - 20;
    const dy = mid[1];
    try testing.expectApproxEqAbs(@as(f32, 10), @sqrt(dx * dx + dy * dy), 0.01);
    try testing.expect(near(mid, .{ 20 - r2, -r2 }, 0.01));

    path = try parseOk(arena, "M0 0a1 1 0 00 1 1");
    try testing.expect(near(last(path), .{ 1, 1 }, 1e-5));
}

test "arc radii scaled up, zero radius, same end point, rotation" {
    var a = std.heap.ArenaAllocator.init(testing.allocator);
    defer a.deinit();
    const arena = a.allocator();

    // Radius 1 cannot reach 10 away: becomes a half circle of radius 5 over the top.
    var path = try parseOk(arena, "M0 0 A1 1 0 0 1 10 0");
    try testing.expect(near(last(path), .{ 10, 0 }, 1e-5));
    try testing.expect(near(arcMid(path), .{ 5, -5 }, 0.01));
    const bx = bounds(path).?;
    try testing.expectApproxEqAbs(@as(f32, 0), bx[0], 1e-3);
    try testing.expectApproxEqAbs(@as(f32, -5), bx[1], 0.01);
    try testing.expectApproxEqAbs(@as(f32, 10), bx[2], 1e-3);
    try testing.expectApproxEqAbs(@as(f32, 5), bx[3], 0.01);

    // A zero radius is a straight line; negative radii count as positive.
    try expectCmds("M0 0 A0 5 0 0 1 10 10", &.{ .{ .move = .{ 0, 0 } }, .{ .line = .{ 10, 10 } } });
    path = try parseOk(arena, "M10 0 A-10 -10 0 0 1 0 10");
    try testing.expect(near(cubicPoint(path, .{ 10, 0 }, 0.5), .{ 10 * std.math.sqrt1_2, 10 * std.math.sqrt1_2 }, 0.01));

    // An arc ending where it starts draws nothing.
    try expectCmds("M5 5 A10 10 0 0 1 5 5 L6 6", &.{ .{ .move = .{ 5, 5 } }, .{ .line = .{ 6, 6 } } });

    // An ellipse 20 by 10 turned 90 degrees, so its long axis is vertical:
    // the clockwise half from (0, -20) to (0, 20) reaches x = 10.
    path = try parseOk(arena, "M0 -20 A20 10 90 0 1 0 20");
    try testing.expect(near(arcMid(path), .{ 10, 0 }, 0.01));
}

test "bounds of a circle made of two arcs" {
    var a = std.heap.ArenaAllocator.init(testing.allocator);
    defer a.deinit();
    const path = try parseOk(a.allocator(), "M0 10 A10 10 0 0 1 20 10 A10 10 0 0 1 0 10 Z");
    const b = bounds(path).?;
    try testing.expectApproxEqAbs(@as(f32, 0), b[0], 0.01);
    try testing.expectApproxEqAbs(@as(f32, 0), b[1], 0.01);
    try testing.expectApproxEqAbs(@as(f32, 20), b[2], 0.01);
    try testing.expectApproxEqAbs(@as(f32, 20), b[3], 0.01);
}

test "bounds" {
    var a = std.heap.ArenaAllocator.init(testing.allocator);
    defer a.deinit();
    const arena = a.allocator();
    try testing.expectEqual(@as(?[4]f32, null), bounds(.{}));
    try testing.expectEqual(@as(?[4]f32, null), bounds(try parseOk(arena, "M5 5")));
    // Curve extrema, not control points: this cubic peaks at y = 7.5.
    var b = bounds(try parseOk(arena, "M0 0 C0 10 10 10 10 0")).?;
    try testing.expectEqual([4]f32{ 0, 0, 10, 7.5 }, b);
    // A trailing move does not count.
    b = bounds(try parseOk(arena, "M1 2 L3 4 M100 100")).?;
    try testing.expectEqual([4]f32{ 1, 2, 2, 2 }, b);
    // Quadratics in a vector path (not made by the parser) count too.
    b = bounds(.{ .cmds = &.{ .{ .move = .{ 0, 0 } }, .{ .quad = .{ .{ 5, 10 }, .{ 10, 0 } } } } }).?;
    try testing.expectEqual([4]f32{ 0, 0, 10, 5 }, b);
    // A closed dot.
    b = bounds(try parseOk(arena, "M3 4 Z")).?;
    try testing.expectEqual([4]f32{ 3, 4, 0, 0 }, b);
}

test "flatten into polylines per subpath" {
    var a = std.heap.ArenaAllocator.init(testing.allocator);
    defer a.deinit();
    const arena = a.allocator();
    var path = try parseOk(arena, "M0 0 L10 0 L10 10 L0 0 Z M20 20 l5 0");
    var lines = try flatten(arena, path, 2, 0.25);
    try testing.expectEqual(@as(usize, 2), lines.len);
    try testing.expect(lines[0].closed);
    // The repeated first point of a closed subpath is dropped.
    try testing.expectEqualSlices(Point, &.{ .{ 0, 0 }, .{ 20, 0 }, .{ 20, 20 } }, lines[0].pts);
    try testing.expect(!lines[1].closed);
    try testing.expectEqualSlices(Point, &.{ .{ 40, 40 }, .{ 50, 40 } }, lines[1].pts);

    // A circle: every point within the tolerance of the radius, and the
    // chords' middles too.
    path = try parseOk(arena, "M0 10 A10 10 0 0 1 20 10 A10 10 0 0 1 0 10 Z");
    const tol: f32 = 0.1;
    lines = try flatten(arena, path, 3, tol);
    try testing.expectEqual(@as(usize, 1), lines.len);
    const pts = lines[0].pts;
    try testing.expect(pts.len > 16);
    for (pts, 0..) |p, i| {
        const q = pts[(i + 1) % pts.len];
        const m: Point = .{ (p[0] + q[0]) / 2, (p[1] + q[1]) / 2 };
        for ([_]Point{ p, m }) |v| {
            const d = @sqrt((v[0] - 30) * (v[0] - 30) + (v[1] - 30) * (v[1] - 30));
            try testing.expect(d <= 30 + 0.05 and d >= 30 - tol - 0.05);
        }
    }

    // After Z without a move (as other vector paths may have), drawing
    // starts at the closed subpath's start.
    lines = try flatten(arena, .{ .cmds = &.{ .{ .move = .{ 1, 1 } }, .{ .line = .{ 2, 1 } }, .close, .{ .line = .{ 1, 2 } } } }, 1, 0.25);
    try testing.expectEqual(@as(usize, 2), lines.len);
    try testing.expectEqualSlices(Point, &.{ .{ 1, 1 }, .{ 1, 2 } }, lines[1].pts);

    try testing.expectEqual(@as(usize, 0), (try flatten(arena, .{}, 1, 0.25)).len);
}

test "arrowEnds: open subpaths only, pulled back along lines and curves" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const path = try parseOk(arena, "M0 0 L10 0 M0 10 L10 10 L0 20 Z M0 30 Q10 30 10 40 M5 5");
    const a = try arrowEnds(arena, path, true, true, 2);
    // Two open subpaths with two ends each; the closed one and the lone move have none.
    try testing.expectEqual(@as(usize, 4), a.ends.len);
    try testing.expectEqual(Point{ 10, 0 }, a.ends[0].tip);
    try testing.expectEqual(Point{ 0, 0 }, a.ends[0].from);
    try testing.expectEqual(Point{ 0, 0 }, a.ends[1].tip);
    try testing.expectEqual(Point{ 10, 0 }, a.ends[1].from);
    try testing.expectEqual(Point{ 10, 40 }, a.ends[2].tip);
    // Quadratics are read as cubics: the nearest control point is 2/3 of
    // the way to the quadratic's one.
    try testing.expect(near(a.ends[2].from, .{ 10, 33.3333 }, 0.001));
    try testing.expectEqual(Point{ 0, 30 }, a.ends[3].tip);
    try testing.expect(near(a.ends[3].from, .{ 6.6667, 30 }, 0.001));
    const c = a.path.cmds;
    try testing.expectEqual(Point{ 2, 0 }, c[0].move);
    try testing.expectEqual(Point{ 8, 0 }, c[1].line);
    // The closed subpath is unchanged.
    try testing.expectEqual(Point{ 0, 10 }, c[2].move);
    try testing.expectEqual(Point{ 10, 10 }, c[3].line);
    // The curve's ends are 2 away from where they were, still on the curve.
    const s = c[6].move;
    const e = c[7].cubic[2];
    try testing.expect(@abs(@sqrt(s[0] * s[0] + (s[1] - 30) * (s[1] - 30)) - 2) < 0.001);
    try testing.expect(@abs(@sqrt((e[0] - 10) * (e[0] - 10) + (e[1] - 40) * (e[1] - 40)) - 2) < 0.001);
    // A segment shorter than the pull-back shrinks to its other end.
    const short = try arrowEnds(arena, try parseOk(arena, "M0 0 L1 0"), false, true, 5);
    try testing.expectEqual(Point{ 0, 0 }, short.path.cmds[1].line);
    // Nothing asked: the path as it was.
    try testing.expectEqual(@as(usize, 0), (try arrowEnds(arena, path, false, false, 2)).ends.len);
}
