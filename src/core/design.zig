//! Loads and checks a design file (docs: site/content/docs/designs.md). Every
//! expression is parsed and type-checked here, before anything is drawn.

const std = @import("std");
const json = @import("json.zig");
const diag = @import("diag.zig");
const value = @import("value.zig");
const expr = @import("expr.zig");
const Allocator = std.mem.Allocator;
const Node = json.Node;
const Value = value.Value;
const Type = value.Type;
const LayerKind = expr.LayerKind;
const project = @import("project.zig");
const pathdata = @import("pathdata.zig");
const vector = @import("vector.zig");

/// A compiled number, bool or color field.
pub const Prop = struct {
    node: *expr.Node,
    /// Byte offset of the JSON value, for diagnostics.
    pos: u32,
    axis: expr.Axis = .none,
};

/// A compiled text or path field.
pub const Tmpl = struct {
    t: expr.Template,
    pos: u32,
};

/// What an expression field may contain, for editors: the names it sees and
/// the type it needs. One per expression or template field of the design.
pub const FieldInfo = struct {
    /// Byte offset of the JSON value.
    pos: u32,
    /// The type the field needs; null for any (constants, function bodies,
    /// `repeat.each`, which needs a list).
    want: ?Type,
    template: bool = false,
    scope: expr.Scope,
};

pub const ParamKind = enum { number, integer, text, bool, color, @"enum", image, list };

pub const Param = struct {
    name: []const u8,
    kind: ParamKind,
    ty: Type,
    default: ?Value = null,
    required: bool = false,
    min: ?f64 = null,
    max: ?f64 = null,
    max_length: ?usize = null,
    options: []const []const u8 = &.{},
    item: ?*const value.ItemDef = null,
    label: ?[]const u8 = null,
    note: ?[]const u8 = null,
    /// Editor section the param is shown in; no effect on rendering.
    group: ?[]const u8 = null,
    /// A text param whose values are translated (`translate`, default
    /// true; false for ids, URLs and codes).
    translate: bool = true,
    pos: u32,
};

pub const Anchor = enum {
    @"top-left",
    top,
    @"top-right",
    left,
    center,
    right,
    @"bottom-left",
    bottom,
    @"bottom-right",
    @"baseline-left",
    baseline,
    @"baseline-right",

    /// Horizontal fraction of the box the anchor sits at.
    pub fn fx(a: Anchor) f64 {
        return switch (a) {
            .@"top-left", .left, .@"bottom-left", .@"baseline-left" => 0,
            .top, .center, .bottom, .baseline => 0.5,
            .@"top-right", .right, .@"bottom-right", .@"baseline-right" => 1,
        };
    }

    /// Vertical fraction; baseline anchors are handled by text layout.
    pub fn fy(a: Anchor) f64 {
        return switch (a) {
            .@"top-left", .top, .@"top-right" => 0,
            .left, .center, .right => 0.5,
            .@"bottom-left", .bottom, .@"bottom-right" => 1,
            .@"baseline-left", .baseline, .@"baseline-right" => 0,
        };
    }

    pub fn isBaseline(a: Anchor) bool {
        return a == .@"baseline-left" or a == .baseline or a == .@"baseline-right";
    }
};

/// An enum field: a fixed name, or an expression evaluated per card.
pub fn EnumOrExpr(comptime E: type) type {
    return struct { lit: ?E = null, expr: ?Prop = null };
}

pub const Side = enum { top, bottom, left, right };
pub const Align = enum { left, center, right, justify };
pub const Fit = enum { fill, contain, cover };
/// How a path layer's frame (`view_box`, or the path's bounds) is mapped
/// into its `box`.
pub const PathFit = enum { contain, fill, cover, none };
/// How a path layer decides what is inside its outlines.
pub const FillRule = enum { nonzero, evenodd };
pub const Smoothing = enum { nearest, bilinear };
/// How an image layer mirrors its picture: `x` left to right, `y` top to
/// bottom, `both` (turned half a turn).
pub const Flip = enum { none, x, y, both };
/// Error correction level of a QR code layer.
pub const QrLevel = enum { low, medium, quartile, high };
/// What a barcode layer draws; see `symbol.Format`.
pub const BarcodeFormat = @import("symbol.zig").Format;
/// How a barcode layer treats check digits; see `symbol.Check`.
pub const BarcodeCheck = @import("symbol.zig").Check;
/// How the text of a QR code is cut into segments; see `qr.Mode`.
pub const QrMode = enum { byte, auto, numeric, alphanumeric };
/// Shape of the data modules of a QR code layer.
pub const QrStyle = enum { square, rounded, dots };
/// Shape of the three corner squares (finder patterns) of a QR code layer.
pub const QrEye = enum { square, rounded, circle };
pub const EffectKind = enum { crop, fade, sharpen, detail, edge_enhance, find_edges, blur, shadow };

pub const Effect = struct {
    kind: EffectKind,
    side: Side = .bottom,
    length: ?Prop = null,
    strength: ?Prop = null,
    /// `blur`: the radius; `shadow`: the softness of its edge (canvas pixels).
    radius: ?Prop = null,
    /// `shadow`: offset and color.
    dx: ?Prop = null,
    dy: ?Prop = null,
    color: ?Prop = null,
    pos: u32,
};

pub const Repeat = struct {
    count: ?Prop = null,
    each: ?Prop = null,
    index_name: []const u8 = "i",
    item_name: ?[]const u8 = null,
    /// `columns`: the iterations fill a grid, row by row.
    grid: ?RepeatGrid = null,
};

/// The corner of a repeat grid that iteration 0 sits in.
pub const GridOrigin = enum { @"top-left", @"top-right", @"bottom-left", @"bottom-right" };

/// The tracks of a grid layout's `columns` list: numbers and expressions
/// are widths, "auto" fits the widest child, "<n>fr" shares what is left.
fn gridTracks(l: *Loader, v: *const Node, scope: *const expr.Scope) Allocator.Error![]const Track {
    const hint = "a track is a width, \"auto\" or a share such as \"1fr\"";
    if (v.data.array.len == 0) {
        try l.errHint(1103, v.pos, "layout columns is an empty list", hint);
        return &.{};
    }
    var out: std.ArrayList(Track) = .empty;
    for (v.data.array) |*t| {
        switch (t.data) {
            .number => if (try l.prop(t, .number, scope)) |p| try out.append(l.arena, .{ .fixed = p }),
            .string => |str| {
                if (std.mem.eql(u8, str, "auto")) {
                    try out.append(l.arena, .auto);
                } else if (frShare(str)) |n| {
                    try out.append(l.arena, .{ .fr = n });
                } else if (looksLikeFr(str)) {
                    try l.errHint(1103, t.pos, try std.fmt.allocPrint(l.arena, "'{s}' is not a grid track", .{str}), hint);
                } else if (try l.prop(t, .number, scope)) |p| try out.append(l.arena, .{ .fixed = p });
            },
            else => try l.errHint(1103, t.pos, "a grid track is a number or a string", hint),
        }
    }
    return out.items;
}

/// A string meant as an `fr` share that is not a valid one ("fr", "0fr",
/// "2 fr", "1.2.3fr"), rather than an expression.
fn looksLikeFr(s: []const u8) bool {
    if (!std.mem.endsWith(u8, s, "fr")) return false;
    for (s[0 .. s.len - 2]) |ch| if (!(std.ascii.isDigit(ch) or ch == '.' or ch == ' ' or ch == '-')) return false;
    return true;
}

/// "2fr", "0.5fr": the share; null for anything else.
fn frShare(s: []const u8) ?f64 {
    if (!std.mem.endsWith(u8, s, "fr")) return null;
    const n = s[0 .. s.len - 2];
    if (n.len == 0 or !std.ascii.isDigit(n[0]) or !std.ascii.isDigit(n[n.len - 1])) return null;
    var dots: usize = 0;
    for (n) |ch| {
        if (ch == '.') dots += 1 else if (!std.ascii.isDigit(ch)) return null;
    }
    if (dots > 1) return null;
    const x = std.fmt.parseFloat(f64, n) catch return null;
    return if (x > 0) x else null;
}

/// `repeat.columns` and the fields that go with it. The layer sees `col`
/// and `row` (and `cell` when `cell` is given) per iteration.
pub const RepeatGrid = struct {
    columns: Prop,
    /// Without count or each: the number of rows; with them: the most
    /// rows there are room for.
    rows: ?Prop = null,
    /// `cell`: the size of one cell and the space between cells.
    cell_w: ?Prop = null,
    cell_h: ?Prop = null,
    gap: ?Prop = null,
    row_gap: ?Prop = null,
    origin: GridOrigin = .@"top-left",
    origin_expr: ?Prop = null,
    /// `cell` is given: the layer sees the `cell` name.
    cell: bool = false,
};

/// The fields of the `cell` name of a repeat grid. One shared definition,
/// so every `cell` has the same type.
pub const cell_def: value.ItemDef = .{
    .names = &.{ "x", "y", "w", "h" },
    .types = &.{ .number, .number, .number, .number },
};

pub const Box = struct {
    x: Prop,
    y: Prop,
    /// null means "auto" (image layers only).
    w: ?Prop,
    h: ?Prop,
};

pub const Point = struct { x: Prop, y: Prop };

/// A run of polygon points made from a count or from a list, one point per
/// iteration (`points` entries given as an object).
pub const PointRun = struct {
    count: ?Prop = null,
    each: ?Prop = null,
    index_name: []const u8 = "i",
    item_name: ?[]const u8 = null,
    x: Prop,
    y: Prop,
};

/// One entry of a polygon's `points`: a fixed `[x, y]` or a run.
pub const PointSpec = union(enum) {
    fixed: Point,
    run: PointRun,
};

pub const Arrow = enum { none, start, end, both };

pub const GradientKind = enum { linear, radial, conic };

/// A fill that blends colors across the layer's bounds (`gradient`): a
/// shape's or a text's fill, or a stroke (`stroke.gradient`).
pub const Gradient = struct {
    kind: GradientKind = .linear,
    /// Linear: direction in degrees clockwise, 0 from left to right.
    /// Conic: start direction in degrees clockwise from the top.
    angle: ?Prop = null,
    stops: []const Stop,

    /// A color and where it sits along the gradient (0 to 1); stops
    /// without `at` are spread evenly.
    pub const Stop = struct { color: Prop, at: ?Prop = null };
};

pub const Direction = enum { row, column, grid };

/// One column of a grid layout: a width, the widest child in the column
/// (`auto`), or a share of the width that is left (`<n>fr`).
pub const Track = union(enum) {
    fixed: Prop,
    auto,
    fr: f64,
};
pub const LayoutAlign = enum { start, center, end };

/// A group that places its children one after another (`layout`): along
/// x for a row, along y for a column, `gap` apart, or in the cells of a
/// grid, row by row. The children's own positions are replaced; only their
/// sizes count.
pub const Flow = struct {
    direction: Direction = .row,
    gap: ?Prop = null,
    /// Where the line of children starts (`align` start), is centred
    /// (center) or ends (end), in the group's coordinates. Grid: its
    /// top-left corner.
    x: ?Prop = null,
    y: ?Prop = null,
    /// Along the line: which end of it sits at x (row) or y (column).
    /// Grid: where a child sits across its cell.
    alignment: LayoutAlign = .start,
    alignment_expr: ?Prop = null,
    /// Across the line: which side of every child sits at y (row) or x
    /// (column). Grid: where a child sits down its cell.
    cross: LayoutAlign = .start,
    cross_expr: ?Prop = null,
    /// Grid: the columns as a list of tracks, or (`columns_n`) as a
    /// number of equal columns.
    tracks: []const Track = &.{},
    columns_n: ?Prop = null,
    /// Grid: the width `fr` columns share (`w`).
    width: ?Prop = null,
    /// Grid: space between rows (default: `gap`).
    row_gap: ?Prop = null,

    pub fn fraction(a: LayoutAlign) f64 {
        return switch (a) {
            .start => 0,
            .center => 0.5,
            .end => 1,
        };
    }
};

pub const Stroke = struct {
    color: Prop,
    width: Prop,
    /// Dash pattern: on, off, on, off... in pixels.
    dash: []const Prop = &.{},
    /// Arrowheads on open polygons and the open outlines of a path.
    arrow: Arrow = .none,
    /// Paints the stroke with a gradient instead of `color`.
    gradient: ?Gradient = null,
};

/// Part of an ellipse: degrees clockwise from the top.
pub const Arc = struct {
    start: Prop,
    end: Prop,
    /// true: a slice (closed through the centre); false: only the curve.
    pie: bool = true,
};

pub const ShapeKind = enum { star, polygon, triangle, diamond, arrow, cross, chevron };

/// A polygon drawn from a preset inside `box` instead of from `points`.
pub const Shape = struct {
    kind: ShapeKind,
    /// polygon: number of sides; star: number of points.
    count: ?Prop = null,
    /// star: inner radius as a fraction of the outer one; arrow: shaft
    /// thickness; chevron: thickness; cross: arm thickness.
    inner: ?Prop = null,
};

pub const Layer = struct {
    id: []const u8,
    kind: LayerKind,
    index: usize,
    pos: u32,
    /// Index (in `Design.layers`) of the group this layer belongs to.
    parent: ?usize = null,
    /// Groups: index just past the group's last descendant. Descendants
    /// follow the group directly, in document order.
    end: usize = 0,
    /// Groups: moves every layer inside by (x, y); coordinates inside the
    /// group are relative to this origin.
    translate: ?Point = null,
    /// Groups: places the children in a row or column.
    flow: ?Flow = null,
    /// Groups: the component file the layers inside come from.
    include: ?[]const u8 = null,
    /// Include groups: the values of the component's params, which the
    /// layers inside see as names.
    args: []const Arg = &.{},
    /// Text: layers with the same name use the smallest auto-shrunk size
    /// of all of them (and of all their iterations).
    shrink_group: ?[]const u8 = null,
    /// Text: `<b>`, `<i>` and `{icon:name}` in the text are markup.
    markup: bool = false,
    /// Text: the whole text is bold or italic (per card). With markup these
    /// are the base style the tags add to.
    bold: ?Prop = null,
    italic: ?Prop = null,
    /// Text with markup, `bold` or `italic`: fonts for bold, italic and bold
    /// italic runs.
    font_bold: ?[]const u8 = null,
    font_italic: ?[]const u8 = null,
    font_bold_italic: ?[]const u8 = null,
    /// Text with markup: icon height in font sizes (default 1).
    icon_scale: ?Prop = null,
    visible: ?Prop = null,
    opacity: ?Prop = null,
    /// Degrees clockwise around the anchor point (polygons: their centre).
    rotate: ?Prop = null,
    anchor: Anchor = .@"top-left",
    /// `anchor` given as an expression (evaluated per card); `anchor` is
    /// then the default until it is evaluated.
    anchor_expr: ?Prop = null,
    repeat: ?Repeat = null,
    effects: []const Effect = &.{},
    /// Every layer and group: the id of a rect, ellipse, polygon or path layer
    /// whose shape clips this layer; nothing outside the shape is drawn
    /// [1116, 3002, 3005]. `clip_pos` is where the id is written.
    clip_to: ?[]const u8 = null,
    clip_pos: u32 = 0,
    /// Index of `clip_to` in `Design.layers`, set once every layer is compiled.
    clip_layer: ?usize = null,
    // rect, ellipse, image; path (optional)
    box: ?Box = null,
    // rect, ellipse, polygon
    fill: ?Prop = null,
    stroke: ?Stroke = null,
    // rect, ellipse, polygon; text (replaces `color`)
    gradient: ?Gradient = null,
    // rect; image (clips the image to a rounded box)
    radius: ?Prop = null,
    // image: clips the image to this polygon
    clip: []const Point = &.{},
    // ellipse
    arc: ?Arc = null,
    // polygon
    points: []const PointSpec = &.{},
    closed: bool = true,
    shape: ?Shape = null,
    // text
    text: ?Tmpl = null,
    at: ?Point = null,
    font: []const u8 = "default",
    size: ?Prop = null,
    color: ?Prop = null,
    alignment: Align = .left,
    align_expr: ?Prop = null,
    wrap: ?Prop = null,
    line_spacing: ?Prop = null,
    max_lines: ?Prop = null,
    /// Auto-shrink: the size is reduced (down to `min_size`) until the
    /// block fits these limits.
    max_width: ?Prop = null,
    max_height: ?Prop = null,
    min_size: ?Prop = null,
    /// Squeeze sideways: the narrowest horizontal scale (0 to 1) the glyphs
    /// may get so a line fits `max_width`, tried before the size shrinks.
    min_squeeze: ?Prop = null,
    /// Letter spacing in ems, added between code points (may be negative).
    tracking: ?Prop = null,
    // qr and barcode (also use text, color, fill and box)
    margin: ?Prop = null,
    // barcode only; `font`, `size` and `align` shape its label
    format: BarcodeFormat = .qr,
    format_expr: ?Prop = null,
    check: BarcodeCheck = .auto,
    check_expr: ?Prop = null,
    /// QR text segments; null means the default (`byte` for a qr layer,
    /// `auto` for a barcode layer).
    qr_mode: ?QrMode = null,
    qr_mode_expr: ?Prop = null,
    /// Aztec: the least share of check words in percent.
    ecc: ?Prop = null,
    label: ?Prop = null,
    label_text: ?Tmpl = null,
    label_color: ?Prop = null,
    label_gap: ?Prop = null,
    qr_level: QrLevel = .medium,
    qr_style: QrStyle = .square,
    qr_eye: QrEye = .square,
    qr_level_expr: ?Prop = null,
    qr_style_expr: ?Prop = null,
    qr_eye_expr: ?Prop = null,
    eye_color: ?Prop = null,
    logo: ?Prop = null,
    /// Picture drawn in the cleared middle (a path template, like `src`).
    logo_src: ?Tmpl = null,
    // image
    src: ?Tmpl = null,
    fit: Fit = .fill,
    fit_expr: ?Prop = null,
    smoothing: Smoothing = .bilinear,
    smoothing_expr: ?Prop = null,
    /// The part of the picture drawn (`source`): x, y, w, h in the
    /// picture's own pixels; null for the whole picture.
    source: ?[4]Prop = null,
    flip: Flip = .none,
    flip_expr: ?Prop = null,
    /// A missing file hides the layer instead of being an error.
    optional: bool = false,
    /// Image: replaces the colours of the picture (an SVG's `currentColor`
    /// only), by `tint_strength` (0 to 1, default 1).
    tint: ?Prop = null,
    tint_strength: ?Prop = null,
    // path
    /// SVG path data, with `{expr}` holes.
    d: ?Tmpl = null,
    /// `d` read when the design loads (it has no holes).
    d_path: ?vector.Path = null,
    /// With a box: how the frame is mapped into it.
    path_fit: PathFit = .contain,
    path_fit_expr: ?Prop = null,
    /// Inside or outside: the nonzero or the even-odd rule.
    fill_rule: FillRule = .nonzero,
    fill_rule_expr: ?Prop = null,
    /// With a box: the frame (x, y, w, h) in path coordinates; default the
    /// path's own bounds.
    view_box: ?[4]Prop = null,
};

/// A named value shared by every layer (`consts`), evaluated once per card.
pub const Const = struct {
    name: []const u8,
    prop: Prop,
    /// A list constant: its value (`prop` is not used).
    value: ?Value = null,
    /// The expression reads a layer, so its value is worked out at each use
    /// (the layer's bounds can differ between uses).
    reads_layers: bool = false,
};

/// A named formula with arguments (`functions`).
pub const Function = struct {
    name: []const u8,
    args: []const expr.Symbol,
    body: *expr.Node,
    ret: Type,
    pos: u32,
};

pub const Font = struct {
    name: []const u8,
    path: []const u8,
    pos: u32,
};

/// An icon for `{icon:name}` in text with markup.
pub const Icon = struct {
    name: []const u8,
    path: []const u8,
    pos: u32,
};

/// A component file a group takes its layers from (`include`). Its nodes'
/// positions are moved past the design's text and the parts before it, so
/// that every position in a design names one place in one file.
pub const Part = struct {
    file: []const u8,
    text: []const u8,
    root: Node,
    base: u32,
    /// Components: the params the including group passes with `args`.
    params: []const Param = &.{},
    param_syms: []const expr.Symbol = &.{},
    /// `params` were read (once, the first time the file is included).
    params_loaded: bool = false,
    /// Read ahead of the layers (`scanIncludes`); its top-level fields are
    /// checked when the layers include it, and `pending` reported then.
    checked: bool = true,
    pending: []const diag.Diagnostic = &.{},
};

/// A value an include group gives one of the component's params (`args`):
/// an expression evaluated where the group is, or a fixed value (a list
/// literal, or the param's default when the arg is left out).
pub const Arg = struct {
    name: []const u8,
    param: *const Param,
    prop: ?Prop = null,
    literal: ?Value = null,
    pos: u32,
};

/// A position in a design, in the file it is in.
pub const Located = struct {
    file: []const u8,
    text: []const u8,
    /// The root of that file, with positions as in the design.
    root: *const Node,
    /// The position in `text`.
    local: u32,
};

pub const Design = struct {
    file: []const u8,
    source: []const u8,
    root: Node,
    /// Component files included by groups.
    parts: []const Part = &.{},
    name: []const u8 = "",
    canvas_w: ?Prop = null,
    canvas_h: ?Prop = null,
    background: ?Prop = null,
    /// Print resolution, written to PNG and PDF files.
    dpi: ?Prop = null,
    /// Bleed in pixels on every side; the trim line is this far inside.
    bleed: ?Prop = null,
    fonts: []const Font = &.{},
    /// `icons`: named icon files, or a path with `*` for the name.
    icons: []const Icon = &.{},
    icon_pattern: ?[]const u8 = null,
    icons_pos: u32 = 0,
    params: []const Param = &.{},
    layers: []const Layer = &.{},
    /// Layer id to its first index in `layers`, filled when the design is
    /// loaded; `findLayer` scans `layers` when it is empty.
    layer_index: std.StringHashMapUnmanaged(u32) = .empty,
    symbols: []const expr.Symbol = &.{},
    consts: []const Const = &.{},
    const_symbols: []const expr.Symbol = &.{},
    functions: []const Function = &.{},
    fn_sigs: []const expr.FnSig = &.{},
    /// Every expression and template field (see `FieldInfo`).
    fields: []const FieldInfo = &.{},
    /// False when loading found errors; such a design is never rendered.
    ok: bool = false,
    /// A component shown on its own (`LoadOptions.preview_component`): its
    /// index in `parts`. The design is then one group that includes it.
    preview_part: ?usize = null,

    pub fn findParam(d: *const Design, name: []const u8) ?usize {
        for (d.params, 0..) |p, i| if (std.mem.eql(u8, p.name, name)) return i;
        return null;
    }

    pub fn findLayer(d: *const Design, id: []const u8) ?usize {
        if (d.layer_index.count() > 0) return if (d.layer_index.get(id)) |i| i else null;
        for (d.layers, 0..) |l, i| if (std.mem.eql(u8, l.id, id)) return i;
        return null;
    }

    /// Fills `layer_index`; the first layer with an id wins, as in a scan.
    fn indexLayers(d: *Design, arena: Allocator) Allocator.Error!void {
        try d.layer_index.ensureTotalCapacity(arena, @intCast(d.layers.len));
        for (d.layers, 0..) |l, i| {
            const gop = d.layer_index.getOrPutAssumeCapacity(l.id);
            if (!gop.found_existing) gop.value_ptr.* = @intCast(i);
        }
    }

    /// The file of icon `name`, or null when the design has no such icon.
    pub fn iconPath(d: *const Design, arena: Allocator, name: []const u8) Allocator.Error!?[]const u8 {
        for (d.icons) |ic| if (std.mem.eql(u8, ic.name, name)) return ic.path;
        const pat = d.icon_pattern orelse return null;
        return try std.mem.replaceOwned(u8, arena, pat, "*", name);
    }

    pub fn findFont(d: *const Design, name: []const u8) ?*const Font {
        for (d.fonts) |*f| if (std.mem.eql(u8, f.name, name)) return f;
        return null;
    }

    pub fn pathAt(d: *const Design, arena: Allocator, pos: u32) []const u8 {
        const loc = d.locate(pos);
        return json.pointerTo(arena, loc.root, pos) catch "";
    }

    /// The file a position is in: the design or one of its components.
    pub fn locate(d: *const Design, pos: u32) Located {
        var i = d.parts.len;
        while (i > 0) {
            i -= 1;
            const p = &d.parts[i];
            if (pos >= p.base) return .{ .file = p.file, .text = p.text, .root = &p.root, .local = pos - p.base };
        }
        return .{ .file = d.file, .text = d.source, .root = &d.root, .local = pos };
    }

    /// The expression field at a JSON value offset.
    pub fn fieldAt(d: *const Design, pos: u32) ?*const FieldInfo {
        for (d.fields) |*f| if (f.pos == pos) return f;
        return null;
    }
};

