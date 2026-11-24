function createCollectionPicker(modulePath, onMain, isOpen, onMessage) {
  const { file, utils } = iina;
  const binary = `${modulePath.slice(0, modulePath.lastIndexOf("/"))}/ShelfWindow.app/Contents/Helpers/ShelfPicker.app/Contents/MacOS/ShelfPicker`;
  let active = null;

  function revoke() {
    if (!active) return;
    const request = active;
    active = null;
    clearInterval(request.watch);
    file.delete(request.lease);
  }

  function owns(request) {
    if (request !== active) return false;
    if (isOpen()) return true;
    revoke();
    return false;
  }

  function fail(request) {
    if (!owns(request)) return;
    revoke();
    onMessage("collection-picker-error");
  }

  function receive(request, chunk) {
    if (!owns(request)) return;
    request.buffer += chunk;
    const lines = request.buffer.split("\n");
    request.buffer = lines.pop();
    for (const line of lines) {
      if (line === "ready") {
        request.ready = true;
        continue;
      }
      if (line === "cancel") revoke();
      else {
        let pick;
        try {
          const { path, kind } = JSON.parse(line);
          if (typeof path === "string" && ["folder", "torrent"].includes(kind)) {
            pick = { path: decodeURIComponent(path), kind };
          }
        } catch { /* Includes "error" and the supervisor's "exited" line. */ }
        if (!pick) fail(request);
        else {
          revoke();
          onMessage("collection-picked", pick);
        }
      }
      return;
    }
  }

  function open() {
    if (active || !isOpen()) return;
    const lease = `@tmp/picker-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    file.write(lease, "");
    const request = active = { lease, startBefore: Date.now() + 8000, ready: false, buffer: "" };
    // IINA has no close event for its standalone window. Observe visibility
    // while picking; the owner also revokes synchronously on close or reopen.
    request.watch = setInterval(() => {
      if (owns(request) && !request.ready && Date.now() >= request.startBefore) fail(request);
    }, 100);
    // IINA queues exec's completion behind TorrentStream. A tiny supervisor
    // writes a terminal line even when the picker crashes without replying.
    // The script is fixed; paths are passed as arguments, not interpolated.
    utils.exec("/bin/sh", ["-c", '"$1" "$2" "$3" "$PPID"; printf "exited\\n"', "shelf-picker",
      binary, utils.resolvePath(lease), String(request.startBefore)], null,
    chunk => onMain(() => receive(request, chunk))).catch(() => onMain(() => fail(request)));
  }

  return { open, revoke };
}

module.exports = { createCollectionPicker };
