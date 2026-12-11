import SwiftUI
import TtylKit

/// A mate's input, as the project pager shows it: a pill above the switcher
/// bar with `+`, "Type or hold to talk", the mic and send. Tapping it opens
/// it into a card, the text on top and `+`, the model chip, the mic and send
/// below. Typing `/` lists the mate's commands above the card, filtered as
/// you type. `+` also holds photos, files, Later and Settle.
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
    /// The pill opens into the card while you type, or hold a draft.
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
                } else if open {
                    card(limited)
                } else {
                    pill
                }
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: open ? 24 : 28, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: open ? 24 : 28, style: .continuous).stroke(Theme.edge))
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: open)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: voice.isIdle)
        .animation(Motion.fade, value: matches)
        .attachPickers(files)
        // The models the Mac has now, for the picker.
        .task(id: mate.id) { await model.loadAgents() }
    }

    // ---- the pill and the card -------------------------------------------------

    /// Docked: `+`, a field to tap or hold, the mic.
    private var pill: some View {
        HStack(spacing: 2) {
            plusMenu
            TextField(mate.isHelper ? t("Note for {name}", ["name": mate.statusNote ?? mate.label]) : t("Type or hold to talk"),
                      text: $draft, axis: .vertical)
                .lineLimit(1...1)
                .font(.system(size: Theme.Size.body))
                .focused(focused)
                .frame(minHeight: 52)
                .accessibilityLabel(t("Message {name}…", ["name": mate.label]))
            MicButton { startVoice() }
        }
        .padding(.horizontal, 4)
        .padding(.trailing, 4)
    }

    /// Open: the text on top, the tools under it.
    private func card(_ limited: Int64?) -> some View {
        VStack(spacing: 0) {
            TextField(mate.isHelper ? t("Note for {name}", ["name": mate.statusNote ?? mate.label]) : t("Message {name}…", ["name": mate.label]),
                      text: $draft, axis: .vertical)
                .lineLimit(1...6)
                .font(.system(size: Theme.Size.body))
                .focused(focused)
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 6)
            HStack(spacing: 4) {
                plusMenu
                ModelChip(mate: mate)
                Spacer(minLength: 0)
                if blank {
                    MicButton { startVoice() }
                } else {
                    sendButton(limited)
                }
            }
            .padding(.horizontal, 4)
            .padding(.bottom, 4)
        }
    }

    private func sendButton(_ limited: Int64?) -> some View {
        Button { send(limited) } label: {
            Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                .foregroundStyle(empty ? Theme.faint : Theme.bg)
                .frame(width: 36, height: 36)
                .background(empty ? Theme.raised : Theme.text, in: Circle())
                .frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .disabled(empty)
        .accessibilityLabel("Send")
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
        return typed.isEmpty ? all : all.filter { $0.hasPrefix(typed.lowercased()) || $0.contains(typed.lowercased()) }
    }

    private var slashList: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(matches, id: \.self) { c in
                    Button {
                        draft = SlashCommands.insert(c, into: draft)
                    } label: {
                        HStack(spacing: 10) {
                            Text(verbatim: "/\(c)").font(Theme.mono(14, .medium)).foregroundStyle(Theme.text)
                            Text(verbatim: commandHint(c)).font(.system(size: 13)).foregroundStyle(Theme.dim).lineLimit(1)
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
                .font(Theme.mono(12)).foregroundStyle(Theme.ask)
            Text(verbatim: q.text).font(.system(size: 14)).lineLimit(1)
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
            .font(.system(size: 12.5, weight: .medium))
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
            if offersCommands {
                Button(t("Slash commands"), systemImage: "slash.circle") {
                    draft = draft.isEmpty ? "/" : draft
                    focused.wrappedValue = true
                }
            }
            if !mate.isHelper {
                Button(t("Later"), systemImage: "moon") { model.later(mate.id) }
                Button(t("Settle"), systemImage: "checkmark") { model.settle(mate.id) }
            }
        } label: {
            Image(systemName: "plus").font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.text)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel(t("Add"))
    }

    /// Claude Code runs slash commands; another agent would take one as text.
    private var offersCommands: Bool {
        !mate.commands.isEmpty || model.agents.agent(of: mate.model)?.id == "claude"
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
            HStack(spacing: 6) {
                Image(systemName: "sparkle").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.dim)
                Text(verbatim: agents.title(of: mate.model)).foregroundStyle(Theme.text)
                if let detail { Text(verbatim: detail).foregroundStyle(Theme.faint) }
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 8, weight: .semibold))
                    .foregroundStyle(Theme.faint)
            }
            .font(.system(size: 13, weight: .medium))
            .lineLimit(1)
            .padding(.horizontal, 12)
            .frame(height: 32)
            .background(Theme.surface, in: Capsule())
            .overlay(Capsule().stroke(Theme.edge))
        }
        .accessibilityLabel(t("Model: {name}", ["name": agents.title(of: mate.model)]))
    }

    /// The quieter words after the model: its effort and, past "Ask first", its mode (`High  Auto`).
    private var detail: String? {
        let on = model.agents.agent(of: mate.model)
        let effort = (on?.effort ?? (on?.id == "claude")) ? mate.effort.map { Effort.label(of: $0) } : nil
        let mode = mate.permissionMode == .ask ? nil : mate.permissionMode.label
        let words = [effort, mode].compactMap { $0 }
        return words.isEmpty ? nil : words.joined(separator: "  ")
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