// ------------------------------------------------------------------ loader

const Loader = struct {
    arena: Allocator,
    diags: *diag.List,
    src: diag.Source,
    root: *const Node,
    design: *Design,
    /// Reads component files; null when the design is loaded on its own.
    vfs: ?project.Vfs = null,
    parts: std.ArrayList(Part) = .empty,
    /// Component files being flattened (include cycles).
    including: std.ArrayList([]const u8) = .empty,
    errors: usize = 0,
    /// Set while compiling `repeat.count`: a list there counts its items.
    list_counts: bool = false,
    fields: std.ArrayList(FieldInfo) = .empty,
    /// Positions in `fields`, and the last copies of the scope lists (see `note`).
    field_seen: std.AutoHashMapUnmanaged(u32, void) = .empty,
    kept: struct {
        locals: []const expr.Symbol = &.{},
        consts: []const expr.Symbol = &.{},
        functions: []const expr.FnSig = &.{},
        rgroups: []const usize = &.{},
    } = .{},
    /// Constants compiled once the layers are known (see `loadConsts`).
    late_consts: []const json.Node.Field = &.{},

    /// Remembers the scope of an expression field (see `FieldInfo`). The
    /// first note for a position wins.
    fn note(l: *Loader, pos: u32, want: ?Type, is_template: bool, scope: *const expr.Scope) Allocator.Error!void {
        const seen = try l.field_seen.getOrPut(l.arena, pos);
        if (seen.found_existing) return;
        var sc = scope.*;
        // The lists may still grow while the design loads: keep a copy. The
        // next field usually has the same lists, so a copy is shared.
        sc.locals = try l.keepCopy(expr.Symbol, &l.kept.locals, scope.locals);
        sc.consts = try l.keepCopy(expr.Symbol, &l.kept.consts, scope.consts);
        sc.functions = try l.keepCopy(expr.FnSig, &l.kept.functions, scope.functions);
        sc.rgroups = try l.keepCopy(usize, &l.kept.rgroups, scope.rgroups);
        try l.fields.append(l.arena, .{ .pos = pos, .want = want, .template = is_template, .scope = sc });
    }

    /// A copy of `items`, or the previous copy when it holds the same.
    fn keepCopy(l: *Loader, comptime T: type, last: *[]const T, items: []const T) Allocator.Error![]const T {
        if (last.*.len == items.len) {
            var same = true;
            for (last.*, items) |a, b| if (!std.meta.eql(a, b)) {
                same = false;
                break;
            };
            if (same) return last.*;
        }
        last.* = try l.arena.dupe(T, items);
        return last.*;
    }

    fn report(l: *Loader, sev: diag.Severity, code: u16, pos: u32, msg: []const u8, hint: ?[]const u8) Allocator.Error!void {
        if (sev == .err) l.errors += 1;
        const loc = l.locate(pos);
        const path = try json.pointerTo(l.arena, loc.root, pos);
        try l.diags.at(sev, code, .{ .file = loc.file, .text = loc.text }, loc.local, path, msg, hint);
    }

    fn locate(l: *const Loader, pos: u32) Located {
        var d = l.design.*;
        d.parts = l.parts.items;
        return d.locate(pos);
    }

    fn err(l: *Loader, code: u16, pos: u32, comptime f: []const u8, args: anytype) Allocator.Error!void {
        try l.report(.err, code, pos, try std.fmt.allocPrint(l.arena, f, args), null);
    }

    fn errHint(l: *Loader, code: u16, pos: u32, msg: []const u8, hint: ?[]const u8) Allocator.Error!void {
        try l.report(.err, code, pos, msg, hint);
    }

    fn exprProblem(l: *Loader, pos: u32, p: expr.Problem) Allocator.Error!void {
        l.errors += 1;
        const loc = l.locate(pos);
        const path = try json.pointerTo(l.arena, loc.root, pos);
        const lc = json.lineCol(loc.text, loc.local);
        try l.diags.add(.{
            .severity = .err,
            .code = p.code,
            .file = loc.file,
            .path = path,
            .line = lc.line,
            .col = lc.col,
            .span_start = p.start,
            .span_end = p.end,
            .message = p.message,
            .hint = p.hint,
        });
    }

    /// Reports keys of `obj` not in `allowed` [1101].
    fn checkFields(l: *Loader, obj: *const Node, allowed: []const []const u8, what: []const u8) Allocator.Error!void {
        for (obj.data.object) |f| {
            var known = false;
            for (allowed) |a| {
                if (std.mem.eql(u8, a, f.key)) known = true;
            }
            if (!known) {
                try l.errHint(1101, f.key_pos, try std.fmt.allocPrint(l.arena, "unknown field '{s}' in {s}", .{ f.key, what }), diag.suggest(l.arena, f.key, allowed));
            }
        }
    }

    fn expectObject(l: *Loader, n: *const Node, what: []const u8) Allocator.Error!bool {
        if (n.data == .object) return true;
        try l.err(1103, n.pos, "{s} must be an object, found {s}", .{ what, n.kindName() });
        return false;
    }

    fn literalString(l: *Loader, n: *const Node, what: []const u8) Allocator.Error!?[]const u8 {
        if (n.data == .string) return n.data.string;
        try l.err(1103, n.pos, "{s} must be a string, found {s}", .{ what, n.kindName() });
        return null;
    }

    fn enumField(l: *Loader, comptime E: type, n: *const Node, what: []const u8) Allocator.Error!?E {
        const s = (try l.literalString(n, what)) orelse return null;
        if (std.meta.stringToEnum(E, s)) |e| return e;
        const names = comptime blk: {
            const fields = @typeInfo(E).@"enum".fields;
            var out: [fields.len][]const u8 = undefined;
            for (fields, 0..) |f, i| out[i] = f.name;
            break :blk out;
        };
        const all = try std.mem.join(l.arena, ", ", &names);
        try l.errHint(1103, n.pos, try std.fmt.allocPrint(l.arena, "'{s}' is not a valid {s}; expected one of {s}", .{ s, what, all }), diag.suggest(l.arena, s, &names));
        return null;
    }

    /// An enum field that may also be an expression giving one of the
    /// names: a string that is one of the names is that name; a bare word
    /// that is not a name in scope is reported as a misspelt option;
    /// anything else is compiled as a text expression, checked per card.
    fn enumOrExpr(l: *Loader, comptime E: type, n: *const Node, what: []const u8, scope: *const expr.Scope) Allocator.Error!EnumOrExpr(E) {
        if (n.data == .string) {
            const s = n.data.string;
            if (std.meta.stringToEnum(E, s)) |e| return .{ .lit = e };
            const word = s.len > 0 and for (s) |ch| {
                if (!(std.ascii.isAlphanumeric(ch) or ch == '-' or ch == '_')) break false;
            } else true;
            if (!word or (expr.isIdent(s) and scope.knows(s))) return .{ .expr = try l.prop(n, .text, scope) };
        }
        return .{ .lit = try l.enumField(E, n, what) };
    }

    /// Compiles a number, bool or color field.
    fn prop(l: *Loader, n: *const Node, want: Type, scope: *const expr.Scope) Allocator.Error!?Prop {
        try l.note(n.pos, want, false, scope);
        var problem: ?expr.Problem = null;
        switch (n.data) {
            .number => |x| {
                if (want != .number) {
                    try l.err(1103, n.pos, "expected a {s}, found a number", .{want.name()});
                    return null;
                }
                const node = try l.arena.create(expr.Node);
                node.* = .{ .start = 0, .end = 0, .data = .{ .number = x } };
                return .{ .node = node, .pos = n.pos, .axis = scope.axis };
            },
            .bool => |b| {
                if (want != .bool) {
                    try l.err(1103, n.pos, "expected a {s}, found a bool", .{want.name()});
                    return null;
                }
                const node = try l.arena.create(expr.Node);
                node.* = .{ .start = 0, .end = 0, .ty = .bool, .data = .{ .boolean = b } };
                return .{ .node = node, .pos = n.pos };
            },
            .string => |s| {
                const node = expr.parse(l.arena, s, 0, &problem) catch |e| switch (e) {
                    error.OutOfMemory => return error.OutOfMemory,
                    error.Invalid => {
                        try l.exprProblem(n.pos, problem.?);
                        return null;
                    },
                };
                var c: expr.Checker = .{ .scope = scope, .problem = &problem };
                const t = c.check(node) catch |e| switch (e) {
                    error.OutOfMemory => return error.OutOfMemory,
                    error.Invalid => {
                        try l.exprProblem(n.pos, problem.?);
                        return null;
                    },
                };
                if (want == .number and t == .list and l.list_counts) {
                    const args = try l.arena.alloc(*expr.Node, 1);
                    args[0] = node;
                    const len = try l.arena.create(expr.Node);
                    len.* = .{ .start = node.start, .end = node.end, .ty = .number, .data = .{ .call = .{ .func = .len, .args = args } } };
                    return .{ .node = len, .pos = n.pos, .axis = scope.axis };
                }
                if (!t.eql(want)) {
                    try l.exprProblem(n.pos, .{
                        .code = 3003,
                        .start = node.start,
                        .end = node.end,
                        .message = try std.fmt.allocPrint(l.arena, "expected a {s}, the expression gives a {s}", .{ want.name(), t.name() }),
                    });
                    return null;
                }
                return .{ .node = node, .pos = n.pos, .axis = scope.axis };
            },
            else => {
                try l.err(1103, n.pos, "expected a {s} or an expression string, found {s}", .{ want.name(), n.kindName() });
                return null;
            },
        }
    }

    fn template(l: *Loader, n: *const Node, scope: *const expr.Scope) Allocator.Error!?Tmpl {
        try l.note(n.pos, .text, true, scope);
        const s = switch (n.data) {
            .string => |s| s,
            else => {
                try l.err(1103, n.pos, "expected text, found {s}", .{n.kindName()});
                return null;
            },
        };
        var problem: ?expr.Problem = null;
        const t = expr.parseTemplate(l.arena, s, &problem) catch |e| switch (e) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Invalid => {
                try l.exprProblem(n.pos, problem.?);
                return null;
            },
        };
        expr.checkTemplate(t, scope, &problem) catch |e| switch (e) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Invalid => {
                try l.exprProblem(n.pos, problem.?);
                return null;
            },
        };
        return .{ .t = t, .pos = n.pos };
    }

    /// An expression that must give a list (`repeat.each`, a point run's
    /// `each`): its compiled form and the item layout. Problems are reported.
    fn listSource(l: *Loader, v: *const Node, what: []const u8, scope: *const expr.Scope) Allocator.Error!?struct { prop: Prop, def: *const value.ItemDef } {
        const arena = l.arena;
        try l.note(v.pos, null, false, scope);
        var problem: ?expr.Problem = null;
        if (v.data != .string) {
            try l.err(1103, v.pos, "{s} must be an expression giving a list", .{what});
            return null;
        }
        const node = expr.parse(arena, v.data.string, 0, &problem) catch |e| switch (e) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Invalid => {
                try l.exprProblem(v.pos, problem.?);
                return null;
            },
        };
        var c: expr.Checker = .{ .scope = scope, .problem = &problem };
        const t = c.check(node) catch |e| switch (e) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Invalid => {
                try l.exprProblem(v.pos, problem.?);
                return null;
            },
        };
        if (t != .list) {
            try l.exprProblem(v.pos, .{ .code = 3003, .start = node.start, .end = node.end, .message = try std.fmt.allocPrint(arena, "{s} needs a list, got a {s}", .{ what, t.name() }) });
            return null;
        }
        return .{ .prop = .{ .node = node, .pos = v.pos }, .def = t.list };
    }

    /// A `points` entry given as an object: `count` or `each` makes one
    /// point per iteration from `x` and `y`, which see `index` (default `i`)
    /// and, with `each`, `item`.
    fn pointRun(l: *Loader, rn: *const Node, scope: *const expr.Scope) Allocator.Error!?PointRun {
        const arena = l.arena;
        try l.checkFields(rn, &.{ "count", "each", "index", "item", "x", "y" }, "points");
        const has_count = rn.get("count") != null;
        const has_each = rn.get("each") != null;
        if (has_count == has_each) {
            try l.err(1111, rn.pos, "a point run needs exactly one of \"count\" and \"each\"", .{});
            return null;
        }
        var run: PointRun = .{ .x = undefined, .y = undefined };
        var failed = false;
        var extra: std.ArrayList(expr.Symbol) = .empty;
        if (rn.get("index")) |v| {
            if (try l.literalString(v, "points.index")) |s| {
                if (expr.isIdent(s) and !expr.isReserved(s)) run.index_name = s else {
                    try l.err(1103, v.pos, "'{s}' is not a valid loop name", .{s});
                    failed = true;
                }
            } else failed = true;
        }
        try extra.append(arena, .{ .name = run.index_name, .ty = .number });
        if (rn.get("count")) |v| {
            l.list_counts = true;
            defer l.list_counts = false;
            if (try l.prop(v, .number, scope)) |p| run.count = p else failed = true;
        }
        if (rn.get("each")) |v| {
            if (try l.listSource(v, "points.each", scope)) |src| {
                run.each = src.prop;
                if (rn.get("item")) |itn| {
                    if (try l.literalString(itn, "points.item")) |s| {
                        if (expr.isIdent(s) and !expr.isReserved(s)) {
                            run.item_name = s;
                            try extra.append(arena, .{ .name = s, .ty = src.def.itemType() });
                        } else {
                            try l.err(1103, itn.pos, "'{s}' is not a valid loop name", .{s});
                            failed = true;
                        }
                    } else failed = true;
                }
            } else failed = true;
        } else if (rn.get("item")) |itn| try l.err(1101, itn.pos, "points.item only applies with \"each\"", .{});
        const xn = rn.get("x");
        const yn = rn.get("y");
        if (xn == null) try l.err(1102, rn.pos, "a point run needs \"x\"", .{});
        if (yn == null) try l.err(1102, rn.pos, "a point run needs \"y\"", .{});
        if (xn == null or yn == null or failed) return null;
        var inner = scope.*;
        inner.locals = try std.mem.concat(arena, expr.Symbol, &.{ scope.locals, extra.items });
        const sx = Loader.withAxis(&inner, .x);
        const sy = Loader.withAxis(&inner, .y);
        const px = try l.prop(xn.?, .number, &sx);
        const py = try l.prop(yn.?, .number, &sy);
        if (px == null or py == null) return null;
        run.x = px.?;
        run.y = py.?;
        return run;
    }

    fn withAxis(scope: *const expr.Scope, axis: expr.Axis) expr.Scope {
        var s = scope.*;
        s.axis = axis;
        return s;
    }
};

const top_fields = [_][]const u8{ "$schema", "format", "name", "note", "canvas", "fonts", "icons", "import", "params", "consts", "functions", "layers" };
const param_fields = [_][]const u8{ "type", "default", "required", "label", "note", "min", "max", "max_length", "options", "item", "group", "translate" };
const common_fields = [_][]const u8{ "id", "type", "note", "tag", "visible", "opacity", "rotate", "anchor", "repeat", "extends", "effects", "clip_to" };

fn kindFields(kind: LayerKind) []const []const u8 {
    return switch (kind) {
        .rect => &.{ "box", "fill", "radius", "stroke", "gradient" },
        .ellipse => &.{ "box", "fill", "stroke", "arc", "gradient" },
        .polygon => &.{ "points", "closed", "fill", "stroke", "shape", "box", "gradient" },
        .text => &.{ "text", "at", "font", "size", "color", "align", "wrap", "line_spacing", "max_lines", "max_width", "max_height", "min_size", "min_squeeze", "tracking", "stroke", "gradient", "shrink_group", "markup", "bold", "italic", "font_bold", "font_italic", "font_bold_italic", "icon_scale" },
        .image => &.{ "src", "box", "fit", "smoothing", "optional", "radius", "clip", "tint", "tint_strength", "source", "flip" },
        .qr => &.{ "text", "box", "color", "fill", "margin", "level", "mode", "style", "eye", "eye_color", "logo", "logo_src" },
        .barcode => &.{ "format", "text", "box", "color", "fill", "margin", "check", "label", "label_text", "label_color", "label_gap", "font", "size", "align", "level", "mode", "ecc", "style", "eye", "eye_color", "logo", "logo_src" },
        .group => &.{"layers"},
        .path => &.{ "d", "box", "fit", "view_box", "fill", "fill_rule", "stroke", "gradient" },
    };
}

/// Fields a barcode format does not read, for the warning [1115].
fn barcodeIgnores(format: BarcodeFormat, key: []const u8) bool {
    const eq = std.mem.eql;
    const qr_only = [_][]const u8{ "level", "mode", "eye", "eye_color", "logo", "logo_src" };
    const linear_only = [_][]const u8{ "label", "label_text", "label_color", "label_gap", "font", "size", "align" };
    const checked = [_][]const u8{"check"};
    if (eq(u8, key, "ecc") and format != .aztec and format != .pdf417) return true;
    if (format != .qr) for (qr_only) |k| if (eq(u8, k, key)) return true;
    if (!format.isLinear()) {
        for (linear_only) |k| if (eq(u8, k, key)) return true;
        for (checked) |k| if (eq(u8, k, key)) return true;
        if (eq(u8, key, "style") and format == .pdf417) return true;
    } else {
        if (eq(u8, key, "style")) return true;
        switch (format) {
            .code128, .codabar, .code93 => if (eq(u8, key, "check")) return true,
            else => {},
        }
    }
    return false;
}

fn warnIgnoredBarcodeFields(l: *Loader, m: *const Node, format: BarcodeFormat, id: []const u8) Allocator.Error!void {
    for (m.data.object) |f| {
        if (!barcodeIgnores(format, f.key)) continue;
        try l.report(.warning, 1115, f.key_pos, try std.fmt.allocPrint(l.arena, "'{s}' has no effect on a {s} barcode (layer '{s}')", .{ f.key, @tagName(format), id }), "remove it or pick a format that uses it; the format's page in the docs lists its fields");
    }
}

/// Checks `format` [1104, 1105]. Shared by every file type.
pub fn checkFormat(root: *const Node, diags: *diag.List, src: diag.Source) Allocator.Error!bool {
    const f = root.get("format") orelse {
        try diags.at(.err, 1104, src, root.pos, "", "\"format\" is missing", "add \"format\": 1");
        return false;
    };
    if (f.data != .number or f.data.number != 1) {
        try diags.at(.err, 1105, src, f.pos, "/format", "unsupported format version", "this version of yoshida reads \"format\": 1");
        return false;
    }
    return true;
}

/// Parses a JSON file and reports syntax errors [1001]. Returns null on error.
pub fn parseJson(arena: Allocator, diags: *diag.List, src: diag.Source) Allocator.Error!?Node {
    switch (try json.parse(arena, src.text)) {
        .ok => |n| {
            if (n.data != .object) {
                try diags.at(.err, 1103, src, n.pos, "", "the file must contain a JSON object", null);
                return null;
            }
            return n;
        },
        .err => |e| {
            try diags.at(.err, 1001, src, e.pos, "", e.message, null);
            return null;
        },
    }
}

pub const Converted = union(enum) { ok: Value, bad: []const u8 };

/// Converts a JSON literal to a param value, or returns a reason it does not fit.
pub fn convertJson(arena: Allocator, p: *const Param, n: *const Node) Allocator.Error!Converted {
    const Ret = Converted;
    switch (p.kind) {
        .number, .integer => {
            if (n.data != .number) return Ret{ .bad = try std.fmt.allocPrint(arena, "expected a number, found {s}", .{n.kindName()}) };
            const x = n.data.number;
            if (p.kind == .integer and x != @trunc(x)) return Ret{ .bad = "expected a whole number" };
            return Ret{ .ok = .{ .number = x } };
        },
        .bool => {
            if (n.data != .bool) return Ret{ .bad = try std.fmt.allocPrint(arena, "expected true or false, found {s}", .{n.kindName()}) };
            return Ret{ .ok = .{ .bool = n.data.bool } };
        },
        .text, .image, .@"enum" => {
            if (n.data != .string) return Ret{ .bad = try std.fmt.allocPrint(arena, "expected a string, found {s}", .{n.kindName()}) };
            return convertText(arena, p, n.data.string);
        },
        .color => {
            if (n.data != .string) return Ret{ .bad = "expected a color string like \"#RRGGBB\"" };
            return convertText(arena, p, n.data.string);
        },
        .list => {
            const def = p.item.?;
            if (n.data == .object) {
                // Changes to single items of the default list: {"11": {"kind": "safe"}}.
                const base = if (p.default) |dv| dv.list else return Ret{ .bad = "a list given as an object changes items of the default list, but this param has no default" };
                const items = try arena.dupe([]const Value, base);
                for (n.data.object) |f| {
                    const i = std.fmt.parseInt(usize, f.key, 10) catch return Ret{ .bad = try std.fmt.allocPrint(arena, "'{s}' is not an item position; use 0, 1, 2, ...", .{f.key}) };
                    if (i >= items.len) return Ret{ .bad = try std.fmt.allocPrint(arena, "item {d} does not exist; the default list has {d} item(s)", .{ i, items.len }) };
                    if (f.value.data != .object) return Ret{ .bad = try std.fmt.allocPrint(arena, "item {d} must be an object", .{i}) };
                    const vals = try arena.dupe(Value, items[i]);
                    if (try setItemFields(arena, def, vals, &f.value, i)) |msg| return Ret{ .bad = msg };
                    items[i] = vals;
                }
                return Ret{ .ok = .{ .list = items } };
            }
            if (n.data != .array) return Ret{ .bad = try std.fmt.allocPrint(arena, "expected an array (or an object that changes items of the default), found {s}", .{n.kindName()}) };
            const items = try arena.alloc([]const Value, n.data.array.len);
            for (n.data.array, 0..) |*it, i| {
                if (it.data != .object) return Ret{ .bad = try std.fmt.allocPrint(arena, "item {d} must be an object", .{i}) };
                const vals = try arena.alloc(Value, def.names.len);
                for (vals, 0..) |*v, j| v.* = def.defaultOf(j);
                if (try setItemFields(arena, def, vals, it, i)) |msg| return Ret{ .bad = msg };
                items[i] = vals;
            }
            return Ret{ .ok = .{ .list = items } };
        },
    }
}

