import SwiftUI
import UIKit
import TtylKit

/// The share extension's entry point (`NSExtensionPrincipalClass`): the
/// sheet that sends what another app shared to the paired Mac.
final class ShareViewController: UIViewController {
    /// This share's copies of the shared files, deleted when the sheet closes.
    private let folder = FileManager.default.temporaryDirectory
        .appendingPathComponent("share-\(UUID().uuidString)", isDirectory: true)

    override func viewDidLoad() {
        super.viewDidLoad()
        let model = ShareModel(pairing: Keychain.load()) { [weak self] sent in self?.close(sent: sent) }
        let host = UIHostingController(rootView: ShareView(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let folder = folder
        Task { await model.start(items, folder: folder) }
    }

    private func close(sent: Bool) {
        try? FileManager.default.removeItem(at: folder)
        if sent {
            extensionContext?.completeRequest(returningItems: nil)
        } else {
            extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }
    }
}
