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
}

/// Talks to one paired Mac's ttyld over Tailscale.
public final class Client: @unchecked Sendable {
    public let pairing: Pairing
    let session: URLSession

    public init(pairing: Pairing, session: URLSession = .shared) {
        self.pairing = pairing
        self.session = session
    }

    // ---- pairing -----------------------------------------------------------

    /// Trades the QR code's one-time code for this phone's token.
    public static func pair(
        _ link: PairLink, deviceName: String, session: URLSession = .shared
    ) async throws -> Pairing {
        let probe = Pairing(address: link.address, port: link.port, token: "", deviceId: "", macName: link.name)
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
        return Pairing(address: link.address, port: link.port, token: r.token,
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

    public func approvals() async throws -> [Approval] { try await get("/v1/approvals") }
    public func workspaces() async throws -> [Workspace] { try await get("/v1/workspaces") }
    public func usage() async throws -> Usage { try await get("/v1/usage") }

    // ---- acting ------------------------------------------------------------

    @discardableResult
    public func send(_ m: SendMessage) async throws -> SendResult {
        let data = try await raw("POST", "/v1/messages", body: try Wire.encoder().encode(m))
        return try Wire.decoder().decode(SendResult.self, from: data)
    }

    public func answer(approval id: String, _ behavior: Behavior) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["behavior": behavior.rawValue])
        _ = try await raw("POST", "/v1/approvals/\(id)", body: body)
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

    /// Sends a queued (or held) message right away.
    public func sendNow(_ mateId: String, queued msgId: String) async throws {
        _ = try await raw("POST", "/v1/mates/\(mateId)/queue/\(msgId)/now")
    }

    public func unqueue(_ mateId: String, queued msgId: String) async throws {
        _ = try await raw("DELETE", "/v1/mates/\(mateId)/queue/\(msgId)")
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

    func raw(_ method: String, _ path: String, query: [URLQueryItem] = [], body: Data? = nil) async throws -> Data {
        guard let url = pairing.url(path, query: query) else {
            throw ClientError(status: 0, message: "Bad address for \(path)")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 20
        req.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return try await Client.run(req, session: session)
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
