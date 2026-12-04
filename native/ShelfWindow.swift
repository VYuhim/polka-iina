import AppKit
import WebKit

// IINA's exec API provides stdout, but not stdin. Atomic, numbered messages in a
// per-launch directory preserve order and Unicode, including very large selections.
// The directory source wakes only on a change; stdout carries short ASCII wakeups.
final class Mailbox {
  let directory: URL
  var receive: (([String: Any]) -> Void)?
  private var outgoing = 0
  private let watcher: DispatchSourceFileSystemObject

  init(_ directory: URL) throws {
    self.directory = directory
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    let fd = Darwin.open(directory.path, O_EVTONLY)
    guard fd >= 0 else { throw CocoaError(.fileReadUnknown) }
    watcher = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: .write, queue: .main)
    watcher.setCancelHandler { Darwin.close(fd) }
    watcher.setEventHandler { [weak self] in self?.drain() }
    watcher.resume()
  }

  func signal(_ line: String) { FileHandle.standardOutput.write(Data((line + "\n").utf8)) }

  @discardableResult
  func send(_ name: String, _ data: Any = [String: Any]()) -> Bool {
    do {
      let bytes = try JSONSerialization.data(withJSONObject: ["name": name, "data": data])
      outgoing += 1
      let key = "out-\(outgoing)"
      try bytes.write(to: directory.appendingPathComponent(key), options: .atomic)
      signal(key)
      return true
    } catch {
      NSLog("Полка: %@", error.localizedDescription)
      return false
    }
  }

  private func drain() {
    // IINA commits each file with an atomic rename. Drain the messages that
    // actually arrived; a stale/missing sequence must never strand "close".
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path) else { return }
    let numbers = names.filter { $0.hasPrefix("in-") }.compactMap { Int($0.dropFirst(3)) }.sorted()
    for n in numbers {
      let url = directory.appendingPathComponent("in-\(n)")
      guard let bytes = try? Data(contentsOf: url) else { continue }
      try? FileManager.default.removeItem(at: url)
      if let message = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] { receive?(message) }
    }
  }

  func finish() {
    watcher.cancel()
    try? FileManager.default.removeItem(at: directory)
  }
}

final class ShelfApp: NSObject, NSApplicationDelegate, NSWindowDelegate, NSToolbarDelegate, NSMenuItemValidation, WKScriptMessageHandler, WKNavigationDelegate {
  private enum WebState { case loading, waitingForReady, shelf, openingSearch, search }

