import SwiftUI
import TtylKit

/// Home (canvas I1): your projects, the pinned ones first, then every other
/// project, each with its mates' latest updates. At the top, the Mac and
/// its connection, which opens Settings, then search, which filters the
/// projects and their updates, and compose, which starts a new project.
/// Tapping a project opens it, an update its mate; holding a project pins
/// or unpins it.
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @FocusState private var composing: Bool
    @State private var expanded = false
    @State private var opening = Self.startsOpening
    @State private var searching = Self.startsSearching != nil
    @State private var search = Self.startsSearching ?? ""
    @FocusState private var searchFocused: Bool
    /// The pinned projects whose updates are all open.
    @State private var unfolded = Self.startsUnfolded
    /// Bumped by the Projects tab: the list goes back to its top.
    let toTop: Int
    /// Opens Settings: the host pill's tap.
    let onHost: () -> Void
    @AppStorage(Prefs.homePinned) private var pins = ""
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let home = model.board.home(pins: Pins.parse(pins))
        let empty = home.pinned.isEmpty && home.all.isEmpty
        NavigationStack(path: $model.path) {
            ZStack(alignment: .bottom) {
                VStack(spacing: 0) {
                    topBar.launchArrival(0)
                    if hasNotices {
                        VStack(spacing: 8) { notices }
                            .padding(.horizontal, 20)
                            .padding(.bottom, 8)
                    }
                    if empty { emptyHome } else { list(home) }
                }
                // The keyboard lifts the composer, not the list.
                .ignoresSafeArea(.keyboard)
                fade
                if composing {
                    // Tapping away puts the keyboard down and keeps the draft.
                    Color.black.opacity(0.35)
                        .ignoresSafeArea()
                        .onTapGesture { composing = false }
                        .transition(.opacity)
                }
                HomeBar(composing: $composing, expanded: $expanded, opening: $opening)
            }
            // The keyboard lifts the composer; while you search, it lifts nothing.
            .ignoresSafeArea(.keyboard, edges: expanded || composing ? [] : .bottom)
            .tabBarRoom()
            .animation(Motion.fade, value: empty)
            .animation(Motion.fade, value: composing)
            .background(Theme.bg.ignoresSafeArea())
            .background(SwipeBack())
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Route.self) { route in
                Group {
                    switch route {
                    // Keyed by the mate, so a route swapped in place (a tap on a
                    // notification, a pick from the roster) opens on that mate.
                    case .mate(let id): MatePager(start: id).id(id)
                    case .review(let id): ReviewView(mateId: id)
                    case .project(let n): ProjectScreen(n: n)
                    case .captain(let n): CaptainScreen(n: n)
                    }
                }
                .tabBarRoom()
            }
        }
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

    /// `-demo -demoUnfold 1` starts with project 1's updates all shown.
    private static var startsUnfolded: Set<Int> {
        #if DEBUG
        return Demo.isOn ? Demo.canvasUnfolded : []
        #else
        return []
        #endif
    }

    /// `-demo -demoNewProject` starts with New project tapped.
    private static var startsOpening: HomeBar.Opening? {
        #if DEBUG
        return Demo.isOn && Demo.canvasNewProject ? .newProject : nil
        #else
        return nil
        #endif
    }

    /// `-demo -demoSearch crew` starts searching for "crew".
    private static var startsSearching: String? {
        #if DEBUG
        return Demo.isOn ? Demo.canvasSearch : nil
        #else
        return nil
        #endif
    }

    // ---- the top bar -------------------------------------------------------------

    /// The Mac in the middle, search and compose at the right, 52 pt
    /// under the status bar; while searching, the search field and Cancel.
    private var topBar: some View {
        HStack(spacing: 4) {
            if searching {
                searchField.transition(.opacity)
            } else {
                Color.clear.frame(maxWidth: .infinity)
                HostPill(onTap: onHost)
                HStack(spacing: 2) {
                    Button(action: openSearch) { icon(PathIcon.search) }
                        .buttonStyle(.plain)
                        .accessibilityLabel(t("Search"))
                    Button { opening = .newProject } label: { icon(PathIcon.compose) }
                        .buttonStyle(.plain)
                        .accessibilityLabel(t("New project"))
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 52)
        .animation(Motion.fade, value: searching)
    }

    private func icon(_ d: String) -> some View {
        PathIcon(d: d)
            .stroke(Theme.text, size: 22)
            .frame(width: 40, height: 40)
            .contentShape(Circle())
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                PathIcon(d: PathIcon.search).stroke(Theme.dim, size: 18)
                TextField(t("Search projects"), text: $search)
                    .font(.step(.body))
                    .focused($searchFocused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    // The field is only in the tree once searching, so focus it as it arrives.
                    .onAppear { DispatchQueue.main.async { searchFocused = true } }
                if !search.isEmpty {
                    Button { search = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.faint)
                            .frame(width: 28, height: 40)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(t("Clear search"))
                }
            }
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .frame(height: 40)
            .background(Theme.surface, in: Capsule())
            .overlay(Capsule().stroke(Theme.edge))
            Button(t("Cancel"), action: closeSearch)
                .font(.step(.chip))
                .foregroundStyle(Theme.text)
                .padding(.horizontal, 8)
                .frame(minHeight: 44)
                .buttonStyle(.plain)
        }
        .padding(.leading, 8)
    }

    private func openSearch() { searching = true }

    private func closeSearch() {
        search = ""
        searchFocused = false
        searching = false
    }

    // ---- the projects ------------------------------------------------------------

    private static let top = "top"

    /// A project as listed, with the update lines under its row.
    private struct Entry: Identifiable {
        let project: HomeProject
        let updates: [Mate]
        var id: Int { project.n }
    }

    private var query: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The projects as shown, each with its updates. While searching, a
    /// project whose name matches keeps them all; otherwise it shows only
    /// the updates that match, and a project with none is left out.
    private func entries(_ list: [HomeProject]) -> [Entry] {
        guard !query.isEmpty else { return list.map { Entry(project: $0, updates: $0.updates) } }
        return list.compactMap { p in
            if WorkspaceStory.title(p.n, model.board).localizedCaseInsensitiveContains(query) {
                return Entry(project: p, updates: p.updates)
            }
            let hits = p.updates.filter(matches)
            return hits.isEmpty ? nil : Entry(project: p, updates: hits)
        }
    }

    private func matches(_ m: Mate) -> Bool {
        [m.label, m.role ?? "", MateLook(m, model.board).words].contains { $0.localizedCaseInsensitiveContains(query) }
    }

    private func list(_ home: HomeProjects) -> some View {
        let pinned = entries(home.pinned)
        let all = entries(home.all)
        // The order the rows blur in when the launch splash opens, top down.
        let first = 2 + cardCount
        return ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(t("Projects"))
                        .type(.large)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.bottom, 12)
                        .id(Self.top)
                        .launchArrival(1)
                    if cardCount > 0 {
                        cards.padding(.bottom, 12)
                    }
                    if !pinned.isEmpty {
                        label(t("Pinned"), top: 10)
                        ForEach(Array(pinned.enumerated()), id: \.element.id) { i, e in
                            block(e).launchArrival(first + i)
                        }
                    }
                    if !all.isEmpty {
                        label(t("All"), top: pinned.isEmpty ? 10 : 18)
                        ForEach(Array(all.enumerated()), id: \.element.id) { i, e in
                            block(e).launchArrival(first + pinned.count + i)
                        }
                    }
                    if pinned.isEmpty && all.isEmpty {
                        Text(t("No projects match"))
                            .type(.body)
                            .foregroundStyle(Theme.dim)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 40)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 40)
                .animation(reduceMotion ? nil : Motion.settle, value: model.board.proposals.map(\.id))
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
            // The list runs on under the tab bar, behind the fade.
            .ignoresSafeArea(.container, edges: .bottom)
            .onChange(of: toTop) {
                withAnimation(reduceMotion ? Motion.fade : Motion.settle) { proxy.scrollTo(Self.top, anchor: .top) }
            }
        }
    }

    private func block(_ e: Entry) -> some View {
        let n = e.id
        let motion = reduceMotion ? Motion.fade : Motion.settle
        return HomeProjectBlock(
            project: e.project, updates: e.updates, showsAll: unfolded.contains(n),
            onMore: { withAnimation(motion) { if unfolded.remove(n) == nil { unfolded.insert(n) } } },
            onPin: { withAnimation(motion) { pins = Pins.toggle(n, in: pins) } },
            onStart: { opening = .newMate(n) })
    }

    private func label(_ title: String, top: CGFloat) -> some View {
        Text(title)
            .type(.section)
            .foregroundStyle(Theme.dim)
            .padding(.top, top)
            .accessibilityAddTraits(.isHeader)
    }

    // ---- what comes before the projects --------------------------------------------

    private var cardCount: Int { (model.briefing == nil ? 0 : 1) + model.board.proposals.count }

    private var hasNotices: Bool { offlineReason != nil || model.versionMismatch != nil }

    private var offlineReason: String? {
        if case .offline(let why?) = model.connection { return why }
        return nil
    }

    /// What happened while you were away and new mates waiting for you.
    private var cards: some View {
        let manyProjects = model.board.workspaceGroups.filter { !$0.mates.isEmpty }.count > 1
        return VStack(alignment: .leading, spacing: 12) {
            if let b = model.briefing {
                BriefingCard(briefing: b, onOpen: { model.path.append(.mate($0.id)) }, onDismiss: {
                    withAnimation(Motion.settle) { model.dismissBriefing() }
                })
                .transition(Motion.slide(.top, reduce: reduceMotion))
            }
            // A new mate proposed for your ask, or by a mate's handoff: it waits for you.
            ForEach(model.board.proposals) { r in
                ProposalCard(route: r, showProject: manyProjects)
                    .transition(Motion.slide(.top, reduce: reduceMotion))
            }
        }
        .launchArrival(1)
    }

    /// Why the Mac is out of reach, and a version that doesn't fit: under
    /// the top bar.
    @ViewBuilder private var notices: some View {
        if let why = offlineReason {
            notice(why, color: Theme.errorText, ground: Theme.error.opacity(0.1))
        }
        if let mismatch = model.versionMismatch {
            notice(mismatch == .updateMac
                   ? t("Update ttyl on your Mac to work with this version of the app.")
                   : t("Update the ttyl app on this iPhone to work with your Mac."),
                   color: Theme.ask, ground: Theme.ask.opacity(0.12))
        }
    }

    private func notice(_ text: String, color: Color, ground: Color) -> some View {
        Text(text)
            .type(.sub)
            .foregroundStyle(color)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(ground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // ---- empty, connecting and the fade -----------------------------------------------

    private var emptyHome: some View {
        VStack(spacing: 12) {
            if model.connection == .connecting && model.board.host.isEmpty {
                Connecting(name: model.pairing?.macName ?? "Mac")
            } else {
                EmptyHome(onStart: { opening = .compose })
            }
        }
        .launchArrival(1)
    }

    /// The list fades out under the tab bar.
    private var fade: some View {
        LinearGradient(stops: [.init(color: Theme.bg.opacity(0), location: 0), .init(color: Theme.bg, location: 0.4)],
                       startPoint: .top, endPoint: .bottom)
            .frame(height: 130)
            .frame(maxHeight: .infinity, alignment: .bottom)
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
    }
}

/// A group's name and how many it holds.
struct SectionLabel: View {
    let title: String
    let count: Int

    var body: some View {
        HStack(spacing: 6) {
            Text(title)
            Text(verbatim: "\(count)")
        }
        .font(.step(.section))
        .foregroundStyle(Theme.dim)
        .padding(.horizontal, 4)
        .padding(.top, 8)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The Mac you're paired with, on a capsule: a dot green when connected,
/// amber connecting, red offline. Tapping it opens Settings.
struct HostPill: View {
    @EnvironmentObject var model: AppModel
    var onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 7) {
                Circle().fill(dot).frame(width: 7, height: 7)
                Text(verbatim: model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host)
                    .font(.step(.chip))
                    .lineLimit(1)
            }
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 12)
            .frame(height: 32)
            .background(Theme.surface, in: Capsule())
            .overlay(Capsule().strokeBorder(Theme.edge))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityLabel(t("Settings, {status}", ["status": status]))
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
                Text(t("While you were away · since {time}", ["time": Theme.clock(briefing.since)]))
                    .font(.step(.section))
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
            .font(.step(.body))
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
            Text("No mates yet").font(.step(.large))
            Text("Start one here and it runs on your Mac. Each mate joins the honeycomb, and the ones that need you go to the top of the list.")
                .font(.step(.body))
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
                .font(.step(.body))
                .foregroundStyle(Theme.dim)
            Spacer()
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }
}
