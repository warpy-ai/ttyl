import SwiftUI
import TtylKit

// What a mate did during a turn, as on the Mac (docs/DESIGN.md, "Live
// turns"): each tool it ran as one quiet line, the text it wrote between
// them, its thinking in italics, and, while the turn runs, the words it is
// writing right now. A running turn shows its latest steps with the newest
// one shimmering; a finished one folds into a "Worked for" line.
//
// Everything here comes from the session and is plain text.

struct TurnSteps: View {
    let turn: Turn
    /// Steps a live turn shows before folding the earlier ones.
    static let liveSteps = 6
    @State private var open = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if turn.running {
            live
        } else if !turn.entries.isEmpty {
            finished
        }
    }

    private var live: some View {
        let shown = Array(turn.entries.suffix(Self.liveSteps))
        let hidden = turn.entries.count - shown.count
        let current = turn.currentStep
        return VStack(alignment: .leading, spacing: 7) {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                let ms = Int64(ctx.date.timeIntervalSince1970 * 1000) - turn.startedAt
                HStack(spacing: 7) {
                    ProgressView().controlSize(.mini).tint(Theme.running)
                    Text(t("Working · {time}", ["time": Turn.duration(ms: ms)]))
                }
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(Theme.running)
            }
            if hidden > 0 {
                Text(hidden == 1 ? t("1 earlier step") : t("{n} earlier steps", ["n": hidden]))
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.faint)
                    .padding(.leading, 24)
            }
            VStack(alignment: .leading, spacing: 9) {
                ForEach(shown, id: \.key) { e in
                    StepRow(entry: e, current: e == current && turn.draft == nil)
                        .transition(.asymmetric(insertion: .move(edge: .bottom).combined(with: .opacity), removal: .opacity))
                }
            }
            .background(alignment: .leading) { TimelineLine() }
            if let d = turn.draft, !d.text.isEmpty {
                Text(String(d.text.suffix(900)))
                    .font(.system(size: 15))
                    .italic(d.kind == .thinking)
                    .foregroundStyle(d.kind == .thinking ? Theme.faint : Theme.dim)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(.opacity)
            }
        }
        .padding(.leading, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(Motion.pick(Motion.bouncy, reduce: reduceMotion), value: turn.entries.count)
        .accessibilityElement(children: .combine)
    }

    private var finished: some View {
        let ms = (turn.endedAt ?? turn.startedAt) - turn.startedAt
        let steps = turn.entries.filter { $0.kind == .tool }.count
        return VStack(alignment: .leading, spacing: 7) {
            Button {
                withAnimation(Motion.pick(Motion.smooth, reduce: reduceMotion)) { open.toggle() }
                Haptic.tap()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .bold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                    Text(steps == 1
                         ? t("Worked for {time} · 1 step", ["time": Turn.duration(ms: ms)])
                         : t("Worked for {time} · {n} steps", ["time": Turn.duration(ms: ms), "n": steps]))
                }
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(Theme.faint)
                .frame(minHeight: 28)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(turn.entries, id: \.key) { e in StepRow(entry: e) }
                }
                .background(alignment: .leading) { TimelineLine() }
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One step: a dot on the timeline, then the tool's name and the rest of its line.
struct StepRow: View {
    let entry: TurnEntry
    var current = false

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            // A dot on the turn's timeline: green once done, blue and
            // glowing for the one running now.
            Circle()
                .fill(dotColor)
                .frame(width: 10, height: 10)
                .shadow(color: current ? Theme.running : .clear, radius: 5)
                .overlay(Circle().stroke(Theme.bg, lineWidth: 3).padding(-3))
                .padding(.top, 5)
                .frame(width: 12)
            line
                .lineLimit(entry.kind == .tool ? 2 : 4)
                .shimmer(current)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var dotColor: Color {
        switch entry.kind {
        case .error: return Theme.error
        case .tool: return current ? Theme.running : Theme.ok
        default: return Theme.faint
        }
    }

    @ViewBuilder
    private var line: some View {
        switch entry.kind {
        case .tool:
            let name = entry.tool.name, rest = entry.tool.rest
            (Text(name).foregroundStyle(Theme.text).fontWeight(.semibold)
                + Text(verbatim: rest.isEmpty ? "" : " " + rest).foregroundStyle(Theme.dim))
                .font(Theme.mono(12.5))
        case .text:
            Text(entry.text).font(.system(size: 13.5)).foregroundStyle(Theme.dim)
        case .thinking:
            Text(entry.text).font(.system(size: 13.5)).italic().foregroundStyle(Theme.faint)
        case .error:
            Text(entry.text).font(.system(size: 13.5)).foregroundStyle(Theme.errorText)
        }
    }

}

/// The thin line the step dots sit on.
struct TimelineLine: View {
    var body: some View {
        LinearGradient(colors: [Theme.ok.opacity(0.45), Theme.running.opacity(0.45)],
                       startPoint: .top, endPoint: .bottom)
            .frame(width: 2)
            .padding(.vertical, 8)
            .padding(.leading, 5)
    }
}

extension TurnEntry {
    /// The same key the Mac dedupes steps by.
    var key: String { "\(at)|\(kind.rawValue)|\(text)" }
}
