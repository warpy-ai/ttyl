import SwiftUI
import TtylKit

/// Home: the Mac's name, what happened while you were away, then every mate
/// grouped by project. A project is a section with its name, a line of what
/// its mates are doing, `+` for a new mate there and a chevron that folds it;
/// a row is one mate (its ring, its task and its state) and opens the
/// project's pager on that mate. The bar at the bottom has Settings, a search
/// pill with the needs-you filter, and the composer. Which projects are
/// folded and whether the filter is on stay across launches.
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @FocusState private var composing: Bool
    @State private var expanded = false
    @State private var showSettings = Self.startsInSettings
    @State private var search = ""
    @AppStorage(Prefs.homeNeedsOnly) private var needsOnly = false
    @AppStorage(Prefs.homeFolded) private var folded = ""
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var mates: [Mate] { model.board.byPriority }

    var body: some View {
        NavigationStack(path: $model.path) {
            ZStack(alignment: .bottom) {
                Group {
                    if mates.isEmpty {
                        VStack(spacing: 0) {
                            TopBar(onHost: { showSettings = true })
                                .padding(.horizontal, 16)
                                .launchArrival(0)
                            Group {
                                if model.connection == .connecting && model.board.host.isEmpty {
                                    Connecting(name: model.pairing?.macName ?? "Mac")
                                } else {
                                    EmptyHome(onStart: { expanded = true; composing = true })
                                }
                            }
                            .launchArrival(1)
                        }
                    } else {
                        projects
                    }
                }
                // The keyboard lifts the bar, not the list.
                .ignoresSafeArea(.keyboard)
                if composing {
                    // Tapping away puts the keyboard down and keeps the draft.
                    Color.black.opacity(0.35)
                        .ignoresSafeArea()
                        .onTapGesture { composing = false }
                        .transition(.opacity)
                }
                HomeBar(composing: $composing, expanded: $expanded, search: $search, needsOnly: $needsOnly,
                        onSettings: { showSettings = true })
                    .padding(.bottom, 8)
            }
            .animation(Motion.fade, value: mates.isEmpty)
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

    /// `-demo -demoSettings` starts with Settings open.
    private static var startsInSettings: Bool {
        #if DEBUG
        return Demo.isOn && Demo.opensSettings
        #else
        return false
        #endif
    }

    // ---- the projects ------------------------------------------------------------

    private var foldedSet: Set<Int> { Set(folded.split(separator: ",").compactMap { Int($0) }) }

    private func fold(_ n: Int) {
        var set = foldedSet
        if !set.insert(n).inserted { set.remove(n) }
        folded = set.sorted().map(String.init).joined(separator: ",")
    }

    private var query: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var filtering: Bool { needsOnly || !query.isEmpty }

    /// Whether a mate passes the needs-you filter and the search words.
    private func shown(_ m: Mate, project: String) -> Bool {
        let board = model.board
        if needsOnly && board.priority(of: m) > 2 { return false }
        guard !query.isEmpty else { return true }
        return [m.label, m.role ?? "", m.statusNote ?? "", m.lastReply ?? "", project]
            .contains { $0.localizedCaseInsensitiveContains(query) }
    }

    private var projects: some View {
        let board = model.board
        let all = board.workspaceGroups
        let groups: [(group: WorkspaceGroup, mates: [Mate], name: String)] = all.compactMap { g in
            let name = WorkspaceStory.title(g.workspace.n, board)
            let list = g.mates.filter { shown($0, project: name) }
            // While filtering, a project with nothing to show is left out.
            return filtering && list.isEmpty ? nil : (g, list, name)
        }
        let manyWorkspaces = all.filter { !$0.mates.isEmpty }.count > 1
        // The order the rows blur in when the launch splash opens, top down.
        let header = 1 + (model.briefing == nil ? 0 : 1) + board.proposals.count
        return ScrollView {
            VStack(alignment: .leading, spacing: Theme.groupGap) {
                TopBar(onHost: { showSettings = true })
                    .launchArrival(0)
                if let b = model.briefing {
                    BriefingCard(briefing: b, onOpen: open, onDismiss: {
                        withAnimation(Motion.settle) { model.dismissBriefing() }
                    })
                    .launchArrival(1)
                    .transition(Motion.slide(.top, reduce: reduceMotion))
                }
                // A new mate proposed for your ask, or by a mate's handoff: it waits for you.
                ForEach(board.proposals) { r in
                    ProposalCard(route: r, showProject: manyWorkspaces)
                        .launchArrival(header - 1)
                        .transition(Motion.slide(.top, reduce: reduceMotion))
                }
                if groups.isEmpty {
                    Text(needsOnly && query.isEmpty ? t("Nothing needs you") : t("No mates match"))
                        .font(.system(size: Theme.Size.body))
                        .foregroundStyle(Theme.dim)
                        .frame(maxWidth: .infinity)
                        .padding(.top, 40)
                }
                // Lazy, so a row scrolled away stops its orb's 30 fps canvas.
                LazyVStack(alignment: .leading, spacing: 18) {
                    ForEach(Array(groups.enumerated()), id: \.element.group.id) { i, g in
                        section(g.group, mates: g.mates, name: g.name)
                            .launchArrival(header + i)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, HomeBar.clearance)
            .animation(reduceMotion ? nil : Motion.settle, value: mates.map(\.id))
            .animation(reduceMotion ? nil : Motion.settle, value: board.proposals.map(\.id))
            .animation(reduceMotion ? nil : Motion.settle, value: folded)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .overlay(alignment: .top) {
            // Keeps the scrolled list out from under the status bar.
            Color.clear.frame(height: 0).background(Theme.bg.opacity(0.96), ignoresSafeAreaEdges: .top)
        }
    }

    /// One project: its heading, then its mates unless it is folded. A
    /// filter shows what it matched whatever is folded.
    private func section(_ g: WorkspaceGroup, mates list: [Mate], name: String) -> some View {
        let n = g.workspace.n
        let isFolded = foldedSet.contains(n) && !filtering
        return VStack(alignment: .leading, spacing: 0) {
            heading(n, name: name, mates: g.mates, isFolded: isFolded)
            if !isFolded {
                if list.isEmpty {
                    Text("No mates yet")
                        .font(.system(size: Theme.Size.callout))
                        .foregroundStyle(Theme.faint)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 10)
                }
                ForEach(list) { m in
                    QueueRow(mate: m, onOpen: { open(m) })
                        .transition(Motion.leave(.trailing, reduce: reduceMotion))
                }
            }
        }
    }

    /// The project's name and what its mates are doing; `+` starts a mate
    /// in it and the chevron folds it.
    private func heading(_ n: Int, name: String, mates list: [Mate], isFolded: Bool) -> some View {
        let board = model.board
        let count = HomeCount(list.map { (board.bubble(of: $0), $0.status) })
        return HStack(spacing: 0) {
            Button { fold(n) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: name)
                        .font(.system(size: 17, weight: .semibold))
                        .lineLimit(1)
                    CountSummary.text(count, empty: list.isEmpty)
                        .font(.system(size: Theme.Size.callout))
                        .lineLimit(1)
                    if let folder = board.workspaces[n]?.folder {
                        Text(verbatim: shortHomePath(folder))
                            .font(Theme.mono(11.5))
                            .foregroundStyle(Theme.faint)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, 8)
                .frame(minHeight: 48)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(name)
            .accessibilityValue(isFolded ? t("folded") : t("open"))
            .accessibilityHint(isFolded ? t("Opens the list") : t("Folds the list"))
            Button {
                model.starting = n
                model.story = nil
            } label: {
                Image(systemName: "plus").font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(t("Start a mate in {name}", ["name": name]))
            Button { fold(n) } label: {
                Image(systemName: "chevron.down").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.dim)
                    .rotationEffect(.degrees(isFolded ? -90 : 0))
                    .frame(width: 40, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHidden(true)
        }
        .foregroundStyle(Theme.text)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isHeader)
    }

    /// A mate opens in its project's pager. An ask waits there, at the end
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

/// A project's mates by state in one line: asks in amber and crashes in
/// red, then the quiet ones.
enum CountSummary {
    /// "2 asks · 1 crash · 2 working, 1 stalled, 2 idle". A mate stalled
    /// long enough to need you is in the first part, in ink.
    static func text(_ c: HomeCount, empty: Bool = false) -> Text {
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
        if parts.isEmpty { return Text(verbatim: empty ? t("No mates yet") : t("Nothing needs you")).foregroundStyle(Theme.dim) }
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

/// One mate in a project: its status ring, its name and what it does (what
/// it wants or is doing, in the state's colour), the state in a word and a
/// chevron. Tap opens the project's pager on the mate; hold for the rest.
struct QueueRow: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate
    var onOpen: () -> Void

    var body: some View {
        let bubble = model.board.bubble(of: mate)
        let cell = CellState(bubble, status: mate.status)
        Button(action: onOpen) {
            HStack(spacing: 12) {
                StatusCell(mate: mate, state: cell, size: 40)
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
                Spacer(minLength: 8)
                Text(verbatim: word(bubble, cell))
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(color(cell))
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.faint)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 8)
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

    /// The state in a word, at the row's end.
    private func word(_ bubble: BubbleState, _ cell: CellState) -> String {
        switch cell {
        case .asks: return t("Asking")
        case .error: return t("Crashed")
        case .reply: return t("Replied")
        case .stalled: return t("Stalled")
        case .working: return t("Working")
        case .idle:
            switch bubble {
            case .held: return t("Held")
            case .offline: return t("Offline")
            case .later: return t("Later")
            default: return t("Idle")
            }
        }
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
