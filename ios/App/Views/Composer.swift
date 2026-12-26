import SwiftUI
import TtylKit

/// A mate's input, as the canvas draws it (I2): a 54 pt card on the
/// surface with `+` on the left and the mic on the right, each on a round
/// disc; send takes the mic's place once there is something to send.
/// Focused, the model chip drops below the field. Typing `/` lists the
/// mate's commands above it, filtered as you type. `+` holds photos,
/// files, Later and Settle.
struct MateComposer: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate
    @State private var draft = ""
    @State private var atReset = false
    @State private var files = Attachments()
    @State private var voice = VoiceRecorder()
    /// Owned by the screen, so its conversation can put the keyboard down.
    var focused: FocusState<Bool>.Binding
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var blank: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty }
    private var empty: Bool { blank || files.uploading }
    /// The card opens while you type, or hold a draft.
    private var open: Bool { focused.wrappedValue || !draft.isEmpty || !files.isEmpty }

    var body: some View {
        let limited = model.board.usage.limitedUntil
        VStack(spacing: 8) {
            ForEach(mate.queued) { q in queuedRow(q) }
            if let until = limited { limitChip(until) }
            if open, !matches.isEmpty { slashList }
            VStack(spacing: 0) {
                AttachTray(files: files)
                if !voice.isIdle {
                    VoiceRow(voice: voice, lead: mate, sendLabel: t("Send")) { words in
                        draft = blank ? words : draft + " " + words
                        send(limited)
                    }
                } else {
                    ComposerField(placeholder: placeholder, text: $draft, focused: focused, open: open) {
                        plusMenu
                    } trail: {
                        if blank {
                            Button { startVoice() } label: { RoundIcon(d: ChatIcon.mic) }
                                .buttonStyle(.plain)
                                .accessibilityLabel(t("Record a voice message"))
                        } else {
                            SendButton(empty: empty) { send(limited) }
                        }
                    }
                    if open {
                        ModelChip(mate: mate)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.leading, 52)
                            .padding(.top, -6)
                            .transition(.opacity)
                    }
                }
            }
            .composerCard()
        }
        .padding(.horizontal, 12)
        .padding(.bottom, focused.wrappedValue ? 8 : 0)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: open)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: voice.isIdle)
        .animation(Motion.fade, value: matches)
        .attachPickers(files)
        // The models the Mac has now, for the picker.
        .task(id: mate.id) { await model.loadAgents() }
    }

    private var placeholder: String {
        if mate.isHelper { return t("Note for {name}", ["name": mate.statusNote ?? mate.label]) }
        return t("Message {name}", ["name": mate.label])
    }

    private func send(_ limited: Int64?) {
        model.send(draft, to: mate.id, atReset: atReset && limited != nil, attachments: files.sent)
        draft = ""
        files.clear()
    }

    private func startVoice() {
        focused.wrappedValue = false
        voice.record()
    }

    // ---- slash commands ---------------------------------------------------------

    /// The commands that fit what is typed after `/`.
    private var matches: [String] {
        guard offersCommands, let typed = SlashCommands.typed(draft) else { return [] }
        let all = SlashCommands.offered(mate.commands)
        // Once the whole name is typed, the list has done its job.
        if all.contains(typed) { return [] }
        return typed.isEmpty ? all : all.filter { $0.contains(typed.lowercased()) }
    }

    private var slashList: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(matches, id: \.self) { c in
                    Button {
                        draft = SlashCommands.insert(c, into: draft)
                    } label: {
                        HStack(spacing: 10) {
                            Text(verbatim: "/\(c)").font(.step(.code)).foregroundStyle(Theme.text)
                            Text(verbatim: commandHint(c)).font(.step(.sub)).foregroundStyle(Theme.dim).lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 16)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .frame(maxHeight: 220)
        .fixedSize(horizontal: false, vertical: true)
        .glass(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .transition(.opacity)
        .accessibilityLabel(t("Slash commands"))
    }

    private func queuedRow(_ q: QueuedMessage) -> some View {
        HStack(spacing: 10) {
            Text(q.holdUntil.map { t("at {time}", ["time": Theme.clock($0)]) } ?? t("queued"))
                .font(.step(.code)).foregroundStyle(Theme.ask)
            Text(verbatim: q.text).font(.step(.sub)).lineLimit(1)
            Spacer(minLength: 4)
            Button("Send now") { model.sendNow(mate.id, queued: q.id) }
                .buttonStyle(ChipStyle())
            Button { model.unqueue(mate.id, queued: q.id) } label: {
                Image(systemName: "xmark").foregroundStyle(Theme.dim).frame(width: 32, height: 32)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove queued message")
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .card(14)
    }

    private func limitChip(_ until: Int64) -> some View {
        Button { atReset.toggle() } label: {
            HStack(spacing: 6) {
                Circle().fill(Theme.error).frame(width: 7, height: 7)
                Text(atReset ? t("Sends at {time}", ["time": Theme.clock(until)]) : t("Limit until {time}", ["time": Theme.clock(until)]))
                    .lineLimit(1)
            }
            .font(.step(.section))
            .foregroundStyle(Theme.errorText)
            .padding(.horizontal, 10).frame(height: 32)
            .background(Theme.error.opacity(0.12), in: Capsule())
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // ---- `+`: photos, files, Later and Settle -----------------------------------

    private var plusMenu: some View {
        Menu {
            Button(t("Photos"), systemImage: "photo.on.rectangle") { files.pickingPhotos = true }.disabled(files.full)
            if Camera.available {
                Button(t("Camera"), systemImage: "camera") { files.takingPhoto = true }.disabled(files.full)
            }
            Button(t("Files"), systemImage: "doc") { files.pickingFiles = true }.disabled(files.full)
            if offersCommands, draft.isEmpty {
                Button(t("Slash commands"), systemImage: "slash.circle") {
                    draft = "/"
                    focused.wrappedValue = true
                }
            }
            if !mate.isHelper {
                Button(t("Later"), systemImage: "moon") { model.later(mate.id) }
                Button(t("Settle"), systemImage: "checkmark") { model.settle(mate.id) }
            }
        } label: {
            RoundIcon(d: PathIcon.plus)
        }
        .accessibilityLabel(t("Add"))
    }

    /// Claude Code runs slash commands; another agent would take one as text.
    private var offersCommands: Bool {
        !mate.commands.isEmpty || model.agents.agent(of: mate.model)?.id == "claude"
    }
}

/// The Captain's input (canvas I2): the same card as a mate's, saying
/// "Ask the Captain". `+` opens the attach sheet (I5), and what you pick
/// waits in the tray above the words; holding `+` starts a new mate in the
/// project.
struct CaptainComposer: View {
    @EnvironmentObject var model: AppModel
    let n: Int
    var focused: FocusState<Bool>.Binding
    @State private var draft = ""
    @State private var voice = VoiceRecorder()
    @State private var sheet = false
    @State private var then: AttachSheet.Then?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var files: Attachments { model.captainTray(n) }
    private var blank: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty }

    var body: some View {
        let files = self.files
        VStack(spacing: 0) {
            AttachTray(files: files)
            if !voice.isIdle {
                VoiceRow(voice: voice, lead: nil, sendLabel: t("Send")) { words in
                    draft = draft.isEmpty ? words : draft + " " + words
                    send()
                }
            } else {
                ComposerField(placeholder: t("Ask the Captain"), text: $draft, focused: focused,
                              open: focused.wrappedValue || !draft.isEmpty || !files.isEmpty) {
                    Button { sheet = true } label: { RoundIcon(d: PathIcon.plus) }
                        .buttonStyle(.plain)
                        .accessibilityLabel(t("Attach"))
                        .contextMenu {
                            Button(t("New mate"), systemImage: "plus") {
                                model.starting = n
                                model.story = nil
                                model.path.removeAll()
                            }
                        }
                } trail: {
                    if blank {
                        Button { startVoice() } label: { RoundIcon(d: ChatIcon.mic) }
                            .buttonStyle(.plain)
                            .accessibilityLabel(t("Record a voice message"))
                    } else {
                        SendButton(empty: files.uploading) { send() }
                    }
                }
            }
        }
        .composerCard()
        .padding(.horizontal, 12)
        .padding(.bottom, focused.wrappedValue ? 8 : 0)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: voice.isIdle)
        .attachPickers(files)
        .sheet(isPresented: $sheet, onDismiss: picked) {
            AttachSheet(n: n, files: files, then: $then)
                .presentationDetents([.height(560)])
                .presentationCornerRadius(34)
                .presentationBackground(Theme.surface)
        }
        .onChange(of: files.wantsFocus) { _, on in if on { takeFocus() } }
        .onAppear { if files.wantsFocus { takeFocus() } }
        .onChange(of: files.unsent, initial: true) { _, words in
            guard let words else { return }
            files.unsent = nil
            draft = draft.isEmpty ? words : words + "\n" + draft
        }
        #if DEBUG
        .onAppear {
            if Demo.isOn, let d = Demo.canvasDraft { draft = d }
            if Demo.isOn, ["sheet", "artifacts", "photos"].contains(Demo.canvasAttach) { sheet = true }
        }
        #endif
    }

    /// Camera, Files or Photos, once the sheet has gone.
    private func picked() {
        switch then {
        case .camera: files.takingPhoto = true
        case .files: files.pickingFiles = true
        case .photos: files.pickingPhotos = true
        case nil: break
        }
        then = nil
    }

    private func takeFocus() {
        files.wantsFocus = false
        Task {
            // Once a sheet over the screen has gone: focus asked for while it leaves is dropped.
            try? await Task.sleep(for: .milliseconds(450))
            focused.wrappedValue = true
        }
    }

    private func send() {
        let said = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !said.isEmpty || !files.isEmpty, !files.uploading else { return }
        model.say(said, toCaptain: n)
        draft = ""
    }

    private func startVoice() {
        focused.wrappedValue = false
        voice.record()
    }
}

/// The field of a chat's composer: a round button at each end, the words
/// between at the body step, growing to six lines while it is open.
struct ComposerField<Lead: View, Trail: View>: View {
    let placeholder: String
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    var open: Bool
    @ViewBuilder var lead: Lead
    @ViewBuilder var trail: Trail

    var body: some View {
        HStack(alignment: .bottom, spacing: 10) {
            lead
            TextField(placeholder, text: $text, prompt: Text(verbatim: placeholder).foregroundStyle(Theme.faint), axis: .vertical)
                .lineLimit(1...(open ? 6 : 1))
                .font(.step(.body))
                .foregroundStyle(Theme.text)
                .focused(focused)
                .padding(.vertical, 9)
                .frame(minHeight: Theme.Metric.composerButton)
            trail
        }
        .padding(.vertical, 7)
        .padding(.horizontal, 8)
    }
}

/// Send: an arrow on an ink disc, quiet while there is nothing to send.
private struct SendButton: View {
    let empty: Bool
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "arrow.up").font(.system(size: 16, weight: .bold))
                .foregroundStyle(empty ? Theme.faint : Theme.bg)
                .frame(width: Theme.Metric.composerButton, height: Theme.Metric.composerButton)
                .background(empty ? Theme.raised : Theme.text, in: Circle())
        }
        .buttonStyle(.plain)
        .disabled(empty)
        .accessibilityLabel(t("Send"))
    }
}

