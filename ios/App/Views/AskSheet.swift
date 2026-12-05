import SwiftUI
import TtylKit

/// Deny with a reason: a few quick reasons and an optional note, sent to the
/// mate as its next message so it knows what to do instead.
struct AskSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let approval: Approval
    var onSent: () -> Void = {}
    @State private var reason: String?
    @State private var note = ""
    @FocusState private var typing: Bool

    /// Quick reasons, in the phone's language (that's also what the mate reads).
    static var reasons: [String] { [t("Try another way"), t("Not on this branch"), t("Explain first"), t("Stop here")] }

    var body: some View {
        let mate = model.board.mates[approval.mateId]
        let who = mate.map { "#\($0.number)" } ?? t("A mate")
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Deny with a note").font(.system(size: 22, weight: .semibold))
                HStack(spacing: 6) {
                    Text(verbatim: "\(who) \(mate?.name ?? "")").font(.system(size: Theme.Size.callout, weight: .medium))
                    Text(verbatim: "·")
                    Text(verbatim: approval.inputPreview.isEmpty ? approval.toolName : approval.inputPreview)
                        .font(Theme.mono(12.5))
                        .lineLimit(1)
                }
                .foregroundStyle(Theme.dim)
            }
            FlowLayout(spacing: 8) {
                ForEach(Self.reasons, id: \.self) { r in
                    Button(r) {
                        withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) { reason = reason == r ? nil : r }
                    }
                    .buttonStyle(ChipStyle(selected: reason == r))
                    .accessibilityAddTraits(reason == r ? .isSelected : [])
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                Text(t("Note for {name} (optional)", ["name": who]))
                    .font(.system(size: Theme.Size.caption))
                    .foregroundStyle(Theme.faint)
                TextField("Skip the integration tests, they need Docker", text: $note, axis: .vertical)
                    .lineLimit(2...5)
                    .focused($typing)
            }
            .padding(12)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous).stroke(Theme.edge))
            Spacer(minLength: 0)
            HStack(spacing: 10) {
                Button("Cancel") { dismiss() }
                    .buttonStyle(PillButtonStyle(height: 52))
                Button(t("Send to {name}", ["name": who])) { send() }
                    .buttonStyle(PillButtonStyle(primary: true, height: 52))
            }
        }
        .padding(20)
        .presentationBackground(Theme.surface)
        .presentationDragIndicator(.visible)
        .onChange(of: model.board.approvals[approval.id] == nil) { _, gone in
            // Answered somewhere else (the Mac, a notification).
            if gone { dismiss() }
        }
    }

    private func send() {
        let parts = [reason, note.trimmingCharacters(in: .whitespacesAndNewlines)]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
        model.answer(approval, .deny, note: parts.isEmpty ? nil : parts.joined(separator: ". "))
        let who = model.board.mates[approval.mateId].map { "#\($0.number)" } ?? t("A mate")
        model.show(t("Denied {name}", ["name": who]))
        onSent()
        dismiss()
    }
}
