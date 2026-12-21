import SwiftUI
import WebKit
import os
import TtylKit

extension EnvironmentValues {
    /// The artifact whose page a frame shows, set by the artifact viewer, so
    /// its page can talk back (docs/ARTIFACTS-PHASE-3.md, C9). A file a mate
    /// sent has none, and its page gets no bridge.
    var artifactID: String? {
        get { self[ArtifactIDKey.self] }
        set { self[ArtifactIDKey.self] = newValue }
    }
}

private struct ArtifactIDKey: EnvironmentKey {
    static let defaultValue: String? = nil
}

/// A page, a diagram or an SVG, drawn in a web view that can't reach
/// anything (docs/ARTIFACTS-PHASE-2.md, B5). An artifact's page may also
/// call the bridge with the grants you gave it, and the first call that
/// needs one asks you, here, over the page (C9).
struct ArtifactWebView: View {
    let content: ArtifactFrame.Content
    @Environment(\.artifactID) private var artifactID
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @EnvironmentObject private var model: AppModel
    @StateObject private var port = PagePort()

    private var talks: Bool {
        if case .page = content { return artifactID != nil }
        return false
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            FrameView(content: content, port: talks ? port : nil)
                .ignoresSafeArea(edges: .bottom)
            // Over the page, above the home indicator.
            if let ask = port.asks.first {
                GrantPrompt(grant: ask.grant) { ok in Task { await port.answer(ok) } }
                    .id(ask.id)
                    .transition(Motion.slide(.bottom, reduce: reduceMotion))
            }
        }
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: port.asks.first?.id)
            .onAppear { port.bind(artifactID, model) }
            .onChange(of: artifactID) { _, id in port.bind(id, model) }
            // A prompt left open when the viewer goes answers no.
            .onDisappear { port.dropAll() }
    }
}

/// What an artifact page's bridge reaches: the artifact's grants on the
/// board, your answer to a prompt, and ttyld through the model.
@MainActor
final class PagePort: ObservableObject, FramePort {
    /// A grant a page asked for, waiting for your answer.
    struct Ask: Identifiable {
        let id = UUID()
        let grant: ArtifactGrant
        let answer: CheckedContinuation<Bool, Never>
    }

    @Published private(set) var asks: [Ask] = []
    private var id: String?
    private weak var model: AppModel?

    func bind(_ id: String?, _ model: AppModel) {
        if id != self.id { dropAll() }
        self.id = id
        self.model = model
    }

    func granted(_ grant: ArtifactGrant) -> Bool {
        guard let id, let a = model?.board.artifacts[id] else { return false }
        return a.grants.contains(grant)
    }

    func ask(_ grant: ArtifactGrant) async -> Bool {
        guard id != nil else { return false }
        return await withCheckedContinuation { asks.append(Ask(grant: grant, answer: $0)) }
    }

    /// Your answer to the prompt on screen. A yes asks ttyld for the grant
    /// first; the page's call goes on once ttyld has it.
    func answer(_ ok: Bool) async {
        guard !asks.isEmpty else { return }
        let first = asks.removeFirst()
        UINotificationFeedbackGenerator().notificationOccurred(ok ? .success : .warning)
        guard ok, let id, let model else { return first.answer.resume(returning: false) }
        do {
            try await model.setGrant(id, first.grant, on: true)
            first.answer.resume(returning: true)
        } catch {
            model.show(error)
            first.answer.resume(returning: false)
        }
    }

    /// Every prompt on screen answers no: the viewer went, or the page in
    /// the frame is a new one.
    func dropAll() {
        let open = asks
        asks = []
        for a in open { a.answer.resume(returning: false) }
    }

    func message(_ text: String) async throws {
        let (model, id) = try bound()
        try await model.pageMessage(id, text: text)
    }

    func state() async throws -> [String: JSONValue] {
        let (model, id) = try bound()
        return try await model.pageState(id)
    }

