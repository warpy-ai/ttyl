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

/// What the field sends: an ask of the project, where ttyld picks the mate,
/// or a new mate (docs/PROJECTS-PHASE-4.md, 4.9).
enum StartMode: Equatable {
    case ask, newMate
}

/// The Home and Workspaces tabs and a field that asks a project or starts a
/// mate, floating over the bottom of the screen. Typing folds the tabs away
/// and opens the choices above the field: ask the project or start a new
/// mate, the workspace, the new mate's agent, and watch. The agents and
/// their models are the ones the Mac has (`GET /v1/agents`). After an ask,
/// a strip above the field says where it went, with Undo and Reassign.
struct HomeBar: View {
    @EnvironmentObject var model: AppModel
    @Binding var tab: HomeTab
    var composing: FocusState<Bool>.Binding
    @State private var task = ""
    @State private var workspace: Int?
    /// The new mate's model; `nil` is Claude on the profile's model.
    @State private var mateModel: String?
    @State private var watch = false
    @State private var picked = StartMode.ask
    @State private var started = 0
    @State private var voice = VoiceRecorder()
    @Namespace private var selection
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var open: Bool { composing.wrappedValue }
    private var empty: Bool { task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// The project the field sends to.
    private var project: Int { workspace ?? model.board.workspaceGroups.first?.workspace.n ?? 1 }
    /// A project with mates can be asked; one without starts a mate.
    private var mode: StartMode { model.board.roster(of: project).isEmpty ? .newMate : picked }
    private var projectName: String {
        model.board.workspaces[project]?.name ?? t("workspace {n}", ["n": project])
    }
    /// Your last ask, while its strip shows.
    private var asked: RouteView? { model.asked.flatMap { model.board.routes[$0.id] } }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if open {
                choices.transition(Motion.slide(.bottom, reduce: reduceMotion))
            } else if let r = asked {
                AskStrip(route: r).transition(Motion.slide(.bottom, reduce: reduceMotion))
            }
            HStack(alignment: .bottom, spacing: 10) {
                if !open {
                    tabs.transition(.move(edge: .leading).combined(with: .opacity))
                }
                if voice.isIdle {
                    field
                } else {
                    VoiceRow(voice: voice, lead: mode == .ask ? model.board.roster(of: project).first : nil,
                             sendLabel: sendLabel, send: send(voice:))
                        .glass(RoundedRectangle(cornerRadius: 26, style: .continuous))
                }
            }
        }
        .padding(.horizontal, 16)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: open)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: asked?.id)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: voice.isIdle)
        .shadow(color: .black.opacity(0.18), radius: 18, y: 8)
        .sensoryFeedback(.selection, trigger: tab)
        .sensoryFeedback(.selection, trigger: picked)
        .sensoryFeedback(.success, trigger: started)
        .onChange(of: open) { _, isOpen in
            if isOpen { Task { await model.loadAgents() } }
        }
        .onChange(of: model.putBack, initial: true) { _, back in
            // An undo put your message back: it goes to the project again.
            guard let back else { return }
            model.putBack = nil
            task = task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? back.text : back.text + "\n" + task
            workspace = back.project
            picked = .ask
            tab = .home
            Task {
                // After the conversation it came from has slid away.
                try? await Task.sleep(for: .milliseconds(450))
                composing.wrappedValue = true
            }
        }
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
            TextField(mode == .ask ? t("Ask {project}…", ["project": projectName]) : t("Start a mate…"),
                      text: $task, axis: .vertical)
                .lineLimit(open ? 1...6 : 1...1)
                .font(.system(size: Theme.Size.body))
                .focused(composing)
                .padding(.leading, 18)
                .padding(.vertical, 15)
            MicButton {
                composing.wrappedValue = false
                voice.record()
            }
            .padding(.vertical, 6)
            Button(action: start) {
                Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                    .foregroundStyle(empty ? Theme.faint : Theme.bg)
                    .frame(width: 40, height: 40)
                    .background(empty ? Theme.raised : Theme.text, in: Circle())
            }
            .buttonStyle(.plain)
            .disabled(empty)
            .padding(6)
            .accessibilityLabel(sendLabel)
        }
        .frame(maxWidth: .infinity, minHeight: 52)
        .glass(RoundedRectangle(cornerRadius: 26, style: .continuous))
    }

    private var sendLabel: String {
        switch (mode, watch) {
        case (.ask, true): return t("Ask {project} and watch", ["project": projectName])
        case (.ask, false): return t("Ask {project}", ["project": projectName])
        case (.newMate, true): return t("Start and watch")
        case (.newMate, false): return t("Start in the background")
        }
    }

    private var choices: some View {
        let groups = model.board.workspaceGroups
        let next = (groups.map(\.workspace.n).max() ?? 0) + 1
        let name = groups.first { $0.workspace.n == project }?.workspace.name ?? t("new")
        return VStack(alignment: .leading, spacing: 8) {
            if !model.board.roster(of: project).isEmpty {
                modes.transition(Motion.slide(.bottom, reduce: reduceMotion))
            }
            HStack(spacing: 8) {
                Menu {
                    Picker(t("Workspace"), selection: Binding(get: { project }, set: { workspace = $0 })) {
                        ForEach(groups) { g in
                            Text(verbatim: "\(g.workspace.n) · \(g.workspace.name ?? t("workspace"))").tag(g.workspace.n)
                        }
                        if groups.count < 9 {
                            Text(t("New workspace {n}", ["n": next])).tag(next)
                        }
                    }
                } label: {
                    chip("square.grid.2x2", "\(project) · \(name)")
                }
                .accessibilityLabel(t("Workspace"))
                if mode == .newMate {
                    Menu {
                        agentChoices
                    } label: {
                        chip("sparkle", model.agents.title(of: mateModel))
                    }
                    .accessibilityLabel(t("Agent"))
                    .transition(Motion.slide(.leading, reduce: reduceMotion))
                }
                Spacer(minLength: 0)
                Button { watch.toggle() } label: {
                    chip(watch ? "eye.fill" : "eye", t("Watch"), on: watch, menu: false)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(watch ? .isSelected : [])
            }
        }
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: mode)
    }

    /// Ask the project, where ttyld picks the mate, or start a new one.
    private var modes: some View {
        HStack(spacing: 2) {
            modeButton(.ask, icon: "arrow.triangle.branch", title: t("Ask {project}", ["project": projectName]))
            modeButton(.newMate, icon: "plus", title: t("New mate"))
        }
        .padding(4)
        .glass(Capsule())
        .animation(reduceMotion ? nil : Motion.settle, value: picked)
    }

    private func modeButton(_ m: StartMode, icon: String, title: String) -> some View {
        let on = mode == m
        return Button { picked = m } label: {
            HStack(spacing: 6) {
                Image(systemName: icon).font(.system(size: 12, weight: .semibold))
                Text(verbatim: title).lineLimit(1)
            }
            .font(.system(size: 13.5, weight: .medium))
            .foregroundStyle(on ? Theme.bg : Theme.text)
            .frame(maxWidth: .infinity, minHeight: 38)
            .background {
                if on { Capsule().fill(Theme.text).matchedGeometryEffect(id: "mode", in: selection) }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// Each agent the Mac has; one with several models opens to them.
    @ViewBuilder private var agentChoices: some View {
        let on = model.agents.agent(of: mateModel)?.id
        ForEach(model.agents.offered) { a in
            if a.models.count == 1, let only = a.models.first {
                choice(only, title: a.label)
            } else {
                Menu {
                    ForEach(a.models, id: \.self) { choice($0, title: $0.label) }
                } label: {
                    if a.id == on { Label(a.label, systemImage: "checkmark") } else { Text(verbatim: a.label) }
                    Text(verbatim: a.maker)
                }
            }
        }
    }

    private func choice(_ m: ModelView, title: String) -> some View {
        Button { mateModel = m.id } label: {
            if m.id == mateModel { Label(say(title), systemImage: "checkmark") } else { Text(verbatim: say(title)) }
            if !m.hint.isEmpty { Text(verbatim: say(m.hint)) }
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
        switch mode {
        case .ask: model.ask(task, project: project, watch: watch)
        case .newMate: model.startMate(task, workspace: project, model: mateModel, watch: watch)
        }
        task = ""
        started += 1
        composing.wrappedValue = false
    }

    /// A voice message's words go where typed ones do, after anything typed.
    private func send(voice words: String) {
        task = empty ? words : task + " " + words
        start()
    }
}

/// Where your last ask went, above the field: "routing…" while ttyld
/// decides, then the mate and how (`→ #2 eng · new session “CSV export”`),
/// with Undo and Reassign while they still apply. Tapping the line opens
/// the mate.
struct AskStrip: View {
    @EnvironmentObject var model: AppModel
    let route: RouteView

    var body: some View {
        let line = route.chip.line(model.tag, agents: model.agents)
        // One row when the line fits beside the buttons, else the line on
        // top, in up to two lines.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                destination(line, lines: 1)
                if route.movable { moves }
            }
            VStack(alignment: .leading, spacing: 8) {
                destination(line, lines: 2)
                if route.movable {
                    HStack(spacing: 8) {
                        Spacer(minLength: 0)
                        moves
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(minHeight: 52)
        .glass(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .animation(Motion.fade, value: line)
    }

    /// Where it went; tapping it opens the mate.
    private func destination(_ line: String, lines: Int) -> some View {
        Button {
            if let to = route.mateId { model.path.append(.mate(to)) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if route.state == .deciding {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "arrow.triangle.branch").font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.dim)
                }
                Text(verbatim: line)
                    .font(.system(size: 14, weight: .medium))
                    .lineLimit(lines)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: lines == 1, vertical: false)
                    .contentTransition(.opacity)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(route.mateId == nil)
        .accessibilityLabel(line)
    }

    private var moves: some View {
        HStack(spacing: 8) {
            Button(t("Undo")) { model.undo(route) }
                .buttonStyle(ChipStyle())
            ReassignMenu(project: route.workspace, except: route.mateId) { model.reassign(route, to: $0) } label: {
                Text(t("Reassign…"))
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 32)
                    .background(Theme.surface, in: Capsule())
                    .overlay(Capsule().stroke(Theme.edge))
            }
        }
        .fixedSize()
    }
}

/// ttyld's own labels and hints in the phone's language; an agent's own
/// words stay as it said them.
func say(_ s: String) -> String {
    switch s {
    case "Default": return t("Default")
    case "the profile's model": return t("the profile's model")
    case "most capable": return t("most capable")
    case "fast and capable": return t("fast and capable")
    case "its default model": return t("its default model")
    case "its configured model": return t("its configured model")
    default: return s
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
