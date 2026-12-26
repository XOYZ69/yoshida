//! Projects: the virtual file system, the manifest, card data in JSON and
//! CSV, and how sets pair cards with designs
//! (docs: site/content/docs/project-layout-and-manifest.md and
//! site/content/docs/card-data.md).

const std = @import("std");
const json = @import("json.zig");
const diag = @import("diag.zig");
const limits = @import("limits.zig");
const value = @import("value.zig");
const design_mod = @import("design.zig");
const sheetplan = @import("sheetplan.zig");
const lang = @import("lang.zig");
const outname = @import("outname.zig");
const Allocator = std.mem.Allocator;
const Value = value.Value;
const Design = design_mod.Design;
const Node = json.Node;

/// Read-only access to project files. The core never touches the disk or the
/// network itself; the CLI, the browser and the server each provide this.
pub const Vfs = struct {
    ctx: *anyopaque,
    readFn: *const fn (ctx: *anyopaque, path: []const u8) ?[]const u8,
    listFn: *const fn (ctx: *anyopaque, arena: Allocator) Allocator.Error![]const []const u8,

    pub fn read(v: Vfs, path: []const u8) ?[]const u8 {
        return v.readFn(v.ctx, path);
    }

    pub fn list(v: Vfs, arena: Allocator) Allocator.Error![]const []const u8 {
        return v.listFn(v.ctx, arena);
    }
};

/// An in-memory file system: path to bytes. Used by the WASM build and the server.
pub const MemFs = struct {
    gpa: Allocator,
    files: std.StringArrayHashMapUnmanaged([]u8) = .empty,

    pub fn init(gpa: Allocator) MemFs {
        return .{ .gpa = gpa };
    }

    pub fn deinit(m: *MemFs) void {
        m.clear();
        m.files.deinit(m.gpa);
    }

    pub fn put(m: *MemFs, path: []const u8, bytes: []const u8) Allocator.Error!void {
        const data = try m.gpa.dupe(u8, bytes);
        errdefer m.gpa.free(data);
        if (m.files.getEntry(path)) |e| {
            m.gpa.free(e.value_ptr.*);
            e.value_ptr.* = data;
            return;
        }
        const key = try m.gpa.dupe(u8, path);
        errdefer m.gpa.free(key);
        try m.files.put(m.gpa, key, data);
    }

    pub fn remove(m: *MemFs, path: []const u8) void {
        if (m.files.fetchSwapRemove(path)) |kv| {
            m.gpa.free(kv.key);
            m.gpa.free(kv.value);
        }
    }

    pub fn clear(m: *MemFs) void {
        var it = m.files.iterator();
        while (it.next()) |e| {
            m.gpa.free(e.key_ptr.*);
            m.gpa.free(e.value_ptr.*);
        }
        m.files.clearRetainingCapacity();
    }

    pub fn vfs(m: *MemFs) Vfs {
        return .{ .ctx = m, .readFn = readImpl, .listFn = listImpl };
    }

    fn readImpl(ctx: *anyopaque, path: []const u8) ?[]const u8 {
        const m: *MemFs = @ptrCast(@alignCast(ctx));
        return m.files.get(path);
    }

    fn listImpl(ctx: *anyopaque, arena: Allocator) Allocator.Error![]const []const u8 {
        const m: *MemFs = @ptrCast(@alignCast(ctx));
        const out = try arena.alloc([]const u8, m.files.count());
        for (m.files.keys(), 0..) |k, i| out[i] = k;
        return out;
    }
};

pub fn isUrl(p: []const u8) bool {
    return std.mem.startsWith(u8, p, "https://") or std.mem.startsWith(u8, p, "http://");
}

/// Normalizes a project path ("a/./b/../c" to "a/c"). Returns null when the
/// path is absolute or escapes the project root [1203]. URLs pass unchanged.
pub fn normalize(arena: Allocator, p: []const u8) Allocator.Error!?[]const u8 {
    if (isUrl(p)) return p;
    if (p.len == 0 or p[0] == '/' or p[0] == '\\' or (p.len > 1 and p[1] == ':')) return null;
    var parts: std.ArrayList([]const u8) = .empty;
    var it = std.mem.tokenizeAny(u8, p, "/\\");
    while (it.next()) |seg| {
        if (std.mem.eql(u8, seg, ".")) continue;
        if (std.mem.eql(u8, seg, "..")) {
            if (parts.items.len == 0) return null;
            _ = parts.pop();
            continue;
        }
        try parts.append(arena, seg);
    }
    if (parts.items.len == 0) return null;
    return try std.mem.join(arena, "/", parts.items);
}

/// A card's own canvas values (the reserved keys `_width`, `_height`,
/// `_dpi` and `_bleed` of card data). null inherits the design's value.
pub const CardCanvas = struct {
    width: ?f64 = null,
    height: ?f64 = null,
    dpi: ?f64 = null,
    bleed: ?f64 = null,

    pub const keys = [_][]const u8{ "_width", "_height", "_dpi", "_bleed" };

    pub fn isKey(key: []const u8) bool {
        for (keys) |k| if (std.mem.eql(u8, k, key)) return true;
        return false;
    }
};

pub const Card = struct {
    id: []const u8,
    /// One entry per design param; null means "use the default".
    values: []const ?Value,
    /// Byte offset of the card in its data file.
    pos: u32,
    /// Canvas size, dpi and bleed this card sets itself.
    canvas: CardCanvas = .{},
};

pub const Set = struct {
    name: []const u8,
    design_path: []const u8,
    /// null when the design has no card data: one card with all defaults.
    cards_path: ?[]const u8,
    design: *Design,
    cards: []const Card = &.{},
    ok: bool = false,
    /// The project's `utc_offset` (hours), for `render.date` and `render.time`.
    utc_offset: f64 = 0,
    /// The set's `title` in the manifest: a name for people, shown by the
    /// editor. `name` stays the identifier.
    title: ?[]const u8 = null,
    /// The set's `group` in the manifest; null means "group by design".
    group: ?[]const u8 = null,
    /// The set's `sheet` in the manifest: the grid of its deck sheets and
    /// what fills their last slot.
    sheet: ?sheetplan.Spec = null,
    /// The set's `back` in the manifest: the card behind its cards.
    back: ?Back = null,
    /// The set's `output_name` in the manifest: the template of its file
    /// names (`outname.zig`); null uses the project's.
    output_name: ?[]const u8 = null,
    /// The language the set is drawn in (`lang` in expressions): the
    /// project's source language, or the one `lang.apply` gave; "" for a
    /// project without `languages`.
    lang: []const u8 = "",
    /// Per layer of the design: the text that replaces a text layer's
    /// `text` in this language (`lang.apply`); empty when none does.
    texts: []const ?design_mod.Tmpl = &.{},

    /// The index of the card with this id.
    pub fn cardIndex(s: *const Set, id: []const u8) ?usize {
        for (s.cards, 0..) |c, i| if (std.mem.eql(u8, c.id, id)) return i;
        return null;
    }
};

/// A back card as written in the manifest or on the command line: `SET`
/// (its first card) or `SET:ID`.
pub const Back = struct {
    set: []const u8,
    card: ?[]const u8 = null,

    /// `SET` or `SET:ID` with non-empty parts; null otherwise.
    pub fn parse(s: []const u8) ?Back {
        const colon = std.mem.indexOfScalar(u8, s, ':');
        const b: Back = .{ .set = if (colon) |c| s[0..c] else s, .card = if (colon) |c| s[c + 1 ..] else null };
        if (b.set.len == 0 or (b.card != null and b.card.?.len == 0)) return null;
        return b;
    }
};

/// A back card found in a project.
pub const BackCard = struct {
    set: *const Set,
    index: usize,
};

pub const Project = struct {
    name: []const u8 = "",
    /// Hours added to the render's UTC instant (`utc_offset`, -14 to 14).
    utc_offset: f64 = 0,
    sets: []const Set = &.{},
    /// `languages` in the manifest; null when the project is in one language.
    languages: ?lang.Languages = null,
    /// `output_name` in the manifest: the template of the written files'
    /// names (`outname.zig`); null for the default names.
    output_name: ?[]const u8 = null,

    pub fn findSet(p: *const Project, name: []const u8) ?*const Set {
        for (p.sets) |*s| if (std.mem.eql(u8, s.name, name)) return s;
        return null;
    }

    pub const BackError = error{ NoSet, NoCard, Empty };

    /// The card `b` names: its card, or the first card of its set.
    pub fn findBack(p: *const Project, b: Back) BackError!BackCard {
        const s = p.findSet(b.set) orelse return error.NoSet;
        if (b.card) |id| return .{ .set = s, .index = s.cardIndex(id) orelse return error.NoCard };
        if (s.cards.len == 0) return error.Empty;
        return .{ .set = s, .index = 0 };
    }
};

const SetRef = struct {
    name: []const u8,
    design: []const u8,
    cards: ?[]const u8,
    pos: u32,
    src: ?diag.Source,
    title: ?[]const u8 = null,
    group: ?[]const u8 = null,
    /// The set's object in the manifest, when it has `canvas` or `params` overrides.
    over: ?*const Node = null,
    /// The manifest root, for JSON pointers of `over`.
    over_root: ?*const Node = null,
    sheet: ?sheetplan.Spec = null,
    back: ?Back = null,
    /// Positions of the set's `back` and `sheet.last` values, for 1121.
    back_pos: u32 = 0,
    last_pos: u32 = 0,
    /// The set's `sheet` or `back` is wrong [1101, 1103].
    bad: bool = false,
    /// The value of the set's `output_name`.
    name_node: ?*const Node = null,
};

