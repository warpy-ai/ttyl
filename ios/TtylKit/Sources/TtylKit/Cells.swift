import Foundation

/// How a mate's cell on Home looks. Asks are amber, errors red, working
/// blue, stalled a dashed grey ring, idle half opacity; a reply waits for
/// you in ink.
public enum CellState: Equatable, Sendable {
    case asks, error, reply, stalled, working, idle

    public init(_ bubble: BubbleState, status: MateStatus) {
        switch bubble {
        case .ask: self = .asks
        case .error: self = .error
        case .reply: self = status == .stalled ? .stalled : .reply
        case .working: self = status == .stalled ? .stalled : .working
        case .settled, .later, .held, .offline: self = .idle
        }
    }
}

/// Home's head count: how many mates need you, and every mate by its cell.
/// A mate that stalled long enough to need you counts in `needs` and in
/// `stalledNeeds`, so "1 needs you" always has its "1 stalled" beside it.
public struct HomeCount: Equatable, Sendable {
    public var asks = 0, replies = 0, errors = 0, stalledNeeds = 0
    public var working = 0, stalled = 0, idle = 0

    public var needs: Int { asks + replies + errors + stalledNeeds }

    public init(_ mates: [(bubble: BubbleState, status: MateStatus)]) {
        for m in mates {
            switch CellState(m.bubble, status: m.status) {
            case .asks: asks += 1
            case .error: errors += 1
            case .reply: replies += 1
            case .stalled where m.bubble == .reply: stalledNeeds += 1
            case .stalled: stalled += 1
            case .working: working += 1
            case .idle: idle += 1
            }
        }
    }
}

/// A briefing line cut into words, so each mate's name can be its own
/// button. `trail` is the punctuation after a word; `name` is the index of
/// the mate a word names.
public struct BriefingWord: Equatable, Sendable {
    public var text: String
    public var trail = ""
    public var name: Int?

    public init(_ text: String, trail: String = "", name: Int? = nil) {
        self.text = text
        self.trail = trail
        self.name = name
    }

    /// `template` with the names where `{names}` sits (a translation puts
    /// them where it likes), commas between them and a full stop at the end.
    /// No names, no words.
    public static func sentence(_ template: String, names: [String]) -> [BriefingWord] {
        guard !names.isEmpty else { return [] }
        var out: [BriefingWord] = []
        let halves = template.components(separatedBy: "{names}")
        for w in halves[0].split(separator: " ") { out.append(BriefingWord(String(w))) }
        for (i, n) in names.enumerated() {
            out.append(BriefingWord(n, trail: i < names.count - 1 ? "," : "", name: i))
        }
        for w in halves.dropFirst().joined().split(separator: " ") { out.append(BriefingWord(String(w))) }
        out[out.count - 1].trail += "."
        return out
    }
}
