import SwiftUI
import TtylKit

/// A mate's conversation among the others in its project. Swipe sideways
/// for the next one, or pick it in the bar under the composer, where `+`
/// starts another. Pinch in for project lanes or the honeycomb. Tap a mate
/// or spread two fingers to zoom back into its chat.
struct MatePager: View {
    @EnvironmentObject var model: AppModel
    /// The mate on screen.
    @State private var current: String
    /// The page the pager rests on, as a swipe leaves it.
    @State private var scrolled: String?
    /// The project whose mates are the pages.
    @State private var project: Int?
    @State private var typing = false
    /// How far a pinch has zoomed the page out: 1 at rest.
    @State private var zoom: CGFloat = 1
    /// Two fingers are down. The page's buttons are off until the comb closes,
    /// so a pinch that starts on a card zooms out instead of opening it as the
    /// fingers lift.
    @GestureState private var pinching = false
    @State private var overview = false
    /// The bubble in the middle of the honeycomb.
    @State private var centered: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(start: String) {
        _current = State(initialValue: start)
        #if DEBUG
        if Demo.isOn && CommandLine.arguments.contains("-demoLanes") {
            _overview = State(initialValue: true)
        }
        #endif
        _scrolled = State(initialValue: start)
    }

    /// The project's roster in the Mac's order, so a page keeps its place
    /// while the mates' states change. A mate in no roster (a helper) is
    /// a page of its own.
    private var pages: [Mate] {
        let board = model.board
        guard let m = board.mates[current] else { return [] }
        for n in [project, m.workspace].compactMap({ $0 }) {
            let roster = board.roster(of: n)
            if roster.contains(where: { $0.id == current }) { return roster }
        }
        return [m]
    }

    var body: some View {
        let pages = self.pages
        let away = overview || zoom < 1
        ZStack {
            ScrollViewReader { proxy in
                VStack(spacing: 0) {
                    if pages.isEmpty {
                        // It closed: the screen says so.
                        MateScreen(mateId: current)
                    } else {
                        pager(pages)
                            .disabled(pinching || overview)
                        if !typing {
                            MateSwitcher(mates: pages, current: current, onAdd: add) { id in
                                current = id
                                proxy.scrollTo(id)
                            }
                            .transition(.opacity)
                        }
                    }
                }
                // A lazy pager can't scroll to a page it hasn't laid out, so the
                // reader turns it: on the way in, and back from the honeycomb.
                .onAppear { proxy.scrollTo(current) }
                .onChange(of: overview) { _, on in if !on { proxy.scrollTo(current) } }
            }
            .background(Theme.bg.ignoresSafeArea())
            .clipShape(RoundedRectangle(cornerRadius: away ? 44 : 0, style: .continuous))
            .scaleEffect(overview ? 0.7 : zoom)
            .opacity(overview ? 0 : 1)
            .allowsHitTesting(!overview)
            .simultaneousGesture(pinch)
            if overview {
                CombOverview(from: current, centerId: $centered, onOpen: zoomIn(to:),
                             onClose: { model.path.removeAll() }, onAdd: addIn(_:))
                    .transition(.opacity)
            }
        }
        .background((away ? Theme.deep : Theme.bg).ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .animation(reduceMotion ? Motion.fade : Motion.comb, value: overview)
        .animation(Motion.fade, value: typing)
        .onAppear { if project == nil { project = model.board.mates[current]?.workspace } }
        .onChange(of: scrolled) { _, id in
            if let id, id != current { current = id }
        }
    }

    private func pager(_ pages: [Mate]) -> some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 0) {
                ForEach(pages) { m in
                    MateScreen(mateId: m.id, isCurrent: m.id == current, onTyping: { typing = $0 })
                        .containerRelativeFrame(.horizontal)
                }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: $scrolled)
        .scrollIndicators(.hidden)
        // While you type, a sideways drag would leave the field behind.
        .scrollDisabled(pages.count < 2 || typing)
    }

    /// `+`: home's field opens on a new mate in this project.
    private func add() {
        model.starting = project ?? model.board.mates[current]?.workspace
        model.story = nil
        model.path.removeAll()
    }

    // ---- zooming -----------------------------------------------------------------

    /// The page follows the fingers down; let go past 85% and it zooms out to
    /// the honeycomb, short of it and it springs back.
    private var pinch: some Gesture {
        MagnifyGesture()
            .updating($pinching) { _, on, _ in on = true }
            .onChanged { v in
                guard !reduceMotion, !overview else { return }
                zoom = Pinch.zoom(v.magnification)
            }
            .onEnded { v in
                guard !overview else { return }
                if Pinch.closes(v.magnification) {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    centered = current
                    overview = true
                }
                withAnimation(reduceMotion ? nil : Motion.comb) { zoom = 1 }
            }
    }

    /// The comb's add cell: home's field opens on a new mate in that project.
    private func addIn(_ n: Int) {
        model.starting = n
        model.story = nil
        model.path.removeAll()
    }

    private func zoomIn(to m: Mate) {
        project = m.workspace
        current = m.id
        overview = false
    }
}

