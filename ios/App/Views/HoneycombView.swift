import SwiftUI
import TtylKit

/// Every mate in a honeycomb, as a watch lays out its apps: the bubble in
/// the middle is full size and the rest shrink and fade toward the edges.
/// Each bubble carries its number, and how it's doing shows as a dithered
/// halo (Dither.metal): amber and breathing for an ask, a turning blue arc
/// while it works, red for a crash, a soft glow for a reply. Drag to look
/// around (the nearest bubble snaps to the middle), tap a bubble to open it,
/// spread two fingers to open the one in the middle.
///
/// With `hub`, it is a project's crew as the Captain sees it (canvas I4):
/// the Captain in the middle and the mates round it, each a cell with its
/// glyph and its name under it. A working mate glows in its own tint with
/// an arc turning round it; one that asks glows amber. Picking a mate
/// (`picked`) dims the rest. One finger drags the crew about as a map
/// (`CombPan`): it opens on the mate that asks, glides on after a flick and
/// stretches past its edges; a crew that fits stays centred.
struct HoneycombView: View {
    @EnvironmentObject var model: AppModel
    let mates: [Mate]
    /// The bubble in the middle; `nil` is the first.
    @Binding var centerId: String?
    var onOpen: (Mate) -> Void
    var onSpread: () -> Void = {}
    var spacing: Double = 64
    var base: CGFloat = 46
    var falloff: Double = 172
    /// Dragging looks around. Off where the comb sits in a pager that slides
    /// sideways to the next project's.
    var pans = true
    /// The first empty cell becomes a `+` that starts a mate.
    var onAdd: (() -> Void)?
    /// The Captain sits in the middle cell and the mates round it.
    var hub = false
    /// The mate whose card is open: the others fade.
    var picked: String?
    /// The Captain's cell was tapped.
    var onHub: () -> Void = {}
    /// The crew was dragged or pinched.
    var onMove: () -> Void = {}

    @State private var drag: CGSize = .zero
    /// How far the crew is panned from the Captain in the middle.
    @State private var pan: CGSize?
    /// The pan when the finger came down.
    @State private var panFrom: CGSize?
    /// The crew has been dragged: a new size keeps its pan instead of opening it again.
    @State private var panned = false
    /// Two fingers are down: the spread to the Captain, not a pan.
    @GestureState private var spreading = false
    /// Off while another screen covers home, so the halos stop drawing.
    @State private var onScreen = true
    @State private var appeared = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Under the launch splash the comb waits to unfold until the moon opens.
    @Environment(\.launchCovered) private var launchCovered
    @AppStorage(Prefs.floating) private var animated = true

    /// The dither cell, in points.
    private let cell = Theme.ditherCell

    /// Only asks and working mates move; with none of them the comb holds still.
    private var animate: Bool {
        animated && !reduceMotion && onScreen && mates.contains {
            let s = model.board.bubble(of: $0)
            return s == .ask || s == .working
        }
    }

    private var centerIndex: Int {
        centerId.flatMap { id in mates.firstIndex { $0.id == id } } ?? 0
    }

    /// The cell mate `i` sits in: after the Captain's with a hub.
    private func slot(_ i: Int) -> Int { hub ? i + 1 : i }

    /// The cell in the middle of the view.
    private var focus: Int { hub ? 0 : centerIndex }

    /// How much of a cell shows: all, or a little with another mate picked.
    private func dim(_ m: Mate) -> Double { picked == nil || picked == m.id ? 1 : 0.45 }

    private struct Placed: Identifiable {
        let mate: Mate
        let index: Int
        let point: CGPoint
        let scale: Double
        let opacity: Double
        let diameter: CGFloat
        let state: BubbleState
        var id: String { mate.id }
    }

