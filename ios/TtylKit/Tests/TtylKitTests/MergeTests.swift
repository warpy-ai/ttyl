import XCTest
@testable import TtylKit

final class MergeTests: XCTestCase {
    func testDecodesAMergeEvent() {
        let f = StreamFrame.parse(#"{"seq":3,"type":"merge","merge":{"id":"g1","mate_id":"m1","repo":"warpy-ai/ttyl","number":146,"url":"https://github.com/warpy-ai/ttyl/pull/146","summary":"Fix the login redirect","state":"open","created_at":5,"set":[{"repo":"warpy-ai/ttyl","number":146,"url":"u","state":"open","green":true},{"repo":"warpy-ai/site","number":9,"url":"v","state":"open"}]}}"#)
        guard case .merge(let m)? = f?.event else { return XCTFail("not a merge") }
        XCTAssertEqual(m.mateId, "m1")
        XCTAssertEqual(m.number, 146)
        XCTAssertEqual(m.state, .open)
        XCTAssertTrue(m.pending)
        XCTAssertEqual(m.notGreen.map(\.number), [9])
        XCTAssertFalse(m.waiting)
    }

    func testBoardKeepsThePendingCardPerMate() {
        var b = Board()
        let old = MergeCard(id: "g1", mateId: "m1", repo: "a/b", number: 1, url: "", summary: "", createdAt: 1)
        let new = MergeCard(id: "g2", mateId: "m1", repo: "a/b", number: 2, url: "", summary: "", createdAt: 2)
        b.apply(StreamFrame(seq: 1, event: .merge(old)))
        b.apply(StreamFrame(seq: 2, event: .merge(new)))
        XCTAssertEqual(b.merge(for: "m1")?.id, "g2")
        var done = new
        done.state = .merged
        b.apply(StreamFrame(seq: 3, event: .merge(done)))
        XCTAssertEqual(b.merge(for: "m1")?.id, "g1")
        b.apply(StreamFrame(seq: 4, event: .mateClosed(id: "m1")))
        XCTAssertNil(b.merge(for: "m1"))
    }

    func testEncodesAnAnswer() throws {
        let data = try Wire.encoder().encode(AnswerMerge(action: .merge, scope: .green))
        let obj = try JSONSerialization.jsonObject(with: data) as? [String: String]
        XCTAssertEqual(obj, ["action": "merge", "scope": "green"])
    }
}
