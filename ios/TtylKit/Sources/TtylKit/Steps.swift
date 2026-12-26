import Foundation

// A turn's steps as the conversation shows them, ported from the Mac
// (app/src/lib/steps.ts): the mate's words stay in the open, and each run of
// tool calls between them folds into one group with a summary in plain words
// ("Ran 6 commands", "Read 4 files, edited 2 files"). Every rule reads the
// entry lines, or a step's kind when its agent names one (ACP), so it works
// the same for Claude, Codex and ACP. The words themselves are the app's,
// through `StepWords`, so they translate.

/// The mate's words, or a maximal run of tool, error and thinking entries.
public enum TurnSegment: Equatable, Sendable {
    case text(TurnEntry)
    case group(StepGroup)
}

public struct StepGroup: Equatable, Identifiable, Sendable {
    /// Its first step's time and line: stays put as steps join the group.
    public var id: String
    public var steps: [TurnEntry]
}

/// What a step does, for its summary and its icon.
public enum StepKind: String, Sendable {
    case run, read, edit, search, fetch, agent, step
}

/// How a step ended, from its status, its exit code or its being an error line.
public enum StepOutcome: Equatable, Sendable {
    case running
    case done
    /// Its exit code, when it had one.
    case failed(Int?)
}

extension Turn {
    /// The mate's words, each its own segment, and the runs between them as groups.
    public var segments: [TurnSegment] { Turn.segments(entries) }

    public static func segments(_ entries: [TurnEntry]) -> [TurnSegment] {
        var out: [TurnSegment] = []
        for e in entries {
            if e.kind == .text {
                out.append(.text(e))
            } else if case .group(var g) = out.last {
                g.steps.append(e)
                out[out.count - 1] = .group(g)
            } else {
                out.append(.group(StepGroup(id: "\(e.at):\(e.text)", steps: [e])))
            }
        }
        return out
    }

    /// The group the turn is still in: its last segment, while it runs and
    /// isn't writing again.
    public var liveGroup: StepGroup? { liveGroup(writing: draft?.writes == .text) }

    /// The same, for a turn kept apart from its draft.
    public func liveGroup(writing: Bool) -> StepGroup? {
        guard isRunning, !writing, case .group(let g) = segments.last else { return nil }
        return g
    }
}

extension TurnEntry {
    /// The tool's name and the rest of its line.
    public var tool: (name: String, rest: String) {
        guard let i = text.firstIndex(of: " ") else { return (text, "") }
        return (String(text[..<i]), String(text[text.index(after: i)...]))
    }

    /// A line's first word, lowercased, to its kind. Claude's names, Codex's
    /// (Bash, Edit, WebSearch, Subagent) and ACP's titles, for a step that
    /// came without its kind ("ran …" for a command, otherwise the agent's
    /// own title).
    private static let kinds: [String: StepKind] = [
        "bash": .run, "ran": .run, "shell": .run,
        "read": .read, "read_file": .read,
        "edit": .edit, "write": .edit, "multiedit": .edit, "notebookedit": .edit, "write_file": .edit, "replace": .edit,
        "grep": .search, "glob": .search, "search": .search, "websearch": .search, "web_search": .search,
        "google_web_search": .search,
        "webfetch": .fetch, "fetch": .fetch, "web_fetch": .fetch,
        "subagent": .agent, "agent": .agent, "task": .agent,
    ]

    public var stepKind: StepKind {
        switch toolKind {
        case .run: return .run
        case .read: return .read
        case .edit: return .edit
        case .search: return .search
        case .fetch: return .fetch
        case .unknown, nil: return Self.kinds[tool.name.lowercased()] ?? .step
        }
    }

    /// A step's one-line title. A command or a subagent shows its description
    /// (or the command itself) without the tool's name; a file shows its verb
    /// and its file name. An error or a thought is its text.
    public var title: String {
        guard kind == .tool else { return text }
        let (name, rest) = tool
        if rest.isEmpty { return name }
        let k = stepKind
        if k == .run || k == .agent { return rest }
        let path = (k == .read || k == .edit) && !rest.contains(where: \.isWhitespace)
        return "\(name) \(path ? (rest.split(separator: "/").last.map(String.init) ?? rest) : rest)"
    }

