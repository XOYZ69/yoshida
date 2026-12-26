//! Card review for `yoshida check`: reads `qa.json` (written by the editor)
//! and reports the cards that need changes, changed since they were approved
//! or were never reviewed (docs: site/content/docs/qa-review.md).
//!
//! The status of a card is worked out exactly as the editor does it in
//! web/src/lib/qa.ts: an approval holds while the hash of the card's values
//! and of its design files is the one it was given for. The hashes are those
//! of JavaScript text, hence the UTF-16 and number rules below. Both sides
//! are tested with testdata/qa.json; change them together.

const std = @import("std");
const api = @import("api.zig");
const design_mod = @import("design.zig");
const diag = @import("diag.zig");
const json = @import("json.zig");
const lang_mod = @import("lang.zig");
const project = @import("project.zig");
const Allocator = std.mem.Allocator;
const Node = json.Node;
const Writer = std.Io.Writer;

pub const file_name = "qa.json";

pub const Status = enum { unreviewed, approved, needs_changes, stale };

/// A hash as qa.json has it: 14 hex digits.
pub const Hash = [14]u8;

// ------------------------------------------------------------ hashing

/// `hashText`: cyrb53 over UTF-16 code units, for text given in pieces of
/// whole characters.
const Hasher = struct {
    h1: u32 = 0xdeadbeef,
    h2: u32 = 0x41c6ce57,

    fn unit(h: *Hasher, u: u16) void {
        h.h1 = (h.h1 ^ u) *% 2654435761;
        h.h2 = (h.h2 ^ u) *% 1597334677;
    }

    fn update(h: *Hasher, arena: Allocator, s: []const u8) Allocator.Error!void {
        const text = if (std.unicode.utf8ValidateSlice(s)) s else try std.fmt.allocPrint(arena, "{f}", .{std.unicode.fmtUtf8(s)});
        var it = std.unicode.Utf8View.initUnchecked(text).iterator();
        while (it.nextCodepoint()) |cp| {
            if (cp < 0x10000) {
                h.unit(@intCast(cp));
            } else {
                h.unit(@intCast(0xD800 + ((cp - 0x10000) >> 10)));
                h.unit(@intCast(0xDC00 + ((cp - 0x10000) & 0x3FF)));
            }
        }
    }

    fn final(h: Hasher) Hash {
        const a = ((h.h1 ^ (h.h1 >> 16)) *% 2246822507) ^ ((h.h2 ^ (h.h2 >> 13)) *% 3266489909);
        const b = ((h.h2 ^ (h.h2 >> 16)) *% 2246822507) ^ ((a ^ (a >> 13)) *% 3266489909);
        const v = (@as(u64, b & 2097151) << 32) | a;
        var out: Hash = undefined;
        _ = std.fmt.bufPrint(&out, "{x:0>14}", .{v}) catch unreachable;
        return out;
    }
};

fn hashParts(arena: Allocator, parts: []const []const u8) Allocator.Error!Hash {
    var h: Hasher = .{};
    for (parts) |p| try h.update(arena, p);
    return h.final();
}

/// `stableJson`: `JSON.stringify` with the keys of every object sorted.
fn stableJson(arena: Allocator, node: *const Node) Allocator.Error![]const u8 {
    var aw: Writer.Allocating = .init(arena);
    writeStable(arena, &aw.writer, node) catch return error.OutOfMemory;
    return aw.written();
}

fn writeStable(arena: Allocator, w: *Writer, node: *const Node) (Allocator.Error || Writer.Error)!void {
    switch (node.data) {
        .null => try w.writeAll("null"),
        .bool => |b| try w.writeAll(if (b) "true" else "false"),
        .number => |x| try writeJsNumber(w, x),
        .string => |s| try writeJsString(w, s),
        .array => |items| {
            try w.writeByte('[');
            for (items, 0..) |*it, i| {
                if (i > 0) try w.writeByte(',');
                try writeStable(arena, w, it);
            }
            try w.writeByte(']');
        },
        .object => |fields| {
            const sorted = try arena.dupe(Node.Field, fields);
            std.mem.sort(Node.Field, sorted, {}, struct {
                fn lt(_: void, a: Node.Field, b: Node.Field) bool {
                    return lessUtf16(a.key, b.key);
                }
            }.lt);
            try w.writeByte('{');
            for (sorted, 0..) |*f, i| {
                if (i > 0) try w.writeByte(',');
                try writeJsString(w, f.key);
                try w.writeByte(':');
                try writeStable(arena, w, &f.value);
            }
            try w.writeByte('}');
        },
    }
}