/// Loads the whole project: manifest, every card file and every design.
pub fn load(arena: Allocator, vfs: Vfs, diags: *diag.List) Allocator.Error!Project {
    var project: Project = .{};
    var refs: std.ArrayList(SetRef) = .empty;
    const files = try vfs.list(arena);
    var discover = true;
    // The project's `output_name`, checked when the designs are loaded.
    var name_node: ?*const Node = null;
    var name_ref: SetRef = undefined;

    if (vfs.read("yoshida.json")) |text| {
        const src: diag.Source = .{ .file = "yoshida.json", .text = text };
        if (try design_mod.parseJson(arena, diags, src)) |root| {
            _ = try design_mod.checkFormat(&root, diags, src);
            for (root.data.object) |f| {
                const known = [_][]const u8{ "$schema", "format", "name", "note", "sets", "utc_offset", "discover", "languages", "output_name" };
                var ok = false;
                for (known) |k| if (std.mem.eql(u8, k, f.key)) {
                    ok = true;
                };
                if (!ok) try diags.at(.err, 1101, src, f.key_pos, try pointer(arena, &root, f.key_pos), try diags.fmt("unknown field '{s}' in the manifest", .{f.key}), diag.suggest(arena, f.key, &known));
            }
            if (root.get("name")) |n| if (n.data == .string) {
                project.name = n.data.string;
            };
            if (root.get("utc_offset")) |o| {
                if (o.data == .number and o.data.number >= -14 and o.data.number <= 14) {
                    project.utc_offset = o.data.number;
                } else try diags.at(.err, 1103, src, o.pos, try pointer(arena, &root, o.pos), "utc_offset must be a number of hours from -14 to 14", "e.g. 2 or -5.5");
            }
            if (root.get("languages")) |ln| project.languages = try lang.parseLanguages(arena, diags, src, &root, ln);
            if (root.get("output_name")) |on| {
                const kept = try arena.create(Node);
                kept.* = root;
                name_node = on;
                name_ref = .{ .name = "", .design = "", .cards = null, .pos = 0, .src = src, .over_root = kept };
            }
            if (root.get("discover")) |dv| {
                if (dv.data == .bool) {
                    discover = dv.data.bool;
                } else try diags.at(.err, 1103, src, dv.pos, try pointer(arena, &root, dv.pos), "\"discover\" must be true or false", null);
            }
            if (root.get("sets")) |sets| {
                if (sets.data == .array) {
                    for (sets.data.array, 0..) |*s, i| {
                        if (s.data != .object) {
                            try diags.at(.err, 1103, src, s.pos, try pointer(arena, &root, s.pos), "a set must be an object", null);
                            continue;
                        }
                        const dn = s.get("design");
                        const cn = s.get("cards");
                        if (dn == null or dn.?.data != .string) {
                            try diags.at(.err, 1102, src, s.pos, try pointer(arena, &root, s.pos), "a set needs \"design\": a path", null);
                            continue;
                        }
                        const nm = if (s.get("name")) |n| (if (n.data == .string) n.data.string else null) else null;
                        const dp = (try checkPath(arena, diags, src, &root, dn.?)) orelse continue;
                        var cp: ?[]const u8 = null;
                        if (cn) |c| {
                            if (c.data != .string) {
                                try diags.at(.err, 1103, src, c.pos, try pointer(arena, &root, c.pos), "\"cards\" must be a path", null);
                                continue;
                            }
                            cp = (try checkPath(arena, diags, src, &root, c)) orelse continue;
                        }
                        var title: ?[]const u8 = null;
                        if (s.get("title")) |t| {
                            if (t.data == .string) {
                                title = t.data.string;
                            } else try diags.at(.err, 1103, src, t.pos, try pointer(arena, &root, t.pos), "\"title\" must be text", null);
                        }
                        var group: ?[]const u8 = null;
                        if (s.get("group")) |g| {
                            if (g.data == .string) {
                                group = g.data.string;
                            } else try diags.at(.err, 1103, src, g.pos, try pointer(arena, &root, g.pos), "\"group\" must be text", null);
                        }
                        var out: SheetBack = .{};
                        try parseSheetBack(arena, diags, src, &root, s, &out);
                        const has_over = s.get("canvas") != null or s.get("params") != null;
                        const root_copy = try arena.create(Node);
                        root_copy.* = root;
                        try refs.append(arena, .{
                            .sheet = out.sheet,
                            .back = out.back,
                            .back_pos = out.back_pos,
                            .last_pos = out.last_pos,
                            .bad = out.bad,
                            .name_node = s.get("output_name"),
                            .over_root = root_copy,
                            .over = if (has_over) s else null,
                            .title = title,
                            .group = group,
                            .name = nm orelse try std.fmt.allocPrint(arena, "set{d}", .{i + 1}),
                            .design = dp,
                            .cards = cp,
                            .pos = s.pos,
                            .src = src,
                        });
                    }
                } else try diags.at(.err, 1103, src, sets.pos, "/sets", "\"sets\" must be an array", null);
            }
        }
    }

    // JSON card files name their own design.
    for (files) |f| {
        if (!discover) break;
        if (!std.mem.endsWith(u8, f, ".cards.json")) continue;
        var listed = false;
        for (refs.items) |r| if (r.cards != null and std.mem.eql(u8, r.cards.?, f)) {
            listed = true;
        };
        if (listed) continue;
        const text = vfs.read(f) orelse continue;
        const src: diag.Source = .{ .file = f, .text = text };
        const root = (try design_mod.parseJson(arena, diags, src)) orelse continue;
        const dn = root.get("design") orelse {
            try diags.at(.err, 1102, src, root.pos, "", "card data needs \"design\" (or a set in yoshida.json)", null);
            continue;
        };
        if (dn.data != .string) {
            try diags.at(.err, 1103, src, dn.pos, "/design", "\"design\" must be a path", null);
            continue;
        }
        const dp = (try checkPath(arena, diags, src, &root, dn)) orelse continue;
        try refs.append(arena, .{ .name = setName(f), .design = dp, .cards = f, .pos = dn.pos, .src = src });
    }
    for (files) |f| {
        if (std.mem.endsWith(u8, f, ".cards.csv")) {
            var listed = false;
            for (refs.items) |r| if (r.cards != null and std.mem.eql(u8, r.cards.?, f)) {
                listed = true;
            };
            if (!listed) try diags.add(.{ .severity = .warning, .code = 1102, .file = f, .path = "", .message = "CSV card data is not used by any set", .hint = "add a set with \"design\" and \"cards\" to yoshida.json" });
        }
    }
    // Designs without card data render once with defaults.
    for (files) |f| {
        if (!discover) break;
        if (!std.mem.endsWith(u8, f, ".design.json")) continue;
        var used = false;
        for (refs.items) |r| if (std.mem.eql(u8, r.design, f)) {
            used = true;
        };
        if (!used) try refs.append(arena, .{ .name = setName(f), .design = f, .cards = null, .pos = 0, .src = null });
    }

    // Load each design once.
    var designs: std.StringArrayHashMapUnmanaged(*Design) = .empty;
    var sets: std.ArrayList(Set) = .empty;
    // The ref of each loaded set.
    var set_refs: std.ArrayList(SetRef) = .empty;
    for (refs.items) |r| {
        const d = (if (r.over == null) designs.get(r.design) else null) orelse blk: {
            const text = vfs.read(r.design) orelse {
                if (r.src) |src| {
                    try diags.at(.err, 1201, src, r.pos, "", try diags.fmt("design file '{s}' not found", .{r.design}), null);
                } else {
                    try diags.add(.{ .severity = .err, .code = 1201, .file = r.design, .path = "", .message = "file not found" });
                }
                continue;
            };
            const loaded = try design_mod.loadWith(arena, diags, r.design, text, vfs);
            if (r.over) |o| {
                try applyOverrides(arena, diags, r.src.?, r.over_root.?, o, loaded);
            } else try designs.put(arena, r.design, loaded);
            break :blk loaded;
        };
        var set: Set = .{ .name = r.name, .design_path = r.design, .cards_path = r.cards, .design = d, .utc_offset = project.utc_offset, .title = r.title, .group = r.group, .sheet = r.sheet, .back = r.back, .lang = if (project.languages) |l| l.source else "" };
        const before = diags.errorCount();
        if (r.cards) |cp| {
            if (vfs.read(cp)) |text| {
                const src: diag.Source = .{ .file = cp, .text = text };
                set.cards = if (std.mem.endsWith(u8, cp, ".csv"))
                    try loadCsv(arena, diags, src, d)
                else
                    try loadCardsJson(arena, diags, src, d);
            } else {
                try diags.add(.{ .severity = .err, .code = 1201, .file = cp, .path = "", .message = "card data file not found" });
            }
        } else {
            const values = try arena.alloc(?Value, d.params.len);
            @memset(values, null);
            set.cards = try arena.dupe(Card, &.{.{ .id = "preview", .values = values, .pos = 0 }});
            for (d.params) |p| if (p.required and p.default == null) {
                try diags.add(.{ .severity = .warning, .code = 2003, .file = d.file, .path = try diags.fmt("/params/{s}", .{p.name}), .message = try diags.fmt("required param '{s}' has no value in the preview", .{p.name}), .hint = "add card data for this design" });
            };
        }
        set.ok = d.ok and diags.errorCount() == before and !r.bad;
        try sets.append(arena, set);
        try set_refs.append(arena, r);
    }
    project.sets = sets.items;
    for (sets.items, set_refs.items) |*set, r| {
        try checkSheetBack(arena, diags, &project, refs.items, set, r);
        if (r.name_node) |n| set.output_name = try checkName(arena, diags, r, n, set[0..1]);
    }
    if (name_node) |n| project.output_name = try checkName(arena, diags, name_ref, n, sets.items);
    return project;
}

