//! Names of the files a render writes. Without a template they are
//! `<set>/<card id>.<ext>`, `<set>.pdf` and `<set>.<ext>` (`<set>-<n>.<ext>`)
//! for sheets. A template (`output_name` in yoshida.json, for the project or
//! one set, or `--name`) names them instead, for example
//! `{set}_{id}_{lang}`; "/" makes folders.
//!
//! Placeholders: {project}, {set}, {set_title}, {design}, {id}, {n} (the
//! card's number in the set, padded with zeros), {lang}, and any text,
//! number, bool or enum param of the design. What an empty one leaves
//! behind goes too: `{set}_{id}_{lang}` of a project without languages is
//! `forge_fire`. A PDF or a sheet has no card, so {id}, {n} and the params
//! are empty for it.
//!
//! A name can not leave the output folder: values lose "/" and the
//! characters file systems refuse, and names Windows reserves (con, nul,
//! com1, ...) get a "_". Two files of the same name are found with `Taken`.
//! The CLI, the server and the editor (through the WASM module) all use this.

const std = @import("std");
const value = @import("value.zig");
const diag = @import("diag.zig");
const project = @import("project.zig");
const design = @import("design.zig");
const text_fns = @import("builtins/text.zig");
const Allocator = std.mem.Allocator;
const Value = value.Value;

const Builtin = enum { project, set, set_title, design, id, n, lang };

/// Longest file or folder name in bytes, without the extension: params can
/// be whole paragraphs, and file systems end at 255.
const max_part = 150;

const Part = union(enum) { literal: []const u8, name: []const u8 };

/// The literals and placeholders of a template that `problem` accepts.
const Parts = struct {
    rest: []const u8,

    fn next(p: *Parts) ?Part {
        if (p.rest.len == 0) return null;
        if (p.rest[0] == '{') {
            const end = std.mem.indexOfScalar(u8, p.rest, '}') orelse p.rest.len - 1;
            defer p.rest = p.rest[end + 1 ..];
            return .{ .name = p.rest[1..@max(1, end)] };
        }
        const end = std.mem.indexOfScalar(u8, p.rest, '{') orelse p.rest.len;
        defer p.rest = p.rest[end..];
        return .{ .literal = p.rest[0..end] };
    }
};

pub const Problem = struct { message: []const u8, hint: ?[]const u8 = null };

/// Why `text` is not a template for the files of `sets`, or null when it is.
pub fn problem(arena: Allocator, text: []const u8, sets: []const project.Set) Allocator.Error!?Problem {
    if (std.mem.trim(u8, text, " ").len == 0) return .{ .message = "the file name is empty", .hint = "e.g. \"{set}_{id}\"" };
    if (text[0] == '/' or std.mem.indexOfScalar(u8, text, '\\') != null) return .{ .message = "the file name must be a path inside the output folder", .hint = "folders are written as \"{set}/{id}\"" };
    var segs = std.mem.splitScalar(u8, text, '/');
    while (segs.next()) |s| if (std.mem.eql(u8, s, "..")) return .{ .message = "the file name must stay inside the output folder: no \"..\"" };
    var rest = text;
    while (std.mem.indexOfAny(u8, rest, "{}")) |at| {
        if (rest[at] == '}') return .{ .message = "the file name has a '}' without its '{'" };
        const end = std.mem.indexOfAnyPos(u8, rest, at + 1, "{}") orelse rest.len;
        if (end == rest.len or rest[end] == '{') return .{ .message = "the file name has a '{' without its '}'" };
        if (try nameProblem(arena, rest[at + 1 .. end], sets)) |p| return p;
        rest = rest[end + 1 ..];
    }
    return null;
}

