import Observation
import TtylKit

/// One mate's turn as its conversation draws it, apart from the board: a
/// mate at work adds words many times a second, and only the views that
/// read them here draw again. The steps, whether it writes and the words
/// change apart, so a word redraws neither the messages nor the steps.
@MainActor @Observable
final class LiveTurn {
    /// The turn without its draft.
    private(set) var turn: Turn?
    /// What it writes right now, once there is a word of it.
    private(set) var writing: TurnEntryKind?
    /// The reply being written, in blocks.
    private(set) var draft = DraftBlocks()
    /// The start of the thought being had: the row shows two lines of it.
    private(set) var thought = ""

    func show(_ now: Turn?) {
        var steps = now
        steps?.draft = nil
        if steps != turn { turn = steps }
        let kind = now?.draft?.writes
        if kind != writing { writing = kind }
        let words = now?.draft?.text ?? ""
        if kind == .thinking {
            let start = String(words.prefix(300))
            if start != thought { thought = start }
        } else if words != draft.text {
            draft.update(words)
        }
    }
}
