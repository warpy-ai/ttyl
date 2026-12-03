import SwiftUI
import TtylKit

@main
struct TtylApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    init() {
        Notifications.install()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .onAppear { Notifications.shared.model = model }
                // Scanning the Mac's QR code with the Camera app opens this.
                .onOpenURL { url in
                    if let link = PairLink(url: url) { model.pendingLink = link }
                }
        }
        .onChange(of: phase) { _, now in
            switch now {
            case .active: model.wake()
            case .background: model.wentAway()
            default: break
            }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel
    @AppStorage(Prefs.appearance) private var appearance = ""
    @AppStorage(Prefs.macAppearance) private var macAppearance = ""
    @AppStorage(Prefs.matchMac) private var matchMac = true

    var body: some View {
        let shown = Appearance.shown(phone: appearance, mac: macAppearance, matching: matchMac)
        ZStack(alignment: .top) {
            Theme.bg.ignoresSafeArea()
            if model.pairing == nil {
                PairView()
                    .transition(.opacity)
            } else {
                HomeView()
                    .transition(.opacity)
            }
            if let toast = model.toast {
                Toast(text: toast)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .onTapGesture { model.toast = nil }
            }
        }
        .animation(.easeInOut(duration: 0.25), value: model.pairing == nil)
        .animation(.spring(response: 0.35), value: model.toast)
        .tint(Theme.text)
        .preferredColorScheme(shown.scheme.colorScheme)
        .onChange(of: shown, initial: true) { _, a in Paint.shared.show(a) }
    }
}

struct Toast: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 14, weight: .medium))
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Theme.surface, in: Capsule())
            .overlay(Capsule().stroke(Theme.edge))
            .shadow(color: .black.opacity(0.15), radius: 14, y: 6)
            .padding(.horizontal, 16)
    }
}
