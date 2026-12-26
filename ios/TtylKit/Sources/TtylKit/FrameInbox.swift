import Foundation

/// Where the socket's reader leaves its frames for the board. The reader
/// never waits for the screen: frames that arrive while it draws come out
/// together, so a slow moment is caught up in one go instead of frame by
/// frame.
public actor FrameInbox {
    private var frames: [StreamFrame] = []
    private var ended = false
    private var failure: Error?
    private var waiting: CheckedContinuation<Void, Never>?

    public init() {}

    public func put(_ frame: StreamFrame) {
        frames.append(frame)
        wake()
    }

    /// No more frames come; `error` says why.
    public func end(_ error: Error?) {
        guard !ended else { return }
        ended = true
        failure = error
        wake()
    }

    /// Every frame since the last call, in order, waiting for the first.
    /// Empty once the stream ended; throws what ended it, after its frames.
    /// One caller at a time.
    public func take() async throws -> [StreamFrame] {
        if frames.isEmpty, !ended {
            await withCheckedContinuation { waiting = $0 }
        }
        if frames.isEmpty, let failure { throw failure }
        defer { frames = [] }
        return frames
    }

    private func wake() {
        waiting?.resume()
        waiting = nil
    }
}
