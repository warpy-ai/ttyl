import Foundation

// Sharing to ttyl from another app (the share extension, ios/Share): what
// was shared, where it goes, and the one message the Mac gets.

/// The most files one message takes (`MAX_ATTACHMENTS` in ttyld).
public let maxAttachments = 20
/// The largest picture the Mac shows as an image (`MAX_IMAGE_BYTES` in ttyld).
public let maxImageBytes = 10 * 1024 * 1024

/// Something another app shared.
public enum SharedItem: Equatable, Sendable {
    /// Text, as typed or selected there.
    case text(String)
    /// A link. From Safari, also the page's title and its text as a file.
    case link(URL, title: String?, page: SharedFile?)
    /// A file or picture, copied into the extension's own folder.
    case file(SharedFile)
}

extension SharedItem {
    /// The items once repeats go: apps often share a link again as text,
    /// and Safari both its page and the page's bare link.
    public static func deduped(_ items: [SharedItem]) -> [SharedItem] {
        var links = Set<String>(), pages = Set<URL>(), seen = Set<URL>()
        for case .link(let url, let title, let page) in items {
            links.insert(url.absoluteString)
            if title != nil || page != nil { pages.insert(url) }
        }
        return items.filter { item in
            switch item {
            case .text(let s): return !links.contains(s.trimmingCharacters(in: .whitespacesAndNewlines))
            case .link(let url, nil, nil) where pages.contains(url): return false
            case .link(let url, _, _): return seen.insert(url).inserted
            case .file: return true
            }
        }
    }
}

/// A file on this phone, read when it is sent.
public struct SharedFile: Equatable, Hashable, Sendable {
    public var name: String
    public var url: URL
    public var size: Int64
    public var isImage: Bool

    public init(name: String, url: URL, size: Int64, isImage: Bool) {
        self.name = name; self.url = url; self.size = size; self.isImage = isImage
    }

    /// The kinds the Mac shows as images (`image_ext` in ttyld).
    static let macImages: Set<String> = ["png", "jpg", "jpeg", "gif", "webp"]

    /// Whether it goes as it is. A picture the Mac wouldn't show as an image
    /// (HEIC, or over 10 MB) is made a JPEG first.
    public var sendsAsIs: Bool {
        !isImage || (Self.macImages.contains((name as NSString).pathExtension.lowercased()) && size <= maxImageBytes)
    }

    /// Its name once made a JPEG.
    public var jpegName: String { ((name as NSString).deletingPathExtension) + ".jpg" }

    /// The file a page's text goes in: its title, safe as a file name.
    public static func pageName(title: String?, host: String?) -> String {
        let raw = [title, host].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty } ?? "page"
        let safe = raw.map { "/:\\\n\r\t".contains($0) ? "-" : $0 }
        return String(String(safe).prefix(80)).trimmingCharacters(in: .whitespaces) + ".txt"
    }
}

/// How shared pictures go: as images, for a model that reads them, or as
/// the text read from them on the phone.
public enum ImagesAs: Equatable, Sendable {
    case images, text
}

/// Where a share goes: an ask of a workspace, where ttyld picks the mate
/// (or starts one), one of its mates directly, its backlog, or a new mate
/// in a workspace.
public enum ShareTarget: Hashable, Sendable {
    case workspace(Int)
    case mate(String, in: Int)
    case backlog(in: Int)
    case newMate(in: Int)

    public var workspace: Int {
        switch self {
        case .workspace(let n), .mate(_, let n), .backlog(let n), .newMate(let n): return n
        }
    }

    /// The message to `POST /v1/messages`, with the uploads it carries.
    public func request(_ text: String, attachments: [Attachment]) -> SendMessage {
        var m: SendMessage
        switch self {
        case .workspace(let n): m = SendMessage(ask: text, project: n)
        case .mate(let id, _): m = SendMessage(to: [id], text: text)
        case .backlog(let n): m = SendMessage(backlog: text, project: n)
        case .newMate(let n): m = SendMessage(newMate: text, workspace: n, model: nil)
        }
        m.attachments = attachments.isEmpty ? nil : attachments.map { AttachIn(path: $0.path) }
        return m
    }
}