fn nameProblem(arena: Allocator, name: []const u8, sets: []const project.Set) Allocator.Error!?Problem {
    if (std.meta.stringToEnum(Builtin, name) != null) return null;
    var wrong_kind: ?design.ParamKind = null;
    for (sets) |*s| if (s.design.findParam(name)) |i| {
        const kind = s.design.params[i].kind;
        if (usable(kind)) return null;
        wrong_kind = kind;
    };
    // A design with errors may not list its params.
    for (sets) |*s| if (!s.design.ok) return null;
    if (wrong_kind) |k| return .{ .message = try std.fmt.allocPrint(arena, "'{{{s}}}' is a param of type {s}; a file name can use text, numbers, bools and enums", .{ name, @tagName(k) }) };
    var known: std.ArrayList([]const u8) = .empty;
    for (std.meta.fieldNames(Builtin)) |f| try known.append(arena, f);
    for (sets) |*s| for (s.design.params) |p| if (usable(p.kind)) try known.append(arena, p.name);
    return .{
        .message = try std.fmt.allocPrint(arena, "unknown placeholder '{{{s}}}' in the file name", .{name}),
        .hint = diag.suggest(arena, name, known.items) orelse "use {project}, {set}, {set_title}, {design}, {id}, {n}, {lang} or a param of the design",
    };
}

fn usable(k: design.ParamKind) bool {
    return switch (k) {
        .list, .color, .image => false,
        else => true,
    };
}

/// The names of a project's files.
pub const Names = struct {
    proj: *const project.Project,
    /// `--name`: replaces every template of the project.
    override: ?[]const u8 = null,
    /// The language asked for (`--lang`). Files go into a folder of that
    /// name, so languages do not overwrite each other, unless the template
    /// has {lang}.
    folder: ?[]const u8 = null,

    /// The template of a set's files; null: the default names.
    pub fn template(n: Names, set: *const project.Set) ?[]const u8 {
        return n.override orelse set.output_name orelse n.proj.output_name;
    }

    /// The path of card `index`'s file below the output folder.
    pub fn card(n: Names, arena: Allocator, set: *const project.Set, index: usize, ext: []const u8) Allocator.Error![]const u8 {
        const id = set.cards[index].id;
        const t = n.template(set) orelse return n.inFolder(arena, null, try std.fmt.allocPrint(arena, "{s}/{s}.{s}", .{ try plainSet(arena, set.name), id, ext }));
        const stem = try n.expand(arena, t, set, index);
        return n.inFolder(arena, t, try std.fmt.allocPrint(arena, "{s}.{s}", .{ stem, ext }));
    }

    /// The path, without the extension, of a file with many cards of the
    /// set: its PDF, or its sheets (which add `-<n>`). A template without
    /// {set} or {set_title} keeps the set's name, or every set would get
    /// the same file.
    pub fn whole(n: Names, arena: Allocator, set: *const project.Set) Allocator.Error![]const u8 {
        const t = n.template(set) orelse return n.inFolder(arena, null, try plainSet(arena, set.name));
        if (!has(t, "set") and !has(t, "set_title")) return n.inFolder(arena, null, try plainSet(arena, set.name));
        return n.inFolder(arena, t, try n.expand(arena, t, set, null));
    }

    fn inFolder(n: Names, arena: Allocator, t: ?[]const u8, path: []const u8) Allocator.Error![]const u8 {
        const f = n.folder orelse return path;
        if (t) |x| if (has(x, "lang")) return path;
        return std.fmt.allocPrint(arena, "{s}/{s}", .{ f, path });
    }

    fn expand(n: Names, arena: Allocator, t: []const u8, set: *const project.Set, index: ?usize) Allocator.Error![]const u8 {
        var out: std.ArrayList(u8) = .empty;
        var seg: std.ArrayList(u8) = .empty;
        // The last bytes of `seg` that are a separator of the template.
        var sep_end = false;
        // An empty value began the segment: the separator after it goes.
        var skip_sep = false;
        var parts: Parts = .{ .rest = t };
        while (parts.next()) |part| switch (part) {
            .literal => |lit| for (lit) |ch| {
                if (ch == '/') {
                    try endPart(arena, &out, &seg);
                    sep_end = false;
                    skip_sep = false;
                    continue;
                }
                const is_sep = std.mem.indexOfScalar(u8, "_-. ", ch) != null;
                if (is_sep and skip_sep) continue;
                skip_sep = false;
                sep_end = is_sep;
                try seg.append(arena, safeByte(ch));
            },
            .name => |name| {
                const before = seg.items.len;
                try n.appendValue(arena, &seg, name, set, index);
                if (seg.items.len > before) {
                    sep_end = false;
                    skip_sep = false;
                } else if (before == 0) {
                    skip_sep = true;
                } else if (sep_end) {
                    _ = seg.pop();
                    sep_end = false;
                }
            },
        };
        const folders = out.items.len;
        try endPart(arena, &out, &seg);
        // Nothing left for the file itself: a set's file is named like the
        // folder it would have been in, a card's by its id.
        if (out.items.len == folders) {
            if (index) |i| {
                try seg.appendSlice(arena, set.cards[i].id);
            } else if (folders == 0) try appendSafe(arena, &seg, set.name);
            try endPart(arena, &out, &seg);
        }
        return if (out.items.len > 0) out.items else "cards";
    }

    fn appendValue(n: Names, arena: Allocator, seg: *std.ArrayList(u8), name: []const u8, set: *const project.Set, index: ?usize) Allocator.Error!void {
        if (std.meta.stringToEnum(Builtin, name)) |b| switch (b) {
            .project => try appendSafe(arena, seg, n.proj.name),
            .set => try appendSafe(arena, seg, set.name),
            .set_title => try appendSafe(arena, seg, set.title orelse set.name),
            .design => try appendSafe(arena, seg, set.design.name),
            .lang => try appendSafe(arena, seg, set.lang),
            .id => if (index) |i| try appendSafe(arena, seg, set.cards[i].id),
            .n => if (index) |i| {
                const width = std.fmt.count("{d}", .{set.cards.len});
                const text = try std.fmt.allocPrint(arena, "{d}", .{i + 1});
                try seg.appendNTimes(arena, '0', width -| text.len);
                try seg.appendSlice(arena, text);
            },
        } else {
            const c = &set.cards[index orelse return];
            const pi = set.design.findParam(name) orelse return;
            const v = (if (pi < c.values.len) c.values[pi] else null) orelse set.design.params[pi].default orelse return;
            switch (v) {
                .text => |s| try appendSafe(arena, seg, s),
                .bool => |x| try seg.appendSlice(arena, if (x) "true" else "false"),
                .number => |x| {
                    var aw: std.Io.Writer.Allocating = .init(arena);
                    value.writeNumber(&aw.writer, x) catch return error.OutOfMemory;
                    try seg.appendSlice(arena, aw.written());
                },
                else => {},
            }
        }
    }
};

