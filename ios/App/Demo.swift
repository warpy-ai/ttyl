#if DEBUG
import Foundation
import TtylKit

/// A made-up Mac for the Simulator and screenshots: launch with `-demo`
/// (and `-demoBriefing` for the line about time away, `-demoPublishEvery 15`
/// for a new version of the release notes every 15 seconds, `-demoProbe` for
/// the escape probe page, `-demoConnectFor 3` for three seconds of the
/// connecting screen first, `-demoCrashAfter 5` for #2 to crash five seconds
/// after the board shows, `-demoOpen m4` to start in #4's conversation,
/// `-demoSettings` to start in Settings, `-demoOffers` for an import's
/// offered mates on home, `-demoSettings appearance` in its
/// Appearance page, `-demoLongAsk` for #3 to ask with a command longer
/// than its card shows, `-demoFocusComposer` with `-demoOpen` for its
/// field focused, keyboard up, `-demoMates 12` for the ttyl project to
/// have twelve mates, or `-demoMates 3` three, for the switcher's wheel
/// and row).
/// You can edit and comment on the release notes, and #4 answers with a
/// version of its own. Debug builds only; nothing here talks to a Mac.
enum Demo {
    static var isOn: Bool { ProcessInfo.processInfo.arguments.contains("-demo") }
    static var briefing: Bool { ProcessInfo.processInfo.arguments.contains("-demoBriefing") }
    static var opensSettings: Bool { ProcessInfo.processInfo.arguments.contains("-demoSettings") }
    /// `-demoOffers`: an import's team waits on home as offers (5.7).
    static var offers: Bool { ProcessInfo.processInfo.arguments.contains("-demoOffers") }
    static var longAsk: Bool { ProcessInfo.processInfo.arguments.contains("-demoLongAsk") }
    /// `-demoFocusComposer`: the conversation opens with its field focused (#770's screenshots).
    static var focusesComposer: Bool { ProcessInfo.processInfo.arguments.contains("-demoFocusComposer") }
    /// `-demoMates <n>`: the ttyl project (1) has `n` mates.
    static var mateCount: Int? {
        let n = UserDefaults.standard.integer(forKey: "demoMates")
        return n > 0 ? n : nil
    }

    static let pairing = Pairing(address: "studio-mac.example.ts.net", port: 37130,
                                 token: "demo", deviceId: "demo", macName: "studio-mac")

