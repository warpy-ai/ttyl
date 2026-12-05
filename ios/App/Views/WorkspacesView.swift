import SwiftUI
import TtylKit

/// The Workspaces tab: mates grouped by workspace. Drag a mate onto another
/// workspace to move it there, as on the Mac.
struct WorkspacesView: View {
    @EnvironmentObject var model: AppModel
    var onPinchIn: () -> Void
    @State private var target: Int?

    var body: some View {
        let groups = model.board.workspaceGroups
        let next = (groups.map(\.workspace.n).max() ?? 0) + 1
        VStack(spacing: 0) {
            Text("Workspaces").font(.system(size: 24, weight: .bold))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20).padding(.top, 12)
            Text("Hold a mate and drag it to another workspace. Pinch in to go back.")
                .font(.system(size: 12.5)).foregroundStyle(Theme.faint)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20).padding(.top, 4)
            ScrollView {
                VStack(spacing: Theme.groupGap) {
                    ForEach(groups) { g in
                        cluster(g.workspace, g.mates)
                    }
                    if next <= 9 {
                        dropZone(n: next) {
                            Text(t("Drop here for a new workspace {n}", ["n": next]))
                                .font(.system(size: 13)).foregroundStyle(Theme.faint)
                                .frame(maxWidth: .infinity, minHeight: 70)
                        }
                    }
                }
                .padding([.horizontal, .top], 16)
                .padding(.bottom, HomeBar.clearance)
            }
        }
        .background(Theme.bg)
        .gesture(MagnifyGesture().onEnded { v in if v.magnification > 1.2 { onPinchIn() } })
    }

    private func cluster(_ w: Workspace, _ mates: [Mate]) -> some View {
        let needs = mates.filter { model.board.priority(of: $0) <= 2 }.count
        return dropZone(n: w.n) {
            VStack(alignment: .leading, spacing: 10) {
                // The ring plays the workspace's story; the title opens its roster and backlog.
                HStack(spacing: 2) {
                    if !mates.isEmpty {
                        let story = model.board.story(of: w.n)
                        let fresh = story.filter(\.new).count
                        Button { model.story = w.n } label: {
                            StoryRing(pages: story, size: 24).frame(width: 36, height: 36).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .padding(.leading, -6)
                        .accessibilityLabel(fresh > 0
                            ? t("{name}: {n} new, play", ["name": WorkspaceStory.title(w.n, model.board), "n": fresh])
                            : t("{name}: nothing new, play", ["name": WorkspaceStory.title(w.n, model.board)]))
                    }
                    Button { model.path.append(.project(w.n)) } label: {
                        HStack(spacing: 6) {
                            Text((w.name ?? "workspace").uppercased()).font(.system(size: 11, weight: .semibold)).tracking(0.8)
                            if needs > 0 {
                                Text(verbatim: "\(needs)").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(Theme.bg)
                                    .padding(.horizontal, 6).background(Theme.ask, in: Capsule())
                            }
                            Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
                        }
                        .foregroundStyle(Theme.dim)
                        .frame(minHeight: 32)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(t("Open project {name}", ["name": WorkspaceStory.title(w.n, model.board)]))
                }
                if mates.isEmpty {
                    Text("Empty").font(.system(size: 13)).foregroundStyle(Theme.faint)
                } else {
                    MiniHoneycomb(mates: mates)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func dropZone<C: View>(n: Int, @ViewBuilder _ content: () -> C) -> some View {
        content()
            .background(target == n ? Theme.running.opacity(0.08) : Theme.surface,
                        in: RoundedRectangle(cornerRadius: 28, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 28, style: .continuous)
                    .stroke(target == n ? Theme.running : Theme.edge,
                            style: StrokeStyle(lineWidth: 1.5, dash: target == n ? [5, 4] : [])))
            .dropDestination(for: String.self) { ids, _ in
                for id in ids { model.move(id, to: n) }
                return !ids.isEmpty
            } isTargeted: { on in
                if on { target = n } else if target == n { target = nil }
            }
    }
}

/// A workspace's mates as a small honeycomb, each one draggable.
struct MiniHoneycomb: View {
    @EnvironmentObject var model: AppModel
    let mates: [Mate]
    private let spacing: Double = 54
    private let size: CGFloat = 46

    var body: some View {
        let cells = Honeycomb.cells(mates.count)
        let pts = cells.map { Honeycomb.point(q: $0.q, r: $0.r, spacing: spacing) }
        let minX = pts.map(\.x).min() ?? 0, maxX = pts.map(\.x).max() ?? 0
        let minY = pts.map(\.y).min() ?? 0, maxY = pts.map(\.y).max() ?? 0
        ZStack(alignment: .topLeading) {
            ForEach(Array(mates.enumerated()), id: \.element.id) { i, m in
                MateBubble(mate: m, state: model.board.bubble(of: m), size: size)
                    .draggable(m.id) {
                        MateBubble(mate: m, state: model.board.bubble(of: m), size: size * 1.15)
                    }
                    .offset(x: CGFloat(pts[i].x - minX), y: CGFloat(pts[i].y - minY))
            }
        }
        .frame(width: CGFloat(maxX - minX) + size, height: CGFloat(maxY - minY) + size, alignment: .topLeading)
        .frame(maxWidth: .infinity)
    }
}