/// Whether the template has the placeholder `name`.
pub fn has(t: []const u8, name: []const u8) bool {
    var parts: Parts = .{ .rest = t };
    while (parts.next()) |p| if (p == .name and std.mem.eql(u8, p.name, name)) return true;
    return false;
}

fn safeByte(ch: u8) u8 {
    return if (ch < 0x20 or ch == 0x7f or std.mem.indexOfScalar(u8, "/\\:*?\"<>|", ch) != null) '-' else ch;
}

fn appendSafe(arena: Allocator, seg: *std.ArrayList(u8), text: []const u8) Allocator.Error!void {
    for (std.mem.trim(u8, text, " \t\r\n")) |ch| try seg.append(arena, safeByte(ch));
}

/// Adds the folder or file name in `seg` to `out`, made one every file
/// system takes; nothing when it is empty.
fn endPart(arena: Allocator, out: *std.ArrayList(u8), seg: *std.ArrayList(u8)) Allocator.Error!void {
    defer seg.clearRetainingCapacity();
    var s: []const u8 = std.mem.trimStart(u8, seg.items, " ");
    if (s.len > max_part) {
        var end: usize = max_part;
        while (end > 0 and s[end] & 0xc0 == 0x80) end -= 1;
        s = s[0..end];
    }
    s = std.mem.trimEnd(u8, s, " .");
    if (s.len == 0) return;
    if (out.items.len > 0) try out.append(arena, '/');
    // Windows reserves the name before the first dot, in any case.
    const stem = s[0 .. std.mem.indexOfScalar(u8, s, '.') orelse s.len];
    try out.appendSlice(arena, stem);
    if (reserved(std.mem.trimEnd(u8, stem, " "))) try out.append(arena, '_');
    try out.appendSlice(arena, s[stem.len..]);
}

