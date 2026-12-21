import SwiftUI
import TtylKit

// The pieces of an artifact full screen (canvas I3 frame 2), which
// ArtifactSheet lays out when a project's screen pushes it.

extension ArtifactKind {
    /// Its kind in a word, as a project's artifact row says it: "doc".
    var word: String {
        switch self {
        case .doc: return t("doc")
        case .code: return t("code")
        case .table: return t("table")
        case .image: return t("image")
        case .page: return t("page")
        case .diagram: return t("diagram")
        }
    }
}

extension ArtifactView {
    /// Who made it: its mate, or the Captain when the mate is the lead the
    /// Captain stands in for.
    func maker(_ board: Board) -> String {
        if board.workspaces[workspaceId]?.retiredLead == mateId { return t("Captain") }
        return board.mates[mateId]?.label ?? t("A mate")
    }
}

/// The artifact screen's bar: back to the project, the title in the
/// middle, and a menu of the rest.
struct ArtifactScreenBar<Items: View>: View {
    @Environment(\.dismiss) private var dismiss
    let back: String
    let title: String
    @ViewBuilder var menu: () -> Items

    var body: some View {
        HStack(spacing: 4) {
            Button { dismiss() } label: {
                HStack(spacing: 2) {
                    PathIcon(d: ScreenIcon.back).stroke(Theme.text, size: 22)
                        .frame(width: 40, height: 40)
                    Text(verbatim: back).type(.body).lineLimit(1).padding(.leading, -6)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: back))
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(verbatim: title)
                .type(.nav)
                .lineLimit(1)
                .layoutPriority(1)
            Menu { menu() } label: {
                PathIcon(d: ScreenIcon.more).stroke(Theme.text, size: 22)
                    .frame(width: 40, height: 40)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More actions")
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .foregroundStyle(Theme.text)
        .padding(.horizontal, 12)
        .frame(height: 52)
    }
}

/// The artifact screen's foot: "Ask about this", which hands it to the
/// Captain (none without one), and the version on screen.
struct AskPill<Version: View>: View {
    let ask: (() -> Void)?
    @ViewBuilder var version: () -> Version

    var body: some View {
        HStack(spacing: 8) {
            if let ask {
                Button(action: ask) {
                    HStack(spacing: 4) {
                        PathIcon(d: PathIcon.plus).stroke(Theme.text, size: 16)
                        Text("Ask about this").type(.chip)
                    }
                    .foregroundStyle(Theme.text)
                    .padding(.horizontal, 16)
                    .frame(height: Theme.Metric.composerButton)
                    .background(Theme.raised, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityHint(Text("Sends it to the Captain"))
            }
            Spacer(minLength: 0)
            version().padding(.trailing, 10)
        }
        .padding(.horizontal, 8)
        .frame(height: Theme.Metric.composer)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.Metric.composerRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.Metric.composerRadius, style: .continuous).strokeBorder(Theme.edge))
        .padding(.horizontal, 12)
    }
}

/// The canvas's bar icons on the project and artifact screens, on its
/// 24 pt grid.
enum ScreenIcon {
    static let back = "M15 5l-7 7 7 7"
    static let forward = "M9 5l7 7-7 7"
    static let more = "M5 12h.01M12 12h.01M19 12h.01"
}
