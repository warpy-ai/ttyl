import SwiftUI
import UIKit
import TtylKit

// A mate's turn, as the Mac shows it (app/src/components/TurnSteps.tsx): the
// words it wrote between tools stay in the open, and each run of steps
// between them is one quiet row ("Ran 3 commands ›") that opens the steps in
// a sheet. While the turn runs, its last row is worded as still going with
// the latest step under it, and the words it's writing now stream at the
// end; when it last said what it is doing, that line is its live line, a
// caret before it (canvas I2). A finished turn folds to "Worked for" above
// its reply.
//
// Everything here comes from the session and is untrusted: steps, commands
// and output are plain text; the mate's own words go through MarkdownView
// like any reply.

struct TurnSteps: View {
    let turn: Turn
    /// The same turn live: whether it writes, and its words.
    let live: LiveTurn
    /// Opens a run of steps. The sheet hangs on the screen, not on this
    /// row, which can scroll out of the list.
    var onOpen: (StepGroup) -> Void
    @State private var open = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if turn.isRunning || open {
            let writing = live.writing
            let going = turn.liveGroup(writing: writing == .text)?.id
            let segments = turn.segments
            // The words it said last, while it runs and writes nothing yet: its live line.
            let liveText = turn.isRunning && writing == nil ? segments.count - 1 : nil
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(segments.enumerated()), id: \.offset) { i, segment in
                    switch segment {
                    case .text(let e) where i == liveText:
                        LiveLine(text: e.text)
                            .transition(Motion.slide(.bottom, reduce: reduceMotion))
                    case .text(let e):
                        MarkdownView(e.text, size: Theme.Step.sub.size).foregroundStyle(Theme.dim)
                            .transition(Motion.slide(.bottom, reduce: reduceMotion))
                    case .group(let g):
                        StepGroupRow(group: g, live: g.id == going) { onOpen(g) }
                            .transition(Motion.slide(.bottom, reduce: reduceMotion))
                    }
                }
                if turn.isRunning, segments.isEmpty, writing == nil {
                    LiveLine(text: t("Working…"))
                }
                if writing != nil { LiveWords(live: live) }
                if !turn.isRunning {
                    Button(t("Hide the steps")) { withAnimation(reduceMotion ? nil : Motion.settle) { open = false } }
                        .font(.step(.cap))
                        .foregroundStyle(Theme.faint)
                        .buttonStyle(.plain)
                }
            }
            .animation(reduceMotion ? nil : Motion.settle, value: turn.entries.count)
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            Button {
                withAnimation(reduceMotion ? nil : Motion.settle) { open = true }
            } label: {
                HStack(spacing: 4) {
                    Text(t("Worked for {time} · {n} steps", [
                        "time": Theme.duration((turn.endedAt ?? turn.startedAt) - turn.startedAt),
                        "n": turn.steps,
                    ]))
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold))
                }
                .font(.step(.cap))
                .foregroundStyle(Theme.faint)
                .frame(minHeight: 32)
            }
            .buttonStyle(.plain)
        }
    }
}

/// The words a mate is writing, set as the reply they become. On its own,
/// so each new word redraws this and nothing around it.
private struct LiveWords: View {
    let live: LiveTurn

    var body: some View {
        if live.writing == .thinking {
            Text(verbatim: live.thought).italic().lineLimit(2)
                .font(.step(.sub)).foregroundStyle(Theme.faint)
        } else {
            ChatBlocks(blocks: live.draft.blocks, caret: true)
        }
    }
}

/// What a working mate is doing now: a caret, then its words, dim.
struct LiveLine: View {
    let text: String

    var body: some View {
        HStack(spacing: 10) {
            RoundedRectangle(cornerRadius: 2).fill(Theme.text).frame(width: 10, height: 18)
                .accessibilityHidden(true)
            Text(verbatim: text).type(.sub).foregroundStyle(Theme.dim)
        }
        .padding(.top, 8)
    }
}

/// A run of steps as one quiet row: its summary and a chevron, and while
/// the turn is in it, the latest step under it.
private struct StepGroupRow: View {
    let group: StepGroup
    let live: Bool
    var onOpen: () -> Void

