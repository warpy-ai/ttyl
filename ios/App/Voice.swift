import AVFoundation
import Speech
import SwiftUI

/// Dictation for the composer: tap the mic, talk, and the words land in the
/// field as you speak. Recognition stays on the iPhone when it can.
@MainActor
final class Voice: ObservableObject {
    @Published private(set) var listening = false
    /// What was heard so far in this take.
    @Published private(set) var heard = ""
    @Published private(set) var level: CGFloat = 0

    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?

    func toggle() { listening ? stop() : start() }

    func start() {
        SFSpeechRecognizer.requestAuthorization { status in
            Task { @MainActor in
                guard status == .authorized else { return }
                AVAudioApplication.requestRecordPermission { ok in
                    Task { @MainActor in if ok { self.begin() } }
                }
            }
        }
    }

    private func begin() {
        guard !listening,
              let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(),
              recognizer.isAvailable else { return }
        self.recognizer = recognizer
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
            request = req
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buf, _ in
                req.append(buf)
                let n = Int(buf.frameLength)
                guard n > 0, let ch = buf.floatChannelData?[0] else { return }
                var sum: Float = 0
                for i in 0..<n { sum += ch[i] * ch[i] }
                let rms = CGFloat(sqrt(sum / Float(n)))
                Task { @MainActor in self?.level = min(1, rms * 12) }
            }
            engine.prepare()
            try engine.start()
            heard = ""
            listening = true
            Haptic.tap()
            task = recognizer.recognitionTask(with: req) { [weak self] result, error in
                Task { @MainActor in
                    guard let self else { return }
                    if let result { self.heard = result.bestTranscription.formattedString }
                    if error != nil || result?.isFinal == true { self.stop() }
                }
            }
        } catch {
            stop()
        }
    }

    func stop() {
        guard listening || request != nil else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        recognizer = nil
        listening = false
        level = 0
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// Puts what `voice` hears into `text`, after whatever was typed before.
struct Dictation: ViewModifier {
    @ObservedObject var voice: Voice
    @Binding var text: String
    @State private var prefix = ""

    func body(content: Content) -> some View {
        content
            .onChange(of: voice.listening) { _, on in
                if on { prefix = text.trimmingCharacters(in: .whitespacesAndNewlines) }
            }
            .onChange(of: voice.heard) { _, heard in
                guard voice.listening, !heard.isEmpty else { return }
                text = prefix.isEmpty ? heard : prefix + " " + heard
            }
            .onDisappear { voice.stop() }
    }
}

/// The glass mic button; it glows and breathes with your voice while it listens.
struct MicButton: View {
    @ObservedObject var voice: Voice
    var size: CGFloat = 48

    var body: some View {
        Button { voice.toggle() } label: {
            Image(systemName: voice.listening ? "waveform" : "mic")
                .font(.system(size: size * 0.38, weight: .semibold))
                .foregroundStyle(voice.listening ? Theme.bg : Theme.text)
                .frame(width: size, height: size)
                .background {
                    if voice.listening {
                        Circle().fill(Theme.running)
                            .scaleEffect(1 + voice.level * 0.25)
                            .shadow(color: Theme.running.opacity(0.6), radius: 10 * (0.5 + voice.level))
                    }
                }
                .glassCircle()
                .animation(.easeOut(duration: 0.12), value: voice.level)
                .symbolEffect(.variableColor.iterative, isActive: voice.listening)
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(voice.listening ? t("Stop listening") : t("Talk"))
    }
}