/// An `output_name` of the manifest, null when it is wrong [1103].
fn checkName(arena: Allocator, diags: *diag.List, r: SetRef, n: *const Node, sets: []const Set) Allocator.Error!?[]const u8 {
    const p: outname.Problem = if (n.data != .string)
        .{ .message = "\"output_name\" must be text", .hint = "e.g. \"{set}_{id}\"" }
    else
        (try outname.problem(arena, n.data.string, sets)) orelse return n.data.string;
    try diags.at(.err, 1103, r.src.?, n.pos, try pointer(arena, r.over_root.?, n.pos), p.message, p.hint);
    return null;
}

/// A set's `sheet` and `back` as read from the manifest.
const SheetBack = struct {
    sheet: ?sheetplan.Spec = null,
    back: ?Back = null,
    back_pos: u32 = 0,
    last_pos: u32 = 0,
    bad: bool = false,
};

/// Reads a set's `sheet` (`{cols, rows, last}`) and `back` (`SET` or
/// `SET:ID`) [1101, 1103]. Names are checked later, by `checkSheetBack`.
fn parseSheetBack(arena: Allocator, diags: *diag.List, src: diag.Source, root: *const Node, s: *const Node, out: *SheetBack) Allocator.Error!void {
    if (s.get("back")) |b| {
        out.back_pos = b.pos;
        out.back = if (b.data == .string) Back.parse(b.data.string) else null;
        if (out.back == null) {
            out.bad = true;
            try diags.at(.err, 1103, src, b.pos, try pointer(arena, root, b.pos), "\"back\" must be a set name, or \"SET:ID\" for one of its cards", "e.g. \"backs\" or \"backs:red\"");
        }
    }
    const sn = s.get("sheet") orelse return;
    if (sn.data != .object) {
        out.bad = true;
        try diags.at(.err, 1103, src, sn.pos, try pointer(arena, root, sn.pos), "\"sheet\" must be an object like {\"cols\": 10, \"rows\": 7}", null);
        return;
    }
    const known = [_][]const u8{ "cols", "rows", "last", "note" };
    for (sn.data.object) |f| {
        var ok = false;
        for (known) |k| if (std.mem.eql(u8, k, f.key)) {
            ok = true;
        };
        if (!ok) {
            out.bad = true;
            try diags.at(.err, 1101, src, f.key_pos, try pointer(arena, root, f.key_pos), try diags.fmt("unknown field '{s}' in a set's sheet", .{f.key}), diag.suggest(arena, f.key, &known));
        }
    }
    var spec: sheetplan.Spec = .{ .cols = 0, .rows = 0 };
    inline for (.{ "cols", "rows" }) |name| {
        if (sn.get(name)) |n| {
            const x = if (n.data == .number) n.data.number else -1;
            if (x >= 1 and x <= sheetplan.max_grid and x == @floor(x)) {
                @field(spec, name) = @intFromFloat(x);
            } else {
                out.bad = true;
                try diags.at(.err, 1103, src, n.pos, try pointer(arena, root, n.pos), "sheet " ++ name ++ " must be a whole number from 1 to 100", null);
            }
        } else {
            out.bad = true;
            try diags.at(.err, 1103, src, sn.pos, try pointer(arena, root, sn.pos), "a set's sheet needs \"" ++ name ++ "\"", "e.g. \"sheet\": {\"cols\": 10, \"rows\": 7}");
        }
    }
    if (sn.get("last")) |l| {
        out.last_pos = l.pos;
        if (if (l.data == .string) sheetplan.parseLast(l.data.string) else null) |last| {
            spec.last = last;
        } else {
            out.bad = true;
            try diags.at(.err, 1103, src, l.pos, try pointer(arena, root, l.pos), "sheet last must be \"none\", \"blank\", \"back\" or \"card:ID\"", null);
        }
    }
    if (spec.cols > 0 and spec.rows > 0) out.sheet = spec;
}

/// The names in a set's `back` and `sheet.last` exist, `last: "back"` has
/// a back, and a reserved last slot leaves room for cards [1121]. A set
/// that fails marks the set not ok.
fn checkSheetBack(arena: Allocator, diags: *diag.List, p: *const Project, refs: []const SetRef, set: *Set, r: SetRef) Allocator.Error!void {
    const src = r.src orelse return;
    const root = r.over_root orelse return;
    const before = diags.errorCount();
    if (set.back) |b| {
        const ptr = try pointer(arena, root, r.back_pos);
        if (p.findBack(b)) |_| {} else |e| switch (e) {
            error.NoSet => {
                // A set whose design could not be loaded already has an error.
                var listed = false;
                for (refs) |o| if (std.mem.eql(u8, o.name, b.set)) {
                    listed = true;
                };
                if (!listed) {
                    var names: std.ArrayList([]const u8) = .empty;
                    for (p.sets) |s| try names.append(arena, s.name);
                    try diags.at(.err, 1121, src, r.back_pos, ptr, try diags.fmt("back: there is no set named '{s}'", .{b.set}), diag.suggest(arena, b.set, names.items));
                }
            },
            error.NoCard => {
                const bs = p.findSet(b.set).?;
                var ids: std.ArrayList([]const u8) = .empty;
                for (bs.cards) |c| try ids.append(arena, c.id);
                try diags.at(.err, 1121, src, r.back_pos, ptr, try diags.fmt("back: set '{s}' has no card '{s}'", .{ b.set, b.card.? }), diag.suggest(arena, b.card.?, ids.items));
            },
            error.Empty => try diags.at(.err, 1121, src, r.back_pos, ptr, try diags.fmt("back: set '{s}' has no cards", .{b.set}), null),
        }
    }
    if (set.sheet) |spec| {
        const ptr = try pointer(arena, root, r.last_pos);
        switch (spec.last) {
            .none => {},
            // A `back` that is given but wrong already has an error.
            .back => if (set.back == null and r.back_pos == 0) try diags.at(.err, 1121, src, r.last_pos, ptr, "sheet last is \"back\", but the set has no \"back\"", "add \"back\": \"SET\" or \"SET:ID\" to the set"),
            .card => |id| if (set.cardIndex(id) == null) {
                var ids: std.ArrayList([]const u8) = .empty;
                for (set.cards) |c| try ids.append(arena, c.id);
                try diags.at(.err, 1121, src, r.last_pos, ptr, try diags.fmt("sheet last: set '{s}' has no card '{s}'", .{ set.name, id }), diag.suggest(arena, id, ids.items));
            },
            .blank => {},
        }
        if (spec.last != .none and sheetplan.perSheet(spec) == 0) try diags.at(.err, 1121, src, r.last_pos, ptr, "a 1x1 sheet with a reserved last slot has no room for cards", "use a larger grid or \"last\": \"none\"");
    }
    if (diags.errorCount() > before) set.ok = false;
}

/// How a component is shown on its own (`componentSet`).
pub const PreviewOpts = struct {
    /// Canvas size in pixels (1 to the canvas limit).
    width: f64 = 600,
    height: f64 = 600,
    /// Values of the component's params by name, as in a card of JSON card
    /// data; params left out get their defaults. Unknown names are ignored.
    values: ?*const Node = null,
};

/// Set names that start with this show a component on its own:
/// "component:components/pill.component.json".
pub const component_prefix = "component:";

/// The id of the group that includes the component in `componentSet`.
pub const preview_group = "__component_preview__";

/// A component shown on its own, as a set of one card ("preview"): a design
/// of `opts.width` x `opts.height` with one group that includes the
/// component, whose params become the design's. Null when the file cannot
/// be read [1201]; other problems are diagnostics of the set.
pub fn componentSet(arena: Allocator, vfs: Vfs, diags: *diag.List, path: []const u8, opts: PreviewOpts) Allocator.Error!?Set {
    const text = vfs.read(path) orelse {
        try diags.add(.{ .severity = .err, .code = 1201, .file = path, .path = "", .message = "component file not found" });
        return null;
    };
    const side: f64 = @floatFromInt(limits.current.canvas_side);
    const ok_size = struct {
        fn of(x: f64, max: f64, dflt: f64) f64 {
            return if (std.math.isFinite(x) and x >= 1 and x <= max) @round(x) else dflt;
        }
    }.of;
    var aw: std.Io.Writer.Allocating = .init(arena);
    const w = &aw.writer;
    writeComponentDesign(w, try componentName(arena, path, text), path, ok_size(opts.width, side, 600), ok_size(opts.height, side, 600)) catch return error.OutOfMemory;
    const name = try std.mem.concat(arena, u8, &.{ component_prefix, path });
    const d = try design_mod.loadOpts(arena, diags, name, aw.written(), vfs, .{ .preview_component = path });
    const before = diags.errorCount();
    const values = try arena.alloc(?Value, d.params.len);
    @memset(values, null);
    if (opts.values) |vn| if (vn.data == .object) for (vn.data.object) |*f| {
        const pi = d.findParam(f.key) orelse continue;
        const p = &d.params[pi];
        const ptr = try std.fmt.allocPrint(arena, "/params/{s}", .{p.name});
        switch (try design_mod.convertJson(arena, p, &f.value)) {
            .ok => |v| {
                if (try design_mod.checkRange(arena, p, v)) |msg| {
                    try diags.add(.{ .severity = .err, .code = 2002, .file = path, .path = ptr, .message = try diags.fmt("preview value of '{s}': {s}", .{ p.name, msg }) });
                }
                values[pi] = v;
            },
            .bad => |msg| try diags.add(.{ .severity = .err, .code = 2006, .file = path, .path = ptr, .message = try diags.fmt("preview value of '{s}': {s}", .{ p.name, msg }) }),
        }
    };
    const cards = try arena.dupe(Card, &.{.{ .id = "preview", .values = values, .pos = 0 }});
    return .{ .name = name, .design_path = path, .cards_path = null, .design = d, .cards = cards, .ok = d.ok and diags.errorCount() == before };
}

