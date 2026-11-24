const { once, EventEmitter } = require("node:events");
const { resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const { replyFromShelfPicker } = require("../fixtures/shelf-picker.cjs");

// Run the global entry with IINA's fallback window hosted in WebKit.
async function connectShelf(page, player, { chooseFolder, runAudioReader, onState } = {}) {
  const menu = new Map(), incoming = new EventEmitter(), opened = new EventEmitter();
  let url, visible = false;
  const sendWindowMessage = (name, data) => incoming.emit(name, data);
  await page.exposeFunction("postToPlugin", sendWindowMessage);
  await page.addInitScript(() => {
    const listeners = new Map();
    window.iina = {
      onMessage: (name, fn) => listeners.set(name, fn),
      postMessage: (name, data = {}) => window.postToPlugin(name, data),
      deliver: (name, data) => listeners.get(name)?.(data),
    };
  });
  player.startGlobal({
    console,
    global: {
      onMessage: (name, fn) => player.sent.on(name, fn), createPlayerInstance: () => 1,
      postMessage: (id, name, value) => player.messages.emit(name, value),
    },
    menu: { item: (name, fn) => ({ name, fn }), addItem: ({ name, fn }) => menu.set(name, fn) },
    utils: {
      exec(binary, args, cwd, stdout) {
        const pick = chooseFolder ? { kind: "folder", path: chooseFolder } : undefined;
        if (replyFromShelfPicker(binary, args, stdout, pick)) return Promise.resolve({ status: 0 });
        if (binary.endsWith("/ShelfWindow")) return Promise.reject(new Error("Native window disabled in the mpv fixture"));
        if (binary.endsWith("/AudioTracks") && runAudioReader) return runAudioReader(args[0], stdout);
        return new Promise(() => {}); // No download service needed for a folder.
      },
    },
    standaloneWindow: {
      loadFile: path => { url = pathToFileURL(resolve("Polka.iinaplugin", path)).href; },
      onMessage: (name, fn) => incoming.on(name, fn),
      postMessage(name, data) {
        if (name === "state") onState?.(JSON.parse(decodeURIComponent(data.encoded)));
        return page.evaluate(([name, data]) => window.iina.deliver(name, data), [name, data]);
      },
      open() { visible = true; opened.emit("open"); }, close() { visible = false; },
      isOpen: () => visible, setProperty() {}, setFrame() {},
    },
  });
  return {
    sendWindowMessage,
    async open() {
      const shown = once(opened, "open", { signal: AbortSignal.timeout(5000) });
      menu.get("Открыть полку")();
      await shown;
      await page.goto(url);
    },
  };
}

module.exports = { connectShelf };
