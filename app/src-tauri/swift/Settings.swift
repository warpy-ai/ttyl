// The Mac's settings window: a system sidebar, toolbar and forms around the
// settings page (app/src/lib/nativeSettings.ts). The page says what it
// holds, SwiftUI draws it, and what the owner does goes back to the page.
// Pages that are more than a form show their web view beside the sidebar.

import AppKit
import SwiftUI

// MARK: - What the page says

struct PageOption: Decodable, Hashable {
  let value: String
  let label: String
  let colors: [String]?
}

struct PageItem: Decodable, Identifiable {
  let kind: String
  let ref: String
  let label: String?
  let help: String?
  let role: String?
  let on: Bool?
  let disabled: Bool?
  let look: String?
  let value: String?
  let options: [PageOption]?
  let placeholder: String?
  let type: String?
  let text: String?
  let mono: Bool?
  let colors: [String]?
  let svg: String?
  var id: String { ref }
}

struct PageRow: Decodable, Identifiable {
  let ref: String
  let title: String
  let hint: String
  let opens: String?
  /// Nil when the title is a link rather than a row that opens.
  let open: Bool?
  let items: [PageItem]
  var id: String { ref }
}

struct PageBlock: Decodable, Identifiable {
  let kind: String
  let ref: String
  let tone: String?
  let text: String?
  let title: String?
  let head: [PageItem]?
  let rows: [PageRow]?
  let notes: [String]?
  var id: String { ref }
}

struct PageBody: Decodable {
  let title: String
  let actions: [PageItem]
  let blocks: [PageBlock]?
}

struct PageTab: Decodable, Identifiable {
  let tab: String
  let label: String
  let words: [String]
  let svg: String?
  var id: String { tab }
}

struct PageWords: Decodable {
  let search: String
  let nothing: String
  let back: String
  let forward: String
  let daemon: String
}

struct PageView: Decodable {
  let tab: String
  let tabs: [PageTab]
  let words: PageWords
  let connected: Bool
  let scheme: String
  let page: PageBody
}

// MARK: - The window's state

final class SettingsModel: ObservableObject {
  @Published private(set) var view: PageView?
  /// Counts what the page said: a choice shows at once, until the page speaks.
  @Published private(set) var said = 0
  @Published var search = ""
  @Published var searching = false
  private(set) var behind: [String] = []
  private(set) var ahead: [String] = []
  private var travelling = false
  private let act: ([String: String]) -> Void

  init(act: @escaping ([String: String]) -> Void) { self.act = act }

  func show(_ next: PageView) {
    if let now = view?.tab, now != next.tab {
      if !travelling {
        behind.append(now)
        ahead = []
      }
      travelling = false
    }
    view = next
    said += 1
  }

  func turn(_ tab: String) {
    if tab != view?.tab { act(["act": "tab", "tab": tab]) }
  }

  func go(back: Bool) {
    guard let now = view?.tab, let to = back ? behind.popLast() : ahead.popLast() else { return }
    if back { ahead.append(now) } else { behind.append(now) }
    travelling = true
    act(["act": "tab", "tab": to])
  }

  func press(_ ref: String) { act(["act": "press", "ref": ref]) }
  func pick(_ ref: String, _ value: String) { act(["act": "pick", "ref": ref, "value": value]) }
  func input(_ ref: String, _ value: String) { act(["act": "input", "ref": ref, "value": value]) }
  func field(_ what: String, _ ref: String) { act(["act": what, "ref": ref]) }

  /// The pages the search finds, by name first (Manage.tsx, `searchTabs`).
  var found: [PageTab] {
    let tabs = view?.tabs ?? []
    let words = search.trimmingCharacters(in: .whitespaces)
    if words.isEmpty { return tabs }
    let named = tabs.filter { $0.label.localizedCaseInsensitiveContains(words) }
    let worded = tabs.filter { t in
      !named.contains { $0.tab == t.tab } && t.words.contains { $0.localizedCaseInsensitiveContains(words) }
    }
    return named + worded
  }
}

extension Color {
  init(hex: String) {
    let n = UInt32(hex.dropFirst(), radix: 16) ?? 0x808080
    self.init(.sRGB, red: Double(n >> 16 & 255) / 255, green: Double(n >> 8 & 255) / 255, blue: Double(n & 255) / 255)
  }
}