/// The order of JavaScript's `sort()`: by UTF-16 code unit. It differs from
/// the order of the bytes only between characters above U+FFFF (written as
/// surrogates, 0xD800 to 0xDFFF) and those from U+E000 to U+FFFF.
fn lessUtf16(a: []const u8, b: []const u8) bool {
    const n = std.mem.indexOfDiff(u8, a, b) orelse return false;
    if (n == a.len or n == b.len) return a.len < b.len;
    // The first byte that differs orders the characters it belongs to; only
    // lead bytes (0xEE, 0xEF against 0xF0 and up) can be the other way round.
    const x = a[n];
    const y = b[n];
    if (x >= 0xF0 and (y == 0xEE or y == 0xEF)) return true;
    if (y >= 0xF0 and (x == 0xEE or x == 0xEF)) return false;
    return x < y;
}

/// A string as `JSON.stringify` writes it.
fn writeJsString(w: *Writer, s: []const u8) Writer.Error!void {
    try w.writeByte('"');
    for (s) |ch| switch (ch) {
        '"' => try w.writeAll("\\\""),
        '\\' => try w.writeAll("\\\\"),
        '\n' => try w.writeAll("\\n"),
        '\r' => try w.writeAll("\\r"),
        '\t' => try w.writeAll("\\t"),
        8 => try w.writeAll("\\b"),
        12 => try w.writeAll("\\f"),
        else => if (ch < 0x20) try w.print("\\u{x:0>4}", .{ch}) else try w.writeByte(ch),
    };
    try w.writeByte('"');
}

/// A number as JavaScript writes it: the shortest digits that read back as
/// the same number, with an exponent from 1e21 and below 1e-6.
fn writeJsNumber(w: *Writer, x: f64) Writer.Error!void {
    if (x == 0) return w.writeByte('0');
    if (x < 0) try w.writeByte('-');
    var buf: [40]u8 = undefined;
    const s = std.fmt.bufPrint(&buf, "{e}", .{@abs(x)}) catch unreachable;
    const e = std.mem.indexOfScalar(u8, s, 'e').?;
    var digits: [24]u8 = undefined;
    var k: usize = 0;
    for (s[0..e]) |ch| if (ch != '.') {
        digits[k] = ch;
        k += 1;
    };
    while (k > 1 and digits[k - 1] == '0') k -= 1;
    const d = digits[0..k];
    // The number of digits before the decimal point.
    const n = (std.fmt.parseInt(i32, s[e + 1 ..], 10) catch unreachable) + 1;
    if (n > 21 or n <= -6) {
        try w.writeByte(d[0]);
        if (k > 1) try w.print(".{s}", .{d[1..]});
        return w.print("e{s}{d}", .{ if (n > 0) "+" else "-", @abs(n - 1) });
    }
    if (n <= 0) {
        try w.writeAll("0.");
        try w.splatByteAll('0', @intCast(-n));
        return w.writeAll(d);
    }
    const point: usize = @intCast(n);
    if (k > point) return w.print("{s}.{s}", .{ d[0..point], d[point..] });
    try w.writeAll(d);
    try w.splatByteAll('0', point - k);
}

// ------------------------------------------------------------ the design

/// `DesignInputs`: what a card's render depends on besides its values.
const Inputs = struct {
    print: Hash,
    /// One of the files reads `card.id`, so the id is part of the card.
    uses_id: bool,
    /// The design and what it includes and imports.
    files: []const []const u8,
};

/// The project's files by the exact path, as the editor holds them.
const Files = struct {
    vfs: project.Vfs,
    names: std.StringHashMapUnmanaged(void) = .empty,

    fn init(arena: Allocator, vfs: project.Vfs) Allocator.Error!Files {
        var f: Files = .{ .vfs = vfs };
        for (try vfs.list(arena)) |n| try f.names.put(arena, n, {});
        return f;
    }

    fn text(f: *const Files, path: []const u8) ?[]const u8 {
        if (!f.names.contains(path)) return null;
        const t = f.vfs.read(path) orelse return null;
        return if (std.mem.startsWith(u8, t, "\xEF\xBB\xBF")) t[3..] else t;
    }
};

const Info = struct {
    normalized: []const u8,
    uses_id: bool,
    includes: []const []const u8,
    imports: []const []const u8,
    has_definitions: bool,
};

fn fileInfo(arena: Allocator, text: []const u8) Allocator.Error!Info {
    var info: Info = .{ .normalized = text, .uses_id = readsCardId(text), .includes = try includesOf(arena, text), .imports = &.{}, .has_definitions = false };
    const root = switch (try json.parse(arena, text)) {
        .ok => |n| n,
        .err => return info,
    };
    info.normalized = try stableJson(arena, &root);
    info.has_definitions = root.get("functions") != null or root.get("fonts") != null;
    if (root.get("import")) |imp| if (imp.data == .array) {
        var list: std.ArrayList([]const u8) = .empty;
        for (imp.data.array) |it| if (it.data == .string) try list.append(arena, it.data.string);
        info.imports = list.items;
    };
    return info;
}

