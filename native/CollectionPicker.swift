import AppKit
import UniformTypeIdentifiers

enum CollectionPicker {
  struct Selection {
    let path: String
    let kind: String

    init?(_ url: URL?) {
      guard let url, url.isFileURL else { return nil }
      // The panel's URL may carry cached resource values for a vanished item.
      let file = FileManager.default
      var directory: ObjCBool = false
      guard file.fileExists(atPath: url.path, isDirectory: &directory), file.isReadableFile(atPath: url.path) else { return nil }
      guard directory.boolValue || url.pathExtension.lowercased() == "torrent" else { return nil }
      path = url.path
      kind = directory.boolValue ? "folder" : "torrent"
    }
  }

  static func makePanel() -> NSOpenPanel {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = true
    panel.allowsMultipleSelection = false
    panel.canCreateDirectories = false
    if let type = UTType(filenameExtension: "torrent") {
      panel.allowedContentTypes = [type]
    }
    panel.prompt = "Добавить"
    panel.message = "Выберите папку с видео или файл .torrent"
    return panel
  }
}
