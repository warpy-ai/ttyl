import SwiftUI
import AVFoundation
import TtylKit

/// First run: scan the QR code from Settings › Phone on the Mac, or type
/// the code in.
struct PairView: View {
    @EnvironmentObject var model: AppModel
    @State private var typing = false
    @State private var address = ""
    @State private var code = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Text("ttyl").font(Theme.mono(22, .semibold))
                Text("Connect to your Mac").font(.system(size: 28, weight: .bold))
                Text("Your mates keep running on the Mac. This phone watches them and answers for you, over your own Tailscale network.")
                    .font(.system(size: 15)).foregroundStyle(Theme.dim)
                    .padding(.top, -8)
                VStack(alignment: .leading, spacing: 14) {
                    step(1, t("Turn on Tailscale on this phone"), t("Signed in to the same account as the Mac"))
                    step(2, t("On your Mac, open Settings › Phone"), t("Turn it on, then choose Pair a phone"))
                }
                if typing {
                    typeIn
                } else {
                    QRScanner { text in
                        guard !busy, let link = PairLink(string: text) else { return }
                        pair(link)
                    }
                    .frame(width: 250, height: 250)
                    .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                    .frame(maxWidth: .infinity)
                    Text("You can also scan it with the Camera app.")
                        .font(.system(size: 13)).foregroundStyle(Theme.faint)
                        .frame(maxWidth: .infinity)
                }
                if busy {
                    HStack(spacing: 10) { ProgressView(); Text("Pairing…") }
                        .font(.system(size: 14)).frame(maxWidth: .infinity)
                }
                if let error {
                    Text(error).font(.system(size: 14)).foregroundStyle(Theme.errorText)
                }
                Button(typing ? t("Scan the QR code instead") : t("Type the code instead")) {
                    withAnimation { typing.toggle() }
                }
                .buttonStyle(PillButtonStyle(height: 50))
            }
            .padding(.horizontal, 24)
            .padding(.top, 30)
            .padding(.bottom, 40)
        }
        .background(Theme.bg)
        .onChange(of: model.pendingLink) { _, link in
            if let link { model.pendingLink = nil; pair(link) }
        }
        .onAppear {
            if let link = model.pendingLink { model.pendingLink = nil; pair(link) }
        }
    }

    private var typeIn: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("The Mac's Tailscale name, shown under the QR code").font(.system(size: 13)).foregroundStyle(Theme.dim)
            field("lucas-mbp.tail1234.ts.net", text: $address)
                .textContentType(.URL)
                .keyboardType(.URL)
            Text("The code").font(.system(size: 13)).foregroundStyle(Theme.dim)
            field("ABCD-EFGH", text: $code)
                .textInputAutocapitalization(.characters)
            Button("Pair") {
                pair(PairLink(host: address.trimmingCharacters(in: .whitespaces), code: code))
            }
            .buttonStyle(PillButtonStyle(primary: true, height: 50))
            .disabled(address.isEmpty || code.isEmpty || busy)
        }
    }

    private func field(_ prompt: String, text: Binding<String>) -> some View {
        TextField(prompt, text: text)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .font(Theme.mono(15))
            .padding(14)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func step(_ n: Int, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(verbatim: "\(n)").font(.system(size: 12, weight: .semibold))
                .frame(width: 24, height: 24)
                .overlay(Circle().stroke(Theme.text, lineWidth: 1.5))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 15))
                Text(detail).font(.system(size: 13)).foregroundStyle(Theme.dim)
            }
        }
    }

    private func pair(_ link: PairLink) {
        busy = true
        error = nil
        Task {
            do {
                try await model.pair(link)
            } catch {
                self.error = (error as? ClientError)?.message ?? error.localizedDescription
            }
            busy = false
        }
    }
}

/// The camera, looking for a QR code. Shows a plain frame where there is
/// no camera (the Simulator) or no permission.
struct QRScanner: UIViewRepresentable {
    var onFound: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFound: onFound) }

    func makeUIView(context: Context) -> PreviewView {
        let v = PreviewView()
        v.backgroundColor = UIColor(Theme.deep)
        context.coordinator.attach(to: v)
        return v
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {
        context.coordinator.onFound = onFound
    }

    static func dismantleUIView(_ uiView: PreviewView, coordinator: Coordinator) {
        coordinator.stop()
    }

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        let hint = UILabel()

        override init(frame: CGRect) {
            super.init(frame: frame)
            hint.text = t("Point at the QR code")
            hint.textColor = UIColor(Theme.dim)
            hint.font = .systemFont(ofSize: 14)
            hint.textAlignment = .center
            addSubview(hint)
        }

        required init?(coder: NSCoder) { fatalError() }

        override func layoutSubviews() {
            super.layoutSubviews()
            hint.frame = bounds
        }
    }

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate {
        var onFound: (String) -> Void
        private let session = AVCaptureSession()
        private var last: String?

        init(onFound: @escaping (String) -> Void) { self.onFound = onFound }

        func attach(to view: PreviewView) {
            AVCaptureDevice.requestAccess(for: .video) { ok in
                guard ok else { return }
                DispatchQueue.main.async { self.configure(view) }
            }
        }

        private func configure(_ view: PreviewView) {
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input) else { return }
            session.addInput(input)
            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else { return }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]
            view.preview.session = session
            view.preview.videoGravity = .resizeAspectFill
            view.hint.isHidden = true
            DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
        }

        func stop() {
            if session.isRunning { session.stopRunning() }
        }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                            from connection: AVCaptureConnection) {
            guard let s = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue,
                  s != last else { return }
            last = s
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            onFound(s)
        }
    }
}
