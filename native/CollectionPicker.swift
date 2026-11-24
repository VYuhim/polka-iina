import AppKit
import UniformTypeIdentifiers

enum CollectionPicker {
  enum Mode {
    case collection, folder, torrent
  }

  struct Selection {
    let path: String
    let kind: String

    init?(_ url: URL?, mode: Mode = .collection) {
      guard let url, url.isFileURL else { return nil }
      // The panel's URL may carry cached resource values for a vanished item.
      let file = FileManager.default
      var directory: ObjCBool = false
      guard file.fileExists(atPath: url.path, isDirectory: &directory), file.isReadableFile(atPath: url.path) else { return nil }
      if directory.boolValue {
        guard mode != .torrent else { return nil }
      } else {
        guard mode != .folder, url.pathExtension.lowercased() == "torrent" else { return nil }
      }
      path = url.path
      kind = directory.boolValue ? "folder" : "torrent"
    }
  }

  static func makePanel(_ mode: Mode = .collection) -> NSOpenPanel {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = mode != .torrent
    panel.canChooseFiles = mode != .folder
    panel.allowsMultipleSelection = false
    panel.canCreateDirectories = false
    if mode != .folder, let type = UTType(filenameExtension: "torrent") {
      panel.allowedContentTypes = [type]
    }
    panel.prompt = "Добавить"
    switch mode {
    case .collection: panel.message = "Выберите папку с видео или файл .torrent"
    case .folder: panel.message = "Выберите папку с видео"
    case .torrent: panel.message = "Выберите .torrent с фильмом или сериалом"
    }
    return panel
  }
}
