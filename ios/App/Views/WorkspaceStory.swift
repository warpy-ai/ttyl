import SwiftUI
import TtylKit

/// A workspace's story, over everything: the newest word of each of its
/// mates, one per screen (TtylKit's `Board.story(of:)`). Tap the right of
/// the screen for the next, the left for the one before; swipe down or
/// tap ✕ to close, swipe up for the roster and backlog. Opened by setting
/// `AppModel.story`.
struct WorkspaceStory: View {
    @EnvironmentObject var model: AppModel
    let n: Int
    /// The pages as the story opened, so they keep their order while you
    /// go through them. Each shows its mate as the board has it now.
    @State private var pages: [StoryPage]
    @State private var index = 0
    @State private var drag: CGFloat = 0
    @State private var showRoster = false
    @State private var reply = ""
    @FocusState private var replying: Bool
    @State private var voice = VoiceRecorder()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(n: Int, pages: [StoryPage]) {
        self.n = n
        _pages = State(initialValue: pages)
    }

    var body: some View {
        // A mate closed while you watch drops out (`prune`), so a page never
        // shows, or opens, a mate that's gone.
        let mate = pages.indices.contains(index) ? model.board.mates[pages[index].id] : nil
        VStack(spacing: 0) {
            progress
            header
            if let mate {
                // One page at a time: the next fades in over the last.
                ZStack {
                    page(mate)
                        .id(mate.id)
                        .transition(.opacity)
                }
                footer(mate)
            } else {
                Text("No mates here yet.")
                    .font(.system(size: Theme.Size.body)).foregroundStyle(Theme.dim)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.bg.ignoresSafeArea())
        .offset(y: drag)
        .scaleEffect(reduceMotion ? 1 : 1 - min(drag, 400) / 4000)
        .gesture(swipe)
        .sensoryFeedback(.selection, trigger: index)
        .sheet(isPresented: $showRoster) {
            ProjectScreen(n: n, open: { route in
                showRoster = false
                go(route)
            })
            .presentationDragIndicator(.visible)
            .presentationBackground(Theme.surface)
        }
        .accessibilityAddTraits(.isModal)
        .onAppear(perform: prune)
        .onChange(of: pages.filter { model.board.mates[$0.id] == nil }.count) { prune() }
    }

    // ---- top: progress and the workspace ------------------------------------

    private var progress: some View {
        HStack(spacing: 4) {
            ForEach(pages.indices, id: \.self) { i in
                Capsule().fill(i <= index ? Theme.text : Theme.text.opacity(0.25)).frame(height: 3)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
        .accessibilityHidden(true)
    }

    private var header: some View {
        let fresh = pages.first?.new == true
        let at: [String: Any] = ["i": index + 1, "n": pages.count]
        return HStack(spacing: 10) {
            WorkspaceMark(mates: model.board.roster(of: n).filter { $0.workspace == n }, size: 32)
            (Text(verbatim: Self.title(n, model.board)).fontWeight(.semibold)
                + Text(verbatim: pages.isEmpty ? "" : " · " + (fresh ? t("{i} of {n} new", at) : t("{i} of {n}", at)))
                .foregroundStyle(Theme.dim))
                .font(.system(size: 15))
                .lineLimit(1)
            Spacer(minLength: 0)
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close")
        }
        .padding(.leading, 14)
        .padding(.trailing, 6)
        .padding(.top, 8)
    }

    // ---- the page ------------------------------------------------------------

    private func page(_ m: Mate) -> some View {
        let look = MateLook(m, model.board)
        let ask = model.board.approvalIncludingHelpers(for: m.id) != nil
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                ZStack {
                    if let mode = look.orb { StoryOrb(mode: mode, color: look.color, size: 168) }
                    MateBubble(mate: m, state: look.state, size: 60, badge: false, hostTag: model.hostTag(of: m))
                }
                .frame(width: 168, height: 168)
                .frame(maxWidth: .infinity)
                .padding(.top, 28)
                HStack(spacing: 8) {
                    Text(verbatim: m.label).font(.system(size: 14, weight: .semibold))
                    Text(verbatim: look.tag)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(look.color)
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .background(Theme.raised, in: Capsule())
                    Text(verbatim: Theme.ago(m.statusSince)).font(.system(size: 14)).foregroundStyle(Theme.dim)
                }
                .padding(.top, 22)
                Text(Self.inline(look.words))
                    .font(.system(size: 22, weight: .medium))
                    .tracking(-0.2)
                    .lineSpacing(4)
                    .lineLimit(8)
                    .padding(.top, 10)
            }
            .allowsHitTesting(false)
            .accessibilityElement(children: .combine)
            .accessibilityAdjustableAction { d in
                switch d {
                case .increment: step(1)
                case .decrement: step(-1)
                @unknown default: break
                }
            }
            // Every mate opens on its conversation; an ask waits there.
            Button { go(.mate(m.id)) } label: {
                Text(verbatim: ask ? t("Review the ask") : t("Open {name}", ["name": m.label]))
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.bg)
                    .padding(.horizontal, 16)
                    .frame(height: 40)
                    .background(Theme.text, in: Capsule())
            }
            .buttonStyle(.plain)
            .padding(.top, 24)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 28)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background {
            // A third of the screen goes back, the rest goes on.
            GeometryReader { g in
                HStack(spacing: 0) {
                    Color.clear.frame(width: g.size.width / 3).contentShape(Rectangle())
                        .onTapGesture { step(-1) }
                    Color.clear.contentShape(Rectangle())
                        .onTapGesture { step(1) }
                }
            }
        }
    }

