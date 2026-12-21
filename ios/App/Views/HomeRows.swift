import SwiftUI
import TtylKit

/// A project on home and the updates under it (canvas I1). A project
/// shows its mates' three latest updates and "N more updates",
/// which opens the rest in place; a search shows what it matched.
struct HomeProjectBlock: View {
    let project: HomeProject
    /// The lines under the row, newest first.
    let updates: [Mate]
    /// The rest of the updates are open.
    let showsAll: Bool
    var onMore: () -> Void
    var onPin: () -> Void
    var onStart: () -> Void

    /// The updates a project shows before "more".
    static let latest = 3

    var body: some View {
        let more = updates.count - Self.latest
        VStack(alignment: .leading, spacing: 0) {
            ProjectRow(project: project, below: updates.isEmpty ? 12 : 4, onPin: onPin, onStart: onStart)
            if !updates.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(showsAll ? updates : Array(updates.prefix(Self.latest))) { m in
                        UpdateLine(mate: m).transition(.opacity)
                    }
                    if more > 0 { moreButton(more) }
                }
                .padding(.leading, Theme.Metric.projectMark + 14)
                .padding(.bottom, more > 0 ? 0 : 12)
            }
        }
    }

    /// "5 more updates", or "Show less" while they are open. The project's
    /// gap below is part of it, for a taller target.
    private func moreButton(_ more: Int) -> some View {
        Button(action: onMore) {
            Text(showsAll ? t("Show less") : more == 1 ? t("1 more update") : t("{n} more updates", ["n": more]))
                .type(.sub)
                .foregroundStyle(Theme.dim)
                .padding(.leading, Theme.Metric.updateGlyph + 10)
                .padding(.top, 2)
                .padding(.bottom, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// A project's row: its mark, its name, a blue dot while a mate works or an
/// amber ring while one waits on you, and when its latest update came.
/// Tapping it opens the project, its Captain when Crew is on; holding it
/// pins or unpins it, or starts a mate there.
struct ProjectRow: View {
    @EnvironmentObject var model: AppModel
    let project: HomeProject
    /// The gap under the row: 12, or 4 over its updates.
    var below: CGFloat = 12
    var onPin: () -> Void
    var onStart: () -> Void

    var body: some View {
        let n = project.n
        let name = WorkspaceStory.title(n, model.board)
        Button {
            model.path.append(model.board.workspaces[n]?.crew == true ? .captain(n) : .project(n))
        } label: {
            HStack(spacing: 14) {
                ProjectMark(n: n)
                Text(verbatim: name)
                    .type(.row)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                signal
                if let at = project.latest {
                    Text(verbatim: HomeTime.since(at))
                        .type(.cap)
                        .foregroundStyle(Theme.dim)
                        .padding(.leading, 8)
                }
            }
            .foregroundStyle(Theme.text)
            .frame(height: Theme.Metric.projectMark)
            .padding(.top, 12)
            .padding(.bottom, below)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button(project.pinned ? t("Unpin") : t("Pin"), systemImage: project.pinned ? "pin.slash" : "pin", action: onPin)
            Button(t("Start a mate in {name}", ["name": name]), systemImage: "plus", action: onStart)
        }
        .accessibilityLabel(Text(verbatim: name))
        .accessibilityValue(signalWords)
        .accessibilityAction(named: project.pinned ? t("Unpin") : t("Pin"), onPin)
        .accessibilityAction(named: t("Start a mate in {name}", ["name": name]), onStart)
    }

    @ViewBuilder private var signal: some View {
        switch project.signal {
        case .working:
            let blue = Theme.working
            Circle().fill(blue)
                .frame(width: 8, height: 8)
                .background(Circle().fill(blue.opacity(0.22)).frame(width: 14, height: 14))
        case .waiting:
            Circle().strokeBorder(Theme.ask, lineWidth: 1.6).frame(width: 8, height: 8)
        case nil:
            EmptyView()
        }
    }

    private var signalWords: String {
        switch project.signal {
        case .working: return t("working")
        case .waiting: return t("waits on you")
        case nil: return ""
        }
    }
}

/// One mate's update under its project: its glyph, what it asks (in amber),
/// its crash (in red) or what it last said or is doing, and when. Tapping
/// it opens the mate; holding it has the mate's actions. The lead the
/// Captain stands in for shows as the Captain and opens its chat.
struct UpdateLine: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate

    var body: some View {
        let look = MateLook(mate, model.board)
        let line = Self.line(look)
        let captain = model.board.workspaces[mate.workspace]?.retiredLead == mate.id
        Button { model.path.append(captain ? .captain(mate.workspace) : .mate(mate.id)) } label: {
            HStack(spacing: 10) {
                if captain {
                    CaptainGlyph(size: Theme.Metric.updateGlyph)
                } else {
                    MateTile(slot: mate.slot)
                }
                Text(WorkspaceStory.inline(line))
                    .type(.sub)
                    .foregroundStyle(Self.color(look.state))
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(verbatim: HomeTime.since(mate.statusSince))
                    .type(.cap)
                    .foregroundStyle(Theme.dim)
            }
            .frame(height: Theme.Metric.updateLine)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            if mate.status == .running {
                Button("Stop", systemImage: "stop.fill") { model.stop(mate.id) }
            }
            if look.state == .later {
                Button("Bring back", systemImage: "sun.max") { model.bringBack(mate.id) }
            } else {
                Button("Later", systemImage: "moon") { model.later(mate.id) }
            }
            Button("Settle", systemImage: "checkmark") { model.settle(mate.id) }
            Button("Restart", systemImage: "arrow.clockwise") { model.restart(mate.id) }
        }
        .accessibilityLabel(Text(verbatim: "\(captain ? t("Captain") : mate.label), \(line)"))
    }

    /// The update on one line; an ask says it asks you.
    static func line(_ look: MateLook) -> String {
        let words = look.words.split(whereSeparator: \.isNewline).joined(separator: " ")
        return look.state == .ask ? t("Asks you: {ask}", ["ask": lowerFirst(words)]) : words
    }

    static func color(_ state: BubbleState) -> Color {
        switch state {
        case .ask: return Theme.ask
        case .error: return Theme.errorText
        default: return Theme.text.opacity(0.85)
        }
    }

    /// "Merge #958" after "Asks you: " reads "merge #958"; "PR #12" and
    /// "I" keep their capitals.
    private static func lowerFirst(_ s: String) -> String {
        let letters = s.prefix(2)
        guard letters.count == 2, letters.last!.isLowercase else { return s }
        return s.prefix(1).lowercased() + s.dropFirst()
    }
}

/// When an update came, as home says it.
enum HomeTime {
    /// `now`, `2m`, `3h`, `5d`, and from a week on the date, `15 Nov`.
    static func since(_ ms: Int64) -> String {
        let seconds = Date().timeIntervalSince1970 - Double(ms) / 1000
        guard seconds >= 7 * 86400 else { return Theme.ago(ms) }
        return date.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
    }

    private static let date: DateFormatter = {
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("dMMM")
        return f
    }()
}
