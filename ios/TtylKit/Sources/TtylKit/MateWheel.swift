import Foundation

/// The mate switcher under the iPhone's composer. Up to `visible` mates sit
/// in a row; past that they turn into a wheel you spin sideways, `visible`
/// spokes in view, the one in the middle picked and biggest, the others
/// smaller and fainter the further out they sit.
public enum MateWheel {
    /// The most mates in view at once.
    public static let visible = 5

    /// Whether `count` mates spin as a wheel rather than sit in a row.
    public static func spins(_ count: Int) -> Bool { count > visible }

    /// How a spoke looks `offset` spokes from the middle (fractional while
    /// the wheel turns): full size and opacity in the middle, then smaller
    /// and fainter outward, gone just past the edge of the window.
    public static func lens(offset: Double) -> Honeycomb.Lens {
        let t = abs(offset)
        let edge = Double(visible) / 2
        let scale = max(0.55, 1 - 0.18 * min(t, edge))
        let opacity = max(0, min(1, 1 - 0.32 * t - (t > edge ? 0.5 * (t - edge) : 0)))
        return Honeycomb.Lens(scale: scale, opacity: opacity)
    }
}