/// The project's mates under the composer, on the screen's own background:
/// each as its glyph, with a dot when it asks (amber), crashed (red) or
/// works (blue). Up to five sit in a row. Past five they turn into a wheel
/// you spin sideways, five in view: it snaps to a mate, and the one in the
/// middle is picked and biggest, the others smaller and fainter outward.
/// Tap one to turn to it; `+`, at the end and outside the wheel, starts
/// another mate in the project.
struct MateSwitcher: View {
    @EnvironmentObject var model: AppModel
    let mates: [Mate]
    let current: String
    var onAdd: () -> Void
    var onPick: (String) -> Void
    @Namespace private var selection
    /// The spoke in the middle of the wheel, as it turns.
    @State private var centered: Spoke.Key?
    /// A finger turned the wheel since it last came to rest (iOS 18).
    @State private var touched = false
    /// Until when a turn the pager or a tap drove may still be moving the
    /// wheel (iOS 17, which has no scroll phases to say so).
    @State private var quietUntil: ContinuousClock.Instant?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// A mate's place in the row or on the wheel.
    private static let cell = CGSize(width: 44, height: 38)

    init(mates: [Mate], current: String, onAdd: @escaping () -> Void, onPick: @escaping (String) -> Void) {
        self.mates = mates
        self.current = current
        self.onAdd = onAdd
        self.onPick = onPick
        _centered = State(initialValue: Spoke.Key(mate: current))
    }

    var body: some View {
        HStack(spacing: 0) {
            if MateWheel.spins(mates.count) {
                // As wide as `+`, so the wheel's middle is the screen's.
                Color.clear.frame(width: Self.cell.width, height: Self.cell.height)
                    .accessibilityHidden(true)
                wheel
            } else {
                row
            }
            add
        }
        .padding(.horizontal, 12)
        .padding(.top, 2)
        .padding(.bottom, 4)
    }

