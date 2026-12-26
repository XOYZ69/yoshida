//! Translation: the project's `languages`, one strings file per target
//! language (`lang/<code>.strings.json`), and a project with those strings
//! in place of the source texts (docs: site/content/docs/translation.md).
//!
//!     { "format": 1, "lang": "en",
//!       "cards": { "cards/cocktails.cards.json": { "002": { "cocktail_name": "Bird of Paradise" } } },
//!       "designs": { "designs/cocktail.design.json": { "strength_label.text": "STRENGTH" } } }
//!
//! Card texts are keyed by card file (the design file for a set without
//! card data), card id and field: a text param by its name, a text field of
//! a list item by `param.index.field` or `param.key.field` (the key is the
//! item's first text field in the source language). Design texts are the
//! `text` of text layers, keyed by the file the layer is written in (a
//! design or a component) and `id.text`; they are templates like the
//! source. A text param or item field with `translate: false` is never
//! translated. A missing string falls back to the source text [1124].

const std = @import("std");
const json = @import("json.zig");
const diag = @import("diag.zig");
const expr = @import("expr.zig");
const value = @import("value.zig");
const design_mod = @import("design.zig");
const project = @import("project.zig");
const Allocator = std.mem.Allocator;
const Node = json.Node;
const Value = value.Value;
const Design = design_mod.Design;

/// `"languages": { "source": "de", "targets": ["en", "fr"] }` in yoshida.json.
pub const Languages = struct {
    source: []const u8,
    targets: []const []const u8 = &.{},

    /// True for the source or one of the targets.
    pub fn has(l: Languages, code: []const u8) bool {
        if (std.mem.eql(u8, l.source, code)) return true;
        for (l.targets) |t| if (std.mem.eql(u8, t, code)) return true;
        return false;
    }
};

/// A language code: 2 or 3 lowercase letters, then optional parts of 1 to
/// 8 letters or digits after '-' ("en", "pt-BR", "zh-Hant").
pub fn validCode(s: []const u8) bool {
    var it = std.mem.splitScalar(u8, s, '-');
    const first = it.next() orelse return false;
    if (first.len < 2 or first.len > 3) return false;
    for (first) |ch| if (ch < 'a' or ch > 'z') return false;
    while (it.next()) |part| {
        if (part.len < 1 or part.len > 8) return false;
        for (part) |ch| if (!std.ascii.isAlphanumeric(ch)) return false;
    }
    return true;
}

/// The strings file of a language.
pub fn stringsPath(arena: Allocator, code: []const u8) Allocator.Error![]const u8 {
    return std.fmt.allocPrint(arena, "lang/{s}.strings.json", .{code});
}

/// Reads `languages` from the manifest [1101, 1102, 1103, 1122].
pub fn parseLanguages(arena: Allocator, diags: *diag.List, src: diag.Source, root: *const Node, n: *const Node) Allocator.Error!?Languages {
    const ptr = struct {
        fn of(a: Allocator, r: *const Node, pos: u32) Allocator.Error![]const u8 {
            return json.pointerTo(a, r, pos);
        }
    }.of;
    if (n.data != .object) {
        try diags.at(.err, 1103, src, n.pos, try ptr(arena, root, n.pos), "\"languages\" must be an object like {\"source\": \"de\", \"targets\": [\"en\"]}", null);
        return null;
    }
    const known = [_][]const u8{ "source", "targets", "note" };
    var ok = true;
    for (n.data.object) |f| {
        for (known) |k| {
            if (std.mem.eql(u8, k, f.key)) break;
        } else {
            ok = false;
            try diags.at(.err, 1101, src, f.key_pos, try ptr(arena, root, f.key_pos), try diags.fmt("unknown field '{s}' in languages", .{f.key}), diag.suggest(arena, f.key, &known));
        }
    }
    const sn = n.get("source") orelse {
        try diags.at(.err, 1102, src, n.pos, try ptr(arena, root, n.pos), "languages needs \"source\": the language the project is written in", "e.g. \"source\": \"en\"");
        return null;
    };
    if (sn.data != .string or !validCode(sn.data.string)) {
        try diags.at(.err, 1122, src, sn.pos, try ptr(arena, root, sn.pos), "the source language must be a language code", "e.g. \"de\", \"en\" or \"pt-BR\"");
        return null;
    }
    var out: Languages = .{ .source = sn.data.string };
    var targets: std.ArrayList([]const u8) = .empty;
    if (n.get("targets")) |tn| {
        if (tn.data != .array) {
            try diags.at(.err, 1103, src, tn.pos, try ptr(arena, root, tn.pos), "\"targets\" must be an array of language codes", null);
            return null;
        }
        for (tn.data.array) |*t| {
            if (t.data != .string or !validCode(t.data.string)) {
                ok = false;
                try diags.at(.err, 1122, src, t.pos, try ptr(arena, root, t.pos), "a target must be a language code", "e.g. \"en\", \"fr\" or \"pt-BR\"");
                continue;
            }
            const code = t.data.string;
            const dup = std.mem.eql(u8, code, out.source) or for (targets.items) |o| {
                if (std.mem.eql(u8, o, code)) break true;
            } else false;
            if (dup) {
                ok = false;
                try diags.at(.err, 1122, src, t.pos, try ptr(arena, root, t.pos), try diags.fmt("'{s}' is listed twice (the source counts too)", .{code}), null);
                continue;
            }
            try targets.append(arena, code);
        }
    }
    out.targets = targets.items;
    return if (ok) out else null;
}

/// A strings file as read: its root, checked to have the right shape.
pub const Strings = struct {
    lang: []const u8,
    src: diag.Source,
    root: Node,
    /// `cards` and `designs`, null when left out (or not objects).
    cards: ?*const Node = null,
    designs: ?*const Node = null,
};