    /// Whether it opens onto its command and what it printed. `input` also
    /// carries an edit step's exact path (for session touches), which isn't
    /// a command to show after a "$": only a run step's input counts here.
    public var isCommand: Bool {
        kind == .tool && (output != nil || stepKind == .run)
    }

    /// How it ended, or nil when nothing says (an older ttyld, a step
    /// without an id). An error line is a failure by itself.
    public var outcome: StepOutcome? {
        if kind == .error { return .failed(nil) }
        guard kind == .tool else { return nil }
        if status == .failed || (exitCode ?? 0) != 0 { return .failed(exitCode == 0 ? nil : exitCode) }
        if status == .done || exitCode != nil || endedAt != nil { return .done }
        if status == .running { return .running }
        return nil
    }
}

/// A group's summary: its two most frequent kinds, then "and N more", then
/// how many failed. `live` words it as still going.
public struct StepSummary: Equatable, Sendable {
    public struct Count: Equatable, Sendable {
        public var kind: StepKind
        public var n: Int
    }

    /// The two most frequent kinds; ties go to the one seen first. Empty
    /// for a group of only thinking and errors.
    public var shown: [Count]
    /// Tool steps of every other kind.
    public var more: Int
    public var failed: Int
    public var live: Bool

    public init(_ steps: [TurnEntry], live: Bool = false) {
        var counts: [Count] = []
        var failed = 0
        // A failed step and the error line that reports it are one failure,
        // even when other calls ran between them: each failed step covers one error.
        var unreported = 0
        for e in steps {
            if e.kind == .tool {
                let k = e.stepKind
                if let j = counts.firstIndex(where: { $0.kind == k }) { counts[j].n += 1 } else { counts.append(Count(kind: k, n: 1)) }
            }
            guard case .failed = e.outcome else { continue }
            if e.kind == .error && unreported > 0 {
                unreported -= 1
            } else {
                failed += 1
                if e.kind == .tool { unreported += 1 }
            }
        }
        let ranked = counts.enumerated().sorted { a, b in
            a.element.n != b.element.n ? a.element.n > b.element.n : a.offset < b.offset
        }.map(\.element)
        shown = Array(ranked.prefix(2))
        more = ranked.dropFirst(2).reduce(0) { $0 + $1.n }
        self.failed = failed
        self.live = live
    }

    /// The line, worded by `words`.
    public func line(_ words: StepWords) -> String {
        if shown.isEmpty { return words.thinking(live) }
        var line = shown.enumerated().map { i, c in
            let phrase = words.phrase(c.kind, c.n, live)
            return i == 0 ? phrase : phrase.prefix(1).lowercased() + phrase.dropFirst()
        }.joined(separator: ", ")
        if more > 0 { line += " " + words.more(more) }
        if failed > 0 { line += ", " + words.failed(failed) }
        return line
    }
}

/// A summary's words, in the app's language.
public struct StepWords: Sendable {
    /// "Ran 3 commands", or "Running 3 commands" while live.
    public var phrase: @Sendable (StepKind, Int, Bool) -> String
    /// "Thought", or "Thinking" while live: a group with no tool steps.
    public var thinking: @Sendable (Bool) -> String
    /// "and 3 more".
    public var more: @Sendable (Int) -> String
    /// "2 failed".
    public var failed: @Sendable (Int) -> String

    public init(phrase: @escaping @Sendable (StepKind, Int, Bool) -> String,
                thinking: @escaping @Sendable (Bool) -> String,
                more: @escaping @Sendable (Int) -> String,
                failed: @escaping @Sendable (Int) -> String) {
        self.phrase = phrase; self.thinking = thinking; self.more = more; self.failed = failed
    }
}

private extension Optional where Wrapped == StepOutcome {
    var isFailed: Bool {
        if case .failed? = self { return true }
        return false
    }
}
