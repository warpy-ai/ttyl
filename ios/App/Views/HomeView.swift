import SwiftUI
import TtylKit

/// Home: the workspaces as chips, what happened while you were away, then
/// every mate as a row whose round cell zigzags down the left edge. What
/// needs you comes first, then what's working, then the quiet ones. Nothing
/// is answered here: a mate that waits shows it, and a tap opens the mate.
/// The field in the bar asks a project or starts a mate.
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @State private var tab: HomeTab = .home
    @FocusState private var composing: Bool
    @State private var showSettings = Self.startsInSettings
    @State private var showAllDone = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var mates: [Mate] { model.board.byPriority }

    var body: some View {
        NavigationStack(path: $model.path) {
            ZStack(alignment: .bottom) {
                page(.home) {
                    if mates.isEmpty {
                        VStack(spacing: 0) {
                            TopBar(onHost: { showSettings = true })
                                .launchArrival(0)
                            Group {
                                if model.connection == .connecting && model.board.host.isEmpty {
                                    Connecting(name: model.pairing?.macName ?? "Mac")
                                } else {
                                    EmptyHome(onStart: { composing = true })
                                }
                            }
                            .launchArrival(1)
                        }
                    } else {
                        queue
                    }
                }
                page(.workspaces) {
                    WorkspacesView(onPinchIn: { tab = .home })
                }
                if composing {
                    // Tapping away puts the keyboard down and keeps the draft.
                    Color.black.opacity(0.35)
                        .ignoresSafeArea()
                        .onTapGesture { composing = false }
                        .transition(.opacity)
                }
                HomeBar(tab: $tab, composing: $composing)
                    .padding(.bottom, 8)
            }
            .animation(Motion.fade, value: mates.isEmpty)
            .animation(Motion.fade, value: tab)
            .animation(Motion.fade, value: composing)
            .background(Theme.bg.ignoresSafeArea())
            .background(SwipeBack())
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Route.self) { route in
                switch route {
                // Keyed by the mate, so a route swapped in place (a tap on a
                // notification, a pick from the roster) opens on that mate.
                case .mate(let id): MatePager(start: id).id(id)
                case .review(let id): ReviewView(mateId: id)
                case .project(let n): ProjectScreen(n: n)
                }
            }
        }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .overlay {
            ZStack {
                if let n = model.story {
                    WorkspaceStory(n: n, pages: model.board.story(of: n))
                        .id(n)
                        .transition(Motion.slide(.bottom, reduce: reduceMotion))
                }
            }
            .animation(reduceMotion ? Motion.fade : Motion.settle, value: model.story)
        }
        // Anything that pushes while the story is open (a notification tap)
        // would land under it: close the story so the push shows.
        .onChange(of: model.path) { model.story = nil }
    }

    /// Both pages stay mounted so home keeps its scroll and the comb doesn't
    /// unfold again on the way back.
    private func page<C: View>(_ p: HomeTab, @ViewBuilder _ content: () -> C) -> some View {
        content()
            .opacity(tab == p ? 1 : 0)
            .allowsHitTesting(tab == p)
            .accessibilityHidden(tab != p)
            // The keyboard lifts the bar, not the comb.
            .ignoresSafeArea(.keyboard)
    }

    /// `-demo -demoSettings` starts with Settings open.
    private static var startsInSettings: Bool {
        #if DEBUG
        return Demo.isOn && Demo.opensSettings
        #else
        return false
        #endif
    }

    private var queue: some View {
        let board = model.board
        let needs = mates.filter { board.priority(of: $0) <= 2 }
        let working = mates.filter { board.priority(of: $0) == 3 }
        // Settled, then put off, in byPriority's order.
        let quiet = mates.filter { board.priority(of: $0) >= 4 }
        let manyWorkspaces = Set(mates.map(\.workspace)).count > 1
        let shownQuiet = showAllDone ? quiet : Array(quiet.prefix(4))
        var rows: [ListRow] = []
        for (g, list) in [needs, working, shownQuiet].filter({ !$0.isEmpty }).enumerated() {
            for m in list { rows.append(ListRow(index: rows.count, group: g, mate: m)) }
        }
        // The order the rows blur in when the launch splash opens, top down.
        let header = 2 + (model.briefing == nil ? 0 : 1) + board.proposals.count
        return ScrollView {
            VStack(alignment: .leading, spacing: Theme.groupGap) {
                TopBar(onHost: { showSettings = true })
                    .launchArrival(0)
                WorkspaceChips()
                    .launchArrival(1)
                if let b = model.briefing {
                    BriefingCard(briefing: b, onOpen: open, onDismiss: {
                        withAnimation(Motion.settle) { model.dismissBriefing() }
                    })
                    .launchArrival(2)
                    .transition(Motion.slide(.top, reduce: reduceMotion))
                }
                // A new mate proposed for your ask, or by a mate's handoff: it waits for you.
                ForEach(board.proposals) { r in
                    ProposalCard(route: r, showProject: manyWorkspaces)
                        .launchArrival(header - 1)
                        .transition(Motion.slide(.top, reduce: reduceMotion))
                }
                CountHeader(mates: mates)
                    .launchArrival(header)
                // Lazy, so a row scrolled away stops its orb's 30 fps canvas.
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { row in
                        Group {
                            if row.index > 0 && rows[row.index - 1].group != row.group {
                                Rectangle().fill(Theme.line).frame(height: 1)
                                    .padding(.leading, 80).padding(.trailing, 8).padding(.vertical, 6)
                            }
                            QueueRow(mate: row.mate, zag: row.index % 2 == 1, onOpen: { open(row.mate) })
                                .transition(Motion.leave(.trailing, reduce: reduceMotion))
                        }
                        .launchArrival(header + 1 + row.index)
                    }
                }
                if quiet.count > 4 && !showAllDone {
                    Button(t("Show all {n}", ["n": quiet.count])) {
                        withAnimation { showAllDone = true }
                    }
                    .buttonStyle(ChipStyle())
                    .padding(.leading, 84)
                    .launchArrival(header + 1 + rows.count)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, HomeBar.clearance)
            .animation(reduceMotion ? nil : Motion.settle, value: mates.map(\.id))
            .animation(reduceMotion ? nil : Motion.settle, value: board.proposals.map(\.id))
        }
        .scrollIndicators(.hidden)
        .overlay(alignment: .top) {
            // Keeps the scrolled list out from under the status bar.
            Color.clear.frame(height: 0).background(Theme.bg.opacity(0.96), ignoresSafeAreaEdges: .top)
        }
        // Pinch out for the workspaces.
        .simultaneousGesture(MagnifyGesture().onEnded { v in
            if v.magnification < 0.8 { tab = .workspaces }
        })
    }

    /// A row of the list: its place, for the zigzag and the launch, and its
    /// group (needs you, working, quiet), for the hairline between groups.
    private struct ListRow: Identifiable {
        let index: Int
        let group: Int
        let mate: Mate
        var id: String { mate.id }
    }

    /// Every mate opens on its conversation. An ask waits there, at the end
    /// or in its helper's tab.
    private func open(_ m: Mate) {
        model.path.append(.mate(m.id))
    }
}

