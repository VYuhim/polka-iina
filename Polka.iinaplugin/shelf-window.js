// IINA 1.5.1 standalone windows lack NSWindow.StyleMask.miniaturizable.
// The bundled AppKit host owns only the window. All library and player state
// still belongs to this plugin. Keep the stock window usable if the helper fails.
const { createCollectionPicker } = require("./collection-picker.js");

function createShelfWindow(onMessage, onReady, sourcePath, onMain) {
  const { file, utils, standaloneWindow: fallback } = iina;
  const binary = `${sourcePath.slice(0, sourcePath.lastIndexOf("/"))}/ShelfWindow.app/Contents/MacOS/ShelfWindow`;
  const picker = createCollectionPicker(sourcePath, onMain, () => fallback.isOpen(), onMessage);
  let session = null;
  // A new document can reuse search request IDs in the same window.
  let windowSession = 0;
  let fallbackMounted = false;
  let fallbackReady = false;

  function useFallback(reason) {
    iina.console.warn(`Не удалось открыть системное окно Полки: ${reason}`);
    if (!fallbackMounted) {
      fallback.loadFile("ui/index.html");
      fallback.setProperty({ title: "Медиатека", resizable: true });
      fallback.setFrame(840, 568, null, null);
      for (const name of [
        "ready", "refresh", "add-to-shelf", "paste-magnet",
        "open-torrent-search", "search-torrents", "save-torrent-search-source", "request-torrent-search-state", "import-search-torrent",
        "cancel-start", "resume-downloads", "clear-cache", "select", "remove", "episode-action",
        "batch-action", "open-audio-menu", "select-audio", "audio-retry",
      ]) {
        // Native input already enters through queued stdout. The fallback must
        // share that order with player reports before it changes or reads state.
        fallback.onMessage(name, (data) => onMain(() => {
          if (name === "ready") {
            windowSession++;
            fallbackReady = true;
          }
          if (name === "add-to-shelf") picker.open();
          else onMessage(name, data);
        }));
      }
      fallbackMounted = true;
    }
    openFallback();
  }

  function openFallback() {
    // A manual close followed by a reopen can happen between visibility polls.
    const wasClosed = !fallback.isOpen();
    if (wasClosed) {
      windowSession++;
      picker.revoke();
    }
    fallback.open();
    if (fallbackReady) {
      if (wasClosed) fallback.postMessage("close-torrent-search", {});
      onReady();
    }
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
        // Swift can remove the mailbox before this chunk (including "closed")
        // is processed, or while an outgoing message is being read.
        if (!file.exists(path)) continue;
        let value;
        try {
          value = JSON.parse(file.read(path));
          file.delete(path);
        } catch (error) {
          if (error instanceof SyntaxError || file.exists(path)) {
            iina.console.error(`Не удалось прочитать сообщение окна Полки (${line}): ${error}`);
          }
          continue;
        }
        try {
          if (value.name === "ready") {
            windowSession++;
            s.ready = true;
            clearTimeout(s.handshake);
          }
          onMessage(value.name, value.data);
        } catch (error) {
          iina.console.error(`Не удалось обработать сообщение окна Полки (${line}): ${error}`);
        }
      }
    }
  }

  function finished(s, error) {
    clearTimeout(s.handshake);
    if (s !== session) return;
    session = null;
    if (s.again) open();
    else if (error && !s.closing) useFallback(error);
  }

  function startTimedOut(s) {
    if (s !== session || s.ready) return;
    // IINA can queue exec's exit callback behind the long-lived download engine.
    // Retire this launch. A late "up" still gets its own "close" via opened().
    const needsWindow = !s.closing || s.again;
    s.closing = true;
    session = null;
    if (s.up) {
      try { write(s, { kind: "close" }); }
      catch { /* The helper may have already removed its mailbox on exit. */ }
    }
    if (needsWindow) useFallback("системное окно не сообщило о готовности");
  }

  function open() {
    if (fallbackMounted) {
      openFallback();
    } else if (session) {
      if (session.closing) session.again = true;
      else if (session.up) {
        write(session, { kind: "show" });
        if (session.ready) onReady();
      }
    } else {
      const dir = `@tmp/window-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const s = session = { dir, next: 1, buffer: "", up: false, ready: false, closing: false, again: false };
      s.handshake = setTimeout(() => startTimedOut(s), 8000);
      utils.exec(binary, [utils.resolvePath(dir)], null, (chunk) => onMain(() => opened(s, chunk)))
        .then(({ status, stderr }) => onMain(() => finished(s, status ? stderr || `статус ${status}` : null)))
        .catch((error) => onMain(() => finished(s, String(error))));
    }
  }

  function isReady() {
    return fallbackMounted ? fallbackReady && fallback.isOpen() : Boolean(session?.ready && !session.closing);
  }

  return {
    open,
    isReady,
    readySession() { return isReady() ? windowSession : null; },
    isOpen() { return fallbackMounted ? fallback.isOpen() : session !== null && !session.closing; },
    close() {
      if (fallbackMounted) {
        picker.revoke();
        fallback.close();
      }
      else if (session && !session.closing) {
        session.closing = true;
        if (session.up) write(session, { kind: "close" });
      }
    },
    postMessage(name, data, chrome) {
      if (fallbackMounted) {
        if (fallbackReady && fallback.isOpen()) fallback.postMessage(name, data);
      } else if (session?.ready && !session.closing) write(session, { kind: "message", name, data, ...chrome });
    },
  };
}

module.exports = { createShelfWindow };
