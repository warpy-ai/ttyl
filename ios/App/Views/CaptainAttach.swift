import PhotosUI
import SwiftUI
import TtylKit

/// The Captain's `+` sheet (canvas I5, frame 1): Camera, Photos, Files and
/// Artifacts across the top; under them your recent photos, or the
/// project's artifacts, to pick from; one button says how many you picked.
/// Camera and Files leave the sheet for the system's own; what you pick
/// lands in the Captain's tray above the input.
struct AttachSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let n: Int
    let files: Attachments
    /// What the sheet hands to the composer once it has gone.
    @Binding var then: AttachSheet.Then?

    enum Then { case camera, files }
    private enum Pane { case photos, artifacts }

    @State private var pane: Pane = .photos
    @State private var photos: [PhotosPickerItem] = []
    @State private var artifacts: [String] = []
    @State private var screenshots = false

    private var picked: Int { photos.count + artifacts.count }

    var body: some View {
        VStack(spacing: 0) {
            Capsule().fill(Theme.edge).frame(width: 40, height: 5).padding(.top, 8)
            sources.padding(.top, 18).padding(.horizontal, 20)
            header.padding(.top, 22).padding(.bottom, 8).padding(.horizontal, 20)
            Group {
                switch pane {
                case .photos: recent
                case .artifacts: artifactList
                }
            }
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .overlay(alignment: .bottom) { attach }
        .background(Theme.surface.ignoresSafeArea())
        #if DEBUG
        // `-demoAttach artifacts`: the sheet on its Artifacts pane, the launch plan picked.
        .onAppear { if Demo.isOn, Demo.canvasAttach == "artifacts" { pane = .artifacts; artifacts = ["ca3"] } }
        #endif
    }

    // ---- the sources --------------------------------------------------------

    private var sources: some View {
        HStack {
            source(t("Camera"), AttachIcon.camera, on: false) { leave(.camera) }
                .disabled(!Camera.available || files.full)
            Spacer(minLength: 0)
            source(t("Photos"), AttachIcon.photo, on: pane == .photos) { pane = .photos }
            Spacer(minLength: 0)
            source(t("Files"), AttachIcon.file, on: false) { leave(.files) }
                .disabled(files.full)
            Spacer(minLength: 0)
            source(t("Artifacts"), PathIcon.artifacts, on: pane == .artifacts) { pane = .artifacts }
        }
    }

    private func source(_ title: String, _ d: String, on: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 8) {
                PathIcon(d: d).stroke(Theme.text, size: 24)
                    .frame(width: 58, height: 58)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 18))
                Text(verbatim: title).type(.cap).foregroundStyle(Theme.text.opacity(0.85))
            }
            .frame(width: 78)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// Camera and Files open the system's own once the sheet has gone.
    private func leave(_ to: Then) {
        then = to
        dismiss()
    }

    // ---- what to pick from --------------------------------------------------

    private var header: some View {
        HStack {
            Text(pane == .photos ? t("Recent") : t("Artifacts")).type(.section).foregroundStyle(Theme.dim)
            Spacer(minLength: 0)
            if pane == .photos {
                Button { screenshots.toggle() } label: {
                    Text(t("Screenshot")).type(.section)
                        .foregroundStyle(screenshots ? Theme.text : Theme.text.opacity(0.85))
                        .underline(screenshots)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(screenshots ? .isSelected : [])
                .accessibilityHint(Text(t("Shows only screenshots")))
            }
        }
    }

    /// The library in place, newest first, numbered in the order picked.
    /// The system draws it, so no access to the library is asked for.
    private var recent: some View {
        PhotosPicker(selection: $photos, maxSelectionCount: max(1, files.room - artifacts.count),
                     selectionBehavior: .ordered, matching: screenshots ? .screenshots : .images,
                     photoLibrary: .shared()) {
            EmptyView()
        }
        .photosPickerStyle(.inline)
        .photosPickerDisabledCapabilities([.search, .collectionNavigation, .stagingArea, .selectionActions])
        .photosPickerAccessoryVisibility(.hidden, edges: .all)
        .frame(height: 360)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .padding(.horizontal, 20)
        .id(screenshots)
    }

    private var artifactList: some View {
        let list = model.projectArtifacts[n] ?? []
        return ScrollView {
            VStack(spacing: 0) {
                if list.isEmpty {
                    Text(t("No artifacts in this project yet."))
                        .type(.sub).foregroundStyle(Theme.dim)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 12)
                }
                ForEach(list) { a in artifactRow(a) }
            }
            .padding(.horizontal, 8)
            .padding(.bottom, 108)
        }
        .task { await model.loadArtifacts(project: n) }
    }

    private func artifactRow(_ a: ArtifactView) -> some View {
        let at = artifacts.firstIndex(of: a.id)
        let there = files.files.contains { $0.attachment?.artifact == a.id }
        return Button {
            if let at { artifacts.remove(at: at) } else if picked < files.room { artifacts.append(a.id) }
        } label: {
            HStack(spacing: 12) {
                PathIcon(d: PathIcon.artifacts).stroke(Theme.text.opacity(0.85), size: 17)
                    .frame(width: 30, height: 30)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: a.title).type(.sub).fontWeight(.medium).lineLimit(1)
                    Text(verbatim: [a.kind.word, a.maker(model.board), Theme.ago(a.updatedAt)].joined(separator: " · "))
                        .type(.cap).foregroundStyle(Theme.dim).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                PickMark(order: at.map { photos.count + $0 + 1 })
            }
            .padding(.horizontal, 12)
            .frame(height: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(there)
        .opacity(there ? 0.45 : 1)
        .accessibilityAddTraits(at != nil ? .isSelected : [])
    }

    // ---- the button ---------------------------------------------------------

    private var attach: some View {
        Button {
            for item in photos { files.add(item, via: model) }
            for id in artifacts {
                if let a = model.projectArtifacts[n]?.first(where: { $0.id == id }) { files.add(artifact: a) }
            }
            files.wantsFocus = true
            dismiss()
        } label: {
            Text(picked == 1 ? t("Attach 1 item") : picked == 0 ? t("Attach") : t("Attach {n} items", ["n": picked]))
                .type(.row).fontWeight(.semibold)
                .foregroundStyle(Theme.bg)
                .frame(maxWidth: .infinity)
                .frame(height: 54)
                .background(Theme.text, in: Capsule())
                .opacity(picked == 0 ? 0.4 : 1)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(picked == 0)
        .padding(.horizontal, 20)
        .padding(.bottom, 0)
    }
}

/// A pick's mark on a tile: an empty ring, or its number on an ink disc.
private struct PickMark: View {
    let order: Int?

    var body: some View {
        if let order {
            Text(verbatim: "\(order)")
                .font(Theme.sans(13, .semibold, relativeTo: .caption))
                .foregroundStyle(Theme.bg)
                .frame(width: 24, height: 24)
                .background(Theme.text, in: Circle())
        } else {
            Circle().strokeBorder(Theme.text.opacity(0.8), lineWidth: 1.5).frame(width: 22, height: 22)
                .frame(width: 24, height: 24)
        }
    }
}

/// What you sent the Captain, above your words (canvas I5, frame 3): each
/// photo a 120 pt tile, files and artifacts two to a column of short
/// tiles beside them. A photo opens full size, an artifact in its viewer.
struct SentAttachments: View {
    @EnvironmentObject var model: AppModel
    let attachments: [Attachment]
    @State private var photo: FileSource?
    @State private var artifact: OpenArtifact?

    var body: some View {
        let photos = attachments.filter { $0.kind == .image && $0.artifact == nil }
        let rest = attachments.filter { $0.kind != .image || $0.artifact != nil }
        let columns = stride(from: 0, to: rest.count, by: 2).map { Array(rest[$0..<min($0 + 2, rest.count)]) }
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 6) {
                ForEach(photos, id: \.path) { a in
                    SentPhoto(attachment: a) { photo = .mac(a) }
                }
                ForEach(Array(columns.enumerated()), id: \.offset) { _, column in
                    VStack(spacing: 6) {
                        ForEach(column, id: \.self) { a in file(a) }
                    }
                }
            }
        }
        .defaultScrollAnchor(.trailing)
        .scrollBounceBehavior(.basedOnSize)
        .fixedSize(horizontal: false, vertical: true)
        .sheet(item: $photo) { s in FileSheet(source: s) }
        .sheet(item: $artifact) { o in ArtifactSheet(ref: o.ref, latest: o.latest) }
    }

    @ViewBuilder
    private func file(_ a: Attachment) -> some View {
        let tile = AttachTile(name: a.name, artifact: a.artifact != nil, width: 120, height: 57)
        if let id = a.artifact {
            Button {
                let known = model.board.artifacts[id] ?? model.projectArtifacts.values.joined().first { $0.id == id }
                artifact = OpenArtifact(ref: ArtifactRef(id: id, title: a.name, kind: known?.kind ?? .doc,
                                                         version: known?.latest ?? 1),
                                        latest: known?.latest)
            } label: { tile }
                .buttonStyle(.plain)
                .accessibilityHint(Text(t("Opens the artifact")))
        } else {
            tile
        }
    }
}

/// A photo you sent: fetched from the Mac by its path, 120 pt square.
private struct SentPhoto: View {
    @EnvironmentObject var model: AppModel
    let attachment: Attachment
    var onTap: () -> Void
    @State private var image: UIImage?

    var body: some View {
        Button(action: onTap) {
            AttachTile(name: attachment.name, thumb: image, width: 120, height: 120)
                .overlay { if image == nil { ProgressView() } }
        }
        .buttonStyle(.plain)
        .accessibilityHint(Text(t("Opens the image")))
        .task(id: attachment.path) {
            guard image == nil, let url = try? await model.fetch(.mac(attachment)),
                  let data = try? Data(contentsOf: url) else { return }
            image = UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 360, height: 360))
        }
    }
}
