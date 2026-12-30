import SwiftUI
import TtylKit

struct ProjectLanes: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var phase
    let n: Int
    let active: Bool
    let focus: String?
    let open: (Mate) -> Void
    let add: () -> Void
    @State private var snapshot: CrewLanes?
    @State private var minutes = 30
    @State private var unavailable = false

    private var source: String? {
        guard active, phase == .active, model.connection == .live,
              model.board.workspaces[n]?.crew == true else { return nil }
        return model.pairing?.deviceId
    }

    var body: some View {
        let board = model.board
        let live = source == nil ? nil : snapshot
        let rows = CrewLanes.rows(board.roster(of: n), project: n, snapshot: live)
        let working = rows.filter { $0.busy || board.bubble(of: $0.mate) == .working }.count
        let queued = live?.stages.reduce(0) { $0 + $1.queued } ?? 0
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 8) {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: WorkspaceStory.title(n, board)).font(.title2.bold())
                        Text(verbatim: [t("Lanes"), t("{n} working", ["n": working]),
                                        queued > 0 ? t("{n} queued", ["n": queued]) : nil]
                            .compactMap { $0 }.joined(separator: " · "))
                            .type(.cap).foregroundStyle(Theme.dim)
                    }
                    Spacer()
                    Button(action: add) {
                        Image(systemName: "plus").frame(width: 44, height: 44)
                            .background(Theme.surface, in: Circle())
                    }.accessibilityLabel("Add mate")
                }.padding(.vertical, 2)
                if live != nil {
                    Picker(t("Time window"), selection: $minutes) {
                        Text("30m").tag(30)
                        Text("2h").tag(120)
                        Text("8h").tag(480)
                    }.pickerStyle(.segmented)
                }
                if unavailable && source != nil {
                    Text("Crew history unavailable").type(.cap).foregroundStyle(Theme.dim)
                }
                ForEach(rows) { row in
                    Button { open(row.mate) } label: { card(row) }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(row.id == focus ? .isSelected : [])
                }
                if let live, !live.events.isEmpty {
                    Text("Recent activity").type(.row).padding(.top, 10)
                    ForEach(live.events.sorted { $0.seq > $1.seq }.prefix(12)) { event in
                        HStack(alignment: .firstTextBaseline) {
                            VStack(alignment: .leading, spacing: 3) {
                                let name = rows.first { $0.id == event.mateId }?.mate.label
                                Text(verbatim: [name, event.kind].compactMap { $0 }.joined(separator: " · "))
                                    .type(.chip)
                                Text(verbatim: event.detail).type(.cap).foregroundStyle(Theme.dim).lineLimit(3)
                            }
                            Spacer()
                            Text(Date(timeIntervalSince1970: Double(event.at) / 1000), style: .relative)
                                .type(.cap).foregroundStyle(Theme.dim).fixedSize()
                        }.accessibilityElement(children: .combine)
                    }
                }
            }.padding(.horizontal, 16).padding(.vertical, 10)
        }
        .foregroundStyle(Theme.text)
        .task(id: source) { await refresh() }
    }

    private func card(_ row: CrewLanes.Row) -> some View {
        let mate = row.mate
        let state = model.board.bubble(of: mate)
        let color: Color = switch state {
        case .working: Theme.running
        case .ask: Theme.ask
        case .error: Theme.errorText
        default: Theme.dim
        }
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                MateTile(slot: mate.slot, size: 32)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: mate.label).type(.row).lineLimit(1)
                    Text(verbatim: (["#\(mate.number)"] + row.stages).joined(separator: " · "))
                        .type(.cap).foregroundStyle(Theme.dim)
                }
                Spacer(minLength: 4)
                Text(verbatim: mate.status == .stalled && state == .working ? t("stalled") : MateBubble.describe(state))
                    .type(.cap).foregroundStyle(color)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.faint)
            }
            if let note = mate.statusNote ?? row.events.first?.detail, !note.isEmpty {
                Text(verbatim: note).type(.sub).foregroundStyle(Theme.dim).lineLimit(2)
            }
            if snapshot != nil && source != nil {
                TimelineView(.periodic(from: .now, by: 15)) { context in
                    timeline(row, now: Int64(context.date.timeIntervalSince1970 * 1000))
                }
            }
            ForEach(Array(row.claims.enumerated()), id: \.offset) { _, claim in
                let waiting = claim.wait != nil
                let summary = claim.wait.map { $0.note.isEmpty ? t("Waiting for {reason}", ["reason": $0.on]) : $0.note } ?? claim.task
                HStack(spacing: 8) {
                    Image(systemName: waiting ? "pause.circle" : "waveform")
                        .foregroundStyle(waiting ? Theme.ask : Theme.running)
                    Text(verbatim: [claim.runTag?.isEmpty == false ? claim.runTag : claim.run, row.stages.count > 1 ? claim.stage : nil,
                                    summary].compactMap { $0 }.filter { !$0.isEmpty }
                        .joined(separator: " · ")).lineLimit(2)
                }.type(.cap)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(row.id == focus ? Theme.text : Theme.edge))
        .accessibilityElement(children: .combine)
    }

    private func timeline(_ row: CrewLanes.Row, now: Int64) -> some View {
        let span = Int64(minutes) * 60_000
        let since = now - span
        let tracks = row.tracks(since: since, now: now)
        return Canvas { context, size in
            func x(_ at: Int64) -> CGFloat { size.width * CGFloat(at - since) / CGFloat(span) }
            for index in 0..<max(1, tracks.count) {
                let y = CGFloat(index * 10 + 3)
                context.fill(Path(CGRect(x: 0, y: y, width: size.width, height: 2)), with: .color(Theme.edge))
                if index < tracks.count {
                    for item in tracks[index] {
                        let color: Color = switch item.state {
                        case .running: Theme.running
                        case .waiting: Theme.ask
                        case .failed: Theme.error
                        case .done: Theme.ok
                        }
                        let rect = CGRect(x: x(item.start), y: y - 2, width: max(2, x(item.end) - x(item.start)), height: 6)
                        context.fill(Path(roundedRect: rect, cornerRadius: 3), with: .color(color))
                    }
                }
            }
            for event in row.events where event.at >= since && event.at <= now {
                guard ["ask", "handoff", "merge", "ci", "pr"].contains(event.kind) else { continue }
                let rect = CGRect(x: x(event.at) - 3, y: 1, width: 6, height: 6)
                context.fill(Path(ellipseIn: rect), with: .color(event.kind == "ask" ? Theme.ask : Theme.text))
            }
        }
        .frame(height: CGFloat(max(tracks.count, 1) * 10))
        .accessibilityHidden(true)
    }

    private func refresh() async {
        snapshot = nil
        unavailable = false
        guard source != nil else { return }
        #if DEBUG
        if Demo.isOn { snapshot = try? Demo.lanes(); return }
        #endif
        while !Task.isCancelled {
            do {
                let next = try await model.crewLanes(n)
                guard !Task.isCancelled else { return }
                snapshot = next.workspace == n && next.crew ? next : nil
                unavailable = false
            } catch {
                guard !Task.isCancelled else { return }
                snapshot = nil
                unavailable = true
                if let e = error as? ClientError, [403, 404].contains(e.status) { return }
            }
            try? await Task.sleep(for: .seconds(3))
        }
    }
}
