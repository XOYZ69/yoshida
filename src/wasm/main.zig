//! WebAssembly entry points for the browser editor. The page puts project
//! files into an in-memory file system, then sends JSON requests:
//!
//!   {"op":"info"}
//!   {"op":"limits","limits":{"layers":2000,"repeat":null}}: raises the core's
//!   limits (null: unlimited); the editor sends what its server allows.
//!   {"op":"check"}
//!   {"op":"render","set":"name","card":0,"date":"2026-10-07","preview":true,"format":"rgba"|"png"|"png16"|"jpg","layout":true,
//!    "scale":0.5,"compression":"fast"|"default"|"smallest","quality":90,"background":"#ffffff",
//!    "only":["id",...] | "except":["id",...]}
//!   scale is bitmap pixels per canvas pixel: below 1 for the preview, above
//!   1 for a larger export (each side at most 10000 pixels); compression is
//!   the PNG deflate level (default "default"). "jpg" is a JPEG file like
//!   `yoshida render --jpg` writes: "quality" 1 to 100 (default 90) and the
//!   opaque "background" under transparent pixels (default white). The
//!   result has the bitmap's "dpi" (canvas.dpi times scale, 0 when the
//!   design has none) and "bleed" (canvas.bleed times scale, in bitmap
//!   pixels).
//!   {"op":"look","set":"name","card":0,"date":"..."}: {"look":"<16 hex>",
//!   "diagnostics"}, a hash of the card's pixels at scale 1 (equal pixels,
//!   equal hash), for the review to tell a real change from a refactor.
//!   {"op":"svg","set":"name","card":0,"date":"...","scale":2}: the card as a
//!   vector SVG (result_bin), with {"width","height","diagnostics","missing_urls"}.
//!   "scale" (1 to 4, default 2) sets the resolution of the few parts that
//!   stay pixels (convolve effects), in pixels per canvas pixel.
//!   {"op":"pdf","set":"name","date":"...","crop_marks":false,"scale":2,"vector":false}
//!   {"op":"pdf_begin"}, then {"op":"pdf_page","set":"name","card":0,"date":"...","crop_marks":false,"scale":2,"vector":false}
//!   per card, then {"op":"pdf_finish"}: the same PDF one page per request,
//!   so the page can show real progress. By default each card is an image
//!   on its page and "scale" (default 1) sets the resolution of that image.
//!   With "vector": true the pages are drawn as vectors (sharp at any zoom,
//!   text as outlines) and "scale" works as for svg. The page size does not
//!   change with the scale.
//!   pdf_begin takes an optional print layout, "print": {"page":"a4","gap":3,
//!   "margin":5,"crop_marks":true,"duplex":"long"} (page as for `yoshida
//!   render --page`, gap and margin in mm): the cards of pdf_page then go
//!   side by side on pages of that size, and {"op":"pdf_back","set":"name",
//!   "card":0,"date":"...","scale":2,"vector":false} before them adds a page
//!   of backs after each page of fronts. pdf_page answers "cards" (placed so
//!   far) and "fits" (false for a card of another size than the first);
//!   pdf_finish answers "cols" and "rows" of the grid.
//!   {"op":"sheet_begin","cols":10,"rows":7}, then {"op":"sheet_card","set":"name","card":0,"date":"...","scale":1}
//!   per card until its answer says "full": true (or the cards are done), then
//!   {"op":"sheet_finish","format":"png"|"jpg"|"rgba","quality":90,"background":"#ffffff"}:
//!   the cards tiled left to right, top to bottom into one PNG (result_bin),
//!   like `yoshida render --sheet`; "jpg" is a JPEG file (quality and
//!   background as for render), "rgba" the raw 8-bit straight RGBA pixels
//!   for the browser's WebP encoder (this module has none). Begin again for the
//!   next sheet of a set with more cards than one sheet holds. sheet_card
//!   takes an optional "slot" (0 to cols*rows-1) that puts the card into
//!   that cell instead of the first free one, for the back or a reserved
//!   card in the last cell (see core/sheetplan.zig); a slot that already
//!   holds a card is an error. The answers count the cards placed without
//!   a slot ("cards") and the filled cells ("filled"); "full" is true when
//!   every cell holds a card.
//!   {"op":"names","files":[{"set":"name","card":0,"ext":"png"},{"set":"name","ext":"pdf"},
//!   {"set":"name","ext":"png","sheet":2,"lang":"en"}],"output_name":"{set}_{id}","folder":true,"lang":"en"}:
//!   {"names":[...],"custom":[true,...],"problem":null|{"message","hint"}}, the paths
//!   of files below an output folder as `yoshida render` names them
//!   (core/outname.zig). A file without "card" holds the whole set; "sheet"
//!   is the number of a sheet when the set takes several. "output_name"
//!   stands in for the project's ("" for the default names; sets keep their
//!   own). With "folder", files in "lang" go into a folder of that name
//!   unless the template has {lang}. A file's own "lang" does the same for
//!   that file, so an export in several languages is named (and checked for
//!   names given twice) in one request. "custom" is true for names from a
//!   template. "problem" is a wrong template, or two files of one name.
//!   {"op":"check_langs","set":"name","card":0,"langs":["en","fr"],"date":"..."}:
//!   {"langs":[{"lang":"en","diagnostics":[...]},...]}, the card evaluated in
//!   the source language and in each of these: the problems that only the
//!   language has, as `yoshida check` finds them, among them text drawn much
//!   smaller than in the source language [3217].
//!   {"op":"barcode","format":"ean13","text":"...","check":"auto","level":"medium","mode":"auto","ecc":23,"modules":false}:
//!   the size, the encoded text and the problem (if any) of a barcode, for
//!   the editor's info line; "modules" adds the grid as a string of 0 and 1.
//!   {"op":"scope","set":"name","path":"/layers/3/fill"}: the names and types an
//!   expression field can use.
//!   {"op":"eval","set":"name","card":0,"date":"...","path":"/layers/3/fill","src":"..."}:
//!   the value of every node of `src` evaluated in place of that field.
//!   A path goes on into the component a group includes
//!   ("/layers/2/layers/0/text": the first layer of the component the third
//!   layer includes).
//!
//! Components on their own: a set name "component:<path>" (for example
//! "component:components/pill.component.json") in render, svg, scope, eval,
//! pdf, check_cards, pdf_page, pdf_back and sheet_card shows that component
//! file alone, as a set of one card "preview". Its params are the set's
//! params; "component_preview": {"width":600,"height":600,"values":{...}}
//! sets the canvas size (default 600 x 600) and the params' values (as in a
//! card of JSON card data; left out: the defaults). Paths of scope and eval
//! are then into the component file, and the layout has the component's
//! layers without the group that includes it. "check" adds "components":
//! [{"path","name","ok","params","functions","fonts"}] for every
//! *.component.json, params as in the sets; ok is false when the component
//! has errors on its own (it uses names of the design that includes it).
//!
//! Languages: in a project with "languages" in yoshida.json, every request
//! that draws or evaluates cards takes "lang":"en" and is answered in that
//! language (`core/lang.zig`: the strings of lang/en.strings.json in place
//! of the source texts, and `lang` in expressions). check with "lang" adds
//! a hint for every text without a string [1124]; without it, check reads
//! every strings file. {"op":"strings","lang":"en"} lists the translatable
//! texts with their strings (see stringsOp).
//!
//! The render clock is set by the optional "now" (a UTC instant,
//! `YYYY-MM-DDTHH:MM:SSZ`) and "utc_offset" (hours, -14 to 14; other values
//! are ignored) fields of render, svg, pdf, check_cards, pdf_page and eval. With
//! "now", render.date and render.time come from it plus the offset (the
//! project's utc_offset unless "utc_offset" is given). Without it, "date" is
//! used at midnight. The page supplies the instant: this module has no clock.
//!
//! Splitting an export over several instances of this module (the editor's
//! render workers, web/src/lib/pool.ts): render with "format":"page"
//! ("crop_marks" as for pdf_page) answers with one PDF page prepared as
//! `core/pdf.zig` `Page` (with "vector":true `core/pdf_vector.zig`
//! `Prepared`, and with "print":true as well one for a print layout), and
//! pdf_page with "prepared":true and the same "vector" adds the page that
//! `request_input` hands it. sheet_card with "prepared":true,
//! "width","height" and "dpi" places the RGBA pixels of a render given the
//! same way. The files are the same, byte for byte, as when one instance
//! draws every card. check_cards with "from" and "to" (not included) checks
//! only those cards; the diagnostics of the parts one after another, without
//! those that repeat (`diag.List.add`), are those of the whole set.
//!
//! Files that are not here yet: `vfs_stub` names one without its content. A
//! render, svg or check_cards that reads it lists it in "missing_files" (the page adds it
//! with `vfs_fill` and asks again), so an instance only holds the pictures
//! it draws. `trim` drops the decoded pictures above a size.
//!
//! Each request leaves a JSON result and an optional binary result (pixels,
//! a PNG or JPEG file, an SVG or a PDF) that the page reads through the
//! result_* exports.

