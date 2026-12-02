import Foundation

// Your edits and comments on a mate's doc (docs/ARTIFACTS-PHASE-3.md, C7
// and C10), the Mac's rules (app/src/lib/docEdit.ts) in Swift so the two
// can't drift. An edit is one state at a time, and ttyld refuses a save
// from a base that is no longer the latest, so a version the mate made
// meanwhile is never overwritten by accident. A comment stays pinned to the
// version and line you made it on; shown on another version, it follows
// its line through the diff between the two, or drifts off when that line
// changed.

/// Where your edit of a doc stands.
public enum DocEdit: Equatable, Sendable {
    case viewing
    /// Your text, edited from version `base`, whose text is `from`.
    case editing(base: Int, from: String, text: String, error: String? = nil)
    case saving(base: Int, from: String, text: String)
    /// Version `latest` came in while you edited `base`: your text waits for you to choose.
    case stale(base: Int, from: String, text: String, latest: Int)

    /// The edit after `e`. An event that doesn't apply where the edit stands leaves it as it is.
    public func next(_ e: DocEditEvent) -> DocEdit {
        switch (self, e) {
        case (.viewing, .edit(let base, let text)):
            return .editing(base: base, from: text, text: text)
        case (.editing(let base, let from, _, let error), .type(let text)):
            return .editing(base: base, from: from, text: text, error: error)
        case (.stale(let base, let from, _, let latest), .type(let text)):
            return .stale(base: base, from: from, text: text, latest: latest)
        case (.editing(let base, let from, let text, _), .save):
            return .saving(base: base, from: from, text: text)
        case (.saving(let base, let from, let text), .failed(let error, let latest)):
            return latest > base
                ? .stale(base: base, from: from, text: text, latest: latest)
                : .editing(base: base, from: from, text: text, error: error)
        // While saving, the new version may be the save's own: its answer decides.
        case (.editing(let base, let from, let text, _), .latest(let latest)) where latest > base:
            return .stale(base: base, from: from, text: text, latest: latest)
        case (.stale(let base, let from, let text, let was), .latest(let latest)) where latest > was:
            return .stale(base: base, from: from, text: text, latest: latest)
        case (.stale(_, _, _, let was), .rebase(let latest, let from, let text)) where latest == was:
            return .editing(base: latest, from: from, text: text)
        case (.saving, .cancel):
            return self
        case (_, .cancel):
            return .viewing
        default:
            return self
        }
    }

    /// Whether the edit holds text you changed, which throwing it away would lose.
    public var dirty: Bool {
        switch self {
        case .viewing: return false
        case .editing(_, let from, let text, _), .saving(_, let from, let text), .stale(_, let from, let text, _):
            return text != from
        }
    }

    /// The version your text is edited from; nil while viewing.
    public var base: Int? {
        switch self {
        case .viewing: return nil
        case .editing(let base, _, _, _), .saving(let base, _, _), .stale(let base, _, _, _): return base
        }
    }

    /// Your text; nil while viewing.
    public var text: String? {
        switch self {
        case .viewing: return nil
        case .editing(_, _, let text, _), .saving(_, _, let text), .stale(_, _, let text, _): return text
        }
    }
}

public enum DocEditEvent: Equatable, Sendable {
    /// Start editing version `base`, whose text is `text`.
    case edit(base: Int, text: String)
    case type(String)
    case save
    /// The save failed, and the doc's newest version is now `latest`.
    case failed(error: String, latest: Int)
    /// The doc's newest version, as the stream has it.
    case latest(Int)
    /// Go on editing on top of `latest`, whose text is `from`, with `text` as yours.
    case rebase(latest: Int, from: String, text: String)
    case cancel
}

/// A comment where the version on screen shows it: at one of its lines, or
/// adrift (nil) when its line changed since.
public struct PlacedComment: Equatable, Sendable {
    public var comment: ArtifactComment
    public var line: Int?

    public init(comment: ArtifactComment, line: Int?) {
        self.comment = comment; self.line = line
    }
}

/// Lines of a doc across its versions: where a line went, and a diff's
/// changes made again on top of your text.
public enum DocLines {
    /// Where line `line` (from 1) of a unified diff's old side is on its new
    /// side, or nil when the diff changed or removed it. An empty diff (the
    /// two are the same) keeps every line where it was.
    public static func mapLine(_ diff: String, line: Int) -> Int? {
        var shift = 0
        // The old line the next row is at, for lines added before it.
        var next = 1
        for r in DiffRow.rows(of: diff) {
            switch r.kind {
            case .hunk:
                next = oldStart(r.text)
            case .add:
                if next <= line { shift += 1 }
            case .ctx, .del:
                let old = r.old ?? 0
                if old > line { return line + shift }
                if old == line { return r.kind == .ctx ? r.new : nil }
                if r.kind == .del { shift -= 1 }
                next = old + 1
            case .note:
                break
            }
        }
        return line + shift
    }

