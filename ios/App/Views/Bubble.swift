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

/// A mate as a round bubble: its tinted glyph inside a ring that shows how
/// it's doing, with a small badge.
struct MateBubble: View {
    let mate: Mate
    let state: BubbleState
    var size: CGFloat = 60
    var badge = true

    var body: some View {
        let tint = Theme.tint(slot: mate.slot)
        let ringWidth = max(2, size * 0.045)
        ZStack {
            Circle().fill(tint.opacity(0.16))
                .padding(ringWidth * 2.2)
            GlyphShape(slot: mate.slot)
                .stroke(tint, style: StrokeStyle(lineWidth: max(1.2, size / 34), lineCap: .round, lineJoin: .round))
                .frame(width: size * 0.42, height: size * 0.42)
            ring(width: ringWidth)
        }
        .frame(width: size, height: size)
        .saturation(state == .held ? 0 : 1)
        .opacity(state.dim ? 0.55 : 1)
        .overlay(alignment: .topTrailing) {
            if badge && size >= 40 { badgeView }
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
                Circle().stroke(Theme.running.opacity(0.25), lineWidth: width)
                Circle().trim(from: 0, to: 0.7)
                    .stroke(Theme.running, style: StrokeStyle(lineWidth: width, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
        case .held:
            Circle().stroke(Theme.held, lineWidth: width)
        case .settled, .later:
            Circle().stroke(Color.white.opacity(0.14), lineWidth: width)
        }
    }

    @ViewBuilder
    private var badgeView: some View {
        let d = max(14, size * 0.28)
        switch state {
        case .ask:
            badgeCircle(Theme.ask, d) { Text("?").font(.system(size: d * 0.62, weight: .bold)) }
        case .error:
            badgeCircle(Theme.error, d) { Text("!").font(.system(size: d * 0.62, weight: .bold)) }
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
        case .working, .settled:
            EmptyView()
        }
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
        }
    }
}

/// The tiny bubble for a helper, orbiting its parent on the home screen.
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
