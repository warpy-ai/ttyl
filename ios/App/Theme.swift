import SwiftUI
import UIKit
import TtylKit

/// The phone's colours, mixed by the theme engine (TtylKit/Themes.swift)
/// from a theme in app/src/lib/themes.json, the Mac's own table. Each
/// follows the system appearance. Surfaces stay quiet; colour is for status
/// and for a mate's own tint.
enum Theme {
    /// The themes, as the Mac has them (bundled with the app).
    static let table: ThemeTable = {
        guard let url = Bundle.main.url(forResource: "themes", withExtension: "json"),
              let data = try? Data(contentsOf: url), let table = try? ThemeTable(json: data)
        else { fatalError("themes.json is missing from the app bundle or isn't valid") }
        return table
    }()

    private static var look: Look { Paint.shared.look }

    // ---- surfaces and text ---------------------------------------------------

    /// The window behind everything.
    static var bg: Color { look[.bg] }
    /// Cards, rows, sheets.
    static var surface: Color { look[.surface] }
    /// Your own messages, selected chips, the secondary button.
    static var raised: Color { look[.raised] }
    /// Code and command previews.
    static var deep: Color { look[.deep] }
    static var text: Color { look[.text] }
    /// Meta, timestamps, secondary lines (4.5:1 on `surface`).
    static var dim: Color { look[.dim] }
    /// Section labels and hints.
    static var faint: Color { look[.faint] }
    /// The hairline around surfaces.
    static var edge: Color { look[.edge] }
    /// Dividers.
    static var line: Color { edge }
    /// Line numbers, quote bars and a mate put off: quieter than `faint`.
    static var held: Color { look[.held] }
    /// A running mate: ink, never the accent.
    static var running: Color { look[.running] }
    /// The dot of a project or mate at work in a list: blue, the first
    /// mate tint, as the canvas draws it.
    static var working: Color { tint(slot: 0) }
    /// The one primary action on a screen. Never a status.
    static var accent: Color { look[.accent] }
    /// Text on the accent.
    static var onAccent: Color { look[.onAccent] }

    // ---- status ------------------------------------------------------------

    static let ask = dynamic(dark: 0xFFB020, light: 0xA86400)
    static let error = dynamic(dark: 0xFF6B6F, light: 0xC2413B)
    static let errorText = dynamic(dark: 0xFF8F8F, light: 0xB3372F)
    static let ok = dynamic(dark: 0x5FD3A7, light: 0x16845C)

    // ---- density -----------------------------------------------------------

    /// A queue row's padding above and below: 11 pt, 8 in Compact.
    static var rowPadding: CGFloat { Paint.shared.density == .compact ? 8 : 11 }
    /// The gap between groups: 14 pt, 10 in Compact.
    static var groupGap: CGFloat { Paint.shared.density == .compact ? 10 : 14 }

    /// Spacing steps of 4 pt; the side gutter is `s4`.
    enum Space {
        static let s1: CGFloat = 4
        static let s2: CGFloat = 8
        static let s3: CGFloat = 12
        static let s4: CGFloat = 16
        static let s5: CGFloat = 20
        static let s6: CGFloat = 24
    }

    // ---- shape -------------------------------------------------------------

    /// Corner radii. Pills, cells and avatars are round: `Capsule`, `Circle`.
    enum Radius {
        /// Small boxes: a mate chip in Send to, a preview.
        static let sm: CGFloat = 10
        /// Command blocks, keys, the big buttons.
        static let md: CGFloat = 14
        /// Cards and list groups.
        static let card: CGFloat = 18
        static let composer: CGFloat = 24
        static let dock: CGFloat = 28
        /// Sheets: ask, roster, share.
        static let sheet: CGFloat = 32
    }

    /// An idle mate's cell and row.
    static let idleOpacity: Double = 0.5

    // ---- dither ------------------------------------------------------------