/// Sets the fields an item object gives. Returns a message when one does not fit.
fn setItemFields(arena: Allocator, def: *const value.ItemDef, vals: []Value, it: *const Node, i: usize) Allocator.Error!?[]const u8 {
    for (it.data.object) |f| {
        const j = def.find(f.key) orelse return try std.fmt.allocPrint(arena, "item {d} has unknown field '{s}'", .{ i, f.key });
        if (try itemFieldValue(arena, def, j, &f.value)) |v| {
            vals[j] = v;
        } else {
            const opts = def.optionsOf(j);
            if (opts.len > 0 and f.value.data == .string) {
                const all = try std.mem.join(arena, ", ", opts);
                return try std.fmt.allocPrint(arena, "item {d} field '{s}': '{s}' is not one of {s}", .{ i, f.key, f.value.data.string, all });
            }
            return try std.fmt.allocPrint(arena, "item {d} field '{s}' must be a{s} {s}", .{ i, f.key, if (opts.len > 0) "n" else "", if (opts.len > 0) "enum option" else @tagName(def.types[j]) });
        }
    }
    return null;
}

/// The value of item field `j` from JSON, or null when it does not fit.
fn itemFieldValue(arena: Allocator, def: *const value.ItemDef, j: usize, n: *const Node) Allocator.Error!?Value {
    _ = arena;
    const opts = def.optionsOf(j);
    return switch (def.types[j]) {
        .number => if (n.data == .number) .{ .number = n.data.number } else null,
        .bool => if (n.data == .bool) .{ .bool = n.data.bool } else null,
        .text => blk: {
            if (n.data != .string) break :blk null;
            if (opts.len > 0) {
                for (opts) |o| if (std.mem.eql(u8, o, n.data.string)) break :blk Value{ .text = n.data.string };
                break :blk null;
            }
            break :blk .{ .text = n.data.string };
        },
        .image => if (n.data == .string) .{ .image = n.data.string } else null,
        .color => if (n.data == .string) (if (value.Color.parseHex(n.data.string)) |c| Value{ .color = c } else null) else null,
    };
}

/// Converts a CSV cell or JSON string to a param value.
pub fn convertText(arena: Allocator, p: *const Param, s: []const u8) Allocator.Error!Converted {
    const Ret = Converted;
    switch (p.kind) {
        .number, .integer => {
            const x = std.fmt.parseFloat(f64, std.mem.trim(u8, s, " ")) catch return Ret{ .bad = try std.fmt.allocPrint(arena, "'{s}' is not a number", .{s}) };
            if (!std.math.isFinite(x)) return Ret{ .bad = "number out of range" };
            if (p.kind == .integer and x != @trunc(x)) return Ret{ .bad = "expected a whole number" };
            return Ret{ .ok = .{ .number = x } };
        },
        .bool => {
            if (std.mem.eql(u8, s, "true")) return Ret{ .ok = .{ .bool = true } };
            if (std.mem.eql(u8, s, "false")) return Ret{ .ok = .{ .bool = false } };
            return Ret{ .bad = "expected true or false" };
        },
        .text => return Ret{ .ok = .{ .text = s } },
        .image => return Ret{ .ok = .{ .image = s } },
        .@"enum" => {
            for (p.options) |o| if (std.mem.eql(u8, o, s)) return Ret{ .ok = .{ .text = s } };
            const all = try std.mem.join(arena, ", ", p.options);
            return Ret{ .bad = try std.fmt.allocPrint(arena, "'{s}' is not one of {s}", .{ s, all }) };
        },
        .color => {
            const c = value.Color.parseHex(s) orelse return Ret{ .bad = try std.fmt.allocPrint(arena, "'{s}' is not a color like #RGB, #RRGGBB or #RRGGBBAA", .{s}) };
            return Ret{ .ok = .{ .color = c } };
        },
        .list => {
            switch (try json.parse(arena, s)) {
                .ok => |n| return convertJson(arena, p, &n),
                .err => |e| return Ret{ .bad = try std.fmt.allocPrint(arena, "list cell is not valid JSON: {s}", .{e.message}) },
            }
        },
    }
}

/// Checks min, max and max_length. Returns a message when the value is outside.
pub fn checkRange(arena: Allocator, p: *const Param, v: Value) Allocator.Error!?[]const u8 {
    switch (v) {
        .number => |x| {
            if (p.min) |m| if (x < m) return try std.fmt.allocPrint(arena, "{d} is below the minimum {d}", .{ x, m });
            if (p.max) |m| if (x > m) return try std.fmt.allocPrint(arena, "{d} is above the maximum {d}", .{ x, m });
        },
        .text => |t| if (p.max_length) |m| {
            const n = std.unicode.utf8CountCodepoints(t) catch t.len;
            if (n > m) return try std.fmt.allocPrint(arena, "text has {d} characters, the maximum is {d}", .{ n, m });
        },
        else => {},
    }
    return null;
}

pub fn load(arena: Allocator, diags: *diag.List, file: []const u8, text: []const u8) Allocator.Error!*Design {
    return loadWith(arena, diags, file, text, null);
}

pub const LoadOptions = struct {
    /// A component file shown on its own (the editor's component preview):
    /// its params become the design's params. The design is expected to be
    /// one group, its first layer, that includes this file without `args`
    /// (see `project.componentSet`).
    preview_component: ?[]const u8 = null,
};

/// `load` for a design in a project: groups can `include` component files
/// that `vfs` reads.
pub fn loadWith(arena: Allocator, diags: *diag.List, file: []const u8, text: []const u8, vfs: ?project.Vfs) Allocator.Error!*Design {
    return loadOpts(arena, diags, file, text, vfs, .{});
}

pub fn loadOpts(arena: Allocator, diags: *diag.List, file: []const u8, text: []const u8, vfs: ?project.Vfs, opts: LoadOptions) Allocator.Error!*Design {
    const d = try arena.create(Design);
    const src: diag.Source = .{ .file = file, .text = text };
    d.* = .{ .file = file, .source = text, .root = .{ .pos = 0, .data = .null } };
    d.root = (try parseJson(arena, diags, src)) orelse return d;
    var l: Loader = .{ .arena = arena, .diags = diags, .src = src, .root = &d.root, .design = d, .vfs = vfs };
    const root = &d.root;
    if (!try checkFormat(root, diags, src)) l.errors += 1;
    try l.checkFields(root, &top_fields, "a design");

    if (root.get("name")) |n| {
        if (try l.literalString(n, "name")) |s| d.name = s;
    } else try l.err(1102, root.pos, "the design needs a \"name\"", .{});

    // Definitions shared with other designs (`import`), then the design's own.
    var shared_params: std.ArrayList(json.Node.Field) = .empty;
    var shared_consts: std.ArrayList(json.Node.Field) = .empty;
    try loadImports(&l, &shared_params, &shared_consts);
    if (opts.preview_component) |path| {
        if (try includePart(&l, root.pos, path)) |pi| d.preview_part = pi;
    }
    // The components the layers include, read now for their functions and fonts.
    if (root.get("layers")) |ln| if (ln.data == .array) {
        var stack: std.ArrayList([]const u8) = .empty;
        try scanIncludes(&l, ln.data.array, &stack, 0);
    };
    var shared_fns: std.ArrayList(Sourced) = .empty;
    var shared_fonts: std.ArrayList(Sourced) = .empty;
    try collectShared(&l, &shared_fns, &shared_fonts);

    // Params
    var params: std.ArrayList(Param) = .empty;
    var symbols: std.ArrayList(expr.Symbol) = .empty;
    const own_params: []const json.Node.Field = if (root.get("params")) |pn| (if (try l.expectObject(pn, "params")) pn.data.object else &.{}) else &.{};
    const all_params = try mergeFields(l.arena, shared_params.items, own_params);
    {
        for (all_params) |*f| {
            if (try loadParam(&l, f, false)) |p| {
                try params.append(arena, p);
                try symbols.append(arena, .{ .name = p.name, .ty = p.ty });
            }
        }
    }
    if (d.preview_part) |pi| {
        try params.appendSlice(arena, l.parts.items[pi].params);
        try symbols.appendSlice(arena, l.parts.items[pi].param_syms);
    }
    d.params = params.items;
    d.symbols = symbols.items;

    // Canvas
    const canvas_scope: expr.Scope = .{ .arena = arena, .params = d.symbols, .layers = null, .allow_units = false, .allow_builtins = false };
    if (root.get("canvas")) |cn| {
        if (try l.expectObject(cn, "canvas")) {
            try l.checkFields(cn, &.{ "width", "height", "background", "dpi", "bleed" }, "canvas");
            if (cn.get("width")) |w| d.canvas_w = try l.prop(w, .number, &canvas_scope) else try l.err(1102, cn.pos, "canvas needs \"width\"", .{});
            if (cn.get("height")) |h| d.canvas_h = try l.prop(h, .number, &canvas_scope) else try l.err(1102, cn.pos, "canvas needs \"height\"", .{});
            if (cn.get("background")) |b| d.background = try l.prop(b, .color, &canvas_scope);
            if (cn.get("dpi")) |v| d.dpi = try l.prop(v, .number, &canvas_scope);
            if (cn.get("bleed")) |v| d.bleed = try l.prop(v, .number, &canvas_scope);
        }
    } else try l.err(1102, root.pos, "the design needs a \"canvas\" with width and height", .{});

    const own_consts: []const json.Node.Field = if (root.get("consts")) |cn| (if (cn.data == .object) cn.data.object else &.{}) else &.{};
    try loadConsts(&l, d, try mergeFields(l.arena, shared_consts.items, own_consts));
    {
        const own_fns: []const json.Node.Field = if (root.get("functions")) |fnode| (if (try l.expectObject(fnode, "functions")) fnode.data.object else &.{}) else &.{};
        const imported = try mergeShared(&l, shared_fns.items, own_fns, "function");
        var all: std.ArrayList(json.Node.Field) = .empty;
        for (imported) |sf| try all.append(arena, sf.field);
        try all.appendSlice(arena, own_fns);
        try loadFunctions(&l, d, all.items);
    }

    // Fonts: the design's own, then those of definitions files and components.
    {
        var fonts: std.ArrayList(Font) = .empty;
        const own_fonts: []const json.Node.Field = if (root.get("fonts")) |fnode| (if (try l.expectObject(fnode, "fonts")) fnode.data.object else &.{}) else &.{};
        for (own_fonts) |*f| try addFont(&l, &fonts, f, null);
        for (try mergeShared(&l, shared_fonts.items, own_fonts, "font")) |*sf| try addFont(&l, &fonts, &sf.field, sf.file);
        d.fonts = fonts.items;
    }

    // Icons: { "steel": "icons/steel.png" } or "icons/*.png".
    if (root.get("icons")) |inode| {
        d.icons_pos = inode.pos;
        switch (inode.data) {
            .string => |pat| {
                if (std.mem.indexOfScalar(u8, pat, '*') == null) try l.errHint(1103, inode.pos, "an icons path needs a '*' where the icon name goes", "e.g. \"icons/*.png\"") else d.icon_pattern = pat;
            },
            .object => |fields| {
                var icons: std.ArrayList(Icon) = .empty;
                for (fields) |f| {
                    if (!text_isIconName(f.key)) try l.err(1103, f.key_pos, "icon name '{s}' must be letters, digits, '_', '-' and '.'", .{f.key});
                    if (try l.literalString(&f.value, "an icon path")) |path| try icons.append(arena, .{ .name = f.key, .path = path, .pos = f.value.pos });
                }
                d.icons = icons.items;
            },
            else => try l.err(1103, inode.pos, "icons must be an object of name to path, or a path with '*', found {s}", .{inode.kindName()}),
        }
    }

    // Layers
    if (root.get("layers")) |ln| {
        if (ln.data == .array) {
            d.layers = try loadLayers(&l, d, ln.data.array);
            try d.indexLayers(arena);
        } else try l.err(1103, ln.pos, "layers must be an array, found {s}", .{ln.kindName()});
    } else try l.err(1102, root.pos, "the design needs \"layers\"", .{});

    d.fields = l.fields.items;
    d.parts = l.parts.items;
    d.ok = l.errors == 0;
    return d;
}

/// True when `name` is taken by a param, constant or function [1106].
fn nameTaken(d: *const Design, consts: []const expr.Symbol, fns: []const expr.FnSig, name: []const u8) bool {
    if (expr.isReserved(name) or d.findParam(name) != null) return true;
    for (consts) |k| if (std.mem.eql(u8, k.name, name)) return true;
    for (fns) |f| if (std.mem.eql(u8, f.name, name)) return true;
    return false;
}

/// The fields of the imported files, without those the design defines
/// itself, then the design's own: a design overrides what it imports.
fn mergeFields(arena: Allocator, shared: []const json.Node.Field, own: []const json.Node.Field) Allocator.Error![]const json.Node.Field {
    var out: std.ArrayList(json.Node.Field) = .empty;
    for (shared) |s| {
        var overridden = false;
        for (own) |o| if (std.mem.eql(u8, o.key, s.key)) {
            overridden = true;
        };
        if (!overridden) try out.append(arena, s);
    }
    try out.appendSlice(arena, own);
    return out.items;
}

/// A field of a shared file (a definitions file or a component): a
/// function or font, with the file it comes from.
const Sourced = struct { field: json.Node.Field, file: []const u8 };

/// The functions and fonts of the definitions files and components read so
/// far, in the order the files were read [1103].
fn collectShared(l: *Loader, fns: *std.ArrayList(Sourced), fonts: *std.ArrayList(Sourced)) Allocator.Error!void {
    for (l.parts.items) |*p| {
        inline for (.{ .{ "functions", fns }, .{ "fonts", fonts } }) |kind| {
            if (p.root.get(kind[0])) |n| {
                if (n.data != .object) {
                    try l.err(1103, n.pos, "{s} must be an object, found {s}", .{ kind[0], n.kindName() });
                } else for (n.data.object) |f| try kind[1].append(l.arena, .{ .field = f, .file = p.file });
            }
        }
    }
}

/// The shared functions or fonts the design does not define itself. A name
/// in two shared files is kept once when both define it the same way, and
/// is an error otherwise [1119].
fn mergeShared(l: *Loader, shared: []const Sourced, own: []const json.Node.Field, what: []const u8) Allocator.Error![]const Sourced {
    var out: std.ArrayList(Sourced) = .empty;
    next: for (shared) |s| {
        for (own) |o| if (std.mem.eql(u8, o.key, s.field.key)) continue :next;
        for (out.items) |k| if (std.mem.eql(u8, k.field.key, s.field.key)) {
            if (!nodeEql(&k.field.value, &s.field.value)) {
                try l.errHint(1119, s.field.key_pos, try std.fmt.allocPrint(l.arena, "{s} '{s}' is defined differently in '{s}' and '{s}'", .{ what, s.field.key, k.file, s.file }), "rename one of them, or define it in the design: the design's own definition wins");
            }
            continue :next;
        };
        try out.append(l.arena, s);
    }
    return out.items;
}

/// Equal JSON values, wherever they are written.
fn nodeEql(a: *const Node, b: *const Node) bool {
    if (std.meta.activeTag(a.data) != std.meta.activeTag(b.data)) return false;
    return switch (a.data) {
        .null => true,
        .bool => |x| x == b.data.bool,
        .number => |x| x == b.data.number,
        .string => |x| std.mem.eql(u8, x, b.data.string),
        .array => |xs| xs.len == b.data.array.len and for (xs, b.data.array) |*x, *y| {
            if (!nodeEql(x, y)) break false;
        } else true,
        .object => |xs| xs.len == b.data.object.len and for (xs, b.data.object) |x, y| {
            if (!std.mem.eql(u8, x.key, y.key) or !nodeEql(&x.value, &y.value)) break false;
        } else true,
    };
}

/// A path written in a shared file (`part_file`), as a project path. Paths
/// are relative to the project folder wherever they are written.
fn resolvePartPath(l: *Loader, part_file: []const u8, raw: []const u8) Allocator.Error![]const u8 {
    _ = l;
    _ = part_file;
    return raw;
}

/// One entry of `fonts`: a path, or { "path", "note" }. `part_file` is the
/// shared file it is written in, null for the design.
fn addFont(l: *Loader, fonts: *std.ArrayList(Font), f: *const json.Node.Field, part_file: ?[]const u8) Allocator.Error!void {
    if (!expr.isIdent(f.key)) try l.err(1103, f.key_pos, "font name '{s}' must be lowercase letters, digits and '_'", .{f.key});
    var path: ?[]const u8 = null;
    if (f.value.data == .object) {
        // { "path": "...", "note": "..." }: note is for editors and is not used when rendering.
        try l.checkFields(&f.value, &.{ "path", "note" }, "a font");
        if (f.value.get("note")) |nn| _ = try l.literalString(nn, "a font note");
        if (f.value.get("path")) |pn| {
            path = try l.literalString(pn, "a font path");
        } else try l.err(1102, f.value.pos, "font '{s}' needs a \"path\"", .{f.key});
    } else path = try l.literalString(&f.value, "a font path");
    const raw = path orelse return;
    const resolved = if (part_file) |pf| try resolvePartPath(l, pf, raw) else raw;
    try fonts.append(l.arena, .{ .name = f.key, .path = resolved, .pos = f.value.pos });
}

/// `"import": ["shared/base.defs.json"]`: the params and constants of
/// definitions files, in order; a later file overrides an earlier one
/// [1201, 1203, 1103]. Their functions and fonts are read with those of
/// components (`collectShared`).
fn loadImports(l: *Loader, params: *std.ArrayList(json.Node.Field), consts: *std.ArrayList(json.Node.Field)) Allocator.Error!void {
    const imp = l.root.get("import") orelse return;
    if (imp.data != .array) {
        try l.err(1103, imp.pos, "import must be an array of paths, found {s}", .{imp.kindName()});
        return;
    }
    for (imp.data.array) |*pn| {
        const raw = (try l.literalString(pn, "an import path")) orelse continue;
        const path = (try project.normalize(l.arena, raw)) orelse {
            try l.errHint(1203, pn.pos, try std.fmt.allocPrint(l.arena, "import path '{s}' is outside the project", .{raw}), "paths are relative to the project folder");
            continue;
        };
        const pi = (try readPart(l, pn.pos, path, .defs)) orelse continue;
        const r = &l.parts.items[pi].root;
        if (r.get("params") == null and r.get("consts") == null and r.get("functions") == null and r.get("fonts") == null) {
            try l.report(.warning, 1102, r.pos, "the definitions file has no \"params\", \"consts\", \"functions\" or \"fonts\"", null);
        }
        inline for (.{ .{ "params", params }, .{ "consts", consts } }) |kind| {
            if (r.get(kind[0])) |n| {
                if (n.data != .object) {
                    try l.err(1103, n.pos, "{s} must be an object, found {s}", .{ kind[0], n.kindName() });
                } else {
                    const merged = try mergeFields(l.arena, kind[1].items, n.data.object);
                    kind[1].clearRetainingCapacity();
                    try kind[1].appendSlice(l.arena, merged);
                }
            }
        }
    }
}

/// `"consts": { "tile": 170, "gap": "tile / 10" }`: each sees params, the
/// canvas size and the constants before it. A constant that reads a layer
/// (`@panel.bounds.right`), or one that uses such a constant, is compiled
/// once the layers are known (`loadLateConsts`); the others stay usable by
/// functions and the canvas wherever they are in the list.
fn loadConsts(l: *Loader, d: *Design, fields: []const json.Node.Field) Allocator.Error!void {
    if (d.root.get("consts")) |cn| if (!try l.expectObject(cn, "consts")) return;
    var early: std.ArrayList(json.Node.Field) = .empty;
    var late: std.ArrayList(json.Node.Field) = .empty;
    for (fields) |f| {
        if (try readsLayer(l, &f.value) or try usesConst(l, &f.value, late.items)) try late.append(l.arena, f) else try early.append(l.arena, f);
    }
    l.late_consts = late.items;
    var consts: std.ArrayList(Const) = .empty;
    var syms: std.ArrayList(expr.Symbol) = .empty;
    try loadConstList(l, d, early.items, null, &consts, &syms);
    d.consts = consts.items;
    d.const_symbols = syms.items;
}

/// Compiles the constants that read layers, now that the layers' ids and
/// kinds are known.
fn loadLateConsts(l: *Loader, d: *Design, lsyms: []const expr.LayerSymbol) Allocator.Error!void {
    if (l.late_consts.len == 0) return;
    var consts: std.ArrayList(Const) = .empty;
    var syms: std.ArrayList(expr.Symbol) = .empty;
    try consts.appendSlice(l.arena, d.consts);
    try syms.appendSlice(l.arena, d.const_symbols);
    try loadConstList(l, d, l.late_consts, lsyms, &consts, &syms);
    d.consts = consts.items;
    d.const_symbols = syms.items;
}

/// True when a constant's expression has an `@layer` reference.
fn readsLayer(l: *Loader, n: *const Node) Allocator.Error!bool {
    const src = switch (n.data) {
        .string => |s| s,
        else => return false,
    };
    if (std.mem.indexOfScalar(u8, src, '@') == null) return false;
    var problem: ?expr.Problem = null;
    const node = expr.parse(l.arena, src, 0, &problem) catch return false;
    return hasLayerRef(l.arena, node);
}

/// True when a constant's expression names one of `consts` (conservative:
/// a loop name that hides one counts too).
fn usesConst(l: *Loader, n: *const Node, consts: []const json.Node.Field) Allocator.Error!bool {
    if (consts.len == 0) return false;
    const src = switch (n.data) {
        .string => |s| s,
        else => return false,
    };
    var problem: ?expr.Problem = null;
    const node = expr.parse(l.arena, src, 0, &problem) catch return false;
    return hasName(l.arena, node, consts);
}

fn hasName(arena: Allocator, n: *const expr.Node, consts: []const json.Node.Field) Allocator.Error!bool {
    if (n.data == .name) for (consts) |f| if (std.mem.eql(u8, f.key, n.data.name.text)) return true;
    for (try expr.children(arena, n)) |c| if (try hasName(arena, c, consts)) return true;
    return false;
}

fn hasLayerRef(arena: Allocator, n: *const expr.Node) Allocator.Error!bool {
    if (n.data == .layer_ref) return true;
    for (try expr.children(arena, n)) |c| if (try hasLayerRef(arena, c)) return true;
    return false;
}

/// A JSON array as a list constant: an array of objects with the same fields
/// (number, true/false or text), or an array of numbers, texts or bools,
/// whose items have one field, `value`.
fn listConst(l: *Loader, items: []const Node, pos: u32) Allocator.Error!?struct { def: *const value.ItemDef, v: Value } {
    const arena = l.arena;
    if (items.len == 0) {
        try l.errHint(3003, pos, "an empty list constant has no fields to know", "give it at least one item, or write a typed list: { \"type\": \"list\", \"item\": ..., \"value\": [] } (see Constants: Typed constants)");
        return null;
    }
    var names: std.ArrayList([]const u8) = .empty;
    var types: std.ArrayList(value.Scalar) = .empty;
    const scalar_items = items[0].data != .object;
    if (scalar_items) {
        try names.append(arena, "value");
        try types.append(arena, scalarOf(&items[0]) orelse {
            try l.err(1103, items[0].pos, "a list constant holds numbers, true/false, text or objects of those", .{});
            return null;
        });
    } else for (items[0].data.object) |f| {
        if (!expr.isIdent(f.key)) {
            try l.err(1103, f.key_pos, "item field '{s}' must be lowercase letters, digits and '_'", .{f.key});
            return null;
        }
        try names.append(arena, f.key);
        try types.append(arena, scalarOf(&f.value) orelse {
            try l.err(1103, f.value.pos, "an item field is a number, true/false or text", .{});
            return null;
        });
    }
    const def = try arena.create(value.ItemDef);
    def.* = .{ .names = names.items, .types = types.items };
    const rows = try arena.alloc([]const Value, items.len);
    for (items, rows) |*it, *row| {
        const vals = try arena.alloc(Value, names.items.len);
        if (scalar_items) {
            vals[0] = scalarValue(it, types.items[0]) orelse {
                try l.err(1103, it.pos, "every item of a list constant has the same type as the first", .{});
                return null;
            };
        } else {
            if (it.data != .object or it.data.object.len != names.items.len) {
                try l.err(1103, it.pos, "every item of a list constant has the same fields as the first", .{});
                return null;
            }
            for (names.items, types.items, vals) |nm, ty, *out| {
                const fv = it.get(nm) orelse {
                    try l.err(1103, it.pos, "an item has no field '{s}'", .{nm});
                    return null;
                };
                out.* = scalarValue(fv, ty) orelse {
                    try l.err(1103, fv.pos, "field '{s}' has another type than in the first item", .{nm});
                    return null;
                };
            }
        }
        row.* = vals;
    }
    return .{ .def = def, .v = .{ .list = rows } };
}

