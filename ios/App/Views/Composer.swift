import PhotosUI
import SwiftUI
import TtylKit
import UniformTypeIdentifiers

/// A mate's input bar, as the Mac's (app/src/views/Bar.tsx): `+` for photos,
/// files and slash commands, what goes with the message docked on top of the
/// field, and a quiet rail under it with the mate's model, effort and
/// permissions, the plan's limit, Later and Settle.
struct MateComposer: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate
    @State private var draft = ""
    @State private var atReset = false
    @State private var files: [PendingFile] = []
    @State private var choosingPhotos = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var choosingFiles = false
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The most a message carries (`MAX_ATTACHMENTS` in ttyld).
    private let maxFiles = 20

    var body: some View {
        let limited = model.board.usage.limitedUntil
        let uploading = files.contains { $0.attachment == nil }
        let empty = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty
        VStack(spacing: 8) {
            ForEach(mate.queued) { q in queuedRow(q) }
            VStack(spacing: 0) {
                if !files.isEmpty {
                    tray.transition(Motion.slide(.bottom, reduce: reduceMotion))
                }
                HStack(alignment: .bottom, spacing: 4) {
                    plusMenu
                    TextField(mate.isHelper ? t("Note for {name}", ["name": mate.statusNote ?? mate.label]) : t("Message {name}…", ["name": mate.label]),
                              text: $draft, axis: .vertical)
                        .lineLimit(1...6)
                        .font(.system(size: Theme.Size.body))
                        .focused($focused)
                        .padding(.vertical, 11)
                    Button {
                        model.send(draft, to: mate.id, atReset: atReset && limited != nil, attachments: files.compactMap(\.attachment))
                        draft = ""
                        files = []
                    } label: {
                        Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                            .foregroundStyle(empty || uploading ? Theme.faint : Theme.bg)
                            .frame(width: 36, height: 36)
                            .background(empty || uploading ? Theme.raised : Theme.text, in: Circle())
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .disabled(empty || uploading)
                    .accessibilityLabel("Send")
                }
                .padding(.horizontal, 4)
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(Theme.edge))
            .animation(reduceMotion ? nil : Motion.settle, value: files.map(\.id))
            rail(limited)
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .background(Theme.bg)
        .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
        .photosPicker(isPresented: $choosingPhotos, selection: $photos, maxSelectionCount: max(1, maxFiles - files.count), matching: .images)
        .onChange(of: photos) { _, picked in
            guard !picked.isEmpty else { return }
            photos = []
            for item in picked { addPhoto(item) }
        }
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): for url in urls.prefix(maxFiles - files.count) { addFile(url) }
            case .failure(let error): model.show(error)
            }
        }
        // The models the Mac has now, for the picker.
        .task(id: mate.id) { await model.loadAgents() }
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

    // ---- `+`: photos, files, slash commands ----------------------------------

    private var plusMenu: some View {
        let full = files.count >= maxFiles
        let commands = offersCommands ? SlashCommands.offered(mate.commands) : []
        return Menu {
            Button(t("Photos"), systemImage: "photo.on.rectangle") { choosingPhotos = true }.disabled(full)
            Button(t("Files"), systemImage: "doc") { choosingFiles = true }.disabled(full)
            if !commands.isEmpty {
                Menu {
                    ForEach(commands, id: \.self) { c in
                        Button {
                            draft = "/\(c) "
                            focused = true
                        } label: {
                            Text(verbatim: "/\(c)")
                            Text(verbatim: commandHint(c))
                        }
                    }
                } label: {
                    Label(t("Slash commands"), systemImage: "slash.circle")
                }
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

    private func addPhoto(_ item: PhotosPickerItem) {
        let id = UUID()
        files.append(PendingFile(id: id, name: t("Photo")))
        Task {
            do {
                guard let data = try await item.loadTransferable(type: Data.self) else { throw ComposerError.unreadable }
                // HEIC and the rest go as JPEG, which every agent can look at.
                let ext = item.supportedContentTypes.first?.preferredFilenameExtension?.lowercased() ?? ""
                let keep = ["png", "jpg", "jpeg", "gif", "webp"].contains(ext)
                let image = UIImage(data: data)
                guard let bytes = keep ? data : image?.jpegData(compressionQuality: 0.85) else { throw ComposerError.unreadable }
                let name = "photo-\(Self.stamp()).\(keep ? ext : "jpg")"
                update(id) { $0.name = name; $0.thumb = image?.preparingThumbnail(of: CGSize(width: 160, height: 160)) }
                let saved = try await model.upload(bytes, name: name)
                update(id) { $0.attachment = saved }
            } catch {
                files.removeAll { $0.id == id }
                model.show(error)
            }
        }
    }

    private func addFile(_ url: URL) {
        let id = UUID()
        let name = url.lastPathComponent
        files.append(PendingFile(id: id, name: name))
        Task {
            do {
                let data = try await Task.detached {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                       size > maxUploadBytes {
                        throw ComposerError.tooLarge(name)
                    }
                    return try Data(contentsOf: url)
                }.value
                if AppModel.isImage(name), let image = UIImage(data: data) {
                    update(id) { $0.thumb = image.preparingThumbnail(of: CGSize(width: 160, height: 160)) }
                }
                let saved = try await model.upload(data, name: name)
                update(id) { $0.attachment = saved }
            } catch {
                files.removeAll { $0.id == id }
                model.show(error)
            }
        }
    }

    private func update(_ id: UUID, _ change: (inout PendingFile) -> Void) {
        guard let i = files.firstIndex(where: { $0.id == id }) else { return }
        change(&files[i])
    }

    private static func stamp() -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        return f.string(from: Date())
    }

    /// What goes with the message, docked on top of the field.
    private var tray: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(files) { f in
                    PendingChip(file: f) { files.removeAll { $0.id == f.id } }
                }
            }
            .padding(.horizontal, 10)
            .padding(.top, 10)
        }
    }

    // ---- the rail: model, limit, Later and Settle -------------------------------

    private func rail(_ limited: Int64?) -> some View {
        HStack(spacing: 8) {
            ModelChip(mate: mate)
            if let until = limited {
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
            }
            Spacer(minLength: 0)
            if !mate.isHelper {
                Button("Later") { model.later(mate.id) }.buttonStyle(ChipStyle())
                Button("Settle") { model.settle(mate.id) }.buttonStyle(ChipStyle())
            }
        }
    }
}

