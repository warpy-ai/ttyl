import XCTest
@testable import TtylKit

// Ported one for one from app/src/lib/docEdit.test.ts (C7), with the same
// inputs and the same expected outputs, so the Mac and the phone edit,
// anchor and carry over a doc the same way (docs/ARTIFACTS-PHASE-3.md, C10).

// v3 of a meal plan, and the mate's v4: a line added under the title, and Thursday changed.
private let V3 = "# Meal plan\n\n## Monday\n- Soup\n\n## Tuesday\n- Tacos\n\n## Wednesday\n- Pasta\n\n## Thursday\n- Pizza\n\n## Friday\n- Fish\n"
private let V4 = "# Meal plan\n\nLess cooking midweek.\n\n## Monday\n- Soup\n\n## Tuesday\n- Tacos\n\n## Wednesday\n- Pasta\n\n## Thursday\n- Leftovers\n\n## Friday\n- Fish\n"
// What `GET /v1/artifacts/{id}/changes?from=3&to=4` answers (git's own diff).
private let V3_TO_V4 = """
--- a/v3
+++ b/v4
@@ -1,5 +1,7 @@
 # Meal plan

+Less cooking midweek.
+
 ## Monday
 - Soup

@@ -10,7 +12,7 @@
 - Pasta

 ## Thursday
-- Pizza
+- Leftovers

 ## Friday
 - Fish

"""

private func after(_ events: [DocEditEvent], from: DocEdit = .viewing) -> DocEdit {
    events.reduce(from) { $0.next($1) }
}

private let burritos = V3.replacingOccurrences(of: "Tacos", with: "Burritos")
private let editing = after([.edit(base: 3, text: V3), .type(burritos)])

final class EditingADocTests: XCTestCase {
    func testStartsFromTheVersionShownAndATypedChangeMakesItDirty() {
        let start = after([.edit(base: 3, text: V3)])
        XCTAssertEqual(start, .editing(base: 3, from: V3, text: V3))
        XCTAssertFalse(start.dirty)
        XCTAssertTrue(editing.dirty)
    }

    func testASaveThatFailsWhileTheDocStayedPutKeepsYourTextAndSaysWhy() {
        let s = after([.save, .failed(error: "no space left", latest: 3)], from: editing)
        XCTAssertEqual(s, .editing(base: 3, from: V3, text: burritos, error: "no space left"))
        XCTAssertEqual(s.text, burritos)
    }

    func testCancelGoesBackToTheDocButNotWhileASaveIsOnItsWay() {
        XCTAssertEqual(after([.cancel], from: editing), .viewing)
        guard case .saving = after([.save, .cancel], from: editing) else { return XCTFail("not saving") }
    }
}

final class AStaleBaseTests: XCTestCase {
    func testARefusedSaveBecauseTheMatePublishedMeanwhileKeepsYourTextAndNamesItsVersion() {
        let s = after([.save, .failed(error: "v4 is the latest now; edit that instead", latest: 4)], from: editing)
        XCTAssertEqual(s, .stale(base: 3, from: V3, text: burritos, latest: 4))
    }

    func testANewerVersionArrivingWhileYouEditSaysSoBeforeYouSave() {
        XCTAssertEqual(after([.latest(4)], from: editing), .stale(base: 3, from: V3, text: burritos, latest: 4))
        XCTAssertEqual(after([.latest(3)], from: editing), editing)
    }

    func testWhileSavingANewVersionIsTheSavesOwnUntilTtyldAnswers() {
        let saving = after([.save], from: editing)
        XCTAssertEqual(after([.latest(4)], from: saving), saving)
    }

    func testTheMatesChangesCarryOverOntoYourEditWhichThenSavesOnItsVersion() {
        let stale = after([.latest(4)], from: editing)
        guard case .stale(_, let from, let text, _) = stale else { return XCTFail("not stale") }
        let theirs = DocLines.carryOver(from, diff: V3_TO_V4)
        let merged = DocLines.carryOver(text, diff: V3_TO_V4)
        XCTAssertEqual(theirs, V4)
        XCTAssertEqual(merged, V4.replacingOccurrences(of: "Tacos", with: "Burritos"))
        let s = after([.rebase(latest: 4, from: theirs!, text: merged!), .save], from: stale)
        XCTAssertEqual(s, .saving(base: 4, from: V4, text: V4.replacingOccurrences(of: "Tacos", with: "Burritos")))
    }

