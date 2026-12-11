import SwiftUI
import TtylKit

// Where a message with no target went, what you can do about it, and who
// has a session or a run (docs/PROJECTS-PHASE-4.md, 4.9). The words are the
// Mac's (app/src/lib/routing.ts).

extension RouteChip {
    /// The chip's line, with `name` turning a mate id into `#2 eng` and
    /// `agents` naming the agent a picked-up session ran on.
    func line(_ name: (String) -> String, agents: [AgentView]) -> String {
        switch self {
        case .routing:
            return t("routing…")
        case .sent(let to):
            return "→ \(name(to))"
        case .resumed(let to, let title):
            return t("→ {name} · ↩ resumed “{title}”", ["name": name(to), "title": title])
        case .newSession(let to, let title):
            return t("→ {name} · new session “{title}”", ["name": name(to), "title": title])
        case .pickedUp(let to, let title, let agent):
            return t("→ {name} · picked up “{title}” from the backlog ({agent})",
                     ["name": name(to), "title": title, "agent": agents.label(of: agent)])
        case .newMate(let to):
            return t("→ {name} · new mate", ["name": name(to)])
        case .lastUsed(let to, let why):
            return t("→ {name} · last used: {why}", ["name": name(to), "why": Self.reason(why)])
        case .lead(let to, let why):
            return t("→ {name} · lead: {why}", ["name": name(to), "why": Self.reason(why)])
        case .reassigned(let to, let from?):
            return t("→ {name} · reassigned from {from}", ["name": name(to), "from": name(from)])
        case .reassigned(let to, nil):
            return t("→ {name} · reassigned", ["name": name(to)])
        case .undone:
            return t("undone")
        case .reassignedTo(let to?):
            return t("reassigned to {name}", ["name": name(to)])
        case .reassignedTo(nil):
            return t("reassigned")
        case .proposal(let name?, let role?) where !role.isEmpty:
            return t("new mate: {name} ({role})", ["name": name, "role": role])
        case .proposal(let name?, _):
            return t("new mate: {name}", ["name": name])
        case .proposal:
            return t("new mate")
        }
    }

    /// Why the router couldn't decide, in words.
    private static func reason(_ why: String?) -> String {
        why == "timeout" ? t("the router timed out") : (why ?? "")
    }
}

/// The mates in project `project` that a message, a session or a run can go
/// to instead, as a menu: each by number, with its role.
struct ReassignMenu<Label: View>: View {
    @EnvironmentObject var model: AppModel
    let project: Int
    /// The mate that has it now.
    let except: String?
    let pick: (Mate) -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        let mates = model.board.roster(of: project).filter { $0.id != except }
        Menu {
            ForEach(mates) { m in
                Button { pick(m) } label: {
                    Text(verbatim: m.tag)
                    if let role = m.role, !role.isEmpty { Text(verbatim: role) }
                }
            }
        } label: {
            label()
        }
        .disabled(mates.isEmpty)
    }
}

/// The chip under your message in a conversation: where ttyld sent it, and
/// what you did since. While it may still move, tapping it offers Undo and
/// Reassign.
struct RouteChipView: View {
    @EnvironmentObject var model: AppModel
    let route: RouteView
    let withdrawn: Bool

    var body: some View {
        let chip = route.chip.line(model.tag, agents: model.agents)
        let line = withdrawn ? t("withdrawn · {line}", ["line": chip]) : chip
        if route.movable {
            Menu {
                Button(t("Undo"), systemImage: "arrow.uturn.backward") { model.undo(route) }
                ReassignMenu(project: route.workspace, except: route.mateId) { model.reassign(route, to: $0) } label: {
                    SwiftUI.Label(t("Reassign…"), systemImage: "arrow.triangle.swap")
                }
            } label: {
                label(line, menu: true)
            }
            .accessibilityHint(t("Undo or reassign it"))
        } else {
            label(line, menu: false)
        }
    }

    private func label(_ line: String, menu: Bool) -> some View {
        HStack(spacing: 4) {
            Text(verbatim: line).lineLimit(1)
            if menu {
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 8, weight: .semibold))
            }
        }
        .font(.system(size: 12))
        .foregroundStyle(Theme.faint)
        .padding(.horizontal, 10)
        .frame(minHeight: 28)
        .background { if menu { Capsule().stroke(Theme.edge) } }
        .contentShape(Capsule())
    }
}