/// A component's `name`, or its file name without the extension.
fn componentName(arena: Allocator, path: []const u8, text: []const u8) Allocator.Error![]const u8 {
    switch (try json.parse(arena, text)) {
        .ok => |root| if (root.get("name")) |n| if (n.data == .string) return n.data.string,
        .err => {},
    }
    return setName(path);
}

fn writeComponentDesign(w: *std.Io.Writer, name: []const u8, path: []const u8, width: f64, height: f64) std.Io.Writer.Error!void {
    try w.writeAll("{\"format\":1,\"name\":");
    try json.writeString(w, name);
    try w.print(",\"canvas\":{{\"width\":{d},\"height\":{d}}},\"layers\":[{{\"id\":\"{s}\",\"type\":\"group\",\"include\":", .{ width, height, preview_group });
    try json.writeString(w, path);
    try w.writeAll("}]}");
}

/// What the editor lists about a component file.
pub const ComponentSummary = struct {
    path: []const u8,
    name: []const u8,
    params: []const design_mod.Param = &.{},
    /// Names of the functions and fonts the file defines.
    functions: []const []const u8 = &.{},
    fonts: []const []const u8 = &.{},
    /// The component has no errors on its own: it uses no names of the
    /// design that includes it, only its params.
    ok: bool = false,
};

/// Every `*.component.json` of the project, by path.
pub fn components(arena: Allocator, vfs: Vfs) Allocator.Error![]const ComponentSummary {
    var paths: std.ArrayList([]const u8) = .empty;
    for (try vfs.list(arena)) |f| if (std.mem.endsWith(u8, f, ".component.json")) try paths.append(arena, f);
    std.mem.sort([]const u8, paths.items, {}, struct {
        fn lt(_: void, a: []const u8, b: []const u8) bool {
            return std.mem.order(u8, a, b) == .lt;
        }
    }.lt);
    const out = try arena.alloc(ComponentSummary, paths.items.len);
    for (paths.items, out) |path, *o| {
        var diags = diag.List.init(arena);
        o.* = .{ .path = path, .name = setName(path) };
        const set = (try componentSet(arena, vfs, &diags, path, .{})) orelse continue;
        const d = set.design;
        o.name = d.name;
        o.params = d.params;
        o.ok = set.ok;
        const pi = d.preview_part orelse continue;
        const root = &d.parts[pi].root;
        o.functions = try keysOf(arena, root.get("functions"));
        o.fonts = try keysOf(arena, root.get("fonts"));
    }
    return out;
}

fn keysOf(arena: Allocator, n: ?*const Node) Allocator.Error![]const []const u8 {
    const obj = n orelse return &.{};
    if (obj.data != .object) return &.{};
    const out = try arena.alloc([]const u8, obj.data.object.len);
    for (obj.data.object, out) |f, *o| o.* = f.key;
    return out;
}

/// A set's `canvas` and `params` in the manifest: they replace the canvas
/// fields and the param defaults of the set's own copy of the design. Values
/// are literals [1101, 1103, 2002, 2006].
fn applyOverrides(arena: Allocator, diags: *diag.List, src: diag.Source, root: *const Node, set: *const Node, d: *Design) Allocator.Error!void {
    if (set.get("canvas")) |cn| {
        if (cn.data != .object) {
            try diags.at(.err, 1103, src, cn.pos, try pointer(arena, root, cn.pos), "\"canvas\" must be an object", null);
        } else {
            const known = [_][]const u8{ "width", "height", "background", "dpi", "bleed" };
            for (cn.data.object) |*f| {
                const path = try pointer(arena, root, f.key_pos);
                var ok = false;
                for (known) |k| if (std.mem.eql(u8, k, f.key)) {
                    ok = true;
                };
                if (!ok) {
                    try diags.at(.err, 1101, src, f.key_pos, path, try diags.fmt("unknown field '{s}' in a set's canvas", .{f.key}), diag.suggest(arena, f.key, &known));
                    continue;
                }
                if (std.mem.eql(u8, f.key, "background")) {
                    const c = if (f.value.data == .string) value.Color.parseHex(f.value.data.string) else null;
                    if (c == null) {
                        try diags.at(.err, 1103, src, f.value.pos, path, "background must be a color string like \"#RRGGBB\"", null);
                        continue;
                    }
                    d.background = try design_mod.constProp(arena, .{ .color = c.? }, f.value.pos);
                    continue;
                }
                const x = if (f.value.data == .number) f.value.data.number else {
                    try diags.at(.err, 1103, src, f.value.pos, path, try diags.fmt("{s} must be a number", .{f.key}), "an override is a plain number, not an expression");
                    continue;
                };
                const wh = std.mem.eql(u8, f.key, "width") or std.mem.eql(u8, f.key, "height");
                if ((wh and x <= 0) or x < 0) {
                    try diags.at(.err, 1103, src, f.value.pos, path, try diags.fmt("{s} must be {s}", .{ f.key, if (wh) "more than 0" else "0 or more" }), null);
                    continue;
                }
                const prop = try design_mod.constProp(arena, .{ .number = x }, f.value.pos);
                if (std.mem.eql(u8, f.key, "width")) d.canvas_w = prop else if (std.mem.eql(u8, f.key, "height")) d.canvas_h = prop else if (std.mem.eql(u8, f.key, "dpi")) d.dpi = prop else d.bleed = prop;
            }
        }
    }
    if (set.get("params")) |pn| {
        if (pn.data != .object) {
            try diags.at(.err, 1103, src, pn.pos, try pointer(arena, root, pn.pos), "\"params\" must be an object of param name to default", null);
            return;
        }
        const params = try arena.dupe(design_mod.Param, d.params);
        var names: std.ArrayList([]const u8) = .empty;
        for (params) |p| try names.append(arena, p.name);
        for (pn.data.object) |*f| {
            const path = try pointer(arena, root, f.key_pos);
            const pi = d.findParam(f.key) orelse {
                try diags.at(.err, 1101, src, f.key_pos, path, try diags.fmt("'{s}' is not a param of the design", .{f.key}), diag.suggest(arena, f.key, names.items));
                continue;
            };
            const p = &params[pi];
            switch (try design_mod.convertJson(arena, p, &f.value)) {
                .ok => |v| {
                    if (try design_mod.checkRange(arena, p, v)) |msg| {
                        try diags.at(.err, 2002, src, f.value.pos, path, try diags.fmt("'{s}': {s}", .{ p.name, msg }), null);
                        continue;
                    }
                    p.default = v;
                    p.required = false;
                },
                .bad => |msg| try diags.at(.err, 2006, src, f.value.pos, path, try diags.fmt("'{s}': {s}", .{ p.name, msg }), null),
            }
        }
        d.params = params;
    }
}

fn setName(path: []const u8) []const u8 {
    const base = if (std.mem.lastIndexOfScalar(u8, path, '/')) |i| path[i + 1 ..] else path;
    const dot = std.mem.indexOfScalar(u8, base, '.') orelse base.len;
    return base[0..dot];
}

fn pointer(arena: Allocator, root: *const Node, pos: u32) Allocator.Error![]const u8 {
    return json.pointerTo(arena, root, pos);
}

fn checkPath(arena: Allocator, diags: *diag.List, src: diag.Source, root: *const Node, n: *const Node) Allocator.Error!?[]const u8 {
    if (try normalize(arena, n.data.string)) |p| return p;
    try diags.at(.err, 1203, src, n.pos, try pointer(arena, root, n.pos), try diags.fmt("path '{s}' is outside the project", .{n.data.string}), "paths are relative to the project folder");
    return null;
}

fn isSafeId(id: []const u8) bool {
    if (id.len == 0 or std.mem.eql(u8, id, ".") or std.mem.eql(u8, id, "..")) return false;
    for (id) |ch| {
        if (!(std.ascii.isAlphanumeric(ch) or ch == '.' or ch == '_' or ch == '-')) return false;
    }
    return true;
}