    static func now() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    static func board() -> Board {
        let now = now()
        let min: Int64 = 60_000
        var b = Board()
        b.host = "studio-mac"
        let mates = [
            Mate(id: "m3", number: 3, name: "auth-refactor", slot: 0, status: .ask,
                 statusNote: "wants to run the ttyld tests", workspace: 1, model: "opus",
                 statusSince: now - 2 * min, attention: .needsYou),
            Mate(id: "m5", number: 5, name: "pricing-page", slot: 3, status: .waiting, unread: 1,
                 workspace: 2, model: "codex", statusSince: now - 6 * min, attention: .needsYou,
                 lastReply: "The pricing page is live on the preview. Open a PR?"),
            Mate(id: "m7", number: 7, name: "flaky-ci", slot: 6, status: .error,
                 statusNote: "Stopped: exit 137, out of memory", workspace: 1,
                 statusSince: now - 11 * min, attention: .needsYou),
            Mate(id: "m2", number: 2, name: "ios-home", slot: 1, status: .running,
                 statusNote: "Editing HomeView.swift", workspace: 1, model: "opus",
                 statusSince: now - 4 * min, attention: .working,
                 effort: "medium", permissionMode: .auto),
            Mate(id: "m1", number: 1, name: "triage", slot: 4, status: .running,
                 statusNote: "Reading 14 issues", workspace: 2, statusSince: now - 12 * min,
                 attention: .working, helperAsk: "wants to fetch a page"),
            Mate(id: "h1", number: 8, slot: 4, status: .ask, statusNote: "Checks the changelog",
                 workspace: 2, statusSince: now - 3 * min, parent: "m1", attention: .needsYou),
            Mate(id: "m4", number: 4, name: "release-notes", slot: 2, status: .waiting,
                 workspace: 1, statusSince: now - 18 * min, attention: .settled,
                 lastReply: "Drafted the v0.9 notes in docs/RELEASE.md.", settledSince: now - 15 * min,
                 // Invited into the site project as a guest.
                 invited: [2],
                 prs: [PrLink(repo: "warpy-ai/ttyl", number: 612, url: "https://github.com/warpy-ai/ttyl/pull/612",
                              state: .merged, title: "docs: v0.9 release notes")]),
            Mate(id: "m6", number: 6, name: "deps-bump", slot: 5, status: .waiting,
                 workspace: 2, statusSince: now - 40 * min, attention: .later,
                 laterUntil: now + 3 * 60 * min),
            Mate(id: "m8", number: 9, name: "ship-pricing", slot: 0, status: .waiting,
                 workspace: 2, statusSince: now - 7 * min, attention: .needsYou,
                 lastReply: "Opened pull requests on both repositories. Merge them?"),
        ]
        b.mates = Dictionary(uniqueKeysWithValues: mates.map { ($0.id, $0) })
        b.approvals = [
            "a1": Approval(id: "a1", mateId: "m3", toolName: "Bash",
                           description: "Run the ttyld test suite",
                           inputPreview: longAsk ? """
                           cd crates/ttyld
                           cargo test -p ttyld --all-features -- --test-threads=1
                           git add -A
                           git commit -m "Move token refresh into the session store"
                           git push --force origin feat/token-refresh
                           """ : "cargo test -p ttyld --all-features", createdAt: now - 2 * min,
                           folder: "~/ttyl/crates/ttyld"),
            "a2": Approval(id: "a2", mateId: "h1", toolName: "WebFetch",
                           description: "Read the changelog",
                           inputPreview: "https://github.com/tokio-rs/axum/blob/main/CHANGELOG.md",
                           createdAt: now - 3 * min, folder: "~/ttyl"),
            "a3": Approval(id: "a3", mateId: "m3", toolName: "Write",
                           description: "Write crates/ttyld/src/db.rs",
                           inputPreview: "ALTER TABLE approvals ADD COLUMN changes TEXT",
                           createdAt: now - 1 * min, folder: "~/ttyl/crates/ttyld",
                           changes: "crates/ttyld/src/db.rs", reaches: "/etc/hosts"),
        ]
        // A merge set: two pull requests from the same branch, across
        // repositories, waiting on one yes.
        b.merges = [
            "g1": MergeView(
                id: "g1", mateId: "m8", repo: "warpy-ai/ttyl", number: 615,
                url: "https://github.com/warpy-ai/ttyl/pull/615",
                summary: "The pricing page matches the new tiers on both the app and the site.",
                state: .open, createdAt: now - 7 * min,
                set: [
                    SetPr(repo: "warpy-ai/ttyl", number: 615, url: "https://github.com/warpy-ai/ttyl/pull/615",
                          title: "pricing: new tiers", state: .open, green: true),
                    SetPr(repo: "warpy-ai/site", number: 42, url: "https://github.com/warpy-ai/site/pull/42",
                          title: "pricing: new tiers", state: .open, green: false),
                ]),
        ]
        b.usage = Usage(windows: [
            UsageWindow(kind: "five_hour", status: .allowed, used: 62, resetsAt: now + 140 * min),
        ])
        // The site project's lead is the one you picked; ttyl's is its first mate.
        b.workspaces = [1: Workspace(n: 1, name: "ttyl"), 2: Workspace(n: 2, name: "site", lead: "m5")]
        if CommandLine.arguments.contains("-demoLanes") { b.workspaces[1]?.crew = true }
        b.messages = [
            "m3": [
                // ttyld wrapped up the session before: its prompt shows as a note, the answer as a reply.
                Message(id: "x0", mateId: "m3", role: .user, text: "This session is ending. Save what lasts to your memory folders, then say in two or three lines what it did.", createdAt: now - 34 * min, wrapUp: true),
                Message(id: "x0a", mateId: "m3", role: .mate, text: "Saved how the token refresh works to memory. The session mapped every caller of the old refresh path.", createdAt: now - 33 * min, replyTo: "x0", wrapUp: true),
                Message(id: "x1", mateId: "m3", role: .user, text: "Move token refresh into the session store", createdAt: now - 30 * min),
                Message(id: "x2", mateId: "m3", role: .mate, text: "The token refresh change touches the session store, so I'm running the whole ttyld suite before I push the branch.", createdAt: now - 3 * min),
            ],
            "m5": [
                Message(id: "y1", mateId: "m5", role: .user, text: "Make the pricing page match the new tiers", createdAt: now - 12 * min),
            ] + extras.map { extraMessage($0, at: now - 9 * min) } + [
                Message(id: "y2", mateId: "m5", role: .mate, text: "The pricing page is live on the preview at `:4321/pricing`. Three tiers, and the annual toggle starts on yearly.\n\nOpen a PR?", createdAt: now - 6 * min, options: ["Open PR", "Not yet", "Show the diff"]),
            ],
            "m4": [
                Message(id: "r0", mateId: "m4", role: .user, text: "Draft the v0.9 release notes", createdAt: now - 40 * min),
                artifactMessage(1, at: now - 36 * min),
                Message(id: "r1", mateId: "m4", role: .user, text: "Shorter, and lead with the iPhone app", createdAt: now - 30 * min),
                artifactMessage(2, at: now - 26 * min),
                Message(id: "r2", mateId: "m4", role: .user, text: "Add a line about artifacts", createdAt: now - 20 * min),
                artifactMessage(3, at: now - 18 * min),
            ],
            "m2": [
                Message(id: "z1", mateId: "m2", role: .user, text: "Rebuild the home screen as a queue under the honeycomb", createdAt: now - 5 * min),
            ],
            "m1": [
                // The project's lead tidied its memory; you answered the pass on the Mac.
                Message(id: "t0", mateId: "m1", role: .user, text: "Tidy this project's memory: merge subjects that say the same thing, and propose dropping any no recall returned in 30 days.", createdAt: now - 50 * min,
                        memoryPass: MemoryPass(id: "mp1", state: .accepted, changes: [.init(file: "deploys.md"), .init(file: "ci.md")])),
                Message(id: "t1", mateId: "m1", role: .mate, text: "Merged the two deploy notes and dropped the old CI one.", createdAt: now - 48 * min, replyTo: "t0"),
                Message(id: "t2", mateId: "m1", role: .user, text: "Triage the new issues", createdAt: now - 13 * min),
            ],
        ]
        b.artifacts = [notes.id: notesView(latest: 3, at: now - 18 * min)]
        b.comments = [notes.id: notesComments(now: now)]
        for e in extras { b.artifacts[e.ref.id] = extraView(e, at: now - 9 * min) }
        b.turns = [
            "m5": Turn(id: "y1", startedAt: now - 10 * min, entries: [
                TurnEntry(kind: .tool, text: "Read site/src/pages/pricing.astro", at: now - 10 * min),
                TurnEntry(kind: .tool, text: "Edit site/src/pages/pricing.astro", at: now - 9 * min),
                TurnEntry(kind: .text, text: "Three tiers now, and the annual toggle starts on yearly.", at: now - 8 * min),
                command("Bash Build the site", at: now - 7 * min, input: "cd site && bun run build",
                        output: "…\n▶ src/pages/pricing.astro\n  └─ /pricing/index.html (+18ms)\n✓ Completed in 412ms.\n14 page(s) built in 2.31s\nComplete!", exit: 0),
                command("Bash Check the preview serves it", at: now - 7 * min + 20_000,
                        input: "curl -s -o /dev/null -w '%{http_code}' http://localhost:4321/pricing", output: "200", exit: 0),
            ], endedAt: now - 6 * min - 48_000),
            "m2": Turn(id: "z1", startedAt: now - 4 * min, entries: [
                TurnEntry(kind: .tool, text: "Read App/Views/HomeView.swift", at: now - 4 * min),
                TurnEntry(kind: .text, text: "The inbox grouping moves into the home list.", at: now - 3 * min),
                TurnEntry(kind: .tool, text: "Edit App/Views/HomeView.swift", at: now - 2 * min, id: "e1", status: .done),
                TurnEntry(kind: .tool, text: "Edit App/Theme.swift", at: now - 2 * min + 9_000, id: "e2", status: .done),
                TurnEntry(kind: .text, text: "Now the queue order. Building, then the tests.", at: now - 2 * min + 20_000),
                command("Bash Build the app for the Simulator", at: now - min,
                        input: "xcodebuild -project ttyl.xcodeproj -scheme ttyl -destination 'platform=iOS Simulator,name=iPhone 17' build",
                        output: "…\nCompileSwift normal arm64 App/Views/HomeView.swift\nLd ttyl.app/ttyl normal\n** BUILD SUCCEEDED **", exit: 0),
                command("Bash Run the TtylKit tests", at: now - 40_000, input: "cd TtylKit && swift test",
                        output: "…\nTest Case '-[TtylKitTests.HomeTests testQueueOrder]' started.\nHomeTests.swift:41: error: XCTAssertEqual failed: (\"[m2, m3]\") is not equal to (\"[m3, m2]\")\nTest Case '-[TtylKitTests.HomeTests testQueueOrder]' failed (0.004 seconds).\n\t Executed 231 tests, with 1 failure (0 unexpected) in 2.710 seconds", exit: 1),
                command("Bash Run only the queue tests", at: now - 12_000, input: "cd TtylKit && swift test --filter HomeTests"),
            ], draft: TurnDraft(kind: .thinking, text: "Asks sort before working mates, so the order flips when #3 asks.")),
        ]
        if offers { offer(&b) }
        if let n = mateCount { resize(&b, to: n, now: now) }
        return b
    }

