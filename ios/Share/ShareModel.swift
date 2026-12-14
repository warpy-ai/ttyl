import SwiftUI
import UIKit
import TtylKit

/// The share sheet's state: what was shared, where it goes, and how far
/// sending it got.
@MainActor
final class ShareModel: ObservableObject {
    enum Phase: Equatable {
        /// Reading what was shared.
        case loading
        /// No pairing this extension can read, or the Mac forgot this phone.
        case unpaired
        case ready
        /// Uploading file `done` of `of`, then sending the message.
        case sending(done: Int, of: Int)
        /// Where it went, until the sheet closes.
        case sent(String)
    }

    /// Whether the Mac answered, for the dot by its name.
    enum Reach { case connecting, live, offline }

    @Published private(set) var phase = Phase.loading
    @Published private(set) var reach = Reach.connecting
    @Published private(set) var workspaces: [Workspace] = []
    @Published private(set) var mates: [Mate] = []
    @Published var draft = ShareDraft(items: [])
    @Published var target: ShareTarget?
    /// Small copies of the first pictures, for the preview.
    @Published private(set) var thumbnails: [UIImage] = []
    /// The text found in each picture, once read.
    @Published private(set) var read: [URL: String] = [:]
    @Published private(set) var reading = false
    @Published private(set) var error: String?

    let macName: String
    private let client: Client?
    private let finish: (_ sent: Bool) -> Void

    init(pairing: Pairing?, finish: @escaping (_ sent: Bool) -> Void) {
        client = pairing.map { Client(pairing: $0) }
        macName = pairing?.macName ?? "Mac"
        self.finish = finish
    }

    func start(_ items: [NSExtensionItem], folder: URL) async {
        guard client != nil else { phase = .unpaired; return }
        async let listed: Void = loadWorkspaces()
        let shared = await SharedItems.load(items, into: folder)
        draft = ShareDraft(items: shared)
        thumbnails = draft.images.prefix(3).compactMap { Pictures.image($0.url, longest: 200).map(UIImage.init(cgImage:)) }
        if phase == .loading { phase = .ready }
        await listed
    }

    func loadWorkspaces() async {
        guard let client else { return }
        reach = .connecting
        error = nil
        do {
            async let ws = client.workspaces()
            async let ms = client.mates()
            (workspaces, mates) = try await (ws, ms)
            reach = .live
            target = target ?? firstTarget
        } catch let e as ClientError where e.isUnpaired {
            phase = .unpaired
        } catch {
            reach = .offline
            self.error = errorText(error)
        }
    }

    /// The mates of workspace `n`, lead first.
    func mates(of n: Int) -> [Mate] { mates.filter { !$0.isHelper && $0.workspace == n }.sorted { $0.number < $1.number } }

    func tag(_ mateId: String) -> String { mates.first { $0.id == mateId }?.tag ?? t("a closed mate") }

    /// The workspace you last shared to, else the Mac's first.
    private var firstTarget: ShareTarget {
        let last = UserDefaults.standard.object(forKey: Prefs.shareWorkspace) as? Int
        guard let n = workspaces.first(where: { $0.n == last })?.n ?? workspaces.first?.n else { return .newMate(in: 1) }
        return .workspace(n)
    }

    func name(of n: Int) -> String {
        workspaces.first { $0.n == n }?.name ?? t("workspace {n}", ["n": n])
    }

    /// Pictures go as images, or as their text: reads the text the first time.
    func pictures(as imagesAs: ImagesAs) {
        draft.imagesAs = imagesAs
        let unread = draft.images.filter { read[$0.url] == nil }
        guard imagesAs == .text, !unread.isEmpty, !reading else { return }
        reading = true
        Task {
            for f in unread { read[f.url] = await Pictures.text(in: f.url) }
            reading = false
        }
    }

    var canSend: Bool {
        phase == .ready && target != nil && !reading && draft.problem == nil && !draft.isEmpty(read: read)
    }

    func send() {
        guard canSend, let client, let target else { return }
        let text = draft.text(read: read), files = draft.uploads
        error = nil
        phase = .sending(done: 0, of: files.count)
        Task {
            do {
                var attached: [Attachment] = []
                for f in files {
                    let up = try Pictures.upload(f)
                    attached.append(try await client.upload(name: up.name, data: up.data))
                    phase = .sending(done: attached.count, of: files.count)
                }
                try await client.send(target.request(text, attachments: attached))
                UserDefaults.standard.set(target.workspace, forKey: Prefs.shareWorkspace)
                switch target {
                case .workspace(let n): phase = .sent(t("Sent to {name}", ["name": name(of: n)]))
                case .mate(let id, _): phase = .sent(t("Sent to {mate}", ["mate": tag(id)]))
                case .backlog(let n): phase = .sent(t("Added to {workspace}'s backlog.", ["workspace": name(of: n)]))
                case .newMate(let n): phase = .sent(t("Started a mate in {name}", ["name": name(of: n)]))
                }
                try? await Task.sleep(for: .seconds(1.4))
                finish(true)
            } catch let e as ClientError where e.isUnpaired {
                phase = .unpaired
            } catch {
                phase = .ready
                self.error = errorText(error)
            }
        }
    }

    func cancel() { finish(false) }
}
