import SwiftUI
import TtylKit

/// A clip glyph from TtylKit, drawn on its 24 pt grid scaled to fit.
struct GlyphShape: Shape {
    let slot: Int

    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 24
        let ox = rect.midX - 12 * s, oy = rect.midY - 12 * s
        func p(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: ox + x * s, y: oy + y * s) }
        var path = Path()
        for shape in Glyph.shapes(slot: slot) {
            switch shape {
            case .path(let d):
                for op in GlyphCache.ops(d) {
                    switch op {
                    case .move(let x, let y): path.move(to: p(x, y))
                    case .line(let x, let y): path.addLine(to: p(x, y))
                    case .cubic(let x1, let y1, let x2, let y2, let x, let y):
                        path.addCurve(to: p(x, y), control1: p(x1, y1), control2: p(x2, y2))
                    case .close: path.closeSubpath()
                    }
                }
            case .rect(let x, let y, let w, let h, let rx):
                path.addRoundedRect(
                    in: CGRect(x: ox + x * s, y: oy + y * s, width: w * s, height: h * s),
                    cornerSize: CGSize(width: rx * s, height: rx * s))
            case .circle(let cx, let cy, let r):
                path.addEllipse(in: CGRect(x: ox + (cx - r) * s, y: oy + (cy - r) * s, width: 2 * r * s, height: 2 * r * s))
            }
        }
        return path
    }
}

/// Parsed glyph paths, so a redraw doesn't parse them again.
enum GlyphCache {
    private static var cache: [String: [PathOp]] = [:]
    private static let lock = NSLock()

    static func ops(_ d: String) -> [PathOp] {
        lock.lock(); defer { lock.unlock() }
        if let ops = cache[d] { return ops }
        let ops = SVGPath.parse(d)
        cache[d] = ops
        return ops
    }
}

/// A mate as a round bubble: its tinted glyph on a disc, inside a ring that
/// shows how it's doing. In the honeycomb the halo carries the state, so the
/// badge is off there; elsewhere a small badge marks an ask or a crash.
struct MateBubble: View {
    let mate: Mate
    let state: BubbleState
    var size: CGFloat = 60
    var badge = true
    /// Where the working arc points, in radians.
    var spin: Double = 0
    /// Its host's letter, with more than one host (`Board.hostTag`).
    var hostTag: String? = nil