    /// `text` with a diff's changes made to it, when each hunk's old lines
    /// are still in it: where the diff says, or once anywhere after the
    /// hunk before. Nil when a hunk no longer fits, because `text` changed
    /// the same lines. A diff from `text` itself always fits.
    public static func carryOver(_ text: String, diff: String) -> String? {
        var lines = text.components(separatedBy: "\n")
        func fits(_ old: [String], at: Int) -> Bool {
            at >= 0 && at + old.count <= lines.count && old.indices.allSatisfy { lines[at + $0] == old[$0] }
        }
        // How far `lines` has moved from the diff's old side, and where the last hunk ended.
        var shift = 0
        var after = 0
        for h in hunks(diff) {
            let want = h.start - 1 + shift
            var at: Int? = fits(h.old, at: want) && want >= after ? want : nil
            if at == nil && !h.old.isEmpty && after + h.old.count <= lines.count {
                let found = (after...(lines.count - h.old.count)).filter { fits(h.old, at: $0) }
                at = found.count == 1 ? found[0] : nil
            }
            guard let at else { return nil }
            lines.replaceSubrange(at..<(at + h.old.count), with: h.new)
            shift = at + h.new.count - (h.start - 1 + h.old.count)
            after = at + h.new.count
        }
        return lines.joined(separator: "\n")
    }

    /// A diff's hunks: the old lines each replaces (from line `start`), and its new ones.
    static func hunks(_ diff: String) -> [(start: Int, old: [String], new: [String])] {
        var out: [(start: Int, old: [String], new: [String])] = []
        for r in DiffRow.rows(of: diff) {
            switch r.kind {
            case .hunk: out.append((oldStart(r.text), [], []))
            case .note: break
            case .add: out[out.count - 1].new.append(r.text)
            case .del: out[out.count - 1].old.append(r.text)
            case .ctx:
                out[out.count - 1].old.append(r.text)
                out[out.count - 1].new.append(r.text)
            }
        }
        return out
    }

    /// The first old line a hunk's `@@ -a,b` header is at: an empty old
    /// side (`-12,0`) adds after line 12.
    static func oldStart(_ header: String) -> Int {
        guard header.hasPrefix("@@ -") else { return 1 }
        let range = header.dropFirst(4).prefix { $0.isNumber || $0 == "," }
        let parts = range.split(separator: ",", omittingEmptySubsequences: false)
        let start = parts.first.flatMap { Int($0) } ?? 1
        return start + (parts.count > 1 && parts[1] == "0" ? 1 : 0)
    }

    /// The versions whose diff to `shown` places its comments: those holding an open comment.
    public static func placedFrom(_ comments: [ArtifactComment], shown: Int) -> [Int] {
        Set(comments.filter { $0.isOpen && $0.version != shown }.map(\.version)).sorted()
    }

    /// The comments to show on version `shown`: every one made on it,
    /// resolved ones too, and the open ones from other versions at their
    /// line on `shown`, through `diffs` (each version's diff to `shown`, nil
    /// when there is none, as for a pruned version). One whose diff isn't in
    /// yet waits for it.
    public static func place(_ comments: [ArtifactComment], shown: Int, diffs: [Int: String?]) -> [PlacedComment] {
        comments.compactMap { c in
            if c.version == shown { return PlacedComment(comment: c, line: c.line) }
            guard c.isOpen, let d = diffs[c.version] else { return nil }
            return PlacedComment(comment: c, line: d.flatMap { mapLine($0, line: c.line) })
        }
    }
}

extension Board {
    /// Keeps each comment once, oldest first. A comment only ever gets sent
    /// and resolved, so a late copy never takes that back.
    public mutating func merge(comment c: ArtifactComment) {
        var list = comments[c.artifactId] ?? []
        var next = c
        if let i = list.firstIndex(where: { $0.id == c.id }) {
            next.sentAt = c.sentAt ?? list[i].sentAt
            next.resolvedBy = c.resolvedBy ?? list[i].resolvedBy
            list.remove(at: i)
        }
        list.append(next)
        list.sort { $0.createdAt != $1.createdAt ? $0.createdAt < $1.createdAt : $0.id < $1.id }
        comments[c.artifactId] = list
    }

    /// How many of a doc's comments still wait for the mate, for its cards.
    public func openComments(of artifactId: String) -> Int {
        comments[artifactId]?.filter(\.isOpen).count ?? 0
    }
}