/// Reads `lang/<code>.strings.json`. Null when it is missing (`missing`
/// is set) or cannot be read; shape problems are reported [1001, 1101,
/// 1103, 1104, 1105, 1122].
pub fn loadStrings(arena: Allocator, diags: *diag.List, vfs: project.Vfs, code: []const u8, missing: *bool) Allocator.Error!?Strings {
    const path = try stringsPath(arena, code);
    const text = vfs.read(path) orelse {
        missing.* = true;
        return null;
    };
    const src: diag.Source = .{ .file = path, .text = text };
    const root = (try design_mod.parseJson(arena, diags, src)) orelse return null;
    var s: Strings = .{ .lang = code, .src = src, .root = root };
    const r = &s.root;
    _ = try design_mod.checkFormat(r, diags, src);
    const known = [_][]const u8{ "$schema", "format", "lang", "note", "cards", "designs" };
    for (r.data.object) |f| {
        for (known) |k| {
            if (std.mem.eql(u8, k, f.key)) break;
        } else try diags.at(.err, 1101, src, f.key_pos, try json.pointerTo(arena, r, f.key_pos), try diags.fmt("unknown field '{s}' in a strings file", .{f.key}), diag.suggest(arena, f.key, &known));
    }
    if (r.get("lang")) |ln| {
        if (ln.data != .string or !std.mem.eql(u8, ln.data.string, code)) try diags.at(.err, 1122, src, ln.pos, "/lang", try diags.fmt("this file is for '{s}': its \"lang\" must be \"{s}\"", .{ code, code }), null);
    } else try diags.at(.err, 1102, src, r.pos, "", try diags.fmt("a strings file needs \"lang\": \"{s}\"", .{code}), null);
    if (r.get("cards")) |cn| {
        // file -> id -> field -> text
        if (try shape(arena, diags, src, r, cn, 3, "\"cards\" must be an object: card file, then card id, then field to text")) s.cards = cn;
    }
    if (r.get("designs")) |dn| {
        // file -> key -> text
        if (try shape(arena, diags, src, r, dn, 2, "\"designs\" must be an object: design or component file, then \"layer.text\" to text")) s.designs = dn;
    }
    return s;
}

/// Checks that `n` is `depth` levels of objects with texts at the bottom;
/// false when its top is not an object. Wrong entries below are reported.
fn shape(arena: Allocator, diags: *diag.List, src: diag.Source, root: *const Node, n: *const Node, depth: u8, msg: []const u8) Allocator.Error!bool {
    if (n.data != .object) {
        try diags.at(.err, 1103, src, n.pos, try json.pointerTo(arena, root, n.pos), msg, null);
        return false;
    }
    for (n.data.object) |*f| {
        if (depth == 1) {
            if (f.value.data != .string) try diags.at(.err, 1103, src, f.value.pos, try json.pointerTo(arena, root, f.value.pos), try diags.fmt("'{s}' must be a text, found {s}", .{ f.key, f.value.kindName() }), null);
        } else _ = try shape(arena, diags, src, root, &f.value, depth - 1, msg);
    }
    return true;
}

/// One text of the project that a strings file can translate.
pub const Entry = struct {
    kind: Kind,
    /// The file it is keyed by: a card file (or the design of a set without
    /// card data), or the design or component file a text layer is in.
    file: []const u8,
    /// The card id (cards only).
    card: ?[]const u8 = null,
    /// `field`, `list.0.field` or `layer.text`.
    key: []const u8,
    /// The text in the source language (a template for a design text).
    source: []const u8,
    /// False for a text with no letters in it (numbers, symbols, only
    /// `{…}`), which does not need a translation.
    needed: bool,
    /// Where the source text is written: file, JSON pointer and byte
    /// position in that file (0 when unknown).
    at_file: []const u8,
    at_path: []const u8,
    at_pos: u32,
    /// The set and card (card texts) or layer (design texts) it belongs to.
    set: usize,
    index: usize,
    /// Card texts: param, list item and item field.
    param: usize = 0,
    item: ?usize = null,
    field: usize = 0,
    /// List items: the item's key (its first text field, in the source
    /// language), so a string can name the item by key instead of index.
    item_key: ?[]const u8 = null,

    pub const Kind = enum { card, design };
};

/// True when `s` has a letter outside the markup tags (`<b>`, `</b>`,
/// `<i>`, `</i>`) and `{…}` holes: text that reads differently in another
/// language. Digits, punctuation, currency signs, arrows, stars and other
/// symbols are no letters; a `<` that starts no tag is text.
pub fn hasWords(s: []const u8) bool {
    var depth_hole: usize = 0;
    var i: usize = 0;
    while (i < s.len) {
        const ch = s[i];
        if (depth_hole > 0) {
            if (ch == '{') depth_hole += 1 else if (ch == '}') depth_hole -= 1;
            i += 1;
            continue;
        }
        if (ch == '{') {
            depth_hole = 1;
            i += 1;
            continue;
        }
        if (ch == '<') {
            const tag = for ([_][]const u8{ "<b>", "</b>", "<i>", "</i>" }) |t| {
                if (std.mem.startsWith(u8, s[i..], t)) break t.len;
            } else 0;
            if (tag > 0) {
                i += tag;
                continue;
            }
        }
        if (ch < 0x80) {
            if (std.ascii.isAlphabetic(ch)) return true;
            i += 1;
            continue;
        }
        const n = std.unicode.utf8ByteSequenceLength(ch) catch return true;
        if (i + n > s.len) return true;
        const cp = std.unicode.utf8Decode(s[i .. i + n]) catch return true;
        if (isLetter(cp)) return true;
        i += n;
    }
    return false;
}

