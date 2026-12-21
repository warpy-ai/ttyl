import Photos
import SwiftUI
import TtylKit

/// The Captain's `+` sheet (canvas I5, frame 1): Camera, Photos, Files and
/// Artifacts across the top; under them your recent photos, or the
/// project's artifacts, to pick from; one button says how many you picked.
/// Camera, Files and Photos (from Recent) leave the sheet for the system's
/// own; what you pick lands in the Captain's tray above the input.
struct AttachSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let n: Int
    let files: Attachments
    /// What the sheet hands to the composer once it has gone.
    @Binding var then: AttachSheet.Then?

    enum Then { case camera, files, photos }
    private enum Pane { case photos, artifacts }

    @State private var pane: Pane = .photos
    /// Picked photos by `localIdentifier`, in the order picked.
    @State private var photos: [String] = []
    @State private var assets: [String: PHAsset] = [:]
    @State private var recentPhotos = RecentPhotos()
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
        // `-demoAttach sheet`: the canvas's tiles, the second picked.
        // `-demoAttach artifacts`: the sheet on its Artifacts pane, the launch plan picked.
        .onAppear {
            if Demo.isOn, Demo.canvasAttach == "sheet" { photos = [RecentPhotos.demo[1]] }
            if Demo.isOn, Demo.canvasAttach == "artifacts" { pane = .artifacts; artifacts = ["ca3"] }
        }
        #endif
    }

    // ---- the sources --------------------------------------------------------

    private var sources: some View {
        HStack {
            source(t("Camera"), AttachIcon.camera, on: false) { leave(.camera) }
                .disabled(!Camera.available || files.full)
            Spacer(minLength: 0)
            // From Recent, the whole library, which needs no access to it.
            source(t("Photos"), AttachIcon.photo, on: pane == .photos) {
                if pane == .photos { leave(.photos) } else { pane = .photos }
            }
            .disabled(pane == .photos && files.full)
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
            if pane == .photos, recentPhotos.access == .on {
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

    /// Your newest photos, three to a row, numbered in the order picked.
    @ViewBuilder
    private var recent: some View {
        switch recentPhotos.access {
        case .unknown:
            Color.clear.task {
                await recentPhotos.load(screenshots: screenshots)
                #if DEBUG
                // `-demoAttach photos`: your own library, the newest picked.
                if Demo.isOn, Demo.canvasAttach == "photos", let a = recentPhotos.assets.first {
                    photos = [a.localIdentifier]
                    assets[a.localIdentifier] = a
                }
                #endif
            }
        case .off:
            HStack(spacing: 8) {
                Text(t("Photos access is off."))
                    .type(.sub).foregroundStyle(Theme.dim)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let settings = URL(string: UIApplication.openSettingsURLString) {
                    Button(t("Settings")) { openURL(settings) }
                        .buttonStyle(ChipStyle())
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
        case .on:
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 3), spacing: 6) {
                    ForEach(recentPhotos.assets, id: \.localIdentifier) { a in
                        tile(a.localIdentifier) { PhotoThumb(asset: a, images: recentPhotos.images) }
                    }
                    ForEach(recentPhotos.placeholders, id: \.self) { id in
                        tile(id) { RecentPhotos.fill(id) }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 108)
            }
            .onChange(of: screenshots) { _, on in Task { await recentPhotos.load(screenshots: on) } }
        }
    }

    private func tile(_ id: String, @ViewBuilder _ thumb: () -> some View) -> some View {
        let at = photos.firstIndex(of: id)
        return Button {
            if let at {
                photos.remove(at: at)
            } else if picked < files.room {
                photos.append(id)
                assets[id] = recentPhotos.assets.first { $0.localIdentifier == id }
            }
        } label: {
            Color.clear
                .aspectRatio(1, contentMode: .fit)
                .overlay { thumb() }
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .overlay(alignment: .topTrailing) {
                    PickMark(order: at.map { $0 + 1 }).shadow(color: .black.opacity(0.4), radius: 2).padding(6)
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(t("Photo")))
        .accessibilityAddTraits(at != nil ? .isSelected : [])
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
            for id in photos { if let a = assets[id] { files.add(a, via: model) } }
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
                .background(Theme.surface, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(picked == 0)
        .padding(.horizontal, 20)
        // Rows scrolling under the button fade out instead of stopping hard.
        .background {
            VStack(spacing: 0) {
                LinearGradient(colors: [Theme.surface.opacity(0), Theme.surface], startPoint: .top, endPoint: .bottom)
                    .frame(height: 24)
                Theme.surface.ignoresSafeArea(edges: .bottom)
            }
            .padding(.top, -24)
            .allowsHitTesting(false)
        }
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

/// The newest photos in your library, or only its screenshots, from
/// PhotoKit. Access is asked for the first time the sheet opens; limited
/// access shows what you allowed.
@MainActor @Observable
final class RecentPhotos {
    enum Access { case unknown, on, off }
    private(set) var access = Access.unknown
    private(set) var assets: [PHAsset] = []
    /// The canvas's made-up tiles, for `-demoAttach sheet`.
    private(set) var placeholders: [String] = []
    @ObservationIgnored let images = PHCachingImageManager()
    static let thumb = CGSize(width: 360, height: 360)

    func load(screenshots: Bool) async {
        #if DEBUG
        if Demo.isOn, Demo.canvasAttach == "sheet" { placeholders = Self.demo; access = .on; return }
        #endif
        var status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        if status == .notDetermined { status = await PHPhotoLibrary.requestAuthorization(for: .readWrite) }
        guard status == .authorized || status == .limited else { access = .off; return }
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        options.fetchLimit = 90
        if screenshots {
            options.predicate = NSPredicate(format: "(mediaSubtypes & %d) != 0", Int(PHAssetMediaSubtype.photoScreenshot.rawValue))
        }
        let found = PHAsset.fetchAssets(with: .image, options: options)
        var list: [PHAsset] = []
        found.enumerateObjects { a, _, _ in list.append(a) }
        images.stopCachingImagesForAllAssets()
        images.startCachingImages(for: list, targetSize: Self.thumb, contentMode: .aspectFill, options: nil)
        assets = list
        access = .on
    }

    static let demo = (0..<9).map { "demo-\($0)" }

    /// The canvas's tiles: dark gradients, warm, green, blue and violet.
    static func fill(_ id: String) -> some View {
        let pairs: [(Int, Int)] = [(0x3A2F2A, 0x201916), (0x26322A, 0x151B17), (0x2B3A4A, 0x1A222C),
                                   (0x2E2A3A, 0x19171F), (0x2E2A3A, 0x19171F), (0x3A2F2A, 0x201916),
                                   (0x2B3A4A, 0x1A222C), (0x2B3A4A, 0x1A222C), (0x2B3A4A, 0x1A222C)]
        let (a, b) = pairs[(demo.firstIndex(of: id) ?? 0) % pairs.count]
        func color(_ v: Int) -> Color {
            Color(red: Double(v >> 16 & 0xFF) / 255, green: Double(v >> 8 & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
        }
        return LinearGradient(colors: [color(a), color(b)], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

/// A recent photo's thumbnail, from the sheet's caching manager.
private struct PhotoThumb: View {
    let asset: PHAsset
    let images: PHCachingImageManager
    @State private var image: UIImage?
    @State private var request: PHImageRequestID?

    var body: some View {
        Theme.raised
            .overlay { if let image { Image(uiImage: image).resizable().scaledToFill() } }
            .onAppear {
                request = images.requestImage(for: asset, targetSize: RecentPhotos.thumb,
                                              contentMode: .aspectFill, options: nil) { got, _ in
                    if let got { image = got }
                }
            }
            .onDisappear { if let request { images.cancelImageRequest(request) } }
    }
}

/// What you sent the Captain, above your words (canvas I5, frame 3): each
/// photo a 120 pt tile, files and artifacts two to a column of short
/// tiles beside them. A photo opens full size, a file in the file viewer,
/// an artifact in its own.
struct SentAttachments: View {
    @EnvironmentObject var model: AppModel
    /// Your line that sent them, which the Mac serves them by.
    let message: String
    let attachments: [Attachment]
    @State private var opened: FileSource?
    @State private var artifact: OpenArtifact?

    var body: some View {
        let photos = attachments.filter { $0.kind == .image && $0.artifact == nil }
        let rest = attachments.filter { $0.kind != .image || $0.artifact != nil }
        let columns = stride(from: 0, to: rest.count, by: 2).map { Array(rest[$0..<min($0 + 2, rest.count)]) }
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 6) {
                ForEach(photos, id: \.path) { a in
                    SentPhoto(attachment: a) { opened = .mac(a) }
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
        .sheet(item: $opened) { s in FileSheet(source: s) }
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
        } else if a.kind == .file, let i = attachments.firstIndex(of: a) {
            Button { opened = .attached(messageId: message, index: i, a) } label: { tile }
                .buttonStyle(.plain)
                .accessibilityHint(Text(t("Opens the file")))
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
