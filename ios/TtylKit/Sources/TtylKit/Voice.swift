import Foundation

/// A voice message from home's field. The phone records it, turns it into
/// text itself (the app's Speech glue, App/Views/VoiceRecorder.swift) and
/// sends the words the way typed ones go. Everything the recorder does
/// follows from one state; events that come too late for it (a transcript
/// after you discarded the recording, a permission answer after you left)
/// change nothing.
public enum Voice {
    /// Why a recording ended without words to send.
    public enum Failure: Equatable, Sendable {
        /// The phone may not use the microphone.
        case micDenied
        /// The phone may not use speech recognition.
        case speechDenied
        /// No speech recognition for the app's language right now.
        case unavailable
        /// The recording held no words.
        case nothingHeard
        /// The microphone or the recognizer stopped partway.
        case broken
    }

    public enum State: Equatable, Sendable {
        /// The transcript so far: `text` as shown and sent, plus how many of
        /// its trailing words still belong to the segment the recognizer is
        /// growing. A later result replaces just that trailing part, so a
        /// word revision or added punctuation never duplicates the words
        /// committed by an earlier, now-closed segment.
        public struct Transcript: Equatable, Sendable, ExpressibleByStringLiteral {
            public let text: String
            let openWords: Int

            public init(text: String, openWords: Int? = nil) {
                self.text = text
                self.openWords = openWords ?? (text.isEmpty ? 0 : text.split(separator: " ").count)
            }

            public init(stringLiteral value: String) {
                self.init(text: value)
            }

            public static func == (lhs: Self, rhs: Self) -> Bool { lhs.text == rhs.text }
        }

        case idle
        /// The microphone and speech permissions, then the microphone starting.
        case asking
        /// Recording since `since`; `heard` is the transcript so far.
        case recording(since: Date, heard: Transcript)
        /// The microphone is off and the recognizer finishes the transcript.
        case transcribing(heard: Transcript)
        case failed(Failure)
    }

    public enum Event: Equatable, Sendable {
        /// The mic button.
        case record
        /// Both permissions granted and the microphone running.
        case started(at: Date)
        /// A permission refused, or no recognizer or microphone to start.
        case refused(Failure)
        /// The transcript so far. `startsNew` is true when the recognizer
        /// just committed the previous utterance, so `String` opens a fresh
        /// segment rather than growing the one before it.
        case heard(String, startsNew: Bool)
        /// The send button.
        case send
        /// The recognizer's final transcript; `nil` when it ended without one.
        case done(String?)
        /// The microphone or the recognizer failed.
        case broke
        /// The discard button, or dismissing a failure.
        case cancel
    }
}

public extension Voice.State {
    /// Moves on with `event`. Answers with the words to send once a
    /// recording you sent is transcribed, and with `nil` otherwise.
    @discardableResult
    mutating func apply(_ event: Voice.Event) -> String? {
        switch (self, event) {
        case (.idle, .record), (.failed, .record):
            self = .asking
        case (.asking, .started(let at)):
            self = .recording(since: at, heard: Transcript(text: ""))
        case (.asking, .refused(let why)):
            self = .failed(why)
        case (.recording(let since, let heard), .heard(let words, let startsNew)):
            self = .recording(since: since, heard: Self.joined(heard, with: words, startsNew: startsNew))
        case (.recording, .broke):
            self = .failed(.broken)
        case (.recording(_, let heard), .send):
            self = .transcribing(heard: heard)
        case (.transcribing(let heard), .heard(let words, let startsNew)):
            self = .transcribing(heard: Self.joined(heard, with: words, startsNew: startsNew))
        case (.transcribing(let heard), .done(let final)):
            return finish(final, heard: heard)
        case (.transcribing(let heard), .broke):
            // The recognizer gave up at the end: what it heard still goes.
            return finish(nil, heard: heard)
        case (_, .cancel):
            self = .idle
        default:
            break
        }
        return nil
    }

    private mutating func finish(_ final: String?, heard: Transcript) -> String? {
        // The final result always covers just the segment still open, same
        // as any other result that isn't starting a new one; with no final
        // text at all, what's heard already stands as it is.
        let text = final.map { Self.joined(heard, with: $0, startsNew: false).text } ?? heard.text
        self = text.isEmpty ? .failed(.nothingHeard) : .idle
        return text.isEmpty ? nil : text
    }

    /// `heard` plus `words`, a later result for the same recording. A result
    /// normally grows the segment it belongs to, so `words` replaces that
    /// segment's words in `heard` outright; but recent iOS starts a fresh
    /// segment after a pause, whose result no longer carries the words said
    /// before it. The caller tells us which via `startsNew`, since it can't
    /// be told from the words themselves: the same recognizer can revise an
    /// earlier word, or add punctuation, on a result that is still growing
    /// the segment already open. An empty result changes nothing. And even a
    /// result the caller flags as `startsNew` still grows the open segment,
    /// not a new one, when its words still start with that segment's words:
    /// the flag comes from `speechRecognitionMetadata`, which could in
    /// principle land mid-utterance rather than exactly at its end.
    private static func joined(_ heard: Transcript, with words: String, startsNew: Bool) -> Transcript {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return heard }
        let heardWords = heard.text.split(separator: " ")
        let open = heardWords.suffix(heard.openWords).map { $0.lowercased() }
        let incoming = words.split(separator: " ").map { $0.lowercased() }
        let startsNew = startsNew && !(incoming.count >= open.count && incoming.prefix(open.count).elementsEqual(open))
        let keep = startsNew ? heardWords.count : max(heardWords.count - heard.openWords, 0)
        let committed = heardWords.prefix(keep).joined(separator: " ")
        let text = committed.isEmpty ? words : committed + " " + words
        return Transcript(text: text, openWords: incoming.count)
    }
}

