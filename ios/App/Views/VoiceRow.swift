import SwiftUI
import TtylKit

/// The field's mic: starts a voice message (VoiceRow).
struct MicButton: View {
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "mic").font(.system(size: 18, weight: .medium))
                .foregroundStyle(Theme.text)
                .frame(width: 40, height: 40)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(t("Record a voice message"))
    }
}

/// Home's field while you record a voice message: discard, the live wave,
/// the time, send. The words it has heard so far show above, so you see
/// what goes before it goes. Send hands them to `send` once the phone has
/// finished them, the way typed text goes. A failure takes the row's place
/// with the reason, and Settings when a permission is off.
struct VoiceRow: View {
    let voice: VoiceRecorder
    /// The mate whose tint starts the wave: the project's lead. `nil` for a
    /// new mate, whose wave is ink.
    let lead: Mate?
    /// What send does, for VoiceOver.
    let sendLabel: String
    let send: (String) -> Void
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !heard.isEmpty {
                Text(verbatim: heard)
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.dim)
                    .lineLimit(3)
                    .truncationMode(.head)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 18)
                    .padding(.top, 12)
                    .transition(.opacity)
            }
            row
        }
        .animation(reduceMotion ? nil : Motion.settle, value: heard.isEmpty)
        .sensoryFeedback(trigger: voice.state) { old, new in
            switch (old, new) {
            case (.recording, .recording): return nil
            case (_, .recording): return .start
            case (_, .failed): return .error
            default: return nil
            }
        }
    }

    private var row: some View {
        HStack(spacing: 6) {
            Button(action: voice.cancel) {
                Image(systemName: "xmark").font(.system(size: 14, weight: .bold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 40, height: 40)
                    .background(Theme.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(failure == nil ? t("Discard recording") : t("Dismiss"))
            if let failure {
                reason(failure)
            } else {
                VoiceWaveView(colors: colors, listening: recording != nil, level: voice.level(at:))
                    .frame(maxWidth: .infinity)
                    .frame(height: 36)
                clock
                Button { voice.send(send) } label: {
                    Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                        .foregroundStyle(recording == nil ? Theme.faint : Theme.bg)
                        .frame(width: 40, height: 40)
                        .background(recording == nil ? Theme.raised : Theme.text, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(recording == nil)
                .accessibilityLabel(sendLabel)
            }
        }
        .padding(6)
        .frame(minHeight: 52)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(t("Recording a voice message"))
    }

    /// A red dot and the time while it records; a spinner while the phone
    /// finishes the words.
    @ViewBuilder private var clock: some View {
        if let since = recording {
            HStack(spacing: 6) {
                Circle().fill(Theme.error).frame(width: 7, height: 7)
                Text(since, style: .timer).monospacedDigit()
            }
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(Theme.text)
            .fixedSize()
        } else if case .transcribing = voice.state {
            ProgressView().controlSize(.small)
                .accessibilityLabel(t("Transcribing…"))
        }
    }

    private func reason(_ why: Voice.Failure) -> some View {
        HStack(spacing: 8) {
            Text(verbatim: Self.reason(why))
                .font(.system(size: 14))
                .foregroundStyle(Theme.text)
                .lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
            if why == .micDenied || why == .speechDenied, let settings = URL(string: UIApplication.openSettingsURLString) {
                Button(t("Settings")) { openURL(settings) }
                    .buttonStyle(ChipStyle())
            }
        }
        .padding(.leading, 4)
        .padding(.trailing, 6)
    }

    static func reason(_ why: Voice.Failure) -> String {
        switch why {
        case .micDenied: return t("Allow the microphone in Settings to send voice messages.")
        case .speechDenied: return t("Allow Speech Recognition in Settings to send voice messages.")
        case .unavailable: return t("Speech recognition isn’t available right now.")
        case .nothingHeard: return t("Didn’t catch that. Try again.")
        case .broken: return t("Recording stopped. Try again.")
        }
    }

    // ---- the state, as the row shows it ---------------------------------------

    private var recording: Date? {
        if case .recording(let since, _) = voice.state { return since }
        return nil
    }

    private var heard: String {
        switch voice.state {
        case .recording(_, let words), .transcribing(let words): return words
        case .idle, .asking, .failed: return ""
        }
    }

    private var failure: Voice.Failure? {
        if case .failed(let why) = voice.state { return why }
        return nil
    }

    /// A workspace's wave runs from its lead's tint on (`VoiceWave.stops`);
    /// a new mate's is ink, grey, ink.
    private var colors: [Color] {
        guard let lead else { return [Theme.text, Theme.dim, Theme.text] }
        return VoiceWave.stops(from: lead.slot).map(Theme.tint(slot:))
    }
}

/// The design system's VoiceWave: dots on a 3 pt grid where three strands
/// swell with the voice, each dot one of two neighbouring gradient stops by
/// the Bayer threshold at its place (TtylKit's `VoiceWave`). At most 30
/// frames a second; a still frame under Reduce Motion or Low Power Mode.
struct VoiceWaveView: View {
    let colors: [Color]
    /// Off once the microphone is: the strands settle on the middle line.
    var listening: Bool
    let level: (Date) -> Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Dots are filled in this many steps of opacity, one path per step and
    /// colour, rather than one fill per dot.
    private static let steps = 8

    var body: some View {
        let still = reduceMotion || ProcessInfo.processInfo.isLowPowerModeEnabled
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: still)) { ctx in
            let time = still ? 0.6 : ctx.date.timeIntervalSinceReferenceDate
            let loud = still ? 0.6 : listening ? level(ctx.date) : 0
            Canvas { g, size in
                let cell = VoiceWave.cell
                let columns = Int(size.width / cell), rows = Int(size.height / cell)
                let origin = CGPoint(x: (size.width - Double(columns) * cell) / 2,
                                     y: (size.height - Double(rows) * cell) / 2)
                var paths = Array(repeating: Array(repeating: Path(), count: Self.steps), count: colors.count)
                for d in VoiceWave.dots(columns: columns, rows: rows, time: time, level: loud, stops: colors.count) {
                    let r = 0.45 + d.strength * 0.95
                    let x = origin.x + (Double(d.column) + 0.5) * cell, y = origin.y + (Double(d.row) + 0.5) * cell
                    let step = min(Self.steps - 1, Int(d.strength * Double(Self.steps)))
                    paths[d.stop][step].addEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
                }
                for (stop, byStep) in paths.enumerated() {
                    for (step, path) in byStep.enumerated() where !path.isEmpty {
                        let strength = (Double(step) + 0.5) / Double(Self.steps)
                        g.fill(path, with: .color(colors[stop].opacity(min(1, 0.25 + strength))))
                    }
                }
            }
        }
        .accessibilityHidden(true)
    }
}
