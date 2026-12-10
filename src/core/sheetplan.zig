//! Which card goes into which slot of a deck sheet. A sheet is a grid of
//! `cols` x `rows` cells filled left to right, top to bottom. Without a
//! reserved last slot the cards simply fill the slots in order. With one,
//! every sheet holds `cols * rows - 1` fronts and its bottom-right slot
//! holds the reserved item: nothing (`blank`), the set's back card (`back`)
//! or one card of the set (`card:ID`), which is then not used as a front.
//! Used by the command line, the server and the editor; no I/O.

const std = @import("std");
const Allocator = std.mem.Allocator;

/// What fills the last slot of every sheet.
pub const Last = union(enum) {
    /// No reserved slot: the cards fill every slot.
    none,
    /// The last slot stays transparent.
    blank,
    /// The last slot holds the set's back card.
    back,
    /// The last slot holds this card of the set, by id.
    card: []const u8,
};

pub const Spec = struct {
    cols: u32,
    rows: u32,
    last: Last = .none,
};

pub const Grid = struct {
    cols: u32,
    rows: u32,
};

/// Largest number of columns or rows of a sheet (as raster.Sheet.validGrid).
pub const max_grid = 100;

/// `none`, `blank`, `back` or `card:ID` with a non-empty ID. The ID is a
/// slice of `s`. Null for anything else.
pub fn parseLast(s: []const u8) ?Last {
    if (std.mem.eql(u8, s, "none")) return .none;
    if (std.mem.eql(u8, s, "blank")) return .blank;
    if (std.mem.eql(u8, s, "back")) return .back;
    if (std.mem.startsWith(u8, s, "card:") and s.len > "card:".len) return .{ .card = s["card:".len..] };
    return null;
}

/// `10x7` (or `10X7`): columns and rows, each 1 to 100. Null otherwise.
pub fn parseGrid(s: []const u8) ?Grid {
    const x = std.mem.indexOfAny(u8, s, "xX") orelse return null;
    const cols = std.fmt.parseInt(u32, s[0..x], 10) catch return null;
    const rows = std.fmt.parseInt(u32, s[x + 1 ..], 10) catch return null;
    if (cols < 1 or rows < 1 or cols > max_grid or rows > max_grid) return null;
    return .{ .cols = cols, .rows = rows };
}

/// What is drawn in one slot.
pub const Slot = union(enum) {
    /// A front: the position in the `fronts` list given to `plan`.
    front: usize,
    /// The set's back card.
    back,
    /// Nothing: the slot is transparent.
    blank,
    /// The reserved card: the card index given to `plan` as `reserved`.
    card: usize,
};

/// A slot and where it goes on the sheet: `index` counts cells left to
/// right, top to bottom from 0, so the cell is at column `index % cols`,
/// row `index / cols`.
pub const Placed = struct {
    index: u32,
    slot: Slot,
};

/// Number of fronts on one sheet: 0 when the grid has no room for any.
pub fn perSheet(spec: Spec) usize {
    const cells = @as(usize, spec.cols) * spec.rows;
    if (spec.last == .none) return cells;
    return cells -| 1;
}

/// Number of sheets `n_fronts` fronts take (the reserved card, if any, not
/// counted among them). 0 for no fronts or a grid without room.
pub fn sheetCount(spec: Spec, n_fronts: usize) usize {
    const per = perSheet(spec);
    if (n_fronts == 0 or per == 0) return 0;
    return (n_fronts + per - 1) / per;
}

pub const Error = error{
    /// The grid has no slot for a front (a 1x1 sheet with a reserved slot).
    NoRoom,
    /// `last` is `card:ID` but `reserved` is null.
    NoReservedCard,
    OutOfMemory,
};