private extension View {
    /// The composer's card: the surface with a hairline, 54 pt at least.
    func composerCard() -> some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Metric.composerRadius)
        return frame(minHeight: Theme.Metric.composer)
            .background(Theme.surface, in: shape)
            .overlay(shape.strokeBorder(Theme.edge, lineWidth: 1))
    }
}

/// The mate's model, as the Mac's model picker: tap to switch it, or its
/// effort and permissions. An idle mate restarts on a new model.
struct ModelChip: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate

    var body: some View {
        let agents = model.agents
        let on = agents.agent(of: mate.model)
        let effortReaches = on?.effort ?? (on?.id == "claude")
        Menu {
            Section(t("Model")) {
                // The agents this Mac has, and the one the mate is on even if it's gone.
                ForEach(agents.filter { $0.installed || $0.id == "claude" || $0.id == on?.id }) { a in
                    if a.models.count == 1, let only = a.models.first {
                        choice(only, title: a.label)
                    } else {
                        Menu {
                            ForEach(a.models, id: \.self) { choice($0, title: $0.label) }
                            if a.id == on?.id, let current = mate.model, !a.models.contains(where: { $0.id == current }) {
                                choice(ModelView(id: current, label: agents.title(of: current)), title: agents.title(of: current))
                            }
                        } label: {
                            if a.id == on?.id { Label(a.label, systemImage: "checkmark") } else { Text(verbatim: a.label) }
                            Text(verbatim: a.maker)
                        }
                    }
                }
            }
            if effortReaches {
                Menu {
                    ForEach(Effort.all, id: \.id) { e in
                        Button { model.setEffort(mate.id, e.id.isEmpty ? nil : e.id) } label: {
                            if e.id == (mate.effort ?? "") { Label(e.label, systemImage: "checkmark") } else { Text(verbatim: e.label) }
                        }
                    }
                } label: {
                    Label(t("Effort"), systemImage: "gauge.with.dots.needle.50percent")
                    Text(verbatim: Effort.label(of: mate.effort))
                }
            }
            Menu {
                ForEach(PermissionMode.allCases, id: \.self) { m in
                    Button { model.setMode(mate.id, m) } label: {
                        if m == mate.permissionMode { Label(m.label, systemImage: "checkmark") } else { Text(verbatim: m.label) }
                        Text(verbatim: m.hint)
                    }
                }
            } label: {
                Label(t("Permissions"), systemImage: "lock.shield")
                Text(verbatim: mate.permissionMode.label)
            }
        } label: {
            // As the Mac's chip: effort · mode first, quieter, then the model (`Medium · Auto · Opus`).
            HStack(spacing: 5) {
                (Text(verbatim: "\(detail) · ").foregroundStyle(Theme.dim)
                    + Text(verbatim: agents.title(of: mate.model)).foregroundStyle(Theme.text))
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 8, weight: .semibold))
                    .foregroundStyle(Theme.faint)
            }
            .font(.step(.chip))
            .padding(.horizontal, 6)
            .frame(height: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(t("Model: {name}", ["name": agents.title(of: mate.model)]))
    }

    /// The quieter words before the model, as the Mac has them: its effort, when
    /// it has one, and its mode (`Medium · Auto`).
    private var detail: String {
        let on = model.agents.agent(of: mate.model)
        let effortReaches = on?.effort ?? (on?.id == "claude")
        let effort = effortReaches ? mate.effort.flatMap { $0.isEmpty ? nil : Effort.label(of: $0) } : nil
        return [effort, mate.permissionMode.label].compactMap { $0 }.joined(separator: " · ")
    }

    private func choice(_ m: ModelView, title: String) -> some View {
        Button { if m.id != mate.model { model.setModel(mate.id, m.id) } } label: {
            if m.id == mate.model { Label(say(title), systemImage: "checkmark") } else { Text(verbatim: say(title)) }
            if !m.hint.isEmpty { Text(verbatim: say(m.hint)) }
        }
    }
}

