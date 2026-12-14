import Accelerate
import AVFoundation
import Speech
import SwiftUI
import TtylKit
import os

/// Records home's voice messages and turns them into text on the phone, in
/// the app's language. Speech recognition runs on the iPhone where it can,
/// else on Apple's speech service; the Mac only ever gets the words.
/// TtylKit's `Voice.State` is the one state; this class starts and stops
/// the microphone and the recognizer as it moves.
@MainActor @Observable final class VoiceRecorder {
    private(set) var state = Voice.State.idle
    var isIdle: Bool { state == .idle }

    /// The wave's level, fed on the audio thread.
    private let meter = OSAllocatedUnfairLock(initialState: VoiceMeter())
    @ObservationIgnored private var engine: AVAudioEngine?
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var recognition: SFSpeechRecognitionTask?
    @ObservationIgnored private var deliver: (String) -> Void = { _ in }
    /// Counts sends, so a send's time limit can't end a later one.
    @ObservationIgnored private var sends = 0
    @ObservationIgnored private var interruption: NSObjectProtocol?
    /// Counts recognition tasks, so a cancelled one's late result or error
    /// can't reach a task `listen()` started after it.
    @ObservationIgnored private var generation = 0
    /// The previous result committed its utterance: the next one starts a
    /// fresh segment rather than growing it.
    @ObservationIgnored private var segmentEnded = false

    /// The voice's level for the wave, 0 to 1.
    func level(at date: Date) -> Double {
        #if DEBUG
        if Demo.isOn { return Self.demoLevel(date) }
        #endif
        return meter.withLock { $0.level(at: date.timeIntervalSinceReferenceDate) }
    }

    /// The mic button: asks for the microphone and speech recognition the
    /// first time, then records.
    func record() {
        let before = state
        handle(.record)
        guard state == .asking, before != .asking else { return }
        #if DEBUG
        if Demo.isOn {
            demo()
            return
        }
        #endif
        Task {
            let refused = await Self.permission()
            // Discarded while the system asked.
            guard state == .asking else { return }
            if let why = refused ?? listen() {
                handle(.refused(why))
            } else {
                handle(.started(at: .now))
            }
        }
    }

    /// The send button: the microphone stops, and `deliver` gets the words
    /// once the recognizer has finished them.
    func send(_ deliver: @escaping (String) -> Void) {
        self.deliver = deliver
        handle(.send)
        guard case .transcribing = state else { return }
        sends += 1
        let n = sends
        // The recognizer finishes from the audio it has; past this limit what
        // it heard so far goes.
        let finished = recognition.map { $0.state == .completed } ?? true
        let limit: Duration = finished ? .zero : .seconds(4)
        Task {
            try? await Task.sleep(for: limit)
            if n == sends { handle(.done(nil)) }
        }
    }

    /// Discards a recording, or dismisses a failure.
    func cancel() { handle(.cancel) }

    private func handle(_ event: Voice.Event) {
        let words = state.apply(event)
        switch state {
        case .asking, .recording:
            break
        case .transcribing:
            stopMicrophone()
        case .idle, .failed:
            stopMicrophone()
            recognition?.cancel()
            recognition = nil
            if let interruption {
                NotificationCenter.default.removeObserver(interruption)
                self.interruption = nil
            }
        }
        if let words { deliver(words) }
    }

    // ---- the microphone and the recognizer ----------------------------------

