import Foundation

// The theme engine (docs/DESIGN.md, "Theming"), the same one as
// app/src/lib/theme.ts. A theme is a background, a text colour and an
// accent for each scheme it has, dark, light or both, and every surface is
// mixed from them by one ratio table. The themes are
// app/src/lib/themes.json: the app bundles that file and the tests read it.

/// An sRGB colour: channels 0 to 255, alpha 0 to 1.
public struct RGBA: Hashable, Sendable {
    public var r: Double, g: Double, b: Double, a: Double

    public init(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) {
        (self.r, self.g, self.b, self.a) = (r, g, b, a)
    }

    /// `#rrggbb` or `rgba(r, g, b, a)`, as themes.json writes colours.
    public init?(css: String) {
        let s = css.trimmingCharacters(in: .whitespaces).lowercased()
        if s.hasPrefix("#") {
            guard s.count == 7, let n = UInt32(s.dropFirst(), radix: 16) else { return nil }
            self.init(Double(n >> 16), Double((n >> 8) & 255), Double(n & 255))
        } else if s.hasPrefix("rgba("), s.hasSuffix(")") {
            let parts = s.dropFirst(5).dropLast().split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
            guard parts.count == 4 else { return nil }
            self.init(parts[0], parts[1], parts[2], parts[3])
        } else {
            return nil
        }
    }

    /// `#rrggbb` alone: an accent the owner picked.
    public init?(hex: String) {
        guard hex.trimmingCharacters(in: .whitespaces).hasPrefix("#") else { return nil }
        self.init(css: hex)
    }

    /// `#rrggbb`, alpha left out.
    public var hex: String { String(format: "#%02x%02x%02x", Int(r), Int(g), Int(b)) }

    static let white = RGBA(255, 255, 255)
    static let black = RGBA(0, 0, 0)
    static let nearBlack = RGBA(17, 17, 17)
}

public enum Scheme: String, Sendable {
    case light, dark
}

/// The tokens theme.ts sets as CSS variables, by their names there.
public enum Token: String, CaseIterable, Sendable {
    case windowBg = "window-bg", solid, glass, glassIdle = "glass-idle", sidebar, card, raised
    case text, textDim = "text-dim", faint, edge, edgeStrong = "edge-strong", fill, fillSoft = "fill-soft"
    case ring, accent, onAccent = "on-accent", accentSoft = "accent-soft", accentRing = "accent-ring"
}

/// The phone's tokens (ios/App/Theme.swift), mixed from the same colours.
public enum PhoneToken: String, CaseIterable, Sendable {
    case bg, surface, raised, deep, text, dim, faint, edge, held, running, accent
    case onAccent = "on-accent"
}

/// One theme's colours in one scheme.
public struct Palette: Sendable {
    public var bg: RGBA, fg: RGBA, accent: RGBA
    /// Tokens set by hand instead of mixed.
    public var tuned: [Token: RGBA] = [:]
    /// The phone's tokens set by hand: Warm ink keeps the phone's look from
    /// before themes.
    public var phone: [PhoneToken: RGBA] = [:]

    public init(bg: RGBA, fg: RGBA, accent: RGBA, tuned: [Token: RGBA] = [:], phone: [PhoneToken: RGBA] = [:]) {
        (self.bg, self.fg, self.accent, self.tuned, self.phone) = (bg, fg, accent, tuned, phone)
    }
}

/// A theme with one scheme paints it whatever scheme is asked for (`shown`).
public struct ColorTheme: Sendable, Identifiable {
    public let id: String
    public let name: String
    public let light: Palette?
    public let dark: Palette?

    init?(id: String, name: String, light: Palette?, dark: Palette?) {
        guard light != nil || dark != nil else { return nil }
        (self.id, self.name, self.light, self.dark) = (id, name, light, dark)
    }

    /// The one scheme it has, when it has only one.
    public var only: Scheme? { dark == nil ? .light : light == nil ? .dark : nil }

    /// What it paints when `asked` is asked for: that scheme, or its own when it has only the other.
    public func shown(_ asked: Scheme) -> (scheme: Scheme, palette: Palette) {
        let s = only ?? asked
        return (s, (s == .dark ? dark : light)!)
    }
}

/// An entry of themes.json as written, colours as CSS. A theme the owner
/// imported on the Mac reaches the phone in this shape (`Appearance.themes`).
public struct ThemeEntry: Codable, Equatable, Sendable {
    public struct Colors: Codable, Equatable, Sendable {
        public var bg: String, fg: String, accent: String
        public var tuned: [String: String]?
        public var phone: [String: String]?

