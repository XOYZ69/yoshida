//! JSON summaries shared by the WASM module and the server, so the editor sees
//! the same shapes from both.

const std = @import("std");
const json = @import("json.zig");
const diag = @import("diag.zig");
const value = @import("value.zig");
const design_mod = @import("design.zig");
const project = @import("project.zig");
const render = @import("render.zig");
const symbol = @import("symbol.zig");
const barcode = @import("barcode.zig");
const qr = @import("qr.zig");
const Writer = std.Io.Writer;
const Value = value.Value;

pub fn writeValue(w: *Writer, v: Value) Writer.Error!void {
    switch (v) {
        .number => |x| try value.writeNumber(w, x),
        .bool => |b| try w.writeAll(if (b) "true" else "false"),
        .text, .image => |s| try json.writeString(w, s),
        .color => |c| {
            var buf: [9]u8 = undefined;
            try json.writeString(w, c.hex8String(&buf));
        },
        .list => |items| {
            try w.writeByte('[');
            for (items, 0..) |it, i| {
                if (i > 0) try w.writeByte(',');
                try writeValue(w, .{ .item = it });
            }
            try w.writeByte(']');
        },
        .item => |fields| {
            // Items are written as arrays; writeProject pairs them with field names.
            try w.writeByte('[');
            for (fields, 0..) |f, i| {
                if (i > 0) try w.writeByte(',');
                try writeValue(w, f);
            }
            try w.writeByte(']');
        },
    }
}

fn writeItemValue(w: *Writer, def: *const value.ItemDef, v: Value) Writer.Error!void {
    if (v != .list) return writeValue(w, v);
    try w.writeByte('[');
    for (v.list, 0..) |item, i| {
        if (i > 0) try w.writeByte(',');
        try w.writeByte('{');
        for (def.names, 0..) |n, j| {
            if (j > 0) try w.writeByte(',');
            try json.writeString(w, n);
            try w.writeByte(':');
            try writeValue(w, item[j]);
        }
        try w.writeByte('}');
    }
    try w.writeByte(']');
}

fn writeParamValue(w: *Writer, p: *const design_mod.Param, v: Value) Writer.Error!void {
    if (p.item) |def| return writeItemValue(w, def, v);
    return writeValue(w, v);
}

/// `{"name", "sets": [set, ...]}`, each set as `writeSet` writes it.
pub fn writeProject(w: *Writer, proj: *const project.Project) Writer.Error!void {
    try w.writeAll("{\"name\":");
    try json.writeString(w, proj.name);
    try w.writeAll(",\"sets\":[");
    for (proj.sets, 0..) |*s, si| {
        if (si > 0) try w.writeByte(',');
        try writeSet(w, s);
    }
    try w.writeAll("]}");
}

/// `parts` joined, as one JSON string (escaped as `json.writeString` does).
fn writeParts(w: *Writer, parts: []const []const u8) Writer.Error!void {
    try w.writeByte('"');
    for (parts) |s| {
        var start: usize = 0;
        for (s, 0..) |ch, i| {
            const esc: ?[]const u8 = switch (ch) {
                '"' => "\\\"",
                '\\' => "\\\\",
                '\n' => "\\n",
                '\r' => "\\r",
                '\t' => "\\t",
                else => null,
            };
            if (esc != null or ch < 0x20) {
                try w.writeAll(s[start..i]);
                if (esc) |e| try w.writeAll(e) else try w.print("\\u{x:0>4}", .{ch});
                start = i + 1;
            }
        }
        try w.writeAll(s[start..]);
    }
    try w.writeByte('"');
}

/// The values a card sets, by param name: `{"title":"Foundry",...}`. The
/// review hashes them too (qa.zig).
pub fn writeValues(w: *Writer, d: *const design_mod.Design, card: *const project.Card) Writer.Error!void {
    try w.writeByte('{');
    var first = true;
    for (d.params, 0..) |*p, pi| {
        const v = if (pi < card.values.len) card.values[pi] else null;
        if (v == null) continue;
        if (!first) try w.writeByte(',');
        first = false;
        try json.writeString(w, p.name);
        try w.writeByte(':');
        try writeParamValue(w, p, v.?);
    }
    try w.writeByte('}');
}

