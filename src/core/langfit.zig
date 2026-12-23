//! How the texts of a card fit in a target language, compared with the
//! source language: a text that auto-shrink draws much smaller than the
//! source text is a warning [3217]. Text that does not fit at all is
//! reported by the renderer itself [3201, 3203]. Used by `yoshida check`
//! and by the editor's language check (through the WASM module).

const std = @import("std");
const diag = @import("diag.zig");
const json = @import("json.zig");
const project = @import("project.zig");
const render = @import("render.zig");
const Allocator = std.mem.Allocator;

/// A text below this part of its size in the source language is reported.
pub const limit = 0.8;

/// The size a text layer is drawn at after auto-shrink; for a repeated
/// layer the smallest of its iterations.
pub const Size = struct { id: []const u8, size: f64 };

/// The sizes of the visible text layers of an outline (`render.Options.outline`).
pub fn sizes(arena: Allocator, items: []const render.Placed) Allocator.Error![]const Size {
    var out: std.ArrayList(Size) = .empty;
    for (items) |p| {
        const size = p.size orelse continue;
        if (!p.visible) continue;
        for (out.items) |*o| {
            if (!std.mem.eql(u8, o.id, p.id)) continue;
            o.size = @min(o.size, size);
            break;
        } else try out.append(arena, .{ .id = p.id, .size = size });
    }
    return out.items;
}

/// Reports the layers of card `card` of `set` that are drawn much smaller
/// (`limit`) with the sizes `translated` than with `source`, the card in
/// the language `source_lang` [3217].
pub fn compare(diags: *diag.List, set: *const project.Set, card: []const u8, source_lang: []const u8, source: []const Size, translated: []const Size) Allocator.Error!void {
    for (translated) |t| {
        const s = for (source) |s| {
            if (std.mem.eql(u8, s.id, t.id)) break s.size;
        } else continue;
        if (!(t.size < s * limit - 0.001)) continue;
        var d: diag.Diagnostic = .{
            .severity = .warning,
            .code = 3217,
            .file = set.design.file,
            .path = "",
            .message = try diags.fmt("layer '{s}': the text is drawn at {d} px, {d:.0} % of its size in '{s}' ({d} px)", .{ t.id, t.size, t.size / s * 100, source_lang, s }),
            .hint = "shorten the string, or give the text a larger box",
            .card = try diags.arena.dupe(u8, card),
        };
        for (set.design.layers) |*l| if (std.mem.eql(u8, l.id, t.id)) {
            const loc = set.design.locate(l.pos);
            const lc = json.lineCol(loc.text, loc.local);
            d.file = loc.file;
            d.path = set.design.pathAt(diags.arena, l.pos);
            d.line = lc.line;
            d.col = lc.col;
            break;
        };
        try diags.add(d);
    }
}

test "a text much smaller than in the source language is reported" {
    const gpa = std.testing.allocator;
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var fs = project.MemFs.init(gpa);
    defer fs.deinit();
    try fs.put("yoshida.json",
        \\{ "format": 1, "name": "t", "languages": { "source": "de", "targets": ["en"] },
        \\  "sets": [{ "name": "s", "design": "d.design.json", "cards": "c.cards.json" }] }
    );
    try fs.put("d.design.json",
        \\{ "format": 1, "name": "d", "canvas": { "width": 200, "height": 60 },
        \\  "params": { "title": { "type": "text", "default": "" }, "note": { "type": "text", "default": "" } },
        \\  "layers": [
        \\    { "id": "t", "type": "text", "text": "{title}", "at": { "x": 0, "y": 0 }, "size": 20, "max_width": 100, "min_size": 4 },
        \\    { "id": "n", "type": "text", "text": "{note}", "at": { "x": 0, "y": 30 }, "size": 20, "max_width": 100, "min_size": 4 },
        \\    { "id": "off", "type": "text", "text": "{title}", "at": { "x": 0, "y": 30 }, "size": 20, "max_width": 100, "min_size": 4, "visible": false } ] }
    );
    try fs.put("c.cards.json",
        \\{ "format": 1, "design": "d.design.json", "cards": [{ "id": "a", "title": "Ei", "note": "Ei" }] }
    );
    try fs.put("lang/en.strings.json",
        \\{ "format": 1, "lang": "en", "cards": { "c.cards.json": { "a": { "title": "A very long name for one egg", "note": "Egg" } } } }
    );
    var diags = diag.List.init(a);
    const proj = try project.load(a, fs.vfs(), &diags);
    const en = try @import("lang.zig").apply(a, &diags, fs.vfs(), &proj, "en", .{});
    try std.testing.expectEqual(@as(usize, 0), diags.items.items.len);
    var assets = render.Assets.init(gpa, fs.vfs());
    defer assets.deinit();
    var got: [2][]const Size = undefined;
    for ([_]*const project.Project{ &proj, &en }, &got) |p, *g| {
        var o: render.Outline = .{ .arena = a };
        // Without drawing, as check does it.
        var b = (try render.renderCard(gpa, &assets, &p.sets[0], 0, .{ .outline = &o, .dry = true }, &diags)).?;
        b.deinit(gpa);
        g.* = try sizes(a, o.items.items);
    }
    try std.testing.expectEqual(@as(usize, 0), diags.items.items.len);
    try compare(&diags, &en.sets[0], "a", "de", got[0], got[1]);
    try std.testing.expectEqual(@as(usize, 1), diags.items.items.len);
    const d = diags.items.items[0];
    try std.testing.expectEqual(@as(u16, 3217), d.code);
    try std.testing.expectEqualStrings("/layers/0", d.path);
    try std.testing.expectEqualStrings("a", d.card.?);
    try std.testing.expect(std.mem.startsWith(u8, d.message, "layer 't': the text is drawn at "));
    // Nothing the other way round.
    try compare(&diags, &proj.sets[0], "a", "en", got[1], got[0]);
    try std.testing.expectEqual(@as(usize, 1), diags.items.items.len);
}
