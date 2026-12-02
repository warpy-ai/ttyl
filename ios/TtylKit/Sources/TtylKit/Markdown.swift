import Foundation

/// A mate's reply or a sent `.md` file, split into the blocks the phone
/// draws one by one. Inline marks (bold, code, links) stay in each block's
/// text for SwiftUI's own inline markdown to handle.
public enum MarkdownBlock: Equatable, Sendable {
    case heading(level: Int, text: String)
    case paragraph(String)
    /// One list item. `marker` is "•", "3." or a task box ("☐"/"☑").
    case item(marker: String, depth: Int, text: String)
    case quote(String)
    case code(language: String?, text: String)
    /// The first row is the header.
    case table([[String]])
    case rule
}

public enum Markdown {
    public static func blocks(_ source: String) -> [MarkdownBlock] {
        lined(source).map(\.block)
    }

    /// Each block with the line (from 1) it starts on in `source`.
    static func lined(_ source: String) -> [(line: Int, block: MarkdownBlock)] {
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var out: [(line: Int, block: MarkdownBlock)] = []
        var para: [String] = []
        var quote: [String] = []
        // Where the paragraph and the quote being read started.
        var paraAt = 0, quoteAt = 0
        var i = 0

        func flushPara() {
            if !para.isEmpty { out.append((paraAt + 1, .paragraph(para.joined(separator: "\n")))); para = [] }
        }
        func flushQuote() {
            if !quote.isEmpty { out.append((quoteAt + 1, .quote(quote.joined(separator: "\n")))); quote = [] }
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            // Fenced code: everything up to the closing fence, as typed.
            if let fence = fenceOpen(trimmed) {
                flushPara(); flushQuote()
                let at = i + 1
                let lang = String(trimmed.dropFirst(fence.count)).trimmingCharacters(in: .whitespaces)
                var body: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    body.append(lines[i]); i += 1
                }
                i += 1 // the closing fence (or the end)
                out.append((at, .code(language: lang.isEmpty ? nil : lang, text: body.joined(separator: "\n"))))
                continue
            }

            if trimmed.isEmpty {
                flushPara(); flushQuote()
                i += 1; continue
            }

            if trimmed.hasPrefix(">") {
                flushPara()
                var q = trimmed.dropFirst()
                if q.hasPrefix(" ") { q = q.dropFirst() }
                if quote.isEmpty { quoteAt = i }
                quote.append(String(q))
                i += 1; continue
            }
            flushQuote()

            if let h = heading(trimmed) {
                flushPara(); out.append((i + 1, h)); i += 1; continue
            }

            if isRule(trimmed) {
                flushPara(); out.append((i + 1, .rule)); i += 1; continue
            }

            // A table: a pipe row followed by a |---|---| line.
            if trimmed.hasPrefix("|") || trimmed.contains(" | "),
               i + 1 < lines.count, isTableDivider(lines[i + 1]) {
                flushPara()
                let at = i + 1
                var rows = [cells(trimmed)]
                i += 2
                while i < lines.count {
                    let t = lines[i].trimmingCharacters(in: .whitespaces)
                    guard !t.isEmpty, t.contains("|") else { break }
                    rows.append(cells(t)); i += 1
                }
                let width = rows.map(\.count).max() ?? 0
                out.append((at, .table(rows.map { $0 + Array(repeating: "", count: width - $0.count) })))
                continue
            }

            if let item = listItem(line) {
                flushPara(); out.append((i + 1, item)); i += 1; continue
            }

            if para.isEmpty { paraAt = i }
            para.append(trimmed)
            i += 1
        }
        flushPara(); flushQuote()
        return out
    }

    /// A doc cut into the blocks you read and comment on, each with the
    /// line it starts on, the Mac's way (app/src/lib/markdown.ts,
    /// `docBlocks`): each top-level block, and each item of a list with the
    /// items nested under it. An ordered item says where it stands, since
    /// it is drawn alone.
    public static func docBlocks(_ source: String) -> [DocBlock] {
        var out: [DocBlock] = []
        // The number the next item of the ordered list being read takes.
        var number = 1
        for (line, block) in lined(source) {
            guard case .item(let marker, let depth, let text) = block else {
                out.append(DocBlock(line: line, blocks: [block], item: false))
                continue
            }
            let ordered = marker.hasSuffix(".")
            let last = out.last?.listKind
            if depth > 0, last != nil {
                out[out.count - 1].blocks.append(block)
                continue
            }
            let follows = last == (ordered ? .ordered : .bullet)
            var shown = block
            if ordered {
                let n = follows ? number : Int(marker.dropLast()) ?? 1
                shown = .item(marker: "\(n).", depth: depth, text: text)
                number = n + 1
            }
            out.append(DocBlock(line: line, blocks: [shown], item: follows))
        }
        return out
    }

    /// The block a line (from 1) belongs to: the last one starting at or before it.
    public static func blockOf(_ blocks: [DocBlock], line: Int) -> Int {
        var i = 0
        while i + 1 < blocks.count && blocks[i + 1].line <= line { i += 1 }
        return i
    }

    static func fenceOpen(_ t: String) -> String? {
        if t.hasPrefix("```") { return "```" }
        if t.hasPrefix("~~~") { return "~~~" }
        return nil
    }

    static func heading(_ t: String) -> MarkdownBlock? {
        let hashes = t.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes) else { return nil }
        let rest = t.dropFirst(hashes)
        guard rest.isEmpty || rest.hasPrefix(" ") else { return nil }
        var text = rest.trimmingCharacters(in: .whitespaces)
        while text.hasSuffix("#") { text.removeLast() }
        return .heading(level: hashes, text: text.trimmingCharacters(in: .whitespaces))
    }

    static func isRule(_ t: String) -> Bool {
        let s = t.replacingOccurrences(of: " ", with: "")
        guard s.count >= 3, let c = s.first, "-*_".contains(c) else { return false }
        return s.allSatisfy { $0 == c }
    }

    static func isTableDivider(_ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.contains("-"), t.contains("|") || t.hasPrefix("-") else { return false }
        return t.allSatisfy { "|-: ".contains($0) }
    }

    static func cells(_ row: String) -> [String] {
        var t = row.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("|") { t.removeFirst() }
        if t.hasSuffix("|") && !t.hasSuffix("\\|") { t.removeLast() }
        // Split on pipes that aren't escaped.
        var out: [String] = []
        var cur = ""
        var prev: Character = " "
        for ch in t {
            if ch == "|" && prev != "\\" {
                out.append(cur.trimmingCharacters(in: .whitespaces)); cur = ""
            } else if ch == "|" {
                cur.removeLast(); cur.append(ch)
            } else {
                cur.append(ch)
            }
            prev = ch
        }
        out.append(cur.trimmingCharacters(in: .whitespaces))
        return out
    }

    static func listItem(_ line: String) -> MarkdownBlock? {
        let indent = line.prefix { $0 == " " || $0 == "\t" }
            .reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        let t = line.trimmingCharacters(in: .whitespaces)
        let depth = min(indent / 2, 4)
        for bullet in ["- ", "* ", "+ "] where t.hasPrefix(bullet) {
            var text = String(t.dropFirst(2))
            var marker = "•"
            if text.hasPrefix("[ ] ") { marker = "☐"; text = String(text.dropFirst(4)) }
            else if text.lowercased().hasPrefix("[x] ") { marker = "☑"; text = String(text.dropFirst(4)) }
            return .item(marker: marker, depth: depth, text: text)
        }
        let digits = t.prefix { $0.isNumber }
        if !digits.isEmpty, digits.count <= 3 {
            let rest = t.dropFirst(digits.count)
            if rest.hasPrefix(". ") || rest.hasPrefix(") ") {
                return .item(marker: digits + ".", depth: depth, text: String(rest.dropFirst(2)))
            }
        }
        return nil
    }
}