    /// The square cell of the ordered dither (Dither.metal), in points.
    static let ditherCell: Float = 3
    /// The frame-rate cap of every dithered canvas.
    static let ditherFPS: Double = 30

    // ---- type --------------------------------------------------------------

    /// The phone's type steps (canvas I6): Inter and JetBrains Mono, in
    /// points, each with its line height. Weights are 400, 500 and 600.
    /// Nothing is under 13 pt, and Dynamic Type scales every step from the
    /// iOS text style it stands in for.
    enum Step: CaseIterable {
        /// Screen titles: Projects, Inbox, Artifacts.
        case large
        /// The header of a pushed screen; sheet titles.
        case nav
        /// Every message, the Captain's and a mate's alike; input text.
        case body
        /// A project or mate at the start of a row.
        case row
        /// Update lines, a row's second line, status.
        case sub
        /// Chips and buttons in a card, card heads.
        case chip
        /// Group names, in sentence case.
        case section
        /// Times, counts, sublines under a nav title.
        case cap
        /// Commands, paths, logs.
        case code

        var size: CGFloat {
            switch self {
            case .large: return 30
            case .nav, .body, .row: return 17
            case .sub: return 15
            case .chip, .section, .code: return 14
            case .cap: return 13
            }
        }

        var lineHeight: CGFloat {
            switch self {
            case .large: return 36
            case .nav, .row: return 22
            case .body: return 25
            case .sub: return 20
            case .chip, .section, .cap: return 18
            case .code: return 21
            }
        }

        var weight: Font.Weight {
            switch self {
            case .large, .nav: return .semibold
            case .row, .chip, .section: return .medium
            case .body, .sub, .cap, .code: return .regular
            }
        }

        /// Letter spacing in points: the large title is set tight.
        var tracking: CGFloat { self == .large ? -0.6 : 0 }

        var textStyle: Font.TextStyle {
            switch self {
            case .large: return .largeTitle
            case .nav: return .headline
            case .body, .row: return .body
            case .sub: return .subheadline
            case .chip, .section, .code: return .callout
            case .cap: return .footnote
            }
        }

        var font: Font { self == .code ? Theme.mono(size, relativeTo: textStyle) : Theme.sans(size, weight, relativeTo: textStyle) }
    }

    /// Inter at `size`, scaled with Dynamic Type like `style`. 700 is gone:
    /// a bolder weight reads as 600.
    static func sans(_ size: CGFloat, _ weight: Font.Weight = .regular, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom(face(weight), size: size, relativeTo: style)
    }

    /// JetBrains Mono at `size`. Only its regular weight ships, so a
    /// heavier one is set regular too.
    static func mono(_ size: CGFloat, _ weight: Font.Weight = .regular, relativeTo style: Font.TextStyle = .callout) -> Font {
        .custom(monoFace, size: size, relativeTo: style)
    }

    static let monoFace = "JetBrainsMono-Regular"

    /// The gap between lines that gives Inter at `size` the body's line
    /// height ratio, 25 over 17.
    static func leading(_ size: CGFloat) -> CGFloat {
        let natural = UIFont(name: face(.regular), size: size)?.lineHeight ?? size * 1.21
        return max(0, size * Step.body.lineHeight / Step.body.size - natural)
    }

    static func face(_ weight: Font.Weight) -> String {
        switch weight {
        case .regular, .light, .thin, .ultraLight: return "Inter-Regular"
        case .medium: return "Inter-Medium"
        default: return "Inter-SemiBold"
        }
    }

