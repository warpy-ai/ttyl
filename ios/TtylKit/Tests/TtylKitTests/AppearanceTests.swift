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

    func testTheMacsAppearanceReadsWithoutItsPanelStyleOldOrNew() {
        for style in ["classic", "glass", "cards", "seamless"] {
            let mac = #"{"theme":"plum","scheme":"dark","style":"\#(style)","density":"comfortable","accent":null}"#
            XCTAssertEqual(Appearance(json: mac), Appearance(theme: "plum", scheme: .dark), style)
        }
    }

    func testMatchingTheMacTakesItsThemeAndAccentAndKeepsThePhonesSchemeAndDensity() {
        let phone = Appearance(theme: "rose", scheme: .dark, density: .compact, accent: RGBA(53, 178, 122))
        let mac = Appearance(theme: "moss", scheme: .light, density: .comfortable, accent: RGBA(61, 110, 245))
        XCTAssertEqual(phone.shown(mac: mac, matching: true), Appearance(theme: "moss", scheme: .dark, density: .compact, accent: RGBA(61, 110, 245)))
        XCTAssertEqual(phone.shown(mac: mac, matching: false), phone)
        // Until the Mac has said, the phone keeps its own.
        XCTAssertEqual(phone.shown(mac: nil, matching: true), phone)
    }

    func testTheMacsNewLookArrivesOnTheStream() {
        let frame = StreamFrame.parse(##"{"seq":12,"type":"appearance","appearance":{"theme":"plum","scheme":"auto","style":"cards","density":"comfortable","accent":"#9b6cf2"}}"##)
        XCTAssertEqual(frame?.seq, 12)
        XCTAssertEqual(frame?.event, .appearance(Appearance(theme: "plum", accent: RGBA(155, 108, 242))))
    }

    func testTheMacsImportedThemesArriveAndComeAlongWhetherOrNotThePhoneMatches() {
        let frame = StreamFrame.parse(##"{"seq":13,"type":"appearance","appearance":{"theme":"mine","scheme":"auto","style":"cards","density":"comfortable","accent":null,"translucent":true,"themes":[{"id":"mine","name":"Mine","dark":{"bg":"#101010","fg":"#f0f0f0","accent":"#3d6ef5"}}]}}"##)
        let mine = ThemeEntry(id: "mine", name: "Mine", dark: .init(bg: "#101010", fg: "#f0f0f0", accent: "#3d6ef5"))
        let mac = Appearance(theme: "mine", themes: [mine])
        XCTAssertEqual(frame?.event, .appearance(mac))
        XCTAssertEqual(Appearance(json: mac.json), mac, "kept as the phone stores it")

        let phone = Appearance(theme: "rose", scheme: .dark)
        XCTAssertEqual(phone.shown(mac: mac, matching: true), Appearance(theme: "mine", scheme: .dark, themes: [mine]))
        XCTAssertEqual(phone.shown(mac: mac, matching: false), Appearance(theme: "rose", scheme: .dark, themes: [mine]))
    }

    func testOneBadImportedThemeLeavesTheOthers() {
        let json = ##"{"theme":"mine","themes":[{"id":"broken","dark":{"bg":"#101010"}},{"id":"mine","name":"Mine","dark":{"bg":"#101010","fg":"#f0f0f0","accent":"#3d6ef5"}},7]}"##
        let mine = ThemeEntry(id: "mine", name: "Mine", dark: .init(bg: "#101010", fg: "#f0f0f0", accent: "#3d6ef5"))
        XCTAssertEqual(Appearance(json: json), Appearance(theme: "mine", themes: [mine]))
    }

    func testAccentsAreReadAsHexAndWrittenInLowercase() {
        XCTAssertEqual(Appearance(json: #"{"accent":" #3D6EF5 "}"#).accent, RGBA(61, 110, 245))
        XCTAssertNil(Appearance(json: ##"{"accent":"#fff"}"##).accent)
        XCTAssertNil(Appearance(json: #"{"accent":"rgba(1, 2, 3, 1)"}"#).accent)
        XCTAssertTrue(Appearance(accent: RGBA(61, 110, 245)).json.contains(##""accent":"#3d6ef5""##))
    }
}
