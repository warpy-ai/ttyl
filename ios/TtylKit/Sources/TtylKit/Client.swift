import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct ClientError: Error, LocalizedError, Equatable {
    public var status: Int
    public var message: String
    public var errorDescription: String? { message }

    public init(status: Int, message: String) { self.status = status; self.message = message }

    /// The paired token was refused: the phone was removed on the Mac.
    public var isUnpaired: Bool { status == 401 }

    /// The Mac couldn't be found or reached at all, which over Tailscale
    /// almost always means Tailscale is off on this phone or signed in to
    /// another account.
    public static func isUnreachable(_ e: URLError) -> Bool {
        [.cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .timedOut,
         .networkConnectionLost, .notConnectedToInternet].contains(e.code)
    }

    public static func unreachable(_ e: URLError, address: String) -> ClientError {
        let what = (e.code == .cannotFindHost || e.code == .dnsLookupFailed)
            ? "This phone can't find your Mac (\(address))."
            : "This phone can't reach your Mac (\(address))."
        return ClientError(
            status: 0,
            message: what + " Open the Tailscale app, turn it on, and check it's signed in to the same account as the Mac.")
    }
}

/// Talks to one paired Mac's ttyld over Tailscale.
public final class Client: @unchecked Sendable {
    public let pairing: Pairing
    let session: URLSession
    let retryDelays: [TimeInterval]

    public init(pairing: Pairing, session: URLSession = .shared, retryDelays: [TimeInterval] = [0.5, 1.5]) {
        self.pairing = pairing
        self.session = session
        self.retryDelays = retryDelays
    }

    // ---- pairing -----------------------------------------------------------

    /// Trades the QR code's one-time code for this phone's token. Tries the
    /// Mac's MagicDNS name first, then its Tailscale IP from the same QR
    /// code (MagicDNS can be off, or slow to start on the phone), and keeps
    /// whichever answered.
    public static func pair(
        _ link: PairLink, deviceName: String, session: URLSession = .shared
    ) async throws -> Pairing {
        // The first address's failure says most (usually "can't find the
        // Mac"), so that's the one shown if every address fails.
        var firstError: Error?
        for address in link.addresses {
            do {
                return try await pair(link, at: address, deviceName: deviceName, session: session)
            } catch let e as URLError where ClientError.isUnreachable(e) {
                firstError = firstError ?? ClientError.unreachable(e, address: address)
                continue
            } catch let e as URLError where e.code == .appTransportSecurityRequiresSecureConnection {
                // Shouldn't happen with this app's settings; try the next
                // address rather than stopping at the first.
                firstError = firstError ?? ClientError(status: 0, message: "iOS blocked the connection to \(address) (App Transport Security).")
                continue
            }
        }
        throw firstError ?? ClientError(status: 0, message: "That pairing code has no address.")
    }