    /// The sizes the canvas fixes, in points (I6, "Sizes").
    enum Metric {
        /// A project's row and its mark.
        static let projectRow: CGFloat = 54
        static let projectMark: CGFloat = 30
        /// An update line under a project, and its mate's glyph.
        static let updateLine: CGFloat = 30
        static let updateGlyph: CGFloat = 20
        /// A mate's row on the project screen, and its glyph.
        static let mateRow: CGFloat = 56
        static let mateGlyph: CGFloat = 30
        /// The composer: its height, corner and round buttons.
        static let composer: CGFloat = 54
        static let composerRadius: CGFloat = 28
        static let composerButton: CGFloat = 40
        /// A card's corner and padding, and the buttons in it.
        static let cardRadius: CGFloat = 20
        static let cardPadding = EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16)
        static let cardButton: CGFloat = 36
        /// Your message's bubble.
        static let bubbleRadius: CGFloat = 22
        static let bubblePadding = EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16)
        static let bubbleWidth: CGFloat = 290
        /// The least a control takes.
        static let touch: CGFloat = 44
    }

    // ---- tints -------------------------------------------------------------

    private static let tints: [Color] = (0..<9).map { dynamic(dark: Glyph.tints[$0], light: Glyph.lightTints[$0]) }

    /// A mate's tint: its glyph, its tile, its number in a briefing. Never status.
    static func tint(slot: Int) -> Color { tints[((slot % 9) + 9) % 9] }

    /// Each agent ttyld lists (`GET /v1/agents`), by id.
    private static let agents: [String: Color] = [
        "claude": dynamic(dark: 0xE8A27C, light: 0xB0603A),
        "codex": dynamic(dark: 0x9AD1B4, light: 0x3E8A64),
        "gemini": dynamic(dark: 0x8AB4F8, light: 0x3A6CC0),
        "opencode": dynamic(dark: 0xC9CBD1, light: 0x6E7078),
        "antigravity": dynamic(dark: 0xA9A6FF, light: 0x5F57C8),
        "cursor": dynamic(dark: 0xE6C86E, light: 0x8F7012),
        "copilot": dynamic(dark: 0x7FD6E0, light: 0x1F7F8C),
        "goose": dynamic(dark: 0xF28FB0, light: 0xB4436B),
        "qwen": dynamic(dark: 0xC4D97A, light: 0x5F7418),
        "kimi": dynamic(dark: 0xD79CEB, light: 0x9046AE),
    ]

    /// The dot beside a model name: the agent it runs on. Never a status.
    /// An agent added to ttyld after this table gets `dim`.
    static func agent(_ id: String) -> Color { agents[id] ?? dim }

    // ---- time --------------------------------------------------------------

    /// `20:30` for a Unix-ms time.
    static func clock(_ ms: Int64) -> String {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
    }

    /// `2m`, `3h`, `now`.
    static func ago(_ ms: Int64) -> String {
        let s = max(0, Date().timeIntervalSince1970 - Double(ms) / 1000)
        if s < 60 { return t("now") }
        if s < 3600 { return "\(Int(s / 60))m" }
        if s < 86400 { return "\(Int(s / 3600))h" }
        return "\(Int(s / 86400))d"
    }

    /// `1m 04s`, `12s`, `2h 05m`.
    static func duration(_ ms: Int64) -> String {
        let s = max(0, Int(ms / 1000))
        if s < 60 { return "\(s)s" }
        if s < 3600 { return String(format: "%dm %02ds", s / 60, s % 60) }
        return String(format: "%dh %02dm", s / 3600, (s % 3600) / 60)
    }

    static func dynamic(dark: UInt32, light: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
}

/// What the phone paints with. Views read it through `Theme`, so showing
/// another appearance repaints every view that uses a colour.
@Observable final class Paint {
    static let shared: Paint = {
        let d = UserDefaults.standard
        return Paint(.shown(phone: d.string(forKey: Prefs.appearance) ?? "", mac: d.string(forKey: Prefs.macAppearance) ?? "",
                            matching: d.object(forKey: Prefs.matchMac) == nil || d.bool(forKey: Prefs.matchMac)))
    }()

    private(set) var look: Look
    private(set) var density: Appearance.Density
    @ObservationIgnored private var shown: Appearance

