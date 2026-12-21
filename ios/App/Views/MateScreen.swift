import SwiftUI
import TtylKit

/// One mate's conversation (canvas I2, frame 3), with its helpers as tabs
/// under the header. Its replies sit on the ground, yours in bubbles. While
/// it works, each run of its steps is one quiet row that opens them in a
/// sheet, and its live line ends the conversation; when the turn ends they
/// fold into one line you can open again. The button top right opens the
/// mate's project; its name holds the mate's actions.
struct MateScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let mateId: String
    /// The page on screen, in a pager: only it loads and marks read, and
    /// holds the artifact viewer.
    var isCurrent = true
    /// The keyboard went up or down.
    var onTyping: (Bool) -> Void = { _ in }
    /// The mate or helper whose conversation is showing.
    @State private var tab: String?
    @State private var denying: Approval?
    @State private var declining: MergeView?
    @State private var showSessions = false
    /// The run of steps open in a sheet, as it was when tapped.
    @State private var steps: StepGroup?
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
                conversation(shown).overlay(alignment: .top) { ChatFade() }
                MateComposer(mate: shown, focused: $typing)
            }
            .background(Theme.bg.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .onAppear { if isCurrent { model.open(shownId) } }
            .onChange(of: isCurrent) { _, now in now ? model.open(shownId) : model.close(shownId) }
            .onChange(of: shownId) { old, new in
                guard isCurrent else { return }
                model.close(old)
                model.open(new)
            }
            .onChange(of: typing) { _, on in onTyping(on) }
            // The Captain's chat says which of its messages this mate's work came from.
            .task(id: mate.workspace) {
                let n = mate.workspace
                guard isCurrent, model.board.workspaces[n]?.crew == true, model.board.captain[n] == nil else { return }
                await model.loadCaptain(n)
            }
            .task {
                // `-demo -demoFocusComposer`: start typing, for screenshots of the open field.
                guard Self.focusesComposer, isCurrent else { return }
                try? await Task.sleep(for: .milliseconds(600))
                typing = true
            }
            .onDisappear {
                guard isCurrent else { return }
                model.close(shownId)
                model.artifactOpen = nil
            }
            .sheet(item: $denying) { a in AskSheet(approval: a).presentationDetents([.medium, .large]) }
            .sheet(item: $declining) { m in MergeNoteSheet(merge: m).presentationDetents([.medium, .large]) }
            .sheet(isPresented: $showSessions) { SessionsSheet(mateId: mateId).presentationDetents([.medium, .large]) }
            .sheet(item: $steps) { tapped in stepsSheet(tapped) }
            .background {
                // The artifact viewer hangs here, not on its card, which can scroll out of the list.
                if isCurrent {
                    Color.clear.sheet(item: $model.artifactOpen) { o in ArtifactSheet(ref: o.ref, latest: o.latest) }
                }
            }
        } else {
            VStack(spacing: 12) {
                Text("This mate closed.").font(.step(.nav))
                Button("Back") { dismiss() }.buttonStyle(ChipStyle())
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bg.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    /// `-demo -demoFocusComposer` starts with the field focused.
    private static var focusesComposer: Bool {
        #if DEBUG
        return Demo.isOn && Demo.focusesComposer
        #else
        return false
        #endif
    }

    // ---- header and tabs ---------------------------------------------------

    /// Back, the mate's tile and name with its agent and state under them,
    /// and the project's screen. The name opens the mate's actions: stop
    /// it while it runs, its sessions, Later, Settle and Restart.
    private func header(_ mate: Mate) -> some View {
        ChatHeader(onBack: { dismiss() }, onPanel: { model.path.append(.project(mate.workspace)) }) {
            Menu {
                if mate.status == .running {
                    Button(t("Stop {name}", ["name": mate.label]), systemImage: "stop.fill", role: .destructive) { model.stop(mate.id) }
                }
                Button("Sessions", systemImage: "clock.arrow.circlepath") { showSessions = true }
                Button("Later", systemImage: "moon") { model.later(mate.id) }
                Button("Settle", systemImage: "checkmark") { model.settle(mate.id) }
                Button("Restart", systemImage: "arrow.clockwise") { model.restart(mate.id) }
            } label: {
                ChatTitle(name: mate.label, line: subline(mate)) { MateTile(slot: mate.slot, size: 24) }
            }
            .accessibilityHint(Text(t("Shows what you can do with it")))
        }
    }

    /// "Codex · working": the mate's agent and its state, amber when it
    /// asks, red when it crashed.
    private func subline(_ m: Mate) -> Text {
        let look = MateLook(m, model.board)
        let state = look.state == .error || m.waitsForRoom ? m.statusNote ?? look.tag : look.tag
        let words = [agentName(model.agents.agent(of: m.model)?.label), state].compactMap { $0 }.joined(separator: " · ")
        let color = look.state == .ask ? Theme.ask : look.state == .error ? Theme.errorText : Theme.dim
        return Text(verbatim: words).foregroundStyle(color)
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
                    Circle().fill(state == .ask ? Theme.ask : (state == .working ? Theme.working : Theme.faint))
                        .frame(width: 7, height: 7)
                }
                Text(verbatim: title).lineLimit(1)
            }
            .font(.step(.chip))
            .foregroundStyle(on ? Theme.text : Theme.dim)
            .padding(.horizontal, 12)
            .frame(height: 40)
            .overlay(alignment: .bottom) {
                Rectangle().fill(on ? Theme.text : .clear).frame(height: 2)
            }
        }
        .buttonStyle(.plain)
    }

    // ---- conversation ------------------------------------------------------

    private func conversation(_ m: Mate) -> some View {
        let messages = model.board.messages[m.id] ?? []
        let approval = model.board.approval(for: m.id)
        let merge = model.board.merge(for: m.id)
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
                // Not lazy: a lazy stack guesses the heights of rows it hasn't
                // laid out, so a scroll to the end landed short, opened at the
                // top, or left the screen blank until you scrolled. A load is
                // at most a page of messages, cheap to lay out in full.
                // Each row keeps its own room above and below, as the canvas spaces them.
                VStack(alignment: .leading, spacing: 0) {
                    if let task = captainTask(m) {
                        FromCaptainChip(tag: task.tag) { model.path.append(.captain(m.workspace)) }
                    }
                    if messages.isEmpty && turn == nil {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    ForEach(messages) { msg in
                        if msg.id == firstWhileAway { AwayDivider() }
                        if msg.id == anchor, let turn { TurnSteps(turn: turn) { steps = $0 }.padding(.vertical, 4) }
                        MessageRow(message: msg)
                    }
                    if let pr = m.prs.last, m.finishedPr == nil, pr.state != .closed {
                        PullChips(pr: pr, loads: isCurrent)
                    }
                    if let turn, turn.isRunning || anchor == nil, turn.entries.count > 0 || turn.draft != nil {
                        TurnSteps(turn: turn) { steps = $0 }.padding(.vertical, 4)
                    }
                    if let last = messages.last(where: { $0.role == .mate }), !last.options.isEmpty,
                       last.id == messages.last?.id {
                        FlowChips(options: last.options) { model.send($0, to: m.id) }.padding(.vertical, 8)
                    }
                    // This mate handed work to a name nobody has: it waits for you.
                    ForEach(model.board.proposals.filter { $0.from == m.id }) { r in
                        ProposalCard(route: r)
                            .padding(.vertical, 8)
                            .transition(Motion.slide(.bottom, reduce: reduceMotion))
                    }
                    Group {
                        if let a = approval {
                            ApprovalInline(approval: a, onDenyNote: { denying = a },
                                           onReview: { model.path.append(.review(m.parent ?? m.id)) })
                        } else if let mg = merge {
                            MergeInline(merge: mg, onSendNote: { declining = mg })
                        } else if let pr = m.finishedPr {
                            FinishedCard(pr: pr)
                                .transition(Motion.slide(.bottom, reduce: reduceMotion))
                        }
                    }
                    .padding(.vertical, 8)
                    Color.clear.frame(height: 1).id("end")
                        .onGeometryChange(for: Bool.self) { g in
                            g.frame(in: .scrollView).minY > (g.bounds(of: .scrollView)?.height ?? .infinity) + 240
                        } action: { scrolledUp = $0 }
                }
                .padding(.horizontal, 20)
                .padding(.top, 4)
                // The composer's top is 32 pt under the last line, as the canvas has it.
                .padding(.bottom, 31)
                .animation(reduceMotion ? nil : Motion.settle, value: model.board.proposals.map(\.id))
            }
            // Scrolling keeps the keyboard up, to read back while typing. A tap
            // on the conversation puts it down; the draft stays.
            .scrollDismissesKeyboard(.never)
            .simultaneousGesture(TapGesture().onEnded { typing = false })
            // Open at the latest.
            .defaultScrollAnchor(.bottom)
            .onChange(of: messages.count) { old, _ in
                // The first load jumps; later messages glide in.
                if old == 0 { jumpToEnd(proxy) } else { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
            }
            .onChange(of: turn?.entries.count) { _, _ in
                withAnimation { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: approval?.id) { _, _ in
                withAnimation { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: merge?.id) { _, _ in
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
        // Each conversation scrolls on its own: a helper's tab opens at its
        // latest, not at the offset the last one was left at.
        .id(m.id)
    }

    /// The Captain's newest task for this mate, when its work came from the Captain.
    private func captainTask(_ m: Mate) -> CaptainLine? {
        model.board.captain[m.workspace]?.last { $0.kind == .task && $0.mateId == m.id }
    }

    /// The steps sheet follows the turn as it moves on: new steps, their
    /// output, their end. A run the turn no longer has stays as it was.
    private func stepsSheet(_ tapped: StepGroup) -> some View {
        let turn = model.board.turns[shownId]
        let now = turn?.segments.lazy.compactMap { s -> StepGroup? in
            if case .group(let g) = s, g.id == tapped.id { return g } else { return nil }
        }.first
        return StepsSheet(group: now ?? tapped, live: now != nil && turn?.liveGroup?.id == tapped.id,
                          running: now != nil && turn?.isRunning == true)
    }

    /// Scroll to the end, then again shortly after: images and cards that
    /// load in a moment later grow the rows above it.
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
            .font(.step(.cap))
            .foregroundStyle(Theme.faint)
            .frame(maxWidth: .infinity)
            .multilineTextAlignment(.center)
            .padding(.vertical, 8)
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
                        .font(.step(.cap))
                        .foregroundStyle(Theme.faint)
                }
                if !message.attachments.isEmpty {
                    AttachmentStrip(message: message)
                        .padding(.leading, 60)
                }
                if !message.text.isEmpty {
                    Text(message.text)
                        .type(.body)
                        // Your edit or comments on a doc, as ttyld told the mate: the diff can be long.
                        .lineLimit(message.artifact == nil ? nil : 6)
                        .padding(Theme.Metric.bubblePadding)
                        .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Metric.bubbleRadius))
                        .textSelection(.enabled)
                        // You took it back: it stays, faded, so the mate's stop reads in place.
                        .opacity(message.withdrawn ? 0.45 : 1)
                        // The canvas caps the words at 290 pt, inside the bubble's padding.
                        .frame(maxWidth: Theme.Metric.bubbleWidth + 32, alignment: .trailing)
                }
                if let artifact = message.artifact {
                    ArtifactCard(ref: artifact)
                }
                if let route = message.route, route.chipped {
                    RouteChipView(route: route, withdrawn: message.withdrawn)
                } else if message.withdrawn {
                    Text("withdrawn").font(.step(.cap)).foregroundStyle(Theme.faint)
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.vertical, 10)
        case .mate:
            VStack(alignment: .leading, spacing: 4) {
                if let from = message.from {
                    Text(t("from {name}", ["name": from])).font(.step(.cap)).foregroundStyle(Theme.faint)
                        .padding(.top, 8)
                }
                if let artifact = message.artifact {
                    // An artifact message's text is just its title, which the card shows.
                    ArtifactCard(ref: artifact).padding(.vertical, 8)
                } else if let file = message.file {
                    // A sent file's text is just its name, which the card shows.
                    FileCard(source: .sent(file)).padding(.vertical, 8)
                } else {
                    ChatText(text: message.text, room: 8)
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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let approval: Approval
    var onDenyNote: () -> Void
    var onReview: () -> Void
    @State private var expanded = false
    /// The command's height on the card, and uncut.
    @State private var shown: CGFloat = 0
    @State private var full: CGFloat = 0

    /// The card cuts the command at four lines. Allow never approves text
    /// you could not see, so on a cut command it shows the rest first.
    private var cut: Bool { full > shown + 1 }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                PathIcon(d: ChatIcon.ask).stroke(Theme.ask, size: 16, width: 2)
                Text(ReviewView.title(approval)).font(.step(.row))
                Spacer()
                Button("Details", action: onReview)
                    .font(.step(.chip))
                    .foregroundStyle(Theme.dim)
                    .buttonStyle(.plain)
                    .frame(minHeight: 32)
            }
            if !approval.inputPreview.isEmpty {
                Text(verbatim: approval.inputPreview).font(.step(.code)).lineLimit(expanded ? nil : 4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shown = $0 }
                    .background(alignment: .topLeading) {
                        Text(verbatim: approval.inputPreview).font(.step(.code))
                            .fixedSize(horizontal: false, vertical: true)
                            .hidden()
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { full = $0 }
                    }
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
                Button("Allow") {
                    if cut {
                        withAnimation(reduceMotion ? nil : Motion.settle) { expanded = true }
                    } else {
                        model.answer(approval, .allow)
                    }
                }
                .buttonStyle(PillButtonStyle(primary: true, height: 42))
            }
        }
        .askCard(Theme.ask)
    }
}

