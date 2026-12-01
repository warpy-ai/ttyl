import SwiftUI
import TtylKit

// Artifacts in a conversation (docs/ARTIFACTS-PHASE-1.md, A6): a card per
// published version, and a viewer that keeps up with new ones.

extension ArtifactKind {
    /// An SF Symbol for the card.
    var symbol: String {
        switch self {
        case .doc: return "doc.text"
        case .code: return "chevron.left.forwardslash.chevron.right"
        case .table: return "tablecells"
        case .image: return "photo"
        case .page: return "macwindow"
        case .diagram: return "point.3.connected.trianglepath.dotted"
        }
    }
}

/// One published version of an artifact, as a card that opens it.
struct ArtifactCard: View {
    @EnvironmentObject var model: AppModel
    let ref: ArtifactRef
    @State private var open = false

    var body: some View {
        let latest = model.board.artifacts[ref.id]?.latest
        let newer = latest.flatMap { $0 > ref.version ? $0 : nil }
        Button { open = true } label: {
            HStack(spacing: 12) {
                Image(systemName: ref.kind.symbol)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .frame(width: 40, height: 40)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: ref.title)
                        .font(.system(size: 15, weight: .medium))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    HStack(spacing: 4) {
                        Text(verbatim: "v\(ref.version)").font(Theme.mono(12))
                        if let newer {
                            Text(verbatim: "· " + t("v{n} is newer", ["n": newer]))
                        }
                    }
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.faint)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.faint)
            }
            .padding(10)
            .contentShape(Rectangle())
            .card(14)
            .frame(maxWidth: 360, alignment: .leading)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(ref.title), v\(ref.version)"))
        .accessibilityHint("Opens this version")
        .sheet(isPresented: $open) { ArtifactSheet(ref: ref, latest: latest) }
    }
}

/// An artifact at one version, with a menu of the others. A new version
/// moves it along when it shows the latest; on an older one it stays and
/// offers the new one, and to restore the one on screen. Each version can
/// show what changed since the one before (docs/ARTIFACTS-PHASE-2.md, B7).
struct ArtifactSheet: View {
    @EnvironmentObject var model: AppModel
    let ref: ArtifactRef
    @State private var shown: ArtifactShown
    /// The version on screen and its local copy; kept while the next loads.
    @State private var file: (version: Int, url: URL)?
    @State private var error: String?
    /// The pane picked last; a version that doesn't offer it shows its first.
    @State private var picked: ArtifactPane = .preview
    @State private var restoring = false
    @State private var restoreError: String?

    init(ref: ArtifactRef, latest: Int?) {
        self.ref = ref
        _shown = State(initialValue: .open(at: ref.version, latest: latest))
    }

    private var view: ArtifactView? { model.board.artifacts[ref.id] }

    var body: some View {
        Group {
            if let view, let file {
                let offered = view.panes(at: shown.version)
                let pane = offered.contains(picked) ? picked : offered[0]
                FileViewer(name: view.name, url: file.url, title: view.title, pane: pane) {
                    bar(view, offered: offered, pane: pane)
                } changes: {
                    if let from = view.changesFrom(shown.version) {
                        ArtifactChangesView(id: ref.id, from: from, to: shown.version)
                    }
                }
                .environment(\.artifactID, ref.id)
            } else {
                NavigationStack {
                    VStack(spacing: 12) {
                        if let error {
                            Image(systemName: "exclamationmark.triangle").font(.system(size: 28)).foregroundStyle(Theme.errorText)
                            Text(verbatim: error).multilineTextAlignment(.center).foregroundStyle(Theme.dim)
                        } else {
                            ProgressView()
                        }
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Theme.bg)
                    .navigationTitle(Text(verbatim: ref.title))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton() } }
                }
            }
        }
        .task {
            guard view == nil else { return }
            do { try await model.loadArtifact(ref.id) } catch { self.error = AppModel.describe(error) }
        }
        .task(id: "\(shown.version) \(view?.name ?? "")") {
            guard let name = view?.name else { return }
            let n = shown.version
            do {
                let url = try await model.fetch(.artifact(id: ref.id, version: n, name: name))
                file = (n, url)
            } catch {
                self.error = AppModel.describe(error)
                file = nil
            }
        }
        .onChange(of: view?.latest) { was, latest in
            guard let latest else { return }
            // Opened before the artifact was known: decide now whether it follows.
            shown = was == nil ? .open(at: shown.version, latest: latest) : shown.onLatest(latest)
        }
        .task(id: shown) {
            // "Updated to v<n>" for a moment after it moved on its own.
            guard shown.moved else { return }
            try? await Task.sleep(for: .seconds(2.5))
            if !Task.isCancelled { shown.moved = false }
        }
    }

    private func bar(_ view: ArtifactView, offered: [ArtifactPane], pane: ArtifactPane) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) { versionRow(view) }
            ArtifactGrantsRow(view: view)
            if offered.count > 1 {
                HStack(spacing: 8) {
                    ForEach(offered, id: \.self) { p in
                        Button(p == .preview ? t("Preview") : p == .source ? t("Source") : t("Changes")) { picked = p }
                            .buttonStyle(ChipStyle(selected: p == pane))
                            .accessibilityAddTraits(p == pane ? .isSelected : [])
                    }
                }
            }
            if let restoreError {
                Text(verbatim: restoreError).font(.system(size: 13)).foregroundStyle(Theme.errorText)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Theme.bg)
        .animation(.easeOut(duration: 0.2), value: shown)
    }

    @ViewBuilder
    private func versionRow(_ view: ArtifactView) -> some View {
        Menu {
            Picker(selection: Binding(get: { shown.version }, set: { shown = .open(at: $0, latest: view.latest) })) {
                ForEach(view.versions.reversed(), id: \.n) { v in
                    Text(verbatim: v.n == view.latest
                         ? t("v{n} (latest) · {when}", ["n": v.n, "when": Theme.ago(v.createdAt)])
                         : t("v{n} · {when}", ["n": v.n, "when": Theme.ago(v.createdAt)]))
                        .tag(v.n)
                }
            } label: { EmptyView() }
        } label: {
            HStack(spacing: 4) {
                Text(verbatim: "v\(shown.version)").font(Theme.mono(13))
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 10, weight: .semibold))
            }
        }
        .buttonStyle(ChipStyle())
        .accessibilityLabel("Version")
        if file?.version != shown.version {
            ProgressView().controlSize(.small)
        }
        Spacer(minLength: 0)
        if shown.moved {
            Text(t("Updated to v{n}", ["n": shown.version]))
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(Theme.ok)
                .transition(.opacity)
        } else if let newer = shown.available(view.latest) {
            Button(t("v{n} available", ["n": newer])) {
                shown = .open(at: newer, latest: view.latest)
            }
            .buttonStyle(ChipStyle(selected: true))
        }
        if shown.canRestore(view.latest) {
            Button { restore(view) } label: {
                if restoring { ProgressView().controlSize(.small) } else { Text("Restore") }
            }
            .buttonStyle(ChipStyle())
            .disabled(restoring)
            .accessibilityHint(t("Publish v{n} again as the newest version", ["n": shown.version]))
        }
    }

    private func restore(_ view: ArtifactView) {
        let (n, before) = (shown.version, view.latest)
        restoring = true
        restoreError = nil
        Task {
            do {
                shown = .afterRestore(try await model.restore(ref.id, version: n), before: before)
            } catch {
                restoreError = AppModel.describe(error)
            }
            restoring = false
        }
    }
}