        public init(bg: String, fg: String, accent: String) {
            (self.bg, self.fg, self.accent) = (bg, fg, accent)
        }

        func palette() throws -> Palette {
            Palette(bg: try color(bg), fg: try color(fg), accent: try color(accent),
                    tuned: try keyed(tuned, Token.init), phone: try keyed(phone, PhoneToken.init))
        }

        private func keyed<K>(_ m: [String: String]?, _ key: (String) -> K?) throws -> [K: RGBA] {
            try Dictionary(uniqueKeysWithValues: (m ?? [:]).map { k, v in
                guard let t = key(k) else { throw ThemeTable.BadTable("`\(k)` isn't a token") }
                return (t, try color(v))
            })
        }
    }

    public var id: String, name: String
    public var light: Colors?, dark: Colors?

    public init(id: String, name: String, light: Colors? = nil, dark: Colors? = nil) {
        (self.id, self.name, self.light, self.dark) = (id, name, light, dark)
    }

    func theme() throws -> ColorTheme {
        guard let theme = ColorTheme(id: id, name: name, light: try light?.palette(), dark: try dark?.palette())
        else { throw ThemeTable.BadTable("`\(id)` has neither scheme") }
        return theme
    }
}

/// themes.json: the themes, default first, and the accent swatches.
public struct ThemeTable: Sendable {
    public var themes: [ColorTheme]
    public var accents: [RGBA]

    public init(json: Data) throws {
        let raw = try JSONDecoder().decode(Raw.self, from: json)
        themes = try raw.themes.map { try $0.theme() }
        accents = try raw.accents.map(color)
        guard !themes.isEmpty else { throw BadTable("no themes") }
    }

    /// The theme with this id, or the default.
    public func theme(_ id: String) -> ColorTheme { themes.first { $0.id == id } ?? themes[0] }

    /// These themes after the table's own. One that can't be painted, or
    /// whose id is taken, is left out.
    public func with(_ imported: [ThemeEntry]) -> ThemeTable {
        var table = self
        for entry in imported where !table.themes.contains(where: { $0.id == entry.id }) {
            if let theme = try? entry.theme() { table.themes.append(theme) }
        }
        return table
    }

    private struct Raw: Decodable {
        var themes: [ThemeEntry]
        var accents: [String]
    }

    struct BadTable: Error, CustomStringConvertible {
        var description: String
        init(_ d: String) { description = d }
    }
}

private func color(_ s: String) throws -> RGBA {
    guard let c = RGBA(css: s) else { throw ThemeTable.BadTable("`\(s)` isn't a colour") }
    return c
}

/// Every token's colour. Built from an exhaustive switch, so none is missing.
public struct TokenColors<Key: Hashable & CaseIterable>: Equatable, Sendable where Key: Sendable {
    private let values: [Key: RGBA]

    init(_ color: (Key) -> RGBA) {
        values = Dictionary(uniqueKeysWithValues: Key.allCases.map { ($0, color($0)) })
    }

    public subscript(key: Key) -> RGBA { values[key]! }
}

/// Percentages of the text colour: `mix` over the background, `alpha` as
/// its opacity over whatever is under it (theme.ts's `RATIO`).
private enum Ratio {
    static let pane = 2.0, sidebar = 4.0, card = 5.0, raised = 8.5, faint = 48.0, dim = 63.0
    static let edge = (dark: 11.0, light: 12.0), edgeStrong = (dark: 20.0, light: 22.0)
    static let fill = 8.5, hover = 4.8, running = 80.0
    /// Of the pane colour.
    static let glass = 90.0, glassIdle = 84.0
    /// Of the accent.
    static let accentSoft = 9.2, accentRing = 12.7
    /// The phone's own: code previews sink below the window in dark (black
    /// into the background) and rise a little in light, and `held` sits
    /// under `faint`.
    static let deep = (dark: 35.0, light: 4.0), held = (dark: 30.0, light: 32.0)
}

/// `dim` text reads on a pane at least this well (WCAG AA).
private let dimContrast = 4.5

/// `p`% of `c` over `base`, rounded to whole channels.
func mix(_ c: RGBA, _ p: Double, over base: RGBA) -> RGBA {
    func ch(_ v: Double, _ b: Double) -> Double { (b + (v - b) * p / 100).rounded() }
    return RGBA(ch(c.r, base.r), ch(c.g, base.g), ch(c.b, base.b))
}

