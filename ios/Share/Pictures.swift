import ImageIO
import UIKit
import Vision
import TtylKit

/// Shared pictures: the bytes that go to the Mac, a small copy for the
/// sheet, and the text in them, read on the phone.
enum Pictures {
    /// The longest side of a picture made a JPEG: more than a model looks at.
    private static let longest = 2048

    /// A file's name and bytes for `POST /v1/uploads`. A picture the Mac
    /// wouldn't show as an image goes as a JPEG.
    static func upload(_ f: SharedFile) throws -> (name: String, data: Data) {
        if f.sendsAsIs { return (f.name, try Data(contentsOf: f.url)) }
        guard let small = image(f.url, longest: longest),
              let data = UIImage(cgImage: small).jpegData(compressionQuality: 0.85) else {
            throw ClientError(status: 0, message: t("Couldn't read {name}.", ["name": f.name]))
        }
        return (f.jpegName, data)
    }

    /// The picture at most `longest` pixels on its longest side, upright,
    /// without decoding it whole.
    static func image(_ url: URL, longest: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: longest,
        ] as CFDictionary)
    }

    /// The text Vision finds in the picture, a line each; empty when none.
    static func text(in url: URL) async -> String {
        await Task.detached(priority: .userInitiated) {
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = true
            request.automaticallyDetectsLanguage = true
            try? VNImageRequestHandler(url: url).perform([request])
            return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
        }.value
    }
}
