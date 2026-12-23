//! Threads that share the work of a large job: the blocks of a sheet's PNG
//! (`raster.Runner`). Several jobs can be given at a time; the threads take
//! the parts of the oldest first, so there are never more than asked for,
//! however many sheets wait. Used by the CLI and the server.

const std = @import("std");
const Runner = @import("yoshida").raster.Runner;
const Io = std.Io;
const Allocator = std.mem.Allocator;

pub const Crew = struct {
    io: Io,
    gpa: Allocator,
    threads: []std.Thread = &.{},
    mutex: Io.Mutex = .init,
    /// There is work, or the end.
    wake: Io.Condition = .init,
    /// A batch is done.
    done: Io.Condition = .init,
    // Guarded by `mutex`:
    first: ?*Batch = null,
    stopping: bool = false,

    const Batch = struct {
        jobs: *anyopaque,
        job: Runner.Job,
        count: usize,
        started: usize = 0,
        finished: usize = 0,
        next: ?*Batch = null,
    };

    /// Starts `n` threads (none for 1: the asking thread does the work). The
    /// value must not move after this.
    pub fn start(c: *Crew, n: usize) void {
        if (n <= 1) return;
        const threads = c.gpa.alloc(std.Thread, n) catch return;
        var made: usize = 0;
        for (threads) |*t| {
            t.* = std.Thread.spawn(.{}, work, .{c}) catch break;
            made += 1;
        }
        if (made == 0) return c.gpa.free(threads);
        c.threads = c.gpa.realloc(threads, made) catch threads[0..made];
    }

    /// Call it when nothing runs any more.
    pub fn deinit(c: *Crew) void {
        if (c.threads.len == 0) return;
        c.mutex.lockUncancelable(c.io);
        c.stopping = true;
        c.mutex.unlock(c.io);
        c.wake.broadcast(c.io);
        for (c.threads) |t| t.join();
        c.gpa.free(c.threads);
    }

    pub fn runner(c: *Crew) Runner {
        return if (c.threads.len == 0) .serial else .{ .ptr = c, .runFn = run };
    }

    fn run(ptr: ?*anyopaque, count: usize, jobs: *anyopaque, job: Runner.Job) void {
        const c: *Crew = @ptrCast(@alignCast(ptr.?));
        if (count <= 1) return Runner.oneByOne(null, count, jobs, job);
        var batch: Batch = .{ .jobs = jobs, .job = job, .count = count };
        c.mutex.lockUncancelable(c.io);
        defer c.mutex.unlock(c.io);
        var last = &c.first;
        while (last.*) |b| last = &b.next;
        last.* = &batch;
        c.wake.broadcast(c.io);
        while (batch.finished < count) c.done.waitUncancelable(c.io, &c.mutex);
    }

    fn work(c: *Crew) void {
        c.mutex.lockUncancelable(c.io);
        defer c.mutex.unlock(c.io);
        while (true) {
            const b = c.first orelse {
                if (c.stopping) return;
                c.wake.waitUncancelable(c.io, &c.mutex);
                continue;
            };
            const i = b.started;
            b.started += 1;
            // The last part is given out: the next batch is up.
            if (b.started == b.count) c.first = b.next;
            c.mutex.unlock(c.io);
            b.job(b.jobs, i);
            c.mutex.lockUncancelable(c.io);
            b.finished += 1;
            if (b.finished == b.count) c.done.broadcast(c.io);
        }
    }
};

test "every part of every job runs once" {
    const Count = struct {
        n: [500]std.atomic.Value(u32) = @splat(.init(0)),

        fn job(ptr: *anyopaque, i: usize) void {
            const s: *@This() = @ptrCast(@alignCast(ptr));
            _ = s.n[i].fetchAdd(1, .monotonic);
        }
        fn give(s: *@This(), r: Runner) void {
            for (0..20) |_| r.runFn(r.ptr, s.n.len, s, job);
        }
    };
    for ([_]usize{ 1, 2, 7 }) |n| {
        var crew: Crew = .{ .io = std.testing.io, .gpa = std.testing.allocator };
        crew.start(n);
        defer crew.deinit();
        var counts: [3]Count = @splat(.{});
        var givers: [3]std.Thread = undefined;
        for (&givers, &counts) |*t, *c| t.* = try std.Thread.spawn(.{}, Count.give, .{ c, crew.runner() });
        for (givers) |t| t.join();
        for (&counts) |*c| for (&c.n) |*v| try std.testing.expectEqual(@as(u32, 20), v.load(.monotonic));
    }
}