fn reserved(stem: []const u8) bool {
    for ([_][]const u8{ "con", "prn", "aux", "nul", "conin$", "conout$" }) |r| if (std.ascii.eqlIgnoreCase(stem, r)) return true;
    if (stem.len < 4 or !(std.ascii.eqlIgnoreCase(stem[0..3], "com") or std.ascii.eqlIgnoreCase(stem[0..3], "lpt"))) return false;
    const d = stem[3..];
    // The superscript digits count too.
    return (d.len == 1 and std.ascii.isDigit(d[0])) or std.mem.eql(u8, d, "\u{b9}") or std.mem.eql(u8, d, "\u{b2}") or std.mem.eql(u8, d, "\u{b3}");
}

/// A set's name as the default names use it: as it is ("/" makes folders),
/// but never leading out of the output folder.
fn plainSet(arena: Allocator, name: []const u8) Allocator.Error![]const u8 {
    var fine = name.len > 0 and std.mem.indexOfScalar(u8, name, '\\') == null;
    var it = std.mem.splitScalar(u8, name, '/');
    while (it.next()) |s| if (s.len == 0 or std.mem.eql(u8, s, ".") or std.mem.eql(u8, s, "..")) {
        fine = false;
    };
    if (fine) return name;
    var out: std.ArrayList(u8) = .empty;
    it = std.mem.splitScalar(u8, name, '/');
    while (it.next()) |s| {
        if (s.len == 0 or std.mem.eql(u8, s, ".") or std.mem.eql(u8, s, "..")) continue;
        if (out.items.len > 0) try out.append(arena, '/');
        for (s) |ch| try out.append(arena, if (ch == '\\') '-' else ch);
    }
    return if (out.items.len > 0) out.items else "set";
}

/// The names given out so far, to find two files of one name before
/// anything is written.
pub const Taken = struct {
    arena: Allocator,
    map: std.StringHashMapUnmanaged(Owner) = .empty,
    /// By name in lower case: the first file, and whether its name is loose.
    folded: std.StringHashMapUnmanaged(struct { owner: Owner, loose: bool }) = .empty,

    pub const Owner = struct {
        set: []const u8,
        card: ?[]const u8 = null,
        /// The language of an export in several, or "".
        lang: []const u8 = "",
    };

    /// Gives `path` to `owner`; the owner it already has when it is taken.
    /// Names from a template (`loose`) that differ only in upper and lower
    /// case, from each other or from a default name, are the same: Windows and
    /// macOS keep one file of them.
    pub fn claim(t: *Taken, path: []const u8, owner: Owner, loose: bool) Allocator.Error!?Owner {
        const e = try t.map.getOrPut(t.arena, path);
        if (e.found_existing) return e.value_ptr.*;
        e.value_ptr.* = owner;
        const f = try t.folded.getOrPut(t.arena, try text_fns.foldCase(t.arena, path));
        if (f.found_existing) return if (loose or f.value_ptr.loose) f.value_ptr.owner else null;
        f.value_ptr.* = .{ .owner = owner, .loose = loose };
        return null;
    }
};

