import SwiftUI
import TtylKit

// The chrome the Captain's chat and a mate's chat share (canvas I2, frames
// 1 and 3): the header, the fade under it, the round buttons and chips.

/// The canvas's icons for the two chats, as SVG path data on its 24 pt grid.
enum ChatIcon {
    static let back = "M15 5l-7 7 7 7"
    /// The project's own screen, opened from a chat's header.
    static let panel = "M4 5h16v14H4zM14 5v14"
    /// The Captain: one hand routing to two.
    static let captain = "M6 4a2 2 0 1 0 0 4 2 2 0 1 0 0-4M6 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4M18 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4M8 6c5 0 4 6 8 6M8 18c5 0 4-6 8-6"
    static let ask = "M20 11.5a8 8 0 0 1-11.8 7L4 20l1.3-3.9A8 8 0 1 1 20 11.5zM12 7.5v4.5M12 15.6h.01"
    static let mic = "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3M5 11a7 7 0 0 0 14 0M12 18v3"
    /// Handed on: down and round to the right, as a reply's mate chip leads.
    static let handed = "M5 4v6a4 4 0 0 0 4 4h11M16 10l4 4-4 4"
    static let pull = "M6 3.5a2 2 0 1 0 0 4 2 2 0 1 0 0-4M6 7.5v13M18 20.5a2 2 0 1 0 0-4 2 2 0 1 0 0 4M18 16.5V9a3 3 0 0 0-3-3h-4M13 3.5 10.5 6 13 8.5"
}

/// The Captain's mark: its glyph in ink on a round disc (the canvas's `.cp`).
struct CaptainGlyph: View {
    var size: CGFloat = 22
    /// The disc: `raised` on the ground, `edge` on a raised chip.
    var disc: Color = Theme.raised

    var body: some View {
        PathIcon(d: ChatIcon.captain)
            .stroke(Theme.text, size: size * 0.64, width: 2.2)
            .frame(width: size, height: size)
            .background(disc, in: Circle())
            .accessibilityHidden(true)
    }
}

/// A chat's header: back on the left, the mark and name with a line under
/// them in the middle, the project's screen on the right, with an amber dot
/// while a mate there waits on you.
struct ChatHeader<Title: View>: View {
    var onBack: () -> Void
    var onPanel: () -> Void
    /// A mate in the project asks.
    var waiting = false
    @ViewBuilder var title: Title

    var body: some View {
        HStack(spacing: 4) {
            Button(action: onBack) {
                PathIcon(d: ChatIcon.back).stroke(Theme.text, size: 22)
                    .frame(width: 40, height: 40)
                    .contentShape(Rectangle().inset(by: -4))
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel(t("Back"))
            // The name and its line take what they need; the two sides share the rest.
            title.layoutPriority(1)
            Button(action: onPanel) {
                PathIcon(d: ChatIcon.panel).stroke(Theme.text, size: 22)
                    .frame(width: 40, height: 40)
                    .overlay(alignment: .topTrailing) {
                        if waiting {
                            Circle().fill(Theme.ask).frame(width: 8, height: 8)
                                .background(Circle().fill(Theme.bg).frame(width: 12, height: 12))
                                .padding(.top, 8).padding(.trailing, 7)
                        }
                    }
                    .contentShape(Rectangle().inset(by: -4))
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityLabel(t("Open the project"))
        }
        .padding(.horizontal, 12)
        .frame(height: 52)
    }
}

/// The middle of a chat's header: a mark and a name, a line under them.
struct ChatTitle<Mark: View>: View {
    let name: String
    let line: Text
    @ViewBuilder var mark: Mark

    var body: some View {
        VStack(spacing: 2) {
            HStack(spacing: 8) {
                mark
                Text(verbatim: name).type(.nav).lineLimit(1)
            }
            line.type(.cap).lineLimit(1)
        }
        .foregroundStyle(Theme.text)
        .accessibilityElement(children: .combine)
    }
}

/// The fade at the top of a chat, so words scroll out under the header.
struct ChatFade: View {
    var body: some View {
        LinearGradient(colors: [Theme.bg, Theme.bg.opacity(0)], startPoint: .top, endPoint: .bottom)
            .frame(height: 30)
            .allowsHitTesting(false)
    }
}

/// A 40 pt round button of the composer: an icon on a raised disc.
struct RoundIcon: View {
    let d: String
    var fill: Color = Theme.raised
    var ink: Color = Theme.text

    var body: some View {
        PathIcon(d: d).stroke(ink, size: 20)
            .frame(width: Theme.Metric.composerButton, height: Theme.Metric.composerButton)
            .background(fill, in: Circle())
            .contentShape(Circle())
    }
}

/// The canvas's raised chip (`.chipA`): 30 pt high, a capsule.
struct ChatChip<Lead: View>: View {
    let text: String
    @ViewBuilder var lead: Lead

    var body: some View {
        HStack(spacing: 6) {
            lead
            Text(verbatim: text).font(.step(.chip)).lineLimit(1)
        }
        .foregroundStyle(Theme.text.opacity(0.85))
        .padding(.horizontal, 12)
        .frame(height: 30)
        .background(Theme.raised, in: Capsule())
    }
}

/// An option on a card: a 36 pt capsule, raised, or filled with ink for
/// the first of an ask's.
struct OptionStyle: ButtonStyle {
    var first = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(first ? Theme.sans(Theme.Step.chip.size, .semibold, relativeTo: .callout) : .step(.chip))
            .foregroundStyle(first ? Theme.bg : Theme.text)
            .padding(.horizontal, 16)
            .frame(height: Theme.Metric.cardButton)
            .background(first ? Theme.text : Theme.raised, in: Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// "From the Captain · #912": the Captain's message a mate's work came
/// from, at the top of its chat. A tap opens the Captain's chat.
struct FromCaptainChip: View {
    let tag: String?
    var onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            ChatChip(text: tag.map { t("From the Captain · {run}", ["run": $0]) } ?? t("From the Captain")) {
                CaptainGlyph(size: 18, disc: Theme.edge)
            }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity)
        .padding(.top, 6)
        .padding(.bottom, 10)
    }
}

extension View {
    /// A card that waits on you (canvas I2): the surface, its corner, and a
    /// 3 pt edge of `edge` down its left that thins into the corners, as a
    /// left border on a rounded box draws.
    func askCard(_ edge: Color) -> some View {
        let r = Theme.Metric.cardRadius
        return padding(Theme.Metric.cardPadding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                // The edge's colour lies only under the left corners, so none
                // shows round the right ones.
                RoundedRectangle(cornerSize: CGSize(width: r - 3, height: r)).fill(Theme.surface)
                    .padding(.leading, 3)
                    .background(alignment: .leading) { edge.frame(width: r) }
            }
            .clipShape(RoundedRectangle(cornerRadius: r))
    }
}

/// What an agent is called in a line: the first word of its label, so
/// "Claude Code" is "Claude" and "Gemini CLI" is "Gemini".
func agentName(_ label: String?) -> String? {
    label.flatMap { $0.split(separator: " ").first.map(String.init) }
}