/// `{name, title, design, design_name, group, cards_file, ok, sheet, back, params, cards}`.
/// `sheet` is the set's sheet in yoshida.json, `{cols, rows, last}` with
/// last `none`, `blank`, `back` or `card:ID`, or null; `back` is its back
/// card as written (`SET` or `SET:ID`) or null.
/// A card that sets its own canvas size has `"canvas": {width?, height?, dpi?, bleed?}` after `values`.
pub fn writeSet(w: *Writer, s: *const project.Set) Writer.Error!void {
    const d = s.design;
    try w.writeAll("{\"name\":");
    try json.writeString(w, s.name);
    try w.writeAll(",\"title\":");
    if (s.title) |t| try json.writeString(w, t) else try w.writeAll("null");
    try w.writeAll(",\"design\":");
    try json.writeString(w, s.design_path);
    try w.writeAll(",\"design_name\":");
    try json.writeString(w, d.name);
    try w.writeAll(",\"group\":");
    try json.writeString(w, s.group orelse d.name);
    try w.writeAll(",\"cards_file\":");
    if (s.cards_path) |cp| try json.writeString(w, cp) else try w.writeAll("null");
    try w.print(",\"ok\":{}", .{s.ok});
    try w.writeAll(",\"sheet\":");
    if (s.sheet) |sh| {
        try w.print("{{\"cols\":{d},\"rows\":{d},\"last\":", .{ sh.cols, sh.rows });
        switch (sh.last) {
            .card => |id| try writeParts(w, &.{ "card:", id }),
            else => try w.print("\"{s}\"", .{@tagName(sh.last)}),
        }
        try w.writeByte('}');
    } else try w.writeAll("null");
    try w.writeAll(",\"back\":");
    if (s.back) |b| {
        try writeParts(w, if (b.card) |id| &.{ b.set, ":", id } else &.{b.set});
    } else try w.writeAll("null");
    try w.writeAll(",\"params\":");
    try writeParams(w, d.params);
    try w.writeAll(",\"cards\":[");
    for (s.cards, 0..) |*card, ci| {
        if (ci > 0) try w.writeByte(',');
        try w.writeAll("{\"id\":");
        try json.writeString(w, card.id);
        try w.writeAll(",\"values\":");
        try writeValues(w, d, card);
        // Only a card that sets its own canvas has this.
        const cv = card.canvas;
        if (cv.width != null or cv.height != null or cv.dpi != null or cv.bleed != null) {
            try w.writeAll(",\"canvas\":{");
            var cfirst = true;
            inline for (.{ "width", "height", "dpi", "bleed" }) |k| {
                if (@field(cv, k)) |x| {
                    if (!cfirst) try w.writeByte(',');
                    cfirst = false;
                    try w.print("\"{s}\":{d}", .{ k, x });
                }
            }
            try w.writeByte('}');
        }
        try w.writeByte('}');
    }
    try w.writeAll("]}");
}

/// `[{path, name, ok, params, functions, fonts}]`: the component files of a
/// project. `params` as in `writeSet`; `functions` and `fonts` are the names
/// the file defines; `ok` is false when the component has errors on its own
/// (it uses names of the design that includes it).
pub fn writeComponents(w: *Writer, list: []const project.ComponentSummary) Writer.Error!void {
    try w.writeByte('[');
    for (list, 0..) |c, i| {
        if (i > 0) try w.writeByte(',');
        try w.writeAll("{\"path\":");
        try json.writeString(w, c.path);
        try w.writeAll(",\"name\":");
        try json.writeString(w, c.name);
        try w.print(",\"ok\":{},\"params\":", .{c.ok});
        try writeParams(w, c.params);
        inline for (.{ "functions", "fonts" }) |key| {
            try w.writeAll(",\"" ++ key ++ "\":[");
            for (@field(c, key), 0..) |n, j| {
                if (j > 0) try w.writeByte(',');
                try json.writeString(w, n);
            }
            try w.writeByte(']');
        }
        try w.writeByte('}');
    }
    try w.writeByte(']');
}

