//! Makes the results 0, 1, 2, ... on several threads and hands them out in
//! that order, so whoever takes them (one thread) does exactly what it would
//! do with one thread: same files, same messages, same order. Used by the
//! CLI and the server.
//!
//! Results that wait for their turn are kept in memory. How many is bounded
//! by their size: a thread starts the next one only when what is being made
//! and what is waiting, with it, stays below `Limits.bytes`. The result that
//! is asked for next is always started, however large.

const std = @import("std");
const Io = std.Io;
const Allocator = std.mem.Allocator;

pub const Limits = struct {
    /// Threads that make results; 1 makes each one when it is asked for, on
    /// the thread that asks.
    jobs: usize,
    /// Memory for results that are being made or are waiting.
    bytes: u64,
};

/// `Source` makes the results. It has the types `Worker` (what a thread
/// keeps between results) and `Result`, and the functions
///   startWorker(*Source) Worker
///   stopWorker(*Source, *Worker) void
///   make(*Source, *Worker, index: usize) Result    on any thread
///   cost(*Source, index: usize) ?u64               bytes while it is made; null when unknown
///   took(*Source, *const Result) u64               bytes it took to make, a guess for the next ones
///   held(*Source, *const Result) u64               bytes while it waits
///   drop(*Source, *Result) void                    frees one that nobody took
pub fn Ordered(comptime Source: type) type {
    return struct {
        const Self = @This();

        io: Io,
        gpa: Allocator,
        source: *Source,
        count: usize,
        limits: Limits,
        threads: []std.Thread = &.{},
        /// What `threads` is the used part of.
        thread_memory: []std.Thread = &.{},
        /// The worker of the asking thread, when there are no threads.
        own: ?Source.Worker = null,
        mutex: Io.Mutex = .init,
        /// Waited for by the threads (room for another) and by `next` (the
        /// result is there).
        room: Io.Condition = .init,
        ready: Io.Condition = .init,
        // Guarded by `mutex`:
        slots: []?Source.Result = &.{},
        started: usize = 0,
        taken: usize = 0,
        making: usize = 0,
        used: u64 = 0,
        /// The most a result took so far, for costs that are not known.
        largest: u64 = 0,
        stopping: bool = false,

        /// Results 0 to `count` of `source`. Call `start`, then `next` for
        /// every one that is wanted, and `deinit`.
        pub fn init(io: Io, gpa: Allocator, source: *Source, count: usize, limits: Limits) Self {
            return .{ .io = io, .gpa = gpa, .source = source, .count = count, .limits = limits };
        }

        /// Starts the threads. The value must not move after this. Without
        /// memory or threads to spare the results are made one by one.
        pub fn start(s: *Self) void {
            const n = @min(s.limits.jobs, s.count);
            if (n <= 1) return;
            s.slots = s.gpa.alloc(?Source.Result, n * 4) catch return;
            @memset(s.slots, null);
            const threads = s.gpa.alloc(std.Thread, n) catch return;
            var made: usize = 0;
            for (threads) |*t| {
                t.* = std.Thread.spawn(.{}, work, .{s}) catch break;
                made += 1;
            }
            if (made == 0) return s.gpa.free(threads);
            s.thread_memory = threads;
            s.threads = threads[0..made];
        }

        pub fn deinit(s: *Self) void {
            if (s.threads.len > 0) {
                s.mutex.lockUncancelable(s.io);
                s.stopping = true;
                s.mutex.unlock(s.io);
                s.room.broadcast(s.io);
                for (s.threads) |t| t.join();
                s.gpa.free(s.thread_memory);
            }
            for (s.slots) |*slot| if (slot.*) |*r| s.source.drop(r);
            s.gpa.free(s.slots);
            if (s.own) |*w| s.source.stopWorker(w);
        }

        /// The next result; the caller owns it. Call it `count` times at most.
        pub fn next(s: *Self) Source.Result {
            std.debug.assert(s.taken < s.count);
            if (s.threads.len == 0) {
                if (s.own == null) s.own = s.source.startWorker();
                defer s.taken += 1;
                return s.source.make(&s.own.?, s.taken);
            }
            s.mutex.lockUncancelable(s.io);
            defer s.room.broadcast(s.io);
            defer s.mutex.unlock(s.io);
            const slot = &s.slots[s.taken % s.slots.len];
            while (slot.* == null) s.ready.waitUncancelable(s.io, &s.mutex);
            const r = slot.*.?;
            slot.* = null;
            s.used -= s.source.held(&r);
            s.taken += 1;
            return r;
        }

        /// The bytes to set aside for result `started`, or null when it has
        /// to wait.
        fn admit(s: *Self) ?u64 {
            const cost = s.source.cost(s.started);
            const bytes = cost orelse s.largest;
            // The one `next` is waiting for: always.
            if (s.started == s.taken) return bytes;
            if (s.started >= s.taken + s.slots.len) return null;
            // No idea of the size yet: see what the first one takes.
            if (cost == null and s.largest == 0 and s.making > 0) return null;
            return if (s.used + bytes <= s.limits.bytes) bytes else null;
        }

        fn work(s: *Self) void {
            var worker = s.source.startWorker();
            defer s.source.stopWorker(&worker);
            s.mutex.lockUncancelable(s.io);
            defer s.mutex.unlock(s.io);
            while (!s.stopping and s.started < s.count) {
                const cost = s.admit() orelse {
                    s.room.waitUncancelable(s.io, &s.mutex);
                    continue;
                };
                const i = s.started;
                s.started += 1;
                s.making += 1;
                s.used += cost;
                s.mutex.unlock(s.io);
                const r = s.source.make(&worker, i);
                s.mutex.lockUncancelable(s.io);
                const held = s.source.held(&r);
                s.used = s.used - cost + held;
                s.largest = @max(s.largest, s.source.took(&r), 1);
                s.making -= 1;
                s.slots[i % s.slots.len] = r;
                if (i == s.taken) s.ready.signal(s.io);
                // Its real size is known now: there may be room for more.
                s.room.broadcast(s.io);
            }
        }
    };
}

