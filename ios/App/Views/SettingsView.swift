import SwiftUI
import TtylKit

struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @AppStorage(Prefs.notifyAsks) private var asks = true
    @AppStorage(Prefs.notifyReplies) private var replies = true
    @AppStorage(Prefs.notifyErrors) private var errors = true
    @AppStorage(Prefs.quietHours) private var quiet = false
    @AppStorage(Prefs.appearance) private var appearance = ""
    @AppStorage(Prefs.macAppearance) private var macAppearance = ""
    @AppStorage(Prefs.matchMac) private var matchMac = true
    @State private var confirmUnpair = false
    @State private var path: [Page] = Self.demoPath

    enum Page: Hashable { case appearance }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section("Mac") {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 8) {
                            Circle().fill(model.connection == .live ? Theme.ok : Theme.error).frame(width: 8, height: 8)
                            Text(model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host)
                        }
                        Text(connectionText).font(.system(size: 12.5)).foregroundStyle(Theme.faint)
                        if let p = model.pairing {
                            Text(verbatim: "\(p.address):\(p.port)").font(Theme.mono(12)).foregroundStyle(Theme.faint)
                        }
                    }
                }
                .listRowBackground(Theme.surface)
                Section("Notify me when") {
                    Toggle("A mate asks or needs approval", isOn: $asks)
                    Toggle("A mate replies", isOn: $replies)
                    Toggle("Something crashes", isOn: $errors)
                    Toggle(isOn: $quiet) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Quiet hours")
                            Text("23:00 to 08:00, approvals and crashes still come through")
                                .font(.system(size: 12.5)).foregroundStyle(Theme.faint)
                        }
                    }
                }
                .listRowBackground(Theme.surface)
                Section {
                    Toggle(isOn: .constant(false)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Live Activity")
                            Text("Arrives with push notifications").font(.system(size: 12.5)).foregroundStyle(Theme.faint)
                        }
                    }
                    .disabled(true)
                } header: {
                    Text("Lock screen")
                } footer: {
                    Text("Notifications show while ttyl is open or was used recently. Notifications that reach a closed app need push, which is coming next.")
                }
                .listRowBackground(Theme.surface)
                Section {
                    NavigationLink(value: Page.appearance) {
                        HStack {
                            Text("Appearance")
                            Spacer()
                            Text(verbatim: themeName(Theme.table.theme(Appearance.shown(phone: appearance, mac: macAppearance, matching: matchMac).theme)))
                                .foregroundStyle(Theme.faint)
                        }
                    }
                }
                .listRowBackground(Theme.surface)
                Section {
                    Button("Unpair this phone", role: .destructive) { confirmUnpair = true }
                } footer: {
                    Text(t("ttyl {version} · protocol {n}", ["version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "", "n": 2]))
                        .font(Theme.mono(12))
                }
                .listRowBackground(Theme.surface)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: Page.self) { _ in AppearanceView() }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .confirmationDialog("Unpair this phone?", isPresented: $confirmUnpair, titleVisibility: .visible) {
                Button("Unpair", role: .destructive) {
                    Task {
                        await model.unpair()
                        dismiss()
                    }
                }
            } message: {
                Text("The Mac forgets this phone. Pair again from Settings › Phone on the Mac.")
            }
        }
        .presentationBackground(Theme.bg)
    }

    /// `-demoSettings appearance` opens on Appearance.
    private static var demoPath: [Page] {
        #if DEBUG
        if Demo.isOn && UserDefaults.standard.string(forKey: "demoSettings") == "appearance" { return [.appearance] }
        #endif
        return []
    }

    private var connectionText: String {
        switch model.connection {
        case .live: return t("Connected over Tailscale")
        case .connecting: return t("Connecting…")
        case .offline(let why): return why ?? t("Offline")
        }
    }
}
