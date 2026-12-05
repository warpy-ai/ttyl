import SwiftUI
import TtylKit

/// Block markdown drawn natively: headings, lists, quotes, code, tables.
/// Used for mate replies and for `.md` files, so it only needs the text.
struct MarkdownView: View {
    let blocks: [MarkdownBlock]
    var size: CGFloat = 15

    init(_ text: String, size: CGFloat = 15) {
        self.init(blocks: Markdown.blocks(text), size: size)
    }

    init(blocks: [MarkdownBlock], size: CGFloat = 15) {
        self.blocks = blocks
        self.size = size
    }

    var body: some View {
        VStack(alignment: .leading, spacing: size * 0.6) {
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
                .font(.system(size: headingSize(level), weight: level <= 2 ? .bold : .semibold))
                .padding(.top, level <= 2 ? size * 0.5 : size * 0.25)
                .fixedSize(horizontal: false, vertical: true)
        case .paragraph(let text):
            Text(Self.inline(text))
                .font(.system(size: size))
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        case .item(let marker, let depth, let text):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: marker)
                    .font(marker.hasSuffix(".") ? .system(size: size).monospacedDigit() : .system(size: size))
                    .foregroundStyle(marker == "☑" ? Theme.ok : Theme.dim)
                    .frame(minWidth: 14, alignment: .trailing)
                Text(Self.inline(text))
                    .font(.system(size: size))
                    .lineSpacing(3)
                    .strikethrough(marker == "☑", color: Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.leading, CGFloat(depth) * 18)
        case .quote(let text):
            Text(Self.inline(text))
                .font(.system(size: size))
                .foregroundStyle(Theme.dim)
                .padding(.leading, 12)
                .overlay(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 1.5).fill(Theme.held).frame(width: 3)
                }
                .fixedSize(horizontal: false, vertical: true)
        case .code(let language, let text):
            CodeBlock(language: language, text: text, size: size - 2)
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
            a[range].font = Theme.mono(14)
            a[range].backgroundColor = Theme.raised
        }
        return a
    }
}

/// A fenced code block: monospaced, scrolls sideways instead of wrapping.
struct CodeBlock: View {
    let language: String?
    let text: String
    var size: CGFloat = 13

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(verbatim: language ?? "")
                    .font(Theme.mono(11))
                    .foregroundStyle(Theme.faint)
                Spacer()
                Button {
                    UIPasteboard.general.string = text
                } label: {
                    Image(systemName: "doc.on.doc").font(.system(size: 12))
                        .foregroundStyle(Theme.dim)
                        .frame(width: 32, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Copy code")
            }
            .padding(.leading, 12)
            ScrollView(.horizontal, showsIndicators: false) {
                Text(verbatim: text)
                    .font(Theme.mono(size))
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 12)
            }
        }
        .background(Theme.deep, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous).stroke(Theme.line))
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
                                .font(.system(size: size, weight: r == 0 ? .semibold : .regular))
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
