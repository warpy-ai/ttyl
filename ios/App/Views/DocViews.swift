import SwiftUI
import TtylKit

// Your side of a mate's doc on the phone (docs/ARTIFACTS-PHASE-3.md, C10),
// the Mac's flow (C7, app/src/components/DocEditor.tsx): the doc a block at
// a time with a margin to comment on a line, and a plain Markdown editor.
// Saving makes the next version and wakes the mate; a comment wakes it too,
// with any others made within 30 s. ttyld refuses a save from a version
// that is no longer the latest, and the editor then shows what the mate
// changed and lets you choose. The rules are TtylKit's DocEdit and
// DocLines, the same as the Mac's.

/// A doc as you read it, a block at a time, each with a margin: its open
/// comments' count, or "+" to comment on its first line.
struct DocView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let id: String
    let version: Int
    let text: String
    /// Full screen on a project (canvas I3): who made it and when over the
    /// doc, set at the body size with the canvas's headings. Its margin
    /// shows once it has comments or you choose to comment.
    var screen: Screen?

    struct Screen {
        var meta: String
        var commenting: Bool
    }

    /// Each version's diff to the one shown, by "<from>><to>"; nil when
    /// there is none, as for a pruned version.
    @State private var diffs: [String: String?] = [:]
    /// The version and line a comment is being written on: a new version
    /// arriving meanwhile doesn't move it.
    @State private var composing: Spot?
    @State private var draft = ""
    @State private var posting = false
    @State private var error: String?
    @FocusState private var typing: Bool

    struct Spot: Equatable {
        var version: Int
        var line: Int
    }

    /// The doc's blocks and where its comments go on them.
    private struct Layout {
        var blocks: [DocBlock]
        var byBlock: [Int: [PlacedComment]]
        var adrift: [PlacedComment]
        /// The versions whose diffs place comments here.
        var from: [Int]
    }

    private func layout() -> Layout {
        let blocks = Markdown.docBlocks(text)
        let comments = model.board.comments[id] ?? []
        let from = DocLines.placedFrom(comments, shown: version)
        var known: [Int: String?] = [:]
        for v in from { if let d = diffs["\(v)>\(version)"] { known[v] = .some(d) } }
        let placed = DocLines.place(comments, shown: version, diffs: known)
        var byBlock: [Int: [PlacedComment]] = [:]
        for p in placed { if let line = p.line { byBlock[Markdown.blockOf(blocks, line: line), default: []].append(p) } }
        return Layout(blocks: blocks, byBlock: byBlock, adrift: placed.filter { $0.line == nil }, from: from)
    }

    var body: some View {
        let l = layout()
        let margin = screen.map { $0.commenting || !(model.board.comments[id] ?? []).isEmpty } ?? true
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let screen {
                        Text(verbatim: screen.meta)
                            .type(.cap)
                            .foregroundStyle(Theme.dim)
                            .padding(.leading, margin ? 38 : 0)
                    }
                    if !l.adrift.isEmpty { adrift(l.adrift) }
                    ForEach(Array(l.blocks.enumerated()), id: \.offset) { i, b in
                        row(i, b, here: l.byBlock[i] ?? [], writing: composing.map { Markdown.blockOf(l.blocks, line: $0.line) == i } ?? false,
                            margin: margin)
                            .padding(.top, screen == nil ? (b.item ? 0 : 8) : Self.gap(after: i > 0 ? l.blocks[i - 1] : nil, b))
                            .id(i)
                    }
                }
                .padding(.leading, margin ? 6 : 20)
                .padding(.trailing, 20)
                .padding(.top, 10)
                .padding(.bottom, 40)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: composing) { _, spot in
                guard let spot else { return }
                withAnimation(reduceMotion ? nil : Motion.settle) {
                    proxy.scrollTo(Markdown.blockOf(l.blocks, line: spot.line), anchor: .top)
                }
            }
        }
        .task(id: "\(version) \(l.from)") { await loadDiffs(l.from) }
    }

    private func row(_ i: Int, _ b: DocBlock, here: [PlacedComment], writing: Bool, margin: Bool) -> some View {
        let open = here.filter(\.comment.isOpen).count
        return HStack(alignment: .top, spacing: 2) {
            if margin { marginButton(b, open: open) }
            VStack(alignment: .leading, spacing: 8) {
                if screen != nil {
                    ScreenBlock(blocks: b.blocks)
                } else {
                    MarkdownView(blocks: b.blocks)
                        .padding(.top, 7)
                }
                ForEach(here, id: \.comment.id) { p in DocNote(comment: p.comment, shown: version) }
                if writing, let spot = composing { composer(spot) }
            }
        }
    }

    /// The space above block `b` full screen, as the canvas's margins
    /// collapse: a title keeps 8 above and 10 below, a heading 18 and 6,
    /// other blocks 10 apart and list items 4.
    private static func gap(after prev: DocBlock?, _ b: DocBlock) -> CGFloat {
        func level(_ b: DocBlock) -> Int? {
            if case .heading(let level, _) = b.blocks.first { return level }
            return nil
        }
        if prev?.item == true && b.item { return 4 }
        let below: CGFloat = prev.map { p in level(p).map { $0 == 1 ? 10 : 6 } ?? 10 } ?? 8
        let above: CGFloat = level(b).map { $0 == 1 ? 8 : 18 } ?? 0
        return max(below, above)
    }

    private func marginButton(_ b: DocBlock, open: Int) -> some View {
        Button { compose(b.line) } label: {
            Text(verbatim: open > 0 ? "\(open)" : "+")
                .font((open > 0 ? Font.step(.section) : Font.step(.row)).monospacedDigit())
                .foregroundStyle(open > 0 ? Theme.bg : Theme.held)
                .frame(width: 22, height: 22)
                .background(open > 0 ? Theme.text : Color.clear, in: Circle())
                .frame(width: 36, height: 36)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(open > 0
            ? t("Comment on line {line}; {n} open", ["line": b.line, "n": open])
            : t("Comment on line {line}", ["line": b.line]))
    }

    private func adrift(_ list: [PlacedComment]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("On lines that changed since")
                .font(.step(.section))
                .foregroundStyle(Theme.dim)
            ForEach(list, id: \.comment.id) { p in DocNote(comment: p.comment, shown: version) }
        }
        .padding(.leading, 38)
        .padding(.vertical, 8)
    }

    private func composer(_ spot: Spot) -> some View {
        VStack(alignment: .trailing, spacing: 8) {
            TextField(t("Comment on line {line} for the mate", ["line": spot.line]), text: $draft, axis: .vertical)
                .lineLimit(1...6)
                .font(.step(.body))
                .focused($typing)
                .disabled(posting)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.edge))
                .onAppear { typing = true }
            if let error {
                Text(verbatim: error)
                    .font(.step(.sub))
                    .foregroundStyle(Theme.errorText)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack(spacing: 8) {
                Button("Cancel") { close() }
                    .buttonStyle(ChipStyle())
                Button { post() } label: {
                    if posting { ProgressView().controlSize(.small) } else { Text("Comment") }
                }
                .buttonStyle(ChipStyle(primary: true))
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || posting)
            }
        }
        .transition(Motion.slide(.top, reduce: reduceMotion))
    }

    private func compose(_ line: Int) {
        draft = ""
        error = nil
        withAnimation(reduceMotion ? nil : Motion.settle) { composing = Spot(version: version, line: line) }
    }

    private func close() {
        typing = false
        withAnimation(reduceMotion ? nil : Motion.settle) { composing = nil }
    }

    private func post() {
        guard let spot = composing, !posting else { return }
        let body = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty else { return }
        posting = true
        error = nil
        Task {
            do {
                // The stream brings it back, with ttyld's id and when it goes out.
                try await model.comment(id, version: spot.version, line: spot.line, body: body)
                draft = ""
                close()
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } catch {
                self.error = AppModel.describe(error)
            }
            posting = false
        }
    }

    /// Each version's diff to the one shown, read once.
    private func loadDiffs(_ from: [Int]) async {
        for v in from where diffs["\(v)>\(version)"] == nil {
            let d = try? await model.changes(id, from: v, to: version).diff
            diffs["\(v)>\(version)"] = .some(d)
        }
    }
}