const std = @import("std");
const y = @import("yoshida");

const gpa = std.heap.wasm_allocator;

var fs: y.project.MemFs = .{ .gpa = std.heap.wasm_allocator };
var assets: ?y.render.Assets = null;
/// Compressed glyphs and images for the next prepared vector pages.
var vector_cache: y.pdf_vector.Cache = .{ .max_bytes = 32 << 20 };
/// The files named by `vfs_stub`, and whether their content came
/// (`vfs_fill`). Without it the file is in `fs` with no bytes, so it is listed.
var stubs: std.StringArrayHashMapUnmanaged(bool) = .empty;
/// The stubs without content that the current request read (keys of `stubs`).
var wanted: std.StringArrayHashMapUnmanaged(void) = .empty;
/// The bytes `request_input` gave for the next request.
var input: []u8 = &.{};
var result_json: std.ArrayList(u8) = .empty;
var result_bin: []u8 = &.{};
/// The PDF being built by pdf_begin / pdf_page / pdf_finish.
var pdf_pages: ?y.pdf.Writer = null;
/// The print layout of the PDF being built, when pdf_begin asked for one.
var print_sheets: ?y.print.Sheets = null;

/// The project's files as the core reads them: a stub without content reads
/// as missing and is noted.
fn files() y.project.Vfs {
    const read = struct {
        fn read(_: *anyopaque, path: []const u8) ?[]const u8 {
            if (stubs.getEntry(path)) |e| if (!e.value_ptr.*) {
                wanted.put(gpa, e.key_ptr.*, {}) catch {};
                return null;
            };
            return fs.files.get(path);
        }
    }.read;
    const inner = fs.vfs();
    return .{ .ctx = inner.ctx, .readFn = read, .listFn = inner.listFn };
}

fn dropStub(path: []const u8) void {
    if (stubs.fetchSwapRemove(path)) |kv| gpa.free(kv.key);
}

/// ,"missing_files":[...] with the stubs the request read; nothing without.
fn writeMissingFiles(w: *std.Io.Writer) !void {
    if (wanted.count() == 0) return;
    try w.writeAll(",\"missing_files\":[");
    for (wanted.keys(), 0..) |p, i| {
        if (i > 0) try w.writeAll(",");
        try y.json.writeString(w, p);
    }
    try w.writeAll("]");
}

/// A prepared page as bytes: eight little-endian f64 (w, h, dpi, bleed,
/// margin, scale, length of the colours, length of the alpha or -1), then
/// the two compressed streams.
fn packPage(pg: *const y.pdf.Page) ![]u8 {
    const alpha: []const u8 = pg.alpha orelse &.{};
    const out = try gpa.alloc(u8, 64 + pg.rgb.len + alpha.len);
    const head = [8]f64{
        @floatFromInt(pg.w),       @floatFromInt(pg.h),
        pg.dpi,                    pg.bleed,
        pg.margin,                 pg.scale,
        @floatFromInt(pg.rgb.len), if (pg.alpha == null) -1 else @floatFromInt(alpha.len),
    };
    for (head, 0..) |v, i| std.mem.writeInt(u64, out[i * 8 ..][0..8], @bitCast(v), .little);
    @memcpy(out[64..][0..pg.rgb.len], pg.rgb);
    @memcpy(out[64 + pg.rgb.len ..], alpha);
    return out;
}

/// The page `packPage` wrote, pointing into `bytes`; null when it is not one.
fn unpackPage(bytes: []u8) ?y.pdf.Page {
    if (bytes.len < 64) return null;
    var head: [8]f64 = undefined;
    for (&head, 0..) |*v, i| v.* = @bitCast(std.mem.readInt(u64, bytes[i * 8 ..][0..8], .little));
    const rest: f64 = @floatFromInt(bytes.len - 64);
    if (!(head[0] >= 1 and head[1] >= 1 and head[0] <= 100000 and head[1] <= 100000)) return null;
    if (!(head[6] >= 0 and head[7] >= -1 and head[6] + @max(0, head[7]) == rest)) return null;
    const rgb_len: usize = @intFromFloat(head[6]);
    return .{
        .w = @intFromFloat(head[0]),
        .h = @intFromFloat(head[1]),
        .dpi = head[2],
        .bleed = head[3],
        .margin = head[4],
        .scale = head[5],
        .rgb = bytes[64..][0..rgb_len],
        .alpha = if (head[7] < 0) null else bytes[64 + rgb_len ..],
    };
}

fn numberOf(req: *const y.json.Node, key: []const u8) f64 {
    const v = req.get(key) orelse return 0;
    return if (v.data == .number) v.data.number else 0;
}

/// True when the request has `key`: true.
fn flag(req: *const y.json.Node, key: []const u8) bool {
    return if (req.get(key)) |p| (p.data == .bool and p.data.bool) else false;
}

/// True when the request has "prepared": true: its card is in `input`.
fn isPrepared(req: *const y.json.Node) bool {
    return flag(req, "prepared");
}

fn printReset() void {
    if (print_sheets) |*s| s.deinit();
    print_sheets = null;
}

/// The print layout of a pdf_begin request; null without "print", error
/// text for options out of range.
fn printOptionsOf(req: *const y.json.Node) union(enum) { none, ok: y.print.Options, err: []const u8 } {
    const p = req.get("print") orelse return .none;
    if (p.data != .object) return .none;
    var o: y.print.Options = .{};
    const page_text = if (p.get("page")) |v| (if (v.data == .string) v.data.string else "") else "a4";
    const page = y.print.parsePage(page_text) orelse return .{ .err = "print.page must be a4, letter, a4-landscape, letter-landscape or WxH in mm" };
    o.page_w = page[0];
    o.page_h = page[1];
    if (p.get("gap")) |v| {
        if (!(v.data == .number and v.data.number >= 0 and v.data.number <= y.print.max_gap_mm)) return .{ .err = "print.gap must be 0 to 50 mm" };
        o.gap = v.data.number * y.print.mm;
    }
    if (p.get("margin")) |v| {
        if (!(v.data == .number and v.data.number >= 0 and v.data.number <= y.print.max_margin_mm)) return .{ .err = "print.margin must be 0 to 50 mm" };
        o.margin = v.data.number * y.print.mm;
    }
    if (p.get("crop_marks")) |v| o.crop_marks = v.data == .bool and v.data.bool;
    if (p.get("duplex")) |v| {
        o.duplex = if (v.data == .string) std.meta.stringToEnum(y.print.Duplex, v.data.string) orelse return .{ .err = "print.duplex must be long or short" } else return .{ .err = "print.duplex must be long or short" };
    }
    return .{ .ok = o };
}

/// Card `index` written once into `pdf` for a print layout page: as vectors
/// with "vector": true, otherwise as an image at "scale". Null when nothing
/// could be drawn.
fn printCard(pdf: *y.pdf.Writer, set: *const y.project.Set, index: usize, date: []const u8, clock: Clock, req: *const y.json.Node, diags: *y.diag.List) !?y.pdf.Card {
    const opts: y.render.Options = .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset };
    if (wantsVector(req)) {
        var scene = y.vector.Scene.init(gpa);
        defer scene.deinit();
        scene.raster_scale = rasterScale(req);
        if (!try y.render.renderVector(gpa, getAssets(), set, index, opts, &scene, diags)) return null;
        return try pdf.vectorCard(&scene);
    }
    var o = opts;
    o.scale = scaleOf(req);
    var bmp = (try y.render.renderCard(gpa, getAssets(), set, index, o, diags)) orelse return null;
    defer bmp.deinit(gpa);
    return try pdf.imageCard(&bmp);
}

