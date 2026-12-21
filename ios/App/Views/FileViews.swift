import SwiftUI
import QuickLook
import UIKit
import TtylKit

/// Where a file in a conversation comes from on the Mac.
enum FileSource: Hashable, Identifiable {
    /// A file a mate sent (`send_file`).
    case sent(FileRef)
    /// Something the owner attached to a message on the Mac.
    case attached(messageId: String, index: Int, Attachment)
    /// One version of an artifact a mate published.
    case artifact(id: String, version: Int, name: String)
    /// A photo you sent the Captain, by its path on the Mac (`POST /v1/previews`).
    case mac(Attachment)

    var id: String { cacheKey }

    var name: String {
        switch self {
        case .sent(let f): return f.name
        case .attached(_, _, let a): return a.name
        case .artifact(_, _, let name): return name
        case .mac(let a): return (a.path as NSString).lastPathComponent
        }
    }

    var size: Int64 {
        switch self {
        case .sent(let f): return f.size
        case .attached(_, _, let a): return a.size
        case .artifact: return 0
        case .mac(let a): return a.size
        }
    }

    var kind: FileKind { FileKind(name: name) }

    var cacheKey: String {
        switch self {
        case .sent(let f): return "f-" + f.id
        case .attached(let m, let i, _): return "a-\(m)-\(i)"
        // A version never changes once published.
        case .artifact(let id, let n, _): return "r-\(id)-\(n)"
        // The Mac never rewrites an upload in place.
        case .mac(let a):
            // FNV-1a of the path: the same key on every launch.
            let h = a.path.utf8.reduce(UInt64(14_695_981_039_346_656_037)) { ($0 ^ UInt64($1)) &* 1_099_511_628_211 }
            return "p-" + String(h, radix: 36)
        }
    }

    /// The name as a safe single path component.
    var safeName: String {
        let n = (name as NSString).lastPathComponent
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: ":", with: "_")
        return n.isEmpty || n == "." || n == ".." ? "file" : n
    }
}

// ---- in the conversation ------------------------------------------------------

/// A file in the conversation: a card to tap, or the picture itself.
struct FileCard: View {
    @EnvironmentObject var model: AppModel
    let source: FileSource
    @State private var open: FileSource?

    var body: some View {
        Group {
            if source.kind == .image {
                ImageThumb(source: source, maxHeight: 260) { open = source }
            } else {
                Button { open = source } label: { card }
                    .buttonStyle(.plain)
            }
        }
        .sheet(item: $open) { s in FileSheet(source: s) }
    }

    private var card: some View {
        HStack(spacing: 12) {
            Image(systemName: source.kind.symbol)
                .font(.step(.row))
                .foregroundStyle(Theme.text)
                .frame(width: 40, height: 40)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: source.name)
                    .font(.step(.row))
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(verbatim: FileKind.size(source.size) + " · " + Self.kindLabel(source))
                    .font(.step(.cap))
                    .foregroundStyle(Theme.faint)
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.faint)
        }
        .padding(10)
        .contentShape(Rectangle())
        .card(14)
        .frame(maxWidth: 360, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: source.name))
        .accessibilityHint("Opens the file")
    }

    static func kindLabel(_ s: FileSource) -> String {
        let ext = (s.name as NSString).pathExtension.uppercased()
        switch s.kind {
        case .markdown: return t("Document")
        case .pdf: return "PDF"
        default: return ext.isEmpty ? t("File") : ext
        }
    }
}

/// An image file, loaded from the Mac and shown in the conversation.
struct ImageThumb: View {
    @EnvironmentObject var model: AppModel
    let source: FileSource
    var maxHeight: CGFloat = 260
    var square = false
    var onTap: () -> Void
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Button(action: onTap) {
            Group {
                if let image {
                    if square {
                        Color.clear.overlay(Image(uiImage: image).resizable().scaledToFill())
                    } else {
                        Image(uiImage: image).resizable().scaledToFit()
                    }
                } else {
                    ZStack {
                        Theme.surface
                        if failed {
                            Image(systemName: "photo").foregroundStyle(Theme.faint)
                        } else {
                            ProgressView()
                        }
                    }
                    .frame(width: square ? nil : 200, height: square ? nil : 150)
                }
            }
            .frame(maxWidth: square ? nil : 300, maxHeight: square ? nil : maxHeight, alignment: .leading)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.line))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: source.name))
        .accessibilityHint("Opens the image")
        .task(id: source) {
            guard image == nil else { return }
            do {
                let url = try await model.fetch(source)
                image = await Task.detached { UIImage(contentsOfFile: url.path)?.preparingThumbnail(of: CGSize(width: 900, height: 900)) }.value
                failed = image == nil
            } catch {
                failed = true
            }
        }
    }
}