/// Why a share can't go as it is.
public enum ShareProblem: Equatable, Sendable {
    /// More files than one message takes.
    case tooMany(Int)
    /// A file over the Mac's upload limit.
    case tooBig(String)
}

/// What the share sheet sends: the shared items, your note, and how
/// pictures go.
public struct ShareDraft: Equatable, Sendable {
    public var items: [SharedItem]
    public var note = ""
    public var imagesAs = ImagesAs.images

    public init(items: [SharedItem]) { self.items = items }

    public var images: [SharedFile] {
        items.compactMap { if case .file(let f) = $0, f.isImage { return f } else { return nil } }
    }

    /// The files uploaded to the Mac first: pages' text and every file,
    /// pictures only when they go as images.
    public var uploads: [SharedFile] {
        items.compactMap { item in
            switch item {
            case .text: return nil
            case .link(_, _, let page): return page
            case .file(let f): return f.isImage && imagesAs == .text ? nil : f
            }
        }
    }

    public var problem: ShareProblem? {
        let up = uploads
        if up.count > maxAttachments { return .tooMany(up.count) }
        // A picture is made smaller instead.
        if let big = up.first(where: { !$0.isImage && $0.size > Int64(maxUploadBytes) }) { return .tooBig(big.name) }
        return nil
    }

    /// The message: your note first, then what was shared. `read` is the
    /// text found in each picture, by its file, for `ImagesAs.text`.
    public func text(read: [URL: String] = [:]) -> String {
        var parts = [note]
        for item in items {
            switch item {
            case .text(let s):
                parts.append(s)
            case .link(let url, let title, _):
                parts.append([title, url.absoluteString].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n"))
            case .file(let f) where f.isImage && imagesAs == .text:
                if let found = read[f.url]?.trimmingCharacters(in: .whitespacesAndNewlines), !found.isEmpty {
                    parts.append("Text in \(f.name):\n\(found)")
                }
            case .file:
                break
            }
        }
        return parts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// Whether there's anything to send.
    public func isEmpty(read: [URL: String] = [:]) -> Bool { uploads.isEmpty && text(read: read).isEmpty }
}

// ---- the pairing, shared with the extension ------------------------------

/// The phone keeps one pairing, in the Keychain group the app and its share
/// extension both read (`keychain-access-groups` in ios/project.yml). One
/// saved before the extension existed sits in the app's own group; this
/// moves it, from whatever an earlier run left.
public enum PairingMove: Equatable, Sendable {
    /// Put a copy in the shared group, from this group.
    case copy(from: String)
    /// Drop the copies in these groups: the shared one holds it.
    case drop([String])

    /// The shared group, after the team's prefix.
    public static let sharedGroup = "sh.ttyl.shared"

    public static func isShared(_ group: String) -> Bool {
        group == sharedGroup || group.hasSuffix("." + sharedGroup)
    }

    /// The step for the groups that hold a pairing now; nil once there is
    /// one copy, in the shared group, or none at all.
    public static func next(holding groups: [String]) -> PairingMove? {
        let others = groups.filter { !isShared($0) }
        guard let first = others.first else { return nil }
        return groups.contains(where: isShared) ? .drop(others) : .copy(from: first)
    }

    /// Moves the pairing into the shared group. `copy` adds a copy of the
    /// group's pairing to the shared group and says whether it did; when it
    /// can't (no such group on this build), every copy stays where it is.
    public static func converge(groups: () -> [String], copy: (String) -> Bool, drop: (String) -> Void) {
        // Copy, then drop: a third pass finds nothing to do.
        for _ in 0..<3 {
            switch next(holding: groups()) {
            case nil: return
            case .copy(let from): if !copy(from) { return }
            case .drop(let others): others.forEach(drop)
            }
        }
    }
}
