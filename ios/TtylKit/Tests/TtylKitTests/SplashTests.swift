import XCTest
@testable import TtylKit

// The launch splash's timeline (docs/designs/splash.html, concept A).
final class SplashTests: XCTestCase {
    private let screens: [(w: Double, h: Double)] = [(393, 852), (375, 667), (430, 932)]

    func testStartsAsTheLaunchColour() {
        for t in [-0.5, 0] {
            let f = Splash.frame(at: t, width: 393, height: 852)
            XCTAssertEqual(f.stage, .arriving)
            XCTAssertEqual(f.develop, 0, "the field starts undeveloped at \(t)")
            XCTAssertEqual(f.appear, 0, "the mark starts hidden at \(t)")
            XCTAssertEqual(f.glow, 0, "the glow starts off at \(t)")
        }
    }

    func testTheMarkIsAFullMoonWhenItOpens() {
        let f = Splash.frame(at: Splash.lift - 0.001, width: 393, height: 852)
        XCTAssertEqual(f.stage, .arriving)
        XCTAssertEqual(f.develop, 1)
        XCTAssertEqual(f.appear, 1)
        XCTAssertEqual(f.wax, 1)
        XCTAssertEqual(Splash.frame(at: Splash.lift, width: 393, height: 852).stage, .opening)
    }

    func testTheRevealOnlyGrows() {
        for s in screens {
            var last = Splash.frame(at: 0, width: s.w, height: s.h)
            for step in 1...Int(Splash.duration * 240) {
                let f = Splash.frame(at: Double(step) / 240, width: s.w, height: s.h)
                XCTAssertGreaterThanOrEqual(f.radius, last.radius)
                XCTAssertGreaterThanOrEqual(f.open, last.open)
                XCTAssertFalse(last.stage == .opening && f.stage == .arriving)
                XCTAssertFalse(last.stage == .gone && f.stage != .gone)
                last = f
            }
        }
    }

    func testHomeShowsEverywhereWhenTheCoverGoes() {
        for s in screens {
            let c = Splash.moon(width: s.w, height: s.h)
            let corner = [(0.0, 0.0), (s.w, 0), (0, s.h), (s.w, s.h)].map { hypot($0.0 - c.x, $0.1 - c.y) }.max()!
            let last = Splash.frame(at: Splash.duration - 0.001, width: s.w, height: s.h)
            XCTAssertEqual(last.open, 1)
            XCTAssertGreaterThan(last.hole, corner, "the hole covers a \(s.w) × \(s.h) screen")
            for t in [Splash.duration, Splash.duration + 5] {
                XCTAssertEqual(Splash.frame(at: t, width: s.w, height: s.h).stage, .gone)
            }
        }
    }
}