    var body: some View {
        let cells = Honeycomb.cells(Self.filled(mates.count + (hub ? 1 : 0) + (onAdd == nil ? 0 : 1)))
        let shown = appeared && !launchCovered
        GeometryReader { geo in
            // Animatable, so the halos and arcs glide with the cells after a flick.
            PanLayer(shift: hub ? (pan ?? .zero) : drag) { shift in
                TimelineView(.animation(minimumInterval: 1 / Theme.ditherFPS, paused: !animate)) { ctx in
                    let time = animate ? ctx.date.timeIntervalSinceReferenceDate : 0
                    let placed = place(cells, in: geo.size, shift)
                    ZStack {
                        if !hub { ghosts(cells, in: geo.size, shift) }
                        halos(placed, time: time, shown: shown)
                        if hub {
                            arcs(placed, time: time, shown: shown)
                            HubCell(point: point(0, cells, in: geo.size, shift), appeared: shown, reduce: reduceMotion,
                                    faded: picked != nil, onTap: onHub)
                        }
                        ForEach(placed) { p in
                            Bubble(p: p, centered: !hub && p.index == centerIndex, spin: spin(p, time),
                                   appeared: shown, reduce: reduceMotion, ring: !hub && !pans && p.index == centerIndex,
                                   crew: hub, onOpen: onOpen)
                        }
                    }
                    .frame(width: geo.size.width, height: geo.size.height)
                }
            }
            .contentShape(Rectangle())
            .gesture(dragGesture(cells), isEnabled: pans && !hub)
            .gesture(panGesture(cells, in: geo.size), isEnabled: hub)
            .simultaneousGesture(MagnifyGesture()
                .updating($spreading) { _, on, _ in on = true }
                .onChanged { _ in if hub { onMove() } }
                .onEnded { v in
                    if Pinch.spreads(v.magnification) { onSpread() }
                })
            .onAppear { if hub, pan == nil { pan = start(cells, in: geo.size) } }
            .onChange(of: geo.size) { _, size in
                guard hub else { return }
                pan = panned ? clamped(pan ?? .zero, cells, in: size) : start(cells, in: size)
            }
        }
        .clipped()
        .sensoryFeedback(.selection, trigger: centerIndex)
        .onAppear {
            onScreen = true
            appeared = true
        }
        .onDisappear { onScreen = false }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Your mates")
    }

    /// Cells up to the end of the last ring, so the comb keeps its shape and
    /// the empty places show as dashed outlines. `n` counts the `+` cell too.
    static func filled(_ n: Int) -> Int {
        var total = 1, ring = 0
        while total < n { ring += 1; total += 6 * ring }
        return max(total, 7)
    }

    // ---- layout ------------------------------------------------------------

    /// Cell `i`'s offset from the middle of the view.
    private func offset(_ i: Int, _ cells: [(q: Int, r: Int)], _ shift: CGSize) -> CGPoint {
        let c = cells[i], f = cells[min(focus, cells.count - 1)]
        let p = Honeycomb.point(q: c.q, r: c.r, spacing: spacing)
        let fp = Honeycomb.point(q: f.q, r: f.r, spacing: spacing)
        return CGPoint(x: CGFloat(p.x - fp.x) + shift.width, y: CGFloat(p.y - fp.y) + shift.height)
    }

    private func point(_ cell: Int, _ cells: [(q: Int, r: Int)], in size: CGSize, _ shift: CGSize) -> CGPoint {
        let at = offset(cell, cells, shift)
        return CGPoint(x: size.width / 2 + at.x, y: size.height / 2 + at.y)
    }

    private func place(_ cells: [(q: Int, r: Int)], in size: CGSize, _ shift: CGSize) -> [Placed] {
        mates.enumerated().map { i, m in
            let at = offset(slot(i), cells, shift)
            let lens = Honeycomb.lens(distance: Double(hypot(at.x, at.y)), falloff: falloff)
            return Placed(
                mate: m, index: slot(i),
                point: CGPoint(x: size.width / 2 + at.x, y: size.height / 2 + at.y),
                scale: lens.scale, opacity: lens.opacity * dim(m),
                diameter: base * CGFloat(lens.scale) * (!hub && i == centerIndex ? 1.1 : 1),
                state: model.board.bubble(of: m))
        }
    }

    // ---- drawing -----------------------------------------------------------