/// The sheet being filled by sheet_begin / sheet_card / sheet_finish: its
/// grid, the sheet itself (made when the first card gives the cell size)
/// and the cards on it: `sheet_used` the filled cells, `sheet_cards` the
/// cards placed without a "slot" (each in the first free cell).
var sheet_grid: ?[2]u32 = null;
var sheet_now: ?y.raster.Sheet = null;
var sheet_used: std.StaticBitSet(100 * 100) = .initEmpty();
var sheet_cards: usize = 0;

fn sheetReset() void {
    if (sheet_now) |*s| s.deinit(gpa);
    sheet_now = null;
    sheet_used = .initEmpty();
    sheet_cards = 0;
}

/// The first cell of the sheet that holds no card yet.
fn sheetFreeCell(capacity: usize) ?usize {
    var it = sheet_used.iterator(.{ .kind = .unset });
    const i = it.next() orelse return null;
    return if (i < capacity) i else null;
}

/// The project loaded from the files now in the file system. Loading checks
/// every design of the project, which costs far more than drawing one small
/// card, so it is kept until a file changes (`dropProject`).
const Loaded = struct {
    arena: std.heap.ArenaAllocator,
    project: y.project.Project,
    diags: y.diag.List,
    /// The project in other languages ("lang" of a request), made once.
    langs: std.StringHashMapUnmanaged(Translated) = .empty,
};
const Translated = struct {
    project: y.project.Project,
    /// Its problems, hints for missing strings [1124] included.
    diags: []const y.diag.Diagnostic,
};
var loaded: ?*Loaded = null;

fn dropProject() void {
    const l = loaded orelse return;
    loaded = null;
    var arena = l.arena;
    arena.deinit();
    gpa.destroy(l);
}

/// The project of the files now in the file system. Its problems are added
/// to `diags`, the list of the request, which may collect more.
fn loadProject(diags: *y.diag.List) !y.project.Project {
    if (loaded == null) {
        const l = try gpa.create(Loaded);
        errdefer gpa.destroy(l);
        // The whole struct at once: a field left out (`langs`) would keep
        // what the freed one before it held.
        l.* = .{ .arena = std.heap.ArenaAllocator.init(gpa), .project = undefined, .diags = undefined };
        errdefer l.arena.deinit();
        const a = l.arena.allocator();
        l.diags = y.diag.List.init(a);
        l.project = try y.project.load(a, files(), &l.diags);
        loaded = l;
    }
    try diags.items.appendSlice(diags.arena, loaded.?.diags.items.items);
    return loaded.?.project;
}

/// The project in the language `code` (`lang.apply`), made once per
/// language until the files change. Its problems go to `diags`; the hints
/// for texts without a string [1124] only when `hints` is set.
fn translatedProject(code: []const u8, diags: *y.diag.List, hints: bool) !y.project.Project {
    var scratch = y.diag.List.init(diags.arena);
    _ = try loadProject(&scratch);
    const l = loaded.?;
    // Only the project's own languages are kept (at most one entry each);
    // any other code is answered with its error [1122] from this request.
    const known = if (l.project.languages) |ls| ls.has(code) else false;
    if (!known) {
        var ld = y.diag.List.init(diags.arena);
        const p = try y.lang.apply(diags.arena, &ld, files(), &l.project, try diags.arena.dupe(u8, code), .{ .hints = true });
        for (ld.items.items) |d| if (hints or d.code != 1124) try diags.items.append(diags.arena, d);
        return p;
    }
    const a = l.arena.allocator();
    if (!l.langs.contains(code)) {
        // The code outlives this request: it is the sets' `lang`.
        const kept = try a.dupe(u8, code);
        var ld = y.diag.List.init(a);
        const p = try y.lang.apply(a, &ld, files(), &l.project, kept, .{ .hints = true });
        try l.langs.put(a, kept, .{ .project = p, .diags = ld.items.items });
    }
    const t = l.langs.get(code).?;
    for (t.diags) |d| if (hints or d.code != 1124) try diags.items.append(diags.arena, d);
    return t.project;
}

fn getAssets() *y.render.Assets {
    if (assets == null) assets = y.render.Assets.init(gpa, files());
    return &assets.?;
}

export fn alloc(len: usize) ?[*]u8 {
    const m = gpa.alloc(u8, @max(len, 1)) catch return null;
    return m.ptr;
}

export fn free(ptr: [*]u8, len: usize) void {
    gpa.free(ptr[0..@max(len, 1)]);
}

export fn vfs_put(path_ptr: [*]const u8, path_len: usize, data_ptr: [*]const u8, data_len: usize) i32 {
    const path = path_ptr[0..path_len];
    dropProject();
    dropStub(path);
    fs.put(path, data_ptr[0..data_len]) catch return -1;
    if (assets) |*a| a.invalidate(path);
    return 0;
}

/// Names a file (a picture) without its content: see `vfs_fill`.
export fn vfs_stub(path_ptr: [*]const u8, path_len: usize) i32 {
    const path = path_ptr[0..path_len];
    dropProject();
    dropStub(path);
    fs.put(path, &.{}) catch return -1;
    const key = gpa.dupe(u8, path) catch return -1;
    stubs.put(gpa, key, false) catch {
        gpa.free(key);
        return -1;
    };
    if (assets) |*a| a.invalidate(path);
    return 0;
}

/// The content of a file named by `vfs_stub`. The loaded project stays: it
/// was the same file all along.
export fn vfs_fill(path_ptr: [*]const u8, path_len: usize, data_ptr: [*]const u8, data_len: usize) i32 {
    const path = path_ptr[0..path_len];
    const filled = stubs.getPtr(path) orelse return -1;
    fs.put(path, data_ptr[0..data_len]) catch return -1;
    filled.* = true;
    if (assets) |*a| a.invalidate(path);
    return 0;
}

/// Drops the decoded pictures, and the content of the stubs, when together
/// they take more than `limit` bytes; they are read again when needed.
/// Returns 1 when it did.
export fn trim(limit: usize) i32 {
    vector_cache.max_bytes = limit / 4;
    if (vector_cache.bytes > limit / 4) vector_cache.clear(gpa);
    const a = if (assets) |*a| a else return 0;
    var bytes: usize = 0;
    var it = a.images.valueIterator();
    while (it.next()) |e| if (e.* == .ok) {
        var img: ?*y.raster.Image = e.ok;
        while (img) |i| : (img = i.half) bytes +|= i.px.len * 2;
    };
    for (stubs.keys(), stubs.values()) |k, filled| if (filled) {
        if (fs.files.get(k)) |d| bytes +|= d.len;
    };
    if (bytes <= limit) return 0;
    a.deinit();
    assets = null;
    for (stubs.keys(), stubs.values()) |k, *filled| if (filled.*) {
        fs.put(k, &.{}) catch continue;
        filled.* = false;
    };
    return 1;
}

/// Hands the next request `len` bytes at `ptr`, from `alloc`; they are freed
/// after it.
export fn request_input(ptr: [*]u8, len: usize) void {
    if (input.len > 0) gpa.free(input);
    input = ptr[0..@max(len, 1)];
}

export fn vfs_remove(path_ptr: [*]const u8, path_len: usize) void {
    const path = path_ptr[0..path_len];
    dropProject();
    dropStub(path);
    fs.remove(path);
    if (assets) |*a| a.invalidate(path);
}

export fn vfs_clear() void {
    dropProject();
    for (stubs.keys()) |k| gpa.free(k);
    stubs.clearRetainingCapacity();
    fs.clear();
    if (assets) |*a| {
        a.deinit();
        assets = null;
    }
}

export fn result_json_ptr() [*]const u8 {
    return result_json.items.ptr;
}

export fn result_json_len() usize {
    return result_json.items.len;
}

export fn result_bin_ptr() [*]const u8 {
    return result_bin.ptr;
}

export fn result_bin_len() usize {
    return result_bin.len;
}

