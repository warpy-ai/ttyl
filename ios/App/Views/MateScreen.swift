import SwiftUI
import TtylKit

/// One mate's conversation, with its helpers as tabs under the header. While
/// it works, its steps stream in as quiet mono lines; when the turn ends they
/// fold into one line you can open again.
struct MateScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let mateId: String
    /// The mate or helper whose conversation is showing.
    @State private var tab: String?
    @State private var denying: Approval?
    @State private var showSessions = false
    /// The end of the conversation is well below the screen. Set only when
    /// that flips, so scrolling doesn't redraw the screen every frame.
    @State private var scrolledUp = false
    @FocusState private var typing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shownId: String { tab ?? mateId }

    var body: some View {
        let board = model.board
        if let mate = board.mates[mateId] {
            let shown = board.mates[shownId] ?? mate
            let helpers = board.helpers(of: mateId)
            VStack(spacing: 0) {
                header(mate)
                if !helpers.isEmpty { tabs(mate, helpers) }
                Rectangle().fill(Theme.line).frame(height: 1)
                conversation(shown)
                MateComposer(mate: shown, focused: $typing)
            }
            .background(Theme.bg.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .onAppear { model.open(shownId) }
            .onChange(of: shownId) { old, new in
                model.close(old)
                model.open(new)
            }
            .onDisappear {
                model.close(shownId)
                model.artifactOpen = nil
            }
            .sheet(item: $denying) { a in AskSheet(approval: a).presentationDetents([.medium, .large]) }
            .sheet(isPresented: $showSessions) { SessionsSheet(mateId: mateId).presentationDetents([.medium, .large]) }
            .background {
                // The artifact viewer hangs here, not on its card, which can scroll out of the list.
                Color.clear.sheet(item: $model.artifactOpen) { o in ArtifactSheet(ref: o.ref, latest: o.latest) }
            }
        } else {
            VStack(spacing: 12) {
                Text("This mate closed.").font(.system(size: 17, weight: .semibold))
                Button("Back") { dismiss() }.buttonStyle(ChipStyle())
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bg.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    // ---- header and tabs ---------------------------------------------------

    private func header(_ mate: Mate) -> some View {
        HStack(spacing: 10) {
            Button { dismiss() } label: {
                Image(systemName: "chevron.left").font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back")
            GlyphTile(slot: mate.slot, size: 32)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 5) {
                    Text(verbatim: "#\(mate.number)").font(Theme.mono(13, .medium)).foregroundStyle(Theme.dim)
                    if let name = mate.name {
                        Text(verbatim: name).font(.system(size: 16, weight: .semibold)).lineLimit(1)
                    }
                }
                (Text(statusLine(mate)).foregroundStyle(statusColor(mate))
                    + Text(verbatim: place(mate)).foregroundStyle(Theme.dim))
                    .font(.system(size: 12.5)).lineLimit(1)
            }
            Spacer()
            if mate.status == .running {
                Button { model.stop(mate.id) } label: {
                    RoundedRectangle(cornerRadius: 3).fill(Theme.text).frame(width: 11, height: 11)
                        .frame(width: 36, height: 36)
                        .background(Theme.surface, in: Circle())
                        .overlay(Circle().stroke(Theme.edge))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Stop {name}", ["name": mate.label]))
            }
            Menu {
                Button("Sessions", systemImage: "clock.arrow.circlepath") { showSessions = true }
                Button("Later", systemImage: "moon") { model.later(mate.id) }
                Button("Settle", systemImage: "checkmark") { model.settle(mate.id) }
                Button("Restart", systemImage: "arrow.clockwise") { model.restart(mate.id) }
            } label: {
                Image(systemName: "ellipsis").font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("More")
        }
        .padding(.horizontal, 6)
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
                Text(verbatim: title).lineLimit(1)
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

    /// " · ttyl · Claude Code": the mate's workspace and its agent.
    private func place(_ m: Mate) -> String {
        ([model.board.workspaces[m.workspace]?.name, model.agents.agent(of: m.model)?.label] as [String?])
            .compactMap { $0 }.map { " · " + $0 }.joined()
    }

    private func statusLine(_ m: Mate) -> String {
        var parts: [String] = []
        switch m.status {
        case .running: parts.append(t("running · {ago}", ["ago": Theme.ago(m.statusSince)]))
        case .ask: parts.append(t("needs you"))
        case .error: parts.append(m.statusNote ?? t("error"))
        case .stalled: parts.append(t("stalled"))
        case .waiting: parts.append(t("waiting"))
        case .unreachable: parts.append(MateLook.offline(m))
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
        let turn = model.board.turns[m.id]
        // A finished turn folds in just above the reply it led to.
        let anchor = turn.flatMap { t in
            t.isRunning ? nil : messages.first { $0.role == .mate && $0.createdAt >= t.startedAt }?.id
        }
        // The first message since you put the phone away, unless every one is.
        let firstWhileAway = model.briefing.flatMap { b in
            messages.first?.createdAt ?? .max < b.since ? messages.first { $0.createdAt >= b.since }?.id : nil
        }
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if messages.isEmpty && turn == nil {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    ForEach(messages) { msg in
                        if msg.id == firstWhileAway { AwayDivider() }
                        if msg.id == anchor, let turn { TurnSteps(turn: turn) }
                        MessageRow(message: msg)
                    }
                    if let turn, turn.isRunning || anchor == nil, turn.entries.count > 0 || turn.draft != nil {
                        TurnSteps(turn: turn)
                    }
                    if let last = messages.last(where: { $0.role == .mate }), !last.options.isEmpty,
                       last.id == messages.last?.id {
                        FlowChips(options: last.options) { model.send($0, to: m.id) }
                    }
                    // This mate handed work to a name nobody has: it waits for you.
                    ForEach(model.board.proposals.filter { $0.from == m.id }) { r in
                        ProposalCard(route: r)
                            .transition(Motion.slide(.bottom, reduce: reduceMotion))
                    }
                    if let a = approval {
                        ApprovalInline(approval: a, onDenyNote: { denying = a },
                                       onReview: { model.path.append(.review(m.parent ?? m.id)) })
                    }
                    Color.clear.frame(height: 1).id("end")
                        .onGeometryChange(for: Bool.self) { g in
                            g.frame(in: .scrollView).minY > (g.bounds(of: .scrollView)?.height ?? .infinity) + 240
                        } action: { scrolledUp = $0 }
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 16)
                .animation(reduceMotion ? nil : Motion.settle, value: model.board.proposals.map(\.id))
            }
            // Scrolling keeps the keyboard up, to read back while typing. A tap
            // on the conversation puts it down; the draft stays.
            .scrollDismissesKeyboard(.never)
            .simultaneousGesture(TapGesture().onEnded { typing = false })
            // Open at the latest, and stay there as rows above measure in.
            .defaultScrollAnchor(.bottom)
            .onChange(of: messages.count) { old, _ in
                // The first load jumps: an animated scroll over rows the lazy
                // stack hasn't measured yet stops short of the end.
                if old == 0 { jumpToEnd(proxy) } else { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
            }
            .onChange(of: turn?.entries.count) { _, _ in
                withAnimation { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: approval?.id) { _, _ in
                withAnimation { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onAppear { jumpToEnd(proxy) }
            .overlay(alignment: .bottom) {
                // Scrolled up from the end: one tap back to the latest.
                if scrolledUp {
                    Button { jumpToEnd(proxy) } label: {
                        Image(systemName: "arrow.down").font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.text)
                            .frame(width: 40, height: 40)
                            .background(.ultraThinMaterial, in: Circle())
                            .overlay(Circle().stroke(Theme.edge))
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .padding(.bottom, 10)
                    .transition(Motion.slide(.bottom, reduce: reduceMotion))
                    .accessibilityLabel("Jump to latest")
                }
            }
            .animation(reduceMotion ? nil : Motion.fade, value: scrolledUp)
        }
    }

    /// Scroll to the end, then again once the rows on the way have measured:
    /// the lazy stack guesses heights it hasn't laid out, so one scroll from
    /// far up lands short.
    private func jumpToEnd(_ proxy: ScrollViewProxy) {
        proxy.scrollTo("end", anchor: .bottom)
        Task { @MainActor in
            for delay in [30, 150] {
                try? await Task.sleep(for: .milliseconds(delay))
                proxy.scrollTo("end", anchor: .bottom)
            }
        }
    }
}

/// A mate's turn: tool calls as quiet mono lines, the text between them,
/// and the words it's writing right now. Folded once the turn is over.
struct TurnSteps: View {
    let turn: Turn
    @State private var open = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let recent = 6

    var body: some View {
        if turn.isRunning || open {
            VStack(alignment: .leading, spacing: 6) {
                let hidden = open ? 0 : max(0, turn.entries.count - recent)
                if hidden > 0 {
                    Button(hidden == 1 ? t("1 earlier step") : t("{n} earlier steps", ["n": hidden])) {
                        withAnimation(.easeOut(duration: 0.2)) { open = true }
                    }
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.faint)
                    .buttonStyle(.plain)
                }
                ForEach(Array(turn.entries.dropFirst(hidden).enumerated()), id: \.offset) { _, e in
                    line(e)
                        .transition(Motion.slide(.bottom, reduce: reduceMotion))
                }
                if let d = turn.draft, !d.text.isEmpty {
                    if d.kind == .thinking {
                        Text(verbatim: d.text).italic().lineLimit(2)
                            .font(.system(size: 13)).foregroundStyle(Theme.faint)
                    } else {
                        (Text(verbatim: d.text) + Text(verbatim: " ▍").foregroundColor(Theme.dim))
                            .font(.system(size: Theme.Size.body))
                    }
                }
                if !turn.isRunning {
                    Button(t("Hide the steps")) { withAnimation(.easeOut(duration: 0.2)) { open = false } }
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.faint)
                        .buttonStyle(.plain)
                }
            }
            .animation(.easeOut(duration: 0.12), value: turn.entries.count)
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            Button {
                withAnimation(.easeOut(duration: 0.2)) { open = true }
            } label: {
                HStack(spacing: 4) {
                    Text(t("Worked for {time} · {n} steps", [
                        "time": Theme.duration((turn.endedAt ?? turn.startedAt) - turn.startedAt),
                        "n": turn.steps,
                    ]))
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold))
                }
                .font(.system(size: 12.5))
                .foregroundStyle(Theme.faint)
                .frame(minHeight: 32)
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    private func line(_ e: TurnEntry) -> some View {
        switch e.kind {
        case .tool:
            Text(verbatim: e.text).font(Theme.mono(12)).foregroundStyle(Theme.dim).lineLimit(2)
        case .error:
            Text(verbatim: e.text).font(Theme.mono(12)).foregroundStyle(Theme.errorText).lineLimit(3)
        case .thinking:
            Text(verbatim: e.text).italic().font(.system(size: 13)).foregroundStyle(Theme.faint).lineLimit(2)
        case .text:
            Text(verbatim: e.text).font(.system(size: 13.5)).foregroundStyle(Theme.dim).lineLimit(4)
        }
    }
}

struct MessageRow: View {
    let message: Message

    var body: some View {
        if let prompt = message.ttyldPrompt {
            // ttyld asked the mate itself; its answer follows as a reply.
            note(Self.text(prompt))
        } else {
            row
        }
    }

    /// What ttyld's own prompt says on the phone, as the Mac's box says it.
    static func text(_ prompt: TtyldPrompt) -> String {
        switch prompt {
        case .wrapUp: return t("Wrapping up the session…")
        case .memoryPass(.running, _): return t("Tidying the project memory…")
        case .memoryPass(.proposed, _): return t("Proposed changes to the project memory, to review on the Mac")
        case .memoryPass(.accepted, let n):
            return n == 1 ? t("Accepted 1 change to the project memory") : t("Accepted {n} changes to the project memory", ["n": n])
        case .memoryPass(.rejected, _): return t("Rejected the memory changes: nothing changed")
        case .memoryPass(.empty, _), .memoryPass(.skipped, _): return t("Nothing in the project memory to tidy")
        }
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.system(size: 12.5))
            .foregroundStyle(Theme.faint)
            .frame(maxWidth: .infinity)
            .multilineTextAlignment(.center)
    }

    @ViewBuilder
    private var row: some View {
        switch message.role {
        case .user:
            VStack(alignment: .trailing, spacing: 6) {
                if let page = message.artifact, message.from != nil {
                    // A page's message to its mate (docs/ARTIFACTS-PHASE-3.md, C8):
                    // what you did on the page, sent by the page.
                    Text(t("from the page {title}", ["title": page.title]))
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.faint)
                }
                if !message.attachments.isEmpty {
                    AttachmentStrip(message: message)
                        .padding(.leading, 60)
                }
                if !message.text.isEmpty {
                    HStack {
                        Spacer(minLength: 60)
                        Text(message.text)
                            .font(.system(size: Theme.Size.body))
                            // Your edit or comments on a doc, as ttyld told the mate: the diff can be long.
                            .lineLimit(message.artifact == nil ? nil : 6)
                            .padding(.horizontal, 14).padding(.vertical, 9)
                            .background(Theme.raised, in: UnevenRoundedRectangle(
                                topLeadingRadius: 18, bottomLeadingRadius: 18, bottomTrailingRadius: 6, topTrailingRadius: 18))
                            .textSelection(.enabled)
                            // You took it back: it stays, faded, so the mate's stop reads in place.
                            .opacity(message.withdrawn ? 0.45 : 1)
                    }
                }
                if let artifact = message.artifact {
                    ArtifactCard(ref: artifact)
                }
                if let route = message.route, route.chipped {
                    RouteChipView(route: route, withdrawn: message.withdrawn)
                } else if message.withdrawn {
                    Text("withdrawn").font(.system(size: 12)).foregroundStyle(Theme.faint)
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        case .mate:
            VStack(alignment: .leading, spacing: 4) {
                if let from = message.from {
                    Text(t("from {name}", ["name": from])).font(.system(size: 12)).foregroundStyle(Theme.faint)
                }
                if let artifact = message.artifact {
                    // An artifact message's text is just its title, which the card shows.
                    ArtifactCard(ref: artifact)
                } else if let file = message.file {
                    // A sent file's text is just its name, which the card shows.
                    FileCard(source: .sent(file))
                } else {
                    MarkdownView(message.text)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .system:
            note(message.text)
        }
    }
}

/// An ask at the end of the conversation: short, with the full review a tap away.
struct ApprovalInline: View {
    @EnvironmentObject var model: AppModel
    let approval: Approval
    var onDenyNote: () -> Void
    var onReview: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Circle().fill(Theme.ask).frame(width: 8, height: 8)
                Text(ReviewView.title(approval)).font(.system(size: Theme.Size.body, weight: .semibold))
                Spacer()
                Button("Details", action: onReview)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.dim)
                    .buttonStyle(.plain)
                    .frame(minHeight: 32)
            }
            if !approval.inputPreview.isEmpty {
                Text(verbatim: approval.inputPreview).font(Theme.mono(13)).lineLimit(4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Theme.deep, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
            }
            HStack(spacing: 8) {
                Button(action: onDenyNote) {
                    Image(systemName: "square.and.pencil").font(.system(size: 15, weight: .medium))
                }
                .buttonStyle(PillButtonStyle(height: 42))
                .frame(width: 50)
                .accessibilityLabel("Deny with a note")
                Button("Deny") { model.answer(approval, .deny) }.buttonStyle(PillButtonStyle(destructive: true, height: 42))
                Button("Allow") { model.answer(approval, .allow) }.buttonStyle(PillButtonStyle(primary: true, height: 42))
            }
        }
        .padding(14)
        .background(Theme.ask.opacity(0.07), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.ask.opacity(0.35)))
    }
}

/// Answer chips a mate offered with its question.
struct FlowChips: View {
    let options: [String]
    var onPick: (String) -> Void

    var body: some View {
        FlowLayout(spacing: 8) {
            ForEach(options, id: \.self) { o in
                Button(o) { onPick(o) }.buttonStyle(ChipStyle())
            }
        }
    }
}

/// The line in a conversation where your time away began: what's under it
/// happened while the phone was put away.
private struct AwayDivider: View {
    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(Theme.line).frame(height: 1)
            Text(t("While you were away").uppercased())
                .font(.system(size: 11, weight: .semibold)).tracking(0.8)
                .foregroundStyle(Theme.faint)
                .fixedSize()
            Rectangle().fill(Theme.line).frame(height: 1)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}