func image(svg: String, template: Bool = false) -> NSImage? {
  let image = NSImage(data: Data(svg.utf8))
  image?.isTemplate = template
  return image
}

// MARK: - Sidebar

/// Each page's symbol on a tile of its own colour, as System Settings has it.
private let symbols: [String: (String, Color)] = [
  "general": ("gearshape.fill", .gray), "workspaces": ("folder.fill", .blue), "apps": ("square.grid.2x2.fill", .indigo),
  "skills": ("bolt.fill", .yellow), "routines": ("clock.fill", .orange), "artifacts": ("doc.text.fill", .teal),
  "profiles": ("person.crop.circle.fill", .green), "look": ("paintpalette.fill", .pink), "voice": ("waveform", .red),
  "router": ("", .purple), "phone": ("iphone", .mint), "hosts": ("server.rack", .cyan), "about": ("info", .gray),
]

/// The pages that sit together; the page's own order holds inside a group.
private let groups: [Set<String>] = [
  ["general"], ["workspaces", "apps", "skills", "routines", "artifacts"],
  ["profiles", "look", "voice", "router"], ["phone", "hosts"],
]

struct TabTile: View {
  let tab: PageTab

  var body: some View {
    let (symbol, colour) = symbols[tab.tab] ?? ("gearshape.fill", .gray)
    RoundedRectangle(cornerRadius: 5.5, style: .continuous)
      .fill(colour.gradient)
      .frame(width: 21, height: 21)
      .overlay {
        if let svg = tab.svg, let mark = image(svg: svg, template: true) {
          Image(nsImage: mark).resizable().scaledToFit().frame(width: 15, height: 15)
        } else {
          Image(systemName: symbol).font(.system(size: 11.5, weight: .medium))
        }
      }
      .foregroundStyle(.white)
  }
}

struct SearchField: NSViewRepresentable {
  @ObservedObject var model: SettingsModel

  func makeNSView(context: Context) -> NSSearchField {
    let field = NSSearchField()
    field.delegate = context.coordinator
    field.controlSize = .large
    return field
  }

  func updateNSView(_ field: NSSearchField, context: Context) {
    field.placeholderString = model.view?.words.search
    if field.stringValue != model.search { field.stringValue = model.search }
    if model.searching {
      DispatchQueue.main.async {
        field.window?.makeFirstResponder(field)
        model.searching = false
      }
    }
  }

  func makeCoordinator() -> Coordinator { Coordinator(model) }

  final class Coordinator: NSObject, NSSearchFieldDelegate {
    let model: SettingsModel
    init(_ model: SettingsModel) { self.model = model }

    func controlTextDidChange(_ note: Notification) {
      model.search = (note.object as? NSSearchField)?.stringValue ?? ""
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
      guard command == #selector(NSResponder.insertNewline(_:)), let first = model.found.first else { return false }
      model.turn(first.tab)
      return true
    }
  }
}

struct Sidebar: View {
  @ObservedObject var model: SettingsModel

  /// The pages in their groups, or the ones a search finds, best first.
  private var sections: [[PageTab]] {
    if !model.search.isEmpty { return [model.found] }
    let known = groups.map { g in model.found.filter { g.contains($0.tab) } }
    let rest = model.found.filter { t in !groups.contains { $0.contains(t.tab) } }
    return (known + [rest]).filter { !$0.isEmpty }
  }

  var body: some View {
    // The daemon's line has its own space: the rows must not scroll under it.
    VStack(spacing: 0) {
      List(selection: Binding(get: { model.view?.tab }, set: { if let tab = $0 { model.turn(tab) } })) {
        ForEach(Array(sections.enumerated()), id: \.offset) { _, tabs in
          Section {
            ForEach(tabs) { tab in
              Label { Text(tab.label) } icon: { TabTile(tab: tab) }.tag(tab.tab)
            }
          }
        }
      }
      .listStyle(.sidebar)
      .overlay {
        if model.view != nil, model.found.isEmpty {
          Text(model.view?.words.nothing ?? "").foregroundStyle(.secondary)
        }
      }
      .safeAreaInset(edge: .top, spacing: 0) {
        SearchField(model: model).padding(.horizontal, 10).padding(.bottom, 8)
      }
      if let view = model.view {
        HStack(spacing: 6) {
          Circle().fill(view.connected ? Color.green : Color.secondary).frame(width: 7, height: 7)
          Text("ttyld").font(.callout.monospaced())
          Text(view.words.daemon).font(.callout).foregroundStyle(.secondary)
          Spacer()
        }
        .padding(.horizontal, 18).padding(.vertical, 10)
        .accessibilityElement(children: .combine)
      }
    }
  }
}

