import Foundation

/// The launch splash, "Full moon" (concept A in docs/designs/splash.html),
/// as a function of time. A field of mate tints develops from the launch
/// colour, ttyl's mark comes in with a dithered glow and waxes to a full
/// moon, and then the moon opens: it breaks into cells and grows into the
/// hole that home shows through. Times are seconds since launch. Lengths
/// are points on a screen `width` by `height`, with the mark at its centre.
public enum Splash {
    /// The moon starts to open, and home starts to arrive under it.
    public static let lift = 0.8
    /// How long the hole takes to grow past the screen's corners.
    public static let reveal = 0.55
    /// Nothing covers home from here on.
    public static let duration = lift + reveal
    /// From `lift`, home's rows blur in `stagger` apart, top to bottom, each
    /// taking `arrive`.
    public static let stagger = 0.016, arrive = 0.3
    /// The width of the band of tints on the hole's rim.
    public static let rim = 16.0
    /// Points per unit of the app icon's 64-unit grid (ios/scripts/app-icon.svg).
    public static let markScale = 2.0

    /// The icon's moon disc: its centre's distance right of the icon's
    /// centre, and its radius, in icon units.
    static let moonOffset = 35.77 - 32, moonRadius = 21.0

    public enum Stage: Equatable, Sendable {
        /// The field develops, and the whole mark comes in and waxes.
        case arriving
        /// The full moon, in cells, opens into the hole and grows.
        case opening
        /// Home alone.
        case gone
    }

    public struct Frame: Equatable, Sendable {
        public var stage: Stage
        /// How far the tint field has developed from the launch colour, 0 to 1.
        public var develop: Double
        /// The mark's opacity, 0 to 1. It grows from 94 % to full size with it.
        public var appear: Double
        /// 0 is the icon's crescent, 1 a full moon.
        public var wax: Double
        /// The dithered glow around the mark while it arrives: its strength,
        /// 0 to 1, and how far it reaches.
        public var glow: Double
        public var glowReach: Double
        /// The moon's radius. Once it opens it grows past every corner.
        public var radius: Double
        /// How many of the moon's cells have opened, 0 to 1.
        public var open: Double

        /// Inside this distance from the moon's centre the opened cells show
        /// home. The band of tints runs from here to `rim` further out.
        public var hole: Double { radius - Splash.rim * 0.4 }
    }

    /// The moon's centre, with the icon centred on the screen.
    public static func moon(width: Double, height: Double) -> (x: Double, y: Double) {
        (width / 2 + moonOffset * markScale, height / 2)
    }

    public static func frame(at t: Double, width: Double, height: Double) -> Frame {
        let stage: Stage = t < lift ? .arriving : t < duration ? .opening : .gone
        let appear = smooth((t - 0.05) / 0.28)
        let wax = inOut((t - 0.34) / 0.4)
        let c = moon(width: width, height: height)
        let start = moonRadius * markScale
        let far = hypot(max(c.x, width - c.x), max(c.y, height - c.y)) + 30
        let grown = clamp((t - lift) / reveal)
        return Frame(
            stage: stage,
            develop: smooth(t / 0.32),
            appear: appear,
            wax: wax,
            glow: stage == .arriving ? 0.55 * appear + 0.2 * wax : 0,
            glowReach: 64 + 30 * wax,
            radius: start + (far - start) * grown * grown,
            open: clamp((t - lift) / 0.16))
    }

    private static func clamp(_ x: Double) -> Double { min(1, max(0, x)) }

    private static func smooth(_ x: Double) -> Double {
        let x = clamp(x)
        return x * x * (3 - 2 * x)
    }

    private static func inOut(_ x: Double) -> Double {
        let x = clamp(x)
        return x < 0.5 ? 4 * x * x * x : 1 - pow(-2 * x + 2, 3) / 2
    }
}
