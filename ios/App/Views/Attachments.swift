import Photos
import PhotosUI
import SwiftUI
import TtylKit
import UniformTypeIdentifiers

/// The photos and files going with the next message, each uploaded to the
/// Mac as soon as it's picked (`POST /v1/uploads`), and for the Captain
/// artifacts, which go by id. Home's field and a mate's input bar each keep
/// one; a project's Captain keeps one on the model, so "Ask about this" on
/// an artifact can put it there.
@MainActor @Observable
final class Attachments {
    /// The most a message carries (`MAX_ATTACHMENTS` in ttyld).
    static let most = 20

    private(set) var files: [PendingFile] = []
    var pickingPhotos = false
    var pickingFiles = false
    var takingPhoto = false
    /// Something was put here from elsewhere: the field takes the keyboard.
    var wantsFocus = false
    /// Words the Mac never got, on their way back to the field.
    var unsent: String?

    var isEmpty: Bool { files.isEmpty }
    var full: Bool { files.count >= Self.most }
    var room: Int { Self.most - files.count }
    var uploading: Bool { files.contains { $0.attachment == nil } }
    /// What the message sends: the ones the Mac has saved.
    var sent: [Attachment] { files.compactMap(\.attachment) }

    func remove(_ id: UUID) { files.removeAll { $0.id == id } }
    func clear() { files = [] }

    /// A message that didn't go out comes back, before what was picked since.
    func putBack(_ text: String, _ sent: [PendingFile]) {
        files = Array((sent + files).prefix(Self.most))
        if !text.isEmpty { unsent = text }
    }

    #if DEBUG
    /// The demo's: a file the made-up Mac already has.
    func add(saved: Attachment, thumb: UIImage? = nil) {
        files.append(PendingFile(id: UUID(), name: saved.name, thumb: thumb, attachment: saved))
    }
    #endif

    /// An artifact, by id: nothing to upload, the Mac has it.
    func add(artifact a: ArtifactView) {
        guard !full, !files.contains(where: { $0.attachment?.artifact == a.id }) else { return }
        files.append(PendingFile(id: UUID(), name: a.title, attachment: Attachment(
            name: a.title, path: "", kind: a.kind == .image ? .image : .file, size: 0, artifact: a.id)))
    }

    func add(_ item: PhotosPickerItem, via model: AppModel) {
        addPhoto(via: model) {
            guard let data = try await item.loadTransferable(type: Data.self) else { throw ComposerError.unreadable }
            return (data, item.supportedContentTypes.first)
        }
    }

    /// One of your recent photos, from the library in the `+` sheet.
    func add(_ asset: PHAsset, via model: AppModel) {
        addPhoto(via: model) {
            try await withCheckedThrowingContinuation { done in
                let options = PHImageRequestOptions()
                options.isNetworkAccessAllowed = true
                options.version = .current
                PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, uti, _, _ in
                    if let data { done.resume(returning: (data, uti.flatMap { UTType($0) })) } else { done.resume(throwing: ComposerError.unreadable) }
                }
            }
        }
    }

    private func addPhoto(via model: AppModel, load: @escaping () async throws -> (Data, UTType?)) {
        let id = UUID()
        files.append(PendingFile(id: id, name: t("Photo")))
        Task {
            do {
                let (data, type) = try await load()
                // HEIC and the rest go as JPEG, which every agent can look at.
                let ext = type?.preferredFilenameExtension?.lowercased() ?? ""
                let keep = ["png", "jpg", "jpeg", "gif", "webp"].contains(ext)
                let image = UIImage(data: data)
                guard let bytes = keep ? data : image?.jpegData(compressionQuality: 0.85) else { throw ComposerError.unreadable }
                let name = "photo-\(Self.stamp()).\(keep ? ext : "jpg")"
                update(id) { $0.name = name; $0.thumb = image?.preparingThumbnail(of: CGSize(width: 160, height: 160)) }
                let saved = try await model.upload(bytes, name: name)
                update(id) { $0.attachment = saved }
            } catch {
                remove(id)
                model.show(error)
            }
        }
    }

    /// A photo just taken with the camera.
    func add(_ image: UIImage, via model: AppModel) {
        let id = UUID()
        let name = "photo-\(Self.stamp()).jpg"
        files.append(PendingFile(id: id, name: name, thumb: image.preparingThumbnail(of: CGSize(width: 160, height: 160))))
        Task {
            do {
                guard let bytes = image.jpegData(compressionQuality: 0.85) else { throw ComposerError.unreadable }
                let saved = try await model.upload(bytes, name: name)
                update(id) { $0.attachment = saved }
            } catch {
                remove(id)
                model.show(error)
            }
        }
    }

    func add(_ url: URL, via model: AppModel) {
        let id = UUID()
        let name = url.lastPathComponent
        files.append(PendingFile(id: id, name: name))
        Task {
            do {
                let data = try await Task.detached {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                       size > maxUploadBytes {
                        throw ComposerError.tooLarge(name)
                    }
                    return try Data(contentsOf: url)
                }.value
                if AppModel.isImage(name), let image = UIImage(data: data) {
                    update(id) { $0.thumb = image.preparingThumbnail(of: CGSize(width: 160, height: 160)) }
                }
                let saved = try await model.upload(data, name: name)
                update(id) { $0.attachment = saved }
            } catch {
                remove(id)
                model.show(error)
            }
        }
    }

    private func update(_ id: UUID, _ change: (inout PendingFile) -> Void) {
        guard let i = files.firstIndex(where: { $0.id == id }) else { return }
        change(&files[i])
    }

    private static func stamp() -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        return f.string(from: Date())
    }
}

