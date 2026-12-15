import XCTest
@testable import TtylKit

final class MateWheelTests: XCTestCase {
    func testFiveSitInARowAndMoreSpin() {
        XCTAssertEqual(MateWheel.visible, 5)
        XCTAssertFalse(MateWheel.spins(0))
        XCTAssertFalse(MateWheel.spins(3))
        XCTAssertFalse(MateWheel.spins(5))
        XCTAssertTrue(MateWheel.spins(6))
        XCTAssertTrue(MateWheel.spins(12))
    }

    func testMiddleSpokeIsFullSize() {
        XCTAssertEqual(MateWheel.lens(offset: 0), Honeycomb.Lens(scale: 1, opacity: 1))
    }

    func testSpokesShrinkAndFadeOutwardOnBothSides() {
        var last = MateWheel.lens(offset: 0)
        for step in 1...6 {
            let t = Double(step) / 2
            let right = MateWheel.lens(offset: t)
            XCTAssertEqual(right, MateWheel.lens(offset: -t), "the wheel is symmetric at \(t)")
            XCTAssertLessThanOrEqual(right.scale, last.scale)
            XCTAssertLessThan(right.opacity, last.opacity)
            last = right
        }
    }

    func testNeighboursAreSmallerAndTheEdgeIsFaint() {
        let next = MateWheel.lens(offset: 1)
        XCTAssertLessThan(next.scale, 0.9)
        XCTAssertLessThan(next.opacity, 0.8)
        let edge = MateWheel.lens(offset: 2)
        XCTAssertGreaterThanOrEqual(edge.scale, 0.55)
        XCTAssertLessThan(edge.opacity, 0.5)
        XCTAssertGreaterThan(edge.opacity, 0.2)
    }

    func testSpokesPastTheWindowAreGone() {
        XCTAssertEqual(MateWheel.lens(offset: 3).opacity, 0)
        XCTAssertEqual(MateWheel.lens(offset: -8).opacity, 0)
        XCTAssertEqual(MateWheel.lens(offset: 8).scale, 0.55)
    }
}