/// A letter of a script (not a digit, punctuation mark or symbol), by the
/// Unicode blocks of the scripts in use; good enough to tell "5 €" or
/// "★★★" from a word.
fn isLetter(cp: u21) bool {
    const ranges = [_][2]u21{
        .{ 0xAA, 0xAA }, .{ 0xB5, 0xB5 }, .{ 0xBA, 0xBA },
        .{ 0xC0, 0xD6 },   .{ 0xD8, 0xF6 },   .{ 0xF8, 0x2AF }, // Latin
        .{ 0x370, 0x373 }, .{ 0x376, 0x377 }, .{ 0x37B, 0x37D },
        .{ 0x386, 0x386 }, .{ 0x388, 0x3FF }, // Greek
        .{ 0x400, 0x481 }, .{ 0x48A, 0x52F }, // Cyrillic
        .{ 0x531, 0x556 }, .{ 0x561, 0x587 }, // Armenian
        .{ 0x5D0, 0x5EA }, .{ 0x620, 0x64A }, .{ 0x66E, 0x6D3 }, .{ 0x6FA, 0x6FC }, // Hebrew, Arabic
        .{ 0x900, 0xDFF }, .{ 0xE01, 0xE30 }, .{ 0xE40, 0xE46 }, .{ 0xE81, 0xEDF }, // Indic, Thai, Lao
        .{ 0xF00, 0xF00 }, .{ 0xF40, 0xF6C }, .{ 0x1000, 0x102A }, // Tibetan, Myanmar
        .{ 0x10A0, 0x10FF }, .{ 0x1100, 0x11FF }, .{ 0x1200, 0x137F }, // Georgian, Jamo, Ethiopic
        .{ 0x1780, 0x17B3 }, .{ 0x1E00, 0x1FBC }, .{ 0x1FC2, 0x1FFC }, // Khmer, Latin and Greek extended
        .{ 0x2C00, 0x2DFF }, .{ 0x3041, 0x3096 }, .{ 0x309D, 0x309F }, // Glagolitic, Coptic, hiragana
        .{ 0x30A1, 0x30FA }, .{ 0x30FC, 0x30FF }, .{ 0x3105, 0x312F }, // katakana, bopomofo
        .{ 0x3131, 0x318E }, .{ 0x3400, 0x4DBF }, .{ 0x4E00, 0x9FFF }, // Hangul, CJK
        .{ 0xA000, 0xA48C }, .{ 0xA640, 0xA69D }, .{ 0xA722, 0xA7FF }, // Yi, Cyrillic and Latin extended
        .{ 0xAC00, 0xD7A3 }, .{ 0xF900, 0xFAFF }, .{ 0xFB00, 0xFB4F }, // Hangul, CJK, ligatures
        .{ 0xFB50, 0xFDFB }, .{ 0xFE70, 0xFEFC }, // Arabic forms
        .{ 0xFF21, 0xFF3A }, .{ 0xFF41, 0xFF5A }, .{ 0xFF66, 0xFFDC }, // full and half width
    };
    // The supplementary planes: historic scripts (letters) up to the symbol
    // blocks at 0x1D000, CJK beyond 0x20000.
    if (cp >= 0x10000) return (cp < 0x1D000) or (cp >= 0x20000 and cp < 0x3FFFF);
    for (ranges) |r| if (cp >= r[0] and cp <= r[1]) return true;
    return false;
}

fn templateHasWords(t: expr.Template) bool {
    for (t.parts) |part| switch (part) {
        .lit => |s| if (hasWords(s)) return true,
        .expr => {},
    };
    return false;
}

/// Every translatable text of the project, in set, card and field order;
/// a design text once per file and key (for the first set that draws it).
pub fn collect(arena: Allocator, proj: *const project.Project) Allocator.Error![]Entry {
    var out: std.ArrayList(Entry) = .empty;
    var seen: std.StringHashMapUnmanaged(void) = .empty;
    for (proj.sets, 0..) |*set, si| {
        try cardEntries(arena, set, si, &out);
        const d = set.design;
        for (d.layers, 0..) |*l, li| {
            const e = (try designEntry(arena, d, l, si, li)) orelse continue;
            const k = try std.fmt.allocPrint(arena, "{s}\x00{s}", .{ e.file, e.key });
            if ((try seen.getOrPut(arena, k)).found_existing) continue;
            try out.append(arena, e);
        }
    }
    return out.items;
}

/// The file a set's card texts are keyed by.
fn cardFile(set: *const project.Set) []const u8 {
    return set.cards_path orelse set.design_path;
}

fn cardEntries(arena: Allocator, set: *const project.Set, si: usize, out: *std.ArrayList(Entry)) Allocator.Error!void {
    const d = set.design;
    const file = cardFile(set);
    const csv = std.mem.endsWith(u8, file, ".csv");
    const in_design = set.cards_path == null;
    for (set.cards, 0..) |card, ci| {
        for (d.params, 0..) |p, pi| {
            if (pi >= card.values.len) break;
            const v = card.values[pi] orelse p.default orelse continue;
            // Where the value is written: the card, or the param's default.
            const own = card.values[pi] != null;
            const base_path = if (in_design or !own) try std.fmt.allocPrint(arena, "/params/{s}/default", .{p.name}) else if (csv) "" else try std.fmt.allocPrint(arena, "/cards/{d}/{s}", .{ ci, p.name });
            const at_file = if (own and !in_design) file else d.file;
            const at_pos = if (own and !in_design) card.pos else p.pos;
            switch (p.kind) {
                .text => if (p.translate and v == .text) try out.append(arena, .{
                    .kind = .card,
                    .file = file,
                    .card = card.id,
                    .key = p.name,
                    .source = v.text,
                    .needed = hasWords(v.text),
                    .at_file = at_file,
                    .at_path = base_path,
                    .at_pos = at_pos,
                    .set = si,
                    .index = ci,
                    .param = pi,
                }),
                .list => if (v == .list) {
                    const def = p.item.?;
                    const kf = expr.keyField(def);
                    for (v.list, 0..) |row, ii| for (row, 0..) |fv, fi| {
                        if (!def.translated(fi) or fv != .text) continue;
                        try out.append(arena, .{
                            .kind = .card,
                            .file = file,
                            .card = card.id,
                            .key = try std.fmt.allocPrint(arena, "{s}.{d}.{s}", .{ p.name, ii, def.names[fi] }),
                            .source = fv.text,
                            .needed = hasWords(fv.text),
                            .at_file = at_file,
                            .at_path = if (base_path.len > 0) try std.fmt.allocPrint(arena, "{s}/{d}/{s}", .{ base_path, ii, def.names[fi] }) else "",
                            .at_pos = at_pos,
                            .set = si,
                            .index = ci,
                            .param = pi,
                            .item = ii,
                            .field = fi,
                            .item_key = if (kf) |k| (if (row[k] == .text) row[k].text else null) else null,
                        });
                    };
                },
                else => {},
            }
        }
    }
}

