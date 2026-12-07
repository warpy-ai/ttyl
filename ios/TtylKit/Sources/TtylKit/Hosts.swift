import Foundation

/// The small letter on a mate's bubble that says which machine it runs on
/// (docs/HOSTS.md, UI). Same rule as the Mac: tags show only once a mate
/// runs on a peer; with one host nothing changes.
public enum HostTag {
    /// Whether any mate here runs on a peer, so every bubble gets a tag.
    public static func shows<S: Sequence>(_ mates: S) -> Bool where S.Element == Mate {
        mates.contains { $0.host != nil }
    }

    /// A peer's mate gets its host id's first letter; the hub's own mates
    /// get the hub's name's, or nothing while the phone doesn't know it.
    public static func letter(host: String?, hub: String?) -> String? {
        initial(host ?? hub)
    }

    /// The first letter or digit of `name`, uppercased.
    public static func initial(_ name: String?) -> String? {
        guard let c = name?.first(where: { $0.isLetter || $0.isNumber }) else { return nil }
        return String(c).uppercased()
    }
}

extension Board {
    /// The host tag on `m`'s bubble, or `nil` with one host. `hub` names the
    /// hub when the stream's `hello` hasn't (the pairing's Mac name).
    public func hostTag(of m: Mate, hub: String? = nil) -> String? {
        guard HostTag.shows(mates.values) else { return nil }
        return HostTag.letter(host: m.host, hub: host.isEmpty ? hub : host)
    }
}