    private init(_ a: Appearance) {
        (shown, look, density) = (a, Look(a.colorTheme, accent: a.accent), a.density)
    }

    func show(_ a: Appearance) {
        guard a != shown else { return }
        (shown, look, density) = (a, Look(a.colorTheme, accent: a.accent), a.density)
    }
}

extension Appearance {
    /// What the phone shows, from what it keeps (`Prefs`): its own
    /// appearance, and the Mac's while Match the Mac is on.
    static func shown(phone: String, mac: String, matching: Bool) -> Appearance {
        Appearance(json: phone).shown(mac: mac.isEmpty ? nil : Appearance(json: mac), matching: matching)
    }
}

extension Appearance.SchemeChoice {
    /// What the app asks of the system: nothing for Auto.
    var colorScheme: ColorScheme? {
        switch self {
        case .auto: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

extension Appearance {
    /// The built-in themes and the Mac's imported ones.
    var table: ThemeTable { Theme.table.with(themes) }

    var colorTheme: ColorTheme { table.theme(theme) }

    /// What the app asks of the system: the theme's own scheme when it has
    /// only one, else the choice's.
    var colorScheme: ColorScheme? {
        switch colorTheme.only {
        case .light: return .light
        case .dark: return .dark
        case nil: return scheme.colorScheme
        }
    }
}

/// A theme's phone tokens in both schemes, each colour following the
/// system's light or dark appearance.
struct Look {
    private let colors: [PhoneToken: Color]

    init(_ theme: ColorTheme, accent: RGBA? = nil) {
        let (l, d) = (theme.shown(.light), theme.shown(.dark))
        let light = phoneTokens(l.palette, l.scheme, accent: accent)
        let dark = phoneTokens(d.palette, d.scheme, accent: accent)
        colors = Dictionary(uniqueKeysWithValues: PhoneToken.allCases.map { t in
            let (l, d) = (UIColor(light[t]), UIColor(dark[t]))
            return (t, Color(UIColor { $0.userInterfaceStyle == .dark ? d : l }))
        })
    }

    subscript(token: PhoneToken) -> Color { colors[token]! }
}

enum Motion {
    static let comb = Animation.spring(response: 0.45, dampingFraction: 0.85)
    static let settle = Animation.spring(response: 0.35, dampingFraction: 0.9)
    static let fade = Animation.easeInOut(duration: 0.2)
    static let ringDelay = 0.03
    /// A tab under the finger, sinking to `pressScale` and back.
    static let press = Animation.spring(response: 0.25, dampingFraction: 0.6)
    static let pressScale: CGFloat = 0.92
    /// The tab bar going under the keyboard and coming back.
    static let bar = Animation.easeOut(duration: 0.18)
    /// A tab switch fades the screen out, swaps it, and fades the new one in.
    static let swapOut = Animation.easeIn(duration: 0.1)
    static let swapIn = Animation.easeOut(duration: 0.16)

    /// A tab's icon as it becomes the selected one: up a little and back.
    static func bounce(reduce: Bool) -> some Keyframes<CGFloat> {
        KeyframeTrack {
            if reduce {
                LinearKeyframe(1, duration: 0.01)
            } else {
                SpringKeyframe(1.18, duration: 0.12, spring: .snappy)
                SpringKeyframe(1, duration: 0.3, spring: .bouncy)
            }
        }
    }

    static func unfold(ring: Int, reduce: Bool) -> Animation {
        reduce ? fade : comb.delay(Double(ring) * ringDelay)
    }

    static func unfoldScale(_ shown: Bool, reduce: Bool) -> CGFloat {
        shown || reduce ? 1 : 0.4
    }

    static func shake(reduce: Bool) -> some Keyframes<CGFloat> {
        let d: CGFloat = reduce ? 0 : 8
        return KeyframeTrack {
            for x in [d, -d, d, -d, 0] { LinearKeyframe(x, duration: 0.06, timingCurve: .easeInOut) }
        }
    }

    static func slide(_ edge: Edge, reduce: Bool) -> AnyTransition {
        reduce ? crossFade : .opacity.combined(with: .move(edge: edge))
    }

    static func leave(_ edge: Edge, reduce: Bool) -> AnyTransition {
        reduce ? crossFade : .asymmetric(insertion: .opacity, removal: .move(edge: edge).combined(with: .opacity))
    }

    static func page(reduce: Bool) -> AnyTransition {
        reduce ? crossFade : .asymmetric(
            insertion: .move(edge: .trailing).combined(with: .opacity),
            removal: .move(edge: .leading).combined(with: .opacity))
    }

    private static let crossFade = AnyTransition.opacity.animation(fade)
}

extension UIColor {
    convenience init(_ c: RGBA) {
        self.init(red: c.r / 255, green: c.g / 255, blue: c.b / 255, alpha: c.a)
    }

    convenience init(hex: UInt32, alpha: CGFloat = 1) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
                  blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
    }
}

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: opacity)
    }
}