    // ---- bottom: the roster and a reply ---------------------------------------

    private func footer(_ m: Mate) -> some View {
        VStack(spacing: 12) {
            if !replying {
                Button { showRoster = true } label: {
                    VStack(spacing: 2) {
                        Image(systemName: "chevron.up").font(.system(size: 14, weight: .bold))
                        Text("Roster & backlog").font(.system(size: 13, weight: .medium))
                    }
                    .foregroundStyle(Theme.dim)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if !voice.isIdle {
                // A spoken reply goes the way a typed one does.
                VoiceRow(voice: voice, lead: m, sendLabel: t("Send")) { words in
                    reply = words
                    send(to: m)
                }
                .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).stroke(Theme.edge))
            } else {
            HStack(spacing: 8) {
                TextField(t("Reply to {name}…", ["name": m.label]), text: $reply)
                    .font(.system(size: 16))
                    .focused($replying)
                    .submitLabel(.send)
                    .onSubmit { send(to: m) }
                    .accessibilityLabel(t("Reply to {name}", ["name": m.label]))
                if !reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Button { send(to: m) } label: {
                        Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                            .foregroundStyle(Theme.bg)
                            .frame(width: 36, height: 36)
                            .background(Theme.text, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Send")
                } else {
                    MicButton {
                        replying = false
                        voice.record()
                    }
                }
            }
            .padding(.leading, 18)
            .padding(.trailing, 6)
            .frame(minHeight: 52)
            .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).stroke(Theme.edge))
            }
        }
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: voice.isIdle)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }

    // ---- moving through it -----------------------------------------------------

    /// Next or back. Past the last page the story closes; a tap while
    /// you're replying only puts the keyboard down.
    private func step(_ by: Int) {
        if replying { replying = false; return }
        let next = index + by
        if next >= pages.count { close(); return }
        guard next >= 0 else { return }
        withAnimation(Motion.fade) { index = next }
        reply = ""
    }

    private var swipe: some Gesture {
        DragGesture(minimumDistance: 16)
            .onChanged { v in
                guard abs(v.translation.height) > abs(v.translation.width) else { return }
                drag = max(0, v.translation.height)
            }
            .onEnded { v in
                let vertical = abs(v.translation.height) > abs(v.translation.width)
                if vertical && (v.translation.height > 120 || v.predictedEndTranslation.height > 360) {
                    close()
                    return
                }
                if vertical && v.translation.height < -60 { showRoster = true }
                withAnimation(Motion.settle) { drag = 0 }
            }
    }

    /// Drops the pages of mates that have closed, keeping you on the page
    /// you were on (or the next one); no pages left closes the story.
    private func prune() {
        let gone = { (p: StoryPage) in model.board.mates[p.id] == nil }
        guard pages.contains(where: gone) else { return }
        let before = pages.prefix(index).filter(gone).count
        pages.removeAll(where: gone)
        if pages.isEmpty { close(); return }
        index = min(index - before, pages.count - 1)
    }

    /// HomeView animates the story out.
    private func close() {
        replying = false
        model.story = nil
    }

    /// Closes the story and opens `route` underneath it.
    private func go(_ route: Route) {
        close()
        model.path.append(route)
    }

    private func send(to m: Mate) {
        let text = reply.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        model.send(text, to: m.id)
        model.show(t("Sent to {name}", ["name": m.tag]))
        reply = ""
        replying = false
    }

    // ---- shared with the roster -------------------------------------------------

    /// A workspace by its name; one without a name by its lead's. Never by number.
    static func title(_ n: Int, _ board: Board) -> String {
        board.workspaces[n]?.name ?? board.roster(of: n).first?.label ?? t("Workspace")
    }

    /// A mate's words with their inline Markdown (bold, code, links) drawn.
    static func inline(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(s)
    }
}