/// `[{name, type, required, default?, min?, max?, max_length?, label?, note?, group?, options?, item?}]`.
fn writeParams(w: *Writer, params: []const design_mod.Param) Writer.Error!void {
    try w.writeByte('[');
    for (params, 0..) |*p, pi| {
        if (pi > 0) try w.writeByte(',');
        try w.writeAll("{\"name\":");
        try json.writeString(w, p.name);
        try w.print(",\"type\":\"{s}\",\"required\":{}", .{ @tagName(p.kind), p.required });
        if (p.default) |v| {
            try w.writeAll(",\"default\":");
            try writeParamValue(w, p, v);
        }
        if (p.min) |m| try w.print(",\"min\":{d}", .{m});
        if (p.max) |m| try w.print(",\"max\":{d}", .{m});
        if (p.max_length) |m| try w.print(",\"max_length\":{d}", .{m});
        if (p.label) |l| {
            try w.writeAll(",\"label\":");
            try json.writeString(w, l);
        }
        if (p.note) |n| {
            try w.writeAll(",\"note\":");
            try json.writeString(w, n);
        }
        if (p.group) |g| {
            try w.writeAll(",\"group\":");
            try json.writeString(w, g);
        }
        if (p.options.len > 0) {
            try w.writeAll(",\"options\":[");
            for (p.options, 0..) |o, oi| {
                if (oi > 0) try w.writeByte(',');
                try json.writeString(w, o);
            }
            try w.writeByte(']');
        }
        if (p.item) |def| {
            try w.writeAll(",\"item\":{");
            for (def.names, 0..) |n, j| {
                if (j > 0) try w.writeByte(',');
                try json.writeString(w, n);
                const opts = def.optionsOf(j);
                const dflt = if (j < def.defaults.len) def.defaults[j] else null;
                if (opts.len == 0 and dflt == null) {
                    try w.print(":\"{s}\"", .{@tagName(def.types[j])});
                    continue;
                }
                try w.print(":{{\"type\":\"{s}\"", .{if (opts.len > 0) "enum" else @tagName(def.types[j])});
                if (opts.len > 0) {
                    try w.writeAll(",\"options\":[");
                    for (opts, 0..) |o, oi| {
                        if (oi > 0) try w.writeByte(',');
                        try json.writeString(w, o);
                    }
                    try w.writeByte(']');
                }
                if (dflt) |v| {
                    try w.writeAll(",\"default\":");
                    try writeValue(w, v);
                }
                try w.writeByte('}');
            }
            try w.writeByte('}');
        }
        try w.writeByte('}');
    }
    try w.writeByte(']');
}

pub fn writeMissingUrls(w: *Writer, assets: *const render.Assets) Writer.Error!void {
    try w.writeByte('[');
    for (assets.missing_urls.items, 0..) |u, i| {
        if (i > 0) try w.writeByte(',');
        try json.writeString(w, u);
    }
    try w.writeByte(']');
}

/// `[{id, instance?, component?, visible, x, y, w, h, px, py, rotate?, size?, points?}]` for the editor's canvas overlay.
/// `component`: the layer comes from a component file; the id of the group that includes it.
/// The pivot (px, py) is always written: a gesture that starts on an unrotated
/// layer must turn it around the same point the renderer will use.
pub fn writeOutline(w: *Writer, items: []const render.Placed) Writer.Error!void {
    try w.writeByte('[');
    for (items, 0..) |p, i| {
        if (i > 0) try w.writeByte(',');
        try w.writeAll("{\"id\":");
        try json.writeString(w, p.id);
        if (p.instance) |n| try w.print(",\"instance\":{d}", .{n});
        if (p.component) |c| {
            try w.writeAll(",\"component\":");
            try json.writeString(w, c);
        }
        try w.print(",\"visible\":{},\"x\":", .{p.visible});
        try value.writeNumber(w, p.left);
        try w.writeAll(",\"y\":");
        try value.writeNumber(w, p.top);
        try w.writeAll(",\"w\":");
        try value.writeNumber(w, p.w);
        try w.writeAll(",\"h\":");
        try value.writeNumber(w, p.h);
        try w.writeAll(",\"px\":");
        try value.writeNumber(w, p.px);
        try w.writeAll(",\"py\":");
        try value.writeNumber(w, p.py);
        if (p.rotate != 0) {
            try w.writeAll(",\"rotate\":");
            try value.writeNumber(w, p.rotate);
        }
        if (p.size) |sz| {
            try w.writeAll(",\"size\":");
            try value.writeNumber(w, sz);
        }
        if (p.points.len > 0) {
            try w.writeAll(",\"points\":[");
            for (p.points, 0..) |pt, j| {
                if (j > 0) try w.writeByte(',');
                try w.writeByte('[');
                try value.writeNumber(w, pt[0]);
                try w.writeByte(',');
                try value.writeNumber(w, pt[1]);
                try w.writeByte(']');
            }
            try w.writeByte(']');
        }
        try w.writeByte('}');
    }
    try w.writeByte(']');
}

