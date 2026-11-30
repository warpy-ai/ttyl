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
}

extension Board {
    /// Keeps the newest view of each artifact; a stale one (an older
    /// latest) is ignored.
    public mutating func merge(artifact a: ArtifactView) {
        if let had = artifacts[a.id], had.latest > a.latest { return }
        artifacts[a.id] = a
    }
}