const CardBuilder = struct {
    arena: Allocator,
    diags: *diag.List,
    src: diag.Source,
    d: *const Design,
    ids: std.StringHashMapUnmanaged(void) = .empty,
    cards: std.ArrayList(Card) = .empty,

    fn report(b: *CardBuilder, sev: diag.Severity, code: u16, pos: u32, path: []const u8, msg: []const u8, hint: ?[]const u8) Allocator.Error!void {
        try b.diags.at(sev, code, b.src, pos, path, msg, hint);
    }

    /// Stores a reserved canvas key (`_width` ...) of a card. `num` is null
    /// when the value is not a number.
    fn setCanvas(b: *CardBuilder, cv: *CardCanvas, key: []const u8, num: ?f64, pos: u32, path: []const u8) Allocator.Error!void {
        const x = num orelse {
            try b.report(.err, 2006, pos, path, try b.diags.fmt("'{s}' must be a number", .{key}), "a card's canvas size is a plain number of pixels");
            return;
        };
        const is_size = std.mem.eql(u8, key, "_width") or std.mem.eql(u8, key, "_height");
        if (!std.math.isFinite(x) or (is_size and x < 1) or x < 0 or (std.mem.eql(u8, key, "_dpi") and x > 10000)) {
            const what = if (is_size) "1 or more" else if (std.mem.eql(u8, key, "_dpi")) "from 0 to 10000" else "0 or more";
            try b.report(.err, 2002, pos, path, try b.diags.fmt("'{s}' must be {s}", .{ key, what }), null);
            return;
        }
        if (std.mem.eql(u8, key, "_width")) cv.width = x else if (std.mem.eql(u8, key, "_height")) cv.height = x else if (std.mem.eql(u8, key, "_dpi")) cv.dpi = x else cv.bleed = x;
    }

    fn finish(b: *CardBuilder, n: usize, id_in: ?[]const u8, id_pos: u32, values: []?Value, card_pos: u32, base: []const u8, cv: CardCanvas) Allocator.Error!void {
        const id = id_in orelse try std.fmt.allocPrint(b.arena, "{d:0>3}", .{n + 1});
        if (!isSafeId(id)) {
            try b.report(.err, 2005, id_pos, try b.diags.fmt("{s}/id", .{base}), try b.diags.fmt("card id '{s}' is not safe as a file name", .{id}), "use letters, digits, '.', '_' and '-'");
        } else if (b.ids.contains(id)) {
            try b.report(.err, 2004, id_pos, try b.diags.fmt("{s}/id", .{base}), try b.diags.fmt("duplicate card id '{s}'", .{id}), null);
        } else try b.ids.put(b.arena, id, {});
        for (b.d.params, 0..) |p, i| {
            if (p.required and values[i] == null) {
                try b.report(.err, 2003, card_pos, base, try b.diags.fmt("card '{s}': required param '{s}' is missing", .{ id, p.name }), null);
            }
        }
        try b.cards.append(b.arena, .{ .id = id, .values = values, .pos = card_pos, .canvas = cv });
    }

    fn unknown(b: *CardBuilder, key: []const u8, pos: u32, path: []const u8) Allocator.Error!void {
        var names: std.ArrayList([]const u8) = .empty;
        for (b.d.params) |p| try names.append(b.arena, p.name);
        try b.report(.warning, 2001, pos, path, try b.diags.fmt("'{s}' is not a param of the design; it is ignored", .{key}), diag.suggest(b.arena, key, names.items));
    }

    fn accept(b: *CardBuilder, pi: usize, conv: design_mod.Converted, pos: u32, path: []const u8, values: []?Value) Allocator.Error!void {
        const p = &b.d.params[pi];
        switch (conv) {
            .ok => |v| {
                if (try design_mod.checkRange(b.arena, p, v)) |msg| {
                    try b.report(.err, 2002, pos, path, try b.diags.fmt("'{s}': {s}", .{ p.name, msg }), null);
                }
                values[pi] = v;
            },
            .bad => |msg| try b.report(.err, 2006, pos, path, try b.diags.fmt("'{s}': {s}", .{ p.name, msg }), null),
        }
    }
};

fn loadCardsJson(arena: Allocator, diags: *diag.List, src: diag.Source, d: *const Design) Allocator.Error![]const Card {
    const root = (try design_mod.parseJson(arena, diags, src)) orelse return &.{};
    _ = try design_mod.checkFormat(&root, diags, src);
    var b: CardBuilder = .{ .arena = arena, .diags = diags, .src = src, .d = d };
    const known = [_][]const u8{ "$schema", "format", "name", "note", "design", "cards" };
    for (root.data.object) |f| {
        var ok = false;
        for (known) |k| if (std.mem.eql(u8, k, f.key)) {
            ok = true;
        };
        if (!ok) try b.report(.err, 1101, f.key_pos, try pointer(arena, &root, f.key_pos), try diags.fmt("unknown field '{s}' in card data", .{f.key}), diag.suggest(arena, f.key, &known));
    }
    const cards = root.get("cards") orelse {
        try b.report(.err, 1102, root.pos, "", "card data needs \"cards\"", null);
        return &.{};
    };
    if (cards.data != .array) {
        try b.report(.err, 1103, cards.pos, "/cards", "\"cards\" must be an array", null);
        return &.{};
    }
    if (cards.data.array.len > limits.current.cards) {
        try b.report(.err, 5001, cards.pos, "/cards", try std.fmt.allocPrint(b.arena, "more than {d} cards in one set", .{limits.current.cards}), null);
        return &.{};
    }
    for (cards.data.array, 0..) |*c, n| {
        const base = try diags.fmt("/cards/{d}", .{n});
        if (c.data != .object) {
            try b.report(.err, 1103, c.pos, base, "a card must be an object", null);
            continue;
        }
        const values = try arena.alloc(?Value, d.params.len);
        @memset(values, null);
        var id: ?[]const u8 = null;
        var id_pos = c.pos;
        var cv: CardCanvas = .{};
        for (c.data.object) |*f| {
            const path = try diags.fmt("{s}/{s}", .{ base, f.key });
            if (CardCanvas.isKey(f.key)) {
                try b.setCanvas(&cv, f.key, if (f.value.data == .number) f.value.data.number else null, f.value.pos, path);
                continue;
            }
            if (std.mem.eql(u8, f.key, "id")) {
                id_pos = f.value.pos;
                switch (f.value.data) {
                    .string => |s| id = s,
                    else => try b.report(.err, 2006, f.value.pos, path, "card id must be a string", null),
                }
                continue;
            }
            const pi = d.findParam(f.key) orelse {
                try b.unknown(f.key, f.key_pos, path);
                continue;
            };
            try b.accept(pi, try design_mod.convertJson(arena, &d.params[pi], &f.value), f.value.pos, path, values);
        }
        try b.finish(n, id, id_pos, values, c.pos, base, cv);
    }
    return b.cards.items;
}

const CsvCell = struct { text: []const u8, pos: u32 };

