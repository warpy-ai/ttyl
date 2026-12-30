import XCTest
@testable import TtylKit

final class CrewLanesTests: XCTestCase {
    private let fixture = """
    {"workspace":1,"crew":true,"stages":[
      {"stage":"ios","mates":[{"mate_id":"a","busy":true}],"queued":2},
      {"stage":"review","mates":[{"mate_id":"a","busy":true}],"queued":0}],
     "leases":[{"mate_id":"a","stage":"ios","run":"r1","run_tag":"#12","task":"Build"},
       {"mate_id":"a","stage":"review","run":"r2","wait":{"on":"ci","note":"Checks"}}],
     "events":[{"seq":1,"at":10,"kind":"claim","mate_id":"a","detail":"Started"},
       {"seq":3,"at":10,"kind":"status","mate_id":"a","detail":"Building"},
       {"seq":4,"at":11,"kind":"reply","mate_id":"gone","detail":"Old"}]}
    """
    private let roster = [Mate(id: "b", number: 2), Mate(id: "a", number: 1)]

    func testSharedMateParallelClaimsAndActivityOrder() throws {
        let board = try Wire.decoder().decode(CrewLanes.self, from: Data(fixture.utf8))
        let rows = CrewLanes.rows(roster, project: 1, snapshot: board)
        XCTAssertEqual(rows.map(\.id), ["a", "b"])
        XCTAssertTrue(rows[1].stages.isEmpty)
        XCTAssertEqual(rows[0].stages, ["ios", "review"])
        XCTAssertEqual(rows[0].claims.first?.runTag, "#12")
        XCTAssertEqual(rows[0].claims.last?.wait?.on, "ci")
        XCTAssertTrue(rows[0].busy)
        XCTAssertEqual(rows[0].events.map(\.seq), [3, 1])
    }

    func testSwitchOrDisconnectDropsClaimsAndPreservesStreamUpdates() throws {
        let board = try Wire.decoder().decode(CrewLanes.self, from: Data(fixture.utf8))
        var changed = roster
        changed[1].workspace = 2
        changed[1].statusNote = "Checking tests"
        for snapshot in [board, nil] {
            let rows = CrewLanes.rows(changed, project: 2, snapshot: snapshot)
            XCTAssertEqual(rows.map(\.id), ["a"])
            XCTAssertTrue(rows[0].claims.isEmpty && rows[0].events.isEmpty && rows[0].stages.isEmpty)
            XCTAssertEqual(rows[0].mate.statusNote, "Checking tests")
        }
    }

    func testParallelTracksClipAndCloseIndependently() throws {
        let json = """
        {"workspace":1,"crew":true,"stages":[],"leases":[],"events":[
          {"seq":1,"at":1,"kind":"claim","mate_id":"a","run":"one","detail":""},
          {"seq":2,"at":6,"kind":"claim","mate_id":"a","run":"two","detail":""},
          {"seq":3,"at":7,"kind":"claim_lost","mate_id":"a","run":"one","detail":""},
          {"seq":4,"at":8,"kind":"handoff","mate_id":"a","run":"two","detail":""}]}
        """
        let board = try Wire.decoder().decode(CrewLanes.self, from: Data(json.utf8))
        let row = try XCTUnwrap(CrewLanes.rows(roster, project: 1, snapshot: board).first)
        let tracks = row.tracks(since: 5, now: 10)
        XCTAssertEqual(tracks.map { $0.map(\.start) }, [[5], [6]])
        XCTAssertEqual(tracks.map { $0.map(\.end) }, [[7], [8]])
        XCTAssertEqual(tracks.map { $0.map(\.state) }, [[.failed], [.done]])
    }

    func testWorkingUpdatePreservesParallelHandoffAndWait() throws {
        for run in ["null", #""one""#] {
            let json = """
            {"workspace":1,"crew":true,
             "stages":[{"stage":"review","mates":[{"mate_id":"a","busy":true}],"queued":0}],
             "leases":[{"mate_id":"a","stage":"review","run":"two","wait":{"on":"ci","note":"Checks"}}],
             "events":[
              {"seq":1,"at":1,"kind":"claim","mate_id":"a","run":"one","detail":""},
              {"seq":2,"at":2,"kind":"claim","mate_id":"a","run":"two","detail":""},
              {"seq":3,"at":3,"kind":"status","mate_id":"a","run":\(run),"detail":"Working: testing"},
              {"seq":4,"at":4,"kind":"handoff","mate_id":"a","run":"one","detail":""}]}
            """
            let board = try Wire.decoder().decode(CrewLanes.self, from: Data(json.utf8))
            let row = try XCTUnwrap(CrewLanes.rows(roster, project: 1, snapshot: board).first)
            let tracks = row.tracks(since: 0, now: 10)
            XCTAssertEqual(tracks.map { $0.map(\.start) }, [[1], [2]])
            XCTAssertEqual(tracks.map { $0.map(\.end) }, [[4], [10]])
            XCTAssertEqual(tracks.map { $0.map(\.state) }, [[.done], [.waiting]])
        }
    }
}
