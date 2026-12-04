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

    func testOffersSlashCommandsLikeTheMac() {
        XCTAssertEqual(SlashCommands.offered([]), ["goal", "compact", "context"])
        XCTAssertEqual(SlashCommands.offered(["zeta", "compact", "model", "clear", "plug:x", "goal", "alpha"]),
                       ["goal", "compact", "alpha", "zeta"])
    }
}