/// The types a typed constant (and a typed list's bare items) can have.
const ConstType = enum { number, text, bool, color, list };

/// A typed constant: `{ "type": "color", "value": "#E33" }`, or a typed
/// list, `{ "type": "list", "item": "color", "value": ["#E33", "#3A3"] }`
/// whose item is a type name (bare items) or fields like a list param's
/// `item`. The value is fixed, as written [1101, 1102, 1103].
fn typedConst(l: *Loader, name: []const u8, n: *const Node) Allocator.Error!?struct { v: Value, ty: Type } {
    const arena = l.arena;
    try l.checkFields(n, &.{ "type", "item", "value", "note" }, "a typed constant");
    const tn = n.get("type") orelse {
        try l.errHint(1102, n.pos, try std.fmt.allocPrint(arena, "constant '{s}' needs a \"type\"", .{name}), "an object constant is typed: { \"type\": \"color\", \"value\": \"#E33\" }");
        return null;
    };
    const ty = (try l.enumField(ConstType, tn, "constant type")) orelse return null;
    if (n.get("note")) |nn| _ = try l.literalString(nn, "a note");
    const vn = n.get("value") orelse {
        try l.err(1102, n.pos, "constant '{s}' needs a \"value\"", .{name});
        return null;
    };
    if (ty != .list) {
        if (n.get("item")) |in| try l.err(1101, in.pos, "'item' only applies to a constant of type list", .{});
        const sc: value.Scalar = switch (ty) {
            .number => .number,
            .text => .text,
            .bool => .bool,
            .color => .color,
            .list => unreachable,
        };
        const v = (try bareValue(l, name, sc, vn, null)) orelse return null;
        return .{ .v = v, .ty = sc.toType() };
    }
    const in = n.get("item") orelse {
        try l.errHint(1102, n.pos, try std.fmt.allocPrint(arena, "typed list constant '{s}' needs \"item\"", .{name}), "the type of its items: \"item\": \"color\", or fields like a list param's item, { \"name\": \"text\", \"cost\": \"number\" }");
        return null;
    };
    const def: *const value.ItemDef = switch (in.data) {
        .string => |s| blk: {
            const it = std.meta.stringToEnum(ConstType, s);
            if (it == null or it.? == .list) {
                const hint = if (std.mem.eql(u8, s, "enum")) "an enum needs options: give item as an object of fields, e.g. { \"kind\": { \"type\": \"enum\", \"options\": [\"a\", \"b\"] } }" else "use number, text, bool or color, or an object of fields";
                try l.errHint(1103, in.pos, try std.fmt.allocPrint(arena, "'{s}' is not an item type of a typed list constant", .{s}), hint);
                return null;
            }
            const d = try arena.create(value.ItemDef);
            const types = try arena.alloc(value.Scalar, 1);
            types[0] = switch (it.?) {
                .number => .number,
                .text => .text,
                .bool => .bool,
                .color => .color,
                .list => unreachable,
            };
            d.* = .{ .names = &.{"value"}, .types = types, .bare = true };
            break :blk d;
        },
        .object => |fields| blk: {
            if (fields.len == 0) {
                try l.err(1103, in.pos, "the item of typed list constant '{s}' needs at least one field", .{name});
                return null;
            }
            for (fields) |fl| if (!expr.isIdent(fl.key)) {
                try l.err(1103, fl.key_pos, "item field '{s}' must be lowercase letters, digits and '_'", .{fl.key});
                return null;
            };
            const d = try itemDef(l, in);
            if (d.names.len != fields.len) return null;
            break :blk d;
        },
        else => {
            try l.err(1103, in.pos, "item must be a type name or an object of fields, found {s}", .{in.kindName()});
            return null;
        },
    };
    if (vn.data != .array) {
        try l.err(1103, vn.pos, "the value of typed list constant '{s}' must be an array, found {s}", .{ name, vn.kindName() });
        return null;
    }
    const rows = try arena.alloc([]const Value, vn.data.array.len);
    var ok = true;
    for (vn.data.array, rows, 0..) |*it, *row, i| {
        const vals = try arena.alloc(Value, def.names.len);
        row.* = vals;
        if (def.bare) {
            if (try bareValue(l, name, def.types[0], it, i)) |v| vals[0] = v else ok = false;
            continue;
        }
        if (it.data != .object) {
            try l.err(1103, it.pos, "item {d} of '{s}' must be an object with the fields of item, found {s}", .{ i, name, it.kindName() });
            ok = false;
            continue;
        }
        for (vals, 0..) |*v, j| v.* = def.defaultOf(j);
        for (it.data.object) |fl| {
            const j = def.find(fl.key) orelse {
                try l.errHint(1103, fl.key_pos, try std.fmt.allocPrint(arena, "item {d} of '{s}' has unknown field '{s}'", .{ i, name, fl.key }), diag.suggest(arena, fl.key, def.names));
                ok = false;
                continue;
            };
            if (try itemFieldValue(arena, def, j, &fl.value)) |v| {
                vals[j] = v;
                continue;
            }
            ok = false;
            const opts = def.optionsOf(j);
            if (opts.len > 0 and fl.value.data == .string) {
                const all = try std.mem.join(arena, ", ", opts);
                try l.err(1103, fl.value.pos, "item {d} of '{s}', field '{s}': '{s}' is not one of {s}", .{ i, name, fl.key, fl.value.data.string, all });
            } else try l.err(1103, fl.value.pos, "item {d} of '{s}', field '{s}' must be a{s} {s}, found {s}", .{ i, name, fl.key, if (opts.len > 0) "n" else "", if (opts.len > 0) "enum option" else @tagName(def.types[j]), fl.value.kindName() });
        }
    }
    if (!ok) return null;
    return .{ .v = .{ .list = rows }, .ty = .{ .list = def } };
}

/// A fixed number, text, bool or color of a typed constant (`index`: the
/// item of a typed list), or null after reporting why it does not fit.
fn bareValue(l: *Loader, name: []const u8, sc: value.Scalar, n: *const Node, index: ?usize) Allocator.Error!?Value {
    const fake: value.ItemDef = .{ .names = &.{"value"}, .types = &.{sc} };
    if (try itemFieldValue(l.arena, &fake, 0, n)) |v| return v;
    const what: []const u8 = switch (sc) {
        .number => "a number",
        .bool => "true or false",
        .color => "a color like \"#RRGGBB\"",
        else => "a string",
    };
    const at = if (index) |i| try std.fmt.allocPrint(l.arena, "item {d} of '{s}'", .{ i, name }) else try std.fmt.allocPrint(l.arena, "the value of '{s}'", .{name});
    const found = if (sc == .color and n.data == .string) try std.fmt.allocPrint(l.arena, "'{s}'", .{n.data.string}) else n.kindName();
    const hint: ?[]const u8 = if (index != null) "every item of a typed list has the item's type" else if (n.data == .string and sc != .text) "the value is fixed, not an expression; for a computed value write the constant as an expression string" else null;
    try l.errHint(1103, n.pos, try std.fmt.allocPrint(l.arena, "{s} must be {s}, found {s}", .{ at, what, found }), hint);
    return null;
}

fn scalarOf(n: *const Node) ?value.Scalar {
    return switch (n.data) {
        .number => .number,
        .bool => .bool,
        .string => .text,
        else => null,
    };
}

fn scalarValue(n: *const Node, ty: value.Scalar) ?Value {
    return switch (ty) {
        .number => if (n.data == .number) Value{ .number = n.data.number } else null,
        .bool => if (n.data == .bool) Value{ .bool = n.data.bool } else null,
        .text => if (n.data == .string) Value{ .text = n.data.string } else null,
        else => null,
    };
}

fn loadConstList(l: *Loader, d: *Design, fields: []const json.Node.Field, layers: ?[]const expr.LayerSymbol, consts: *std.ArrayList(Const), syms: *std.ArrayList(expr.Symbol)) Allocator.Error!void {
    for (fields) |*f| {
        if (!expr.isIdent(f.key) or nameTaken(d, syms.items, &.{}, f.key)) {
            try l.err(1106, f.key_pos, "constant name '{s}' must be lowercase letters, digits and '_', and not a param, reserved word or function name", .{f.key});
            continue;
        }
        const scope: expr.Scope = .{ .arena = l.arena, .params = d.symbols, .consts = syms.items, .layers = layers };
        if (f.value.data == .object) {
            const got = (try typedConst(l, f.key, &f.value)) orelse continue;
            try consts.append(l.arena, .{ .name = f.key, .prop = (try constProp(l.arena, .{ .number = 0 }, f.value.pos)).?, .value = got.v });
            try syms.append(l.arena, .{ .name = f.key, .ty = got.ty });
            continue;
        }
        if (f.value.data == .array) {
            const got = (try listConst(l, f.value.data.array, f.value.pos)) orelse continue;
            try consts.append(l.arena, .{ .name = f.key, .prop = (try constProp(l.arena, .{ .number = 0 }, f.value.pos)).?, .value = got.v });
            try syms.append(l.arena, .{ .name = f.key, .ty = .{ .list = got.def } });
            continue;
        }
        try l.note(f.value.pos, null, false, &scope);
        const want: Type = switch (f.value.data) {
            .number => .number,
            .bool => .bool,
            .string => |src| {
                // The type is whatever the expression gives.
                var problem: ?expr.Problem = null;
                const node = expr.parse(l.arena, src, 0, &problem) catch |e| switch (e) {
                    error.OutOfMemory => return error.OutOfMemory,
                    error.Invalid => {
                        try l.exprProblem(f.value.pos, problem.?);
                        continue;
                    },
                };
                var c: expr.Checker = .{ .scope = &scope, .problem = &problem };
                const t = c.check(node) catch |e| switch (e) {
                    error.OutOfMemory => return error.OutOfMemory,
                    error.Invalid => {
                        try l.exprProblem(f.value.pos, problem.?);
                        continue;
                    },
                };
                if (t == .list or t == .item) {
                    try l.errHint(3003, f.value.pos, "a constant cannot be a list or a list item", "write the list as a JSON array, or as a typed list: { \"type\": \"list\", \"item\": ..., \"value\": [...] } (see Constants: Typed constants)");
                    continue;
                }
                try consts.append(l.arena, .{ .name = f.key, .prop = .{ .node = node, .pos = f.value.pos }, .reads_layers = layers != null });
                try syms.append(l.arena, .{ .name = f.key, .ty = t });
                continue;
            },
            else => {
                try l.err(1103, f.value.pos, "a constant is a number, true/false, an expression string, a list or a typed constant {{ \"type\", \"value\" }}", .{});
                continue;
            },
        };
        const p = (try l.prop(&f.value, want, &scope)) orelse continue;
        try consts.append(l.arena, .{ .name = f.key, .prop = p });
        try syms.append(l.arena, .{ .name = f.key, .ty = want });
    }
}

/// `"functions": { "tile_x": { "args": { "i": "number" }, "expr": "65 + i * 170" } }`:
/// each sees its arguments, params, constants and the functions before it.
/// `entries`: those of definitions files and components, then the design's.
/// A component's own params are not seen (functions are shared by the design).
fn loadFunctions(l: *Loader, d: *Design, entries: []const json.Node.Field) Allocator.Error!void {
    if (entries.len == 0) return;
    const arena = l.arena;
    const fn_params = if (d.preview_part) |pi| d.symbols[0 .. d.symbols.len - l.parts.items[pi].param_syms.len] else d.symbols;
    var fns: std.ArrayList(Function) = .empty;
    var sigs: std.ArrayList(expr.FnSig) = .empty;
    for (entries) |*f| {
        if (!expr.isIdent(f.key) or nameTaken(d, d.const_symbols, sigs.items, f.key)) {
            try l.err(1106, f.key_pos, "function name '{s}' must be lowercase letters, digits and '_', and not a param, constant or reserved word", .{f.key});
            continue;
        }
        if (expr.isFunction(f.key)) {
            try l.report(.warning, 1113, f.key_pos, try std.fmt.allocPrint(arena, "function '{s}' hides the built-in {s}() in this design", .{ f.key, f.key }), "rename it to keep using the built-in");
        }
        if (!try l.expectObject(&f.value, "a function")) continue;
        try l.checkFields(&f.value, &.{ "args", "expr", "note" }, "a function");
        var args: std.ArrayList(expr.Symbol) = .empty;
        if (f.value.get("args")) |an| {
            switch (an.data) {
                // ["i", "j"]: numbers.
                .array => |items| for (items) |*it| {
                    if (try l.literalString(it, "an argument name")) |name| try args.append(arena, .{ .name = name, .ty = .number });
                },
                .object => |fields| for (fields) |af| {
                    const tn = (try l.literalString(&af.value, "an argument type")) orelse continue;
                    const ty: ?Type = if (std.mem.eql(u8, tn, "number")) .number else if (std.mem.eql(u8, tn, "text")) .text else if (std.mem.eql(u8, tn, "bool")) .bool else if (std.mem.eql(u8, tn, "color")) .color else null;
                    if (ty) |t| try args.append(arena, .{ .name = af.key, .ty = t }) else try l.err(1103, af.value.pos, "'{s}' is not an argument type; use number, text, bool or color", .{tn});
                },
                else => try l.err(1103, an.pos, "args must be an object of name to type, e.g. {{\"i\": \"number\"}}", .{}),
            }
        }
        for (args.items) |a| if (!expr.isIdent(a.name) or expr.isReserved(a.name)) try l.err(1103, f.value.pos, "'{s}' is not a valid argument name", .{a.name});
        const en = f.value.get("expr") orelse {
            try l.err(1102, f.value.pos, "function '{s}' needs \"expr\"", .{f.key});
            continue;
        };
        const src = (try l.literalString(en, "expr")) orelse continue;
        const scope: expr.Scope = .{ .arena = arena, .params = fn_params, .locals = args.items, .consts = d.const_symbols, .functions = sigs.items, .layers = null };
        try l.note(en.pos, null, false, &scope);
        var problem: ?expr.Problem = null;
        const node = expr.parse(arena, src, 0, &problem) catch |e| switch (e) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Invalid => {
                try l.exprProblem(en.pos, problem.?);
                continue;
            },
        };
        var c: expr.Checker = .{ .scope = &scope, .problem = &problem };
        const t = c.check(node) catch |e| switch (e) {
            error.OutOfMemory => return error.OutOfMemory,
            error.Invalid => {
                try l.exprProblem(en.pos, problem.?);
                continue;
            },
        };
        try fns.append(arena, .{ .name = f.key, .args = args.items, .body = node, .ret = t, .pos = en.pos });
        try sigs.append(arena, .{ .name = f.key, .args = args.items, .ret = t });
    }
    d.functions = fns.items;
    d.fn_sigs = sigs.items;
}

/// A param of the design, a definitions file or (`component`) a component.
/// A component param without a default must be given by every include.
/// The fields of a list's items from an `item` object (list params and
/// typed list constants): name to type name, or to { type, options,
/// default } [1101, 1102, 1103].
fn itemDef(l: *Loader, in: *const Node) Allocator.Error!*const value.ItemDef {
    const arena = l.arena;
    const def = try arena.create(value.ItemDef);
    var names: std.ArrayList([]const u8) = .empty;
    var types: std.ArrayList(value.Scalar) = .empty;
    var options: std.ArrayList([]const []const u8) = .empty;
    var defaults: std.ArrayList(?Value) = .empty;
    var default_nodes: std.ArrayList(?*const Node) = .empty;
    var translate: std.ArrayList(bool) = .empty;
    var any_kept = false;
    for (in.data.object) |*itf| {
        // "kind": "text", or "kind": { "type": "enum", "options": [...], "default": "plain" }.
        var type_node: *const Node = &itf.value;
        var opts: std.ArrayList([]const u8) = .empty;
        var default_node: ?*const Node = null;
        var translate_node: ?*const Node = null;
        if (itf.value.data == .object) {
            try l.checkFields(&itf.value, &.{ "type", "options", "default", "translate" }, "an item field");
            translate_node = itf.value.get("translate");
            type_node = itf.value.get("type") orelse {
                try l.err(1102, itf.value.pos, "item field '{s}' needs a \"type\"", .{itf.key});
                continue;
            };
            default_node = itf.value.get("default");
            if (itf.value.get("options")) |on| {
                if (on.data == .array and on.data.array.len > 0) {
                    for (on.data.array) |*o| if (try l.literalString(o, "an option")) |os| try opts.append(arena, os);
                } else try l.err(1103, on.pos, "options must be a non-empty array of strings", .{});
            }
        }
        const s = (try l.literalString(type_node, "an item field type")) orelse continue;
        const is_enum = std.mem.eql(u8, s, "enum");
        const sc = if (is_enum) value.Scalar.text else value.Scalar.fromName(s) orelse {
            try l.errHint(1103, type_node.pos, try std.fmt.allocPrint(arena, "'{s}' is not an item field type", .{s}), "use number, integer, text, bool, color or enum");
            continue;
        };
        if (is_enum and opts.items.len == 0) {
            try l.err(1102, itf.value.pos, "enum item field '{s}' needs \"options\"", .{itf.key});
            continue;
        }
        if (!is_enum and opts.items.len > 0) try l.err(1101, itf.value.pos, "'options' only applies to enum item fields", .{});
        var tr = true;
        if (translate_node) |tn| {
            if (sc != .text or is_enum) {
                try l.err(1101, tn.pos, "'translate' only applies to text item fields", .{});
            } else if (tn.data != .bool) {
                try l.err(1103, tn.pos, "translate must be true or false", .{});
            } else tr = tn.data.bool;
        }
        if (!tr) any_kept = true;
        try translate.append(arena, tr);
        try names.append(arena, itf.key);
        try types.append(arena, sc);
        try options.append(arena, if (is_enum) opts.items else &.{});
        try defaults.append(arena, null);
        try default_nodes.append(arena, default_node);
    }
    def.* = .{ .names = names.items, .types = types.items, .options = options.items, .defaults = defaults.items, .translate = if (any_kept) translate.items else &.{} };
    for (default_nodes.items, 0..) |dn, j| if (dn) |n2| {
        if (try itemFieldValue(arena, def, j, n2)) |v| {
            defaults.items[j] = v;
        } else try l.err(1103, n2.pos, "default of item field '{s}' does not fit its type", .{def.names[j]});
    };
    return def;
}

fn loadParam(l: *Loader, f: *const Node.Field, component: bool) Allocator.Error!?Param {
    const arena = l.arena;
    const name = f.key;
    if (!expr.isIdent(name)) {
        try l.err(1106, f.key_pos, "param name '{s}' must be lowercase letters, digits and '_'", .{name});
        return null;
    }
    if (expr.isReserved(name)) {
        try l.err(1106, f.key_pos, "param name '{s}' is a reserved word", .{name});
        return null;
    }
    const n = &f.value;
    if (!try l.expectObject(n, "a param")) return null;
    try l.checkFields(n, &param_fields, "a param");
    const tn = n.get("type") orelse {
        try l.err(1102, n.pos, "param '{s}' needs a \"type\"", .{name});
        return null;
    };
    const kind = (try l.enumField(ParamKind, tn, "param type")) orelse return null;
    var p: Param = .{ .name = name, .kind = kind, .ty = .number, .pos = f.key_pos };
    p.ty = switch (kind) {
        .number, .integer => .number,
        .text, .@"enum" => .text,
        .bool => .bool,
        .color => .color,
        .image => .image,
        .list => .number, // set below
    };
    if (n.get("label")) |v| p.label = try l.literalString(v, "label");
    if (n.get("note")) |v| p.note = if (v.data == .string) v.data.string else null;
    if (n.get("group")) |v| p.group = try l.literalString(v, "group");
    if (n.get("required")) |v| {
        if (v.data == .bool) p.required = v.data.bool else try l.err(1103, v.pos, "required must be true or false", .{});
    }
    for ([_][]const u8{ "min", "max" }) |key| if (n.get(key)) |v| {
        if (kind != .number and kind != .integer) {
            try l.err(1101, v.pos, "'{s}' only applies to number and integer params", .{key});
        } else if (v.data != .number) {
            try l.err(1103, v.pos, "'{s}' must be a number", .{key});
        } else if (key[1] == 'i') p.min = v.data.number else p.max = v.data.number;
    };
    if (n.get("translate")) |v| {
        if (kind != .text) try l.err(1101, v.pos, "'translate' only applies to text params", .{}) else if (v.data != .bool) try l.err(1103, v.pos, "translate must be true or false", .{}) else p.translate = v.data.bool;
    }
    if (n.get("max_length")) |v| {
        if (kind != .text) try l.err(1101, v.pos, "'max_length' only applies to text params", .{}) else if (v.data != .number or v.data.number < 0) try l.err(1103, v.pos, "'max_length' must be a positive number", .{}) else p.max_length = @intFromFloat(v.data.number);
    }
    if (kind == .@"enum") {
        const on = n.get("options") orelse {
            try l.err(1102, n.pos, "enum param '{s}' needs \"options\"", .{name});
            return null;
        };
        var opts: std.ArrayList([]const u8) = .empty;
        if (on.data == .array and on.data.array.len > 0) {
            for (on.data.array) |*o| {
                if (try l.literalString(o, "an option")) |s| try opts.append(arena, s);
            }
        } else try l.err(1103, on.pos, "options must be a non-empty array of strings", .{});
        p.options = opts.items;
    } else if (n.get("options")) |v| try l.err(1101, v.pos, "'options' only applies to enum params", .{});
    if (kind == .list) {
        const in = n.get("item") orelse {
            try l.err(1102, n.pos, "list param '{s}' needs \"item\"", .{name});
            return null;
        };
        if (!try l.expectObject(in, "item")) return null;
        const def = try itemDef(l, in);
        p.item = def;
        p.ty = .{ .list = def };
    } else if (n.get("item")) |v| try l.err(1101, v.pos, "'item' only applies to list params", .{});

    if (n.get("default")) |dv| {
        switch (try convertJson(arena, &p, dv)) {
            .ok => |v| {
                p.default = v;
                if (try checkRange(arena, &p, v)) |msg| try l.err(2002, dv.pos, "default of '{s}': {s}", .{ name, msg });
            },
            .bad => |msg| try l.err(1103, dv.pos, "default of '{s}': {s}", .{ name, msg }),
        }
    } else if (component) {
        p.required = true;
    } else if (!p.required) {
        try l.errHint(1107, f.key_pos, try std.fmt.allocPrint(arena, "param '{s}' has neither a default nor required: true", .{name}), "add a \"default\" or \"required\": true");
    }
    return p;
}

const Raw = struct {
    node: *const Node,
    parent: ?usize = null,
    /// Include groups: the component (index in `Loader.parts`).
    part: ?usize = null,
    id: []const u8 = "",
    kind: ?LayerKind = null,
    /// Dividers only organise the layer list: they keep their id but are
    /// never compiled, drawn or referenced.
    divider: bool = false,
    merged: ?Node = null,
    state: enum { todo, busy, done } = .todo,
};

