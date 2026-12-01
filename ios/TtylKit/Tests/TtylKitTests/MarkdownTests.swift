import XCTest
@testable import TtylKit

final class MarkdownTests: XCTestCase {
    func testSplitsAReplyIntoBlocks() {
        let md = """
        # Meal prep
        I picked a **ginger-sesame** chicken.
        It makes 3 portions.

        - **Per portion:** 80 g protein
          - nested
        1. Heat the wok
        2) Add oil
        - [ ] buy ginger
        - [x] buy eggs

        > Keep it cold.
        > Day 3 is the limit.

        ```swift
        let x = 1
        ```
        ---
        | Day | Topping |
        |-----|:-------:|
        | 1 | scallions |
        | 2 | chili \\| crisp |
        """
        XCTAssertEqual(Markdown.blocks(md), [
            .heading(level: 1, text: "Meal prep"),
            .paragraph("I picked a **ginger-sesame** chicken.\nIt makes 3 portions."),
            .item(marker: "•", depth: 0, text: "**Per portion:** 80 g protein"),
            .item(marker: "•", depth: 1, text: "nested"),
            .item(marker: "1.", depth: 0, text: "Heat the wok"),
            .item(marker: "2.", depth: 0, text: "Add oil"),
            .item(marker: "☐", depth: 0, text: "buy ginger"),
            .item(marker: "☑", depth: 0, text: "buy eggs"),
            .quote("Keep it cold.\nDay 3 is the limit."),
            .code(language: "swift", text: "let x = 1"),
            .rule,
            .table([["Day", "Topping"], ["1", "scallions"], ["2", "chili | crisp"]]),
        ])
    }

    func testAnUnclosedFenceRunsToTheEnd() {
        XCTAssertEqual(Markdown.blocks("```\nhalf\nwritten"), [.code(language: nil, text: "half\nwritten")])
    }

    func testHashtagsAreNotHeadings() {
        XCTAssertEqual(Markdown.blocks("#8 is done"), [.paragraph("#8 is done")])
    }

    func testFileKinds() {
        XCTAssertEqual(FileKind(name: "meal-prep.md"), .markdown)
        XCTAssertEqual(FileKind(name: "tea.mmd"), .diagram)
        XCTAssertEqual(FileKind(name: "tea.mermaid"), .diagram)
        XCTAssertEqual(FileKind(name: "Shot.PNG"), .image)
        XCTAssertEqual(FileKind(name: "main.rs"), .text)
        XCTAssertEqual(FileKind(name: "report.pdf"), .pdf)
        XCTAssertEqual(FileKind(name: "deck.key"), .other)
        XCTAssertEqual(FileKind(name: ".env"), .text)
        XCTAssertEqual(FileKind.size(512), "512 B")
        XCTAssertEqual(FileKind.size(2048), "2.0 KB")
        XCTAssertEqual(FileKind.size(3 * 1024 * 1024), "3.0 MB")
    }

    func testDecodesAFileMessage() throws {
        let json = #"{"id":"x","mate_id":"m","role":"mate","text":"plan.md","file":{"id":"f1","name":"plan.md","size":2048},"attachments":[{"name":"a.png","path":"/tmp/a.png","kind":"image","size":10},{"name":"src","path":"/src","kind":"folder","size":0}],"created_at":3}"#
        let m = try Wire.decoder().decode(Message.self, from: Data(json.utf8))
        XCTAssertEqual(m.file, FileRef(id: "f1", name: "plan.md", size: 2048))
        XCTAssertEqual(m.attachments.map(\.kind), [.image, .folder])
        let plain = try Wire.decoder().decode(Message.self, from: Data(#"{"id":"y","mate_id":"m","role":"mate","text":"hi","file":null}"#.utf8))
        XCTAssertNil(plain.file)
        XCTAssertEqual(plain.attachments, [])
    }
}