/// `/\bcard\.id\b/`
fn readsCardId(text: []const u8) bool {
    const word = struct {
        fn at(t: []const u8, i: usize) bool {
            return i < t.len and (std.ascii.isAlphanumeric(t[i]) or t[i] == '_');
        }
    }.at;
    var from: usize = 0;
    while (std.mem.indexOfPos(u8, text, from, "card.id")) |i| {
        if (!(i > 0 and word(text, i - 1)) and !word(text, i + "card.id".len)) return true;
        from = i + 1;
    }
    return false;
}

/// `/"include"\s*:\s*"([^"]+)"/g`: the first group of every match.
fn includesOf(arena: Allocator, text: []const u8) Allocator.Error![]const []const u8 {
    var out: std.ArrayList([]const u8) = .empty;
    const spaces = " \t\n\r\x0b\x0c";
    var from: usize = 0;
    while (std.mem.indexOfPos(u8, text, from, "\"include\"")) |i| {
        from = i + 1;
        var rest = std.mem.trimStart(u8, text[i + "\"include\"".len ..], spaces);
        if (!std.mem.startsWith(u8, rest, ":")) continue;
        rest = std.mem.trimStart(u8, rest[1..], spaces);
        if (!std.mem.startsWith(u8, rest, "\"")) continue;
        const end = std.mem.indexOfScalarPos(u8, rest, 1, '"') orelse continue;
        if (end == 1) continue;
        try out.append(arena, rest[1..end]);
        from = text.len - rest.len + end + 1;
    }
    return out.items;
}

/// `designFingerprint`
fn designInputs(arena: Allocator, files: *const Files, design_path: []const u8) Allocator.Error!Inputs {
    const Walk = struct {
        arena: Allocator,
        files: *const Files,
        seen: std.StringArrayHashMapUnmanaged(void) = .empty,
        parts: std.ArrayList([]const u8) = .empty,
        uses_id: bool = false,

        fn part(s: *@This(), text: []const u8) Allocator.Error!void {
            if (s.parts.items.len > 0) try s.parts.append(s.arena, "\x00");
            try s.parts.append(s.arena, text);
        }

        fn visit(s: *@This(), path: []const u8) Allocator.Error!void {
            if ((try s.seen.getOrPut(s.arena, path)).found_existing) return;
            try s.part(path);
            const text = s.files.text(path) orelse return s.part("\x00missing");
            const info = try fileInfo(s.arena, text);
            try s.part(info.normalized);
            if (info.uses_id) s.uses_id = true;
            for (info.includes) |inc| try s.visit(inc);
            // Definitions files count only when they bring functions or fonts.
            for (info.imports) |p| {
                if (s.seen.contains(p)) continue;
                const t = s.files.text(p) orelse continue;
                if ((try fileInfo(s.arena, t)).has_definitions) try s.visit(p);
            }
        }
    };
    var walk: Walk = .{ .arena = arena, .files = files };
    try walk.visit(design_path);
    return .{ .print = try hashParts(arena, walk.parts.items), .uses_id = walk.uses_id, .files = walk.seen.keys() };
}

// ------------------------------------------------------------ the cards

/// A card as the review sees it: its hash, and its hash without the id,
/// which finds the review of a renamed card.
const CardHash = struct { hash: Hash, content: Hash };

/// The cards of one set in one language, under their key in qa.json.
const Reviewed = struct {
    set: *const project.Set,
    /// "" for the source language.
    lang: []const u8 = "",
    key: []const u8,
    cards: []const CardHash,
};

/// `cardHash` and `contentHash`
fn hashCard(arena: Allocator, set: *const project.Set, card: *const project.Card, print: Hash, uses_id: bool, lang: []const u8) Allocator.Error!CardHash {
    // The values as the editor gets them from the core, then read and
    // written again as it does.
    var aw: Writer.Allocating = .init(arena);
    api.writeValues(&aw.writer, set.design, card) catch return error.OutOfMemory;
    const values = switch (try json.parse(arena, aw.written())) {
        .ok => |n| try stableJson(arena, &n),
        .err => aw.written(),
    };
    var h: Hasher = .{};
    try h.update(arena, &print);
    if (lang.len > 0) {
        try h.update(arena, "\x00lang:");
        try h.update(arena, lang);
    }
    try h.update(arena, "\x00[");
    var content = h;
    try content.update(arena, values);
    try content.update(arena, "]");
    if (!uses_id) return .{ .hash = content.final(), .content = content.final() };
    var id: Writer.Allocating = .init(arena);
    writeJsString(&id.writer, card.id) catch return error.OutOfMemory;
    try h.update(arena, id.written());
    try h.update(arena, ",");
    try h.update(arena, values);
    try h.update(arena, "]");
    return .{ .hash = h.final(), .content = content.final() };
}

