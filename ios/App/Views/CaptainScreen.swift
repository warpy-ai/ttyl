import SwiftUI
import TtylKit

/// A project's Captain chat (canvas I2, frame 1): where a project opens.
/// Your words sit in bubbles on the right, the Captain's on the ground under
/// its mark; the work it hands out is a row per mate, and a mate's question
/// it relays is a card to answer. The button top right opens the project's
/// own screen, with an amber dot while a mate there waits on you. Read as
/// the Mac's app/src/components/RouterChat.tsx reads the same lines.
///
/// Pinch in and the chat closes into the crew's honeycomb (I4): it shrinks
/// to a card on the Motion set's spring while the comb rises behind it;
/// let go past 85% and the comb takes the screen, short of it and the
/// chat springs back. Spread two fingers on the comb to come back.
struct CaptainScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let n: Int
    @FocusState private var typing: Bool
    @State private var follow = ChatFollow()
    @State private var scrolledUp = false
    /// How far a pinch has closed the chat: 1 at rest.
    @State private var zoom: CGFloat = 1
    @GestureState private var pinching = false
    /// The crew's comb has the screen.
    @State private var crew = false
    /// The mate whose card is open on the comb.
    @State private var picked: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        // How far the comb has risen, 0 to 1, as the chat shrinks to the card.
        let risen = crew ? 1 : Pinch.risen(zoom)
        let away = crew || zoom < 1
        ZStack {
            if away {
                CrewComb(n: n, picked: $picked, onClose: close, chrome: crew)
                    .opacity(crew ? 1 : 0.55 * risen)
                    .allowsHitTesting(crew)
                    .transition(.opacity)
            }
            chat
                .background(Theme.bg)
                .clipShape(RoundedRectangle(cornerRadius: away ? 34 / max(zoom, Pinch.card) : 0, style: .continuous))
                .overlay {
                    if away && !crew {
                        RoundedRectangle(cornerRadius: 34 / max(zoom, Pinch.card), style: .continuous)
                            .strokeBorder(Theme.edge, lineWidth: 1 / zoom)
                    }
                }
                .scaleEffect(crew ? 0.6 : zoom)
                .opacity(crew ? 0 : 1)
                .allowsHitTesting(!crew)
                .disabled(pinching)
                .simultaneousGesture(pinch)
        }
        .background(Theme.bg.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .animation(reduceMotion ? Motion.fade : Motion.comb, value: crew)
        #if DEBUG
        .onAppear(perform: demo)
        #endif
    }

    /// The page follows the fingers in; let go past 85% and the comb takes
    /// over, short of it and the chat springs back.
    private var pinch: some Gesture {
        MagnifyGesture()
            .updating($pinching) { _, on, _ in on = true }
            .onChanged { v in
                guard !crew else { return }
                zoom = reduceMotion ? 1 : Pinch.zoom(v.magnification)
            }
            .onEnded { v in
                guard !crew else { return }
                if Pinch.closes(v.magnification) {
                    typing = false
                    picked = nil
                    crew = true
                }
                withAnimation(reduceMotion ? nil : Motion.comb) { zoom = 1 }
            }
    }

    private func close() {
        picked = nil
        crew = false
    }

    #if DEBUG
    /// `-demoCrew` opens on the crew's comb, `-demoCrew eng` with eng's card
    /// open; `-demoPinch` holds the pinch at the canvas's mid-pinch card.
    private func demo() {
        guard Demo.isOn else { return }
        if let who = Demo.canvasCrew {
            crew = true
            picked = who.isEmpty ? nil : who
        }
        if Demo.canvasPinch { zoom = Pinch.card }
    }
    #endif

    private var chat: some View {
        let board = model.board
        let mates = board.mates(of: n)
        return VStack(spacing: 0) {
            ChatHeader(onBack: { dismiss() }, onPanel: { model.path.append(.project(n)) },
                       waiting: mates.contains { board.bubble(of: $0) == .ask }) {
                ChatTitle(name: board.workspaces[n]?.name ?? "#\(n)", line: subline(mates)) {
                    ProjectMark(n: n, size: 24, cube: 13)
                }
            }
            lines.overlay(alignment: .top) { ChatFade() }
            // A project without Crew has no Captain to hear you.
            if board.workspaces[n]?.crew != false { CaptainComposer(n: n, focused: $typing) }
        }
        .task {
            guard board.workspaces[n]?.crew != false else { return }
            await model.loadCaptain(n)
        }
    }

    /// "Captain · 5 mates, 2 working", dim.
    private func subline(_ mates: [Mate]) -> Text {
        let working = mates.filter { model.board.bubble(of: $0) == .working }.count
        let count = mates.count == 1
            ? t("1 mate, {w} working", ["w": working])
            : t("{n} mates, {w} working", ["n": mates.count, "w": working])
        return Text(verbatim: "\(t("Captain")) · \(count)").foregroundStyle(Theme.dim)
    }

    private var lines: some View {
        let lines = model.board.captain[n]
        let rows = captainRows(lines ?? [])
        return ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if model.board.workspaces[n]?.crew == false {
                        Text(t("This project has no Captain. Turn Crew on for it on the Mac."))
                            .type(.sub)
                            .foregroundStyle(Theme.dim)
                            .frame(maxWidth: .infinity)
                            .multilineTextAlignment(.center)
                    } else if lines == nil {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                        CaptainRowView(row: row, n: n, after: i == 0 ? nil : rows[i - 1])
                    }
                    if let turn = model.board.captainTurns[n]?.first {
                        CaptainThinking(turn: turn)
                            .transition(Motion.slide(.bottom, reduce: reduceMotion))
                    }
                    // The composer's top is 32 pt under the last line, as the canvas has it.
                    Color.clear.frame(height: 32).id("end")
                }
                .padding(.horizontal, 20)
                .padding(.top, 4)
                .followsEnd(follow, proxy, scrolledUp: $scrolledUp)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .simultaneousGesture(TapGesture().onEnded { typing = false })
            .onAppear { follow.jump(proxy) }
            .onChange(of: rows.count) { old, _ in
                // The first load jumps; later lines glide in.
                old == 0 ? follow.jump(proxy) : follow.glide(proxy)
            }
            // Your own words take you to the end; the Captain's leave you where you read back.
            .onChange(of: model.board.captainTurns[n]?.last?.id) { _, said in
                if said != nil { follow.resume() }
                follow.glide(proxy)
            }
            .jumpsToLatest(follow, proxy, scrolledUp: scrolledUp, reduceMotion: reduceMotion)
        }
    }
}