/// The node at byte `pos` of kind `kind`, searched from `n`.
fn nodeAt(n: *const Node, pos: u32, kind: std.meta.Tag(Node.Data)) ?*const Node {
    if (n.pos == pos and n.data == kind) return n;
    switch (n.data) {
        .object => |fs| for (fs) |*f| {
            if (nodeAt(&f.value, pos, kind)) |hit| return hit;
        },
        .array => |items| for (items) |*it| {
            if (nodeAt(it, pos, kind)) |hit| return hit;
        },
        else => {},
    }
    return null;
}

fn designEntry(arena: Allocator, d: *const Design, l: *const design_mod.Layer, si: usize, li: usize) Allocator.Error!?Entry {
    if (l.kind != .text) return null;
    const t = l.text orelse return null;
    const loc = d.locate(t.pos);
    // The id as written in that file (a component's layers get the
    // include's prefix in the design).
    const lloc = d.locate(l.pos);
    const obj = nodeAt(lloc.root, l.pos, .object) orelse return null;
    const idn = obj.get("id") orelse return null;
    if (idn.data != .string) return null;
    // The text as written (also when it comes through `extends`).
    const tn = nodeAt(loc.root, t.pos, .string) orelse return null;
    const source = tn.data.string;
    return .{
        .kind = .design,
        .file = loc.file,
        .key = try std.fmt.allocPrint(arena, "{s}.text", .{idn.data.string}),
        .source = source,
        .needed = templateHasWords(t.t),
        .at_file = loc.file,
        .at_path = try json.pointerTo(arena, loc.root, t.pos),
        .at_pos = loc.local,
        .set = si,
        .index = li,
    };
}

pub const Options = struct {
    /// Report every needed text without a string [1124] (`check --lang`).
    hints: bool = false,
    /// When set, counts those texts (each once), hints or not.
    missing: ?*usize = null,
};

/// The project with the texts of language `code` in place of the source
/// texts: card values copied with their strings, and the text layers of
/// each design compiled again where a string replaces them (`Set.texts`).
/// Every set gets `lang`. Strings that match no text are reported [1123];
/// a design string that is not a valid template is an error at its place
/// in the strings file. `code` must be one of the project's languages
/// [1122]; the source language gives the project as it is.
pub fn apply(arena: Allocator, diags: *diag.List, vfs: project.Vfs, proj: *const project.Project, code: []const u8, opts: Options) Allocator.Error!project.Project {
    var out = proj.*;
    const langs = proj.languages orelse {
        try diags.add(.{ .severity = .err, .code = 1122, .file = "yoshida.json", .path = "", .message = try diags.fmt("the project has no \"languages\", so it cannot be drawn in '{s}'", .{code}), .hint = "add \"languages\": {\"source\": \"..\", \"targets\": [..]} to yoshida.json" });
        return out;
    };
    if (!langs.has(code)) {
        var names: std.ArrayList([]const u8) = .empty;
        try names.append(arena, langs.source);
        try names.appendSlice(arena, langs.targets);
        try diags.add(.{ .severity = .err, .code = 1122, .file = "yoshida.json", .path = "/languages", .message = try diags.fmt("'{s}' is not one of the project's languages ({s})", .{ code, try std.mem.join(arena, ", ", names.items) }), .hint = diag.suggest(arena, code, names.items) orelse "add it to \"targets\" in yoshida.json" });
        return out;
    }
    const sets = try arena.dupe(project.Set, proj.sets);
    for (sets) |*s| s.lang = code;
    out.sets = sets;
    if (std.mem.eql(u8, code, langs.source)) return out;

    var missing = false;
    const strings = try loadStrings(arena, diags, vfs, code, &missing);
    if (missing) try diags.add(.{ .severity = .warning, .code = 1123, .file = try stringsPath(arena, code), .path = "", .message = try diags.fmt("there is no strings file for '{s}': every text is drawn in the source language ({s})", .{ code, langs.source }), .hint = "add the file, or let the editor's Translate stage write it" });
    var used: std.AutoHashMapUnmanaged(usize, void) = .empty;
    const entries = try collectAll(arena, &out);
    // The texts without a string so far: sets can share cards and designs.
    var without: std.StringHashMapUnmanaged(void) = .empty;

    // Card texts.
    for (sets, 0..) |*set, si| {
        var cards: ?[]project.Card = null;
        for (entries) |*e| {
            if (e.kind != .card or e.set != si) continue;
            const hit = if (strings) |*s| lookupCard(s, e) else null;
            if (hit) |n| {
                try used.put(arena, @intFromPtr(n), {});
                if (cards == null) cards = try arena.dupe(project.Card, set.cards);
                try putCardText(arena, &cards.?[e.index], set.design, e, n.data.string);
                // The source text of such a length is an error; a string
                // is still drawn.
                if (e.item == null) if (try design_mod.checkRange(arena, &set.design.params[e.param], .{ .text = n.data.string })) |msg| {
                    const s = &strings.?;
                    const lc = json.lineCol(s.src.text, n.pos);
                    try diags.add(.{ .severity = .warning, .code = 2002, .file = s.src.file, .path = try json.pointerTo(arena, &s.root, n.pos), .line = lc.line, .col = lc.col, .message = try diags.fmt("'{s}': {s}", .{ e.key, msg }), .card = e.card });
                };
            } else if ((opts.hints or opts.missing != null) and e.needed) {
                const k = try std.fmt.allocPrint(arena, "{s}\x00{s}\x00{s}", .{ e.file, e.card.?, e.key });
                if ((try without.getOrPut(arena, k)).found_existing) continue;
                if (opts.missing) |n| n.* += 1;
                if (opts.hints) try missingHint(arena, diags, vfs, e, code);
            }
        }
        if (cards) |c| set.cards = c;
    }

    // Design texts, once per design (sets may share one).
    var done: std.AutoHashMapUnmanaged(usize, []const ?design_mod.Tmpl) = .empty;
    for (sets, 0..) |*set, si| {
        const d = set.design;
        if (done.get(@intFromPtr(d))) |texts| {
            set.texts = texts;
            continue;
        }
        var texts: ?[]?design_mod.Tmpl = null;
        for (entries) |*e| {
            if (e.kind != .design or e.set != si) continue;
            const l = &d.layers[e.index];
            const hit = if (strings) |*s| lookupDesign(s, e) else null;
            if (hit) |n| {
                try used.put(arena, @intFromPtr(n), {});
                const t = (try compileText(arena, diags, &strings.?, d, l, n)) orelse continue;
                if (texts == null) {
                    texts = try arena.alloc(?design_mod.Tmpl, d.layers.len);
                    @memset(texts.?, null);
                }
                texts.?[e.index] = t;
            } else if ((opts.hints or opts.missing != null) and e.needed) {
                const k = try std.fmt.allocPrint(arena, "{s}\x00{s}", .{ e.file, e.key });
                if ((try without.getOrPut(arena, k)).found_existing) continue;
                if (opts.missing) |n| n.* += 1;
                if (opts.hints) try missingHint(arena, diags, vfs, e, code);
            }
        }
        set.texts = texts orelse &.{};
        try done.put(arena, @intFromPtr(d), set.texts);
    }

    if (strings) |*s| try reportUnused(arena, diags, s, &out, entries, &used);
    return out;
}