    func setState(_ key: String, _ value: JSONValue) async throws {
        let (model, id) = try bound()
        try await model.setPageState(id, key: key, value: value)
    }

    private func bound() throws -> (AppModel, String) {
        guard let model, let id else { throw ClientError(status: 0, message: "no artifact") }
        return (model, id)
    }
}

/// The web view itself: nothing persists, content rules block every load
/// but the CDN hosts, the `ttyl-artifact:` scheme serves the one document
/// with the CSP, and the only navigation allowed is to that document. Links
/// do nothing; Share is the way out. With a `port`, a page's calls reach a
/// handler that lives in a content world of its own, through a script
/// there, and the page's own world has no `window.webkit` (the spike,
/// "iPhone", shape A).
private struct FrameView: UIViewRepresentable {
    let content: ArtifactFrame.Content
    let port: PagePort?
    @Environment(\.colorScheme) private var colorScheme

    private static let log = Logger(subsystem: "sh.ttyl.phone", category: "artifact-frame")
    /// Where the bridge's script and handler live, out of the page's reach.
    private static let world = WKContentWorld.world(name: "ttyl-bridge")

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(context.coordinator, forURLScheme: ArtifactFrame.scheme)
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.dataDetectorTypes = []
        if port != nil {
            let script = WKUserScript(source: FrameBridge.script, injectionTime: .atDocumentStart,
                                      forMainFrameOnly: true, in: Self.world)
            config.userContentController.addUserScript(script)
            config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: Self.world, name: "bridge")
        }
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsLinkPreview = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.port = port
        let doc = Data(ArtifactFrame.document(content, colorScheme == .dark ? .dark : .light).utf8)
        guard doc != coordinator.document else { return }
        coordinator.document = doc
        Task { @MainActor in
            guard let rules = await Self.rules() else { return }
            if !coordinator.ruled {
                web.configuration.userContentController.add(rules)
                coordinator.ruled = true
            }
            web.load(URLRequest(url: coordinator.nextLoad()))
        }
    }

    /// The content rules, compiled once. Without them nothing loads.
    @MainActor private static var compiled: WKContentRuleList?

    @MainActor private static func rules() async -> WKContentRuleList? {
        if let compiled { return compiled }
        do {
            let list = try await WKContentRuleListStore.default()
                .compileContentRuleList(forIdentifier: "ttyl-artifact-frame", encodedContentRuleList: ArtifactFrame.contentRules)
            compiled = list
            return list
        } catch {
            log.error("content rules didn't compile: \(error.localizedDescription, privacy: .public)")
            return nil
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKURLSchemeHandler, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        var document = Data()
        var ruled = false
        var port: PagePort?
        let bridge = FrameBridge()
        private var loads = 0
        /// The URL of the load the app just asked for. Any other load of the
        /// frame is the page's own doing.
        private var expected: URL?

        /// A URL of the frame's own for the app's next load.
        func nextLoad() -> URL {
            loads += 1
            let url = URL(string: "\(ArtifactFrame.scheme)://frame/?load=\(loads)")!
            expected = url
            return url
        }

        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            let url = task.request.url ?? URL(string: "\(ArtifactFrame.scheme)://frame/")!
            let ok = url.host == "frame" && url.path == "/"
            let response = HTTPURLResponse(url: url, statusCode: ok ? 200 : 404, httpVersion: "HTTP/1.1", headerFields: [
                "Content-Type": "text/html; charset=utf-8",
                "Content-Security-Policy": ArtifactFrame.csp,
                "Cache-Control": "no-store",
            ])!
            task.didReceive(response)
            task.didReceive(ok ? document : Data())
            task.didFinish()
        }

        func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            let url = action.request.url
            if let url, url.scheme == ArtifactFrame.scheme, url.host == "frame", action.targetFrame?.isMainFrame == true {
                // Counted here, before the new page's request, so it runs
                // no script the bridge would still answer.
                if url == expected {
                    expected = nil
                    bridge.appLoaded()
                    port?.dropAll()
                } else if !Self.sameDocument(url, webView.url) {
                    FrameView.log.notice("the page loaded itself again; the bridge answers it no more")
                    bridge.pageLoaded()
                }
                return .allow
            }
            FrameView.log.notice("blocked navigation to \(url?.absoluteString ?? "?", privacy: .public)")
            return .cancel
        }

        /// A jump to a fragment of the page on screen, which loads nothing.
        private static func sameDocument(_ url: URL, _ current: URL?) -> Bool {
            guard url.fragment != nil, let current else { return false }
            let base = { (u: URL) in u.absoluteString.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first }
            return base(url) == base(current)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            FrameView.log.notice("blocked window to \(action.request.url?.absoluteString ?? "?", privacy: .public)")
            return nil
        }

        /// A call from the page, which the script in the bridge's world
        /// passed on as JSON text. The answer goes back the same way.
        func userContentController(_ controller: WKUserContentController,
                                   didReceive message: WKScriptMessage) async -> (Any?, String?) {
            guard message.frameInfo.isMainFrame, let json = message.body as? String, let port else { return (nil, nil) }
            return (await bridge.answer(json, port: port), nil)
        }
    }
}

