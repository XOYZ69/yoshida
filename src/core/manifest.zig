//! A list of the files a render wrote, written as JSON: what each file is,
//! which set and cards it holds, its size and a SHA-256 of its bytes, so
//! other tools can pick up the output without parsing file names. No I/O.
//!
//!     {"format":1,"generator":"yoshida 1.2.0","project":"forge","files":[…]}
//!
//! Fields of an entry that are null are left out.

const std = @import("std");
const json = @import("json.zig");
const Allocator = std.mem.Allocator;
const Writer = std.Io.Writer;
const Sha256 = std.crypto.hash.sha2.Sha256;

/// The version of the manifest's layout.
pub const format_version = 1;

pub const Kind = enum { card, sheet, pdf, svg };

pub const Format = enum { png, jpg, webp, pdf, svg };

pub const Entry = struct {
    /// Relative to the manifest's folder (or the root of a ZIP), with `/`.
    path: []const u8,
    set: []const u8,
    kind: Kind,
    format: Format,
    /// The card of a `card` or `svg` file.
    card: ?[]const u8 = null,
    /// Size of the image or page in pixels (points for a PDF).
    width: ?f64 = null,
    height: ?f64 = null,
    /// Grid of a sheet.
    cols: ?u32 = null,
    rows: ?u32 = null,
    /// Fronts in the file.
    cards: ?usize = null,
    /// Filled slots of a sheet, the reserved slot included.
    slots: ?usize = null,
    pages: ?usize = null,
    /// Size of one card in the file: a sheet's cell, a card on a PDF page.
    card_width: ?f64 = null,
    card_height: ?f64 = null,
    /// The sheet's last slot as given: `none`, `blank`, `back`, `card:ID`.
    last: ?[]const u8 = null,
    /// A sheet's card id per slot index, null for blank, back and empty
    /// slots. Trailing empty slots may be left out.
    ids: ?[]const ?[]const u8 = null,
    /// Some cards in the file have errors (parts of them are missing).
    errors: bool = false,
    /// Lowercase hex SHA-256 of the file's bytes; `Manifest.addBytes`
    /// sets it.
    sha256: [64]u8 = @splat('0'),
};

/// Lowercase hex SHA-256 of `bytes`.
pub fn sha256Hex(bytes: []const u8) [64]u8 {
    var digest: [Sha256.digest_length]u8 = undefined;
    Sha256.hash(bytes, &digest, .{});
    return std.fmt.bytesToHex(digest, .lower);
}

pub const Style = enum { compact, pretty };

pub const Manifest = struct {
    arena: std.heap.ArenaAllocator,
    entries: std.ArrayList(Entry) = .empty,

    pub fn init(gpa: Allocator) Manifest {
        return .{ .arena = .init(gpa) };
    }

    pub fn deinit(self: *Manifest) void {
        self.arena.deinit();
        self.* = undefined;
    }

    /// Adds a copy of `entry`: its strings are copied, so the caller can
    /// free them. `\` in the path becomes `/`.
    pub fn add(self: *Manifest, entry: Entry) Allocator.Error!void {
        const a = self.arena.allocator();
        var e = entry;
        const path = try a.dupe(u8, entry.path);
        std.mem.replaceScalar(u8, path, '\\', '/');
        e.path = path;
        e.set = try a.dupe(u8, entry.set);
        if (entry.card) |c| e.card = try a.dupe(u8, c);
        if (entry.last) |l| e.last = try a.dupe(u8, l);
        if (entry.ids) |ids| {
            const copy = try a.alloc(?[]const u8, ids.len);
            for (copy, ids) |*d, s| d.* = if (s) |id| try a.dupe(u8, id) else null;
            e.ids = copy;
        }
        try self.entries.append(a, e);
    }

    /// `add` with `sha256` taken from the file's bytes.
    pub fn addBytes(self: *Manifest, entry: Entry, bytes: []const u8) Allocator.Error!void {
        var e = entry;
        e.sha256 = sha256Hex(bytes);
        try self.add(e);
    }

    /// Writes the manifest in the order the entries were added.
    pub fn write(self: *const Manifest, w: *Writer, project_name: []const u8, version: []const u8, style: Style) Writer.Error!void {
        const pretty = style == .pretty;
        try w.writeByte('{');
        try key(w, pretty, 1, true, "format");
        try w.print("{d}", .{format_version});
        try key(w, pretty, 1, false, "generator");
        try w.writeByte('"');
        try w.writeAll("yoshida ");
        try writeInner(w, version);
        try w.writeByte('"');
        try key(w, pretty, 1, false, "project");
        try json.writeString(w, project_name);
        try key(w, pretty, 1, false, "files");
        try w.writeByte('[');
        for (self.entries.items, 0..) |e, i| {
            if (i > 0) try w.writeByte(',');
            try newline(w, pretty, 2);
            try writeEntry(w, e, pretty);
        }
        if (self.entries.items.len > 0) try newline(w, pretty, 1);
        try w.writeByte(']');
        try newline(w, pretty, 0);
        try w.writeByte('}');
        if (pretty) try w.writeByte('\n');
    }
};