    private func ghosts(_ cells: [(q: Int, r: Int)], in size: CGSize, _ shift: CGSize) -> some View {
        ForEach(mates.count..<cells.count, id: \.self) { i in
            let at = offset(i, cells, shift)
            let lens = Honeycomb.lens(distance: Double(hypot(at.x, at.y)), falloff: falloff)
            let d = base * CGFloat(lens.scale) * 0.82
            let ghost = Circle()
                .stroke(Theme.edge, style: StrokeStyle(lineWidth: 1.2, dash: [3, 4]))
                .frame(width: d, height: d)
            if i == mates.count, let onAdd {
                Button(action: onAdd) {
                    ghost.overlay(Image(systemName: "plus").font(.system(size: max(10, d * 0.32), weight: .medium))
                        .foregroundStyle(Theme.dim))
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .opacity(lens.opacity)
                .position(x: size.width / 2 + at.x, y: size.height / 2 + at.y)
                .accessibilityLabel(t("Start a mate"))
            } else {
                ghost
                    .opacity(lens.opacity)
                    .position(x: size.width / 2 + at.x, y: size.height / 2 + at.y)
                    .accessibilityHidden(true)
            }
        }
    }

    /// Soft glows, turned into dither cells by the shader.
    private func halos(_ placed: [Placed], time: Double, shown: Bool) -> some View {
        let ringAfterLast = Honeycomb.ring(max(placed.count - 1, 0)) + 1
        return Canvas { ctx, _ in
            for p in placed {
                let r = p.diameter / 2
                // The crew's: a working mate in its own tint, an ask amber, as the canvas draws them.
                if hub, p.state == .working || p.state == .ask {
                    let ask = p.state == .ask
                    let reach = r * (ask ? 1.6 + 0.1 * sin(time * 2 * .pi / 1.6) : 1.6)
                    Self.tintGlow(&ctx, p.point, r * 0.98, reach, ask ? Theme.ask : Theme.tint(slot: p.mate.slot),
                                  (ask ? 0.6 : 1) * (p.opacity < 1 ? 0.35 : 1))
                    continue
                }
                switch p.state {
                case .ask:
                    let reach = r * (1.85 + 0.2 * sin(time * 2 * .pi / 1.6))
                    Self.glow(&ctx, p.point, r, reach, Theme.ask, 0.82 * p.opacity)
                case .error:
                    Self.glow(&ctx, p.point, r, r * 1.7, Theme.error, 0.75 * p.opacity)
                case .reply:
                    Self.glow(&ctx, p.point, r, r * 1.35, Theme.dim, 0.5 * p.opacity)
                case .working:
                    Self.arc(&ctx, p.point, r, angle: spin(p, time), Theme.running, 0.8 * p.opacity)
                case .settled, .later, .held, .offline:
                    break
                }
            }
        }
        .layerEffect(ShaderLibrary.dither(.float(cell)),
                     maxSampleOffset: CGSize(width: CGFloat(cell), height: CGFloat(cell)))
        // 0.001, not 0, so the dither shader is built in home's first draw:
        // built mid-unfold, it stalled the comb for about 140 ms.
        .opacity(shown ? 1 : 0.001)
        .animation(Motion.unfold(ring: ringAfterLast, reduce: reduceMotion), value: shown)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    /// The crew's glow: full at the cell's edge, falling off as the
    /// canvas's `(1 - x)^1.6` to nothing at `reach`.
    static func tintGlow(_ ctx: inout GraphicsContext, _ c: CGPoint, _ r: CGFloat, _ reach: CGFloat, _ color: Color, _ amp: Double) {
        let k = Double(r / reach)
        let falloff = stride(from: 0.0, through: 1.0, by: 0.125).map { (x: Double) -> Gradient.Stop in
            Gradient.Stop(color: color.opacity(amp * pow(1 - x, 1.6)), location: k + (1 - k) * x)
        }
        let rect = CGRect(x: c.x - reach, y: c.y - reach, width: reach * 2, height: reach * 2)
        ctx.fill(Path(ellipseIn: rect), with: .radialGradient(
            Gradient(stops: [.init(color: color.opacity(0), location: 0), .init(color: color.opacity(0), location: k * 0.99)] + falloff),
            center: c, startRadius: 0, endRadius: reach))
    }

    /// The arc that turns round a working mate of the crew, in its tint:
    /// a sixth of a ring just outside the cell, crisp over the dither.
    private func arcs(_ placed: [Placed], time: Double, shown: Bool) -> some View {
        Canvas { ctx, _ in
            for p in placed where p.state == .working {
                let start = Double(p.index) * 50 * .pi / 180 + spin(p, time)
                var arc = Path()
                arc.addArc(center: p.point, radius: p.diameter / 2 + 3, startAngle: .radians(start),
                           endAngle: .radians(start + 40 / Double(p.diameter / 2 + 3)), clockwise: false)
                ctx.stroke(arc, with: .color(Theme.tint(slot: p.mate.slot).opacity(p.opacity)),
                           style: StrokeStyle(lineWidth: 2, lineCap: .round))
            }
        }
        .opacity(shown ? 1 : 0)
        .animation(Motion.unfold(ring: 1, reduce: reduceMotion), value: shown)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    static func glow(_ ctx: inout GraphicsContext, _ c: CGPoint, _ r: CGFloat, _ reach: CGFloat, _ color: Color, _ amp: Double) {
        let k = r / reach
        let rect = CGRect(x: c.x - reach, y: c.y - reach, width: reach * 2, height: reach * 2)
        ctx.fill(Path(ellipseIn: rect), with: .radialGradient(
            Gradient(stops: [
                .init(color: color.opacity(amp), location: 0),
                .init(color: color.opacity(amp), location: k),
                .init(color: color.opacity(amp * 0.22), location: k + (1 - k) * 0.45),
                .init(color: color.opacity(0), location: 1),
            ]),
            center: c, startRadius: 0, endRadius: reach))
    }

    /// A comet that circles a working mate: a run of short arcs, brightest
    /// at the head, fading over the last third of a turn.
    static func arc(_ ctx: inout GraphicsContext, _ c: CGPoint, _ r: CGFloat, angle: Double, _ color: Color, _ amp: Double) {
        let segments = 14
        let span = 2 * Double.pi / 3
        for k in 0..<segments {
            let f = Double(k + 1) / Double(segments)
            let end = angle - span * Double(segments - k - 1) / Double(segments)
            var seg = Path()
            seg.addArc(center: c, radius: r * 1.3, startAngle: .radians(end - span / Double(segments)),
                       endAngle: .radians(end), clockwise: false)
            ctx.stroke(seg, with: .color(color.opacity(amp * f * f)), lineWidth: r * 0.3)
        }
    }

    private func spin(_ p: Placed, _ time: Double) -> Double {
        time * 2 * .pi / 1.4 + Double(p.index) * 1.7
    }

    private struct Bubble: View {
        @EnvironmentObject var model: AppModel
        let p: Placed
        let centered: Bool
        let spin: Double
        let appeared: Bool
        let reduce: Bool
        /// The centred mate wears a white ring when the comb is fixed in place (`pans` off).
        var ring = false
        /// The crew's cell (I4) in place of the bubble.
        var crew = false
        var onOpen: (Mate) -> Void
        @State private var shakes = 0

        var body: some View {
            Group {
                if crew { CrewCell(mate: p.mate, state: p.state, size: p.diameter, opacity: p.opacity) } else { bubble }
            }
            .scaleEffect(Motion.unfoldScale(appeared, reduce: reduce))
            .opacity(appeared ? 1 : 0)
            .animation(Motion.unfold(ring: Honeycomb.ring(p.index), reduce: reduce), value: appeared)
            .keyframeAnimator(initialValue: CGFloat(0), trigger: shakes) { content, x in
                content.offset(x: x)
            } keyframes: { _ in
                Motion.shake(reduce: reduce)
            }
            .position(p.point)
            .zIndex(centered ? 1 : 0)
            .onChange(of: p.state == .error) { _, crashed in
                if crashed { shakes += 1 }
            }
            .onTapGesture { onOpen(p.mate) }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: crew ? "\(p.mate.label), \(MateBubble.describe(p.state))"
                                                    : "#\(p.mate.number) \(p.mate.name ?? ""), \(MateBubble.describe(p.state))"))
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { onOpen(p.mate) }
        }

        private var bubble: some View {
            let helpers = model.board.helpers(of: p.mate.id)
            return ZStack {
                // Opaque underneath, so a faded bubble never shows the dither through it.
                Circle().fill(Theme.bg)
                ZStack {
                    MateBubble(mate: p.mate, state: p.state, size: p.diameter, badge: false, spin: spin,
                               hostTag: model.hostTag(of: p.mate))
                    ForEach(Array(helpers.prefix(4).enumerated()), id: \.element.id) { j, h in
                        let o = Honeycomb.satellite(index: j, radius: Double(p.diameter) * 0.62)
                        HelperDot(state: model.board.bubble(of: h), size: max(7, p.diameter * 0.2))
                            .offset(x: CGFloat(o.dx), y: CGFloat(o.dy))
                    }
                }
                .opacity(p.opacity)
            }
            .frame(width: p.diameter, height: p.diameter)
            .overlay {
                if ring { Circle().stroke(Color.white, lineWidth: 2).padding(-4) }
            }
            .overlay(alignment: .top) {
                if p.scale > 0.6 {
                    // On a plate of the background, so it reads over the dither.
                    Text(verbatim: "#\(p.mate.number)")
                        .font(Theme.mono(9 + 3 * p.scale, .medium))
                        .foregroundStyle(centered ? Theme.text : Theme.dim)
                        .padding(.horizontal, 4)
                        .background(Theme.bg, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                        .fixedSize()
                        .offset(y: p.diameter + 3)
                        .opacity(p.opacity)
                }
            }
        }
    }

    /// A crew mate's cell (I4): its glyph on the surface in a ring of the
    /// edge, its name under it on a plate of the ground, dim while it idles.
    private struct CrewCell: View {
        let mate: Mate
        let state: BubbleState
        let size: CGFloat
        let opacity: Double

        var body: some View {
            CrewDisc(size: size) { MateTile(slot: mate.slot, size: (size * 0.62).rounded(.down)) }
                .overlay(alignment: .top) {
                    CrewName(text: mate.label, quiet: state != .working && state != .ask && state != .error)
                        .offset(y: size + 6)
                }
                .opacity(opacity)
        }
    }

    /// The Captain's cell in the middle of the crew; a tap goes back to its chat.
    private struct HubCell: View {
        let point: CGPoint
        let appeared: Bool
        let reduce: Bool
        let faded: Bool
        let onTap: () -> Void

        var body: some View {
            CrewDisc(size: 72) { CaptainGlyph(size: 44, disc: Theme.edge) }
                .overlay(alignment: .top) { CrewName(text: t("Captain").lowercased(), quiet: true).offset(y: 78) }
                .opacity(faded ? 0.45 : 1)
                .scaleEffect(Motion.unfoldScale(appeared, reduce: reduce))
                .opacity(appeared ? 1 : 0)
                .animation(Motion.unfold(ring: 0, reduce: reduce), value: appeared)
                .position(point)
                .onTapGesture(perform: onTap)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(t("Captain")))
                .accessibilityHint(Text(t("Back to the Captain")))
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { onTap() }
        }
    }

    // ---- gestures ----------------------------------------------------------

    /// The pans the crew can take in a view `size`: its cells (the
    /// Captain's and the mates'), with room for a cell and its name round them.
    private func bounds(_ cells: [(q: Int, r: Int)], in size: CGSize) -> (x: ClosedRange<Double>, y: ClosedRange<Double>) {
        let e = CombPan.extent(Array(cells.prefix(mates.count + 1)), spacing: spacing, margin: Double(base) / 2 + 36)
        return (CombPan.range(e.x, view: size.width), CombPan.range(e.y, view: size.height))
    }

    private func clamped(_ p: CGSize, _ cells: [(q: Int, r: Int)], in size: CGSize) -> CGSize {
        let b = bounds(cells, in: size)
        return CGSize(width: CombPan.clamp(p.width, b.x), height: CombPan.clamp(p.height, b.y))
    }

    /// Where the crew opens: on the first mate that asks, else on the Captain.
    private func start(_ cells: [(q: Int, r: Int)], in size: CGSize) -> CGSize {
        guard let i = mates.firstIndex(where: { model.board.bubble(of: $0) == .ask }) else {
            return clamped(.zero, cells, in: size)
        }
        let c = cells[slot(i)], p = Honeycomb.point(q: c.q, r: c.r, spacing: spacing)
        return clamped(CGSize(width: -p.x, height: -p.y), cells, in: size)
    }

    /// One finger pans the crew; a flick glides on and settles inside its bounds.
    private func panGesture(_ cells: [(q: Int, r: Int)], in size: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 6)
            .onChanged { v in
                guard !spreading else { return }
                let from = panFrom ?? pan ?? .zero
                if panFrom == nil {
                    panFrom = from
                    panned = true
                    onMove()
                }
                let b = bounds(cells, in: size)
                pan = CGSize(width: CombPan.rubber(from.width + v.translation.width, b.x, view: size.width),
                             height: CombPan.rubber(from.height + v.translation.height, b.y, view: size.height))
            }
            .onEnded { v in
                guard let from = panFrom else { return }
                panFrom = nil
                let to = clamped(CGSize(width: from.width + v.predictedEndTranslation.width,
                                        height: from.height + v.predictedEndTranslation.height), cells, in: size)
                withAnimation(reduceMotion ? Motion.fade : Motion.comb) { pan = to }
            }
    }

