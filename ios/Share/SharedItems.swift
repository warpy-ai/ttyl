import Foundation
import UniformTypeIdentifiers
import TtylKit

/// Reads what another app shared into `SharedItem`s. Files and pictures are
/// copied into `folder` first: the system's copies go when its callback ends.
enum SharedItems {
    static func load(_ items: [NSExtensionItem], into folder: URL) async -> [SharedItem] {
        var out: [SharedItem] = []
        for (i, p) in items.flatMap({ $0.attachments ?? [] }).enumerated() {
            out += await load(p, into: folder.appendingPathComponent(String(i), isDirectory: true))
        }
        return SharedItem.deduped(out)
    }

    private static func load(_ p: NSItemProvider, into folder: URL) async -> [SharedItem] {
        if p.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier) {
            return await page(p, into: folder)
        }
        if p.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
            return await copy(p, .image, into: folder).map { [.file($0)] } ?? []
        }
        if p.hasItemConformingToTypeIdentifier(UTType.url.identifier),
           let url = try? await p.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
            if !url.isFileURL { return [.link(url, title: nil, page: nil)] }
            return copy(file: url, into: folder).map { [.file($0)] } ?? []
        }
        if p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
           let text = try? await p.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
            return [.text(text)]
        }
        return await copy(p, .item, into: folder).map { [.file($0)] } ?? []
    }

    /// A page from Safari, as `Preprocess.js` read it: its link, title and
    /// selection, and its text as a file.
    private static func page(_ p: NSItemProvider, into folder: URL) async -> [SharedItem] {
        let dict = try? await p.loadItem(forTypeIdentifier: UTType.propertyList.identifier) as? NSDictionary
        guard let found = dict?[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any],
              let url = (found["url"] as? String).flatMap(URL.init(string:)) else { return [] }
        let title = (found["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        var file: SharedFile?
        if let text = found["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let name = SharedFile.pageName(title: title, host: url.host)
            let to = folder.appendingPathComponent(name)
            if (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil,
               (try? Data(text.utf8).write(to: to)) != nil {
                file = SharedFile(name: name, url: to, size: Int64(text.utf8.count), isImage: false)
            }
        }
        let selection = (found["selection"] as? String) ?? ""
        return [.link(url, title: title, page: file)] + (selection.isEmpty ? [] : [.text(selection)])
    }

    /// Copies the provider's file of `type` into `folder`.
    private static func copy(_ p: NSItemProvider, _ type: UTType, into folder: URL) async -> SharedFile? {
        // The provider's own kind, which names the file (public.heic, not public.image).
        let id = p.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: type) == true } ?? type.identifier
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil else { return nil }
        var url: URL? = await withCheckedContinuation { done in
            _ = p.loadFileRepresentation(forTypeIdentifier: id) { from, _ in
                guard let from else { return done.resume(returning: nil) }
                let to = folder.appendingPathComponent(from.lastPathComponent)
                done.resume(returning: (try? FileManager.default.copyItem(at: from, to: to)) == nil ? nil : to)
            }
        }
        if url == nil {
            // Some apps share a picture they hold in memory, with no file.
            let data: Data? = await withCheckedContinuation { done in
                _ = p.loadDataRepresentation(forTypeIdentifier: id) { data, _ in done.resume(returning: data) }
            }
            let ext = UTType(id)?.preferredFilenameExtension.map { "." + $0 } ?? ""
            let to = folder.appendingPathComponent((p.suggestedName ?? "shared") + ext)
            url = data.flatMap { (try? $0.write(to: to)).map { to } }
        }
        return url.map { shared($0, image: UTType(id)?.conforms(to: .image) == true) }
    }

    /// Copies a file another app shared by its URL into `folder`.
    private static func copy(file url: URL, into folder: URL) -> SharedFile? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let to = folder.appendingPathComponent(url.lastPathComponent)
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil,
              (try? FileManager.default.copyItem(at: url, to: to)) != nil else { return nil }
        return shared(to, image: false)
    }

    private static func shared(_ url: URL, image: Bool) -> SharedFile {
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        let isImage = image || UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true
        return SharedFile(name: url.lastPathComponent, url: url, size: Int64(size), isImage: isImage)
    }
}
