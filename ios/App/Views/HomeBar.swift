import SwiftUI
import TtylKit

enum HomeTab: CaseIterable {
    case home, workspaces

    var icon: String {
        switch self {
        case .home: return "house"
        case .workspaces: return "square.grid.2x2"
        }
    }

    var label: String {
        switch self {
        case .home: return t("Home")
        case .workspaces: return t("Workspaces")
        }
    }
}

/// The agent a new mate runs.
enum MateAgent: String, CaseIterable, Identifiable {
    case claude = "Claude", codex = "Codex"
    var id: String { rawValue }
    /// The `new_model` ttyld takes; Claude uses the profile's default.
    var model: String? { self == .codex ? "codex" : nil }
}

/// The Home and Workspaces tabs and a field that starts a mate, floating over
/// the bottom of the screen. Typing folds the tabs away and opens the
/// workspace, agent and watch choices above the field.
struct HomeBar: View {
    @EnvironmentObject var model: AppModel
    @Binding var tab: HomeTab
    var composing: FocusState<Bool>.Binding
    @State private var task = ""
    @State private var workspace: Int?
    @State private var agent: MateAgent = .claude
    @State private var watch = false
    @State private var started = 0
    @Namespace private var selection
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var open: Bool { composing.wrappedValue }
    private var empty: Bool { task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if open {
                choices.transition(Motion.slide(.bottom, reduce: reduceMotion))
            }
            HStack(alignment: .bottom, spacing: 10) {
                if !open {
                    tabs.transition(.move(edge: .leading).combined(with: .opacity))
                }
                field
            }
        }
        .padding(.horizontal, 16)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: open)
        .shadow(color: .black.opacity(0.18), radius: 18, y: 8)
        .sensoryFeedback(.selection, trigger: tab)
        .sensoryFeedback(.success, trigger: started)
    }

    private var tabs: some View {
        HStack(spacing: 2) {
            ForEach(HomeTab.allCases, id: \.self) { page in
                Button { tab = page } label: {
                    Image(systemName: page.icon)
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(tab == page ? Theme.bg : Theme.dim)
                        .frame(width: 52, height: 44)
                        .background {
                            if tab == page {
                                Capsule().fill(Theme.text).matchedGeometryEffect(id: "selected", in: selection)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(page.label)
                .accessibilityAddTraits(tab == page ? .isSelected : [])
            }
        }
        .padding(4)
        .glass(Capsule())
        .animation(reduceMotion ? nil : Motion.settle, value: tab)
    }

    private var field: some View {
        HStack(alignment: .bottom, spacing: 6) {
            TextField(t("Start a mate…"), text: $task, axis: .vertical)
                .lineLimit(open ? 1...6 : 1...1)
                .font(.system(size: Theme.Size.body))
                .focused(composing)
                .padding(.leading, 18)
                .padding(.vertical, 15)
            Button(action: start) {
                Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                    .foregroundStyle(empty ? Theme.faint : Theme.bg)
                    .frame(width: 40, height: 40)
                    .background(empty ? Theme.raised : Theme.text, in: Circle())
            }
            .buttonStyle(.plain)
            .disabled(empty)
            .padding(6)
            .accessibilityLabel(watch ? t("Start and watch") : t("Start in the background"))
        }
        .frame(maxWidth: .infinity, minHeight: 52)
        .glass(RoundedRectangle(cornerRadius: 26, style: .continuous))
    }

    private var choices: some View {
        let groups = model.board.workspaceGroups
        let picked = workspace ?? groups.first?.workspace.n ?? 1
        let next = (groups.map(\.workspace.n).max() ?? 0) + 1
        let name = groups.first { $0.workspace.n == picked }?.workspace.name ?? t("new")
        return HStack(spacing: 8) {
            Menu {
                Picker(t("Workspace"), selection: Binding(get: { picked }, set: { workspace = $0 })) {
                    ForEach(groups) { g in
                        Text(verbatim: "\(g.workspace.n) · \(g.workspace.name ?? t("workspace"))").tag(g.workspace.n)
                    }
                    if groups.count < 9 {
                        Text(t("New workspace {n}", ["n": next])).tag(next)
                    }
                }
            } label: {
                chip("square.grid.2x2", "\(picked) · \(name)")
            }
            .accessibilityLabel(t("Workspace"))
            Menu {
                Picker(t("Agent"), selection: $agent) {
                    ForEach(MateAgent.allCases) { Text(verbatim: $0.rawValue).tag($0) }
                }
            } label: {
                chip("sparkle", agent.rawValue)
            }
            .accessibilityLabel(t("Agent"))
            Spacer(minLength: 0)
            Button { watch.toggle() } label: {
                chip(watch ? "eye.fill" : "eye", t("Watch"), on: watch, menu: false)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(watch ? .isSelected : [])
        }
    }

    private func chip(_ icon: String, _ title: String, on: Bool = false, menu: Bool = true) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon).font(.system(size: 12, weight: .semibold))
            Text(verbatim: title).lineLimit(1)
            if menu {
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Theme.faint)
            }
        }
        .font(.system(size: 13.5, weight: .medium))
        .foregroundStyle(on ? Theme.bg : Theme.text)
        .padding(.horizontal, 14)
        .frame(height: 38)
        .background { if on { Capsule().fill(Theme.text) } }
        .glass(Capsule())
    }

    private func start() {
        let ws = workspace ?? model.board.workspaceGroups.first?.workspace.n ?? 1
        model.startMate(task, workspace: ws, model: agent.model, watch: watch)
        task = ""
        started += 1
        composing.wrappedValue = false
    }
}

private extension View {
    /// The bar's frosted fill and hairline.
    func glass<S: InsettableShape>(_ shape: S) -> some View {
        background(.ultraThinMaterial, in: shape)
            .background(Theme.surface.opacity(0.94), in: shape)
            .overlay(shape.stroke(Theme.edge))
    }
}