/// Places `fronts` (card indices, in order) on sheets. Returns one list per
/// sheet of the filled slots in increasing `index`; empty cells are left
/// out, so a list can be shorter than `cols * rows`. `Slot.front` is the
/// position in `fronts`.
///
/// `last == .none`: the fronts fill every slot, the last sheet partly.
/// Otherwise each sheet holds `cols * rows - 1` fronts and slot
/// `cols * rows - 1` holds the reserved item on every sheet; the other
/// slots after the fronts on the last sheet stay empty. For `card:ID` the
/// caller resolves the id and passes its card index as `reserved`; entries
/// of `fronts` equal to it are skipped. No fronts give no sheets.
pub fn plan(arena: Allocator, spec: Spec, fronts: []const usize, reserved: ?usize) Error![]const []const Placed {
    const skip: ?usize = switch (spec.last) {
        .card => reserved orelse return error.NoReservedCard,
        else => null,
    };
    // Positions in `fronts` that are placed.
    var order: std.ArrayList(usize) = .empty;
    for (fronts, 0..) |f, i| {
        if (skip) |r| if (f == r) continue;
        try order.append(arena, i);
    }
    if (order.items.len == 0) return &.{};
    const per = perSheet(spec);
    if (per == 0) return error.NoRoom;
    const count = (order.items.len + per - 1) / per;
    const last_index: u32 = @intCast(@as(usize, spec.cols) * spec.rows - 1);
    const sheets = try arena.alloc([]const Placed, count);
    for (sheets, 0..) |*sheet, n| {
        const part = order.items[n * per .. @min(order.items.len, (n + 1) * per)];
        const extra: Slot = switch (spec.last) {
            .none => {
                const out = try arena.alloc(Placed, part.len);
                for (out, part, 0..) |*p, f, i| p.* = .{ .index = @intCast(i), .slot = .{ .front = f } };
                sheet.* = out;
                continue;
            },
            .blank => .blank,
            .back => .back,
            .card => .{ .card = skip.? },
        };
        const out = try arena.alloc(Placed, part.len + 1);
        for (out[0..part.len], part, 0..) |*p, f, i| p.* = .{ .index = @intCast(i), .slot = .{ .front = f } };
        out[part.len] = .{ .index = last_index, .slot = extra };
        sheet.* = out;
    }
    return sheets;
}

const testing = std.testing;

fn indices(arena: Allocator, n: usize) ![]usize {
    const out = try arena.alloc(usize, n);
    for (out, 0..) |*v, i| v.* = i;
    return out;
}

test "parseLast" {
    try testing.expectEqual(Last.none, parseLast("none").?);
    try testing.expectEqual(Last.blank, parseLast("blank").?);
    try testing.expectEqual(Last.back, parseLast("back").?);
    try testing.expectEqualStrings("hidden", parseLast("card:hidden").?.card);
    try testing.expectEqualStrings("a:b", parseLast("card:a:b").?.card);
    try testing.expect(parseLast("card:") == null);
    try testing.expect(parseLast("card") == null);
    try testing.expect(parseLast("") == null);
    try testing.expect(parseLast("Back") == null);
    try testing.expect(parseLast("back ") == null);
}

test "parseGrid" {
    try testing.expectEqual(Grid{ .cols = 10, .rows = 7 }, parseGrid("10x7").?);
    try testing.expectEqual(Grid{ .cols = 1, .rows = 100 }, parseGrid("1X100").?);
    try testing.expect(parseGrid("0x7") == null);
    try testing.expect(parseGrid("101x1") == null);
    try testing.expect(parseGrid("10x") == null);
    try testing.expect(parseGrid("x7") == null);
    try testing.expect(parseGrid("10*7") == null);
    try testing.expect(parseGrid("auto") == null);
    try testing.expect(parseGrid("-1x7") == null);
}

test "sheetCount" {
    const none: Spec = .{ .cols = 10, .rows = 7 };
    const back: Spec = .{ .cols = 10, .rows = 7, .last = .back };
    try testing.expectEqual(@as(usize, 0), sheetCount(none, 0));
    try testing.expectEqual(@as(usize, 1), sheetCount(none, 1));
    try testing.expectEqual(@as(usize, 1), sheetCount(none, 70));
    try testing.expectEqual(@as(usize, 2), sheetCount(none, 71));
    try testing.expectEqual(@as(usize, 0), sheetCount(back, 0));
    try testing.expectEqual(@as(usize, 1), sheetCount(back, 69));
    try testing.expectEqual(@as(usize, 2), sheetCount(back, 70));
    try testing.expectEqual(@as(usize, 3), sheetCount(back, 139));
    try testing.expectEqual(@as(usize, 0), sheetCount(.{ .cols = 1, .rows = 1, .last = .blank }, 5));
    try testing.expectEqual(@as(usize, 5), sheetCount(.{ .cols = 1, .rows = 1 }, 5));
}

