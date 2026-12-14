import SwiftUI
import TtylKit

/// What the field sends: an ask of the project, where ttyld picks the mate,
/// a specific mate directly, the project's backlog, or a new mate
/// (docs/PROJECTS-PHASE-4.md, 4.9).
enum StartMode: Equatable {
    case ask, newMate, mate(String), backlog
}

/// The bar at the bottom of Home: Settings, a search pill with the
/// needs-you filter, and a button that opens the composer. The composer is
/// one card: typing opens the field's tools and the Send to row above it: each workspace, where ttyld
/// routes the message to a mate, its mates, its backlog, or a new mate, with a line that says
/// where it will go. The agents and their models are the ones the Mac has
/// (`GET /v1/agents`). After an ask, a strip above the dock says where it
/// went, with Undo and Reassign.
struct HomeBar: View {
    /// What a page keeps clear at its bottom for the docked bar.
    static let clearance: CGFloat = 140

    @EnvironmentObject var model: AppModel
    var composing: FocusState<Bool>.Binding
    /// The card is open. Focus alone can't say so: the field only exists once it's open.
    @Binding var expanded: Bool
    @Binding var search: String
    @Binding var needsOnly: Bool
    var onSettings: () -> Void
    @State private var task = ""
    @State private var workspace: Int?
    /// The new mate's model; `nil` is Claude on the profile's model.
    @State private var mateModel: String?
    @State private var watch = false
    @State private var picked = StartMode.ask
    @State private var started = 0
    @State private var voice = VoiceRecorder()
    @State private var files = Attachments()
    @State private var panel: ComposerPanel?
    @FocusState private var searching: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var open: Bool { expanded || composing.wrappedValue }
    /// Nothing to send yet: no words and no files, or a file still uploading.
    private var empty: Bool { (task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty) || files.uploading }
    /// No words and no files.
    private var blank: Bool { task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty }
    /// The project the field sends to.
    private var project: Int { workspace ?? model.board.workspaceGroups.first?.workspace.n ?? 1 }
    /// A project with mates can be asked; one without starts a mate. A
    /// directly-picked mate always sends to it, and a project's backlog
    /// takes work whether or not it has mates yet.
    private var mode: StartMode {
        if case .mate = picked { return picked }
        if backlogOn { return .backlog }
        return model.board.roster(of: project).isEmpty ? .newMate : picked
    }
    private var projectName: String {
        model.board.workspaces[project]?.name ?? t("workspace {n}", ["n": project])
    }
    /// Whether the project is on the Mac yet; a new one starts with a mate.
    private var exists: Bool { model.board.workspaceGroups.contains { $0.workspace.n == project } }
    /// The Send to chip that's on: the workspace you ask, or `nil` for New
    /// mate.
    private var target: Int? { picked == .ask && exists ? project : nil }
    /// A mate, not a project or new mate, is picked.
    private var isMate: Bool { if case .mate = picked { return true }; return false }
    /// The project's backlog is picked, and the project is on the Mac.
    private var backlogOn: Bool { picked == .backlog && exists }
    /// Neither a project, its backlog nor a mate is picked: starts a new
    /// mate, whether picked explicitly or because the picked project has no
    /// roster yet.
    private var newMateOn: Bool { !isMate && !backlogOn && target == nil }
    /// Your last ask, while its strip shows.
    private var asked: RouteView? { model.asked.flatMap { model.board.routes[$0.id] } }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if open {
                if panel != nil {
                    HomePanel(panel: $panel, files: files, text: $task, mateModel: $mateModel, certain: mode == .newMate)
                        .transition(Motion.slide(.bottom, reduce: reduceMotion))
                }
                if panel?.covers != true {
                    sendTo.transition(Motion.slide(.bottom, reduce: reduceMotion))
                }
            } else if let r = asked {
                AskStrip(route: r).transition(Motion.slide(.bottom, reduce: reduceMotion))
            }
            VStack(alignment: .leading, spacing: 0) {
                AttachTray(files: files)
                if voice.isIdle {
                    if open { field } else { dock }
                } else {
                    VoiceRow(voice: voice, lead: mode == .ask ? model.board.roster(of: project).first : nil,
                             sendLabel: sendLabel, send: send(voice:))
                }
                if open { toolbar.transition(.opacity) }
            }
            .padding(open ? EdgeInsets(top: 10, leading: 8, bottom: 8, trailing: 8) : EdgeInsets())
            .background {
                // The docked bar is its own pieces; only the composer is a card.
                if open || !voice.isIdle { Color.clear.glass(RoundedRectangle(cornerRadius: 24, style: .continuous)) }
            }
        }
        .padding(.horizontal, open ? 12 : 16)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: open)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: asked?.id)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: voice.isIdle)
        .shadow(color: .black.opacity(0.18), radius: 18, y: 8)
        .sensoryFeedback(.selection, trigger: needsOnly)
        .sensoryFeedback(.selection, trigger: picked)
        .sensoryFeedback(.selection, trigger: workspace)
        .sensoryFeedback(.success, trigger: started)
        .attachPickers(files) { expand() }
        .onChange(of: composing.wrappedValue) { _, focused in
            // Losing focus puts the dock back and keeps the draft, as before.
            if !focused { expanded = false }
        }
        .onChange(of: open) { _, isOpen in
            if isOpen { Task { await model.loadAgents() } }
        }
        .onChange(of: model.board) { _, b in
            // The picked mate closed: fall back to asking its project.
            if case .mate(let id) = picked, b.mates[id] == nil { picked = .ask }
        }
        .onChange(of: model.starting, initial: true) { _, n in
            // A roster's "Add a mate": the field opens on a new mate there.
            guard let n else { return }
            model.starting = nil
            workspace = n
            picked = .newMate
            Task {
                // After the roster has slid away.
                try? await Task.sleep(for: .milliseconds(800))
                expand()
            }
        }
        .onChange(of: model.putBack, initial: true) { _, back in
            // An undo put your message back: it goes to the project again.
            guard let back else { return }
            model.putBack = nil
            task = task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? back.text : back.text + "\n" + task
            workspace = back.project
            picked = .ask
            Task {
                // After the conversation it came from has slid away.
                try? await Task.sleep(for: .milliseconds(450))
                expand()
            }
        }
    }

    /// Settings, the search pill (with the needs-you filter) and the
    /// composer's button.
    private var dock: some View {
        HStack(spacing: 8) {
            roundButton("gearshape", label: t("Settings"), action: onSettings)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Theme.dim)
                TextField(t("Search mates"), text: $search)
                    .font(.system(size: 15))
                    .focused($searching)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                if !search.isEmpty {
                    Button { search = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.faint)
                            .frame(width: 28, height: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(t("Clear search"))
                }
                Button { needsOnly.toggle() } label: {
                    Text("needs you")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(needsOnly ? Theme.bg : Theme.text)
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(needsOnly ? Theme.ask : Theme.raised, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(needsOnly ? .isSelected : [])
            }
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .frame(minHeight: 48)
            .glass(Capsule())
            roundButton("square.and.pencil", label: t("Compose"), action: { searching = false; expand() })
        }
    }

    private func roundButton(_ icon: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 17, weight: .medium))
                .foregroundStyle(Theme.text)
                .frame(width: 48, height: 48)
                .glass(Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    /// The composer's text, over its tools.
    private var field: some View {
        HStack(spacing: 8) {
            TextField(placeholder, text: $task, axis: .vertical)
                .lineLimit(1...6)
                .font(.system(size: 16))
                .focused(composing)
                // The field is only in the tree once `composing` is set, so focus it as it arrives.
                .onAppear { DispatchQueue.main.async { composing.wrappedValue = true } }
                .padding(.leading, 8)
                .frame(minHeight: 32)
        }
        .padding(.trailing, 8)
        .animation(Motion.fade, value: empty)
    }

    private var placeholder: String {
        switch mode {
        case .ask: return t("Message {project}…", ["project": projectName])
        case .backlog: return t("Add to {project}'s backlog…", ["project": projectName])
        case .mate, .newMate: return t("Start a mate…")
        }
    }

    /// Starts a voice message; the keyboard goes away for the recording row.
    private var mic: some View {
        MicButton {
            composing.wrappedValue = false
            voice.record()
        }
    }

    /// Under the text while typing: attach and, for a new mate, its first
    /// command and its agent and model (`HomeTools`), then Watch, Cancel
    /// and send, or the mic while there is nothing to send.
    private var toolbar: some View {
        HStack(spacing: 6) {
            HomeTools(panel: $panel, mode: mode, mateModel: mateModel, text: task)
            Spacer(minLength: 0)
            // The backlog has no mate to watch yet.
            if mode != .backlog {
                Button { watch.toggle() } label: {
                    Image(systemName: watch ? "eye.fill" : "eye").font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(watch ? Theme.bg : Theme.text)
                        .frame(width: 36, height: 36)
                        .background(watch ? Theme.text : Theme.raised, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Watch"))
                .accessibilityAddTraits(watch ? .isSelected : [])
            }
            Button(t("Cancel")) { collapse() }
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(Theme.dim)
                .padding(.horizontal, 12)
                .frame(height: 36)
                .buttonStyle(.plain)
            // The mic has send's place until there is something to send.
            if blank { mic.frame(width: 36, height: 36) } else { send(size: 36) }
        }
        .padding(.top, 6)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: mode)
    }

    private func send(size: CGFloat) -> some View {
        Button(action: start) {
            Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                .foregroundStyle(empty ? Theme.faint : Theme.bg)
                .frame(width: size, height: size)
                .background(empty ? Theme.raised : Theme.text, in: Circle())
        }
        .buttonStyle(.plain)
        .disabled(empty)
        .accessibilityLabel(sendLabel)
    }

    private var sendLabel: String {
        switch (mode, watch) {
        case (.mate(let id), true): return t("Send to {mate} and watch", ["mate": model.tag(id)])
        case (.mate(let id), false): return t("Send to {mate}", ["mate": model.tag(id)])
        case (.backlog, _): return t("Add to {project}'s backlog", ["project": projectName])
        case (.ask, true): return t("Ask {project} and watch", ["project": projectName])
        case (.ask, false): return t("Ask {project}", ["project": projectName])
        case (.newMate, true): return t("Start and watch")
        case (.newMate, false): return t("Start in the background")
        }
    }

    /// Who the message goes to: each workspace by name (ttyld picks its
    /// mate), its backlog (no mate until one picks it up), one of its mates
    /// directly, or a new mate; and under it, one line on what will happen.
    private var sendTo: some View {
        VStack(alignment: .leading, spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(model.board.workspaceGroups) { g in
                        let n = g.workspace.n
                        let name = g.workspace.name ?? t("workspace {n}", ["n": n])
                        chip(name, dot: dot(of: n), on: target == n) {
                            workspace = n
                            picked = .ask
                        }
                        chip(t("Backlog"), icon: "tray", on: backlogOn && project == n) {
                            workspace = n
                            picked = .backlog
                        }
                        .accessibilityLabel(t("{workspace}'s backlog", ["workspace": name]))
                        ForEach(g.mates) { m in
                            chip(m.tag, dot: Theme.tint(slot: m.slot), on: isPicked(m)) {
                                workspace = n
                                picked = .mate(m.id)
                            }
                        }
                    }
                    chip(t("New mate"), dot: nil, on: newMateOn) { picked = .newMate }
                }
            }
            .scrollClipDisabled()
            .accessibilityElement(children: .contain)
            .accessibilityLabel(t("Send to"))
            routeLine.padding(.horizontal, 12)
        }
    }

    private func isPicked(_ m: Mate) -> Bool {
        if case .mate(let id) = picked { return id == m.id }
        return false
    }

    /// A workspace's colour: its lead's tint, quiet while it has no mates.
    private func dot(of n: Int) -> Color {
        model.board.roster(of: n).first.map { Theme.tint(slot: $0.slot) } ?? Theme.faint
    }

    /// A workspace chip has its colour's dot, a backlog its icon; New mate
    /// is dashed.
    private func chip(_ title: String, dot: Color? = nil, icon: String? = nil, on: Bool,
                      pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            HStack(spacing: 7) {
                if let dot { Circle().fill(dot).frame(width: 7, height: 7) }
                if let icon { Image(systemName: icon).font(.system(size: 12, weight: .semibold)) }
                Text(verbatim: title).lineLimit(1)
            }
            .font(.system(size: 13.5, weight: .medium))
            .foregroundStyle(on ? Theme.bg : Theme.text)
            .padding(.horizontal, 12)
            .frame(height: 34)
            .background(on ? Theme.text : Theme.raised, in: Capsule())
            .overlay {
                if dot == nil && icon == nil {
                    Capsule().strokeBorder(on ? Theme.text : Theme.faint, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// Where the message will go. For a new mate it opens to the workspace
    /// it starts in.
    @ViewBuilder private var routeLine: some View {
        let line = Text(verbatim: route).font(.system(size: 12.5)).foregroundStyle(Theme.dim)
            .lineLimit(1).minimumScaleFactor(0.85)
        if newMateOn {
            let groups = model.board.workspaceGroups
            let next = (groups.map(\.workspace.n).max() ?? 0) + 1
            Menu {
                Picker(t("Workspace"), selection: Binding(get: { project }, set: { workspace = $0 })) {
                    ForEach(groups) { g in
                        Text(verbatim: g.workspace.name ?? t("workspace {n}", ["n": g.workspace.n])).tag(g.workspace.n)
                    }
                    if groups.count < 9 { Text(t("New workspace")).tag(next) }
                }
            } label: {
                HStack(spacing: 4) {
                    line
                    Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                }
            }
            .accessibilityLabel(route)
        } else {
            line
        }
    }

    private var route: String {
        switch mode {
        case .mate(let id): return t("Sends to {mate}.", ["mate": model.tag(id)])
        case .backlog: return t("Adds it to {workspace}'s backlog.", ["workspace": projectName])
        case _ where newMateOn && !exists: return t("Skips routing: starts a new mate in a new workspace.")
        case _ where newMateOn: return t("Skips routing: starts a new mate in {workspace}.", ["workspace": projectName])
        case .newMate: return t("No mates in {workspace} yet: starts the first one.", ["workspace": projectName])
        case .ask: return t("Routes to the {workspace} mate that fits.", ["workspace": projectName])
        }
    }

    private func start() {
        switch mode {
        case .ask: model.ask(task, project: project, model: mateModel, watch: watch, attachments: files.sent)
        case .newMate: model.startMate(task, workspace: project, model: mateModel, watch: watch, attachments: files.sent)
        case .mate(let id): model.send(task, to: id, attachments: files.sent, watch: watch)
        case .backlog: model.putInBacklog(task, project: project, attachments: files.sent)
        }
        task = ""
        files.clear()
        started += 1
        collapse()
    }

    /// Opens the card and asks for the keyboard.
    private func expand() {
        expanded = true
        composing.wrappedValue = true
    }

    private func collapse() {
        expanded = false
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
            // A spinner has no text baseline, so on `.firstTextBaseline` its
            // bottom sits on the text's baseline and it hangs low. "routing…"
            // is one line: centre it. The branch glyph has a baseline: keep it.
            HStack(alignment: route.state == .deciding ? .center : .firstTextBaseline, spacing: 8) {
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

extension View {
    /// The bar's frosted fill and hairline.
    func glass<S: InsettableShape>(_ shape: S) -> some View {
        background(.ultraThinMaterial, in: shape)
            .background(Theme.surface.opacity(0.94), in: shape)
            .overlay(shape.stroke(Theme.edge))
    }
}