/// `collect` without merging design texts across sets: apply needs each.
fn collectAll(arena: Allocator, proj: *const project.Project) Allocator.Error![]Entry {
    var out: std.ArrayList(Entry) = .empty;
    for (proj.sets, 0..) |*set, si| {
        try cardEntries(arena, set, si, &out);
        for (set.design.layers, 0..) |*l, li| if (try designEntry(arena, set.design, l, si, li)) |e| try out.append(arena, e);
    }
    return out.items;
}

/// The string node of a card text: by its key, or for a list item by
/// `param.<key>.field` (the item's key in the source language).
fn lookupCard(s: *const Strings, e: *const Entry) ?*const Node {
    const cn = s.cards orelse return null;
    const fnode = cn.get(e.file) orelse return null;
    const idn = fnode.get(e.card.?) orelse return null;
    if (idn.data != .object) return null;
    if (idn.get(e.key)) |n| return if (n.data == .string) n else null;
    // A list item by its key: `param.<key>.field`.
    const key = itemKey(e) orelse return null;
    const dot = std.mem.indexOfScalar(u8, e.key, '.') orelse return null;
    const last = std.mem.lastIndexOfScalar(u8, e.key, '.') orelse return null;
    for (idn.data.object) |*f| {
        const k = f.key;
        if (k.len != dot + 1 + key.len + (e.key.len - last)) continue;
        if (!std.mem.startsWith(u8, k, e.key[0 .. dot + 1]) or !std.mem.endsWith(u8, k, e.key[last..])) continue;
        if (std.mem.eql(u8, k[dot + 1 .. dot + 1 + key.len], key) and f.value.data == .string) return &f.value;
    }
    return null;
}

/// The key a string of a list item can be written under instead of its
/// index (`param.<key>.field`); null for other texts, an item without a
/// key, and a key of digits only, which would read as an index (of
/// another item).
pub fn itemKey(e: *const Entry) ?[]const u8 {
    const key = e.item_key orelse return null;
    return if (isIndex(key)) null else key;
}

/// True for a text of digits only, which a key names as an index.
fn isIndex(k: []const u8) bool {
    if (k.len == 0) return false;
    for (k) |ch| if (!std.ascii.isDigit(ch)) return false;
    return true;
}

fn lookupDesign(s: *const Strings, e: *const Entry) ?*const Node {
    const dn = s.designs orelse return null;
    const fnode = dn.get(e.file) orelse return null;
    const n = fnode.get(e.key) orelse return null;
    return if (n.data == .string) n else null;
}

/// The string of `e` in `s`, if the strings file has one.
pub fn lookup(s: *const Strings, e: *const Entry) ?[]const u8 {
    const n = switch (e.kind) {
        .card => lookupCard(s, e),
        .design => lookupDesign(s, e),
    } orelse return null;
    return n.data.string;
}

fn putCardText(arena: Allocator, card: *project.Card, d: *const Design, e: *const Entry, text: []const u8) Allocator.Error!void {
    const values = try arena.dupe(?Value, card.values);
    if (e.item) |ii| {
        const own: ?Value = values[e.param];
        const cur_v: Value = if (own) |v| v else d.params[e.param].default.?;
        const cur = cur_v.list;
        const rows = try arena.dupe([]const Value, cur);
        const row = try arena.dupe(Value, rows[ii]);
        row[e.field] = .{ .text = text };
        rows[ii] = row;
        values[e.param] = .{ .list = rows };
    } else values[e.param] = .{ .text = text };
    card.values = values;
}

/// A design string compiled as the layer's text, in the layer's scope;
/// problems are reported at the string.
fn compileText(arena: Allocator, diags: *diag.List, s: *const Strings, d: *const Design, l: *const design_mod.Layer, n: *const Node) Allocator.Error!?design_mod.Tmpl {
    const t = l.text.?;
    const field = d.fieldAt(t.pos) orelse return null;
    var problem: ?expr.Problem = null;
    const parsed = expr.parseTemplate(arena, n.data.string, &problem) catch |e| switch (e) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Invalid => {
            try stringProblem(arena, diags, s, n, problem.?);
            return null;
        },
    };
    expr.checkTemplate(parsed, &field.scope, &problem) catch |e| switch (e) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Invalid => {
            try stringProblem(arena, diags, s, n, problem.?);
            return null;
        },
    };
    return .{ .t = parsed, .pos = t.pos };
}

fn stringProblem(arena: Allocator, diags: *diag.List, s: *const Strings, n: *const Node, p: expr.Problem) Allocator.Error!void {
    var d: diag.Diagnostic = .{
        .severity = .err,
        .code = p.code,
        .file = s.src.file,
        .path = try json.pointerTo(arena, &s.root, n.pos),
        .message = p.message,
        .hint = p.hint,
        .span_start = p.start,
        .span_end = p.end,
    };
    const lc = json.lineCol(s.src.text, n.pos);
    d.line = lc.line;
    d.col = lc.col;
    try diags.add(d);
}

fn missingHint(arena: Allocator, diags: *diag.List, vfs: project.Vfs, e: *const Entry, code: []const u8) Allocator.Error!void {
    // The card, if any, is the diagnostic's own `card`.
    const msg = try diags.fmt("no '{s}' string for '{s}': the source text is drawn", .{ code, e.key });
    const hint = try std.fmt.allocPrint(arena, "add it to {s} under \"{s}\"", .{ try stringsPath(arena, code), e.file });
    var d: diag.Diagnostic = .{ .severity = .hint, .code = 1124, .file = e.at_file, .path = e.at_path, .message = msg, .hint = hint, .card = e.card };
    if (vfs.read(e.at_file)) |text| {
        const lc = json.lineCol(text, e.at_pos);
        d.line = lc.line;
        d.col = lc.col;
    }
    try diags.add(d);
}