// MARK: - Controls

struct ItemView: View {
  @ObservedObject var model: SettingsModel
  let item: PageItem
  /// What the owner just chose, until the page answers.
  @State private var chosen: (said: Int, value: String)?

  private var value: String { chosen.flatMap { $0.said == model.said ? $0.value : nil } ?? item.value ?? "" }
  private var on: Bool { chosen.flatMap { $0.said == model.said ? $0.value == "on" : nil } ?? item.on ?? false }

  private var flip: Binding<Bool> {
    Binding(get: { on }, set: { next in
      guard next != on else { return }
      chosen = (model.said, next ? "on" : "off")
      model.pick(item.ref, next ? "on" : "off")
    })
  }

  private var pick: Binding<String> {
    Binding(get: { value }, set: { next in
      guard next != value else { return }
      chosen = (model.said, next)
      model.pick(item.ref, next)
    })
  }

  var body: some View {
    // A label over a control that has its own takes its press from VoiceOver.
    if ["colors", "image", "field"].contains(item.kind) {
      content.disabled(item.disabled ?? false).accessibilityLabel(item.label ?? "")
    } else {
      content.disabled(item.disabled ?? false)
    }
  }

  @ViewBuilder private var content: some View {
    switch item.kind {
    case "switch":
      Toggle(item.label ?? "", isOn: flip).toggleStyle(.switch).labelsHidden()
        // VoiceOver's press does not reach the switch in a grouped form by itself.
        .accessibilityAction { flip.wrappedValue = !on }
    case "menu":
      Picker(item.label ?? "", selection: pick) { options }.pickerStyle(.menu).labelsHidden().fixedSize()
    case "choice":
      choice
    case "button":
      button
    case "field":
      FieldView(model: model, item: item)
    case "colors":
      HStack(spacing: 5) {
        ForEach(Array((item.colors ?? []).enumerated()), id: \.offset) { _, colour in
          RoundedRectangle(cornerRadius: 5).fill(Color(hex: colour)).frame(width: 22, height: 22)
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(.primary.opacity(0.15)))
            .help(colour)
        }
      }
    case "image":
      if let svg = item.svg, let code = image(svg: svg) {
        Image(nsImage: code).resizable().interpolation(.none).scaledToFit().frame(width: 168, height: 168)
          .padding(10).background(.white, in: RoundedRectangle(cornerRadius: 10))
      }
    default:
      Text(item.text ?? "").font(item.mono == true ? .body.monospaced() : .body).foregroundStyle(.secondary).textSelection(.enabled)
    }
  }

  private var options: some View {
    ForEach(item.options ?? [], id: \.value) { Text($0.label).tag($0.value) }
  }

  @ViewBuilder private var choice: some View {
    let all = item.options ?? []
    if item.look == "tiles" {
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 128), spacing: 14)], spacing: 14) {
        ForEach(all, id: \.value) { o in
          Button { pick.wrappedValue = o.value } label: { ThemeTile(option: o, on: o.value == value) }
            .buttonStyle(.plain)
            .accessibilityLabel(o.label)
            .accessibilityAddTraits(o.value == value ? .isSelected : [])
        }
      }
      .padding(.vertical, 6)
    } else if item.look == "swatches" {
      HStack(spacing: 8) {
        ForEach(all, id: \.value) { o in
          Button { pick.wrappedValue = o.value } label: {
            Circle().fill(Color(hex: o.colors?.first ?? "#808080")).frame(width: 16, height: 16)
              .overlay { if o.value == value { Circle().fill(.white).frame(width: 6, height: 6) } }
              .overlay(Circle().strokeBorder(.primary.opacity(0.15)))
          }
          .buttonStyle(.plain)
          .help(o.label)
          .accessibilityLabel(o.label)
          .accessibilityAddTraits(o.value == value ? .isSelected : [])
        }
      }
    } else if all.count > 4 || all.reduce(0, { $0 + $1.label.count }) > 40 {
      // Too wide for segments: a pop-up, as System Settings does.
      Picker(item.label ?? "", selection: pick) { options }.pickerStyle(.menu).labelsHidden().fixedSize()
    } else {
      Picker(item.label ?? "", selection: pick) { options }.pickerStyle(.segmented).labelsHidden().fixedSize()
    }
  }

  @ViewBuilder private var button: some View {
    let press = { model.press(item.ref) }
    let label = item.label ?? ""
    switch item.role {
    case "primary": Button(label, action: press).buttonStyle(.borderedProminent).help(item.help ?? "")
    case "danger": Button(role: .destructive, action: press) { Text(label).foregroundStyle(.red) }.help(item.help ?? "")
    case "link": Button(label, action: press).buttonStyle(.link).help(item.help ?? "")
    default: Button(label, action: press).help(item.help ?? "")
    }
  }
}

