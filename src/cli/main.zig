//! yoshida command-line interface.

const std = @import("std");
const y = @import("yoshida");
const cards = @import("cards.zig");
const DiskFs = @import("disk.zig").DiskFs;
const ImageOutput = cards.ImageOutput;
const ordered = @import("ordered");
const Crew = @import("crew").Crew;
const Io = std.Io;
const Allocator = std.mem.Allocator;

const usage =
    \\yoshida {s} (format {d})
    \\
    \\Usage:
    \\  yoshida check  <project>...  [--set NAME] [--card ID] [--format text|json]
    \\                            [--now YYYY-MM-DDTHH:MM:SSZ] [--utc-offset HOURS]
    \\                            [--lang CODE] [--jobs N]
    \\  yoshida render <project>  [--set NAME] [--card ID] [--out DIR] [--lang CODE]
    \\                            [--name TEMPLATE]
    \\                            [--date YYYY-MM-DD] [--now YYYY-MM-DDTHH:MM:SSZ]
    \\                            [--utc-offset HOURS] [--16bit] [--preview]
    \\                            [--offline] [--pdf] [--crop-marks] [--svg]
    \\                            [--vector] [--jpg] [--webp] [--quality N]
    \\                            [--background COLOR] [--scale N]
    \\                            [--sheet COLSxROWS|auto] [--sheet-last none|blank|back|card:ID]
    \\                            [--page a4|letter|...|WxH] [--gap MM] [--margin MM]
    \\                            [--back SET[:ID]] [--duplex long|short]
    \\                            [--manifest FILE] [--format text|json] [--jobs N]
    \\  yoshida fmt    <project or file>...  [--check]
    \\  yoshida version
    \\
    \\check   loads every design and card file and evaluates every card
    \\        (without drawing), then reports problems. With a qa.json it also
    \\        reports the review: cards that need changes are errors, cards
    \\        changed since their approval or not reviewed are warnings.
    \\        render ignores the review.
    \\render  writes <out>/<set>/<card id>.png (default out: <project>/out).
    \\        --name "{{set}}_{{id}}_{{lang}}" names the files instead (default: the
    \\        project's "output_name"); "/" makes folders. {{project}}, {{set}},
    \\        {{set_title}}, {{design}}, {{id}}, {{n}} (the card's number), {{lang}} and
    \\        params of the design. Two files of one name are an error.
    \\        Images given as https:// URLs are downloaded (once per run);
    \\        --offline turns that off. --pdf writes <out>/<set>.pdf instead,
    \\        one page per card; --crop-marks adds a margin with crop marks
    \\        at the trim line (canvas.bleed inside the edge).
    \\        --svg writes <out>/<set>/<card id>.svg, a vector file, instead of
    \\        a PNG. --pdf --vector draws the PDF pages as vectors (sharp at
    \\        any zoom) instead of as images.
    \\        --jpg and --webp write JPEG (.jpg) or WebP (.webp) files instead
    \\        of PNGs, also with --sheet. --quality N (1 to 100, default 90)
    \\        trades size for detail; --webp --quality 100 is lossless.
    \\        --background #RRGGBB is the colour under transparent pixels
    \\        (default: white for JPEG, which has no transparency; WebP keeps
    \\        it).
    \\        --scale N (1 to 4) renders PNGs and PDF images at N times the
    \\        canvas size, at the same print size. With --svg or --vector it
    \\        sets the resolution of the parts that stay pixels (default 2).
    \\        --sheet 10x7 tiles the cards of each set left to right, top to
    \\        bottom into <out>/<set>.png (a deck sheet for a tabletop
    \\        simulator), and <set>-2.png ... when they do not fit on one
    \\        (.jpg or .webp with --jpg or --webp). --sheet auto uses each
    \\        set's "sheet" in yoshida.json (other sets: one file per card).
    \\        --sheet-last blank|back|card:ID keeps the bottom-right cell of
    \\        every sheet for nothing, the back card (--back SET[:ID] or the
    \\        set's "back") or that card of the set; none (default) fills it.
    \\        --manifest FILE writes a JSON list of every file written, with
    \\        its set, cards, size and SHA-256.
    \\        --pdf --page a4 lays the cards out side by side on A4 pages
    \\        (a3, a5, a6, letter, legal, tabloid, each also with -landscape,
    \\        or WxH in mm such as 297x420): as many as fit inside --margin
    \\        (default 5 mm), --gap mm apart (default 0), centred, at their
    \\        printed size: print at 100% (actual size), not "fit to page".
    \\        --crop-marks marks the trim lines around the grid. --back SET puts the first card of SET (or card
    \\        ID) behind every card: a page of backs after each page of fronts,
    \\        mirrored for a duplex printer that flips on the --duplex edge
    \\        (default long). The back set is not rendered as fronts itself.
    \\clock   --now is the UTC instant the cards are rendered at (render.now,
    \\        render.date, render.time). Without --now or --date it is the
    \\        current UTC time; --date alone pins the local date at midnight.
    \\        --utc-offset (-14 to 14 hours) replaces the project's utc_offset.
    \\lang    --lang CODE draws the cards in that language of the project's
    \\        "languages": the strings of lang/CODE.strings.json replace the
    \\        source texts, and render writes into <out>/CODE/. check --lang
    \\        also gives a hint for every text without a string; check
    \\        without --lang checks every strings file, evaluates the cards
    \\        in each of those languages too and counts the texts without a
    \\        string. Both warn about text drawn much smaller than in the
    \\        source language.
    \\jobs    --jobs N is the number of cards worked on at a time (default: one
    \\        per CPU). The files and messages are the same for every N; a
    \\        lower one takes less memory.
    \\fmt     rewrites JSON files in the canonical layout; --check only lists
    \\        the files that are not formatted (exit status 1 if any).
    \\        check and fmt take several projects (or files) in one run.
    \\
    \\Limits can be raised with environment variables: YOSHIDA_MAX_LAYERS
    \\(visible layers per card, default 500), YOSHIDA_MAX_REPEAT (iterations
    \\of one repeat, 1000), YOSHIDA_MAX_CANVAS (pixels per side, 10000),
    \\YOSHIDA_MAX_IMAGE_MP (megapixels per image, 50) and
    \\YOSHIDA_MAX_SET_CARDS (cards per set, 10000). Each takes a whole number
    \\or the word unlimited.
    \\
    \\Exit status: 0 no errors, 1 errors were reported, 2 usage error.
    \\
;

const Args = struct {
    command: []const u8 = "",
    project: ?[]const u8 = null,
    /// Every path after the command (`project` is the first); `check` and
    /// `fmt` take several.
    paths: []const []const u8 = &.{},
    set: ?[]const u8 = null,
    card: ?[]const u8 = null,
    out: ?[]const u8 = null,
    name: ?[]const u8 = null,
    date: ?[]const u8 = null,
    now: ?[]const u8 = null,
    utc_offset: ?[]const u8 = null,
    sixteen: bool = false,
    preview: bool = false,
    json: bool = false,
    offline: bool = false,
    check: bool = false,
    pdf: bool = false,
    crop_marks: bool = false,
    scale: ?[]const u8 = null,
    svg: bool = false,
    vector: bool = false,
    jpg: bool = false,
    webp: bool = false,
    quality: ?[]const u8 = null,
    background: ?[]const u8 = null,
    sheet: ?[]const u8 = null,
    sheet_last: ?[]const u8 = null,
    manifest: ?[]const u8 = null,
    page: ?[]const u8 = null,
    gap: ?[]const u8 = null,
    margin: ?[]const u8 = null,
    back: ?[]const u8 = null,
    duplex: ?[]const u8 = null,
    lang: ?[]const u8 = null,
    jobs: ?[]const u8 = null,
};

pub fn main(init: std.process.Init) !u8 {
    const io = init.io;
    const arena = init.arena.allocator();
    var out_buf: [8192]u8 = undefined;
    var stdout_w = Io.File.Writer.init(.stdout(), io, &out_buf);
    const out = &stdout_w.interface;
    var err_buf: [4096]u8 = undefined;
    var stderr_w = Io.File.Writer.init(.stderr(), io, &err_buf);
    const err = &stderr_w.interface;
    defer out.flush() catch {};
    defer err.flush() catch {};

    const argv = try init.minimal.args.toSlice(arena);
    const args = parseArgs(arena, argv[1..]) catch |e| {
        try err.print("error: {s}\n\n", .{@errorName(e)});
        try err.print(usage, .{ y.version, y.format_version });
        return 2;
    };
    if (std.mem.eql(u8, args.command, "version")) {
        try out.print("yoshida {s} (format {d}){s}\n", .{ y.version, y.format_version, if (y.channel.len > 0) " " ++ y.channel ++ " build" else "" });
        return 0;
    }
    if (args.command.len == 0 or std.mem.eql(u8, args.command, "help") or args.project == null) {
        try out.print(usage, .{ y.version, y.format_version });
        return if (args.command.len == 0 or std.mem.eql(u8, args.command, "help")) 0 else 2;
    }
    if (std.mem.eql(u8, args.command, "fmt")) return formatCommand(io, arena, args, out, err);
    // The YOSHIDA_MAX_* variables raise the core's limits (core/limits.zig).
    for (y.limits.settings) |setting| {
        const text = init.environ_map.get(setting.env) orelse continue;
        const v = y.limits.parse(setting, text) catch {
            var buf: [320]u8 = undefined;
            try err.print("error: {s}\n", .{y.limits.invalidMessage(&buf, setting, text)});
            return 2;
        } orelse continue;
        y.limits.set(setting, v);
    }
    const multi = args.paths.len > 1;
    var status: u8 = 0;
    for (args.paths) |path| {
        var one = args;
        one.project = path;
        if (multi) {
            if (!args.json) try out.print("== {s} ==\n", .{path});
        }
        const code = try checkOrRender(init, one, multi, out, err);
        if (code > status) status = code;
    }
    return status;
}

/// `yoshida check` or `yoshida render` for the project `args.project`.
/// `multi`: several projects are checked in one run (JSON output names each).
fn checkOrRender(init: std.process.Init, args: Args, multi: bool, out: *Io.Writer, err: *Io.Writer) !u8 {
    const io = init.io;
    const gpa = init.gpa;
    const arena = init.arena.allocator();
    const is_render = std.mem.eql(u8, args.command, "render");
    if (!is_render and !std.mem.eql(u8, args.command, "check")) {
        try err.print("error: unknown command '{s}'\n\n", .{args.command});
        try err.print(usage, .{ y.version, y.format_version });
        return 2;
    }
    if (args.svg and args.pdf) {
        try err.print("error: --svg and --pdf cannot be used together\n", .{});
        return 2;
    }
    if (args.vector and !args.pdf) {
        try err.print("error: --vector goes with --pdf (--svg is always a vector file)\n", .{});
        return 2;
    }
    const sheet_opts = sheetOptions(args, err) catch |e| switch (e) {
        error.Usage => return 2,
        else => |other| return other,
    };
    if (args.manifest != null and !is_render) {
        try err.print("error: --manifest goes with render\n", .{});
        return 2;
    }
    if (args.name != null and !is_render) {
        try err.print("error: --name goes with render\n", .{});
        return 2;
    }
    const image = imageOutput(args, err) catch |e| switch (e) {
        error.Usage => return 2,
        else => |other| return other,
    };
    const print = printLayout(args, err) catch |e| switch (e) {
        error.Usage => return 2,
        else => |other| return other,
    };
    if (args.now) |n| if (!validUtcInstant(n)) {
        try err.print("error: --now must be a UTC instant like 2026-10-15T09:30:00Z, got '{s}'\n", .{n});
        return 2;
    };
    var utc_offset: ?f64 = null;
    if (args.utc_offset) |s| {
        utc_offset = parseOffset(s) orelse {
            try err.print("error: --utc-offset must be a number of hours from -14 to 14, got '{s}'\n", .{s});
            return 2;
        };
    }
    // Bitmap pixels per canvas pixel: of the whole image for PNG and image
    // PDF output (default 1), of the parts that stay pixels for --svg and
    // --vector (default 2).
    var scale: ?f64 = null;
    if (args.scale) |s| {
        const k = std.fmt.parseFloat(f64, s) catch -1;
        if (!(k >= 1 and k <= 4)) {
            try err.print("error: --scale must be a number from 1 to 4, got '{s}'\n", .{s});
            return 2;
        }
        scale = k;
    }
    const jobs: usize = if (args.jobs) |s| parseJobs(s) orelse {
        try err.print("error: --jobs must be a whole number from 1 to {d}, got '{s}'\n", .{ max_jobs, s });
        return 2;
    } else std.math.clamp(std.Thread.getCpuCount() catch 1, 1, max_jobs);
    // One clock for the whole run: the current UTC instant unless the
    // render is pinned with --date alone (then the date is local midnight).
    const instant = try utcNow(io, arena);
    const now: ?[]const u8 = args.now orelse if (args.date == null) instant else null;
    const date = args.date orelse instant[0..10];

    var disk = DiskFs.open(io, arena, args.project.?) catch |e| {
        try err.print("error: cannot open project folder '{s}': {s}\n", .{ args.project.?, @errorName(e) });
        return 1;
    };
    var http: std.http.Client = .{ .allocator = gpa, .io = io };
    defer http.deinit();
    if (is_render and !args.offline) {
        http.initDefaultProxies(arena, init.environ_map) catch {};
        disk.http = &http;
    }
    // The main thread's view of the folder.
    var view: DiskFs.View = .{ .disk = &disk };
    const vfs = view.vfs();
    const memory = cards.memory();
    var diags = y.diag.List.init(arena);
    var proj = try y.project.load(arena, vfs, &diags);
    // --lang: the texts of that language in place of the source texts;
    // check also lists the texts that have none. Without it, check reads
    // the strings file of every language for its own problems.
    var translations: []const y.lang.Translation = &.{};
    // The review (qa.json) is about the cards in the source language and
    // their strings.
    const source_proj = proj;
    if (args.lang) |code| {
        proj = try y.lang.apply(arena, &diags, vfs, &proj, code, .{ .hints = !is_render });
    } else if (!is_render) translations = try y.lang.checkAll(arena, &diags, vfs, &proj);
    if (!is_render) try y.outname.check(arena, &diags, &proj);

    var rendered: usize = 0;
    var written: Written = .{ .arena = arena };
    var mf = y.manifest.Manifest.init(gpa);
    defer mf.deinit();
    if (is_render) if (args.manifest) |path| {
        written.manifest = &mf;
        written.manifest_dir = std.fs.path.dirname(path) orelse ".";
        written.cwd = try std.process.currentPathAlloc(io, arena);
    };
    var checked_cards: usize = 0;
    if (!is_render and diags.errorCount() == 0) {
        // Errors that depend on card data (layer limit, missing images,
        // indexes out of range) only show up while a card is evaluated:
        // in the source language, then in every language with strings.
        var source: cards.Source = .{ .gpa = gpa, .tasks = &.{}, .options = .{ .render = .{ .date = date, .now = now, .utc_offset = utc_offset } }, .files = .{ .disk = &disk }, .image_bytes = cards.imageMemory(memory, jobs) };
        // --lang: that language, with the source for the text sizes.
        const only_lang = if (args.lang) |code| (if (proj.languages) |l| !std.mem.eql(u8, l.source, code) else false) else false;
        if (only_lang) {
            const one = try arena.alloc(y.lang.Translation, 1);
            one[0] = .{ .code = args.lang.?, .project = proj };
            translations = one;
        }
        checked_cards = try checkCards(io, arena, &source, .{ .jobs = jobs, .bytes = memory / 2 }, if (only_lang) &source_proj else &proj, translations, args.set, args.card, only_lang, &diags, err);
    }
    // Only `check` looks at the review: open points never keep a card from
    // being rendered.
    if (!is_render) try y.qa.check(arena, vfs, &source_proj, &diags, .{ .set = args.set, .card = args.card, .lang = args.lang });
    // An exit status that ends the render early; the manifest is still written.
    const early: ?u8 = render: {
        if (!is_render or diags.errorCount() > 0) break :render null;
        const out_base = args.out orelse try std.fs.path.join(arena, &.{ args.project.?, "out" });
        // Files are named by core/outname.zig, in one folder per language.
        if (args.name) |t| if (try y.outname.problem(arena, t, proj.sets)) |p| {
            try err.print("error: --name: {s}\n", .{p.message});
            if (p.hint) |h| try err.print("  hint: {s}\n", .{h});
            break :render 2;
        };
        const names: y.outname.Names = .{ .proj = &proj, .override = args.name, .folder = args.lang };
        var files: OutFiles = .{ .io = io, .arena = arena, .base = out_base };
        var assets = y.render.Assets.init(gpa, vfs);
        defer assets.deinit();
        var matched_set = args.set == null;
        // --back: the card behind every card of the print layout, or in the
        // last slot of the sheets.
        var cli_back: ?y.project.BackCard = null;
        if (args.back) |text| {
            const b = y.project.Back.parse(text).?;
            cli_back = proj.findBack(b) catch |e| {
                switch (e) {
                    error.NoSet => {
                        try err.print("error: --back: no set named '{s}'. Sets:", .{b.set});
                        for (proj.sets) |s| try err.print(" {s}", .{s.name});
                        try err.writeByte('\n');
                    },
                    error.NoCard => try err.print("error: --back: set '{s}' has no card '{s}'\n", .{ b.set, b.card.? }),
                    error.Empty => try err.print("error: --back: set '{s}' has no cards\n", .{b.set}),
                }
                break :render 2;
            };
        }
        // A set that is the back of another set is not rendered as fronts
        // unless --set names it.
        var backs: std.ArrayList(*const y.project.Set) = .empty;
        if (args.set == null) for (proj.sets) |*set| {
            if (!set.ok) continue;
            const b = backFor(&proj, cli_back, set) orelse continue;
            const shown = print != null or (if (sheet_opts.of(set)) |sp| sp.last == .back else false);
            if (shown and b.set != set) try backs.append(arena, b.set);
        };
        // The last slot of every set's sheets is checked before anything
        // is written.
        var to_render: std.ArrayList(*const y.project.Set) = .empty;
        for (proj.sets) |*set| {
            if (args.set) |s| if (!std.mem.eql(u8, s, set.name)) continue;
            if (!set.ok) continue;
            if (std.mem.indexOfScalar(*const y.project.Set, backs.items, set) != null) continue;
            try to_render.append(arena, set);
        }
        if (!try checkSheetLast(arena, &proj, to_render.items, sheet_opts, cli_back, err)) break :render 2;
        const card_ext = if (args.svg) "svg" else image.format.extension();
        if (!try checkNames(arena, names, to_render.items, sheet_opts, args, card_ext, err)) break :render 1;
        // The cards that go on threads, in the order the loop below asks
        // for them.
        const ropts: y.render.Options = .{ .date = date, .now = now, .utc_offset = utc_offset, .preview = args.preview };
        var tasks: std.ArrayList(cards.Task) = .empty;
        for (to_render.items) |set| {
            const spec = sheet_opts.of(set);
            const reserved = reservedCard(set, spec);
            for (set.cards, 0..) |card, i| if (wanted(args, reserved, card, i)) {
                try tasks.append(arena, .{ .set = set, .index = i, .make = if (args.pdf and args.vector) (if (print == null) .vector_page else .vector_form) else if (args.pdf) .page else if (args.svg) .svg else if (spec != null) .cell else .file });
            };
        }
        if (image.format == .webp) y.raster.initEncoders(gpa);
        var source: cards.Source = .{
            .gpa = gpa,
            .tasks = tasks.items,
            .options = .{ .render = ropts, .scale = scale, .crop_marks = args.crop_marks and print == null, .image = image, .sixteen = args.sixteen },
            .files = .{ .disk = &disk },
            .image_bytes = cards.imageMemory(memory, jobs),
        };
        var made = cards.Cards.init(io, gpa, &source, tasks.items.len, .{ .jobs = jobs, .bytes = memory / 2 });
        defer made.deinit();
        made.start();
        // Full sheets are encoded on threads of their own while the next is
        // filled; messages after one wait for it (`sheets_out.err`). Those of
        // PNG sheets hand their blocks to the crew.
        var crew: Crew = .{ .io = io, .gpa = gpa };
        const any_sheet = for (to_render.items) |set| {
            if (sheet_opts.of(set) != null) break true;
        } else false;
        if (any_sheet and image.format == .png) crew.start(jobs);
        defer crew.deinit();
        var sheets_out: SheetQueue = .{ .runner = crew.runner(), .io = io, .gpa = gpa, .arena = arena, .jobs = jobs, .max_bytes = memory / 2, .image = image, .json = args.json, .out = out, .direct_err = err, .written = &written, .rendered = &rendered };
        defer sheets_out.deinit();
        for (proj.sets) |*set| {
            if (args.set) |s| if (!std.mem.eql(u8, s, set.name)) continue;
            matched_set = true;
            if (!set.ok) continue;
            if (std.mem.indexOfScalar(*const y.project.Set, backs.items, set) != null) continue;
            const spec = sheet_opts.of(set);
            const back = backFor(&proj, cli_back, set);
            // The card of `last: card:ID`, which is not a front.
            const reserved = reservedCard(set, spec);
            // The set's PDF or sheets, without the extension.
            const set_file = (try files.path(try names.whole(arena, set), args.pdf or spec != null, sheets_out.err())) orelse {
                _ = try sheets_out.drain();
                break :render 1;
            };
            var pdf: ?y.pdf.Writer = if (args.pdf) try y.pdf.Writer.init(gpa) else null;
            defer if (pdf) |*p| p.deinit();
            var pdf_pages: usize = 0;
            var pdf_errors = false;
            // --page: the cards side by side on print pages (pdf_pages counts cards).
            var sheets: ?y.print.Sheets = if (print) |pl| y.print.Sheets.init(&pdf.?, pl.opts) else null;
            defer if (sheets) |*sh| sh.deinit();
            // --sheet: the sheet being filled, the fronts on it, the card id
            // in each slot and the sheet's number.
            var sheet: ?y.raster.Sheet = null;
            defer if (sheet) |*sh| sh.deinit(gpa);
            var sheet_cards: usize = 0;
            var sheet_errors = false;
            var sheet_no: usize = 0;
            var sheet_ids: []?[]const u8 = &.{};
            // The image in the last slot of every sheet (back or card:ID),
            // rendered once for the set.
            var slot: SlotImage = .{};
            defer slot.deinit(gpa);
            var set_cards: usize = 0;
            for (set.cards, 0..) |card, i| if (wanted(args, reserved, card, i)) {
                set_cards += 1;
            };
            if (sheets) |*sh| if (back) |b| if (set_cards > 0) {
                const errors_before = diags.errorCount();
                sh.back = try printCard(gpa, &assets, b.set, b.index, ropts, args.vector, scale, &pdf.?, &diags);
                try DiskFs.tell(view.takeFailed(), err);
                if (diags.errorCount() > errors_before) pdf_errors = true;
            };
            for (set.cards, 0..) |card, i| {
                if (!wanted(args, reserved, card, i)) continue;
                const errors_before = diags.errorCount();
                var c = made.next();
                defer c.deinit(gpa);
                try c.report(&diags, sheets_out.err());
                if (!c.drawn) continue;
                const card_errors = diags.errorCount() - errors_before;
                if (args.pdf) {
                    if (sheets) |*sh| {
                        const placed = if (c.vector) |*v| try pdf.?.preparedVectorCard(v) else try pdf.?.preparedCard(&c.page.?);
                        if (!try placeCard(sh, placed, card.id, err)) break :render 1;
                    } else if (c.vector) |*v| try pdf.?.addPreparedVector(v) else try pdf.?.addPrepared(&c.page.?);
                    pdf_pages += 1;
                    if (card_errors > 0) pdf_errors = true;
                    continue;
                }
                if (spec) |sp| {
                    if (sheet == null) {
                        // Its pixels are memory too.
                        if (!try sheets_out.makeRoom(@as(u64, sp.cols) * sp.rows * c.bytes.len)) break :render 1;
                        sheet = y.raster.Sheet.init(gpa, sp.cols, sp.rows, c.w, c.h) catch |e| switch (e) {
                            error.OutOfMemory => return error.OutOfMemory,
                            error.TooLarge => {
                                if (!try sheets_out.drain()) break :render 1;
                                try err.print("error: a {d}x{d} sheet of {d} x {d} cards is above the limit of {d} pixels per side\n", .{ sp.cols, sp.rows, c.w, c.h, y.raster.Sheet.max_side });
                                break :render 1;
                            },
                        };
                        sheet.?.dpi = c.dpi;
                        if (image.format == .webp and (sheet.?.w > y.c.webp_max_side or sheet.?.h > y.c.webp_max_side)) {
                            if (!try sheets_out.drain()) break :render 1;
                            try err.print("error: a {d}x{d} sheet of {d} x {d} cards is {d} x {d} pixels; WebP allows at most {d} per side\n", .{ sp.cols, sp.rows, c.w, c.h, sheet.?.w, sheet.?.h, y.c.webp_max_side });
                            break :render 1;
                        }
                        sheet_ids = try arena.alloc(?[]const u8, sheet.?.capacity());
                        @memset(sheet_ids, null);
                    }
                    const sh = &sheet.?;
                    if (c.w != sh.cell_w or c.h != sh.cell_h) try sheets_out.err().print("warning: card '{s}' is {d} x {d}, the sheet's cells are {d} x {d}; it is cut to the cell\n", .{ card.id, c.w, c.h, sh.cell_w, sh.cell_h });
                    sh.putRgba8(sheet_cards, c.bytes, c.w, c.h);
                    sheet_ids[sheet_cards] = card.id;
                    sheet_cards += 1;
                    if (card_errors > 0) sheet_errors = true;
                    if (sheet_cards == y.sheetplan.perSheet(sp)) {
                        sheet_no += 1;
                        const many = set_cards > y.sheetplan.perSheet(sp);
                        const filled = try fillLastSlot(gpa, &assets, set, back, sp, ropts, scale, args.crop_marks, sh, sheet_ids, &slot, &diags, sheets_out.err());
                        try DiskFs.tell(view.takeFailed(), sheets_out.err());
                        const full = sheet.?;
                        sheet = null;
                        if (!try sheets_out.push(full, set_file, set.name, if (many) sheet_no else null, .{ .spec = sp, .cards = sheet_cards, .slots = sheet_cards + filled, .ids = sheet_ids, .errors = sheet_errors or (filled > 0 and slot.errors) })) break :render 1;
                        sheet_cards = 0;
                        sheet_errors = false;
                    }
                    continue;
                }
                if (!try sheets_out.drain()) break :render 1;
                if (c.too_large) {
                    try err.print("error: card '{s}' is {d} x {d} pixels; WebP allows at most {d} per side\n", .{ card.id, c.w, c.h, y.c.webp_max_side });
                    break :render 1;
                }
                const file = (try files.path(try names.card(arena, set, i, card_ext), true, err)) orelse break :render 1;
                Io.Dir.cwd().writeFile(io, .{ .sub_path = file, .data = c.bytes }) catch |e| {
                    try err.print("error: cannot write '{s}': {s}\n", .{ file, @errorName(e) });
                    break :render 1;
                };
                rendered += 1;
                try written.add(file, c.bytes, .{ .path = file, .set = set.name, .kind = if (args.svg) .svg else .card, .format = if (args.svg) .svg else manifestFormat(image.format), .card = card.id, .width = @floatFromInt(c.w), .height = @floatFromInt(c.h), .cards = 1, .errors = card_errors > 0 });
                if (args.json) {} else if (card_errors > 0) {
                    try out.print("wrote {s} ({d} x {d}) with {d} error(s): parts of the card are missing\n", .{ file, c.w, c.h, card_errors });
                } else try out.print("wrote {s} ({d} x {d})\n", .{ file, c.w, c.h });
            }
            if (sheet) |*sh| if (sheet_cards > 0) {
                sheet_no += 1;
                const many = sheet_no > 1;
                const sp = spec.?;
                const filled = try fillLastSlot(gpa, &assets, set, back, sp, ropts, scale, args.crop_marks, sh, sheet_ids, &slot, &diags, sheets_out.err());
                try DiskFs.tell(view.takeFailed(), sheets_out.err());
                const last = sheet.?;
                sheet = null;
                if (!try sheets_out.push(last, set_file, set.name, if (many) sheet_no else null, .{ .spec = sp, .cards = sheet_cards, .slots = sheet_cards + filled, .ids = sheet_ids, .errors = sheet_errors or (filled > 0 and slot.errors) })) break :render 1;
            };
            if (pdf) |*p| if (pdf_pages > 0) {
                if (sheets) |*sh| try sh.finish();
                const bytes = try p.finish();
                defer gpa.free(bytes);
                const file = try std.fmt.allocPrint(arena, "{s}.pdf", .{set_file});
                Io.Dir.cwd().writeFile(io, .{ .sub_path = file, .data = bytes }) catch |e| {
                    try err.print("error: cannot write '{s}': {s}\n", .{ file, @errorName(e) });
                    break :render 1;
                };
                rendered += pdf_pages;
                var entry: y.manifest.Entry = .{ .path = file, .set = set.name, .kind = .pdf, .format = .pdf, .cards = pdf_pages, .pages = p.pages.items.len, .errors = pdf_errors };
                if (sheets) |*sh| if (sh.layout) |l| {
                    entry.width = l.page_w;
                    entry.height = l.page_h;
                    entry.cols = l.cols;
                    entry.rows = l.rows;
                    entry.card_width = l.trim_w;
                    entry.card_height = l.trim_h;
                };
                try written.add(file, bytes, entry);
                if (args.json) {} else if (sheets) |*sh| {
                    const l = sh.layout.?;
                    try out.print("wrote {s} ({d} card(s) of {d:.1} x {d:.1} mm on {d} page(s), {d}x{d} per page{s}){s}\n", .{ file, pdf_pages, l.trim_w / y.print.mm, l.trim_h / y.print.mm, p.pages.items.len, l.cols, l.rows, if (sh.back == null) "" else if (sh.opts.duplex == .long) ", backs for flip on long edge" else ", backs for flip on short edge", if (pdf_errors) " with errors: parts of some cards are missing" else "" });
                    try out.print("  print at 100% (actual size), not \"fit to page\": the cards are {d:.1} x {d:.1} mm\n", .{ l.trim_w / y.print.mm, l.trim_h / y.print.mm });
                } else try out.print("wrote {s} ({d} page(s)){s}\n", .{ file, pdf_pages, if (pdf_errors) " with errors: parts of some cards are missing" else "" });
            };
        }
        if (!try sheets_out.drain()) break :render 1;
        if (!matched_set) {
            try err.print("error: no set named '{s}'. Sets:", .{args.set.?});
            for (proj.sets) |s| try err.print(" {s}", .{s.name});
            try err.writeByte('\n');
            break :render 2;
        }
        break :render null;
    };
    if (written.manifest) |m| {
        const name = if (proj.name.len > 0) proj.name else std.fs.path.basename(args.project.?);
        if (!try writeManifest(io, arena, m, args.manifest.?, name, args.json, out, err)) return 1;
    }
    if (early) |code| return code;

    if (args.json) {
        if (multi) {
            try out.writeAll("{\"project\":");
            try y.json.writeString(out, args.project.?);
            try out.writeAll(",\"diagnostics\":");
        } else try out.writeAll("{\"diagnostics\":");
        try diags.writeJson(out);
        try out.writeAll(",\"sets\":[");
        for (proj.sets, 0..) |s, i| {
            if (i > 0) try out.writeByte(',');
            try out.writeAll("{\"name\":");
            try y.json.writeString(out, s.name);
            try out.writeAll(",\"design\":");
            try y.json.writeString(out, s.design_path);
            try out.print(",\"cards\":{d},\"ok\":{}}}", .{ s.cards.len, s.ok });
        }
        try out.writeAll("],\"written\":[");
        for (written.files.items, 0..) |f, i| {
            if (i > 0) try out.writeByte(',');
            try y.json.writeString(out, f);
        }
        try out.writeAll("],\"with_errors\":[");
        for (written.failed.items, 0..) |f, i| {
            if (i > 0) try out.writeByte(',');
            try y.json.writeString(out, f);
        }
        try out.writeByte(']');
        if (written.sheets.items.len > 0) {
            try out.writeAll(",\"sheets\":[");
            for (written.sheets.items, 0..) |sh, i| {
                if (i > 0) try out.writeByte(',');
                try out.writeAll("{\"file\":");
                try y.json.writeString(out, sh.file);
                try out.print(",\"cols\":{d},\"rows\":{d},\"cards\":{d},\"slots\":{d},\"last\":", .{ sh.cols, sh.rows, sh.cards, sh.slots });
                try y.json.writeString(out, sh.last);
                try out.writeByte('}');
            }
            try out.writeByte(']');
        }
        if (written.manifest != null) {
            try out.writeAll(",\"manifest\":");
            try y.json.writeString(out, args.manifest.?);
        }
        try out.writeAll("}\n");
    } else {
        try diags.writeText(out);
        if (!is_render) {
            for (proj.sets) |s| {
                try out.print("set {s}: {s}, {d} card(s){s}\n", .{ s.name, s.design_path, s.cards.len, if (s.ok) "" else " (has errors)" });
            }
        }
        try out.print("{d} error(s), {d} warning(s), {d} hint(s)", .{ diags.count(.err), diags.count(.warning), diags.count(.hint) });
        if (is_render) try out.print(", {d} card(s) rendered", .{rendered}) else if (checked_cards > 0) try out.print(", {d} card(s) checked", .{checked_cards});
        if (written.failed.items.len > 0) try out.print(", {d} with errors", .{written.failed.items.len});
        try out.writeByte('\n');
        if (is_render and diags.errorCount() > 0 and rendered == 0) try out.writeAll("nothing was rendered because of the errors above\n");
    }
    return if (diags.errorCount() > 0) 1 else 0;
}

fn parseArgs(arena: Allocator, argv: []const [:0]const u8) !Args {
    var a: Args = .{};
    var paths: std.ArrayList([]const u8) = .empty;
    var i: usize = 0;
    while (i < argv.len) : (i += 1) {
        const s = argv[i];
        if (std.mem.startsWith(u8, s, "--")) {
            const name = s[2..];
            if (std.mem.eql(u8, name, "16bit")) {
                a.sixteen = true;
                continue;
            }
            if (std.mem.eql(u8, name, "preview")) {
                a.preview = true;
                continue;
            }
            if (std.mem.eql(u8, name, "offline")) {
                a.offline = true;
                continue;
            }
            if (std.mem.eql(u8, name, "check")) {
                a.check = true;
                continue;
            }
            if (std.mem.eql(u8, name, "pdf")) {
                a.pdf = true;
                continue;
            }
            if (std.mem.eql(u8, name, "crop-marks")) {
                a.crop_marks = true;
                continue;
            }
            if (std.mem.eql(u8, name, "svg")) {
                a.svg = true;
                continue;
            }
            if (std.mem.eql(u8, name, "vector")) {
                a.vector = true;
                continue;
            }
            if (std.mem.eql(u8, name, "jpg")) {
                a.jpg = true;
                continue;
            }
            if (std.mem.eql(u8, name, "webp")) {
                a.webp = true;
                continue;
            }
            if (std.mem.eql(u8, name, "help")) {
                a.command = "help";
                continue;
            }
            if (std.mem.eql(u8, name, "version")) {
                a.command = "version";
                continue;
            }
            if (i + 1 >= argv.len) return error.MissingOptionValue;
            i += 1;
            const v = argv[i];
            if (std.mem.eql(u8, name, "set")) a.set = v else if (std.mem.eql(u8, name, "card")) a.card = v else if (std.mem.eql(u8, name, "out")) a.out = v else if (std.mem.eql(u8, name, "name")) a.name = v else if (std.mem.eql(u8, name, "date")) a.date = v else if (std.mem.eql(u8, name, "now")) a.now = v else if (std.mem.eql(u8, name, "utc-offset")) a.utc_offset = v else if (std.mem.eql(u8, name, "scale")) a.scale = v else if (std.mem.eql(u8, name, "quality")) a.quality = v else if (std.mem.eql(u8, name, "background")) a.background = v else if (std.mem.eql(u8, name, "sheet")) a.sheet = v else if (std.mem.eql(u8, name, "sheet-last")) a.sheet_last = v else if (std.mem.eql(u8, name, "manifest")) a.manifest = v else if (std.mem.eql(u8, name, "page")) a.page = v else if (std.mem.eql(u8, name, "gap")) a.gap = v else if (std.mem.eql(u8, name, "margin")) a.margin = v else if (std.mem.eql(u8, name, "back")) a.back = v else if (std.mem.eql(u8, name, "duplex")) a.duplex = v else if (std.mem.eql(u8, name, "lang")) a.lang = v else if (std.mem.eql(u8, name, "jobs")) a.jobs = v else if (std.mem.eql(u8, name, "format")) {
                if (std.mem.eql(u8, v, "json")) a.json = true else if (!std.mem.eql(u8, v, "text")) return error.UnknownFormat;
            } else return error.UnknownOption;
        } else if (std.mem.eql(u8, s, "-h")) {
            a.command = "help";
        } else if (a.command.len == 0) {
            a.command = s;
        } else {
            if (a.project == null) a.project = s;
            try paths.append(arena, s);
        }
    }
    a.paths = paths.items;
    if (paths.items.len > 1 and !(std.mem.eql(u8, a.command, "check") or std.mem.eql(u8, a.command, "fmt"))) return error.TooManyArguments;
    return a;
}

/// Evaluates the cards of `proj` without drawing them (`yoshida check`),
/// then those of each translation, whose text sizes are compared with the
/// source's (`y.langfit`). Returns the cards checked in one language.
/// `only_lang` (`check --lang`): the source is evaluated for its sizes only.
/// Otherwise a problem of a translation is told with its language ("in
/// 'en': ..."), and one the source language has too is not repeated.
fn checkCards(io: Io, arena: Allocator, source: *cards.Source, limits: ordered.Limits, proj: *const y.project.Project, translations: []const y.lang.Translation, only_set: ?[]const u8, only_card: ?[]const u8, only_lang: bool, diags: *y.diag.List, err: *Io.Writer) !usize {
    var tasks: std.ArrayList(cards.Task) = .empty;
    // Where the cards of each language end in `tasks`.
    const ends = try arena.alloc(usize, translations.len + 1);
    for (ends, 0..) |*end, ti| {
        const p = if (ti == 0) proj else &translations[ti - 1].project;
        for (p.sets) |*set| {
            if (only_set) |s| if (!std.mem.eql(u8, s, set.name)) continue;
            if (!set.ok) continue;
            for (set.cards, 0..) |card, i| {
                if (only_card) |cid| if (!std.mem.eql(u8, cid, card.id)) continue;
                try tasks.append(arena, .{ .set = set, .index = i, .make = .dry });
            }
        }
        end.* = tasks.items.len;
    }
    source.tasks = tasks.items;
    source.options.sizes = translations.len > 0;
    // The sizes of the cards in the source language, in the order of `tasks`;
    // the cards of a translation come in the same order.
    const sizes = try arena.alloc([]const y.langfit.Size, if (translations.len > 0) ends[0] else 0);
    @memset(sizes, &.{});
    var ignored = y.diag.List.init(arena);
    var made = cards.Cards.init(io, source.gpa, source, tasks.items.len, limits);
    defer made.deinit();
    made.start();
    var checked: usize = 0;
    var done: usize = 0;
    for (ends, 0..) |end, ti| {
        const before = diags.items.items.len;
        const start = done;
        while (done < end) : (done += 1) {
            var c = made.next();
            defer c.deinit(source.gpa);
            const skip = only_lang and ti == 0;
            try c.report(if (skip) &ignored else diags, err);
            if (c.drawn and ti == @intFromBool(only_lang)) checked += 1;
            if (sizes.len == 0) continue;
            if (ti == 0) {
                const kept = try arena.dupe(y.langfit.Size, c.sizes);
                sizes[done] = kept;
                continue;
            }
            const t = tasks.items[done];
            const of = done - start;
            // A set that is broken in one language only would shift them.
            if (of >= sizes.len or tasks.items[of].index != t.index or !std.mem.eql(u8, tasks.items[of].set.name, t.set.name)) continue;
            try y.langfit.compare(diags, t.set, t.set.cards[t.index].id, tasks.items[of].set.lang, sizes[of], c.sizes);
        }
        if (ti == 0 or only_lang) continue;
        // What is new in this language (`add` drops what the source
        // language has too) gets the language in front.
        for (diags.items.items[before..]) |*d| d.message = try std.fmt.allocPrint(arena, "in '{s}': {s}", .{ translations[ti - 1].code, d.message });
    }
    return checked;
}

/// The card of `last: card:ID` of a sheet, which is not a front.
fn reservedCard(set: *const y.project.Set, spec: ?y.sheetplan.Spec) ?usize {
    const sp = spec orelse return null;
    return if (sp.last == .card) set.cardIndex(sp.last.card) else null;
}

/// Whether `render` draws card `i` of a set as a front.
fn wanted(args: Args, reserved: ?usize, card: y.project.Card, i: usize) bool {
    if (args.card) |cid| if (!std.mem.eql(u8, cid, card.id)) return false;
    return reserved != i;
}

/// Puts a card on the print pages. False, after the message, when it is too
/// large for them.
fn placeCard(sheets: *y.print.Sheets, pc: y.pdf.Card, id: []const u8, err: *Io.Writer) !bool {
    const same = sheets.add(pc) catch |e| switch (e) {
        error.CardTooLarge => {
            try err.print("error: card '{s}' ({d:.1} x {d:.1} mm) does not fit on the page inside the margins\n", .{ id, pc.w / y.print.mm, pc.h / y.print.mm });
            return false;
        },
        else => |other| return other,
    };
    if (!same) try err.print("warning: card '{s}' is not the size of the first card; it is centred on its place and cut to it\n", .{id});
    return true;
}

const max_jobs = 256;

/// `--jobs`: 1 to `max_jobs`.
fn parseJobs(s: []const u8) ?usize {
    const n = std.fmt.parseInt(usize, s, 10) catch return null;
    return if (n >= 1 and n <= max_jobs) n else null;
}

/// Card `index` of `set` written once into `w` for a print layout page: as
/// vectors or as an image at `scale`. Null when nothing could be drawn.
fn printCard(gpa: Allocator, assets: *y.render.Assets, set: *const y.project.Set, index: usize, ro: y.render.Options, vector: bool, scale: ?f64, w: *y.pdf.Writer, diags: *y.diag.List) !?y.pdf.Card {
    if (vector) {
        var scene = y.vector.Scene.init(gpa);
        defer scene.deinit();
        scene.raster_scale = @floatCast(scale orelse 2);
        if (!try y.render.renderVector(gpa, assets, set, index, ro, &scene, diags)) return null;
        return try w.vectorCard(&scene);
    }
    var o = ro;
    o.scale = scale orelse 1;
    var bmp = (try y.render.renderCard(gpa, assets, set, index, o, diags)) orelse return null;
    defer bmp.deinit(gpa);
    return try w.imageCard(&bmp);
}

/// The print layout of `--pdf --page` and the back behind every card.
const PrintLayout = struct {
    opts: y.print.Options,
    /// `--back SET[:ID]`: the set, and the card id (its first card without one).
    back_set: ?[]const u8 = null,
    back_card: ?[]const u8 = null,
};

/// The print layout options, null without `--page`; error.Usage (after the
/// message) when they are wrong or used without `--page` and `--pdf`.
fn printLayout(args: Args, err: *Io.Writer) !?PrintLayout {
    const page_text = args.page orelse {
        const stray: ?[]const u8 = if (args.gap != null) "--gap" else if (args.margin != null) "--margin" else if (args.duplex != null) "--duplex" else null;
        if (stray) |name| {
            try err.print("error: {s} goes with --pdf --page\n", .{name});
            return error.Usage;
        }
        if (args.back != null and args.sheet == null) {
            try err.print("error: --back goes with --pdf --page or --sheet\n", .{});
            return error.Usage;
        }
        return null;
    };
    if (!args.pdf) {
        try err.print("error: --page lays cards out on PDF pages; it needs --pdf\n", .{});
        return error.Usage;
    }
    const page = y.print.parsePage(page_text) orelse {
        try err.print("error: --page must be a3, a4, a5, a6, letter, legal or tabloid (each also with -landscape) or WxH in mm like 210x297 (each side {d} to {d}), got '{s}'\n", .{ y.print.min_page_mm, y.print.max_page_mm, page_text });
        return error.Usage;
    };
    var p: PrintLayout = .{ .opts = .{ .page_w = page[0], .page_h = page[1], .crop_marks = args.crop_marks } };
    if (args.gap) |g| {
        const v = y.print.parseMm(g, 0, y.print.max_gap_mm) orelse {
            try err.print("error: --gap must be millimetres from 0 to {d}, got '{s}'\n", .{ y.print.max_gap_mm, g });
            return error.Usage;
        };
        p.opts.gap = v * y.print.mm;
    }
    if (args.margin) |m| {
        const v = y.print.parseMm(m, 0, y.print.max_margin_mm) orelse {
            try err.print("error: --margin must be millimetres from 0 to {d}, got '{s}'\n", .{ y.print.max_margin_mm, m });
            return error.Usage;
        };
        p.opts.margin = v * y.print.mm;
    }
    if (args.duplex) |d| {
        p.opts.duplex = std.meta.stringToEnum(y.print.Duplex, d) orelse {
            try err.print("error: --duplex must be long or short, got '{s}'\n", .{d});
            return error.Usage;
        };
        if (args.back == null) {
            try err.print("error: --duplex goes with --back\n", .{});
            return error.Usage;
        }
    }
    if (args.back) |b| {
        const back = try parseBack(b, err);
        p.back_set = back.set;
        p.back_card = back.card;
    }
    return p;
}

fn parseBack(text: []const u8, err: *Io.Writer) !y.project.Back {
    return y.project.Back.parse(text) orelse {
        try err.print("error: --back must be a set name, or SET:ID for one of its cards, got '{s}'\n", .{text});
        return error.Usage;
    };
}

/// `--sheet COLSxROWS|auto` and `--sheet-last`.
const SheetOptions = struct {
    mode: ?union(enum) { grid: y.sheetplan.Grid, auto } = null,
    /// `--sheet-last`: replaces the last slot of every set's sheet.
    last: ?y.sheetplan.Last = null,

    /// The sheet `set` is written on; null for one file per card. The grid
    /// of `--sheet COLSxROWS` replaces the set's own; `last` comes from
    /// `--sheet-last`, else the set's sheet, else none.
    fn of(o: SheetOptions, set: *const y.project.Set) ?y.sheetplan.Spec {
        const mode = o.mode orelse return null;
        var spec: y.sheetplan.Spec = switch (mode) {
            .grid => |g| .{ .cols = g.cols, .rows = g.rows, .last = if (set.sheet) |own| own.last else .none },
            .auto => set.sheet orelse return null,
        };
        if (o.last) |l| spec.last = l;
        return spec;
    }
};

/// The sheet options; error.Usage (after the message) when they are wrong
/// or do not go together.
fn sheetOptions(args: Args, err: *Io.Writer) !SheetOptions {
    var o: SheetOptions = .{};
    const s = args.sheet orelse {
        if (args.sheet_last != null) {
            try err.print("error: --sheet-last goes with --sheet\n", .{});
            return error.Usage;
        }
        return o;
    };
    if (std.mem.eql(u8, s, "auto")) {
        o.mode = .auto;
    } else {
        const g = y.sheetplan.parseGrid(s) orelse {
            try err.print("error: --sheet must be columns x rows like 10x7, or auto, got '{s}'\n", .{s});
            return error.Usage;
        };
        o.mode = .{ .grid = g };
    }
    if (args.pdf or args.svg) {
        try err.print("error: --sheet writes PNG, JPEG or WebP sheets; it cannot be used with --pdf or --svg\n", .{});
        return error.Usage;
    }
    if (args.sheet_last) |l| {
        o.last = y.sheetplan.parseLast(l) orelse {
            try err.print("error: --sheet-last must be none, blank, back or card:ID, got '{s}'\n", .{l});
            return error.Usage;
        };
    }
    if (args.back) |b| _ = try parseBack(b, err);
    return o;
}

/// The image format and its options; error.Usage (after the message) when
/// they are wrong or do not go together.
fn imageOutput(args: Args, err: *Io.Writer) !ImageOutput {
    var o: ImageOutput = .{};
    if (!args.jpg and !args.webp) {
        const stray: ?[]const u8 = if (args.quality != null) "--quality" else if (args.background != null) "--background" else null;
        if (stray) |name| {
            try err.print("error: {s} goes with --jpg or --webp\n", .{name});
            return error.Usage;
        }
        return o;
    }
    if (args.jpg and args.webp) {
        try err.print("error: --jpg and --webp cannot be used together\n", .{});
        return error.Usage;
    }
    const flag = if (args.jpg) "--jpg" else "--webp";
    const other: ?[]const u8 = if (args.svg) "--svg" else if (args.pdf) "--pdf" else if (args.sixteen) "--16bit" else null;
    if (other) |name| {
        try err.print("error: {s} and {s} cannot be used together\n", .{ flag, name });
        return error.Usage;
    }
    o.format = if (args.jpg) .jpg else .webp;
    if (args.quality) |q| {
        const v = std.fmt.parseInt(u8, q, 10) catch 0;
        if (v < 1 or v > 100) {
            try err.print("error: --quality must be a whole number from 1 to 100, got '{s}'\n", .{q});
            return error.Usage;
        }
        o.lossy.quality = v;
    }
    if (args.background) |bg| {
        const color = y.value.Color.parseHex(bg) orelse y.value.Color.transparent;
        if (color.a != 65535) {
            try err.print("error: --background must be an opaque colour like #ffffff, got '{s}'\n", .{bg});
            return error.Usage;
        }
        o.lossy.background = color;
    }
    return o;
}

/// The files a render wrote, and the manifest's list of them.
const Written = struct {
    arena: Allocator,
    files: std.ArrayList([]const u8) = .empty,
    /// Files with cards that have errors.
    failed: std.ArrayList([]const u8) = .empty,
    sheets: std.ArrayList(SheetInfo) = .empty,
    /// `--manifest`: its folder and the current folder, for the relative
    /// paths of the entries.
    manifest: ?*y.manifest.Manifest = null,
    manifest_dir: []const u8 = ".",
    cwd: []const u8 = "",

    const SheetInfo = struct {
        file: []const u8,
        cols: u32,
        rows: u32,
        cards: usize,
        slots: usize,
        last: []const u8,
    };

    /// Records `file`, written with `bytes`; `entry.path` is replaced by
    /// the path relative to the manifest.
    fn add(w: *Written, file: []const u8, bytes: []const u8, entry: y.manifest.Entry) !void {
        try w.files.append(w.arena, file);
        if (entry.errors) try w.failed.append(w.arena, file);
        if (entry.kind == .sheet) try w.sheets.append(w.arena, .{ .file = file, .cols = entry.cols.?, .rows = entry.rows.?, .cards = entry.cards.?, .slots = entry.slots.?, .last = entry.last.? });
        const m = w.manifest orelse return;
        var e = entry;
        e.path = try std.fs.path.relative(w.arena, w.cwd, null, w.manifest_dir, file);
        try m.addBytes(e, bytes);
    }
};

fn manifestFormat(f: y.raster.FileFormat) y.manifest.Format {
    return switch (f) {
        .png => .png,
        .jpg => .jpg,
        .webp => .webp,
    };
}

/// `none`, `blank`, `back` or `card:ID`.
fn lastText(arena: Allocator, last: y.sheetplan.Last) ![]const u8 {
    return switch (last) {
        .card => |id| std.fmt.allocPrint(arena, "card:{s}", .{id}),
        else => @tagName(last),
    };
}

/// Writes the manifest of `--manifest`. False when it cannot be written.
fn writeManifest(io: Io, arena: Allocator, m: *const y.manifest.Manifest, path: []const u8, project_name: []const u8, json: bool, out: *Io.Writer, err: *Io.Writer) !bool {
    var aw: Io.Writer.Allocating = .init(arena);
    try m.write(&aw.writer, project_name, y.version, .pretty);
    if (std.fs.path.dirname(path)) |dir| Io.Dir.cwd().createDirPath(io, dir) catch {};
    Io.Dir.cwd().writeFile(io, .{ .sub_path = path, .data = aw.written() }) catch |e| {
        try err.print("error: cannot write '{s}': {s}\n", .{ path, @errorName(e) });
        return false;
    };
    if (!json) try out.print("wrote {s} (manifest of {d} file(s))\n", .{ path, m.entries.items.len });
    return true;
}

/// The back card of `set`: `--back`, else the set's own `back`.
/// Checks the last slot of the sheets of `sets` (the sets about to be
/// rendered): `back` needs a back, `card:ID` a card with that id in every
/// set, and a 1x1 sheet has no room when the slot is kept. False after the
/// message.
fn checkSheetLast(arena: Allocator, proj: *const y.project.Project, sets: []const *const y.project.Set, sheet_opts: SheetOptions, cli_back: ?y.project.BackCard, err: *Io.Writer) !bool {
    // The sets without a back for `back` and without the card for `card:ID`.
    var no_back: std.ArrayList([]const u8) = .empty;
    var no_card: std.ArrayList([]const u8) = .empty;
    var card_id: []const u8 = "";
    var no_room = false;
    for (sets) |set| {
        const sp = sheet_opts.of(set) orelse continue;
        switch (sp.last) {
            .none, .blank => {},
            .back => if (backFor(proj, cli_back, set) == null) try no_back.append(arena, set.name),
            .card => |id| if (set.cardIndex(id) == null) {
                try no_card.append(arena, set.name);
                card_id = id;
            },
        }
        if (sp.last != .none and y.sheetplan.perSheet(sp) == 0) no_room = true;
    }
    if (no_back.items.len > 0) {
        try err.print("error: the last slot of the sheets is the back, but there is no --back and {s} no \"back\" in yoshida.json:", .{if (no_back.items.len == 1) "this set has" else "these sets have"});
        for (no_back.items) |name| try err.print(" {s}", .{name});
        try err.writeByte('\n');
    }
    if (no_card.items.len > 0) {
        try err.print("error: --sheet-last: no card '{s}' in {s}:", .{ card_id, if (no_card.items.len == 1) "set" else "sets" });
        for (no_card.items) |name| try err.print(" {s}", .{name});
        try err.writeByte('\n');
        if (sets.len > 1) try err.print("hint: --sheet-last card:ID is meant for one set; pick it with --set\n", .{});
    }
    if (no_room) try err.print("error: a 1x1 sheet has no room for cards when its last slot is kept (--sheet-last)\n", .{});
    return no_back.items.len == 0 and no_card.items.len == 0 and !no_room;
}

/// Files below the output folder; their folders are made when needed.
const OutFiles = struct {
    io: Io,
    arena: Allocator,
    base: []const u8,
    /// The folder made last.
    made: []const u8 = "",

    /// `rel` below the output folder, its folder there (with `make`); null
    /// (after the message) when the folder cannot be made.
    fn path(f: *OutFiles, rel: []const u8, make: bool, err: *Io.Writer) !?[]const u8 {
        const full = try std.fs.path.join(f.arena, &.{ f.base, rel });
        if (!make) return full;
        const dir = std.fs.path.dirname(full) orelse ".";
        if (std.mem.eql(u8, dir, f.made)) return full;
        Io.Dir.cwd().createDirPath(f.io, dir) catch |e| {
            try err.print("error: cannot create '{s}': {s}\n", .{ dir, @errorName(e) });
            return null;
        };
        f.made = dir;
        return full;
    }
};

/// Whether every file the render writes has a name of its own; prints the
/// first two that do not. Runs before anything is drawn.
fn checkNames(arena: Allocator, names: y.outname.Names, sets: []const *const y.project.Set, sheet_opts: SheetOptions, args: Args, card_ext: []const u8, err: *Io.Writer) !bool {
    var taken: y.outname.Taken = .{ .arena = arena };
    for (sets) |set| {
        const loose = names.template(set) != null;
        const spec = sheet_opts.of(set);
        const whole = args.pdf or spec != null;
        const reserved = reservedCard(set, spec);
        var fronts: usize = 0;
        for (set.cards, 0..) |card, i| {
            if (!wanted(args, reserved, card, i)) continue;
            fronts += 1;
            if (whole) continue;
            const file = try names.card(arena, set, i, card_ext);
            if (!try claimName(arena, &taken, file, .{ .set = set.name, .card = card.id }, loose, err)) return false;
        }
        if (!whole or fronts == 0) continue;
        const base = try names.whole(arena, set);
        // With the extension, as another set may write cards of that name.
        // Several sheets are numbered: "a-2.png" may be the name of a set, too.
        const ext = if (args.pdf) "pdf" else card_ext;
        const files = if (args.pdf) 1 else y.sheetplan.sheetCount(spec.?, fronts);
        for (0..files) |k| {
            const file = if (files > 1) try std.fmt.allocPrint(arena, "{s}-{d}.{s}", .{ base, k + 1, ext }) else try std.fmt.allocPrint(arena, "{s}.{s}", .{ base, ext });
            if (!try claimName(arena, &taken, file, .{ .set = set.name }, loose, err)) return false;
        }
    }
    return true;
}

fn claimName(arena: Allocator, taken: *y.outname.Taken, file: []const u8, owner: y.outname.Taken.Owner, loose: bool, err: *Io.Writer) !bool {
    const other = (try taken.claim(file, owner, loose)) orelse return true;
    const p = try y.outname.clash(arena, file, other, owner);
    try err.print("error: {s}; nothing was written\n", .{p.message});
    if (p.hint) |h| try err.print("  hint: {s}\n", .{h});
    return false;
}

fn backFor(proj: *const y.project.Project, cli: ?y.project.BackCard, set: *const y.project.Set) ?y.project.BackCard {
    if (cli) |b| return b;
    const b = set.back orelse return null;
    return proj.findBack(b) catch null;
}

/// The image of the last slot of a set's sheets, rendered the first time
/// a sheet needs it.
const SlotImage = struct {
    bmp: ?y.raster.Bitmap = null,
    tried: bool = false,
    /// Rendering it reported errors.
    errors: bool = false,

    fn deinit(s: *SlotImage, gpa: Allocator) void {
        if (s.bmp) |*b| b.deinit(gpa);
    }
};

/// Puts the back or the reserved card into the last slot of `sh` (nothing
/// for `last` none or blank) and its id into `ids`. Returns 1 when the
/// slot was filled, else 0.
fn fillLastSlot(gpa: Allocator, assets: *y.render.Assets, set: *const y.project.Set, back: ?y.project.BackCard, spec: y.sheetplan.Spec, ro: y.render.Options, scale: ?f64, crop_marks: bool, sh: *y.raster.Sheet, ids: []?[]const u8, slot: *SlotImage, diags: *y.diag.List, err: *Io.Writer) !usize {
    const from: y.project.BackCard = switch (spec.last) {
        .none, .blank => return 0,
        .back => back.?,
        .card => |id| .{ .set = set, .index = set.cardIndex(id).? },
    };
    if (!slot.tried) {
        slot.tried = true;
        const before = diags.errorCount();
        var o = ro;
        o.scale = scale orelse 1;
        if (try y.render.renderCard(gpa, assets, from.set, from.index, o, diags)) |b| {
            slot.bmp = b;
            if (crop_marks) {
                const marked = try y.raster.withCropMarks(gpa, &slot.bmp.?);
                slot.bmp.?.deinit(gpa);
                slot.bmp = marked;
            }
        }
        slot.errors = diags.errorCount() > before;
        if (slot.bmp) |*b| if (b.w != sh.cell_w or b.h != sh.cell_h) {
            try err.print("warning: the {s} card '{s}' is {d} x {d}, the sheet's cells are {d} x {d}; it is cut to the cell\n", .{ if (spec.last == .back) "back" else "last", from.set.cards[from.index].id, b.w, b.h, sh.cell_w, sh.cell_h });
        };
    }
    const b = &(slot.bmp orelse return 0);
    const last = sh.capacity() - 1;
    sh.put(last, b);
    if (spec.last == .card) ids[last] = from.set.cards[from.index].id;
    return 1;
}

/// What is on a sheet, for the output and the manifest.
const SheetContent = struct {
    spec: y.sheetplan.Spec,
    /// Fronts, and filled slots (fronts and the last slot).
    cards: usize,
    slots: usize,
    /// The card id in each slot (null: empty, blank or the back).
    ids: []const ?[]const u8,
    errors: bool,
};

/// Full sheets on their way to a file. Each is encoded on a thread of its
/// own (large ones take seconds) and written in order.
const SheetQueue = struct {
    /// Compresses the blocks of PNG sheets.
    runner: y.raster.Runner,
    io: Io,
    gpa: Allocator,
    arena: Allocator,
    /// 1: no threads, each sheet is written at once.
    jobs: usize,
    /// The most bytes of pixels to hold.
    max_bytes: u64,
    image: ImageOutput,
    json: bool,
    out: *Io.Writer,
    direct_err: *Io.Writer,
    written: *Written,
    /// Counts the cards of the sheets written.
    rendered: *usize,
    waiting: std.ArrayList(*Pending) = .empty,

    const Pending = struct {
        sheet: y.raster.Sheet,
        /// The file without number and extension.
        base: []const u8,
        set: []const u8,
        n: ?usize,
        content: SheetContent,
        thread: ?std.Thread = null,
        file: anyerror![]u8 = error.OutOfMemory,
        /// What was written to `err` since: it belongs after this sheet.
        after: Io.Writer.Allocating,

        fn encode(p: *Pending, gpa: Allocator, image: ImageOutput, runner: y.raster.Runner) void {
            p.file = p.sheet.encode(gpa, image.format, image.lossy, runner);
        }
    };

    fn deinit(q: *SheetQueue) void {
        for (q.waiting.items) |p| {
            if (p.thread) |t| t.join();
            q.free(p);
        }
        q.waiting.clearRetainingCapacity();
    }

    fn free(q: *SheetQueue, p: *Pending) void {
        p.sheet.deinit(q.gpa);
        if (p.file) |bytes| q.gpa.free(bytes) else |_| {}
    }

    /// Where messages go: they are kept back while a sheet before them is
    /// not written, as it may still fail and end the run.
    fn err(q: *SheetQueue) *Io.Writer {
        const n = q.waiting.items.len;
        return if (n == 0) q.direct_err else &q.waiting.items[n - 1].after.writer;
    }

    /// Takes over `sheet`. False when a sheet cannot be written (after the
    /// message).
    fn push(q: *SheetQueue, sheet: y.raster.Sheet, base: []const u8, set: []const u8, n: ?usize, content: SheetContent) !bool {
        const p = try q.arena.create(Pending);
        p.* = .{ .sheet = sheet, .base = base, .set = set, .n = n, .content = content, .after = .init(q.arena) };
        try q.waiting.append(q.arena, p);
        if (q.jobs > 1) p.thread = std.Thread.spawn(.{}, Pending.encode, .{ p, q.gpa, q.image, q.runner }) catch null;
        if (p.thread == null) p.encode(q.gpa, q.image, q.runner);
        if (q.jobs <= 1) return q.drain();
        while (q.waiting.items.len >= q.jobs) if (!try q.finishFirst()) return false;
        return true;
    }

    /// Writes sheets until another of `bytes` fits. False as for `push`.
    fn makeRoom(q: *SheetQueue, bytes: u64) !bool {
        while (q.waiting.items.len > 0) {
            var used = bytes;
            for (q.waiting.items) |p| used += p.sheet.px.len;
            if (used <= q.max_bytes) break;
            if (!try q.finishFirst()) return false;
        }
        return true;
    }

    /// Writes every sheet. False as for `push`.
    fn drain(q: *SheetQueue) !bool {
        while (q.waiting.items.len > 0) if (!try q.finishFirst()) return false;
        return true;
    }

    fn finishFirst(q: *SheetQueue) !bool {
        const p = q.waiting.orderedRemove(0);
        defer q.free(p);
        if (p.thread) |t| t.join();
        if (!try writeSheet(q.io, q.arena, &p.sheet, try p.file, q.image, p.base, p.set, p.n, p.content, q.json, q.out, q.direct_err, q.written)) return false;
        q.rendered.* += p.content.cards;
        try q.direct_err.writeAll(p.after.written());
        return true;
    }
};

/// Writes the sheet `sh`, encoded as `png`, as `<base>.png` (.jpg, .webp),
/// or `<base>-<n>.png` when the set takes several. False when it cannot be
/// written.
fn writeSheet(io: Io, arena: Allocator, sh: *const y.raster.Sheet, png: []const u8, image: ImageOutput, base: []const u8, set_name: []const u8, n: ?usize, c: SheetContent, json: bool, out: *Io.Writer, err: *Io.Writer, written: *Written) !bool {
    const file = try y.raster.Sheet.fileName(arena, base, n orelse 1, n != null, image.format);
    Io.Dir.cwd().writeFile(io, .{ .sub_path = file, .data = png }) catch |e| {
        try err.print("error: cannot write '{s}': {s}\n", .{ file, @errorName(e) });
        return false;
    };
    // The ids up to the last filled slot.
    var used = c.ids.len;
    while (used > 0 and c.ids[used - 1] == null and used > c.cards) used -= 1;
    const last = try lastText(arena, c.spec.last);
    try written.add(file, png, .{
        .path = file,
        .set = set_name,
        .kind = .sheet,
        .format = manifestFormat(image.format),
        .width = @floatFromInt(sh.w),
        .height = @floatFromInt(sh.h),
        .cols = sh.cols,
        .rows = sh.rows,
        .cards = c.cards,
        .slots = c.slots,
        .card_width = @floatFromInt(sh.cell_w),
        .card_height = @floatFromInt(sh.cell_h),
        .last = last,
        .ids = c.ids[0..used],
        .errors = c.errors,
    });
    if (json) return true;
    try out.print("wrote {s} ({d} x {d}, {d}x{d} sheet, {d} card(s)", .{ file, sh.w, sh.h, sh.cols, sh.rows, c.cards });
    if (c.spec.last != .none) try out.print(" in {d} slot(s), last slot {s}", .{ c.slots, last });
    try out.print("){s}\n", .{if (c.errors) " with errors: parts of some cards are missing" else ""});
    return true;
}

/// The current UTC instant as `YYYY-MM-DDTHH:MM:SSZ` (seconds precision).
fn utcNow(io: Io, arena: Allocator) ![]const u8 {
    const ns = Io.Clock.real.now(io).nanoseconds;
    const secs: u64 = @intCast(@max(0, @divFloor(ns, std.time.ns_per_s)));
    const es: std.time.epoch.EpochSeconds = .{ .secs = secs };
    const yd = es.getEpochDay().calculateYearDay();
    const md = yd.calculateMonthDay();
    const ds = es.getDaySeconds();
    return std.fmt.allocPrint(arena, "{d:0>4}-{d:0>2}-{d:0>2}T{d:0>2}:{d:0>2}:{d:0>2}Z", .{
        yd.year,              md.month.numeric(),      md.day_index + 1,
        ds.getHoursIntoDay(), ds.getMinutesIntoHour(), ds.getSecondsIntoMinute(),
    });
}

/// `YYYY-MM-DDTHH:MM:SSZ` with a real calendar date and time of day.
fn validUtcInstant(s: []const u8) bool {
    const shape = "dddd-dd-ddTdd:dd:ddZ";
    if (s.len != shape.len) return false;
    for (s, shape) |ch, p| {
        const ok = if (p == 'd') std.ascii.isDigit(ch) else ch == p;
        if (!ok) return false;
    }
    const year = std.fmt.parseInt(u16, s[0..4], 10) catch return false;
    const month = std.fmt.parseInt(u8, s[5..7], 10) catch return false;
    const day = std.fmt.parseInt(u8, s[8..10], 10) catch return false;
    const hour = std.fmt.parseInt(u8, s[11..13], 10) catch return false;
    const minute = std.fmt.parseInt(u8, s[14..16], 10) catch return false;
    const second = std.fmt.parseInt(u8, s[17..19], 10) catch return false;
    if (month < 1 or month > 12 or day < 1 or hour > 23 or minute > 59 or second > 59) return false;
    return day <= std.time.epoch.getDaysInMonth(year, @enumFromInt(month));
}

/// A UTC offset in hours from -14 to 14 (NaN is rejected too).
fn parseOffset(s: []const u8) ?f64 {
    const v = std.fmt.parseFloat(f64, s) catch return null;
    return if (v >= -14 and v <= 14) v else null;
}

/// `yoshida fmt`: canonical layout for every JSON file of one or more
/// projects or files.
fn formatCommand(io: Io, arena: Allocator, args: Args, out: *Io.Writer, err: *Io.Writer) !u8 {
    var paths: std.ArrayList([]const u8) = .empty;
    var failed: usize = 0;
    for (args.paths) |target| {
        if (std.mem.endsWith(u8, target, ".json")) {
            try paths.append(arena, target);
            continue;
        }
        const disk = DiskFs.open(io, arena, target) catch |e| {
            try err.print("error: cannot open project folder '{s}': {s}\n", .{ target, @errorName(e) });
            failed += 1;
            continue;
        };
        for (disk.files) |f| if (std.mem.endsWith(u8, f, ".json")) try paths.append(arena, try std.fs.path.join(arena, &.{ target, f }));
    }
    var changed: usize = 0;
    for (paths.items) |p| {
        const src = Io.Dir.cwd().readFileAlloc(io, p, arena, .limited(64 * 1024 * 1024)) catch |e| {
            try err.print("error: cannot read '{s}': {s}\n", .{ p, @errorName(e) });
            failed += 1;
            continue;
        };
        const formatted = (try y.fmt.formatSource(arena, src)) orelse {
            try err.print("error: '{s}' is not valid JSON; run 'yoshida check' for details\n", .{p});
            failed += 1;
            continue;
        };
        if (std.mem.eql(u8, formatted, src)) continue;
        changed += 1;
        if (args.check) {
            try out.print("not formatted: {s}\n", .{p});
            continue;
        }
        Io.Dir.cwd().writeFile(io, .{ .sub_path = p, .data = formatted }) catch |e| {
            try err.print("error: cannot write '{s}': {s}\n", .{ p, @errorName(e) });
            failed += 1;
            continue;
        };
        try out.print("formatted {s}\n", .{p});
    }
    try out.print("{d} file(s) checked, {d} {s}\n", .{ paths.items.len, changed, if (args.check) "not formatted" else "reformatted" });
    if (failed > 0) return 1;
    return if (args.check and changed > 0) 1 else 0;
}

test {
    _ = cards;
}

test "check and fmt take several paths, the other commands one" {
    // The core's C support (exported memory functions) must be linked in.
    std.testing.refAllDecls(y);
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const many = try parseArgs(a, &.{ "check", "one", "two", "--format", "json", "three" });
    try std.testing.expectEqual(@as(usize, 3), many.paths.len);
    try std.testing.expectEqualStrings("one", many.project.?);
    try std.testing.expectEqualStrings("three", many.paths[2]);
    try std.testing.expect(many.json);
    const fmt = try parseArgs(a, &.{ "fmt", "--check", "a.json", "dir" });
    try std.testing.expectEqual(@as(usize, 2), fmt.paths.len);
    try std.testing.expect(fmt.check);
    try std.testing.expectError(error.TooManyArguments, parseArgs(a, &.{ "render", "one", "two" }));
    try std.testing.expectEqualStrings("4", (try parseArgs(a, &.{ "check", "one", "--jobs", "4" })).jobs.?);
    try std.testing.expectEqual(@as(?usize, 4), parseJobs("4"));
    for ([_][]const u8{ "0", "-1", "all", "", "257", "1.5" }) |bad| try std.testing.expect(parseJobs(bad) == null);
    const single = try parseArgs(a, &.{ "render", "one" });
    try std.testing.expectEqual(@as(usize, 1), single.paths.len);
}

test "image formats and their options" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var buf: [512]u8 = undefined;
    var w: Io.Writer = .fixed(&buf);
    const png = try imageOutput(try parseArgs(a, &.{ "render", "p" }), &w);
    try std.testing.expectEqual(y.raster.FileFormat.png, png.format);
    const jpg = try imageOutput(try parseArgs(a, &.{ "render", "p", "--jpg", "--sheet", "4x3", "--scale", "2" }), &w);
    try std.testing.expectEqual(y.raster.FileFormat.jpg, jpg.format);
    try std.testing.expectEqual(@as(u8, 90), jpg.lossy.quality);
    try std.testing.expect(jpg.lossy.background == null);
    const webp = try imageOutput(try parseArgs(a, &.{ "render", "p", "--webp", "--quality", "100", "--background", "#102030" }), &w);
    try std.testing.expectEqual(y.raster.FileFormat.webp, webp.format);
    try std.testing.expectEqual(@as(u8, 100), webp.lossy.quality);
    try std.testing.expectEqual(@as(u16, 0x1010), webp.lossy.background.?.r);
    try std.testing.expectEqual(@as(u16, 0x3030), webp.lossy.background.?.b);
    for ([_][]const []const u8{
        &.{ "render", "p", "--jpg", "--webp" },
        &.{ "render", "p", "--jpg", "--svg" },
        &.{ "render", "p", "--webp", "--pdf" },
        &.{ "render", "p", "--jpg", "--16bit" },
        &.{ "render", "p", "--quality", "80" },
        &.{ "render", "p", "--background", "#ffffff" },
        &.{ "render", "p", "--jpg", "--quality", "0" },
        &.{ "render", "p", "--jpg", "--quality", "101" },
        &.{ "render", "p", "--jpg", "--quality", "high" },
        &.{ "render", "p", "--webp", "--background", "white" },
        &.{ "render", "p", "--webp", "--background", "#ffffff80" },
    }) |argv| {
        w = .fixed(&buf);
        const args = try parseArgs(a, @ptrCast(argv));
        try std.testing.expectError(error.Usage, imageOutput(args, &w));
    }
}

test "print layout options" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var buf: [512]u8 = undefined;
    var w: Io.Writer = .fixed(&buf);
    const none = try printLayout(try parseArgs(a, &.{ "render", "p", "--pdf" }), &w);
    try std.testing.expect(none == null);
    const p = (try printLayout(try parseArgs(a, &.{ "render", "p", "--pdf", "--page", "letter", "--gap", "2.5", "--margin", "0", "--back", "backs:b1", "--duplex", "short", "--crop-marks" }), &w)).?;
    try std.testing.expectApproxEqAbs(@as(f64, 612), p.opts.page_w, 1e-9);
    try std.testing.expectApproxEqAbs(2.5 * y.print.mm, p.opts.gap, 1e-9);
    try std.testing.expectEqual(@as(f64, 0), p.opts.margin);
    try std.testing.expect(p.opts.crop_marks and p.opts.duplex == .short);
    try std.testing.expectEqualStrings("backs", p.back_set.?);
    try std.testing.expectEqualStrings("b1", p.back_card.?);
    for ([_][]const []const u8{
        &.{ "render", "p", "--page", "a4" },
        &.{ "render", "p", "--pdf", "--back", "x" },
        &.{ "render", "p", "--pdf", "--page", "a4", "--duplex", "long" },
        &.{ "render", "p", "--pdf", "--page", "a4", "--back", "x", "--duplex", "both" },
        &.{ "render", "p", "--pdf", "--page", "a4", "--back", ":x" },
        &.{ "render", "p", "--pdf", "--page", "a4", "--margin", "60" },
    }) |argv| {
        const args = try parseArgs(a, @ptrCast(argv));
        try std.testing.expectError(error.Usage, printLayout(args, &w));
    }
}

test "sheet options: grid or auto, last slot, back" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var buf: [512]u8 = undefined;
    var w: Io.Writer = .fixed(&buf);
    const none = try sheetOptions(try parseArgs(a, &.{ "render", "p" }), &w);
    try std.testing.expect(none.mode == null);
    const args = try parseArgs(a, &.{ "render", "p", "--sheet", "10x7", "--sheet-last", "back", "--back", "backs:red", "--jpg", "--manifest", "out/m.json" });
    try std.testing.expectEqualStrings("back", args.sheet_last.?);
    try std.testing.expectEqualStrings("out/m.json", args.manifest.?);
    const grid = try sheetOptions(args, &w);
    try std.testing.expectEqual(@as(u32, 10), grid.mode.?.grid.cols);
    try std.testing.expect(grid.last.? == .back);
    // --back with --sheet is not a print layout.
    try std.testing.expect(try printLayout(args, &w) == null);
    const auto = try sheetOptions(try parseArgs(a, &.{ "render", "p", "--sheet", "auto", "--sheet-last", "card:hidden" }), &w);
    try std.testing.expect(auto.mode.? == .auto);
    try std.testing.expectEqualStrings("hidden", auto.last.?.card);

    // The set's own sheet: --sheet COLSxROWS replaces the grid, auto takes it, --sheet-last the last slot.
    var set: y.project.Set = .{ .name = "s", .design_path = "", .cards_path = null, .design = undefined, .sheet = .{ .cols = 3, .rows = 2, .last = .blank } };
    const g = grid.of(&set).?;
    try std.testing.expectEqual(@as(u32, 10), g.cols);
    try std.testing.expect(g.last == .back);
    const plain = (try sheetOptions(try parseArgs(a, &.{ "render", "p", "--sheet", "4x3" }), &w)).of(&set).?;
    try std.testing.expectEqual(@as(u32, 4), plain.cols);
    try std.testing.expect(plain.last == .blank);
    const own = auto.of(&set).?;
    try std.testing.expectEqual(@as(u32, 3), own.cols);
    try std.testing.expectEqualStrings("hidden", own.last.card);
    set.sheet = null;
    try std.testing.expect(auto.of(&set) == null);
    try std.testing.expect((try sheetOptions(try parseArgs(a, &.{ "render", "p", "--sheet", "4x3" }), &w)).of(&set).?.last == .none);

    for ([_][]const []const u8{
        &.{ "render", "p", "--sheet-last", "back" },
        &.{ "render", "p", "--sheet", "auto", "--sheet-last", "Back" },
        &.{ "render", "p", "--sheet", "auto", "--sheet-last", "card:" },
        &.{ "render", "p", "--sheet", "0x7" },
        &.{ "render", "p", "--sheet", "Auto" },
        &.{ "render", "p", "--sheet", "auto", "--pdf" },
        &.{ "render", "p", "--sheet", "2x2", "--back", "x:" },
    }) |argv| {
        w = .fixed(&buf);
        try std.testing.expectError(error.Usage, sheetOptions(try parseArgs(a, @ptrCast(argv)), &w));
    }
    // --back needs --pdf --page or --sheet; --duplex needs --page.
    try std.testing.expectError(error.Usage, printLayout(try parseArgs(a, &.{ "render", "p", "--back", "x" }), &w));
    try std.testing.expectError(error.Usage, printLayout(try parseArgs(a, &.{ "render", "p", "--sheet", "2x2", "--back", "x", "--duplex", "long" }), &w));
}