fn writeEntry(w: *Writer, e: Entry, pretty: bool) Writer.Error!void {
    try w.writeByte('{');
    try key(w, pretty, 3, true, "path");
    try json.writeString(w, e.path);
    try key(w, pretty, 3, false, "set");
    try json.writeString(w, e.set);
    try key(w, pretty, 3, false, "kind");
    try w.print("\"{s}\"", .{@tagName(e.kind)});
    try key(w, pretty, 3, false, "format");
    try w.print("\"{s}\"", .{@tagName(e.format)});
    if (e.card) |c| {
        try key(w, pretty, 3, false, "card");
        try json.writeString(w, c);
    }
    inline for (.{ "width", "height", "cols", "rows", "cards", "slots", "pages", "card_width", "card_height" }) |name| {
        if (@field(e, name)) |v| {
            try key(w, pretty, 3, false, name);
            try writeNumber(w, v);
        }
    }
    if (e.last) |l| {
        try key(w, pretty, 3, false, "last");
        try json.writeString(w, l);
    }
    if (e.ids) |ids| {
        try key(w, pretty, 3, false, "ids");
        try w.writeByte('[');
        for (ids, 0..) |id, i| {
            if (i > 0) try w.writeAll(if (pretty) ", " else ",");
            if (id) |s| try json.writeString(w, s) else try w.writeAll("null");
        }
        try w.writeByte(']');
    }
    try key(w, pretty, 3, false, "errors");
    try w.writeAll(if (e.errors) "true" else "false");
    try key(w, pretty, 3, false, "sha256");
    try w.print("\"{s}\"", .{&e.sha256});
    try newline(w, pretty, 2);
    try w.writeByte('}');
}

/// An object key, after a comma unless it is the first, on its own line
/// at `depth` when pretty.
fn key(w: *Writer, pretty: bool, depth: usize, first: bool, name: []const u8) Writer.Error!void {
    if (!first) try w.writeByte(',');
    try newline(w, pretty, depth);
    try w.print("\"{s}\":", .{name});
    if (pretty) try w.writeByte(' ');
}

fn newline(w: *Writer, pretty: bool, depth: usize) Writer.Error!void {
    if (!pretty) return;
    try w.writeByte('\n');
    try w.splatByteAll(' ', depth * 2);
}

fn writeNumber(w: *Writer, v: anytype) Writer.Error!void {
    if (@TypeOf(v) == f64 and !std.math.isFinite(v)) return w.writeAll("null");
    try w.print("{d}", .{v});
}

/// `s` escaped as in a JSON string, without the quotes.
fn writeInner(w: *Writer, s: []const u8) Writer.Error!void {
    for (s) |ch| switch (ch) {
        '"' => try w.writeAll("\\\""),
        '\\' => try w.writeAll("\\\\"),
        '\n' => try w.writeAll("\\n"),
        '\r' => try w.writeAll("\\r"),
        '\t' => try w.writeAll("\\t"),
        0...0x08, 0x0b, 0x0c, 0x0e...0x1f => try w.print("\\u{x:0>4}", .{ch}),
        else => try w.writeByte(ch),
    };
}

const testing = std.testing;

test "sha256Hex" {
    try testing.expectEqualStrings("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", &sha256Hex("abc"));
    try testing.expectEqualStrings("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", &sha256Hex(""));
}

fn sample(m: *Manifest) !void {
    var path_buf = "forge\\fire.png".*;
    try m.addBytes(.{ .path = &path_buf, .set = "forge", .kind = .card, .format = .png, .card = "fire", .width = 750, .height = 1050, .cards = 1 }, "abc");
    // The manifest keeps its own copy.
    path_buf[0] = 'X';
    try m.add(.{
        .path = "forge-2.jpg",
        .set = "forge",
        .kind = .sheet,
        .format = .jpg,
        .width = 2250,
        .height = 2100,
        .cols = 3,
        .rows = 2,
        .cards = 2,
        .slots = 3,
        .card_width = 750,
        .card_height = 1050,
        .last = "back",
        .ids = &.{ "a\"b", "c", null },
        .errors = true,
        .sha256 = sha256Hex(""),
    });
    try m.addBytes(.{ .path = "forge.pdf", .set = "forge", .kind = .pdf, .format = .pdf, .width = 595.28, .height = 841.89, .cards = 9, .pages = 2, .card_width = 180, .card_height = 252 }, "abc");
}

