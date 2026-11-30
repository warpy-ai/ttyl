import XCTest
@testable import TtylKit

/// Changes and Restore in the artifact viewer (docs/ARTIFACTS-PHASE-2.md, B7),
/// by the Mac's rules (app/src/lib/artifacts.ts, B6).
final class ArtifactChangesTests: XCTestCase {
    func view(_ kind: ArtifactKind, _ name: String, versions: [Int]) -> ArtifactView {
        ArtifactView(id: "a1", mateId: "m1", workspaceId: 1, title: "Meal plan", kind: kind, name: name,
                     latest: versions.last ?? 1, createdAt: 1, updatedAt: 1,
                     versions: versions.map { ArtifactVersion(n: $0, size: 1, createdAt: 1) })
    }

    func testDiffRowsSkipTheHeadersAndNumberEachSide() {
        let patch = """
        diff --git a/v1 b/v2
        index 1b2c3d4..5e6f7a8 100644
        --- a/v1
        +++ b/v2
        @@ -2,3 +2,3 @@ # Meals
         Monday: soup
        -Tuesday: pasta
        +Tuesday: tacos
         Wednesday: rice
        @@ -9 +9,2 @@
         Sunday: out
        +Monday again
        \\ No newline at end of file

        """
        XCTAssertEqual(DiffRow.rows(of: patch), [
            DiffRow(.hunk, "@@ -2,3 +2,3 @@ # Meals"),
            DiffRow(.ctx, "Monday: soup", old: 2, new: 2),
            DiffRow(.del, "Tuesday: pasta", old: 3),
            DiffRow(.add, "Tuesday: tacos", new: 3),
            DiffRow(.ctx, "Wednesday: rice", old: 4, new: 4),
            DiffRow(.hunk, "@@ -9 +9,2 @@"),
            DiffRow(.ctx, "Sunday: out", old: 9, new: 9),
            DiffRow(.add, "Monday again", new: 10),
            DiffRow(.note, "No newline at end of file"),
        ])
    }

    func testAnEmptyDiffHasNoRows() {
        XCTAssertEqual(DiffRow.rows(of: ""), [])
        XCTAssertEqual(DiffRow.rows(of: "diff --git a/v1 b/v2\n--- a/v1\n+++ b/v2\n"), [])
    }

    func testAnEmptyLineInAHunkIsContext() {
        let rows = DiffRow.rows(of: "@@ -1,2 +1,2 @@\n\n-a\n+b\n")
        XCTAssertEqual(rows[1], DiffRow(.ctx, "", old: 1, new: 1))
        XCTAssertEqual(rows[2], DiffRow(.del, "a", old: 2))
    }

    func testChangesComeFromTheVersionKeptBefore() {
        let doc = view(.doc, "meal-plan.md", versions: [1, 4, 5])
        XCTAssertNil(doc.changesFrom(1))
        XCTAssertEqual(doc.changesFrom(4), 1)
        XCTAssertEqual(doc.changesFrom(5), 4)
        // Images have no text to compare, an SVG included.
        XCTAssertNil(view(.image, "badge.svg", versions: [1, 2]).changesFrom(2))
        XCTAssertNil(view(.image, "chart.png", versions: [1, 2]).changesFrom(2))
    }

    func testPanesFollowWhatThePhoneDraws() {
        XCTAssertEqual(view(.doc, "meal-plan.md", versions: [1]).panes(at: 1), [.preview, .source])
        XCTAssertEqual(view(.doc, "meal-plan.md", versions: [1, 2]).panes(at: 2), [.preview, .source, .changes])
        XCTAssertEqual(view(.code, "main.rs", versions: [1, 2]).panes(at: 2), [.source, .changes])
        XCTAssertEqual(view(.page, "dash.html", versions: [1, 2]).panes(at: 1), [.preview, .source])
        XCTAssertEqual(view(.image, "badge.svg", versions: [1, 2]).panes(at: 2), [.preview, .source])
        XCTAssertEqual(view(.image, "chart.png", versions: [1, 2]).panes(at: 2), [.preview])
    }

    func testRestoreIsOfferedOnAnOlderVersionOnly() {
        XCTAssertTrue(ArtifactShown.open(at: 1, latest: 2).canRestore(2))
        XCTAssertFalse(ArtifactShown.open(at: 2, latest: 2).canRestore(2))
    }

    func testARestoreMovesToTheNewVersion() {
        XCTAssertEqual(ArtifactShown.afterRestore(view(.doc, "m.md", versions: [1, 2, 3]), before: 2),
                       ArtifactShown(version: 3, follow: true, moved: true))
        // Bytes equal to the latest's make no new version: it shows the latest, quietly.
        XCTAssertEqual(ArtifactShown.afterRestore(view(.doc, "m.md", versions: [1, 2]), before: 2),
                       ArtifactShown(version: 2, follow: true, moved: false))
    }
}
