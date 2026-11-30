import SwiftUI
import TtylKit

/// Home as a live feed: a big title that says how many mates need you, a
/// strip of every mate, then cards. Asks and replies first, with their
/// buttons right on the card; then each working mate with the step it is on
/// now; then the quiet ones in short rows.
struct HomeFeed: View {
    @EnvironmentObject var model: AppModel
    var zoom: Namespace.ID
    var onOpen: (Mate) -> Void
    var onHost: () -> Void
    var onInbox: () -> Void
    var onWorkspaces: () -> Void
    var onHoneycomb: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let board = model.board
        let mates = board.byPriority
        let needs = mates.filter { board.priority(of: $0) <= 2 }
        let working = mates.filter { board.priority(of: $0) > 2 && board.bubble(of: $0) == .working }
        let quiet = mates.filter { m in !needs.contains { $0.id == m.id } && !working.contains { $0.id == m.id } }
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header(needs: needs.count, working: working.count)
                strip(mates)
                VStack(spacing: 12) {
                    ForEach(needs) { m in
                        FocusCard(mate: m, onOpen: { onOpen(m) })
                            .zoomSource(id: m.id, in: zoom)
                            .transition(.scale(scale: 0.96).combined(with: .opacity))
                    }
                    ForEach(working) { m in
                        Button { onOpen(m) } label: { LiveCard(mate: m) }
                            .buttonStyle(PressStyle())
                            .zoomSource(id: m.id, in: zoom)
                            .transition(.scale(scale: 0.96).combined(with: .opacity))
                    }
                    if !quiet.isEmpty {
                        Text(t("QUIET · {n}", ["n": quiet.count]))
                            .font(Theme.mono(11, .medium)).tracking(0.8)
                            .foregroundStyle(Theme.faint)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 6).padding(.top, 6)
                        ForEach(quiet) { m in
                            Button { onOpen(m) } label: { QuietRow(mate: m) }
                                .buttonStyle(PressStyle())
                                .zoomSource(id: m.id, in: zoom)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
                .animation(Motion.pick(Motion.smooth, reduce: reduceMotion), value: needs.map(\.id))
                .animation(Motion.pick(Motion.smooth, reduce: reduceMotion), value: working.map(\.id))
            }
        }
        .scrollDismissesKeyboard(.interactively)
    }

    // ---- title ---------------------------------------------------------------

    private func header(needs: Int, working: Int) -> some View {
        let title: String = needs > 0
            ? (needs == 1 ? t("1 needs you") : t("{n} need you", ["n": needs]))
            : (working > 0 ? (working == 1 ? t("1 working") : t("{n} working", ["n": working])) : t("All quiet"))
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Button(action: onInbox) {
                    GlassIcon(systemName: "sidebar.left", weight: .medium)
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel(t("Inbox, {n} need you", ["n": needs]))
                HostLine(onHost: onHost)
                Spacer()
                Button(action: onWorkspaces) { GlassIcon(systemName: "square.grid.2x2", weight: .medium) }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("Workspaces")
                Button(action: onHoneycomb) { GlassIcon(systemName: "circle.hexagongrid", weight: .medium) }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("Honeycomb")
            }
            Text(title)
                .font(.system(size: 34, weight: .bold))
                .tracking(-0.8)
                .foregroundStyle(needs > 0 ? Theme.text : Theme.dim)
                .contentTransition(.numericText(value: Double(needs)))
                .animation(Motion.smooth, value: title)
                .padding(.top, 6)
                .padding(.horizontal, 4)
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
    }

    // ---- the strip -----------------------------------------------------------

    private func strip(_ mates: [Mate]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 14) {
                ForEach(mates) { m in
                    let state = model.board.bubble(of: m)
                    Button { onOpen(m) } label: {
                        VStack(spacing: 6) {
                            MateTile(mate: m, state: state, size: 50, round: true, dot: false)
                                .padding(3)
                                .overlay(Circle().stroke(Theme.dot(state) ?? Color.white.opacity(0.12), lineWidth: 2))
                                .overlay {
                                    if state == .working { SpinningArc() }
                                }
                            Text(m.label)
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(state.dim ? Theme.faint : Theme.dim)
                                .lineLimit(1)
                                .frame(maxWidth: 64)
                        }
                    }
                    .buttonStyle(PressStyle())
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 14)
        }
    }
}