/// `c` at `p`% opacity.
func alpha(_ c: RGBA, _ p: Double) -> RGBA {
    RGBA(c.r, c.g, c.b, (p * 100).rounded() / 10000)
}

private func luminance(_ c: RGBA) -> Double {
    let lin = [c.r, c.g, c.b].map { v -> Double in
        let s = v / 255
        return s <= 0.03928 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

/// WCAG contrast ratio.
public func contrast(_ a: RGBA, _ b: RGBA) -> Double {
    let (x, y) = (luminance(a), luminance(b))
    return (max(x, y) + 0.05) / (min(x, y) + 0.05)
}

/// The accent reads as light, so dark text goes on it.
private func lightAccent(_ c: RGBA) -> Bool {
    (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255 > 0.62
}

/// Every token for one theme's palette in one scheme; `accent` replaces the
/// theme's own.
public func tokens(_ p: Palette, _ scheme: Scheme, accent picked: RGBA? = nil) -> TokenColors<Token> {
    let dark = scheme == .dark
    let over = { (pct: Double) in mix(p.fg, pct, over: p.bg) }
    let pane = over(Ratio.pane)
    // Dim starts at its share and takes more of the text colour until it
    // reads on the pane.
    var dimShare = Ratio.dim
    while dimShare < 100 && contrast(over(dimShare), pane) < dimContrast { dimShare += 0.5 }
    let accent = picked ?? p.accent
    var tuned = p.tuned
    // A tuned label is for the theme's own accent, not a picked one.
    if picked != nil { tuned[.onAccent] = nil }
    // A tuned pane carries its glass with it.
    let shownPane = tuned[.solid] ?? pane
    return TokenColors { t in
        if let v = tuned[t] { return v }
        switch t {
        case .windowBg: return p.bg
        case .solid: return pane
        case .glass: return alpha(shownPane, Ratio.glass)
        case .glassIdle: return alpha(shownPane, Ratio.glassIdle)
        case .sidebar: return over(Ratio.sidebar)
        case .card: return dark ? over(Ratio.card) : .white
        case .raised: return over(Ratio.raised)
        case .text: return p.fg
        case .textDim: return over(dimShare)
        case .faint: return over(Ratio.faint)
        case .edge: return alpha(p.fg, dark ? Ratio.edge.dark : Ratio.edge.light)
        case .edgeStrong: return alpha(p.fg, dark ? Ratio.edgeStrong.dark : Ratio.edgeStrong.light)
        case .fill: return alpha(p.fg, Ratio.fill)
        case .fillSoft: return alpha(p.fg, Ratio.hover)
        // A running mate's ring is ink, never the accent.
        case .ring: return alpha(p.fg, Ratio.running)
        case .accent: return accent
        case .onAccent: return !lightAccent(accent) ? .white : dark ? p.bg : .nearBlack
        case .accentSoft: return alpha(accent, Ratio.accentSoft)
        case .accentRing: return alpha(accent, Ratio.accentRing)
        }
    }
}

/// The phone's tokens: the Mac's where the phone has the same surface, its
/// own shares for the rest, and the palette's `phone` values over both.
public func phoneTokens(_ p: Palette, _ scheme: Scheme, accent picked: RGBA? = nil) -> TokenColors<PhoneToken> {
    let dark = scheme == .dark
    let mac = tokens(p, scheme, accent: picked)
    var tuned = p.phone
    if picked != nil { tuned[.onAccent] = nil }
    return TokenColors { t in
        if let v = tuned[t] { return v }
        switch t {
        case .bg: return mac[.windowBg]
        // Cards and rows: the Mac's card, white in light.
        case .surface: return mac[.card]
        case .raised: return mac[.raised]
        case .deep: return dark ? mix(.black, Ratio.deep.dark, over: p.bg) : mix(p.fg, Ratio.deep.light, over: p.bg)
        case .text: return mac[.text]
        case .dim: return mac[.textDim]
        case .faint: return mac[.faint]
        case .edge: return mac[.edge]
        case .held: return mix(p.fg, dark ? Ratio.held.dark : Ratio.held.light, over: p.bg)
        // A running mate is drawn in ink, as on the Mac.
        case .running: return mac[.ring]
        case .accent: return mac[.accent]
        case .onAccent: return mac[.onAccent]
        }
    }
}
