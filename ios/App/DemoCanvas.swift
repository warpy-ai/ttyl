#if DEBUG
import TtylKit
import UIKit

/// `-demo -demoCanvas`: the made-up Mac as the iPhone canvas draws it
/// (I1 to I3). Three pinned projects with their mates' updates, two more
/// under All, ttyl's Captain chat with an ask, its mates in every state
/// (Claude, Codex and Gemini), eng's chat mid-turn on its PR and twelve
/// artifacts. `-demoCaptain 1` starts in project 1's Captain chat (I2,
/// frame 1); `-demoOpen eng` in eng's chat (frame 3). `-demoMates 40`
/// gives ttyl forty mates, for a crew too big for the screen (I4).
extension Demo {
    static var canvas: Bool { ProcessInfo.processInfo.arguments.contains("-demoCanvas") }

    /// `-demoCaptain <n>`: start in project `n`'s Captain chat.
    static var opensCaptain: Int? {
        let n = UserDefaults.standard.integer(forKey: "demoCaptain")
        return n > 0 ? n : nil
    }

    /// The projects pinned on home.
    static let canvasPins = "1,2,3"

    /// `-demoUnfold 1`: home opens with project 1's updates all shown (I1's
    /// second phone).
    static var canvasUnfolded: Set<Int> { Set(Pins.parse(UserDefaults.standard.string(forKey: "demoUnfold") ?? "")) }

    /// `-demoSearch crew`: home opens searching for "crew".
    static var canvasSearch: String? { UserDefaults.standard.string(forKey: "demoSearch") }

    /// `-demoNewProject`: home opens with New project tapped.
    static var canvasNewProject: Bool { ProcessInfo.processInfo.arguments.contains("-demoNewProject") }

    private static let folders = [1: "ttyl", 2: "lerio_front", 3: "2u", 4: "vcai", 5: "datastudy"]