/// Strings that no text of the project used [1123].
fn reportUnused(arena: Allocator, diags: *diag.List, s: *const Strings, proj: *const project.Project, entries: []const Entry, used: *const std.AutoHashMapUnmanaged(usize, void)) Allocator.Error!void {
    _ = proj;
    const src = s.src;
    const root = &s.root;
    if (s.cards) |cn| for (cn.data.object) |*ff| {
        var file_known = false;
        for (entries) |e| if (e.kind == .card and std.mem.eql(u8, e.file, ff.key)) {
            file_known = true;
            break;
        };
        if (!file_known) {
            try diags.at(.warning, 1123, src, ff.key_pos, try json.pointerTo(arena, root, ff.key_pos), try diags.fmt("no set has translatable texts in '{s}'; its strings are not used", .{ff.key}), null);
            continue;
        }
        if (ff.value.data != .object) continue;
        for (ff.value.data.object) |*cf| {
            if (cf.value.data != .object) continue;
            var card_known = false;
            for (entries) |e| if (e.kind == .card and std.mem.eql(u8, e.file, ff.key) and std.mem.eql(u8, e.card.?, cf.key)) {
                card_known = true;
                break;
            };
            if (!card_known) {
                try diags.at(.warning, 1123, src, cf.key_pos, try json.pointerTo(arena, root, cf.key_pos), try diags.fmt("'{s}' has no card '{s}' with translatable texts; its strings are not used", .{ ff.key, cf.key }), null);
                continue;
            }
            for (cf.value.data.object) |*sf| {
                if (used.contains(@intFromPtr(&sf.value)) or sf.value.data != .string) continue;
                var keys: std.ArrayList([]const u8) = .empty;
                for (entries) |e| if (e.kind == .card and std.mem.eql(u8, e.file, ff.key) and std.mem.eql(u8, e.card.?, cf.key)) try keys.append(arena, e.key);
                try diags.at(.warning, 1123, src, sf.key_pos, try json.pointerTo(arena, root, sf.key_pos), try diags.fmt("card '{s}' has no translatable text '{s}'; the string is not used", .{ cf.key, sf.key }), diag.suggest(arena, sf.key, keys.items) orelse "a text param with translate: false, or a field that is not text, is never translated");
            }
        }
    };
    if (s.designs) |dn| for (dn.data.object) |*ff| {
        if (ff.value.data != .object) continue;
        var keys: std.ArrayList([]const u8) = .empty;
        for (entries) |e| if (e.kind == .design and std.mem.eql(u8, e.file, ff.key)) try keys.append(arena, e.key);
        if (keys.items.len == 0) {
            try diags.at(.warning, 1123, src, ff.key_pos, try json.pointerTo(arena, root, ff.key_pos), try diags.fmt("no design draws text layers of '{s}'; its strings are not used", .{ff.key}), null);
            continue;
        }
        for (ff.value.data.object) |*sf| {
            if (used.contains(@intFromPtr(&sf.value)) or sf.value.data != .string) continue;
            try diags.at(.warning, 1123, src, sf.key_pos, try json.pointerTo(arena, root, sf.key_pos), try diags.fmt("'{s}' has no text layer '{s}'; the string is not used", .{ ff.key, sf.key }), diag.suggest(arena, sf.key, keys.items));
        }
    };
}

/// The project in one target language, as `checkAll` gives it.
pub const Translation = struct { code: []const u8, project: project.Project };

/// Checks the strings file of every target language that has one
/// (`yoshida check` without `--lang`): its shape, the templates of design
/// strings and strings that match no text. The texts without a string are
/// one hint per language with their number [1124] (`--lang` lists them),
/// also for a language that has no strings file yet. Gives the project in
/// each language with one, for the caller to evaluate its cards: what goes
/// wrong only while a card is drawn shows up there.
pub fn checkAll(arena: Allocator, diags: *diag.List, vfs: project.Vfs, proj: *const project.Project) Allocator.Error![]Translation {
    const langs = proj.languages orelse return &.{};
    var out: std.ArrayList(Translation) = .empty;
    for (langs.targets) |code| {
        const path = try stringsPath(arena, code);
        const there = vfs.read(path) != null;
        var missing: usize = 0;
        // Without a file only the count is wanted, not the warning.
        var scratch = diag.List.init(arena);
        const p = try apply(arena, if (there) diags else &scratch, vfs, proj, code, .{ .missing = &missing });
        if (missing > 0) try diags.add(.{
            .severity = .hint,
            .code = 1124,
            .file = if (there) path else "yoshida.json",
            .path = if (there) "" else "/languages",
            .message = try diags.fmt("{d} text(s) have no '{s}' string{s}: the source text is drawn", .{ missing, code, if (there) "" else " (there is no strings file)" }),
            .hint = try diags.fmt("check --lang {s} lists them", .{code}),
        });
        if (there) try out.append(arena, .{ .code = code, .project = p });
    }
    return out.items;
}

test "language codes" {
    for ([_][]const u8{ "en", "de", "fil", "pt-BR", "zh-Hant", "sr-Latn-RS" }) |c| try std.testing.expect(validCode(c));
    for ([_][]const u8{ "", "e", "EN", "engl", "en-", "en_US", "pt-BRAZILIAN", "de-ö" }) |c| try std.testing.expect(!validCode(c));
    try std.testing.expect(hasWords("Apple"));
    try std.testing.expect(hasWords("Größe 3"));
    try std.testing.expect(!hasWords("42 / 7"));
    try std.testing.expect(!hasWords("{title} <b>{cost}</b> {icon:gold}"));
    try std.testing.expect(hasWords("<b>Cost</b>"));
    // Symbols, currency and punctuation outside ASCII are no words.
    try std.testing.expect(!hasWords("★★★ 5 € — 3½ ±2 → ✓ 🍋"));
    try std.testing.expect(hasWords("€ für 3"));
    try std.testing.expect(hasWords("日本"));
    try std.testing.expect(hasWords("Ελλάδα"));
    // A '<' that starts no tag is text: the words after it count.
    try std.testing.expect(hasWords("3 < 5 apples"));
    try std.testing.expect(hasWords("<3 love"));
    try std.testing.expect(!hasWords("1 < 2"));
}

