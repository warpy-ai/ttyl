import Foundation

/// One row of a unified diff as the viewer draws it: a hunk's header, a
/// note such as "No newline at end of file", or a line with its numbers in
/// the old and new file.
public struct DiffRow: Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case hunk, note, add, del, ctx }

    public var kind: Kind
    public var text: String
    public var old: Int?
    public var new: Int?

    public init(_ kind: Kind, _ text: String, old: Int? = nil, new: Int? = nil) {
        self.kind = kind; self.text = text; self.old = old; self.new = new
    }

    /// The rows of a unified diff, the way the Mac's `diffRows` reads one
    /// (app/src/lib/pulls.ts): the file headers before the first hunk are
    /// skipped, and each hunk numbers its lines from its `@@` header.
    public static func rows(of patch: String) -> [DiffRow] {
        var rows: [DiffRow] = []
        var oldN = 0, newN = 0
        let body = patch.hasSuffix("\n") ? String(patch.dropLast()) : patch
        guard !body.isEmpty else { return [] }
        for line in body.split(separator: "\n", omittingEmptySubsequences: false).map(String.init) {
            if let (o, n) = hunk(line) {
                oldN = o; newN = n
                rows.append(DiffRow(.hunk, line))
            } else if rows.isEmpty {
                continue
            } else if line.hasPrefix("\\") {
                rows.append(DiffRow(.note, line.dropFirst().trimmingCharacters(in: .whitespaces)))
            } else if line.hasPrefix("+") {
                rows.append(DiffRow(.add, String(line.dropFirst()), new: newN)); newN += 1
            } else if line.hasPrefix("-") {
                rows.append(DiffRow(.del, String(line.dropFirst()), old: oldN)); oldN += 1
            } else {
                rows.append(DiffRow(.ctx, line.hasPrefix(" ") ? String(line.dropFirst()) : line, old: oldN, new: newN))
                oldN += 1; newN += 1
            }
        }
        return rows
    }

    /// The old and new start lines of a `@@ -a,b +c,d @@` header.
    static func hunk(_ line: String) -> (Int, Int)? {
        guard line.hasPrefix("@@ -"), let end = line.range(of: " @@", range: line.index(line.startIndex, offsetBy: 4)..<line.endIndex)
        else { return nil }
        let ranges = line[line.index(line.startIndex, offsetBy: 3)..<end.lowerBound].split(separator: " ")
        guard ranges.count == 2, ranges[0].hasPrefix("-"), ranges[1].hasPrefix("+"),
              let o = start(ranges[0].dropFirst()), let n = start(ranges[1].dropFirst()) else { return nil }
        return (o, n)
    }

    private static func start(_ range: Substring) -> Int? {
        let parts = range.split(separator: ",", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isASCII) && $0.allSatisfy(\.isNumber) })
        else { return nil }
        return Int(parts[0])
    }
}
