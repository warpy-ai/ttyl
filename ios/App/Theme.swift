import SwiftUI
import UIKit
import TtylKit

/// The desktop's tokens (docs/DESIGN.md): warm ink in dark, warm paper in
/// light, following the system appearance. Surfaces stay quiet; colour is
/// for status and for a mate's own tint.
enum Theme {
    // ---- surfaces and text ---------------------------------------------------

    /// The window behind everything.
    static let bg = dynamic(dark: 0x16110F, light: 0xF2EEEA)
    /// Cards, rows, sheets.
    static let surface = dynamic(dark: 0x221A17, light: 0xFCFAF8)
    /// Your own messages, selected chips, the secondary button.
    static let raised = dynamic(dark: 0x2E2522, light: 0xE9E3DD)
    /// Code and command previews.
    static let deep = dynamic(dark: 0x0F0B0A, light: 0xEDE7E1)
    static let text = dynamic(dark: 0xEFE6DF, light: 0x1C1714)
    /// Meta, timestamps, secondary lines (4.5:1 on `surface`).
    static let dim = dynamic(dark: 0xA8988D, light: 0x62574F)
    /// Section labels and hints.
    static let faint = dynamic(dark: 0x948379, light: 0x786C63)
    /// The hairline around surfaces.
    static let edge = Color(UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 1, green: 0.86, blue: 0.78, alpha: 0.09)
        : UIColor(red: 0.16, green: 0.08, blue: 0.04, alpha: 0.09) })
    /// Dividers.
    static let line = edge

    // ---- status ------------------------------------------------------------

    static let ask = dynamic(dark: 0xFFB020, light: 0xA86400)
    static let error = dynamic(dark: 0xFF6B6F, light: 0xC2413B)
    static let errorText = dynamic(dark: 0xFF8F8F, light: 0xB3372F)
    static let running = dynamic(dark: 0x6CB4FF, light: 0x1F6FD1)
    static let ok = dynamic(dark: 0x5FD3A7, light: 0x16845C)
    static let held = dynamic(dark: 0x5A4E48, light: 0xB5AAA1)

    // ---- type --------------------------------------------------------------

    /// Five sizes; hierarchy comes from weight and space.
    enum Size {
        static let title: CGFloat = 30
        static let headline: CGFloat = 17
        static let body: CGFloat = 15
        static let callout: CGFloat = 13
        static let caption: CGFloat = 11.5
    }

    static func mono(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .monospaced)
    }

    // ---- tints -------------------------------------------------------------

    private static let tints: [Color] = (0..<9).map { dynamic(dark: Glyph.tints[$0], light: Glyph.lightTints[$0]) }

    /// A mate's tint: its glyph, its tile, its number in a briefing. Never status.
    static func tint(slot: Int) -> Color { tints[((slot % 9) + 9) % 9] }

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

/// The springs and transitions of home, the asks and a conversation, and
/// what Reduce Motion gets in place of a move or a scale: a short cross-fade.
enum Motion {
    /// The comb: unfolding as home opens, and bringing a bubble to the middle.
    static let comb = Animation.spring(response: 0.45, dampingFraction: 0.85)
    /// Rows, cards and asks coming to rest.
    static let settle = Animation.spring(response: 0.35, dampingFraction: 0.9)
    /// A cross-fade, and the stand-in for every move under Reduce Motion.
    static let fade = Animation.easeInOut(duration: 0.2)
    /// How much later each ring of the comb starts than the one inside it.
    static let ringDelay = 0.03

    /// Ring `ring` of the comb as home opens, from the middle out.
    static func unfold(ring: Int, reduce: Bool) -> Animation {
        reduce ? fade : comb.delay(Double(ring) * ringDelay)
    }

    /// A bubble's scale as home opens: it grows from small, unless Reduce
    /// Motion is on.
    static func unfoldScale(_ shown: Bool, reduce: Bool) -> CGFloat {
        shown || reduce ? 1 : 0.4
    }

    /// A crashed bubble's shake: twice each way, 8 pt, 0.3 s in all. Under
    /// Reduce Motion it holds still.
    static func shake(reduce: Bool) -> some Keyframes<CGFloat> {
        let d: CGFloat = reduce ? 0 : 8
        return KeyframeTrack {
            for x in [d, -d, d, -d, 0] { LinearKeyframe(x, duration: 0.06, timingCurve: .easeInOut) }
        }
    }

    /// In and out along `edge`.
    static func slide(_ edge: Edge, reduce: Bool) -> AnyTransition {
        reduce ? crossFade : .opacity.combined(with: .move(edge: edge))
    }

    /// Fades in; leaves toward `edge`.
    static func leave(_ edge: Edge, reduce: Bool) -> AnyTransition {
        reduce ? crossFade : .asymmetric(insertion: .opacity, removal: .move(edge: edge).combined(with: .opacity))
    }

    /// The ask screen: the next ask comes in from the trailing edge as the
    /// answered one leaves by the leading one.
    static func page(reduce: Bool) -> AnyTransition {
        reduce ? crossFade : .asymmetric(
            insertion: .move(edge: .trailing).combined(with: .opacity),
            removal: .move(edge: .leading).combined(with: .opacity))
    }

    private static let crossFade = AnyTransition.opacity.animation(fade)
}

extension UIColor {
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

extension View {
    /// A surface card with a hairline edge.
    func card(_ radius: CGFloat = 18, border: Color = Theme.edge) -> some View {
        background(Theme.surface, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(border))
    }
}

/// The big buttons: ink for the one primary action, a quiet surface for the
/// rest. `destructive` colours the label, never the fill.
struct PillButtonStyle: ButtonStyle {
    var primary = false
    var destructive = false
    var height: CGFloat = 48

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .semibold))
            .frame(maxWidth: .infinity, minHeight: height)
            .foregroundStyle(primary ? Theme.bg : (destructive ? Theme.errorText : Theme.text))
            .background(primary ? Theme.text : Theme.surface,
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                if !primary {
                    RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.edge)
                }
            }
            .opacity(configuration.isPressed ? 0.7 : 1)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.8), value: configuration.isPressed)
    }
}

/// Small rounded chips (Later, Settle, answers, reasons).
struct ChipStyle: ButtonStyle {
    var selected = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(selected ? Theme.bg : Theme.text)
            .padding(.horizontal, 12)
            .frame(minHeight: 32)
            .background(selected ? Theme.text : Theme.surface, in: Capsule())
            .overlay { if !selected { Capsule().stroke(Theme.edge) } }
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}