/// A theme on a small window, in its own colours.
struct ThemeTile: View {
  let option: PageOption
  let on: Bool

  var body: some View {
    let c = (option.colors ?? []).map { Color(hex: $0) }
    VStack(spacing: 6) {
      if c.count == 5 {
        HStack(spacing: 5) {
          ForEach(0..<2, id: \.self) { pane in
            VStack(alignment: .leading, spacing: 5) {
              Capsule().fill(c[2]).frame(width: 26, height: 4)
              Capsule().fill(c[3]).frame(height: 3)
              Capsule().fill(c[3]).frame(width: 30, height: 3)
              Spacer(minLength: 0)
              Capsule().fill(pane == 0 ? c[4] : c[3]).frame(width: 18, height: 4)
            }
            .padding(7).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(c[1], in: RoundedRectangle(cornerRadius: 5))
          }
        }
        .padding(6).frame(height: 78).background(c[0], in: RoundedRectangle(cornerRadius: 9))
        .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(.primary.opacity(0.12)))
        .padding(3)
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.accentColor, lineWidth: on ? 3 : 0))
      }
      Text(option.label).font(.callout).fontWeight(on ? .semibold : .regular).lineLimit(1)
    }
    .contentShape(Rectangle())
  }
}

struct FieldView: View {
  @ObservedObject var model: SettingsModel
  let item: PageItem
  @State private var draft = ""
  @State private var typed = Date.distantPast
  @FocusState private var focused: Bool

  var body: some View {
    Group {
      if item.type == "password" {
        SecureField(item.label ?? "", text: $draft, prompt: prompt)
      } else {
        TextField(item.label ?? "", text: $draft, prompt: prompt)
      }
    }
    .labelsHidden()
    .textFieldStyle(.roundedBorder)
    .multilineTextAlignment(item.type == "number" ? .trailing : .leading)
    .frame(minWidth: item.type == "number" ? 60 : 180, maxWidth: item.type == "number" ? 72 : 320)
    .focused($focused)
    .onAppear { draft = item.value ?? "" }
    .onChange(of: draft) { next in
      guard focused, next != item.value else { return }
      typed = Date()
      model.input(item.ref, next)
    }
    .onChange(of: item.value) { next in
      // While you type, what comes back is what you typed a moment ago.
      if !focused || Date().timeIntervalSince(typed) > 0.5 { draft = next ?? "" }
    }
    .onChange(of: focused) { if !$0 { model.field("leave", item.ref) } }
    .onSubmit {
      typed = .distantPast
      model.field("enter", item.ref)
    }
    .onExitCommand { model.field("escape", item.ref) }
  }

  private var prompt: Text? { item.placeholder.flatMap { $0.isEmpty ? nil : Text($0) } }
}

// MARK: - Forms

struct RowView: View {
  @ObservedObject var model: SettingsModel
  let row: PageRow

  private var wide: Bool { row.items.contains { $0.look == "tiles" || $0.kind == "image" } }

