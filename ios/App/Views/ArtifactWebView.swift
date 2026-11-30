import SwiftUI
import WebKit
import os
import TtylKit

/// A page, a diagram or an SVG, drawn in a web view that can't reach
/// anything (docs/ARTIFACTS-PHASE-2.md, B5): nothing persists, the page has
/// no message handler to call, content rules block every load but the CDN
/// hosts, the `ttyl-artifact:` scheme serves the one document with the CSP,
/// and the only navigation allowed is to that document. Links do nothing;
/// Share is the way out.
struct ArtifactWebView: UIViewRepresentable {
    let content: ArtifactFrame.Content
    @Environment(\.colorScheme) private var colorScheme

    private static let url = URL(string: "\(ArtifactFrame.scheme)://frame/")!
    private static let log = Logger(subsystem: "sh.ttyl.phone", category: "artifact-frame")

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(context.coordinator, forURLScheme: ArtifactFrame.scheme)
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.dataDetectorTypes = []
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
        let doc = Data(ArtifactFrame.document(content, colorScheme == .dark ? .dark : .light).utf8)
        guard doc != context.coordinator.document else { return }
        context.coordinator.document = doc
        Task { @MainActor in
            guard let rules = await Self.rules() else { return }
            if !context.coordinator.ruled {
                web.configuration.userContentController.add(rules)
                context.coordinator.ruled = true
            }
            web.load(URLRequest(url: Self.url))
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

    final class Coordinator: NSObject, WKURLSchemeHandler, WKNavigationDelegate, WKUIDelegate {
        var document = Data()
        var ruled = false

        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            let url = task.request.url ?? ArtifactWebView.url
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
            if url?.scheme == ArtifactFrame.scheme, url?.host == "frame", action.targetFrame?.isMainFrame == true {
                return .allow
            }
            ArtifactWebView.log.notice("blocked navigation to \(url?.absoluteString ?? "?", privacy: .public)")
            return .cancel
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            ArtifactWebView.log.notice("blocked window to \(action.request.url?.absoluteString ?? "?", privacy: .public)")
            return nil
        }
    }
}
