import XCTest
@testable import TtylKit

final class ComposerTests: XCTestCase {
    func testDecodesAMatesSettings() throws {
        let json = #"{"id":"m1","number":2,"model":"opus","effort":"high","permission_mode":"accept_edits","commands":["compact","goal"]}"#
        let m = try Wire.decoder().decode(Mate.self, from: Data(json.utf8))
        XCTAssertEqual(m.effort, "high")
        XCTAssertEqual(m.permissionMode, .acceptEdits)
        XCTAssertEqual(m.commands, ["compact", "goal"])
        // An older ttyld, or a mode this phone doesn't know.
        let old = try Wire.decoder().decode(Mate.self, from: Data(#"{"id":"m2","number":3,"permission_mode":"bypass"}"#.utf8))
        XCTAssertNil(old.effort)
        XCTAssertEqual(old.permissionMode, .ask)
        XCTAssertEqual(old.commands, [])
    }

    func testEncodesSettingsPatches() throws {
        func json(_ p: PatchMate) throws -> String { String(decoding: try Wire.encoder().encode(p), as: UTF8.self) }
        XCTAssertEqual(try json(PatchMate(model: "codex/gpt-5.5")), #"{"model":"codex\/gpt-5.5"}"#)
        XCTAssertEqual(try json(PatchMate(model: "")), #"{"model":""}"#)
        XCTAssertEqual(try json(PatchMate(effort: "xhigh")), #"{"effort":"xhigh"}"#)
        XCTAssertEqual(try json(PatchMate(permissionMode: .acceptEdits)), #"{"permission_mode":"accept_edits"}"#)
    }

    func testSendsAttachmentsByPath() throws {
        let with = String(decoding: try Wire.encoder().encode(SendMessage(to: ["m1"], text: "look", attachments: [AttachIn(path: "/u/a.png")])), as: UTF8.self)
        XCTAssertTrue(with.contains(#""attachments":[{"path":"\/u\/a.png"}]"#), with)
        let without = String(decoding: try Wire.encoder().encode(SendMessage(to: ["m1"], text: "hi")), as: UTF8.self)
        XCTAssertFalse(without.contains("attachments"), without)
    }

    func testAnAskAndANewMateCarryTheirAttachments() throws {
        func json(_ m: SendMessage) throws -> String { String(decoding: try Wire.encoder().encode(m), as: UTF8.self) }
        let file = [AttachIn(path: "/u/ci-run.log")]
        let ask = try json(SendMessage(ask: "why does this fail?", project: 2, attachments: file))
        XCTAssertTrue(ask.contains(#""attachments":[{"path":"\/u\/ci-run.log"}]"#), ask)
        XCTAssertTrue(ask.contains(#""route":2"#), ask)
        let new = try json(SendMessage(newMate: "", workspace: 2, model: "codex", attachments: file))
        XCTAssertTrue(new.contains(#""attachments":[{"path":"\/u\/ci-run.log"}]"#), new)
        XCTAssertTrue(new.contains(#""new_model":"codex""#), new)
        XCTAssertFalse(try json(SendMessage(ask: "hi", project: 2)).contains("attachments"))
        XCTAssertFalse(try json(SendMessage(newMate: "hi", workspace: nil, model: nil)).contains("attachments"))
    }

    func testReadsTheCommandBeingTyped() {
        XCTAssertEqual(SlashCommands.typed("/"), "")
        XCTAssertEqual(SlashCommands.typed("/go"), "go")
        XCTAssertNil(SlashCommands.typed("/goal ship it"))
        XCTAssertNil(SlashCommands.typed("fix /goal"))
        XCTAssertNil(SlashCommands.typed(""))
    }

    func testPutsACommandAtTheHeadOfTheDraft() {
        XCTAssertEqual(SlashCommands.insert("goal", into: ""), "/goal ")
        XCTAssertEqual(SlashCommands.insert("goal", into: "/go"), "/goal ")
        XCTAssertEqual(SlashCommands.insert("goal", into: "/review 12"), "/goal 12")
        XCTAssertEqual(SlashCommands.insert("review", into: "  make CI green"), "/review make CI green")
    }

    func testOffersSlashCommandsLikeTheMac() {
        XCTAssertEqual(SlashCommands.offered([]), ["goal", "compact", "context"])
        XCTAssertEqual(SlashCommands.offered(["zeta", "compact", "model", "clear", "plug:x", "goal", "alpha"]),
                       ["goal", "compact", "alpha", "zeta"])
    }
}