/// Returns 0 on success, 1 when the request itself was invalid (the JSON
/// result then holds {"error": ...}), -1 when out of memory.
export fn request(ptr: [*]const u8, len: usize) i32 {
    result_json.clearRetainingCapacity();
    if (result_bin.len > 0) gpa.free(result_bin);
    result_bin = &.{};
    wanted.clearRetainingCapacity();
    defer if (input.len > 0) {
        gpa.free(input);
        input = &.{};
    };
    var arena_state = std.heap.ArenaAllocator.init(gpa);
    defer arena_state.deinit();
    return handle(arena_state.allocator(), ptr[0..len]) catch -1;
}

/// The optional render clock of a request: "now" (UTC instant) and
/// "utc_offset" (hours, -14 to 14). Anything else is left out.
const Clock = struct { now: ?[]const u8 = null, utc_offset: ?f64 = null };

fn clockOf(req: *const y.json.Node) Clock {
    var c: Clock = .{};
    if (req.get("now")) |n| {
        if (n.data == .string) c.now = n.data.string;
    }
    if (req.get("utc_offset")) |o| {
        if (o.data == .number and o.data.number >= -14 and o.data.number <= 14) c.utc_offset = o.data.number;
    }
    return c;
}

/// The "card" of a request: a card index, 0 when absent or not a number.
/// A number past any set (or not finite) is kept past it, so the set
/// answers that the card does not exist instead of the cast trapping.
fn cardOf(req: *const y.json.Node) usize {
    const c = req.get("card") orelse return 0;
    if (c.data != .number or !(c.data.number >= 0)) return 0;
    const max: f64 = @floatFromInt(std.math.maxInt(u32));
    return if (c.data.number >= max) std.math.maxInt(u32) else @intFromFloat(c.data.number);
}

/// The cards "from" up to "to" (not included) of `n`; every card without them.
fn cardRange(req: *const y.json.Node, n: usize) struct { usize, usize } {
    const at = struct {
        fn at(r: *const y.json.Node, key: []const u8, none: usize, max: usize) usize {
            const c = r.get(key) orelse return none;
            if (c.data != .number or !(c.data.number >= 0)) return none;
            return if (c.data.number >= @as(f64, @floatFromInt(max))) max else @intFromFloat(c.data.number);
        }
    }.at;
    const to = at(req, "to", n, n);
    return .{ @min(at(req, "from", 0, n), to), to };
}

/// The optional "scale" of a request (1 when absent or not a number; the
/// core rejects a scale that makes the bitmap too large).
fn scaleOf(req: *const y.json.Node) f64 {
    const p = req.get("scale") orelse return 1;
    return if (p.data == .number) p.data.number else 1;
}

/// The optional "scale" of a vector request: pixels per canvas pixel for
/// the parts drawn as pixels, 1 to 4 (default 2).
fn rasterScale(req: *const y.json.Node) f32 {
    const v = if (req.get("scale")) |s| (if (s.data == .number) s.data.number else 2) else 2;
    return @floatCast(std.math.clamp(v, 1, 4));
}

/// The JPEG options of a request: "quality" (a whole number from 1 to 100,
/// default 90) and "background" (an opaque "#rrggbb" under transparent
/// pixels, default white), as the server takes them. Error text for others.
fn lossyOf(req: *const y.json.Node) union(enum) { ok: y.raster.LossyOptions, err: []const u8 } {
    var o: y.raster.LossyOptions = .{};
    if (req.get("quality")) |q| if (q.data != .null) {
        if (!(q.data == .number and q.data.number >= 1 and q.data.number <= 100 and q.data.number == @floor(q.data.number))) return .{ .err = "quality must be a whole number from 1 to 100" };
        o.quality = @intFromFloat(q.data.number);
    };
    if (req.get("background")) |bg| if (bg.data != .null) {
        const color = if (bg.data == .string) y.value.Color.parseHex(bg.data.string) else null;
        if (color == null or color.?.a != 65535) return .{ .err = "background must be an opaque colour like #ffffff" };
        o.background = color;
    };
    return .{ .ok = o };
}

/// True when the request has "vector": true.
fn wantsVector(req: *const y.json.Node) bool {
    return flag(req, "vector");
}

/// Draws card `index` as a vector page of `pdf`; false when nothing could be drawn.
fn addVectorPage(pdf: *y.pdf.Writer, a: *y.render.Assets, set: *const y.project.Set, index: usize, date: []const u8, clock: Clock, marks: bool, scale: f32, diags: *y.diag.List) !bool {
    var scene = y.vector.Scene.init(gpa);
    defer scene.deinit();
    scene.raster_scale = scale;
    if (!try y.render.renderVector(gpa, a, set, index, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset }, &scene, diags)) return false;
    try pdf.addVector(&scene, marks);
    return true;
}

/// The set a request names: a set of the project, or "component:<path>",
/// a component on its own with the request's "component_preview".
fn resolveSet(arena: std.mem.Allocator, req: *const y.json.Node, proj: *const y.project.Project, name: []const u8, diags: *y.diag.List) !?*const y.project.Set {
    if (!std.mem.startsWith(u8, name, y.project.component_prefix)) return proj.findSet(name);
    var opts: y.project.PreviewOpts = .{};
    if (req.get("component_preview")) |cp| if (cp.data == .object) {
        if (cp.get("width")) |v| if (v.data == .number) {
            opts.width = v.data.number;
        };
        if (cp.get("height")) |v| if (v.data == .number) {
            opts.height = v.data.number;
        };
        opts.values = cp.get("values");
    };
    const path = name[y.project.component_prefix.len..];
    var set = (try y.project.componentSet(arena, files(), diags, path, opts)) orelse return null;
    set.utc_offset = proj.utc_offset;
    // `lang` works in a component on its own; its texts stay as written.
    if (proj.sets.len > 0) set.lang = proj.sets[0].lang else if (proj.languages) |l| {
        set.lang = l.source;
    }
    const out = try arena.create(y.project.Set);
    out.* = set;
    return out;
}

/// {"op":"strings","lang":"en"}: every translatable text of the project
/// (`lang.collect`) with its string in that language, for the editor's
/// Translate stage:
///   {"languages":{"source":"de","targets":["en"]}|null,"lang":"en"|null,
///    "file":"lang/en.strings.json"|null,
///    "entries":[{"kind":"card"|"design","file","card"|null,"key",
///      "item_key"|null,"source","text"|null,"needed","at":{"file","path"},
///      "set","index"}],
///    "diagnostics":[...]}
/// "text" is the string of the strings file (null: none, the source text
/// is drawn); "needed" is false for texts without letters (numbers,
/// symbols, only {…}). "set" is the set's name and "index" the card (card
/// texts) or layer index (design texts). Without "lang" (or with the
/// source language) every "text" is null. Strings that match no text are
/// in the diagnostics [1123]. "item_key" is the key a string of a list
/// item can be written under instead of the index (`steps.<key>.name`):
/// the item's first text field, null without one or when it is only
/// digits (it would read as an index).
fn stringsOp(arena: std.mem.Allocator, w: *std.Io.Writer, proj: *const y.project.Project, code: ?[]const u8, diags: *y.diag.List) !i32 {
    const base = loaded.?.project;
    const entries = try y.lang.collect(arena, &base);
    var strings: ?y.lang.Strings = null;
    if (code) |c| if (base.languages) |l| if (!std.mem.eql(u8, c, l.source) and l.has(c)) {
        var scratch = y.diag.List.init(arena);
        var missing = false;
        strings = try y.lang.loadStrings(arena, &scratch, files(), c, &missing);
    };
    _ = proj;
    try w.writeAll("{\"languages\":");
    if (base.languages) |l| {
        try w.writeAll("{\"source\":");
        try y.json.writeString(w, l.source);
        try w.writeAll(",\"targets\":[");
        for (l.targets, 0..) |t, i| {
            if (i > 0) try w.writeAll(",");
            try y.json.writeString(w, t);
        }
        try w.writeAll("]}");
    } else try w.writeAll("null");
    try w.writeAll(",\"lang\":");
    if (code) |c| try y.json.writeString(w, c) else try w.writeAll("null");
    try w.writeAll(",\"file\":");
    if (code) |c| try y.json.writeString(w, try y.lang.stringsPath(arena, c)) else try w.writeAll("null");
    try w.writeAll(",\"entries\":[");
    for (entries, 0..) |*e, i| {
        if (i > 0) try w.writeAll(",");
        try w.print("{{\"kind\":\"{s}\",\"file\":", .{@tagName(e.kind)});
        try y.json.writeString(w, e.file);
        try w.writeAll(",\"card\":");
        if (e.card) |c| try y.json.writeString(w, c) else try w.writeAll("null");
        try w.writeAll(",\"key\":");
        try y.json.writeString(w, e.key);
        try w.writeAll(",\"item_key\":");
        if (y.lang.itemKey(e)) |k| try y.json.writeString(w, k) else try w.writeAll("null");
        try w.writeAll(",\"source\":");
        try y.json.writeString(w, e.source);
        try w.writeAll(",\"text\":");
        if (if (strings) |*s| y.lang.lookup(s, e) else null) |t| try y.json.writeString(w, t) else try w.writeAll("null");
        try w.print(",\"needed\":{},\"at\":{{\"file\":", .{e.needed});
        try y.json.writeString(w, e.at_file);
        try w.writeAll(",\"path\":");
        try y.json.writeString(w, e.at_path);
        try w.writeAll("},\"set\":");
        try y.json.writeString(w, base.sets[e.set].name);
        try w.print(",\"index\":{d}}}", .{e.index});
    }
    try w.writeAll("],\"diagnostics\":");
    try diags.writeJson(w);
    try w.writeAll("}");
    return 0;
}

