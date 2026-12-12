import SwiftUI
import TtylKit

/// Send a merge card back with a note: declines it, and the note goes to
/// the mate as the reason (mirrors `AskSheet`, and desktop's "Send back
/// with a note…" on `MergeCard.tsx`).
struct MergeNoteSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let merge: MergeView
    @State private var note = ""
    @FocusState private var typing: Bool

    var body: some View {
        let mate = model.board.mates[merge.mateId]
        let who = mate.map { "#\($0.number)" } ?? t("A mate")
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text(t("Send back with a note")).font(.system(size: 22, weight: .semibold))
                HStack(spacing: 6) {
                    Text(verbatim: "\(who) \(mate?.name ?? "")").font(.system(size: Theme.Size.callout, weight: .medium))
                    Text(verbatim: "·")
                    Text(verbatim: merge.pr).font(Theme.mono(12.5)).lineLimit(1)
                }
                .foregroundStyle(Theme.dim)
            }
            VStack(alignment: .leading, spacing: 6) {
                Text(t("What should change? (optional)"))
                    .font(.system(size: Theme.Size.caption))
                    .foregroundStyle(Theme.faint)
                TextField(t("Split the migration into its own pull request"), text: $note, axis: .vertical)
                    .lineLimit(2...5)
                    .focused($typing)
            }
            .padding(12)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous).stroke(Theme.edge))
            Spacer(minLength: 0)
            HStack(spacing: 10) {
                Button(t("Cancel")) { dismiss() }
                    .buttonStyle(PillButtonStyle(height: 52))
                Button(t("Send to {name}", ["name": who])) { send() }
                    .buttonStyle(PillButtonStyle(primary: true, height: 52))
            }
        }
        .padding(20)
        .presentationBackground(Theme.surface)
        .presentationDragIndicator(.visible)
        .onChange(of: model.board.merges[merge.id]?.state == .open || model.board.merges[merge.id]?.state == .merging) { _, open in
            // Answered somewhere else (the Mac, another phone).
            if !open { dismiss() }
        }
    }

    private func send() {
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let who = model.board.mates[merge.mateId].map { "#\($0.number)" } ?? t("A mate")
        model.answerMerge(merge, .decline, note: trimmed.isEmpty ? nil : trimmed) {
            model.show(t("Sent back to {name}", ["name": who]))
        }
        dismiss()
    }
}