  private let mail: Mailbox
  private let parent: NSRunningApplication
  private let ui = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("ui")
  private let parentExit: DispatchSourceProcess
  private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 840, height: 515),
                                styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                backing: .buffered, defer: false)
  private var web: WKWebView!
  private let add = NSMenuToolbarItem(itemIdentifier: NSToolbarItem.Identifier("add-to-shelf"))
  private var webState = WebState.loading {
    didSet { add.isEnabled = canAddToShelf }
  }
  private var panel: NSOpenPanel? {
    didSet { add.isEnabled = canAddToShelf }
  }
  private var canAddToShelf: Bool { webState == .shelf && panel == nil }

  init(_ mail: Mailbox, _ parent: NSRunningApplication) {
    self.mail = mail
    self.parent = parent
    parentExit = DispatchSource.makeProcessSource(identifier: parent.processIdentifier, eventMask: .exit, queue: .main)
    super.init()
    parentExit.setEventHandler { NSApp.terminate(nil) }
    parentExit.resume()
    mail.receive = { [weak self] in self?.handle($0) }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let bridge = """
      (() => {
        const listeners = new Map();
        window.iina = {
          nativeChrome: true,
          onMessage: (name, fn) => listeners.set(name, fn),
          postMessage: (name, data = {}) => webkit.messageHandlers.shelf.postMessage({name, data}),
          deliver: (name, data) => listeners.get(name)?.(data)
        };
      })();
      """
    config.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    config.userContentController.add(self, name: "shelf")
    web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    window.contentView = web
    window.delegate = self
    window.isReleasedWhenClosed = false
    window.title = "Полка"
    window.subtitle = "Медиатека IINA"
    window.minSize = NSSize(width: 320, height: 300)
    // Keep the entire toolbar in AppKit's non-client area: the WebView never
    // receives a mouse-down on the title, subtitle or empty toolbar space.
    let toolbar = NSToolbar(identifier: "Library")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    window.toolbarStyle = .unified
    window.toolbar = toolbar
    window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 840, height: 568)), display: false)
    window.center()
    window.setFrameAutosaveName("ShelfLibrary")
    window.appearance = NSAppearance(named: .darkAqua)
    makeMenus()
    mail.signal("up")
    web.loadFileURL(ui.appendingPathComponent("index.html"), allowingReadAccessTo: ui)
    present()
  }

  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { [.flexibleSpace, add.itemIdentifier] }
  func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarAllowedItemIdentifiers(toolbar) }
  func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
    guard id == add.itemIdentifier else { return nil }
    add.label = "Добавить на полку"
    add.toolTip = add.label
    add.image = NSImage(systemSymbolName: "plus", accessibilityDescription: add.label)
    add.showsIndicator = false
    add.menu = makeAddMenu()
    add.autovalidates = false
    add.isEnabled = canAddToShelf
    return add
  }

  func validateMenuItem(_ item: NSMenuItem) -> Bool {
    switch item.action {
    case #selector(addToShelf), #selector(pasteMagnet), #selector(openTorrentSearch): return canAddToShelf
    default: return true
    }
  }

  private func makeAddMenu() -> NSMenu {
    let menu = NSMenu(title: add.label)
    let items = [
      ("Папка или файл .torrent…", #selector(addToShelf), NSImage(systemSymbolName: "folder", accessibilityDescription: nil)),
      ("Magnet ссылка", #selector(pasteMagnet), magnetIcon()),
      ("Найти торрент…", #selector(openTorrentSearch), NSImage(systemSymbolName: "magnifyingglass", accessibilityDescription: nil)),
    ]
    for (title, action, image) in items {
      let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
      item.target = self
      item.image = image
      item.image?.isTemplate = true
    }
    return menu
  }

  private func magnetIcon() -> NSImage {
    // SF Symbols does not provide a magnet. Draw a monochrome menu template.
    NSImage(size: NSSize(width: 16, height: 16), flipped: false) { _ in
      let path = NSBezierPath()
      path.move(to: NSPoint(x: 3, y: 3))
      path.line(to: NSPoint(x: 3, y: 8))
      path.appendArc(withCenter: NSPoint(x: 8, y: 8), radius: 5, startAngle: 180, endAngle: 0, clockwise: true)
      path.line(to: NSPoint(x: 13, y: 3))
      path.line(to: NSPoint(x: 10, y: 3))
      path.line(to: NSPoint(x: 10, y: 8))
      path.appendArc(withCenter: NSPoint(x: 8, y: 8), radius: 2, startAngle: 0, endAngle: 180, clockwise: false)
      path.line(to: NSPoint(x: 6, y: 3))
      path.close()
      path.move(to: NSPoint(x: 3, y: 6))
      path.line(to: NSPoint(x: 6, y: 6))
      path.move(to: NSPoint(x: 10, y: 6))
      path.line(to: NSPoint(x: 13, y: 6))
      NSColor.black.setStroke()
      path.lineWidth = 1.1
      path.lineJoinStyle = .round
      path.stroke()
      return true
    }
  }

  private func makeMenus() {
    let bar = NSMenu()
    func submenu(_ name: String) -> NSMenu {
      let sub = NSMenu(title: name)
      let slot = NSMenuItem(title: name, action: nil, keyEquivalent: "")
      slot.submenu = sub
      bar.addItem(slot)
      return sub
    }
    let appMenu = submenu("Полка")
    appMenu.addItem(withTitle: "Завершить IINA и Полку", action: #selector(quitPlayer), keyEquivalent: "q").target = self
    let files = submenu("Файл")
    files.addItem(withTitle: "Добавить на полку…", action: #selector(addToShelf), keyEquivalent: "o").target = self
    let edit = submenu("Правка")
    for (name, selector, key) in [("Отменить", "undo:", "z"), ("Вырезать", "cut:", "x"),
                                  ("Скопировать", "copy:", "c"), ("Вставить", "paste:", "v"),
                                  ("Выбрать всё", "selectAll:", "a")] {
      edit.addItem(withTitle: name, action: NSSelectorFromString(selector), keyEquivalent: key)
    }
    edit.addItem(withTitle: "Найти в папке…", action: #selector(findVideo), keyEquivalent: "f").target = self
    let windows = submenu("Окно")
    windows.addItem(withTitle: "Свернуть", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(withTitle: "Закрыть", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    NSApp.windowsMenu = windows
    NSApp.mainMenu = bar
  }

  @objc private func quitPlayer() { parent.terminate(); NSApp.terminate(nil) }
  @objc private func findVideo() { deliver("focus-search", [:]) }
  @objc private func pasteMagnet() {
    guard canAddToShelf else { return }
    mail.send("paste-magnet")
  }
  @objc private func openTorrentSearch() {
    guard canAddToShelf else { return }
    // Block AppKit actions while WebKit opens the dialog and reports its actual visibility.
    webState = .openingSearch
    deliver("open-torrent-search", [:])
  }
  @objc private func addToShelf() {
    guard canAddToShelf else { return }
    let chooser = CollectionPicker()
    panel = chooser.panel
    chooser.panel.beginSheetModal(for: window) { [weak self] response in
      defer { self?.panel = nil }
      switch chooser.result(for: response) {
      case .picked(let selection): self?.mail.send("collection-picked", selection)
      case .invalid: self?.mail.send("collection-picker-error")
      case .cancelled: break
      }
    }
  }

  private func present() {
    if window.isMiniaturized { window.deminiaturize(nil) }
    NSApp.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(web)
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { present(); return false }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func windowWillClose(_ notification: Notification) { mail.signal("closing") }
  func applicationWillTerminate(_ notification: Notification) {
    mail.finish()
    mail.signal("closed")
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], let name = body["name"] as? String else { return }
    let data = body["data"] ?? [:]
    switch name {
    case "ready":
      guard webState == .waitingForReady else { return }
      mail.send(name, data)
      webState = .shelf
    case "torrent-search-visibility":
      guard webState != .loading, webState != .waitingForReady,
            let visible = (data as? [String: Any])?["visible"] as? Bool else { return }
      webState = visible ? .search : .shelf
    case "add-to-shelf":
      addToShelf()
    case "paste-magnet":
      if canAddToShelf { mail.send(name, data) }
    case "import-search-torrent":
      if !mail.send(name, data) { deliver("torrent-search-import-transport-error", data) }
    default:
      mail.send(name, data)
    }
  }
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    decisionHandler(action.request.url?.standardizedFileURL == ui.appendingPathComponent("index.html").standardizedFileURL ? .allow : .cancel)
  }
  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    // Discard readiness and modal messages from the outgoing page until the new document commits.
    webState = .loading
  }
  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    webState = .waitingForReady
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webState = .loading
    webView.reload()
  }

  private func deliver(_ name: String, _ data: Any) {
    web.callAsyncJavaScript("window.iina.deliver(name, data)", arguments: ["name": name, "data": data], in: nil, in: .page, completionHandler: nil)
  }
  private func handle(_ message: [String: Any]) {
    switch message["kind"] as? String {
    case "show": present()
    case "close":
      parent.activate(options: [])
      NSApp.terminate(nil)
    case "message":
      guard let name = message["name"] as? String else { return }
      if let light = message["appearance"] as? String {
        window.appearance = NSAppearance(named: light == "light" ? .aqua : .darkAqua)
      }
      deliver(name, message["data"] ?? [:])
    default: break
    }
  }
}

@main
enum ShelfWindow {
  static func main() throws {
    guard CommandLine.arguments.count == 2, let parent = NSRunningApplication(processIdentifier: getppid()),
          parent.bundleIdentifier == "com.colliderli.iina" else { exit(1) }
    let mail = try Mailbox(URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true))
    let application = NSApplication.shared
    application.setActivationPolicy(.regular)
    let delegate = ShelfApp(mail, parent)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
  }
}