    /// Project 1 with `n` mates of its own: fewer of the demo's (#7 goes
    /// first, then #2 and #3 with their asks, so #4 stays), or made-up ones
    /// after them, numbered on from #10 in the glyphs' slots in turn.
    static func resize(_ b: inout Board, to n: Int, now: Int64) {
        func own() -> Int { b.mates.values.filter { $0.workspace == 1 && $0.parent == nil }.count }
        for id in ["m7", "m2", "m3"] where own() > n {
            b.mates[id] = nil
            b.approvals = b.approvals.filter { $0.value.mateId != id }
        }
        let names = ["docs-sweep", "perf-trace", "i18n-pass", "onboarding", "billing-api", "dark-mode",
                     "search-index", "push-alerts", "crash-triage", "a11y-audit", "e2e-tests", "cache-layer"]
        var i = 0
        while own() < n {
            let number = 10 + i
            let running = i % 3 == 1
            b.mates["d\(number)"] = Mate(
                id: "d\(number)", number: number, name: names[i % names.count], slot: (i + 7) % 9,
                status: running ? .running : .waiting, workspace: 1,
                statusSince: now - Int64(i + 1) * 60_000, attention: running ? .working : .settled)
            i += 1
        }
    }

    /// A command step as ttyld sends it: still running without an exit code.
    static func command(_ line: String, at: Int64, input: String, output: String? = nil, exit: Int? = nil) -> TurnEntry {
        TurnEntry(kind: .tool, text: line, at: at, id: "c\(at)",
                  status: exit.map { $0 == 0 ? .done : .failed } ?? .running, exitCode: exit,
                  endedAt: exit.map { _ in at + 3_000 }, toolKind: .run, input: input, output: output)
    }