test "a 2x2 sheet with the back in the last slot" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = y.project.MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json",
        \\{ "format": 1, "name": "a", "canvas": { "width": 4, "height": 4 },
        \\  "params": { "fill": { "type": "color", "default": "#FF0000" } },
        \\  "layers": [ { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 4, "h": 4 }, "fill": "fill" } ] }
    );
    try mem.put("cards/fronts.cards.json", "{\"format\":1,\"design\":\"designs/a.design.json\",\"cards\":[{\"id\":\"a\"},{\"id\":\"b\"}]}");
    try mem.put("cards/backs.cards.json", "{\"format\":1,\"design\":\"designs/a.design.json\",\"cards\":[{\"id\":\"blue\",\"fill\":\"#0000FF\"}]}");
    var diags = y.diag.List.init(a);
    const proj = try y.project.load(a, mem.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    const set = proj.findSet("fronts").?;
    const back = try proj.findBack(.{ .set = "backs" });
    var assets = y.render.Assets.init(std.testing.allocator, mem.vfs());
    defer assets.deinit();
    var sh = try y.raster.Sheet.init(std.testing.allocator, 2, 2, 4, 4);
    defer sh.deinit(std.testing.allocator);
    const spec: y.sheetplan.Spec = .{ .cols = 2, .rows = 2, .last = .back };
    try std.testing.expectEqual(@as(usize, 3), y.sheetplan.perSheet(spec));
    const ids = try a.alloc(?[]const u8, 4);
    @memset(ids, null);
    for (0..2) |i| {
        var bmp = (try y.render.renderCard(std.testing.allocator, &assets, set, i, .{ .date = "2026-01-01" }, &diags)).?;
        defer bmp.deinit(std.testing.allocator);
        sh.put(i, &bmp);
        ids[i] = set.cards[i].id;
    }
    var slot: SlotImage = .{};
    defer slot.deinit(std.testing.allocator);
    var buf: [256]u8 = undefined;
    var w: Io.Writer = .fixed(&buf);
    try std.testing.expectEqual(@as(usize, 1), try fillLastSlot(std.testing.allocator, &assets, set, back, spec, .{ .date = "2026-01-01" }, null, false, &sh, ids, &slot, &diags, &w));
    // Cell 3 (column 1, row 1) is the blue back; cell 2 stays empty.
    const px = struct {
        fn at(s: *const y.raster.Sheet, x: usize, yy: usize) [4]u8 {
            return s.px[(yy * s.w + x) * 4 ..][0..4].*;
        }
    }.at;
    try std.testing.expectEqual([4]u8{ 255, 0, 0, 255 }, px(&sh, 1, 1));
    try std.testing.expectEqual([4]u8{ 255, 0, 0, 255 }, px(&sh, 5, 1));
    try std.testing.expectEqual([4]u8{ 0, 0, 0, 0 }, px(&sh, 1, 5));
    try std.testing.expectEqual([4]u8{ 0, 0, 255, 255 }, px(&sh, 5, 5));
    try std.testing.expect(ids[3] == null);
    try std.testing.expectEqual(@as(usize, 0), w.buffered().len);

    // card:ID puts that card there and names it.
    const hidden: y.sheetplan.Spec = .{ .cols = 2, .rows = 2, .last = .{ .card = "b" } };
    var slot2: SlotImage = .{};
    defer slot2.deinit(std.testing.allocator);
    try std.testing.expectEqual(@as(usize, 1), try fillLastSlot(std.testing.allocator, &assets, set, null, hidden, .{ .date = "2026-01-01" }, null, false, &sh, ids, &slot2, &diags, &w));
    try std.testing.expectEqualStrings("b", ids[3].?);
    try std.testing.expectEqual([4]u8{ 255, 0, 0, 255 }, px(&sh, 5, 5));
}

