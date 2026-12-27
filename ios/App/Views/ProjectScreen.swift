import SwiftUI
import TtylKit

/// A project's own screen (canvas I2 frame 2, I3): its mark, name and
/// folder, the Captain on top when Crew is on, its mates and how many tasks
/// each takes at once, and the artifacts they made, newest first; its
/// backlog under them. The large title folds
/// into the bar as the screen scrolls. Pushed from the Captain chat, or a
/// sheet over the workspace's story, which passes `open`.
struct ProjectScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let n: Int
    /// In a sheet: closes it and opens the route underneath. Pushed: nil.
    var open: ((Route) -> Void)?
    /// The large title has scrolled under the bar.
    @State private var folded = false
    @State private var allArtifacts = false
    /// The artifact open full screen, by id.
    @State private var opened: String?
    @State private var showBacklog = false

    /// The newest artifacts shown before "See all".
    static let artifactsShown = 3
    private static let barHeight: CGFloat = 52
    private static let space = "project"

    var body: some View {
        if open != nil {
            // A sheet has no stack of its own to push an artifact on.
            NavigationStack { screen }
                // Over the tab bar, so no room for it.
                .environment(\.tabBarRoom, 0)
        } else {
            screen
        }
    }

    private var screen: some View {
        let board = model.board
        let crew = board.workspaces[n]?.crew == true
        let mates = board.mates(of: n)
        let artifacts = model.projectArtifacts[n] ?? []
        return ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    title(mates)
                    if crew {
                        captainCard(mates)
                            .padding(.horizontal, 12)
                            .padding(.top, 18)
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        if !mates.isEmpty { matesSection(mates) }
                        mateTasksRow
                        if !artifacts.isEmpty { artifactsSection(artifacts) }
                        backlogRow
                    }
                    .padding(.horizontal, 8)
                    .padding(.top, crew ? 16 : 18)
                    .padding(.bottom, 24)
                    #if DEBUG
                    .overlay(alignment: .top) { Color.clear.frame(height: 1).id(Demo.foldMark).padding(.top, 4) }
                    #endif
                }
            }
            #if DEBUG
            // Room to scroll the Captain card away, as the canvas holds it.
            .contentMargins(.bottom, Demo.isOn && Demo.canvasScrolled ? 320 : 0, for: .scrollContent)
            .task(id: artifacts.count) {
                // `-demoProjectScrolled`: as the canvas shows it scrolled (I3
                // frame 1), once the artifacts make the page tall enough.
                guard Demo.isOn && Demo.canvasScrolled && !artifacts.isEmpty else { return }
                try? await Task.sleep(for: .milliseconds(300))
                proxy.scrollTo(Demo.foldMark, anchor: .top)
            }
            #endif
        }
        .safeAreaInset(edge: .top, spacing: 0) { bar }
        // From the bar's top, so the title folds once it is under the bar.
        .coordinateSpace(.named(Self.space))
        .background(Theme.bg.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .navigationDestination(item: $opened) { id in artifactScreen(id, crew: crew).tabBarRoom() }
        .sheet(isPresented: $showBacklog) {
            ProjectBacklog(n: n, open: go)
                .presentationDragIndicator(.visible)
                .presentationBackground(Theme.surface)
        }
        .task {
            await model.loadArtifacts(project: n)
            #if DEBUG
            if Demo.isOn, let id = Demo.takeCanvasArtifact() {
                opened = id
                // `-demoArtifactAsk`: then "Ask about this", as a tap would.
                guard Demo.canvasAsk, let a = model.projectArtifacts[n]?.first(where: { $0.id == id }) else { return }
                try? await Task.sleep(for: .seconds(2))
                ask(about: a)
            }
            #endif
        }
        .task { await model.loadProject(n) }
    }

    // ---- the bar and the large title -------------------------------------------

    private var name: String { WorkspaceStory.title(n, model.board) }

    /// Back on the left, named for the screen it returns to; the project's
    /// name in the middle once the large title has folded into it.
    private var bar: some View {
        ZStack {
            if folded {
                Text(verbatim: name)
                    .type(.nav)
                    .lineLimit(1)
                    .padding(.horizontal, 96)
                    .transition(.opacity)
            }
            HStack(spacing: 0) {
                if open == nil {
                    Button { dismiss() } label: {
                        HStack(spacing: 0) {
                            PathIcon(d: ScreenIcon.back).stroke(Theme.text, size: 22)
                                .frame(width: 34, height: 40)
                            Text(verbatim: backLabel).type(.body).lineLimit(1)
                        }
                        .foregroundStyle(Theme.text)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(verbatim: backLabel))
                }
                Spacer(minLength: 0)
                if open != nil {
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(Theme.dim)
                            .frame(width: Theme.Metric.touch, height: Theme.Metric.touch)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close")
                }
            }
            .padding(.leading, 4)
            .padding(.trailing, 12)
        }
        .frame(height: Self.barHeight)
        .frame(maxWidth: .infinity)
        .background(Theme.bg.ignoresSafeArea(edges: .top))
        .overlay(alignment: .bottom) {
            Rectangle().fill(Theme.edge).frame(height: 1).offset(y: 1).opacity(folded ? 1 : 0)
        }
        .animation(Motion.fade, value: folded)
    }

    /// The screen under this one, as its back button names it.
    private var backLabel: String {
        guard let i = model.path.lastIndex(of: .project(n)), i > 0 else { return t("Projects") }
        switch model.path[i - 1] {
        case .captain: return t("Captain")
        case .mate(let id): return model.board.mates[id]?.label ?? t("Back")
        case .project(let other): return WorkspaceStory.title(other, model.board)
        case .review: return t("Back")
        }
    }

    private func title(_ mates: [Mate]) -> some View {
        let working = mates.filter { model.board.bubble(of: $0) == .working }.count
        let count = mates.count == 1
            ? (working > 0 ? t("1 mate, {w} working", ["w": working]) : t("1 mate"))
            : (working > 0 ? t("{n} mates, {w} working", ["n": mates.count, "w": working]) : t("{n} mates", ["n": mates.count]))
        let folder = model.board.workspaces[n]?.folder.map(shortHomePath)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                ProjectMark(n: n, size: 34, cube: 18)
                // The canvas's one size off the type scale: 28 / 34.
                Text(verbatim: name)
                    .font(Theme.sans(28, .semibold, relativeTo: .largeTitle))
                    .tracking(-0.28)
                    .lineLimit(1)
            }
            .frame(minHeight: 34)
            .onGeometryChange(for: Bool.self) { proxy in
                proxy.frame(in: .named(Self.space)).maxY < Self.barHeight
            } action: { under in
                folded = under
            }
            Text(verbatim: [folder, count].compactMap { $0 }.joined(separator: " · "))
                .type(.sub)
                .foregroundStyle(Theme.dim)
                .lineLimit(1)
        }
        .padding(.horizontal, 20)
        .padding(.top, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    // ---- the Captain ---------------------------------------------------------------

    /// The Captain's card: who works and who waits on you; back to its chat.
    private func captainCard(_ mates: [Mate]) -> some View {
        let board = model.board
        let working = mates.filter { board.bubble(of: $0) == .working }.count
        let asking = mates.filter { board.bubble(of: $0) == .ask }
        let waits: String? = switch asking.count {
        case 0: nil
        case 1: t("{name} waits on you", ["name": asking[0].label])
        default: t("{n} wait on you", ["n": asking.count])
        }
        let doing = working > 0 ? t("{n} working", ["n": Self.spelled(working)]) : nil
        let line: Text = switch (doing, waits) {
        case let (doing?, waits?): Text(verbatim: doing + " · ") + Text(verbatim: waits).foregroundStyle(Theme.ask)
        case let (doing?, nil): Text(verbatim: doing)
        case let (nil, waits?): Text(verbatim: waits).foregroundStyle(Theme.ask)
        case (nil, nil): Text(verbatim: t("Nothing needs you"))
        }
        let dot: Color? = waits != nil ? Theme.ask : working > 0 ? Theme.working : nil
        return Button(action: toCaptain) {
            HStack(spacing: 12) {
                CaptainDisc(size: 36)
                VStack(alignment: .leading, spacing: 0) {
                    Text("Captain").type(.row).fontWeight(.semibold)
                    line.type(.cap).foregroundStyle(Theme.dim).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let dot { Circle().fill(dot).frame(width: 8, height: 8) }
                PathIcon(d: ScreenIcon.forward).stroke(Theme.dim, size: 18)
            }
            .padding(.horizontal, 14)
            .frame(height: 68)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.Metric.cardRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.Metric.cardRadius, style: .continuous).strokeBorder(Theme.edge))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(Text("Opens the Captain chat"))
    }

    /// "Two", as the Captain's card spells a count at the start of its line.
    private static func spelled(_ n: Int) -> String {
        let f = NumberFormatter()
        f.numberStyle = .spellOut
        f.locale = Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")
        let s = f.string(from: n as NSNumber) ?? "\(n)"
        return s.prefix(1).uppercased() + s.dropFirst()
    }

    /// Back to the Captain chat this screen was pushed from, or to it anew.
    private func toCaptain() {
        if let open { return open(.captain(n)) }
        if let i = model.path.lastIndex(of: .project(n)), i > 0, model.path[i - 1] == .captain(n) {
            model.path = Array(model.path.prefix(i))
        } else {
            model.path.append(.captain(n))
        }
    }

    // ---- mates, artifacts, backlog -----------------------------------------------

    private func matesSection(_ mates: [Mate]) -> some View {
        VStack(spacing: 0) {
            ProjectSectionHead(title: t("Mates"), count: mates.count)
            ForEach(mates) { m in
                Button { go(.mate(m.id)) } label: { ProjectMateRow(mate: m) }
                    .buttonStyle(.plain)
            }
        }
    }

    /// How many tasks each mate works on at once. Only with Crew on, which
    /// hands them out, and a Mac that takes it from a phone (its `hello` says).
    @ViewBuilder
    private var mateTasksRow: some View {
        if let w = model.board.workspaces[n], w.crew, model.board.canSetMateTasks, let saved = w.mateTasks {
            let saving = model.mateTasksSaving[n]
            let tasks = saving ?? saved
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 12) {
                    Text("Tasks per mate").type(.row)
                    Spacer(minLength: 0)
                    Picker("Tasks per mate", selection: Binding(get: { tasks }, set: { model.setMateTasks(n, $0) })) {
                        ForEach(1...3, id: \.self) { k in Text(verbatim: "\(k)").tag(k) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .disabled(saving != nil)
                    .frame(width: 144)
                }
                .frame(minHeight: Theme.Metric.touch)
                Text(w.worktrees
                    ? t("With more than one, a busy mate can start another task in an extra worker. Two tasks that change the same files can still conflict.")
                    : t("With more than one, a busy mate can start another task in an extra worker. Worktrees are off here, so the workers edit the same folders at once."))
                    .type(.cap)
                    .foregroundStyle(Theme.dim)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 12)
            .padding(.top, 12)
        }
    }

    private func artifactsSection(_ list: [ArtifactView]) -> some View {
        let shown = allArtifacts ? list : Array(list.prefix(Self.artifactsShown))
        return VStack(alignment: .leading, spacing: 0) {
            ProjectSectionHead(title: t("Artifacts"), count: list.count)
                .padding(.top, 20)
            ForEach(shown, id: \.id) { a in
                Button { opened = a.id } label: { ProjectArtifactRow(artifact: a) }
                    .buttonStyle(.plain)
            }
            if shown.count < list.count {
                Button { withAnimation(Motion.settle) { allArtifacts = true } } label: {
                    Text(verbatim: t("See all {n}", ["n": list.count]))
                        .type(.sub)
                        .foregroundStyle(Theme.dim)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    /// The backlog and the project's other sessions, a sheet away: the
    /// canvas leaves them off this screen.
    @ViewBuilder
    private var backlogRow: some View {
        let p = model.board.project(n)
        if !p.backlog.isEmpty || !p.sessions.isEmpty {
            Button { showBacklog = true } label: {
                HStack(spacing: 6) {
                    Text("Backlog")
                    Spacer(minLength: 0)
                    Text(verbatim: "\(p.backlog.count)")
                    PathIcon(d: ScreenIcon.forward).stroke(Theme.faint, size: 14)
                }
                .type(.section)
                .foregroundStyle(Theme.dim)
                .padding(.horizontal, 12)
                .padding(.top, 20)
                .padding(.bottom, 6)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text("Opens the backlog and the project’s sessions"))
        }
    }

    private func artifactScreen(_ id: String, crew: Bool) -> some View {
        let a = model.projectArtifacts[n]?.first { $0.id == id } ?? model.board.artifacts[id]
        let ref = ArtifactRef(id: id, title: a?.title ?? "", kind: a?.kind ?? .doc, version: a?.latest ?? 1)
        return ArtifactSheet(ref: ref, latest: a?.latest,
                             screen: ArtifactSheet.FullScreen(project: n, ask: crew && a != nil ? { if let a { ask(about: a) } } : nil))
    }

    /// "Ask about this": the artifact goes in the Captain's tray, attached,
    /// and its chat comes back with the keyboard up for the question.
    private func ask(about a: ArtifactView) {
        let tray = model.captainTray(n)
        tray.add(artifact: a)
        tray.wantsFocus = true
        opened = nil
        toCaptain()
    }

    private func go(_ route: Route) {
        if let open { return open(route) }
        // Reached from a mate's header: the mate picked takes that pager's
        // place, so back doesn't walk through every mate you looked at.
        if case .mate = route, model.path.count >= 2, case .mate = model.path[model.path.count - 2] {
            model.path = model.path.dropLast(2) + [route]
        } else {
            model.path.append(route)
        }
    }
}

/// A group's name and how many are in it, on the project screen.
private struct ProjectSectionHead: View {
    let title: String
    let count: Int

    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: title)
            Spacer(minLength: 0)
            Text(verbatim: "\(count)")
        }
        .type(.section)
        .foregroundStyle(Theme.dim)
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A mate on the project screen: its tile, its name, its agent and where it
/// stands or what it does, and a dot while it works or an amber ring while
/// it asks.
private struct ProjectMateRow: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate

    var body: some View {
        let look = MateLook(mate, model.board)
        let (word, color) = Self.state(mate, look)
        let agent = model.agents.agent(of: mate.model).map { $0.label.split(separator: " ").first.map(String.init) ?? $0.label }
        HStack(spacing: 12) {
            MateTile(slot: mate.slot, size: Theme.Metric.mateGlyph)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.Metric.mateGlyph * 0.3, style: .circular))
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: mate.label).type(.row).lineLimit(1)
                Text(verbatim: [agent, word].compactMap { $0 }.joined(separator: " · "))
                    .type(.cap)
                    .foregroundStyle(color)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            switch look.state {
            case .working: Circle().fill(Theme.working).frame(width: 8, height: 8)
            case .ask: Circle().strokeBorder(Theme.ask, lineWidth: 1.6).frame(width: 8, height: 8)
            default: EmptyView()
            }
        }
        .padding(.horizontal, 12)
        .frame(height: Theme.Metric.mateRow)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    /// Its state in a word, or what it works on, and the colour to say it in.
    static func state(_ m: Mate, _ look: MateLook) -> (String, Color) {
        if m.status == .stalled && look.state != .ask && look.state != .error { return (t("stalled"), Theme.dim) }
        switch look.state {
        case .ask: return (t("asks you"), Theme.ask)
        case .error: return (t("crashed"), Theme.errorText)
        case .working:
            let pr = m.prs.first { $0.state == .open }.map { "PR #\($0.number)" }
            return (pr ?? m.statusNote ?? t("working"), Theme.dim)
        case .settled: return (t("idle"), Theme.dim)
        default: return (look.tag, Theme.dim)
        }
    }
}

