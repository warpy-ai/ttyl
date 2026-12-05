import XCTest
@testable import TtylKit

// What a workspace's story shows: its mates' newest words, newest first.
final class StoryTests: XCTestCase {
    private func board(_ mates: [Mate], approvals: [Approval] = []) -> Board {
        var b = Board()
        b.mates = Dictionary(uniqueKeysWithValues: mates.map { ($0.id, $0) })
        b.approvals = Dictionary(uniqueKeysWithValues: approvals.map { ($0.id, $0) })
        return b
    }

    func testNewMatesNewestFirstAndQuietOnesLeftOut() {
        let b = board([
            Mate(id: "ask", number: 1, status: .ask, workspace: 1, statusSince: 10, attention: .needsYou),
            Mate(id: "run", number: 2, status: .running, workspace: 1, statusSince: 30, attention: .working),
            Mate(id: "unread", number: 3, unread: 2, workspace: 1, statusSince: 20, attention: .settled),
            Mate(id: "quiet", number: 4, workspace: 1, statusSince: 40, attention: .settled),
        ])
        let story = b.story(of: 1)
        XCTAssertEqual(story.map(\.id), ["run", "unread", "ask"])
        XCTAssertTrue(story.allSatisfy(\.new))
    }

    func testOnlyTheWorkspacesOwnTopLevelMates() {
        let b = board([
            Mate(id: "own", number: 1, status: .running, workspace: 2, statusSince: 1, attention: .working),
            Mate(id: "helper", number: 2, status: .ask, workspace: 2, statusSince: 2, parent: "own", attention: .needsYou),
            Mate(id: "guest", number: 3, status: .running, workspace: 1, statusSince: 3, attention: .working, invited: [2]),
            Mate(id: "elsewhere", number: 4, status: .ask, workspace: 1, statusSince: 4, attention: .needsYou),
        ])
        XCTAssertEqual(b.story(of: 2).map(\.id), ["own"])
    }

    func testAnAskWaitingOnASettledMateIsNew() {
        let b = board([Mate(id: "m", number: 1, workspace: 1, statusSince: 5, attention: .settled)],
                      approvals: [Approval(id: "a", mateId: "m", toolName: "Bash", description: "", inputPreview: "ls", createdAt: 5)])
        XCTAssertEqual(b.story(of: 1).map(\.new), [true])
    }

    func testWithNothingNewEveryMateNewestFirst() {
        let b = board([
            Mate(id: "older", number: 1, workspace: 1, statusSince: 10, attention: .settled, lastReply: "Done."),
            Mate(id: "later", number: 2, workspace: 1, statusSince: 30, attention: .later),
            Mate(id: "tie", number: 3, workspace: 1, statusSince: 10, attention: .settled),
        ])
        let story = b.story(of: 1)
        XCTAssertEqual(story.map(\.id), ["later", "older", "tie"])
        XCTAssertFalse(story.contains(where: \.new))
    }

    func testAnEmptyWorkspaceHasNoStory() {
        XCTAssertEqual(board([]).story(of: 1), [])
    }
}