test "the last slot is checked for every set before anything is written" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = y.project.MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("designs/a.design.json",
        \\{ "format": 1, "name": "a", "canvas": { "width": 4, "height": 4 },
        \\  "layers": [ { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 4, "h": 4 }, "fill": "#FF0000" } ] }
    );
    try mem.put("cards/fronts.cards.json", "{\"format\":1,\"design\":\"designs/a.design.json\",\"cards\":[{\"id\":\"a\"},{\"id\":\"b\"}]}");
    try mem.put("cards/others.cards.json", "{\"format\":1,\"design\":\"designs/a.design.json\",\"cards\":[{\"id\":\"c\"}]}");
    var diags = y.diag.List.init(a);
    const proj = try y.project.load(a, mem.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    const both = [_]*const y.project.Set{ proj.findSet("fronts").?, proj.findSet("others").? };
    var buf: [512]u8 = undefined;
    var w: Io.Writer = .fixed(&buf);
    const check = struct {
        fn f(al: Allocator, p: *const y.project.Project, sets: []const *const y.project.Set, argv: []const [:0]const u8, out: *Io.Writer) !bool {
            return checkSheetLast(al, p, sets, try sheetOptions(try parseArgs(al, argv), out), null, out);
        }
    }.f;
    // card:a is in fronts only: both sets fail up front, naming the other.
    try std.testing.expect(!try check(a, &proj, &both, &.{ "render", "p", "--sheet", "2x2", "--sheet-last", "card:a" }, &w));
    try std.testing.expect(std.mem.indexOf(u8, w.buffered(), "no card 'a' in set: others\n") != null);
    try std.testing.expect(std.mem.indexOf(u8, w.buffered(), "--set") != null);
    // With the one set that has it, it is fine.
    w = .fixed(&buf);
    try std.testing.expect(try check(a, &proj, both[0..1], &.{ "render", "p", "--sheet", "2x2", "--sheet-last", "card:a" }, &w));
    try std.testing.expectEqual(@as(usize, 0), w.buffered().len);
    // back without a back names every set.
    w = .fixed(&buf);
    try std.testing.expect(!try check(a, &proj, &both, &.{ "render", "p", "--sheet", "2x2", "--sheet-last", "back" }, &w));
    try std.testing.expect(std.mem.indexOf(u8, w.buffered(), "these sets have no \"back\" in yoshida.json: fronts others\n") != null);
    // A 1x1 sheet with a kept slot has no room.
    w = .fixed(&buf);
    try std.testing.expect(!try check(a, &proj, both[0..1], &.{ "render", "p", "--sheet", "1x1", "--sheet-last", "blank" }, &w));
    try std.testing.expect(try check(a, &proj, &both, &.{ "render", "p", "--sheet", "1x1" }, &w));
}

