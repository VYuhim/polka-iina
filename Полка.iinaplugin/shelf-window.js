const { onMain } = require("./main-queue.js");
// IINA 1.5.1 standalone windows lack NSWindow.StyleMask.miniaturizable.
// The bundled AppKit host owns only the window. All library and player state
// still belongs to this plugin. Keep the stock window usable if the helper fails.
function createShelfWindow(onMessage, onReady, sourcePath) {
  const { file, utils, standaloneWindow: fallback } = iina;
  const binary = `${sourcePath.slice(0, sourcePath.lastIndexOf("/"))}/ShelfWindow.app/Contents/MacOS/ShelfWindow`;
  let session = null;
  let fallbackMounted = false;

  function useFallback(reason) {
    iina.console.warn(`Не удалось открыть системное окно Полки: ${reason}`);
    if (!fallbackMounted) {
      fallback.loadFile("ui/index.html");
      fallback.setProperty({ title: "Медиатека", resizable: true });
      fallback.setFrame(840, 560, null, null);
      for (const name of ["ready", "refresh", "add", "add-torrent", "cancel-start", "clear-cache", "select", "remove", "episode-action", "batch-action"]) {
        fallback.onMessage(name, (data) => onMessage(name, data));
      }
      fallbackMounted = true;
    }
    fallback.open();
    onReady();
  }

  function write(s, message) {
    // Reserve before calling the host: a player reply or a resolver's stdout
    // can re-enter this JS context during file.write. A skipped number would
    // leave the window waiting forever for the next state/close message.
    const number = s.next++;
    file.write(`${s.dir}/in-${number}`, JSON.stringify(message));
  }

  function opened(s, chunk) {
    s.buffer += chunk;
    const lines = s.buffer.split("\n");
    s.buffer = lines.pop();
    for (const line of lines) {
      if (line === "up") {
        s.up = true;
        if (s.closing) write(s, { kind: "close" });
      } else if (line === "closing") {
        if (s.closing) continue;
        s.closing = true;
        onMessage("window-closing");
      } else if (line === "closed") {
        finished(s, null);
      } else if (/^out-\d+$/.test(line) && !s.closing) {
        const path = `${s.dir}/${line}`;
        const value = JSON.parse(file.read(path));
        file.delete(path);
        if (value.name === "ready") s.ready = true;
        onMessage(value.name, value.data);
      }
    }
  }

  function finished(s, error) {
    if (s !== session) return;
    session = null;
    if (s.again) open();
    else if (error && !s.closing) useFallback(error);
  }

  function open() {
    if (fallbackMounted) {
      fallback.open();
      onReady();
    } else if (session) {
      if (session.closing) session.again = true;
      else if (session.up) {
        write(session, { kind: "show" });
        if (session.ready) onReady();
      }
    } else {
      const dir = `@tmp/window-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const s = session = { dir, next: 1, buffer: "", up: false, ready: false, closing: false, again: false };
      utils.exec(binary, [utils.resolvePath(dir)], null, (chunk) => onMain(() => opened(s, chunk)))
        .then(({ status, stderr }) => onMain(() => finished(s, status ? stderr || `статус ${status}` : null)))
        .catch((error) => finished(s, String(error)));
    }
  }

  return {
    open,
    isReady() { return fallbackMounted ? fallback.isOpen() : Boolean(session?.ready && !session.closing); },
    isOpen() { return fallbackMounted ? fallback.isOpen() : session !== null && !session.closing; },
    close() {
      if (fallbackMounted) fallback.close();
      else if (session && !session.closing) {
        session.closing = true;
        if (session.up) write(session, { kind: "close" });
      }
    },
    postMessage(name, data, chrome) {
      if (fallbackMounted) fallback.postMessage(name, data);
      else if (session?.ready && !session.closing) write(session, { kind: "message", name, data, ...chrome });
    },
  };
}

module.exports = { createShelfWindow };