extension Font {
    /// A type step's font, without its line height: for a `Text` joined
    /// to others. Use `.type(_:)` on a view.
    static func step(_ s: Theme.Step) -> Font { s.font }
}

/// A step's font with its line box: the gap between lines, and half of it
/// above the first and below the last, as CSS sets a line height.
private struct TypeStep: ViewModifier {
    let step: Theme.Step
    @ScaledMetric private var size: CGFloat
    @ScaledMetric private var lineHeight: CGFloat

    init(_ step: Theme.Step) {
        self.step = step
        _size = ScaledMetric(wrappedValue: step.size, relativeTo: step.textStyle)
        _lineHeight = ScaledMetric(wrappedValue: step.lineHeight, relativeTo: step.textStyle)
    }

    func body(content: Content) -> some View {
        let face = step == .code ? Theme.monoFace : Theme.face(step.weight)
        let natural = UIFont(name: face, size: size)?.lineHeight ?? size * 1.21
        let gap = max(0, lineHeight - natural)
        content
            .font(step.font)
            .tracking(step.tracking)
            .lineSpacing(gap)
            .padding(.vertical, gap / 2)
    }
}

extension View {
    /// Sets a type step: its font, tracking and line height.
    func type(_ step: Theme.Step) -> some View { modifier(TypeStep(step)) }

    /// A surface card with a hairline edge.
    func card(_ radius: CGFloat = Theme.Radius.card, border: Color = Theme.edge) -> some View {
        background(Theme.surface, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(border))
    }
}

/// The big buttons: the accent for the one primary action, a quiet surface
/// for the rest. `destructive` colours the label, never the fill.
struct PillButtonStyle: ButtonStyle {
    var primary = false
    var destructive = false
    var height: CGFloat = 48

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.step(.row))
            .frame(maxWidth: .infinity, minHeight: height)
            .foregroundStyle(primary ? Theme.onAccent : (destructive ? Theme.errorText : Theme.text))
            .background(primary ? Theme.accent : Theme.surface,
                        in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
            .overlay {
                if !primary {
                    RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous).stroke(Theme.edge)
                }
            }
            .opacity(configuration.isPressed ? 0.7 : 1)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.8), value: configuration.isPressed)
    }
}

/// Small rounded chips (Later, Settle, answers, reasons). A chosen one is
/// filled with ink; the one action of a row or card with the accent.
struct ChipStyle: ButtonStyle {
    var selected = false
    var primary = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.step(.chip))
            .foregroundStyle(primary ? Theme.onAccent : selected ? Theme.bg : Theme.text)
            .padding(.horizontal, Theme.Space.s4)
            .frame(minHeight: Theme.Metric.cardButton)
            .background(primary ? Theme.accent : selected ? Theme.text : Theme.surface, in: Capsule())
            .overlay { if !selected && !primary { Capsule().stroke(Theme.edge) } }
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}