/// RFC 4180 parser. Returns rows of cells, or reports [1202].
fn parseCsv(arena: Allocator, diags: *diag.List, src: diag.Source) Allocator.Error!?[]const []const CsvCell {
    var rows: std.ArrayList([]const CsvCell) = .empty;
    var row: std.ArrayList(CsvCell) = .empty;
    const s = src.text;
    var i: usize = if (std.mem.startsWith(u8, s, "\xEF\xBB\xBF")) 3 else 0;
    if (i >= s.len) return rows.items;
    while (true) {
        const start = i;
        var cell: std.ArrayList(u8) = .empty;
        if (i < s.len and s[i] == '"') {
            i += 1;
            while (true) {
                if (i >= s.len) {
                    try diags.at(.err, 1202, src, @intCast(start), "", "unterminated quoted field", null);
                    return null;
                }
                if (s[i] == '"') {
                    if (i + 1 < s.len and s[i + 1] == '"') {
                        try cell.append(arena, '"');
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                try cell.append(arena, s[i]);
                i += 1;
            }
            if (i < s.len and s[i] != ',' and s[i] != '\n' and s[i] != '\r') {
                try diags.at(.err, 1202, src, @intCast(i), "", "unexpected character after a quoted field", "quote the whole field and double inner quotes");
                return null;
            }
        } else {
            while (i < s.len and s[i] != ',' and s[i] != '\n' and s[i] != '\r') : (i += 1) {
                if (s[i] == '"') {
                    try diags.at(.err, 1202, src, @intCast(i), "", "quote inside an unquoted field", "quote the whole field and double inner quotes");
                    return null;
                }
            }
            try cell.appendSlice(arena, s[start..i]);
        }
        try row.append(arena, .{ .text = cell.items, .pos = @intCast(start) });
        if (i < s.len and s[i] == ',') {
            i += 1;
            continue;
        }
        // End of record.
        if (i < s.len and s[i] == '\r') i += 1;
        if (i < s.len and s[i] == '\n') i += 1;
        if (!(row.items.len == 1 and row.items[0].text.len == 0)) try rows.append(arena, row.items);
        row = .empty;
        if (i >= s.len) break;
    }
    return rows.items;
}

fn loadCsv(arena: Allocator, diags: *diag.List, src: diag.Source, d: *const Design) Allocator.Error![]const Card {
    const rows = (try parseCsv(arena, diags, src)) orelse return &.{};
    if (rows.len == 0) {
        try diags.at(.err, 1202, src, 0, "", "the CSV file needs a header row", null);
        return &.{};
    }
    if (rows.len - 1 > limits.current.cards) {
        try diags.at(.err, 5001, src, 0, "", try std.fmt.allocPrint(arena, "more than {d} cards in one set", .{limits.current.cards}), null);
        return &.{};
    }
    var b: CardBuilder = .{ .arena = arena, .diags = diags, .src = src, .d = d };
    const header = rows[0];
    const col_param = try arena.alloc(?usize, header.len);
    var id_col: ?usize = null;
    const col_canvas = try arena.alloc(?[]const u8, header.len);
    for (header, 0..) |h, ci| {
        col_param[ci] = null;
        col_canvas[ci] = null;
        const name = std.mem.trim(u8, h.text, " ");
        if (CardCanvas.isKey(name)) {
            col_canvas[ci] = name;
            continue;
        }
        if (std.mem.eql(u8, name, "id")) {
            id_col = ci;
            continue;
        }
        col_param[ci] = d.findParam(name);
        if (col_param[ci] == null) try b.unknown(name, h.pos, try diags.fmt("/0/{d}", .{ci}));
    }
    for (rows[1..], 0..) |r, n| {
        if (r.len != header.len) {
            try diags.at(.err, 1202, src, r[0].pos, try diags.fmt("/{d}", .{n + 1}), try diags.fmt("row has {d} fields, the header has {d}", .{ r.len, header.len }), null);
            continue;
        }
        const values = try arena.alloc(?Value, d.params.len);
        @memset(values, null);
        var id: ?[]const u8 = null;
        var id_pos = r[0].pos;
        var cv: CardCanvas = .{};
        for (r, 0..) |cell, ci| {
            if (col_canvas[ci]) |key| {
                if (cell.text.len == 0) continue;
                const t = std.mem.trim(u8, cell.text, " ");
                try b.setCanvas(&cv, key, std.fmt.parseFloat(f64, t) catch null, cell.pos, try diags.fmt("/{d}/{s}", .{ n + 1, key }));
                continue;
            }
            if (id_col != null and ci == id_col.?) {
                if (cell.text.len > 0) id = cell.text;
                id_pos = cell.pos;
                continue;
            }
            const pi = col_param[ci] orelse continue;
            if (cell.text.len == 0) continue;
            const path = try diags.fmt("/{d}/{s}", .{ n + 1, d.params[pi].name });
            try b.accept(pi, try design_mod.convertText(arena, &d.params[pi], cell.text), cell.pos, path, values);
        }
        try b.finish(n, id, id_pos, values, r[0].pos, try diags.fmt("/{d}", .{n + 1}), cv);
    }
    return b.cards.items;
}

test "normalize" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    try std.testing.expectEqualStrings("a/c", (try normalize(a, "a/./b/../c")).?);
    try std.testing.expect((try normalize(a, "../x")) == null);
    try std.testing.expect((try normalize(a, "/etc/passwd")) == null);
}

test "csv" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const rows = (try parseCsv(a, &diags, .{ .file = "x.csv", .text = "id,t\r\n1,\"a, \"\"b\"\"\"\n2,c\n" })).?;
    try std.testing.expectEqual(@as(usize, 3), rows.len);
    try std.testing.expectEqualStrings("a, \"b\"", rows[1][1].text);
}

fn testProject(arena: Allocator, mem: *MemFs, diags: *diag.List) !Project {
    return load(arena, mem.vfs(), diags);
}

const test_design = "{\"format\":1,\"name\":\"t\",\"canvas\":{\"width\":10,\"height\":10},\"layers\":[{\"id\":\"r\",\"type\":\"rect\",\"box\":{\"x\":0,\"y\":0,\"w\":5,\"h\":5},\"fill\":\"#000000\"}]}";

test "sets are discovered unless the manifest turns it off" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json", test_design);
    try mem.put("designs/b.design.json", test_design);
    try mem.put("cards/b.cards.json", "{\"format\":1,\"design\":\"designs/b.design.json\",\"cards\":[]}");
    {
        var diags = diag.List.init(a);
        const p = try testProject(a, &mem, &diags);
        try std.testing.expectEqual(@as(usize, 2), p.sets.len);
    }
    try mem.put("yoshida.json", "{\"format\":1,\"discover\":false,\"sets\":[{\"name\":\"only\",\"design\":\"designs/a.design.json\"}]}");
    {
        var diags = diag.List.init(a);
        const p = try testProject(a, &mem, &diags);
        try std.testing.expectEqual(@as(usize, 1), p.sets.len);
        try std.testing.expectEqualStrings("only", p.sets[0].name);
        try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    }
    try mem.put("yoshida.json", "{\"format\":1,\"discover\":3}");
    {
        var diags = diag.List.init(a);
        _ = try testProject(a, &mem, &diags);
        try std.testing.expect(diags.errorCount() > 0);
    }
}

test "a set's title is its manifest title or null, and must be text" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json", test_design);
    try mem.put("yoshida.json", "{\"format\":1,\"sets\":[{\"name\":\"x\",\"design\":\"designs/a.design.json\",\"title\":\"Red monsters\"},{\"name\":\"y\",\"design\":\"designs/a.design.json\"}]}");
    var diags = diag.List.init(a);
    const p = try testProject(a, &mem, &diags);
    try std.testing.expectEqualStrings("Red monsters", p.sets[0].title.?);
    try std.testing.expectEqualStrings("x", p.sets[0].name);
    try std.testing.expect(p.sets[1].title == null);
    try mem.put("yoshida.json", "{\"format\":1,\"sets\":[{\"design\":\"designs/a.design.json\",\"title\":3}]}");
    var d2 = diag.List.init(a);
    _ = try testProject(a, &mem, &d2);
    try std.testing.expect(d2.errorCount() > 0);
}

test "a set's group is its manifest group or null" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json", test_design);
    try mem.put("yoshida.json", "{\"format\":1,\"sets\":[{\"name\":\"x\",\"design\":\"designs/a.design.json\",\"group\":\"Monsters\"},{\"name\":\"y\",\"design\":\"designs/a.design.json\"}]}");
    var diags = diag.List.init(a);
    const p = try testProject(a, &mem, &diags);
    try std.testing.expectEqual(@as(usize, 2), p.sets.len);
    try std.testing.expectEqualStrings("Monsters", p.sets[0].group.?);
    try std.testing.expect(p.sets[1].group == null);
    try mem.put("yoshida.json", "{\"format\":1,\"sets\":[{\"design\":\"designs/a.design.json\",\"group\":3}]}");
    var d2 = diag.List.init(a);
    _ = try testProject(a, &mem, &d2);
    try std.testing.expect(d2.errorCount() > 0);
}

test "a design imports params and consts from a definitions file and may override them" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("shared/common.defs.json",
        \\{ "format": 1,
        \\  "params": { "title": { "type": "text", "default": "Shared" }, "cost": { "type": "integer", "default": 1 } },
        \\  "consts": { "pad": 12 } }
    );
    try mem.put("designs/a.design.json",
        \\{ "format": 1, "name": "a", "import": ["shared/common.defs.json"],
        \\  "canvas": { "width": 100, "height": 100 },
        \\  "params": { "cost": { "type": "integer", "default": 5 }, "own": { "type": "text", "default": "x" } },
        \\  "consts": { "wide": "pad * 2" },
        \\  "layers": [ { "id": "t", "type": "rect", "box": { "x": "pad", "y": 0, "w": "wide", "h": "cost" } } ] }
    );
    try mem.put("cards/a.cards.json", "{\"format\":1,\"design\":\"designs/a.design.json\",\"cards\":[{\"id\":\"1\",\"title\":\"Hi\"}]}");
    var diags = diag.List.init(a);
    const p = try testProject(a, &mem, &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expectEqual(@as(usize, 1), p.sets.len);
    const d = p.sets[0].design;
    try std.testing.expectEqual(@as(usize, 3), d.params.len);
    try std.testing.expectEqualStrings("title", d.params[0].name);
    try std.testing.expectEqualStrings("cost", d.params[1].name);
    try std.testing.expectEqualStrings("own", d.params[2].name);
    // The design's own `cost` replaced the imported one.
    try std.testing.expectEqual(@as(f64, 5), d.params[1].default.?.number);
    try std.testing.expect(p.sets[0].cards[0].values[0] != null);
}

test "imports: a missing file is 1201, an error in the shared file names that file" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json",
        \\{ "format": 1, "name": "a", "import": ["shared/none.defs.json", "shared/bad.defs.json"],
        \\  "canvas": { "width": 100, "height": 100 }, "layers": [] }
    );
    try mem.put("shared/bad.defs.json", "{ \"format\": 1, \"params\": { \"x\": { \"type\": \"nope\" } } }");
    var diags = diag.List.init(a);
    _ = try testProject(a, &mem, &diags);
    var missing = false;
    var in_shared = false;
    for (diags.items.items) |dg| {
        if (dg.code == 1201) missing = true;
        if (std.mem.eql(u8, dg.file, "shared/bad.defs.json") and dg.severity == .err) in_shared = true;
    }
    try std.testing.expect(missing);
    try std.testing.expect(in_shared);
}

