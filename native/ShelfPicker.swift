import AppKit

// IINA's standalone window can't configure a mixed NSOpenPanel. Only the
// picker runs here: all collection state still belongs to the plugin.
@main
final class ShelfPicker: NSObject, NSApplicationDelegate {
  private let parent: NSRunningApplication
  private let lease: String
  private let startBefore: Date

  init(parent: NSRunningApplication, lease: String, startBefore: Date) {
    self.parent = parent
    self.lease = lease
    self.startBefore = startBefore
  }

  static func main() {
    let args = CommandLine.arguments
    guard args.count == 4, let milliseconds = Double(args[2]), milliseconds.isFinite,
          let pid = pid_t(args[3]), let parent = NSRunningApplication(processIdentifier: pid),
          parent.bundleIdentifier == "com.colliderli.iina" else { exit(1) }
    let lease = args[1]
    let startBefore = Date(timeIntervalSince1970: milliseconds / 1000)
    guard Date() < startBefore else { return }
    let fd = Darwin.open(lease, O_EVTONLY)
    guard fd >= 0 else { return }
    // JS owns the lease. Deleting it wakes this process even while AppKit is
    // waiting on the user; no process needs to be looked up or killed by name.
    let ownerClosed = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: .delete, queue: .main)
    ownerClosed.setEventHandler { NSApp.terminate(nil) }
    ownerClosed.setCancelHandler { Darwin.close(fd) }
    ownerClosed.resume()
    let parentExit = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
    parentExit.setEventHandler { exit(0) }
    parentExit.resume()
    defer { ownerClosed.cancel(); parentExit.cancel() }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let picker = ShelfPicker(parent: parent, lease: lease, startBefore: startBefore)
    app.delegate = picker
    withExtendedLifetime(picker) { app.run() }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let chooser = CollectionPicker()
    // The process can be started late or the lease can be revoked during launch.
    guard Date() < startBefore, FileManager.default.fileExists(atPath: lease) else {
      NSApp.terminate(nil)
      return
    }
    chooser.panel.begin { response in self.finish(chooser.result(for: response)) }
    chooser.panel.center()
    NSApp.activate(ignoringOtherApps: true)
    send("ready")
  }

  private func finish(_ result: CollectionPicker.Result) {
    defer { NSApp.terminate(nil) }
    guard FileManager.default.fileExists(atPath: lease) else { return }
    if NSApp.isActive { parent.activate(options: []) }
    switch result {
    case .cancelled: send("cancel")
    case .invalid: send("error")
    case .picked(let selection):
      // IINA decodes each stdout chunk separately, so keep the wire ASCII.
      let encoded = selection.compactMapValues { $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) }
      guard encoded.count == selection.count, let data = try? JSONSerialization.data(withJSONObject: encoded) else {
        send("error")
        return
      }
      FileHandle.standardOutput.write(data + Data([10]))
    }
  }

  private func send(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
  }
}
