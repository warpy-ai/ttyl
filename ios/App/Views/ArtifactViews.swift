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
/// offers the new one.
struct ArtifactSheet: View {
    @EnvironmentObject var model: AppModel
    let ref: ArtifactRef
    @State private var shown: ArtifactShown
    /// The version on screen and its local copy; kept while the next loads.
    @State private var file: (version: Int, url: URL)?
    @State private var error: String?

    init(ref: ArtifactRef, latest: Int?) {
        self.ref = ref
        _shown = State(initialValue: .open(at: ref.version, latest: latest))
    }

    private var view: ArtifactView? { model.board.artifacts[ref.id] }

    var body: some View {
        Group {
            if let view, let file {
                FileViewer(name: view.name, url: file.url, title: view.title) { bar(view) }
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

    private func bar(_ view: ArtifactView) -> some View {
        HStack(spacing: 10) {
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
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Theme.bg)
        .animation(.easeOut(duration: 0.2), value: shown)
    }
}
