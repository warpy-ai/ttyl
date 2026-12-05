import SwiftUI
import TtylKit

/// How a mate's cell looks. Asks are amber, errors red, working blue,
/// stalled a dashed grey ring, idle half opacity; a reply waits for you in
/// ink. A mate's own tint is its glyph, never its status.
enum CellState: Equatable {
    case asks, error, reply, stalled, working, idle

    init(_ bubble: BubbleState, status: MateStatus) {
        switch bubble {
        case .ask: self = .asks
        case .error: self = .error
        case .reply: self = status == .stalled ? .stalled : .reply
        case .working: self = status == .stalled ? .stalled : .working
        case .settled, .later, .held: self = .idle
        }
    }

    /// The orb inside the cell and its colour: only a mate that needs you or
    /// is working gets one.
    var orb: (kind: MatrixOrb.Kind, color: Color)? {
        switch self {
        case .asks: return (.listening, Theme.ask)
        case .error: return (.broken, Theme.error)
        case .stalled: return (.stalled, Theme.dim)
        case .working: return (.thinking, Theme.running)
        case .reply, .idle: return nil
        }
    }
}

/// A mate as a round cell: its glyph in its tint, a ring for its state, and
/// the matrix orb running inside the circle. An ask or an error carries a
/// badge; an error shakes once when it lands.
struct StatusCell: View {
    let mate: Mate
    let state: CellState
    var size: CGFloat = 44
    @State private var shakes = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let tint = Theme.tint(slot: mate.slot)
        ZStack {
            Circle().fill(Theme.surface)
            GlyphShape(slot: mate.slot)
                .stroke(tint, style: StrokeStyle(lineWidth: size / 26, lineCap: .round, lineJoin: .round))
                .frame(width: size * 0.45, height: size * 0.45)
            if let orb = state.orb {
                // Different mates breathe out of step.
                MatrixOrb(kind: orb.kind, color: orb.color, phase: Double(mate.number) * 1.3)
            }
            ring
        }
        .frame(width: size, height: size)
        .overlay(alignment: .topTrailing) { badge }
        .opacity(state == .idle ? 0.5 : 1)
        .keyframeAnimator(initialValue: CGFloat(0), trigger: shakes) { content, x in
            content.offset(x: x)
        } keyframes: { _ in
            Motion.shake(reduce: reduceMotion)
        }
        .onChange(of: state == .error) { _, crashed in
            if crashed { shakes += 1 }
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var ring: some View {
        switch state {
        case .asks: Circle().strokeBorder(Theme.ask, lineWidth: 2)
        case .error: Circle().strokeBorder(Theme.error, lineWidth: 2)
        case .reply: Circle().strokeBorder(Theme.text, lineWidth: 1.5)
        case .stalled: Circle().strokeBorder(Theme.faint, style: StrokeStyle(lineWidth: 1.5, dash: [3, 3]))
        case .working, .idle: Circle().strokeBorder(Theme.edge, lineWidth: 1)
        }
    }

    @ViewBuilder
    private var badge: some View {
        switch state {
        case .asks: badge("?", Theme.ask)
        case .error: badge("!", Theme.error)
        case .reply, .stalled, .working, .idle: EmptyView()
        }
    }

    private func badge(_ mark: String, _ color: Color) -> some View {
        Text(verbatim: mark)
            .font(.system(size: 10, weight: .bold))
            .foregroundStyle(Theme.bg)
            .frame(width: 16, height: 16)
            .background(color, in: Circle())
            .overlay(Circle().stroke(Theme.bg, lineWidth: 2))
            .offset(x: 4, y: -4)
    }
}

/// The Mac's voice orb, small: a 7×7 grid of dots whose size follows a
/// field that moves with the state. Asks listen, work thinks (three blobs
/// orbiting), a stall breathes slowly, an error holds still. It runs at 30
/// frames a second at most, and draws one still frame under Reduce Motion
/// or with Floating off.
struct MatrixOrb: View {
    enum Kind { case listening, thinking, stalled, broken }

    let kind: Kind
    let color: Color
    /// Seconds added to the clock, so orbs side by side differ.
    var phase: Double = 0
    @State private var onScreen = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(Prefs.floating) private var floating = true

    var body: some View {
        let moving = kind != .broken && floating && !reduceMotion && onScreen
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moving)) { ctx in
            let time = moving ? ctx.date.timeIntervalSinceReferenceDate + phase : 0
            Canvas { g, size in draw(&g, size, time) }
        }
        .onAppear { onScreen = true }
        .onDisappear { onScreen = false }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func draw(_ g: inout GraphicsContext, _ size: CGSize, _ time: Double) {
        let side = min(size.width, size.height)
        let spacing = side * 0.74 / 6, maxR = spacing * 0.6
        var dots = Path()
        for iy in 0..<7 {
            for ix in 0..<7 {
                let nx = Double(ix - 3) / 3, ny = Double(iy - 3) / 3, d = hypot(nx, ny)
                if d > 1.12 { continue }
                let r = maxR * exp(-d * d * 1.7) * min(1, max(0, Self.intensity(kind, nx, ny, d, time)))
                if r < 0.17 { continue }
                let x = size.width / 2 + CGFloat(ix - 3) * spacing, y = size.height / 2 + CGFloat(iy - 3) * spacing
                dots.addEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
            }
        }
        g.fill(dots, with: .color(color))
    }

    /// The three blobs a thinking orb turns: radius, speed, start, spread.
    private static let blobs: [(r: Double, v: Double, p: Double, sp: Double)] =
        [(0.62, 2.2, 0, 0.42), (0.4, -1.7, 2.1, 0.36), (0.8, 1.15, 4, 0.34)]

    /// How lit the dot at (`x`, `y`) is, 0 to 1, `d` from the centre.
    private static func intensity(_ kind: Kind, _ x: Double, _ y: Double, _ d: Double, _ t: Double) -> Double {
        switch kind {
        case .listening:
            let env = 0.22 + 0.78 * (0.45 + 0.55 * (0.5 + 0.5 * sin(t * 0.62 + 0.4))) * (0.5 + 0.5 * sin(t * 1.9 + 1.1))
            return 0.32 + env * (0.34 + 0.38 * (0.5 + 0.5 * sin(d * 4.2 - t * 3)))
        case .stalled:
            return 0.18 + 0.22 * (0.5 + 0.5 * sin(t * 0.8 + d * 2))
        case .thinking:
            let h = blobs.reduce(0.0) { h, o in
                let a = t * o.v + o.p
                let dx = x - cos(a) * o.r, dy = y - sin(a) * o.r
                return h + exp(-(dx * dx + dy * dy) / (o.sp * o.sp))
            }
            return 0.26 + 0.8 * min(1, h)
        case .broken:
            return sin(x * 9.1 + y * 5.3) > 0.1 ? 0.95 : 0.25
        }
    }
}
