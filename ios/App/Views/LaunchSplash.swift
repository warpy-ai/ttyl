import SwiftUI
import TtylKit

/// The launch splash, "Full moon" (docs/designs/splash.html, concept A): a
/// cover over home that starts as the launch screen's colour. Pools of mate
/// tint develop in dither cells, ttyl's mark comes in with a dithered glow
/// and waxes to a full moon, and the moon opens into the hole that home
/// shows through. The cells are the `splash` shader in Dither.metal, the
/// timing is TtylKit's `Splash`.
struct LaunchSplash: View {
    /// When the splash started. Until then the cover holds its first frame.
    let start: Date?
    /// Each stage as the cover first draws it, so home can arrive on the
    /// very frame the moon opens.
    var onStage: (Splash.Stage) -> Void = { _ in }
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        GeometryReader { geo in
            TimelineView(.animation) { ctx in
                let t = start.map { ctx.date.timeIntervalSince($0) } ?? 0
                let f = Splash.frame(at: t, width: geo.size.width, height: geo.size.height)
                ZStack {
                    Rectangle()
                        .fill(Theme.bg)
                        .colorEffect(shader(f, time: t, size: geo.size))
                    if f.stage == .arriving {
                        MoonMark(wax: f.wax)
                            .frame(width: 64 * Splash.markScale, height: 64 * Splash.markScale)
                            .scaleEffect(0.94 + 0.06 * f.appear)
                            .opacity(f.appear)
                    }
                }
                .onChange(of: f.stage, initial: true) { _, stage in onStage(stage) }
            }
        }
        .ignoresSafeArea()
    }

    private func shader(_ f: Splash.Frame, time: Double, size: CGSize) -> Shader {
        let moon = Splash.moon(width: size.width, height: size.height)
        return ShaderLibrary.splash(
            .float2(size), .float(time), .float(f.stage == .arriving ? 0 : 1),
            .float(f.develop), .float(f.glow), .float(f.glowReach),
            .color(scheme == .dark ? MoonMark.cream[0] : .white),
            .float2(moon.x, moon.y), .float(f.radius), .float(f.hole), .float(Splash.rim), .float(f.open),
            .color(MoonMark.cream[0]), .color(MoonMark.cream[1]),
            .colorArray((0..<9).map { Theme.tint(slot: $0) }))
    }
}

/// ttyl's mark from the app icon (ios/scripts/app-icon.svg): a crescent
/// and an orb on the icon's 64-unit grid. `wax` slides the shade off the
/// moon and the orb away with it: 0 is the icon's crescent, 1 a full moon.
struct MoonMark: View {
    var wax: Double

    static let cream = [Color(hex: 0xFFF3D6), Color(hex: 0xD9BF86)]
    static let blue = [Color(hex: 0xA9D3FF), Color(hex: 0x3F8FE6)]

    var body: some View {
        Canvas { ctx, size in
            let u = size.width / 64
            func disc(_ x: Double, _ y: Double, _ r: Double) -> Path {
                Path(ellipseIn: CGRect(x: (x - r) * u, y: (y - r) * u, width: 2 * r * u, height: 2 * r * u))
            }
            let moon = disc(35.77, 32, 21).subtracting(disc(44.5 + 34 * wax, 27.5 - 14 * wax, 18.56))
            ctx.fill(moon, with: .linearGradient(
                Gradient(colors: Self.cream),
                startPoint: CGPoint(x: 14 * u, y: 11 * u), endPoint: CGPoint(x: 53 * u, y: 53 * u)))
            ctx.opacity = 1 - wax
            ctx.fill(disc(41 + 20 * wax, 31 - 8 * wax, 6.2), with: .radialGradient(
                Gradient(colors: Self.blue),
                center: CGPoint(x: 39 * u, y: 28.8 * u), startRadius: 0, endRadius: 9.92 * u))
        }
    }
}

extension EnvironmentValues {
    /// True while the launch splash covers home, before its moon opens.
    /// Home holds its entrance until then: the comb unfolds and the rows blur
    /// in (`launchArrival`) as the hole grows.
    var launchCovered: Bool {
        get { self[LaunchCoveredKey.self] }
        set { self[LaunchCoveredKey.self] = newValue }
    }
}

private struct LaunchCoveredKey: EnvironmentKey {
    static let defaultValue = false
}

extension View {
    /// One of home's rows: hidden under the launch splash, it blurs in once
    /// the moon opens, `order` rows after the top one.
    func launchArrival(_ order: Int) -> some View {
        modifier(LaunchArrival(order: order))
    }
}

private struct LaunchArrival: ViewModifier {
    let order: Int
    @Environment(\.launchCovered) private var covered

    func body(content: Content) -> some View {
        content
            .opacity(covered ? 0 : 1)
            .blur(radius: covered ? 8 : 0)
            .animation(.easeOut(duration: Splash.arrive).delay(Double(order) * Splash.stagger), value: covered)
    }
}
