import SwiftUI
import TtylKit

/// A project's backlog (docs/PROJECTS-PHASE-6.md, 6.6), a sheet over its
/// screen: what a mate can pick up, from the row, a swipe or its menu; then
/// the project's other sessions, each opening its mate.
struct ProjectBacklog: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let n: Int
    /// Opens a mate's conversation under the sheet.
    let open: (Route) -> Void
    /// The backlog session whose mate you're choosing.
    @State private var picking: SessionView?
    @State private var loaded = false

    var body: some View {
        let p = model.board.project(n)
        VStack(spacing: 0) {
            HStack {
                Text("Backlog").type(.nav)
                Spacer(minLength: 0)
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Theme.dim)
                        .frame(width: Theme.Metric.touch, height: Theme.Metric.touch)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
            }
            .padding(.leading, 20)
            .padding(.trailing, 10)
            .padding(.top, 16)
            List { rows(p) }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)
                .environment(\.defaultMinListRowHeight, 60)
                .animation(Motion.settle, value: p.backlog.map(\.id))
                .refreshable { await model.loadProject(n) }
        }
        .background(Theme.surface.ignoresSafeArea())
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

    @ViewBuilder
    private func rows(_ p: Project) -> some View {
        Section {
            if p.backlog.isEmpty {
                Text(loaded ? t("Nothing in the backlog. Import sessions on the Mac.") : t("Loading…"))
                    .font(.step(.sub)).foregroundStyle(Theme.dim)
                    .listRowBackground(Theme.bg)
            }
            ForEach(p.backlog) { s in
                Button { picking = s } label: {
                    HStack(spacing: 10) {
                        BacklogRow(session: s)
                        Text("Pick up")
                            .font(.step(.chip))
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
            .listRowBackground(Theme.bg)
        }
        Section {
            if loaded && p.sessions.isEmpty {
                Text("No sessions yet.").font(.step(.sub)).foregroundStyle(Theme.dim)
                    .listRowBackground(Theme.bg)
            }
            ForEach(p.sessions) { s in
                if let id = s.mateId, model.board.mates[id] != nil {
                    Button { dismiss(); open(.mate(id)) } label: {
                        ProjectSessionRow(session: s).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                } else {
                    ProjectSessionRow(session: s)
                }
            }
            .listRowBackground(Theme.bg)
        } header: {
            SectionLabel(title: t("Sessions"), count: p.sessions.count)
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

/// A backlog session: the agent it ran on, its title, and when it last ran.
struct BacklogRow: View {
    @EnvironmentObject var model: AppModel
    let session: SessionView

    var body: some View {
        // A folder that is gone resumes from its transcript, not natively.
        let gone = session.imported?.gone == true
        HStack(spacing: 10) {
            Image(systemName: "tray")
                .font(.step(.chip))
                .foregroundStyle(Theme.dim)
                .frame(width: 28, height: 28)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: session.title).font(.step(.row)).lineLimit(1)
                Text(verbatim: [model.agents.label(of: session.agent), gone ? t("folder gone") : nil, Theme.ago(session.lastActive)]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.step(.code)).foregroundStyle(gone ? Theme.ask : Theme.faint).lineLimit(1)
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
                Text(verbatim: session.title).font(.step(.row)).lineLimit(1)
                Text(verbatim: [mate?.tag, SessionRow.state(session.state), Theme.ago(session.updatedAt)]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.step(.code)).foregroundStyle(Theme.faint).lineLimit(1)
            }
        }
        .padding(.vertical, 2)
    }
}
