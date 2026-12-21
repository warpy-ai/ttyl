import XCTest
@testable import TtylKit

// The crew's comb pans as a map (canvas I4).
final class CombPanTests: XCTestCase {
    func testACombThatFitsHoldsTheCaptainInTheMiddleAndCannotPan() {
        let e = CombPan.extent(Honeycomb.cells(6), spacing: 108, margin: 72)
        let x = CombPan.range(e.x, view: 402), y = CombPan.range(e.y, view: 600)
        XCTAssertEqual(x, 0...0)
        XCTAssertEqual(y, 0...0)
    }

    func testALopsidedCombThatJustFitsShiftsOnlyAsFarAsItMust() {
        // 300 wide, all to the right of the Captain: centred on him it would spill.
        let x = CombPan.range(-20...280, view: 402)
        XCTAssertEqual(x.lowerBound, x.upperBound)
        XCTAssertEqual(402 / 2 + 280 + x.lowerBound, 402, accuracy: 0.001)
    }

    func testABigCombPansUntilItsEdgeMeetsTheScreens() {
        let e = CombPan.extent(Honeycomb.cells(18), spacing: 108, margin: 72)
        let x = CombPan.range(e.x, view: 402)
        XCTAssertLessThan(x.lowerBound, x.upperBound)
        // Panned fully left, the right edge sits on the screen's right edge.
        XCTAssertEqual(402 / 2 + e.x.upperBound + x.lowerBound, 402, accuracy: 0.001)
        XCTAssertEqual(402 / 2 + e.x.lowerBound + x.upperBound, 0, accuracy: 0.001)
    }

    func testPastAnEdgeThePanStretchesLessThanTheFinger() {
        let r = -100.0...100.0
        XCTAssertEqual(CombPan.rubber(50, r, view: 400), 50)
        let past = CombPan.rubber(200, r, view: 400)
        XCTAssertGreaterThan(past, 100)
        XCTAssertLessThan(past, 200)
        XCTAssertLessThan(CombPan.rubber(10_000, r, view: 400), 100 + 400)
        XCTAssertEqual(CombPan.rubber(-200, r, view: 400), -past, accuracy: 0.001)
        XCTAssertEqual(CombPan.clamp(300, r), 100)
    }
}
