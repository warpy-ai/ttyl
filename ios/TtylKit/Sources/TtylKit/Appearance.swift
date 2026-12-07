import Foundation

/// How the phone looks (docs/DESIGN.md, "On the iPhone"): a theme from
/// themes.json or from the Mac's imported ones, the scheme, the density and
/// an accent that replaces the theme's. Its JSON is the Mac's `Appearance`
/// (crates/ttyl-api) without the panel style and the translucent window,
/// which the phone doesn't have. Whatever isn't valid keeps its default,
/// field by field, as parseAppearance() in theme.ts does.
public struct Appearance: Equatable, Sendable, Codable {
    public enum SchemeChoice: String, Codable, CaseIterable, Sendable {
        /// Follows the system.
        case auto, light, dark
    }

    public enum Density: String, Codable, CaseIterable, Sendable {
        case comfortable, compact
    }

    /// A theme's id. One the table doesn't have paints as the default.
    /// From the Mac, the theme its window paints now.
    public var theme: String
    /// The Mac's two picks (Look & feel): its theme for dark and for light.
    /// A look saved before them has one `theme`, which stands for both.
    public var darkTheme: String
    public var lightTheme: String
    public var scheme: SchemeChoice
    public var density: Density
    /// Replaces the theme's own accent.
    public var accent: RGBA?
    /// The themes the owner imported on the Mac (`ThemeTable.with`).
    public var themes: [ThemeEntry]

    public init(theme: String = "default", darkTheme: String? = nil, lightTheme: String? = nil, scheme: SchemeChoice = .auto,
                density: Density = .comfortable, accent: RGBA? = nil, themes: [ThemeEntry] = []) {
        (self.theme, self.scheme, self.density, self.accent, self.themes) = (theme, scheme, density, accent, themes)
        (self.darkTheme, self.lightTheme) = (darkTheme ?? theme, lightTheme ?? theme)
    }

    /// The theme picked for a dark or a light screen.
    public func theme(dark: Bool) -> String { dark ? darkTheme : lightTheme }

    /// A stored appearance. Nothing stored, or nothing readable, is the default.
    public init(json: String) {
        self = (try? JSONDecoder().decode(Appearance.self, from: Data(json.utf8))) ?? Appearance()
    }

    /// What the phone shows. While it matches the Mac and knows the Mac's
    /// look, that is the Mac's theme and accent in this phone's scheme and
    /// density, which stay the phone's own. The Mac's imported themes come
    /// along either way, so the phone's own look can use one too.
    public func shown(mac: Appearance?, matching: Bool) -> Appearance {
        guard let mac else { return self }
        guard matching else {
            var own = self
            own.themes = mac.themes
            return own
        }
        return Appearance(theme: mac.theme, darkTheme: mac.darkTheme, lightTheme: mac.lightTheme, scheme: scheme,
                          density: density, accent: mac.accent, themes: mac.themes)
    }

    public var json: String {
        String(decoding: (try? JSONEncoder().encode(self)) ?? Data(), as: UTF8.self)
    }

    private enum Key: String, CodingKey {
        case theme, scheme, density, accent, themes
        case darkTheme = "dark_theme", lightTheme = "light_theme"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        let named = { (k: Key) in ((try? c.decode(String.self, forKey: k)) ?? "").nonEmpty }
        let theme = named(.theme) ?? "default"
        self.init(theme: theme, darkTheme: named(.darkTheme), lightTheme: named(.lightTheme),
                  scheme: (try? c.decode(SchemeChoice.self, forKey: .scheme)) ?? .auto,
                  density: (try? c.decode(Density.self, forKey: .density)) ?? .comfortable,
                  accent: (try? c.decode(String.self, forKey: .accent)).flatMap(RGBA.init(hex:)),
                  themes: ((try? c.decode([Lossy<ThemeEntry>].self, forKey: .themes)) ?? []).compactMap(\.value))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(theme, forKey: .theme)
        try c.encode(darkTheme, forKey: .darkTheme)
        try c.encode(lightTheme, forKey: .lightTheme)
        try c.encode(scheme, forKey: .scheme)
        try c.encode(density, forKey: .density)
        try c.encode(accent?.hex, forKey: .accent)
        if !themes.isEmpty { try c.encode(themes, forKey: .themes) }
    }
}

/// An element of a list that is nil when it doesn't decode, so the rest still do.
private struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}
