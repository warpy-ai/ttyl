import SwiftUI
import TtylKit

/// Keeps a chat's end in view while it grows, and leaves it alone while you
/// read back (TtylKit's `ScrollFollow`). A plain object: it moves with
/// every scrolled frame, which must not redraw the chat.
@MainActor
final class ChatFollow {
    private var follow = ScrollFollow()
    /// Until when growth glides instead of keeping up at once: a new row
    /// lays out a moment after it is asked to.
    private var gliding = Date.distantPast
    /// Until when a jump settles: what moves meanwhile is layout, not you.
    private var jumping = Date.distantPast
    private var place: ScrollFollow.Place?

    /// You asked for the end.
    func resume() { follow.resume() }

    /// To the end at once, then again shortly after: a chat that just
    /// loaded, and its images and cards, take a moment to reach their height.
    func jump(_ proxy: ScrollViewProxy) {
        follow.resume()
        jumping = .now + 0.3
        proxy.scrollTo("end", anchor: .bottom)
        Task { @MainActor in
            for delay in [30, 150] {
                try? await Task.sleep(for: .milliseconds(delay))
                guard follow.on else { return }
                proxy.scrollTo("end", anchor: .bottom)
            }
        }
    }

    /// Something new joined the chat: glide to it, unless you read back.
    func glide(_ proxy: ScrollViewProxy) {
        guard follow.on else { return }
        gliding = .now + 0.3
        withAnimation { proxy.scrollTo("end", anchor: .bottom) }
    }

    fileprivate func moved(to new: ScrollFollow.Place, _ proxy: ScrollViewProxy) {
        defer { place = new }
        guard let old = place else { return }
        let grew = follow.moved(from: old, to: new)
        if jumping > .now { follow.resume() }
        guard grew else { return }
        if gliding > .now {
            withAnimation { proxy.scrollTo("end", anchor: .bottom) }
        } else {
            proxy.scrollTo("end", anchor: .bottom)
        }
    }
}

extension View {
    /// On a chat's rows, whose last is `end`: follows them as they grow, and
    /// says when their end is well below the screen.
    func followsEnd(_ follow: ChatFollow, _ proxy: ScrollViewProxy, scrolledUp: Binding<Bool>) -> some View {
        onGeometryChange(for: ScrollFollow.Place.self) { g in
            let seen = g.bounds(of: .scrollView) ?? CGRect(origin: .zero, size: g.size)
            return ScrollFollow.Place(below: g.size.height - seen.maxY, content: g.size.height, viewport: seen.height)
        } action: { new in
            follow.moved(to: new, proxy)
            let up = new.below > 240
            if up != scrolledUp.wrappedValue { scrolledUp.wrappedValue = up }
        }
    }
    /// Scrolled up from the end: one tap back to the latest.
    func jumpsToLatest(_ follow: ChatFollow, _ proxy: ScrollViewProxy, scrolledUp: Bool, reduceMotion: Bool) -> some View {
        overlay(alignment: .bottom) {
            if scrolledUp {
                Button { follow.jump(proxy) } label: {
                    Image(systemName: "arrow.down").font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .frame(width: 40, height: 40)
                        .background(.ultraThinMaterial, in: Circle())
                        .overlay(Circle().stroke(Theme.edge))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .padding(.bottom, 10)
                .transition(Motion.slide(.bottom, reduce: reduceMotion))
                .accessibilityLabel("Jump to latest")
            }
        }
        .animation(reduceMotion ? nil : Motion.fade, value: scrolledUp)
    }
}