/// What is wrong when `a` and `b` both get the file `path`.
pub fn clash(arena: Allocator, path: []const u8, a: Taken.Owner, b: Taken.Owner) Allocator.Error!Problem {
    const both = "would both be written as";
    const same_set = std.mem.eql(u8, a.set, b.set);
    const ids = a.card != null and b.card != null;
    if (!std.mem.eql(u8, a.lang, b.lang)) return .{
        .message = try std.fmt.allocPrint(arena, "files in '{s}' and '{s}' {s} '{s}'", .{ a.lang, b.lang, both, path }),
        .hint = "write {lang} as a folder: \"{lang}/{set}/{id}\"",
    };
    return .{
        .message = if (ids and same_set and !std.mem.eql(u8, a.card.?, b.card.?))
            try std.fmt.allocPrint(arena, "cards '{s}' and '{s}' of set '{s}' {s} '{s}'", .{ a.card.?, b.card.?, a.set, both, path })
        else if (ids)
            try std.fmt.allocPrint(arena, "card '{s}' of set '{s}' and card '{s}' of set '{s}' {s} '{s}'", .{ a.card.?, a.set, b.card.?, b.set, both, path })
        else
            try std.fmt.allocPrint(arena, "files of the sets '{s}' and '{s}' {s} '{s}'", .{ a.set, b.set, both, path }),
        .hint = if (same_set and ids) "add {id} or {n} to the file name" else if (ids) "add {set} to the file name" else "give one of the sets another name in yoshida.json, or add {set} to the file name",
    };
}

/// `yoshida check`: a warning [1125] when the project's templates give two
/// cards one file name. Rendering both is refused, one set alone may be fine.
pub fn check(arena: Allocator, diags: *diag.List, proj: *const project.Project) Allocator.Error!void {
    const names: Names = .{ .proj = proj };
    var taken: Taken = .{ .arena = arena };
    var first: ?Problem = null;
    var more: usize = 0;
    // The default names never meet each other, only a template's.
    for (proj.sets) |*set| {
        if (names.template(set) != null) break;
    } else return;
    for (proj.sets) |*set| {
        const loose = names.template(set) != null;
        for (set.cards, 0..) |c, i| {
            const path = try names.card(arena, set, i, "png");
            const owner: Taken.Owner = .{ .set = set.name, .card = c.id };
            const other = (try taken.claim(path, owner, loose)) orelse continue;
            if (first == null) first = try clash(arena, path, other, owner) else more += 1;
        }
    }
    const p = first orelse return;
    try diags.add(.{
        .severity = .warning,
        .code = 1125,
        .file = "yoshida.json",
        .path = "/output_name",
        .message = if (more > 0) try diags.fmt("{s} (and {d} more)", .{ p.message, more }) else p.message,
        .hint = p.hint,
    });
}

// ------------------------------------------------------------------ tests

const testing = std.testing;

const test_manifest =
    \\{ "format": 1, "name": "My: Game", "output_name": "{set}_{id}_{lang}", "sets": [
    \\  { "name": "forge", "title": "The Forge", "design": "a.design.json", "cards": "forge.cards.json" },
    \\  { "name": "../up", "design": "a.design.json", "cards": "up.cards.json", "output_name": "{rarity}/{n}-{name}" } ] }
;

fn testProject(a: Allocator, mem: *project.MemFs, diags: *diag.List, manifest: []const u8) !project.Project {
    try mem.put("yoshida.json", manifest);
    try mem.put("a.design.json",
        \\{ "format": 1, "name": "a", "canvas": { "width": 4, "height": 4 },
        \\  "params": { "name": { "type": "text", "default": "" }, "rarity": { "type": "enum", "options": ["common", "con"], "default": "common" },
        \\    "cost": { "type": "number", "default": 1.5 }, "fill": { "type": "color", "default": "#FF0000" } },
        \\  "layers": [ { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 4, "h": 4 }, "fill": "fill" } ] }
    );
    try mem.put("forge.cards.json",
        \\{"format":1,"design":"a.design.json","cards":[{"id":"fire","name":"Fire"},{"id":"nul","name":"fire"},{"id":"c3"},{"id":"c4"},{"id":"c5"},{"id":"c6"},{"id":"c7"},{"id":"c8"},{"id":"c9"},{"id":"c10"}]}
    );
    try mem.put("up.cards.json",
        \\{"format":1,"design":"a.design.json","cards":[{"id":"x","name":" ../a\\b: c? ","rarity":"con"},{"id":"y"}]}
    );
    return project.load(a, mem.vfs(), diags);
}