    var body: some View {
        let tint = Theme.tint(slot: mate.slot)
        let ringWidth = max(1.5, size * 0.05)
        ZStack {
            Circle().fill(Theme.surface)
            Circle().fill(tint.opacity(0.12)).padding(ringWidth * 1.8)
            GlyphShape(slot: mate.slot)
                .stroke(tint, style: StrokeStyle(lineWidth: max(1.2, size / 30), lineCap: .round, lineJoin: .round))
                .frame(width: size * 0.44, height: size * 0.44)
            ring(width: ringWidth)
        }
        .frame(width: size, height: size)
        .saturation(state == .held || state == .offline ? 0 : 1)
        .opacity(state.dim ? 0.6 : 1)
        .overlay(alignment: .topTrailing) {
            if badge && size >= 40 { badgeView }
        }
        .overlay(alignment: .bottomLeading) {
            if let hostTag, size >= 28 { hostTagView(hostTag) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(mate.label), \(Self.describe(state))"))
    }

    @ViewBuilder
    private func ring(width: CGFloat) -> some View {
        switch state {
        case .ask:
            Circle().stroke(Theme.ask, lineWidth: width)
        case .error:
            Circle().stroke(Theme.error, lineWidth: width)
        case .reply:
            Circle().stroke(Theme.text, lineWidth: width)
        case .working:
            ZStack {
                Circle().stroke(Theme.running.opacity(0.22), lineWidth: width)
                Circle().trim(from: 0, to: 0.3)
                    .stroke(Theme.running, style: StrokeStyle(lineWidth: width, lineCap: .round))
                    .rotationEffect(.radians(spin - .pi / 2))
            }
        case .held:
            Circle().stroke(Theme.held, lineWidth: width)
        case .offline:
            Circle().stroke(Theme.edge, style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
        case .settled, .later:
            Circle().stroke(Theme.edge, lineWidth: 1)
        }
    }

    @ViewBuilder
    private var badgeView: some View {
        let d = max(14, size * 0.28)
        switch state {
        case .ask:
            badgeCircle(Theme.ask, d) { Text(verbatim: "?").font(.system(size: d * 0.62, weight: .bold)) }
        case .error:
            badgeCircle(Theme.error, d) { Text(verbatim: "!").font(.system(size: d * 0.62, weight: .bold)) }
        case .reply:
            Circle().fill(Theme.text).frame(width: d * 0.62, height: d * 0.62)
                .overlay(Circle().stroke(Theme.bg, lineWidth: 2))
                .offset(x: -1, y: 1)
        case .later:
            badgeCircle(Theme.raised, d) {
                Image(systemName: "moon.fill").font(.system(size: d * 0.45)).foregroundStyle(Theme.dim)
            }
            .offset(y: size - d)
        case .held:
            badgeCircle(Theme.raised, d) {
                Image(systemName: "pause.fill").font(.system(size: d * 0.42)).foregroundStyle(Theme.dim)
            }
            .offset(y: size - d)
        case .offline:
            badgeCircle(Theme.raised, d) {
                Image(systemName: "wifi.slash").font(.system(size: d * 0.42)).foregroundStyle(Theme.dim)
            }
            .offset(y: size - d)
        case .working, .settled:
            EmptyView()
        }
    }

    /// The host's letter on a small plate at the bottom left.
    private func hostTagView(_ letter: String) -> some View {
        let d = max(13, size * 0.26)
        return Text(verbatim: letter)
            .font(Theme.mono(d * 0.6, .semibold))
            .foregroundStyle(Theme.dim)
            .frame(width: d, height: d)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: d * 0.3, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: d * 0.3, style: .continuous).stroke(Theme.bg, lineWidth: 1.5))
            .offset(x: -d * 0.1, y: d * 0.1)
            .accessibilityHidden(true)
    }

    private func badgeCircle<C: View>(_ color: Color, _ d: CGFloat, @ViewBuilder _ content: () -> C) -> some View {
        Circle().fill(color)
            .frame(width: d, height: d)
            .overlay(content().foregroundStyle(Theme.bg))
            .overlay(Circle().stroke(Theme.bg, lineWidth: 2))
            .offset(x: d * 0.15, y: -d * 0.15)
    }

    static func describe(_ s: BubbleState) -> String {
        switch s {
        case .ask: return t("needs your answer")
        case .error: return t("crashed")
        case .reply: return t("replied")
        case .working: return t("working")
        case .settled: return t("settled")
        case .later: return t("later")
        case .held: return t("waiting for the usage limit")
        case .offline: return t("offline")
        }
    }
}

/// A mate's glyph on a rounded tile of its tint: the icon in lists and headers.
struct GlyphTile: View {
    let slot: Int
    var size: CGFloat = 34

    var body: some View {
        let tint = Theme.tint(slot: slot)
        GlyphShape(slot: slot)
            .stroke(tint, style: StrokeStyle(lineWidth: max(1.3, size / 22), lineCap: .round, lineJoin: .round))
            .frame(width: size * 0.54, height: size * 0.54)
            .frame(width: size, height: size)
            .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// The tiny bubble for a helper, orbiting its parent in the honeycomb.
struct HelperDot: View {
    let state: BubbleState
    var size: CGFloat = 12

    var body: some View {
        Circle()
            .fill(state == .ask ? Theme.ask : Theme.running.opacity(0.3))
            .overlay(Circle().stroke(state == .ask ? Theme.ask : Theme.running, lineWidth: 1.5))
            .frame(width: size, height: size)
            .overlay(Circle().stroke(Theme.bg, lineWidth: 2).padding(-2))
    }
}

/// Wraps its children onto as many rows as they need (reason chips).
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
        let width = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for i in row.items {
                let s = subviews[i].sizeThatFits(.unspecified)
                subviews[i].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
                x += s.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row { var items: [Int] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = [Row()]
        for (i, v) in subviews.enumerated() {
            let s = v.sizeThatFits(.unspecified)
            if !rows[rows.count - 1].items.isEmpty && rows[rows.count - 1].width + spacing + s.width > width {
                rows.append(Row())
            }
            var r = rows[rows.count - 1]
            r.width += (r.items.isEmpty ? 0 : spacing) + s.width
            r.height = max(r.height, s.height)
            r.items.append(i)
            rows[rows.count - 1] = r
        }
        return rows
    }
}
