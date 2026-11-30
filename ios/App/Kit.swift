import SwiftUI
import UIKit
import TtylKit

// The phone's design kit (the "ttyl iPhone, next" research page): one set
// of motion curves and haptics, glass for floating chrome, the mate tile,
// and the shimmer on a step that is running now.

/// Animation curves. Reduce Motion swaps any of them for a short fade.
enum Motion {
    /// Taps, toggles, chips.
    static let snappy = Animation.snappy(duration: 0.22)
    /// Cards and panels moving.
    static let smooth = Animation.smooth(duration: 0.35)
    /// Something arriving: a new step, a badge.
    static let bouncy = Animation.bouncy(duration: 0.45, extraBounce: 0.08)

    static func pick(_ a: Animation, reduce: Bool) -> Animation {
        reduce ? .easeInOut(duration: 0.12) : a
    }
}

/// The haptic for each kind of moment, so the whole app feels the same.
enum Haptic {
    /// A light tap: selection, moving a mate.
    static func tap() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    /// A message went out.
    static func send() { UIImpactFeedbackGenerator(style: .soft).impactOccurred() }
    /// Allowed, renamed, merged.
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    /// Denied, stopped.
    static func warn() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
}

extension Theme {
    /// The card colour of the kit, a step above the background.
    static let card = Color(hex: 0x19191E)

    /// The dot colour for a mate's state, or nil for none.
    static func dot(_ s: BubbleState) -> Color? {
        switch s {
        case .ask: return ask
        case .working: return running
        case .error: return error
        case .reply: return ok
        case .settled, .later, .held: return nil
        }
    }
}

// ---- glass ---------------------------------------------------------------

/// Liquid Glass on iOS 26, and a thin material with a hairline before it.
struct GlassBackground<S: Shape>: ViewModifier {
    let shape: S

#if compiler(>=6.2)
    @ViewBuilder
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.glassEffect(.regular.interactive(), in: shape)
        } else {
            fallback(content)
        }
    }
#else
    func body(content: Content) -> some View {
        fallback(content)
    }
#endif

    private func fallback(_ content: Content) -> some View {
        content
            .background(.ultraThinMaterial, in: shape)
            .overlay(shape.stroke(Color.white.opacity(0.12), lineWidth: 0.6))
    }
}

extension View {
    func glass<S: Shape>(_ shape: S) -> some View { modifier(GlassBackground(shape: shape)) }
    func glassCircle() -> some View { glass(Circle()) }
    func glassCapsule() -> some View { glass(Capsule()) }

    /// The kit's card: #19191E, radius 26, a hairline.
    func kitCard(_ radius: CGFloat = 26, border: Color = .white.opacity(0.07)) -> some View {
        background(Theme.card, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(border, lineWidth: 0.8))
    }

    /// A moving highlight across text that is happening right now.
    func shimmer(_ active: Bool = true) -> some View { modifier(Shimmer(active: active)) }
}

/// A 44 pt glass circle with an SF Symbol: the navbar's buttons.
struct GlassIcon: View {
    let systemName: String
    var size: CGFloat = 44
    var weight: Font.Weight = .semibold

    var body: some View {
        Image(systemName: systemName)
            .font(.system(size: size * 0.38, weight: weight))
            .foregroundStyle(Theme.text)
            .frame(width: size, height: size)
            .glassCircle()
            .contentShape(Circle())
    }
}

/// Presses shrink a little, on the kit's snappy curve.
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.94 : 1)
            .animation(Motion.snappy, value: configuration.isPressed)
    }
}

// ---- the mate tile ---------------------------------------------------------

/// A mate as the kit draws it: its glyph in its tint on a tinted tile, with
/// a dot for how it is doing.
struct MateTile: View {
    let mate: Mate
    let state: BubbleState
    var size: CGFloat = 40
    var round = false
    /// The status dot; off where a ring already says it.
    var dot = true

    var body: some View {
        let tint = Theme.tint(slot: mate.slot)
        let shape = RoundedRectangle(cornerRadius: round ? size / 2 : size * 0.3, style: .continuous)
        ZStack {
            shape.fill(tint.opacity(0.14))
            shape.stroke(tint.opacity(0.22), lineWidth: 0.8)
            GlyphShape(slot: mate.slot)
                .stroke(tint, style: StrokeStyle(lineWidth: max(1.3, size / 26), lineCap: .round, lineJoin: .round))
                .frame(width: size * 0.52, height: size * 0.52)
        }
        .frame(width: size, height: size)
        .saturation(state == .held ? 0 : 1)
        .opacity(state.dim ? 0.6 : 1)
        .overlay(alignment: .bottomTrailing) {
            if dot, let c = Theme.dot(state) {
                let d = max(8, size * 0.26)
                Circle().fill(c)
                    .frame(width: d, height: d)
                    .overlay(Circle().stroke(Theme.bg, lineWidth: max(2, d * 0.22)))
                    .offset(x: d * 0.25, y: d * 0.25)
                    .transition(.scale.combined(with: .opacity))
            }
        }
        .animation(Motion.bouncy, value: state)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(mate.label), \(MateBubble.describe(state))"))
    }
}

// ---- shimmer ---------------------------------------------------------------

struct Shimmer: ViewModifier {
    var active: Bool
    @State private var phase: CGFloat = -0.6
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @ViewBuilder
    func body(content: Content) -> some View {
        if active && !reduceMotion {
            content
                .overlay {
                    GeometryReader { g in
                        LinearGradient(colors: [.clear, Color.white.opacity(0.75), .clear],
                                       startPoint: .leading, endPoint: .trailing)
                            .frame(width: g.size.width * 0.5)
                            .offset(x: phase * g.size.width)
                    }
                    .mask { content }
                    .allowsHitTesting(false)
                }
                .onAppear {
                    phase = -0.6
                    withAnimation(.linear(duration: 1.7).repeatForever(autoreverses: false)) { phase = 1.1 }
                }
        } else {
            content
        }
    }
}

// ---- zoom ------------------------------------------------------------------

extension View {
    /// Marks where a pushed screen zooms out of. Before iOS 18, nothing.
    @ViewBuilder
    func zoomSource(id: String, in ns: Namespace.ID) -> some View {
        if #available(iOS 18, *) {
            matchedTransitionSource(id: id, in: ns)
        } else {
            self
        }
    }

    /// Pushes this screen with a zoom from its source. Before iOS 18, a push.
    @ViewBuilder
    func zoomDestination(id: String, in ns: Namespace.ID) -> some View {
        if #available(iOS 18, *) {
            navigationTransition(.zoom(sourceID: id, in: ns))
        } else {
            self
        }
    }
}