test "names from templates" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = project.MemFs.init(testing.allocator);
    defer mem.deinit();
    var diags = diag.List.init(a);
    const proj = try testProject(a, &mem, &diags, test_manifest);
    try testing.expectEqual(@as(usize, 0), diags.errorCount());
    const forge = &proj.sets[0];
    const up = &proj.sets[1];
    const own: Names = .{ .proj = &proj };
    // No languages: the empty {lang} takes its "_" along.
    try testing.expectEqualStrings("forge_fire.png", try own.card(a, forge, 0, "png"));
    try testing.expectEqualStrings("forge", try own.whole(a, forge));
    // The set's own template: params, a Windows name as a folder, no way out.
    try testing.expectEqualStrings("con_/1-..-a-b- c-.svg", try own.card(a, up, 0, "svg"));
    try testing.expectEqualStrings("common/2.svg", try own.card(a, up, 1, "svg"));
    const cases = [_]struct { t: []const u8, card: []const u8, whole: []const u8 }{
        .{ .t = "{id}", .card = "nul_.png", .whole = "forge" },
        .{ .t = "{n}_{id}", .card = "02_nul.png", .whole = "forge" },
        .{ .t = "{lang}-{set}/{id}", .card = "forge/nul_.png", .whole = "forge" },
        .{ .t = "{lang}/{set_title}/{id}", .card = "The Forge/nul_.png", .whole = "The Forge" },
        .{ .t = "{project} {set} {cost}", .card = "My- Game forge 1.5.png", .whole = "My- Game forge" },
        .{ .t = "{set}/{lang}.", .card = "forge/nul_.png", .whole = "forge" },
        .{ .t = "a//./{id}. ", .card = "a/nul_.png", .whole = "forge" },
    };
    for (cases) |c| {
        try testing.expectEqual(@as(?Problem, null), try problem(a, c.t, proj.sets));
        const n: Names = .{ .proj = &proj, .override = c.t };
        try testing.expectEqualStrings(c.card, try n.card(a, forge, 1, "png"));
        try testing.expectEqualStrings(c.whole, try n.whole(a, forge));
    }
    // A long value is cut at a whole character.
    const long = try a.dupe(project.Set, proj.sets[0..1]);
    long[0].title = "\u{e4}" ** 100;
    const cut: Names = .{ .proj = &proj, .override = "x{set_title}" };
    const got = try cut.whole(a, &long[0]);
    try testing.expect(got.len <= max_part and std.unicode.utf8ValidateSlice(got));
}

test "default names stay, and stay inside the output folder" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = project.MemFs.init(testing.allocator);
    defer mem.deinit();
    var diags = diag.List.init(a);
    const proj = try testProject(a, &mem, &diags, "{ \"format\": 1, \"sets\": [ { \"name\": \"forge\", \"design\": \"a.design.json\", \"cards\": \"forge.cards.json\" }, { \"name\": \"../up\", \"design\": \"a.design.json\", \"cards\": \"up.cards.json\" } ] }");
    const n: Names = .{ .proj = &proj };
    try testing.expectEqualStrings("forge/nul.png", try n.card(a, &proj.sets[0], 1, "png"));
    try testing.expectEqualStrings("forge", try n.whole(a, &proj.sets[0]));
    try testing.expectEqualStrings("up/x.png", try n.card(a, &proj.sets[1], 0, "png"));
    const en: Names = .{ .proj = &proj, .folder = "en" };
    try testing.expectEqualStrings("en/forge/fire.png", try en.card(a, &proj.sets[0], 0, "png"));
    try testing.expectEqualStrings("en/forge", try en.whole(a, &proj.sets[0]));
    const named: Names = .{ .proj = &proj, .folder = "en", .override = "{id}" };
    try testing.expectEqualStrings("en/fire.png", try named.card(a, &proj.sets[0], 0, "png"));
    const lang: Names = .{ .proj = &proj, .folder = "en", .override = "{id}{lang}" };
    try testing.expectEqualStrings("fire.png", try lang.card(a, &proj.sets[0], 0, "png"));
    for ([_][]const u8{ "a/b", "with space", "a:b" }) |keep| try testing.expectEqualStrings(keep, try plainSet(a, keep));
    try testing.expectEqualStrings("etc", try plainSet(a, "/../etc"));
    try testing.expectEqualStrings("..-x", try plainSet(a, "..\\x"));
    try testing.expectEqualStrings("set", try plainSet(a, ".."));
}

