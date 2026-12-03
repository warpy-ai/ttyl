import SwiftUI
import TtylKit

/// Settings › Appearance (docs/DESIGN.md, "On the iPhone"): Match the Mac,
/// then the scheme, the theme, the accent and the density, kept on this
/// phone. While it matches the Mac, the theme and the accent are the Mac's.
/// Each choice paints at once.
struct AppearanceView: View {
    @EnvironmentObject var model: AppModel
    @AppStorage(Prefs.appearance) private var stored = ""
    @AppStorage(Prefs.macAppearance) private var mac = ""
    @AppStorage(Prefs.matchMac) private var matchMac = true
    @AppStorage(Prefs.floating) private var floating = true
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let a = Appearance.shown(phone: stored, mac: mac, matching: matchMac)
        let scheme: Scheme = colorScheme == .dark ? .dark : .light
        let theme = Theme.table.theme(a.theme)
        List {
            Section {
                Toggle(isOn: matching) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Match the Mac")
                        Text("Use the Mac's theme and accent").font(.system(size: 12.5)).foregroundStyle(Theme.faint)
                    }
                }
            } header: {
                Text(verbatim: model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host)
            } footer: {
                Text("On by default. Turn it off to give this iPhone its own look.")
            }
            .listRowBackground(Theme.surface)
            Section("Color scheme") {
                Picker("Color scheme", selection: set(\.scheme)) {
                    Text("Auto").tag(Appearance.SchemeChoice.auto)
                    Text("Light").tag(Appearance.SchemeChoice.light)
                    Text("Dark").tag(Appearance.SchemeChoice.dark)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            }
            .listRowBackground(Theme.surface)
            Section("Theme") {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 3), spacing: 14) {
                    ForEach(Theme.table.themes) { th in
                        ThemeTile(theme: th, scheme: scheme, on: th.id == theme.id) {
                            change { $0.theme = th.id; $0.accent = nil }
                        }
                    }
                }
                .padding(.vertical, 8)
                .disabled(matchMac)
                .opacity(matchMac ? 0.55 : 1)
            }
            .listRowBackground(Theme.surface)
            Section("Accent") {
                HStack(spacing: 12) {
                    Swatch(color: theme[scheme].accent, own: true, on: a.accent == nil, label: t("The theme's own")) {
                        change { $0.accent = nil }
                    }
                    ForEach(Theme.table.accents, id: \.self) { c in
                        Swatch(color: c, on: a.accent == c, label: accentNames[c.hex] ?? c.hex) {
                            change { $0.accent = c }
                        }
                    }
                }
                .padding(.vertical, 6)
                .disabled(matchMac)
                .opacity(matchMac ? 0.55 : 1)
            }
            .listRowBackground(Theme.surface)
            Section("Layout") {
                HStack {
                    Text("Density")
                    Spacer()
                    Picker("Density", selection: set(\.density)) {
                        Text("Comfortable").tag(Appearance.Density.comfortable)
                        Text("Compact").tag(Appearance.Density.compact)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .fixedSize()
                }
                Toggle(isOn: $floating) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Animated honeycomb")
                        Text("Halos breathe and turn. Off with Reduce Motion.").font(.system(size: 12.5)).foregroundStyle(Theme.faint)
                    }
                }
            }
            .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle("Appearance")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// Turning Match the Mac off starts the phone's own look from the Mac's,
    /// so nothing jumps.
    private var matching: Binding<Bool> {
        Binding(get: { matchMac }, set: { on in
            if !on, !mac.isEmpty { stored = Appearance.shown(phone: stored, mac: mac, matching: true).json }
            matchMac = on
        })
    }

    private func change(_ edit: (inout Appearance) -> Void) {
        var a = Appearance(json: stored)
        edit(&a)
        stored = a.json
    }

    private func set<V>(_ key: WritableKeyPath<Appearance, V>) -> Binding<V> {
        Binding(get: { Appearance(json: stored)[keyPath: key] }, set: { v in change { $0[keyPath: key] = v } })
    }

    /// The swatches' names, for VoiceOver.
    private let accentNames = [
        "#3d6ef5": t("Blue"), "#4fb4f2": t("Sky"), "#35b27a": t("Green"),
        "#e8963a": t("Orange"), "#ec5f8f": t("Pink"), "#9b6cf2": t("Violet"),
    ]
}

/// A theme's name from themes.json, in the phone's language.
func themeName(_ theme: ColorTheme) -> String {
    let names = [
        "Warm ink": t("Warm ink"), "Cool": t("Cool"), "Ember": t("Ember"), "Moss": t("Moss"),
        "Plum": t("Plum"), "Graphite": t("Graphite"), "Rose": t("Rose"),
    ]
    return names[theme.name] ?? theme.name
}

/// A theme in its own colours: its background, lines of its text, a dot of
/// its accent. The one in use has an ink ring.
private struct ThemeTile: View {
    let theme: ColorTheme
    let scheme: Scheme
    let on: Bool
    let pick: () -> Void

    var body: some View {
        let v = phoneTokens(theme[scheme], scheme)
        Button(action: pick) {
            VStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Color(UIColor(v[.bg])))
                    .frame(height: 64)
                    .overlay(alignment: .topLeading) {
                        VStack(alignment: .leading, spacing: 6) {
                            bar(v[.text], 0.8).padding(.trailing, 21)
                            bar(v[.text], 0.35)
                            bar(v[.text], 0.35).padding(.trailing, 13)
                        }
                        .padding(9)
                    }
                    .overlay(alignment: .bottomTrailing) {
                        Circle().fill(Color(UIColor(v[.accent]))).frame(width: 14, height: 14).padding(9)
                    }
                    .overlay {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(on ? Theme.text : Color(UIColor(v[.edge])), lineWidth: on ? 2 : 1)
                    }
                Text(verbatim: themeName(theme))
                    .font(.system(size: 12, weight: on ? .semibold : .regular))
                    .foregroundStyle(on ? Theme.text : Theme.dim)
                    .lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(themeName(theme))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func bar(_ c: RGBA, _ opacity: Double) -> some View {
        Capsule().fill(Color(UIColor(c)).opacity(opacity)).frame(height: 5)
    }
}

/// An accent to pick. The theme's own is half accent, half surface.
private struct Swatch: View {
    let color: RGBA
    var own = false
    let on: Bool
    let label: String
    let pick: () -> Void

    var body: some View {
        Button(action: pick) {
            Circle()
                .fill(own ? Theme.surface : Color(UIColor(color)))
                .overlay {
                    if own {
                        Circle().trim(from: 0, to: 0.5).fill(Color(UIColor(color))).rotationEffect(.degrees(-90))
                        Circle().strokeBorder(Theme.edge)
                    }
                }
                .frame(width: 28, height: 28)
                .padding(3)
                .overlay { if on { Circle().strokeBorder(Theme.text, lineWidth: 2) } }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
