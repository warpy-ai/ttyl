import SwiftUI
import TtylKit

/// Start a mate from the phone. It runs on the Mac like any other.
struct NewMateSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var task = ""
    @State private var workspace: Int?
    @State private var agent: Agent = .claude
    @FocusState private var focused: Bool

    /// Opened from a workspace's +, it starts there.
    init(initialWorkspace: Int? = nil, initialTask: String = "") {
        _workspace = State(initialValue: initialWorkspace)
        _task = State(initialValue: initialTask)
    }

    enum Agent: String, CaseIterable, Identifiable {
        case claude = "Claude", codex = "Codex"
        var id: String { rawValue }
        /// The `new_model` ttyld takes; Claude uses the profile's default.
        var model: String? { self == .codex ? "codex" : nil }
    }

    var body: some View {
        let groups = model.board.workspaceGroups
        let picked = workspace ?? groups.first?.workspace.n ?? 1
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Button("Cancel") { dismiss() }.foregroundStyle(Theme.dim)
                Spacer()
                Text("New mate").font(.system(size: 17, weight: .semibold))
                Spacer()
                Color.clear.frame(width: 52)
            }
            TextField("What should it do?", text: $task, axis: .vertical)
                .lineLimit(4...8)
                .font(.system(size: 16))
                .padding(16)
                .background(Theme.bg, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Color.white.opacity(0.1)))
                .focused($focused)
            section(t("WORKSPACE")) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(groups) { g in
                            choice("\(g.workspace.n) · \(g.workspace.name ?? t("workspace"))", on: picked == g.workspace.n) {
                                workspace = g.workspace.n
                            }
                        }
                        // No cap on workspaces: ttyld makes this one when the mate starts in it.
                        let next = (groups.map(\.workspace.n).max() ?? 0) + 1
                        choice("+ \(next)", on: picked == next) { workspace = next }
                    }
                }
            }
            section(t("AGENT")) {
                HStack(spacing: 8) {
                    ForEach(Agent.allCases) { a in
                        choice(a.rawValue, on: agent == a) { agent = a }
                    }
                }
            }
            Spacer()
            Button("Start in the background") { start(picked, watch: false) }
                .buttonStyle(PillButtonStyle(primary: true, height: 54))
                .disabled(task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Start and watch") { start(picked, watch: true) }
                .buttonStyle(PillButtonStyle(height: 54))
                .disabled(task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Text("In the background it joins the honeycomb and taps you when it needs you.")
                .font(.system(size: 13)).foregroundStyle(Theme.dim)
                .frame(maxWidth: .infinity)
                .multilineTextAlignment(.center)
        }
        .padding(20)
        .presentationBackground(Theme.surface)
        .presentationDragIndicator(.visible)
        .onAppear { focused = true }
    }

    private func start(_ ws: Int, watch: Bool) {
        model.startMate(task, workspace: ws, model: agent.model, watch: watch)
        dismiss()
    }

    private func section<C: View>(_ title: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 11, weight: .semibold)).tracking(0.9).foregroundStyle(Theme.faint)
            content()
        }
    }

    private func choice(_ title: String, on: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 14, weight: on ? .semibold : .medium))
                .foregroundStyle(on ? Theme.bg : Theme.dim)
                .padding(.horizontal, 16)
                .frame(minHeight: 44)
                .background(on ? Theme.text : Theme.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(on ? 0 : 0.1)))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