/// The Mac's name, its connection and the usage, as one quiet line.
struct HostLine: View {
    @EnvironmentObject var model: AppModel
    var onHost: () -> Void

    var body: some View {
        let host = model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host
        Button(action: onHost) {
            HStack(spacing: 7) {
                Circle().fill(dot).frame(width: 8, height: 8)
                Text(verbatim: host).font(.system(size: 14, weight: .semibold)).lineLimit(1)
                if let w = model.board.usage.headline, let used = w.used {
                    Text(verbatim: "\(Int(used))%")
                        .font(Theme.mono(12.5, .semibold))
                        .foregroundStyle(w.status == .limited ? Theme.error : (used >= 70 ? Theme.ask : Theme.faint))
                        .contentTransition(.numericText(value: used))
                }
            }
            .padding(.horizontal, 14)
            .frame(height: 44)
            .glassCapsule()
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("Settings")
    }

    private var dot: Color {
        switch model.connection {
        case .live: return Theme.ok
        case .connecting: return Theme.ask
        case .offline: return Theme.error
        }
    }
}

/// A working mate: what it is doing now, how long it has been at it, and
/// the last words it wrote.
struct LiveCard: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate

    var body: some View {
        let turn = model.board.liveTurn(of: mate.id)
        let step = turn?.currentStep
        let since = turn?.startedAt ?? mate.statusSince
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                MateTile(mate: mate, state: .working, size: 32)
                Text(mate.label).font(.system(size: 15.5, weight: .semibold)).foregroundStyle(Theme.text)
                Text(verbatim: "ws \(mate.workspace)").font(Theme.mono(12)).foregroundStyle(Theme.faint)
                Spacer()
                TimelineView(.periodic(from: .now, by: 1)) { ctx in
                    Text(verbatim: Turn.duration(ms: Int64(ctx.date.timeIntervalSince1970 * 1000) - since))
                        .font(Theme.mono(12.5, .medium))
                        .foregroundStyle(Theme.running)
                        .monospacedDigit()
                }
            }
            Text(step?.text ?? mate.statusNote ?? t("Working…"))
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.text)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .shimmer()
                .id(step?.key ?? "none")
                .transition(.push(from: .bottom))
            WorkingBar()
            if let d = turn?.draft, !d.text.isEmpty {
                Text(verbatim: "“" + String(d.text.suffix(160)).trimmingCharacters(in: .whitespacesAndNewlines) + "”")
                    .font(.system(size: 13.5))
                    .foregroundStyle(Theme.faint)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .kitCard(24)
        .animation(Motion.smooth, value: step?.key)
    }
}

/// A settled, later or held mate in one short row.
struct QuietRow: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate

    var body: some View {
        let state = model.board.bubble(of: mate)
        HStack(spacing: 12) {
            MateTile(mate: mate, state: state, size: 30)
            Text(mate.label).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(Theme.text)
            Text(mate.lastReply ?? mate.statusNote ?? "")
                .font(.system(size: 13.5))
                .foregroundStyle(Theme.dim)
                .lineLimit(1)
            Spacer(minLength: 4)
            Text(verbatim: Theme.ago(mate.statusSince)).font(Theme.mono(11.5)).foregroundStyle(Theme.faint)
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 54)
        .kitCard(18)
        .opacity(0.85)
    }
}

/// A thin bar with a light that runs along it while a mate works.
struct WorkingBar: View {
    @State private var x: CGFloat = -0.3
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.08))
                Capsule()
                    .fill(LinearGradient(colors: [Theme.running.opacity(0), Theme.running, Theme.running.opacity(0)],
                                         startPoint: .leading, endPoint: .trailing))
                    .frame(width: g.size.width * 0.35)
                    .offset(x: reduceMotion ? g.size.width * 0.33 : x * g.size.width)
            }
        }
        .frame(height: 4)
        .clipShape(Capsule())
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true)) { x = 0.95 }
        }
        .accessibilityHidden(true)
    }
}

/// A blue arc that goes round a working mate's circle.
struct SpinningArc: View {
    @State private var turning = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Circle()
            .trim(from: 0, to: 0.3)
            .stroke(Theme.running, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
            .rotationEffect(.degrees(turning ? 360 : 0))
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.linear(duration: 1.2).repeatForever(autoreverses: false)) { turning = true }
            }
            .accessibilityHidden(true)
    }
}