/// The Captain hasn't answered yet: its mark, whom it asks if it does, and
/// for how long, where the answer will be.
private struct CaptainThinking: View {
    let turn: CaptainTurn

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                CaptainGlyph(size: 22)
                Text(t("Captain")).type(.chip).foregroundStyle(Theme.dim)
            }
            TimelineView(.periodic(from: Date(timeIntervalSince1970: Double(turn.startedAt) / 1000), by: 1)) { ctx in
                let ms = Int64(ctx.date.timeIntervalSince1970 * 1000) - turn.startedAt
                let doing = turn.asking.map { t("Asking {name}", ["name": $0]) } ?? t("Thinking")
                LiveLine(text: ms < 1000 ? doing : "\(doing) · \(Theme.duration(ms))")
                    .monospacedDigit()
            }
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
}

private extension CaptainRow {
    /// The Captain's own words, under its mark.
    var isCaptainWords: Bool {
        if case .words(let l) = self { return !l.mine }
        return false
    }

    var isDelegation: Bool {
        if case .delegation = self { return true }
        return false
    }
}

/// One row of the Captain chat.
private struct CaptainRowView: View {
    @EnvironmentObject var model: AppModel
    let row: CaptainRow
    let n: Int
    /// The row above: the Captain's mark and name head its words unless it
    /// spoke just before, and an ask under tasks shares their margin.
    let after: CaptainRow?

    var body: some View {
        switch row {
        case .words(let l) where l.mine: mine(l)
        case .words(let l): captain(l)
        case .delegation(_, let lines): delegation(lines)
        case .note(let l): note(l)
        case .answer(let l): answer(l)
        case .ask(let l): CaptainAskCard(line: l, n: n, top: after?.isDelegation == true ? 2 : 8)
        }
    }

