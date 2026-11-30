import Foundation

/// What an open artifact viewer shows (docs/ARTIFACTS-PHASE-1.md, A5 and A6):
/// the version on screen, whether it moves to each new one, and whether it
/// just did.
public struct ArtifactShown: Equatable, Sendable {
    public var version: Int
    /// It shows the latest version, so a new one replaces it. Off once you
    /// pick an older one.
    public var follow: Bool
    /// It just moved to a new version on its own, to say "Updated to v<n>".
    public var moved: Bool

    public init(version: Int, follow: Bool, moved: Bool = false) {
        self.version = version; self.follow = follow; self.moved = moved
    }

    /// A viewer opened at `version` when the newest is `latest` (taken as
    /// `version` when not known yet).
    public static func open(at version: Int, latest: Int? = nil) -> ArtifactShown {
        ArtifactShown(version: version, follow: version >= (latest ?? version))
    }

    /// The viewer once `latest` is the newest version: on the latest, it
    /// moves to the new one; on an older one you picked, it stays.
    public func onLatest(_ latest: Int) -> ArtifactShown {
        guard follow, latest > version else { return self }
        return ArtifactShown(version: latest, follow: true, moved: true)
    }

    /// The newer version the viewer offers ("v<n> available"), if any.
    public func available(_ latest: Int) -> Int? {
        !follow && latest > version ? latest : nil
    }

    /// Whether the viewer offers to restore the version it shows: any but
    /// the latest.
    public func canRestore(_ latest: Int) -> Bool { version < latest }

    /// The viewer once a restore answered with the artifact's new view: on
    /// the latest, saying "Updated to v<n>" when the restore made a new
    /// version (restoring bytes equal to the latest makes none).
    public static func afterRestore(_ a: ArtifactView, before: Int) -> ArtifactShown {
        ArtifactShown(version: a.latest, follow: true, moved: a.latest > before)
    }
}

/// What the viewer shows of a version: drawn, its text, or what changed
/// since the version before (docs/ARTIFACTS-PHASE-2.md, B6 and B7).
public enum ArtifactPane: Hashable, Sendable {
    case preview, source, changes
}

extension ArtifactView {
    /// The version that `version`'s changes are measured from: the one kept
    /// before it. Nil for the first, and for an image, which has no text to
    /// compare (docs/ARTIFACTS-PHASE-2.md, B3). An SVG is an image too.
    public func changesFrom(_ version: Int) -> Int? {
        kind == .image ? nil : versions.last(where: { $0.n < version })?.n
    }

    /// The panes the viewer offers for a version, the first one shown by
    /// default: drawn and source for what the phone draws, the text alone
    /// for code, the file alone for a picture, then the changes.
    public func panes(at version: Int) -> [ArtifactPane] {
        let file = FileKind(name: name)
        var out: [ArtifactPane] = file.hasSource ? [.preview, .source] : file == .text ? [.source] : [.preview]
        if changesFrom(version) != nil { out.append(.changes) }
        return out
    }
}

extension Board {
    /// Keeps the newest view of each artifact; a stale one (an older
    /// latest) is ignored.
    public mutating func merge(artifact a: ArtifactView) {
        if let had = artifacts[a.id], had.latest > a.latest { return }
        artifacts[a.id] = a
    }
}
