#if DEBUG
import Foundation
import TtylKit

/// A made-up Mac for the Simulator and screenshots: launch with `-demo`
/// (and `-demoBriefing` for the line about time away, `-demoPublishEvery 15`
/// for a new version of the release notes every 15 seconds, `-demoProbe` for
/// the escape probe page, `-demoConnectFor 3` for three seconds of the
/// connecting screen first, `-demoCrashAfter 5` for #2 to crash five seconds
/// after the board shows). Debug builds only; nothing here talks to a Mac.
enum Demo {
    static var isOn: Bool { ProcessInfo.processInfo.arguments.contains("-demo") }
    static var briefing: Bool { ProcessInfo.processInfo.arguments.contains("-demoBriefing") }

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
                 statusSince: now - 4 * min, attention: .working),
            Mate(id: "m1", number: 1, name: "triage", slot: 4, status: .running,
                 statusNote: "Reading 14 issues", workspace: 2, statusSince: now - 12 * min,
                 attention: .working, helperAsk: "wants to fetch a page"),
            Mate(id: "h1", number: 8, slot: 4, status: .ask, statusNote: "Checks the changelog",
                 workspace: 2, statusSince: now - 3 * min, parent: "m1", attention: .needsYou),
            Mate(id: "m4", number: 4, name: "release-notes", slot: 2, status: .waiting,
                 workspace: 1, statusSince: now - 18 * min, attention: .settled,
                 lastReply: "Drafted the v0.9 notes in docs/RELEASE.md.", settledSince: now - 15 * min),
            Mate(id: "m6", number: 6, name: "deps-bump", slot: 5, status: .waiting,
                 workspace: 2, statusSince: now - 40 * min, attention: .later,
                 laterUntil: now + 3 * 60 * min),
        ]
        b.mates = Dictionary(uniqueKeysWithValues: mates.map { ($0.id, $0) })
        b.approvals = [
            "a1": Approval(id: "a1", mateId: "m3", toolName: "Bash",
                           description: "Run the ttyld test suite",
                           inputPreview: "cargo test -p ttyld --all-features", createdAt: now - 2 * min),
            "a2": Approval(id: "a2", mateId: "h1", toolName: "WebFetch",
                           description: "Read the changelog",
                           inputPreview: "https://github.com/tokio-rs/axum/blob/main/CHANGELOG.md",
                           createdAt: now - 3 * min),
        ]
        b.usage = Usage(windows: [
            UsageWindow(kind: "five_hour", status: .allowed, used: 62, resetsAt: now + 140 * min),
        ])
        b.workspaces = [1: Workspace(n: 1, name: "ttyl"), 2: Workspace(n: 2, name: "site")]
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
        for e in extras { b.artifacts[e.ref.id] = extraView(e, at: now - 9 * min) }
        b.turns = [
            "m5": Turn(id: "y1", startedAt: now - 10 * min, entries: [
                TurnEntry(kind: .tool, text: "Read site/src/pages/pricing.astro", at: now - 10 * min),
                TurnEntry(kind: .tool, text: "Edit site/src/pages/pricing.astro", at: now - 9 * min),
                TurnEntry(kind: .tool, text: "Bash bun run build", at: now - 7 * min),
            ], endedAt: now - 6 * min - 48_000),
            "m2": Turn(id: "z1", startedAt: now - 4 * min, entries: [
                TurnEntry(kind: .tool, text: "Read App/Views/HomeView.swift", at: now - 4 * min),
                TurnEntry(kind: .text, text: "The inbox grouping moves into the home list.", at: now - 3 * min),
                TurnEntry(kind: .tool, text: "Edit App/Views/HomeView.swift", at: now - 2 * min),
                TurnEntry(kind: .tool, text: "Edit App/Theme.swift", at: now - min),
            ], draft: TurnDraft(kind: .text, text: "Now the review screen. It takes the asks in order and")),
        ]
        return b
    }

    // ---- an artifact with versions -------------------------------------------

    static let notes = ArtifactRef(id: "art1", title: "Release notes", kind: .doc, version: 1)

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

    static func artifactBytes(_ id: String, version n: Int) -> Data {
        if let from = restoredFrom["\(id) \(n)"] { return artifactBytes(id, version: from) }
        if let e = extras.first(where: { $0.ref.id == id }) { return Data(e.body.utf8) }
        let lines = [
            "- **iPhone app.** A queue home under the honeycomb, and asks you answer in one tap.",
            "- **Projects.** No cap on projects; ttyld picks the workspace numbers.",
            "- **Artifacts.** A mate publishes a file once and you see every version of it.",
            "- **Artifacts on the phone.** Cards in the conversation open the version they announce.",
            "- **Faster CI.** Only the jobs whose files changed run.",
        ]
        let body = n == 1
            ? "ttyl 0.9 is a big one. We rebuilt the iPhone app, lifted the limit on projects, and made CI faster.\n\n" + lines[0] + "\n" + lines[1] + "\n" + lines[4]
            : lines.prefix(min(n, lines.count)).joined(separator: "\n")
        return Data("# ttyl v0.9 (draft \(n))\n\n\(body)\n".utf8)
    }

    /// The release notes get a new version, the way the stream would say it.
    static func published(_ board: Board) -> Board {
        var b = board
        guard var view = b.artifacts[notes.id] else { return b }
        let at = now()
        view.latest += 1
        view.updatedAt = at
        view.versions.append(ArtifactVersion(
            n: view.latest, size: Int64(artifactBytes(notes.id, version: view.latest).count), createdAt: at))
        b.apply(StreamFrame(seq: nil, event: .message(artifactMessage(view.latest, at: at))))
        b.apply(StreamFrame(seq: nil, event: .artifact(view)))
        return b
    }

    /// The version each restored one copied, by "<id> <n>".
    static var restoredFrom: [String: Int] = [:]

    /// A restore, the way ttyld does it: version `n`'s bytes as the next
    /// version with "Restored v<n> as v<m>", unless they equal the latest's.
    static func restored(_ board: Board, _ id: String, version n: Int) -> Board {
        var b = board
        guard var view = b.artifacts[id], artifactBytes(id, version: n) != artifactBytes(id, version: view.latest)
        else { return b }
        let at = now()
        view.latest += 1
        view.updatedAt = at
        restoredFrom["\(id) \(view.latest)"] = n
        view.versions.append(ArtifactVersion(n: view.latest, size: Int64(artifactBytes(id, version: n).count), createdAt: at))
        let ref = ArtifactRef(id: id, title: view.title, kind: view.kind, version: view.latest)
        b.apply(StreamFrame(seq: nil, event: .message(Message(
            id: "rs-\(id)-\(view.latest)", mateId: view.mateId, role: .mate,
            text: "Restored v\(n) as v\(view.latest)", createdAt: at, artifact: ref))))
        b.apply(StreamFrame(seq: nil, event: .artifact(view)))
        return b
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
}
#endif
