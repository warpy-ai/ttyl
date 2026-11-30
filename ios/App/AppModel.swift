import SwiftUI
import UIKit
import TtylKit

/// The phone's state: the paired Mac, the live board, and every action.
@MainActor
final class AppModel: ObservableObject {
    enum Connection: Equatable {
        case connecting
        case live
        case offline(String?)
    }

    @Published private(set) var pairing: Pairing?
    @Published private(set) var board = Board()
    @Published private(set) var connection: Connection = .offline(nil)
    /// Mates opened from the home screen, by id.
    @Published var path: [String] = []
    /// The conversation on screen, so its alerts stay quiet.
    @Published var viewing: String?
    @Published var toast: String?
    /// A pairing link opened from the Camera app.
    @Published var pendingLink: PairLink?

    private var client: Client?
    private var streamTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?

    init() {
        if let p = Keychain.load() {
            pairing = p
            start()
        }
    }

    // ---- pairing -----------------------------------------------------------

    func pair(_ link: PairLink) async throws {
        let p = try await Client.pair(link, deviceName: UIDevice.current.name)
        Keychain.save(p)
        pairing = p
        board = Board()
        start()
        Notifications.shared.requestAuthorization()
    }

    func unpair() async {
        try? await client?.unpair()
        forget()
    }

    /// Drops the pairing without asking the Mac (it already forgot us).
    private func forget() {
        streamTask?.cancel()
        streamTask = nil
        client = nil
        Keychain.delete()
        pairing = nil
        board = Board()
        path = []
        connection = .offline(nil)
    }

    // ---- the live stream ---------------------------------------------------

    private func start() {
        guard let pairing else { return }
        client = Client(pairing: pairing)
        streamTask?.cancel()
        streamTask = Task { [weak self] in await self?.runStream() }
    }

    /// Back in the foreground: reconnect now instead of waiting out a backoff.
    func wake() {
        guard pairing != nil else { return }
        if case .live = connection { return }
        start()
    }

    private func runStream() async {
        var backoff: Double = 1
        while !Task.isCancelled {
            connection = .connecting
            do {
                try await streamOnce()
                backoff = 1
            } catch let e as ClientError where e.isUnpaired {
                forget()
                show(t("This phone was removed on the Mac. Pair it again."))
                return
            } catch {
                if Task.isCancelled { return }
                connection = .offline(Self.describe(error))
            }
            try? await Task.sleep(for: .seconds(backoff))
            backoff = min(backoff * 2, 30)
        }
    }

