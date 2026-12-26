import Foundation

/// Whether a conversation keeps its end in view as it grows. It does until
/// you scroll up to read back, and again once you return to the end.
public struct ScrollFollow: Equatable, Sendable {
    /// Where the conversation stands on the screen.
    public struct Place: Equatable, Sendable {
        /// How far the end is below the bottom of the screen's part.
        public var below: Double
        /// The conversation's whole height.
        public var content: Double
        /// The height of the part on screen.
        public var viewport: Double

        public init(below: Double, content: Double, viewport: Double) {
            self.below = below; self.content = content; self.viewport = viewport
        }
    }

    /// Closer to the end than this is at the end.
    public static let near = 12.0

    public private(set) var on = true

    public init() {}

    /// You asked for the end: a tap on the arrow, or your own message.
    public mutating func resume() { on = true }

    /// The conversation moved from `old` to `new`. Answers whether to
    /// scroll to the end now. Only a scroll changes `below` while both
    /// heights stay; anything else is the words or the keyboard growing.
    public mutating func moved(from old: Place, to new: Place) -> Bool {
        let grew = abs(new.content - old.content) > 0.5 || abs(new.viewport - old.viewport) > 0.5
        if new.below <= Self.near {
            on = true
        } else if !grew, new.below > old.below {
            on = false
        }
        return on && grew && new.below > 0.5
    }
}
