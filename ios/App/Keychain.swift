import Foundation
import Security
import TtylKit

/// The paired Mac and its token, in the Keychain (this device only). The app
/// and its share extension both read it from the shared access group, the
/// first of `keychain-access-groups` (ios/project.yml), where new items go.
enum Keychain {
    private static let service = "sh.ttyl.pairing"
    private static let account = "mac"
    private static let item: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: account,
    ]

    /// The pairing, after moving one saved before the share extension into
    /// the shared group (the extension can't see the app's own group).
    static func load() -> Pairing? {
        PairingMove.converge(groups: groups, copy: copy(from:), drop: delete(group:))
        var q = item
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }

    static func save(_ p: Pairing) {
        delete()
        guard let data = try? JSONEncoder().encode(p) else { return }
        add(data)
    }

    /// Forgets the pairing, in every group that holds it.
    static func delete() {
        SecItemDelete(item as CFDictionary)
    }

    // ---- the move into the shared group (PairingMove) -----------------------

    /// The access groups holding a pairing.
    private static func groups() -> [String] {
        var q = item
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
              let found = out as? [[String: Any]] else { return [] }
        return found.compactMap { $0[kSecAttrAccessGroup as String] as? String }
    }

    /// Adds a copy of `group`'s pairing where new items go: the shared group.
    private static func copy(from group: String) -> Bool {
        var q = item
        q[kSecAttrAccessGroup as String] = group
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return false }
        return add(data)
    }

    private static func delete(group: String) {
        var q = item
        q[kSecAttrAccessGroup as String] = group
        SecItemDelete(q as CFDictionary)
    }

    @discardableResult
    private static func add(_ data: Data) -> Bool {
        var q = item
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        q[kSecValueData as String] = data
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }
}