    private func streamOnce() async throws {
        guard let client, let req = client.streamRequest(resume: board.resume) else { return }
        let ws = URLSession.shared.webSocketTask(with: req)
        ws.resume()
        let pinger = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                ws.sendPing { _ in }
            }
        }
        defer {
            pinger.cancel()
            ws.cancel(with: .goingAway, reason: nil)
        }
        while !Task.isCancelled {
            let msg: URLSessionWebSocketTask.Message
            do {
                msg = try await ws.receive()
            } catch {
                if (ws.response as? HTTPURLResponse)?.statusCode == 401 {
                    throw ClientError(status: 401, message: "unpaired")
                }
                throw error
            }
            guard case .string(let text) = msg, let frame = StreamFrame.parse(text) else { continue }
            if case .hello = frame.event { connection = .live }
            let alerts = board.apply(frame)
            if case .snapshot = frame.event { refreshExtras() }
            for a in alerts { Notifications.shared.post(a, viewing: viewing) }
        }
    }

    /// What the stream doesn't carry on connect: workspace names, usage,
    /// and the conversation on screen.
    private func refreshExtras() {
        guard let client else { return }
        Task {
            if let ws = try? await client.workspaces() {
                for w in ws { board.workspaces[w.n] = w }
            }
            if let u = try? await client.usage() { board.usage = u }
            if let ms = try? await client.merges() { board.load(merges: ms) }
            if let id = viewing, let ms = try? await client.messages(of: id) {
                board.load(messages: ms, for: id)
            }
            if let id = viewing, let ts = try? await client.turns(of: id) {
                board.load(turns: ts, for: id)
            }
        }
    }

    static func describe(_ error: Error) -> String {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain {
            switch ns.code {
            case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed, NSURLErrorTimedOut,
                 NSURLErrorCannotConnectToHost, NSURLErrorNotConnectedToInternet:
                return t("Can't reach the Mac. Is Tailscale on here and on the Mac?")
            case NSURLErrorAppTransportSecurityRequiresSecureConnection:
                return t("Turn on MagicDNS in Tailscale so the phone can reach the Mac by name.")
            default: break
            }
        }
        return error.localizedDescription
    }

    // ---- actions -----------------------------------------------------------

    /// Opens a conversation: loads it and marks it read.
    func open(_ mateId: String) {
        viewing = mateId
        guard let client else { return }
        Task {
            do {
                let ms = try await client.messages(of: mateId)
                board.load(messages: ms, for: mateId)
                if (board.mates[mateId]?.unread ?? 0) > 0 || board.mates[mateId]?.back == true {
                    try await client.patch(mateId, PatchMate(read: true))
                }
            } catch {
                show(error)
            }
            // Its live steps. A Mac from before live turns has no route for
            // them, so this fails quietly.
            if let ts = try? await client.turns(of: mateId) {
                board.load(turns: ts, for: mateId)
            }
        }
    }

    func close(_ mateId: String) {
        if viewing == mateId { viewing = nil }
    }

    func answer(_ approval: Approval, _ behavior: Behavior, note: String? = nil) {
        act {
            try await $0.answer(approval: approval.id, behavior)
            if let note, !note.trimmingCharacters(in: .whitespaces).isEmpty {
                try await $0.send(SendMessage(to: [approval.mateId], text: note))
            }
        }
        if behavior == .allow { Haptic.success() } else { Haptic.warn() }
    }

    func send(_ text: String, to mateId: String, atReset: Bool = false) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        act { try await $0.send(SendMessage(to: [mateId], text: t, atReset: atReset)) }
        Haptic.send()
    }

    /// Starts a mate. With `watch`, opens it once it exists.
    func startMate(_ text: String, workspace: Int?, model: String?, watch: Bool) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let client else { return }
        Task {
            do {
                let r = try await client.send(SendMessage(newMate: t, workspace: workspace, model: model))
                if watch, let id = r.created.first { path.append(id) }
            } catch {
                show(error)
            }
        }
    }

    func answerMerge(_ card: MergeCard, _ a: AnswerMerge) {
        act { try await $0.answer(merge: card.id, a) }
        if a.action == .merge { Haptic.success() } else { Haptic.warn() }
    }

    func stop(_ mateId: String) { act { try await $0.stop(mateId) } }
    func restart(_ mateId: String) { act { try await $0.restart(mateId) } }
    func settle(_ mateId: String) { act { try await $0.patch(mateId, PatchMate(read: true)) } }
    func later(_ mateId: String) { act { try await $0.patch(mateId, PatchMate(later: .changes)) } }
    func bringBack(_ mateId: String) { act { try await $0.patch(mateId, PatchMate(later: .off)) } }

    /// Renames a mate; an empty name goes back to its number.
    func rename(_ mateId: String, to name: String) {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        act { try await $0.patch(mateId, PatchMate(name: n)) }
        Haptic.success()
    }

    func move(_ mateId: String, to workspace: Int) {
        guard board.mates[mateId]?.workspace != workspace else { return }
        act { try await $0.patch(mateId, PatchMate(workspace: workspace)) }
        Haptic.tap()
    }

    func sendNow(_ mateId: String, queued id: String) { act { try await $0.sendNow(mateId, queued: id) } }
    func unqueue(_ mateId: String, queued id: String) { act { try await $0.unqueue(mateId, queued: id) } }

    // ---- files -------------------------------------------------------------

    /// Downloads a sent file or an attachment once and keeps it in the
    /// phone's caches, under its own name so Quick Look and Share see it.
    func fetch(_ source: FileSource) async throws -> URL {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("files", isDirectory: true)
            .appendingPathComponent(source.cacheKey, isDirectory: true)
        let url = dir.appendingPathComponent(source.safeName)
        if FileManager.default.fileExists(atPath: url.path) { return url }
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        let data: Data
        switch source {
        case .sent(let f): data = try await client.file(f.id)
        case .attached(let messageId, let index, _): data = try await client.attachment(of: messageId, at: index)
        }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
        return url
    }

    private func act(_ f: @escaping (Client) async throws -> Void) {
        guard let client else { return }
        Task {
            do { try await f(client) } catch { show(error) }
        }
    }

    func show(_ error: Error) { show(Self.describe(error)) }

    func show(_ text: String) {
        toast = text
        toastTask?.cancel()
        toastTask = Task {
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled { toast = nil }
        }
    }
}
