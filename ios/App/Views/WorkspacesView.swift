import SwiftUI
import TtylKit

/// The Workspaces tab: each workspace as a card of its mates, most urgent
/// first, under its name and what it needs from you. A row opens the mate;
/// the name opens the project on its most recent mate; the ring plays its
/// story. Hold a row and drag it onto another card to move the mate there,
/// as on the Mac.
struct WorkspacesView: View {
    @EnvironmentObject var model: AppModel
    var onPinchIn: () -> Void
    @State private var target: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let groups = model.board.workspaceGroups
        let next = (groups.map(\.workspace.n).max() ?? 0) + 1
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                header(groups)
                ForEach(groups) { g in
                    VStack(spacing: 8) {
                        heading(g)
                        card(g)
                    }
                }
                if next <= 9 {
                    dropZone(n: next) {
                        Text(t("Drop here for a new workspace {n}", ["n": next]))
                            .font(.system(size: Theme.Size.callout)).foregroundStyle(Theme.faint)
                            .frame(maxWidth: .infinity, minHeight: 48)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, HomeBar.clearance)
            .animation(reduceMotion ? nil : Motion.settle, value: groups.map { $0.mates.map(\.id) })
        }
        .scrollIndicators(.hidden)
        .background(Theme.bg)
        .gesture(MagnifyGesture().onEnded { v in if v.magnification > 1.2 { onPinchIn() } })
    }

    // ---- header ------------------------------------------------------------------

    private func header(_ groups: [WorkspaceGroup]) -> some View {
        let host = model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host
        let count = groups.count == 1 ? t("1 workspace") : t("{n} workspaces", ["n": groups.count])
        return HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Circle().fill(dot).frame(width: 7, height: 7)
                    Text(verbatim: "\(host) · \(count)")
                        .font(.system(size: Theme.Size.callout)).foregroundStyle(Theme.dim).lineLimit(1)
                }
                Text("Workspaces").font(.system(size: 28, weight: .bold)).tracking(-0.5)
                    .accessibilityAddTraits(.isHeader)
            }
            Spacer(minLength: 8)
            HiveGlance(mates: Array(groups.flatMap(\.mates)
                .sorted { model.board.priority(of: $0) < model.board.priority(of: $1) }.prefix(7)))
        }
        .padding(.horizontal, 4)
        .padding(.top, 12)
    }

    private var dot: Color {
        switch model.connection {
        case .live: return Theme.ok
        case .connecting: return Theme.ask
        case .offline: return Theme.error
        }
    }

    // ---- a workspace --------------------------------------------------------------

    /// The ring plays the workspace's story; the name opens the project on
    /// its most recent mate (an empty one on its roster); what it needs from
    /// you sits at the far end.
    private func heading(_ g: WorkspaceGroup) -> some View {
        let n = g.workspace.n, title = WorkspaceStory.title(n, model.board)
        return HStack(spacing: 4) {
            if !g.mates.isEmpty {
                let story = model.board.story(of: n)
                let fresh = story.filter(\.new).count
                Button { model.story = n } label: {
                    StoryRing(pages: story, size: 22).frame(width: 32, height: 32).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(fresh > 0
                    ? t("{name}: {n} new, play", ["name": title, "n": fresh])
                    : t("{name}: nothing new, play", ["name": title]))
            }
            Button { model.path.append(model.recentMate(in: n).map(Route.mate) ?? .project(n)) } label: {
                HStack(spacing: 5) {
                    Text(verbatim: title).font(.system(size: Theme.Size.body, weight: .semibold)).lineLimit(1)
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.faint)
                }
                .foregroundStyle(Theme.text)
                .frame(minHeight: 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(t("Open project {name}", ["name": title]))
            Spacer(minLength: 8)
            summary(g.mates).font(.system(size: 12)).lineLimit(1)
        }
        .padding(.horizontal, 4)
    }

    /// "1 ask · 3 mates": asks in amber, crashes in red, then how many.
    private func summary(_ mates: [Mate]) -> Text {
        let asks = mates.filter { model.board.priority(of: $0) == 0 }.count
        let errors = mates.filter { model.board.priority(of: $0) == 1 }.count
        var parts: [(String, Color)] = []
        if asks > 0 { parts.append((asks == 1 ? t("1 ask") : t("{n} asks", ["n": asks]), Theme.ask)) }
        if errors > 0 { parts.append((errors == 1 ? t("1 crash") : t("{n} crashes", ["n": errors]), Theme.errorText)) }
        parts.append((mates.count == 1 ? t("1 mate") : t("{n} mates", ["n": mates.count]), Theme.dim))
        return parts.enumerated().reduce(Text(verbatim: "")) { text, p in
            text + Text(verbatim: p.offset > 0 ? " · " : "").foregroundStyle(Theme.dim)
                + Text(verbatim: p.element.0).foregroundStyle(p.element.1)
        }
    }

    private func card(_ g: WorkspaceGroup) -> some View {
        dropZone(n: g.workspace.n) {
            VStack(spacing: 0) {
                if g.mates.isEmpty {
                    Text("Empty").font(.system(size: Theme.Size.callout)).foregroundStyle(Theme.faint)
                        .frame(maxWidth: .infinity, minHeight: 58)
                }
                ForEach(Array(g.mates.enumerated()), id: \.element.id) { i, m in
                    if i > 0 {
                        Rectangle().fill(Theme.line).frame(height: 1).padding(.leading, 64)
                    }
                    QueueRow(mate: m, inCard: true) { model.path.append(.mate(m.id)) }
                        .draggable(m.id) {
                            StatusCell(mate: m, state: CellState(model.board.bubble(of: m), status: m.status), size: 52)
                        }
                }
            }
        }
    }

    private func dropZone<C: View>(n: Int, @ViewBuilder _ content: () -> C) -> some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        return content()
            .background(target == n ? Theme.running.opacity(0.08) : Theme.surface, in: shape)
            .clipShape(shape)
            .overlay(shape.stroke(target == n ? Theme.running : Theme.edge,
                                  style: StrokeStyle(lineWidth: target == n ? 1.5 : 1, dash: target == n ? [5, 4] : [])))
            .dropDestination(for: String.self) { ids, _ in
                for id in ids { model.move(id, to: n) }
                return !ids.isEmpty
            } isTargeted: { on in
                if on { target = n } else if target == n { target = nil }
            }
    }
}

