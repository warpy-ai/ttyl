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

/// An artifact viewer to open over a conversation: the version a card
/// announced, and the newest when it was tapped.
struct OpenArtifact: Identifiable, Equatable {
    let ref: ArtifactRef
    let latest: Int?
    var id: String { ref.id }
}

/// One published version of an artifact, as a card that opens it.
struct ArtifactCard: View {
    @EnvironmentObject var model: AppModel
    let ref: ArtifactRef

    var body: some View {
        let latest = model.board.artifacts[ref.id]?.latest
        let newer = latest.flatMap { $0 > ref.version ? $0 : nil }
        let comments = model.board.openComments(of: ref.id)
        Button { model.artifactOpen = OpenArtifact(ref: ref, latest: latest) } label: {
            HStack(spacing: 12) {
                Image(systemName: ref.kind.symbol)
                    .font(.step(.row))
                    .foregroundStyle(Theme.text)
                    .frame(width: 40, height: 40)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: ref.title)
                        .font(.step(.row))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    HStack(spacing: 4) {
                        Text(verbatim: "v\(ref.version)").font(.step(.code))
                        if let newer {
                            Text(verbatim: "· " + t("v{n} is newer", ["n": newer]))
                        }
                    }
                    .font(.step(.cap))
                    .foregroundStyle(Theme.faint)
                }
                Spacer(minLength: 4)
                if comments > 0 {
                    // Your comments still waiting for the mate (C10).
                    Label { Text(verbatim: "\(comments)") } icon: { Image(systemName: "text.bubble") }
                        .font(.step(.section).monospacedDigit())
                        .foregroundStyle(Theme.text)
                        .padding(.horizontal, 8)
                        .frame(height: 24)
                        .background(Theme.raised, in: Capsule())
                }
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
        .accessibilityLabel(Text(verbatim: "\(ref.title), v\(ref.version)" + (comments > 0 ? ", " + Self.openComments(comments) : "")))
        .accessibilityHint("Opens this version")
    }

    static func openComments(_ n: Int) -> String {
        n == 1 ? t("1 open comment") : t("{n} open comments", ["n": n])
    }
}

/// An artifact at one version, with a menu of the others. A new version
/// moves it along when it shows the latest; on an older one it stays and
/// offers the new one, and to restore the one on screen. Each version can
/// show what changed since the one before (docs/ARTIFACTS-PHASE-2.md, B7).
/// A doc reads a block at a time, with a margin to comment on a line, and
/// its latest version can be edited (docs/ARTIFACTS-PHASE-3.md, C10).
/// From a conversation it is a sheet; from a project, a full screen
/// (canvas I3, `FullScreen`) with the rest behind its menu.
struct ArtifactSheet: View {
    @EnvironmentObject var model: AppModel
    let ref: ArtifactRef
    var screen: FullScreen?
    @State private var shown: ArtifactShown
    /// The version on screen, its local copy and, for a doc, its text; kept
    /// while the next loads.
    @State private var file: (version: Int, url: URL, text: String?)?
    @State private var error: String?
    /// The pane picked last; a version that doesn't offer it shows its first.
    @State private var picked: ArtifactPane = .preview
    @State private var restoring = false
    @State private var restoreError: String?
    @State private var confirmingCancel = false
    /// Full screen: the margin to comment on a line is out.
    @State private var commenting = false

    /// Pushed from a project's screen: back returns to it, and "Ask about
    /// this" (nil without a Captain) is its to do.
    struct FullScreen {
        let project: Int
        let ask: (() -> Void)?
    }

    init(ref: ArtifactRef, latest: Int?, screen: FullScreen? = nil) {
        self.ref = ref
        self.screen = screen
        _shown = State(initialValue: .open(at: ref.version, latest: latest))
    }

