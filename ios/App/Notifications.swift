import Foundation
import UserNotifications
import TtylKit

/// Shows ttyld's alerts as notifications while the app is running, with
/// Allow and Deny right on an approval. Pushes that reach a closed app need
/// the APNs relay (session server phase 4).
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifications()
    weak var model: AppModel?

    static let approvalCategory = "APPROVAL"

    static func install() {
        let c = UNUserNotificationCenter.current()
        c.delegate = shared
        let allow = UNNotificationAction(identifier: "allow", title: t("Allow"), options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: "deny", title: t("Deny"), options: [.destructive])
        c.setNotificationCategories([
            UNNotificationCategory(identifier: approvalCategory, actions: [allow, deny], intentIdentifiers: []),
        ])
    }

    func requestAuthorization() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    /// Settings › Notify me when.
    static func wanted(_ kind: AlertKind, defaults: UserDefaults = .standard) -> Bool {
        func on(_ key: String) -> Bool { defaults.object(forKey: key) as? Bool ?? true }
        switch kind {
        case .approval, .question, .reminder: return on(Prefs.notifyAsks)
        case .reply, .routine, .group: return on(Prefs.notifyReplies)
        case .error: return on(Prefs.notifyErrors)
        case .note: return on(Prefs.notifyReplies)
        }
    }

    @MainActor
    func post(_ alert: Alert, viewing: String?) {
        guard Notifications.wanted(alert.kind) else { return }
        // Quiet about the conversation already on screen.
        if let id = alert.mateId, id == viewing, alert.kind != .approval { return }
        if Prefs.inQuietHours() && alert.kind != .approval && alert.kind != .error { return }
        let content = UNMutableNotificationContent()
        content.title = alert.title
        content.body = alert.body
        content.threadIdentifier = alert.mateId ?? "ttyl"
        var info: [String: String] = [:]
        if let m = alert.mateId { info["mate"] = m }
        if let a = alert.about { info["about"] = a }
        content.userInfo = info
        if alert.kind == .approval, alert.about != nil {
            content.categoryIdentifier = Notifications.approvalCategory
        }
        content.sound = .default
        let req = UNNotificationRequest(identifier: alert.id, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req)
    }

    // Show banners in the foreground too: the phone is often face up on a desk.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound, .list])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        let mate = info["mate"] as? String
        let about = info["about"] as? String
        let action = response.actionIdentifier
        Task { @MainActor in
            defer { completionHandler() }
            guard let model = self.model else { return }
            switch action {
            case "allow", "deny":
                if let about, let a = model.board.approvals[about] {
                    model.answer(a, action == "allow" ? .allow : .deny)
                }
            default:
                guard let mate else { break }
                // An ask opens on its review screen; everything else on the conversation.
                if let about, model.board.approvals[about] != nil {
                    model.path = [.review(mate)]
                } else {
                    model.path = [.mate(mate)]
                }
            }
        }
    }
}

/// Settings stored on the phone.
enum Prefs {
    static let notifyAsks = "notifyAsks"
    static let notifyReplies = "notifyReplies"
    static let notifyErrors = "notifyErrors"
    static let quietHours = "quietHours"
    static let quietFrom = "quietFrom" // minutes after midnight
    static let quietTo = "quietTo"
    static let floating = "floatingBubbles"
    /// The phone's own appearance, as `Appearance.json`.
    static let appearance = "appearance"
    /// Whether the phone shows the Mac's theme and accent. On until turned off.
    static let matchMac = "matchMac"
    /// The Mac's appearance as last heard, as `Appearance.json`.
    static let macAppearance = "macAppearance"

    static func inQuietHours(now: Date = Date(), defaults: UserDefaults = .standard) -> Bool {
        guard defaults.bool(forKey: quietHours) else { return false }
        let from = defaults.object(forKey: quietFrom) as? Int ?? 23 * 60
        let to = defaults.object(forKey: quietTo) as? Int ?? 8 * 60
        let c = Calendar.current.dateComponents([.hour, .minute], from: now)
        let m = (c.hour ?? 0) * 60 + (c.minute ?? 0)
        return from <= to ? (m >= from && m < to) : (m >= from || m < to)
    }
}
