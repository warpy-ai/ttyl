import SwiftUI
import TtylKit

/// A project, as the Mac's project view shows it (docs/PROJECTS-PHASE-6.md,
/// 6.6): its roster, lead first and guests marked; the backlog a mate can
/// pick up, by swiping a row or from its menu; and its other sessions,
/// each opening its mate.
struct ProjectScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let n: Int
    /// The backlog session whose mate you're choosing.
    @State private var picking: SessionView?
    @State private var loaded = false

    var body: some View {
        let p = model.board.project(n)
        VStack(spacing: 0) {
            header(p)
            Rectangle().fill(Theme.line).frame(height: 1)
            List {
                Section {
                    ForEach(p.roster) { r in
                        NavigationLink(value: Route.mate(r.mate.id)) { RosterRowView(row: r, project: p) }
                    }
                    .listRowBackground(Theme.surface)
                } header: {
                    SectionLabel(title: t("Roster"), count: p.roster.count)
                }
                Section {
                    if p.backlog.isEmpty {
                        Text(loaded ? t("Nothing in the backlog. Import sessions on the Mac.") : t("Loading…"))
                            .font(.system(size: 14)).foregroundStyle(Theme.dim)
                            .listRowBackground(Theme.surface)
                    }
                    ForEach(p.backlog) { s in
                        Button { picking = s } label: { BacklogRow(session: s) }
                            .buttonStyle(.plain)
                            .swipeActions(edge: .trailing) {
                                Button(t("Pick up")) { picking = s }.tint(Theme.running)
                            }
                            .contextMenu { pickMenu(s, roster: p.roster) }
                            .accessibilityHint(t("Pick it up with a mate"))
                    }
                    .listRowBackground(Theme.surface)
                } header: {
                    SectionLabel(title: t("Backlog"), count: p.backlog.count)
                }
                Section {
                    if loaded && p.sessions.isEmpty {
                        Text("No sessions yet.").font(.system(size: 14)).foregroundStyle(Theme.dim)
                            .listRowBackground(Theme.surface)
                    }
                    ForEach(p.sessions) { s in
                        if let id = s.mateId, model.board.mates[id] != nil {
                            NavigationLink(value: Route.mate(id)) { ProjectSessionRow(session: s) }
                        } else {
                            ProjectSessionRow(session: s)
                        }
                    }
                    .listRowBackground(Theme.surface)
                } header: {
                    SectionLabel(title: t("Sessions"), count: p.sessions.count)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .environment(\.defaultMinListRowHeight, 52)
            .animation(Motion.settle, value: p.backlog.map(\.id))
            .refreshable { await model.loadProject(n) }
        }
        .background(Theme.bg.ignoresSafeArea())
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

    private func header(_ p: Project) -> some View {
        HStack(spacing: 10) {
            Button { dismiss() } label: {
                Image(systemName: "chevron.left").font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back")
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(verbatim: "\(p.n)").font(Theme.mono(13, .medium)).foregroundStyle(Theme.dim)
                    Text(verbatim: p.name ?? t("workspace {n}", ["n": p.n]))
                        .font(.system(size: 17, weight: .semibold)).lineLimit(1)
                }
                Text(t("{mates} mates · {backlog} in backlog · {sessions} sessions",
                       ["mates": p.roster.count, "backlog": p.backlog.count, "sessions": p.sessions.count]))
                    .font(.system(size: 12.5)).foregroundStyle(Theme.dim).lineLimit(1)
            }
            Spacer()
        }
        .padding(.horizontal, 6)
        .padding(.top, 4)
        .padding(.bottom, 8)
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

/// A mate in the roster: its tile, name, lead or guest, and what it's on here.
struct RosterRowView: View {
    @EnvironmentObject var model: AppModel
    let row: RosterRow
    let project: Project

    var body: some View {
        let m = row.mate
        // Its session here; a guest working in another project has none.
        let here = project.sessions.first { $0.id == m.session }
        HStack(spacing: 10) {
            GlyphTile(slot: m.slot, size: 28)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(verbatim: "#\(m.number)").font(Theme.mono(13, .medium)).foregroundStyle(Theme.dim)
                    if let name = m.name { Text(verbatim: name).font(.system(size: 15, weight: .semibold)).lineLimit(1) }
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
                }
                if let line = here?.title ?? m.statusNote, !line.isEmpty {
                    Text(verbatim: line).font(.system(size: 13)).foregroundStyle(Theme.dim).lineLimit(1)
                }
            }
        }
        .padding(.vertical, 2)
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