/// A new mate the router proposed for your message, or a mate's handoff
/// to a name nobody has: start it, give the message to a mate there is, or
/// put it back (a handoff is declined, and its sender hears so). An
/// import's offer of a mate has no message, so it is started or declined
/// (docs/PROJECTS-PHASE-5.md, 5.7), as on the Mac (`Proposal.tsx`).
struct ProposalCard: View {
    @EnvironmentObject var model: AppModel
    let route: RouteView
    /// Name the project, when you have more than one.
    var showProject = false

    var body: some View {
        let name = route.proposed?.name ?? ""
        let role = route.proposed?.role ?? ""
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "person.crop.circle.badge.plus")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.ask)
                Text(route.from.map { t("{name} proposes a new mate", ["name": model.tag($0)]) }
                     ?? (route.givable ? t("A new mate waits for you") : t("The import proposes a new mate")))
                    .font(.system(size: Theme.Size.callout, weight: .medium))
                    .foregroundStyle(Theme.dim)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if showProject {
                    Text(verbatim: model.board.workspaces[route.workspace]?.name ?? "\(route.workspace)")
                        .font(Theme.mono(11.5))
                        .foregroundStyle(Theme.faint)
                }
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: name).font(.system(size: Theme.Size.headline, weight: .semibold))
                if !role.isEmpty {
                    Text(verbatim: role).font(.system(size: 14)).foregroundStyle(Theme.dim).lineLimit(2)
                }
            }
            if let text = route.text, !text.isEmpty, text != role {
                Text(verbatim: text)
                    .font(.system(size: 14))
                    .lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            HStack(spacing: 8) {
                // "Put back" only when there's a message to put back.
                Button { model.undo(route) } label: {
                    pill(route.from != nil || !route.givable ? t("Decline") : t("Put back"))
                }
                .buttonStyle(PillButtonStyle(height: 42))
                .fixedSize(horizontal: true, vertical: false)
                if route.givable {
                    ReassignMenu(project: route.workspace, except: nil) { model.reassign(route, to: $0) } label: {
                        pill(t("Give to…"))
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Theme.text)
                            .frame(maxWidth: .infinity, minHeight: 42)
                            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.edge))
                    }
                    .fixedSize(horizontal: true, vertical: false)
                }
                // The others hug their words; the name is the long one, so
                // Start takes the room they leave.
                Button { model.accept(route) } label: {
                    pill(t("Start {name}", ["name": name]))
                }
                .buttonStyle(PillButtonStyle(primary: true, height: 42))
            }
        }
        .padding(14)
        .background(Theme.ask.opacity(0.07), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.ask.opacity(0.35)))
    }

    /// One line in its pill: it shrinks a little, then ends in "…", and
    /// never wraps out of it.
    private func pill(_ title: String) -> some View {
        Text(verbatim: title)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .truncationMode(.middle)
            .padding(.horizontal, 14)
    }
}