    /// As the board has it, else as its project listed it.
    private var view: ArtifactView? {
        model.board.artifacts[ref.id] ?? screen.flatMap { s in model.projectArtifacts[s.project]?.first { $0.id == ref.id } }
    }
    /// Your edit of the doc, which outlasts closing the viewer.
    private var edit: DocEdit { model.edits[ref.id] ?? .viewing }

    var body: some View {
        Group {
            if let screen { full(screen) } else { sheet }
        }
        .task {
            if ref.kind == .doc { await model.loadComments(ref.id) }
            guard view == nil else { return }
            do { try await model.loadArtifact(ref.id) } catch { self.error = AppModel.describe(error) }
        }
        .task(id: "\(shown.version) \(view?.name ?? "")") {
            guard let name = view?.name else { return }
            let n = shown.version
            do {
                let url = try await model.fetch(.artifact(id: ref.id, version: n, name: name))
                file = (n, url, ref.kind == .doc ? try? String(contentsOf: url, encoding: .utf8) : nil)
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

    @ViewBuilder
    private var sheet: some View {
        if let view, let file {
            let offered = view.panes(at: shown.version)
            let pane = offered.contains(picked) ? picked : offered[0]
            let editing = edit != .viewing
            let doc = view.kind == .doc && pane == .preview ? file.text : nil
            FileViewer(name: view.name, url: file.url, title: view.title, pane: pane,
                       owned: editing || pane == .changes || doc != nil) {
                if editing { editBar(view) } else { bar(view, offered: offered, pane: pane) }
            } own: {
                if editing {
                    DocEditorView(view: view, edit: edit) { save() }
                } else if pane == .changes, let from = view.changesFrom(shown.version) {
                    ArtifactChangesView(id: ref.id, from: from, to: shown.version)
                } else if let doc {
                    DocView(id: ref.id, version: file.version, text: doc)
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

    /// Full screen (canvas I3 frame 2): back to the project, the title, and
    /// a menu with the panes, commenting, Edit, Restore, the page's grants
    /// and Share; who made it and when over the doc; "Ask about this" and
    /// the version at the bottom.
    private func full(_ s: FullScreen) -> some View {
        let project = WorkspaceStory.title(s.project, model.board)
        let editing = edit != .viewing
        return VStack(spacing: 0) {
            ArtifactScreenBar(back: project, title: view?.title ?? ref.title) { menu }
            if editing, let view { editBar(view) }
            if let restoreError {
                Text(verbatim: restoreError)
                    .type(.sub)
                    .foregroundStyle(Theme.errorText)
                    .padding(.horizontal, 20)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Group {
                if let view, let file { fullBody(view, file.version, file.url, file.text, project: project) } else { loading }
            }
            .frame(maxHeight: .infinity)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !editing { AskPill(ask: s.ask) { version } }
        }
        .background(Theme.bg.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .environment(\.artifactID, ref.id)
    }

    @ViewBuilder
    private func fullBody(_ view: ArtifactView, _ version: Int, _ url: URL, _ text: String?, project: String) -> some View {
        let offered = view.panes(at: shown.version)
        let pane = offered.contains(picked) ? picked : offered[0]
        let when = view.versions.first { $0.n == version }?.createdAt ?? view.updatedAt
        let meta = [view.maker(model.board), Theme.ago(when), project].joined(separator: " · ")
        if edit != .viewing {
            DocEditorView(view: view, edit: edit) { save() }
        } else if pane == .changes, let from = view.changesFrom(shown.version) {
            ArtifactChangesView(id: ref.id, from: from, to: shown.version)
        } else if view.kind == .doc, pane == .preview, let text {
            DocView(id: ref.id, version: version, text: text, screen: DocView.Screen(meta: meta, commenting: commenting))
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: meta)
                    .type(.cap)
                    .foregroundStyle(Theme.dim)
                    .padding(.horizontal, 20)
                FileBody(name: view.name, url: url, source: pane == .source)
            }
            .padding(.top, 10)
        }
    }

    private var loading: some View {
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
    }

    /// What the bar's menu holds: what the sheet shows in its bar.
    @ViewBuilder
    private var menu: some View {
        if let view, let file {
            let offered = view.panes(at: shown.version)
            let pane = offered.contains(picked) ? picked : offered[0]
            if offered.count > 1 && edit == .viewing {
                Picker(selection: Binding(get: { pane }, set: { picked = $0 })) {
                    ForEach(offered, id: \.self) { p in
                        Text(p == .preview ? t("Preview") : p == .source ? t("Source") : t("Changes")).tag(p)
                    }
                } label: { EmptyView() }
            }
            if view.kind == .doc && pane == .preview && edit == .viewing && !commenting && (model.board.comments[ref.id] ?? []).isEmpty {
                Button { commenting = true } label: { Label(t("Comment on a line"), systemImage: "text.bubble") }
            }
            if let editable, edit == .viewing {
                Button { model.edit(ref.id, .edit(base: editable.base, text: editable.text)) } label: {
                    Label(t("Edit"), systemImage: "pencil")
                }
            }
            if shown.canRestore(view.latest) && !restoring {
                Button { restore(view) } label: {
                    Label(t("Restore v{n}", ["n": shown.version]), systemImage: "clock.arrow.circlepath")
                }
            }
            if view.kind == .page {
                ForEach(view.grants, id: \.self) { grant in
                    Menu {
                        Section(grant.revokes) {
                            Button(role: .destructive) { ArtifactGrantsRow.revoke(grant, on: view, model) } label: { Text("Revoke") }
                        }
                    } label: {
                        Label(grant.held, systemImage: grant.symbol)
                    }
                }
            }
            ShareLink(item: file.url) { Label(t("Share"), systemImage: "square.and.arrow.up") }
        }
    }

    /// The version on screen at the bottom: "v3 of 3", a menu of the others;
    /// a newer one to move to, or that it just moved.
    @ViewBuilder
    private var version: some View {
        if let view {
            if shown.moved {
                Text(t("Updated to v{n}", ["n": shown.version]))
                    .type(.cap)
                    .foregroundStyle(Theme.ok)
                    .transition(.opacity)
            } else if let newer = shown.available(view.latest) {
                Button { shown = .open(at: newer, latest: view.latest) } label: {
                    Text(t("v{n} available", ["n": newer])).type(.cap).foregroundStyle(Theme.text)
                }
                .buttonStyle(.plain)
            } else {
                Menu {
                    Picker(selection: Binding(get: { shown.version }, set: { shown = .open(at: $0, latest: view.latest) })) {
                        ForEach(view.versions.reversed(), id: \.n) { v in
                            Text(verbatim: Self.label(v, latest: view.latest)).tag(v.n)
                        }
                    } label: { EmptyView() }
                } label: {
                    Text(t("v{n} of {latest}", ["n": shown.version, "latest": view.latest]))
                        .type(.cap)
                        .foregroundStyle(Theme.dim)
                }
                .accessibilityLabel("Version")
            }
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
                Text(verbatim: restoreError).font(.step(.sub)).foregroundStyle(Theme.errorText)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Theme.bg)
        .animation(.easeOut(duration: 0.2), value: shown)
    }

    /// While you edit: the version you started from, Cancel and Save.
    private func editBar(_ view: ArtifactView) -> some View {
        let saving = { if case .saving = edit { return true } else { return false } }()
        let canSave = { if case .editing = edit { return true } else { return false } }()
        return HStack(spacing: 8) {
            Text(saving ? t("Saving…") : t("Editing v{n}", ["n": edit.base ?? 0]))
                .font(.step(.chip))
            Text("Markdown").font(.step(.sub)).foregroundStyle(Theme.faint)
            Spacer(minLength: 0)
            Button("Cancel") {
                if edit.dirty { confirmingCancel = true } else { model.edit(ref.id, .cancel) }
            }
            .buttonStyle(ChipStyle())
            .disabled(saving)
            Button { save() } label: {
                if saving { ProgressView().controlSize(.small) } else { Text("Save") }
            }
            .buttonStyle(ChipStyle(primary: true))
            .disabled(!canSave)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Theme.bg)
        // Your text is the one to keep by default.
        .confirmationDialog("Throw away your changes?", isPresented: $confirmingCancel, titleVisibility: .visible) {
            Button("Throw away", role: .destructive) { model.edit(ref.id, .cancel) }
            Button("Keep editing", role: .cancel) {}
        }
    }

    /// The doc's latest version, as you start editing it.
    private var editable: (base: Int, text: String)? {
        guard let view, view.kind == .doc, shown.version == view.latest, let file, file.version == shown.version,
              let text = file.text else { return nil }
        return (file.version, text)
    }

    /// Your text as the next version; on the way the viewer moves to it.
    private func save() {
        guard let base = edit.base else { return }
        Task {
            if let a = await model.saveEdit(ref.id) {
                shown = .afterRestore(a, before: base)
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            }
        }
    }

    @ViewBuilder
    private func versionRow(_ view: ArtifactView) -> some View {
        Menu {
            Picker(selection: Binding(get: { shown.version }, set: { shown = .open(at: $0, latest: view.latest) })) {
                ForEach(view.versions.reversed(), id: \.n) { v in
                    Text(verbatim: Self.label(v, latest: view.latest)).tag(v.n)
                }
            } label: { EmptyView() }
        } label: {
            HStack(spacing: 4) {
                Text(verbatim: "v\(shown.version)").font(.step(.code))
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
                .font(.step(.chip))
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
        if let editable {
            Button("Edit") { model.edit(ref.id, .edit(base: editable.base, text: editable.text)) }
                .buttonStyle(ChipStyle())
                .accessibilityHint("Edit the doc’s Markdown; saving wakes the mate")
        }
    }

    /// A version in the picker, "v4 (latest) · yours · 2m", saying which ones you wrote.
    static func label(_ v: ArtifactVersion, latest: Int) -> String {
        let vars: [String: Any] = ["n": v.n, "when": Theme.ago(v.createdAt)]
        if v.author == .owner {
            return v.n == latest ? t("v{n} (latest) · yours · {when}", vars) : t("v{n} · yours · {when}", vars)
        }
        return v.n == latest ? t("v{n} (latest) · {when}", vars) : t("v{n} · {when}", vars)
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
            .font(.step(.body))
            .foregroundStyle(color)
            .multilineTextAlignment(.center)
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func diff(_ rows: [DiffRow]) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Text(t("Changes from v{from} to v{to}", ["from": from, "to": to]))
                    .font(.step(.chip))
                    .foregroundStyle(Theme.dim)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)
                DiffRowsStack(rows: rows)
            }
            .textSelection(.enabled)
            .padding(.vertical, 12)
        }
    }
}

/// A unified diff's rows, drawn like a pull request's diff: each line with
/// its old and new numbers, removed lines red, added ones green. Shared by
/// `ArtifactChangesView` and the Finished card's PR diff viewer.
struct DiffRowsStack: View {
    let rows: [DiffRow]

    var body: some View {
        let gutter = String(rows.compactMap { max($0.old ?? 0, $0.new ?? 0) }.max() ?? 0).count
        ForEach(Array(rows.enumerated()), id: \.offset) { _, r in row(r, gutter: gutter) }
    }

    @ViewBuilder
    private func row(_ r: DiffRow, gutter: Int) -> some View {
        switch r.kind {
        case .hunk, .note:
            Text(verbatim: r.text)
                .font(.step(.code))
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
            .font(.step(.code))
            .padding(.horizontal, 14)
            .padding(.vertical, 1.5)
            .background(tint.opacity(0.14))
            .accessibilityElement(children: .combine)
        }
    }
}
