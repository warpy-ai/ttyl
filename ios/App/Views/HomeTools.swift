import SwiftUI
import TtylKit

/// What opens above Home's field while you type.
enum ComposerPanel: Equatable {
    case attach, slash, model

    /// Commands and models take the place of what sits above the field;
    /// the attach tiles go on top of it.
    var covers: Bool { self != .attach }
}

/// The start of Home's toolbar while you type: `+` for photos and files and,
/// for a new mate or an ask of a project, `/` for a first command and a
/// chip with the agent and model it rides along with. Each opens its
/// panel (`HomePanel`) above the field.
///
/// A mate picked directly gets neither: it already has its own agent and
/// model, and typing `/` there sends a command to its own conversation,
/// as in a chat. Nor does a project's backlog: the mate that picks it up
/// brings its own.
struct HomeTools: View {
    @EnvironmentObject var model: AppModel
    @Binding var panel: ComposerPanel?
    let mode: StartMode
    let mateModel: String?
    /// The field's words, to open the commands when you type a `/`.
    let text: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Neither targets a mate that already has its own agent and model, or
    /// will have when it picks the message up from the backlog.
    private var routed: Bool {
        switch mode {
        case .mate, .backlog: return false
        case .ask, .newMate: return true
        }
    }

    var body: some View {
        let name = model.agents.title(of: mateModel)
        HStack(spacing: 6) {
            tool(.attach, label: t("Attach photos or files")) {
                Image(systemName: "plus").font(.system(size: 16, weight: .semibold))
            }
            if routed {
                tool(.slash, label: t("Slash commands")) {
                    Text(verbatim: "/").font(Theme.mono(16, .semibold))
                }
                tool(.model, label: t("Model: {name}", ["name": name])) {
                    HStack(spacing: 6) {
                        Image(systemName: "sparkle").font(.system(size: 11, weight: .semibold))
                        Text(verbatim: name).lineLimit(1)
                        Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
                    }
                    .font(.system(size: 13.5, weight: .medium))
                }
            }
        }
        .sensoryFeedback(.selection, trigger: panel)
        .onChange(of: text) { _, now in
            // A lone `/` opens the commands; words after it put them away.
            if routed, SlashCommands.typed(now) == "" {
                show(.slash)
            } else if panel == .slash, !now.isEmpty, SlashCommands.typed(now) == nil {
                show(nil)
            }
        }
        .onChange(of: routed) { _, on in
            if !on, panel?.covers == true { show(nil) }
        }
        .onDisappear { panel = nil }
    }