/// A project in German with English strings, for the tests below.
fn testProject(gpa: Allocator, fs: *project.MemFs, strings: ?[]const u8) !void {
    _ = gpa;
    try fs.put("yoshida.json",
        \\{ "format": 1, "name": "t", "languages": { "source": "de", "targets": ["en", "fr"] },
        \\  "sets": [{ "name": "s", "design": "d.design.json", "cards": "c.cards.json" }] }
    );
    try fs.put("d.design.json",
        \\{ "format": 1, "name": "d", "canvas": { "width": 100, "height": 50 },
        \\  "params": {
        \\    "title": { "type": "text", "default": "Ding" },
        \\    "code": { "type": "text", "default": "X1", "translate": false },
        \\    "steps": { "type": "list", "item": { "name": "text", "note": { "type": "text", "translate": false } }, "default": [] }
        \\  },
        \\  "layers": [
        \\    { "id": "t", "type": "text", "text": "{title}", "at": { "x": 0, "y": 0 } },
        \\    { "id": "label", "type": "text", "text": "STÄRKE {len(steps)}", "at": { "x": 0, "y": 20 } },
        \\    { "id": "n", "type": "text", "text": "{lang}", "at": { "x": 0, "y": 30 } }
        \\  ] }
    );
    try fs.put("c.cards.json",
        \\{ "format": 1, "design": "d.design.json", "cards": [
        \\  { "id": "a", "title": "Apfel", "steps": [{ "name": "Schütteln", "note": "x" }, { "name": "Rühren", "note": "y" }] },
        \\  { "id": "b", "code": "B2" },
        \\  { "id": "c", "title": "42" }
        \\] }
    );
    if (strings) |s| try fs.put("lang/en.strings.json", s);
}

test "apply: card texts by field, list index and key; design texts; translate false; lang" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try testProject(gpa, &fs,
        \\{ "format": 1, "lang": "en",
        \\  "cards": { "c.cards.json": {
        \\    "a": { "title": "Apple", "steps.0.name": "Shake", "steps.Rühren.name": "Stir", "steps.0.note": "no", "code": "no" },
        \\    "zz": { "title": "?" } } },
        \\  "designs": { "d.design.json": { "label.text": "STRENGTH {len(steps)}", "gone.text": "x" } } }
    );
    var diags = diag.List.init(a);
    const base = try project.load(a, fs.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.items.items.len);
    try std.testing.expectEqualStrings("de", base.sets[0].lang);
    try std.testing.expectEqualStrings("de", base.languages.?.source);

    const en = try apply(a, &diags, fs.vfs(), &base, "en", .{ .hints = true });
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    const s = &en.sets[0];
    try std.testing.expectEqualStrings("en", s.lang);
    try std.testing.expectEqualStrings("Apple", s.cards[0].values[0].?.text);
    const steps = s.cards[0].values[2].?.list;
    try std.testing.expectEqualStrings("Shake", steps[0][0].text);
    try std.testing.expectEqualStrings("Stir", steps[1][0].text);
    try std.testing.expectEqualStrings("x", steps[0][1].text);
    // The source project is left as it was.
    try std.testing.expectEqualStrings("Apfel", base.sets[0].cards[0].values[0].?.text);
    try std.testing.expectEqualStrings("Rühren", base.sets[0].cards[0].values[2].?.list[1][0].text);
    // Design texts: only the layer with a string is replaced.
    try std.testing.expect(s.texts[0] == null);
    try std.testing.expect(s.texts[1] != null);
    // Unused: steps.0.note and code (translate false), card zz, layer gone.
    var unused: usize = 0;
    var missing: usize = 0;
    for (diags.items.items) |d| {
        if (d.code == 1123) unused += 1;
        if (d.code == 1124) missing += 1;
    }
    try std.testing.expectEqual(@as(usize, 4), unused);
    // Card b's title is its default "Ding"; card c's "42" needs none.
    try std.testing.expectEqual(@as(usize, 1), missing);
}

test "apply: a list item key made of digits is no key, the number is an index" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try testProject(gpa, &fs,
        \\{ "format": 1, "lang": "en", "cards": { "c.cards.json": { "a": { "steps.1.name": "Two" } } } }
    );
    try fs.put("c.cards.json",
        \\{ "format": 1, "design": "d.design.json", "cards": [
        \\  { "id": "a", "steps": [{ "name": "1" }, { "name": "Zwei" }] }
        \\] }
    );
    var diags = diag.List.init(a);
    const base = try project.load(a, fs.vfs(), &diags);
    const en = try apply(a, &diags, fs.vfs(), &base, "en", .{});
    const steps = en.sets[0].cards[0].values[2].?.list;
    // "steps.1.name" is the second item, not also the first (whose key is "1").
    try std.testing.expectEqualStrings("1", steps[0][0].text);
    try std.testing.expectEqualStrings("Two", steps[1][0].text);
}

test "apply: the source language, a missing strings file, unknown languages, no languages" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try testProject(gpa, &fs, null);
    var diags = diag.List.init(a);
    const base = try project.load(a, fs.vfs(), &diags);
    const de = try apply(a, &diags, fs.vfs(), &base, "de", .{ .hints = true });
    try std.testing.expectEqual(@as(usize, 0), diags.items.items.len);
    try std.testing.expectEqual(base.sets[0].cards.ptr, de.sets[0].cards.ptr);

    // No file: a warning, and every text with words is a hint.
    _ = try apply(a, &diags, fs.vfs(), &base, "fr", .{ .hints = true });
    try std.testing.expectEqual(@as(u16, 1123), diags.items.items[0].code);
    var missing: usize = 0;
    for (diags.items.items) |d| if (d.code == 1124) {
        missing += 1;
    };
    // a: title, 2 step names; b: title; label (t and n have no words).
    try std.testing.expectEqual(@as(usize, 5), missing);

    diags = diag.List.init(a);
    _ = try apply(a, &diags, fs.vfs(), &base, "it", .{});
    try std.testing.expectEqual(@as(u16, 1122), diags.items.items[0].code);

    try fs.put("yoshida.json",
        \\{ "format": 1, "name": "t", "sets": [{ "name": "s", "design": "d.design.json", "cards": "c.cards.json" }] }
    );
    diags = diag.List.init(a);
    const plain = try project.load(a, fs.vfs(), &diags);
    try std.testing.expectEqualStrings("", plain.sets[0].lang);
    try std.testing.expect(plain.languages == null);
    _ = try apply(a, &diags, fs.vfs(), &plain, "en", .{});
    try std.testing.expectEqual(@as(u16, 1122), diags.items.items[0].code);
}