const group_fields = [_][]const u8{ "id", "type", "note", "tag", "visible", "opacity", "rotate", "effects", "clip_to", "layers", "repeat", "translate", "layout", "include", "id_prefix", "args" };
const defs_fields = [_][]const u8{ "$schema", "format", "name", "note", "params", "consts", "functions", "fonts" };
const component_fields = [_][]const u8{ "$schema", "format", "name", "note", "params", "functions", "fonts", "layers" };

const PartKind = enum {
    defs,
    component,

    fn fields(k: PartKind) []const []const u8 {
        return switch (k) {
            .defs => &defs_fields,
            .component => &component_fields,
        };
    }
};
const divider_fields = [_][]const u8{ "id", "type", "note", "tag", "label" };

fn isGroup(n: *const Node) bool {
    const t = n.get("type") orelse return false;
    return t.data == .string and std.mem.eql(u8, t.data.string, "group");
}

fn isDivider(n: *const Node) bool {
    const t = n.get("type") orelse return false;
    return t.data == .string and std.mem.eql(u8, t.data.string, "divider");
}

/// Flattens nested groups into one list in document order (a group comes
/// right before its descendants).
fn flatten(l: *Loader, out: *std.ArrayList(Raw), nodes: []const Node, parent: ?usize, depth: usize, prefix: []const u8) Allocator.Error!void {
    for (nodes) |*n| {
        const i = out.items.len;
        try out.append(l.arena, .{ .node = n, .parent = parent });
        if (n.data != .object or !isGroup(n)) continue;
        if (n.get("include")) |inc| {
            if (n.get("layers")) |ln| {
                try l.err(1111, ln.pos, "a group needs exactly one of \"layers\" and \"include\"", .{});
                continue;
            }
            if (depth >= 16) {
                try l.err(5001, inc.pos, "groups are nested more than 16 deep", .{});
                continue;
            }
            const got = (try includeComponent(l, inc)) orelse continue;
            const layers = got.layers;
            out.items[i].part = got.part;
            var full = prefix;
            if (n.get("id_prefix")) |pn| if (try l.literalString(pn, "id_prefix")) |own| {
                if (own.len == 0 or !expr.isIdent(own)) {
                    try l.errHint(1103, pn.pos, "invalid id_prefix", "lowercase letters, digits and '_', starting with a letter or '_'");
                } else full = try std.mem.concat(l.arena, u8, &.{ prefix, own });
            };
            const used = if (full.len > 0) try prefixLayers(l, layers, full) else layers;
            try flatten(l, out, used, i, depth + 1, full);
            _ = l.including.pop();
            continue;
        }
        if (n.get("id_prefix")) |pn| try l.errHint(1101, pn.pos, "id_prefix only applies to a group with \"include\"", "remove it, or include a component");
        const ln = n.get("layers") orelse {
            try l.err(1102, n.pos, "a group needs \"layers\" (or \"include\")", .{});
            continue;
        };
        if (ln.data != .array) {
            try l.err(1103, ln.pos, "layers must be an array", .{});
            continue;
        }
        if (depth >= 16) {
            try l.err(5001, ln.pos, "groups are nested more than 16 deep", .{});
            continue;
        }
        try flatten(l, out, ln.data.array, i, depth + 1, prefix);
    }
}

/// Reads a project file next to the design (a component or a definitions
/// file) once, with its positions moved past the design's text and the parts
/// before it [1201, 1202]. Returns its index in `parts`.
fn readPart(l: *Loader, pos: u32, path: []const u8, kind: PartKind) Allocator.Error!?usize {
    const noun, const verb, const what = switch (kind) {
        .defs => .{ "definitions", "import", "a definitions file" },
        .component => .{ "component", "include", "a component" },
    };
    for (l.parts.items, 0..) |*p, i| if (std.mem.eql(u8, p.file, path)) {
        if (!p.checked) {
            // Read ahead by `scanIncludes`: its problems are reported now,
            // in the order they would have been without reading ahead.
            p.checked = true;
            for (p.pending) |dg| {
                if (dg.severity == .err) l.errors += 1;
                try l.diags.add(dg);
            }
            try l.checkFields(&l.parts.items[i].root, kind.fields(), what);
        }
        return i;
    };
    const vfs = l.vfs orelse {
        try l.err(1201, pos, "{s} '{s}' cannot be read here; {s} works in a project", .{ noun, path, verb });
        return null;
    };
    const text = vfs.read(path) orelse {
        try l.err(1201, pos, "{s} file '{s}' not found", .{ noun, path });
        return null;
    };
    const src: diag.Source = .{ .file = path, .text = text };
    var root = (try parseJson(l.arena, l.diags, src)) orelse {
        l.errors += 1;
        return null;
    };
    if (!try checkFormat(&root, l.diags, src)) l.errors += 1;
    const i = try appendPart(l, path, text, root);
    try l.checkFields(&l.parts.items[i].root, kind.fields(), what);
    return i;
}

fn appendPart(l: *Loader, path: []const u8, text: []const u8, parsed: Node) Allocator.Error!usize {
    var root = parsed;
    var base: u32 = @intCast(l.src.text.len + 1);
    for (l.parts.items) |p| base = p.base + @as(u32, @intCast(p.text.len + 1));
    shift(&root, base);
    try l.parts.append(l.arena, .{ .file = path, .text = text, .root = root, .base = base });
    return l.parts.items.len - 1;
}

/// Reads the components the layers include, in the order `flatten` will
/// include them, so that their functions and fonts are known before the
/// layers are compiled. Nothing is reported here: files that cannot be read
/// are left to `flatten`, which reports them.
fn scanIncludes(l: *Loader, nodes: []const Node, stack: *std.ArrayList([]const u8), depth: usize) Allocator.Error!void {
    for (nodes) |*n| {
        if (n.data != .object or !isGroup(n)) continue;
        if (depth >= 16) continue;
        if (n.get("include")) |inc| {
            if (n.get("layers") != null or inc.data != .string) continue;
            const path = (try project.normalize(l.arena, inc.data.string)) orelse continue;
            const cycle = for (stack.items) |f| {
                if (std.mem.eql(u8, f, path)) break true;
            } else false;
            if (cycle) continue;
            const pi = (try peekPart(l, path)) orelse continue;
            const ln = l.parts.items[pi].root.get("layers") orelse continue;
            if (ln.data != .array) continue;
            try stack.append(l.arena, path);
            try scanIncludes(l, ln.data.array, stack, depth + 1);
            _ = stack.pop();
            continue;
        }
        const ln = n.get("layers") orelse continue;
        if (ln.data == .array) try scanIncludes(l, ln.data.array, stack, depth + 1);
    }
}

/// `readPart` without reporting: the problems of the file's format are kept
/// for when it is read for real.
fn peekPart(l: *Loader, path: []const u8) Allocator.Error!?usize {
    for (l.parts.items, 0..) |p, i| if (std.mem.eql(u8, p.file, path)) return i;
    const vfs = l.vfs orelse return null;
    const text = vfs.read(path) orelse return null;
    const src: diag.Source = .{ .file = path, .text = text };
    var scratch = diag.List.init(l.arena);
    const root = (try parseJson(l.arena, &scratch, src)) orelse return null;
    _ = try checkFormat(&root, &scratch, src);
    const i = try appendPart(l, path, text, root);
    l.parts.items[i].checked = false;
    l.parts.items[i].pending = scratch.items.items;
    return i;
}

/// Reads a component file and its params [1201, 1203].
fn includePart(l: *Loader, pos: u32, raw: []const u8) Allocator.Error!?usize {
    const path = (try project.normalize(l.arena, raw)) orelse {
        try l.errHint(1203, pos, try std.fmt.allocPrint(l.arena, "include path '{s}' is outside the project", .{raw}), "paths are relative to the project folder");
        return null;
    };
    const pi = (try readPart(l, pos, path, .component)) orelse return null;
    try loadComponentParams(l, pi);
    return pi;
}

/// A component's `params`, read the first time it is included [1103, 1106].
fn loadComponentParams(l: *Loader, pi: usize) Allocator.Error!void {
    if (l.parts.items[pi].params_loaded) return;
    l.parts.items[pi].params_loaded = true;
    const pn = l.parts.items[pi].root.get("params") orelse return;
    if (!try l.expectObject(pn, "params")) return;
    var params: std.ArrayList(Param) = .empty;
    var syms: std.ArrayList(expr.Symbol) = .empty;
    for (pn.data.object) |*f| {
        if (try loadParam(l, f, true)) |p| {
            try params.append(l.arena, p);
            try syms.append(l.arena, .{ .name = p.name, .ty = p.ty });
        }
    }
    l.parts.items[pi].params = params.items;
    l.parts.items[pi].param_syms = syms.items;
}

/// Copies a component's layers with `prefix` in front of every layer id, and
/// in front of the ids in `@id` references and `extends` that name a layer of
/// the component, so the component can be included more than once. Layers of
/// components the component includes get the prefix when they are flattened.
fn prefixLayers(l: *Loader, layers: []const Node, prefix: []const u8) Allocator.Error![]const Node {
    var ids: std.ArrayList([]const u8) = .empty;
    try collectIds(l.arena, &ids, layers);
    return cloneLayers(l.arena, layers, ids.items, prefix);
}

fn collectIds(arena: Allocator, ids: *std.ArrayList([]const u8), layers: []const Node) Allocator.Error!void {
    for (layers) |*n| {
        if (n.data != .object) continue;
        if (n.get("id")) |idn| if (idn.data == .string) try ids.append(arena, idn.data.string);
        if (n.get("layers")) |ln| if (ln.data == .array) try collectIds(arena, ids, ln.data.array);
    }
}

fn cloneLayers(arena: Allocator, layers: []const Node, ids: []const []const u8, prefix: []const u8) Allocator.Error![]const Node {
    const out = try arena.alloc(Node, layers.len);
    for (layers, out) |n, *o| {
        if (n.data != .object) {
            o.* = n;
            continue;
        }
        const fields = try arena.alloc(json.Node.Field, n.data.object.len);
        for (n.data.object, fields) |f, *nf| {
            nf.* = f;
            if (f.value.data == .string and std.mem.eql(u8, f.key, "id")) {
                nf.value.data = .{ .string = try std.mem.concat(arena, u8, &.{ prefix, f.value.data.string }) };
            } else if (std.mem.eql(u8, f.key, "layers") and f.value.data == .array) {
                nf.value.data = .{ .array = try cloneLayers(arena, f.value.data.array, ids, prefix) };
            } else if (std.mem.eql(u8, f.key, "note") or std.mem.eql(u8, f.key, "tag")) {
                // Text for people: kept as written.
            } else if ((std.mem.eql(u8, f.key, "extends") or std.mem.eql(u8, f.key, "clip_to")) and f.value.data == .string) {
                for (ids) |id| if (std.mem.eql(u8, id, f.value.data.string)) {
                    nf.value.data = .{ .string = try std.mem.concat(arena, u8, &.{ prefix, id }) };
                };
            } else try cloneValue(arena, &nf.value, ids, prefix);
        }
        o.* = .{ .pos = n.pos, .data = .{ .object = fields } };
    }
    return out;
}

/// Rewrites `@id` references to component layers in every string of a value.
fn cloneValue(arena: Allocator, v: *Node, ids: []const []const u8, prefix: []const u8) Allocator.Error!void {
    switch (v.data) {
        .string => |s| v.data = .{ .string = try prefixRefs(arena, s, ids, prefix) },
        .array => |items| {
            const copy = try arena.dupe(Node, items);
            for (copy) |*it| try cloneValue(arena, it, ids, prefix);
            v.data = .{ .array = copy };
        },
        .object => |fields| {
            const copy = try arena.dupe(json.Node.Field, fields);
            for (copy) |*f| try cloneValue(arena, &f.value, ids, prefix);
            v.data = .{ .object = copy };
        },
        else => {},
    }
}

fn prefixRefs(arena: Allocator, s: []const u8, ids: []const []const u8, prefix: []const u8) Allocator.Error![]const u8 {
    if (std.mem.indexOfScalar(u8, s, '@') == null) return s;
    var out: std.ArrayList(u8) = .empty;
    var i: usize = 0;
    while (i < s.len) {
        const ch = s[i];
        try out.append(arena, ch);
        i += 1;
        if (ch != '@') continue;
        const before_ident = i >= 2 and (std.ascii.isAlphanumeric(s[i - 2]) or s[i - 2] == '_');
        var j = i;
        while (j < s.len and (std.ascii.isLower(s[j]) or std.ascii.isDigit(s[j]) or s[j] == '_')) j += 1;
        const word = s[i..j];
        if (before_ident) continue;
        for (ids) |id| if (std.mem.eql(u8, id, word)) {
            try out.appendSlice(arena, prefix);
            break;
        };
    }
    return out.items;
}

/// The layers of the component file a group includes [1201, 1203, 3004].
/// On success the file is pushed on `including` (the caller pops it once
/// the layers are flattened).
fn includeComponent(l: *Loader, inc: *const Node) Allocator.Error!?struct { layers: []const Node, part: usize } {
    const raw = (try l.literalString(inc, "include")) orelse return null;
    const path = (try project.normalize(l.arena, raw)) orelse {
        try l.errHint(1203, inc.pos, try std.fmt.allocPrint(l.arena, "include path '{s}' is outside the project", .{raw}), "paths are relative to the project folder");
        return null;
    };
    for (l.including.items) |f| if (std.mem.eql(u8, f, path)) {
        try l.err(3004, inc.pos, "include cycle through '{s}'", .{path});
        return null;
    };
    const pi = (try includePart(l, inc.pos, path)) orelse return null;
    const part = &l.parts.items[pi];
    const r = &part.root;
    const ln = r.get("layers") orelse {
        try l.err(1102, r.pos, "the component needs \"layers\"", .{});
        return null;
    };
    if (ln.data != .array) {
        try l.err(1103, ln.pos, "layers must be an array", .{});
        return null;
    }
    try l.including.append(l.arena, part.file);
    return .{ .layers = ln.data.array, .part = pi };
}

/// Moves every position in a parsed tree by `base`.
fn shift(n: *Node, base: u32) void {
    n.pos += base;
    switch (n.data) {
        .array => |items| for (@constCast(items)) |*it| shift(it, base),
        .object => |fields| for (@constCast(fields)) |*f| {
            f.key_pos += base;
            shift(&f.value, base);
        },
        else => {},
    }
}

fn loadLayers(l: *Loader, d: *Design, top: []const Node) Allocator.Error![]const Layer {
    const arena = l.arena;
    var flat: std.ArrayList(Raw) = .empty;
    try flatten(l, &flat, top, null, 0, "");
    const raws = flat.items;
    // Pass 1: ids and types.
    for (raws, 0..) |*raw, i| {
        const n = raw.node;
        if (!try l.expectObject(n, "a layer")) continue;
        if (n.get("id")) |idn| {
            if (idn.data == .string and expr.isIdent(idn.data.string)) {
                for (raws[0..i]) |r| if (std.mem.eql(u8, r.id, idn.data.string)) {
                    try l.err(1108, idn.pos, "duplicate layer id '{s}'", .{idn.data.string});
                };
                raws[i].id = idn.data.string;
            } else try l.errHint(1108, idn.pos, "invalid layer id", "ids are lowercase letters, digits and '_', starting with a letter or '_'");
        } else try l.err(1102, n.pos, "layer {d} needs an \"id\"", .{i});
        if (isDivider(n)) {
            raws[i].divider = true;
            try l.checkFields(n, &divider_fields, "a divider");
            if (n.get("label")) |v| _ = try l.literalString(v, "label");
            continue;
        }
        if (n.get("type")) |tn| {
            raws[i].kind = try l.enumField(LayerKind, tn, "layer type");
        } else try l.err(1102, n.pos, "layer {d} needs a \"type\"", .{i});
        if (raws[i].kind == .group) {
            try l.checkFields(n, &group_fields, "a group");
        } else if (raws[i].kind) |k| {
            var allowed: std.ArrayList([]const u8) = .empty;
            try allowed.appendSlice(arena, &common_fields);
            try allowed.appendSlice(arena, kindFields(k));
            try l.checkFields(n, allowed.items, try std.fmt.allocPrint(arena, "a {s} layer", .{@tagName(k)}));
        }
    }
    // Pass 2: extends.
    for (raws) |*r| _ = try merge(l, raws, r);

    // Pass 3: symbols for @ references, with the repeated groups around
    // each layer (raw indices, outermost first).
    const rgroups = try arena.alloc([]const usize, raws.len);
    for (raws, 0..) |r, i| {
        var chain: std.ArrayList(usize) = .empty;
        var p = r.parent;
        while (p) |pi| : (p = raws[pi].parent) {
            if (raws[pi].merged) |pm| if (pm.get("repeat") != null) try chain.insert(arena, 0, pi);
        }
        rgroups[i] = chain.items;
    }
    var lsyms: std.ArrayList(expr.LayerSymbol) = .empty;
    for (raws, 0..) |r, i| {
        const k = r.kind orelse continue;
        if (r.id.len == 0) continue;
        const m = r.merged orelse continue;
        try lsyms.append(arena, .{ .id = r.id, .kind = k, .repeated = m.get("repeat") != null, .rgroups = rgroups[i], .boxless = k == .path and m.get("box") == null });
    }

    // Constants that read layers.
    try loadLateConsts(l, d, lsyms.items);

    // Pass 4: compile. Layers inside a repeated group see its loop names.
    var layers: std.ArrayList(Layer) = .empty;
    const at = try arena.alloc(?usize, raws.len);
    const exposed = try arena.alloc([]const expr.Symbol, raws.len);
    for (raws, 0..) |r, i| {
        at[i] = null;
        exposed[i] = &.{};
        const k = r.kind orelse continue;
        const m = r.merged orelse continue;
        if (r.id.len == 0) continue;
        const outer: []const expr.Symbol = if (r.parent) |p| exposed[p] else &.{};
        if (try compileLayer(l, d, lsyms.items, &m, r.id, k, i, outer, rgroups[i], r.part, &exposed[i])) |layer| {
            var x = layer;
            x.parent = if (r.parent) |p| at[p] else null;
            at[i] = layers.items.len;
            try layers.append(arena, x);
        }
    }
    // Group extents: descendants follow their group directly.
    const ls = layers.items;
    for (ls, 0..) |*g, gi| {
        if (g.kind != .group) continue;
        var e = gi + 1;
        while (e < ls.len and isInside(ls, e, gi)) e += 1;
        g.end = e;
    }
    for (ls, 0..) |*x, i| if (x.clip_to) |cid| {
        x.clip_layer = try clipTarget(l, raws, ls, i, cid);
    };
    return ls;
}

/// The layer `clip_to` of layer `i` names [1116, 3002, 3005]: a rect,
/// ellipse, polygon or path other than the layer itself, not repeated, and not
/// inside a repeated group that does not also hold the clipped layer (its
/// shape is taken from the same iteration the clipped layer is drawn in).
fn clipTarget(l: *Loader, raws: []const Raw, ls: []const Layer, i: usize, cid: []const u8) Allocator.Error!?usize {
    const x = &ls[i];
    var ti: ?usize = null;
    for (ls, 0..) |o, j| if (std.mem.eql(u8, o.id, cid)) {
        ti = j;
    };
    const t = ti orelse {
        // A layer that failed to compile has had its error already.
        for (raws) |r| if (std.mem.eql(u8, r.id, cid) and !r.divider) return null;
        var ids: std.ArrayList([]const u8) = .empty;
        for (ls) |o| if (o.kind == .rect or o.kind == .ellipse or o.kind == .polygon or o.kind == .path) try ids.append(l.arena, o.id);
        try l.errHint(3002, x.clip_pos, try std.fmt.allocPrint(l.arena, "unknown layer '{s}' in clip_to", .{cid}), diag.suggest(l.arena, cid, ids.items));
        return null;
    };
    const target = &ls[t];
    if (t == i) {
        try l.err(1116, x.clip_pos, "layer '{s}' cannot clip itself", .{x.id});
        return null;
    }
    if (!(target.kind == .rect or target.kind == .ellipse or target.kind == .polygon or target.kind == .path)) {
        try l.errHint(1116, x.clip_pos, try std.fmt.allocPrint(l.arena, "'{s}' is a {s} layer; clip_to needs a rect, ellipse, polygon or path", .{ cid, @tagName(target.kind) }), "add a shape layer (it may be \"visible\": false) and clip to it");
        return null;
    }
    if (target.repeat != null) {
        try l.errHint(3005, x.clip_pos, try std.fmt.allocPrint(l.arena, "'{s}' is repeated; clip_to needs a layer that is drawn once", .{cid}), "repeat a group that holds both the shape and the clipped layer");
        return null;
    }
    var p = target.parent;
    while (p) |g| : (p = ls[g].parent) {
        if (ls[g].repeat == null) continue;
        if (g == i or isInside(ls, i, g)) continue;
        try l.errHint(3005, x.clip_pos, try std.fmt.allocPrint(l.arena, "'{s}' is inside the repeated group '{s}', which does not hold layer '{s}'", .{ cid, ls[g].id, x.id }), "move the clipped layer into that group, or the shape out of it");
        return null;
    }
    return t;
}

fn isInside(ls: []const Layer, i: usize, group: usize) bool {
    var p = ls[i].parent;
    while (p) |x| : (p = ls[x].parent) if (x == group) return true;
    return false;
}

/// Resolves `extends` for one layer; objects merge key by key [1112, 3004].
fn merge(l: *Loader, raws: []Raw, r: *Raw) Allocator.Error!?Node {
    switch (r.state) {
        .done => return r.merged,
        .busy => return null,
        .todo => {},
    }
    if (r.node.data != .object) {
        r.state = .done;
        return null;
    }
    r.state = .busy;
    defer r.state = .done;
    const ext = r.node.get("extends") orelse {
        r.merged = r.node.*;
        return r.merged;
    };
    const base_id = switch (ext.data) {
        .string => |s| s,
        else => {
            try l.err(1103, ext.pos, "extends must be a layer id string", .{});
            return null;
        },
    };
    var base: ?*Raw = null;
    var ids: std.ArrayList([]const u8) = .empty;
    for (raws) |*o| {
        if (std.mem.eql(u8, o.id, base_id) and o != r) base = o;
        if (o.id.len > 0) try ids.append(l.arena, o.id);
    }
    const b = base orelse {
        try l.errHint(3002, ext.pos, try std.fmt.allocPrint(l.arena, "unknown layer '{s}' in extends", .{base_id}), diag.suggest(l.arena, base_id, ids.items));
        return null;
    };
    if (b.state == .busy) {
        try l.err(3004, ext.pos, "extends cycle through '{s}'", .{base_id});
        return null;
    }
    if (b.divider) {
        try l.err(1112, ext.pos, "'{s}' is a divider, layers cannot extend it", .{base_id});
        return null;
    }
    const parent = (try merge(l, raws, b)) orelse return null;
    if (b.kind != null and r.kind != null and b.kind.? != r.kind.?) {
        try l.err(1112, ext.pos, "'{s}' is a {s} layer, this is a {s} layer", .{ base_id, @tagName(b.kind.?), @tagName(r.kind.?) });
        return null;
    }
    var fields: std.ArrayList(Node.Field) = .empty;
    for (parent.data.object) |f| {
        if (std.mem.eql(u8, f.key, "id") or std.mem.eql(u8, f.key, "extends") or std.mem.eql(u8, f.key, "note") or std.mem.eql(u8, f.key, "tag")) continue;
        try fields.append(l.arena, f);
    }
    for (r.node.data.object) |f| {
        var replaced = false;
        for (fields.items) |*e| {
            if (!std.mem.eql(u8, e.key, f.key)) continue;
            replaced = true;
            if (e.value.data == .object and f.value.data == .object) {
                var sub: std.ArrayList(Node.Field) = .empty;
                try sub.appendSlice(l.arena, e.value.data.object);
                outer: for (f.value.data.object) |sf| {
                    for (sub.items) |*se| if (std.mem.eql(u8, se.key, sf.key)) {
                        se.* = sf;
                        continue :outer;
                    };
                    try sub.append(l.arena, sf);
                }
                e.* = .{ .key = f.key, .key_pos = f.key_pos, .value = .{ .pos = f.value.pos, .data = .{ .object = sub.items } } };
            } else e.* = f;
        }
        if (!replaced) try fields.append(l.arena, f);
    }
    r.merged = .{ .pos = r.node.pos, .data = .{ .object = fields.items } };
    return r.merged;
}