/// `langPrint`
fn langPrint(arena: Allocator, inputs: *const Inputs, strings: ?*const Node, cards_file: []const u8, id: []const u8) Allocator.Error!Hash {
    const own = field(field(field(strings, "cards"), cards_file), id);
    const designs = field(strings, "designs");
    var used: std.ArrayList(Node.Field) = .empty;
    for (inputs.files) |f| if (field(designs, f)) |v| try used.append(arena, .{ .key = f, .key_pos = 0, .value = v.* });
    return hashParts(arena, &.{
        &inputs.print,
        "\x00strings:",
        if (own) |o| try stableJson(arena, o) else "null",
        "\x00",
        try stableJson(arena, &.{ .pos = 0, .data = .{ .object = used.items } }),
    });
}

fn field(n: ?*const Node, key: []const u8) ?*const Node {
    return (n orelse return null).get(key);
}

/// Every set in the source language, then in each target language: `qaSets`
/// and `qaLangSets`.
fn reviewedSets(arena: Allocator, files: *const Files, proj: *const project.Project) Allocator.Error![]const Reviewed {
    var out: std.ArrayList(Reviewed) = .empty;
    const inputs = try arena.alloc(Inputs, proj.sets.len);
    // Values are hashed and forgotten card by card.
    var scratch_state = std.heap.ArenaAllocator.init(arena);
    defer scratch_state.deinit();
    const scratch = scratch_state.allocator();
    for (proj.sets, inputs, 0..) |*s, *in, si| {
        in.* = for (proj.sets[0..si], inputs[0..si]) |*o, done| {
            if (std.mem.eql(u8, o.design_path, s.design_path)) break done;
        } else try designInputs(arena, files, s.design_path);
        const list = try arena.alloc(CardHash, s.cards.len);
        for (s.cards, list) |*c, *h| {
            h.* = try hashCard(scratch, s, c, in.print, in.uses_id, "");
            _ = scratch_state.reset(.retain_capacity);
        }
        try out.append(arena, .{ .set = s, .key = s.cards_path orelse s.name, .cards = list });
    }
    const langs = proj.languages orelse return out.items;
    if (!lang_mod.validCode(langs.source)) return out.items;
    for (langs.targets) |code| {
        if (!lang_mod.validCode(code) or std.mem.eql(u8, code, langs.source)) continue;
        var strings: ?Node = null;
        if (files.text(try lang_mod.stringsPath(arena, code))) |t| switch (try json.parse(arena, t)) {
            .ok => |n| strings = n,
            .err => {},
        };
        for (proj.sets, inputs) |*s, *in| {
            const list = try arena.alloc(CardHash, s.cards.len);
            for (s.cards, list) |*c, *h| {
                const print = try langPrint(scratch, in, if (strings) |*n| n else null, s.cards_path orelse s.design_path, c.id);
                h.* = try hashCard(scratch, s, c, print, in.uses_id, code);
                _ = scratch_state.reset(.retain_capacity);
            }
            try out.append(arena, .{ .set = s, .lang = code, .key = try std.fmt.allocPrint(arena, "{s}#{s}", .{ s.cards_path orelse s.name, code }), .cards = list });
        }
    }
    return out.items;
}

// ------------------------------------------------------------ qa.json

/// What is recorded about a card.
const Entry = struct {
    mark: ?Status,
    hash: []const u8,
    content: ?[]const u8,
    /// The texts of the comments that are not resolved.
    open: []const []const u8,
    /// Where it is in qa.json.
    pos: u32,

    /// `statusOf`, without the look: the editor records none.
    fn status(e: ?*const Entry, hash: Hash) Status {
        const x = e orelse return .unreviewed;
        if (x.open.len > 0) return .needs_changes;
        const mark = x.mark orelse return .unreviewed;
        if (mark == .needs_changes) return mark;
        return if (std.mem.eql(u8, x.hash, &hash)) .approved else .stale;
    }
};

const ById = std.StringArrayHashMapUnmanaged(Entry);
/// Entries by set key and card id, in the order JavaScript walks them.
const Doc = std.StringArrayHashMapUnmanaged(ById);

fn str(n: ?*const Node) ?[]const u8 {
    const x = n orelse return null;
    return if (x.data == .string and x.data.string.len > 0) x.data.string else null;
}