/// What the editor asks about a barcode while the text is typed: the
/// symbol's size, the text as it will be encoded (check digit added) and the
/// problem if there is one. `bits` adds the module grid, row by row as
/// "0" and "1", for previews. Answers
/// `{"ok":true,"format","w","h","normalized","check_digit","note","version","capacity","modules"?}`
/// or `{"ok":false,"code","message","hint"}`.
pub fn writeBarcodeInfo(arena: std.mem.Allocator, w: *Writer, req: BarcodeRequest) !void {
    var prob: symbol.Problem = .{};
    const sy = barcode.encode(arena, &prob, req.format, req.text, .{
        .check = req.check,
        .level = req.level,
        .qr_mode = req.qr_mode,
        .ecc = req.ecc,
    }) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Invalid => {
            try w.print("{{\"ok\":false,\"code\":{d},\"message\":", .{prob.code});
            try json.writeString(w, prob.msg);
            try w.writeAll(",\"hint\":");
            if (prob.hint) |h| try json.writeString(w, h) else try w.writeAll("null");
            try w.writeByte('}');
            return;
        },
    };
    try w.print("{{\"ok\":true,\"format\":\"{s}\",\"w\":{d},\"h\":{d},\"normalized\":", .{ @tagName(sy.format), sy.w, sy.h });
    try json.writeString(w, sy.normalized);
    if (sy.check_digit) |c| {
        try w.writeAll(",\"check_digit\":");
        try json.writeString(w, &.{c});
    } else try w.writeAll(",\"check_digit\":null");
    try w.writeAll(",\"note\":");
    try json.writeString(w, sy.note);
    try w.print(",\"version\":{d},\"capacity\":{d}", .{ sy.version, sy.capacity });
    if (req.modules) {
        try w.writeAll(",\"modules\":\"");
        for (sy.cells) |c| try w.writeByte(if (c) '1' else '0');
        try w.writeByte('"');
    }
    try w.writeByte('}');
}

pub const BarcodeRequest = struct {
    format: symbol.Format,
    text: []const u8,
    check: symbol.Check = .auto,
    level: qr.Level = .medium,
    qr_mode: qr.Mode = .auto,
    ecc: u8 = 23,
    modules: bool = false,
};

test "writeSet lists the set's sheet and back" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = project.MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("d.design.json", "{\"format\":1,\"name\":\"d\",\"canvas\":{\"width\":10,\"height\":10},\"layers\":[]}");
    try mem.put("yoshida.json", "{\"format\":1,\"sets\":[{\"name\":\"a\\\"b\",\"design\":\"d.design.json\",\"sheet\":{\"cols\":10,\"rows\":7,\"last\":\"card:preview\"},\"back\":\"a\\\"b:preview\"},{\"name\":\"c\",\"design\":\"d.design.json\"}]}");
    var diags = diag.List.init(a);
    const p = try project.load(a, mem.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var aw: Writer.Allocating = .init(a);
    try writeProject(&aw.writer, &p);
    const parsed = try std.json.parseFromSlice(std.json.Value, a, aw.written(), .{});
    const sets = parsed.value.object.get("sets").?.array.items;
    const sheet = sets[0].object.get("sheet").?.object;
    try std.testing.expectEqual(@as(i64, 10), sheet.get("cols").?.integer);
    try std.testing.expectEqual(@as(i64, 7), sheet.get("rows").?.integer);
    try std.testing.expectEqualStrings("card:preview", sheet.get("last").?.string);
    try std.testing.expectEqualStrings("a\"b:preview", sets[0].object.get("back").?.string);
    try std.testing.expect(sets[1].object.get("sheet").? == .null);
    try std.testing.expect(sets[1].object.get("back").? == .null);
}