    func testYourEditOfTheLineTheMateChangedDoesntCarryOver() {
        XCTAssertNil(DocLines.carryOver(V3.replacingOccurrences(of: "Pizza", with: "Pasta again"), diff: V3_TO_V4))
    }

    func testKeepingYourTextOverTheMatesVersionSavesItOnThatVersion() {
        let stale = after([.latest(4)], from: editing)
        let s = after([.rebase(latest: 4, from: V4, text: burritos), .save], from: stale)
        XCTAssertEqual(s, .saving(base: 4, from: V4, text: burritos))
    }

    func testAChoiceMadeForV4AfterV5CameInIsDropped() {
        let stale = after([.latest(4), .latest(5)], from: editing)
        XCTAssertEqual(stale, .stale(base: 3, from: V3, text: burritos, latest: 5))
        XCTAssertEqual(after([.rebase(latest: 4, from: V4, text: V4)], from: stale), stale)
    }
}

private func comment(_ id: String, _ version: Int, _ line: Int, sentAt: Int64? = nil, resolvedBy: Int? = nil) -> ArtifactComment {
    ArtifactComment(id: id, artifactId: "a_1", version: version, line: line, body: "on \(line)", author: .owner,
                    createdAt: Int64(id.dropFirst())!, sentAt: sentAt, resolvedBy: resolvedBy)
}

private func pairs(_ placed: [PlacedComment]) -> [[String?]] {
    placed.map { [$0.comment.id, $0.line.map(String.init)] }
}

final class CommentsOnANewerVersionTests: XCTestCase {
    func testACommentFollowsItsLineThroughTheDiff() {
        XCTAssertEqual(DocLines.mapLine(V3_TO_V4, line: 1), 1)
        // "- Tacos" moved down two lines.
        XCTAssertEqual(DocLines.mapLine(V3_TO_V4, line: 7), 9)
        XCTAssertEqual(DocLines.mapLine(V3_TO_V4, line: 16), 18)
        XCTAssertEqual(DocLines.mapLine("", line: 7), 7)
    }

    func testACommentWhoseLineChangedDriftsOffIt() {
        XCTAssertNil(DocLines.mapLine(V3_TO_V4, line: 13))
    }

    func testV4ShowsItsOwnCommentsAndV3sOpenOnesWhereTheirLinesWent() {
        let all = [comment("c1", 3, 7), comment("c2", 3, 13), comment("c3", 4, 2), comment("c4", 3, 16, resolvedBy: 4)]
        XCTAssertEqual(DocLines.placedFrom(all, shown: 4), [3])
        let placed = DocLines.place(all, shown: 4, diffs: [3: V3_TO_V4])
        XCTAssertEqual(pairs(placed), [["c1", "9"], ["c2", nil], ["c3", "2"]])
    }

    func testAResolvedCommentShowsOnTheVersionItWasMadeOn() {
        let placed = DocLines.place([comment("c4", 3, 16, resolvedBy: 4)], shown: 3, diffs: [:])
        XCTAssertEqual(pairs(placed), [["c4", "16"]])
    }

    func testACommentWaitsForItsDiffAndOneFromAPrunedVersionDrifts() {
        let all = [comment("c1", 3, 7)]
        XCTAssertEqual(DocLines.place(all, shown: 4, diffs: [:]), [])
        XCTAssertEqual(DocLines.place(all, shown: 4, diffs: [3: String?.none]).map(\.line), [nil])
    }

    func testALateCopyOfACommentNeverTakesBackThatItWasSentOrResolved() {
        var b = Board()
        b.merge(comment: comment("c1", 3, 7))
        b.merge(comment: comment("c1", 3, 7, sentAt: 10, resolvedBy: 4))
        b.merge(comment: comment("c1", 3, 7))
        b.merge(comment: comment("c0", 3, 2))
        let got = b.comments["a_1"]!.map { "\($0.id) \($0.sentAt.map(String.init) ?? "-") \($0.resolvedBy.map(String.init) ?? "-")" }
        XCTAssertEqual(got, ["c0 - -", "c1 10 4"])
    }
}