    // ---- an artifact with versions -------------------------------------------

    static let notes = ArtifactRef(id: "art1", title: "Release notes", kind: .doc, version: 1)

    /// The release notes' points, in the order the mate writes them.
    static let notesLines = [
        "- **iPhone app.** A queue home under the honeycomb, and asks you answer in one tap.",
        "- **Projects.** No cap on projects; ttyld picks the workspace numbers.",
        "- **Artifacts.** A mate publishes a file once and you see every version of it.",
        "- **Artifacts on the phone.** Cards in the conversation open the version they announce.",
        "- **Faster CI.** Only the jobs whose files changed run.",
    ]

    static func notesView(latest: Int, at: Int64) -> ArtifactView {
        let versions = (1...latest).map {
            ArtifactVersion(n: $0, size: Int64(artifactBytes(notes.id, version: $0).count),
                            createdAt: at - Int64(latest - $0) * 8 * 60_000)
        }
        return ArtifactView(id: notes.id, mateId: "m4", workspaceId: 1, title: notes.title, kind: .doc,
                            name: "release-notes.md", latest: latest, createdAt: versions[0].createdAt,
                            updatedAt: at, versions: versions)
    }

    static func artifactMessage(_ n: Int, at: Int64) -> Message {
        var ref = notes
        ref.version = n
        return Message(id: "rv\(n)", mateId: "m4", role: .mate, text: notes.title, createdAt: at, artifact: ref)
    }

