import Foundation

/// How the phone looks (docs/DESIGN.md, "On the iPhone"): a theme from
/// themes.json, the scheme, the density and an accent that replaces the
/// theme's. Its JSON is the Mac's `Appearance` (crates/ttyl-api) without the
/// panel style and the translucent window, which the phone doesn't have.
/// Whatever isn't valid keeps its default, field by field, as
/// parseAppearance() in theme.ts does.
public struct Appearance: Equatable, Sendable, Codable {
    public enum SchemeChoice: String, Codable, CaseIterable, Sendable {
        /// Follows the system.
        case auto, light, dark
    }

    public enum Density: String, Codable, CaseIterable, Sendable {
        case comfortable, compact
    }

    /// A theme's id. One the table doesn't have paints as the default.
    public var theme: String
    public var scheme: SchemeChoice
    public var density: Density
    /// Replaces the theme's own accent.
    public var accent: RGBA?

    public init(theme: String = "default", scheme: SchemeChoice = .auto, density: Density = .comfortable, accent: RGBA? = nil) {
        (self.theme, self.scheme, self.density, self.accent) = (theme, scheme, density, accent)
    }

    /// A stored appearance. Nothing stored, or nothing readable, is the default.
    public init(json: String) {
        self = (try? JSONDecoder().decode(Appearance.self, from: Data(json.utf8))) ?? Appearance()
    }

    /// What the phone shows. While it matches the Mac and knows the Mac's
    /// look, that is the Mac's theme and accent in this phone's scheme and
    /// density, which stay the phone's own.
    public func shown(mac: Appearance?, matching: Bool) -> Appearance {
        guard matching, let mac else { return self }
        return Appearance(theme: mac.theme, scheme: scheme, density: density, accent: mac.accent)
    }

    public var json: String {
        String(decoding: (try? JSONEncoder().encode(self)) ?? Data(), as: UTF8.self)
    }

    private enum Key: String, CodingKey { case theme, scheme, density, accent }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        let theme = (try? c.decode(String.self, forKey: .theme)) ?? ""
        self.init(theme: theme.isEmpty ? "default" : theme,
                  scheme: (try? c.decode(SchemeChoice.self, forKey: .scheme)) ?? .auto,
                  density: (try? c.decode(Density.self, forKey: .density)) ?? .comfortable,
                  accent: (try? c.decode(String.self, forKey: .accent)).flatMap(RGBA.init(hex:)))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(theme, forKey: .theme)
        try c.encode(scheme, forKey: .scheme)
        try c.encode(density, forKey: .density)
        try c.encode(accent?.hex, forKey: .accent)
    }
}
