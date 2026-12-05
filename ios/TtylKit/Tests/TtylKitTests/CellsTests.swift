import XCTest
@testable import TtylKit

final class CellsTests: XCTestCase {
    func testCellStateFromBubbleAndStatus() {
        XCTAssertEqual(CellState(.ask, status: .ask), .asks)
        XCTAssertEqual(CellState(.error, status: .error), .error)
        XCTAssertEqual(CellState(.reply, status: .waiting), .reply)
        XCTAssertEqual(CellState(.reply, status: .stalled), .stalled)
        XCTAssertEqual(CellState(.working, status: .running), .working)
        XCTAssertEqual(CellState(.working, status: .stalled), .stalled)
        XCTAssertEqual(CellState(.settled, status: .waiting), .idle)
        XCTAssertEqual(CellState(.later, status: .waiting), .idle)
        XCTAssertEqual(CellState(.held, status: .running), .idle)
    }

    func testAStalledMateThatNeedsYouCountsAsNeeds() {
        let c = HomeCount([(.ask, .ask), (.reply, .stalled), (.working, .stalled), (.working, .running), (.settled, .waiting)])
        XCTAssertEqual(c.needs, 2)
        XCTAssertEqual(c.asks, 1)
        XCTAssertEqual(c.stalledNeeds, 1)
        XCTAssertEqual(c.stalled, 1)
        XCTAssertEqual(c.working, 1)
        XCTAssertEqual(c.idle, 1)
        XCTAssertEqual(HomeCount([]).needs, 0)
    }

    func testBriefingWordsPutTheNamesWhereTheTemplateSays() {
        XCTAssertEqual(BriefingWord.sentence("{names} asked", names: ["#3", "#5"]), [
            BriefingWord("#3", trail: ",", name: 0), BriefingWord("#5", name: 1), BriefingWord("asked", trail: "."),
        ])
        // A translation that puts the names last.
        XCTAssertEqual(BriefingWord.sentence("pediu ajuda: {names}", names: ["#3"]), [
            BriefingWord("pediu"), BriefingWord("ajuda:"), BriefingWord("#3", trail: ".", name: 0),
        ])
        XCTAssertEqual(BriefingWord.sentence("{names} asked", names: []), [])
    }
}