test "a set overrides the canvas and param defaults of its design" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json",
        \\{ "format": 1, "name": "a", "canvas": { "width": 100, "height": 60 },
        \\  "params": { "title": { "type": "text", "default": "Plain" }, "n": { "type": "integer", "default": 1, "max": 9 } },
        \\  "layers": [ { "id": "t", "type": "rect", "box": { "x": 0, "y": 0, "w": 5, "h": 5 }, "fill": "#000000" } ] }
    );
    try mem.put("yoshida.json",
        \\{ "format": 1, "sets": [
        \\  { "name": "plain", "design": "designs/a.design.json" },
        \\  { "name": "big", "design": "designs/a.design.json",
        \\    "canvas": { "width": 200, "background": "#FF0000" }, "params": { "title": "Big", "n": 4 } }
        \\] }
    );
    var diags = diag.List.init(a);
    const p = try testProject(a, &mem, &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expectEqual(@as(usize, 2), p.sets.len);
    const plain = p.sets[0].design;
    const big = p.sets[1].design;
    try std.testing.expect(plain != big);
    try std.testing.expectEqualStrings("Plain", plain.params[0].default.?.text);
    try std.testing.expectEqualStrings("Big", big.params[0].default.?.text);
    try std.testing.expectEqual(@as(f64, 4), big.params[1].default.?.number);
    try std.testing.expectEqual(@as(f64, 1), plain.params[1].default.?.number);
    try std.testing.expectEqual(@as(f64, 200), big.canvas_w.?.node.data.number);
    try std.testing.expectEqual(@as(f64, 100), plain.canvas_w.?.node.data.number);
    try std.testing.expectEqual(@as(f64, 60), big.canvas_h.?.node.data.number);
}

test "set overrides: unknown params, wrong types and out of range values are errors" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json", test_design);
    try mem.put("yoshida.json", "{\"format\":1,\"sets\":[{\"name\":\"x\",\"design\":\"designs/a.design.json\",\"canvas\":{\"width\":-1,\"hight\":5,\"background\":\"red\",\"dpi\":\"300\"},\"params\":{\"nope\":1}}]}");
    var diags = diag.List.init(a);
    _ = try testProject(a, &mem, &diags);
    // width, hight, background, dpi and the unknown param.
    try std.testing.expectEqual(@as(usize, 5), diags.errorCount());
}

test "a component can be included twice with an id_prefix" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("components/pill.component.json",
        \\{ "format": 1, "layers": [
        \\  { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": 20, "h": 10 }, "fill": "#000000" },
        \\  { "id": "cap", "type": "rect", "extends": "bg", "box": { "x": "@bg.bounds.right + 2", "y": 0, "w": 4, "h": 10 } }
        \\] }
    );
    const two =
        \\{ "format": 1, "name": "a", "canvas": { "width": 100, "height": 100 },
        \\  "layers": [
        \\    { "id": "one", "type": "group", "include": "components/pill.component.json", "id_prefix": "a_" },
        \\    { "id": "two", "type": "group", "include": "components/pill.component.json", "id_prefix": "b_", "translate": { "x": 0, "y": 20 } }
        \\  ] }
    ;
    try mem.put("designs/a.design.json", two);
    var diags = diag.List.init(a);
    const p = try testProject(a, &mem, &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    const d = p.sets[0].design;
    var ids: std.ArrayList([]const u8) = .empty;
    for (d.layers) |ly| try ids.append(a, ly.id);
    try std.testing.expectEqual(@as(usize, 6), ids.items.len);
    try std.testing.expectEqualStrings("a_bg", ids.items[1]);
    try std.testing.expectEqualStrings("a_cap", ids.items[2]);
    try std.testing.expectEqualStrings("b_cap", ids.items[5]);

    // Without a prefix the second include repeats the ids.
    const once = try std.mem.replaceOwned(u8, a, two, ", \"id_prefix\": \"b_\"", "");
    try mem.put("designs/a.design.json", try std.mem.replaceOwned(u8, a, once, ", \"id_prefix\": \"a_\"", ""));
    var d2 = diag.List.init(a);
    _ = try testProject(a, &mem, &d2);
    try std.testing.expect(countCodeIn(&d2, 1108) > 0);

    // A prefix that is not an id is 1103; a prefix on a group without include is 1101.
    try mem.put("designs/a.design.json", "{ \"format\": 1, \"name\": \"a\", \"canvas\": { \"width\": 10, \"height\": 10 }, \"layers\": [ { \"id\": \"g\", \"type\": \"group\", \"include\": \"components/pill.component.json\", \"id_prefix\": \"A-\" }, { \"id\": \"h\", \"type\": \"group\", \"id_prefix\": \"x\", \"layers\": [] } ] }");
    var d3 = diag.List.init(a);
    _ = try testProject(a, &mem, &d3);
    try std.testing.expectEqual(@as(usize, 1), countCodeIn(&d3, 1103));
    try std.testing.expectEqual(@as(usize, 1), countCodeIn(&d3, 1101));
}

fn countCodeIn(diags: *const diag.List, code: u16) usize {
    var n: usize = 0;
    for (diags.items.items) |dg| {
        if (dg.code == code) n += 1;
    }
    return n;
}

test "card canvas keys: JSON and CSV overrides, bad values are diagnostics" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json", test_design);
    try mem.put("cards/a.cards.json",
        \\{ "format": 1, "design": "designs/a.design.json", "cards": [
        \\  { "id": "ok", "_width": 50, "_dpi": 300 },
        \\  { "id": "none" },
        \\  { "id": "text", "_width": "wide" },
        \\  { "id": "zero", "_height": 0 },
        \\  { "id": "neg", "_bleed": -1 }
        \\] }
    );
    var diags = diag.List.init(a);
    const p = try testProject(a, &mem, &diags);
    const cards = p.sets[0].cards;
    try std.testing.expectEqual(@as(f64, 50), cards[0].canvas.width.?);
    try std.testing.expectEqual(@as(f64, 300), cards[0].canvas.dpi.?);
    try std.testing.expect(cards[0].canvas.height == null);
    try std.testing.expect(cards[1].canvas.width == null);
    try std.testing.expect(cards[2].canvas.width == null);
    var wrong_type = false;
    var out_of_range: usize = 0;
    var unknown: usize = 0;
    for (diags.items.items) |dg| {
        if (dg.code == 2006) wrong_type = true;
        if (dg.code == 2002) out_of_range += 1;
        if (dg.code == 2001) unknown += 1;
    }
    try std.testing.expect(wrong_type);
    try std.testing.expectEqual(@as(usize, 2), out_of_range);
    try std.testing.expectEqual(@as(usize, 0), unknown);

    var mem2 = MemFs.init(std.testing.allocator);
    defer mem2.deinit();
    try mem2.put("designs/a.design.json", test_design);
    try mem2.put("cards/a.cards.csv", "id,_width,_height\none,40,\ntwo,,x\n");
    try mem2.put("yoshida.json", "{\"format\":1,\"sets\":[{\"name\":\"x\",\"design\":\"designs/a.design.json\",\"cards\":\"cards/a.cards.csv\"}]}");
    var diags2 = diag.List.init(a);
    const p2 = try testProject(a, &mem2, &diags2);
    try std.testing.expectEqual(@as(f64, 40), p2.sets[0].cards[0].canvas.width.?);
    try std.testing.expect(p2.sets[0].cards[0].canvas.height == null);
    try std.testing.expect(p2.sets[0].cards[1].canvas.height == null);
    try std.testing.expectEqual(@as(usize, 1), diags2.errorCount());
}

test "functions and fonts of definitions files and components; the design's own win" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("shared/a.defs.json",
        \\{ "format": 1, "functions": { "double": { "args": ["x"], "expr": "x * 2" }, "same": { "expr": "1" } },
        \\  "fonts": { "title": "fonts/a.ttf" } }
    );
    try mem.put("shared/b.defs.json",
        \\{ "format": 1, "functions": { "double": { "args": ["x"], "expr": "x + x" }, "same": { "expr": "1" } },
        \\  "fonts": { "title": "fonts/b.ttf" } }
    );
    try mem.put("parts/c.component.json",
        \\{ "format": 1, "params": { "w": { "type": "number", "default": 4 } },
        \\  "functions": { "half": { "args": ["x"], "expr": "x / 2" } }, "fonts": { "body": "fonts/c.ttf" },
        \\  "layers": [ { "id": "t", "type": "text", "text": "x", "font": "body", "size": "half(double(w))", "at": { "x": 0, "y": 0 } } ] }
    );
    const design =
        \\{ "format": 1, "name": "a", "import": ["shared/a.defs.json", "shared/b.defs.json"],
        \\  "canvas": { "width": 100, "height": 100 },
        \\  "functions": { "double": { "args": ["x"], "expr": "x * 3" } },
        \\  "fonts": { "title": "fonts/own.ttf" },
        \\  "layers": [ { "id": "g", "type": "group", "include": "parts/c.component.json" },
        \\    { "id": "u", "type": "text", "text": "y", "font": "title", "size": "same() + half(2)", "at": { "x": 0, "y": 0 } } ] }
    ;
    try mem.put("designs/a.design.json", design);
    var diags = diag.List.init(a);
    const p = try testProject(a, &mem, &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    const d = p.sets[0].design;
    // Shared functions first, the design's own last; the design's `double` wins.
    try std.testing.expectEqual(@as(usize, 3), d.functions.len);
    try std.testing.expectEqualStrings("same", d.functions[0].name);
    try std.testing.expectEqualStrings("half", d.functions[1].name);
    try std.testing.expectEqualStrings("double", d.functions[2].name);
    // The design's own fonts first; shared font paths are project paths.
    try std.testing.expectEqual(@as(usize, 2), d.fonts.len);
    try std.testing.expectEqualStrings("fonts/own.ttf", d.findFont("title").?.path);
    try std.testing.expectEqualStrings("fonts/c.ttf", d.findFont("body").?.path);
    try std.testing.expectEqualStrings("parts/c.component.json", d.locate(d.findFont("body").?.pos).file);

    // Without the design's own: two different definitions are 1119 at the second.
    const bare = try std.mem.replaceOwned(u8, a, design, "\"functions\": { \"double\": { \"args\": [\"x\"], \"expr\": \"x * 3\" } },\n  \"fonts\": { \"title\": \"fonts/own.ttf\" },", "");
    try mem.put("designs/a.design.json", bare);
    var d2 = diag.List.init(a);
    _ = try testProject(a, &mem, &d2);
    try std.testing.expectEqual(@as(usize, 2), d2.errorCount());
    for (d2.items.items) |dg| {
        try std.testing.expectEqual(@as(u16, 1119), dg.code);
        try std.testing.expectEqualStrings("shared/b.defs.json", dg.file);
        try std.testing.expect(std.mem.indexOf(u8, dg.message, "shared/a.defs.json") != null);
    }

    // A component's function cannot read the component's params.
    try mem.put("designs/a.design.json", design);
    try mem.put("parts/c.component.json",
        \\{ "format": 1, "params": { "w": { "type": "number", "default": 4 } },
        \\  "functions": { "half": { "expr": "w / 2" } },
        \\  "layers": [ { "id": "t", "type": "rect", "box": { "x": 0, "y": 0, "w": "half()", "h": 1 } } ] }
    );
    var d3 = diag.List.init(a);
    _ = try testProject(a, &mem, &d3);
    try std.testing.expect(countCodeIn(&d3, 3002) > 0);
}

