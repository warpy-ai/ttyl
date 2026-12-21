import Foundation

/// The watch-style honeycomb: cells in a hex spiral from the center out,
/// and a fisheye that makes the bubbles near the middle of the screen big
/// and the ones at the edges small and faint.
public enum Honeycomb {
    /// Axial hex coordinates for `count` cells: the center, then ring 1
    /// (6 cells), ring 2 (12), and so on.
    public static func cells(_ count: Int) -> [(q: Int, r: Int)] {
        guard count > 0 else { return [] }
        var out: [(q: Int, r: Int)] = [(0, 0)]
        let dirs = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)]
        var ring = 1
        while out.count < count {
            var q = -ring, r = ring
            for d in dirs {
                for _ in 0..<ring {
                    out.append((q, r))
                    if out.count == count { return out }
                    q += d.0; r += d.1
                }
            }
            ring += 1
        }
        return out
    }

    /// The ring a cell from `cells` sits on: 0 for the center, 1 for the
    /// next six, 2 for the twelve after them.
    public static func ring(_ index: Int) -> Int {
        var ring = 0, end = 1
        while index >= end { ring += 1; end += 6 * ring }
        return ring
    }

    /// A cell's center in points, `spacing` apart.
    public static func point(q: Int, r: Int, spacing: Double) -> (x: Double, y: Double) {
        (spacing * (Double(q) + Double(r) / 2), spacing * 0.866 * Double(r))
    }

    /// How a bubble looks at `distance` points from the lens center.
    public struct Lens: Equatable, Sendable {
        public var scale: Double
        public var opacity: Double
    }

    /// The fisheye: full size within the middle, shrinking to a third at
    /// `falloff` points and beyond.
    public static func lens(distance: Double, falloff: Double) -> Lens {
        let t = min(1.5, distance / max(falloff, 1))
        let scale = max(0.34, 1 - t * t * 0.62)
        let opacity = max(0.22, min(1, 1.25 - t * 0.75))
        return Lens(scale: scale, opacity: opacity)
    }

    /// The cell whose center is nearest to `(x, y)`, for snapping after a
    /// drag. Returns its index into `cells`.
    public static func nearest(
        to x: Double, _ y: Double, cells: [(q: Int, r: Int)], spacing: Double
    ) -> Int? {
        var best: (i: Int, d: Double)?
        for (i, c) in cells.enumerated() {
            let p = point(q: c.q, r: c.r, spacing: spacing)
            let d = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y)
            if best == nil || d < best!.d { best = (i, d) }
        }
        return best?.i
    }

    /// The gentle float: a small offset that loops every few seconds,
    /// different for every bubble so neighbours never move together.
    /// `amplitude` is in points (1 to 3 looks alive without shifting the grid).
    public static func float(index: Int, time: Double, amplitude: Double) -> (dx: Double, dy: Double) {
        let period = 3.6 + Double((index * 37) % 17) / 10
        let phase = Double((index * 53) % 29) / 10
        let w = 2 * Double.pi / period
        let t = time + phase
        switch index % 3 {
        case 0: return (amplitude * 0.6 * sin(w * t), -amplitude * sin(w * t))
        case 1: return (-amplitude * 0.8 * sin(w * t), amplitude * 0.7 * cos(w * t))
        default: return (amplitude * 0.5 * sin(w * t), amplitude * 0.8 * sin(2 * w * t) * 0.6)
        }
    }

    /// Where a helper's small bubble sits around its parent: on an arc at
    /// the top right, `radius` points out.
    public static func satellite(index: Int, radius: Double) -> (dx: Double, dy: Double) {
        let angle = (-70.0 + Double(index) * 38.0) * Double.pi / 180
        return (radius * cos(angle), radius * sin(angle))
    }
}

/// Two fingers on a chat or a comb: pinching in closes a chat into its
/// comb, spreading on the comb opens it again. The page follows the
/// fingers down to `floor`; let go under `closes` and the comb takes
/// over, short of it and the page springs back.
public enum Pinch {
    /// The smallest the page shrinks while the fingers are down.
    public static let floor = 0.6
    /// The Captain chat's card at the canvas's mid-pinch (I4, frame 1).
    public static let card = 0.744

    /// The page's scale for the fingers' `magnification`.
    public static func zoom(_ magnification: Double) -> Double { min(1, max(floor, magnification)) }
    /// Let go here, the chat closes into the comb.
    public static func closes(_ magnification: Double) -> Bool { magnification < 0.85 }
    /// Let go here, the comb opens back into a chat.
    public static func spreads(_ magnification: Double) -> Bool { magnification > 1.2 }
    /// How far the comb has risen behind a page at `zoom`: 0 at rest, 1 at the card.
    public static func risen(_ zoom: Double) -> Double { min(1, max(0, (1 - zoom) / (1 - card))) }
}

/// Dragging the crew's comb about, as a map. The content is the cells'
/// centres and a margin round them. Along an axis where it all fits, the
/// comb holds still with its middle cell (the Captain) as near the screen's
/// middle as fits; where it doesn't, it pans until its edge meets the
/// screen's and stretches a little past it, as a scroll view does.
public enum CombPan {
    /// The comb's extent round its middle cell: `margin` past the outer centres.
    public static func extent(
        _ cells: [(q: Int, r: Int)], spacing: Double, margin: Double
    ) -> (x: ClosedRange<Double>, y: ClosedRange<Double>) {
        let points = cells.map { Honeycomb.point(q: $0.q, r: $0.r, spacing: spacing) }
        let xs = points.map(\.x), ys = points.map(\.y)
        return ((xs.min() ?? 0) - margin...(xs.max() ?? 0) + margin,
                (ys.min() ?? 0) - margin...(ys.max() ?? 0) + margin)
    }

    /// The pans along one axis that keep `content` over a view `size` long.
    /// When it fits, only one: the nearest to none that keeps it all inside.
    public static func range(_ content: ClosedRange<Double>, view size: Double) -> ClosedRange<Double> {
        let lo = size / 2 - content.upperBound, hi = -size / 2 - content.lowerBound
        guard lo < hi else {
            let still = clamp(0, hi...lo)
            return still...still
        }
        return lo...hi
    }

    public static func clamp(_ v: Double, _ range: ClosedRange<Double>) -> Double {
        min(range.upperBound, max(range.lowerBound, v))
    }

    /// A pan past `range` gives less and less, never more than `size`.
    public static func rubber(_ v: Double, _ range: ClosedRange<Double>, view size: Double) -> Double {
        func band(_ x: Double) -> Double { (1 - 1 / (x * 0.55 / max(size, 1) + 1)) * size }
        if v < range.lowerBound { return range.lowerBound - band(range.lowerBound - v) }
        if v > range.upperBound { return range.upperBound + band(v - range.upperBound) }
        return v
    }
}
