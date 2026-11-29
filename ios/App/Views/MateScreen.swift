import SwiftUI
import TtylKit

/// One mate's conversation, with its helpers as tabs under the header.
struct MateScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let mateId: String
    /// The mate or helper whose conversation is showing.
    @State private var tab: String?
    @State private var draft = ""
    @State private var atReset = false
    @State private var denying: Approval?

    private var shownId: String { tab ?? mateId }

    var body: some View {
        let board = model.board
        if let mate = board.mates[mateId] {
            let shown = board.mates[shownId] ?? mate
            let helpers = board.helpers(of: mateId)
            VStack(spacing: 0) {
                header(mate)
                if !helpers.isEmpty { tabs(mate, helpers) }
                Divider().overlay(Theme.line)
                conversation(shown)
                footer(shown)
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
        HStack(spacing: 8) {
            Button { dismiss() } label: {
                Image(systemName: "chevron.left").font(.system(size: 19, weight: .semibold))
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back")
            MateBubble(mate: mate, state: model.board.bubble(of: mate), size: 38, badge: false)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 5) {
                    Text(mate.label).font(.system(size: 16, weight: .semibold))
                    Text(verbatim: "#\(mate.number)").font(Theme.mono(13)).foregroundStyle(Theme.faint)
                }
                Text(statusLine(mate)).font(.system(size: 12.5)).foregroundStyle(statusColor(mate)).lineLimit(1)
            }
            Spacer()
            if mate.status == .running {
                Button { model.stop(mate.id) } label: {
                    RoundedRectangle(cornerRadius: 3).fill(Theme.text).frame(width: 12, height: 12)
                        .frame(width: 44, height: 44).background(Theme.surface, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Stop {name}", ["name": mate.label]))
            } else {
                Menu {
                    Button("Later", systemImage: "moon") { model.later(mate.id) }
                    Button("Settle", systemImage: "checkmark") { model.settle(mate.id) }
                    Button("Restart", systemImage: "arrow.clockwise") { model.restart(mate.id) }
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: 18, weight: .semibold))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("More")
            }
        }
        .padding(.horizontal, 8)
        .padding(.top, 4)
        .padding(.bottom, 8)
    }

    private func tabs(_ mate: Mate, _ helpers: [Mate]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                tabButton(mate, title: mate.label)
                ForEach(helpers) { h in tabButton(h, title: h.statusNote ?? h.label) }
            }
            .padding(.horizontal, 12)
        }
    }

    private func tabButton(_ m: Mate, title: String) -> some View {
        let on = shownId == m.id
        let state = model.board.bubble(of: m)
        return Button { tab = m.id == mateId ? nil : m.id } label: {
            HStack(spacing: 6) {
                if m.isHelper {
                    Circle().fill(state == .ask ? Theme.ask : (state == .working ? Theme.running : Theme.faint))
                        .frame(width: 7, height: 7)
                }
                Text(title).lineLimit(1)
            }
            .font(.system(size: 14, weight: on ? .semibold : .medium))
            .foregroundStyle(on ? Theme.text : Theme.dim)
            .padding(.horizontal, 12)
            .frame(height: 40)
            .overlay(alignment: .bottom) {
                Rectangle().fill(on ? Theme.text : .clear).frame(height: 2)
            }
        }
        .buttonStyle(.plain)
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
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if messages.isEmpty {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    ForEach(messages) { msg in MessageRow(message: msg) }
                    if let last = messages.last(where: { $0.role == .mate }), !last.options.isEmpty,
                       last.id == messages.last?.id {
                        FlowChips(options: last.options) { model.send($0, to: m.id) }
                    }
                    if let a = approval {
                        ApprovalInline(approval: a, onDenyNote: { denying = a })
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 16)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.count) { _, _ in
                withAnimation { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: approval?.id) { _, _ in
                withAnimation { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
        }
    }

    // ---- footer ------------------------------------------------------------

    private func footer(_ m: Mate) -> some View {
        let limited = model.board.usage.limitedUntil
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
                        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 8))
                    Button { model.unqueue(m.id, queued: q.id) } label: {
                        Image(systemName: "xmark").foregroundStyle(Theme.dim).frame(width: 32, height: 32)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove queued message")
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .card(14)
            }
            if !m.isHelper {
                HStack(spacing: 8) {
                    Button("Later") { model.later(m.id) }.buttonStyle(ChipStyle())
                    Button("Settle") { model.settle(m.id) }.buttonStyle(ChipStyle())
                    Spacer()
                }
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
                        .padding(.horizontal, 12).frame(height: 46)
                        .background(Theme.error.opacity(0.14), in: Capsule())
                        .overlay(Capsule().stroke(Theme.error.opacity(0.4)))
                    }
                    .buttonStyle(.plain)
                }
                TextField(m.isHelper ? t("Note for {name}", ["name": m.statusNote ?? m.label]) : t("Message {name}…", ["name": m.label]),
                          text: $draft, axis: .vertical)
                    .lineLimit(1...6)
                    .font(.system(size: 15))
                    .padding(.horizontal, 16).padding(.vertical, 13)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 23, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 23, style: .continuous).stroke(Color.white.opacity(0.1)))
                Button {
                    model.send(draft, to: m.id, atReset: atReset && limited != nil)
                    draft = ""
                } label: {
                    Image(systemName: "arrow.up").font(.system(size: 17, weight: .bold))
                        .foregroundStyle(Theme.bg)
                        .frame(width: 46, height: 46)
                        .background(Theme.text, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityLabel("Send")
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .overlay(alignment: .top) { Divider().overlay(Theme.line) }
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
                Button("Allow") { model.answer(approval, .allow) }.buttonStyle(PillButtonStyle(primary: true, height: 42))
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