/// The fields of an object as JavaScript walks them: keys that are array
/// indexes first, by number, then the rest as written.
fn walkOrder(arena: Allocator, n: ?*const Node) Allocator.Error![]const Node.Field {
    const x = n orelse return &.{};
    if (x.data != .object) return &.{};
    const out = try arena.dupe(Node.Field, x.data.object);
    const index = struct {
        fn of(key: []const u8) u64 {
            const none = std.math.maxInt(u32);
            if (key.len == 0 or key.len > 10 or (key[0] == '0' and key.len > 1)) return none;
            for (key) |ch| if (!std.ascii.isDigit(ch)) return none;
            return @min(std.fmt.parseInt(u64, key, 10) catch none, none);
        }
    }.of;
    std.mem.sort(Node.Field, out, {}, struct {
        fn lt(_: void, a: Node.Field, b: Node.Field) bool {
            return index(a.key) < index(b.key);
        }
    }.lt);
    return out;
}

/// `parseQa`: bad entries are dropped, a format 1 note is the first comment.
fn parseDoc(arena: Allocator, root: *const Node) Allocator.Error!Doc {
    var doc: Doc = .empty;
    for (try walkOrder(arena, root.get("cards"))) |s| {
        var by_id: ById = .empty;
        for (try walkOrder(arena, &s.value)) |c| {
            const n = &c.value;
            if (n.data != .object) continue;
            const status = str(n.get("status")) orelse "";
            const mark: ?Status = if (std.mem.eql(u8, status, "approved")) .approved else if (std.mem.eql(u8, status, "needs-changes")) .needs_changes else null;
            var ids: std.ArrayList([]const u8) = .empty;
            var open: std.ArrayList([]const u8) = .empty;
            if (str(n.get("note"))) |t| {
                try ids.append(arena, "c1");
                try open.append(arena, t);
            }
            if (n.get("comments")) |list| if (list.data == .array) {
                next: for (list.data.array) |*k| {
                    const t = str(k.get("text")) orelse continue;
                    const id = str(k.get("id")) orelse try std.fmt.allocPrint(arena, "c{d}", .{ids.items.len + 1});
                    for (ids.items) |o| if (std.mem.eql(u8, o, id)) continue :next;
                    try ids.append(arena, id);
                    const resolved = if (k.get("resolved")) |r| r.data == .bool and r.data.bool else false;
                    if (!resolved) try open.append(arena, t);
                }
            };
            if (mark == null and ids.items.len == 0) continue;
            try by_id.put(arena, c.key, .{
                .mark = mark,
                .hash = str(n.get("hash")) orelse "",
                .content = str(n.get("content")),
                .open = open.items,
                .pos = n.pos,
            });
        }
        if (by_id.count() > 0) try doc.put(arena, s.key, by_id);
    }
    return doc;
}

/// `reconcileQa`: a review whose card is gone goes to the card without one
/// that has the same content (a renamed or moved card).
fn reconcile(arena: Allocator, doc: *Doc, sets: []const Reviewed) Allocator.Error!void {
    var live: std.StringHashMapUnmanaged(std.StringHashMapUnmanaged(void)) = .empty;
    for (sets) |s| {
        var ids: std.StringHashMapUnmanaged(void) = .empty;
        for (s.set.cards) |c| try ids.put(arena, c.id, {});
        try live.put(arena, s.key, ids);
    }
    const Orphan = struct { key: []const u8, id: []const u8, entry: Entry };
    var orphans: std.ArrayList(Orphan) = .empty;
    for (doc.keys(), doc.values()) |key, by_id| {
        const ids = live.get(key);
        for (by_id.keys(), by_id.values()) |id, e| {
            if (if (ids) |l| l.contains(id) else false) continue;
            try orphans.append(arena, .{ .key = key, .id = id, .entry = e });
        }
    }
    if (orphans.items.len == 0) return;
    for (sets) |s| for (s.set.cards, s.cards) |c, h| {
        if (doc.get(s.key)) |by_id| if (by_id.contains(c.id)) continue;
        const i = for (orphans.items, 0..) |o, i| {
            if (std.mem.eql(u8, o.entry.content orelse o.entry.hash, &h.content)) break i;
        } else continue;
        const o = orphans.orderedRemove(i);
        _ = doc.getPtr(o.key).?.orderedRemove(o.id);
        const by_id = try doc.getOrPutValue(arena, s.key, .empty);
        try by_id.value_ptr.put(arena, c.id, o.entry);
    };
}

// ------------------------------------------------------------ yoshida check

pub const Options = struct {
    set: ?[]const u8 = null,
    card: ?[]const u8 = null,
    /// Only the reviews in this language; null for all of them.
    lang: ?[]const u8 = null,
};