/// A photo or file on its way to the Mac, then waiting for the send.
struct PendingFile: Identifiable, Equatable {
    let id: UUID
    var name: String
    var thumb: UIImage?
    /// Where the Mac saved it; `nil` while it uploads.
    var attachment: Attachment?
}

enum ComposerError: LocalizedError {
    case unreadable
    case tooLarge(String)
    var errorDescription: String? {
        switch self {
        case .unreadable: return t("Couldn't read that photo.")
        case .tooLarge(let name): return t("{name} is over 25 MB.", ["name": name])
        }
    }
}

private struct PendingChip: View {
    let file: PendingFile
    let onRemove: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            ZStack {
                if let thumb = file.thumb {
                    Image(uiImage: thumb).resizable().scaledToFill()
                } else {
                    Image(systemName: "doc").font(.system(size: 13)).foregroundStyle(Theme.dim)
                }
                if file.attachment == nil {
                    Color.black.opacity(0.35)
                    ProgressView().controlSize(.mini).tint(.white)
                }
            }
            .frame(width: 32, height: 32)
            .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            Text(verbatim: file.name).font(.system(size: 12.5)).lineLimit(1).frame(maxWidth: 120, alignment: .leading)
            Button(action: onRemove) {
                Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Theme.dim)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(t("Remove {name}", ["name": file.name]))
        }
        .padding(.leading, 4).padding(.trailing, 2).padding(.vertical, 4)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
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
