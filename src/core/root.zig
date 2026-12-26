//! yoshida core: loads projects, checks them and renders cards. It does no
//! file or network I/O; every front end (CLI, browser, server) passes files
//! in through a `project.Vfs`.

const std = @import("std");
pub const c = @import("c.zig");
pub const json = @import("json.zig");
pub const diag = @import("diag.zig");
pub const value = @import("value.zig");
pub const expr = @import("expr.zig");
pub const exprprint = @import("exprprint.zig");
pub const exprjson = @import("exprjson.zig");
pub const design = @import("design.zig");
pub const project = @import("project.zig");
pub const lang = @import("lang.zig");
pub const langfit = @import("langfit.zig");
pub const raster = @import("raster.zig");
pub const text = @import("text.zig");
pub const vector = @import("vector.zig");
pub const svg = @import("svg.zig");
pub const svgread = @import("svgread.zig");
pub const render = @import("render.zig");
pub const limits = @import("limits.zig");
pub const api = @import("api.zig");
pub const exprapi = @import("exprapi.zig");
pub const fmt = @import("fmt.zig");
pub const pdf = @import("pdf.zig");
pub const pdf_vector = @import("pdf_vector.zig");
pub const qa = @import("qa.zig");
pub const print = @import("print.zig");
pub const qr = @import("qr.zig");
pub const symbol = @import("symbol.zig");
pub const barcode = @import("barcode.zig");
pub const pdf417 = @import("pdf417.zig");
pub const pathdata = @import("pathdata.zig");
pub const sheetplan = @import("sheetplan.zig");
pub const manifest = @import("manifest.zig");
pub const outname = @import("outname.zig");

pub const version = @import("build_options").version;
/// "dev" for a preview build from the dev branch, empty for a release build.
pub const channel = @import("build_options").channel;
pub const format_version = 1;
pub const default_font = render.default_font_data;

comptime {
    // The C allocator and math shims are exported from c.zig; make sure they
    // are always linked.
    _ = c;
}

test {
    std.testing.refAllDecls(@This());
    _ = @import("builtins/math.zig");
    _ = @import("builtins/text.zig");
    _ = @import("builtins/list.zig");
    _ = @import("builtins/date.zig");
    _ = @import("builtins/color.zig");
    _ = @import("builtins/rand.zig");
}
