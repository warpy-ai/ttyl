import SwiftUI
import TtylKit

/// The app's tabs (canvas I1): Projects, Inbox, Artifacts and Settings.
/// Inbox and Artifacts have no screen of their own: Inbox opens the asks
/// waiting, Artifacts the latest project's screen, and each is the root of
/// its tab while it shows.
enum AppTab: Hashable, CaseIterable {
    case projects, inbox, artifacts, settings
}

/// Everything once paired: the screens, and under them the tab bar, on
/// every screen. The bar is drawn once, here, over the stack; each screen
/// keeps room for it at its bottom (`tabBarRoom()`), so its scroll content
/// and composer sit above it. A safe-area inset from out here doesn't reach
/// into a navigation stack's screens, so they take the room themselves.
/// The bar goes under the keyboard, and while a workspace's story has the
/// screen.
///
/// Projects, Inbox and Artifacts share the one navigation stack
/// (`AppModel.path`); `stack` says whose it is. Leaving Projects parks its
/// path, and coming back puts it back. Settings lies over the stack.
struct AppTabs: View {
    @EnvironmentObject var model: AppModel
    @State private var tab: AppTab = Self.startsOn
    /// The tab `model.path` belongs to: never Settings.
    @State private var stack = AppTab.projects
    /// The first route of the Inbox or Artifacts stack, so a push elsewhere
    /// (a notification) is known to be Projects'.
    @State private var stackRoot: Route?
    /// Projects' path while another tab has the stack.
    @State private var parked: [Route] = []
    /// The stack is faded out mid-switch.
    @State private var swapping = false
    @State private var keyboard = false
    /// Bumped by Projects on Home: the list goes back to its top.
    @State private var toTop = 0
    @AppStorage(Prefs.homePinned) private var pins = ""
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let shown = !keyboard && model.story == nil
        ZStack {
            HomeView(toTop: toTop, onHost: { pick(.settings) })
                .opacity(tab == .settings || swapping ? 0 : 1)
                .allowsHitTesting(tab != .settings)
            if tab == .settings {
                SettingsView().transition(.opacity)
            }
        }
        .environment(\.tabBarRoom, shown ? TabBar.room : 0)
        .overlay(alignment: .bottom) {
            if shown {
                TabBar(selected: tab, artifacts: artifactsRoot != nil, pick: pick)
                    .transition(Motion.slide(.bottom, reduce: reduceMotion))
            }
        }
        .animation(Motion.fade, value: tab == .settings)
        .animation(reduceMotion ? Motion.fade : Motion.bar, value: shown)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            keyboard = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboard = false
        }
        .onChange(of: model.path) { _, path in follow(path) }
    }

    /// `-demo -demoSettings` starts on Settings.
    private static var startsOn: AppTab {
        #if DEBUG
        return Demo.isOn && Demo.opensSettings ? .settings : .projects
        #else
        return .projects
        #endif
    }

    /// The latest project's screen, Artifacts' root; none without a project.
    private var artifactsRoot: Route? {
        let home = model.board.home(pins: Pins.parse(pins))
        return (home.pinned.first ?? home.all.first).map { .project($0.n) }
    }

    private func pick(_ to: AppTab) {
        if to == tab { return reselect(to) }
        if to == .settings || to == stack {
            tab = to
            return
        }
        let target: [Route]
        switch to {
        case .projects: target = parked
        case .inbox: target = [model.inbox.route]
        case .artifacts:
            guard let root = artifactsRoot else { return }
            target = [root]
        case .settings: return
        }
        let hidden = tab == .settings
        if stack == .projects { parked = model.path }
        stack = to
        stackRoot = target.first
        tab = to
        guard !hidden else { return replace(target) }
        withAnimation(Motion.swapOut) { swapping = true } completion: {
            replace(target)
            withAnimation(Motion.swapIn) { swapping = false }
        }
    }

    /// The path, at once: a tab switch fades, it doesn't push.
    private func replace(_ path: [Route]) {
        var now = Transaction()
        now.disablesAnimations = true
        withTransaction(now) { model.path = path }
    }

    /// The tab you're on: back to its root, and on Home's list to its top.
    private func reselect(_ t: AppTab) {
        switch t {
        case .projects:
            if model.path.isEmpty { toTop += 1 } else { model.path.removeAll() }
        case .inbox, .artifacts:
            if model.path.count > 1 { model.path.removeLast(model.path.count - 1) }
        case .settings: break
        }
    }

    /// A path changed from elsewhere: back past Inbox's or Artifacts' root
    /// is Home, so Projects; a notification's ask is Inbox; anything else
    /// pushed over their stack is Projects'.
    private func follow(_ path: [Route]) {
        let now: AppTab
        switch path.first {
        case nil: now = .projects
        case .review?: now = .inbox
        case let first?: now = first == stackRoot ? stack : .projects
        }
        guard now != stack else { return }
        stack = now
        stackRoot = path.first
        parked = []
        if tab != .settings { tab = now }
    }
}

