import Foundation
import UserNotifications
import TtylKit

/// Shows ttyld's alerts as notifications while the app is running, with
/// Allow and Deny on an approval. Pushes that reach a closed app need
/// the APNs relay (session server phase 4).
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifications()
    weak var model: AppModel?

    static let approvalCategory = "APPROVAL"

    static func install() {
        let c = UNUserNotificationCenter.current()
        c.delegate = shared
        // Allow opens the app on the ask (Board.response(to:)); Deny answers here.
        let allow = UNNotificationAction(identifier: NotificationButton.allow.rawValue, title: t("Allow"), options: [.foreground])
        let deny = UNNotificationAction(identifier: NotificationButton.deny.rawValue, title: t("Deny"), options: [.destructive])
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
        let button = NotificationButton(rawValue: response.actionIdentifier)
        Task { @MainActor in
            defer { completionHandler() }
            guard let model = self.model else { return }
            switch model.board.response(to: button, mate: mate, about: about) {
            case .deny(let a): model.answer(a, .deny)
            case .review(let id): model.path = [.review(id)]
            case .conversation(let id): model.path = [.mate(id)]
            case nil: break
            }
        }
    }
}