    static func pair(
        _ link: PairLink, at address: String, deviceName: String, session: URLSession
    ) async throws -> Pairing {
        let probe = Pairing(address: address, port: link.port, token: "", deviceId: "", macName: link.name)
        guard let url = probe.url("/v1/pair") else {
            throw ClientError(status: 0, message: "That pairing code has no address.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try Wire.encoder().encode(
            PairRequest(code: PairLink.normalize(code: link.code), name: deviceName))
        req.timeoutInterval = 15
        let data = try await Client.run(req, session: session)
        let r = try Wire.decoder().decode(PairResponse.self, from: data)
        return Pairing(address: address, port: link.port, token: r.token,
                       deviceId: r.deviceId, macName: r.host)
    }

    /// This phone unpairs itself; the Mac forgets its token.
    public func unpair() async throws {
        _ = try await raw("DELETE", "/v1/pair")
    }

    // ---- reading -----------------------------------------------------------

    public func mates() async throws -> [Mate] { try await get("/v1/mates") }

    public func messages(of mateId: String, limit: Int = 100) async throws -> [Message] {
        try await get("/v1/mates/\(mateId)/messages", query: [URLQueryItem(name: "limit", value: String(limit))])
    }

    /// A mate's recent turns, oldest first; the last may still be running.
    public func turns(of mateId: String) async throws -> [Turn] {
        try await get("/v1/mates/\(mateId)/turns")
    }

    public func approvals() async throws -> [Approval] { try await get("/v1/approvals") }
    /// Merge cards: open ones, and those answered recently. Older Macs have none.
    public func merges() async throws -> [MergeView] { try await get("/v1/merges") }
    public func workspaces() async throws -> [Workspace] { try await get("/v1/workspaces") }
    public func usage() async throws -> Usage { try await get("/v1/usage") }
    /// The Mac's look (`GET /v1/appearance`), for Match the Mac.
    public func appearance() async throws -> Appearance { try await get("/v1/appearance") }

    /// The bytes of a file a mate sent.
    public func file(_ id: String) async throws -> Data {
        try await raw("GET", "/v1/files/\(id)", timeout: 120)
    }

    /// The bytes of something the owner attached to a message on the Mac.
    public func attachment(of messageId: String, at index: Int) async throws -> Data {
        try await raw("GET", "/v1/messages/\(messageId)/attachments/\(index)", timeout: 120)
    }

    /// A mate's artifacts, each at its newest.
    public func artifacts(of mateId: String) async throws -> [ArtifactView] {
        try await get("/v1/artifacts", query: [URLQueryItem(name: "mate", value: mateId)])
    }

    /// Project `n`'s artifacts (`GET /v1/artifacts?workspace=n`).
    public func artifacts(inProject n: Int) async throws -> [ArtifactView] {
        try await get("/v1/artifacts", query: [URLQueryItem(name: "workspace", value: String(n))])
    }

    public func artifact(_ id: String) async throws -> ArtifactView {
        try await get("/v1/artifacts/\(id)")
    }

    /// The bytes of one version of an artifact.
    public func artifact(_ id: String, version: Int) async throws -> Data {
        try await raw("GET", "/v1/artifacts/\(id)/v/\(version)/raw", timeout: 120)
    }

    /// What changed from one version of a text artifact to another.
    public func changes(_ id: String, from: Int, to: Int) async throws -> ArtifactChanges {
        try await get("/v1/artifacts/\(id)/changes",
                      query: [URLQueryItem(name: "from", value: String(from)), URLQueryItem(name: "to", value: String(to))])
    }

    /// A mate's pull request, for the Finished card's diff viewer. `repo`
    /// is `owner/name`.
    public func pullDetail(repo: String, number: Int) async throws -> PullDetail {
        let parts = repo.split(separator: "/", maxSplits: 1)
        guard parts.count == 2 else { throw URLError(.badURL) }
        return try await get("/v1/github/pulls/\(parts[0])/\(parts[1])/\(number)")
    }

    // ---- acting ------------------------------------------------------------

    @discardableResult
    public func send(_ m: SendMessage) async throws -> SendResult {
        var msg = m
        if msg.idempotencyKey == nil { msg.idempotencyKey = UUID().uuidString }
        let data = try await raw("POST", "/v1/messages", body: try Wire.encoder().encode(msg), retry: true)
        return try Wire.decoder().decode(SendResult.self, from: data)
    }

    public func answer(approval id: String, _ behavior: Behavior) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["behavior": behavior.rawValue])
        _ = try await raw("POST", "/v1/approvals/\(id)", body: body)
    }

    /// The owner's answer to a merge card: merges it with the requesting
    /// mate's GitHub sign-in, or declines it with an optional note.
    public func answer(merge id: String, _ req: AnswerMerge) async throws -> MergeView {
        try Wire.decoder().decode(MergeView.self,
                                  from: try await raw("POST", "/v1/merges/\(id)", body: try Wire.encoder().encode(req)))
    }

    public func stop(_ mateId: String) async throws {
        _ = try await raw("POST", "/v1/mates/\(mateId)/stop")
    }

    public func restart(_ mateId: String) async throws {
        _ = try await raw("POST", "/v1/mates/\(mateId)/restart")
    }

    public func patch(_ mateId: String, _ p: PatchMate) async throws {
        _ = try await raw("PATCH", "/v1/mates/\(mateId)", body: try Wire.encoder().encode(p))
    }

    /// How many tasks each of project `n`'s mates works on at once, 1 to 3:
    /// the one project setting a phone may change.
    public func setMateTasks(_ n: Int, _ tasks: Int) async throws -> Workspace {
        let body = try JSONSerialization.data(withJSONObject: ["mate_tasks": tasks])
        return try Wire.decoder().decode(Workspace.self, from: try await raw("PUT", "/v1/workspaces/\(n)/mate-tasks", body: body))
    }

    /// Sends a queued (or held) message right away.
    public func sendNow(_ mateId: String, queued msgId: String) async throws {
        _ = try await raw("POST", "/v1/mates/\(mateId)/queue/\(msgId)/now")
    }

    public func unqueue(_ mateId: String, queued msgId: String) async throws {
        _ = try await raw("DELETE", "/v1/mates/\(mateId)/queue/\(msgId)")
    }

    // ---- routes, sessions and runs (docs/PROJECTS-PHASE-4.md) ----------------

    /// The open proposals of a new mate, oldest first.
    public func proposals() async throws -> [RouteView] { try await get("/v1/routes/proposed") }
    /// The routes the router couldn't place, waiting for you to pick a mate.
    public func asking() async throws -> [RouteView] { try await get("/v1/routes/asking") }
    /// Project `n`'s Captain chat, its latest lines.
    public func captain(_ n: Int) async throws -> CaptainChat { try await get("/v1/workspaces/\(n)/router/chat") }

    /// Says something to project `n`'s Captain, with what goes with it.
    /// ttyld answers once the Captain has, with the chat as it then stands.
    /// The Captain may ask its mates first, each up to 45 s.
    public func say(_ say: CaptainSay, toCaptain n: Int) async throws -> CaptainChat {
        let body = try Wire.encoder().encode(say)
        return try Wire.decoder().decode(CaptainChat.self, from: try await raw("POST", "/v1/workspaces/\(n)/router/chat", body: body, timeout: 300))
    }

    /// An attached image's bytes, by its path on the Mac (`POST /v1/previews`).
    public func preview(_ path: String) async throws -> Data {
        let p: Preview = try await post("/v1/previews", ["path": path])
        guard let data = Data(base64Encoded: p.dataB64) else { throw ClientError(status: 0, message: "Bad preview of \(path)") }
        return data
    }

    /// Answers an ask the Captain relayed: an option or your own words go
    /// to the asking mate.
    public func answer(captainAsk id: String, in n: Int, _ text: String) async throws {
        _ = try await raw("POST", "/v1/workspaces/\(n)/router/asks/\(id)", body: try JSONSerialization.data(withJSONObject: ["text": text]))
    }

    /// The Mac's router setting: whether an undecided message waits for you.
    public func router() async throws -> RouterSettings { try await get("/v1/router") }

    /// Takes a route's message back: what you sent, for the field.
    public func undo(route id: String) async throws -> UndoneRoute {
        try Wire.decoder().decode(UndoneRoute.self, from: try await raw("POST", "/v1/routes/\(id)/undo"))
    }

    /// Sends a route's message to mate `mateId` instead. Answers with the new route.
    public func reassign(route id: String, to mateId: String) async throws -> RouteView {
        try await post("/v1/routes/\(id)/reassign", ["mate_id": mateId])
    }

    /// Your yes to a proposed mate: it starts and gets the message, or with
    /// `mateId` a mate there is gets it. Answers with the route that delivered it.
    public func accept(route id: String, giving mateId: String? = nil) async throws -> RouteView {
        try await post("/v1/routes/\(id)/accept", mateId.map { ["mate_id": $0] } ?? [:])
    }

    /// A mate's sessions, its current one included.
    public func sessions(of mateId: String) async throws -> [SessionView] {
        try await get("/v1/mates/\(mateId)/sessions")
    }

    /// Gives a session, with its messages, to another mate in its project.
    public func reassign(session id: String, to mateId: String) async throws -> SessionView {
        try await post("/v1/sessions/\(id)/reassign", ["mate_id": mateId])
    }

    /// A page of project `n`'s sessions, newest first, older than `before`
    /// (Unix ms) when given. `state: .backlog` lists what a mate can pick up.
    public func projectSessions(n: Int, state: SessionState? = nil, before: Int64? = nil,
                                limit: Int = 100) async throws -> [SessionView] {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let state { query.append(URLQueryItem(name: "state", value: state.rawValue)) }
        if let before { query.append(URLQueryItem(name: "before", value: String(before))) }
        return try await get("/v1/workspaces/\(n)/sessions", query: query)
    }

    /// Gives a backlog session to mate `mateId`, which resumes it.
    public func pickUp(session id: String, mate mateId: String) async throws -> SessionView {
        try await post("/v1/sessions/\(id)/pickup", ["mate_id": mateId])
    }

    /// Saves the mate's session and starts it on a new one. Answers with the new one.
    public func clear(mate mateId: String) async throws -> SessionView {
        try Wire.decoder().decode(SessionView.self, from: try await raw("POST", "/v1/mates/\(mateId)/clear"))
    }

    /// Switches the mate back to one of its earlier sessions.
    public func resume(mate mateId: String, session id: String) async throws -> SessionView {
        try Wire.decoder().decode(SessionView.self,
                                  from: try await raw("POST", "/v1/mates/\(mateId)/sessions/\(id)/resume"))
    }

    /// The newest runs of handoffs.
    public func runs(limit: Int = 10) async throws -> [RunView] {
        try await get("/v1/runs", query: [URLQueryItem(name: "limit", value: String(limit))])
    }

    /// Gives a run's current step to another mate.
    public func reassign(run id: String, to mateId: String) async throws -> SessionView {
        try await post("/v1/runs/\(id)/reassign", ["mate_id": mateId])
    }

    /// Publishes an older version's bytes again as the newest. Nothing
    /// changes when they equal the latest's. Answers with the artifact after.
    public func restore(_ id: String, version: Int) async throws -> ArtifactView {
        let body = try JSONSerialization.data(withJSONObject: ["version": version])
        return try Wire.decoder().decode(ArtifactView.self, from: try await raw("POST", "/v1/artifacts/\(id)/restore", body: body))
    }

    // ---- the live stream ---------------------------------------------------

    /// The WebSocket request for `/v1/stream`, resuming where `resume` left off.
    public func streamRequest(resume: Resume?) -> URLRequest? {
        guard let url = pairing.url("/v1/stream", query: resume?.query ?? [], scheme: "ws") else { return nil }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        return req
    }

    // ---- plumbing ----------------------------------------------------------

    func get<T: Decodable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
        let data = try await raw("GET", path, query: query)
        return try Wire.decoder().decode(T.self, from: data)
    }

    func post<T: Decodable>(_ path: String, _ body: [String: String]) async throws -> T {
        let data = try await raw("POST", path, body: try JSONSerialization.data(withJSONObject: body))
        return try Wire.decoder().decode(T.self, from: data)
    }

    func raw(_ method: String, _ path: String, query: [URLQueryItem] = [], body: Data? = nil,
             timeout: TimeInterval = 20, retry: Bool = false) async throws -> Data {
        guard let url = pairing.url(path, query: query) else {
            throw ClientError(status: 0, message: "Bad address for \(path)")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        req.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        var attempt = 0
        while true {
            do {
                return try await Client.run(req, session: session)
            } catch let e as URLError where retry && Self.isRetryable(e) && attempt < retryDelays.count {
                let delay = retryDelays[attempt]
                attempt += 1
                if delay > 0 { try await Task.sleep(for: .seconds(delay)) }
            }
        }
    }

    private static func isRetryable(_ e: URLError) -> Bool {
        e.code == .timedOut || e.code == .networkConnectionLost
    }

    static func run(_ req: URLRequest, session: URLSession) async throws -> Data {
        let (data, resp) = try await session.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let msg = (try? Wire.decoder().decode(ErrorBody.self, from: data).error)
                ?? HTTPURLResponse.localizedString(forStatusCode: status)
            throw ClientError(status: status, message: msg)
        }
        return data
    }
}
