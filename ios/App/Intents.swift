import AppIntents
import SwiftUI

// Shortcuts, Siri and the Action button: "Ask ttyl" opens the app on a new
// mate, with the task filled in when you said one.

/// Hands a shortcut's request to the open app.
@MainActor
final class ShortcutInbox: ObservableObject {
    static let shared = ShortcutInbox()
    /// A new mate to start, with its task (empty to type one).
    @Published var newMate: String?
}

struct AskMateIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask a new mate"
    static var description = IntentDescription("Opens ttyl on a new mate, with the task you say.")
    static var openAppWhenRun = true

    @Parameter(title: "Task")
    var task: String?

    @MainActor
    func perform() async throws -> some IntentResult {
        ShortcutInbox.shared.newMate = task ?? ""
        return .result()
    }
}

struct TtylShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskMateIntent(),
            phrases: ["Ask \(.applicationName)", "New mate in \(.applicationName)"],
            shortTitle: "Ask a mate",
            systemImageName: "plus.bubble")
    }
}