/// Checks a sheet of `plan` output: fronts at 0.., in order from `first`,
/// then the reserved slot at `last_index` when `extra` is set.
fn expectSheet(sheet: []const Placed, first: usize, n_fronts: usize, extra: ?Slot, last_index: u32) !void {
    try testing.expectEqual(n_fronts + @intFromBool(extra != null), sheet.len);
    for (sheet[0..n_fronts], 0..) |p, i| {
        try testing.expectEqual(@as(u32, @intCast(i)), p.index);
        try testing.expectEqual(Slot{ .front = first + i }, p.slot);
    }
    if (extra) |e| {
        try testing.expectEqual(last_index, sheet[n_fronts].index);
        try testing.expectEqual(e, sheet[n_fronts].slot);
    }
}

test "plan without a reserved slot fills every slot" {
    var state = std.heap.ArenaAllocator.init(testing.allocator);
    defer state.deinit();
    const a = state.allocator();
    const spec: Spec = .{ .cols = 10, .rows = 7 };
    try testing.expectEqual(@as(usize, 0), (try plan(a, spec, &.{}, null)).len);
    const one = try plan(a, spec, try indices(a, 1), null);
    try testing.expectEqual(@as(usize, 1), one.len);
    try expectSheet(one[0], 0, 1, null, 69);
    const s69 = try plan(a, spec, try indices(a, 69), null);
    try testing.expectEqual(@as(usize, 1), s69.len);
    try expectSheet(s69[0], 0, 69, null, 69);
    const s70 = try plan(a, spec, try indices(a, 70), null);
    try testing.expectEqual(@as(usize, 1), s70.len);
    try expectSheet(s70[0], 0, 70, null, 69);
    const s139 = try plan(a, spec, try indices(a, 139), null);
    try testing.expectEqual(@as(usize, 2), s139.len);
    try expectSheet(s139[0], 0, 70, null, 69);
    try expectSheet(s139[1], 70, 69, null, 69);
    // A reserved index is ignored without card:ID.
    const kept = try plan(a, spec, try indices(a, 3), 1);
    try expectSheet(kept[0], 0, 3, null, 69);
}

test "plan with blank or back reserves the last slot of every sheet" {
    var state = std.heap.ArenaAllocator.init(testing.allocator);
    defer state.deinit();
    const a = state.allocator();
    inline for (.{ Last.blank, Last.back }) |last| {
        const spec: Spec = .{ .cols = 10, .rows = 7, .last = last };
        const extra: Slot = if (last == .blank) .blank else .back;
        try testing.expectEqual(@as(usize, 0), (try plan(a, spec, &.{}, null)).len);
        const one = try plan(a, spec, try indices(a, 1), null);
        try testing.expectEqual(@as(usize, 1), one.len);
        try expectSheet(one[0], 0, 1, extra, 69);
        const s69 = try plan(a, spec, try indices(a, 69), null);
        try testing.expectEqual(@as(usize, 1), s69.len);
        try expectSheet(s69[0], 0, 69, extra, 69);
        const s70 = try plan(a, spec, try indices(a, 70), null);
        try testing.expectEqual(@as(usize, 2), s70.len);
        try expectSheet(s70[0], 0, 69, extra, 69);
        try expectSheet(s70[1], 69, 1, extra, 69);
        const s139 = try plan(a, spec, try indices(a, 139), null);
        try testing.expectEqual(@as(usize, 3), s139.len);
        try expectSheet(s139[0], 0, 69, extra, 69);
        try expectSheet(s139[1], 69, 69, extra, 69);
        try expectSheet(s139[2], 138, 1, extra, 69);
    }
}