    private func tool<Content: View>(_ p: ComposerPanel, label: String, @ViewBuilder _ content: () -> Content) -> some View {
        let on = panel == p
        return Button { show(on ? nil : p) } label: {
            content()
                .foregroundStyle(on ? Theme.bg : Theme.text)
                .padding(.horizontal, 10)
                .frame(minWidth: 36, minHeight: 36)
                .background(on ? Theme.text : Theme.raised, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func show(_ p: ComposerPanel?) {
        withAnimation(reduceMotion ? Motion.fade : Motion.settle) { panel = p }
    }
}

/// The panel `HomeTools` opened: the attach tiles, the commands a new mate
/// can start with, or every agent the Mac has and its models.
struct HomePanel: View {
    @EnvironmentObject var model: AppModel
    @Binding var panel: ComposerPanel?
    let files: Attachments
    @Binding var text: String
    @Binding var mateModel: String?
    /// A new mate is sure to start; an ask only might, if the router
    /// starts one for a project with no mate that fits.
    let certain: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            switch panel {
            case .attach: attach
            case .slash: slash
            case .model: models
            case nil: EmptyView()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .glass(RoundedRectangle(cornerRadius: 20, style: .continuous))
    }

    // ---- attach ----------------------------------------------------------------

    private var attach: some View {
        HStack(spacing: 8) {
            tile(t("Photos"), icon: "photo.on.rectangle") { files.pickingPhotos = true }
            if Camera.available {
                tile(t("Camera"), icon: "camera") { files.takingPhoto = true }
            }
            tile(t("Files"), icon: "doc") { files.pickingFiles = true }
        }
        .padding(12)
    }

    private func tile(_ title: String, icon: String, _ pick: @escaping () -> Void) -> some View {
        Button {
            panel = nil
            pick()
        } label: {
            VStack(spacing: 6) {
                Image(systemName: icon).font(.system(size: 20))
                Text(verbatim: title).font(.system(size: 13, weight: .medium))
            }
            .foregroundStyle(Theme.text)
            .frame(maxWidth: .infinity, minHeight: 72)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(files.full)
        .opacity(files.full ? 0.4 : 1)
    }

    // ---- slash commands --------------------------------------------------------

    /// ttyl's `/model`, then, for Claude Code, the commands it can run as a
    /// first message, narrowed by what you typed after the `/`.
    private var slash: some View {
        let typed = SlashCommands.typed(text) ?? ""
        let agent = model.agents.agent(of: mateModel)
        // Before the Mac lists its agents, the default mate is still Claude.
        let runs = agent.map { $0.id == "claude" } ?? (mateModel == nil)
        let label = agent?.label ?? model.agents.title(of: mateModel)
        let own = "model".hasPrefix(typed)
        let first = runs ? SlashCommands.firstMessage.filter { $0.hasPrefix(typed) } : []
        let pickHint = certain ? t("Pick the new mate's agent and model") : t("Pick the agent and model for the mate it starts")
        return VStack(alignment: .leading, spacing: 0) {
            if own {
                header("ttyl")
                row("model", hint: pickHint) {
                    // `/model` is ttyl's, not a message: drop the typed `/mo`
                    // so the next words don't go out as a slash command.
                    if SlashCommands.typed(text) != nil { text = "" }
                    show(.model)
                }
            }
            if !first.isEmpty {
                header(certain ? t("{agent} · as its first message", ["agent": label])
                                : t("{agent} · goes along either way", ["agent": label]))
                ForEach(first, id: \.self) { c in
                    row(c, hint: commandHint(c)) {
                        text = SlashCommands.insert(c, into: text)
                        show(nil)
                    }
                }
            }
            if !runs {
                note(t("{agent} takes a slash command as plain text.", ["agent": label]))
            } else if !own && first.isEmpty {
                note(t("No command starts with /{name}.", ["name": typed]))
            }
        }
        .padding(.vertical, 6)
    }

    private func row(_ name: String, hint: String, _ pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            HStack(spacing: 10) {
                Text(verbatim: "/\(name)").font(Theme.mono(14)).foregroundStyle(Theme.text)
                    .frame(minWidth: 84, alignment: .leading)
                Text(verbatim: hint).font(.system(size: 13)).foregroundStyle(Theme.dim).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: "/\(name), \(hint)"))
    }

    // ---- models ----------------------------------------------------------------

    /// Every agent the Mac has, each with its models; tapping one sets the
    /// new mate's.
    private var models: some View {
        let mac = model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                note(certain ? t("Models on {mac} · for the new mate", ["mac": mac])
                              : t("Models on {mac} · for the mate it starts, if it starts one", ["mac": mac]))
                ForEach(model.agents.offered) { a in
                    header(a.label)
                    FlowLayout(spacing: 6) {
                        ForEach(a.models, id: \.self) { m in
                            Button {
                                mateModel = m.id
                                show(nil)
                            } label: {
                                Text(verbatim: say(m.label)).lineLimit(1)
                            }
                            .buttonStyle(ChipStyle(selected: m.id == mateModel))
                            .accessibilityLabel(Text(verbatim: "\(a.label), \(say(m.label))"))
                            .accessibilityAddTraits(m.id == mateModel ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 12)
                }
            }
            .padding(.vertical, 6)
            .padding(.bottom, 6)
        }
        // As tall as the agents need, up to a scrolling 320 pt.
        .frame(maxHeight: 320)
        .fixedSize(horizontal: false, vertical: true)
    }

    // ---- shared pieces -----------------------------------------------------------

    private func header(_ title: String) -> some View {
        Text(verbatim: title.uppercased())
            .font(.system(size: 11, weight: .semibold))
            .tracking(0.6)
            .foregroundStyle(Theme.faint)
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private func note(_ line: String) -> some View {
        Text(verbatim: line)
            .font(.system(size: 12.5))
            .foregroundStyle(Theme.dim)
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 4)
    }

    private func show(_ p: ComposerPanel?) {
        withAnimation(reduceMotion ? Motion.fade : Motion.settle) { panel = p }
    }
}