/// An ask to merge a reviewed pull request, or a set of them across
/// repositories from the same branch. Mirrors `ApprovalInline`, and
/// `MergeCard.tsx` on desktop.
struct MergeInline: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.openURL) private var openURL
    let merge: MergeView
    var onSendNote: () -> Void

    private var choice: SetChoice { merge.setChoice }
    private var open: Int { merge.set.filter(merge.liveSet).count }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                PathIcon(d: ChatIcon.ask).stroke(Theme.ask, size: 16, width: 2)
                Text(t("Asks you to merge")).font(.step(.row))
                Spacer()
                Button(merge.pr) { if let url = URL(string: merge.url) { openURL(url) } }
                    .font(.step(.code))
                    .buttonStyle(.plain)
                    .foregroundStyle(Theme.dim)
            }
            if !merge.summary.isEmpty {
                Text(verbatim: merge.summary).font(.step(.sub)).foregroundStyle(Theme.dim)
            }
            if !merge.set.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(merge.set) { p in
                        HStack(spacing: 8) {
                            let mark = p.mark
                            Text(verbatim: mark.glyph)
                                .foregroundStyle(mark.ok == true ? Theme.ok : (mark.ok == false ? Theme.errorText : Theme.faint))
                            Button(p.id) { if let url = URL(string: p.url) { openURL(url) } }
                                .font(.step(.code))
                                .buttonStyle(.plain)
                            if let title = p.title {
                                Text(verbatim: title).font(.step(.cap)).foregroundStyle(Theme.dim).lineLimit(1)
                            }
                        }
                    }
                }
            }
            if choice == .waiting {
                Text(t("Waiting until every one is green. ttyl merges them all then."))
                    .font(.step(.sub)).foregroundStyle(Theme.faint)
            } else if choice == .mixed || choice == .none {
                Text(choice == .mixed ? t("Only some of these are green.") : t("None of these is green yet."))
                    .font(.step(.sub)).foregroundStyle(Theme.faint)
            }
            if let note = merge.note {
                Text(verbatim: merge.set.isEmpty ? t("Couldn't merge: {note}", ["note": note]) : note)
                    .font(.step(.sub)).foregroundStyle(Theme.errorText)
            }
            if merge.state == .merging {
                Text(t("Merging…")).font(.step(.sub)).foregroundStyle(Theme.faint)
            }
            HStack(spacing: 8) {
                Button(action: onSendNote) {
                    Image(systemName: "square.and.pencil").font(.system(size: 15, weight: .medium))
                }
                .buttonStyle(PillButtonStyle(height: 42))
                .frame(width: 50)
                .accessibilityLabel("Send back with a note")
                .disabled(merging)
                Button(t("Not yet")) { model.answerMerge(merge, .decline) }
                    .buttonStyle(PillButtonStyle(destructive: true, height: 42))
                    .disabled(merging)
                mergeButton
            }
        }
        .askCard(Theme.ask)
    }

    private var merging: Bool { merge.state == .merging }

    @ViewBuilder private var mergeButton: some View {
        switch choice {
        case .lone:
            Button(t("Merge")) { model.answerMerge(merge, .merge) }
                .buttonStyle(PillButtonStyle(primary: true, height: 42))
                .disabled(merging)
        case .ready:
            Button(t("Merge all {n}", ["n": open])) { model.answerMerge(merge, .merge, scope: .all) }
                .buttonStyle(PillButtonStyle(primary: true, height: 42))
                .disabled(merging)
        case .mixed:
            VStack(spacing: 6) {
                Button(t("Merge the green ones now")) { model.answerMerge(merge, .merge, scope: .green) }
                    .buttonStyle(PillButtonStyle(height: 42))
                    .disabled(merging)
                Button(t("Wait until all are green")) { model.answerMerge(merge, .merge, scope: .wait) }
                    .buttonStyle(PillButtonStyle(primary: true, height: 42))
                    .disabled(merging)
                Button(t("Merge all anyway")) { model.answerMerge(merge, .merge, scope: .all) }
                    .buttonStyle(PillButtonStyle(height: 42))
                    .disabled(merging)
            }
        case .none, .waiting:
            VStack(spacing: 6) {
                Button(t("Wait until all are green")) { model.answerMerge(merge, .merge, scope: .wait) }
                    .buttonStyle(PillButtonStyle(primary: true, height: 42))
                    .disabled(choice == .waiting || merging)
                Button(t("Merge all anyway")) { model.answerMerge(merge, .merge, scope: .all) }
                    .buttonStyle(PillButtonStyle(height: 42))
                    .disabled(merging)
            }
        }
    }
}

