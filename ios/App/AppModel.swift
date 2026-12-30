import SwiftUI
import UIKit
import TtylKit

/// Where home can take you.
enum Route: Hashable {
    /// A mate's conversation.
    case mate(String)
    /// The asks waiting, starting with this mate's.
    case review(String)
    /// A project's screen: its Captain, mates and artifacts.
    case project(Int)
    /// A project's Captain chat, where a project opens.
    case captain(Int)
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

/// Your last ask of a project from home, while its chip shows
/// (docs/PROJECTS-PHASE-4.md, 4.9).
struct Asked: Equatable {
    /// Its route, which the board follows.
    var id: String
    /// Open the mate once the router picks it.
    var watch: Bool
}

/// What an undo gave back, for home's field to pick up.
struct PutBack: Equatable {
    var text: String
    /// The project it was asked in, so it goes back as an ask there.
    var project: Int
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

    /// The host letter on `m`'s bubble, or `nil` with one host.
    func hostTag(of m: Mate) -> String? { board.hostTag(of: m, hub: pairing?.macName) }
    /// What the screens draw from. Setting or changing it redraws them; the
    /// stream changes `store` instead and redraws only for what they show
    /// (`take(_:from:)`). A running turn's words are read from `live(_:)`.
    private(set) var board: Board {
        get { store }
        _modify {
            objectWillChange.send()
            defer { boardMoved() }
            yield &store
        }
    }
    private var store = Board()
    /// The turns of the conversations that were on screen, by mate.
    private var lives: [String: LiveTurn] = [:]

    /// Mate `id`'s turn, live.
    func live(_ id: String) -> LiveTurn {
        if let l = lives[id] { return l }
        let l = LiveTurn()
        l.show(store.turns[id])
        lives[id] = l
        return l
    }

    private func showTurns() {
        for (id, l) in lives { l.show(store.turns[id]) }
    }

    private func boardMoved() {
        // A version the mate publishes meanwhile turns an edit stale before you save.
        for (id, e) in edits {
            guard let latest = store.artifacts[id]?.latest else { continue }
            let next = e.next(.latest(latest))
            if next != e { edits[id] = next }
        }
        askMoved()
        showTurns()
    }
    /// Your last ask, while home shows where it went.
    @Published private(set) var asked: Asked?
    /// An undone message on its way back to home's field.
    @Published var putBack: PutBack?
    /// Your edit of each doc you're editing, by artifact id
    /// (docs/ARTIFACTS-PHASE-3.md, C10). It lives here rather than in the
    /// viewer, so closing the viewer keeps your text.
    @Published private(set) var edits: [String: DocEdit] = [:]
    /// The artifact viewer open over a conversation. It lives here, not on
    /// its card, so the card scrolling out of the list as messages come in
    /// (your edit, the mate's answer) doesn't close it.
    @Published var artifactOpen: OpenArtifact?
    @Published private(set) var connection: Connection = .offline(nil)
    /// Non-nil when the Mac's `ttyld` and this app disagree on API version.
    @Published private(set) var versionMismatch: VersionCompatibility?
    /// Screens opened from home.
    @Published var path: [Route] = []
    /// The workspace whose story is open over everything (WorkspaceStory).
    @Published var story: Int?
    /// The workspace whose roster asked for a new mate: Home's field opens
    /// on it, then clears this.
    @Published var starting: Int?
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

