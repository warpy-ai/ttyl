import SwiftUI
import TtylKit

/// Block markdown drawn natively: headings, lists, quotes, code, tables.
/// Used for mate replies and for `.md` files, so it only needs the text.
struct MarkdownView: View {
    let blocks: [MarkdownBlock]
    var size: CGFloat = Theme.Step.body.size
    /// The gap between blocks; 60% of the size unless set.
    var spacing: CGFloat?

    init(_ text: String, size: CGFloat = 15, spacing: CGFloat? = nil) {
        self.init(blocks: Markdown.blocks(text), size: size, spacing: spacing)
    }

    init(blocks: [MarkdownBlock], size: CGFloat = 15, spacing: CGFloat? = nil) {
        self.blocks = blocks
        self.size = size
        self.spacing = spacing
    }

    var body: some View {
        VStack(alignment: .leading, spacing: spacing ?? size * 0.6) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                view(for: block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    @ViewBuilder
    private func view(for block: MarkdownBlock) -> some View {
        switch block {
        case .heading(let level, let text):
            Text(Self.inline(text))
                .font(Theme.sans(headingSize(level), .semibold))
                .padding(.top, level <= 2 ? size * 0.5 : size * 0.25)
                .fixedSize(horizontal: false, vertical: true)
        case .paragraph(let text):
            Text(Self.inline(text))
                .font(Theme.sans(size))
                .lineSpacing(Theme.leading(size))
                .fixedSize(horizontal: false, vertical: true)
        case .item(let marker, let depth, let text):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: marker)
                    .font(marker.hasSuffix(".") ? Theme.sans(size).monospacedDigit() : Theme.sans(size))
                    .foregroundStyle(marker == "☑" ? Theme.ok : Theme.dim)
                    .frame(minWidth: 14, alignment: .trailing)
                Text(Self.inline(text))
                    .font(Theme.sans(size))
                    .lineSpacing(Theme.leading(size))
                    .strikethrough(marker == "☑", color: Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.leading, CGFloat(depth) * 18)
        case .quote(let text):
            Text(Self.inline(text))
                .font(Theme.sans(size))
                .foregroundStyle(Theme.dim)
                .padding(.leading, 12)
                .overlay(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 1.5).fill(Theme.held).frame(width: 3)
                }
                .fixedSize(horizontal: false, vertical: true)
        case .code(let language, let text):
            CodeBlock(language: language, text: text)
        case .table(let rows):
            TableBlock(rows: rows, size: size - 1)
        case .rule:
            Rectangle().fill(Theme.line).frame(height: 1).padding(.vertical, 4)
        }
    }

    private func headingSize(_ level: Int) -> CGFloat {
        switch level {
        case 1: return size + 7
        case 2: return size + 4
        case 3: return size + 2
        default: return size
        }
    }

    /// Bold, italics, `code` and links inside one block.
    static func inline(_ s: String) -> AttributedString {
        var a = (try? AttributedString(
            markdown: s,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
        let code = a.runs.filter { $0.inlinePresentationIntent?.contains(.code) == true }.map(\.range)
        for range in code {
            a[range].font = .step(.code)
            a[range].backgroundColor = Theme.raised
        }
        return a
    }
}

/// A fenced code block on the surface (canvas I2): monospaced, scrolling
/// sideways instead of wrapping. A shell transcript reads as a terminal
/// does: the prompt and timings dim, a check green, a cross red. Long
/// press to copy it.
struct CodeBlock: View {
    let language: String?
    let text: String

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Text(Self.shell.contains(language?.lowercased() ?? "") ? Self.transcript(text) : AttributedString(text))
                .type(.code)
                .foregroundStyle(Theme.text.opacity(0.85))
                .fixedSize(horizontal: true, vertical: true)
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
        .contextMenu {
            Button(t("Copy code"), systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
        }
    }

    /// The languages a transcript is coloured in; "" is a block with none.
    private static let shell: Set<String> = ["", "sh", "bash", "zsh", "shell", "console", "terminal"]

    /// A line's first mark, coloured as a terminal shows it.
    private static var marks: [Character: Color] { ["$": Theme.dim, "✓": Theme.ok, "✗": Theme.errorText, "✘": Theme.errorText] }

    /// `text` with each line's mark and trailing time (`1.9s`, `120ms`) coloured.
    static func transcript(_ text: String) -> AttributedString {
        var out = AttributedString()
        for (i, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            if i > 0 { out += AttributedString("\n") }
            var rest = line
            if let first = rest.first, let color = marks[first] {
                var mark = AttributedString(String(first))
                mark.foregroundColor = color
                out += mark
                rest = rest.dropFirst()
            }
            if let r = rest.range(of: #" \d+(\.\d+)?m?s$"#, options: .regularExpression) {
                out += AttributedString(String(rest[..<r.lowerBound]))
                var time = AttributedString(String(rest[r]))
                time.foregroundColor = Theme.dim
                out += time
            } else {
                out += AttributedString(String(rest))
            }
        }
        return out
    }
}

/// A message's words as the chats set them (canvas I2): markdown at the
/// body step, the first and last lines in their whole line box, the blocks
/// 14 pt apart as the canvas spaces a reply from its code.
struct ChatText: View {
    let text: String
    /// The room above and below the words; a code block at either end
    /// keeps its own 6 pt instead, as the canvas's margin does.
    var room: CGFloat = 0

    var body: some View {
        let blocks = Markdown.blocks(text)
        let half = Theme.leading(Theme.Step.body.size) / 2
        MarkdownView(blocks: blocks, size: Theme.Step.body.size, spacing: 14 + half)
            .padding(.top, edge(blocks.first, half))
            .padding(.bottom, edge(blocks.last, half))
    }

    private func edge(_ block: MarkdownBlock?, _ half: CGFloat) -> CGFloat {
        if case .code? = block { return 6 }
        return room + half
    }
}

/// A markdown table, scrolling sideways when it's wider than the phone.
struct TableBlock: View {
    let rows: [[String]]
    var size: CGFloat = 14

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { r, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            Text(MarkdownView.inline(cell))
                                .font(Theme.sans(size, r == 0 ? .medium : .regular))
                                .frame(minWidth: 60, maxWidth: 260, alignment: .leading)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                        }
                    }
                    .background(r == 0 ? Theme.raised : (r % 2 == 0 ? Theme.surface : Color.clear))
                }
            }
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
    }
}