  var body: some View {
    if row.title.isEmpty, row.items.contains(where: { $0.kind == "field" }) {
      // A small form: a line for each field, then its buttons.
      ForEach(row.items.filter { $0.kind != "button" }) { item in
        if item.kind == "text" {
          Text(item.text ?? "").font(.callout).foregroundStyle(.secondary)
        } else {
          LabeledContent(item.label ?? "") { ItemView(model: model, item: item) }
        }
      }
      HStack {
        Spacer()
        items(row.items.filter { $0.kind == "button" })
      }
    } else if wide || row.items.count > 3 {
      VStack(alignment: .leading, spacing: 10) {
        if !row.title.isEmpty || !row.hint.isEmpty { label }
        ForEach(row.items.filter { $0.look == "tiles" || $0.kind == "image" }) { ItemView(model: model, item: $0).frame(maxWidth: .infinity) }
        let rest = row.items.filter { $0.look != "tiles" && $0.kind != "image" }
        if !rest.isEmpty {
          HStack {
            Spacer()
            items(rest)
          }
        }
      }
    } else if row.title.isEmpty {
      // A hint with its control, or words and what they name.
      LabeledContent {
        HStack(spacing: 8) { items(row.hint.isEmpty ? Array(row.items.dropFirst()) : row.items) }
      } label: {
        if row.hint.isEmpty, let first = row.items.first { ItemView(model: model, item: first) } else { label }
      }
    } else {
      LabeledContent {
        HStack(spacing: 8) { items(row.items) }
      } label: {
        label
      }
    }
  }

  private func items(_ all: [PageItem]) -> some View {
    ForEach(all) { ItemView(model: model, item: $0) }
  }

