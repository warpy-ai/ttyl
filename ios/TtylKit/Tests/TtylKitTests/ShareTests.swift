import XCTest
@testable import TtylKit

final class ShareTests: XCTestCase {
    private func file(_ name: String, size: Int64 = 1000, image: Bool = false) -> SharedFile {
        SharedFile(name: name, url: URL(fileURLWithPath: "/tmp/share/\(name)"), size: size, isImage: image)
    }

    func testAMessageIsTheNoteThenWhatWasShared() {
        let page = file("Ordered dithering.txt")
        var d = ShareDraft(items: [
            .link(URL(string: "https://notes.example.dev/dither")!, title: "Ordered dithering", page: page),
            .text("  the banding paragraph  "),
        ])
        d.note = "Use this for the halo shader."
        XCTAssertEqual(d.text(), """
            Use this for the halo shader.

            Ordered dithering
            https://notes.example.dev/dither

            the banding paragraph
            """)
        XCTAssertEqual(d.uploads, [page])

        d.note = "   "
        XCTAssertTrue(d.text().hasPrefix("Ordered dithering\n"))
    }

    func testDropsRepeatsOfALink() {
        let url = URL(string: "https://notes.example.dev/dither")!
        let page = SharedItem.link(url, title: "Ordered dithering", page: nil)
        let other = SharedItem.link(URL(string: "https://x.dev")!, title: nil, page: nil)
        XCTAssertEqual(SharedItem.deduped([.link(url, title: nil, page: nil), page, .text(" \(url.absoluteString)\n"), other, other, .text("why")]),
                       [page, other, .text("why")])
    }

    func testPicturesGoAsImagesOrAsTheirText() {
        let a = file("IMG_1.png", image: true), b = file("IMG_2.png", image: true), doc = file("spec.pdf")
        var d = ShareDraft(items: [.file(a), .file(b), .file(doc)])
        XCTAssertEqual(d.images, [a, b])
        XCTAssertEqual(d.uploads, [a, b, doc])
        XCTAssertEqual(d.text(read: [a.url: "Save"]), "")

        d.imagesAs = .text
        XCTAssertEqual(d.uploads, [doc])
        // A picture with no text in it adds nothing.
        XCTAssertEqual(d.text(read: [a.url: "Save\nCancel", b.url: " \n"]), "Text in IMG_1.png:\nSave\nCancel")
    }

    func testNothingToSendIsEmpty() {
        let shot = file("IMG_1.png", image: true)
        var d = ShareDraft(items: [.file(shot)])
        XCTAssertFalse(d.isEmpty())
        d.imagesAs = .text
        XCTAssertTrue(d.isEmpty(read: [shot.url: ""]))
        XCTAssertFalse(d.isEmpty(read: [shot.url: "Hello"]))
    }

    func testRefusesWhatTheMacWouldRefuse() {
        XCTAssertNil(ShareDraft(items: [.file(file("a.zip", size: Int64(maxUploadBytes)))]).problem)
        XCTAssertEqual(ShareDraft(items: [.file(file("big.mov", size: Int64(maxUploadBytes) + 1))]).problem, .tooBig("big.mov"))
        // A big picture is made smaller, not refused.
        XCTAssertNil(ShareDraft(items: [.file(file("big.heic", size: Int64(maxUploadBytes) * 2, image: true))]).problem)

        var many = ShareDraft(items: (0...maxAttachments).map { .file(file("IMG_\($0).png", image: true)) })
        XCTAssertEqual(many.problem, .tooMany(maxAttachments + 1))
        many.imagesAs = .text
        XCTAssertNil(many.problem)
    }

    func testPicturesTheMacCantShowBecomeJPEGs() {
        XCTAssertTrue(file("shot.PNG", size: 2_000_000, image: true).sendsAsIs)
        XCTAssertTrue(file("notes.heic").sendsAsIs, "a file that isn't a picture goes as it is")
        XCTAssertFalse(file("IMG_0001.HEIC", image: true).sendsAsIs)
        XCTAssertFalse(file("huge.jpg", size: Int64(maxImageBytes) + 1, image: true).sendsAsIs)
        XCTAssertEqual(file("IMG_0001.HEIC", image: true).jpegName, "IMG_0001.jpg")
    }

    func testNamesAPagesTextFile() {
        XCTAssertEqual(SharedFile.pageName(title: "Dither: on/off", host: "x.dev"), "Dither- on-off.txt")
        XCTAssertEqual(SharedFile.pageName(title: "  ", host: "notes.example.dev"), "notes.example.dev.txt")
        XCTAssertEqual(SharedFile.pageName(title: nil, host: nil), "page.txt")
        XCTAssertEqual(SharedFile.pageName(title: String(repeating: "a", count: 200), host: nil).count, 84)
    }