/// What the owner attached on the Mac, above their message: pictures as
/// small squares, everything else as cards.
struct AttachmentStrip: View {
    let message: Message
    @State private var open: FileSource?

    var body: some View {
        let all = message.attachments.enumerated().map {
            FileSource.attached(messageId: message.id, index: $0.offset, $0.element)
        }
        let images = all.filter { $0.kind == .image }
        VStack(alignment: .trailing, spacing: 6) {
            if !images.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(images) { s in
                            ImageThumb(source: s, square: true) { open = s }
                                .frame(width: 92, height: 92)
                        }
                    }
                }
                .defaultScrollAnchor(.trailing)
            }
            ForEach(all.filter { $0.kind != .image }) { s in
                if case .attached(_, _, let a) = s, a.kind == .folder {
                    Label { Text(verbatim: a.name) } icon: { Image(systemName: "folder") }
                        .font(.step(.sub))
                        .foregroundStyle(Theme.dim)
                        .padding(.horizontal, 10).frame(minHeight: 32)
                        .background(Theme.surface, in: Capsule())
                } else {
                    FileCard(source: s)
                }
            }
        }
        .sheet(item: $open) { s in FileSheet(source: s) }
    }
}

// ---- the viewer ----------------------------------------------------------------

/// Loads a file from the Mac, then shows it full screen, at `line` when
/// one is given.
struct FileSheet: View {
    @EnvironmentObject var model: AppModel
    let source: FileSource
    var line: Int?
    @State private var url: URL?
    @State private var error: String?

    var body: some View {
        Group {
            if let url {
                FileViewer(name: source.name, url: url, line: line)
            } else {
                NavigationStack {
                    VStack(spacing: 12) {
                        if let error {
                            Image(systemName: "exclamationmark.triangle").font(.system(size: 28)).foregroundStyle(Theme.errorText)
                            Text(verbatim: error).multilineTextAlignment(.center).foregroundStyle(Theme.dim)
                            Button("Try again") { Task { await load() } }.buttonStyle(ChipStyle())
                        } else {
                            ProgressView()
                            Text(verbatim: t("Getting {name} from your Mac…", ["name": source.name]))
                                .font(.step(.sub)).foregroundStyle(Theme.dim)
                                .multilineTextAlignment(.center)
                        }
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Theme.bg)
                    .navigationTitle(Text(verbatim: source.name))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton() } }
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        error = nil
        do { url = try await model.fetch(source) } catch { self.error = AppModel.describe(error) }
    }
}

/// Shows a file by its name and local copy: a zoomable picture, rendered
/// markdown, text or code, or Quick Look for anything else (PDF, Office,
/// audio, video). Knows nothing about messages, so other places (artifacts)
/// can show files with it too: `bar` sits under the title. A caller that
/// picks the pane itself (artifacts) passes `pane`, and draws `own` in place
/// of the file when `owned` (the changes, or a doc you comment on and edit);
/// without one, the toolbar flips between drawn and source.
struct FileViewer<Bar: View, Own: View>: View {
    let name: String
    let url: URL
    var title: String?
    var pane: ArtifactPane?
    var owned = false
    @ViewBuilder var bar: () -> Bar
    @ViewBuilder var own: () -> Own
    /// The line a text file opens on, highlighted.
    var line: Int?
    @State private var flipped = false

    private var source: Bool { pane.map { $0 == .source } ?? flipped }

    var body: some View {
        let kind = FileKind(name: name)
        NavigationStack {
            Group {
                if owned { own() } else { FileBody(name: name, url: url, source: source, line: line) }
            }
                .barInset(Bar.self == EmptyView.self ? nil : bar)
                .background(Theme.bg)
                .navigationTitle(Text(verbatim: title ?? name))
                .navigationBarTitleDisplayMode(.inline)
                .toolbarBackground(Theme.bg, for: .navigationBar)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { CloseButton() }
                    ToolbarItemGroup(placement: .primaryAction) {
                        if kind.hasSource && pane == nil {
                            Button {
                                flipped.toggle()
                            } label: {
                                Image(systemName: source ? "doc.richtext" : "chevron.left.forwardslash.chevron.right")
                            }
                            .accessibilityLabel(source ? t("Show formatted") : t("Show source"))
                        }
                        ShareLink(item: url) { Image(systemName: "square.and.arrow.up") }
                            .accessibilityLabel("Share")
                    }
                }
        }
    }
}

