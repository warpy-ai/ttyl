import Foundation

/// What a merge card can offer when its pull request is one of a set: the
/// mate opened one pull request per repository from the same branch, and
/// they merge together (mirrors app/src/lib/merge-set.ts).
public enum SetChoice: Equatable, Sendable {
    /// No set, merge as before.
    case lone
    /// Every open one is green.
    case ready
    /// Some are green and some aren't, so the owner chooses.
    case mixed
    /// None is green yet: wait, or merge them all anyway.
    case none
    /// The owner already said to wait for all of them.
    case waiting
}

extension MergeView {
    public func liveSet(_ p: SetPr) -> Bool { p.state == .open || p.state == .draft }

    public var setChoice: SetChoice {
        guard !set.isEmpty else { return .lone }
        if waiting { return .waiting }
        let open = set.filter(liveSet)
        let green = open.filter { $0.green == true }.count
        if green == open.count { return .ready }
        return green == 0 ? .none : .mixed
    }
}

extension SetPr {
    /// The dot beside a set row.
    public var mark: (glyph: String, ok: Bool?) {
        if state == .merged { return ("✓", nil) }
        if state == .draft { return ("◌", nil) }
        if let green { return ("●", green) }
        return ("○", nil)
    }
}