    func testAsksAWorkspaceOrStartsAMate() throws {
        func json(_ m: SendMessage) throws -> String { String(decoding: try Wire.encoder().encode(m), as: UTF8.self) }
        let up = Attachment(name: "a.png", path: "/u/a.png", kind: .image, size: 3)

        let ask = ShareTarget.workspace(2).request("look", attachments: [up])
        XCTAssertEqual(ask.route, 2)
        XCTAssertNil(ask.via)
        XCTAssertTrue(ask.targets.ids.isEmpty)
        XCTAssertTrue(try json(ask).contains(#""attachments":[{"path":"\/u\/a.png"}]"#))

        let start = ShareTarget.newMate(in: 3).request("look", attachments: [])
        XCTAssertNil(start.route)
        XCTAssertEqual(start.newWorkspace, 3)
        XCTAssertEqual(start.via, .new)
        XCTAssertFalse(try json(start).contains("attachments"))

        let direct = ShareTarget.mate("m1", in: 2).request("look", attachments: [])
        XCTAssertEqual(direct.targets.ids, ["m1"])
        XCTAssertNil(direct.route)
        XCTAssertEqual(ShareTarget.mate("m1", in: 2).workspace, 2)

        // The backlog: no mate and no route, just the project it waits in.
        let shelved = ShareTarget.backlog(in: 4).request("look", attachments: [up])
        XCTAssertEqual(shelved.backlog, 4)
        XCTAssertTrue(shelved.targets.ids.isEmpty)
        XCTAssertNil(shelved.route)
        XCTAssertNil(shelved.newWorkspace)
        XCTAssertNil(shelved.via)
        let wire = try json(shelved)
        XCTAssertTrue(wire.contains(#""backlog":4"#), wire)
        XCTAssertTrue(wire.contains(#""attachments":[{"path":"\/u\/a.png"}]"#), wire)
        XCTAssertFalse(try json(ask).contains("backlog"))
        XCTAssertEqual(ShareTarget.backlog(in: 4).workspace, 4)
    }

    // ---- the pairing moves into the shared group -------------------------

    /// A Keychain holding one pairing per access group.
    private final class Keychain {
        var items: [String: String]
        let shared = "TEAM.sh.ttyl.shared"
        /// Whether this build has the shared group (its entitlement).
        var sharing = true
        /// Stop after this many writes, as a crash would.
        var writesLeft = Int.max

        init(_ items: [String: String]) { self.items = items }

        func run() {
            PairingMove.converge(
                groups: { self.items.keys.sorted() },
                copy: { from in
                    guard self.sharing, self.writesLeft > 0, self.items[self.shared] == nil else { return false }
                    self.writesLeft -= 1
                    self.items[self.shared] = self.items[from]
                    return true
                },
                drop: { group in
                    guard self.writesLeft > 0 else { return }
                    self.writesLeft -= 1
                    self.items[group] = nil
                })
        }
    }

    func testMovesAnOldPairingIntoTheSharedGroupOnce() {
        let k = Keychain(["TEAM.sh.ttyl.phone": "token"])
        k.run()
        XCTAssertEqual(k.items, ["TEAM.sh.ttyl.shared": "token"])
        k.run()
        XCTAssertEqual(k.items, ["TEAM.sh.ttyl.shared": "token"])
    }

    func testFinishesAMoveThatStoppedHalfway() {
        let k = Keychain(["TEAM.sh.ttyl.phone": "token"])
        k.writesLeft = 1
        k.run()
        XCTAssertEqual(k.items, ["TEAM.sh.ttyl.phone": "token", "TEAM.sh.ttyl.shared": "token"])
        k.writesLeft = .max
        k.run()
        XCTAssertEqual(k.items, ["TEAM.sh.ttyl.shared": "token"])
    }

    func testKeepsThePairingWhenThereIsNoSharedGroup() {
        let k = Keychain(["TEAM.sh.ttyl.phone": "token"])
        k.sharing = false
        k.run()
        XCTAssertEqual(k.items, ["TEAM.sh.ttyl.phone": "token"])
    }

    func testLeavesNoPairingAlone() {
        let k = Keychain([:])
        k.run()
        XCTAssertEqual(k.items, [:])
        XCTAssertNil(PairingMove.next(holding: ["TEAM.sh.ttyl.shared"]))
    }
}