/// A photo or file on its way to the Mac, then waiting for the send.
struct PendingFile: Identifiable, Equatable {
    let id: UUID
    var name: String
    var thumb: UIImage?
    /// Where the Mac saved it; `nil` while it uploads.
    var attachment: Attachment?
}

enum ComposerError: LocalizedError {
    case unreadable
    case tooLarge(String)
    var errorDescription: String? {
        switch self {
        case .unreadable: return t("Couldn't read that photo.")
        case .tooLarge(let name): return t("{name} is over 25 MB.", ["name": name])
        }
    }
}

extension View {
    /// The photo library, the camera and the Files picker behind
    /// `Attachments`' `pickingPhotos`, `takingPhoto` and `pickingFiles`. `done` runs when either closes.
    func attachPickers(_ files: Attachments, done: @escaping () -> Void = {}) -> some View {
        modifier(AttachPickers(files: files, done: done))
    }
}

private struct AttachPickers: ViewModifier {
    @EnvironmentObject var model: AppModel
    @Bindable var files: Attachments
    let done: () -> Void
    @State private var photos: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: $files.pickingPhotos, selection: $photos,
                          maxSelectionCount: max(1, files.room), matching: .images)
            .onChange(of: photos) { _, picked in
                guard !picked.isEmpty else { return }
                photos = []
                for item in picked { files.add(item, via: model) }
            }
            .fileImporter(isPresented: $files.pickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                switch result {
                case .success(let urls): for url in urls.prefix(files.room) { files.add(url, via: model) }
                case .failure(let error): model.show(error)
                }
            }
            .fullScreenCover(isPresented: $files.takingPhoto) {
                Camera { image in
                    files.takingPhoto = false
                    if let image { files.add(image, via: model) }
                }
                .ignoresSafeArea()
            }
            .onChange(of: files.pickingPhotos || files.pickingFiles || files.takingPhoto) { _, picking in
                guard !picking else { return }
                Task {
                    // Once the sheet has gone: focus asked for while it leaves is dropped.
                    try? await Task.sleep(for: .milliseconds(400))
                    done()
                }
            }
    }
}

/// The system camera, for one photo. `done` gets it, or nil when cancelled.
struct Camera: UIViewControllerRepresentable {
    /// False in the Simulator and on a device whose camera is restricted.
    static var available: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    let done: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(done: @escaping (UIImage?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

/// What goes with the message, above the words (canvas I5, frame 2): an
/// 88 pt tile each, a photo as itself, a file or an artifact as its icon
/// over its name, each with an × in its corner.
struct AttachTray: View {
    let files: Attachments
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 0) {
            if !files.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(files.files) { f in
                            PendingTile(file: f) { files.remove(f.id) }
                                .transition(.opacity.combined(with: .scale(scale: reduceMotion ? 1 : 0.85)))
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.top, 12)
                    .padding(.bottom, 4)
                }
                .transition(Motion.slide(.bottom, reduce: reduceMotion))
            }
        }
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: files.files.map(\.id))
    }
}

/// The canvas's icons for attachments, on its 24 pt grid.
enum AttachIcon {
    static let camera = "M4 8h4l2-3h4l2 3h4v11H4zM12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7"
    static let photo = "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01"
    static let file = "M6 3h8l4 4v14H6zM14 3v4h4"
    static let x = "M6 6l12 12M18 6L6 18"
    static let send = "M12 19V5M6 11l6-6 6 6"
}

private struct PendingTile: View {
    let file: PendingFile
    let onRemove: () -> Void

    var body: some View {
        AttachTile(name: file.name, artifact: file.attachment?.artifact != nil, thumb: file.thumb)
            .overlay {
                if file.attachment == nil {
                    Color.black.opacity(0.35)
                    ProgressView().controlSize(.small).tint(.white)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(alignment: .topTrailing) {
                Button(action: onRemove) {
                    PathIcon(d: AttachIcon.x).stroke(Theme.text, size: 12, width: 2.4)
                        .frame(width: 22, height: 22)
                        .background(Theme.bg.opacity(0.78), in: Circle())
                        .padding(5)
                        .frame(width: 44, height: 44, alignment: .topTrailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Remove {name}", ["name": file.name]))
            }
            .accessibilityElement(children: .contain)
    }
}

/// One attachment as the canvas draws it (I5): a photo filling the tile, a
/// file or an artifact as its icon at the top and its name at the foot, or,
/// `wide`, side by side in a short tile. A hairline inside the edge.
struct AttachTile: View {
    let name: String
    var artifact = false
    var thumb: UIImage?
    var width: CGFloat = 88
    var height: CGFloat = 88

    private var wide: Bool { height < 70 }

    var body: some View {
        Group {
            if let thumb {
                Color.clear.overlay(Image(uiImage: thumb).resizable().scaledToFill())
            } else if wide {
                HStack(spacing: 8) {
                    icon(18)
                    label
                }
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .background(Theme.raised)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    icon(20)
                    Spacer(minLength: 0)
                    label
                }
                .padding(10)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .background(Theme.raised)
            }
        }
        .frame(width: width, height: height)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.edge, lineWidth: 1))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: name))
    }

    private func icon(_ size: CGFloat) -> some View {
        PathIcon(d: artifact ? PathIcon.artifacts : AttachIcon.file).stroke(Theme.dim, size: size)
    }

    private var label: some View {
        Text(verbatim: name)
            .font(Theme.sans(Theme.Step.cap.size, .medium, relativeTo: .caption))
            .foregroundStyle(Theme.text.opacity(0.85))
            .lineLimit(1)
            .truncationMode(.tail)
    }
}
