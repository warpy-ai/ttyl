import Foundation

/// One page of a workspace's story: one of its mates, whose newest word the
/// page shows.
public struct StoryPage: Equatable, Sendable, Identifiable {
    public var mate: Mate
    /// It needs you, is working, or has messages you haven't read.
    public var new: Bool
    public var id: String { mate.id }
}

extension Board {
    /// Workspace `n`'s story, newest first: a page for each of its own
    /// top-level mates that has something new. With nothing new, a page for
    /// each of them, so the story still says where every mate stands.
    public func story(of n: Int) -> [StoryPage] {
        let pages = mates.values
            .filter { !$0.isHelper && $0.workspace == n }
            .sorted { a, b in a.statusSince != b.statusSince ? a.statusSince > b.statusSince : a.number < b.number }
            .map { StoryPage(mate: $0, new: priority(of: $0) <= 3 || $0.unread > 0) }
        let fresh = pages.filter(\.new)
        return fresh.isEmpty ? pages : fresh
    }
}