/// What changed from one version to the next, drawn like a pull request's
/// diff: each line with its old and new numbers, removed lines red, added
/// ones green.
struct ArtifactChangesView: View {
    @EnvironmentObject var model: AppModel
    let id: String
    let from: Int
    let to: Int
    @State private var got: (key: String, rows: Result<[DiffRow], Failure>)?

    struct Failure: Error { let message: String }

    private var key: String { "\(from):\(to)" }

    var body: some View {
        Group {
            if let got, got.key == key {
                switch got.rows {
                case .failure(let f):
                    note(f.message, color: Theme.errorText)
                case .success(let rows) where rows.isEmpty:
                    note(t("v{to} is the same as v{from}", ["from": from, "to": to]), color: Theme.dim)
                case .success(let rows):
                    diff(rows)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: key) {
            let key = key
            do {
                let c = try await model.changes(id, from: from, to: to)
                got = (key, .success(DiffRow.rows(of: c.diff)))
            } catch {
                got = (key, .failure(Failure(message: AppModel.describe(error))))
            }
        }
    }

    private func note(_ text: String, color: Color) -> some View {
        Text(verbatim: text)
            .font(.system(size: 15))
            .foregroundStyle(color)
            .multilineTextAlignment(.center)
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func diff(_ rows: [DiffRow]) -> some View {
        let gutter = String(rows.compactMap { max($0.old ?? 0, $0.new ?? 0) }.max() ?? 0).count
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Text(t("Changes from v{from} to v{to}", ["from": from, "to": to]))
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.dim)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, r in row(r, gutter: gutter) }
            }
            .textSelection(.enabled)
            .padding(.vertical, 12)
        }
    }

    @ViewBuilder
    private func row(_ r: DiffRow, gutter: Int) -> some View {
        switch r.kind {
        case .hunk, .note:
            Text(verbatim: r.text)
                .font(Theme.mono(12))
                .foregroundStyle(Theme.faint)
                .lineLimit(1)
                .padding(.horizontal, 14)
                .padding(.vertical, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.raised.opacity(0.6))
        case .add, .del, .ctx:
            let tint = r.kind == .add ? Theme.ok : r.kind == .del ? Theme.error : Color.clear
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: (r.old.map(String.init) ?? "").leftPad(gutter)).foregroundStyle(Theme.held)
                Text(verbatim: (r.new.map(String.init) ?? "").leftPad(gutter)).foregroundStyle(Theme.held)
                Text(verbatim: r.kind == .add ? "+" : r.kind == .del ? "\u{2212}" : " ")
                    .foregroundStyle(r.kind == .ctx ? Theme.faint : tint)
                Text(verbatim: r.text.isEmpty ? " " : r.text)
                    .foregroundStyle(Theme.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(Theme.mono(12.5))
            .padding(.horizontal, 14)
            .padding(.vertical, 1.5)
            .background(tint.opacity(0.14))
            .accessibilityElement(children: .combine)
        }
    }
}
