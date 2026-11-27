import SwiftUI
import TtylKit

/// An approval in full, with a note to send along when you deny it.
struct AskSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let approval: Approval
    @State private var note = ""

    var body: some View {
        let mate = model.board.mates[approval.mateId]
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Text("?").font(.system(size: 15, weight: .bold)).foregroundStyle(Theme.bg)
                    .frame(width: 26, height: 26).background(Theme.ask, in: Circle())
                Text(t("{name} wants to use {tool}", ["name": mate?.label ?? t("A mate"), "tool": approval.toolName]))
                    .font(.system(size: 18, weight: .semibold))
            }
            if !approval.inputPreview.isEmpty {
                ScrollView {
                    Text(approval.inputPreview)
                        .font(Theme.mono(14))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
                .frame(maxHeight: 220)
                .padding(14)
                .background(Theme.deep, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            if !approval.description.isEmpty {
                Text(approval.description).font(.system(size: 14.5)).foregroundStyle(Theme.dim)
            }
            HStack(spacing: 10) {
                Button("Deny") {
                    model.answer(approval, .deny, note: note)
                    dismiss()
                }
                .buttonStyle(PillButtonStyle(height: 54))
                Button("Allow") {
                    model.answer(approval, .allow)
                    dismiss()
                }
                .buttonStyle(PillButtonStyle(primary: true, height: 54))
            }
            Text("Deny with a note (optional)").font(.system(size: 13)).foregroundStyle(Theme.dim)
            TextField("Open the PR as a draft instead", text: $note, axis: .vertical)
                .lineLimit(1...4)
                .padding(12)
                .background(Theme.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.1)))
            Spacer(minLength: 0)
        }
        .padding(20)
        .presentationBackground(Theme.surface)
        .presentationDragIndicator(.visible)
        .onChange(of: model.board.approvals[approval.id] == nil) { _, gone in
            // Answered somewhere else (the Mac, a notification).
            if gone { dismiss() }
        }
    }
}