/// How a mate shows in its story and in the roster: the word for where it
/// stands, that state's colour, its newest words, and how its orb moves.
struct MateLook {
    let state: BubbleState
    let tag: String
    let color: Color
    let orb: StoryOrb.Mode?
    let words: String

    init(_ m: Mate, _ board: Board) {
        state = board.bubble(of: m)
        let stalled = m.status == .stalled && state != .ask && state != .error
        switch state {
        case _ where stalled:
            (tag, color, orb) = (t("stalled"), Theme.dim, .breathing)
            words = m.statusNote ?? m.lastReply ?? t("Waiting for you")
        case .ask:
            (tag, color, orb) = (t("asks"), Theme.ask, .listening)
            words = board.approvalIncludingHelpers(for: m.id).map(ReviewView.askLine)
                ?? m.helperAsk ?? m.statusNote ?? t("Waiting for you")
        case .error:
            (tag, color, orb) = (t("crashed"), Theme.error, .broken)
            words = m.statusNote ?? t("Stopped unexpectedly")
        case .working:
            (tag, color, orb) = (t("working"), Theme.running, .thinking)
            words = m.waitsForRoom
                ? m.statusNote ?? t("Working…")
                : board.turns[m.id]?.entries.last { $0.kind == .text }?.text ?? m.statusNote ?? t("Working…")
        case .reply:
            (tag, color, orb) = (t("replied"), Theme.text, .breathing)
            words = m.lastReply ?? m.statusNote ?? t("Waiting for you")
        case .held:
            (tag, color, orb) = (t("held"), Theme.dim, nil)
            words = t("Waiting for the usage limit")
        case .offline:
            (tag, color, orb) = (t("offline"), Theme.dim, nil)
            words = MateLook.offline(m)
        case .later:
            (tag, color, orb) = (t("later"), Theme.dim, nil)
            words = m.lastReply ?? m.statusNote ?? t("Nothing needs you")
        case .settled:
            (tag, color, orb) = (t("settled"), Theme.dim, nil)
            words = m.lastReply ?? m.statusNote ?? t("Nothing needs you")
        }
    }

    /// "linux-box offline since 14:02", for a mate whose host is unreachable.
    static func offline(_ m: Mate) -> String {
        t("{host} offline since {time}", ["host": m.host ?? t("Host"), "time": Theme.clock(m.statusSince)])
    }
}

/// A workspace's story ring for the places that open its story: an arc
/// for each new page, or a thin grey ring with nothing new, around a dot.
struct StoryRing: View {
    let pages: [StoryPage]
    var size: CGFloat = 28