/// A file drawn by its kind: a zoomable picture, rendered markdown, a page
/// or diagram, a table, text or code with `source`, or Quick Look for the
/// rest. FileViewer's content, and the artifact screen's.
struct FileBody: View {
    let name: String
    let url: URL
    var source = false
    var line: Int?

    var body: some View {
        let kind = FileKind(name: name)
        switch kind {
        case .image:
            if let image = UIImage(contentsOfFile: url.path) {
                ZoomableImage(image: image).ignoresSafeArea(edges: .bottom)
            } else {
                QuickLookView(url: url)
            }
        case .markdown where !source:
            if let text = Self.text(url) {
                ScrollView {
                    MarkdownView(text)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 18)
                }
            } else {
                QuickLookView(url: url)
            }
        case .page where !source, .diagram where !source:
            if let text = Self.text(url) {
                ArtifactWebView(content: kind == .page ? .page(text) : .diagram(text))
            } else {
                QuickLookView(url: url)
            }
        case .svg where !source:
            if let data = try? Data(contentsOf: url) {
                ArtifactWebView(content: .svg(data))
            } else {
                QuickLookView(url: url)
            }
        case .table where !source:
            if let text = Self.text(url) {
                TableView(table: DataTable(text, name: name))
            } else {
                QuickLookView(url: url)
            }
        case .markdown, .text, .page, .diagram, .table, .svg:
            if let text = Self.text(url) {
                TextFileView(text: text, line: line)
            } else {
                QuickLookView(url: url)
            }
        case .pdf, .other:
            QuickLookView(url: url)
        }
    }

    /// The file as text, if it is text and not huge.
    static func text(_ url: URL) -> String? {
        guard let data = try? Data(contentsOf: url), data.count <= 4 * 1024 * 1024 else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

extension FileViewer where Bar == EmptyView, Own == EmptyView {
    init(name: String, url: URL, line: Int? = nil) {
        self.init(name: name, url: url, bar: { EmptyView() }, own: { EmptyView() }, line: line)
    }
}

private extension View {
    /// `bar` under the title, when there is one. An empty top inset is not
    /// nothing: on a sheet it pushes the text view's first line to the
    /// bottom of the screen.
    @ViewBuilder
    func barInset<Bar: View>(_ bar: (() -> Bar)?) -> some View {
        if let bar {
            safeAreaInset(edge: .top, spacing: 0) { bar() }
        } else {
            self
        }
    }
}

struct CloseButton: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        Button { dismiss() } label: {
            Image(systemName: "xmark").font(.system(size: 15, weight: .semibold))
        }
        .accessibilityLabel("Close")
    }
}

/// Text or code with line numbers; wraps by default, or scrolls sideways.
struct TextFileView: View {
    let text: String
    /// The line to open on, 1-based; it lights up, then fades.
    var line: Int?
    @State private var wrap = true
    @State private var lit: Int?
    /// The row the view is scrolled to.
    @State private var at: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let lines = text.components(separatedBy: "\n")
        let gutter = String(lines.count).count
        ScrollView(wrap ? .vertical : [.vertical, .horizontal]) {
            LazyVStack(alignment: .leading, spacing: 1) {
                ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(verbatim: String(i + 1).leftPad(gutter))
                            .foregroundStyle(Theme.held)
                        Text(verbatim: line.isEmpty ? " " : line)
                            .foregroundStyle(Theme.text)
                            .fixedSize(horizontal: !wrap, vertical: true)
                    }
                    .font(.step(.code))
                    .padding(.horizontal, 4)
                    .background(lit == i + 1 ? Theme.raised : .clear, in: RoundedRectangle(cornerRadius: 4))
                    .padding(.horizontal, -4)
                }
            }
            .scrollTargetLayout()
            .textSelection(.enabled)
            .padding(14)
        }
        .scrollPosition(id: $at, anchor: .center)
        .task {
            guard let line, lines.indices.contains(line - 1) else { return }
            // After the first layout: a starting position set before it
            // lands the rows off to the left.
            await Task.yield()
            at = line - 1
            withAnimation(reduceMotion ? nil : Motion.fade) { lit = line }
            try? await Task.sleep(for: .seconds(1.6))
            withAnimation(reduceMotion ? nil : Motion.fade) { lit = nil }
        }
        .overlay(alignment: .bottomTrailing) {
            Button { wrap.toggle() } label: {
                Image(systemName: wrap ? "arrow.left.and.right.text.vertical" : "text.alignleft")
                    .font(.step(.row))
                    .foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44)
                    .background(Theme.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .padding(16)
            .accessibilityLabel(wrap ? t("Don't wrap lines") : t("Wrap lines"))
        }
    }
}