// ---- top bar ----------------------------------------------------------------

/// The Mac's name and connection (opens Settings), and the usage ring.
struct TopBar: View {
    @EnvironmentObject var model: AppModel
    var onHost: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Button(action: onHost) {
                    HStack(spacing: 7) {
                        Circle().fill(dot).frame(width: 7, height: 7)
                        Text(verbatim: model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host)
                            .font(.system(size: 13, weight: .medium))
                            .lineLimit(1)
                    }
                    .foregroundStyle(Theme.text)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 32)
                    .background(Theme.surface, in: Capsule())
                    .overlay(Capsule().stroke(Theme.edge))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Settings, {status}", ["status": status]))
                Spacer()
                UsageRing(usage: model.board.usage)
            }
            if case .offline(let why?) = model.connection {
                Text(why)
                    .font(.system(size: Theme.Size.callout))
                    .foregroundStyle(Theme.errorText)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.error.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            if let mismatch = model.versionMismatch {
                Text(mismatch == .updateMac
                     ? t("Update ttyl on your Mac to work with this version of the app.")
                     : t("Update the ttyl app on this iPhone to work with your Mac."))
                    .font(.system(size: Theme.Size.callout))
                    .foregroundStyle(Theme.ask)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.ask.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
        }
        .padding(.top, 4)
    }

    private var dot: Color {
        switch model.connection {
        case .live: return Theme.ok
        case .connecting: return Theme.ask
        case .offline: return Theme.error
        }
    }

    private var status: String {
        switch model.connection {
        case .live: return t("connected")
        case .connecting: return t("connecting")
        case .offline: return t("offline")
        }
    }
}