    /// The release notes' comments when the demo starts: one on v2 that v3
    /// answered, and one on v3 the mate has.
    static func notesComments(now: Int64) -> [ArtifactComment] {
        [ArtifactComment(id: "cm-1", artifactId: notes.id, version: 2, line: 3, body: "Lead with the iPhone app",
                         createdAt: now - 24 * 60_000, sentAt: now - 23 * 60_000, resolvedBy: 3),
         ArtifactComment(id: "cm-2", artifactId: notes.id, version: 3, line: 5, body: "Say which artifacts the phone draws",
                         createdAt: now - 10 * 60_000, sentAt: now - 9 * 60_000)]
    }

    /// The text of the versions made while the demo runs (the mate's,
    /// yours and restores), by "<id> <n>".
    static var bodies: [String: String] = [:]

    static func textOf(_ id: String, _ n: Int) -> String {
        String(decoding: artifactBytes(id, version: n), as: UTF8.self)
    }

    static func artifactBytes(_ id: String, version n: Int) -> Data {
        if let body = bodies["\(id) \(n)"] { return Data(body.utf8) }
        if let body = canvasBodies[id] { return Data(body.utf8) }
        if let e = extras.first(where: { $0.ref.id == id }) { return Data(e.body.utf8) }
        let lines = notesLines
        let body = n == 1
            ? "ttyl 0.9 is a big one. We rebuilt the iPhone app, lifted the limit on projects, and made CI faster.\n\n" + lines[0] + "\n" + lines[1] + "\n" + lines[4]
            : lines.prefix(min(n, lines.count)).joined(separator: "\n")
        return Data("# ttyl v0.9 (draft \(n))\n\n\(body)\n".utf8)
    }

    /// The mate's next version of a doc, on top of the latest whoever
    /// wrote it, so your edit stays: the draft number moves on, and the
    /// next point it hasn't written yet goes in.
    static func published(_ board: Board, _ id: String = notes.id) -> Board {
        guard let view = board.artifacts[id] else { return board }
        let n = view.latest + 1
        var lines = textOf(id, view.latest).components(separatedBy: "\n")
        if let i = lines.firstIndex(where: { $0.hasPrefix("# ttyl v0.9") }) { lines[i] = "# ttyl v0.9 (draft \(n))" }
        // A point is there when its lead-in is ("- **Projects."), however you reworded the rest.
        let lead = { (point: String) in point.firstIndex(of: ".").map { String(point[...$0]) } ?? point }
        if let missing = notesLines.first(where: { p in !lines.contains { $0.hasPrefix(lead(p)) } }) {
            let at = lines.lastIndex(where: { $0.hasPrefix("- ") }).map { $0 + 1 } ?? max(lines.count - 1, 0)
            lines.insert(missing, at: at)
        }
        return withVersion(board, id, text: lines.joined(separator: "\n"), author: .mate, card: view.title, answers: true)
    }

