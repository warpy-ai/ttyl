import SwiftUI
import TtylKit

/// The desktop's inbox as a sidebar: every mate in Needs you, Working,
/// Later and Settled, with a status dot. Slides in from the left edge.
struct InboxSidebar: View {
    @EnvironmentObject var model: AppModel
    var onPick: (Mate) -> Void

    private struct InboxGroup: Identifiable {
        let id: String
        let title: String
        let mates: [Mate]
    }

    private var groups: [InboxGroup] {
        let board = model.board
        let all = board.byPriority
        let rank = { (m: Mate) in board.priority(of: m) }
        return [
            InboxGroup(id: "needs", title: t("Needs you"), mates: all.filter { rank($0) <= 2 }),
            InboxGroup(id: "working", title: t("Working"), mates: all.filter { rank($0) == 3 }),
            InboxGroup(id: "later", title: t("Later"), mates: all.filter { rank($0) == 5 }),
            InboxGroup(id: "settled", title: t("Settled"), mates: all.filter { rank($0) == 4 }),
        ].filter { !$0.mates.isEmpty }
    }

    var body: some View {
        let manyWorkspaces = Set(model.board.byPriority.map(\.workspace)).count > 1
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if groups.isEmpty {
                    Text("No mates yet")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.dim)
                        .padding(.horizontal, 18)
                        .padding(.top, 8)
                }
                ForEach(groups) { g in
                    HStack(spacing: 6) {
                        Text(g.title.uppercased())
                        Text(verbatim: "\(g.mates.count)")
                    }
                    .font(.system(size: 11, weight: .semibold))
                    .tracking(0.8)
                    .foregroundStyle(Theme.faint)
                    .padding(.horizontal, 18)
                    .padding(.top, 18)
                    .padding(.bottom, 4)
                    .accessibilityAddTraits(.isHeader)
                    ForEach(g.mates) { m in
                        Button { onPick(m) } label: {
                            InboxRow(mate: m, state: model.board.bubble(of: m), showWorkspace: manyWorkspaces)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
    }
}

private struct InboxRow: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate
    let state: BubbleState
    let showWorkspace: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            GlyphShape(slot: mate.slot)
                .stroke(Theme.tint(slot: mate.slot), style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                .frame(width: 18, height: 18)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(verbatim: "#\(mate.number)").font(Theme.mono(13)).foregroundStyle(Theme.faint)
                    if mate.name != nil {
                        Text(verbatim: mate.label).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                    }
                    if showWorkspace {
                        Text(verbatim: "ws\(mate.workspace)").font(Theme.mono(11)).foregroundStyle(Theme.faint)
                    }
                }
                Text(note)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.dim)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            Circle().fill(dot).frame(width: 8, height: 8).padding(.top, 6)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 9)
        .contentShape(Rectangle())
        .opacity(state.dim ? 0.75 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(mate.label), \(note)"))
    }

    private var note: String {
        switch state {
        case .ask:
            if let a = model.board.approvalIncludingHelpers(for: mate.id) {
                return a.description.isEmpty ? t("Can I use {tool}?", ["tool": a.toolName]) : a.description
            }
            return mate.helperAsk ?? mate.statusNote ?? t("Waiting for you")
        case .error: return mate.statusNote ?? t("Stopped unexpectedly")
        case .reply: return mate.lastReply ?? mate.statusNote ?? t("Waiting for you")
        case .working: return mate.statusNote ?? t("Working…")
        case .held: return t("Waiting for the usage limit")
        case .later:
            if let until = mate.laterUntil { return t("Until {time}", ["time": Theme.clock(until)]) }
            return mate.lastReply ?? t("Later")
        case .settled: return mate.lastReply ?? mate.statusNote ?? t("Nothing needs you")
        }
    }

    private var dot: Color {
        switch state {
        case .ask: return Theme.ask
        case .error: return Theme.error
        case .reply: return Theme.text
        case .working: return Theme.running
        case .held: return Theme.held
        case .settled, .later: return Color.white.opacity(0.18)
        }
    }
}
