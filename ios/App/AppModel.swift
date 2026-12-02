import SwiftUI
import UIKit
import TtylKit

/// Where home can take you.
enum Route: Hashable {
    /// A mate's conversation.
    case mate(String)
    /// The asks waiting, starting with this mate's.
    case review(String)
}

/// What changed while the phone was put away, for the line at the top of
/// home. Built from the board, so it needs nothing new from the Mac.
struct Briefing: Equatable {
    var since: Int64
    var asked: [Mate]
    var replied: [Mate]
    var crashed: [Mate]
    var finished: [Mate]
    var working: Int

    /// Away this long before home says what happened.
    static let minimumAway: Int64 = 10 * 60_000

    init?(board: Board, since: Int64) {
        let fresh = board.byPriority.filter { $0.statusSince >= since }
        self.since = since
        asked = fresh.filter { board.priority(of: $0) == 0 }
        crashed = fresh.filter { board.priority(of: $0) == 1 }
        replied = fresh.filter { board.priority(of: $0) == 2 }
        finished = fresh.filter { board.priority(of: $0) == 4 }
        working = board.byPriority.filter { board.priority(of: $0) == 3 }.count
        if asked.isEmpty && crashed.isEmpty && replied.isEmpty && finished.isEmpty { return nil }
    }
}

/// The phone's state: the paired Mac, the live board, and every action.
@MainActor
final class AppModel: ObservableObject {
    enum Connection: Equatable {
        case connecting
        case live
        case offline(String?)
    }

    @Published private(set) var pairing: Pairing?
    @Published private(set) var board = Board() {
        // A version the mate publishes meanwhile turns an edit stale before you save.
        didSet {
            for (id, e) in edits {
                guard let latest = board.artifacts[id]?.latest else { continue }
                let next = e.next(.latest(latest))
                if next != e { edits[id] = next }
            }
        }
    }
    /// Your edit of each doc you're editing, by artifact id
    /// (docs/ARTIFACTS-PHASE-3.md, C10). It lives here rather than in the
    /// viewer, so closing the viewer keeps your text.
    @Published private(set) var edits: [String: DocEdit] = [:]
    /// The artifact viewer open over a conversation. It lives here, not on
    /// its card, so the card scrolling out of the list as messages come in
    /// (your edit, the mate's answer) doesn't close it.
    @Published var artifactOpen: OpenArtifact?
    @Published private(set) var connection: Connection = .offline(nil)
    /// Screens opened from home.
    @Published var path: [Route] = []
    /// What happened while the phone was away, until dismissed.
    @Published var briefing: Briefing?
    /// The conversation on screen, so its alerts stay quiet.
    @Published var viewing: String?
    @Published var toast: String?
    /// A pairing link opened from the Camera app.
    @Published var pendingLink: PairLink?
    /// The agents a new mate can start on and their models, as the Mac lists them.
    @Published private(set) var agents = AgentView.fallback

    private var client: Client?
    private var streamTask: Task<Void, Never>?
    /// The stream's socket while it's open.
    private var socket: URLSessionWebSocketTask?
    /// The socket was dropped on purpose (it stopped answering): reconnect
    /// at once, without showing an error.
    private var dropped = false
    private var backoff: Double = 1
    private var toastTask: Task<Void, Never>?
    /// When the app went to the background (Unix ms).
    private var awaySince: Int64?
    /// Back from a long absence: rebuild the briefing from the snapshot that
    /// follows (if it comes within a minute; a later one is a new story).
    private var briefingSince: Int64?
    private var briefingDeadline: Int64 = 0