/// A `gradient` object (a fill, a text's fill or `stroke.gradient`); null
/// when it is not valid (reported). Any layer that paints a colour can use it.
fn gradient(l: *Loader, gn: *const Node, scope: *const expr.Scope) Allocator.Error!?Gradient {
    if (!try l.expectObject(gn, "gradient")) return null;
    try l.checkFields(gn, &.{ "type", "angle", "stops" }, "gradient");
    var g: Gradient = .{ .stops = &.{} };
    if (gn.get("type")) |v| g.kind = (try l.enumField(GradientKind, v, "gradient type")) orelse .linear;
    if (gn.get("angle")) |v| {
        if (g.kind == .radial) try l.err(1101, v.pos, "'angle' only applies to linear and conic gradients", .{});
        g.angle = try l.prop(v, .number, scope);
    }
    var stops: std.ArrayList(Gradient.Stop) = .empty;
    if (gn.get("stops")) |sn| {
        if (sn.data == .array and sn.data.array.len >= 2) {
            // "#FF0000" or { "color": "#FF0000", "at": 0.3 }
            for (sn.data.array) |*st| {
                if (st.data == .object) {
                    try l.checkFields(st, &.{ "color", "at" }, "a gradient stop");
                    const cn = st.get("color") orelse {
                        try l.err(1102, st.pos, "a gradient stop needs \"color\"", .{});
                        continue;
                    };
                    const cp = (try l.prop(cn, .color, scope)) orelse continue;
                    try stops.append(l.arena, .{ .color = cp, .at = if (st.get("at")) |an| try l.prop(an, .number, scope) else null });
                } else if (try l.prop(st, .color, scope)) |cp| try stops.append(l.arena, .{ .color = cp });
            }
        } else try l.err(1103, sn.pos, "stops must be an array of at least 2 colors", .{});
    } else try l.err(1102, gn.pos, "a gradient needs \"stops\"", .{});
    g.stops = stops.items;
    return if (g.stops.len >= 2) g else null;
}

fn compileLayer(l: *Loader, d: *Design, lsyms: []const expr.LayerSymbol, m: *const Node, id: []const u8, kind: LayerKind, index: usize, outer: []const expr.Symbol, rgroups: []const usize, part: ?usize, exposed: *[]const expr.Symbol) Allocator.Error!?Layer {
    const arena = l.arena;
    var layer: Layer = .{ .id = id, .kind = kind, .index = index, .pos = m.pos };
    var base_scope: expr.Scope = .{ .arena = arena, .params = d.symbols, .locals = outer, .layers = lsyms, .consts = d.const_symbols, .functions = d.fn_sigs, .rgroups = rgroups };

    // repeat: its own expressions see params and the loop names of the
    // groups around the layer; the layer's fields also see its own.
    var locals: std.ArrayList(expr.Symbol) = .empty;
    try locals.appendSlice(arena, outer);
    if (m.get("repeat")) |rn| if (try l.expectObject(rn, "repeat")) {
        try l.checkFields(rn, &.{ "count", "each", "index", "item", "columns", "rows", "cell", "origin" }, "repeat");
        var rep: Repeat = .{};
        const has_count = rn.get("count") != null;
        const has_each = rn.get("each") != null;
        const has_columns = rn.get("columns") != null;
        if (has_count and has_each) {
            try l.err(1111, rn.pos, "repeat needs exactly one of \"count\" and \"each\", or \"columns\" and \"rows\"", .{});
        } else if (!has_count and !has_each and !(has_columns and rn.get("rows") != null)) {
            try l.err(1111, rn.pos, "repeat needs exactly one of \"count\" and \"each\", or \"columns\" and \"rows\"", .{});
        }
        if (rn.get("index")) |v| {
            if (try l.literalString(v, "repeat.index")) |s| {
                if (expr.isIdent(s) and !expr.isReserved(s)) rep.index_name = s else try l.err(1103, v.pos, "'{s}' is not a valid loop name", .{s});
            }
        }
        try locals.append(arena, .{ .name = rep.index_name, .ty = .number });
        if (rn.get("count")) |v| {
            l.list_counts = true;
            defer l.list_counts = false;
            rep.count = try l.prop(v, .number, &base_scope);
        }
        if (rn.get("each")) |v| {
            if (try l.listSource(v, "repeat.each", &base_scope)) |src| {
                rep.each = src.prop;
                if (rn.get("item")) |itn| {
                    if (try l.literalString(itn, "repeat.item")) |s| {
                        if (expr.isIdent(s) and !expr.isReserved(s)) {
                            rep.item_name = s;
                            try locals.append(arena, .{ .name = s, .ty = src.def.itemType() });
                        } else try l.err(1103, itn.pos, "'{s}' is not a valid loop name", .{s});
                    }
                }
            }
        } else if (rn.get("item")) |itn| try l.err(1101, itn.pos, "repeat.item only applies with \"each\"", .{});
        if (has_columns) {
            rep.grid = try repeatGrid(l, rn, &base_scope, &locals);
        } else for ([_][]const u8{ "rows", "cell", "origin" }) |k| if (rn.get(k)) |v| {
            try l.errHint(1101, v.pos, try std.fmt.allocPrint(arena, "repeat.{s} only applies with \"columns\"", .{k}), "add repeat.columns");
        };
        layer.repeat = rep;
    };
    base_scope.locals = locals.items;
    exposed.* = locals.items;
    const scope = &base_scope;
    var sx = Loader.withAxis(scope, .x);
    var sy = Loader.withAxis(scope, .y);

    if (kind == .group) if (m.get("translate")) |tn| if (try l.expectObject(tn, "translate")) {
        try l.checkFields(tn, &.{ "x", "y" }, "translate");
        const px = if (tn.get("x")) |v| try l.prop(v, .number, &sx) else try constProp(arena, .{ .number = 0 }, tn.pos);
        const py = if (tn.get("y")) |v| try l.prop(v, .number, &sy) else try constProp(arena, .{ .number = 0 }, tn.pos);
        if (px != null and py != null) layer.translate = .{ .x = px.?, .y = py.? };
    };
    if (kind == .group) if (m.get("include")) |v| {
        if (v.data == .string) layer.include = v.data.string;
    };
    // args: evaluated where the group is (with its own loop names); the
    // layers inside see the component's params, which hide the same names
    // of the design and of the groups around.
    if (part) |pi| {
        // A component shown on its own (the only layer of the design): its
        // params are the design's, so the group passes nothing on.
        if (d.preview_part != pi or index != 0) {
            const pt = &l.parts.items[pi];
            layer.args = try compileArgs(l, m, pt, scope);
            exposed.* = try std.mem.concat(arena, expr.Symbol, &.{ locals.items, pt.param_syms });
        }
    } else if (m.get("args")) |an| if (m.get("include") == null) {
        try l.errHint(1101, an.pos, "args only applies to a group with \"include\"", "remove it, or include a component");
    };
    if (kind == .group) if (m.get("layout")) |fnode| if (try l.expectObject(fnode, "layout")) {
        try l.checkFields(fnode, &.{ "direction", "gap", "x", "y", "align", "cross", "columns", "w", "row_gap" }, "layout");
        var flow: Flow = .{};
        if (fnode.get("direction")) |v| flow.direction = (try l.enumField(Direction, v, "layout direction")) orelse .row;
        const main_scope = if (flow.direction == .column) &sy else &sx;
        if (fnode.get("gap")) |v| flow.gap = try l.prop(v, .number, main_scope);
        if (flow.direction == .grid) {
            if (fnode.get("columns")) |v| {
                if (v.data == .array) flow.tracks = try gridTracks(l, v, &sx) else flow.columns_n = try l.prop(v, .number, scope);
            } else try l.errHint(1102, fnode.pos, "a grid layout needs \"columns\"", "a number of columns, or a list of tracks such as [100, \"auto\", \"1fr\"]");
            if (fnode.get("w")) |v| flow.width = try l.prop(v, .number, &sx);
            if (fnode.get("row_gap")) |v| flow.row_gap = try l.prop(v, .number, &sy);
        } else for ([_][]const u8{ "columns", "w", "row_gap" }) |k| if (fnode.get(k)) |v| {
            try l.errHint(1101, v.pos, try std.fmt.allocPrint(arena, "layout {s} only applies to direction \"grid\"", .{k}), "set \"direction\": \"grid\"");
        };
        if (fnode.get("x")) |v| flow.x = try l.prop(v, .number, &sx);
        if (fnode.get("y")) |v| flow.y = try l.prop(v, .number, &sy);
        if (fnode.get("align")) |v| {
            const got = try l.enumOrExpr(LayoutAlign, v, "layout align", scope);
            flow.alignment = got.lit orelse .start;
            flow.alignment_expr = got.expr;
        }
        if (fnode.get("cross")) |v| {
            const got = try l.enumOrExpr(LayoutAlign, v, "layout cross", scope);
            flow.cross = got.lit orelse .start;
            flow.cross_expr = got.expr;
        }
        layer.flow = flow;
    };
    if (m.get("clip_to")) |v| if (try l.literalString(v, "clip_to")) |s| {
        layer.clip_to = s;
        layer.clip_pos = v.pos;
    };
    if (m.get("visible")) |v| layer.visible = try l.prop(v, .bool, scope);
    if (m.get("opacity")) |v| layer.opacity = try l.prop(v, .number, scope);
    if (m.get("rotate")) |v| layer.rotate = try l.prop(v, .number, scope);
    if (m.get("anchor")) |v| {
        const got = try l.enumOrExpr(Anchor, v, "anchor", scope);
        if (got.lit) |a| {
            if (a.isBaseline() and kind != .text) try l.err(1103, v.pos, "baseline anchors only apply to text layers", .{}) else layer.anchor = a;
        }
        layer.anchor_expr = got.expr;
    }
    if (m.get("effects")) |en| {
        if (en.data == .array) {
            var effects: std.ArrayList(Effect) = .empty;
            for (en.data.array) |*e| {
                if (!try l.expectObject(e, "an effect")) continue;
                const tn = e.get("type") orelse {
                    try l.err(1102, e.pos, "effect needs a \"type\"", .{});
                    continue;
                };
                const ek = (try l.enumField(EffectKind, tn, "effect")) orelse continue;
                var eff: Effect = .{ .kind = ek, .pos = e.pos };
                if (ek == .crop or ek == .fade) {
                    try l.checkFields(e, &.{ "type", "side", "length" }, try std.fmt.allocPrint(arena, "a {s} effect", .{@tagName(ek)}));
                    if (e.get("side")) |sn| eff.side = (try l.enumField(Side, sn, "side")) orelse .bottom else try l.err(1102, e.pos, "{s} needs \"side\"", .{@tagName(ek)});
                    const ax: *const expr.Scope = if (eff.side == .left or eff.side == .right) &sx else &sy;
                    if (e.get("length")) |ln| eff.length = try l.prop(ln, .number, ax) else try l.err(1102, e.pos, "{s} needs \"length\"", .{@tagName(ek)});
                } else if (ek == .blur) {
                    try l.checkFields(e, &.{ "type", "radius" }, "a blur effect");
                    if (e.get("radius")) |rn| eff.radius = try l.prop(rn, .number, scope) else try l.err(1102, e.pos, "blur needs \"radius\"", .{});
                } else if (ek == .shadow) {
                    try l.checkFields(e, &.{ "type", "x", "y", "blur", "color" }, "a shadow effect");
                    if (e.get("x")) |xn| eff.dx = try l.prop(xn, .number, &sx);
                    if (e.get("y")) |yn| eff.dy = try l.prop(yn, .number, &sy);
                    if (e.get("blur")) |bn| eff.radius = try l.prop(bn, .number, scope);
                    if (e.get("color")) |cn| eff.color = try l.prop(cn, .color, scope);
                } else {
                    try l.checkFields(e, &.{ "type", "strength" }, try std.fmt.allocPrint(arena, "a {s} effect", .{@tagName(ek)}));
                    if (e.get("strength")) |sn| eff.strength = try l.prop(sn, .number, scope);
                }
                try effects.append(arena, eff);
            }
            layer.effects = effects.items;
        } else try l.err(1103, en.pos, "effects must be an array", .{});
    }

    const shape_polygon = kind == .polygon and m.get("shape") != null;
    switch (kind) {
        .rect, .ellipse, .image, .qr, .barcode, .polygon, .path => if (kind != .polygon or shape_polygon) {
            if (m.get("box")) |bn| {
                if (try l.expectObject(bn, "box")) {
                    try l.checkFields(bn, &.{ "x", "y", "w", "h" }, "box");
                    var ok = true;
                    var props: [4]?Prop = .{ null, null, null, null };
                    var autos: [2]bool = .{ false, false };
                    for ([_][]const u8{ "x", "y", "w", "h" }, 0..) |key, i| {
                        const vn = bn.get(key) orelse {
                            try l.err(1102, bn.pos, "box needs \"{s}\"", .{key});
                            ok = false;
                            continue;
                        };
                        if (i >= 2 and vn.data == .string and std.mem.eql(u8, vn.data.string, "auto")) {
                            if (kind != .image) {
                                try l.err(1103, vn.pos, "\"auto\" size only applies to image layers", .{});
                                ok = false;
                            }
                            autos[i - 2] = true;
                            continue;
                        }
                        props[i] = try l.prop(vn, .number, if (i % 2 == 0) &sx else &sy);
                        if (props[i] == null) ok = false;
                    }
                    if (autos[0] and autos[1]) {
                        try l.err(1110, bn.pos, "box w and h cannot both be \"auto\"", .{});
                        ok = false;
                    }
                    if (ok) layer.box = .{ .x = props[0].?, .y = props[1].?, .w = props[2], .h = props[3] };
                }
            } else if (kind != .path) try l.err(1102, m.pos, "{s} layer '{s}' needs a \"box\"", .{ @tagName(kind), id });
        } else if (m.get("box")) |bn| try l.err(1101, bn.pos, "a polygon has \"box\" only with \"shape\"", .{}),
        else => {},
    }
    switch (kind) {
        .rect, .ellipse, .polygon, .text, .path => {
            if (kind != .text) if (m.get("fill")) |v| {
                layer.fill = try l.prop(v, .color, scope);
            };
            if (m.get("stroke")) |sn| if (try l.expectObject(sn, "stroke")) {
                try l.checkFields(sn, &.{ "color", "width", "dash", "arrow", "gradient" }, "stroke");
                const cp = if (sn.get("color")) |v| try l.prop(v, .color, scope) else try constProp(arena, .{ .color = value.Color.black }, sn.pos);
                const wp = if (sn.get("width")) |v| try l.prop(v, .number, scope) else try constProp(arena, .{ .number = 1 }, sn.pos);
                var dash: std.ArrayList(Prop) = .empty;
                if (sn.get("dash")) |dn| {
                    if (kind == .text) {
                        try l.err(1101, dn.pos, "text outlines cannot be dashed", .{});
                    } else if (dn.data == .array and dn.data.array.len > 0) {
                        for (dn.data.array) |*dv| if (try l.prop(dv, .number, scope)) |p| try dash.append(arena, p);
                    } else try l.err(1103, dn.pos, "dash must be a non-empty array of lengths, e.g. [12, 6]", .{});
                }
                var arrow: Arrow = .none;
                if (sn.get("arrow")) |an| {
                    if (kind != .polygon and kind != .path) try l.err(1101, an.pos, "arrowheads only apply to polygons and paths", .{}) else arrow = (try l.enumField(Arrow, an, "arrow")) orelse .none;
                }
                const sg = if (sn.get("gradient")) |gn| try gradient(l, gn, scope) else null;
                if (cp != null and wp != null) layer.stroke = .{ .color = cp.?, .width = wp.?, .dash = dash.items, .arrow = arrow, .gradient = sg };
                // A shape with a stroke and no fill is filled white: usually not the outline that was meant.
                const closed_open = if (m.get("closed")) |cv| (cv.data == .bool and !cv.data.bool) else false;
                const curve_only = if (m.get("arc")) |an| (if (an.get("pie")) |pv| (pv.data == .bool and !pv.data.bool) else false) else false;
                if (kind != .text and !closed_open and !curve_only and m.get("fill") == null and m.get("gradient") == null) {
                    try l.report(.warning, 1114, sn.pos, try std.fmt.allocPrint(arena, "{s} layer '{s}' has a stroke but no fill, so it is filled white", .{ @tagName(kind), id }), "add \"fill\": \"#00000000\" for an outline only, or a color to fill it on purpose");
                }
            };
            if (kind == .ellipse) if (m.get("arc")) |an| if (try l.expectObject(an, "arc")) {
                try l.checkFields(an, &.{ "start", "end", "pie" }, "arc");
                const sp = if (an.get("start")) |v| try l.prop(v, .number, scope) else try constProp(arena, .{ .number = 0 }, an.pos);
                const ep = if (an.get("end")) |v| try l.prop(v, .number, scope) else try constProp(arena, .{ .number = 360 }, an.pos);
                var pie = true;
                if (an.get("pie")) |v| {
                    if (v.data == .bool) pie = v.data.bool else try l.err(1103, v.pos, "pie must be true or false", .{});
                }
                if (sp != null and ep != null) layer.arc = .{ .start = sp.?, .end = ep.?, .pie = pie };
            };
            if (kind == .rect) if (m.get("radius")) |v| {
                layer.radius = try l.prop(v, .number, scope);
            };
            if (m.get("gradient")) |gn| layer.gradient = try gradient(l, gn, scope);
        },
        else => {},
    }
    switch (kind) {
        .polygon => {
            if (m.get("closed")) |v| {
                if (v.data == .bool) layer.closed = v.data.bool else try l.err(1103, v.pos, "closed must be true or false", .{});
            }
            if (m.get("shape")) |sn| {
                if (m.get("points")) |pn| try l.err(1111, pn.pos, "a polygon needs exactly one of \"points\" and \"shape\"", .{});
                if (try l.expectObject(sn, "shape")) {
                    try l.checkFields(sn, &.{ "type", "count", "inner" }, "shape");
                    if (sn.get("type")) |tn| {
                        if (try l.enumField(ShapeKind, tn, "shape type")) |sk| {
                            var shape: Shape = .{ .kind = sk };
                            if (sn.get("count")) |v| shape.count = try l.prop(v, .number, scope);
                            if (sn.get("inner")) |v| shape.inner = try l.prop(v, .number, scope);
                            layer.shape = shape;
                        }
                    } else try l.err(1102, sn.pos, "shape needs a \"type\"", .{});
                }
            } else if (m.get("points")) |pn| {
                var pts: std.ArrayList(PointSpec) = .empty;
                var all_fixed = true;
                if (pn.data == .object) {
                    all_fixed = false;
                    if (try l.pointRun(pn, scope)) |run| try pts.append(arena, .{ .run = run });
                } else if (pn.data == .array) {
                    for (pn.data.array) |*pt| {
                        if (pt.data == .object) {
                            all_fixed = false;
                            if (try l.pointRun(pt, scope)) |run| try pts.append(arena, .{ .run = run });
                            continue;
                        }
                        if (pt.data != .array or pt.data.array.len != 2) {
                            try l.err(1103, pt.pos, "a point must be an array [x, y] or an object with \"count\" or \"each\"", .{});
                            continue;
                        }
                        const px = try l.prop(&pt.data.array[0], .number, &sx);
                        const py = try l.prop(&pt.data.array[1], .number, &sy);
                        if (px != null and py != null) try pts.append(arena, .{ .fixed = .{ .x = px.?, .y = py.? } });
                    }
                    const min_points: usize = if (layer.closed) 3 else 2;
                    if (all_fixed and pn.data.array.len < min_points) try l.err(1109, pn.pos, "a {s} polygon needs at least {d} points, found {d}", .{ if (layer.closed) "closed" else "open", min_points, pn.data.array.len });
                } else try l.err(1103, pn.pos, "points must be an array of [x, y] pairs or point runs", .{});
                layer.points = pts.items;
            } else try l.err(1102, m.pos, "polygon layer '{s}' needs \"points\" or \"shape\"", .{id});
        },
        .text => {
            if (m.get("text")) |v| layer.text = try l.template(v, scope) else try l.err(1102, m.pos, "text layer '{s}' needs \"text\"", .{id});
            if (m.get("at")) |an| {
                if (try l.expectObject(an, "at")) {
                    try l.checkFields(an, &.{ "x", "y" }, "at");
                    const xn = an.get("x");
                    const yn = an.get("y");
                    if (xn == null or yn == null) try l.err(1102, an.pos, "at needs \"x\" and \"y\"", .{});
                    if (xn != null and yn != null) {
                        const px = try l.prop(xn.?, .number, &sx);
                        const py = try l.prop(yn.?, .number, &sy);
                        if (px != null and py != null) layer.at = .{ .x = px.?, .y = py.? };
                    }
                }
            } else try l.err(1102, m.pos, "text layer '{s}' needs \"at\"", .{id});
            if (m.get("font")) |v| if (try l.literalString(v, "font")) |s| {
                layer.font = s;
                try checkFontName(l, d, s, v.pos);
            };
            if (m.get("size")) |v| layer.size = try l.prop(v, .number, scope);
            if (m.get("color")) |v| layer.color = try l.prop(v, .color, scope);
            if (m.get("align")) |v| {
                const got = try l.enumOrExpr(Align, v, "align", scope);
                layer.alignment = got.lit orelse .left;
                layer.align_expr = got.expr;
            }
            if (m.get("wrap")) |v| layer.wrap = try l.prop(v, .number, &sx);
            if (m.get("line_spacing")) |v| layer.line_spacing = try l.prop(v, .number, scope);
            if (m.get("max_lines")) |v| layer.max_lines = try l.prop(v, .number, scope);
            if (m.get("max_width")) |v| layer.max_width = try l.prop(v, .number, &sx);
            if (m.get("max_height")) |v| layer.max_height = try l.prop(v, .number, &sy);
            if (m.get("min_size")) |v| layer.min_size = try l.prop(v, .number, scope);
            if (m.get("min_squeeze")) |v| layer.min_squeeze = try l.prop(v, .number, scope);
            if (m.get("tracking")) |v| layer.tracking = try l.prop(v, .number, scope);
            if (m.get("shrink_group")) |v| layer.shrink_group = try l.literalString(v, "shrink_group");
            if (m.get("markup")) |v| {
                if (v.data == .bool) layer.markup = v.data.bool else try l.err(1103, v.pos, "markup must be true or false", .{});
            }
            inline for (.{ "font_bold", "font_italic", "font_bold_italic" }) |key| if (m.get(key)) |v| if (try l.literalString(v, key)) |fs| {
                try checkFontName(l, d, fs, v.pos);
                @field(layer, key) = fs;
            };
            if (m.get("icon_scale")) |v| layer.icon_scale = try l.prop(v, .number, scope);
            if (m.get("bold")) |v| layer.bold = try l.prop(v, .bool, scope);
            if (m.get("italic")) |v| layer.italic = try l.prop(v, .bool, scope);
            if (!layer.markup) {
                // `bold` and `italic` use the style fonts too, unless they are a literal false.
                const b = styleSet(m.get("bold"));
                const i = styleSet(m.get("italic"));
                const uses = [_]struct { key: []const u8, used: bool, with: []const u8 }{
                    .{ .key = "font_bold", .used = b, .with = "\"markup\": true or \"bold\": true" },
                    .{ .key = "font_italic", .used = i, .with = "\"markup\": true or \"italic\": true" },
                    .{ .key = "font_bold_italic", .used = b and i, .with = "\"markup\": true, or \"bold\" and \"italic\"" },
                    .{ .key = "icon_scale", .used = false, .with = "\"markup\": true" },
                };
                for (uses) |u| if (!u.used) if (m.get(u.key)) |v| {
                    try l.report(.warning, 1101, v.pos, try std.fmt.allocPrint(arena, "'{s}' only applies with {s}", .{ u.key, u.with }), try std.fmt.allocPrint(arena, "add {s} to the layer", .{u.with}));
                };
            }
        },
        .qr, .barcode => {
            if (kind == .barcode) {
                if (m.get("format")) |v| {
                    const got = try l.enumOrExpr(BarcodeFormat, v, "format", scope);
                    layer.format = got.lit orelse .qr;
                    layer.format_expr = got.expr;
                } else try l.err(1102, m.pos, "barcode layer '{s}' needs \"format\"", .{id});
                if (m.get("check")) |v| {
                    const got = try l.enumOrExpr(BarcodeCheck, v, "check", scope);
                    layer.check = got.lit orelse .auto;
                    layer.check_expr = got.expr;
                }
                if (m.get("label")) |v| layer.label = try l.prop(v, .bool, scope);
                if (m.get("label_text")) |v| layer.label_text = try l.template(v, scope);
                if (m.get("label_color")) |v| layer.label_color = try l.prop(v, .color, scope);
                if (m.get("label_gap")) |v| layer.label_gap = try l.prop(v, .number, scope);
                if (m.get("font")) |v| if (try l.literalString(v, "font")) |fs| {
                    layer.font = fs;
                    try checkFontName(l, d, fs, v.pos);
                };
                if (m.get("size")) |v| layer.size = try l.prop(v, .number, scope);
            }
            if (kind == .barcode) {
                layer.alignment = .center;
                if (m.get("align")) |v| {
                    const got = try l.enumOrExpr(Align, v, "align", scope);
                    layer.alignment = got.lit orelse .center;
                    layer.align_expr = got.expr;
                }
                if (layer.format_expr == null) try warnIgnoredBarcodeFields(l, m, layer.format, id);
            }
            if (m.get("text")) |v| layer.text = try l.template(v, scope) else try l.err(1102, m.pos, "{s} layer '{s}' needs \"text\"", .{ @tagName(kind), id });
            if (m.get("color")) |v| layer.color = try l.prop(v, .color, scope);
            if (m.get("fill")) |v| layer.fill = try l.prop(v, .color, scope);
            if (m.get("margin")) |v| layer.margin = try l.prop(v, .number, scope);
            if (m.get("ecc")) |v| layer.ecc = try l.prop(v, .number, scope);
            if (m.get("mode")) |v| {
                const got = try l.enumOrExpr(QrMode, v, "mode", scope);
                layer.qr_mode = got.lit;
                layer.qr_mode_expr = got.expr;
            }
            if (m.get("level")) |v| {
                const got = try l.enumOrExpr(QrLevel, v, "level", scope);
                layer.qr_level = got.lit orelse .medium;
                layer.qr_level_expr = got.expr;
            }
            if (m.get("style")) |v| {
                const got = try l.enumOrExpr(QrStyle, v, "style", scope);
                layer.qr_style = got.lit orelse .square;
                layer.qr_style_expr = got.expr;
            }
            if (m.get("eye")) |v| {
                const got = try l.enumOrExpr(QrEye, v, "eye", scope);
                layer.qr_eye = got.lit orelse .square;
                layer.qr_eye_expr = got.expr;
            }
            if (m.get("eye_color")) |v| layer.eye_color = try l.prop(v, .color, scope);
            if (m.get("logo")) |v| layer.logo = try l.prop(v, .number, scope);
            if (m.get("logo_src")) |v| layer.logo_src = try l.template(v, scope);
        },
        .path => try compilePath(l, m, &layer, id, scope, &sx, &sy),
        .image => {
            if (m.get("src")) |v| layer.src = try l.template(v, scope) else try l.err(1102, m.pos, "image layer '{s}' needs \"src\"", .{id});
            if (m.get("tint")) |v| layer.tint = try l.prop(v, .color, scope);
            if (m.get("tint_strength")) |v| layer.tint_strength = try l.prop(v, .number, scope);
            if (m.get("fit")) |v| {
                const got = try l.enumOrExpr(Fit, v, "fit", scope);
                layer.fit = got.lit orelse .fill;
                layer.fit_expr = got.expr;
            }
            if (m.get("smoothing")) |v| {
                const got = try l.enumOrExpr(Smoothing, v, "smoothing", scope);
                layer.smoothing = got.lit orelse .bilinear;
                layer.smoothing_expr = got.expr;
            }
            if (m.get("flip")) |v| {
                const got = try l.enumOrExpr(Flip, v, "flip", scope);
                layer.flip = got.lit orelse .none;
                layer.flip_expr = got.expr;
            }
            if (m.get("source")) |sn| if (try l.expectObject(sn, "source")) {
                try l.checkFields(sn, &.{ "x", "y", "w", "h" }, "source");
                var parts: [4]?Prop = .{ null, null, null, null };
                for ([_][]const u8{ "x", "y", "w", "h" }, &parts) |key, *out| {
                    if (sn.get(key)) |v| {
                        out.* = try l.prop(v, .number, scope);
                    } else try l.err(1102, sn.pos, "source needs \"{s}\"", .{key});
                }
                if (parts[0] != null and parts[1] != null and parts[2] != null and parts[3] != null) layer.source = .{ parts[0].?, parts[1].?, parts[2].?, parts[3].? };
            };
            if (m.get("optional")) |v| {
                if (v.data == .bool) layer.optional = v.data.bool else try l.err(1103, v.pos, "optional must be true or false", .{});
            }
            if (m.get("radius")) |v| layer.radius = try l.prop(v, .number, scope);
            if (m.get("clip")) |cn| {
                if (cn.data == .array and cn.data.array.len >= 3) {
                    var pts: std.ArrayList(Point) = .empty;
                    for (cn.data.array) |*pt| {
                        if (pt.data != .array or pt.data.array.len != 2) {
                            try l.err(1103, pt.pos, "a point must be an array [x, y]", .{});
                            continue;
                        }
                        const px = try l.prop(&pt.data.array[0], .number, &sx);
                        const py = try l.prop(&pt.data.array[1], .number, &sy);
                        if (px != null and py != null) try pts.append(arena, .{ .x = px.?, .y = py.? });
                    }
                    layer.clip = pts.items;
                } else try l.err(1109, cn.pos, "clip must be an array of at least 3 [x, y] points", .{});
            }
        },
        else => {},
    }
    return layer;
}