    /// The mate answers your comment the way the Mac's demo does: a
    /// version that changes its line, which answers it.
    static func answering(_ board: Board, _ c: ArtifactComment) -> Board {
        guard let view = board.artifacts[c.artifactId], board.comments[c.artifactId]?.first(where: { $0.id == c.id })?.isOpen == true,
              let at = DocLines.mapLine(changes(c.artifactId, from: c.version, to: view.latest).diff, line: c.line)
        else { return board }
        var lines = textOf(c.artifactId, view.latest).components(separatedBy: "\n")
        guard at <= lines.count else { return board }
        lines[at - 1] += " (changed for your comment)"
        return withVersion(board, c.artifactId, text: lines.joined(separator: "\n"), author: .mate, card: view.title,
                           answers: true)
    }

    /// A new version, the way ttyld makes one: its card in the
    /// conversation and the artifact's new view. One the mate published
    /// (`answers`) answers each open comment on a line it changed.
    static func withVersion(_ board: Board, _ id: String, text: String, author: ArtifactAuthor, card: String,
                            answers: Bool = false) -> Board {
        var b = board
        guard var view = b.artifacts[id] else { return b }
        let at = now()
        let n = view.latest + 1
        bodies["\(id) \(n)"] = text
        view.latest = n
        view.updatedAt = at
        view.versions.append(ArtifactVersion(n: n, size: Int64(text.utf8.count), createdAt: at, author: author))
        let ref = ArtifactRef(id: id, title: view.title, kind: view.kind, version: n)
        b.apply(StreamFrame(seq: nil, event: .message(Message(
            id: "v-\(id)-\(n)", mateId: view.mateId, role: .mate, text: card, createdAt: at, artifact: ref))))
        b.apply(StreamFrame(seq: nil, event: .artifact(view)))
        guard answers else { return b }
        for c in b.comments[id] ?? [] where c.isOpen && c.version < n
            && DocLines.mapLine(changes(id, from: c.version, to: n).diff, line: c.line) == nil {
            var answered = c
            answered.resolvedBy = n
            b.apply(StreamFrame(seq: nil, event: .artifactComment(answered)))
        }
        return b
    }

    /// Your edit, the way ttyld takes it: refused on a stale base, nothing
    /// when it changes nothing, else the next version, written by you, and
    /// your message to the mate with the diff.
    static func edited(_ board: Board, _ id: String, base: Int, text: String) throws -> Board {
        guard let view = board.artifacts[id] else { throw ClientError(status: 404, message: "no such artifact") }
        guard base == view.latest else {
            throw ClientError(status: 409, message: "v\(view.latest) is the latest now; edit that instead")
        }
        guard text != textOf(id, base) else { return board }
        let n = base + 1
        var b = withVersion(board, id, text: text, author: .owner, card: "Edited v\(base) as v\(n)")
        let diff = changes(id, from: base, to: n).diff.trimmingCharacters(in: .newlines)
        let told = "I edited \(view.title) as v\(n), from v\(base). It's saved to `\(view.name)`, so your next change starts from mine.\n\n```diff\n\(diff)\n```"
        b.apply(StreamFrame(seq: nil, event: .message(Message(
            id: "ed-\(id)-\(n)", mateId: view.mateId, role: .user, text: told, createdAt: now() + 1,
            artifact: ArtifactRef(id: id, title: view.title, kind: view.kind, version: n)))))
        return b
    }

    /// Your comment, as ttyld stores it: not sent yet.
    static func comment(_ id: String, version: Int, line: Int, body: String) -> ArtifactComment {
        ArtifactComment(id: "cm-\(UUID().uuidString.prefix(8))", artifactId: id, version: version, line: line,
                        body: body.trimmingCharacters(in: .whitespacesAndNewlines), createdAt: now())
    }