test "manifest compact JSON" {
    var m: Manifest = .init(testing.allocator);
    defer m.deinit();
    var aw: Writer.Allocating = .init(testing.allocator);
    defer aw.deinit();
    try m.write(&aw.writer, "forge", "1.2.0", .compact);
    try testing.expectEqualStrings("{\"format\":1,\"generator\":\"yoshida 1.2.0\",\"project\":\"forge\",\"files\":[]}", aw.written());
    aw.clearRetainingCapacity();
    try sample(&m);
    try m.write(&aw.writer, "my \"deck\"", "1.2.0-dev+abc", .compact);
    try testing.expectEqualStrings("{\"format\":1,\"generator\":\"yoshida 1.2.0-dev+abc\",\"project\":\"my \\\"deck\\\"\",\"files\":[" ++
        "{\"path\":\"forge/fire.png\",\"set\":\"forge\",\"kind\":\"card\",\"format\":\"png\",\"card\":\"fire\",\"width\":750,\"height\":1050,\"cards\":1,\"errors\":false,\"sha256\":\"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\"}," ++
        "{\"path\":\"forge-2.jpg\",\"set\":\"forge\",\"kind\":\"sheet\",\"format\":\"jpg\",\"width\":2250,\"height\":2100,\"cols\":3,\"rows\":2,\"cards\":2,\"slots\":3,\"card_width\":750,\"card_height\":1050,\"last\":\"back\",\"ids\":[\"a\\\"b\",\"c\",null],\"errors\":true,\"sha256\":\"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\"}," ++
        "{\"path\":\"forge.pdf\",\"set\":\"forge\",\"kind\":\"pdf\",\"format\":\"pdf\",\"width\":595.28,\"height\":841.89,\"cards\":9,\"pages\":2,\"card_width\":180,\"card_height\":252,\"errors\":false,\"sha256\":\"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\"}]}", aw.written());
    // The output is valid JSON.
    const parsed = try std.json.parseFromSlice(std.json.Value, testing.allocator, aw.written(), .{});
    defer parsed.deinit();
    try testing.expectEqual(@as(usize, 3), parsed.value.object.get("files").?.array.items.len);
}

test "manifest pretty JSON" {
    var m: Manifest = .init(testing.allocator);
    defer m.deinit();
    var aw: Writer.Allocating = .init(testing.allocator);
    defer aw.deinit();
    try m.write(&aw.writer, "forge", "1.2.0", .pretty);
    try testing.expectEqualStrings(
        \\{
        \\  "format": 1,
        \\  "generator": "yoshida 1.2.0",
        \\  "project": "forge",
        \\  "files": []
        \\}
        \\
    , aw.written());
    aw.clearRetainingCapacity();
    try m.add(.{ .path = "a/b.png", .set = "a", .kind = .sheet, .format = .png, .cols = 2, .rows = 1, .cards = 1, .slots = 2, .last = "card:x", .ids = &.{ "b", "x" }, .sha256 = sha256Hex("abc") });
    try m.add(.{ .path = "a/c.svg", .set = "a", .kind = .svg, .format = .svg, .card = "c", .sha256 = sha256Hex("") });
    try m.write(&aw.writer, "forge", "1.2.0", .pretty);
    try testing.expectEqualStrings(
        \\{
        \\  "format": 1,
        \\  "generator": "yoshida 1.2.0",
        \\  "project": "forge",
        \\  "files": [
        \\    {
        \\      "path": "a/b.png",
        \\      "set": "a",
        \\      "kind": "sheet",
        \\      "format": "png",
        \\      "cols": 2,
        \\      "rows": 1,
        \\      "cards": 1,
        \\      "slots": 2,
        \\      "last": "card:x",
        \\      "ids": ["b", "x"],
        \\      "errors": false,
        \\      "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        \\    },
        \\    {
        \\      "path": "a/c.svg",
        \\      "set": "a",
        \\      "kind": "svg",
        \\      "format": "svg",
        \\      "card": "c",
        \\      "errors": false,
        \\      "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        \\    }
        \\  ]
        \\}
        \\
    , aw.written());
    const parsed = try std.json.parseFromSlice(std.json.Value, testing.allocator, aw.written(), .{});
    defer parsed.deinit();
    try testing.expectEqualStrings("card:x", parsed.value.object.get("files").?.array.items[0].object.get("last").?.string);
}

test "manifest escapes the version" {
    var m: Manifest = .init(testing.allocator);
    defer m.deinit();
    var aw: Writer.Allocating = .init(testing.allocator);
    defer aw.deinit();
    try m.write(&aw.writer, "p", "1\"\\\n" ++ "\"" ** 300, .compact);
    try testing.expectEqualStrings("{\"format\":1,\"generator\":\"yoshida 1\\\"\\\\\\n" ++ "\\\"" ** 300 ++ "\",\"project\":\"p\",\"files\":[]}", aw.written());
}