const text_isIconName = @import("text.zig").isIconName;

/// The fields only a path layer has: `d` (read now when it has no holes)
/// [1102, 1120], `fill_rule`, and `fit` and `view_box`, which need a box
/// [1101].
fn compilePath(l: *Loader, m: *const Node, layer: *Layer, id: []const u8, scope: *const expr.Scope, sx: *const expr.Scope, sy: *const expr.Scope) Allocator.Error!void {
    if (m.get("d")) |v| {
        layer.d = try l.template(v, scope);
        if (layer.d) |t| if (try literalText(l.arena, t.t)) |s| {
            switch (try pathdata.parse(l.arena, s)) {
                .ok => |path| layer.d_path = path,
                .err => |e| try l.errHint(1120, v.pos, try std.fmt.allocPrint(l.arena, "path layer '{s}': d is not valid path data at byte {d}: {s}", .{ id, e.at, e.msg }), "commands are M, L, H, V, C, S, Q, T, A and Z (lower case: relative), each followed by its numbers"),
            }
        };
    } else try l.err(1102, m.pos, "path layer '{s}' needs \"d\"", .{id});
    if (m.get("fill_rule")) |v| {
        const got = try l.enumOrExpr(FillRule, v, "fill_rule", scope);
        layer.fill_rule = got.lit orelse .nonzero;
        layer.fill_rule_expr = got.expr;
    }
    const boxed = m.get("box") != null;
    if (m.get("fit")) |v| {
        if (!boxed) try l.errHint(1101, v.pos, "fit only applies to a path with a \"box\"", "add a box, or remove fit: without a box the path is drawn in canvas coordinates");
        const got = try l.enumOrExpr(PathFit, v, "fit", scope);
        layer.path_fit = got.lit orelse .contain;
        layer.path_fit_expr = got.expr;
    }
    if (m.get("view_box")) |v| {
        if (!boxed) try l.errHint(1101, v.pos, "view_box only applies to a path with a \"box\"", "add a box, or remove view_box: without a box the path is drawn in canvas coordinates");
        if (v.data == .array and v.data.array.len == 4) {
            var props: [4]Prop = undefined;
            var ok = true;
            for (v.data.array, 0..) |*vn, i| {
                const p = try l.prop(vn, .number, if (i % 2 == 0) sx else sy);
                if (p) |q| props[i] = q else ok = false;
            }
            if (ok) layer.view_box = props;
        } else try l.err(1103, v.pos, "view_box must be an array [x, y, w, h]", .{});
    }
}

/// The text of a template without `{…}` holes; null when it has any.
fn literalText(arena: Allocator, t: expr.Template) Allocator.Error!?[]const u8 {
    for (t.parts) |part| if (part != .lit) return null;
    if (t.parts.len == 1) return t.parts[0].lit;
    var out: std.ArrayList(u8) = .empty;
    for (t.parts) |part| try out.appendSlice(arena, part.lit);
    return out.items;
}

/// The `args` of a group that includes component `pt`: one per param of
/// the component, the default where an arg is left out [1103, 1117, 1118].
/// `repeat.columns` and the fields that go with it; adds `col`, `row` and
/// (with `cell`) `cell` to the loop names.
fn repeatGrid(l: *Loader, rn: *const Node, scope: *const expr.Scope, locals: *std.ArrayList(expr.Symbol)) Allocator.Error!?RepeatGrid {
    const arena = l.arena;
    const sx = Loader.withAxis(scope, .x);
    const sy = Loader.withAxis(scope, .y);
    try locals.append(arena, .{ .name = "col", .ty = .number });
    try locals.append(arena, .{ .name = "row", .ty = .number });
    const columns = (try l.prop(rn.get("columns").?, .number, scope)) orelse return null;
    var g: RepeatGrid = .{ .columns = columns };
    if (rn.get("rows")) |v| g.rows = try l.prop(v, .number, scope);
    if (rn.get("origin")) |v| {
        const got = try l.enumOrExpr(GridOrigin, v, "repeat origin", scope);
        g.origin = got.lit orelse .@"top-left";
        g.origin_expr = got.expr;
    }
    if (rn.get("cell")) |cn| if (try l.expectObject(cn, "repeat.cell")) {
        try l.checkFields(cn, &.{ "w", "h", "gap", "row_gap" }, "repeat.cell");
        if (cn.get("w")) |v| g.cell_w = try l.prop(v, .number, &sx) else try l.err(1102, cn.pos, "repeat.cell needs \"w\"", .{});
        if (cn.get("h")) |v| g.cell_h = try l.prop(v, .number, &sy) else try l.err(1102, cn.pos, "repeat.cell needs \"h\"", .{});
        if (cn.get("gap")) |v| g.gap = try l.prop(v, .number, &sx);
        if (cn.get("row_gap")) |v| g.row_gap = try l.prop(v, .number, &sy);
        try locals.append(arena, .{ .name = "cell", .ty = .{ .item = &cell_def } });
        g.cell = true;
    };
    return g;
}

fn compileArgs(l: *Loader, m: *const Node, pt: *const Part, scope: *const expr.Scope) Allocator.Error![]const Arg {
    const arena = l.arena;
    var given: []const Node.Field = &.{};
    var at = if (m.get("include")) |v| v.pos else m.pos;
    if (m.get("args")) |an| {
        at = an.pos;
        if (try l.expectObject(an, "args")) given = an.data.object;
    }
    var names: std.ArrayList([]const u8) = .empty;
    for (pt.params) |p| try names.append(arena, p.name);
    for (given) |f| {
        for (pt.params) |p| {
            if (std.mem.eql(u8, p.name, f.key)) break;
        } else {
            const hint = diag.suggest(arena, f.key, names.items) orelse if (pt.params.len == 0)
                "the component has no params; declare it in the component's \"params\""
            else
                try std.fmt.allocPrint(arena, "its params are {s}", .{try std.mem.join(arena, ", ", names.items)});
            try l.errHint(1117, f.key_pos, try std.fmt.allocPrint(arena, "'{s}' is not a param of component '{s}'", .{ f.key, pt.file }), hint);
        }
    }
    var args: std.ArrayList(Arg) = .empty;
    for (pt.params) |*p| {
        const v: ?*const Node = for (given) |*f| {
            if (std.mem.eql(u8, f.key, p.name)) break &f.value;
        } else null;
        if (v) |n| {
            if (try compileArg(l, p, n, scope)) |a| try args.append(arena, a);
        } else if (p.default) |dv| {
            try args.append(arena, .{ .name = p.name, .param = p, .literal = dv, .pos = at });
        } else {
            try l.errHint(1118, at, try std.fmt.allocPrint(arena, "component '{s}' needs a value for its param '{s}'", .{ pt.file, p.name }), try std.fmt.allocPrint(arena, "add \"args\": {{ \"{s}\": ... }} to the group, or give the param a \"default\" in the component", .{p.name}));
        }
    }
    return args.items;
}

/// One arg: a number or true/false is a literal, a string an expression
/// (seen from the group), an array or object a list literal [1103, 3003].
fn compileArg(l: *Loader, p: *const Param, n: *const Node, scope: *const expr.Scope) Allocator.Error!?Arg {
    const arena = l.arena;
    var a: Arg = .{ .name = p.name, .param = p, .pos = n.pos };
    switch (p.kind) {
        .list => {
            if (n.data == .array or n.data == .object) {
                switch (try convertJson(arena, p, n)) {
                    .ok => |v| a.literal = v,
                    .bad => |msg| {
                        try l.err(1103, n.pos, "arg '{s}': {s}", .{ p.name, msg });
                        return null;
                    },
                }
                return a;
            }
            const what = try std.fmt.allocPrint(arena, "arg '{s}'", .{p.name});
            const src = (try l.listSource(n, what, scope)) orelse return null;
            const want = p.item.?;
            if (!src.def.sameShape(want)) {
                var fields: std.ArrayList([]const u8) = .empty;
                for (want.names, want.types) |fname, ft| try fields.append(arena, try std.fmt.allocPrint(arena, "{s} ({s})", .{ fname, ft.toType().name() }));
                try l.errHint(3003, n.pos, try std.fmt.allocPrint(arena, "arg '{s}': the list's items do not have the fields of the param's items", .{p.name}), try std.fmt.allocPrint(arena, "the items need the fields {s}, in this order", .{try std.mem.join(arena, ", ", fields.items)}));
                return null;
            }
            a.prop = src.prop;
            return a;
        },
        .text, .@"enum", .image => {
            a.prop = (try textArg(l, p, n, scope)) orelse return null;
            return a;
        },
        else => {
            a.prop = (try l.prop(n, p.ty, scope)) orelse return null;
            return a;
        },
    }
}

/// A text, enum or image arg: an expression giving text (or an image).
/// A bare word is a name, so fixed text needs quotes [1103, 3002, 3003].
fn textArg(l: *Loader, p: *const Param, n: *const Node, scope: *const expr.Scope) Allocator.Error!?Prop {
    const arena = l.arena;
    const quote_hint = "fixed text is quoted inside the string: \"'Fire'\"";
    if (n.data != .string) {
        try l.errHint(1103, n.pos, try std.fmt.allocPrint(arena, "arg '{s}' must be an expression string, found {s}", .{ p.name, n.kindName() }), quote_hint);
        return null;
    }
    try l.note(n.pos, if (p.kind == .image) null else .text, false, scope);
    var problem: ?expr.Problem = null;
    const node = expr.parse(arena, n.data.string, 0, &problem) catch |e| switch (e) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Invalid => {
            var pr = problem.?;
            if (pr.hint == null) pr.hint = quote_hint;
            try l.exprProblem(n.pos, pr);
            return null;
        },
    };
    var c: expr.Checker = .{ .scope = scope, .problem = &problem };
    const t = c.check(node) catch |e| switch (e) {
        error.OutOfMemory => return error.OutOfMemory,
        error.Invalid => {
            var pr = problem.?;
            if (pr.code == 3002 and pr.hint == null) pr.hint = quote_hint;
            try l.exprProblem(n.pos, pr);
            return null;
        },
    };
    if (!(t == .text or (p.kind == .image and t == .image))) {
        try l.exprProblem(n.pos, .{
            .code = 3003,
            .start = node.start,
            .end = node.end,
            .message = try std.fmt.allocPrint(arena, "arg '{s}' needs {s}, the expression gives a {s}", .{ p.name, if (p.kind == .image) "text or an image" else "text", t.name() }),
        });
        return null;
    }
    return .{ .node = node, .pos = n.pos };
}

/// Whether a `bold` or `italic` field can switch the style on: present and
/// not a literal false.
fn styleSet(v: ?*const json.Node) bool {
    const n = v orelse return false;
    return !(n.data == .bool and !n.data.bool);
}

/// A font name must be "default" or declared in `fonts` [4004].
fn checkFontName(l: *Loader, d: *const Design, s: []const u8, pos: u32) Allocator.Error!void {
    if (std.mem.eql(u8, s, "default") or d.findFont(s) != null) return;
    var names: std.ArrayList([]const u8) = .empty;
    try names.append(l.arena, "default");
    for (d.fonts) |f| try names.append(l.arena, f.name);
    try l.errHint(4004, pos, try std.fmt.allocPrint(l.arena, "font '{s}' is not declared in \"fonts\"", .{s}), diag.suggest(l.arena, s, names.items));
}

pub fn constProp(arena: Allocator, v: Value, pos: u32) Allocator.Error!?Prop {
    const node = try arena.create(expr.Node);
    node.* = .{ .start = 0, .end = 0, .data = switch (v) {
        .number => |x| .{ .number = x },
        .color => |c| .{ .color = c },
        .bool => |b| .{ .boolean = b },
        else => unreachable,
    } };
    return .{ .node = node, .pos = pos };
}

test "load a small design" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "params": { "level": { "type": "integer", "default": 3 } },
        \\  "layers": [
        \\    { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": "100%", "h": "100%" }, "fill": "#FF0000" },
        \\    { "id": "t", "type": "text", "text": "Lv {level}", "at": { "x": "@bg.bounds.cx", "y": 5 }, "colour": "#000000" },
        \\    { "id": "t2", "type": "text", "extends": "t", "at": { "y": "lvl" } }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 2), diags.errorCount());
    try std.testing.expectEqual(@as(u16, 1101), diags.items.items[0].code);
    try std.testing.expectEqualStrings("/layers/1/colour", diags.items.items[0].path);
    try std.testing.expectEqualStrings("did you mean 'color'?", diags.items.items[0].hint.?);
    try std.testing.expectEqual(@as(u16, 3002), diags.items.items[1].code);
    try std.testing.expectEqualStrings("/layers/2/at/y", diags.items.items[1].path);
    try std.testing.expectEqual(@as(u32, 9), diags.items.items[1].line);
    try std.testing.expectEqual(@as(usize, 3), d.layers.len);
}

test "fonts as strings or objects with a path and note" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "fonts": {
        \\    "serif": "assets/fonts/Serif.ttf",
        \\    "body": { "path": "assets/fonts/Body.ttf", "note": "Body text for rules cards" }
        \\  },
        \\  "layers": [
        \\    { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "#FF0000" }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expectEqual(@as(usize, 2), d.fonts.len);
    try std.testing.expectEqualStrings("serif", d.fonts[0].name);
    try std.testing.expectEqualStrings("assets/fonts/Serif.ttf", d.fonts[0].path);
    try std.testing.expectEqualStrings("body", d.fonts[1].name);
    try std.testing.expectEqualStrings("assets/fonts/Body.ttf", d.fonts[1].path);
}

test "font objects reject unknown fields" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "fonts": { "body": { "path": "assets/fonts/Body.ttf", "nte": "typo" } },
        \\  "layers": [
        \\    { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "#FF0000" }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 1), diags.errorCount());
    try std.testing.expectEqual(@as(u16, 1101), diags.items.items[0].code);
    try std.testing.expectEqual(@as(usize, 1), d.fonts.len);
}

test "dividers and param groups" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "params": { "atk": { "type": "integer", "default": 3, "group": "Stats" } },
        \\  "layers": [
        \\    { "id": "stats", "type": "divider", "label": "Stats" },
        \\    { "id": "g", "type": "group", "layers": [
        \\      { "id": "inner", "type": "divider" },
        \\      { "id": "bg", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "#FF0000" }
        \\    ] },
        \\    { "id": "stats", "type": "divider", "fill": "#000000" },
        \\    { "id": "x", "type": "rect", "extends": "inner" },
        \\    { "id": "y", "type": "rect", "box": { "x": "@stats.box.x", "y": 0, "w": 1, "h": 1 } }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqualStrings("Stats", d.params[0].group.?);
    try std.testing.expectEqual(@as(usize, 4), diags.errorCount());
    try std.testing.expectEqual(@as(u16, 1108), diags.items.items[0].code);
    try std.testing.expectEqual(@as(u16, 1101), diags.items.items[1].code);
    try std.testing.expectEqual(@as(u16, 1112), diags.items.items[2].code);
    try std.testing.expectEqual(@as(u16, 3002), diags.items.items[3].code);
    // Only the group and its rect are compiled.
    try std.testing.expectEqual(@as(usize, 3), d.layers.len);
}

test "colour tags are accepted on every layer kind and not inherited" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "layers": [
        \\    { "id": "d", "type": "divider", "tag": "gray" },
        \\    { "id": "g", "type": "group", "tag": "blue", "layers": [
        \\      { "id": "bg", "type": "rect", "tag": "red", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "#FF0000" }
        \\    ] },
        \\    { "id": "x", "type": "rect", "extends": "bg" },
        \\    { "id": "t", "type": "text", "tag": "green", "at": { "x": 0, "y": 0 }, "text": "a", "size": 10 }
        \\  ]
        \\}
    ;
    _ = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 0), diags.items.items.len);
}

test "list lookups by key and list counts" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "params": {
        \\    "stats": { "type": "list", "item": { "name": "text", "value": "number" }, "default": [] },
        \\    "rows": { "type": "list", "item": { "label": "text", "x": "number", "y": "number" }, "default": [] },
        \\    "nums": { "type": "list", "item": { "n": "number" }, "default": [] }
        \\  },
        \\  "layers": [
        \\    { "id": "a", "type": "rect", "box": { "x": "stats.Speed * 2", "y": "stats['Power']", "w": "rows.top.x", "h": 1 } },
        \\    { "id": "b", "type": "rect", "repeat": { "count": "stats" }, "box": { "x": "stats[i].value", "y": 0, "w": 1, "h": 1 } },
        \\    { "id": "c", "type": "text", "text": "{stats.Speed}", "at": { "x": "nums.k", "y": 0 } },
        \\    { "id": "d", "type": "rect", "box": { "x": "stats[true]", "y": "Stats.speed", "w": 1, "h": 1 } }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    _ = d;
    // nums has no text field; stats[true] is not a number or text; Stats is not a lowercase name.
    try std.testing.expectEqual(@as(usize, 3), diags.errorCount());
    try std.testing.expectEqualStrings("/layers/2/at/x", diags.items.items[0].path);
    try std.testing.expectEqualStrings("/layers/3/box/x", diags.items.items[1].path);
    try std.testing.expectEqualStrings("/layers/3/box/y", diags.items.items[2].path);
}