    func crewLanes(_ n: Int) async throws -> CrewLanes {
        guard let client else { throw URLError(.notConnectedToInternet) }
        return try await client.crewLanes(n)
    }
    private var streamTask: Task<Void, Never>?
    /// The stream's socket while it's open.
    private var socket: URLSessionWebSocketTask?
    /// The socket was dropped on purpose (it stopped answering): reconnect
    /// at once, without showing an error.
    private var dropped = false
    private var backoff: Double = 1
    private var toastTask: Task<Void, Never>?
    /// Hides the ask's chip 30 seconds after the router decided.
    private var askTask: Task<Void, Never>?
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
            // `-demoCaptain <n>`: start in that project's Captain chat.
            if let n = Demo.opensCaptain { path = [.captain(n)] }
            if let canvas = Demo.canvasPath { path = canvas }
            // `-demoAttach compose`: project 1's Captain tray as I5 frame 2 has it.
            if Demo.canvasAttach == "compose" { Demo.fillTray(captainTray(1), project: 1) }
            // `-demoStory <workspace>`: start in that workspace's story.
            let storyOf = UserDefaults.standard.integer(forKey: "demoStory")
            if storyOf > 0 { story = storyOf }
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
        if Demo.canvas { UserDefaults.standard.set(Demo.canvasPins, forKey: Prefs.homePinned) }
        board = Demo.canvas ? Demo.canvasBoard() : Demo.board()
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
        mateTasksSaves.drop()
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
        UserDefaults.standard.removeObject(forKey: Prefs.macAppearance)
        pairing = nil
        board = Board()
        mateTasksSaves.drop()
        agents = AgentView.fallback
        path = []
        connection = .offline(nil)
        versionMismatch = nil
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

    /// Into the background: remember when, for the briefing, and close the
    /// stream so nothing buffers on a suspended socket while the app sleeps.
    func wentAway() {
        awaySince = Self.nowMs()
        #if DEBUG
        if Demo.isOn { return }
        #endif
        streamTask?.cancel()
        streamTask = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        if case .live = connection { connection = .connecting }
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
        // Always start from a fresh snapshot on (re)connect rather than replaying
        // the daemon's journal, so opening the app shows only the latest status
        // and open requests instead of streaming past actions and alerts.
        guard let client, let req = client.streamRequest(resume: nil) else { return }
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
        // Read and decoded off the main actor, so drawing never holds the
        // socket back and decoding never holds drawing back.
        let inbox = FrameInbox()
        let reader = Task.detached { await Self.read(ws, into: inbox) }
        defer { reader.cancel() }
        try await withTaskCancellationHandler {
            while !Task.isCancelled {
                let frames = try await inbox.take()
                if frames.isEmpty { return }
                take(frames, from: client)
                // What comes within two screen frames is drawn once.
                try await Task.sleep(for: .milliseconds(33))
            }
        } onCancel: {
            reader.cancel()
            ws.cancel(with: .goingAway, reason: nil)
        }
    }

    private nonisolated static func read(_ ws: URLSessionWebSocketTask, into inbox: FrameInbox) async {
        do {
            while true {
                guard case .string(let text) = try await ws.receive(), let frame = StreamFrame.parse(text) else { continue }
                await inbox.put(frame)
            }
        } catch {
            let unpaired = (ws.response as? HTTPURLResponse)?.statusCode == 401
            await inbox.end(unpaired ? ClientError(status: 401, message: "unpaired") : error)
        }
    }

    /// Applies the stream's frames in order, and draws them once.
    private func take(_ frames: [StreamFrame], from client: Client) {
        var redraws = false
        var turns = false
        for frame in frames {
            switch frame.event {
            case .hello(let h):
                if connection != .live { connection = .live }
                backoff = 1
                let compat = h.compatibility()
                let mismatch = compat == .ok ? nil : compat
                if mismatch != versionMismatch { versionMismatch = mismatch }
            case .appearance(let a):
                heard(a, from: client)
            case .turn:
                turns = true
            default:
                break
            }
            let taken = store.take(frame)
            redraws = redraws || taken.redraws
            for id in store.takeStaleTurns() { reloadTurns(of: id) }
            if case .snapshot = frame.event {
                refreshExtras()
                if let since = briefingSince {
                    briefingSince = nil
                    if Self.nowMs() < briefingDeadline { briefing = Briefing(board: store, since: since) }
                }
            }
            for a in taken.alerts { Notifications.shared.post(a, viewing: viewing) }
        }
        if redraws {
            objectWillChange.send()
            boardMoved()
        } else if turns {
            showTurns()
        }
    }