    /// Starts the microphone and the recognizer; answers why it couldn't.
    private func listen() -> Voice.Failure? {
        guard let recognizer = Self.recognizer(), recognizer.isAvailable else { return .unavailable }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        let engine = AVAudioEngine()
        // Kept first, so stopping undoes whatever got started.
        (self.engine, self.request) = (engine, request)
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0 else { return .broken }
            input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.tap(request, meter))
            engine.prepare()
            try engine.start()
        } catch {
            return .broken
        }
        generation += 1
        // A restart (the first start, or one after an interruption) always
        // opens a fresh segment: whatever an earlier task had heard, if
        // any, is done and must not be overwritten by this task's first
        // result.
        segmentEnded = true
        recognition = recognizer.recognitionTask(with: request, resultHandler: Self.results(for: self, generation: generation))
        if let interruption {
            NotificationCenter.default.removeObserver(interruption)
        }
        interruption = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] note in
            self?.interrupted(note)
        }
        return nil
    }

    /// A call or another app took the microphone; restarts it once the
    /// system says it's free again, keeping the words heard so far.
    private func interrupted(_ note: Notification) {
        guard case .recording = state,
              let info = note.userInfo,
              let rawType = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: rawType) == .ended else { return }
        let rawOptions = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
        guard AVAudioSession.InterruptionOptions(rawValue: rawOptions).contains(.shouldResume) else {
            handle(.broke)
            return
        }
        stopMicrophone()
        recognition?.cancel()
        recognition = nil
        if listen() != nil { handle(.broke) }
    }

    /// Idempotent: the microphone off, its audio handed to the recognizer.
    private func stopMicrophone() {
        guard let engine else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        (self.engine, request) = (nil, nil)
        meter.withLock { $0 = VoiceMeter() }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func recognized(_ text: String?, committed: Bool, final: Bool, failed: Bool, generation: Int) {
        // A cancelled task's late result or error: `listen()` moved on.
        guard generation == self.generation else { return }
        if let text {
            handle(.heard(text, startsNew: segmentEnded))
        }
        // `committed` marks this result as the end of its utterance; the
        // next one, if any, opens a new segment. The final result never
        // leaves a segment open behind it.
        segmentEnded = committed && !final
        if final {
            handle(.done(text))
        } else if failed {
            handle(.broke)
        }
    }

    // Built outside the main actor: the audio thread and the recognizer's
    // queue call these.

    private nonisolated static func tap(_ request: SFSpeechAudioBufferRecognitionRequest,
                                        _ meter: OSAllocatedUnfairLock<VoiceMeter>) -> AVAudioNodeTapBlock {
        { buffer, _ in
            request.append(buffer)
            guard let db = loudness(of: buffer) else { return }
            let seconds = Double(buffer.frameLength) / buffer.format.sampleRate
            meter.withLock { $0.hear(db: db, for: seconds) }
        }
    }

    private nonisolated static func results(for recorder: VoiceRecorder, generation: Int) -> (SFSpeechRecognitionResult?, Error?) -> Void {
        { [weak recorder] result, error in
            guard let recorder else { return }
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal ?? false
            let committed = result?.speechRecognitionMetadata != nil
            let failed = error != nil
            Task { @MainActor in
                recorder.recognized(text, committed: committed, final: final, failed: failed, generation: generation)
            }
        }
    }

    /// A buffer's loudness in dB, where 0 is the loudest the microphone hears.
    private nonisolated static func loudness(of buffer: AVAudioPCMBuffer) -> Double? {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return nil }
        var rms: Float = 0
        vDSP_rmsqv(samples, 1, &rms, vDSP_Length(buffer.frameLength))
        return 20 * log10(max(Double(rms), 1e-6))
    }

    private nonisolated static func permission() async -> Voice.Failure? {
        guard await AVAudioApplication.requestRecordPermission() else { return .micDenied }
        let speech = await withCheckedContinuation { done in
            SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) }
        }
        return speech == .authorized ? nil : .speechDenied
    }

    /// The app's language, with the phone's region when it speaks that
    /// language too (en-GB on a British phone), else en-US or pt-BR.
    private static func recognizer() -> SFSpeechRecognizer? {
        let app = Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")
        let usual = Locale(identifier: app.language.languageCode == .portuguese ? "pt-BR" : "en-US")
        let phone = Locale.current
        let locales = phone.language.languageCode == app.language.languageCode ? [phone, usual] : [usual]
        return locales.lazy.compactMap(SFSpeechRecognizer.init(locale:)).first
    }

    // ---- the demo ------------------------------------------------------------

    #if DEBUG
    /// The demo has no microphone: a made-up voice says a made-up message.
    private func demo() {
        handle(.started(at: .now))
        let words = "Why does the release build fail on CI but not on my Mac?".split(separator: " ")
        Task {
            for n in 1...words.count {
                try? await Task.sleep(for: .milliseconds(380))
                guard case .recording = state else { return }
                handle(.heard(words.prefix(n).joined(separator: " "), startsNew: false))
            }
        }
    }

    private static func demoLevel(_ date: Date) -> Double {
        let t = date.timeIntervalSinceReferenceDate
        return min(max(0.35 + 0.3 * abs(sin(t * 5.3)) + 0.2 * abs(sin(t * 11.7 + 1)) + 0.15 * sin(t * 1.3), 0), 1)
    }
    #endif
}