    private func dragGesture(_ cells: [(q: Int, r: Int)]) -> some Gesture {
        DragGesture(minimumDistance: 6)
            .onChanged { v in drag = v.translation }
            .onEnded { v in
                guard !mates.isEmpty else { drag = .zero; return }
                let used = Array(cells.prefix(mates.count))
                let f = used[min(centerIndex, used.count - 1)]
                let fp = Honeycomb.point(q: f.q, r: f.r, spacing: spacing)
                let tx = fp.x - Double(v.predictedEndTranslation.width)
                let ty = fp.y - Double(v.predictedEndTranslation.height)
                let i = Honeycomb.nearest(to: tx, ty, cells: used, spacing: spacing) ?? centerIndex
                // Keep the bubble where the finger left it, then glide it home.
                let np = Honeycomb.point(q: used[i].q, r: used[i].r, spacing: spacing)
                let carry = CGSize(width: v.translation.width - CGFloat(fp.x - np.x),
                                   height: v.translation.height - CGFloat(fp.y - np.y))
                var tr = Transaction()
                tr.disablesAnimations = true
                withTransaction(tr) {
                    centerId = mates[i].id
                    drag = carry
                }
                withAnimation(Motion.comb) { drag = .zero }
            }
    }
}

/// A crew cell's disc: the surface, a hairline of the edge inside it.
private struct CrewDisc<Mark: View>: View {
    let size: CGFloat
    @ViewBuilder var mark: Mark