/// How hard a mate thinks; `""` is the model's own.
enum Effort {
    static let all: [(id: String, label: String)] = [
        ("", t("Default")), ("low", t("Low")), ("medium", t("Medium")),
        ("high", t("High")), ("xhigh", t("Extra high")), ("max", t("Max")),
    ]

    static func label(of id: String?) -> String {
        all.first { $0.id == (id ?? "") }?.label ?? id ?? ""
    }
}

extension PermissionMode {
    var label: String {
        switch self {
        case .ask: return t("Ask first")
        case .acceptEdits: return t("Accept edits")
        case .plan: return t("Plan only")
        case .auto: return t("Auto")
        }
    }

    var hint: String {
        switch self {
        case .ask: return t("asks before edits and commands")
        case .acceptEdits: return t("edits files, asks before commands")
        case .plan: return t("reads and plans, changes nothing")
        case .auto: return t("allows safe actions, asks about the rest")
        }
    }
}

/// What a well-known Claude Code command does, for the `+` menu.
func commandHint(_ name: String) -> String {
    switch name {
    case "goal": return t("Keep working until a goal is met")
    case "compact": return t("Summarise the conversation so far to free up context")
    case "context": return t("Show how much of the context window is used")
    case "btw": return t("Ask a quick side question without changing the task")
    case "cost": return t("Show what this session has used")
    case "usage": return t("Show your plan usage")
    case "review": return t("Review a pull request")
    case "security-review": return t("Review the pending changes for security issues")
    case "pr-comments": return t("Fetch the comments on a pull request")
    case "init": return t("Write a CLAUDE.md for the workspace")
    case "todos": return t("Show the session's to-do list")
    default: return t("Claude Code command")
    }
}
