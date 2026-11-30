import SwiftUI
import TtylKit

/// Allow for a risky ask: you hold it while it fills, so a stray tap in a
/// pocket never runs `rm -rf` or a force push. VoiceOver gets a plain
/// action instead.
struct HoldButton: View {
    var title: String
    var height: CGFloat = 48
    var action: () -> Void
    @State private var progress: CGFloat = 0

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        Text(title)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(Theme.text)
            .frame(maxWidth: .infinity, minHeight: height)
            .background {
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Theme.raised
                        Theme.ask.opacity(0.55).frame(width: g.size.width * progress)
                    }
                }
            }
            .clipShape(shape)
            .overlay(shape.stroke(Theme.ask.opacity(0.6), lineWidth: 1))
            .contentShape(shape)
            .onLongPressGesture(minimumDuration: 0.8, maximumDistance: 40) {
                action()
                progress = 0
            } onPressingChanged: { pressing in
                if pressing { Haptic.tap() }
                withAnimation(pressing ? .linear(duration: 0.8) : .easeOut(duration: 0.2)) {
                    progress = pressing ? 1 : 0
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: title))
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { action() }
    }
}

enum Risk {
    /// Commands that are hard to undo: these need a hold to allow.
    private static let patterns = [
        #"\brm\s+(-[a-zA-Z]*[rf]|--recursive|--force)"#, #"\bgit\s+push\b.*(--force|-f\b)"#,
        #"\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)"#, #"\bsudo\b"#, #"(?i)\bdrop\s+(table|database)\b"#,
        #"\b(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b"#, #"\bchmod\s+-R\b"#, #"\bmkfs\b|\bdd\s+if="#,
    ]

    static func isRisky(_ a: Approval) -> Bool {
        let text = a.toolName + " " + a.inputPreview
        return patterns.contains { text.range(of: $0, options: .regularExpression) != nil }
    }
}
