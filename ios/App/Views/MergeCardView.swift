import SwiftUI
import TtylKit

/// A mate asking you to merge its pull request: what it did, the pull
/// requests and whether their checks are green, and Merge. Shown only for
/// the mate you are looking at.
struct MergeCardView: View {
    @EnvironmentObject var model: AppModel
    let card: MergeCard
    @State private var asking = false
    @State private var declining = false
    @State private var note = ""
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "arrow.triangle.merge")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(Theme.ok)
                    .frame(width: 26, height: 26)
                    .background(Theme.ok.opacity(0.14), in: Circle())
                Text(card.state == .merging ? t("Merging…") : t("Ready to merge"))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.ok)
                Spacer()
                Button { if let u = URL(string: card.url) { openURL(u) } } label: {
                    Text(verbatim: "\(card.repo.split(separator: "/").last.map(String.init) ?? card.repo) #\(card.number)")
                        .font(Theme.mono(12.5, .medium))
                        .foregroundStyle(Theme.dim)
                }
                .buttonStyle(.plain)
            }
            if !card.summary.isEmpty {
                Text(card.summary)
                    .font(.system(size: 18, weight: .bold))
                    .lineLimit(4)
            }
            if !card.set.isEmpty {
                FlowLayout(spacing: 6) {
                    ForEach(card.set) { pr in chip(pr) }
                }
            }
            if let n = card.note, !n.isEmpty, card.state == .open {
                Text(n).font(.system(size: 13.5)).foregroundStyle(Theme.errorText).lineLimit(3)
            }
            if card.waiting {
                Text("Merges by itself once every pull request is green.")
                    .font(.system(size: 13.5)).foregroundStyle(Theme.dim)
            }
            if card.state == .merging {
                ProgressView().tint(Theme.ok).frame(maxWidth: .infinity)
            } else {
                HStack(spacing: 8) {
                    Button("Decline") { declining = true }
                        .buttonStyle(PillButtonStyle(height: 50))
                    Button {
                        if card.notGreen.isEmpty {
                            model.answerMerge(card, AnswerMerge(action: .merge))
                        } else {
                            asking = true
                        }
                    } label: {
                        Label("Merge", systemImage: "arrow.triangle.merge")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Color(hex: 0x06231A))
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(Theme.ok, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    }
                    .buttonStyle(PressStyle())
                    .layoutPriority(1)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.ok.opacity(0.06), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).stroke(Theme.ok.opacity(0.35), lineWidth: 0.8))
        .confirmationDialog("Some pull requests aren't green yet", isPresented: $asking, titleVisibility: .visible) {
            Button("Merge the green ones now") { model.answerMerge(card, AnswerMerge(action: .merge, scope: .green)) }
            Button("Merge all once they're green") { model.answerMerge(card, AnswerMerge(action: .merge, scope: .wait)) }
            Button("Merge all now", role: .destructive) { model.answerMerge(card, AnswerMerge(action: .merge, scope: .all)) }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Decline the merge", isPresented: $declining) {
            TextField("Note for the mate", text: $note)
            Button("Cancel", role: .cancel) {}
            Button("Decline", role: .destructive) {
                model.answerMerge(card, AnswerMerge(action: .decline, note: note.isEmpty ? nil : note))
                note = ""
            }
        }
    }

    private func chip(_ pr: MergeCard.SetPr) -> some View {
        let done = pr.state == "merged"
        let color: Color = done ? Theme.running : (pr.green == true ? Theme.ok : (pr.green == false ? Theme.error : Theme.faint))
        return HStack(spacing: 5) {
            Image(systemName: done ? "checkmark.circle.fill" : (pr.green == true ? "checkmark" : (pr.green == false ? "xmark" : "clock")))
                .font(.system(size: 10.5, weight: .bold))
            Text(verbatim: "\(pr.repo.split(separator: "/").last.map(String.init) ?? pr.repo) #\(pr.number)")
                .font(.system(size: 12.5, weight: .medium))
        }
        .foregroundStyle(color)
        .padding(.horizontal, 10)
        .frame(height: 26)
        .background(color.opacity(0.12), in: Capsule())
    }
}

/// Lays chips out in rows, wrapping when a row is full.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, widest: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0, x + s.width > width { x = 0; y += row + spacing; row = 0 }
            x += s.width + spacing
            row = max(row, s.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, width), height: y + row)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, row: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > bounds.minX, x + s.width > bounds.maxX { x = bounds.minX; y += row + spacing; row = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
            x += s.width + spacing
            row = max(row, s.height)
        }
    }
}