test "a sheet and a card file of one name are found before anything is written" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = y.project.MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("yoshida.json",
        \\{ "format": 1, "name": "t", "sets": [
        \\  { "name": "a", "design": "d.design.json", "cards": "a.cards.json", "sheet": { "cols": 2, "rows": 2 }, "output_name": "{set}" },
        \\  { "name": "b", "design": "d.design.json", "cards": "b.cards.json", "output_name": "{id}" } ] }
    );
    try mem.put("d.design.json",
        \\{ "format": 1, "name": "d", "canvas": { "width": 4, "height": 4 },
        \\  "layers": [ { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 4, "h": 4 }, "fill": "#FF0000" } ] }
    );
    try mem.put("a.cards.json", "{\"format\":1,\"design\":\"d.design.json\",\"cards\":[{\"id\":\"x\"}]}");
    try mem.put("b.cards.json", "{\"format\":1,\"design\":\"d.design.json\",\"cards\":[{\"id\":\"a\"}]}");
    var diags = y.diag.List.init(a);
    const proj = try y.project.load(a, mem.vfs(), &diags);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    const both = [_]*const y.project.Set{ proj.findSet("a").?, proj.findSet("b").? };
    var buf: [512]u8 = undefined;
    var w: Io.Writer = .fixed(&buf);
    const args = try parseArgs(a, &.{ "render", "p", "--sheet", "auto" });
    const opts = try sheetOptions(args, &w);
    const names: y.outname.Names = .{ .proj = &proj };
    try std.testing.expect(!try checkNames(a, names, &both, opts, args, "png", &w));
    try std.testing.expect(std.mem.indexOf(u8, w.buffered(), "would both be written as 'a.png'") != null);
    // One of them alone is fine.
    try std.testing.expect(try checkNames(a, names, both[0..1], opts, args, "png", &w));
}