    var body: some View {
        let fresh = pages.filter(\.new).count
        let gap = fresh > 1 ? 0.05 : 0
        ZStack {
            if fresh == 0 {
                Circle().stroke(Theme.edge, lineWidth: 1.5)
            }
            ForEach(0..<fresh, id: \.self) { i in
                Circle()
                    .trim(from: Double(i) / Double(fresh) + gap / 2, to: Double(i + 1) / Double(fresh) - gap / 2)
                    .stroke(Theme.text, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            Circle().fill(fresh == 0 ? Theme.faint : Theme.text).frame(width: size * 0.26, height: size * 0.26)
        }
        .padding(1)
        .frame(width: size, height: size)
    }
}

/// A workspace's mark: up to seven of its mates as dots of their tint, laid
/// out like the honeycomb.
struct WorkspaceMark: View {
    let mates: [Mate]
    var size: CGFloat = 32

    var body: some View {
        let cells = Honeycomb.cells(7)
        let dot = size * 0.2
        ZStack {
            Circle().stroke(Theme.edge, lineWidth: 1)
            ForEach(cells.indices, id: \.self) { i in
                let p = Honeycomb.point(q: cells[i].q, r: cells[i].r, spacing: Double(dot) * 1.45)
                Circle()
                    .fill(i < mates.count ? Theme.tint(slot: mates[i].slot) : Theme.edge)
                    .frame(width: dot, height: dot)
                    .offset(x: CGFloat(p.x), y: CGFloat(p.y))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// The desktop's matrix orb behind a mate in its story: a 7×7 grid of dots
/// sized by a field that moves with the mate's state, in that state's
/// colour. Still with Reduce Motion, Low Power Mode, or the honeycomb's
/// animation off; capped at 30 fps.
struct StoryOrb: View {
    enum Mode { case listening, thinking, breathing, broken }
    let mode: Mode
    let color: Color
    var size: CGFloat = 168
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(Prefs.floating) private var animated = true

    var body: some View {
        let still = reduceMotion || !animated || mode == .broken || ProcessInfo.processInfo.isLowPowerModeEnabled
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: still)) { ctx in
            let time = still ? 0 : ctx.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 3600)
            Canvas { g, box in
                let grid = 7, half = 3.0
                let spacing = Double(box.width) * 0.74 / Double(grid - 1)
                let maxR = spacing * 0.6, c = Double(box.width) / 2
                for iy in 0..<grid {
                    for ix in 0..<grid {
                        let nx = (Double(ix) - half) / half, ny = (Double(iy) - half) / half
                        let d = hypot(nx, ny)
                        guard d <= 1.12 else { continue }
                        let r = maxR * exp(-d * d * 1.7) * min(1, max(0, intensity(d, nx, ny, time)))
                        guard r >= 0.25 else { continue }
                        let x = c + (Double(ix) - half) * spacing, y = c + (Double(iy) - half) * spacing
                        g.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)), with: .color(color))
                    }
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private static let blobs: [(r: Double, v: Double, p: Double, sp: Double)] =
        [(0.62, 2.2, 0, 0.42), (0.4, -1.7, 2.1, 0.36), (0.8, 1.15, 4, 0.34)]

    /// How lit the dot at (nx, ny), `d` from the middle, is at time `t`.
    private func intensity(_ d: Double, _ nx: Double, _ ny: Double, _ t: Double) -> Double {
        switch mode {
        case .listening:
            let env = 0.22 + 0.78 * (0.45 + 0.55 * (0.5 + 0.5 * sin(t * 0.62 + 0.4))) * (0.5 + 0.5 * sin(t * 1.9 + 1.1))
            return 0.32 + env * (0.34 + 0.38 * (0.5 + 0.5 * sin(d * 4.2 - t * 3)))
        case .breathing:
            return 0.18 + 0.22 * (0.5 + 0.5 * sin(t * 0.8 + d * 2))
        case .thinking:
            let h = Self.blobs.reduce(0.0) { h, o in
                let a = t * o.v + o.p
                let dx = nx - cos(a) * o.r, dy = ny - sin(a) * o.r
                return h + exp(-(dx * dx + dy * dy) / (o.sp * o.sp))
            }
            return 0.26 + 0.8 * min(1, h)
        case .broken:
            return sin(nx * 9.1 + ny * 5.3) > 0.1 ? 0.95 : 0.25
        }
    }
}
