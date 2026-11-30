import SwiftUI
import TtylKit

/// One mate's conversation, with its helpers as tabs under the header. The
/// header and the composer float on glass; while the mate works, its steps
/// and the words it is writing show under your message.
struct MateScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let mateId: String
    /// The mate or helper whose conversation is showing.
    @State private var tab: String?
    @State private var draft = ""
    @State private var atReset = false
    @State private var denying: Approval?
    @State private var renaming = false
    @StateObject private var voice = Voice()
    @State private var newName = ""

    private var shownId: String { tab ?? mateId }

    var body: some View {
        let board = model.board
        if let mate = board.mates[mateId] {
            let shown = board.mates[shownId] ?? mate
            let helpers = board.helpers(of: mateId)
            VStack(spacing: 0) {
                header(mate)
                if !helpers.isEmpty { tabs(mate, helpers) }
                conversation(shown)
                footer(shown)
            }
            .background(alignment: .top) {
                // The mate's own colour washes down from the top.
                LinearGradient(colors: [Theme.tint(slot: mate.slot).opacity(0.24),
                                        Theme.tint(slot: mate.slot).opacity(0.06), Theme.bg],
                               startPoint: .top, endPoint: .bottom)
                    .frame(height: 420)
                    .ignoresSafeArea()
            }
            .background(Theme.bg)
            .toolbar(.hidden, for: .navigationBar)
            .onAppear { model.open(shownId) }
            .onChange(of: shownId) { old, new in
                model.close(old)
                model.open(new)
            }
            .onDisappear { model.close(shownId) }
            .sheet(item: $denying) { a in AskSheet(approval: a).presentationDetents([.medium, .large]) }
            .alert("Rename mate", isPresented: $renaming) {
                TextField("Name", text: $newName)
                Button("Cancel", role: .cancel) {}
                Button("Rename") { model.rename(mateId, to: newName) }
            } message: {
                Text("Leave it empty to go back to its number.")
            }
        } else {
            VStack(spacing: 12) {
                Text("This mate closed.").font(.system(size: 17, weight: .semibold))
                Button("Back") { dismiss() }.buttonStyle(ChipStyle())
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bg)
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    // ---- header and tabs ---------------------------------------------------

    private func header(_ mate: Mate) -> some View {
        let state = model.board.bubble(of: mate)
        let live = model.board.liveTurn(of: mate.id)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Button { dismiss() } label: { GlassIcon(systemName: "chevron.left") }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("Back")
                Spacer()
                Menu {
                    Button("Rename…", systemImage: "pencil") {
                        newName = mate.name ?? ""
                        renaming = true
                    }
                    Button("Later", systemImage: "moon") { model.later(mate.id) }
                    Button("Settle", systemImage: "checkmark") { model.settle(mate.id) }
                    Button("Restart", systemImage: "arrow.clockwise") { model.restart(mate.id) }
                } label: {
                    GlassIcon(systemName: "ellipsis")
                }
                .accessibilityLabel("More")
            }
            HStack(spacing: 14) {
                MateTile(mate: mate, state: state, size: 56)
                VStack(alignment: .leading, spacing: 3) {
                    Text(mate.label)
                        .font(.system(size: 30, weight: .bold))
                        .tracking(-0.6)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                    Text(verbatim: (["#\(mate.number)", "ws \(mate.workspace)"] + (mate.model.map { [$0] } ?? [])).joined(separator: " · "))
                        .font(Theme.mono(12.5))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 12)
            .padding(.horizontal, 6)
            if let live {
                NowCard(mate: mate, turn: live)
                    .padding(.top, 16)
                    .transition(.move(edge: .top).combined(with: .opacity))
            } else if mate.status != .running {
                Text(statusLine(mate))
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(statusColor(mate))
                    .lineLimit(1)
                    .padding(.top, 10)
                    .padding(.horizontal, 6)
            } else {
                NowCard(mate: mate, turn: nil)
                    .padding(.top, 16)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(Motion.pick(Motion.smooth, reduce: reduceMotion), value: live == nil)
        .animation(Motion.pick(Motion.snappy, reduce: reduceMotion), value: mate.status)
        .padding(.horizontal, 12)
        .padding(.top, 4)
        .padding(.bottom, 10)
    }

    private func tabs(_ mate: Mate, _ helpers: [Mate]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                tabButton(mate, title: mate.label)
                ForEach(helpers) { h in tabButton(h, title: h.statusNote ?? h.label) }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 6)
        }
    }

    private func tabButton(_ m: Mate, title: String) -> some View {
        let on = shownId == m.id
        let state = model.board.bubble(of: m)
        return Button {
            withAnimation(Motion.pick(Motion.snappy, reduce: reduceMotion)) { tab = m.id == mateId ? nil : m.id }
            Haptic.tap()
        } label: {
            HStack(spacing: 6) {
                if m.isHelper, let c = Theme.dot(state) {
                    Circle().fill(c).frame(width: 7, height: 7)
                }
                Text(title).lineLimit(1)
            }
            .font(.system(size: 13.5, weight: on ? .semibold : .medium))
            .foregroundStyle(on ? Theme.bg : Theme.dim)
            .padding(.horizontal, 14)
            .frame(height: 34)
            .background(on ? Theme.text : Theme.card, in: Capsule())
            .overlay(Capsule().stroke(Color.white.opacity(on ? 0 : 0.08)))
        }
        .buttonStyle(PressStyle())
    }

    private func statusLine(_ m: Mate) -> String {
        var parts: [String] = []
        if let model = m.model { parts.append(model) }
        switch m.status {
        case .running: parts.append(t("running · {ago}", ["ago": Theme.ago(m.statusSince)]))
        case .ask: parts.append(t("needs you"))
        case .error: parts.append(m.statusNote ?? t("error"))
        case .stalled: parts.append(t("stalled"))
        case .waiting: parts.append(t("waiting"))
        }
        return parts.joined(separator: " · ")
    }

    private func statusColor(_ m: Mate) -> Color {
        switch m.status {
        case .running: return Theme.running
        case .ask: return Theme.ask
        case .error: return Theme.errorText
        default: return Theme.dim
        }
    }

    // ---- conversation ------------------------------------------------------

    private func conversation(_ m: Mate) -> some View {
        let messages = model.board.messages[m.id] ?? []
        let approval = model.board.approval(for: m.id)
        let turns = model.board.turns[m.id] ?? []
        let ids = Set(messages.map(\.id))
        // Each turn sits under the message it answers; a running one whose
        // message hasn't loaded yet goes at the end.
        let byMessage = Dictionary(turns.filter { ids.contains($0.turn) }.map { ($0.turn, $0) },
                                   uniquingKeysWith: { _, b in b })
        let loose = turns.filter { !ids.contains($0.turn) && $0.running }
        let live = model.board.liveTurn(of: m.id)
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if messages.isEmpty {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    ForEach(messages) { msg in
                        MessageRow(message: msg)
                        if let turn = byMessage[msg.id] {
                            TurnSteps(turn: turn)
                        }
                    }
                    ForEach(loose) { turn in TurnSteps(turn: turn) }
                    if let last = messages.last(where: { $0.role == .mate }), !last.options.isEmpty,
                       last.id == messages.last?.id {
                        FlowChips(options: last.options) { model.send($0, to: m.id) }
                    }
                    if let a = approval {
                        ApprovalInline(approval: a, onDenyNote: { denying = a })
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                    if let card = model.board.merge(for: m.id) {
                        MergeCardView(card: card)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 16)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.count) { _, _ in
                withAnimation(Motion.smooth) { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: live?.entries.count) { _, _ in
                withAnimation(Motion.smooth) { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: approval?.id) { _, _ in
                withAnimation(Motion.smooth) { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
        }
    }

    // ---- footer ------------------------------------------------------------

    private func footer(_ m: Mate) -> some View {
        let limited = model.board.usage.limitedUntil
        let empty = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(spacing: 8) {
            ForEach(m.queued) { q in
                HStack(spacing: 10) {
                    Text(q.holdUntil.map { t("at {time}", ["time": Theme.clock($0)]) } ?? t("queued"))
                        .font(Theme.mono(12)).foregroundStyle(Theme.ask)
                    Text(q.text).font(.system(size: 14)).lineLimit(1)
                    Spacer(minLength: 4)
                    Button("Send now") { model.sendNow(m.id, queued: q.id) }
                        .font(.system(size: 13, weight: .medium))
                        .buttonStyle(.plain)
                        .padding(.horizontal, 10).frame(height: 32)
                        .background(Theme.raised, in: Capsule())
                    Button { model.unqueue(m.id, queued: q.id) } label: {
                        Image(systemName: "xmark").foregroundStyle(Theme.dim).frame(width: 32, height: 32)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove queued message")
                }
                .padding(.horizontal, 14).padding(.vertical, 8)
                .kitCard(20)
            }
            HStack(alignment: .bottom, spacing: 8) {
                if let until = limited {
                    Button { atReset.toggle() } label: {
                        HStack(spacing: 6) {
                            Circle().fill(Theme.error).frame(width: 7, height: 7)
                            Text(atReset ? t("Sends at {time}", ["time": Theme.clock(until)]) : t("Limit until {time}", ["time": Theme.clock(until)]))
                        }
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.errorText)
                        .padding(.horizontal, 12).frame(height: 48)
                        .background(Theme.error.opacity(0.14), in: Capsule())
                        .overlay(Capsule().stroke(Theme.error.opacity(0.4)))
                    }
                    .buttonStyle(.plain)
                }
                ComposerField(
                    text: $draft,
                    placeholder: m.isHelper ? t("Note for {name}", ["name": m.statusNote ?? m.label]) : t("Message {name}…", ["name": m.label]),
                    lines: 6)
                if !empty && !voice.listening {
                    Button {
                        model.send(draft, to: m.id, atReset: atReset && limited != nil)
                        draft = ""
                    } label: { SendIcon() }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("Send")
                    .transition(.scale.combined(with: .opacity))
                } else {
                    MicButton(voice: voice)
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .modifier(Dictation(voice: voice, text: $draft))
            .animation(Motion.pick(Motion.snappy, reduce: reduceMotion), value: empty)
            .animation(Motion.pick(Motion.snappy, reduce: reduceMotion), value: voice.listening)
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }
}

/// Pinned under a working mate's name: the step it is on, how long the
/// turn has run, and Stop.
struct NowCard: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate
    let turn: Turn?

    var body: some View {
        let step = turn?.currentStep
        let since = turn?.startedAt ?? mate.statusSince
        let tools = turn?.entries.filter { $0.kind == .tool }.count ?? 0
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Circle().fill(Theme.running).frame(width: 8, height: 8)
                    .shadow(color: Theme.running, radius: 5)
                Text(step?.text ?? mate.statusNote ?? t("Working…"))
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Color(hex: 0xD6E9FF))
                    .lineLimit(2)
                    .shimmer()
                    .id(step?.key ?? "none")
                    .transition(.push(from: .bottom))
                Spacer(minLength: 4)
                TimelineView(.periodic(from: .now, by: 1)) { ctx in
                    Text(verbatim: Turn.duration(ms: Int64(ctx.date.timeIntervalSince1970 * 1000) - since))
                        .font(Theme.mono(13, .medium))
                        .foregroundStyle(Theme.running)
                        .monospacedDigit()
                }
            }
            HStack(spacing: 8) {
                Button {
                    model.stop(mate.id)
                    Haptic.warn()
                } label: {
                    Label("Stop", systemImage: "stop.fill")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.errorText)
                        .padding(.horizontal, 12).frame(height: 30)
                        .background(Theme.error.opacity(0.14), in: Capsule())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel(t("Stop {name}", ["name": mate.label]))
                if tools > 0 {
                    Text(tools == 1 ? t("1 step") : t("{n} steps", ["n": tools]))
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.dim)
                        .padding(.horizontal, 12).frame(height: 30)
                        .background(Color.white.opacity(0.08), in: Capsule())
                        .contentTransition(.numericText(value: Double(tools)))
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.running.opacity(0.10), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .glass(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(Theme.running.opacity(0.35), lineWidth: 0.8))
        .animation(Motion.smooth, value: step?.key)
        .animation(Motion.smooth, value: tools)
    }
}

struct MessageRow: View {
    let message: Message

    var body: some View {
        switch message.role {
        case .user:
            VStack(alignment: .trailing, spacing: 6) {
                if !message.attachments.isEmpty {
                    AttachmentStrip(message: message)
                        .padding(.leading, 60)
                }
                if !message.text.isEmpty {
                    HStack {
                        Spacer(minLength: 60)
                        Text(message.text)
                            .font(.system(size: 15))
                            .padding(.horizontal, 14).padding(.vertical, 9)
                            .background(Theme.raised, in: UnevenRoundedRectangle(
                                topLeadingRadius: 18, bottomLeadingRadius: 18, bottomTrailingRadius: 6, topTrailingRadius: 18))
                            .textSelection(.enabled)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        case .mate:
            VStack(alignment: .leading, spacing: 4) {
                if let from = message.from {
                    Text(t("from {name}", ["name": from])).font(.system(size: 12)).foregroundStyle(Theme.faint)
                }
                if let file = message.file {
                    // A sent file's text is just its name, which the card shows.
                    FileCard(source: .sent(file))
                } else {
                    MarkdownView(message.text)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .system:
            Text(message.text)
                .font(.system(size: 12.5))
                .foregroundStyle(Theme.faint)
                .frame(maxWidth: .infinity)
                .multilineTextAlignment(.center)
        }
    }
}

/// An approval at the end of the conversation.
struct ApprovalInline: View {
    @EnvironmentObject var model: AppModel
    let approval: Approval
    var onDenyNote: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("?").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.bg)
                    .frame(width: 22, height: 22).background(Theme.ask, in: Circle())
                Text(t("Wants to use {tool}", ["tool": approval.toolName])).font(.system(size: 15, weight: .semibold))
            }
            if !approval.inputPreview.isEmpty {
                Text(approval.inputPreview).font(Theme.mono(13)).lineLimit(6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Theme.deep, in: RoundedRectangle(cornerRadius: 10))
            }
            HStack(spacing: 8) {
                Button("Deny…", action: onDenyNote).buttonStyle(PillButtonStyle(height: 42))
                Button("Deny") { model.answer(approval, .deny) }.buttonStyle(PillButtonStyle(height: 42))
                if Risk.isRisky(approval) {
                    HoldButton(title: t("Hold to allow"), height: 42) { model.answer(approval, .allow) }
                } else {
                    Button("Allow") { model.answer(approval, .allow) }.buttonStyle(PillButtonStyle(primary: true, height: 42))
                }
            }
        }
        .padding(14)
        .background(Theme.ask.opacity(0.08), in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(Theme.ask.opacity(0.35)))
    }
}

/// Answer chips a mate offered with its question.
struct FlowChips: View {
    let options: [String]
    var onPick: (String) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(options, id: \.self) { o in
                    Button(o) { onPick(o) }.buttonStyle(ChipStyle())
                }
            }
        }
    }
}