/// More changed or unreviewed cards than this are told in one line.
const max_lines = 5;
/// Sets named in that line.
const max_named = 8;

/// The cards of one status, told one by one or, when they are many, counted.
const Group = struct {
    code: u16,
    /// After "card x: ", and after "12 cards ".
    one: []const u8,
    many: []const u8,
    first: std.ArrayList(diag.Diagnostic) = .empty,
    total: usize = 0,
    sets: std.ArrayList(struct { name: []const u8, lang: []const u8, n: usize }) = .empty,

    fn add(g: *Group, arena: Allocator, r: *const Reviewed, d: diag.Diagnostic) Allocator.Error!void {
        g.total += 1;
        if (g.first.items.len < max_lines) try g.first.append(arena, d);
        const n = g.sets.items.len;
        if (n > 0 and std.mem.eql(u8, g.sets.items[n - 1].name, r.set.name) and std.mem.eql(u8, g.sets.items[n - 1].lang, r.lang)) {
            g.sets.items[n - 1].n += 1;
        } else try g.sets.append(arena, .{ .name = r.set.name, .lang = r.lang, .n = 1 });
    }

    fn report(g: *const Group, arena: Allocator, diags: *diag.List) Allocator.Error!void {
        if (g.total <= max_lines) {
            for (g.first.items) |d| try diags.add(d);
            return;
        }
        var aw: Writer.Allocating = .init(arena);
        g.summary(&aw.writer) catch return error.OutOfMemory;
        try diags.add(.{ .severity = .warning, .code = g.code, .file = file_name, .path = "", .message = aw.written() });
    }

    fn summary(g: *const Group, w: *Writer) Writer.Error!void {
        try w.print("{d} cards {s}: ", .{ g.total, g.many });
        for (g.sets.items[0..@min(max_named, g.sets.items.len)], 0..) |s, i| {
            if (i > 0) try w.writeAll(", ");
            try w.print("{d} in set {s}", .{ s.n, s.name });
            if (s.lang.len > 0) try w.print(" ({s})", .{s.lang});
        }
        if (g.sets.items.len > max_named) try w.print(" and more in {d} other set(s)", .{g.sets.items.len - max_named});
    }
};

/// Reports the review state of the project's cards [6001, 6002, 6003]:
/// nothing without a qa.json. `proj` is the project in its source language.
/// A target language counts once it has a review.
pub fn check(arena: Allocator, vfs: project.Vfs, proj: *const project.Project, diags: *diag.List, opts: Options) Allocator.Error!void {
    const files = try Files.init(arena, vfs);
    const qa_text = files.text(file_name) orelse return;
    const src: diag.Source = .{ .file = file_name, .text = qa_text };
    const root = (try design_mod.parseJson(arena, diags, src)) orelse return;
    if (root.get("format")) |f| if (f.data != .number or (f.data.number != 1 and f.data.number != 2)) {
        return diags.at(.err, 1105, src, f.pos, "/format", "unsupported format version", "this version of yoshida reads \"format\": 1 and 2 in qa.json");
    };
    var doc = try parseDoc(arena, &root);
    const sets = try reviewedSets(arena, &files, proj);
    try reconcile(arena, &doc, sets);
    var stale: Group = .{ .code = 6002, .one = "changed since it was approved", .many = "changed since they were approved" };
    var unreviewed: Group = .{ .code = 6003, .one = "not reviewed", .many = "are not reviewed" };
    const source_lang = if (proj.languages) |l| l.source else "";
    for (sets) |*r| {
        if (opts.set) |s| if (!std.mem.eql(u8, s, r.set.name)) continue;
        if (opts.lang) |l| if (!std.mem.eql(u8, l, if (r.lang.len > 0) r.lang else source_lang)) continue;
        const by_id = doc.getPtr(r.key);
        if (r.lang.len > 0 and !languageHasReviews(&doc, sets, r.lang)) continue;
        const in_lang = if (r.lang.len > 0) try std.fmt.allocPrint(arena, "in '{s}': ", .{r.lang}) else "";
        for (r.set.cards, r.cards) |*c, h| {
            if (opts.card) |id| if (!std.mem.eql(u8, id, c.id)) continue;
            const entry = if (by_id) |b| b.getPtr(c.id) else null;
            switch (Entry.status(entry, h.hash)) {
                .approved => {},
                .needs_changes => {
                    var d = try entryDiag(arena, &src, &root, entry.?, c.id);
                    d.severity = .err;
                    d.code = 6001;
                    d.message = try std.fmt.allocPrint(arena, "{s}needs changes{s}", .{ in_lang, try commentList(arena, entry.?.open) });
                    try diags.add(d);
                },
                .stale => {
                    var d = try entryDiag(arena, &src, &root, entry.?, c.id);
                    d.code = stale.code;
                    d.message = try std.mem.concat(arena, u8, &.{ in_lang, stale.one });
                    try stale.add(arena, r, d);
                },
                .unreviewed => {
                    const file = r.set.cards_path orelse r.set.design_path;
                    var d: diag.Diagnostic = .{ .severity = .warning, .code = unreviewed.code, .file = file, .path = "", .card = c.id, .message = try std.mem.concat(arena, u8, &.{ in_lang, unreviewed.one }) };
                    if (r.set.cards_path != null) if (vfs.read(file)) |t| {
                        const lc = json.lineCol(t, c.pos);
                        d.line = lc.line;
                        d.col = lc.col;
                    };
                    try unreviewed.add(arena, r, d);
                },
            }
        }
    }
    try stale.report(arena, diags);
    try unreviewed.report(arena, diags);
}

