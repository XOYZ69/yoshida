//! A project folder on disk, read lazily and cached for the whole run. The
//! threads that render share it: a file is read, or an image downloaded,
//! once.

const std = @import("std");
const y = @import("yoshida");
const Io = std.Io;
const Allocator = std.mem.Allocator;

pub const DiskFs = struct {
    io: Io,
    arena: Allocator,
    dir: Io.Dir,
    files: []const []const u8,
    /// Downloads https:// images when set.
    http: ?*std.http.Client = null,
    mutex: Io.Mutex = .init,
    /// A file that was being read is there.
    done: Io.Condition = .init,
    /// Guarded by `mutex`.
    cache: std.StringHashMapUnmanaged(*File) = .empty,

    const File = struct {
        data: ?[]const u8 = null,
        /// Another thread is reading it.
        busy: bool = true,
        /// Why a download failed.
        warning: ?[]const u8 = null,
        /// The warning was printed (`tell`).
        told: bool = false,
    };

    pub fn open(io: Io, arena: Allocator, path: []const u8) !DiskFs {
        const dir = try Io.Dir.cwd().openDir(io, path, .{ .iterate = true });
        var files: std.ArrayList([]const u8) = .empty;
        var walker = try dir.walkSelectively(arena);
        defer walker.deinit();
        while (try walker.next(io)) |e| {
            if (e.kind == .directory) {
                const skip = [_][]const u8{ ".git", ".yoshida", "node_modules", "out", "zig-out", ".zig-cache" };
                var skipped = false;
                for (skip) |s| if (std.mem.eql(u8, e.basename, s)) {
                    skipped = true;
                };
                if (!skipped) try walker.enter(io, e);
                continue;
            }
            if (e.kind != .file and e.kind != .sym_link) continue;
            const p = try arena.dupe(u8, e.path);
            std.mem.replaceScalar(u8, p, '\\', '/');
            try files.append(arena, p);
        }
        std.mem.sort([]const u8, files.items, {}, struct {
            fn lt(_: void, a: []const u8, b: []const u8) bool {
                return std.mem.lessThan(u8, a, b);
            }
        }.lt);
        return .{ .io = io, .arena = arena, .dir = dir, .files = files.items };
    }

    fn get(d: *DiskFs, path: []const u8) Allocator.Error!*File {
        d.mutex.lockUncancelable(d.io);
        defer d.mutex.unlock(d.io);
        if (d.cache.get(path)) |f| {
            while (f.busy) d.done.waitUncancelable(d.io, &d.mutex);
            return f;
        }
        const f = try d.arena.create(File);
        f.* = .{};
        try d.cache.put(d.arena, try d.arena.dupe(u8, path), f);
        d.mutex.unlock(d.io);
        const data = if (y.project.isUrl(path)) d.download(path, f) else d.dir.readFileAlloc(d.io, path, d.arena, .limited(256 * 1024 * 1024)) catch null;
        d.mutex.lockUncancelable(d.io);
        f.data = data;
        f.busy = false;
        d.done.broadcast(d.io);
        return f;
    }

    fn download(d: *DiskFs, url: []const u8, f: *File) ?[]const u8 {
        const client = d.http orelse return null;
        var body: std.Io.Writer.Allocating = .init(d.arena);
        const res = client.fetch(.{ .location = .{ .url = url }, .response_writer = &body.writer }) catch |e| {
            f.warning = std.fmt.allocPrint(d.arena, "warning: cannot download {s}: {s}\n", .{ url, @errorName(e) }) catch null;
            return null;
        };
        if (res.status != .ok) {
            f.warning = std.fmt.allocPrint(d.arena, "warning: cannot download {s}: HTTP {d}\n", .{ url, @intFromEnum(res.status) }) catch null;
            return null;
        }
        return body.written();
    }

    /// Prints the warnings of `files` that were not printed yet. Only the
    /// main thread calls it, in card order, so that each warning comes with
    /// the first card that needs the file.
    pub fn tell(files: []const *File, w: *Io.Writer) Io.Writer.Error!void {
        for (files) |f| {
            if (f.told) continue;
            f.told = true;
            try w.writeAll(f.warning.?);
        }
    }

    /// The folder as one thread sees it: it notes the downloads that failed.
    pub const View = struct {
        disk: *DiskFs,
        failed: std.ArrayList(*File) = .empty,

        pub fn vfs(v: *View) y.project.Vfs {
            return .{ .ctx = v, .readFn = read, .listFn = list };
        }

        fn read(ctx: *anyopaque, path: []const u8) ?[]const u8 {
            const v: *View = @ptrCast(@alignCast(ctx));
            const f = v.disk.get(path) catch return null;
            if (f.warning != null) v.failed.append(v.disk.arena, f) catch {};
            return f.data;
        }

        fn list(ctx: *anyopaque, _: Allocator) Allocator.Error![]const []const u8 {
            const v: *View = @ptrCast(@alignCast(ctx));
            return v.disk.files;
        }

        /// The failed downloads since the last call.
        pub fn takeFailed(v: *View) []const *File {
            defer v.failed = .empty;
            return v.failed.items;
        }
    };

    pub const Failed = []const *File;
};
