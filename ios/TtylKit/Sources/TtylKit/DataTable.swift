import Foundation

/// A CSV or TSV file as rows of cells; the first row is the header.
public struct DataTable: Equatable, Sendable {
    public var rows: [[String]]

    public init(rows: [[String]]) { self.rows = rows }

    /// The number of columns: the widest row's.
    public var columns: Int { rows.map(\.count).max() ?? 0 }

    /// `name` picks the separator: tabs for `.tsv`, commas otherwise.
    public init(_ text: String, name: String) {
        self = (name as NSString).pathExtension.lowercased() == "tsv"
            ? DataTable(tsv: text) : DataTable(csv: text)
    }

    /// RFC 4180: quoted cells may hold commas, newlines and `""` for a quote.
    public init(csv text: String) {
        var rows: [[String]] = []
        var row: [String] = []
        var cell = ""
        var quoted = false
        var chars = text.makeIterator()
        var pending = chars.next()
        while let c = pending {
            pending = chars.next()
            if quoted {
                if c == "\"" {
                    if pending == "\"" { cell.append("\""); pending = chars.next() } else { quoted = false }
                } else {
                    cell.append(c)
                }
                continue
            }
            switch c {
            case "\"" where cell.isEmpty: quoted = true
            case ",": row.append(cell); cell = ""
            case "\n", "\r\n", "\r": row.append(cell); rows.append(row); row = []; cell = ""
            default: cell.append(c)
            }
        }
        if !cell.isEmpty || !row.isEmpty { row.append(cell); rows.append(row) }
        self.rows = rows
    }

    /// Tab-separated, one row per line, no quoting.
    public init(tsv text: String) {
        rows = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
            .map { $0.split(separator: "\t", omittingEmptySubsequences: false).map(String.init) }
        while rows.last == [""] { rows.removeLast() }
    }

    /// Each column's width in characters: its longest cell, between 3 and `cap`.
    public func widths(cap: Int = 40) -> [Int] {
        (0..<columns).map { c in
            min(cap, max(3, rows.map { c < $0.count ? $0[c].count : 0 }.max() ?? 0))
        }
    }
}
