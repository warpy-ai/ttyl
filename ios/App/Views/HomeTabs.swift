import SwiftUI
import TtylKit

/// Home's tab bar (canvas I1): Projects, where you are; Inbox, the asks
/// waiting, with an amber dot while anything asks; Artifacts; Settings.
/// The phone has no screen of its own for Artifacts: the tab opens the
/// latest project's, and does nothing while there is no project.
struct HomeTabs: View {
    static let height: CGFloat = 50

    @EnvironmentObject var model: AppModel
    var onProjects: () -> Void
    var onArtifacts: (() -> Void)?
    var onSettings: () -> Void

    var body: some View {
        let inbox = model.inbox
        HStack(spacing: 10) {
            tab(PathIcon.projects, t("Projects"), on: true, action: onProjects)
            tab(PathIcon.inbox, t("Inbox"), dot: inbox.asks) { model.path.append(inbox.route) }
                .accessibilityValue(inbox.asks ? t("waits on you") : "")
            tab(PathIcon.artifacts, t("Artifacts")) { onArtifacts?() }
            tab(PathIcon.settings, t("Settings"), action: onSettings)
        }
        .frame(maxWidth: .infinity)
    }

    private func tab(_ d: String, _ label: String, on: Bool = false, dot: Bool = false,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            PathIcon(d: d)
                .stroke(on ? Theme.text : Theme.dim, size: 24)
                .frame(width: 74, height: Self.height)
                .background(on ? Theme.raised : .clear, in: Capsule())
                .overlay(alignment: .topTrailing) {
                    if dot {
                        Circle().fill(Theme.ask).frame(width: 8, height: 8).padding(.top, 9).padding(.trailing, 20)
                    }
                }
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

extension AppModel {
    /// Where Inbox goes and whether anything asks: the review of the oldest
    /// approval, else the mate that has waited longest with a question or
    /// a merge, else the review's all clear.
    var inbox: (route: Route, asks: Bool) {
        if let a = board.approvals.values.min(by: { $0.createdAt < $1.createdAt }) { return (.review(a.mateId), true) }
        if let m = board.byPriority.first(where: { board.priority(of: $0) == 0 }) { return (.mate(m.id), true) }
        return (.review(""), false)
    }
}