/// Evaluates a card without drawing it (as check_cards); the sizes of its texts.
fn evaluate(arena: std.mem.Allocator, a: *y.render.Assets, set: *const y.project.Set, card: usize, date: []const u8, clock: Clock, diags: *y.diag.List) ![]const y.langfit.Size {
    if (!set.ok or card >= set.cards.len) return &.{};
    var outline: y.render.Outline = .{ .arena = arena };
    var bmp = (try y.render.renderCard(gpa, a, set, card, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset, .preview = true, .dry = true, .outline = &outline }, diags)) orelse return &.{};
    bmp.deinit(gpa);
    return y.langfit.sizes(arena, outline.items.items);
}

/// {"op":"names"}: the paths of the files an export writes (see the top).
fn namesOp(arena: std.mem.Allocator, w: *std.Io.Writer, base: *const y.project.Project, req: *const y.json.Node, lang: ?[]const u8) !i32 {
    var proj = base.*;
    var problem: ?y.outname.Problem = null;
    if (req.get("output_name")) |n| if (n.data == .string) {
        proj.output_name = null;
        if (n.data.string.len > 0) {
            problem = try y.outname.problem(arena, n.data.string, proj.sets);
            if (problem == null) proj.output_name = n.data.string;
        }
    };
    const folder = if (req.get("folder")) |f| f.data == .bool and f.data.bool else false;
    const own_names: y.outname.Names = .{ .proj = &proj, .folder = if (folder) lang else null };
    const list: []const y.json.Node = if (req.get("files")) |f| (if (f.data == .array) f.data.array else &.{}) else &.{};
    var taken: y.outname.Taken = .{ .arena = arena };
    const custom = try arena.alloc(bool, list.len);
    // The files of an export in several languages: each in its own project.
    var others: std.StringHashMapUnmanaged(*const y.project.Project) = .empty;
    try w.writeAll("{\"names\":[");
    for (list, custom, 0..) |*f, *own, i| {
        var names = own_names;
        if (f.get("lang")) |l| if (l.data == .string and l.data.string.len > 0) {
            const code = l.data.string;
            const slot = try others.getOrPut(arena, code);
            if (!slot.found_existing) {
                var ignored = y.diag.List.init(arena);
                const p = try arena.create(y.project.Project);
                p.* = try translatedProject(code, &ignored, false);
                p.output_name = proj.output_name;
                slot.value_ptr.* = p;
            }
            names = .{ .proj = slot.value_ptr.*, .folder = code };
        };
        const set_name = if (f.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const ext = if (f.get("ext")) |e| (if (e.data == .string) e.data.string else "png") else "png";
        const set = names.proj.findSet(set_name) orelse {
            w.end = 0;
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        own.* = names.template(set) != null;
        var owner: y.outname.Taken.Owner = .{ .set = set.name, .lang = names.folder orelse "" };
        const path = if (f.get("card") != null) blk: {
            const index = cardOf(f);
            if (index >= set.cards.len) {
                w.end = 0;
                try w.writeAll("{\"error\":\"unknown card\"}");
                return 1;
            }
            owner.card = set.cards[index].id;
            break :blk try names.card(arena, set, index, ext);
        } else blk: {
            const whole = try names.whole(arena, set);
            const n: f64 = if (f.get("sheet")) |s| (if (s.data == .number) s.data.number else 0) else 0;
            break :blk if (n >= 1) try std.fmt.allocPrint(arena, "{s}-{d}.{s}", .{ whole, n, ext }) else try std.fmt.allocPrint(arena, "{s}.{s}", .{ whole, ext });
        };
        if (try taken.claim(path, owner, own.*)) |other| if (problem == null) {
            problem = try y.outname.clash(arena, path, other, owner);
        };
        if (i > 0) try w.writeByte(',');
        try y.json.writeString(w, path);
    }
    try w.writeAll("],\"custom\":[");
    for (custom, 0..) |c, i| try w.print("{s}{}", .{ if (i > 0) "," else "", c });
    try w.writeAll("],\"problem\":");
    if (problem) |p| {
        try w.writeAll("{\"message\":");
        try y.json.writeString(w, p.message);
        try w.writeAll(",\"hint\":");
        if (p.hint) |h| try y.json.writeString(w, h) else try w.writeAll("null");
        try w.writeAll("}");
    } else try w.writeAll("null");
    try w.writeAll("}");
    return 0;
}

fn handle(arena: std.mem.Allocator, req_text: []const u8) !i32 {
    var aw: std.Io.Writer.Allocating = .init(arena);
    const w = &aw.writer;
    defer {
        result_json.clearRetainingCapacity();
        result_json.appendSlice(gpa, aw.written()) catch {};
    }
    const req = switch (try y.json.parse(arena, req_text)) {
        .ok => |n| n,
        .err => |e| {
            try w.print("{{\"error\":\"invalid request JSON: {s}\"}}", .{e.message});
            return 1;
        },
    };
    const op = if (req.get("op")) |o| (if (o.data == .string) o.data.string else "") else "";
    const clock = clockOf(&req);

    if (std.mem.eql(u8, op, "info")) {
        try w.print("{{\"version\":\"{s}\",\"format\":{d},\"channel\":\"{s}\"}}", .{ y.version, y.format_version, y.channel });
        return 0;
    }

    if (std.mem.eql(u8, op, "barcode")) {
        const str = struct {
            fn of(r: *const y.json.Node, key: []const u8) ?[]const u8 {
                const n = r.get(key) orelse return null;
                return if (n.data == .string) n.data.string else null;
            }
        }.of;
        const format = std.meta.stringToEnum(y.symbol.Format, str(&req, "format") orelse "") orelse {
            try w.writeAll("{\"error\":\"unknown barcode format\"}");
            return 1;
        };
        var br: y.api.BarcodeRequest = .{ .format = format, .text = str(&req, "text") orelse "" };
        if (format == .pdf417) br.ecc = y.pdf417.auto_level;
        if (str(&req, "check")) |c| br.check = std.meta.stringToEnum(y.symbol.Check, c) orelse .auto;
        if (str(&req, "level")) |c| br.level = std.meta.stringToEnum(y.qr.Level, c) orelse .medium;
        if (str(&req, "mode")) |c| br.qr_mode = std.meta.stringToEnum(y.qr.Mode, c) orelse .auto;
        if (req.get("ecc")) |e| if (e.data == .number) {
            br.ecc = @intFromFloat(std.math.clamp(@floor(e.data.number), 0, 90));
        };
        if (req.get("modules")) |m| br.modules = m.data == .bool and m.data.bool;
        try y.api.writeBarcodeInfo(arena, w, br);
        return 0;
    }

    // {"op":"limits","limits":{"layers":2000,"repeat":null,...}}: the limits of
    // the server that hosts the editor, as its /api/capabilities gives them.
    // A number sets a limit, null removes it, a missing or other value keeps
    // it. Answers with the limits now in force.
    if (std.mem.eql(u8, op, "limits")) {
        dropProject();
        if (req.get("limits")) |given| if (given.data == .object) {
            for (y.limits.settings) |setting| {
                const v = given.get(setting.key) orelse continue;
                switch (v.data) {
                    .null => y.limits.set(setting, setting.ceiling),
                    .number => |n| if (n >= 1 and n == @floor(n)) {
                        const scaled = n * @as(f64, @floatFromInt(setting.factor));
                        const ceiling: f64 = @floatFromInt(setting.ceiling);
                        y.limits.set(setting, if (scaled >= ceiling) setting.ceiling else @intFromFloat(scaled));
                    },
                    else => {},
                }
            }
        };
        try w.writeAll("{\"limits\":");
        try y.limits.writeJson(w, y.limits.current);
        try w.writeAll("}");
        return 0;
    }

    var diags = y.diag.List.init(arena);
    // "lang": the request is answered in that language of the project
    // (`lang.apply`). check then lists every text without a string as a
    // hint [1124]; without "lang", check reads every strings file.
    const req_lang: ?[]const u8 = if (req.get("lang")) |n| (if (n.data == .string and n.data.string.len > 0) n.data.string else null) else null;
    var proj = try loadProject(&diags);
    if (req_lang) |code| proj = try translatedProject(code, &diags, std.mem.eql(u8, op, "check"));

    if (std.mem.eql(u8, op, "names")) return try namesOp(arena, w, &proj, &req, req_lang);
    if (std.mem.eql(u8, op, "strings")) return try stringsOp(arena, w, &proj, req_lang, &diags);

    if (std.mem.eql(u8, op, "check")) {
        // Without "lang": the problems of every strings file (as
        // `lang.checkAll`, but with the translated projects kept).
        if (req_lang == null) if (proj.languages) |l| for (l.targets) |code| {
            if (files().read(try y.lang.stringsPath(arena, code)) == null) continue;
            _ = try translatedProject(code, &diags, false);
        };
        try y.outname.check(arena, &diags, &proj);
        try w.writeAll("{\"diagnostics\":");
        try diags.writeJson(w);
        try w.writeAll(",\"project\":");
        try y.api.writeProject(w, &proj);
        try w.writeAll(",\"components\":");
        try y.api.writeComponents(w, try y.project.components(arena, files()));
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "render")) {
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const card_index = cardOf(&req);
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        const preview = if (req.get("preview")) |p| (p.data == .bool and p.data.bool) else true;
        const format = if (req.get("format")) |f| (if (f.data == .string) f.data.string else "rgba") else "rgba";
        const want_layout = if (req.get("layout")) |p| (p.data == .bool and p.data.bool) else false;
        const scale = scaleOf(&req);
        const compression = std.meta.stringToEnum(y.raster.Compression, if (req.get("compression")) |c| (if (c.data == .string) c.data.string else "") else "") orelse .default;
        const jpg = std.mem.eql(u8, format, "jpg");
        const lossy: y.raster.LossyOptions = if (jpg) switch (lossyOf(&req)) {
            .ok => |o| o,
            .err => |e| {
                try w.print("{{\"error\":\"{s}\"}}", .{e});
                return 1;
            },
        } else .{};
        var outline: y.render.Outline = .{ .arena = arena };
        var filter: ?y.render.Options.Filter = null;
        inline for (.{ "only", "except" }) |mode| if (req.get(mode)) |list| if (list.data == .array) {
            const ids = try arena.alloc([]const u8, list.data.array.len);
            var n: usize = 0;
            for (list.data.array) |item| if (item.data == .string) {
                ids[n] = item.data.string;
                n += 1;
            };
            filter = .{ .ids = ids[0..n], .mode = @field(y.render.Options.Filter.Mode, mode) };
        };

        const a = getAssets();
        for (a.missing_urls.items) |u| gpa.free(u);
        a.missing_urls.clearRetainingCapacity();

        var width: u32 = 0;
        var height: u32 = 0;
        var canvas_w: u32 = 0;
        var canvas_h: u32 = 0;
        var dpi: f64 = 0;
        var bleed: f64 = 0;
        if (try resolveSet(arena, &req, &proj, set_name, &diags)) |set| {
            if (std.mem.eql(u8, format, "page") and wantsVector(&req)) {
                var scene = y.vector.Scene.init(gpa);
                defer scene.deinit();
                scene.raster_scale = rasterScale(&req);
                if (set.ok and try y.render.renderVector(gpa, a, set, card_index, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset }, &scene, &diags)) {
                    width = scene.width;
                    height = scene.height;
                    canvas_w = scene.width;
                    canvas_h = scene.height;
                    dpi = scene.dpi;
                    bleed = scene.bleed;
                    var page = if (flag(&req, "print")) try y.pdf_vector.prepareCard(gpa, &vector_cache, &scene) else try y.pdf_vector.preparePage(gpa, &vector_cache, &scene, flag(&req, "crop_marks"));
                    defer page.deinit(gpa);
                    result_bin = try page.pack(gpa);
                }
            } else if (try y.render.renderCard(gpa, a, set, card_index, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset, .preview = preview, .outline = if (want_layout) &outline else null, .scale = scale, .filter = filter }, &diags)) |bmp_const| {
                var bmp = bmp_const;
                defer bmp.deinit(gpa);
                width = bmp.w;
                height = bmp.h;
                canvas_w = bmp.canvas_w;
                canvas_h = bmp.canvas_h;
                dpi = bmp.dpi;
                bleed = bmp.bleed;
                if (std.mem.eql(u8, format, "png") or std.mem.eql(u8, format, "png16")) {
                    result_bin = try y.raster.encodePngLevel(gpa, &bmp, std.mem.eql(u8, format, "png16"), compression);
                } else if (std.mem.eql(u8, format, "page")) {
                    // One page of an image PDF, for pdf_page of another instance.
                    if (if (req.get("crop_marks")) |p| (p.data == .bool and p.data.bool) else false) {
                        const marked = try y.raster.withCropMarks(gpa, &bmp);
                        bmp.deinit(gpa);
                        bmp = marked;
                    }
                    var page = try y.pdf.Page.init(gpa, &bmp);
                    defer page.deinit(gpa);
                    result_bin = try packPage(&page);
                } else if (jpg) {
                    result_bin = y.raster.encodeJpeg(gpa, &bmp, lossy) catch |e| switch (e) {
                        error.OutOfMemory => return error.OutOfMemory,
                        else => {
                            try w.writeAll("{\"error\":\"could not encode the jpg image\"}");
                            return 1;
                        },
                    };
                } else {
                    result_bin = try y.raster.toRgba8(gpa, &bmp);
                }
            }
        } else {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        }
        try w.print("{{\"width\":{d},\"height\":{d},\"canvas_width\":{d},\"canvas_height\":{d},\"dpi\":{d},\"bleed\":{d},\"diagnostics\":", .{ width, height, canvas_w, canvas_h, dpi, bleed });
        try diags.writeJson(w);
        try w.writeAll(",\"missing_urls\":");
        try y.api.writeMissingUrls(w, a);
        try writeMissingFiles(w);
        if (want_layout) {
            try w.writeAll(",\"layout\":");
            try y.api.writeOutline(w, outline.items.items);
        }
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "look")) {
        // {"op":"look","set":"name","card":0,"date":"..."}: the look hash of
        // the card (`raster.Bitmap.lookHash`) as 16 hex digits, from a full
        // render at scale 1 without the preview placeholders; "" when the
        // card is not drawn. No binary result.
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const card_index = cardOf(&req);
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        const set = try resolveSet(arena, &req, &proj, set_name, &diags) orelse {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        var hash: ?u64 = null;
        if (set.ok) if (try y.render.renderCard(gpa, getAssets(), set, card_index, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset }, &diags)) |bmp_const| {
            var bmp = bmp_const;
            defer bmp.deinit(gpa);
            hash = bmp.lookHash();
        };
        if (hash) |h| try w.print("{{\"look\":\"{x:0>16}\",\"diagnostics\":", .{h}) else try w.writeAll("{\"look\":\"\",\"diagnostics\":");
        try diags.writeJson(w);
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "svg")) {
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const card_index = cardOf(&req);
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        const set = try resolveSet(arena, &req, &proj, set_name, &diags) orelse {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        const a = getAssets();
        for (a.missing_urls.items) |u| gpa.free(u);
        a.missing_urls.clearRetainingCapacity();
        var scene = y.vector.Scene.init(gpa);
        defer scene.deinit();
        scene.raster_scale = rasterScale(&req);
        var drawn = false;
        if (set.ok) drawn = try y.render.renderVector(gpa, a, set, card_index, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset }, &scene, &diags);
        if (drawn) result_bin = try y.svg.write(gpa, &scene);
        try w.print("{{\"width\":{d},\"height\":{d},\"diagnostics\":", .{ scene.width, scene.height });
        try diags.writeJson(w);
        try w.writeAll(",\"missing_urls\":");
        try y.api.writeMissingUrls(w, a);
        try writeMissingFiles(w);
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "scope") or std.mem.eql(u8, op, "eval")) {
        // The expression field at JSON pointer `path` of the set's design:
        // what it can use (scope), or the live value of `src` in its place
        // for one card (eval).
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const path = if (req.get("path")) |p| (if (p.data == .string) p.data.string else "") else "";
        const set = try resolveSet(arena, &req, &proj, set_name, &diags) orelse {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        const field = y.exprapi.fieldAt(set.design, path) orelse {
            try w.writeAll("{\"error\":\"no expression field at path\"}");
            return 1;
        };
        if (std.mem.eql(u8, op, "scope")) {
            try y.exprapi.writeScope(w, set.design, field);
            return 0;
        }
        const src = if (req.get("src")) |s| (if (s.data == .string) s.data.string else "") else "";
        const card_index = cardOf(&req);
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        try y.exprapi.writeEval(gpa, arena, w, getAssets(), set, field, src, .{ .card = card_index, .date = date, .now = clock.now, .utc_offset = clock.utc_offset });
        return 0;
    }

    if (std.mem.eql(u8, op, "check_langs")) {
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const card_index = cardOf(&req);
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        const source_set = proj.findSet(set_name) orelse {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        const a = getAssets();
        // Nothing is drawn: like check_cards, no pixels are kept.
        a.sizes_only = true;
        defer a.sizes_only = false;
        // The card in the source language: its problems and text sizes.
        var in_source = y.diag.List.init(arena);
        const source_sizes = try evaluate(arena, a, source_set, card_index, date, clock, &in_source);
        const langs: []const y.json.Node = if (req.get("langs")) |l| (if (l.data == .array) l.data.array else &.{}) else &.{};
        try w.writeAll("{\"langs\":[");
        for (langs, 0..) |*l, i| {
            const code = if (l.data == .string) l.data.string else "";
            var ignored = y.diag.List.init(arena);
            const p = try translatedProject(code, &ignored, false);
            var found = y.diag.List.init(arena);
            try found.items.appendSlice(arena, in_source.items.items);
            const before = found.items.items.len;
            if (p.findSet(set_name)) |set| {
                const sizes = try evaluate(arena, a, set, card_index, date, clock, &found);
                if (card_index < set.cards.len) try y.langfit.compare(&found, set, set.cards[card_index].id, source_set.lang, source_sizes, sizes);
            }
            const new: y.diag.List = .{ .arena = arena, .items = .fromOwnedSlice(found.items.items[before..]) };
            if (i > 0) try w.writeByte(',');
            try w.writeAll("{\"lang\":");
            try y.json.writeString(w, code);
            try w.writeAll(",\"diagnostics\":");
            try new.writeJson(w);
            try w.writeByte('}');
        }
        try w.writeAll("]");
        try writeMissingFiles(w);
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "pdf") or std.mem.eql(u8, op, "check_cards")) {
        // pdf: every card of the set as one PDF (result_bin), optionally with
        // crop marks. check_cards: evaluate every card without drawing.
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        const marks = if (req.get("crop_marks")) |p| (p.data == .bool and p.data.bool) else false;
        const vector = wantsVector(&req);
        const dry = std.mem.eql(u8, op, "check_cards");
        const scale = scaleOf(&req);
        const set = try resolveSet(arena, &req, &proj, set_name, &diags) orelse {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        const a = getAssets();
        a.sizes_only = dry;
        defer a.sizes_only = false;
        var pages: usize = 0;
        if (set.ok) {
            var pdf = try y.pdf.Writer.init(gpa);
            defer pdf.deinit();
            // check_cards: "from" and "to" (not included) take some of the cards.
            const from, const to = if (dry) cardRange(&req, set.cards.len) else .{ 0, set.cards.len };
            for (from..to) |i| {
                if (vector and !dry) {
                    if (try addVectorPage(&pdf, a, set, i, date, clock, marks, rasterScale(&req), &diags)) pages += 1;
                    continue;
                }
                var bmp = (try y.render.renderCard(gpa, a, set, i, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset, .preview = dry, .dry = dry, .scale = if (dry) 1 else scale }, &diags)) orelse continue;
                defer bmp.deinit(gpa);
                if (dry) continue;
                if (marks) {
                    const marked = try y.raster.withCropMarks(gpa, &bmp);
                    bmp.deinit(gpa);
                    bmp = marked;
                }
                try pdf.addPage(&bmp);
                pages += 1;
            }
            if (!dry and pages > 0) result_bin = try pdf.finish();
        }
        try w.print("{{\"pages\":{d},\"diagnostics\":", .{pages});
        try diags.writeJson(w);
        try writeMissingFiles(w);
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "pdf_begin")) {
        printReset();
        if (pdf_pages) |*p| p.deinit();
        pdf_pages = null;
        const print = switch (printOptionsOf(&req)) {
            .none => null,
            .ok => |o| o,
            .err => |e| {
                try w.print("{{\"error\":\"{s}\"}}", .{e});
                return 1;
            },
        };
        pdf_pages = try y.pdf.Writer.init(gpa);
        if (print) |o| print_sheets = y.print.Sheets.init(&pdf_pages.?, o);
        try w.writeAll("{\"pages\":0}");
        return 0;
    }

    if (std.mem.eql(u8, op, "pdf_back")) {
        const sheets = if (print_sheets) |*p| p else {
            try w.writeAll("{\"error\":\"no pdf_begin with a print layout\"}");
            return 1;
        };
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const card_index = cardOf(&req);
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        const set = try resolveSet(arena, &req, &proj, set_name, &diags) orelse {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        if (set.ok) sheets.back = try printCard(&pdf_pages.?, set, card_index, date, clock, &req, &diags);
        try w.print("{{\"back\":{},\"diagnostics\":", .{sheets.back != null});
        try diags.writeJson(w);
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "pdf_page")) {
        const pdf = if (pdf_pages) |*p| p else {
            try w.writeAll("{\"error\":\"no pdf_begin\"}");
            return 1;
        };
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const card_index = cardOf(&req);
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        const marks = if (req.get("crop_marks")) |p| (p.data == .bool and p.data.bool) else false;
        const set = try resolveSet(arena, &req, &proj, set_name, &diags) orelse {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        var vector_page: ?y.pdf_vector.Prepared = null;
        defer if (vector_page) |*p| p.deinit(gpa);
        var page: ?y.pdf.Page = null;
        if (isPrepared(&req)) {
            if (wantsVector(&req)) {
                vector_page = try y.pdf_vector.Prepared.unpack(gpa, input);
                // A page does not go on a print layout, nor a card on its own.
                if (vector_page) |*p| if (p.page != (print_sheets == null)) {
                    p.deinit(gpa);
                    vector_page = null;
                };
            } else page = unpackPage(input);
            if (page == null and vector_page == null) {
                try w.writeAll("{\"error\":\"no prepared page\"}");
                return 1;
            }
        }
        if (print_sheets) |*sheets| {
            var fits = true;
            const placed = if (page) |*pg| try pdf.preparedCard(pg) else if (vector_page) |*p| try pdf.preparedVectorCard(p) else if (set.ok) try printCard(pdf, set, card_index, date, clock, &req, &diags) else null;
            if (placed) |card| {
                fits = sheets.add(card) catch |e| switch (e) {
                    error.CardTooLarge => {
                        try w.print("{{\"error\":\"the card ({d:.1} x {d:.1} mm) does not fit on the page inside the margins\"}}", .{ card.w / y.print.mm, card.h / y.print.mm });
                        return 1;
                    },
                    else => |other| return other,
                };
            }
            try w.print("{{\"pages\":{d},\"cards\":{d},\"fits\":{},\"diagnostics\":", .{ pdf.pages.items.len, sheets.count, fits });
            try diags.writeJson(w);
            try w.writeAll("}");
            return 0;
        }
        if (page) |*pg| {
            try pdf.addPrepared(pg);
        } else if (vector_page) |*p| {
            try pdf.addPreparedVector(p);
        } else if (set.ok and wantsVector(&req)) {
            _ = try addVectorPage(pdf, getAssets(), set, card_index, date, clock, marks, rasterScale(&req), &diags);
        } else if (set.ok) if (try y.render.renderCard(gpa, getAssets(), set, card_index, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset, .scale = scaleOf(&req) }, &diags)) |bmp_const| {
            var bmp = bmp_const;
            defer bmp.deinit(gpa);
            if (marks) {
                const marked = try y.raster.withCropMarks(gpa, &bmp);
                bmp.deinit(gpa);
                bmp = marked;
            }
            try pdf.addPage(&bmp);
        };
        try w.print("{{\"pages\":{d},\"diagnostics\":", .{pdf.pages.items.len});
        try diags.writeJson(w);
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "pdf_finish")) {
        var pdf = pdf_pages orelse {
            try w.writeAll("{\"error\":\"no pdf_begin\"}");
            return 1;
        };
        pdf_pages = null;
        defer pdf.deinit();
        defer printReset();
        var grid: [2]u32 = .{ 0, 0 };
        if (print_sheets) |*sheets| {
            // The writer moved out of pdf_pages: the last page goes to this copy.
            sheets.w = &pdf;
            try sheets.finish();
            if (sheets.layout) |l| grid = .{ l.cols, l.rows };
        }
        const pages = pdf.pages.items.len;
        if (pages > 0) result_bin = try pdf.finish();
        try w.print("{{\"pages\":{d},\"cols\":{d},\"rows\":{d}}}", .{ pages, grid[0], grid[1] });
        return 0;
    }

    if (std.mem.eql(u8, op, "sheet_begin")) {
        sheetReset();
        const cols = if (req.get("cols")) |c| (if (c.data == .number) c.data.number else 0) else 0;
        const rows = if (req.get("rows")) |r| (if (r.data == .number) r.data.number else 0) else 0;
        if (!y.raster.Sheet.validGrid(cols, rows)) {
            sheet_grid = null;
            try w.writeAll("{\"error\":\"a sheet needs cols and rows from 1 to 100\"}");
            return 1;
        }
        sheet_grid = .{ @intFromFloat(cols), @intFromFloat(rows) };
        try w.writeAll("{\"cards\":0}");
        return 0;
    }

    if (std.mem.eql(u8, op, "sheet_card")) {
        const grid = sheet_grid orelse {
            try w.writeAll("{\"error\":\"no sheet_begin\"}");
            return 1;
        };
        const set_name = if (req.get("set")) |s| (if (s.data == .string) s.data.string else "") else "";
        const card_index = cardOf(&req);
        const date = if (req.get("date")) |d| (if (d.data == .string) d.data.string else "1970-01-01") else "1970-01-01";
        const set = try resolveSet(arena, &req, &proj, set_name, &diags) orelse {
            try w.writeAll("{\"error\":\"unknown set\"}");
            return 1;
        };
        const capacity = @as(usize, grid[0]) * grid[1];
        // "slot": the cell for this card (counted along the rows from 0),
        // such as the last one for a back; without it the first free one.
        var slot: ?usize = null;
        if (req.get("slot")) |sl| {
            const n = if (sl.data == .number) sl.data.number else -1;
            if (!(n >= 0 and n < @as(f64, @floatFromInt(capacity)) and n == @floor(n))) {
                try w.print("{{\"error\":\"slot must be a whole number from 0 to {d}\"}}", .{capacity - 1});
                return 1;
            }
            slot = @intFromFloat(n);
            if (sheet_used.isSet(slot.?)) {
                try w.print("{{\"error\":\"slot {d} already holds a card\"}}", .{slot.?});
                return 1;
            }
        }
        const cell = slot orelse sheetFreeCell(capacity) orelse {
            try w.writeAll("{\"error\":\"the sheet is full: sheet_finish first\"}");
            return 1;
        };
        // The card as RGBA pixels drawn by another instance, or drawn here.
        const prepared = isPrepared(&req);
        var card_size: [2]u32 = .{ 0, 0 };
        var card_dpi: f64 = 0;
        var drawn: ?y.raster.Bitmap = null;
        defer if (drawn) |*b| b.deinit(gpa);
        if (prepared) {
            const pw = numberOf(&req, "width");
            const ph = numberOf(&req, "height");
            if (!(pw >= 1 and ph >= 1 and pw <= 100000 and ph <= 100000) or pw * ph * 4 != @as(f64, @floatFromInt(input.len))) {
                try w.writeAll("{\"error\":\"no prepared card\"}");
                return 1;
            }
            card_size = .{ @intFromFloat(pw), @intFromFloat(ph) };
            card_dpi = numberOf(&req, "dpi");
        } else if (set.ok) {
            drawn = try y.render.renderCard(gpa, getAssets(), set, card_index, .{ .date = date, .now = clock.now, .utc_offset = clock.utc_offset, .scale = scaleOf(&req) }, &diags);
            if (drawn) |b| {
                card_size = .{ b.w, b.h };
                card_dpi = b.dpi;
            }
        }
        if (prepared or drawn != null) {
            if (sheet_now == null) {
                sheet_now = y.raster.Sheet.init(gpa, grid[0], grid[1], card_size[0], card_size[1]) catch |e| switch (e) {
                    error.OutOfMemory => return error.OutOfMemory,
                    error.TooLarge => {
                        try w.print("{{\"error\":\"a {d}x{d} sheet of {d} x {d} cards is above the limit of {d} pixels per side\"}}", .{ grid[0], grid[1], card_size[0], card_size[1], y.raster.Sheet.max_side });
                        return 1;
                    },
                };
                sheet_now.?.dpi = card_dpi;
            }
            if (drawn) |*b| sheet_now.?.put(cell, b) else sheet_now.?.putRgba8(cell, input, card_size[0], card_size[1]);
            sheet_used.set(cell);
            if (slot == null) sheet_cards += 1;
        }
        const filled = sheet_used.count();
        try w.print("{{\"cards\":{d},\"filled\":{d},\"full\":{},\"diagnostics\":", .{ sheet_cards, filled, filled >= capacity });
        try diags.writeJson(w);
        try w.writeAll("}");
        return 0;
    }

    if (std.mem.eql(u8, op, "sheet_finish")) {
        defer sheetReset();
        // "png" (default), "jpg" with its options, or "rgba": the pixels
        // for an encoder of the page (WebP).
        const Out = enum { png, jpg, rgba };
        const out = if (req.get("format")) |f| (if (f.data == .string) std.meta.stringToEnum(Out, f.data.string) else null) else Out.png;
        const format = out orelse {
            try w.writeAll("{\"error\":\"format must be png, jpg or rgba\"}");
            return 1;
        };
        const lossy: y.raster.LossyOptions = if (format == .jpg) switch (lossyOf(&req)) {
            .ok => |o| o,
            .err => |e| {
                try w.print("{{\"error\":\"{s}\"}}", .{e});
                return 1;
            },
        } else .{};
        if (sheet_now) |*s| {
            const filled = sheet_used.count();
            if (filled > 0) result_bin = switch (format) {
                .png => try s.encodePng(gpa, .serial),
                .rgba => try gpa.dupe(u8, s.px),
                .jpg => y.raster.encodeJpegRgba8(gpa, s.w, s.h, s.px, s.dpi, lossy) catch |e| switch (e) {
                    error.OutOfMemory => return error.OutOfMemory,
                    else => {
                        try w.writeAll("{\"error\":\"could not encode the jpg image\"}");
                        return 1;
                    },
                },
            };
            try w.print("{{\"cards\":{d},\"filled\":{d},\"width\":{d},\"height\":{d}}}", .{ sheet_cards, filled, s.w, s.h });
        } else try w.writeAll("{\"cards\":0,\"filled\":0,\"width\":0,\"height\":0}");
        return 0;
    }

    try w.writeAll("{\"error\":\"unknown op\"}");
    return 1;
}
