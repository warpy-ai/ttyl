import SwiftUI
import TtylKit

/// An icon from SVG path data on the canvas's 24 pt grid, scaled to fit:
/// the canvas's own icons, where no SF Symbol is a near match. Stroke it
/// with `PathIcon.stroke(_:size:)` for the canvas's line weight.
struct PathIcon: Shape {
    let d: String

    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 24
        let ox = rect.midX - 12 * s, oy = rect.midY - 12 * s
        func p(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: ox + x * s, y: oy + y * s) }
        var path = Path()
        for op in GlyphCache.ops(d) {
            switch op {
            case .move(let x, let y): path.move(to: p(x, y))
            case .line(let x, let y): path.addLine(to: p(x, y))
            case .cubic(let x1, let y1, let x2, let y2, let x, let y):
                path.addCurve(to: p(x, y), control1: p(x1, y1), control2: p(x2, y2))
            case .close: path.closeSubpath()
            }
        }
        return path
    }

    /// The icon at `size` points, stroked `width` on its 24 pt grid, round
    /// caps and joins, as the canvas draws its icons.
    func stroke(_ color: Color, size: CGFloat, width: CGFloat = 1.8) -> some View {
        stroke(color, style: StrokeStyle(lineWidth: width * size / 24, lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size)
    }

    // ---- the canvas's icons ------------------------------------------------

    static let search = "M11 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14M20 20l-4-4"
    static let plus = "M12 5v14M5 12h14"
    static let compose = "M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"
    static let cube = "M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10"
    static let projects = "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5"
    static let inbox = "M4 13l2.5-8h11L20 13v6H4zM4 13h5l1 2h4l1-2h5"
    static let artifacts = "M8 4h10a2 2 0 0 1 2 2v10M5 8h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"
    static let settings = "M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6M19 12l2-1-1-3-2 .2-1.4-1.4.2-2-3-1-1 2h-2l-1-2-3 1 .2 2L5.6 7.2 3.6 7 3 10l2 1v2l-2 1 1 3 2-.2 1.4 1.4-.2 2 3 1 1-2h2l1 2 3-1-.2-2 1.4-1.4 2 .2 1-3-2-1z"
}

/// A mate's clip glyph on the canvas's `.mt` tile: a rounded square of its
/// tint at 16% over the ground, an inset hairline of the tint, the glyph at
/// 62% of the tile.
struct MateTile: View {
    let slot: Int
    var size: CGFloat = Theme.Metric.updateGlyph

    var body: some View {
        let tint = Theme.tint(slot: slot)
        let glyph = size * 0.62
        GlyphShape(slot: slot)
            .stroke(tint, style: StrokeStyle(lineWidth: glyph / 12, lineCap: .round, lineJoin: .round))
            .frame(width: glyph, height: glyph)
            .tile(tint, size: size, edge: 0.3)
    }
}

/// The Captain's mark: its cap on a tile shaped like a mate's, in ink where
/// a mate has its tint.
struct CaptainGlyph: View {
    var size: CGFloat = Theme.Metric.updateGlyph

    var body: some View {
        PathIcon(d: Glyph.captain)
            .stroke(Theme.text, size: size * 0.62, width: 2)
            .tile(Theme.text, size: size, edge: 0.3)
    }
}

/// A project's mark: the canvas's cube on a tile of the tint its number
/// picks.
struct ProjectMark: View {
    let n: Int
    var size: CGFloat = Theme.Metric.projectMark
    /// The cube's size: the canvas draws 17 pt on a 30 pt tile, 13 on 24
    /// and 18 on 34. `nil` keeps the 30 pt tile's ratio.
    var cube: CGFloat?

    /// The slots project 1, 2, 3… take, in the canvas's order.
    private static let slots = [5, 4, 6, 7, 3, 0, 1, 2, 8]

    static func tint(_ n: Int) -> Color { Theme.tint(slot: slots[((n - 1) % 9 + 9) % 9]) }

    var body: some View {
        let tint = Self.tint(n)
        PathIcon(d: PathIcon.cube)
            .stroke(tint, size: cube ?? size * 17 / 30, width: 2)
            .tile(tint, size: size, edge: 0.4)
    }
}

private extension View {
    /// The canvas's tile under a glyph: `tint` at 16% over the ground and
    /// an inset hairline of it at `edge`.
    func tile(_ tint: Color, size: CGFloat, edge: Double) -> some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.3, style: .circular)
        return frame(width: size, height: size)
            .background(tint.opacity(0.16), in: shape)
            .overlay(shape.strokeBorder(tint.opacity(edge), lineWidth: 0.7))
            .accessibilityHidden(true)
    }
}