    /// The comment goes out to the mate, as ttyld's batch sends it (the
    /// demo waits a moment, not 30 seconds), in your voice.
    static func sent(_ board: Board, _ c: ArtifactComment) -> Board {
        var b = board
        guard let view = b.artifacts[c.artifactId] else { return b }
        var sent = c
        sent.sentAt = now()
        b.apply(StreamFrame(seq: nil, event: .artifactComment(sent)))
        let quoted = textOf(c.artifactId, c.version).components(separatedBy: "\n")[c.line - 1].trimmingCharacters(in: .whitespaces)
        let told = "Comments on \(view.title) (`\(view.name)`). Change the doc for them and publish it again:\n\n- v\(c.version), line \(c.line) (\"\(quoted)\"): \(c.body)"
        b.apply(StreamFrame(seq: nil, event: .message(Message(
            id: "cs-\(c.id)", mateId: view.mateId, role: .user, text: told, createdAt: now(),
            artifact: ArtifactRef(id: view.id, title: view.title, kind: view.kind, version: view.latest)))))
        return b
    }

    /// A restore, the way ttyld does it: version `n`'s bytes as the next
    /// version with "Restored v<n> as v<m>", unless they equal the latest's.
    static func restored(_ board: Board, _ id: String, version n: Int) -> Board {
        guard let view = board.artifacts[id], artifactBytes(id, version: n) != artifactBytes(id, version: view.latest)
        else { return board }
        return withVersion(board, id, text: textOf(id, n), author: .mate, card: "Restored v\(n) as v\(view.latest + 1)")
    }

    /// The changes between two versions as one hunk of the whole file, the
    /// lines matched by their longest common run; empty when they're equal.
    static func changes(_ id: String, from: Int, to: Int) -> ArtifactChanges {
        let text = { (n: Int) in String(decoding: artifactBytes(id, version: n), as: UTF8.self) }
        let (a, b) = (text(from), text(to))
        guard a != b else { return ArtifactChanges(from: from, to: to, diff: "") }
        let old = a.split(separator: "\n", omittingEmptySubsequences: false).dropLast(a.hasSuffix("\n") ? 1 : 0).map(String.init)
        let new = b.split(separator: "\n", omittingEmptySubsequences: false).dropLast(b.hasSuffix("\n") ? 1 : 0).map(String.init)
        // common[i][j]: the longest common run of old[i...] and new[j...].
        var common = Array(repeating: Array(repeating: 0, count: new.count + 1), count: old.count + 1)
        for i in stride(from: old.count - 1, through: 0, by: -1) {
            for j in stride(from: new.count - 1, through: 0, by: -1) {
                common[i][j] = old[i] == new[j] ? common[i + 1][j + 1] + 1 : max(common[i + 1][j], common[i][j + 1])
            }
        }
        var lines = ["diff --git a/v\(from) b/v\(to)", "--- a/v\(from)", "+++ b/v\(to)",
                     "@@ -1,\(old.count) +1,\(new.count) @@"]
        var (i, j) = (0, 0)
        while i < old.count || j < new.count {
            if i < old.count, j < new.count, old[i] == new[j] {
                lines.append(" " + old[i]); i += 1; j += 1
            } else if i < old.count, j == new.count || common[i + 1][j] >= common[i][j + 1] {
                lines.append("-" + old[i]); i += 1
            } else {
                lines.append("+" + new[j]); j += 1
            }
        }
        return ArtifactChanges(from: from, to: to, diff: lines.joined(separator: "\n") + "\n")
    }

    /// A made-up PR diff for the Finished card.
    static func pullDetail(repo: String, number: Int) -> PullDetail {
        let patch = """
        @@ -1,3 +1,6 @@
         # v0.9
        -Nothing yet.
        +- Project pager and grouped Home (#504, #505).
        +- Finished card with its PR and diff (#434).
        +- Ask sheet shows the working folder (#433).
        """
        return PullDetail(repo: repo, number: number, url: "https://github.com/\(repo)/pull/\(number)",
                           title: "docs: v0.9 release notes", state: .merged,
                           additions: 4, deletions: 1, changedFiles: 1,
                           files: [PullFile(path: "docs/RELEASE.md", status: "modified",
                                             additions: 4, deletions: 1, patch: patch)])
    }

