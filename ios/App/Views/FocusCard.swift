import SwiftUI
import TtylKit

/// The card under the honeycomb for the mate in the middle: its ask with
/// Allow and Deny, its crash, its reply, or what it's working on.
struct FocusCard: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate
    var onOpen: () -> Void
    /// While the keyboard is up the card sits on the input with less room,
    /// so its text gets fewer lines.
    var compact = false
    /// Shows the mate's merge card here: only where you picked this mate
    /// yourself (the honeycomb), never in the feed.
    var showMerge = false
    @State private var denying: Approval?

    var body: some View {
        let board = model.board
        let state = board.bubble(of: mate)
        let approval = board.approvalIncludingHelpers(for: mate.id)
        VStack(alignment: .leading, spacing: 12) {
            header(state)
            if let a = approval {
                ask(a)
            } else if showMerge, let card = board.merge(for: mate.id) {
                MergeCardView(card: card)
            } else {
                content(state)
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .kitCard(26, border: borderColor(state))
        .animation(Motion.smooth, value: board.liveTurn(of: mate.id)?.currentStep?.key)
        .animation(Motion.smooth, value: state)
        .sheet(item: $denying) { a in AskSheet(approval: a).presentationDetents([.medium, .large]) }
    }

    private func header(_ state: BubbleState) -> some View {
        HStack(spacing: 10) {
            MateTile(mate: mate, state: state, size: 36)
            VStack(alignment: .leading, spacing: 1) {
                Text(mate.label).font(.system(size: 16, weight: .semibold)).lineLimit(1)
                Text(verbatim: "#\(mate.number) · ws \(mate.workspace) · \(Theme.ago(mate.statusSince))")
                    .font(Theme.mono(11.5)).foregroundStyle(Theme.faint).lineLimit(1)
            }
            Spacer()
            let n = model.board.needsYouCount
            if state == .ask || state == .error || state == .reply, n > 1,
               let i = model.board.byPriority.firstIndex(where: { $0.id == mate.id }) {
                Text(t("{i} OF {n}", ["i": i + 1, "n": n]))
                    .font(.system(size: 10.5, weight: .semibold)).tracking(0.8)
                    .foregroundStyle(Theme.ask)
                    .padding(.horizontal, 9).frame(height: 24)
                    .background(Theme.ask.opacity(0.12), in: Capsule())
            }
        }
    }

    @ViewBuilder
    private func ask(_ a: Approval) -> some View {
        let who = a.mateId == mate.id ? "" : (model.board.mates[a.mateId].map { t("{name} asks: ", ["name": $0.label]) } ?? "")
        Text(who + (a.description.isEmpty ? t("Can I use {tool}?", ["tool": a.toolName]) : a.description))
            .font(.system(size: 20, weight: .bold))
            .lineLimit(lines(3))
        if !a.inputPreview.isEmpty {
            Text(a.inputPreview)
                .font(Theme.mono(13.5))
                .lineLimit(lines(4))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(Theme.deep, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        HStack(spacing: 8) {
            Button("Deny") { model.answer(a, .deny) }
                .buttonStyle(PillButtonStyle())
                .simultaneousGesture(LongPressGesture().onEnded { _ in denying = a })
                .accessibilityHint("Touch and hold to deny with a note")
            if Risk.isRisky(a) {
                HoldButton(title: t("Hold to allow")) { model.answer(a, .allow) }
                    .layoutPriority(1)
            } else {
                Button("Allow") { model.answer(a, .allow) }
                    .buttonStyle(PillButtonStyle(primary: true))
                    .layoutPriority(1)
            }
        }
    }

    @ViewBuilder
    private func content(_ state: BubbleState) -> some View {
        switch state {
        case .error:
            Text(mate.statusNote ?? t("Stopped unexpectedly"))
                .font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.errorText)
            HStack(spacing: 8) {
                Button("Open", action: onOpen).buttonStyle(PillButtonStyle())
                Button("Restart") { model.restart(mate.id) }.buttonStyle(PillButtonStyle(primary: true))
            }
        case .ask, .reply:
            Text(mate.helperAsk ?? mate.lastReply ?? mate.statusNote ?? t("Waiting for you"))
                .font(.system(size: 17, weight: .semibold))
                .lineLimit(lines(5))
            HStack(spacing: 8) {
                Button("Settle") { model.settle(mate.id) }.buttonStyle(PillButtonStyle())
                Button("Open", action: onOpen).buttonStyle(PillButtonStyle(primary: true))
            }
        case .working:
            if let turn = model.board.liveTurn(of: mate.id), let step = turn.currentStep {
                // What it is doing right now, and what it is writing.
                StepRow(entry: step, current: true)
                    .id(step.key)
                    .transition(.push(from: .bottom))
                if let d = turn.draft, !d.text.isEmpty, !compact {
                    Text(String(d.text.suffix(240)))
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(lines(3))
                }
            } else {
                Text(mate.statusNote ?? t("Working…"))
                    .font(.system(size: 17, weight: .semibold))
                    .lineLimit(lines(3))
            }
            HStack(spacing: 8) {
                Button("Stop") { model.stop(mate.id) }.buttonStyle(PillButtonStyle())
                Button("Watch", action: onOpen).buttonStyle(PillButtonStyle(primary: true))
            }
        case .held:
            let q = mate.queued.first { $0.holdUntil != nil }
            Text(q?.text ?? t("Waiting for the usage limit"))
                .font(.system(size: 17, weight: .semibold)).lineLimit(lines(3))
            if let q, let at = q.holdUntil {
                HStack(spacing: 8) {
                    Text(t("Sends at {time}", ["time": Theme.clock(at)])).font(Theme.mono(13)).foregroundStyle(Theme.ask)
                    Spacer()
                    Button("Send now") { model.sendNow(mate.id, queued: q.id) }.buttonStyle(ChipStyle())
                }
            }
        case .settled, .later:
            Text(mate.lastReply ?? mate.statusNote ?? t("Nothing needs you"))
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(Theme.dim)
                .lineLimit(lines(4))
            HStack(spacing: 8) {
                if state == .later {
                    Button("Bring back") { model.bringBack(mate.id) }.buttonStyle(PillButtonStyle())
                }
                Button("Open", action: onOpen).buttonStyle(PillButtonStyle(primary: true))
            }
        }
    }

    private func lines(_ n: Int) -> Int { compact ? min(n, 2) : n }

    private func borderColor(_ state: BubbleState) -> Color {
        switch state {
        case .ask: return Theme.ask.opacity(0.3)
        case .error: return Theme.error.opacity(0.35)
        default: return Color.white.opacity(0.06)
        }
    }
}
