import XCTest
@testable import TtylKit

final class AppearanceTests: XCTestCase {
    func testNothingStoredIsTheDefault() {
        for raw in ["", "dark", "{}", "[1]"] {
            XCTAssertEqual(Appearance(json: raw), Appearance(), raw)
        }
        XCTAssertEqual(Appearance(), Appearance(theme: "default", scheme: .auto, density: .comfortable, accent: nil))
    }

    func testAnAppearanceSurvivesBeingStored() {
        let a = Appearance(theme: "moss", scheme: .light, density: .compact, accent: RGBA(61, 110, 245))
        XCTAssertEqual(Appearance(json: a.json), a)
        XCTAssertEqual(Appearance(json: Appearance().json), Appearance())
    }

    func testWhatItDoesNotKnowFallsBackFieldByField() {
        let a = Appearance(json: #"{"theme":"moss","scheme":"dim","density":"compact","accent":"blue"}"#)
        XCTAssertEqual(a, Appearance(theme: "moss", density: .compact))
    }

    func testTheMacsAppearanceReadsWithoutItsWindowStyle() {
        let mac = #"{"theme":"plum","scheme":"dark","style":"glass","density":"comfortable","accent":null}"#
        XCTAssertEqual(Appearance(json: mac), Appearance(theme: "plum", scheme: .dark))
    }

    func testAccentsAreReadAsHexAndWrittenInLowercase() {
        XCTAssertEqual(Appearance(json: #"{"accent":" #3D6EF5 "}"#).accent, RGBA(61, 110, 245))
        XCTAssertNil(Appearance(json: ##"{"accent":"#fff"}"##).accent)
        XCTAssertNil(Appearance(json: #"{"accent":"rgba(1, 2, 3, 1)"}"#).accent)
        XCTAssertTrue(Appearance(accent: RGBA(61, 110, 245)).json.contains(##""accent":"#3d6ef5""##))
    }
}