/// The workspaces as chips, by name only. Each has a story ring with one
/// arc for each of its mates with news (it needs you, works, or has unread
/// messages), in the workspace's colour, or a thin grey ring when nothing
/// is new. A chip opens the project on its most recent mate.
struct WorkspaceChips: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        let groups = model.board.workspaceGroups.filter { !$0.mates.isEmpty }
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(groups) { g in chip(g) }
            }
            .padding(.horizontal, 18)
        }
        .padding(.horizontal, -16)
    }

    private func chip(_ g: WorkspaceGroup) -> some View {
        let w = g.workspace
        let name = w.name ?? t("workspace {n}", ["n": w.n])
        let news = news(g)
        // The ring plays the workspace's story; the name opens the project.
        return HStack(spacing: 0) {
            Button { model.story = w.n } label: {
                ChipRing(arcs: news, color: color(w.n))
                    .padding(.leading, 13)
                    .padding(.trailing, 11)
                    .frame(height: 44)
                    .contentShape(Rectangle())
            }
            .disabled(g.mates.isEmpty)
            .accessibilityLabel(news > 0
                ? t("{name}: {n} new, play", ["name": name, "n": news])
                : t("{name}: nothing new, play", ["name": name]))
            Button { model.path.append(model.recentMate(in: w.n).map(Route.mate) ?? .project(w.n)) } label: {
                HStack(spacing: 6) {
                    Text(verbatim: name).font(.system(size: Theme.Size.body))
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                }
                .padding(.trailing, 12)
                .frame(height: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(t("Open project {name}", ["name": name]))
        }
        .buttonStyle(.plain)
        .foregroundStyle(Theme.text)
        .background(Theme.surface, in: Capsule())
        .overlay(Capsule().stroke(Theme.edge).allowsHitTesting(false))
    }

    /// The workspace's own mates with something to see, as its story has them.
    private func news(_ g: WorkspaceGroup) -> Int {
        g.mates.filter { model.board.priority(of: $0) <= 3 || $0.unread > 0 }.count
    }

    /// A workspace's colour: its lead's tint.
    private func color(_ n: Int) -> Color {
        model.board.roster(of: n).first.map { Theme.tint(slot: $0.slot) } ?? Theme.faint
    }
}

/// A chip's story ring: an arc for each mate with news and a dot in the
/// middle, or a thin grey ring when nothing is new.
private struct ChipRing: View {
    let arcs: Int
    let color: Color

    var body: some View {
        let n = min(arcs, 10)
        // A gap as long as the line is thick, between arcs only.
        let gap = n > 1 ? 0.05 : 0
        ZStack {
            if n == 0 {
                Circle().inset(by: 2).stroke(Theme.faint.opacity(0.5), lineWidth: 1.5)
            } else {
                ForEach(0..<n, id: \.self) { i in
                    Circle().inset(by: 2)
                        .trim(from: Double(i) / Double(n), to: Double(i + 1) / Double(n) - gap)
                        .stroke(color, lineWidth: 2.2)
                }
                .rotationEffect(.degrees(-90))
                Circle().fill(color).frame(width: 6, height: 6)
            }
        }
        .frame(width: 18, height: 18)
        .accessibilityHidden(true)
    }
}

struct UsageRing: View {
    let usage: Usage

    var body: some View {
        if let w = usage.headline, let used = w.used {
            let color: Color = w.status == .limited ? Theme.error : (used >= 70 ? Theme.ask : Theme.dim)
            HStack(spacing: 6) {
                ZStack {
                    Circle().stroke(Theme.edge, lineWidth: 2.5)
                    Circle().trim(from: 0, to: min(1, used / 100))
                        .stroke(color, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 16, height: 16)
                Text(verbatim: "\(Int(used))%").font(Theme.mono(13, .medium)).foregroundStyle(color)
            }
            .frame(minHeight: 44)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(t("Usage {n} percent", ["n": Int(used)]) + (w.resetsAt.map { t(", resets {time}", ["time": Theme.clock($0)]) } ?? ""))
        }
    }
}

// ---- the count and the queue ------------------------------------------------

/// "3 need you", in big numerals, and every mate by state under it: asks in
/// amber and crashes in red, then the quiet ones.
struct CountHeader: View {
    @EnvironmentObject var model: AppModel
    let mates: [Mate]

    var body: some View {
        let count = HomeCount(mates.map { (model.board.bubble(of: $0), $0.status) })
        let needs = count.needs
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                if needs == 0 {
                    Text("Nothing needs you")
                        .font(.system(size: 22, weight: .semibold))
                } else {
                    Text(verbatim: "\(needs)")
                        .font(.system(size: 32, weight: .bold))
                        .contentTransition(.numericText())
                    Text(needs == 1 ? t("needs you") : t("need you"))
                        .font(.system(size: 22, weight: .semibold))
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .tracking(-0.3)
            summary(count)
                .font(.system(size: Theme.Size.callout))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
        .padding(.top, 2)
        .animation(Motion.settle, value: needs)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    /// "2 asks · 1 crash · 2 working, 1 stalled, 2 idle". A mate stalled
    /// long enough to need you is in the first part, in ink.
    private func summary(_ c: HomeCount) -> Text {
        let (asks, replies, errors) = (c.asks, c.replies, c.errors)
        let (working, stalled, idle) = (c.working, c.stalled, c.idle)
        var parts: [(String, Color)] = []
        if asks > 0 { parts.append((asks == 1 ? t("1 ask") : t("{n} asks", ["n": asks]), Theme.ask)) }
        if replies > 0 { parts.append((replies == 1 ? t("1 reply") : t("{n} replies", ["n": replies]), Theme.text)) }
        if errors > 0 { parts.append((errors == 1 ? t("1 crash") : t("{n} crashes", ["n": errors]), Theme.errorText)) }
        if c.stalledNeeds > 0 { parts.append((c.stalledNeeds == 1 ? t("1 stalled") : t("{n} stalled", ["n": c.stalledNeeds]), Theme.text)) }
        var rest: [String] = []
        if working > 0 { rest.append(working == 1 ? t("1 working") : t("{n} working", ["n": working])) }
        if stalled > 0 { rest.append(stalled == 1 ? t("1 stalled") : t("{n} stalled", ["n": stalled])) }
        if idle > 0 { rest.append(idle == 1 ? t("1 idle") : t("{n} idle", ["n": idle])) }
        if !rest.isEmpty { parts.append((rest.joined(separator: ", "), Theme.dim)) }
        return parts.enumerated().reduce(Text(verbatim: "")) { text, p in
            text + Text(verbatim: p.offset > 0 ? " · " : "").foregroundStyle(Theme.dim)
                + Text(verbatim: p.element.0).foregroundStyle(p.element.1)
        }
    }
}

struct SectionLabel: View {
    let title: String
    let count: Int

    var body: some View {
        HStack(spacing: 6) {
            Text(title.uppercased())
            Text(verbatim: "\(count)").font(Theme.mono(11, .medium))
        }
        .font(.system(size: 11, weight: .semibold))
        .tracking(0.8)
        .foregroundStyle(Theme.faint)
        .padding(.horizontal, 4)
        .padding(.top, 8)
        .accessibilityAddTraits(.isHeader)
    }
}

/// One mate in the list: its cell, its name and what it does, what it wants
/// or is doing in the state's colour, and how long it has been at it. Tap
/// opens the mate; hold for the rest.
struct QueueRow: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate
    /// Every other cell sits further in, so the cells zigzag down the edge.
    var zag = false
    /// In a workspace's card: a smaller cell, and the card's own insets.
    var inCard = false
    var onOpen: () -> Void

    var body: some View {
        let bubble = model.board.bubble(of: mate)
        let cell = CellState(bubble, status: mate.status)
        Button(action: onOpen) {
            HStack(spacing: 0) {
                if inCard {
                    StatusCell(mate: mate, state: cell, size: 36).padding(.trailing, 12)
                } else {
                    StatusCell(mate: mate, state: cell)
                        .padding(.leading, zag ? 28 : 2)
                        .frame(width: 84, alignment: .leading)
                }
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(verbatim: mate.label).fontWeight(.semibold).layoutPriority(1)
                        if let role = mate.role, !role.isEmpty {
                            Text(verbatim: role).foregroundStyle(Theme.dim)
                        }
                    }
                    .font(.system(size: Theme.Size.body))
                    .lineLimit(1)
                    Text(verbatim: note(bubble, cell))
                        .font(.system(size: Theme.Size.callout))
                        .foregroundStyle(color(cell))
                        .lineLimit(1)
                    if cell == .error, let step = crashStep {
                        Text(t("Stopped at {step}", ["step": step]))
                            .font(Theme.mono(12))
                            .foregroundStyle(Theme.dim)
                            .lineLimit(1)
                    }
                }
                .opacity(cell == .idle ? 0.55 : 1)
                Spacer(minLength: 10)
                Text(verbatim: since(bubble))
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.dim)
            }
            .padding(.leading, inCard ? 16 : 0)
            .padding(.trailing, inCard ? 14 : 4)
            .padding(.vertical, inCard ? 11 : 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            if mate.status == .running {
                Button("Stop", systemImage: "stop.fill") { model.stop(mate.id) }
            }
            if bubble == .later {
                Button("Bring back", systemImage: "sun.max") { model.bringBack(mate.id) }
            } else {
                Button("Later", systemImage: "moon") { model.later(mate.id) }
            }
            Button("Settle", systemImage: "checkmark") { model.settle(mate.id) }
            Button("Restart", systemImage: "arrow.clockwise") { model.restart(mate.id) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(MateBubble.describe(bubble))
    }

    private func note(_ bubble: BubbleState, _ cell: CellState) -> String {
        switch cell {
        case .asks:
            if let a = model.board.approvalIncludingHelpers(for: mate.id) { return ReviewView.askLine(a) }
            return mate.helperAsk ?? mate.statusNote ?? t("Waiting for you")
        case .error: return mate.statusNote ?? t("Stopped unexpectedly")
        case .reply: return mate.lastReply ?? mate.statusNote ?? t("Waiting for you")
        case .stalled: return mate.statusNote ?? t("No output for {time}", ["time": Theme.ago(mate.statusSince)])
        case .working: return mate.statusNote ?? t("Working…")
        case .idle:
            switch bubble {
            case .held: return t("Waiting for the usage limit")
            case .offline: return MateLook.offline(mate)
            case .later: return mate.lastReply ?? mate.statusNote ?? t("Later")
            default: return mate.lastReply ?? mate.statusNote ?? t("Nothing needs you")
            }
        }
    }

    private func color(_ cell: CellState) -> Color {
        switch cell {
        case .asks: return Theme.ask
        case .error: return Theme.errorText
        case .reply: return Theme.text
        case .stalled: return Theme.text.opacity(0.8)
        case .working, .idle: return Theme.dim
        }
    }

    /// How long it has been at it, or when it comes back.
    private func since(_ bubble: BubbleState) -> String {
        switch bubble {
        case .held:
            let at = mate.queued.first { $0.holdUntil != nil }?.holdUntil
            return at.map { Theme.clock($0) } ?? Theme.ago(mate.statusSince)
        case .later: return mate.laterUntil.map { Theme.clock($0) } ?? Theme.ago(mate.statusSince)
        case .settled: return Theme.ago(mate.settledSince ?? mate.statusSince)
        case .offline: return Theme.ago(mate.statusSince)
        case .ask, .error, .reply, .working: return Theme.ago(mate.statusSince)
        }
    }

    private static let crashWindow: Int64 = 30_000

    private var crashStep: String? {
        guard let turn = model.board.turns[mate.id] else { return nil }
        if let end = turn.endedAt, abs(end - mate.statusSince) > Self.crashWindow { return nil }
        return turn.entries.last { $0.kind == .tool }?.text
    }
}

// ---- briefing ----------------------------------------------------------------

/// What happened while the phone was away, in a sentence: "pin, sprout
/// finished. 1 still working." Each mate's name is in its tint and opens its
/// conversation. × puts the card away until the next absence.
struct BriefingCard: View {
    let briefing: Briefing
    var onOpen: (Mate) -> Void
    var onDismiss: () -> Void

    var body: some View {
        let words = self.words
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(t("While you were away · since {time}", ["time": Theme.clock(briefing.since)]).uppercased())
                    .font(.system(size: 12, weight: .semibold)).tracking(1)
                    .foregroundStyle(Theme.dim)
                Spacer()
                Button(action: onDismiss) {
                    Image(systemName: "xmark").font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.dim)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
            }
            FlowLayout(spacing: 4.5) {
                ForEach(words) { w in
                    if let m = w.mate {
                        Button { onOpen(m) } label: {
                            Text(verbatim: w.text).foregroundStyle(Theme.tint(slot: m.slot)) + Text(verbatim: w.trail)
                        }
                        .buttonStyle(.plain)
                    } else {
                        Text(verbatim: w.text + w.trail)
                    }
                }
            }
            .font(.system(size: Theme.Size.headline))
            .padding(.trailing, 10)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(words.map { $0.text + $0.trail }.joined(separator: " "))
            .accessibilityActions {
                ForEach(words.filter { $0.mate != nil }) { w in
                    Button(t("Open {name}", ["name": w.text])) { if let m = w.mate { onOpen(m) } }
                }
            }
        }
        .padding(EdgeInsets(top: 12, leading: 18, bottom: 16, trailing: 8))
        .card(22)
    }

    /// A word of the sentence, so each name can be its own button. `trail`
    /// is the punctuation after it, in ink.
    private struct Word: Identifiable {
        let id: Int
        let text: String
        var trail = ""
        var mate: Mate?
    }

    private var words: [Word] {
        var out: [Word] = []
        func part(_ template: String, _ mates: [Mate]) {
            for w in BriefingWord.sentence(template, names: mates.map(\.label)) {
                out.append(Word(id: out.count, text: w.text, trail: w.trail, mate: w.name.map { mates[$0] }))
            }
        }
        part(t("{names} asked"), briefing.asked)
        part(t("{names} replied"), briefing.replied)
        part(t("{names} crashed"), briefing.crashed)
        part(t("{names} finished"), briefing.finished)
        if briefing.working > 0 {
            let line = briefing.working == 1 ? t("1 still working") : t("{n} still working", ["n": briefing.working])
            for w in line.split(separator: " ") { out.append(Word(id: out.count, text: String(w))) }
            out[out.count - 1].trail = "."
        }
        return out
    }
}

// ---- empty and connecting ------------------------------------------------------

/// Home before the first mate: one dashed cell to add it.
struct EmptyHome: View {
    var onStart: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            ZStack {
                Button(action: onStart) {
                    Image(systemName: "plus")
                        .font(.system(size: 26, weight: .medium))
                        .foregroundStyle(Theme.text)
                        .frame(width: 76, height: 76)
                        .background(Theme.surface, in: Circle())
                        .overlay(Circle().stroke(Theme.faint, style: StrokeStyle(lineWidth: 1.5, dash: [4, 5])))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Start a mate")
            }
            .frame(height: 300)
            Text("No mates yet").font(.system(size: 24, weight: .semibold))
            Text("Start one here and it runs on your Mac. Each mate joins the honeycomb, and the ones that need you go to the top of the list.")
                .font(.system(size: Theme.Size.body))
                .foregroundStyle(Theme.dim)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            Spacer()
        }
    }
}

/// Reaching the Mac for the first time since launch.
struct Connecting: View {
    let name: String

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            ConnectingDots()
            Text(t("Connecting to {name}", ["name": name]))
                .font(.system(size: Theme.Size.body))
                .foregroundStyle(Theme.dim)
            Spacer()
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }
}