test "plan with card:ID leaves the card out of the fronts" {
    var state = std.heap.ArenaAllocator.init(testing.allocator);
    defer state.deinit();
    const a = state.allocator();
    const spec: Spec = .{ .cols = 10, .rows = 7, .last = .{ .card = "hidden" } };
    try testing.expectError(error.NoReservedCard, plan(a, spec, try indices(a, 3), null));
    try testing.expectEqual(@as(usize, 0), (try plan(a, spec, &.{}, 4)).len);
    // The only card is the reserved one: no fronts, no sheets.
    try testing.expectEqual(@as(usize, 0), (try plan(a, spec, &.{4}, 4)).len);
    // The reserved card not among the fronts (filtered out by --card).
    const s69 = try plan(a, spec, try indices(a, 69), 200);
    try testing.expectEqual(@as(usize, 1), s69.len);
    try expectSheet(s69[0], 0, 69, .{ .card = 200 }, 69);
    // 70 cards, one of them reserved: 69 fronts fit one sheet.
    const s70 = try plan(a, spec, try indices(a, 70), 69);
    try testing.expectEqual(@as(usize, 1), s70.len);
    try expectSheet(s70[0], 0, 69, .{ .card = 69 }, 69);
    // 139 cards with card 0 reserved: 138 fronts, positions 1 to 138.
    const s139 = try plan(a, spec, try indices(a, 139), 0);
    try testing.expectEqual(@as(usize, 2), s139.len);
    try expectSheet(s139[0], 1, 69, .{ .card = 0 }, 69);
    try expectSheet(s139[1], 70, 69, .{ .card = 0 }, 69);
    // The reserved card in the middle: positions skip it.
    const mid = try plan(a, .{ .cols = 2, .rows = 2, .last = .{ .card = "x" } }, &.{ 5, 6, 7, 8 }, 7);
    try testing.expectEqual(@as(usize, 1), mid.len);
    try testing.expectEqual(@as(usize, 4), mid[0].len);
    try testing.expectEqual(Placed{ .index = 0, .slot = .{ .front = 0 } }, mid[0][0]);
    try testing.expectEqual(Placed{ .index = 1, .slot = .{ .front = 1 } }, mid[0][1]);
    try testing.expectEqual(Placed{ .index = 2, .slot = .{ .front = 3 } }, mid[0][2]);
    try testing.expectEqual(Placed{ .index = 3, .slot = .{ .card = 7 } }, mid[0][3]);
}

test "plan on a 1x1 grid" {
    var state = std.heap.ArenaAllocator.init(testing.allocator);
    defer state.deinit();
    const a = state.allocator();
    try testing.expectError(error.NoRoom, plan(a, .{ .cols = 1, .rows = 1, .last = .blank }, &.{0}, null));
    try testing.expectError(error.NoRoom, plan(a, .{ .cols = 1, .rows = 1, .last = .back }, &.{ 0, 1 }, null));
    try testing.expectError(error.NoRoom, plan(a, .{ .cols = 1, .rows = 1, .last = .{ .card = "x" } }, &.{ 0, 1 }, 1));
    // Nothing to place needs no room.
    try testing.expectEqual(@as(usize, 0), (try plan(a, .{ .cols = 1, .rows = 1, .last = .back }, &.{}, null)).len);
    const plain = try plan(a, .{ .cols = 1, .rows = 1 }, &.{ 3, 4 }, null);
    try testing.expectEqual(@as(usize, 2), plain.len);
    try testing.expectEqual(Placed{ .index = 0, .slot = .{ .front = 0 } }, plain[0][0]);
    try testing.expectEqual(Placed{ .index = 0, .slot = .{ .front = 1 } }, plain[1][0]);
    // 1x2 with a reserved slot holds one front per sheet.
    const tall = try plan(a, .{ .cols = 1, .rows = 2, .last = .blank }, &.{ 0, 1 }, null);
    try testing.expectEqual(@as(usize, 2), tall.len);
    try expectSheet(tall[1], 1, 1, .blank, 1);
}