    var body: some View {
        let summary = StepSummary(group.steps, live: live)
        let latest = live ? group.steps.last { $0.kind != .thinking } : nil
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(verbatim: summary.line(.app))
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold))
                }
                .font(.step(.chip))
                .foregroundStyle(summary.failed > 0 ? Theme.errorText : Theme.dim)
                if let latest {
                    Text(verbatim: latest.title)
                        .font(.step(.sub))
                        .foregroundStyle(latest.kind == .error ? Theme.errorText : Theme.faint)
                        .lineLimit(1)
                }
            }
            .frame(minHeight: 36, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(t("Shows each step"))
    }
}

/// A run of steps, one row each: a mark per kind on a thin line, and a
/// chevron that opens the row in place, a command onto what it ran and what
/// it printed.
struct StepsSheet: View {
    let group: StepGroup
    /// The turn is still in this run: its summary says so.
    let live: Bool
    /// The turn still runs, so a step that hasn't ended may still be going.
    let running: Bool
    /// The rows opened, by place: steps only join at the end.
    @State private var open: Set<Int> = []
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 0) {
            Text(verbatim: StepSummary(group.steps, live: live).line(.app))
                .font(.step(.nav))
                .multilineTextAlignment(.center)
                .padding(.horizontal, Theme.Space.s5)
                .padding(.top, Theme.Space.s6)
                .padding(.bottom, Theme.Space.s4)
                .accessibilityAddTraits(.isHeader)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(group.steps.enumerated()), id: \.offset) { i, step in
                        StepRow(step: step, running: running, last: i == group.steps.count - 1,
                                open: Binding(get: { open.contains(i) }, set: { on in
                                    withAnimation(reduceMotion ? nil : Motion.settle) {
                                        if on { open.insert(i) } else { open.remove(i) }
                                    }
                                }))
                    }
                }
                .padding(.horizontal, Theme.Space.s5)
                .padding(.bottom, Theme.Space.s6)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.bg)
    }
}

private struct StepRow: View {
    let step: TurnEntry
    let running: Bool
    let last: Bool
    @Binding var open: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let mark: CGFloat = 28

