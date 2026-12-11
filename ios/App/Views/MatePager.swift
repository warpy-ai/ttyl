import SwiftUI
import TtylKit

/// A mate's conversation among the others in its project. Swipe sideways
/// for the next one, or pick it in the bar under the composer, where `+`
/// starts another. Pinch in to zoom out to the honeycomb of every mate; tap
/// a bubble, or spread two fingers, to zoom back into one.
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
                             onClose: { model.path.removeAll() })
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
                zoom = min(1, max(0.6, v.magnification))
            }
            .onEnded { v in
                guard !overview else { return }
                if v.magnification < 0.85 {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    centered = current
                    overview = true
                }
                withAnimation(reduceMotion ? nil : Motion.comb) { zoom = 1 }
            }
    }

    private func zoomIn(to m: Mate) {
        project = m.workspace
        current = m.id
        overview = false
    }
}

/// The project's mates in a bar under the composer: each as its glyph, with
/// a dot when it asks (amber), crashed (red) or works (blue). Tap one to
/// turn to it; `+` starts another mate in the project.
struct MateSwitcher: View {
    @EnvironmentObject var model: AppModel
    let mates: [Mate]
    let current: String
    var onAdd: () -> Void
    var onPick: (String) -> Void
    @Namespace private var selection

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row
            ScrollView(.horizontal, showsIndicators: false) { row }
        }
        .padding(.horizontal, 12)
        .padding(.top, 2)
        .padding(.bottom, 4)
        .animation(Motion.settle, value: current)
        .sensoryFeedback(.selection, trigger: current)
    }

    private var row: some View {
        HStack(spacing: 0) {
            ForEach(mates) { m in
                let on = m.id == current
                Button { onPick(m.id) } label: {
                    GlyphTile(slot: m.slot, size: 26)
                        .overlay(alignment: .topTrailing) { dot(m).offset(x: 3, y: -3) }
                        .frame(width: 44, height: 38)
                        .background {
                            if on {
                                Capsule().fill(Theme.raised).matchedGeometryEffect(id: "on", in: selection)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: m.label))
                .accessibilityValue(MateBubble.describe(model.board.bubble(of: m)))
                .accessibilityAddTraits(on ? .isSelected : [])
            }
            Button(action: onAdd) {
                Image(systemName: "plus").font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.dim)
                    .frame(width: 44, height: 38)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Add a mate")
        }
        .padding(3)
        .glass(Capsule())
        .fixedSize()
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

/// Zoomed out: every mate in the honeycomb, laid out around the one you
/// came from. It sits in the middle, its project's mates ring it, and the
/// other projects' come after, a project's together. Under the comb, the
/// name and project of the bubble in the middle. × goes home.
struct CombOverview: View {
    @EnvironmentObject var model: AppModel
    /// The mate the pinch zoomed out of.
    let from: String
    @Binding var centerId: String?
    var onOpen: (Mate) -> Void
    var onClose: () -> Void

    private var mates: [Mate] {
        let board = model.board
        let home = board.mates[from]?.workspace
        let ns = board.workspaceGroups.map(\.workspace.n)
        let projects = ns.filter { $0 == home } + ns.filter { $0 != home }
        let all = projects.flatMap { n in board.roster(of: n).filter { $0.workspace == n } }
        return all.filter { $0.id == from } + all.filter { $0.id != from }
    }

    var body: some View {
        let mates = self.mates
        let middle = mates.first { $0.id == centerId } ?? mates.first
        VStack(spacing: 0) {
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
            .padding(.horizontal, 12)
            .padding(.top, 4)
            HoneycombView(mates: mates, centerId: $centerId, onOpen: onOpen,
                          onSpread: { if let middle { onOpen(middle) } },
                          spacing: 100, base: 72, falloff: 260)
                .frame(maxHeight: .infinity)
            caption(middle)
                .padding(.bottom, 28)
        }
        .background(Theme.deep.ignoresSafeArea())
    }

    private func caption(_ m: Mate?) -> some View {
        VStack(spacing: 4) {
            if let m {
                Text(verbatim: m.label).font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Theme.text)
                Text(verbatim: model.board.workspaces[m.workspace]?.name ?? t("workspace {n}", ["n": m.workspace]))
                    .font(.system(size: Theme.Size.callout))
                    .foregroundStyle(Theme.dim)
            }
        }
        .lineLimit(1)
        .frame(height: 48)
        .contentTransition(.opacity)
        .animation(Motion.fade, value: m?.id)
        .accessibilityElement(children: .combine)
    }
}
