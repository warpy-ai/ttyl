import SwiftUI
import TtylKit

/// The watch-style honeycomb. Drag to look around; when you let go, the
/// nearest bubble snaps to the middle and becomes the focused mate. Bubbles
/// near the middle are big, the ones at the edges small and faint, and every
/// bubble floats a little on its own loop.
struct HoneycombView: View {
    @EnvironmentObject var model: AppModel
    let mates: [Mate]
    @Binding var focusedId: String?
    var onOpen: (Mate) -> Void
    var onPinchOut: () -> Void = {}

    @State private var drag: CGSize = .zero
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(Prefs.floating) private var floating = true

    private let spacing: CGFloat = 68
    private let base: CGFloat = 60
    private let falloff: Double = 210

    private var focusIndex: Int {
        focusedId.flatMap { id in mates.firstIndex { $0.id == id } } ?? 0
    }

    var body: some View {
        let cells = Honeycomb.cells(mates.count)
        GeometryReader { geo in
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !animate)) { ctx in
                let t = ctx.date.timeIntervalSinceReferenceDate
                ZStack {
                    ForEach(Array(mates.enumerated()), id: \.element.id) { i, m in
                        cell(i, m, cells: cells, size: geo.size, time: t)
                    }
                }
                .frame(width: geo.size.width, height: geo.size.height)
            }
            .contentShape(Rectangle())
            .gesture(dragGesture(cells: cells))
            .simultaneousGesture(
                MagnifyGesture().onEnded { v in
                    if v.magnification < 0.8 { onPinchOut() }
                })
        }
        .clipped()
        .sensoryFeedback(.selection, trigger: focusIndex)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Your mates")
    }

    private var animate: Bool { floating && !reduceMotion }

    private func layout(_ i: Int, cells: [(q: Int, r: Int)]) -> CGPoint {
        let c = cells[i]
        let f = cells[min(focusIndex, cells.count - 1)]
        let p = Honeycomb.point(q: c.q, r: c.r, spacing: Double(spacing))
        let fp = Honeycomb.point(q: f.q, r: f.r, spacing: Double(spacing))
        return CGPoint(x: CGFloat(p.x - fp.x) + drag.width, y: CGFloat(p.y - fp.y) + drag.height)
    }

    @ViewBuilder
    private func cell(_ i: Int, _ m: Mate, cells: [(q: Int, r: Int)], size: CGSize, time: Double) -> some View {
        let at = layout(i, cells: cells)
        let lens = Honeycomb.lens(distance: Double(hypot(at.x, at.y)), falloff: falloff)
        let state = model.board.bubble(of: m)
        let isFocus = i == focusIndex
        let d = base * CGFloat(lens.scale) * (isFocus ? 1.12 : 1)
        let wobble = animate && state.floats
            ? Honeycomb.float(index: i, time: time, amplitude: 1.2 + 1.6 * lens.scale)
            : (dx: 0.0, dy: 0.0)
        let helpers = model.board.helpers(of: m.id)
        ZStack {
            MateBubble(mate: m, state: state, size: d, badge: d > 38)
            ForEach(Array(helpers.prefix(4).enumerated()), id: \.element.id) { j, h in
                let o = Honeycomb.satellite(index: j, radius: Double(d) * 0.62)
                HelperDot(state: model.board.bubble(of: h), size: max(7, d * 0.2))
                    .offset(x: CGFloat(o.dx), y: CGFloat(o.dy))
            }
        }
        .opacity(lens.opacity)
        .position(x: size.width / 2 + at.x + CGFloat(wobble.dx), y: size.height / 2 + at.y + CGFloat(wobble.dy))
        .zIndex(isFocus ? 1 : 0)
        .onTapGesture {
            if isFocus {
                onOpen(m)
            } else {
                withAnimation(.spring(response: 0.4, dampingFraction: 0.82)) { focusedId = m.id }
            }
        }
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Open") { onOpen(m) }
    }

    private func dragGesture(cells: [(q: Int, r: Int)]) -> some Gesture {
        DragGesture(minimumDistance: 4)
            .onChanged { v in drag = v.translation }
            .onEnded { v in
                guard !cells.isEmpty else { drag = .zero; return }
                let f = cells[min(focusIndex, cells.count - 1)]
                let fp = Honeycomb.point(q: f.q, r: f.r, spacing: Double(spacing))
                let tx = fp.x - Double(v.predictedEndTranslation.width)
                let ty = fp.y - Double(v.predictedEndTranslation.height)
                let i = Honeycomb.nearest(to: tx, ty, cells: cells, spacing: Double(spacing)) ?? focusIndex
                // Keep the bubble where the finger left it, then glide it home.
                let np = Honeycomb.point(q: cells[i].q, r: cells[i].r, spacing: Double(spacing))
                let carry = CGSize(width: v.translation.width - CGFloat(fp.x - np.x),
                                   height: v.translation.height - CGFloat(fp.y - np.y))
                var t = Transaction()
                t.disablesAnimations = true
                withTransaction(t) {
                    focusedId = mates[i].id
                    drag = carry
                }
                withAnimation(.spring(response: 0.45, dampingFraction: 0.82)) { drag = .zero }
            }
    }
}
