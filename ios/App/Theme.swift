import SwiftUI
import TtylKit

/// The desktop app's dark tokens (docs/DESIGN.md).
enum Theme {
    static let bg = Color(hex: 0x121215)
    static let deep = Color(hex: 0x0B0B0D)
    static let surface = Color(hex: 0x1C1C21)
    static let raised = Color(hex: 0x26262C)
    static let text = Color(hex: 0xF2F2F5)
    static let dim = Color(hex: 0xA3A3AD)
    static let faint = Color(hex: 0x8A8A95)
    static let ask = Color(hex: 0xFFB020)
    static let error = Color(hex: 0xFF6B6F)
    static let errorText = Color(hex: 0xFF8F8F)
    static let running = Color(hex: 0x6CB4FF)
    static let ok = Color(hex: 0x5FD3A7)
    static let held = Color(hex: 0x4A4A52)
    static let line = Color.white.opacity(0.07)

    static func mono(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .monospaced)
    }

    static func tint(slot: Int) -> Color { Color(hex: Glyph.tint(slot: slot)) }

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
    /// A rounded surface card.
    func card(_ radius: CGFloat = 20, border: Color = .white.opacity(0.06)) -> some View {
        background(Theme.surface, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(border))
    }
}

/// Big primary and secondary buttons.
struct PillButtonStyle: ButtonStyle {
    var primary = false
    var height: CGFloat = 48

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .semibold))
            .frame(maxWidth: .infinity, minHeight: height)
            .foregroundStyle(primary ? Theme.bg : Theme.text)
            .background(primary ? Theme.text : Theme.raised,
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// Small rounded chips (Later, Settle, options).
struct ChipStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 12)
            .frame(minHeight: 32)
            .background(Theme.surface, in: Capsule())
            .overlay(Capsule().stroke(Color.white.opacity(0.1)))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}