/// One block of a doc as you read it and comment on it: where it starts,
/// and what it draws (a list item brings the items nested under it).
public struct DocBlock: Equatable, Sendable {
    public var line: Int
    public var blocks: [MarkdownBlock]
    /// A list item after the first of its list, drawn close under the one before.
    public var item: Bool

    public init(line: Int, blocks: [MarkdownBlock], item: Bool) {
        self.line = line; self.blocks = blocks; self.item = item
    }

    enum ListKind { case bullet, ordered }

    /// The kind of list it is an item of, if it is one.
    var listKind: ListKind? {
        guard case .item(let marker, _, _) = blocks.first else { return nil }
        return marker.hasSuffix(".") ? .ordered : .bullet
    }
}

/// How the phone shows a file, by its name.
public enum FileKind: Equatable, Sendable {
    case image, markdown, text, pdf, other
    /// HTML, Mermaid, CSV or TSV, and SVG: drawn by the phone, with their
    /// source a tap away.
    case page, diagram, table, svg

    public init(name: String) {
        let ext = (name as NSString).pathExtension.lowercased()
        switch ext {
        case "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff":
            self = .image
        case "md", "markdown", "mdx":
            self = .markdown
        case "html", "htm":
            self = .page
        case "mmd", "mermaid":
            self = .diagram
        case "csv", "tsv":
            self = .table
        case "svg":
            self = .svg
        case "pdf":
            self = .pdf
        case "txt", "log", "json", "jsonl", "yaml", "yml", "toml", "xml", "ini", "env",
             "rs", "swift", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "java", "kt",
             "c", "h", "cc", "cpp", "hpp", "m", "cs", "php", "sh", "bash", "zsh", "fish", "sql",
             "css", "scss", "vue", "svelte", "lua", "diff", "patch", "graphql", "proto":
            self = .text
        default:
            self = name.hasPrefix(".") || ext.isEmpty ? .text : .other
        }
    }

    /// An SF Symbol for the file's card.
    public var symbol: String {
        switch self {
        case .image: return "photo"
        case .markdown: return "doc.richtext"
        case .text: return "chevron.left.forwardslash.chevron.right"
        case .pdf: return "doc.text"
        case .other: return "doc"
        case .page: return "macwindow"
        case .diagram: return "point.3.connected.trianglepath.dotted"
        case .table: return "tablecells"
        case .svg: return "photo"
        }
    }

    /// Whether the viewer can flip between the drawn file and its source.
    public var hasSource: Bool {
        switch self {
        case .markdown, .page, .diagram, .table, .svg: return true
        case .image, .text, .pdf, .other: return false
        }
    }

    /// `12 KB`, `1.4 MB`.
    public static func size(_ bytes: Int64) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        let kb = Double(bytes) / 1024
        if kb < 1024 { return kb < 10 ? String(format: "%.1f KB", kb) : "\(Int(kb.rounded())) KB" }
        let mb = kb / 1024
        return mb < 10 ? String(format: "%.1f MB", mb) : "\(Int(mb.rounded())) MB"
    }
}