test "the manifest lists written files relative to its folder" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var m = y.manifest.Manifest.init(std.testing.allocator);
    defer m.deinit();
    var wr: Written = .{ .arena = a, .manifest = &m, .manifest_dir = "/work/out", .cwd = "/work" };
    try wr.add("out/forge/a.png", "abc", .{ .path = "", .set = "forge", .kind = .card, .format = .png, .card = "a" });
    try wr.add("/work/out/forge.png", "", .{ .path = "", .set = "forge", .kind = .sheet, .format = .png, .cols = 2, .rows = 2, .cards = 3, .slots = 4, .last = "back", .errors = true });
    try wr.add("elsewhere/x.pdf", "", .{ .path = "", .set = "x", .kind = .pdf, .format = .pdf });
    try std.testing.expectEqual(@as(usize, 3), wr.files.items.len);
    try std.testing.expectEqual(@as(usize, 1), wr.failed.items.len);
    try std.testing.expectEqual(@as(usize, 1), wr.sheets.items.len);
    try std.testing.expectEqualStrings("forge/a.png", m.entries.items[0].path);
    try std.testing.expectEqualStrings("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", &m.entries.items[0].sha256);
    try std.testing.expectEqualStrings("forge.png", m.entries.items[1].path);
    try std.testing.expectEqualStrings("../elsewhere/x.pdf", m.entries.items[2].path);
}

