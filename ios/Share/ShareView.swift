import SwiftUI
import TtylKit

/// The share sheet: what's being shared, where it goes (a workspace, where
/// ttyld picks the mate, its backlog, one of its mates, or a new mate), how
/// pictures go, a note, and Send.
struct ShareView: View {
    @ObservedObject var model: ShareModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            switch model.phase {
            case .loading:
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            case .unpaired:
                unpaired
            default:
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        preview
                        if !model.draft.images.isEmpty { pictures }
                        sendTo
                        if case .sent(let title) = model.phase {
                            sent(title).transition(Motion.slide(.bottom, reduce: reduceMotion))
                        } else {
                            composer
                        }
                    }
                    .padding(.top, 14)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .background(Theme.bg.ignoresSafeArea())
        .tint(Theme.text)
        .animation(reduceMotion ? Motion.fade : Motion.settle, value: model.phase)
        .sensoryFeedback(.success, trigger: model.phase) { _, now in if case .sent = now { true } else { false } }
    }

    // ---- header --------------------------------------------------------------

    private var header: some View {
        HStack {
            Button(action: model.cancel) {
                Image(systemName: "xmark").font(.system(size: 14, weight: .bold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 40, height: 40)
                    .background(Theme.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(t("Cancel"))
            Spacer()
            HStack(spacing: 8) {
                Circle().fill(dot).frame(width: 8, height: 8)
                Text(verbatim: "ttyl · \(model.macName)").lineLimit(1)
            }
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(Theme.text)
            .accessibilityElement(children: .combine)
            Spacer()
            Color.clear.frame(width: 40, height: 40)
        }
    }

    private var dot: Color {
        switch model.reach {
        case .live: return Theme.ok
        case .connecting: return Theme.ask
        case .offline: return Theme.error
        }
    }

    private var unpaired: some View {
        VStack(spacing: 12) {
            Image(systemName: "iphone.gen3.radiowaves.left.and.right")
                .font(.system(size: 34, weight: .light))
                .foregroundStyle(Theme.dim)
            Text(t("Open ttyl first"))
                .font(.system(size: Theme.Size.headline, weight: .semibold))
                .foregroundStyle(Theme.text)
            Text(t("Sharing works once ttyl on this iPhone is paired with your Mac. Open ttyl, pair it if it asks, then share again."))
                .font(.system(size: Theme.Size.body))
                .foregroundStyle(Theme.dim)
                .multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // ---- what's shared -------------------------------------------------------

    private var preview: some View {
        let (title, detail) = summary
        return HStack(spacing: 12) {
            if model.thumbnails.isEmpty {
                Image(systemName: icon)
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(Theme.dim)
                    .frame(width: 52, height: 52)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else {
                HStack(spacing: -18) {
                    ForEach(Array(model.thumbnails.enumerated()), id: \.offset) { i, image in
                        Image(uiImage: image).resizable().scaledToFill()
                            .frame(width: 44, height: 64)
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Theme.edge))
                            .rotationEffect(.degrees(i.isMultiple(of: 2) ? -3 : 2))
                    }
                }
                .padding(.vertical, 2)
                .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                    .font(.system(size: Theme.Size.body, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(2)
                Text(verbatim: detail)
                    .font(.system(size: Theme.Size.callout))
                    .foregroundStyle(Theme.dim)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .card(16)
        .accessibilityElement(children: .combine)
    }

    /// The preview's two lines: what it is, and its size or where it's from.
    private var summary: (String, String) {
        let items = model.draft.items
        let bytes = ByteCountFormatter.string(fromByteCount: model.draft.uploads.reduce(0) { $0 + $1.size }, countStyle: .file)
        for case .link(let url, let title, let page) in items {
            let from = url.host ?? url.absoluteString
            return (title ?? from, from + " · " + (page == nil ? t("link") : t("page text and link")))
        }
        let images = model.draft.images.count
        if images == items.count {
            return (images == 1 ? t("1 image") : t("{n} images", ["n": images]), bytes)
        }
        if items.count == 1, case .file(let f) = items[0] { return (f.name, bytes) }
        if items.count == 1, case .text(let s) = items[0] { return (s.trimmingCharacters(in: .whitespacesAndNewlines), t("text")) }
        return (t("{n} items", ["n": items.count]), bytes)
    }

    private var icon: String {
        switch model.draft.items.first {
        case .link: return "link"
        case .text: return "text.alignleft"
        default: return "doc"
        }
    }

    /// Pictures as images, or as the text read from them on the phone.
    private var pictures: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 3) {
                segment(.images, t("Images"))
                segment(.text, t("Text in images"))
            }
            .padding(3)
            .background(Theme.deep, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            .animation(reduceMotion ? nil : Motion.settle, value: model.draft.imagesAs)
            Text(verbatim: picturesLine)
                .font(.system(size: Theme.Size.callout))
                .foregroundStyle(Theme.dim)
                .padding(.horizontal, 4)
        }
    }

    private func segment(_ way: ImagesAs, _ title: String) -> some View {
        let on = model.draft.imagesAs == way
        return Button { model.pictures(as: way) } label: {
            Text(verbatim: title)
                .font(.system(size: Theme.Size.callout, weight: .semibold))
                .foregroundStyle(on ? Theme.text : Theme.dim)
                .frame(maxWidth: .infinity, minHeight: 30)
                .background(on ? Theme.raised : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var picturesLine: String {
        switch model.draft.imagesAs {
        case .images:
            return t("Sends the images themselves, for a model that reads images.")
        case .text where model.reading:
            return t("Reading the text in the images…")
        case .text where model.draft.images.allSatisfy({ (model.read[$0.url] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }):
            return t("No text found in the images.")
        case .text:
            return t("Sends the text found in the images, for agents that can't read images.")
        }
    }

    // ---- where it goes -------------------------------------------------------

    private var sendTo: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(t("Send to").uppercased())
                .font(.system(size: Theme.Size.caption, weight: .semibold))
                .tracking(0.9)
                .foregroundStyle(Theme.faint)
                .padding(.horizontal, 4)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if model.workspaces.isEmpty && model.reach == .connecting {
                        ProgressView().frame(height: 34).padding(.horizontal, 12)
                    }
                    ForEach(model.workspaces) { w in
                        chip(model.name(of: w.n), on: model.target == .workspace(w.n)) { model.target = .workspace(w.n) }
                        chip(t("Backlog"), on: model.target == .backlog(in: w.n), icon: "tray") { model.target = .backlog(in: w.n) }
                            .accessibilityLabel(t("{workspace}'s backlog", ["workspace": model.name(of: w.n)]))
                        ForEach(model.mates(of: w.n)) { m in
                            chip(m.tag, on: model.target == .mate(m.id, in: w.n)) { model.target = .mate(m.id, in: w.n) }
                        }
                    }
                    if model.reach == .offline {
                        Button { Task { await model.loadWorkspaces() } } label: {
                            Label(t("Try again"), systemImage: "arrow.clockwise")
                        }
                        .buttonStyle(ChipStyle())
                    } else {
                        let n = model.target?.workspace ?? model.workspaces.first?.n ?? 1
                        chip(t("New mate"), on: model.target == .newMate(in: n), newMate: true) { model.target = .newMate(in: n) }
                    }
                }
                .padding(.horizontal, 1)
            }
            .disabled(model.phase != .ready)
            .sensoryFeedback(.selection, trigger: model.target)
            if let line = route {
                Text(verbatim: line)
                    .font(.system(size: Theme.Size.callout))
                    .foregroundStyle(Theme.dim)
                    .padding(.horizontal, 4)
            }
        }
    }

    /// A workspace or mate chip has a dot, a backlog its icon; New mate is
    /// dashed.
    private func chip(_ title: String, on: Bool, newMate: Bool = false, icon: String? = nil,
                      pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            HStack(spacing: 7) {
                if let icon {
                    Image(systemName: icon).font(.system(size: 12, weight: .semibold))
                } else if !newMate {
                    Circle().fill(on ? Theme.bg : Theme.dim).frame(width: 7, height: 7)
                }
                Text(verbatim: title).lineLimit(1)
            }
            .font(.system(size: 13.5, weight: .medium))
            .foregroundStyle(on ? Theme.bg : Theme.text)
            .padding(.horizontal, 12)
            .frame(height: 34)
            .background(on ? Theme.text : Theme.surface, in: Capsule())
            .overlay {
                if newMate && !on {
                    Capsule().strokeBorder(Theme.dim, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                } else if !on {
                    Capsule().stroke(Theme.edge)
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var route: String? {
        switch model.target {
        case .workspace(let n):
            return t("ttyl routes it to the mate in {name} that fits, or starts one.", ["name": model.name(of: n)])
        case .mate(let id, _):
            return t("Sends to {mate}.", ["mate": model.tag(id)])
        case .backlog(let n):
            return t("Adds it to {workspace}'s backlog.", ["workspace": model.name(of: n)])
        case .newMate(let n):
            return t("Starts a fresh mate in {name} with this as its first message.", ["name": model.name(of: n)])
        case nil:
            return nil
        }
    }

    // ---- note and send -------------------------------------------------------

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(t("Add a note…"), text: $model.draft.note, axis: .vertical)
                .lineLimit(3...8)
                .font(.system(size: Theme.Size.body))
                .foregroundStyle(Theme.text)
                .disabled(model.phase != .ready)
            HStack(alignment: .bottom, spacing: 8) {
                if let line = status {
                    Text(verbatim: line.text)
                        .font(.system(size: Theme.Size.callout))
                        .foregroundStyle(line.error ? Theme.errorText : Theme.dim)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Spacer()
                }
                sendButton
            }
        }
        .padding(.leading, 14)
        .padding([.top, .trailing, .bottom], 10)
        .card(20)
    }

    private var sendButton: some View {
        let can = model.canSend
        return Button(action: model.send) {
            ZStack {
                if case .sending = model.phase {
                    ProgressView().tint(Theme.bg)
                } else {
                    Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                }
            }
            .foregroundStyle(can ? Theme.bg : Theme.faint)
            .frame(width: 40, height: 40)
            .background(can || model.phase != .ready ? Theme.text : Theme.raised, in: Circle())
        }
        .buttonStyle(.plain)
        .disabled(!can)
        .accessibilityLabel(sendLabel)
    }

    private var sendLabel: String {
        switch model.target {
        case .workspace(let n): return t("Send to {name}", ["name": model.name(of: n)])
        case .mate(let id, _): return t("Send to {mate}", ["mate": model.tag(id)])
        case .backlog(let n): return t("Add to {project}'s backlog", ["project": model.name(of: n)])
        case .newMate(let n): return t("Start a mate in {name}", ["name": model.name(of: n)])
        case nil: return t("Send")
        }
    }

    /// The line beside Send: how far sending got, or what's in the way.
    private var status: (text: String, error: Bool)? {
        if case .sending(let done, let of) = model.phase {
            return (of == 0 || done == of ? t("Sending…") : t("Sending {done} of {n}…", ["done": done + 1, "n": of]), false)
        }
        if let e = model.error { return (e, true) }
        switch model.draft.problem {
        case .tooMany(let n)?: return (t("ttyl takes {max} files at most, not {n}.", ["max": maxAttachments, "n": n]), true)
        case .tooBig(let name)?: return (t("{name} is over 25 MB.", ["name": name]), true)
        case nil: return nil
        }
    }

    private func sent(_ title: String) -> some View {
        VStack(spacing: 10) {
            Image(systemName: "checkmark")
                .font(.system(size: 22, weight: .bold))
                .foregroundStyle(Theme.ok)
                .frame(width: 52, height: 52)
                .overlay(Circle().stroke(Theme.ok, lineWidth: 2))
            Text(verbatim: title)
                .font(.system(size: Theme.Size.headline, weight: .semibold))
                .foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
            Text(t("Closes in a moment"))
                .font(.system(size: Theme.Size.callout))
                .foregroundStyle(Theme.dim)
        }
        .frame(maxWidth: .infinity, minHeight: 180)
        .card(20)
        .accessibilityElement(children: .combine)
    }
}
