import SwiftUI
import TtylKit

/// Home: by default a live feed of every mate (HomeFeed); the honeycomb
/// with the focused mate's card is one tap away and remembered.
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @AppStorage("home.honeycomb") private var honeycomb = false
    @ObservedObject private var shortcuts = ShortcutInbox.shared
    @State private var newMateTask = ""
    @State private var focusedId: String?
    @State private var showWorkspaces = false
    @State private var showNewMate = false
    @State private var showSettings = false
    @State private var draft = ""
    @FocusState private var typing: Bool
    @State private var showInbox = false
    @State private var inboxDrag: CGFloat = 0
    /// Where a mate's screen zooms out of (iOS 18 and later).
    @Namespace private var zoom

    private var mates: [Mate] { model.board.byPriority }
    private var focused: Mate? {
        focusedId.flatMap { model.board.mates[$0] } ?? mates.first
    }

    var body: some View {
        NavigationStack(path: $model.path) {
            VStack(spacing: 0) {
                if mates.isEmpty {
                    TopBar(onHost: { showSettings = true }, onInbox: openInbox)
                    EmptyHome(onStart: { showNewMate = true })
                } else if !honeycomb {
                    HomeFeed(
                        zoom: zoom,
                        onOpen: { model.path.append($0.parent ?? $0.id) },
                        onHost: { showSettings = true },
                        onInbox: openInbox,
                        onWorkspaces: { showWorkspaces = true },
                        onHoneycomb: { switchView(true) })
                        .frame(minHeight: 0, maxHeight: .infinity)
                        .transition(.opacity)
                } else {
                    TopBar(onHost: { showSettings = true }, onInbox: openInbox, onFeed: { switchView(false) })
                    // The honeycomb takes whatever room is left, so the card
                    // and the input stay together at the bottom and ride up
                    // with the keyboard.
                    HoneycombView(
                        mates: mates, focusedId: $focusedId,
                        onOpen: { model.path.append($0.id) },
                        onPinchOut: { showWorkspaces = true })
                        .frame(minHeight: 0, maxHeight: .infinity)
                        .clipped()
                        .transition(.opacity)
                    VStack(spacing: 10) {
                        if !typing {
                            Text("Drag to look around · pinch out for workspaces")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.faint)
                                .lineLimit(1)
                                .transition(.opacity)
                        }
                        if let m = focused {
                            FocusCard(mate: m, onOpen: { model.path.append(m.id) }, compact: typing, showMerge: true)
                                .zoomSource(id: m.id, in: zoom)
                                .padding(.horizontal, 16)
                                .id(m.id)
                                .transition(.asymmetric(
                                    insertion: .scale(scale: 0.96).combined(with: .opacity),
                                    removal: .opacity))
                        }
                    }
                    .layoutPriority(1)
                }
                InputBar(
                    text: $draft,
                    placeholder: inputTarget.map { t("Message {name}…", ["name": $0.label]) } ?? t("Ask a new mate anything…"),
                    onSend: {
                        if let m = inputTarget {
                            model.send(draft, to: m.id)
                        } else if !mates.isEmpty {
                            model.startMate(draft, workspace: nil, model: nil, watch: true)
                        } else {
                            showNewMate = true
                        }
                        draft = ""
                    },
                    onNew: { showNewMate = true },
                    focused: $typing)
                    .layoutPriority(1)
            }
            .animation(.spring(response: 0.35, dampingFraction: 0.9), value: typing)
            .animation(Motion.smooth, value: focused?.id)
            .background(Theme.bg)
            .overlay(alignment: .leading) { edgeSwipe }
            .overlay { inbox }
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { id in
                MateScreen(mateId: id)
                    .zoomDestination(id: id, in: zoom)
            }
        }
        .onChange(of: mates.first?.id) { _, _ in
            // Something new needs you: bring it to the middle.
            if model.path.isEmpty {
                withAnimation(.spring(response: 0.45, dampingFraction: 0.82)) { focusedId = nil }
            }
        }
        .onChange(of: model.path.count) { _, n in
            if n > 0 { showInbox = false }
        }
        .onChange(of: shortcuts.newMate) { _, text in
            // "Ask ttyl" from Siri, Shortcuts or the Action button.
            guard let text else { return }
            shortcuts.newMate = nil
            model.path = []
            newMateTask = text
            showNewMate = true
        }
        .sheet(isPresented: $showNewMate, onDismiss: { newMateTask = "" }) {
            NewMateSheet(initialTask: newMateTask).presentationDetents([.large])
        }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .fullScreenCover(isPresented: $showWorkspaces) { WorkspacesView() }
    }

    /// In the feed the input starts a new mate; in the honeycomb it talks
    /// to the focused one.
    private var inputTarget: Mate? { honeycomb ? focused : nil }

    private func switchView(_ toHoneycomb: Bool) {
        withAnimation(Motion.smooth) { honeycomb = toHoneycomb }
        Haptic.tap()
    }

    private func openInbox() {
        typing = false
        withAnimation(.spring(response: 0.35, dampingFraction: 0.88)) { showInbox = true }
    }

    private func closeInbox() {
        withAnimation(.spring(response: 0.35, dampingFraction: 0.88)) {
            showInbox = false
            inboxDrag = 0
        }
    }

    /// A thin strip on the left edge: swipe right to pull the inbox out.
    private var edgeSwipe: some View {
        Color.clear
            .frame(width: 18)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 12).onEnded { v in
                if v.translation.width > 50 { openInbox() }
            })
            .accessibilityHidden(true)
    }

    /// The inbox drawer over a dimmed home. Tap outside or swipe left to close.
    @ViewBuilder
    private var inbox: some View {
        GeometryReader { geo in
            let width = min(320, geo.size.width * 0.84)
            ZStack(alignment: .leading) {
                if showInbox {
                    Color.black.opacity(0.45 * Double(1 + min(0, inboxDrag) / width))
                        .ignoresSafeArea()
                        .onTapGesture(perform: closeInbox)
                        .transition(.opacity)
                        .accessibilityAddTraits(.isButton)
                        .accessibilityLabel("Close inbox")
                    InboxSidebar(onPick: { m in
                        closeInbox()
                        model.path.append(m.id)
                    })
                    .padding(.top, 8)
                    .frame(width: width)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .background(Theme.surface.ignoresSafeArea())
                    .overlay(alignment: .trailing) {
                        Rectangle().fill(Color.white.opacity(0.08)).frame(width: 1).ignoresSafeArea()
                    }
                    .offset(x: min(0, inboxDrag))
                    .gesture(DragGesture(minimumDistance: 10)
                        .onChanged { inboxDrag = $0.translation.width }
                        .onEnded { v in
                            if v.translation.width < -width / 3 || v.predictedEndTranslation.width < -width / 2 {
                                closeInbox()
                            } else {
                                withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) { inboxDrag = 0 }
                            }
                        })
                    .transition(.move(edge: .leading))
                    .accessibilityAddTraits(.isModal)
                }
            }
        }
    }
}