    static func crashed(_ board: Board) -> Board {
        var b = board
        guard var m = b.mates["m2"] else { return b }
        let at = now()
        m.status = .error
        m.statusNote = "Stopped: exit 1"
        m.statusSince = at
        m.attention = .needsYou
        b.mates[m.id] = m
        if var turn = b.turns[m.id] {
            turn.entries.append(TurnEntry(kind: .tool, text: "Bash swift test", at: at - 4_000))
            turn.draft = nil
            turn.endedAt = at
            b.turns[m.id] = turn
        }
        return b
    }

    /// What answering does to the made-up board: the ask goes, the mate runs.
    static func answered(_ board: Board, _ a: Approval, _ behavior: Behavior) -> Board {
        var b = board
        b.approvals[a.id] = nil
        if var m = b.mates[a.mateId] {
            m.status = behavior == .allow ? .running : .waiting
            m.attention = .working
            m.statusSince = now()
            b.mates[m.id] = m
            if let p = m.parent, var parent = b.mates[p] {
                parent.helperAsk = nil
                b.mates[p] = parent
            }
        }
        return b
    }

    /// What answering does to the made-up board: the card settles into its
    /// terminal state, the way ttyld's answer would.
    static func answered(_ board: Board, _ m: MergeView, _ action: MergeAction) -> Board {
        var b = board
        var merge = m
        merge.state = action == .merge ? .merged : .declined
        merge.resolvedAt = now()
        if action == .merge { merge.note = "a1b2c3d" } else { merge.note = nil }
        b.merges[merge.id] = merge
        if var mate = b.mates[m.mateId] {
            mate.attention = .settled
            mate.statusSince = now()
            b.mates[mate.id] = mate
        }
        return b
    }
}

extension Demo {
    static func lanes() throws -> CrewLanes {
        let start = now()
        let json = """
        {"workspace":1,"crew":true,"stages":[
          {"stage":"ios","mates":[{"mate_id":"m2","busy":true}],"queued":1},
          {"stage":"runtime","mates":[{"mate_id":"m3","busy":true}],"queued":0},
          {"stage":"ci","mates":[{"mate_id":"m7","busy":false}],"queued":0}],
         "leases":[{"mate_id":"m2","stage":"ios","run":"r1","run_tag":"#928","task":"Rebuild the home screen"},
                   {"mate_id":"m3","stage":"runtime","run":"r2","run_tag":"#931","wait":{"on":"owner","note":"Approve test run"}}],
         "events":[
           {"seq":1,"at":\(start - 1500000),"kind":"claim","mate_id":"m4","run":"r0","detail":"Draft release notes"},
           {"seq":2,"at":\(start - 900000),"kind":"claim_done","mate_id":"m4","run":"r0","detail":"Drafted release notes"},
           {"seq":3,"at":\(start - 840000),"kind":"claim","mate_id":"m7","run":"r3","detail":"Check the build"},
           {"seq":4,"at":\(start - 660000),"kind":"claim_lost","mate_id":"m7","run":"r3","detail":"Build stopped"},
           {"seq":5,"at":\(start - 540000),"kind":"claim","mate_id":"m3","run":"r2","detail":"Check authentication"},
           {"seq":6,"at":\(start - 240000),"kind":"claim","mate_id":"m2","run":"r1","detail":"Picked up the home screen"},
           {"seq":7,"at":\(start - 120000),"kind":"ask","mate_id":"m3","run":"r2","detail":"Run the ttyld tests?"}]}
        """
        return try Wire.decoder().decode(CrewLanes.self, from: Data(json.utf8))
    }
}
#endif
