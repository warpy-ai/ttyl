import XCTest
@testable import TtylKit

/// ttyld's own prompts to a mate are `user` messages: the wrap-up of a
/// session (projects 3.1) and a pass over a project's memory (3.6). The
/// phone shows each as a note, never as your words, the way the Mac's box
/// does (app/src/views/Box.tsx).
final class TtyldPromptTests: XCTestCase {
    func message(_ json: String) throws -> Message {
        try Wire.decoder().decode(Message.self, from: Data(json.utf8))
    }

    func testTheWrapUpPromptIsANoteAndTheMatesAnswerAReply() throws {
        let prompt = try message(#"{"id":"w1","mate_id":"m1","role":"user","text":"Wrap up this session: file what lasts in memory, then say in two lines what it did.","created_at":5,"session":"s1","wrap_up":true}"#)
        XCTAssertEqual(prompt.ttyldPrompt, .wrapUp)
        let answer = try message(#"{"id":"w2","mate_id":"m1","role":"mate","text":"Filed the deploy notes. The session moved token refresh.","created_at":6,"reply_to":"w1","wrap_up":true}"#)
        XCTAssertNil(answer.ttyldPrompt)
    }

    func testAMemoryPassPromptSaysWhereThePassStands() throws {
        let running = try message(#"{"id":"p1","mate_id":"m1","role":"user","text":"Tidy the project memory…","created_at":5,"memory_pass":{"id":"mp1","workspace":2,"mate_id":"m1","state":"running","created_at":5}}"#)
        XCTAssertEqual(running.ttyldPrompt, .memoryPass(.running, changes: 0))
        let accepted = try message(#"{"id":"p1","mate_id":"m1","role":"user","text":"Tidy the project memory…","created_at":5,"memory_pass":{"id":"mp1","workspace":2,"mate_id":"m1","state":"accepted","changes":[{"file":"deploys.md","kind":"changed","diff":"@@ -1 +1 @@\n-a\n+b\n"},{"file":"old.md","kind":"dropped","diff":""}],"created_at":5,"resolved_at":9}}"#)
        XCTAssertEqual(accepted.ttyldPrompt, .memoryPass(.accepted, changes: 2))
    }

    func testWhatYouTypedIsYours() throws {
        let typed = try message(#"{"id":"u1","mate_id":"m1","role":"user","text":"Wrap up the release notes","created_at":5}"#)
        XCTAssertNil(typed.ttyldPrompt)
        XCTAssertFalse(typed.wrapUp)
    }

    func testAPassStateFromANewerMacStillShowsAsANote() throws {
        let m = try message(#"{"id":"p1","mate_id":"m1","role":"user","text":"…","created_at":5,"memory_pass":{"id":"mp1","workspace":2,"mate_id":"m1","state":"queued","created_at":5}}"#)
        XCTAssertEqual(m.ttyldPrompt, .memoryPass(.empty, changes: 0))
    }
}