/// A mate's sessions, newest first, and the runs it is part of. Each can go
/// to another mate in its project, with its history (4.7); the mate can
/// start a new session, go back to an earlier one, or pick one up from its
/// project's backlog, as the Mac's switcher does (6.6).
struct SessionsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let mateId: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let mate = model.board.mates[mateId]
        let sessions = model.board.sessions[mateId]
        let runs = model.board.runs.filter { !$0.shipped && $0.active != nil && $0.involves(mateId) }
        let backlog = mate.map { model.board.project($0.workspace).backlog } ?? []
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Sessions").font(.system(size: 22, weight: .semibold))
                        if let mate {
                            Text(verbatim: mate.tag).font(.system(size: Theme.Size.callout)).foregroundStyle(Theme.dim)
                        }
                    }
                    Spacer()
                    if let mate {
                        Button(t("New session"), systemImage: "plus") { go(.clear(mate: mate.id), title: "") }
                            .buttonStyle(ChipStyle())
                            .accessibilityHint(t("Saves this session and starts a new one"))
                    }
                }
                if let sessions {
                    if sessions.isEmpty {
                        Text("No sessions yet.").font(.system(size: 14)).foregroundStyle(Theme.dim)
                    } else {
                        VStack(spacing: 0) {
                            ForEach(Array(sessions.enumerated()), id: \.element.id) { i, s in
                                if i > 0 { Rectangle().fill(Theme.line).frame(height: 1) }
                                let current = s.id == mate?.session
                                SessionRow(session: s, current: current,
                                           onResume: current ? nil : { go(.resume(mate: mateId, session: s.id), title: s.title) })
                                    .transition(Motion.leave(.trailing, reduce: reduceMotion))
                            }
                        }
                        .card(16)
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 24)
                }
                if !backlog.isEmpty {
                    SectionLabel(title: t("From the backlog"), count: backlog.count)
                    VStack(spacing: 0) {
                        ForEach(Array(backlog.enumerated()), id: \.element.id) { i, s in
                            if i > 0 { Rectangle().fill(Theme.line).frame(height: 1) }
                            HStack(spacing: 10) {
                                BacklogRow(session: s)
                                Button(t("Pick up")) { go(.pickUp(session: s.id, mate: mateId), title: s.title) }
                                    .buttonStyle(ChipStyle())
                                    .accessibilityLabel(t("Pick up “{title}”", ["title": s.title]))
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .transition(Motion.leave(.trailing, reduce: reduceMotion))
                        }
                    }
                    .card(16)
                }
                if !runs.isEmpty {
                    SectionLabel(title: t("Runs"), count: runs.count)
                    VStack(spacing: 0) {
                        ForEach(Array(runs.enumerated()), id: \.element.id) { i, r in
                            if i > 0 { Rectangle().fill(Theme.line).frame(height: 1) }
                            RunRow(run: r)
                        }
                    }
                    .card(16)
                }
            }
            .padding(20)
            .animation(reduceMotion ? nil : Motion.settle, value: sessions?.map(\.id))
            .animation(reduceMotion ? nil : Motion.settle, value: backlog.map(\.id))
        }
        .presentationBackground(Theme.bg)
        .presentationDragIndicator(.visible)
        .task {
            await model.loadSessions(of: mateId)
            if let n = model.board.mates[mateId]?.workspace { await model.loadProject(n) }
        }
    }

    /// The mate moves to other work, and its conversation shows it.
    private func go(_ m: SessionMove, title: String) {
        model.move(m, title: title)
        dismiss()
    }
}

/// One session: its title, what it did or said last, Resume unless the mate
/// is in it, and Reassign.
struct SessionRow: View {
    @EnvironmentObject var model: AppModel
    let session: SessionView
    let current: Bool
    var onResume: (() -> Void)?

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(verbatim: session.title).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                    if current {
                        Text("current")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Theme.running)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Theme.running.opacity(0.12), in: Capsule())
                    }
                }
                if let line = session.outcome ?? session.lastMessage, !line.isEmpty {
                    Text(verbatim: line).font(.system(size: 13)).foregroundStyle(Theme.dim).lineLimit(2)
                }
                // The badge says current; the rest say where they stand.
                Text(verbatim: current ? Theme.ago(session.updatedAt) : "\(Self.state(session.state)) · \(Theme.ago(session.updatedAt))")
                    .font(Theme.mono(11.5))
                    .foregroundStyle(Theme.faint)
            }
            Spacer(minLength: 4)
            if let onResume {
                Button(action: onResume) {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Theme.text)
                        .frame(width: 40, height: 40)
                        .background(Theme.raised, in: Circle())
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Resume “{title}”", ["title": session.title]))
            }
            ReassignMenu(project: session.workspace, except: session.mateId) { model.reassign(session: session, to: $0) } label: {
                Image(systemName: "arrow.triangle.swap")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .frame(width: 40, height: 40)
                    .background(Theme.raised, in: Circle())
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel(t("Reassign “{title}” to…", ["title": session.title]))
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    static func state(_ s: SessionState) -> String {
        switch s {
        case .active: return t("current")
        case .waiting: return t("waiting")
        case .done: return t("saved")
        case .archived: return t("archived")
        case .backlog: return t("backlog")
        }
    }
}

/// A run still going: its headline, who has its current step, and Reassign.
struct RunRow: View {
    @EnvironmentObject var model: AppModel
    let run: RunView

    var body: some View {
        let holder = run.active?.mateId
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: run.title).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                Text(holder.map { t("now with {name}", ["name": model.tag($0)]) } ?? "")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.dim)
                    .lineLimit(1)
            }
            Spacer(minLength: 4)
            ReassignMenu(project: run.active?.workspace ?? 1, except: holder) { model.reassign(run: run, to: $0) } label: {
                Image(systemName: "arrow.triangle.swap")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .frame(width: 40, height: 40)
                    .background(Theme.raised, in: Circle())
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel(t("Reassign the current step of “{run}”…", ["run": run.title]))
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }
}
