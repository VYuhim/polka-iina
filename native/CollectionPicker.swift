import AppKit
import UniformTypeIdentifiers

final class CollectionPicker {
  enum Result {
    case picked([String: String]), cancelled, invalid
  }

  let panel = NSOpenPanel()

  init() {
    panel.canChooseDirectories = true
    panel.canChooseFiles = true
    panel.allowsMultipleSelection = false
    panel.canCreateDirectories = false
    if let type = UTType(filenameExtension: "torrent") {
      panel.allowedContentTypes = [type]
    }
    panel.prompt = "Добавить"
    panel.message = "Выберите папку с видео или файл .torrent"
  }

  func result(for response: NSApplication.ModalResponse) -> Result {
    guard response == .OK else { return .cancelled }
    guard let url = panel.url, url.isFileURL else { return .invalid }
    // The panel's URL may carry cached resource values for a vanished item.
    let file = FileManager.default
    var directory: ObjCBool = false
    guard file.fileExists(atPath: url.path, isDirectory: &directory), file.isReadableFile(atPath: url.path),
          directory.boolValue || url.pathExtension.lowercased() == "torrent" else { return .invalid }
    return .picked(["kind": directory.boolValue ? "folder" : "torrent", "path": url.path])
  }
}