test "a component on its own: its params are the set's, values like a card" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("c/pill.component.json",
        \\{ "format": 1, "name": "Pill",
        \\  "params": { "w": { "type": "number", "default": 4, "max": 50 }, "label": { "type": "text" } },
        \\  "functions": { "f": { "expr": "1" } },
        \\  "layers": [ { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": "w * f()", "h": 1 }, "fill": "#000000" },
        \\    { "id": "inner", "type": "group", "include": "c/dot.component.json" } ] }
    );
    try mem.put("c/dot.component.json",
        \\{ "format": 1, "layers": [ { "id": "dot", "type": "rect", "box": { "x": 0, "y": 0, "w": "w", "h": 1 } } ] }
    );
    try mem.put("c/host.component.json",
        \\{ "format": 1, "layers": [ { "id": "x", "type": "rect", "box": { "x": 0, "y": 0, "w": "outside", "h": 1 } } ] }
    );
    var diags = diag.List.init(a);
    const values = switch (try json.parse(a, "{ \"w\": 9, \"label\": \"Hi\", \"gone\": 1 }")) {
        .ok => |n| n,
        .err => unreachable,
    };
    const set = (try componentSet(a, mem.vfs(), &diags, "c/pill.component.json", .{ .width = 300, .height = 120, .values = &values })).?;
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expect(set.ok);
    try std.testing.expectEqualStrings("component:c/pill.component.json", set.name);
    const d = set.design;
    try std.testing.expectEqualStrings("Pill", d.name);
    try std.testing.expectEqual(@as(usize, 2), d.params.len);
    try std.testing.expect(d.params[1].required);
    try std.testing.expectEqual(@as(f64, 9), set.cards[0].values[0].?.number);
    try std.testing.expectEqualStrings("Hi", set.cards[0].values[1].?.text);
    try std.testing.expectEqual(@as(f64, 300), d.canvas_w.?.node.data.number);

    var bad = diag.List.init(a);
    const big = switch (try json.parse(a, "{ \"w\": 99, \"label\": 3 }")) {
        .ok => |n| n,
        .err => unreachable,
    };
    const s2 = (try componentSet(a, mem.vfs(), &bad, "c/pill.component.json", .{ .values = &big })).?;
    try std.testing.expect(!s2.ok);
    try std.testing.expectEqual(@as(usize, 1), countCodeIn(&bad, 2002));
    try std.testing.expectEqual(@as(usize, 1), countCodeIn(&bad, 2006));

    const list = try components(a, mem.vfs());
    try std.testing.expectEqual(@as(usize, 3), list.len);
    try std.testing.expectEqualStrings("c/dot.component.json", list[0].path);
    // dot reads `w`: not a name of its own, so it needs the design around it.
    try std.testing.expect(!list[0].ok);
    try std.testing.expect(!list[1].ok);
    try std.testing.expectEqualStrings("Pill", list[2].name);
    try std.testing.expect(list[2].ok);
    try std.testing.expectEqual(@as(usize, 2), list[2].params.len);
    try std.testing.expectEqualStrings("f", list[2].functions[0]);
}

test "a set's sheet and back: parsed, and names checked [1121]" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json", test_design);
    try mem.put("cards/a.cards.json", "{\"format\":1,\"design\":\"designs/a.design.json\",\"cards\":[{\"id\":\"x\"},{\"id\":\"hidden\"}]}");
    try mem.put("cards/b.cards.json", "{\"format\":1,\"design\":\"designs/a.design.json\",\"cards\":[{\"id\":\"blue\"},{\"id\":\"red\"}]}");
    const good =
        \\{ "format": 1, "sets": [
        \\  { "name": "fronts", "design": "designs/a.design.json", "cards": "cards/a.cards.json",
        \\    "sheet": { "cols": 10, "rows": 7, "last": "back" }, "back": "backs:red" },
        \\  { "name": "hide", "design": "designs/a.design.json", "cards": "cards/a.cards.json",
        \\    "sheet": { "cols": 2, "rows": 2, "last": "card:hidden" } },
        \\  { "name": "backs", "design": "designs/a.design.json", "cards": "cards/b.cards.json", "back": "backs" }
        \\] }
    ;
    try mem.put("yoshida.json", good);
    {
        var diags = diag.List.init(a);
        const p = try testProject(a, &mem, &diags);
        try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
        const f = p.findSet("fronts").?;
        try std.testing.expect(f.ok);
        try std.testing.expectEqual(@as(u32, 10), f.sheet.?.cols);
        try std.testing.expectEqual(@as(u32, 7), f.sheet.?.rows);
        try std.testing.expect(f.sheet.?.last == .back);
        try std.testing.expectEqualStrings("backs", f.back.?.set);
        try std.testing.expectEqualStrings("red", f.back.?.card.?);
        const bc = try p.findBack(f.back.?);
        try std.testing.expectEqualStrings("backs", bc.set.name);
        try std.testing.expectEqual(@as(usize, 1), bc.index);
        try std.testing.expectEqualStrings("hidden", p.findSet("hide").?.sheet.?.last.card);
        try std.testing.expect(p.findSet("hide").?.back == null);
        try std.testing.expectEqual(@as(usize, 0), (try p.findBack(p.findSet("backs").?.back.?)).index);
    }
    const Case = struct { from: []const u8, to: []const u8, code: u16 };
    for ([_]Case{
        // Names that do not exist, last back without a back, no room.
        .{ .from = "\"back\": \"backs:red\"", .to = "\"back\": \"bakcs\"", .code = 1121 },
        .{ .from = "\"back\": \"backs:red\"", .to = "\"back\": \"backs:green\"", .code = 1121 },
        .{ .from = "\"last\": \"card:hidden\"", .to = "\"last\": \"card:gone\"", .code = 1121 },
        .{ .from = "\"last\": \"card:hidden\"", .to = "\"last\": \"back\"", .code = 1121 },
        .{ .from = "\"cols\": 2, \"rows\": 2", .to = "\"cols\": 1, \"rows\": 1", .code = 1121 },
        // Shapes.
        .{ .from = "\"back\": \"backs:red\"", .to = "\"back\": \"backs:\"", .code = 1103 },
        .{ .from = "\"back\": \"backs:red\"", .to = "\"back\": 3", .code = 1103 },
        .{ .from = "\"cols\": 2, \"rows\": 2", .to = "\"cols\": 2, \"rows\": 101", .code = 1103 },
        .{ .from = "\"cols\": 2, \"rows\": 2", .to = "\"cols\": 2.5, \"rows\": 2", .code = 1103 },
        .{ .from = "\"cols\": 2, \"rows\": 2", .to = "\"cols\": 2", .code = 1103 },
        .{ .from = "\"last\": \"card:hidden\"", .to = "\"last\": \"Back\"", .code = 1103 },
        .{ .from = "\"last\": \"card:hidden\"", .to = "\"lats\": \"back\"", .code = 1101 },
        .{ .from = "\"sheet\": { \"cols\": 2, \"rows\": 2, \"last\": \"card:hidden\" }", .to = "\"sheet\": \"2x2\"", .code = 1103 },
    }) |c| {
        try mem.put("yoshida.json", try std.mem.replaceOwned(u8, a, good, c.from, c.to));
        var diags = diag.List.init(a);
        const p = try testProject(a, &mem, &diags);
        std.testing.expectEqual(@as(usize, 1), diags.errorCount()) catch |e| {
            std.debug.print("case {s}: {d} errors\n", .{ c.to, diags.errorCount() });
            return e;
        };
        try std.testing.expectEqual(c.code, diags.items.items[0].code);
        try std.testing.expectEqualStrings("yoshida.json", diags.items.items[0].file);
        var bad: usize = 0;
        for (p.sets) |s| {
            if (!s.ok) bad += 1;
        }
        try std.testing.expectEqual(@as(usize, 1), bad);
    }
}