fn languageHasReviews(doc: *const Doc, sets: []const Reviewed, lang: []const u8) bool {
    for (sets) |*r| if (std.mem.eql(u8, r.lang, lang)) if (doc.get(r.key)) |by_id| if (by_id.count() > 0) return true;
    return false;
}

/// A warning at the entry of a card in qa.json.
fn entryDiag(arena: Allocator, src: *const diag.Source, root: *const Node, e: *const Entry, id: []const u8) Allocator.Error!diag.Diagnostic {
    const lc = json.lineCol(src.text, e.pos);
    return .{ .severity = .warning, .code = 0, .file = src.file, .path = try json.pointerTo(arena, root, e.pos), .line = lc.line, .col = lc.col, .card = id, .message = "" };
}

/// `: "fix the title", "wrong icon" and 2 more`, on one line; "" without comments.
fn commentList(arena: Allocator, open: []const []const u8) Allocator.Error![]const u8 {
    if (open.len == 0) return "";
    var out: std.ArrayList(u8) = .empty;
    for (open[0..@min(open.len, 3)], 0..) |t, i| {
        try out.appendSlice(arena, if (i == 0) ": \"" else ", \"");
        var end = @min(t.len, 80);
        // Not in the middle of a character.
        while (end < t.len and end > 0 and t[end] & 0xC0 == 0x80) end -= 1;
        for (t[0..end]) |ch| try out.append(arena, if (ch < 0x20) ' ' else ch);
        try out.appendSlice(arena, if (end < t.len) "...\"" else "\"");
    }
    if (open.len > 3) try out.print(arena, " and {d} more", .{open.len - 3});
    return out.items;
}

// ------------------------------------------------------------------ tests

const testing = std.testing;

// testdata/qa.json: projects as files, with the hashes and statuses the
// editor's code (web/src/lib/qa.ts) gives; web/tests/qa-core.mjs checks
// that it still does, and writes the file.
test "hashes and statuses are the editor's" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const root = (try json.parse(a, @embedFile("testdata/qa.json"))).ok;
    for (root.get("cases").?.data.array) |*case| {
        errdefer std.debug.print("case: {s}\n", .{case.get("name").?.data.string});
        var mem = project.MemFs.init(testing.allocator);
        defer mem.deinit();
        for (case.get("files").?.data.object) |f| try mem.put(f.key, f.value.data.string);
        var diags = diag.List.init(a);
        const proj = try project.load(a, mem.vfs(), &diags);
        const files = try Files.init(a, mem.vfs());
        const sets = try reviewedSets(a, &files, &proj);
        var doc: Doc = .empty;
        if (files.text(file_name)) |t| switch (try json.parse(a, t)) {
            .ok => |n| doc = try parseDoc(a, &n),
            .err => {},
        };
        try reconcile(a, &doc, sets);
        const want = case.get("sets").?.data.array;
        try testing.expectEqual(want.len, sets.len);
        for (want, sets) |*w, r| {
            try testing.expectEqualStrings(w.get("key").?.data.string, r.key);
            const cards = w.get("cards").?.data.array;
            try testing.expectEqual(cards.len, r.cards.len);
            for (cards, r.set.cards, r.cards) |*wc, c, h| {
                errdefer std.debug.print("card: {s} {s}\n", .{ r.key, c.id });
                try testing.expectEqualStrings(wc.get("id").?.data.string, c.id);
                try testing.expectEqualStrings(wc.get("hash").?.data.string, &h.hash);
                try testing.expectEqualStrings(wc.get("content").?.data.string, &h.content);
                const by_id = doc.getPtr(r.key);
                const status = Entry.status(if (by_id) |b| b.getPtr(c.id) else null, h.hash);
                const name = if (status == .needs_changes) "needs-changes" else @tagName(status);
                try testing.expectEqualStrings(wc.get("status").?.data.string, name);
            }
        }
    }
}

