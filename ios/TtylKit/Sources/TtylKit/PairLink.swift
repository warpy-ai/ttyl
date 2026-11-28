import Foundation

/// What the pairing QR code on the Mac holds:
/// `ttyl://pair?host=<MagicDNS name>&ip=<tailnet IP>&port=37130&code=<code>&name=<Mac name>`.
public struct PairLink: Equatable, Sendable {
    public var host: String
    public var ip: String
    public var port: Int
    public var code: String
    public var name: String

    public init(host: String, ip: String = "", port: Int = PairLink.defaultPort, code: String, name: String = "") {
        self.host = host; self.ip = ip; self.port = port; self.code = code; self.name = name
    }

    public static let defaultPort = 37130

    public init?(url: URL) {
        guard url.scheme == "ttyl", url.host == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { return nil }
        func v(_ k: String) -> String { items.first { $0.name == k }?.value ?? "" }
        host = v("host"); ip = v("ip"); code = v("code"); name = v("name")
        port = Int(v("port")) ?? PairLink.defaultPort
        if code.isEmpty || (host.isEmpty && ip.isEmpty) { return nil }
    }

    public init?(string: String) {
        guard let u = URL(string: string.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        self.init(url: u)
    }

    /// The address to reach the Mac at. The MagicDNS name is preferred: iOS
    /// lets the app use plain HTTP to `*.ts.net` (inside Tailscale's
    /// encryption) but not to a bare IP.
    public var address: String { host.isEmpty ? ip : host }

    /// Where to try, in order: the MagicDNS name, then the Tailscale IP.
    public var addresses: [String] {
        var out: [String] = []
        for a in [host, ip] where !a.isEmpty && !out.contains(a) { out.append(a) }
        return out
    }

    /// The code as typed by hand, normalized like ttyld does.
    public static func normalize(code: String) -> String {
        code.uppercased().filter { !$0.isWhitespace && $0 != "-" }
    }
}

/// A paired Mac, kept in the Keychain.
public struct Pairing: Codable, Equatable, Sendable {
    public var address: String
    public var port: Int
    public var token: String
    public var deviceId: String
    public var macName: String

    public init(address: String, port: Int, token: String, deviceId: String, macName: String) {
        self.address = address; self.port = port; self.token = token
        self.deviceId = deviceId; self.macName = macName
    }

    public func url(_ path: String, query: [URLQueryItem] = [], scheme: String = "http") -> URL? {
        var c = URLComponents()
        c.scheme = scheme
        c.host = address
        c.port = port
        c.path = path
        if !query.isEmpty { c.queryItems = query }
        return c.url
    }
}