    /// Your words: a raised bubble on the right, what you sent with them
    /// as tiles above it (I5, frame 3).
    private func mine(_ l: CaptainLine) -> some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !l.attachments.isEmpty { SentAttachments(message: l.id, attachments: l.attachments) }
            if !l.text.isEmpty {
                Text(verbatim: l.text)
                    .type(.body)
                    .padding(Theme.Metric.bubblePadding)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Metric.bubbleRadius))
                    .textSelection(.enabled)
                    .frame(maxWidth: Theme.Metric.bubbleWidth + 32, alignment: .trailing)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.vertical, 10)
    }

    /// The Captain's words, on the ground.
    private func captain(_ l: CaptainLine) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if !(after?.isCaptainWords ?? false) {
                HStack(spacing: 8) {
                    CaptainGlyph(size: 22)
                    Text(t("Captain")).type(.chip).foregroundStyle(Theme.dim)
                }
            }
            ChatText(text: l.text).foregroundStyle(Theme.text)
            if !l.refs.isEmpty { ReplyChips(refs: l.refs) }
        }
        .padding(.vertical, 10)
    }

    /// The work one answer handed out: a row per mate, its task beside it,
    /// or that it waits on you.
    private func delegation(_ lines: [CaptainLine]) -> some View {
        VStack(spacing: 2) {
            ForEach(lines) { l in task(l) }
        }
        .padding(.top, 2)
        .padding(.bottom, 6)
    }

    private func task(_ l: CaptainLine) -> some View {
        let mate = l.mateId.flatMap { model.board.mates[$0] }
        let asks = mate.map { model.board.bubble(of: $0) == .ask } ?? false
        return Button { if let mate { model.path.append(.mate(mate.id)) } } label: {
            HStack(spacing: 10) {
                if let mate {
                    MateTile(slot: mate.slot, size: 24)
                } else {
                    Color.clear.frame(width: 24, height: 24)
                }
                Text(verbatim: mate?.label ?? t("Queued"))
                    .type(.row)
                    .foregroundStyle(mate == nil ? Theme.dim : Theme.text)
                    .lineLimit(1)
                    .frame(width: 62, alignment: .leading)
                Text(verbatim: asks ? t("Waiting on you") : l.text)
                    .type(.sub)
                    .foregroundStyle(asks ? Theme.ask : Theme.text.opacity(0.85))
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(height: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(mate == nil)
    }

    /// A run's finish or a handoff, in one quiet line.
    private func note(_ l: CaptainLine) -> some View {
        let text = l.kind == .handoff
            ? t("{from} handed {run} to {stage}", ["from": l.fromLabel ?? "", "run": l.tag ?? "", "stage": l.toLabel ?? ""])
            : [l.run == nil ? nil : l.tag, l.text].compactMap { $0 }.joined(separator: " ")
        return Text(verbatim: text)
            .type(.sub)
            .foregroundStyle(Theme.dim)
            .padding(.vertical, 6)
    }

    /// The Captain passing on what a mate said, naming it.
    private func answer(_ l: CaptainLine) -> some View {
        let from = l.fromLabel ?? ""
        let mate = model.board.mates(of: n).first { $0.label == from || $0.name == from }
        return VStack(alignment: .leading, spacing: 6) {
            Button { if let mate { model.path.append(.mate(mate.id)) } } label: {
                HStack(spacing: 8) {
                    if let mate { MateTile(slot: mate.slot, size: 22) } else { CaptainGlyph(size: 22) }
                    Text(t("Per {name}", ["name": from])).type(.chip).foregroundStyle(Theme.dim)
                }
            }
            .buttonStyle(.plain)
            .disabled(mate == nil)
            ChatText(text: l.text).foregroundStyle(Theme.text)
        }
        .padding(.vertical, 10)
    }
}

/// What a Captain reply points at (I5, frame 3), as raised chips under it:
/// "To eng" opens the chat of the mate it gave the work to, a file you sent
/// opens in the file viewer, and an artifact in its own.
private struct ReplyChips: View {
    @EnvironmentObject var model: AppModel
    let refs: [CaptainRef]
    /// The file a chip opened, and the line it named.
    @State private var file: OpenFile?
    @State private var artifact: OpenArtifact?

    var body: some View {
        FlowLayout(spacing: 8) {
            ForEach(refs, id: \.self) { chip($0) }
        }
        // 12 pt under the words with the row's 6: the canvas's 25 pt lines leave that much.
        .padding(.top, 6)
        .sheet(item: $file) { f in FileSheet(source: f.source, line: f.line) }
        .sheet(item: $artifact) { o in ArtifactSheet(ref: o.ref, latest: o.latest) }
    }

    @ViewBuilder
    private func chip(_ ref: CaptainRef) -> some View {
        switch ref {
        case .mate(let id, let name):
            let mate = model.board.mates[id]
            Button { model.path.append(.mate(id)) } label: {
                ChatChip(text: t("To {name}", ["name": mate?.label ?? name])) {
                    PathIcon(d: ChatIcon.handed).stroke(Theme.dim, size: 15, width: 2)
                }
            }
            .buttonStyle(.plain)
            .disabled(mate == nil)
            .accessibilityHint(Text(t("Opens {name}’s chat", ["name": mate?.label ?? name])))
        case .file(let name, let path, let message, let index, let line):
            Button {
                let kind: AttachmentKind = FileKind(name: name) == .image ? .image : .file
                file = OpenFile(source: .attached(messageId: message, index: index,
                                                  Attachment(name: name, path: path, kind: kind, size: 0)),
                                line: line)
            } label: {
                ChatChip(text: line.map { t("{name}, line {line}", ["name": name, "line": $0]) } ?? name) {
                    PathIcon(d: AttachIcon.file).stroke(Theme.text.opacity(0.85), size: 15)
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text(t("Opens the file")))
        case .artifact(let id, let title):
            Button {
                let known = model.board.artifacts[id] ?? model.projectArtifacts.values.joined().first { $0.id == id }
                artifact = OpenArtifact(ref: ArtifactRef(id: id, title: title, kind: known?.kind ?? .doc,
                                                         version: known?.latest ?? 1),
                                        latest: known?.latest)
            } label: {
                ChatChip(text: title) {
                    PathIcon(d: PathIcon.artifacts).stroke(Theme.text.opacity(0.85), size: 15)
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text(t("Opens the artifact")))
        case .other:
            EmptyView()
        }
    }
}

private struct OpenFile: Identifiable {
    let source: FileSource
    let line: Int?
    var id: String { source.id }
}

/// A mate's question the Captain relays: a surface card with an amber edge,
/// the question, and its options as buttons, the first one filled. Once
/// answered, the answer takes the buttons' place.
private struct CaptainAskCard: View {
    @EnvironmentObject var model: AppModel
    let line: CaptainLine
    let n: Int
    /// The room above the card: 8 pt, less where the tasks above already
    /// left 6, as the canvas's margins meet.
    let top: CGFloat
    @State private var typing = false
    @State private var draft = ""

    private var answered: Bool { line.state == "answered" || line.answer != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                PathIcon(d: ChatIcon.ask).stroke(answered ? Theme.dim : Theme.ask, size: 16, width: 2)
                Text(head).type(.chip).foregroundStyle(Theme.dim).lineLimit(1)
            }
            Text(verbatim: line.text)
                .type(.body)
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
                .padding(.bottom, answered ? 6 : 12)
            if answered {
                Text(line.answer.map { t("You answered: {answer}", ["answer": $0]) } ?? t("Answered"))
                    .type(.sub)
                    .foregroundStyle(Theme.dim)
            } else {
                FlowLayout(spacing: 8) {
                    ForEach(Array(line.options.prefix(3).enumerated()), id: \.offset) { i, o in
                        Button(o) { model.answer(captainAsk: line, in: n, o) }
                            .buttonStyle(OptionStyle(first: i == 0))
                    }
                    if line.options.isEmpty {
                        Button(t("Answer…")) { typing = true }.buttonStyle(OptionStyle())
                    }
                }
            }
        }
        .askCard(answered ? Theme.faint : Theme.ask)
        .padding(.top, top)
        .padding(.bottom, 8)
        .alert(Text(verbatim: line.text), isPresented: $typing) {
            TextField(t("Your answer"), text: $draft)
            Button(t("Send")) {
                let said = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                if !said.isEmpty { model.answer(captainAsk: line, in: n, said) }
                draft = ""
            }
            Button(t("Cancel"), role: .cancel) { draft = "" }
        }
    }

    /// "review asks".
    private var head: String {
        let name = line.fromLabel ?? line.mateId.flatMap { model.board.mates[$0]?.label }
        return name.map { t("{name} asks", ["name": $0]) } ?? t("A mate asks")
    }
}