test "a design function may wrap the built-in it hides" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "params": { "title": { "type": "text", "default": "x" }, "sum": { "type": "number", "default": 2 } },
        \\  "functions": { "round": { "args": { "v": "number" }, "expr": "round(v * 2) / 2" } },
        \\  "layers": [
        \\    { "id": "a", "type": "rect", "box": { "x": "round(sum)", "y": 0, "w": "len(title)", "h": 1 } }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expectEqual(@as(usize, 1), diags.items.items.len);
    try std.testing.expectEqual(@as(u16, 1113), diags.items.items[0].code);
    try std.testing.expectEqual(@as(usize, 1), d.functions.len);
}

test "functions see constants after one that reads a layer, unless they use it" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "consts": { "gap": 4, "edge": "@r.bounds.right", "tile": "gap * 10", "past": "edge + tile", "list": [1, 2] },
        \\  "functions": { "at": { "args": ["i"], "expr": "i * tile + gap + len(list)" } },
        \\  "layers": [
        \\    { "id": "r", "type": "rect", "box": { "x": "at(1)", "y": 0, "w": 10, "h": 10 } },
        \\    { "id": "s", "type": "rect", "box": { "x": "past", "y": 0, "w": 10, "h": 10 } }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 0), diags.items.items.len);
    try std.testing.expectEqual(@as(usize, 5), d.consts.len);
    try std.testing.expectEqualStrings("tile", d.consts[1].name);
    try std.testing.expect(!d.consts[2].reads_layers);
    try std.testing.expect(d.consts[3].reads_layers);
    try std.testing.expect(d.consts[4].reads_layers);
    try std.testing.expectEqual(@as(usize, 1), d.functions.len);

    // A function cannot use a constant that reads a layer.
    var diags2 = diag.List.init(a);
    const bad =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "consts": { "edge": "@r.bounds.right", "past": "edge + 1" },
        \\  "functions": { "at": { "args": ["i"], "expr": "i * past" } },
        \\  "layers": [{ "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 } }]
        \\}
    ;
    _ = try load(a, &diags2, "t.design.json", bad);
    try std.testing.expectEqual(@as(usize, 1), diags2.errorCount());
}

test "translate: false only on text params and text item fields" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "params": {
        \\    "code": { "type": "text", "default": "", "translate": false },
        \\    "n": { "type": "number", "default": 1, "translate": false },
        \\    "rows": { "type": "list", "default": [], "item": { "a": { "type": "text", "translate": false }, "b": "text", "c": { "type": "number", "translate": true } } }
        \\  },
        \\  "layers": []
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 2), diags.errorCount());
    try std.testing.expect(!d.params[0].translate);
    const def = d.params[2].item.?;
    try std.testing.expect(!def.translated(0));
    try std.testing.expect(def.translated(1));
    try std.testing.expect(!def.translated(2));
}

test "enum fields: names, expressions and misspelt names" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "params": { "pos": { "type": "text", "default": "center" } },
        \\  "layers": [
        \\    { "id": "a", "type": "rect", "anchor": "bottom-right", "box": { "x": 0, "y": 0, "w": 1, "h": 1 } },
        \\    { "id": "b", "type": "rect", "anchor": "pos", "box": { "x": 0, "y": 0, "w": 1, "h": 1 } },
        \\    { "id": "c", "type": "image", "src": "x.png", "fit": "pos == 'center' ? 'cover' : 'contain'", "box": { "x": 0, "y": 0, "w": 1, "h": 1 } },
        \\    { "id": "d", "type": "rect", "anchor": "centre", "box": { "x": 0, "y": 0, "w": 1, "h": 1 } }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 1), diags.errorCount());
    try std.testing.expectEqual(@as(u16, 1103), diags.items.items[0].code);
    try std.testing.expectEqualStrings("did you mean 'center'?", diags.items.items[0].hint.?);
    try std.testing.expectEqual(Anchor.@"bottom-right", d.layers[0].anchor);
    try std.testing.expect(d.layers[0].anchor_expr == null);
    try std.testing.expect(d.layers[1].anchor_expr != null);
    try std.testing.expect(d.layers[2].fit_expr != null);
}

fn countCode(diags: *const diag.List, code: u16) usize {
    var n: usize = 0;
    for (diags.items.items) |d| {
        if (d.code == code) n += 1;
    }
    return n;
}

test "clip_to names a shape layer drawn once [1116, 3002, 3005]" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const ok =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "layers": [
        \\    { "id": "mask", "type": "ellipse", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "visible": false },
        \\    { "id": "pic", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "clip_to": "mask" },
        \\    { "id": "g", "type": "group", "clip_to": "mask", "layers": [] },
        \\    { "id": "row", "type": "group", "repeat": { "count": 2 }, "layers": [
        \\      { "id": "cell", "type": "polygon", "points": [[0, 0], [5, 0], [0, 5]] },
        \\      { "id": "inner", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "clip_to": "cell" }
        \\    ] },
        \\    { "id": "whole", "type": "group", "clip_to": "cell2", "repeat": { "count": 2 }, "layers": [
        \\      { "id": "cell2", "type": "rect", "box": { "x": 0, "y": 0, "w": 5, "h": 5 } }
        \\    ] }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", ok);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expectEqual(@as(?usize, 0), d.layers[1].clip_layer);
    try std.testing.expectEqual(@as(?usize, 0), d.layers[2].clip_layer);
    try std.testing.expectEqual(d.findLayer("cell"), d.layers[d.findLayer("inner").?].clip_layer);

    const bad =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "layers": [
        \\    { "id": "words", "type": "text", "text": "x", "at": { "x": 0, "y": 0 } },
        \\    { "id": "a", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "clip_to": "words" },
        \\    { "id": "b", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "clip_to": "b" },
        \\    { "id": "c", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "clip_to": "mask" },
        \\    { "id": "many", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "repeat": { "count": 2 } },
        \\    { "id": "d", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "clip_to": "many" },
        \\    { "id": "row", "type": "group", "repeat": { "count": 2 }, "layers": [
        \\      { "id": "cell", "type": "rect", "box": { "x": 0, "y": 0, "w": 5, "h": 5 } }
        \\    ] },
        \\    { "id": "e", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "clip_to": "cell" },
        \\    { "id": "f", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "clip_to": 3 }
        \\  ]
        \\}
    ;
    diags = diag.List.init(a);
    _ = try load(a, &diags, "t.design.json", bad);
    try std.testing.expectEqual(@as(usize, 2), countCode(&diags, 1116));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 3002));
    try std.testing.expectEqual(@as(usize, 2), countCode(&diags, 3005));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 1103));
}

test "a stroke without a fill is warned about (1114), a fill or gradient is not" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "layers": [
        \\    { "id": "frame", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "stroke": { "width": 2 } },
        \\    { "id": "ring", "type": "ellipse", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "stroke": { "width": 2 } },
        \\    { "id": "line", "type": "polygon", "closed": false, "points": [[0, 0], [5, 5]], "stroke": { "width": 2 } },
        \\    { "id": "ok1", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "stroke": { "width": 2 }, "fill": "#00000000" },
        \\    { "id": "ok2", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "stroke": { "width": 2 }, "gradient": { "stops": [{ "color": "#000000", "at": 0 }, { "color": "#FFFFFF", "at": 1 }] } },
        \\    { "id": "ok3", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 } }
        \\  ]
        \\}
    ;
    _ = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expectEqual(@as(usize, 2), countCode(&diags, 1114));
}

test "list constants: empty, mixed and ragged lists are errors; layer reading consts are accepted" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "consts": {
        \\    "empty": [],
        \\    "mixed": [1, "a"],
        \\    "ragged": [{ "a": 1 }, { "b": 2 }],
        \\    "ok": [{ "a": 1 }, { "a": 2 }],
        \\    "edge": "@r.bounds.right",
        \\    "after": "edge + 1"
        \\  },
        \\  "layers": [
        \\    { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "#FF0000" }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 3), diags.errorCount());
    try std.testing.expectEqual(@as(usize, 3), d.consts.len);
    try std.testing.expectEqualStrings("ok", d.consts[0].name);
    try std.testing.expect(d.consts[0].value != null);
    try std.testing.expect(d.consts[1].reads_layers);
    try std.testing.expect(d.consts[2].reads_layers);
}

test "typed constants: types the checker sees, and every error" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const ok =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "consts": {
        \\    "types": { "type": "list", "item": "color", "value": ["#E33", "#3A3"] },
        \\    "names": { "type": "list", "item": "text", "value": ["Fire", "Ice"] },
        \\    "none": { "type": "list", "item": "number", "value": [] },
        \\    "rows": { "type": "list", "item": { "name": "text", "kind": { "type": "enum", "options": ["a", "b"] }, "cost": "number" }, "value": [{ "name": "x", "cost": 1 }, { "name": "y", "kind": "b", "cost": 2 }] },
        \\    "accent": { "type": "color", "value": "#112233" },
        \\    "prefix": { "type": "text", "value": "No. " },
        \\    "old": [1, 2],
        \\    "plain": "accent"
        \\  },
        \\  "layers": [
        \\    { "id": "r", "type": "rect", "box": { "x": "len(types) + sum(none) + rows.y.cost + old[1].value", "y": 0, "w": 10, "h": 10 }, "fill": "types[1]", "visible": "has(names, 'Ice') and names[0] == 'Fire' and names.Ice == 'Ice' and rows[0].kind == 'a'" },
        \\    { "id": "g", "type": "group", "repeat": { "each": "types", "item": "c" }, "layers": [
        \\      { "id": "e", "type": "ellipse", "box": { "x": 0, "y": 0, "w": 5, "h": 5 }, "fill": "c", "stroke": { "color": "last(types)" } }
        \\    ] },
        \\    { "id": "t", "type": "text", "text": "{prefix}{join(names, ', ')}", "at": { "x": 0, "y": 20 }, "color": "plain" }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", ok);
    try std.testing.expectEqual(@as(usize, 0), diags.items.items.len);
    try std.testing.expectEqual(@as(usize, 8), d.consts.len);
    const types = d.const_symbols[0].ty.list;
    try std.testing.expect(types.bare and types.types[0] == .color);
    try std.testing.expectEqual(@as(usize, 2), d.consts[0].value.?.list.len);
    try std.testing.expect(d.const_symbols[3].ty.list.find("kind") != null);
    // A left-out enum field is its first option.
    try std.testing.expectEqualStrings("a", d.consts[3].value.?.list[0][1].text);
    try std.testing.expect(d.const_symbols[4].ty == .color);
    try std.testing.expectEqualStrings("No. ", d.consts[5].value.?.text);
    // An untyped scalar list keeps items with a `value` field.
    try std.testing.expect(!d.const_symbols[6].ty.list.bare);
    try std.testing.expect(d.const_symbols[7].ty == .color);

    const bad =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "consts": {
        \\    "a": { "type": "colour", "value": "#FFF" },
        \\    "b": { "value": 1 },
        \\    "c": { "type": "color" },
        \\    "d": { "type": "color", "value": "accent" },
        \\    "e": { "type": "number", "value": "1" },
        \\    "f": { "type": "list", "value": [] },
        \\    "g": { "type": "list", "item": "color", "value": ["#FFF", 1] },
        \\    "h": { "type": "list", "item": "enum", "value": [] },
        \\    "i": { "type": "list", "item": "color", "value": "#FFF" },
        \\    "j": { "type": "list", "item": { "n": "number" }, "value": [{ "n": "x" }, { "m": 1 }, 3] },
        \\    "k": { "type": "text", "value": "x", "item": "text" },
        \\    "l": { "type": "list", "item": {}, "value": [] },
        \\    "m": { "type": "text", "value": "x", "extra": 1 },
        \\    "n": { "type": "list", "item": "color", "value": ["#FFF"] }
        \\  },
        \\  "layers": [
        \\    { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "n[0].value" }
        \\  ]
        \\}
    ;
    var d2 = diag.List.init(a);
    _ = try load(a, &d2, "t.design.json", bad);
    var codes: std.ArrayList(u16) = .empty;
    for (d2.items.items) |x| try codes.append(a, x.code);
    try std.testing.expectEqualSlices(u16, &.{ 1103, 1102, 1102, 1103, 1103, 1102, 1103, 1103, 1103, 1103, 1103, 1103, 1101, 1103, 1101, 3003 }, codes.items);
    try std.testing.expectEqualStrings("/consts/g/value/1", d2.items.items[6].path);
    try std.testing.expectEqualStrings("item 1 of 'g' must be a color like \"#RRGGBB\", found a number", d2.items.items[6].message);
    try std.testing.expectEqualStrings("/consts/j/value/0/n", d2.items.items[9].path);
}

test "polygon point runs: shapes of the entries are checked when the design loads" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "params": { "pts": { "type": "list", "item": { "px": "number", "py": "number" }, "default": [] } },
        \\  "layers": [
        \\    { "id": "ok1", "type": "polygon", "points": { "each": "pts", "item": "q", "x": "q.px", "y": "q.py" } },
        \\    { "id": "ok2", "type": "polygon", "points": [[0, 0], { "count": 3, "x": "i * 10", "y": "10" }] },
        \\    { "id": "both", "type": "polygon", "points": [{ "count": 3, "each": "pts", "x": "0", "y": "0" }] },
        \\    { "id": "nox", "type": "polygon", "points": [{ "count": 3, "y": "0" }] },
        \\    { "id": "badeach", "type": "polygon", "points": [{ "each": "1 + 1", "x": "0", "y": "0" }] },
        \\    { "id": "item", "type": "polygon", "points": [{ "count": 3, "item": "q", "x": "0", "y": "0" }] },
        \\    { "id": "unknown", "type": "polygon", "points": [{ "count": 3, "x": "j", "y": "0" }] },
        \\    { "id": "few", "type": "polygon", "points": [[0, 0], [1, 1]] }
        \\  ]
        \\}
    ;
    _ = try load(a, &diags, "t.design.json", src);
    // both: 1111; nox: 1102; badeach: 3003; item: 1101; unknown: 3002; few: 1109.
    try std.testing.expectEqual(@as(usize, 6), diags.errorCount());
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 1111));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 1102));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 3003));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 1101));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 3002));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 1109));
}

test "text bold and italic: booleans or expressions; style fonts need markup, bold or italic" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "fonts": { "b": "b.ttf", "i": "i.ttf", "bi": "bi.ttf" },
        \\  "params": { "rare": { "type": "bool", "default": false } },
        \\  "layers": [
        \\    { "id": "lit", "type": "text", "text": "x", "at": { "x": 0, "y": 0 }, "bold": true, "font_bold": "b" },
        \\    { "id": "ex", "type": "text", "text": "x", "at": { "x": 0, "y": 0 }, "bold": "rare", "italic": "not rare", "font_bold": "b", "font_italic": "i", "font_bold_italic": "bi" },
        \\    { "id": "off", "type": "text", "text": "x", "at": { "x": 0, "y": 0 }, "bold": false, "font_bold": "b" },
        \\    { "id": "it", "type": "text", "text": "x", "at": { "x": 0, "y": 0 }, "italic": true, "font_bold": "b", "font_bold_italic": "bi" }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    try std.testing.expect(d.layers[0].bold != null and d.layers[0].italic == null);
    try std.testing.expect(d.layers[1].bold != null and d.layers[1].italic != null);
    // `off`: font_bold with a literal false; `it`: font_bold and font_bold_italic without bold.
    try std.testing.expectEqual(@as(usize, 3), countCode(&diags, 1101));

    var diags2 = diag.List.init(a);
    _ = try load(a, &diags2, "t.design.json",
        \\{ "format": 1, "name": "t", "canvas": { "width": 10, "height": 10 },
        \\  "layers": [ { "id": "t", "type": "text", "text": "x", "at": { "x": 0, "y": 0 }, "bold": 3 } ] }
    );
    try std.testing.expect(diags2.errorCount() > 0);
}

fn testLayers(a: Allocator, diags: *diag.List, comptime layers: []const u8) Allocator.Error!*Design {
    return load(a, diags, "t.design.json", "{ \"format\": 1, \"name\": \"t\", \"canvas\": { \"width\": 100, \"height\": 100 }, \"layers\": [" ++ layers ++ "] }");
}

test "repeat grids: columns, rows, cell and origin; col, row and cell names [1101, 1102, 1111, 3002]" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const d = try testLayers(a, &diags,
        \\{ "id": "g", "type": "group", "repeat": { "count": 5, "index": "f", "columns": 3, "rows": 2, "cell": { "w": 10, "h": "10 + 2", "gap": 1 }, "origin": "bottom-right" },
        \\  "translate": { "x": "cell.x + col", "y": "cell.y + row + f" }, "layers": [
        \\  { "id": "r", "type": "rect", "box": { "x": "cell.w", "y": "cell.h", "w": "col", "h": "row" } }
        \\] },
        \\{ "id": "whole", "type": "rect", "repeat": { "columns": 2, "rows": 2 }, "box": { "x": "col", "y": "row", "w": 1, "h": 1 } }
    );
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    const g = d.layers[0].repeat.?.grid.?;
    try std.testing.expect(g.cell);
    try std.testing.expectEqual(GridOrigin.@"bottom-right", g.origin);
    try std.testing.expect(d.layers[2].repeat.?.count == null);
    try std.testing.expect(!d.layers[2].repeat.?.grid.?.cell);

    // cell without repeat.cell, rows without columns, cell without h,
    // columns alone, count and each together.
    diags = diag.List.init(a);
    _ = try testLayers(a, &diags,
        \\{ "id": "a", "type": "rect", "repeat": { "count": 4, "columns": 2 }, "box": { "x": "cell.x", "y": 0, "w": 1, "h": 1 } },
        \\{ "id": "b", "type": "rect", "repeat": { "count": 4, "rows": 2 }, "box": { "x": 0, "y": 0, "w": 1, "h": 1 } },
        \\{ "id": "c", "type": "rect", "repeat": { "count": 4, "columns": 2, "cell": { "w": 1 } }, "box": { "x": 0, "y": 0, "w": 1, "h": 1 } },
        \\{ "id": "e", "type": "rect", "repeat": { "columns": 2 }, "box": { "x": 0, "y": 0, "w": 1, "h": 1 } },
        \\{ "id": "f", "type": "rect", "repeat": { "count": 2, "each": "[1]", "columns": 2 }, "box": { "x": 0, "y": 0, "w": 1, "h": 1 } }
    );
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 3002));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 1101));
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 1102));
    try std.testing.expectEqual(@as(usize, 2), countCode(&diags, 1111));
    for (diags.items.items) |x| if (x.code == 3002) {
        try std.testing.expect(std.mem.indexOf(u8, x.hint.?, "repeat.cell") != null);
    };
}

test "grid layout: tracks as numbers, expressions, auto and fr [1101, 1102, 1103]" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const d = try testLayers(a, &diags,
        \\{ "id": "g", "type": "group", "layout": { "direction": "grid", "columns": [20, "canvas.w / 10", "auto", "2fr", "0.5fr"], "w": 90, "gap": 2, "row_gap": 3 }, "layers": [] },
        \\{ "id": "h", "type": "group", "layout": { "direction": "grid", "columns": "1 + 2" }, "layers": [] }
    );
    try std.testing.expectEqual(@as(usize, 0), diags.errorCount());
    const t = d.layers[0].flow.?.tracks;
    try std.testing.expectEqual(@as(usize, 5), t.len);
    try std.testing.expect(t[0] == .fixed and t[1] == .fixed and t[2] == .auto);
    try std.testing.expectEqual(@as(f64, 2), t[3].fr);
    try std.testing.expectEqual(@as(f64, 0.5), t[4].fr);
    try std.testing.expect(d.layers[1].flow.?.columns_n != null);

    diags = diag.List.init(a);
    _ = try testLayers(a, &diags,
        \\{ "id": "a", "type": "group", "layout": { "direction": "grid" }, "layers": [] },
        \\{ "id": "b", "type": "group", "layout": { "direction": "row", "columns": 2, "w": 10 }, "layers": [] },
        \\{ "id": "c", "type": "group", "layout": { "direction": "grid", "columns": ["2 fr", "0fr", true, []] }, "layers": [] },
        \\{ "id": "e", "type": "group", "layout": { "direction": "grid", "columns": [] }, "layers": [] }
    );
    try std.testing.expectEqual(@as(usize, 1), countCode(&diags, 1102));
    try std.testing.expectEqual(@as(usize, 2), countCode(&diags, 1101));
    try std.testing.expectEqual(@as(usize, 5), countCode(&diags, 1103));
}

test "fr shares" {
    try std.testing.expectEqual(@as(?f64, 1), frShare("1fr"));
    try std.testing.expectEqual(@as(?f64, 2.5), frShare("2.5fr"));
    try std.testing.expectEqual(@as(?f64, null), frShare("fr"));
    try std.testing.expectEqual(@as(?f64, null), frShare("0fr"));
    try std.testing.expectEqual(@as(?f64, null), frShare(".5fr"));
    try std.testing.expect(looksLikeFr("2 fr") and looksLikeFr(".5fr") and !looksLikeFr("my_fr") and !looksLikeFr("1 + fr"));
}

test "tracking, text gradients, stroke gradients and conic gradients" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var diags = diag.List.init(a);
    const src =
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "layers": [
        \\    { "id": "t", "type": "text", "text": "Hi", "at": { "x": 0, "y": 0 }, "tracking": -0.05, "gradient": { "type": "conic", "angle": 45, "stops": ["#FF0000", "#0000FF"] }, "stroke": { "width": 2, "gradient": { "stops": ["#000000", "#FFFFFF"] } } },
        \\    { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "#FFFFFF", "stroke": { "width": 2, "gradient": { "type": "radial", "stops": ["#000000", "#FFFFFF"] } } }
        \\  ]
        \\}
    ;
    const d = try load(a, &diags, "t.design.json", src);
    try std.testing.expectEqual(@as(usize, 0), diags.items.items.len);
    const t = d.layers[0];
    try std.testing.expect(t.tracking != null);
    try std.testing.expectEqual(GradientKind.conic, t.gradient.?.kind);
    try std.testing.expect(t.gradient.?.angle != null);
    try std.testing.expectEqual(GradientKind.linear, t.stroke.?.gradient.?.kind);
    try std.testing.expectEqual(GradientKind.radial, d.layers[1].stroke.?.gradient.?.kind);

    var bad = diag.List.init(a);
    _ = try load(a, &bad, "t.design.json",
        \\{
        \\  "format": 1,
        \\  "name": "t",
        \\  "canvas": { "width": 100, "height": 50 },
        \\  "layers": [
        \\    { "id": "r", "type": "rect", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "#FFFFFF", "stroke": { "gradient": { "type": "radial", "angle": 10, "stops": ["#000000", "#FFFFFF"] } } },
        \\    { "id": "e", "type": "ellipse", "box": { "x": 0, "y": 0, "w": 10, "h": 10 }, "fill": "#FFFFFF", "stroke": { "gradient": { "type": "spiral", "stops": ["#000000"] } } },
        \\    { "id": "t", "type": "text", "text": "Hi", "at": { "x": 0, "y": 0 }, "tracking": "'wide'" }
        \\  ]
        \\}
    );
    try std.testing.expectEqual(@as(usize, 1), countCode(&bad, 1101));
    // The unknown type and the single stop.
    try std.testing.expectEqual(@as(usize, 2), countCode(&bad, 1103));
    try std.testing.expect(bad.errorCount() >= 3);
}