    var body: some View {
        mark
            .frame(width: size, height: size)
            .background(Theme.surface, in: Circle())
            .overlay(Circle().strokeBorder(Theme.edge, lineWidth: 1))
    }
}

/// A crew cell's name, on a plate of the ground so it reads over the glow.
private struct CrewName: View {
    let text: String
    let quiet: Bool

    var body: some View {
        Text(verbatim: text)
            .type(.cap)
            .foregroundStyle(quiet ? Theme.dim : Theme.text.opacity(0.85))
            .lineLimit(1)
            .padding(.horizontal, 7)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: 9))
            .fixedSize()
    }
}

/// Seven dots that fold from a honeycomb into a turning ring while the phone
/// reaches the Mac (the comb's own shape instead of a spinner).
struct ConnectingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let slots = [0, 3, 6, 1, 4, 2, 5]

    var body: some View {
        let hex = Honeycomb.cells(7).map { Honeycomb.point(q: $0.q, r: $0.r, spacing: 20) }
        // Driven by the clock, which stops with the view. A PhaseAnimator here
        // kept cycling after home replaced this view, and pinned a core as soon
        // as another screen was pushed.
        TimelineView(.animation(paused: reduceMotion)) { ctx in
            let p = reduceMotion ? 0 : Self.fold(at: ctx.date.timeIntervalSinceReferenceDate)
            dots(hex: hex, ring: p)
                .rotationEffect(.degrees(180 * p))
        }
        .frame(width: 96, height: 96)
        .accessibilityHidden(true)
    }

    static func fold(at time: Double) -> Double {
        (1 - cos(time * .pi / 1.2)) / 2
    }

    private func dots(hex: [(x: Double, y: Double)], ring p: Double) -> some View {
        ZStack {
            ForEach(0..<7, id: \.self) { i in
                let a = Double(i) / 7 * 2 * .pi - .pi / 2
                let size = CGFloat(11 - 3 * p)
                Circle()
                    .fill(Theme.tint(slot: slots[i]))
                    .frame(width: size, height: size)
                    .offset(x: CGFloat(hex[i].x + (34 * cos(a) - hex[i].x) * p),
                            y: CGFloat(hex[i].y + (34 * sin(a) - hex[i].y) * p))
            }
        }
    }
}

/// Hands its content the shift as it animates, frame by frame, so what the
/// content draws itself (the halos' Canvas) moves with what it lays out.
private struct PanLayer<Content: View>: View, Animatable {
    var shift: CGSize
    @ViewBuilder var content: (CGSize) -> Content

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(shift.width, shift.height) }
        set { shift = CGSize(width: newValue.first, height: newValue.second) }
    }

    var body: some View { content(shift) }
}