  @ViewBuilder private var label: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let opens = row.opens {
        if let open = row.open {
          Button { model.press(opens) } label: {
            HStack(spacing: 6) {
              Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.secondary).rotationEffect(.degrees(open ? 90 : 0))
              Text(row.title)
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityValue(open ? "expanded" : "collapsed")
        } else {
          Button(row.title) { model.press(opens) }.buttonStyle(.link)
        }
      } else if !row.title.isEmpty {
        Text(row.title)
      }
      if !row.hint.isEmpty {
        Text(row.hint).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

struct PageForm: View {
  @ObservedObject var model: SettingsModel

  var body: some View {
    if let view = model.view, let blocks = view.page.blocks {
      Form {
        ForEach(blocks) { block in
          if block.kind == "text" {
            words(block)
          } else if view.tab == "about", block.ref == blocks.first?.ref {
            hero(block)
          } else {
            section(block)
          }
        }
      }
      .formStyle(.grouped)
      // Each page starts at its top.
      .id(view.tab)
    }
  }

  private func words(_ block: PageBlock) -> some View {
    Section {
      if block.tone == "error" {
        Label(block.text ?? "", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red)
      }
    } footer: {
      if block.tone != "error" { note(block.text ?? "") }
    }
  }

  private func section(_ block: PageBlock) -> some View {
    Section {
      ForEach(block.rows ?? []) { RowView(model: model, row: $0) }
    } header: {
      if let title = block.title, !title.isEmpty {
        HStack {
          Text(title)
          Spacer()
          ForEach(block.head ?? []) { ItemView(model: model, item: $0).font(.body) }
        }
      }
    } footer: {
      if let notes = block.notes, !notes.isEmpty {
        VStack(alignment: .leading, spacing: 6) { ForEach(notes, id: \.self) { note($0) } }
      }
    }
  }

  private func note(_ text: String) -> some View {
    Text(text).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
  }

  /// The app's icon and name, its line and its versions.
  private func hero(_ block: PageBlock) -> some View {
    Section {
      VStack(spacing: 4) {
        Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 84, height: 84)
        Text("ttyl").font(.title.weight(.semibold))
        ForEach(block.notes ?? [], id: \.self) { Text($0).foregroundStyle(.secondary).textSelection(.enabled) }
      }
      .frame(maxWidth: .infinity).padding(.vertical, 8)
    }
  }
}

/// The page's own buttons, at the right of the toolbar.
struct PageActions: View {
  @ObservedObject var model: SettingsModel
  var body: some View {
    HStack(spacing: 8) { ForEach(model.view?.page.actions ?? []) { ItemView(model: model, item: $0) } }
  }
}

// MARK: - The window

/// The form over the web page. The web page stays in the window behind it,
/// out of sight: a hidden one would have its timers slowed.
final class DetailController: NSViewController {
  let web: NSView
  private let form: NSView
  private var aside: NSLayoutConstraint!

  init(web: NSView, form: NSView) {
    self.web = web
    self.form = form
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { fatalError("not from a nib") }

  override func loadView() {
    let view = NSView()
    view.wantsLayer = true
    view.layer?.masksToBounds = true
    for v in [web, form] {
      v.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(v)
    }
    aside = web.leadingAnchor.constraint(equalTo: view.leadingAnchor)
    NSLayoutConstraint.activate([
      aside,
      web.widthAnchor.constraint(equalTo: view.widthAnchor),
      web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      form.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      form.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      form.topAnchor.constraint(equalTo: view.topAnchor),
      form.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    // The page inside keeps the size the window opened with unless it's pinned.
    for page in web.subviews {
      page.translatesAutoresizingMaskIntoConstraints = false
      NSLayoutConstraint.activate([
        page.leadingAnchor.constraint(equalTo: web.leadingAnchor),
        page.trailingAnchor.constraint(equalTo: web.trailingAnchor),
        page.topAnchor.constraint(equalTo: web.topAnchor),
        page.bottomAnchor.constraint(equalTo: web.bottomAnchor),
      ])
    }
    self.view = view
    show(native: true)
  }

  func show(native: Bool) {
    form.isHidden = !native
    aside.constant = native ? 20_000 : 0
    web.setAccessibilityHidden(native)
  }
}

final class SettingsShell: NSObject, NSToolbarDelegate {
  static var current: SettingsShell?

  private weak var window: NSWindow?
  private let model: SettingsModel
  private let detail: DetailController
  private var travel: NSToolbarItemGroup?
  private var keys: Any?
  private var closing: NSObjectProtocol?

  private static let travelId = NSToolbarItem.Identifier("ttyl.settings.travel")
  private static let actionsId = NSToolbarItem.Identifier("ttyl.settings.actions")

  init(window: NSWindow, web: NSView, act: @escaping ([String: String]) -> Void) {
    self.window = window
    model = SettingsModel(act: act)
    let form = NSHostingView(rootView: PageForm(model: model))
    form.sizingOptions = []
    detail = DetailController(web: web, form: form)
    super.init()

    let frame = window.frame
    // The web view inside is see-through; the window isn't.
    window.isOpaque = true
    window.backgroundColor = .windowBackgroundColor
    // The page's view leaves the window below; the window library expects some
    // content view in it at every resize.
    window.contentView = NSView(frame: web.frame)
    let side = NSHostingController(rootView: Sidebar(model: model))
    side.sizingOptions = []
    let split = NSSplitViewController()
    let sidebar = NSSplitViewItem(sidebarWithViewController: side)
    sidebar.minimumThickness = 210
    sidebar.maximumThickness = 260
    sidebar.canCollapse = false
    let body = NSSplitViewItem(viewController: detail)
    body.minimumThickness = 480
    split.addSplitViewItem(sidebar)
    split.addSplitViewItem(body)
    window.styleMask.insert(.fullSizeContentView)
    window.contentViewController = split
    window.setFrame(frame, display: false)

    let toolbar = NSToolbar(identifier: "ttyl.settings")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    toolbar.allowsUserCustomization = false
    window.toolbar = toolbar
    window.toolbarStyle = .unified
    window.layoutIfNeeded()
    // Nothing takes the keys until the owner picks it; ⌘F searches.
    window.initialFirstResponder = detail.view
    DispatchQueue.main.async { [weak window] in window?.makeFirstResponder(nil) }

    keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] in self?.key($0) ?? $0 }
    closing = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak self] _ in
      self?.end()
    }
  }

  func show(_ view: PageView) {
    model.show(view)
    detail.show(native: view.page.blocks != nil)
    slot(!view.page.actions.isEmpty)
    window?.title = view.page.title
    window?.appearance = view.scheme == "auto" ? nil : NSAppearance(named: view.scheme == "dark" ? .darkAqua : .aqua)
    if let travel {
      for (item, (on, name)) in zip(travel.subitems, [(!model.behind.isEmpty, view.words.back), (!model.ahead.isEmpty, view.words.forward)]) {
        item.isEnabled = on
        item.label = name
        item.toolTip = name
      }
    }
  }

  /// The slot for the page's buttons is there only when it has some.
  private func slot(_ wanted: Bool) {
    guard let toolbar = window?.toolbar else { return }
    let at = toolbar.items.firstIndex { $0.itemIdentifier == Self.actionsId }
    if wanted, at == nil { toolbar.insertItem(withItemIdentifier: Self.actionsId, at: toolbar.items.count) }
    if !wanted, let at { toolbar.removeItem(at: at) }
  }

  private func end() {
    if let keys { NSEvent.removeMonitor(keys) }
    if let closing { NotificationCenter.default.removeObserver(closing) }
    keys = nil
    if SettingsShell.current === self { SettingsShell.current = nil }
  }

  /// ⌘F searches, ⌘[ and ⌘] go back and forward, Esc closes outside a field.
  private func key(_ event: NSEvent) -> NSEvent? {
    guard let window, event.window === window else { return event }
    let held = event.modifierFlags.intersection([.command, .option, .control, .shift])
    switch (held, event.charactersIgnoringModifiers) {
    case (.command, "f"): model.searching = true
    case (.command, "["): model.go(back: true)
    case (.command, "]"): model.go(back: false)
    case ([], "\u{1b}"):
      // A field undoes first, and a web page with the focus closes what it has open first.
      if window.firstResponder is NSText { return event }
      if model.view?.page.blocks == nil, let at = window.firstResponder as? NSView, at.isDescendant(of: detail.web) { return event }
      window.performClose(nil)
    default: return event
    }
    return nil
  }

  @objc private func travelled(_ sender: NSToolbarItemGroup) {
    model.go(back: sender.selectedIndex == 0)
  }

  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(toolbar) + [Self.actionsId] }