/// The wave's level meter: a microphone's loudness, in dB, as 0 (the room)
/// to 1 (this voice at its loudest). It learns both ends as it listens, so
/// a quiet voice far from the phone moves the wave as much as a loud one
/// close by, and it rises at once and falls in a fraction of a second, so
/// the wave bounces on each word.
public struct VoiceMeter: Sendable {
    /// The room, and the loudest the voice has been lately, in dB.
    private var quietest = -50.0, loudest = -35.0
    private var target = 0.0, shown = 0.0
    private var shownAt: Double?

    public init() {}

    /// The microphone heard `seconds` of sound at `db`.
    public mutating func hear(db: Double, for seconds: Double) {
        guard db.isFinite else { return }
        quietest = min(max(db, -80), quietest + 2 * seconds, -35)
        loudest = max(db, loudest - 6 * seconds, quietest + 15)
        let room = quietest + 3
        target = min(max((db - room) / (loudest - room), 0), 1)
    }

    /// The level to draw at `time`, in seconds on any steady clock.
    public mutating func level(at time: Double) -> Double {
        let dt = min(max(time - (shownAt ?? time), 0), 0.25)
        shownAt = time
        let rate = target > shown ? 0.025 : 0.12
        shown += (target - shown) * (1 - exp(-dt / rate))
        return shown
    }
}

/// The live voice wave in the recording row: a dot matrix where three sine
/// strands cross and swell with the voice's level, tapering at both ends.
/// Each dot takes one of two neighbouring gradient stops, picked by the
/// 8×8 Bayer threshold at its place, so the gradient reads as dithered.
public enum VoiceWave {
    /// The dot grid's pitch, in points.
    public static let cell = 3.0

    public struct Dot: Equatable, Sendable {
        public var column: Int
        public var row: Int
        /// The index of its gradient stop.
        public var stop: Int
        /// How strongly it's lit, 0 to 1: its size and opacity.
        public var strength: Double
    }

    /// The 8×8 Bayer matrix, as Dither.metal has it.
    static let bayer: [Double] = [
        0, 32, 8, 40, 2, 34, 10, 42,
        48, 16, 56, 24, 50, 18, 58, 26,
        12, 44, 4, 36, 14, 46, 6, 38,
        60, 28, 52, 20, 62, 30, 54, 22,
        3, 35, 11, 43, 1, 33, 9, 41,
        51, 19, 59, 27, 49, 17, 57, 25,
        15, 47, 7, 39, 13, 45, 5, 37,
        63, 31, 55, 23, 61, 29, 53, 21,
    ]

    /// Each strand's frequency across the wave, speed and amplitude.
    private static let strands: [(frequency: Double, speed: Double, amplitude: Double, phase: Double)] = [
        (2.1, 3.1, 1, 0), (3.4, -2.3, 0.75, 1.7), (1.4, 1.6, 0.55, 3.3),
    ]

    /// The lit dots of a wave `columns` by `rows` at `time` seconds, for a
    /// voice `level` from 0 (silence: the strands lie on the middle line)
    /// to 1, coloured between `stops` gradient stops left to right.
    public static func dots(columns: Int, rows: Int, time: Double, level: Double, stops: Int) -> [Dot] {
        guard columns > 1, rows > 0, stops > 0 else { return [] }
        let mid = Double(rows - 1) / 2
        let swell = 0.08 + 0.92 * min(max(level, 0), 1)
        var out: [Dot] = []
        for x in 0..<columns {
            let u = Double(x) / Double(columns - 1)
            let taper = pow(sin(.pi * u), 1.4)
            let ys = strands.map { s in
                mid + sin(u * .pi * 2 * s.frequency + time * s.speed + s.phase) * s.amplitude * taper * swell * (mid - 1)
            }
            let along = u * Double(stops - 1)
            let k = min(max(stops - 2, 0), Int(along))
            let mix = along - Double(k)
            for y in 0..<rows {
                let row = Double(y)
                let near = ys.map { exp(-(row - $0) * (row - $0) / 1.6) }.max() ?? 0
                let h = max(near * (0.35 + 0.65 * taper), 0.16 * taper * exp(-(row - mid) * (row - mid) / 20))
                if h < 0.05 { continue }
                let threshold = (bayer[(y % 8) * 8 + x % 8] + 0.5) / 64
                let stop = stops == 1 ? 0 : (mix > threshold ? k + 1 : k)
                out.append(Dot(column: x, row: y, stop: stop, strength: min(h, 1)))
            }
        }
        return out
    }

    /// The tint slots (`Glyph.tints`) a workspace's wave runs through,
    /// starting from its own colour, its lead mate's tint: green, blue,
    /// violet for one led by a green mate.
    public static func stops(from slot: Int) -> [Int] {
        let a = ((slot % 9) + 9) % 9
        let b = next[a]
        return [a, b, next[b]]
    }

    /// The hue each tint slot's wave goes on to.
    private static let next = [
        4, // blue → violet
        0, // green → blue
        0, // amber → blue
        2, // pink → amber
        3, // violet → pink
        4, // cyan → violet
        2, // orange → amber
        1, // lime → green
        0, // sand → blue
    ]
}