/// The bar (canvas I1): four tabs, the selected one on a raised capsule
/// that slides to the next. A tab sinks under the finger, and its icon
/// bounces as it becomes the selected one. Inbox has an amber dot while
/// anything asks; Artifacts is off while there is no project.
struct TabBar: View {
    static let height: CGFloat = 50
    /// The tabs and the gap over them: what a screen keeps clear.
    static let room: CGFloat = height + 8

    @EnvironmentObject var model: AppModel
    let selected: AppTab
    /// There is a project for Artifacts to open.
    let artifacts: Bool
    var pick: (AppTab) -> Void
    @Namespace private var pill
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let asks = model.inbox.asks
        HStack(spacing: 10) {
            tab(.projects, PathIcon.projects, t("Projects"))
            tab(.inbox, PathIcon.inbox, t("Inbox"), dot: asks)
                .accessibilityValue(asks ? t("waits on you") : "")
            tab(.artifacts, PathIcon.artifacts, t("Artifacts"))
                .disabled(!artifacts)
            tab(.settings, PathIcon.settings, t("Settings"))
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .background(Theme.bg.ignoresSafeArea(edges: .bottom))
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: selected)
        .sensoryFeedback(.selection, trigger: selected)
    }

    private func tab(_ t: AppTab, _ d: String, _ label: String, dot: Bool = false) -> some View {
        let on = t == selected
        return Button { pick(t) } label: {
            PathIcon(d: d)
                .stroke(on ? Theme.text : Theme.dim, size: 24)
                .keyframeAnimator(initialValue: CGFloat(1), trigger: on) { icon, s in
                    icon.scaleEffect(s)
                } keyframes: { _ in
                    Motion.bounce(reduce: reduceMotion || !on)
                }
                .frame(width: 74, height: Self.height)
                .background {
                    if on {
                        if reduceMotion {
                            Capsule().fill(Theme.raised).transition(.opacity)
                        } else {
                            Capsule().fill(Theme.raised).matchedGeometryEffect(id: "on", in: pill)
                        }
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if dot {
                        Circle().fill(Theme.ask).frame(width: 8, height: 8).padding(.top, 9).padding(.trailing, 20)
                    }
                }
                .contentShape(Capsule())
        }
        .buttonStyle(TabPress())
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// A tab sinking under the finger on a spring; still with Reduce Motion.
private struct TabPress: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? Motion.pressScale : 1)
            .opacity(enabled ? 1 : 0.4)
            .animation(Motion.press, value: configuration.isPressed)
    }
}

extension AppModel {
    /// Where Inbox goes and whether anything asks: the review of the oldest
    /// approval, else the mate that has waited longest with a question or
    /// a merge, else the review's all clear.
    var inbox: (route: Route, asks: Bool) {
        if let a = board.approvals.values.min(by: { $0.createdAt < $1.createdAt }) { return (.review(a.mateId), true) }
        if let m = board.byPriority.first(where: { board.priority(of: $0) == 0 }) { return (.mate(m.id), true) }
        return (.review(""), false)
    }
}

extension EnvironmentValues {
    /// The room the tab bar takes at the bottom of the screen: none while
    /// it's away.
    @Entry var tabBarRoom: CGFloat = 0
}

extension View {
    /// Keeps the tab bar's room clear at the bottom of a screen in a stack.
    func tabBarRoom() -> some View { modifier(TabBarRoom()) }
}

private struct TabBarRoom: ViewModifier {
    @Environment(\.tabBarRoom) private var room

    func body(content: Content) -> some View {
        content.safeAreaPadding(.bottom, room)
    }
}