extension ArtifactGrant {
    var symbol: String {
        switch self {
        case .message: return "text.bubble"
        case .state: return "tray.full"
        }
    }

    /// What the page may do now, on its chip.
    var held: String {
        switch self {
        case .message: return t("Can message the mate")
        case .state: return t("Remembers state")
        }
    }

    /// What revoking does.
    var revokes: String {
        switch self {
        case .message: return t("Stop the page messaging the mate")
        case .state: return t("Stop the page remembering, and forget what it kept")
        }
    }

    /// What the page asks for, on the prompt.
    var asking: String {
        switch self {
        case .message: return t("This page wants to message the mate.")
        case .state: return t("This page wants to remember state, up to 64 KB.")
        }
    }
}

/// A page asks for a grant, at the first call that needs it. Once per load:
/// no turns the page's calls down until it loads again.
private struct GrantPrompt: View {
    let grant: ArtifactGrant
    let answer: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: grant.symbol)
                    .font(.step(.row))
                    .foregroundStyle(Theme.ask)
                    .frame(width: 36, height: 36)
                    .background(Theme.ask.opacity(0.14), in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
                Text(verbatim: grant.asking)
                    .font(.step(.row))
                    .foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            HStack(spacing: 10) {
                Button("Don’t allow") { answer(false) }
                    .buttonStyle(PillButtonStyle(height: 44))
                Button("Allow") { answer(true) }
                    .buttonStyle(PillButtonStyle(primary: true, height: 44))
            }
        }
        .padding(16)
        .card(20)
        .shadow(color: .black.opacity(0.18), radius: 18, y: 6)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("The page asks")
    }
}

/// The grants an artifact's page holds, each a chip whose menu takes it
/// back (C8's list on the card). Nothing when it holds none.
struct ArtifactGrantsRow: View {
    @EnvironmentObject var model: AppModel
    let view: ArtifactView

    var body: some View {
        if view.kind == .page && !view.grants.isEmpty {
            HStack(spacing: 8) {
                ForEach(view.grants, id: \.self) { grant in
                    Menu {
                        Section(grant.revokes) {
                            Button(role: .destructive) { Self.revoke(grant, on: view, model) } label: { Text("Revoke") }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: grant.symbol).font(.system(size: 11, weight: .semibold))
                            Text(verbatim: grant.held)
                        }
                    }
                    .buttonStyle(ChipStyle())
                    .accessibilityHint(Text(verbatim: grant.revokes))
                }
            }
            .transition(.opacity)
        }
    }

    /// Takes `grant` back from the page; the artifact screen's menu does too.
    static func revoke(_ grant: ArtifactGrant, on view: ArtifactView, _ model: AppModel) {
        Task {
            do { try await model.setGrant(view.id, grant, on: false) } catch { model.show(error) }
        }
    }
}
