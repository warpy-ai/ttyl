import XCTest
@testable import TtylKit

final class ArtifactFrameTests: XCTestCase {
    func testCSPIsTheOneThePlanSettled() throws {
        let doc = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("docs/ARTIFACTS-PHASE-2.md")
        let text = try String(contentsOf: doc, encoding: .utf8)
        let block = try XCTUnwrap(text.components(separatedBy: "```\ndefault-src").dropFirst().first)
        let csp = ("default-src" + block.components(separatedBy: "\n```")[0])
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "<CDN>", with: "https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com")
        XCTAssertEqual(ArtifactFrame.csp, csp)
    }

    func testContentRulesBlockEverythingButTheFrameAndTheCDNs() throws {
        let rules = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(ArtifactFrame.contentRules.utf8)) as? [[String: [String: String]]])
        XCTAssertEqual(rules.first?["trigger"]?["url-filter"], ".*")
        XCTAssertEqual(rules.first?["action"]?["type"], "block")
        let allowed = rules.dropFirst().filter { $0["action"]?["type"] == "ignore-previous-rules" }
        XCTAssertEqual(allowed.count, rules.count - 1)
        let filters = allowed.compactMap { $0["trigger"]?["url-filter"] }
        let lets = { (url: String) in filters.contains { url.range(of: $0, options: .regularExpression) != nil } }
        for url in ["ttyl-artifact://frame/", "data:image/png;base64,AA", "blob:null/1",
                    "https://cdnjs.cloudflare.com/ajax/libs/x.js", "https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js",
                    "https://unpkg.com/x"] {
            XCTAssertTrue(lets(url), url)
        }
        for url in ["https://example.com/", "http://127.0.0.1:1599/x", "https://cdnjsXcloudflare.com/x",
                    "https://cdn.jsdelivr.net.evil.com/x", "http://unpkg.com/x", "ttyl://pair", "tel:123"] {
            XCTAssertFalse(lets(url), url)
        }
    }

    func testPreludeCarriesTheThemeAndTokens() {
        let dark = ArtifactFrame.prelude(.dark)
        XCTAssertTrue(dark.hasPrefix("<!doctype html><html data-theme=\"dark\">"))
        XCTAssertTrue(dark.contains(":root[data-theme=light]"))
        XCTAssertTrue(dark.contains(":root[data-theme=dark]"))
        XCTAssertTrue(dark.contains("--bg:#16110F"))
        XCTAssertTrue(dark.contains("width=device-width"))
        XCTAssertTrue(dark.hasSuffix("<body>\n"))
        XCTAssertTrue(ArtifactFrame.prelude(.light).contains("data-theme=\"light\""))
    }

    func testAPageIsServedAsWrittenAfterThePrelude() {
        let html = "<h1>Pricing</h1><script>x()</script>"
        XCTAssertEqual(ArtifactFrame.document(.page(html), .light), ArtifactFrame.prelude(.light) + html)
    }

    func testADiagramLoadsThePinnedMermaidAndEscapesItsSource() {
        let doc = ArtifactFrame.document(.diagram("graph TD\n  A-->B[\"<script>alert(1)</script> & co\"]"), .dark)
        XCTAssertTrue(doc.contains("<script src=\"https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js\"></script>"))
        XCTAssertTrue(doc.contains("A--&gt;B[\"&lt;script&gt;alert(1)&lt;/script&gt; &amp; co\"]"))
        XCTAssertFalse(doc.contains("<script>alert(1)"))
        XCTAssertTrue(doc.contains("theme: 'dark'"))
        XCTAssertTrue(ArtifactFrame.document(.diagram("graph TD"), .light).contains("theme: 'default'"))
    }

    func testAnSVGIsShownAsAnImageNotInlined() {
        let svg = Data("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>".utf8)
        let doc = ArtifactFrame.document(.svg(svg), .light)
        XCTAssertTrue(doc.contains("src=\"data:image/svg+xml;base64,\(svg.base64EncodedString())\""))
        XCTAssertFalse(doc.contains("<svg"))
    }

    func testFileKindsPickTheViewer() {
        XCTAssertEqual(FileKind(name: "dashboard.html"), .page)
        XCTAssertEqual(FileKind(name: "a.HTM"), .page)
        XCTAssertEqual(FileKind(name: "flow.mmd"), .diagram)
        XCTAssertEqual(FileKind(name: "flow.mermaid"), .diagram)
        XCTAssertEqual(FileKind(name: "tiers.csv"), .table)
        XCTAssertEqual(FileKind(name: "tiers.tsv"), .table)
        XCTAssertEqual(FileKind(name: "logo.svg"), .svg)
        XCTAssertTrue(FileKind.svg.hasSource)
        XCTAssertFalse(FileKind.text.hasSource)
    }
}

final class TableTests: XCTestCase {
    func testCSVWithQuotesCommasAndNewlines() {
        let t = DataTable(csv: "tier,price,note\r\nPro,\"$1,200\",\"says \"\"hi\"\"\"\nTeam,40,\"two\nlines\"\n")
        XCTAssertEqual(t.rows, [
            ["tier", "price", "note"],
            ["Pro", "$1,200", "says \"hi\""],
            ["Team", "40", "two\nlines"],
        ])
        XCTAssertEqual(t.columns, 3)
    }

    func testCSVKeepsEmptyCellsAndRaggedRows() {
        let t = DataTable(csv: "a,,c\nd\n,")
        XCTAssertEqual(t.rows, [["a", "", "c"], ["d"], ["", ""]])
        XCTAssertEqual(t.columns, 3)
    }

    func testTSV() {
        let t = DataTable("name\tqty\nginger\t2\n\negg\t\n", name: "shop.TSV")
        XCTAssertEqual(t.rows, [["name", "qty"], ["ginger", "2"], [""], ["egg", ""]])
    }

    func testNamePicksTheSeparator() {
        XCTAssertEqual(DataTable("a\tb,c", name: "x.tsv").rows, [["a", "b,c"]])
        XCTAssertEqual(DataTable("a\tb,c", name: "x.csv").rows, [["a\tb", "c"]])
    }

    func testWidths() {
        let t = DataTable(rows: [["id", String(repeating: "x", count: 60)], ["12345"]])
        XCTAssertEqual(t.widths(), [5, 40])
    }
}
