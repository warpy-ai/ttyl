import Foundation

/// The markdown blocks of a text that is still being written. Words only
/// join at its end, so the blocks before the last stay as they are: each
/// change reads again from the last block on, not the whole text.
public struct DraftBlocks: Equatable, Sendable {
    /// The whole text so far.
    public private(set) var text = ""
    /// Its blocks, as `Markdown.blocks(text)` reads them.
    public private(set) var blocks: [MarkdownBlock] = []
    /// How many of `blocks` no later word can change.
    private var settled = 0
    /// Where the block after those starts in `text`, in UTF-8 bytes.
    private var tail = 0

    public init(_ text: String = "") {
        if !text.isEmpty { update(text) }
    }

    /// The text now reads `new`: usually more of the same, else another.
    public mutating func update(_ new: String) {
        guard new != text else { return }
        if !new.utf8.starts(with: text.utf8) { (settled, tail, blocks) = (0, 0, []) }
        text = new
        let rest = String(new[new.utf8.index(new.startIndex, offsetBy: tail)...])
        // Only whole lines settle anything: "#" opens a heading until
        // "#tag" turns out to be words.
        var known = settled
        var start = tail
        if let end = rest.utf8.lastIndex(of: 10) {
            let whole = Markdown.lined(String(rest[..<end]))
            if whole.count > 1, let last = whole.last {
                known += whole.count - 1
                start += Self.offset(ofLine: last.line, in: rest)
            }
        }
        blocks.removeSubrange(settled...)
        blocks += Markdown.blocks(rest)
        (settled, tail) = (known, start)
    }

    /// Where line `line` (from 1) starts, in UTF-8 bytes.
    private static func offset(ofLine line: Int, in s: String) -> Int {
        guard line > 1 else { return 0 }
        var left = line - 1
        for (i, byte) in s.utf8.enumerated() where byte == 10 {
            left -= 1
            if left == 0 { return i + 1 }
        }
        return s.utf8.count
    }
}
