import SwiftUI
import TtylKit

/// Pinched out from home: every workspace as a section with its mates in
/// rows, helpers tucked under their parent. Tap a row to open the mate, + to
/// start one in that workspace, the chevron to fold a section. Hold a row
/// for its actions, or drag it onto another workspace to move it there.
struct WorkspacesView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Folded workspaces, as "1,3".
    @AppStorage("workspaces.collapsed") private var collapsedRaw = ""
    @State private var target: Int?
    @State private var newIn: NewIn?

    struct NewIn: Identifiable { let n: Int; var id: Int { n } }

    private var collapsed: Set<Int> { Set(collapsedRaw.split(separator: ",").compactMap { Int($0) }) }

    var body: some View {
        let groups = model.board.workspaceGroups
        let next = (groups.map(\.workspace.n).max() ?? 0) + 1
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Workspaces").font(.system(size: 30, weight: .bold))
                    Text(verbatim: model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host)
                        .font(Theme.mono(12)).foregroundStyle(Theme.faint)
                }
                Spacer()
                Button { dismiss() } label: { GlassIcon(systemName: "xmark") }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("Done")
            }
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 6)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 22) {
                    ForEach(groups) { g in section(g.workspace, g.mates) }
                    if next <= 9 {
                        Text(t("Drop here for a new workspace {n}", ["n": next]))
                            .font(.system(size: 13)).foregroundStyle(Theme.faint)
                            .frame(maxWidth: .infinity, minHeight: 64)
                            .background(target == next ? Theme.running.opacity(0.08) : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 26, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous)
                                .stroke(target == next ? Theme.running : Color.white.opacity(0.08),
                                        style: StrokeStyle(lineWidth: 1.2, dash: [5, 4])))
                            .modifier(DropTarget(n: next, target: $target))
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
            }
        }
        .background(Theme.bg)
        .gesture(MagnifyGesture().onEnded { v in if v.magnification > 1.2 { dismiss() } })
        .sheet(item: $newIn) { w in NewMateSheet(initialWorkspace: w.n).presentationDetents([.large]) }
    }

    // ---- a workspace ---------------------------------------------------------

    private func section(_ w: Workspace, _ mates: [Mate]) -> some View {
        let folded = collapsed.contains(w.n)
        let needs = mates.filter { model.board.priority(of: $0) <= 2 }.count
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Button { toggle(w.n) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(Theme.faint)
                            .rotationEffect(.degrees(folded ? 0 : 90))
                        Text(verbatim: "\(w.n)")
                            .font(Theme.mono(12, .semibold))
                            .foregroundStyle(Theme.dim)
                            .frame(width: 22, height: 22)
                            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        Text(w.name ?? t("Workspace {n}", ["n": w.n]))
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(Theme.text)
                            .lineLimit(1)
                        if needs > 0 {
                            Text(verbatim: "\(needs)")
                                .font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.bg)
                                .padding(.horizontal, 6).frame(minWidth: 19, minHeight: 19)
                                .background(Theme.ask, in: Capsule())
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(folded ? t("Show {name}", ["name": w.name ?? t("Workspace {n}", ["n": w.n])])
                                           : t("Hide {name}", ["name": w.name ?? t("Workspace {n}", ["n": w.n])]))
                Spacer()
                Text(verbatim: "\(mates.count)").font(Theme.mono(12)).foregroundStyle(Theme.faint)
                Button { newIn = NewIn(n: w.n) } label: { GlassIcon(systemName: "plus", size: 34) }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel(t("New mate in {name}", ["name": w.name ?? t("Workspace {n}", ["n": w.n])]))
            }
            .padding(.horizontal, 4)
            if !folded {
                VStack(spacing: 0) {
                    if mates.isEmpty {
                        Text("Empty").font(.system(size: 14)).foregroundStyle(Theme.faint)
                            .frame(maxWidth: .infinity, minHeight: 56)
                    }
                    ForEach(Array(mates.enumerated()), id: \.element.id) { i, m in
                        if i > 0 { Divider().overlay(Theme.line).padding(.leading, 70) }
                        row(m)
                        ForEach(model.board.helpers(of: m.id)) { h in
                            Divider().overlay(Theme.line).padding(.leading, 70)
                            row(h, helper: true)
                        }
                    }
                }
                .kitCard(26, border: target == w.n ? Theme.running : .white.opacity(0.07))
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .modifier(DropTarget(n: w.n, target: $target))
    }

    private func toggle(_ n: Int) {
        var s = collapsed
        if s.contains(n) { s.remove(n) } else { s.insert(n) }
        withAnimation(Motion.pick(Motion.smooth, reduce: reduceMotion)) {
            collapsedRaw = s.sorted().map(String.init).joined(separator: ",")
        }
        Haptic.tap()
    }

    // ---- a mate --------------------------------------------------------------

    private func row(_ m: Mate, helper: Bool = false) -> some View {
        let state = model.board.bubble(of: m)
        return Button { open(m) } label: {
            HStack(spacing: 12) {
                MateTile(mate: m, state: state, size: helper ? 30 : 40)
                    .frame(width: 40)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(helper ? (m.statusNote ?? m.label) : m.label)
                            .font(.system(size: helper ? 14.5 : 16, weight: .semibold))
                            .foregroundStyle(Theme.text)
                            .lineLimit(1)
                        if !helper {
                            Text(verbatim: "#\(m.number)").font(Theme.mono(12)).foregroundStyle(Theme.faint)
                        }
                    }
                    if let step = model.board.liveTurn(of: m.id)?.currentStep {
                        Text(step.text).font(Theme.mono(12)).foregroundStyle(Theme.running)
                            .lineLimit(1).shimmer()
                    } else if let line = subtitle(m, state) {
                        Text(line).font(.system(size: 13.5)).foregroundStyle(Theme.dim).lineLimit(1)
                    }
                }
                Spacer(minLength: 6)
                VStack(alignment: .trailing, spacing: 3) {
                    Text(Self.word(state)).font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.dot(state) ?? Theme.faint)
                    Text(verbatim: Theme.ago(m.statusSince)).font(Theme.mono(11.5)).foregroundStyle(Theme.faint)
                }
            }
            .padding(.leading, helper ? 28 : 14)
            .padding(.trailing, 16)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .draggable(m.id) { MateTile(mate: m, state: state, size: 48) }
        .contextMenu {
            Button("Open", systemImage: "arrow.up.right") { open(m) }
            if m.status == .running {
                Button("Stop", systemImage: "stop.fill") { model.stop(m.id) }
            }
            if !helper {
                if state == .later {
                    Button("Bring back", systemImage: "sun.max") { model.bringBack(m.id) }
                } else {
                    Button("Later", systemImage: "moon") { model.later(m.id) }
                }
                Button("Settle", systemImage: "checkmark") { model.settle(m.id) }
                Menu {
                    ForEach(model.board.workspaceGroups) { g in
                        if g.workspace.n != m.workspace {
                            Button(g.workspace.name ?? t("Workspace {n}", ["n": g.workspace.n])) {
                                model.move(m.id, to: g.workspace.n)
                            }
                        }
                    }
                } label: {
                    Label("Move to", systemImage: "arrow.right.square")
                }
            }
        }
    }

    private func open(_ m: Mate) {
        let id = m.parent ?? m.id
        dismiss()
        model.path.append(id)
    }

    private func subtitle(_ m: Mate, _ state: BubbleState) -> String? {
        switch state {
        case .ask: return m.helperAsk ?? m.statusNote
        case .error: return m.statusNote
        default: return m.lastReply ?? m.statusNote ?? m.model
        }
    }

    static func word(_ s: BubbleState) -> String {
        switch s {
        case .ask: return t("needs you")
        case .error: return t("error")
        case .reply: return t("replied")
        case .working: return t("working")
        case .settled: return t("settled")
        case .later: return t("later")
        case .held: return t("held")
        }
    }
}

/// Lets a section take a mate dragged from another one.
private struct DropTarget: ViewModifier {
    @EnvironmentObject var model: AppModel
    let n: Int
    @Binding var target: Int?

    func body(content: Content) -> some View {
        content
            .dropDestination(for: String.self) { ids, _ in
                for id in ids { model.move(id, to: n) }
                return !ids.isEmpty
            } isTargeted: { on in
                if on { target = n } else if target == n { target = nil }
            }
    }
}