  func toolbarDefaultItemIdentifiers(_: NSToolbar) -> [NSToolbarItem.Identifier] {
    [.sidebarTrackingSeparator, Self.travelId, .flexibleSpace]
  }

  func toolbar(_: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar _: Bool) -> NSToolbarItem? {
    if id == Self.travelId {
      let images = ["chevron.left", "chevron.right"].map { NSImage(systemSymbolName: $0, accessibilityDescription: nil)! }
      let group = NSToolbarItemGroup(itemIdentifier: id, images: images, selectionMode: .momentary, labels: nil, target: self, action: #selector(travelled))
      group.isNavigational = true
      group.autovalidates = false
      group.subitems.forEach { $0.autovalidates = false; $0.isEnabled = false }
      travel = group
      return group
    }
    guard id == Self.actionsId else { return nil }
    let item = NSToolbarItem(itemIdentifier: id)
    item.view = NSHostingView(rootView: PageActions(model: model))
    return item
  }
}

// MARK: - From Rust (src/native_settings.rs)

public typealias ActCallback = @convention(c) (UnsafePointer<CChar>) -> Void

/// Puts the sidebar and the forms around the web page in `window`, an
/// `NSWindow`. On the main thread.
@_cdecl("ttyl_settings_attach")
public func ttylSettingsAttach(_ window: UnsafeMutableRawPointer, _ act: @escaping ActCallback) {
  let window = Unmanaged<NSWindow>.fromOpaque(window).takeUnretainedValue()
  guard let web = window.contentView else { return }
  SettingsShell.current = SettingsShell(window: window, web: web) { said in
    guard let json = try? JSONSerialization.data(withJSONObject: said) else { return }
    String(decoding: json, as: UTF8.self).withCString(act)
  }
}

/// Shows what the page says it holds, as JSON. False when it isn't a page
/// this window knows. On the main thread.
@_cdecl("ttyl_settings_show")
public func ttylSettingsShow(_ json: UnsafePointer<CChar>) -> Bool {
  guard let view = try? JSONDecoder().decode(PageView.self, from: Data(String(cString: json).utf8)) else { return false }
  SettingsShell.current?.show(view)
  return true
}