    var body: some View {
        let outcome = step.outcome == .running && !running ? nil : step.outcome
        HStack(alignment: .top, spacing: Theme.Space.s3) {
            StepMark(step: step, failed: outcome.isFailed)
            VStack(alignment: .leading, spacing: Theme.Space.s2) {
                Button { open.toggle() } label: {
                    HStack(spacing: Theme.Space.s2) {
                        title.frame(maxWidth: .infinity, alignment: .leading)
                        if outcome == .running {
                            ProgressView().controlSize(.mini)
                        }
                        Image(systemName: "chevron.right")
                            .font(.step(.section))
                            .foregroundStyle(Theme.faint)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    .frame(minHeight: Self.mark)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(open ? t("Folds the step") : t("Shows the whole step"))
                if open {
                    detail(outcome)
                        .transition(Motion.slide(.top, reduce: reduceMotion))
                }
            }
        }
        .padding(.bottom, last ? 0 : Theme.Space.s4)
        .background(alignment: .topLeading) {
            // The line down to the next step's mark.
            if !last {
                Rectangle().fill(Theme.line)
                    .frame(width: 1)
                    .padding(.top, Self.mark + 3)
                    .padding(.bottom, 3)
                    .padding(.leading, Self.mark / 2)
            }
        }
    }

    /// One line folded; a command's or a thought's whole text open.
    @ViewBuilder
    private var title: some View {
        let shown = open && !step.isCommand ? step.text : step.title
        switch step.kind {
        case .thinking:
            Text(verbatim: shown).italic()
                .font(.step(.sub))
                .foregroundStyle(Theme.dim)
                .lineLimit(open ? nil : 2)
                .multilineTextAlignment(.leading)
        default:
            Text(verbatim: shown)
                .font(.step(.sub))
                .foregroundStyle(step.kind == .error ? Theme.errorText : Theme.text)
                .lineLimit(open ? nil : 1)
                .multilineTextAlignment(.leading)
        }
    }

    @ViewBuilder
    private func detail(_ outcome: StepOutcome?) -> some View {
        if step.isCommand {
            VStack(alignment: .leading, spacing: Theme.Space.s2) {
                OutputPanel(label: t("Command"), text: step.input ?? step.title, copyLabel: t("Copy the command"))
                if let output = step.output, !output.isEmpty {
                    OutputPanel(label: t("Output"), text: output, copyLabel: t("Copy the output"))
                } else if outcome == .running {
                    Text(t("Running…"))
                        .font(.step(.sub))
                        .foregroundStyle(Theme.faint)
                }
                if case .failed(let code) = outcome {
                    Text(code.map { t("Exited with code {n}", ["n": $0]) } ?? t("Failed"))
                        .font(.step(.chip))
                        .foregroundStyle(Theme.errorText)
                }
            }
        }
    }
}

/// A step's mark on the line: >_ for a command, a pencil for an edit, a
/// wrench for any other tool.
private struct StepMark: View {
    let step: TurnEntry
    let failed: Bool

    var body: some View {
        glyph
            .font(.step(.section))
            .foregroundStyle(failed ? Theme.errorText : Theme.dim)
            .frame(width: 28, height: 28)
            .background(Theme.surface, in: Circle())
            .overlay(Circle().stroke(Theme.edge))
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var glyph: some View {
        switch step.kind {
        case .thinking: Image(systemName: "lightbulb")
        case .error: Image(systemName: "exclamationmark")
        default:
            switch step.stepKind {
            case .run: Text(verbatim: ">_").font(.step(.code))
            case .edit: Image(systemName: "pencil")
            default: Image(systemName: "wrench")
            }
        }
    }
}

/// A command or what it printed: mono text in a rounded panel, with copy.
private struct OutputPanel: View {
    let label: String
    let text: String
    let copyLabel: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(verbatim: label)
                    .font(.step(.section))
                    .foregroundStyle(Theme.faint)
                Spacer()
                Button {
                    UIPasteboard.general.string = text
                    copied = true
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(1.5))
                        copied = false
                    }
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .font(.step(.cap))
                        .foregroundStyle(copied ? Theme.ok : Theme.dim)
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 36, height: 30)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(copyLabel)
            }
            .padding(.leading, Theme.Space.s3)
            Text(verbatim: text)
                .font(.step(.code))
                .foregroundStyle(Theme.text)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Theme.Space.s3)
                .padding(.bottom, Theme.Space.s3)
        }
        .background(Theme.deep, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous).stroke(Theme.line))
    }
}

private extension Optional where Wrapped == StepOutcome {
    var isFailed: Bool {
        if case .failed? = self { return true }
        return false
    }
}

extension StepWords {
    /// The Mac's summary words (app/src/lib/steps.ts), in the phone's language.
    static let app = StepWords(
        phrase: { kind, n, live in
            let one = n == 1
            switch kind {
            case .run:
                return live ? (one ? t("Running 1 command") : t("Running {n} commands", ["n": n]))
                    : (one ? t("Ran 1 command") : t("Ran {n} commands", ["n": n]))
            case .read:
                return live ? (one ? t("Reading 1 file") : t("Reading {n} files", ["n": n]))
                    : (one ? t("Read 1 file") : t("Read {n} files", ["n": n]))
            case .edit:
                return live ? (one ? t("Editing 1 file") : t("Editing {n} files", ["n": n]))
                    : (one ? t("Edited 1 file") : t("Edited {n} files", ["n": n]))
            case .search:
                return live ? (one ? t("Running 1 search") : t("Running {n} searches", ["n": n]))
                    : (one ? t("Searched once") : t("Searched {n} times", ["n": n]))
            case .fetch:
                return live ? (one ? t("Fetching 1 page") : t("Fetching {n} pages", ["n": n]))
                    : (one ? t("Fetched 1 page") : t("Fetched {n} pages", ["n": n]))
            case .agent:
                return live ? (one ? t("Running 1 agent") : t("Running {n} agents", ["n": n]))
                    : (one ? t("Ran 1 agent") : t("Ran {n} agents", ["n": n]))
            case .step:
                return one ? t("1 step") : t("{n} steps", ["n": n])
            }
        },
        thinking: { $0 ? t("Thinking") : t("Thought") },
        more: { $0 == 1 ? t("and 1 more") : t("and {n} more", ["n": $0]) },
        failed: { $0 == 1 ? t("1 failed") : t("{n} failed", ["n": $0]) })
}