/// The Mac at a glance, beside the title: its most urgent mates as a small
/// comb of dots, each in its state's colour, with the dithered glow of the
/// big honeycomb (an ask breathes, a working mate's comet circles).
struct HiveGlance: View {
    @EnvironmentObject var model: AppModel
    let mates: [Mate]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let radius: CGFloat = 10
    private let size = CGSize(width: 132, height: 76)

    var body: some View {
        let cells = Honeycomb.cells(mates.count)
        let dots = mates.enumerated().map { i, m -> (at: CGPoint, state: BubbleState, index: Int) in
            let p = Honeycomb.point(q: cells[i].q, r: cells[i].r, spacing: 26)
            return (CGPoint(x: size.width / 2 + p.x, y: size.height / 2 + p.y), model.board.bubble(of: m), i)
        }
        TimelineView(.animation(minimumInterval: 1 / Theme.ditherFPS, paused: reduceMotion)) { ctx in
            let time = reduceMotion ? 0 : ctx.date.timeIntervalSinceReferenceDate
            ZStack {
                Canvas { g, _ in
                    for d in dots {
                        switch d.state {
                        case .ask:
                            let reach = radius * (1.85 + 0.2 * sin(time * 2 * .pi / 1.6))
                            HoneycombView.glow(&g, d.at, radius, reach, Theme.ask, 0.82)
                        case .error: HoneycombView.glow(&g, d.at, radius, radius * 1.7, Theme.error, 0.75)
                        case .reply: HoneycombView.glow(&g, d.at, radius, radius * 1.35, Theme.dim, 0.5)
                        case .working:
                            HoneycombView.arc(&g, d.at, radius, angle: time * 2 * .pi / 1.4 + Double(d.index) * 1.7,
                                              Theme.running, 0.8)
                        case .settled, .later, .held, .offline: break
                        }
                    }
                }
                .layerEffect(ShaderLibrary.dither(.float(2)), maxSampleOffset: CGSize(width: 2, height: 2))
                Canvas { g, _ in
                    for d in dots {
                        let rect = CGRect(x: d.at.x - radius, y: d.at.y - radius, width: radius * 2, height: radius * 2)
                        g.fill(Path(ellipseIn: rect), with: .color(Theme.surface))
                        g.stroke(Path(ellipseIn: rect.insetBy(dx: 0.75, dy: 0.75)),
                                 with: .color(Self.ring(d.state)), lineWidth: 1.5)
                    }
                }
            }
        }
        .frame(width: size.width, height: size.height)
        .accessibilityHidden(true)
    }

    private static func ring(_ s: BubbleState) -> Color {
        switch s {
        case .ask: return Theme.ask
        case .error: return Theme.error
        case .reply: return Theme.text
        case .working: return Theme.running
        case .settled, .later, .held, .offline: return Theme.edge
        }
    }
}
