import XCTest
@testable import TtylKit

final class HostsTests: XCTestCase {
    func testDecodesAPeersMate() throws {
        let json = #"{"id":"linux-box:m4","number":4,"status":"unreachable","host":"linux-box"}"#
        let m = try Wire.decoder().decode(Mate.self, from: Data(json.utf8))
        XCTAssertEqual(m.host, "linux-box")
        XCTAssertEqual(m.status, .unreachable)
    }

    func testTheHubsOwnMateHasNoHost() throws {
        let m = try Wire.decoder().decode(Mate.self, from: Data(#"{"id":"m1","number":1}"#.utf8))
        XCTAssertNil(m.host)
    }

    func testTagsShowOnlyWithAPeersMate() {
        XCTAssertFalse(HostTag.shows([Mate(id: "a", number: 1), Mate(id: "b", number: 2)]))
        XCTAssertTrue(HostTag.shows([Mate(id: "a", number: 1), Mate(id: "x:b", number: 2, host: "x")]))
        XCTAssertFalse(HostTag.shows([Mate]()))
    }

    func testLetter() {
        XCTAssertEqual(HostTag.letter(host: "linux-box", hub: "studio-mac"), "L")
        XCTAssertEqual(HostTag.letter(host: nil, hub: "studio-mac"), "S")
        XCTAssertNil(HostTag.letter(host: nil, hub: nil))
        XCTAssertNil(HostTag.letter(host: nil, hub: ""))
        XCTAssertEqual(HostTag.initial("Lucas's Mac"), "L")
        XCTAssertEqual(HostTag.initial("-9box"), "9")
        XCTAssertEqual(HostTag.initial("éclair"), "É")
    }

    func testBoardTags() {
        var b = Board()
        b.mates = ["a": Mate(id: "a", number: 1)]
        XCTAssertNil(b.hostTag(of: b.mates["a"]!, hub: "studio-mac"), "one host: no tags")

        b.mates["linux-box:b"] = Mate(id: "linux-box:b", number: 2, host: "linux-box")
        XCTAssertEqual(b.hostTag(of: b.mates["linux-box:b"]!), "L")
        XCTAssertNil(b.hostTag(of: b.mates["a"]!), "hub name unknown")
        XCTAssertEqual(b.hostTag(of: b.mates["a"]!, hub: "studio-mac"), "S", "falls back to the pairing's name")

        b.host = "mac-mini"
        XCTAssertEqual(b.hostTag(of: b.mates["a"]!, hub: "studio-mac"), "M", "hello's name wins")
    }

    func testAnUnreachableMateIsOfflineAndStill() {
        var b = Board()
        let m = Mate(id: "x:a", number: 1, status: .unreachable, attention: .working, host: "x")
        b.mates = [m.id: m]
        XCTAssertEqual(b.bubble(of: m), .offline)
        XCTAssertFalse(BubbleState.offline.floats)
        XCTAssertTrue(BubbleState.offline.dim)
        XCTAssertEqual(CellState(.offline, status: .unreachable), .idle)
    }
}