    init() {
        #if DEBUG
        if Demo.isOn {
            pairing = Demo.pairing
            let connectFor = UserDefaults.standard.double(forKey: "demoConnectFor")
            let crashAfter = UserDefaults.standard.double(forKey: "demoCrashAfter")
            if connectFor > 0 { connection = .connecting } else { showDemoBoard() }
            if connectFor > 0 || crashAfter > 0 {
                Task { [weak self] in
                    if connectFor > 0 {
                        try? await Task.sleep(for: .seconds(connectFor))
                        self?.showDemoBoard()
                    }
                    if crashAfter > 0 {
                        try? await Task.sleep(for: .seconds(crashAfter))
                        guard let self else { return }
                        self.board = Demo.crashed(self.board)
                    }
                }
            }
            // `-demoOpen <mate id>`: start in that mate's conversation.
            if let id = UserDefaults.standard.string(forKey: "demoOpen") { path = [.mate(id)] }
            // `-demoPublishEvery <seconds>`: the demo artifact gets a new version that often.
            let every = UserDefaults.standard.double(forKey: "demoPublishEvery")
            if every > 0 {
                streamTask = Task { [weak self] in
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(every))
                        guard let self else { return }
                        self.board = Demo.published(self.board)
                    }
                }
            }
            return
        }
        #endif
        if let p = Keychain.load() {
            pairing = p
            start()
        }
    }

    #if DEBUG
    private func showDemoBoard() {
        board = Demo.board()
        agents = Demo.agents
        connection = .live
        if Demo.briefing { briefing = Briefing(board: board, since: Demo.now() - 50 * 60_000) }
    }
    #endif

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
        agents = AgentView.fallback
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

    func dismissBriefing() {
        briefing = nil
        briefingSince = nil
    }

    /// Into the background: remember when, for the briefing.
    func wentAway() {
        awaySince = Self.nowMs()
    }

    /// Back in the foreground: say what happened if it was a while, and
    /// reconnect now instead of waiting out a backoff.
    func wake() {
        if let since = awaySince {
            awaySince = nil
            if Self.nowMs() - since >= Briefing.minimumAway {
                briefing = Briefing(board: board, since: since)
                briefingSince = since
                briefingDeadline = Self.nowMs() + 60_000
            }
        }
        guard pairing != nil else { return }
        #if DEBUG
        if Demo.isOn { return }
        #endif
        // iOS drops sockets while the app sleeps, and one can still look
        // live: check it answers rather than trust it.
        if case .live = connection, let ws = socket {
            Task { if await !Self.answers(ws, within: 3) { drop(ws) } }
            return
        }
        start()
    }

    private func runStream() async {
        backoff = 1
        dropped = false
        while !Task.isCancelled {
            connection = .connecting
            do {
                try await streamOnce()
            } catch let e as ClientError where e.isUnpaired {
                forget()
                show(t("This phone was removed on the Mac. Pair it again."))
                return
            } catch {
                if Task.isCancelled { return }
                if dropped {
                    dropped = false
                    continue
                }
                connection = .offline(Self.describe(error))
            }
            try? await Task.sleep(for: .seconds(backoff))
            backoff = min(backoff * 2, 30)
        }
    }

    /// Closes a socket that stopped answering, so the stream reconnects
    /// and catches up on what it missed.
    private func drop(_ ws: URLSessionWebSocketTask) {
        guard socket === ws else { return }
        dropped = true
        ws.cancel(with: .goingAway, reason: nil)
    }

    /// Whether the socket answers a ping in time. A dead one can sit
    /// silent for minutes without failing.
    private static func answers(_ ws: URLSessionWebSocketTask, within seconds: Double) async -> Bool {
        await withCheckedContinuation { k in
            let once = Once(k)
            ws.sendPing { error in once.resume(error == nil) }
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { once.resume(false) }
        }
    }

    private func streamOnce() async throws {
        guard let client, let req = client.streamRequest(resume: board.resume) else { return }
        let ws = URLSession.shared.webSocketTask(with: req)
        socket = ws
        ws.resume()
        let pinger = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                if Task.isCancelled { return }
                if await !Self.answers(ws, within: 10) {
                    self?.drop(ws)
                    return
                }
            }
        }
        defer {
            pinger.cancel()
            if socket === ws { socket = nil }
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
            if case .hello = frame.event {
                connection = .live
                backoff = 1
            }
            let alerts = board.apply(frame)
            if case .snapshot = frame.event {
                refreshExtras()
                if let since = briefingSince {
                    briefingSince = nil
                    if Self.nowMs() < briefingDeadline { briefing = Briefing(board: board, since: since) }
                }
            }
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
            await loadAgents()
            if let id = viewing, let ms = try? await client.messages(of: id) {
                board.load(messages: ms, for: id)
            }
            if let id = viewing { await loadArtifacts(of: id) }
        }
    }

    /// Asks the Mac again which agents and models it has; keeps the last answer when it can't say.
    func loadAgents() async {
        guard let client, let list = try? await client.agents(), !list.isEmpty else { return }
        agents = list
    }

    static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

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
                await loadArtifacts(of: mateId)
                if (board.mates[mateId]?.unread ?? 0) > 0 || board.mates[mateId]?.back == true {
                    try await client.patch(mateId, PatchMate(read: true))
                }
            } catch {
                show(error)
            }
        }
    }

    /// A mate's artifacts at their newest, for its cards' "v<n> is newer",
    /// and its docs' comments, for their open counts.
    private func loadArtifacts(of mateId: String) async {
        guard let client, let list = try? await client.artifacts(of: mateId) else { return }
        for a in list { board.merge(artifact: a) }
        for a in list where a.kind == .doc { await loadComments(a.id) }
    }

    /// A doc's comments; the stream keeps them current after.
    func loadComments(_ id: String) async {
        guard let client, let list = try? await client.comments(id) else { return }
        for c in list { board.merge(comment: c) }
    }

    // ---- your edits and comments on a doc (docs/ARTIFACTS-PHASE-3.md, C10) --

    /// Moves your edit of doc `id` along (TtylKit's DocEdit, the Mac's rules).
    func edit(_ id: String, _ e: DocEditEvent) {
        let next = (edits[id] ?? .viewing).next(e)
        edits[id] = next == .viewing ? nil : next
    }

    /// Saves your edit of doc `id` as its next version, which wakes the
    /// mate. Answers with the artifact after; nil when the save failed, and
    /// then the edit says why, or that the mate published meanwhile.
    func saveEdit(_ id: String) async -> ArtifactView? {
        guard case .editing(let base, _, let text, _) = edits[id] else { return nil }
        edit(id, .save)
        do {
            let a: ArtifactView
            #if DEBUG
            if Demo.isOn {
                board = try Demo.edited(board, id, base: base, text: text)
                a = board.artifacts[id]!
                if a.latest > base { demoMateAnswers(id) }
            } else {
                a = try await liveEdit(id, base: base, text: text)
            }
            #else
            a = try await liveEdit(id, base: base, text: text)
            #endif
            board.merge(artifact: a)
            edits[id] = nil
            return a
        } catch {
            var latest = board.artifacts[id]?.latest ?? base
            if let a = try? await client?.artifact(id) { latest = max(latest, a.latest) }
            edit(id, .failed(error: Self.describe(error), latest: latest))
            return nil
        }
    }

    private func liveEdit(_ id: String, base: Int, text: String) async throws -> ArtifactView {
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        return try await client.edit(id, base: base, text: text)
    }

    /// Your comment on line `line` of version `version`; the mate hears of
    /// it with any others made within 30 seconds.
    func comment(_ id: String, version: Int, line: Int, body: String) async throws {
        #if DEBUG
        if Demo.isOn {
            let c = Demo.comment(id, version: version, line: line, body: body)
            board.merge(comment: c)
            demoMateAnswers(id, comment: c)
            return
        }
        #endif
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        board.merge(comment: try await client.comment(id, version: version, line: line, body: body))
    }

    #if DEBUG
    /// The demo's mate wakes: a comment goes out a moment later, and then
    /// the mate publishes a version that answers it (or, after your edit,
    /// one that keeps your change).
    private func demoMateAnswers(_ id: String, comment c: ArtifactComment? = nil) {
        Task { [weak self] in
            if let c {
                try? await Task.sleep(for: .seconds(1.5))
                guard let self else { return }
                self.board = Demo.sent(self.board, c)
            }
            try? await Task.sleep(for: .seconds(c == nil ? 6 : 4.5))
            guard let self else { return }
            self.board = c.map { Demo.answering(self.board, $0) } ?? Demo.published(self.board, id)
        }
    }
    #endif

    /// One artifact, for a viewer opened before the list came.
    func loadArtifact(_ id: String) async throws {
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        board.merge(artifact: try await client.artifact(id))
    }

    /// Publishes an older version again as the newest; answers with the
    /// artifact after (docs/ARTIFACTS-PHASE-2.md, B3).
    func restore(_ id: String, version: Int) async throws -> ArtifactView {
        #if DEBUG
        if Demo.isOn {
            board = Demo.restored(board, id, version: version)
            if let a = board.artifacts[id] { return a }
        }
        #endif
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        let a = try await client.restore(id, version: version)
        board.merge(artifact: a)
        return a
    }

    /// What changed from one version of a text artifact to another.
    func changes(_ id: String, from: Int, to: Int) async throws -> ArtifactChanges {
        #if DEBUG
        if Demo.isOn { return Demo.changes(id, from: from, to: to) }
        #endif
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        return try await client.changes(id, from: from, to: to)
    }

    // ---- a page that talks back (docs/ARTIFACTS-PHASE-3.md, C9) ------------

    /// Lets an artifact's page do `grant`, or takes it back; taking "state"
    /// back forgets what the page kept.
    func setGrant(_ id: String, _ grant: ArtifactGrant, on: Bool) async throws {
        #if DEBUG
        if Demo.isOn { board = Demo.granted(board, id, grant, on: on); return }
        #endif
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        board.merge(artifact: try await client.setGrant(id, grant, on: on))
    }

    func pageState(_ id: String) async throws -> [String: JSONValue] {
        #if DEBUG
        if Demo.isOn { return try Demo.pageState(id) }
        #endif
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        return try await client.pageState(id)
    }

    func setPageState(_ id: String, key: String, value: JSONValue) async throws {
        #if DEBUG
        if Demo.isOn { return try Demo.setPageState(id, key: key, value: value) }
        #endif
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        try await client.setPageState(id, key: key, value: value)
    }

    /// The page's message to the mate that made it, shown as from the page.
    func pageMessage(_ id: String, text: String) async throws {
        #if DEBUG
        if Demo.isOn { board = try Demo.pageMessage(board, id, text: text); return }
        #endif
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        board.apply(StreamFrame(seq: nil, event: .message(try await client.pageMessage(id, text: text))))
    }

    func close(_ mateId: String) {
        if viewing == mateId { viewing = nil }
    }

    func answer(_ approval: Approval, _ behavior: Behavior, note: String? = nil) {
        #if DEBUG
        if Demo.isOn {
            board = Demo.answered(board, approval, behavior)
            UINotificationFeedbackGenerator().notificationOccurred(behavior == .allow ? .success : .warning)
            return
        }
        #endif
        act { client in
            do {
                try await client.answer(approval: approval.id, behavior)
            } catch let e as ClientError where e.status == 404 {
                // Answered already (here, on the Mac, or in its terminal).
                self.board.approvals[approval.id] = nil
                self.show(t("That ask was already answered."))
                return
            }
            // The Mac took it. Clear it now: the stream's word on it can be
            // lost with a socket that died in the background.
            self.board.approvals[approval.id] = nil
            if let note, !note.trimmingCharacters(in: .whitespaces).isEmpty {
                try await client.send(SendMessage(to: [approval.mateId], text: note))
            }
        }
        UINotificationFeedbackGenerator().notificationOccurred(behavior == .allow ? .success : .warning)
    }

    func send(_ text: String, to mateId: String, atReset: Bool = false) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        act { try await $0.send(SendMessage(to: [mateId], text: t, atReset: atReset)) }
    }

    /// Starts a mate. With `watch`, opens it once it exists.
    func startMate(_ text: String, workspace: Int?, model: String?, watch: Bool) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let client else { return }
        Task {
            do {
                let r = try await client.send(SendMessage(newMate: t, workspace: workspace, model: model))
                if watch, let id = r.created.first { path.append(.mate(id)) }
            } catch {
                show(error)
            }
        }
    }

    func stop(_ mateId: String) { act { try await $0.stop(mateId) } }
    func restart(_ mateId: String) { act { try await $0.restart(mateId) } }
    func settle(_ mateId: String) { act { try await $0.patch(mateId, PatchMate(read: true)) } }
    func later(_ mateId: String) { act { try await $0.patch(mateId, PatchMate(later: .changes)) } }
    func bringBack(_ mateId: String) { act { try await $0.patch(mateId, PatchMate(later: .off)) } }

    func move(_ mateId: String, to workspace: Int) {
        guard board.mates[mateId]?.workspace != workspace else { return }
        act { try await $0.patch(mateId, PatchMate(workspace: workspace)) }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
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
        #if DEBUG
        // Not from the cache: the demo makes its versions as it runs, so an
        // earlier run's v4 isn't this one's.
        if Demo.isOn, case .artifact(let id, let n, _) = source {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try Demo.artifactBytes(id, version: n).write(to: url, options: .atomic)
            return url
        }
        #endif
        if FileManager.default.fileExists(atPath: url.path) { return url }
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        let data: Data
        switch source {
        case .sent(let f): data = try await client.file(f.id)
        case .attached(let messageId, let index, _): data = try await client.attachment(of: messageId, at: index)
        case .artifact(let id, let n, _): data = try await client.artifact(id, version: n)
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

/// Resumes a continuation once, from whichever side gets there first.
private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var k: CheckedContinuation<Bool, Never>?

    init(_ k: CheckedContinuation<Bool, Never>) { self.k = k }

    func resume(_ value: Bool) {
        lock.lock()
        let k = self.k
        self.k = nil
        lock.unlock()
        k?.resume(returning: value)
    }
}