final class TheLinesOfADocYouCanCommentOnTests: XCTestCase {
    let doc = "# Plan\n\nIntro line one.\nIntro line two.\n\n- Soup\n- Tacos\n  - with salsa\n\n1. Shop\n1. Cook\n"
    var blocks: [DocBlock] { Markdown.docBlocks(doc) }

    func testEachBlockAndListItemStartsOnItsOwnLine() {
        XCTAssertEqual(blocks.map { "\($0.line) \($0.item)" }, [
            "1 false",
            "3 false",
            "6 false",
            "7 true",
            "10 false",
            "11 true",
        ])
    }

    func testAnOrderedItemKeepsItsNumberWhenItRendersAlone() {
        XCTAssertEqual(blocks[5].blocks, [.item(marker: "2.", depth: 0, text: "Cook")])
    }

    func testALineInsideABlockBelongsToIt() {
        XCTAssertEqual(Markdown.blockOf(blocks, line: 4), 1)
        XCTAssertEqual(Markdown.blockOf(blocks, line: 8), 3)
        XCTAssertEqual(Markdown.blockOf(blocks, line: 1), 0)
        XCTAssertEqual(Markdown.blockOf(blocks, line: 99), 5)
    }
}

/// The stream and the API, as ttyld sends them (crates/ttyl-api).
final class DocCommentWireTests: XCTestCase {
    func testDecodesACommentEventAndKeepsItOnTheBoard() {
        let json = #"{"seq":7,"type":"artifact_comment","comment":{"id":"cm_1","artifact_id":"a1","version":3,"line":7,"body":"Not tacos again","author":"owner","created_at":100,"sent_at":130}}"#
        guard let frame = StreamFrame.parse(json), case .artifactComment(let c) = frame.event else {
            return XCTFail("not a comment event")
        }
        XCTAssertEqual(c, ArtifactComment(id: "cm_1", artifactId: "a1", version: 3, line: 7, body: "Not tacos again",
                                          author: .owner, createdAt: 100, sentAt: 130))
        var b = Board()
        b.apply(frame)
        XCTAssertEqual(b.openComments(of: "a1"), 1)
        var answered = c
        answered.resolvedBy = 4
        b.apply(StreamFrame(seq: 8, event: .artifactComment(answered)))
        XCTAssertEqual(b.openComments(of: "a1"), 0)
        XCTAssertEqual(b.comments["a1"]?.first?.resolvedBy, 4)
    }

    func testAVersionSaysWhoWroteIt() throws {
        let json = #"{"id":"a1","mate_id":"m1","workspace_id":1,"title":"Meal plan","kind":"doc","name":"meal-plan.md","latest":4,"created_at":1,"updated_at":4,"versions":[{"n":3,"size":10,"created_at":3},{"n":4,"size":12,"created_at":4,"author":"owner"}]}"#
        let a = try Wire.decoder().decode(ArtifactView.self, from: Data(json.utf8))
        XCTAssertEqual(a.versions.map(\.author), [.mate, .owner])
    }

    func testAClosedMateTakesItsDocsCommentsAlong() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [Mate(id: "m1", number: 1)], approvals: [])))
        b.merge(artifact: ArtifactView(id: "a1", mateId: "m1", workspaceId: 1, title: "Meal plan", kind: .doc,
                                       name: "meal-plan.md", latest: 3, createdAt: 1, updatedAt: 3, versions: []))
        b.merge(comment: ArtifactComment(id: "cm_1", artifactId: "a1", version: 3, line: 7, body: "x", createdAt: 1))
        b.apply(StreamFrame(seq: 2, event: .mateClosed(id: "m1")))
        XCTAssertEqual(b.openComments(of: "a1"), 0)
    }

    func testRequestsAreWhatTtyldReads() throws {
        let edit = try JSONSerialization.jsonObject(with: Wire.encoder().encode(EditArtifact(base: 3, text: "# Plan\n"))) as? NSDictionary
        XCTAssertEqual(edit, ["base": 3, "text": "# Plan\n"])
        let add = try JSONSerialization.jsonObject(with: Wire.encoder().encode(AddComment(version: 3, line: 7, body: "Not tacos"))) as? NSDictionary
        XCTAssertEqual(add, ["version": 3, "line": 7, "body": "Not tacos"])
    }
}