const testing = std.testing;

/// Squares, each held as `size` bytes; counts how many bytes were in use.
const Squares = struct {
    size: u64,
    known: bool = true,
    live: std.atomic.Value(u64) = .init(0),
    peak: std.atomic.Value(u64) = .init(0),
    workers: std.atomic.Value(usize) = .init(0),
    dropped: std.atomic.Value(usize) = .init(0),

    const Worker = struct {};
    const Result = usize;

    fn startWorker(s: *Squares) Worker {
        _ = s.workers.fetchAdd(1, .monotonic);
        return .{};
    }
    fn stopWorker(s: *Squares, _: *Worker) void {
        _ = s.workers.fetchSub(1, .monotonic);
    }
    fn make(s: *Squares, _: *Worker, i: usize) usize {
        const live = s.live.fetchAdd(s.size, .monotonic) + s.size;
        _ = s.peak.fetchMax(live, .monotonic);
        // Later ones are often done first.
        var x: usize = i;
        for (0..(97 - i % 97) * 200) |k| x = x *% 31 +% k;
        std.mem.doNotOptimizeAway(x);
        return i * i;
    }
    fn cost(s: *Squares, _: usize) ?u64 {
        return if (s.known) s.size else null;
    }
    fn took(s: *Squares, _: *const usize) u64 {
        return s.size;
    }
    fn held(s: *Squares, _: *const usize) u64 {
        return s.size;
    }
    fn drop(s: *Squares, _: *usize) void {
        _ = s.dropped.fetchAdd(1, .monotonic);
    }
};

test "results come in order, with one thread or many" {
    for ([_]usize{ 1, 2, 7 }) |jobs| for ([_]usize{ 0, 1, 5, 400 }) |count| {
        var src: Squares = .{ .size = 10 };
        var o = Ordered(Squares).init(testing.io, testing.allocator, &src, count, .{ .jobs = jobs, .bytes = 1000 });
        o.start();
        for (0..count) |i| try testing.expectEqual(i * i, o.next());
        o.deinit();
        try testing.expectEqual(@as(usize, 0), src.workers.load(.monotonic));
    };
}

test "memory bounds how many are made ahead" {
    for ([_]bool{ true, false }) |known| {
        var src: Squares = .{ .size = 100, .known = known };
        var o = Ordered(Squares).init(testing.io, testing.allocator, &src, 200, .{ .jobs = 8, .bytes = 300 });
        o.start();
        defer o.deinit();
        for (0..200) |i| {
            try testing.expectEqual(i * i, o.next());
            _ = src.live.fetchSub(100, .monotonic);
        }
        // 300 waiting or being made, and the one just taken.
        try testing.expect(src.peak.load(.monotonic) <= 400);
    }
}

test "stopping early frees what nobody took" {
    var src: Squares = .{ .size = 1 };
    var o = Ordered(Squares).init(testing.io, testing.allocator, &src, 1000, .{ .jobs = 4, .bytes = 1 << 20 });
    o.start();
    for (0..10) |i| try testing.expectEqual(i * i, o.next());
    o.deinit();
    try testing.expectEqual(@as(usize, 0), src.workers.load(.monotonic));
    try testing.expectEqual(o.started - 10, src.dropped.load(.monotonic));
}
