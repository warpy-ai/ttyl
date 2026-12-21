import Foundation

// Kept apart from the notifications so the share extension, which paints
// with the app's Theme, builds without them.

/// Settings stored on the phone.
enum Prefs {
    static let notifyAsks = "notifyAsks"
    static let notifyReplies = "notifyReplies"
    static let notifyErrors = "notifyErrors"
    static let quietHours = "quietHours"
    static let quietFrom = "quietFrom" // minutes after midnight
    static let quietTo = "quietTo"
    static let floating = "floatingBubbles"
    /// Home lists only the mates that need you.
    static let homeNeedsOnly = "homeNeedsOnly"
    /// The projects folded on Home, as their numbers with commas between.
    static let homeFolded = "homeFolded"
    /// The projects pinned on Home, as their numbers with commas between.
    static let homePinned = "homePinned"
    /// The phone's own appearance, as `Appearance.json`.
    static let appearance = "appearance"
    /// Whether the phone shows the Mac's theme and accent. On until turned off.
    static let matchMac = "matchMac"
    /// The Mac's appearance as last heard, as `Appearance.json`.
    static let macAppearance = "macAppearance"
    /// The workspace the share extension last sent to, in its own defaults.
    static let shareWorkspace = "shareWorkspace"

    static func inQuietHours(now: Date = Date(), defaults: UserDefaults = .standard) -> Bool {
        guard defaults.bool(forKey: quietHours) else { return false }
        let from = defaults.object(forKey: quietFrom) as? Int ?? 23 * 60
        let to = defaults.object(forKey: quietTo) as? Int ?? 8 * 60
        let c = Calendar.current.dateComponents([.hour, .minute], from: now)
        let m = (c.hour ?? 0) * 60 + (c.minute ?? 0)
        return from <= to ? (m >= from && m < to) : (m >= from || m < to)
    }
}