/// The glass navbar: the inbox with its count, the Mac and its
/// connection, and how much of the usage window is gone.
struct TopBar: View {
    @EnvironmentObject var model: AppModel
    var onHost: () -> Void
    var onInbox: () -> Void
    /// Back to the feed, when the honeycomb is showing.
    var onFeed: (() -> Void)?

    var body: some View {
        let n = model.board.needsYouCount
        HStack(spacing: 8) {
            Button(action: onInbox) {
                GlassIcon(systemName: "sidebar.left", weight: .medium)
                    .overlay(alignment: .topTrailing) {
                        if n > 0 {
                            Text(verbatim: "\(n)")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundStyle(Theme.bg)
                                .contentTransition(.numericText(value: Double(n)))
                                .padding(.horizontal, 5)
                                .frame(minWidth: 19, minHeight: 19)
                                .background(Theme.ask, in: Capsule())
                                .overlay(Capsule().stroke(Theme.bg, lineWidth: 2))
                                .offset(x: 5, y: -4)
                                .transition(.scale.combined(with: .opacity))
                        }
                    }
                    .animation(Motion.bouncy, value: n)
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel(t("Inbox, {n} need you", ["n": n]))
            Button(action: onHost) {
                HStack(spacing: 8) {
                    Circle().fill(dot).frame(width: 8, height: 8)
                        .animation(Motion.smooth, value: dot)
                    Text(model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host)
                        .font(.system(size: 14, weight: .semibold))
                        .lineLimit(1)
                }
                .padding(.horizontal, 16)
                .frame(height: 44)
                .glassCapsule()
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel(t("Settings, {status}", ["status": status]))
            Spacer()
            UsageRing(usage: model.board.usage)
            if let onFeed {
                Button(action: onFeed) { GlassIcon(systemName: "list.bullet", weight: .medium) }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("Feed")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .overlay(alignment: .bottom) {
            if case .offline(let why?) = model.connection {
                Text(why)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.errorText)
                    .padding(.top, 54)
                    .padding(.horizontal, 20)
                    .multilineTextAlignment(.center)
            }
        }
    }

    private var dot: Color {
        switch model.connection {
        case .live: return Theme.ok
        case .connecting: return Theme.ask
        case .offline: return Theme.error
        }
    }

    private var status: String {
        switch model.connection {
        case .live: return t("connected")
        case .connecting: return t("connecting")
        case .offline: return t("offline")
        }
    }
}

/// The usage capsule: a ring and the percentage, which rolls as it changes.
struct UsageRing: View {
    let usage: Usage

    var body: some View {
        if let w = usage.headline, let used = w.used {
            let color: Color = w.status == .limited ? Theme.error : (used >= 70 ? Theme.ask : Theme.dim)
            HStack(spacing: 7) {
                ZStack {
                    Circle().stroke(Color.white.opacity(0.14), lineWidth: 2.5)
                    Circle().trim(from: 0, to: min(1, used / 100))
                        .stroke(color, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 17, height: 17)
                Text(verbatim: "\(Int(used))%")
                    .font(Theme.mono(13, .semibold))
                    .foregroundStyle(color)
                    .contentTransition(.numericText(value: used))
            }
            .padding(.horizontal, 14)
            .frame(height: 44)
            .glassCapsule()
            .animation(Motion.smooth, value: used)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(t("Usage {n} percent", ["n": Int(used)]) + (w.resetsAt.map { t(", resets {time}", ["time": Theme.clock($0)]) } ?? ""))
        }
    }
}

/// The input at the bottom: a message to the focused mate, and + for a new one.
struct InputBar: View {
    @Binding var text: String
    var placeholder: String
    var onSend: () -> Void
    var onNew: () -> Void
    var focused: FocusState<Bool>.Binding
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var voice = Voice()

    var body: some View {
        let empty = text.trimmingCharacters(in: .whitespaces).isEmpty
        HStack(alignment: .bottom, spacing: 8) {
            Button(action: onNew) { GlassIcon(systemName: "plus", size: 48) }
                .buttonStyle(PressStyle())
                .accessibilityLabel("New mate")
            ComposerField(text: $text, placeholder: placeholder, lines: 4, focused: focused, onSubmit: onSend)
            if !empty && !voice.listening {
                Button {
                    onSend()
                } label: { SendIcon() }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("Send")
                    .transition(.scale.combined(with: .opacity))
            } else {
                MicButton(voice: voice)
                    .transition(.scale.combined(with: .opacity))
            }
        }
        .modifier(Dictation(voice: voice, text: $text))
        .animation(Motion.pick(Motion.snappy, reduce: reduceMotion), value: empty)
        .animation(Motion.pick(Motion.snappy, reduce: reduceMotion), value: voice.listening)
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 8)
    }
}

/// Home before the first mate: an empty honeycomb and a big +.
struct EmptyHome: View {
    var onStart: () -> Void

    var body: some View {
        VStack(spacing: 10) {
            ZStack {
                ForEach(Array(Honeycomb.cells(19).enumerated().dropFirst()), id: \.offset) { _, c in
                    let p = Honeycomb.point(q: c.q, r: c.r, spacing: 68)
                    let lens = Honeycomb.lens(distance: hypot(p.x, p.y), falloff: 210)
                    Circle()
                        .stroke(Color.white.opacity(0.14 * lens.opacity), style: StrokeStyle(lineWidth: 1.5, dash: [4, 4]))
                        .frame(width: 60 * lens.scale, height: 60 * lens.scale)
                        .offset(x: CGFloat(p.x), y: CGFloat(p.y))
                }
                Button(action: onStart) {
                    Image(systemName: "plus")
                        .font(.system(size: 28, weight: .medium))
                        .frame(width: 84, height: 84)
                        .background(Theme.surface, in: Circle())
                        .overlay(Circle().stroke(Color.white.opacity(0.3), lineWidth: 1.5))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Start a mate")
            }
            .frame(height: 330)
            Text("No mates yet").font(.system(size: 24, weight: .bold))
            Text("Start one here and it runs on your Mac. Each mate becomes a bubble, and the ones that need you float to the middle.")
                .font(.system(size: 15))
                .foregroundStyle(Theme.dim)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            Spacer()
        }
    }
}
