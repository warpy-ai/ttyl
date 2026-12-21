import SwiftUI
import TtylKit

/// A project's crew, pinched out of its Captain chat (canvas I4, frames 2
/// and 3): "ttyl crew" over how many work and ask, the Captain in the
/// middle of the honeycomb with the mates round it, and a hint to spread
/// back. Tapping a mate shows its card: what it is on, Open chat and Peek.
/// The comb is HoneycombView, its Motion set and dithered halos as home's;
/// it fills the screen between the header and the hint, and a crew too big
/// for it drags about. The hint fades once the crew has been moved.
struct CrewComb: View {
    @EnvironmentObject var model: AppModel
    let n: Int
    /// The mate whose card is open.
    @Binding var picked: String?
    /// Back to the Captain's chat.
    var onClose: () -> Void
    /// Draws the header, hint and card; off while the pinch is still under way.
    var chrome = true
    @State private var peeking: Mate?
    /// The crew was dragged or pinched: the hint has done its job.
    @State private var moved = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let board = model.board
        let mates = board.crew(of: n)
        VStack(spacing: 0) {
            ChatHeader(onBack: onClose, onPanel: { model.path.append(.project(n)) }) {
                ChatTitle(name: t("{name} crew", ["name": board.workspaces[n]?.name ?? "#\(n)"]), line: subline(mates)) {
                    EmptyView()
                }
            }
            .opacity(chrome ? 1 : 0)
            HoneycombView(mates: mates, centerId: .constant(nil), onOpen: pick,
                          onSpread: onClose, spacing: 108, base: 72, falloff: .greatestFiniteMagnitude,
                          pans: false, hub: true, picked: picked, onHub: onClose,
                          onMove: { if !moved { withAnimation(Motion.fade) { moved = true } } })
                .contentShape(Rectangle())
                .onTapGesture { picked = nil }
            // Its own band over the tab bar, so no cell or name runs under it.
            Text(t("Spread two fingers to go back to the Captain"))
                .type(.cap)
                .foregroundStyle(Theme.dim)
                .padding(.top, 12)
                .padding(.bottom, 20)
                .opacity(chrome && !moved && picked == nil ? 1 : 0)
                .accessibilityHidden(moved)
        }
        .overlay(alignment: .bottom) {
            if chrome { foot(mates) }
        }
        .background(Theme.bg.ignoresSafeArea())
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: picked)
        .sheet(item: $peeking) { m in
            MateScreen(mateId: m.id)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(Theme.bg)
        }
    }

    /// "3 working · 1 asks you", dim.
    private func subline(_ mates: [Mate]) -> Text {
        let working = mates.filter { model.board.bubble(of: $0) == .working }.count
        let asking = mates.filter { model.board.bubble(of: $0) == .ask }.count
        var parts = [t("{n} working", ["n": working])]
        if asking > 0 { parts.append(asking == 1 ? t("1 asks you") : t("{n} ask you", ["n": asking])) }
        return Text(verbatim: parts.joined(separator: " · ")).foregroundStyle(Theme.dim)
    }

    private func pick(_ m: Mate) {
        picked = picked == m.id ? nil : m.id
    }

    @ViewBuilder
    private func foot(_ mates: [Mate]) -> some View {
        if let id = picked, let m = mates.first(where: { $0.id == id }) {
            card(m)
                .padding(.horizontal, 20)
                .padding(.bottom, 54)
                .transition(Motion.slide(.bottom, reduce: reduceMotion))
        }
    }

    /// A mate's card: its glyph, name, agent and how long it has been at
    /// it, a dot for its state; what it is on; Open chat and Peek.
    private func card(_ m: Mate) -> some View {
        let look = MateLook(m, model.board)
        let agent = agentName(model.agents.agent(of: m.model)?.label)
        let since = Duration.seconds(max(60, (Date().timeIntervalSince1970 - Double(m.statusSince) / 1000)))
            .formatted(.units(allowed: [.days, .hours, .minutes], width: .abbreviated, maximumUnitCount: 1))
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                MateTile(slot: m.slot, size: 28)
                Text(verbatim: m.label).type(.row).lineLimit(1)
                Text(verbatim: [agent, since].compactMap { $0 }.joined(separator: " · "))
                    .type(.cap).foregroundStyle(Theme.dim).lineLimit(1)
                Spacer(minLength: 0)
                if let dot = Self.dot(look.state) { Circle().fill(dot).frame(width: 8, height: 8) }
            }
            Text(verbatim: UpdateLine.line(look))
                .type(.body)
                .foregroundStyle(UpdateLine.color(look.state))
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 8)
                .padding(.bottom, 12)
            HStack(spacing: 8) {
                Button(t("Open chat")) { model.path.append(.mate(m.id)) }
                    .buttonStyle(OptionStyle(first: true))
                Button(t("Peek")) { peeking = m }
                    .buttonStyle(PeekStyle())
                    .accessibilityHint(Text(t("Shows its chat over the comb")))
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 22))
        .overlay(RoundedRectangle(cornerRadius: 22).strokeBorder(Theme.edge, lineWidth: 1))
    }

    private static func dot(_ state: BubbleState) -> Color? {
        switch state {
        case .working: return Theme.working
        case .ask: return Theme.ask
        case .error: return Theme.error
        default: return nil
        }
    }
}

/// Peek: an option on the edge's grey, as the canvas's card has it.
private struct PeekStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.step(.chip))
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 16)
            .frame(height: Theme.Metric.cardButton)
            .background(Theme.edge, in: Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}