    /// What the stream doesn't carry on connect: workspace names, usage,
    /// the conversation and running turn on screen, and what the Captains
    /// said meanwhile.
    private func refreshExtras() {
        guard let client else { return }
        let viewed = viewing
        if let id = viewed {
            board.beginLoad(of: id)
            board.beginLoadTurns(of: id)
        }
        for n in store.captain.keys {
            Task { try? await readCaptain(n) }
        }
        Task {
            if let id = viewed {
                async let fetchedTurns: [Turn]? = try? await client.turns(of: id)
                async let fetchedMessages: [Message]? = try? await client.messages(of: id)
                if let ts = await fetchedTurns {
                    board.load(turns: ts, for: id)
                } else {
                    board.cancelLoadTurns(of: id)
                }
                if let ms = await fetchedMessages { board.load(messages: ms, for: id) }
                await loadArtifacts(of: id)
            }
            if let ws = try? await client.workspaces() {
                board.workspaces = Dictionary(ws.map { ($0.n, $0) }, uniquingKeysWith: { _, b in b })
            }
            if let u = try? await client.usage() { board.usage = u }
            // An older ttyld has none.
            if let p = try? await client.proposals() { board.proposals = p }
            if let ms = try? await client.merges() {
                board.merges = Dictionary(ms.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
            }
            if let a = try? await client.appearance() { heard(a, from: client) }
            await loadAgents()
        }
    }

    private var turnReloads: [String: Date] = [:]

    /// Reads a mate's turns again after its live draft missed an append;
    /// frames until the answer are held and replayed onto it.
    /// At most one read every 2 s per mate, so a read that keeps failing
    /// doesn't run once per streamed word.
    private func reloadTurns(of mateId: String) {
        guard let client else { return }
        let now = Date()
        if let last = turnReloads[mateId], now.timeIntervalSince(last) < 2 { return }
        turnReloads[mateId] = now
        store.beginLoadTurns(of: mateId)
        Task {
            if let ts = try? await client.turns(of: mateId) {
                board.load(turns: ts, for: mateId)
            } else {
                board.cancelLoadTurns(of: mateId)
            }
        }
    }

    /// Keeps the Mac's look, which the phone shows while it matches the Mac.
    /// An answer that arrives after an unpair or a new pairing is dropped.
    private func heard(_ mac: Appearance, from source: Client) {
        guard source === client else { return }
        UserDefaults.standard.set(mac.json, forKey: Prefs.macAppearance)
    }

    /// Asks the Mac again which agents and models it has; keeps the last answer when it can't say.
    func loadAgents() async {
        guard let client, let list = try? await client.agents(), !list.isEmpty else { return }
        agents = list
    }

    static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    static func describe(_ error: Error) -> String { errorText(error) }

    // ---- actions -----------------------------------------------------------

    /// Opens a conversation: loads it and marks it read.
    func open(_ mateId: String) {
        viewing = mateId
        guard let client else { return }
        board.beginLoad(of: mateId)
        board.beginLoadTurns(of: mateId)
        Task {
            do {
                async let fetchedMessages = client.messages(of: mateId)
                async let fetchedTurns: [Turn]? = try? await client.turns(of: mateId)
                let ms = try await fetchedMessages
                board.load(messages: ms, for: mateId)
                if let ts = await fetchedTurns {
                    board.load(turns: ts, for: mateId)
                } else {
                    board.cancelLoadTurns(of: mateId)
                }
                await loadArtifacts(of: mateId)
                if (board.mates[mateId]?.unread ?? 0) > 0 || board.mates[mateId]?.back == true {
                    try await client.patch(mateId, PatchMate(read: true))
                }
            } catch {
                board.cancelLoadTurns(of: mateId)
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

    /// A mate's pull request, for the Finished card's diff viewer.
    func pullDetail(repo: String, number: Int) async throws -> PullDetail {
        #if DEBUG
        if Demo.isOn { return Demo.canvasPull(repo: repo, number: number) ?? Demo.pullDetail(repo: repo, number: number) }
        #endif
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        return try await client.pullDetail(repo: repo, number: number)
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

    /// `method` is a merge commit unless the mate's card picked another.
    /// `scope` matters only for a set with mixed green state; left out, every
    /// open one merges once all are green.
    func answerMerge(_ merge: MergeView, _ action: MergeAction, note: String? = nil,
                     scope: MergeScope? = nil, method: MergeMethod = .merge, onSent: (() -> Void)? = nil) {
        #if DEBUG
        if Demo.isOn {
            board = Demo.answered(board, merge, action)
            UINotificationFeedbackGenerator().notificationOccurred(action == .merge ? .success : .warning)
            onSent?()
            return
        }
        #endif
        act { client in
            do {
                let updated = try await client.answer(
                    merge: merge.id,
                    AnswerMerge(action: action, note: note, scope: scope, method: action == .merge ? method : nil))
                self.board.merges[merge.id] = updated
                onSent?()
            } catch let e as ClientError where e.status == 404 || e.status == 409 {
                // 404: unknown id. 409: already merged, declined, or merging — either way, here or on the Mac.
                self.board.merges[merge.id] = nil
                self.show(t("That ask was already answered."))
                return
            }
        }
        UINotificationFeedbackGenerator().notificationOccurred(action == .merge ? .success : .warning)
    }

    func send(_ text: String, to mateId: String, atReset: Bool = false, attachments: [Attachment] = [], watch: Bool = false) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty || !attachments.isEmpty else { return }
        let files = attachments.map { AttachIn(path: $0.path) }
        if watch { path.append(.mate(mateId)) }
        act { try await $0.send(SendMessage(to: [mateId], text: t, atReset: atReset, attachments: files)) }
    }

    /// Puts the message in project `n`'s backlog, for whichever mate picks
    /// it up; the backlog's list hears of it on the stream.
    func putInBacklog(_ text: String, project n: Int, attachments: [Attachment] = []) {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || !attachments.isEmpty, let client else { return }
        let files = attachments.map { AttachIn(path: $0.path) }
        let name = board.workspaces[n]?.name ?? t("workspace {n}", ["n": n])
        Task {
            do {
                _ = try await client.send(SendMessage(backlog: words, project: n, attachments: files))
                show(t("Added to {workspace}'s backlog.", ["workspace": name]))
            } catch {
                show(error)
            }
        }
    }

    /// Saves a photo or file on the Mac for the next message.
    func upload(_ data: Data, name: String) async throws -> Attachment {
        guard data.count <= maxUploadBytes else {
            throw ClientError(status: 0, message: t("{name} is over 25 MB.", ["name": name]))
        }
        #if DEBUG
        if Demo.isOn {
            return Attachment(name: name, path: "/tmp/ttyl-demo/\(name)", kind: Self.isImage(name) ? .image : .file, size: Int64(data.count))
        }
        #endif
        return try await live().upload(name: name, data: data)
    }

    static func isImage(_ name: String) -> Bool {
        ["png", "jpg", "jpeg", "gif", "webp"].contains((name as NSString).pathExtension.lowercased())
    }

    // ---- a mate's model, effort and permissions (the Mac's model picker) ----

    /// Switches the model; `nil` is Claude on the profile's model. An idle mate restarts on it.
    func setModel(_ mateId: String, _ to: String?) { settings(mateId, PatchMate(model: to ?? "")) { $0.model = to } }
    /// `nil` is the model's own effort.
    func setEffort(_ mateId: String, _ to: String?) { settings(mateId, PatchMate(effort: to ?? "")) { $0.effort = to } }
    func setMode(_ mateId: String, _ to: PermissionMode) { settings(mateId, PatchMate(permissionMode: to)) { $0.permissionMode = to } }

    /// Shows the change at once; ttyld's mate event confirms it, and a refusal puts it back.
    private func settings(_ mateId: String, _ patch: PatchMate, _ local: (inout Mate) -> Void) {
        guard let before = board.mates[mateId] else { return }
        var after = before
        local(&after)
        #if DEBUG
        if Demo.isOn { board.mates[mateId] = after; return }
        #endif
        guard let client else { return }
        board.mates[mateId] = after
        UISelectionFeedbackGenerator().selectionChanged()
        Task {
            do { try await client.patch(mateId, patch) } catch {
                if board.mates[mateId] == after { board.mates[mateId] = before }
                show(error)
            }
        }
    }

    /// Starts a mate. With `watch`, opens it once it exists.
    func startMate(_ text: String, workspace: Int?, model: String?, watch: Bool, attachments: [Attachment] = []) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty || !attachments.isEmpty, let client else { return }
        let files = attachments.map { AttachIn(path: $0.path) }
        Task {
            do {
                let r = try await client.send(SendMessage(newMate: t, workspace: workspace, model: model, attachments: files))
                if watch, let id = r.created.first { path.append(.mate(id)) }
            } catch {
                show(error)
            }
        }
    }

    // ---- asking a project (docs/PROJECTS-PHASE-4.md, 4.9) --------------------

    /// Asks project `n`: ttyld picks the mate. With `watch`, opens it once
    /// the router has. `model` rides along for the mate the route starts,
    /// if it starts one; one it lands on instead keeps its own.
    func ask(_ text: String, project n: Int, model: String? = nil, watch: Bool, attachments: [Attachment] = []) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty || !attachments.isEmpty else { return }
        let files = attachments.map { AttachIn(path: $0.path) }
        Task {
            do {
                sent(try await posted(t, project: n, model: model, attachments: files), watch: watch)
            } catch { show(error) }
        }
    }

    private func posted(_ text: String, project n: Int, model: String?, attachments: [AttachIn]) async throws -> SendResult {
        #if DEBUG
        if Demo.isOn {
            let (b, r) = Demo.ask(board, text, project: n, model: model)
            board = b
            if let id = r.route?.id {
                Task { [weak self] in
                    // The demo's router answers a moment later, as ttyld's quick call would.
                    try? await Task.sleep(for: .seconds(1.4))
                    guard let self else { return }
                    self.board = Demo.decide(self.board, id)
                }
            }
            return r
        }
        #endif
        return try await live().send(SendMessage(ask: text, project: n, model: model, attachments: attachments))
    }

    /// What an ask came back with: the route the router is deciding, or the
    /// mate a fixed rule gave it to (the only one, or a new one).
    private func sent(_ r: SendResult, watch: Bool) {
        if let route = r.route {
            askTask?.cancel()
            askTask = nil
            asked = Asked(id: route.id, watch: watch)
            board.follow(route)
            return
        }
        guard let to = r.created.first ?? r.deliveries.first?.mateId else { return }
        if watch { path.append(.mate(to)) } else { show(t("Sent to {name}", ["name": tag(to)])) }
    }

    /// The ask's route moved on: open its mate if you watch it, and let
    /// its chip go 30 seconds after it landed. A proposal has its card
    /// instead, and an undone or reassigned ask has nothing left to show.
    private func askMoved() {
        guard let a = asked, let r = board.routes[a.id] else { return }
        switch r.state {
        case .deciding, .asking:
            break
        case .delivered:
            // Once: the timer runs from the first time it reads delivered.
            guard askTask == nil else { break }
            if a.watch, let to = r.mateId { path.append(.mate(to)) }
            let id = a.id
            askTask = Task { [weak self] in
                try? await Task.sleep(for: .seconds(30))
                guard !Task.isCancelled, let self, self.asked?.id == id else { return }
                self.asked = nil
                self.askTask = nil
            }
        case .proposed, .undone, .reassigned:
            asked = nil
        }
    }

    /// `#2 eng`, or "a closed mate".
    func tag(_ mateId: String) -> String { board.mates[mateId]?.tag ?? t("a closed mate") }

    /// Takes a route's message back into home's field, asked of its project
    /// again, so sending routes it anew. A mate's handoff proposal is
    /// declined instead, and that mate hears nobody got it; an import's
    /// offer of a mate is declined, and no mate starts.
    func undo(_ r: RouteView) {
        Task {
            do {
                let back = try await undone(r)
                board.merge(proposal: back.route)
                // Gone whatever the answer says: ttyld took it off the list.
                board.proposals.removeAll { $0.id == r.id }
                if let from = r.from {
                    show(t("Declined. {name} hears that nobody got it.", ["name": tag(from)]))
                    return
                }
                if !r.givable {
                    show(t("Declined. {name} won’t start.", ["name": r.proposed?.name ?? ""]))
                    return
                }
                putBack = PutBack(text: back.text, project: r.workspace)
                path = []
                show(t("Undone. Your message is back in the field."))
            } catch {
                show(error)
                // Already answered elsewhere (the Mac took or declined it):
                // ttyld's list says which cards are still open.
                if r.state == .proposed { await reloadProposals() }
            }
        }
    }

    /// The open proposals as ttyld has them.
    private func reloadProposals() async {
        #if DEBUG
        if Demo.isOn { return }
        #endif
        if let p = try? await client?.proposals() { board.proposals = p }
    }

    private func undone(_ r: RouteView) async throws -> UndoneRoute {
        #if DEBUG
        if Demo.isOn {
            let (b, u) = try Demo.undo(board, r)
            board = b
            return u
        }
        #endif
        return try await live().undo(route: r.id)
    }

    /// Sends a route's message to `mate` instead, on a new route; a
    /// proposal goes to it through its accept.
    func reassign(_ r: RouteView, to mate: Mate) {
        // Read before the move: the stream can say "reassigned" first.
        let strip = asked?.id == r.id
        Task {
            do {
                let next = try await moved(r, to: mate.id)
                board.proposals.removeAll { $0.id == r.id }
                if strip {
                    // The strip follows the message to its new mate.
                    askTask?.cancel()
                    askTask = nil
                    asked = Asked(id: next.id, watch: false)
                    board.follow(next)
                }
                show(t("Sent to {name}", ["name": mate.tag]))
            } catch {
                show(error)
            }
        }
    }

    private func moved(_ r: RouteView, to mateId: String) async throws -> RouteView {
        #if DEBUG
        if Demo.isOn {
            let (b, next) = try Demo.reassign(board, r, to: mateId)
            board = b
            return next
        }
        #endif
        let client = try live()
        return try await r.state == .proposed
            ? client.accept(route: r.id, giving: mateId)
            : client.reassign(route: r.id, to: mateId)
    }

    /// Your yes to a proposed mate: it starts with the proposed name and
    /// role, gets the message, and its conversation opens.
    func accept(_ r: RouteView) {
        Task {
            do {
                let done = try await accepted(r)
                board.proposals.removeAll { $0.id == r.id }
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                if let to = done.mateId { path.append(.mate(to)) }
            } catch {
                show(error)
            }
        }
    }

    private func accepted(_ r: RouteView) async throws -> RouteView {
        #if DEBUG
        if Demo.isOn {
            let (b, done) = try Demo.accept(board, r)
            board = b
            return done
        }
        #endif
        return try await live().accept(route: r.id)
    }

    // ---- sessions and runs (docs/PROJECTS-PHASE-4.md, 4.7) -------------------

    /// A mate's sessions, and the newest runs, for its session list.
    func loadSessions(of mateId: String) async {
        #if DEBUG
        if Demo.isOn {
            board = Demo.withSessions(board, of: mateId)
            return
        }
        #endif
        guard let client else { return }
        do {
            board.sessions[mateId] = try await client.sessions(of: mateId)
            // An older ttyld has no runs to move.
            if let runs = try? await client.runs() { board.runs = runs }
        } catch {
            show(error)
        }
    }

    /// Gives a session, with its history, to another mate in its project.
    /// Its mate wraps it up first when it is the current one.
    func reassign(session s: SessionView, to mate: Mate) {
        moveWork(s.title, to: mate) { [self] in
            #if DEBUG
            if Demo.isOn { return Demo.reassigned(s, to: mate.id) }
            #endif
            return try await live().reassign(session: s.id, to: mate.id)
        }
    }

    /// Gives a run's current step to another mate.
    func reassign(run r: RunView, to mate: Mate) {
        moveWork(r.active?.title ?? r.title, to: mate) { [self] in
            #if DEBUG
            if Demo.isOn, let s = r.active { return Demo.reassigned(s, to: mate.id) }
            #endif
            return try await live().reassign(run: r.id, to: mate.id)
        }
    }

    // ---- a project's sessions (docs/PROJECTS-PHASE-6.md, 6.6) ----------------

    /// The value of each project's save in flight. The picker shows it and
    /// stays off until the save ends, so two saves never overlap.
    @Published private(set) var mateTasksSaves = MateTasksSaves()
    var mateTasksSaving: [Int: Int] { mateTasksSaves.saving }

    /// How many tasks each of project `n`'s mates works on at once. The
    /// picker shows the choice while it saves; the board only takes what
    /// ttyld answers, so a refusal leaves the saved value and nothing to
    /// roll back.
    func setMateTasks(_ n: Int, _ tasks: Int) {
        guard let before = board.workspaces[n], before.mateTasks != tasks, mateTasksSaves.saving[n] == nil else { return }
        #if DEBUG
        if Demo.isOn { board.workspaces[n]?.mateTasks = tasks; return }
        #endif
        guard let client, let save = mateTasksSaves.begin(n, tasks, saved: before.mateTasks) else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        Task {
            do {
                let saved = try await client.setMateTasks(n, tasks)
                // The phone may be on another Mac by now, whose project `n` is a different one.
                guard mateTasksSaves.end(n, save) else { return }
                // A newer streamed edit (the desktop's) outranks this older answer.
                let now = board.workspaces[n]?.mateTasks
                board.workspaces[n]?.mateTasks = MateTasksSaves.settled(board: now, before: before.mateTasks, answer: saved.mateTasks ?? tasks)
            } catch {
                guard mateTasksSaves.end(n, save) else { return }
                show(error)
            }
        }
    }

    /// Project `n`'s backlog and its newest other sessions, for its screen
    /// and a mate's "From the backlog".
    func loadProject(_ n: Int) async {
        #if DEBUG
        if Demo.isOn {
            board = Demo.withProject(board, n)
            return
        }
        #endif
        guard let client else { return }
        do {
            // ttyld's pages stop at 500: the whole backlog, and the newest of the rest.
            async let backlog = client.projectSessions(n: n, state: .backlog, limit: 500)
            async let recent = client.projectSessions(n: n, limit: 500)
            let (b, r) = try await (backlog, recent)
            var seen = Set<String>()
            board.load(project: n, (b + r).filter { seen.insert($0.id).inserted })
        } catch {
            show(error)
        }
    }

    // ---- a project's Captain and artifacts (canvas I2, I3) ------------------------

    /// Each project's artifacts the phone loaded, newest first.
    @Published private(set) var projectArtifacts: [Int: [ArtifactView]] = [:]
    /// Each project's Captain tray (`captainTray(_:)`); each tray is observed itself.
    private var captainTrays: [Int: Attachments] = [:]

    func loadArtifacts(project n: Int) async {
        #if DEBUG
        if Demo.isOn {
            projectArtifacts[n] = Demo.canvasArtifacts(n)
            return
        }
        #endif
        guard let client else { return }
        do {
            projectArtifacts[n] = try await client.artifacts(inProject: n).sorted { $0.updatedAt > $1.updatedAt }
        } catch {
            show(error)
        }
    }

    func loadCaptain(_ n: Int) async {
        #if DEBUG
        if Demo.isOn {
            if board.captain[n] == nil { board.load(captain: CaptainChat(workspace: n, messages: [])) }
            return
        }
        #endif
        do {
            try await readCaptain(n)
        } catch {
            show(error)
        }
    }

    private func readCaptain(_ n: Int) async throws {
        guard let client else { return }
        let read = store.beginLoad(captain: n)
        do {
            board.load(captain: try await client.captain(n), read: read)
        } catch {
            store.cancelLoad(captain: n, read: read)
            throw error
        }
    }

    /// What goes with your next words to project `n`'s Captain: kept per
    /// project, so "Ask about this" on an artifact can put it there.
    func captainTray(_ n: Int) -> Attachments {
        if let tray = captainTrays[n] { return tray }
        let tray = Attachments()
        captainTrays[n] = tray
        return tray
    }

    /// Says `text` to project `n`'s Captain with what is in its tray:
    /// uploads by path, artifacts by id. Your line shows at once, and the
    /// chat says the Captain thinks until it answers. Words the Mac never
    /// got go back to the field with their tray.
    func say(_ text: String, toCaptain n: Int) {
        let tray = captainTray(n)
        let files = tray.files
        let attached = tray.sent
        let turn = UUID().uuidString.lowercased()
        let say = CaptainSay(text: text,
                             attachments: attached.filter { $0.artifact == nil }.map { AttachIn(path: $0.path) },
                             artifacts: attached.compactMap(\.artifact), clientTurn: turn)
        guard !say.isEmpty else { return }
        tray.clear()
        board.begin(captain: n, turn: turn, CaptainLine(id: "pending:\(turn)", role: "owner", text: text,
                                                        createdAt: Self.nowMs(), attachments: attached))
        #if DEBUG
        if Demo.isOn {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1.2))
                self.board.merge(captain: n, CaptainLine(id: "said:\(turn)", role: "owner", text: text,
                                                         createdAt: Self.nowMs(), attachments: attached))
                self.board.merge(captain: n, Demo.captainReply(to: text, n: n, now: Self.nowMs()))
                self.board.end(captain: n, turn: turn)
            }
            return
        }
        #endif
        Task {
            do {
                board.fill(captain: try await live().say(say, toCaptain: n))
                board.end(captain: n, turn: turn)
            } catch {
                // The Mac said no (a status), or the call was lost on the
                // way: then it may have your words and still be answering.
                let refused = ((error as? ClientError)?.status ?? 0) > 0
                if !refused {
                    if !board.detach(captain: n, turn: turn) { try? await readCaptain(n) }
                    if board.detach(captain: n, turn: turn) {
                        await giveUp(captain: n, turn: turn)
                        return
                    }
                }
                let kept = store.captainTurns[n]?.first { $0.id == turn }?.stored != nil
                board.end(captain: n, turn: turn)
                if !kept { tray.putBack(text, files) }
                show(error)
            }
        }
    }