/// An artifact on the project screen: its kind's tile, its title, and its
/// kind, who made it and when.
private struct ProjectArtifactRow: View {
    @EnvironmentObject var model: AppModel
    let artifact: ArtifactView

    var body: some View {
        HStack(spacing: 12) {
            PathIcon(d: PathIcon.artifacts).stroke(Theme.text.opacity(0.85), size: 17)
                .frame(width: 30, height: 30)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: artifact.title).type(.sub).fontWeight(.medium).lineLimit(1)
                Text(verbatim: [artifact.kind.word, artifact.maker(model.board), Theme.ago(artifact.updatedAt)].joined(separator: " · "))
                    .type(.cap)
                    .foregroundStyle(Theme.dim)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12)
        .frame(height: 52)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// The Captain's mark: its route glyph on a disc, ink on dark and a dark
/// disc on light, as the canvas draws it.
private struct CaptainDisc: View {
    @Environment(\.colorScheme) private var scheme
    var size: CGFloat = 36

    private static let glyph = "M6 4a2 2 0 1 0 0 4 2 2 0 1 0 0-4M6 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4M18 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4M8 6c5 0 4 6 8 6M8 18c5 0 4-6 8-6"

    var body: some View {
        let dark = scheme == .dark
        PathIcon(d: Self.glyph).stroke(dark ? Theme.text : Theme.bg, size: size * 0.64, width: 2.2)
            .frame(width: size, height: size)
            .background(dark ? Theme.raised : Theme.text, in: Circle())
            .accessibilityHidden(true)
    }
}