    static func canvasBoard() -> Board {
        let now = now()
        let min: Int64 = 60_000, hour = 60 * min, day = 24 * hour
        var b = Board()
        b.host = "studio-mac"
        b.hostCaps = ["mate-tasks"]
        func mate(_ id: String, _ number: Int, _ name: String, slot: Int, _ status: MateStatus, _ att: Attention,
                  ws: Int, model: String, ago: Int64, note: String? = nil, reply: String? = nil) -> Mate {
            Mate(id: id, number: number, name: name, slot: slot, status: status, statusNote: note, workspace: ws,
                 model: model, statusSince: now - ago, attention: att, lastReply: reply)
        }
        let mates = [
            // ttyl: the Captain stands in for c0, the lead.
            mate("c0", 1, "lead", slot: 0, .waiting, .settled, ws: 1, model: "opus", ago: 6 * day),
            mate("pm", 2, "pm", slot: 7, .waiting, .settled, ws: 1, model: "opus", ago: 44 * min,
                 reply: "Split #912 into lanes and hold"),
            mate("eng", 3, "eng", slot: 5, .running, .working, ws: 1, model: "codex", ago: 2 * min,
                 note: "Opened PR #962: Lanes hold on stale board"),
            mate("eng2", 4, "eng-2", slot: 3, .waiting, .settled, ws: 1, model: "opus", ago: 52 * min,
                 reply: "Rebased feat/912 on main"),
            mate("review", 5, "review", slot: 4, .ask, .needsYou, ws: 1, model: "gemini", ago: 9 * min),
            mate("qa", 6, "qa", slot: 6, .running, .working, ws: 1, model: "opus", ago: 31 * min,
                 note: "Ran the crew suite, 214 passed"),
            // lerio_front
            mate("spec", 7, "spec", slot: 7, .waiting, .settled, ws: 2, model: "opus", ago: hour,
                 reply: "Wrote the onboarding spec, 3 open questions"),
            mate("shop", 8, "shop", slot: 3, .waiting, .settled, ws: 2, model: "codex", ago: 2 * hour,
                 reply: "Moved checkout to the new store"),
            // 2u
            mate("deploy", 9, "deploy", slot: 5, .error, .needsYou, ws: 3, model: "opus", ago: 3 * day,
                 note: "Stuck: the staging token expired"),
            mate("infra", 10, "infra", slot: 1, .waiting, .settled, ws: 3, model: "codex", ago: 3 * day + hour,
                 reply: "Pinned the Node version"),
            mate("env", 11, "env", slot: 2, .waiting, .settled, ws: 3, model: "opus", ago: 4 * day,
                 reply: "Added the staging environment"),
            // All
            mate("vc", 12, "vc", slot: 7, .waiting, .settled, ws: 4, model: "opus", ago: 5 * day,
                 reply: "Tagged v0.3"),
            mate("ds", 13, "ds", slot: 3, .waiting, .settled, ws: 5, model: "codex", ago: 36 * day,
                 reply: "Plotted the cohort table"),
        ]
        b.mates = Dictionary(uniqueKeysWithValues: mates.map { ($0.id, $0) })
        b.mates["eng"]?.prs = [PrLink(repo: "warpy-ai/ttyl", number: 962, url: "https://github.com/warpy-ai/ttyl/pull/962",
                                      state: .open, title: "Lanes hold on stale board")]
        b.approvals = [
            "k1": Approval(id: "k1", mateId: "review", toolName: "Bash",
                           description: "Merge #958 or wait for CI?",
                           inputPreview: "gh pr merge 958 --squash", createdAt: now - 9 * min, folder: "~/code/ttyl"),
        ]
        b.workspaces = Dictionary(uniqueKeysWithValues: folders.map { n, name in
            (n, Workspace(n: n, name: name, folder: "/Users/you/code/\(name)", crew: n == 1, retiredLead: n == 1 ? "c0" : nil,
                          mateTasks: 1, worktrees: true))
        })
        b.usage = Usage(windows: [UsageWindow(kind: "five_hour", status: .allowed, used: 62, resetsAt: now + 140 * min)])
        b.load(captain: CaptainChat(workspace: 1, messages: captainLines(now: now)))
        // eng's chat (I2, frame 3): its reply with the suite's run, then the PR body under way.
        b.messages["eng"] = [
            Message(id: "ce1", mateId: "eng", role: .mate, text: """
            Holding a stage now waits for the board to answer, so Hold can't fire twice.

            ```
            $ bun test src/Crew
            ✓ 48 passed 1.9s
            ```
            """, createdAt: now - 3 * min),
        ]
        b.turns["eng"] = Turn(id: "ct1", startedAt: now - 2 * min, entries: [
            TurnEntry(kind: .text, text: "Writing the PR body", at: now - min),
        ])
        if let n = mateCount { resize(&b, to: n, now: now) }
        return b
    }

    /// `-demoAttach sheet|compose|sent`: the Captain chat as I5's frames
    /// have it: the `+` sheet open, three attachments in the tray with a
    /// question typed, or that question sent with them. `photos` opens the
    /// sheet on the simulator's own library.
    static var canvasAttach: String? { UserDefaults.standard.string(forKey: "demoAttach") }

    /// `-demoCrew` opens project 1's Captain on its crew's comb (I4, frame
    /// 2); `-demoCrew eng` with eng's card open (frame 3).
    static var canvasCrew: String? {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-demoCrew") else { return nil }
        let next = args.indices.contains(i + 1) ? args[i + 1] : ""
        return next.hasPrefix("-") ? "" : next
    }

    /// `-demoPinch`: the Captain chat held mid-pinch (I4, frame 1).
    static var canvasPinch: Bool { ProcessInfo.processInfo.arguments.contains("-demoPinch") }

    /// What `-demoAttach compose` has typed.
    static var canvasDraft: String? {
        canvasAttach == "compose" ? "Why does the app crash on wake? Log and screen attached" : nil
    }

    /// The three things I5 attaches: a screenshot, a log and the launch plan.
    private static let sent = [
        Attachment(name: "shot.png", path: "/tmp/ttyl-demo/shot.png", kind: .image, size: 182_000),
        Attachment(name: "crash.log", path: "/tmp/ttyl-demo/crash.log", kind: .file, size: 48_000),
        Attachment(name: "Launch plan", path: "", kind: .file, size: 0, artifact: "ca3"),
    ]