/// A CSV or TSV file as a grid: the header row stays on top, columns as
/// wide as their longest cell (up to a point), and it scrolls both ways.
struct TableView: View {
    let table: DataTable

    private static let charWidth: CGFloat = 8.2

    var body: some View {
        let widths = table.widths().map { CGFloat($0) * Self.charWidth + 20 }
        GeometryReader { box in
            ScrollView([.vertical, .horizontal]) {
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                    Section {
                        ForEach(Array(table.rows.dropFirst().enumerated()), id: \.offset) { i, row in
                            line(row, widths, header: false)
                                .background(i % 2 == 1 ? Theme.surface.opacity(0.6) : Color.clear)
                        }
                    } header: {
                        if let head = table.rows.first {
                            line(head, widths, header: true)
                                .background(Theme.raised)
                        }
                    }
                }
                .textSelection(.enabled)
                .padding(.bottom, 24)
                .frame(minWidth: box.size.width, minHeight: box.size.height, alignment: .topLeading)
            }
        }
    }

    private func line(_ row: [String], _ widths: [CGFloat], header: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(widths.indices, id: \.self) { c in
                Text(verbatim: c < row.count ? row[c] : "")
                    .font(Theme.mono(12.5, header ? .semibold : .regular))
                    .foregroundStyle(Theme.text)
                    .lineLimit(header ? 1 : 4)
                    .padding(.horizontal, 10)
                    .frame(width: widths[c], alignment: .leading)
                    .padding(.vertical, 7)
                    .overlay(alignment: .trailing) { Theme.line.frame(width: 1) }
            }
        }
        .overlay(alignment: .bottom) { Theme.line.frame(height: 1) }
    }
}

extension String {
    func leftPad(_ n: Int) -> String {
        count >= n ? self : String(repeating: " ", count: n - count) + self
    }
}

/// A picture you can pinch, pan and double-tap to zoom.
struct ZoomableImage: UIViewRepresentable {
    let image: UIImage

    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.delegate = context.coordinator
        scroll.minimumZoomScale = 1
        scroll.maximumZoomScale = 6
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.backgroundColor = .black
        scroll.contentInsetAdjustmentBehavior = .never
        let view = UIImageView(image: image)
        view.contentMode = .scaleAspectFit
        view.isUserInteractionEnabled = true
        view.accessibilityLabel = nil
        scroll.addSubview(view)
        context.coordinator.imageView = view
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.doubleTap(_:)))
        tap.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(tap)
        return scroll
    }

    func updateUIView(_ scroll: UIScrollView, context: Context) {
        DispatchQueue.main.async { context.coordinator.layout(scroll) }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, UIScrollViewDelegate {
        weak var imageView: UIImageView?
        private var lastSize: CGSize = .zero

        func layout(_ scroll: UIScrollView) {
            guard let view = imageView, scroll.bounds.size != lastSize, scroll.bounds.width > 0 else { return }
            lastSize = scroll.bounds.size
            scroll.zoomScale = 1
            view.frame = CGRect(origin: .zero, size: scroll.bounds.size)
            scroll.contentSize = scroll.bounds.size
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

        @objc func doubleTap(_ g: UITapGestureRecognizer) {
            guard let scroll = g.view as? UIScrollView else { return }
            if scroll.zoomScale > 1 {
                scroll.setZoomScale(1, animated: true)
            } else {
                let p = g.location(in: imageView)
                let w = scroll.bounds.width / 3, h = scroll.bounds.height / 3
                scroll.zoom(to: CGRect(x: p.x - w / 2, y: p.y - h / 2, width: w, height: h), animated: true)
            }
        }
    }
}

/// Quick Look for files the app doesn't draw itself.
struct QuickLookView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> QLPreviewController {
        let c = QLPreviewController()
        c.dataSource = context.coordinator
        return c
    }

    func updateUIViewController(_ c: QLPreviewController, context: Context) {
        if context.coordinator.url != url {
            context.coordinator.url = url
            c.reloadData()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        var url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            url as NSURL
        }
    }
}