/// A doc's block full screen, set as the canvas sets a doc: text at the
/// body size a step under the titles' ink, a title at 24 / 30 and a
/// heading at 19 / 26.
private struct ScreenBlock: View {
    let blocks: [MarkdownBlock]

    var body: some View {
        if blocks.count == 1, case .heading(let level, let text) = blocks[0] {
            let (size, line): (CGFloat, CGFloat) = level == 1 ? (24, 30) : (19, 26)
            let gap = max(0, line - (UIFont(name: Theme.face(.semibold), size: size)?.lineHeight ?? size * 1.21))
            Text(MarkdownView.inline(text))
                .font(Theme.sans(size, .semibold, relativeTo: level == 1 ? .title : .title3))
                .lineSpacing(gap)
                .padding(.vertical, gap / 2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        } else {
            MarkdownView(blocks: blocks, size: Theme.Step.body.size)
                .foregroundStyle(Theme.text.opacity(0.85))
                .padding(.vertical, Theme.leading(Theme.Step.body.size) / 2)
        }
    }
}

/// One comment: what you said, where, and whether the mate has it yet.
struct DocNote: View {
    let comment: ArtifactComment
    let shown: Int

    var body: some View {
        let c = comment
        let place = c.version == shown
            ? t("line {line}", ["line": c.line])
            : t("v{n}, line {line}", ["n": c.version, "line": c.line])
        let state = c.resolvedBy.map { t("answered in v{n}", ["n": $0]) }
            ?? (c.sentAt != nil ? t("sent to the mate") : t("not sent yet"))
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: c.body)
                .font(.step(.body))
                .foregroundStyle(c.isOpen ? Theme.text : Theme.dim)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: place + " · " + state)
                .font(.step(.cap))
                .foregroundStyle(c.isOpen ? Theme.faint : Theme.ok)
        }
        .padding(.leading, 14)
        .padding(.trailing, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(alignment: .leading) {
            RoundedRectangle(cornerRadius: 1.5)
                .fill(c.isOpen ? Theme.ask : Theme.ok)
                .frame(width: 3)
                .padding(.vertical, 9)
                .padding(.leading, 5)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The doc as plain Markdown while you edit it. A newer version arriving
/// first stops the save and shows what it changed, with ways on.
struct DocEditorView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let view: ArtifactView
    let edit: DocEdit
    let save: () -> Void
    /// What the text view holds. Bound to the model directly, every keystroke
    /// would redraw the app and a late redraw would put older text back.
    @State private var text: String

    init(view: ArtifactView, edit: DocEdit, save: @escaping () -> Void) {
        self.view = view
        self.edit = edit
        self.save = save
        _text = State(initialValue: edit.text ?? "")
    }

    var body: some View {
        VStack(spacing: 0) {
            if case .editing(_, _, _, let error?) = edit {
                Text(verbatim: error)
                    .font(.step(.sub))
                    .foregroundStyle(Theme.errorText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
            }
            if case .stale(let base, _, let text, let latest) = edit {
                StaleEdit(view: view, base: base, latest: latest, text: text, save: save)
                    .transition(Motion.slide(.top, reduce: reduceMotion))
            }
            TextEditor(text: $text)
                .font(.step(.code))
                .scrollContentBackground(.hidden)
                .textInputAutocapitalization(.sentences)
                .disabled({ if case .saving = edit { return true } else { return false } }())
                .padding(.horizontal, 12)
                .accessibilityLabel("The doc’s Markdown")
                .onChange(of: text) { _, typed in
                    if typed != edit.text { model.edit(view.id, .type(typed)) }
                }
                // A choice in the stale banner moves the base and replaces your
                // text. Typing never moves the base, and the model's text can be
                // a keystroke behind, so the base is what says to take it.
                .onChange(of: edit.base) { _, _ in
                    if let now = edit.text { text = now }
                }
        }
        // Only the stale banner moves: animating every keystroke would disturb the text view.
        .animation(reduceMotion ? nil : Motion.settle, value: { if case .stale = edit { return true } else { return false } }())
    }
}

/// A newer version came in while you edited: what it changed, and three
/// ways on. Its changes carry over onto yours when you touched other lines.
struct StaleEdit: View {
    @EnvironmentObject var model: AppModel
    let view: ArtifactView
    let base: Int
    let latest: Int
    /// Your text.
    let text: String
    let save: () -> Void

    private struct Got {
        var key: String
        var theirs: String?
        var diff: String?
        var error: String?
    }

    @State private var got: Got?

    var body: some View {
        let key = "\(base)>\(latest)"
        let ready = got?.key == key ? got : nil
        // Recomputed as you type: an edit of another line carries over again.
        let merged = ready?.diff.flatMap { DocLines.carryOver(text, diff: $0) }
        let mine = view.versions.first { $0.n == latest }?.author == .owner
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: mine
                ? t("v{n} was saved elsewhere while you edited v{base}. Your text is still here.", ["n": latest, "base": base])
                : t("The mate published v{n} while you edited v{base}. Your text is still here.", ["n": latest, "base": base]))
                .font(.step(.chip))
                .fixedSize(horizontal: false, vertical: true)
            ArtifactChangesView(id: view.id, from: base, to: latest)
                .frame(height: 150)
                .background(Theme.bg, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
            if let error = ready?.error {
                Text(verbatim: error).font(.step(.sub)).foregroundStyle(Theme.errorText)
            }
            if let theirs = ready?.theirs {
                VStack(alignment: .leading, spacing: 8) {
                    if let merged {
                        Button(t("Add v{n}’s changes to mine", ["n": latest])) {
                            model.edit(view.id, .rebase(latest: latest, from: theirs, text: merged))
                        }
                        .buttonStyle(ChipStyle(primary: true))
                        .accessibilityHint(t("v{n} changed other lines than yours", ["n": latest]))
                    }
                    Button(t("Save mine over v{n}", ["n": latest])) {
                        model.edit(view.id, .rebase(latest: latest, from: theirs, text: text))
                        save()
                    }
                    .buttonStyle(ChipStyle())
                    .accessibilityHint(t("Your text becomes the next version, without v{n}’s changes", ["n": latest]))
                    Button(t("Start over from v{n}", ["n": latest])) {
                        model.edit(view.id, .rebase(latest: latest, from: theirs, text: theirs))
                    }
                    .buttonStyle(ChipStyle())
                    .accessibilityHint(t("Throw away your text and edit v{n}", ["n": latest]))
                }
            } else if ready == nil {
                ProgressView().controlSize(.small)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.ask.opacity(0.12), in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous).stroke(Theme.ask.opacity(0.35)))
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain)
        .task(id: key) {
            var g = Got(key: key)
            do {
                let url = try await model.fetch(.artifact(id: view.id, version: latest, name: view.name))
                g.theirs = try String(contentsOf: url, encoding: .utf8)
            } catch {
                g.error = AppModel.describe(error)
            }
            g.diff = try? await model.changes(view.id, from: base, to: latest).diff
            got = g
        }
    }
}