    /// The log I5 sends, as the file viewer opens it from the reply's chip.
    static let crashLog = (1...240).map { n -> String in
        switch n {
        case 212: return "08:41:07.912 wake: socket reopening"
        case 213: return "08:41:07.913 keychain: locked, waiting for first unlock"
        case 214: return "08:41:07.914 fatal: token read before unlock (errSecInteractionNotAllowed)"
        default: return "08:41:\(String(format: "%06.3f", Double(n) * 0.031)) heartbeat ok"
        }
    }.joined(separator: "\n")

    @MainActor static func fillTray(_ tray: Attachments, project n: Int) {
        guard tray.isEmpty else { return }
        tray.add(saved: sent[0], thumb: screenshot)
        tray.add(saved: sent[1])
        tray.add(saved: sent[2])
    }

    private static func hex(_ v: Int) -> UIColor {
        UIColor(red: CGFloat(v >> 16 & 0xFF) / 255, green: CGFloat(v >> 8 & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
    }

    /// The made-up screenshot: the canvas's grey-blue page with a title bar,
    /// a line and a block.
    static let screenshot: UIImage = {
        let side: CGFloat = 88
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { ctx in
            let c = ctx.cgContext
            let colors = [hex(0x2B3A4A).cgColor, hex(0x1A222C).cgColor] as CFArray
            if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
                c.drawLinearGradient(g, start: .zero, end: CGPoint(x: side, y: side), options: [])
            }
            func bar(_ r: CGRect, _ radius: CGFloat, _ rgb: Int) {
                hex(rgb).setFill()
                UIBezierPath(roundedRect: r, cornerRadius: radius).fill()
            }
            bar(CGRect(x: 10, y: 12, width: side - 20, height: 8), 3, 0x4A5B6D)
            bar(CGRect(x: 10, y: 28, width: 46, height: 6), 3, 0x3A4A5B)
            bar(CGRect(x: 10, y: 42, width: side - 28, height: 30), 6, 0x22303D)
        }
    }()

    static func captainLines(now: Int64) -> [CaptainLine] {
        let at = now - 3 * 60_000
        switch canvasAttach {
        case "compose":
            return [
                CaptainLine(id: "cl1", role: "router", text: "The launch build is tagged Friday. Two things are open: what we offer creators, and whether Windows ships as a preview.", createdAt: at),
                CaptainLine(id: "cl2", role: "owner", text: "Looks good", createdAt: at + 2_000),
            ]
        case "sent":
            return [
                CaptainLine(id: "cl1", role: "owner", text: "Why does the app crash on wake? Log and screen attached", createdAt: at, attachments: sent),
                CaptainLine(id: "cl2", role: "router", text: "The log shows the socket reopening before the keychain unlocks. I gave it to eng.", createdAt: at + 2_000,
                            refs: [.mate(id: "eng", name: "eng"),
                                   .file(name: "crash.log", path: sent[1].path, message: "cl1", index: 1, line: 214)]),
            ]
        default: break
        }
        return [
            CaptainLine(id: "cl1", role: "owner", text: "What is everyone on?", createdAt: at),
            CaptainLine(id: "cl2", role: "router", text: "Two mates are working, one is waiting on you.", createdAt: at + 2_000),
            // eng's lane of #912, the run its PR #962 is for.
            CaptainLine(id: "cl3", role: "router", text: "PR #962, lanes hold", createdAt: at + 3_000, kind: .task,
                        run: "r_912", runTag: "#912", state: "running", mateId: "eng"),
            CaptainLine(id: "cl4", role: "router", text: "Crew suite, 214 of 260", createdAt: at + 3_000, kind: .task,
                        run: "r_960", runTag: "#960", state: "running", mateId: "qa"),
            CaptainLine(id: "cl5", role: "router", text: "Review #958", createdAt: at + 3_000, kind: .task,
                        run: "r_958", runTag: "#958", state: "blocked", mateId: "review"),
            CaptainLine(id: "cl6", role: "router", text: "Merge #958 now, or wait for the CI rerun?", createdAt: at + 4_000,
                        kind: .ask, fromLabel: "review", mateId: "review", options: ["Merge", "Wait for CI"]),
        ]
    }

    /// eng's PR #962 as GitHub has it: three files, +84 −21.
    static func canvasPull(repo: String, number: Int) -> PullDetail? {
        guard canvas, number == 962 else { return nil }
        let files = [("app/src/lib/board.ts", 52, 14), ("app/src/components/Lanes.tsx", 27, 7), ("app/src/lib/board.test.ts", 5, 0)]
        return PullDetail(repo: repo, number: number, url: "https://github.com/\(repo)/pull/\(number)",
                          title: "Lanes hold on stale board", state: .open, additions: 84, deletions: 21, changedFiles: 3,
                          files: files.map { PullFile(path: $0.0, status: "modified", additions: $0.1, deletions: $0.2) })
    }

    /// What the Captain says back in the demo.
    static func captainReply(to text: String, n: Int, now: Int64) -> CaptainLine {
        CaptainLine(id: "cr\(now)", role: "router", text: "On it: eng takes it after #962.", createdAt: now + 1)
    }

    /// Project `n`'s artifacts, newest first.
    static func canvasArtifacts(_ n: Int) -> [ArtifactView] {
        guard n == 1 else { return [] }
        let now = now()
        let hour: Int64 = 3_600_000
        let list: [(String, String, ArtifactKind, String, Int64)] = [
            ("ca1", "Crew steering spec", .doc, "pm", 2 * hour),
            ("ca2", "Lanes hold, before and after", .image, "eng", 3 * hour),
            ("ca3", "Launch plan", .doc, "c0", 26 * hour),
            ("ca4", "Board API notes", .doc, "eng", 30 * hour),
            ("ca5", "Crew suite timings", .table, "qa", 34 * hour),
            ("ca6", "Hold button states", .image, "eng2", 40 * hour),
            ("ca7", "Review checklist", .doc, "review", 48 * hour),
            ("ca8", "Stage map", .diagram, "c0", 52 * hour),
            ("ca9", "Release script", .code, "eng", 60 * hour),
            ("ca10", "Flaky tests", .table, "qa", 70 * hour),
            ("ca11", "Onboarding copy", .doc, "pm", 80 * hour),
            ("ca12", "Lanes preview", .page, "eng2", 90 * hour),
        ]
        return list.map { id, title, kind, mate, ago in
            ArtifactView(id: id, mateId: mate, workspaceId: 1, title: title, kind: kind, name: "\(id).md", latest: 3,
                         createdAt: now - ago - hour, updatedAt: now - ago,
                         versions: (1...3).map { ArtifactVersion(n: $0, size: 900, createdAt: now - ago - Int64(3 - $0) * 600_000) })
        }
    }

    /// `-demoProject <n>`: start on project n's screen, pushed from its
    /// Captain chat as the app opens it.
    static var canvasPath: [Route]? {
        let n = UserDefaults.standard.integer(forKey: "demoProject")
        return n > 0 ? [.captain(n), .project(n)] : nil
    }

    /// `-demoArtifact <id>` with `-demoProject`: that artifact opens full
    /// screen over the project, once.
    static func takeCanvasArtifact() -> String? {
        defer { artifactTaken = true }
        return artifactTaken ? nil : UserDefaults.standard.string(forKey: "demoArtifact")
    }

    private static var artifactTaken = false

    /// `-demoProjectScrolled` with `-demoProject`: the screen scrolled until
    /// its mates sit under the bar, the title folded into it.
    static var canvasScrolled: Bool { ProcessInfo.processInfo.arguments.contains("-demoProjectScrolled") }

    /// `-demoArtifactAsk` with `-demoArtifact`: then "Ask about this".
    static var canvasAsk: Bool { ProcessInfo.processInfo.arguments.contains("-demoArtifactAsk") }

    /// Where `-demoProjectScrolled` scrolls the project screen to.
    static let foldMark = "demo-fold"

    static let canvasBodies = [
        "ca1": """
        # Crew steering

        A mate's wheel sets its model, effort and how far it may go on its own. The crew's bounds keep every wheel inside the same ring.

        ## What the Captain may change

        Inside the bounds the Captain turns a wheel and says so. Outside them it asks you.
        """,
    ]
}
#endif
