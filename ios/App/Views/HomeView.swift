import SwiftUI
import TtylKit

/// Home: the floating honeycomb, and the focused mate's card below it.
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @State private var focusedId: String?
    @State private var showWorkspaces = false
    @State private var showNewMate = false
    @State private var showSettings = false
    @State private var draft = ""
    @FocusState private var typing: Bool
    @State private var showInbox = false
    @State private var inboxDrag: CGFloat = 0

    private var mates: [Mate] { model.board.byPriority }
    private var focused: Mate? {
        focusedId.flatMap { model.board.mates[$0] } ?? mates.first
    }

    var body: some View {
        NavigationStack(path: $model.path) {
            VStack(spacing: 0) {
                TopBar(onHost: { showSettings = true }, onInbox: openInbox)
                if mates.isEmpty {
                    EmptyHome(onStart: { showNewMate = true })
                } else {
                    // The honeycomb takes whatever room is left, so the card
                    // and the input stay together at the bottom and ride up
                    // with the keyboard.
                    HoneycombView(
                        mates: mates, focusedId: $focusedId,
                        onOpen: { model.path.append($0.id) },
                        onPinchOut: { showWorkspaces = true })
                        .frame(minHeight: 0, maxHeight: .infinity)
                        .clipped()
                    VStack(spacing: 10) {
                        if !typing {
                            Text("Drag to look around · pinch out for workspaces")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.faint)
                                .lineLimit(1)
                                .transition(.opacity)
                        }
                        if let m = focused {
                            FocusCard(mate: m, onOpen: { model.path.append(m.id) }, compact: typing)
                                .padding(.horizontal, 16)
                        }
                    }
                    .layoutPriority(1)
                }
                InputBar(
                    text: $draft,
                    placeholder: focused.map { t("Message {name}…", ["name": $0.label]) } ?? t("Ask a new mate anything…"),
                    onSend: {
                        if let m = focused { model.send(draft, to: m.id) } else { showNewMate = true }
                        draft = ""
                    },
                    onNew: { showNewMate = true },
                    focused: $typing)
                    .layoutPriority(1)
            }
            .animation(.spring(response: 0.35, dampingFraction: 0.9), value: typing)
            .background(Theme.bg)
            .overlay(alignment: .leading) { edgeSwipe }
            .overlay { inbox }
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { id in
                MateScreen(mateId: id)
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
        .sheet(isPresented: $showNewMate) { NewMateSheet().presentationDetents([.large]) }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .fullScreenCover(isPresented: $showWorkspaces) { WorkspacesView() }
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

/// The Mac's name and connection, and the usage ring.
struct TopBar: View {
    @EnvironmentObject var model: AppModel
    var onHost: () -> Void
    var onInbox: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Button(action: onInbox) {
                Image(systemName: "sidebar.left")
                    .font(.system(size: 16, weight: .medium))
                    .frame(width: 34, height: 34)
                    .background(Theme.surface, in: Circle())
                    .overlay(Circle().stroke(Color.white.opacity(0.1)))
                    .overlay(alignment: .topTrailing) {
                        let n = model.board.needsYouCount
                        if n > 0 {
                            Text(verbatim: "\(n)")
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(Theme.bg)
                                .frame(minWidth: 16, minHeight: 16)
                                .background(Theme.ask, in: Capsule())
                                .offset(x: 4, y: -4)
                        }
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(t("Inbox, {n} need you", ["n": model.board.needsYouCount]))
            Button(action: onHost) {
                HStack(spacing: 8) {
                    Circle().fill(dot).frame(width: 8, height: 8)
                    Text(model.board.host.isEmpty ? (model.pairing?.macName ?? "Mac") : model.board.host)
                        .font(.system(size: 13, weight: .medium))
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(Theme.surface, in: Capsule())
                .overlay(Capsule().stroke(Color.white.opacity(0.1)))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(t("Settings, {status}", ["status": status]))
            Spacer()
            UsageRing(usage: model.board.usage)
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .overlay(alignment: .bottom) {
            if case .offline(let why?) = model.connection {
                Text(why)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.errorText)
                    .padding(.top, 50)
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

struct UsageRing: View {
    let usage: Usage

    var body: some View {
        if let w = usage.headline, let used = w.used {
            let color: Color = w.status == .limited ? Theme.error : (used >= 70 ? Theme.ask : Theme.dim)
            HStack(spacing: 6) {
                ZStack {
                    Circle().stroke(Color.white.opacity(0.14), lineWidth: 2.5)
                    Circle().trim(from: 0, to: min(1, used / 100))
                        .stroke(color, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 18, height: 18)
                Text(verbatim: "\(Int(used))%").font(Theme.mono(13, .medium)).foregroundStyle(color)
            }
            .frame(minHeight: 44)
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

    var body: some View {
        HStack(alignment: .bottom, spacing: 10) {
            Button(action: onNew) {
                Image(systemName: "plus")
                    .font(.system(size: 18, weight: .semibold))
                    .frame(width: 46, height: 46)
                    .background(Theme.surface, in: Circle())
                    .overlay(Circle().stroke(Color.white.opacity(0.1)))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New mate")
            TextField(placeholder, text: $text, axis: .vertical)
                .lineLimit(1...4)
                .font(.system(size: 15))
                .padding(.horizontal, 18)
                .padding(.vertical, 13)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 23, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 23, style: .continuous).stroke(Color.white.opacity(0.1)))
                .focused(focused)
                .submitLabel(.send)
                .onSubmit(onSend)
            if !text.trimmingCharacters(in: .whitespaces).isEmpty {
                Button(action: onSend) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(Theme.bg)
                        .frame(width: 46, height: 46)
                        .background(Theme.text, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Send")
            }
        }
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
