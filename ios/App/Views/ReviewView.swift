import SwiftUI
import TtylKit

/// The asks, one screen each: what the mate wants to do, in ttyl's words,
/// the command itself, why (its last message), the facts, and a sticky
/// Deny / Allow bar under your thumb. Answering moves on to the next ask;
/// after the last one it says so.
struct ReviewView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The mate whose ask to show first (a helper's ask counts for its parent).
    let mateId: String
    @State private var currentId: String?
    /// Answered here but not yet confirmed by the Mac.
    @State private var answered: Set<String> = []
    @State private var denying: Approval?

    private var queue: [Approval] {
        model.board.approvals.values
            .filter { !answered.contains($0.id) }
            .sorted { $0.createdAt < $1.createdAt }
    }

    private var current: Approval? {
        if let id = currentId, let a = model.board.approvals[id], !answered.contains(id) { return a }
        return queue.first
    }

    var body: some View {
        VStack(spacing: 0) {
            nav
            if let a = current {
                ScrollView {
                    page(a)
                        .id(a.id)
                        .transition(Motion.page(reduce: reduceMotion))
                }
                .scrollIndicators(.hidden)
                actions(a)
            } else {
                allClear
            }
        }
        .background(Theme.bg.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .onAppear {
            if currentId == nil {
                currentId = model.board.approvalIncludingHelpers(for: mateId)?.id
            }
        }
        .onChange(of: current?.mateId, initial: true) { old, new in
            if let old, old != new { model.close(old) }
            if let new { model.open(new) }
        }
        .onDisappear { if let id = current?.mateId { model.close(id) } }
        .sheet(item: $denying) { a in
            AskSheet(approval: a, onSent: { advance(from: a) })
                .presentationDetents([.medium, .large])
        }
    }

    // ---- parts -------------------------------------------------------------

    private var nav: some View {
        HStack {
            Button { dismiss() } label: {
                Image(systemName: "chevron.left").font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 36, height: 36)
                    .background(Theme.surface, in: Circle())
                    .overlay(Circle().stroke(Theme.edge))
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back")
            Spacer()
            if let a = current, queue.count > 1, let i = queue.firstIndex(of: a) {
                HStack(spacing: 8) {
                    Text(t("Ask {i} of {n}", ["i": i + 1, "n": queue.count]))
                        .font(.system(size: Theme.Size.callout, weight: .medium))
                        .foregroundStyle(Theme.dim)
                    HStack(spacing: 4) {
                        ForEach(0..<min(queue.count, 6), id: \.self) { j in
                            Capsule().fill(j == i ? Theme.text : Theme.edge).frame(width: 14, height: 3)
                        }
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.horizontal, 10)
        .padding(.bottom, 4)
    }

    private func page(_ a: Approval) -> some View {
        let mate = model.board.mates[a.mateId]
        let top = mate?.parent.flatMap { model.board.mates[$0] } ?? mate
        return VStack(alignment: .leading, spacing: 16) {
            if let mate {
                HStack(spacing: 8) {
                    GlyphTile(slot: (top ?? mate).slot, size: 26)
                    Text(verbatim: "#\(mate.number)").font(Theme.mono(13, .medium)).foregroundStyle(Theme.dim)
                    Text(verbatim: mate.isHelper ? (mate.statusNote ?? t("helper")) : mate.label)
                        .font(.system(size: 14, weight: .semibold))
                        .lineLimit(1)
                    if let top, mate.isHelper {
                        Text(t("for {name}", ["name": top.label])).font(.system(size: Theme.Size.callout)).foregroundStyle(Theme.dim)
                            .lineLimit(1)
                    }
                }
            }
            Text(Self.title(a))
                .font(.system(size: 28, weight: .semibold))
                .tracking(-0.6)
                .fixedSize(horizontal: false, vertical: true)
            if !a.inputPreview.isEmpty {
                ScrollView {
                    Text(verbatim: a.inputPreview)
                        .font(Theme.mono(14))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
                .frame(maxHeight: 220)
                .fixedSize(horizontal: false, vertical: true)
                .padding(14)
                .background(Theme.deep, in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous).stroke(Theme.edge))
            }
            if !a.description.isEmpty && a.description != a.inputPreview {
                Text(verbatim: a.description).font(.system(size: Theme.Size.body)).foregroundStyle(Theme.dim)
            }
            if let why = why(a) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(t("Why it wants this").uppercased()).font(.system(size: 11, weight: .semibold)).tracking(0.8)
                        .foregroundStyle(Theme.faint)
                    Text(verbatim: why)
                        .font(.system(size: Theme.Size.body))
                        .lineSpacing(3)
                        .lineLimit(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                        .card(16)
                }
            }
            VStack(spacing: 0) {
                fact(t("Tool"), a.toolName, mono: true)
                Rectangle().fill(Theme.line).frame(height: 1)
                fact(t("Waiting"), Theme.ago(a.createdAt), mono: true)
                if let mate {
                    Rectangle().fill(Theme.line).frame(height: 1)
                    let ws = model.board.workspaces[mate.workspace]?.name
                    fact(t("Workspace"), ws.map { "\(mate.workspace) · \($0)" } ?? "\(mate.workspace)", mono: false)
                }
                if let folder = a.folder {
                    Rectangle().fill(Theme.line).frame(height: 1)
                    fact(t("Folder"), folder, mono: true)
                }
                if let changes = a.changes {
                    Rectangle().fill(Theme.line).frame(height: 1)
                    fact(t("Changes"), changes, mono: true)
                }
                if let reaches = a.reaches {
                    Rectangle().fill(Theme.line).frame(height: 1)
                    fact(t("Reaches"), reaches, mono: true)
                }
            }
            .card(16)
            Button {
                model.path.append(.mate(top?.id ?? a.mateId))
            } label: {
                Label("Open the conversation", systemImage: "bubble.left")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Theme.dim)
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .padding(.bottom, 24)
    }

    private func fact(_ label: String, _ value: String, mono: Bool) -> some View {
        HStack {
            Text(verbatim: label).foregroundStyle(Theme.dim)
            Spacer()
            Text(verbatim: value).font(mono ? Theme.mono(13) : .system(size: 14)).lineLimit(1)
        }
        .font(.system(size: 14))
        .padding(.horizontal, 14)
        .frame(minHeight: 42)
    }

    private func actions(_ a: Approval) -> some View {
        HStack(spacing: 8) {
            Button { denying = a } label: {
                Image(systemName: "square.and.pencil").font(.system(size: 17, weight: .medium))
            }
            .buttonStyle(PillButtonStyle(height: 52))
            .frame(width: 56)
            .accessibilityLabel("Deny with a note")
            Button("Deny") { answer(a, .deny) }
                .buttonStyle(PillButtonStyle(destructive: true, height: 52))
            Button("Allow") { answer(a, .allow) }
                .buttonStyle(PillButtonStyle(primary: true, height: 52))
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .background(Theme.bg.opacity(0.92))
        .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
    }

    private var allClear: some View {
        VStack(spacing: 14) {
            Spacer()
            Image(systemName: "checkmark")
                .font(.system(size: 26, weight: .semibold))
                .foregroundStyle(Theme.ok)
                .frame(width: 72, height: 72)
                .background(Theme.ok.opacity(0.12), in: Circle())
            Text("No more asks").font(.system(size: 22, weight: .semibold))
            // Replies and crashes still wait on home; say so rather than "all clear".
            let others = model.board.byPriority.filter { (1...2).contains(model.board.priority(of: $0)) }.count
            let working = model.board.byPriority.filter { model.board.priority(of: $0) == 3 }.count
            Group {
                if others > 0 {
                    Text(others == 1 ? t("1 more needs you") : t("{n} more need you", ["n": others]))
                } else if working > 0 {
                    Text(working == 1 ? t("1 mate working") : t("{n} mates working", ["n": working]))
                }
            }
            .font(.system(size: Theme.Size.body)).foregroundStyle(Theme.dim)
            Spacer()
            Button("Done") { dismiss() }
                .buttonStyle(PillButtonStyle(primary: true, height: 52))
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
        }
        .frame(maxWidth: .infinity)
        .transition(.opacity)
    }

    // ---- actions -------------------------------------------------------------

    private func answer(_ a: Approval, _ b: Behavior) {
        model.answer(a, b)
        let who = model.board.mates[a.mateId].map { "#\($0.number)" } ?? t("A mate")
        model.show(b == .allow ? t("Allowed {name}", ["name": who]) : t("Denied {name}", ["name": who]))
        advance(from: a)
    }

    private func advance(from a: Approval) {
        withAnimation(Motion.settle) {
            answered.insert(a.id)
            currentId = nil
        }
    }

    // ---- words ---------------------------------------------------------------

    /// The title, from the tool's category, never from model text.
    static func title(_ a: Approval) -> String {
        switch AskKind(tool: a.toolName) {
        case .command: return t("Wants to run a command")
        case .edit: return t("Wants to edit a file outside its workspace")
        case .internet: return t("Wants to send data to the internet")
        case .connector(let name), .tool(let name): return t("Wants to use {tool}", ["tool": name])
        }
    }

    /// The same line for a row: short and lower-key.
    static func askLine(_ a: Approval) -> String {
        a.description.isEmpty ? title(a) : a.description
    }

    /// The mate's last words before it asked, so you know why.
    private func why(_ a: Approval) -> String? {
        let msgs = model.board.messages[a.mateId] ?? []
        if let last = msgs.last(where: { $0.role == .mate && !$0.text.isEmpty }) { return last.text }
        let m = model.board.mates[a.mateId]
        if m?.isHelper == true { return m?.helperAsk }
        return m?.helperAsk ?? m?.statusNote
    }
}
