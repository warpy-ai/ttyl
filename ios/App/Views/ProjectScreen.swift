import SwiftUI
import TtylKit

/// A workspace in two tabs (docs/PROJECTS-PHASE-6.md, 6.6). Roster: its
/// mates, lead first and guests marked, each opening its conversation (an
/// ask opens its review). Backlog: what a mate can pick up, from the row,
/// a swipe or its menu; then the workspace's other sessions. Pushed from
/// Workspaces, or a sheet over the workspace's story, which passes `open`.
struct ProjectScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let n: Int
    /// In a sheet: closes it and opens the route underneath. Pushed: nil.
    var open: ((Route) -> Void)?
    @State private var tab = Tab.roster
    /// The backlog session whose mate you're choosing.
    @State private var picking: SessionView?
    @State private var loaded = false

    private enum Tab { case roster, backlog }

    private var inSheet: Bool { open != nil }
    /// Rows sit a step away from what's behind them.
    private var rowBackground: Color { inSheet ? Theme.bg : Theme.surface }

    var body: some View {
        let p = model.board.project(n)
        VStack(spacing: 0) {
            header
            tabs(p)
            List {
                switch tab {
                case .roster: roster(p)
                case .backlog: backlog(p)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .environment(\.defaultMinListRowHeight, 60)
            .animation(Motion.settle, value: p.backlog.map(\.id))
            .refreshable { await model.loadProject(n) }
        }
        .background((inSheet ? Theme.surface : Theme.bg).ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .task {
            await model.loadProject(n)
            loaded = true
        }
        .confirmationDialog(picking.map { t("Pick up “{title}” with…", ["title": $0.title]) } ?? "",
                            isPresented: Binding(get: { picking != nil }, set: { if !$0 { picking = nil } }),
                            titleVisibility: .visible, presenting: picking) { s in
            ForEach(p.roster) { r in
                Button(r.lead ? t("{name} · lead", ["name": r.mate.tag]) : r.mate.tag) {
                    model.move(.pickUp(session: s.id, mate: r.mate.id), title: s.title)
                }
            }
        }
    }

    // ---- header and tabs ---------------------------------------------------------

    private var header: some View {
        HStack(spacing: 12) {
            if !inSheet { closeButton("chevron.left", label: t("Back")) }
            WorkspaceMark(mates: model.board.roster(of: n).filter { $0.workspace == n }, size: 44)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: WorkspaceStory.title(n, model.board))
                    .font(.system(size: 22, weight: .bold)).tracking(-0.2).lineLimit(1)
                if let folder = model.board.workspaces[n]?.folder {
                    Text(verbatim: shortHomePath(folder))
                        .font(Theme.mono(12))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if inSheet { closeButton("xmark", label: t("Close")) }
        }
        .padding(.leading, inSheet ? 20 : 6)
        .padding(.trailing, 10)
        .padding(.top, inSheet ? 24 : 4)
    }

    private func closeButton(_ icon: String, label: String) -> some View {
        Button { dismiss() } label: {
            Image(systemName: icon).font(.system(size: 18, weight: .semibold))
                .foregroundStyle(inSheet ? Theme.dim : Theme.text)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private func tabs(_ p: Project) -> some View {
        HStack(spacing: 4) {
            tabButton(.roster, "\(t("Roster")) · \(p.roster.count)")
            tabButton(.backlog, "\(t("Backlog")) · \(p.backlog.count)")
        }
        .padding(4)
        .frame(height: 40)
        .background(inSheet ? Theme.bg : Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(.horizontal, 16)
        .padding(.top, 14)
    }

    private func tabButton(_ to: Tab, _ title: String) -> some View {
        let on = tab == to
        return Button { withAnimation(Motion.fade) { tab = to } } label: {
            Text(verbatim: title)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(on ? Theme.text : Theme.dim)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(on ? Theme.raised : .clear, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isSelected, .isHeader] : .isHeader)
    }

    // ---- the tabs' rows -------------------------------------------------------------

    @ViewBuilder
    private func roster(_ p: Project) -> some View {
        Section {
            if p.roster.isEmpty {
                Text("No mates here yet.").font(.system(size: 14)).foregroundStyle(Theme.dim)
                    .listRowBackground(rowBackground)
            }
            ForEach(p.roster) { r in
                // Every mate opens on its conversation; an ask waits there.
                Button { go(.mate(r.mate.id)) } label: { RosterRowView(row: r) }
                    .buttonStyle(.plain)
            }
            .listRowBackground(rowBackground)
            Button {
                model.starting = n
                model.story = nil
                model.path = []
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "plus").font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Theme.dim)
                        .frame(width: 34, height: 34)
                        .overlay(Circle().stroke(Theme.faint, style: StrokeStyle(lineWidth: 1.2, dash: [3, 3])))
                    Text("Add a mate").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.text)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(rowBackground)
        }
    }

    @ViewBuilder
    private func backlog(_ p: Project) -> some View {
        Section {
            if p.backlog.isEmpty {
                Text(loaded ? t("Nothing in the backlog. Import sessions on the Mac.") : t("Loading…"))
                    .font(.system(size: 14)).foregroundStyle(Theme.dim)
                    .listRowBackground(rowBackground)
            }
            ForEach(p.backlog) { s in
                Button { picking = s } label: {
                    HStack(spacing: 10) {
                        BacklogRow(session: s)
                        Text("Pick up")
                            .font(.system(size: 13, weight: .medium))
                            .padding(.horizontal, 12)
                            .frame(height: 34)
                            .background(Theme.raised, in: Capsule())
                    }
                }
                .buttonStyle(.plain)
                .swipeActions(edge: .trailing) {
                    Button(t("Pick up")) { picking = s }
                }
                .contextMenu { pickMenu(s, roster: p.roster) }
                .accessibilityHint(t("Pick it up with a mate"))
            }
            .listRowBackground(rowBackground)
        }
        Section {
            if loaded && p.sessions.isEmpty {
                Text("No sessions yet.").font(.system(size: 14)).foregroundStyle(Theme.dim)
                    .listRowBackground(rowBackground)
            }
            ForEach(p.sessions) { s in
                if let id = s.mateId, model.board.mates[id] != nil {
                    Button { go(.mate(id)) } label: {
                        ProjectSessionRow(session: s).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                } else {
                    ProjectSessionRow(session: s)
                }
            }
            .listRowBackground(rowBackground)
        } header: {
            SectionLabel(title: t("Sessions"), count: p.sessions.count)
        }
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

    @ViewBuilder
    private func pickMenu(_ s: SessionView, roster: [RosterRow]) -> some View {
        Menu {
            ForEach(roster) { r in
                Button(r.mate.tag) { model.move(.pickUp(session: s.id, mate: r.mate.id), title: s.title) }
            }
        } label: {
            Label(t("Pick up with…"), systemImage: "tray.and.arrow.up")
        }
    }
}

/// A mate in the roster: its cell, name, lead or guest, where it stands, the
/// agent and model it runs on, and since when.
struct RosterRowView: View {
    @EnvironmentObject var model: AppModel
    let row: RosterRow

    var body: some View {
        let m = row.mate
        let look = MateLook(m, model.board)
        let agent = model.agents.agent(of: m.model)?.label
        let modelName = m.model.map { model.agents.title(of: $0) }
        HStack(spacing: 12) {
            StatusCell(mate: m, state: CellState(look.state, status: m.status), size: 34)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(verbatim: m.label).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                    if row.lead {
                        Image(systemName: "crown.fill").font(.system(size: 10)).foregroundStyle(Theme.ask)
                            .accessibilityLabel(t("lead"))
                    }
                    if row.guest {
                        Text("guest")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Theme.dim)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Theme.raised, in: Capsule())
                    }
                    Text(verbatim: look.tag).font(.system(size: 13)).foregroundStyle(look.color)
                }
                Text(verbatim: [agent, modelName == agent ? nil : modelName].compactMap { $0 }.joined(separator: " · "))
                    .font(.system(size: 12.5)).foregroundStyle(Theme.dim).lineLimit(1)
            }
            Spacer(minLength: 6)
            Text(verbatim: Theme.ago(m.statusSince)).font(.system(size: 12)).foregroundStyle(Theme.dim)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// A backlog session: the agent it ran on, its title, and when it last ran.
struct BacklogRow: View {
    @EnvironmentObject var model: AppModel
    let session: SessionView

    var body: some View {
        // A folder that is gone resumes from its transcript, not natively.
        let gone = session.imported?.gone == true
        HStack(spacing: 10) {
            Image(systemName: "tray")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(Theme.dim)
                .frame(width: 28, height: 28)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: session.title).font(.system(size: 15, weight: .medium)).lineLimit(1)
                Text(verbatim: [model.agents.label(of: session.agent), gone ? t("folder gone") : nil, Theme.ago(session.lastActive)]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(Theme.mono(11.5)).foregroundStyle(gone ? Theme.ask : Theme.faint).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}

/// One of the project's sessions: its mate, title, and where it stands.
struct ProjectSessionRow: View {
    @EnvironmentObject var model: AppModel
    let session: SessionView

    var body: some View {
        let mate = session.mateId.flatMap { model.board.mates[$0] }
        HStack(spacing: 10) {
            if let mate { GlyphTile(slot: mate.slot, size: 28) }
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: session.title).font(.system(size: 15, weight: .medium)).lineLimit(1)
                Text(verbatim: [mate?.tag, SessionRow.state(session.state), Theme.ago(session.updatedAt)]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(Theme.mono(11.5)).foregroundStyle(Theme.faint).lineLimit(1)
            }
        }
        .padding(.vertical, 2)
    }
}
