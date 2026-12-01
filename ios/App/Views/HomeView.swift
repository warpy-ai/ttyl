import SwiftUI
import TtylKit

/// Home: the honeycomb as an overview, then the queue. What needs you comes
/// first, with its decision a tap away; then what's working, put off, and
/// done. Typing happens inside a mate, never here.
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @State private var tab: HomeTab = .home
    @State private var showNewMate = false
    @State private var showSettings = false
    @State private var showAllDone = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var mates: [Mate] { model.board.byPriority }

    var body: some View {
        NavigationStack(path: $model.path) {
            ZStack(alignment: .bottom) {
                page(.home) {
                    if mates.isEmpty {
                        VStack(spacing: 0) {
                            TopBar(onHost: { showSettings = true })
                            if model.connection == .connecting && model.board.host.isEmpty {
                                Connecting(name: model.pairing?.macName ?? "Mac")
                            } else {
                                EmptyHome(onStart: { showNewMate = true })
                            }
                        }
                    } else {
                        queue
                    }
                }
                page(.workspaces) {
                    WorkspacesView(onPinchIn: { tab = .home })
                }
                PillBar(tab: $tab, onNew: { showNewMate = true })
                    .padding(.bottom, 8)
            }
            .animation(Motion.fade, value: mates.isEmpty)
            .animation(Motion.fade, value: tab)
            .background(Theme.bg.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .mate(let id): MateScreen(mateId: id)
                case .review(let id): ReviewView(mateId: id)
                }
            }
        }
        .sheet(isPresented: $showNewMate) { NewMateSheet().presentationDetents([.large]) }
        .sheet(isPresented: $showSettings) { SettingsView() }
    }

    /// Both pages stay mounted so home keeps its scroll and the comb doesn't
    /// unfold again on the way back.
    private func page<C: View>(_ p: HomeTab, @ViewBuilder _ content: () -> C) -> some View {
        content()
            .opacity(tab == p ? 1 : 0)
            .allowsHitTesting(tab == p)
            .accessibilityHidden(tab != p)
    }

    private var queue: some View {
        let board = model.board
        let needs = mates.filter { board.priority(of: $0) <= 2 }
        let working = mates.filter { board.priority(of: $0) == 3 }
        let later = mates.filter { board.priority(of: $0) == 5 }
        let done = mates.filter { board.priority(of: $0) == 4 }
        let manyWorkspaces = Set(mates.map(\.workspace)).count > 1
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                TopBar(onHost: { showSettings = true })
                HoneycombView(mates: mates, onOpen: open, onPinchOut: { tab = .workspaces })
                    .padding(.horizontal, -16)
                if let b = model.briefing {
                    BriefingCard(briefing: b, onReview: review, onDismiss: {
                        withAnimation(Motion.settle) { model.dismissBriefing() }
                    })
                    .transition(Motion.slide(.top, reduce: reduceMotion))
                }
                CountHeader(needs: needs, working: working.count)
                if !needs.isEmpty {
                    group(needs, manyWorkspaces: manyWorkspaces)
                }
                if !working.isEmpty {
                    SectionLabel(title: t("Working"), count: working.count)
                    group(working, manyWorkspaces: manyWorkspaces)
                }
                if !later.isEmpty {
                    SectionLabel(title: t("Later"), count: later.count)
                    group(later, manyWorkspaces: manyWorkspaces)
                }
                if !done.isEmpty {
                    SectionLabel(title: t("Done"), count: done.count)
                    group(showAllDone ? done : Array(done.prefix(4)), manyWorkspaces: manyWorkspaces)
                    if done.count > 4 && !showAllDone {
                        Button(t("Show all {n}", ["n": done.count])) {
                            withAnimation { showAllDone = true }
                        }
                        .buttonStyle(ChipStyle())
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 96)
            .animation(reduceMotion ? nil : Motion.settle, value: mates.map(\.id))
        }
        .scrollIndicators(.hidden)
        .overlay(alignment: .top) {
            // Keeps the scrolled list out from under the status bar.
            Color.clear.frame(height: 0).background(Theme.bg.opacity(0.96), ignoresSafeAreaEdges: .top)
        }
    }

    private func group(_ list: [Mate], manyWorkspaces: Bool) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(list.enumerated()), id: \.element.id) { i, m in
                if i > 0 { Rectangle().fill(Theme.line).frame(height: 1).padding(.leading, 60) }
                QueueRow(mate: m, showWorkspace: manyWorkspaces, onOpen: { open(m) })
                    .transition(Motion.leave(.trailing, reduce: reduceMotion))
            }
        }
        .card(18)
    }

    /// An ask opens on its review screen; everything else on the conversation.
    private func open(_ m: Mate) {
        if model.board.approvalIncludingHelpers(for: m.id) != nil {
            model.path.append(.review(m.id))
        } else {
            model.path.append(.mate(m.id))
        }
    }

    private func review() {
        guard let first = model.board.approvals.values.min(by: { $0.createdAt < $1.createdAt }) else { return }
        let top = model.board.mates[first.mateId]?.parent ?? first.mateId
        model.path.append(.review(top))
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

/// "3 need you", in big numerals, with what kind under it.
struct CountHeader: View {
    @EnvironmentObject var model: AppModel
    let needs: [Mate]
    let working: Int

    var body: some View {
        let board = model.board
        let asks = needs.filter { board.bubble(of: $0) == .ask }.count
        let crashes = needs.filter { board.bubble(of: $0) == .error }.count
        let replies = needs.count - asks - crashes
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if needs.isEmpty {
                    Text("Nothing needs you")
                        .font(.system(size: 22, weight: .semibold))
                } else {
                    Text(verbatim: "\(needs.count)")
                        .font(Theme.mono(34, .medium))
                        .contentTransition(.numericText())
                    Text(needs.count == 1 ? t("needs you") : t("need you"))
                        .font(.system(size: 22, weight: .semibold))
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .tracking(-0.3)
            let summary = summary(asks: asks, replies: replies, crashes: crashes)
            if !summary.isEmpty {
                Text(verbatim: summary)
                    .font(.system(size: Theme.Size.callout))
                    .foregroundStyle(Theme.dim)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
        .padding(.top, 2)
        .animation(Motion.settle, value: needs.count)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func summary(asks: Int, replies: Int, crashes: Int) -> String {
        if needs.isEmpty {
            return working == 0 ? "" : (working == 1 ? t("1 working") : t("{n} working", ["n": working]))
        }
        var parts: [String] = []
        if asks > 0 { parts.append(asks == 1 ? t("1 ask") : t("{n} asks", ["n": asks])) }
        if replies > 0 { parts.append(replies == 1 ? t("1 reply") : t("{n} replies", ["n": replies])) }
        if crashes > 0 { parts.append(crashes == 1 ? t("1 crash") : t("{n} crashes", ["n": crashes])) }
        return parts.joined(separator: " · ")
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

/// One mate in the queue: its tile, name, what it wants or is doing, and a
/// pill. A crash gets Open and Restart right in the row; hold for the rest.
struct QueueRow: View {
    @EnvironmentObject var model: AppModel
    let mate: Mate
    let showWorkspace: Bool
    var onOpen: () -> Void

    var body: some View {
        let state = model.board.bubble(of: mate)
        VStack(alignment: .leading, spacing: 10) {
            Button(action: onOpen) {
                HStack(spacing: 12) {
                    GlyphTile(slot: mate.slot, size: 34)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 5) {
                            Text(verbatim: "#\(mate.number)").font(Theme.mono(13, .medium)).foregroundStyle(Theme.dim)
                            if let name = mate.name {
                                Text(verbatim: name).font(.system(size: Theme.Size.body, weight: .semibold)).lineLimit(1)
                            }
                            if showWorkspace {
                                Text(verbatim: "ws\(mate.workspace)").font(Theme.mono(11)).foregroundStyle(Theme.faint)
                            }
                        }
                        note(state)
                            .font(.system(size: Theme.Size.callout))
                            .foregroundStyle(Theme.dim)
                            .lineLimit(1)
                        if state == .error, let step = crashStep {
                            Text(t("Stopped at {step}", ["step": step]))
                                .font(Theme.mono(12))
                                .foregroundStyle(Theme.dim)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 6)
                    pill(state)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if state == .error {
                HStack(spacing: 8) {
                    Button("Open", action: onOpen).buttonStyle(ChipStyle())
                    Button("Restart") { model.restart(mate.id) }.buttonStyle(ChipStyle(selected: true))
                }
                .padding(.leading, 46)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .opacity(state.dim ? 0.8 : 1)
        .contextMenu {
            if mate.status == .running {
                Button("Stop", systemImage: "stop.fill") { model.stop(mate.id) }
            }
            if state == .later {
                Button("Bring back", systemImage: "sun.max") { model.bringBack(mate.id) }
            } else {
                Button("Later", systemImage: "moon") { model.later(mate.id) }
            }
            Button("Settle", systemImage: "checkmark") { model.settle(mate.id) }
            Button("Restart", systemImage: "arrow.clockwise") { model.restart(mate.id) }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func note(_ state: BubbleState) -> some View {
        if state == .ask, let a = model.board.approvalIncludingHelpers(for: mate.id), !a.inputPreview.isEmpty {
            Text(verbatim: firstLine(a.inputPreview)).font(Theme.mono(12.5))
        } else {
            Text(verbatim: noteText(state))
        }
    }

    private func noteText(_ state: BubbleState) -> String {
        switch state {
        case .ask:
            if let a = model.board.approvalIncludingHelpers(for: mate.id) { return ReviewView.askLine(a) }
            return mate.helperAsk ?? mate.statusNote ?? t("Waiting for you")
        case .error: return mate.statusNote ?? t("Stopped unexpectedly")
        case .reply: return mate.lastReply ?? mate.statusNote ?? t("Waiting for you")
        case .working: return mate.statusNote ?? t("Working…")
        case .held: return t("Waiting for the usage limit")
        case .later: return mate.lastReply ?? mate.statusNote ?? t("Later")
        case .settled: return mate.lastReply ?? mate.statusNote ?? t("Nothing needs you")
        }
    }

    private static let crashWindow: Int64 = 30_000

    private var crashStep: String? {
        guard let turn = model.board.turns[mate.id] else { return nil }
        if let end = turn.endedAt, abs(end - mate.statusSince) > Self.crashWindow { return nil }
        return turn.entries.last { $0.kind == .tool }?.text
    }

    private func pill(_ state: BubbleState) -> some View {
        switch state {
        case .ask: return StatusPill(text: t("Ask"), kind: .ask)
        case .error: return StatusPill(text: t("Crashed"), kind: .error)
        case .reply: return StatusPill(text: t("Reply"), kind: .reply)
        case .working: return StatusPill(text: Theme.ago(mate.statusSince), kind: .running)
        case .held:
            let at = mate.queued.first { $0.holdUntil != nil }?.holdUntil
            return StatusPill(text: at.map { Theme.clock($0) } ?? t("Held"), kind: .quiet)
        case .later: return StatusPill(text: mate.laterUntil.map { Theme.clock($0) } ?? t("Later"), kind: .quiet)
        case .settled: return StatusPill(text: Theme.ago(mate.settledSince ?? mate.statusSince), kind: .quiet)
        }
    }

    private func firstLine(_ s: String) -> String {
        s.split(separator: "\n", omittingEmptySubsequences: true).first.map(String.init) ?? s
    }
}

// ---- briefing ----------------------------------------------------------------

/// What happened while the phone was away, in one paragraph. Mate numbers
/// carry their tint.
struct BriefingCard: View {
    @EnvironmentObject var model: AppModel
    let briefing: Briefing
    var onReview: () -> Void
    var onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(t("While you were away · since {time}", ["time": Theme.clock(briefing.since)]).uppercased())
                    .font(.system(size: 10.5, weight: .semibold)).tracking(0.8)
                    .foregroundStyle(Theme.faint)
                Spacer()
                Button(action: onDismiss) {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.dim)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
            }
            .padding(.trailing, -8)
            .padding(.top, -6)
            Text(text)
                .font(.system(size: Theme.Size.body))
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
            if !model.board.approvals.isEmpty {
                Button(t("Go through {n}", ["n": model.board.approvals.count]), action: onReview)
                    .buttonStyle(PillButtonStyle(primary: true, height: 42))
            }
        }
        .padding(16)
        .card(20)
    }

    private var text: AttributedString {
        func names(_ ms: [Mate]) -> String { ms.map { "#\($0.number)" }.joined(separator: ", ") }
        var parts: [String] = []
        if !briefing.asked.isEmpty { parts.append(t("{names} asked", ["names": names(briefing.asked)])) }
        if !briefing.replied.isEmpty { parts.append(t("{names} replied", ["names": names(briefing.replied)])) }
        if !briefing.crashed.isEmpty { parts.append(t("{names} crashed", ["names": names(briefing.crashed)])) }
        if !briefing.finished.isEmpty { parts.append(t("{names} finished", ["names": names(briefing.finished)])) }
        if briefing.working > 0 {
            parts.append(briefing.working == 1 ? t("1 still working") : t("{n} still working", ["n": briefing.working]))
        }
        var s = AttributedString(parts.joined(separator: ". ") + ".")
        let all = briefing.asked + briefing.replied + briefing.crashed + briefing.finished
        for m in all {
            var search = s.startIndex..<s.endIndex
            while let r = s[search].range(of: "#\(m.number)") {
                s[r].foregroundColor = Theme.tint(slot: m.slot)
                s[r].font = Theme.mono(14, .medium)
                search = r.upperBound..<s.endIndex
            }
        }
        return s
    }
}

// ---- floating bar -------------------------------------------------------------

enum HomeTab: CaseIterable {
    case home, workspaces

    var icon: String {
        switch self {
        case .home: return "house"
        case .workspaces: return "square.grid.2x2"
        }
    }

    var label: String {
        switch self {
        case .home: return t("Home")
        case .workspaces: return t("Workspaces")
        }
    }
}

/// The Home and Workspaces tabs and a new mate, floating over the bottom of
/// the screen.
struct PillBar: View {
    @Binding var tab: HomeTab
    var onNew: () -> Void
    @Namespace private var selection
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 2) {
                ForEach(HomeTab.allCases, id: \.self) { page in
                    Button { tab = page } label: {
                        Image(systemName: page.icon)
                            .font(.system(size: 17, weight: .medium))
                            .foregroundStyle(tab == page ? Theme.bg : Theme.dim)
                            .frame(width: 58, height: 44)
                            .background {
                                if tab == page {
                                    Capsule().fill(Theme.text).matchedGeometryEffect(id: "selected", in: selection)
                                }
                            }
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(page.label)
                    .accessibilityAddTraits(tab == page ? .isSelected : [])
                }
            }
            .padding(4)
            .background(.ultraThinMaterial, in: Capsule())
            .background(Theme.surface.opacity(0.7), in: Capsule())
            .overlay(Capsule().stroke(Theme.edge))
            .animation(reduceMotion ? nil : Motion.settle, value: tab)
            Button(action: onNew) {
                Image(systemName: "plus")
                    .font(.system(size: 19, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .frame(width: 52, height: 52)
                    .background(.ultraThinMaterial, in: Circle())
                    .background(Theme.surface.opacity(0.7), in: Circle())
                    .overlay(Circle().stroke(Theme.edge))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New mate")
        }
        .shadow(color: .black.opacity(0.18), radius: 18, y: 8)
        .sensoryFeedback(.selection, trigger: tab)
    }
}

// ---- empty and connecting ------------------------------------------------------

/// Home before the first mate: an empty comb and a big +.
struct EmptyHome: View {
    var onStart: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            ZStack {
                ForEach(Array(Honeycomb.cells(19).enumerated().dropFirst()), id: \.offset) { _, c in
                    let p = Honeycomb.point(q: c.q, r: c.r, spacing: 64)
                    let lens = Honeycomb.lens(distance: hypot(p.x, p.y), falloff: 200)
                    Circle()
                        .stroke(Theme.edge, style: StrokeStyle(lineWidth: 1.5, dash: [3, 4]))
                        .frame(width: 46 * lens.scale, height: 46 * lens.scale)
                        .opacity(lens.opacity)
                        .offset(x: CGFloat(p.x), y: CGFloat(p.y))
                }
                Button(action: onStart) {
                    Image(systemName: "plus")
                        .font(.system(size: 26, weight: .medium))
                        .foregroundStyle(Theme.text)
                        .frame(width: 76, height: 76)
                        .background(Theme.surface, in: Circle())
                        .overlay(Circle().stroke(Theme.edge, lineWidth: 1.5))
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