test "languages in the manifest: bad codes, duplicates, unknown fields" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try testProject(gpa, &fs, null);
    try fs.put("yoshida.json",
        \\{ "format": 1, "name": "t", "languages": { "source": "de", "targets": ["en", "EN", "de", "en"], "extra": 1 } }
    );
    var diags = diag.List.init(a);
    const p = try project.load(a, fs.vfs(), &diags);
    try std.testing.expect(p.languages == null);
    var codes: [8]u16 = undefined;
    var n: usize = 0;
    for (diags.items.items) |d| if (d.severity == .err and n < codes.len) {
        codes[n] = d.code;
        n += 1;
    };
    try std.testing.expectEqualSlices(u16, &.{ 1101, 1122, 1122, 1122 }, codes[0..n]);
}

test "strings file shape and design strings that do not compile" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try testProject(gpa, &fs,
        \\{ "format": 1, "lang": "fr", "cards": { "c.cards.json": { "a": { "title": 3 } } },
        \\  "designs": { "d.design.json": { "label.text": "{nope}" } }, "other": 1 }
    );
    var diags = diag.List.init(a);
    const base = try project.load(a, fs.vfs(), &diags);
    _ = try checkAll(a, &diags, fs.vfs(), &base);
    var codes: std.ArrayList(u16) = .empty;
    for (diags.items.items) |d| if (d.severity == .err) try codes.append(a, d.code);
    try std.testing.expectEqualSlices(u16, &.{ 1101, 1122, 1103, 3002 }, codes.items);
}

test "render in a language: card and design texts, and lang" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const render = @import("render.zig");
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try testProject(gpa, &fs,
        \\{ "format": 1, "lang": "en", "designs": { "d.design.json": { "t.text": "{lang}:{title}" } } }
    );
    var diags = diag.List.init(a);
    const base = try project.load(a, fs.vfs(), &diags);
    const en = try apply(a, &diags, fs.vfs(), &base, "en", .{});
    var assets = render.Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    var got = (try render.renderCard(gpa, &assets, &en.sets[0], 0, .{}, &diags)).?;
    defer got.deinit(gpa);

    // The same card written out by hand.
    var fs2 = project.MemFs.init(gpa);
    defer fs2.deinit();
    try fs2.put("d.design.json",
        \\{ "format": 1, "name": "d", "canvas": { "width": 100, "height": 50 },
        \\  "layers": [
        \\    { "id": "t", "type": "text", "text": "en:Apfel", "at": { "x": 0, "y": 0 } },
        \\    { "id": "label", "type": "text", "text": "STÄRKE 2", "at": { "x": 0, "y": 20 } },
        \\    { "id": "n", "type": "text", "text": "en", "at": { "x": 0, "y": 30 } }
        \\  ] }
    );
    const plain = try project.load(a, fs2.vfs(), &diags);
    var assets2 = render.Assets.init(gpa, fs2.vfs());
    defer assets2.deinit();
    var want = (try render.renderCard(gpa, &assets2, &plain.sets[0], 0, .{}, &diags)).?;
    defer want.deinit(gpa);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expectEqual(want.lookHash(), got.lookHash());
}

test "a string over max_length is a warning; texts without a string are counted once" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    // Two sets of the same cards.
    try fs.put("yoshida.json",
        \\{ "format": 1, "name": "t", "languages": { "source": "de", "targets": ["en", "fr"] },
        \\  "sets": [{ "name": "s", "design": "d.design.json", "cards": "c.cards.json" },
        \\           { "name": "s2", "design": "d.design.json", "cards": "c.cards.json" }] }
    );
    try fs.put("d.design.json",
        \\{ "format": 1, "name": "d", "canvas": { "width": 100, "height": 50 },
        \\  "params": { "title": { "type": "text", "default": "", "max_length": 6 } },
        \\  "layers": [ { "id": "t", "type": "text", "text": "{title}", "at": { "x": 0, "y": 0 } },
        \\              { "id": "l", "type": "text", "text": "STARK", "at": { "x": 0, "y": 20 } } ] }
    );
    try fs.put("c.cards.json",
        \\{ "format": 1, "design": "d.design.json", "cards": [{ "id": "a", "title": "Apfel" }, { "id": "b", "title": "Birne" }] }
    );
    try fs.put("lang/en.strings.json",
        \\{ "format": 1, "lang": "en", "cards": { "c.cards.json": { "a": { "title": "An apple" } } } }
    );
    var diags = diag.List.init(a);
    const proj = try project.load(a, fs.vfs(), &diags);
    const in = try checkAll(a, &diags, fs.vfs(), &proj);
    // Only en has a file to evaluate the cards with.
    try std.testing.expectEqual(@as(usize, 1), in.len);
    try std.testing.expectEqual(@as(usize, 3), diags.items.items.len);
    const long = diags.items.items[0];
    try std.testing.expectEqual(@as(u16, 2002), long.code);
    try std.testing.expectEqual(diag.Severity.warning, long.severity);
    try std.testing.expectEqualStrings("/cards/c.cards.json/a/title", long.path);
    try std.testing.expectEqualStrings("a", long.card.?);
    try std.testing.expectEqual(@as(u16, 1124), diags.items.items[1].code);
    try std.testing.expect(std.mem.startsWith(u8, diags.items.items[1].message, "2 text(s) have no 'en' string:"));
    try std.testing.expect(std.mem.startsWith(u8, diags.items.items[2].message, "3 text(s) have no 'fr' string (there is no strings file):"));
}