/// The card at the end of a mate's conversation once its PR is linked: the
/// PR itself, and its diff reusing the diff viewer's rows (`DiffRowsStack`).
struct FinishedCard: View {
    let pr: PrLink
    @Environment(\.openURL) private var openURL
    @State private var diffing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Circle().fill(Theme.ok).frame(width: 8, height: 8)
                Text(t("Finished")).font(.step(.row))
                Spacer()
                Text(verbatim: "#\(pr.number)").font(.step(.code)).foregroundStyle(Theme.dim)
            }
            if let title = pr.title {
                Text(verbatim: title).font(.step(.sub)).foregroundStyle(Theme.text)
            }
            HStack(spacing: 8) {
                Button(t("Open PR")) {
                    if let url = URL(string: pr.url) { openURL(url) }
                }
                .buttonStyle(PillButtonStyle(height: 42))
                Button(t("Open diff")) { diffing = true }
                    .buttonStyle(PillButtonStyle(primary: true, height: 42))
            }
        }
        .askCard(Theme.ok)
        .sheet(isPresented: $diffing) { PullDiffView(pr: pr).presentationDetents([.large]) }
    }
}

/// The mate's open pull request as two chips under its words (canvas I2):
/// the PR, which opens it, and what it changes, which opens its diff.
private struct PullChips: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.openURL) private var openURL
    let pr: PrLink
    /// The page on screen: only it fetches what the PR changes.
    let loads: Bool
    @State private var detail: PullDetail?
    @State private var diffing = false

    var body: some View {
        HStack(spacing: 8) {
            Button { if let url = URL(string: pr.url) { openURL(url) } } label: {
                ChatChip(text: "#\(pr.number)") {
                    PathIcon(d: ChatIcon.pull).stroke(Theme.text.opacity(0.85), size: 15)
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(t("Open PR"))
            if let d = detail {
                Button { diffing = true } label: { ChatChip(text: Self.changes(d)) { EmptyView() } }
                    .buttonStyle(.plain)
                    .accessibilityHint(t("Open diff"))
            }
        }
        .padding(.vertical, 8)
        .task(id: loads ? pr.id : nil) {
            guard loads, detail?.number != pr.number else { return }
            detail = try? await model.pullDetail(repo: pr.repo, number: pr.number)
        }
        .sheet(isPresented: $diffing) { PullDiffView(pr: pr).presentationDetents([.large]) }
    }

    /// "3 files · +84 −21".
    static func changes(_ d: PullDetail) -> String {
        let args: [String: Any] = ["n": d.changedFiles, "add": d.additions, "del": d.deletions]
        return d.changedFiles == 1 ? t("1 file · +{add} −{del}", args) : t("{n} files · +{add} −{del}", args)
    }
}

/// A pull request's diff, read-only, reusing `DiffRowsStack` (the same rows
/// an artifact's "Changes" view draws).
struct PullDiffView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let pr: PrLink
    @State private var got: Result<PullDetail, Failure>?

    struct Failure: Error { let message: String }

    var body: some View {
        NavigationStack {
            Group {
                switch got {
                case nil:
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                case .failure(let f):
                    Text(verbatim: f.message).font(.step(.body)).foregroundStyle(Theme.errorText)
                        .multilineTextAlignment(.center).padding(24)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                case .success(let detail):
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            ForEach(detail.files, id: \.path) { file in fileSection(file) }
                        }
                        .textSelection(.enabled)
                        .padding(.vertical, 12)
                    }
                }
            }
            .background(Theme.bg.ignoresSafeArea())
            .navigationTitle(t("Diff"))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(t("Close")) { dismiss() } }
            }
        }
        .task {
            do { got = .success(try await model.pullDetail(repo: pr.repo, number: pr.number)) }
            catch { got = .failure(Failure(message: AppModel.describe(error))) }
        }
    }

    private func fileSection(_ file: PullFile) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: file.path).font(.step(.code)).foregroundStyle(Theme.text)
                .padding(.horizontal, 14).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.raised)
            if let patch = file.patch {
                DiffRowsStack(rows: DiffRow.rows(of: patch))
            }
        }
    }
}

/// Answer chips a mate offered with its question.
struct FlowChips: View {
    let options: [String]
    var onPick: (String) -> Void

    var body: some View {
        FlowLayout(spacing: 8) {
            ForEach(options, id: \.self) { o in
                Button(o) { onPick(o) }.buttonStyle(OptionStyle())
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
            Text(t("While you were away"))
                .font(.step(.section))
                .foregroundStyle(Theme.dim)
                .fixedSize()
            Rectangle().fill(Theme.line).frame(height: 1)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}