    /// Up to five mates side by side, the one on screen on a raised capsule
    /// that slides to the one you pick.
    private var row: some View {
        HStack(spacing: 0) {
            ForEach(mates) { m in
                let on = m.id == current
                Button { onPick(m.id) } label: {
                    GlyphTile(slot: m.slot, size: 26)
                        .overlay(alignment: .topTrailing) { dot(m).offset(x: 3, y: -3) }
                        .frame(width: Self.cell.width, height: Self.cell.height)
                        .background {
                            if on {
                                Capsule().fill(Theme.raised).matchedGeometryEffect(id: "on", in: selection)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .described(m, model.board, on: on)
            }
        }
        .animation(reduceMotion ? nil : Motion.settle, value: current)
        .sensoryFeedback(.selection, trigger: current)
    }

    /// Past five mates: a wheel of them with five in view. It snaps to a
    /// mate, on a raised capsule that stays put while the spokes turn
    /// through it, and each spoke that reaches the middle ticks. When a
    /// finger turned it, it picks the mate it comes to rest on; a turn the
    /// pager or a tap drove never picks. With Reduce Motion the spokes keep
    /// one size, it turns without animating, and only the pick ticks.
    private var wheel: some View {
        let cell = Self.cell
        let flat = reduceMotion
        return ScrollViewReader { reader in
            ScrollView(.horizontal) {
                spokes.scrollTargetLayout()
            }
            .scrollIndicators(.hidden)
            .scrollTargetBehavior(.viewAligned)
            .scrollPosition(id: $centered, anchor: .center)
            .modifier(PicksAtRest(centered: centered, quietUntil: quietUntil, touched: $touched,
                                  pick: pickCentered))
            // Two spokes' room each side, so the first and last can reach the middle.
            .safeAreaPadding(.horizontal, cell.width * CGFloat(MateWheel.visible / 2))
            // The position's first value doesn't turn a new wheel, so the reader
            // does; the row (five mates or fewer) left `centered` behind.
            .onAppear {
                centered = Spoke.Key(mate: current)
                reader.scrollTo(Spoke.Key(mate: current), anchor: .center)
            }
        }
        .frame(width: cell.width * CGFloat(MateWheel.visible), height: cell.height)
        .background { Capsule().fill(Theme.raised).frame(width: cell.width, height: cell.height) }
        // A swipe of the pager turns the wheel to the mate it lands on.
        .onChange(of: current) { _, id in
            guard centered?.mate != id else { return }
            spin(to: id)
        }
        .sensoryFeedback(.selection, trigger: centered) { _, _ in !flat }
        .sensoryFeedback(.selection, trigger: current) { _, _ in flat }
    }

    /// The wheel's spokes: each mate's glyph, full size in the middle and
    /// smaller and fainter the further it turns from it.
    private var spokes: some View {
        let cell = Self.cell
        let flat = reduceMotion
        return HStack(spacing: 0) {
            ForEach(mates.map(Spoke.init)) { spoke in
                let m = spoke.mate
                Button { turn(to: m.id) } label: {
                    GlyphTile(slot: m.slot, size: 30)
                        .overlay(alignment: .topTrailing) { dot(m).offset(x: 3, y: -3) }
                        .frame(width: cell.width, height: cell.height)
                        .contentShape(Capsule())
                        .visualEffect { content, geo in
                            // How many spokes from the wheel's middle, fractional as it turns.
                            let w = max(geo.size.width, 1)
                            let middle = geo.bounds(of: .scrollView)?.midX ?? w / 2
                            let lens = MateWheel.lens(offset: Double((w / 2 - middle) / w))
                            return content.scaleEffect(flat ? 1 : lens.scale).opacity(lens.opacity)
                        }
                }
                .buttonStyle(.plain)
                .described(m, model.board, on: m.id == current)
            }
        }
    }

    /// A tap on a spoke turns it to the middle and opens it.
    private func turn(to id: String) {
        spin(to: id)
        onPick(id)
    }

    /// Turns the wheel to `id` from code, for a pager swipe or a tap. Such a
    /// turn picks nothing on the way or where it stops: the mate is already
    /// picked. On iOS 17 the picks wait out `Motion.settle`'s ~0.6 s.
    private func spin(to id: String) {
        quietUntil = .now + .milliseconds(700)
        withAnimation(reduceMotion ? nil : Motion.settle) { centered = Spoke.Key(mate: id) }
    }

    /// The wheel came to rest after a finger turned it: it picks the mate
    /// in its middle, unless that's the one on screen already.
    private func pickCentered() {
        guard let id = centered?.mate, id != current, mates.contains(where: { $0.id == id }) else { return }
        onPick(id)
    }

    /// When the wheel picks: once it comes to rest after a finger turned it.
    /// iOS 18 says so with scroll phases; a finger held still mid-drag isn't
    /// rest, and a turn from code (`.animating`) never picks. iOS 17 has no
    /// phases, so it picks the middle that holds for 250 ms, once a turn
    /// from code has run out.
    private struct PicksAtRest: ViewModifier {
        let centered: Spoke.Key?
        let quietUntil: ContinuousClock.Instant?
        @Binding var touched: Bool
        let pick: () -> Void

        func body(content: Content) -> some View {
            if #available(iOS 18, *) {
                content.onScrollPhaseChange { _, phase in
                    switch phase {
                    case .idle:
                        if touched { touched = false; pick() }
                    case .animating:
                        break
                    default:
                        // Tracking, interacting or decelerating: a finger turned it.
                        touched = true
                    }
                }
            } else {
                content.task(id: centered) {
                    try? await Task.sleep(for: .milliseconds(250))
                    if let quietUntil { try? await Task.sleep(until: quietUntil, clock: .continuous) }
                    guard !Task.isCancelled else { return }
                    pick()
                }
            }
        }
    }

    /// `+`: another mate in the project. At the end, outside the wheel, so
    /// it stays put however far the wheel turns.
    private var add: some View {
        Button(action: onAdd) {
            Image(systemName: "plus").font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.dim)
                .frame(width: Self.cell.width, height: Self.cell.height)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Add a mate")
    }

    /// A mate on the wheel, under an id of its own type: the pager turns its
    /// pages with `scrollTo(<mate id>)`, which must leave the wheel alone.
    private struct Spoke: Identifiable {
        let mate: Mate
        var id: Key { Key(mate: mate.id) }
        struct Key: Hashable { let mate: String }
    }

    @ViewBuilder
    private func dot(_ m: Mate) -> some View {
        let color: Color? = switch model.board.bubble(of: m) {
        case .ask: Theme.ask
        case .error: Theme.error
        case .working: Theme.running
        default: nil
        }
        if let color {
            Circle().fill(color).frame(width: 8, height: 8)
                .overlay(Circle().stroke(Theme.surface, lineWidth: 1.5))
        }
    }
}

private extension View {
    /// A mate's button in the switcher as VoiceOver reads it: its name, its
    /// state, and whether it's the one on screen.
    func described(_ m: Mate, _ board: Board, on: Bool) -> some View {
        accessibilityLabel(Text(verbatim: m.label))
            .accessibilityValue(MateBubble.describe(board.bubble(of: m)))
            .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// Zoomed out: swipe between projects, tap a mate or spread to reopen the
/// focused chat. The original honeycomb stays available from the header.
struct CombOverview: View {
    @EnvironmentObject var model: AppModel
    /// The mate the pinch zoomed out of.
    let from: String
    @Binding var centerId: String?
    var onOpen: (Mate) -> Void
    var onClose: () -> Void
    var onAdd: (Int) -> Void = { _ in }
    /// The project on screen.
    @State private var page: Int?
    @State private var lanes = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Every project with mates, the one you came from first.
    private var projects: [Int] {
        let board = model.board
        let home = board.mates[from]?.workspace
        let ns = board.workspaceGroups.filter { !$0.mates.isEmpty }.map(\.workspace.n)
        return ns.filter { $0 == home } + ns.filter { $0 != home }
    }

    /// A project's mates, the one you came from first on its own page.
    private func mates(of n: Int) -> [Mate] {
        let all = model.board.roster(of: n).filter { $0.workspace == n }
        return all.filter { $0.id == from } + all.filter { $0.id != from }
    }

    /// The mate in the middle of the page on screen.
    private func middle(_ n: Int) -> Mate? {
        let list = mates(of: n)
        return list.first { $0.id == centerId } ?? list.first
    }

    var body: some View {
        let projects = self.projects
        let shown = page ?? projects.first ?? 1
        VStack(spacing: 0) {
            ZStack {
                HStack {
                    Button(action: onClose) {
                        Image(systemName: "xmark").font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Theme.text)
                            .frame(width: 40, height: 40)
                            .glass(Circle())
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Home")
                    Spacer()
                }
                computer
                HStack {
                    Spacer()
                    Button { lanes.toggle() } label: {
                        Image(systemName: lanes ? "circle.hexagongrid" : "list.bullet")
                            .frame(width: 44, height: 44)
                    }
                    .foregroundStyle(Theme.text)
                    .accessibilityLabel(lanes ? t("Honeycomb") : t("Lanes"))
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 4)
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(projects, id: \.self) { n in
                        Group {
                            if lanes {
                                ProjectLanes(n: n, active: shown == n, focus: middle(n)?.id,
                                             open: onOpen, add: { onAdd(n) })
                                    .simultaneousGesture(MagnifyGesture().onEnded { v in
                                        if Pinch.spreads(v.magnification), let m = middle(n) { onOpen(m) }
                                    })
                            } else {
                                HoneycombView(mates: mates(of: n), centerId: hive(n), onOpen: onOpen,
                                              onSpread: { if let m = middle(n) { onOpen(m) } },
                                              spacing: 100, base: 72, falloff: 260,
                                              pans: false, onAdd: { onAdd(n) })
                            }
                        }
                        .containerRelativeFrame(.horizontal)
                        .id(n)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $page)
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .frame(maxHeight: .infinity)
            dots(projects, shown)
                .padding(.top, lanes ? 8 : 0)
                .padding(.bottom, 10)
            if !lanes {
                caption(middle(shown), project: shown)
                    .padding(.bottom, 28)
            }
        }
        .background(Theme.deep.ignoresSafeArea())
        .onAppear { page = model.board.mates[from]?.workspace ?? projects.first }
        .onChange(of: page) { _, _ in centerId = middle(page ?? shown)?.id }
        .sensoryFeedback(.selection, trigger: page)
    }

    /// The pill with the computer's name, on top.
    private var computer: some View {
        let name = model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host
        return HStack(spacing: 7) {
            Circle().fill(model.connection == .live ? Theme.ok : Theme.faint).frame(width: 7, height: 7)
            Text(verbatim: name).font(.step(.chip)).lineLimit(1)
        }
        .foregroundStyle(Theme.text)
        .padding(.horizontal, 12)
        .frame(minHeight: 32)
        .background(Theme.surface, in: Capsule())
        .overlay(Capsule().stroke(Theme.edge))
        .accessibilityElement(children: .combine)
    }

    /// Each hive keeps its own middle; the one you came from starts on the
    /// mate you came from.
    private func hive(_ n: Int) -> Binding<String?> {
        Binding(get: { centerId.flatMap { id in mates(of: n).contains { $0.id == id } ? id : nil } },
                set: { centerId = $0 })
    }

    private func dots(_ projects: [Int], _ shown: Int) -> some View {
        HStack(spacing: 7) {
            ForEach(projects, id: \.self) { n in
                Circle().fill(n == shown ? Theme.text : Theme.faint.opacity(0.6))
                    .frame(width: 7, height: 7)
            }
        }
        .opacity(projects.count > 1 ? 1 : 0)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(t("Project {n} of {total}", ["n": (projects.firstIndex(of: shown) ?? 0) + 1, "total": projects.count]))
    }

    private func caption(_ m: Mate?, project n: Int) -> some View {
        VStack(spacing: 4) {
            if let m {
                Text(verbatim: m.label).font(.step(.nav))
                    .foregroundStyle(Theme.text)
            }
            Text(verbatim: WorkspaceStory.title(n, model.board))
                .font(.step(.sub))
                .foregroundStyle(Theme.dim)
            if let folder = model.board.workspaces[n]?.folder {
                Text(verbatim: shortHomePath(folder))
                    .font(.step(.code))
                    .foregroundStyle(Theme.faint)
            }
        }
        .lineLimit(1)
        .frame(height: 64)
        .contentTransition(.opacity)
        .animation(Motion.fade, value: m?.id)
        .accessibilityElement(children: .combine)
    }
}