test "numbers are written as JavaScript writes them" {
    const cases = [_]struct { f64, []const u8 }{
        .{ 0, "0" },                        .{ -0.0, "0" },                .{ 5, "5" },                                     .{ -2.5, "-2.5" },     .{ 100, "100" },
        .{ 0.1, "0.1" },                    .{ 0.000001, "0.000001" },     .{ 1.5e-7, "1.5e-7" },                           .{ 1e21, "1e+21" },    .{ 1.25e25, "1.25e+25" },
        .{ 1e20, "100000000000000000000" }, .{ 123456.789, "123456.789" }, .{ 0.30000000000000004, "0.30000000000000004" }, .{ 5e-324, "5e-324" },
    };
    for (cases) |c| {
        var buf: [64]u8 = undefined;
        var w: Writer = .fixed(&buf);
        try writeJsNumber(&w, c[0]);
        try testing.expectEqualStrings(c[1], w.buffered());
    }
}

test "check tells few cards one by one and counts many" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = project.MemFs.init(testing.allocator);
    defer mem.deinit();
    try mem.put("d.design.json", "{\"format\":1,\"name\":\"d\",\"canvas\":{\"width\":10,\"height\":10},\"layers\":[]}");
    try mem.put("a.cards.json", "{\"format\":1,\"design\":\"d.design.json\",\"cards\":[{\"id\":\"1\"},\n{\"id\":\"2\"},{\"id\":\"3\"},{\"id\":\"4\"}]}");
    const run = struct {
        fn f(al: Allocator, m: *project.MemFs, opts: Options) !diag.List {
            var load = diag.List.init(al);
            const proj = try project.load(al, m.vfs(), &load);
            try testing.expectEqual(@as(usize, 0), load.errorCount());
            var diags = diag.List.init(al);
            try check(al, m.vfs(), &proj, &diags, opts);
            return diags;
        }
    }.f;
    // Without the file there is no review.
    try testing.expectEqual(@as(usize, 0), (try run(a, &mem, .{})).items.items.len);
    try mem.put("qa.json",
        \\{ "format": 2, "cards": { "a.cards.json": {
        \\  "1": { "hash": "x", "comments": [{ "id": "c1", "text": "fix\nthis" }, { "id": "c2", "text": "done", "resolved": true }] },
        \\  "3": { "status": "approved", "hash": "x" },
        \\  "4": { "status": "needs-changes", "hash": "x" } } } }
    );
    const few = (try run(a, &mem, .{})).items.items;
    try testing.expectEqual(@as(usize, 4), few.len);
    try testing.expect(few[0].severity == .err and few[0].code == 6001 and few[0].line == 2);
    try testing.expectEqualStrings("needs changes: \"fix this\"", few[0].message);
    try testing.expectEqualStrings("/cards/a.cards.json/1", few[0].path);
    try testing.expectEqualStrings("needs changes", few[1].message);
    try testing.expect(few[2].severity == .warning and few[2].code == 6002 and std.mem.eql(u8, few[2].card.?, "3"));
    try testing.expect(few[3].severity == .warning and few[3].code == 6003 and few[3].line == 2);
    try testing.expectEqualStrings("a.cards.json", few[3].file);
    try testing.expectEqual(@as(usize, 1), (try run(a, &mem, .{ .card = "2" })).items.items.len);
    try testing.expectEqual(@as(usize, 0), (try run(a, &mem, .{ .set = "b" })).items.items.len);

    var cards: std.ArrayList(u8) = .empty;
    try cards.appendSlice(a, "{\"format\":1,\"design\":\"d.design.json\",\"cards\":[{\"id\":\"x0\"}");
    for (1..30) |i| try cards.print(a, ",{{\"id\":\"x{d}\"}}", .{i});
    try cards.appendSlice(a, "]}");
    try mem.put("b.cards.json", cards.items);
    const many = (try run(a, &mem, .{})).items.items;
    try testing.expectEqual(@as(usize, 4), many.len);
    try testing.expectEqualStrings("31 cards are not reviewed: 1 in set a, 30 in set b", many[3].message);

    // What the core cannot read is an error, not an empty review.
    try mem.put("qa.json", "<<<<<<< HEAD\n{}");
    try testing.expectEqual(@as(u16, 1001), (try run(a, &mem, .{})).items.items[0].code);
    try mem.put("qa.json", "{\"format\":3}");
    try testing.expectEqual(@as(u16, 1105), (try run(a, &mem, .{})).items.items[0].code);
}
