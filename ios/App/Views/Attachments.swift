import PhotosUI
import SwiftUI
import TtylKit
import UniformTypeIdentifiers

/// The photos and files going with the next message, each uploaded to the
/// Mac as soon as it's picked (`POST /v1/uploads`). Home's field and a
/// mate's input bar each keep one.
@MainActor @Observable
final class Attachments {
    /// The most a message carries (`MAX_ATTACHMENTS` in ttyld).
    static let most = 20

    private(set) var files: [PendingFile] = []
    var pickingPhotos = false
    var pickingFiles = false
    var takingPhoto = false

    var isEmpty: Bool { files.isEmpty }
    var full: Bool { files.count >= Self.most }
    var room: Int { Self.most - files.count }
    var uploading: Bool { files.contains { $0.attachment == nil } }
    /// What the message sends: the ones the Mac has saved.
    var sent: [Attachment] { files.compactMap(\.attachment) }

    func remove(_ id: UUID) { files.removeAll { $0.id == id } }
    func clear() { files = [] }

    func add(_ item: PhotosPickerItem, via model: AppModel) {
        let id = UUID()
        files.append(PendingFile(id: id, name: t("Photo")))
        Task {
            do {
                guard let data = try await item.loadTransferable(type: Data.self) else { throw ComposerError.unreadable }
                // HEIC and the rest go as JPEG, which every agent can look at.
                let ext = item.supportedContentTypes.first?.preferredFilenameExtension?.lowercased() ?? ""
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

/// What goes with the message, above the words: a photo as its thumbnail,
/// a file as its name and size, each with its own ×.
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
                    // Room for the × that sits over each tile's corner.
                    .padding(.horizontal, 12)
                    .padding(.top, 12)
                    .padding(.bottom, 2)
                }
                .transition(Motion.slide(.bottom, reduce: reduceMotion))
            }
        }
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: files.files.map(\.id))
    }
}

private struct PendingTile: View {
    let file: PendingFile
    let onRemove: () -> Void

    var body: some View {
        Group {
            if let thumb = file.thumb {
                Image(uiImage: thumb).resizable().scaledToFill()
                    .frame(width: 52, height: 52)
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: file.name).font(.system(size: 13)).foregroundStyle(Theme.text)
                    if let detail {
                        Text(verbatim: detail).font(.system(size: Theme.Size.caption)).foregroundStyle(Theme.dim)
                    }
                }
                .lineLimit(1)
                .frame(maxWidth: 160, alignment: .leading)
                .padding(.horizontal, 12)
                .frame(height: 52)
                .background(Theme.raised)
            }
        }
        .overlay {
            if file.attachment == nil {
                Color.black.opacity(0.35)
                ProgressView().controlSize(.small).tint(.white)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.edge))
        .overlay(alignment: .topTrailing) {
            Button(action: onRemove) {
                Image(systemName: "xmark").font(.system(size: 8, weight: .bold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 18, height: 18)
                    .background(Theme.raised, in: Circle())
                    .overlay(Circle().stroke(Theme.edge))
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .offset(x: 12, y: -12)
            .accessibilityLabel(t("Remove {name}", ["name": file.name]))
        }
        .accessibilityElement(children: .contain)
    }

    /// `48 KB · log`, once the Mac has it.
    private var detail: String? {
        guard let a = file.attachment else { return nil }
        let size = ByteCountFormatter.string(fromByteCount: a.size, countStyle: .file)
        let ext = (file.name as NSString).pathExtension.lowercased()
        return ext.isEmpty ? size : "\(size) · \(ext)"
    }
}