test "check evaluates the cards in every language with strings" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var mem = y.project.MemFs.init(std.testing.allocator);
    defer mem.deinit();
    try mem.put("yoshida.json",
        \\{ "format": 1, "name": "t", "languages": { "source": "de", "targets": ["en"] },
        \\  "sets": [{ "name": "s", "design": "d.design.json", "cards": "c.cards.json" }] }
    );
    try mem.put("d.design.json",
        \\{ "format": 1, "name": "d", "canvas": { "width": 40, "height": 20 },
        \\  "params": { "steps": { "type": "list", "item": { "name": "text" }, "default": [] } },
        \\  "layers": [ { "id": "label", "type": "text", "text": "{steps[0].name}", "at": { "x": 0, "y": 0 } } ] }
    );
    try mem.put("c.cards.json", "{\"format\":1,\"design\":\"d.design.json\",\"cards\":[{\"id\":\"a\",\"steps\":[{\"name\":\"Eins\"}]}]}");
    // Compiles, but the second step is out of range when the card is drawn.
    try mem.put("lang/en.strings.json", "{\"format\":1,\"lang\":\"en\",\"designs\":{\"d.design.json\":{\"label.text\":\"{steps[1].name}\"}}}");
    var diags = y.diag.List.init(a);
    const proj = try y.project.load(a, mem.vfs(), &diags);
    const translations = try y.lang.checkAll(a, &diags, mem.vfs(), &proj);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    var source: cards.Source = .{ .gpa = std.testing.allocator, .tasks = &.{}, .options = .{ .render = .{ .date = "2026-01-01" } }, .files = .{ .vfs = mem.vfs() } };
    var buf: [64]u8 = undefined;
    var w: Io.Writer = .fixed(&buf);
    const checked = try checkCards(std.testing.io, a, &source, .{ .jobs = 2, .bytes = 1 << 20 }, &proj, translations, null, null, false, &diags, &w);
    try std.testing.expectEqual(@as(usize, 1), checked);
    try std.testing.expectEqual(@as(usize, 1), diags.errorCount());
    try std.testing.expect(std.mem.startsWith(u8, diags.items.items[diags.items.items.len - 1].message, "in 'en': "));
}