test "wrong templates are refused" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = project.MemFs.init(testing.allocator);
    defer mem.deinit();
    var diags = diag.List.init(a);
    const proj = try testProject(a, &mem, &diags, test_manifest);
    for ([_][]const u8{ "", "  ", "/x/{id}", "..\\{id}", "../{id}", "a/../{id}", "{id", "id}", "{{id}}", "{sett}", "{fill}", "{}" }) |t| {
        try testing.expect((try problem(a, t, proj.sets)) != null);
    }
    try testing.expectEqualStrings("did you mean 'set'?", (try problem(a, "{sett}", proj.sets)).?.hint.?);
    // In yoshida.json they are errors at their place.
    var d2 = diag.List.init(a);
    _ = try testProject(a, &mem, &d2, "{ \"format\": 1, \"output_name\": \"{sett}\", \"sets\": [ { \"design\": \"a.design.json\", \"output_name\": 3 } ] }");
    try testing.expectEqual(@as(usize, 2), d2.errorCount());
    try testing.expectEqualStrings("/sets/0/output_name", d2.items.items[0].path);
    try testing.expectEqualStrings("/output_name", d2.items.items[1].path);
}

test "two files of one name are found" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var t: Taken = .{ .arena = a };
    try testing.expect((try t.claim("A/x.png", .{ .set = "s", .card = "1" }, true)) == null);
    try testing.expectEqualStrings("1", (try t.claim("a/X.png", .{ .set = "s", .card = "2" }, true)).?.card.?);
    // Default names are compared as written.
    try testing.expect((try t.claim("s/F.png", .{ .set = "s", .card = "F" }, false)) == null);
    try testing.expect((try t.claim("s/f.png", .{ .set = "s", .card = "f" }, false)) == null);
    // A template can meet a default name too.
    try testing.expect((try t.claim("Mix/x.png", .{ .set = "s", .card = "3" }, false)) == null);
    try testing.expectEqualStrings("3", (try t.claim("Mix/x.png", .{ .set = "s", .card = "4" }, true)).?.card.?);
    try testing.expectEqualStrings("3", (try t.claim("mix/x.png", .{ .set = "s", .card = "5" }, true)).?.card.?);
    try testing.expectEqualStrings("1", (try t.claim("a/x.PNG", .{ .set = "s", .card = "6" }, false)).?.card.?);
    // Not only ASCII letters have a case.
    try testing.expect((try t.claim("Äiti Жук Σ.png", .{ .set = "s", .card = "7" }, true)) == null);
    try testing.expectEqualStrings("7", (try t.claim("äiti жук ς.png", .{ .set = "s", .card = "8" }, true)).?.card.?);
    // Turkish: four letters, two of which are a pair.
    try testing.expect((try t.claim("i.png", .{ .set = "s", .card = "9" }, true)) == null);
    try testing.expect((try t.claim("\u{130}.png", .{ .set = "s", .card = "10" }, true)) == null);
    try testing.expect((try t.claim("\u{131}.png", .{ .set = "s", .card = "11" }, true)) == null);
    // A name that is not UTF-8 is compared as it is.
    try testing.expect((try t.claim("\xff.png", .{ .set = "s", .card = "12" }, true)) == null);
    var mem = project.MemFs.init(testing.allocator);
    defer mem.deinit();
    var diags = diag.List.init(a);
    const proj = try testProject(a, &mem, &diags, "{ \"format\": 1, \"output_name\": \"{set}-{name}\", \"sets\": [ { \"name\": \"forge\", \"design\": \"a.design.json\", \"cards\": \"forge.cards.json\" } ] }");
    try check(a, &diags, &proj);
    try testing.expectEqual(@as(usize, 1), diags.count(.warning));
    const d = diags.items.items[diags.items.items.len - 1];
    try testing.expectEqualStrings("cards 'fire' and 'nul' of set 'forge' would both be written as 'forge-fire.png' (and 7 more)", d.message);
}