    /// A Mac that restarted mid-answer never sends it: stop saying the
    /// Captain thinks after longer than an answer takes.
    private func giveUp(captain n: Int, turn: String) async {
        try? await Task.sleep(for: .seconds(300))
        board.end(captain: n, turn: turn)
    }

    /// Answers an ask the Captain relayed.
    func answer(captainAsk line: CaptainLine, in n: Int, _ text: String) {
        var answered = line
        answered.state = "answered"
        answered.answer = text
        board.merge(captain: n, answered)
        #if DEBUG
        if Demo.isOn { return }
        #endif
        act { try await $0.answer(captainAsk: line.id, in: n, text) }
    }

    /// Picks a backlog session up, starts a mate on a new session, or takes
    /// it back to an earlier one. `title` names the session in the toast.
    func move(_ m: SessionMove, title: String) {
        Task {
            do {
                let s = try await moved(m)
                board.merge(session: s)
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                let name = tag(s.mateId ?? "")
                switch m {
                case .pickUp: show(t("{name} picks up “{title}”.", ["name": name, "title": title]))
                case .clear: show(t("{name} saved its session and started a new one.", ["name": name]))
                case .resume: show(t("{name} goes back to “{title}”.", ["name": name, "title": title]))
                }
            } catch {
                show(error)
            }
        }
    }

    private func moved(_ m: SessionMove) async throws -> SessionView {
        #if DEBUG
        if Demo.isOn {
            let (b, s) = try Demo.move(board, m)
            board = b
            return s
        }
        #endif
        return try await live().move(m)
    }

    private func moveWork(_ title: String, to mate: Mate, _ f: @escaping () async throws -> SessionView) {
        Task {
            do {
                board.merge(session: try await f())
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                show(t("Reassigned “{title}” to {name}.", ["title": title, "name": mate.tag]))
            } catch {
                show(error)
            }
        }
    }

    private func live() throws -> Client {
        guard let client else { throw ClientError(status: 0, message: t("Not connected to your Mac.")) }
        return client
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
        if Demo.isOn, case .attached(_, _, let a) = source, a.name == "crash.log" {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try Data(Demo.crashLog.utf8).write(to: url, options: .atomic)
            return url
        }
        if Demo.isOn, case .mac = source, let png = Demo.screenshot.pngData() {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try png.write(to: url, options: .atomic)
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
        case .mac(let a): data = try await client.preview(a.path)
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
