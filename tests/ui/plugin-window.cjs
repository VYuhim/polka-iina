// Host the shipped global entry and WebView without touching IINA's profile.
// Model IINA's standalone window or the native window's stdout/mailbox protocol.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");
const { replyFromShelfPicker } = require("../fixtures/shelf-picker.cjs");

async function openPluginWindow(page, {
  media = {}, collectionPick, saved = {}, catalogs = {}, jobs = {}, nativeChrome = false, readAudio,
  serveAudio, playbackBase, runProcess, dataRoot, audioGate, importCatalog, replyToEngine, player, httpGet, routeWindowMessage,
  now,
}) {
  const root = path.resolve("Polka.iinaplugin");
  const receivers = new Map(), playerReceivers = new Map(), menuItems = new Map(), timers = [];
  const prefs = new Map(Object.entries({ libraryVersion: 2, ...saved }).map(([k, v]) => [k, JSON.stringify(v)]));
  const files = new Map(Object.entries(catalogs).map(([k, v]) => [k, JSON.stringify(v)]));
  let synced = new Map(prefs);
  const observed = { reads: [], engineCommands: [], torrentImports: [], players: [], playerMessages: [], windowMessages: [],
    pickerRuns: 0, prefs, files,
    savedPreferences: () => Object.fromEntries(Array.from(synced, ([key, value]) => [key, JSON.parse(value)])),
    sendPlayerMessage: (name, data) => playerReceivers.get(name)(structuredClone(data)),
  };
  const mounted = Promise.withResolvers();
  const downloadsReady = Promise.withResolvers();
  const resolvePath = p => p.replace(/^@(data|tmp)\//, (_, dir) => `${dataRoot ?? ""}/${dir}/`);
  if (dataRoot) fs.mkdirSync(path.join(dataRoot, "tmp"), { recursive: true });
  let mailbox;
  let windowProcess;
  let windowMessage = 0;
  let fallbackOpen = false;
  async function deliver(name, data) {
    try { await page.evaluate(([n, d]) => window.deliver(n, d), [name, data]); }
    catch (error) {
      if (page.isClosed() || error.message === "page.evaluate: Test ended.") return;
      throw error;
    }
    observed.windowMessages.push({ name, data });
    if (name === "state") observed.state = JSON.parse(decodeURIComponent(data.encoded));
  }
  const iina = {
    console,
    http: { get: httpGet },
    preferences: { get: k => prefs.get(k), set: (k, v) => prefs.set(k, v), sync() { synced = new Map(prefs); } },
    global: {
      onMessage(name, receive) {
        playerReceivers.set(name, receive);
        player?.sent.on(name, receive);
      },
      createPlayerInstance(options) { observed.players.push(options); return 1; },
      postMessage(id, name, data) {
        observed.playerMessages.push({ id, name, data });
        if (id === 1) player?.messages.emit(name, data);
      },
    },
    menu: { item: (name, action) => ({ name, action }), addItem: item => menuItems.set(item.name, item.action) },
    file: {
      list(dir) {
        if (dataRoot && fs.existsSync(dir)) {
          return fs.readdirSync(dir, { withFileTypes: true }).map(entry => ({ filename: entry.name, isDir: entry.isDirectory() }));
        }
        return Object.keys(media).filter(p => path.dirname(p) === dir).map(p => ({ filename: path.basename(p), isDir: false }));
      },
      exists: p => files.has(resolvePath(p)) || Object.hasOwn(media, resolvePath(p)) ||
        Boolean(dataRoot && fs.existsSync(resolvePath(p))),
      read(p) {
        const name = resolvePath(p);
        if (name === `${mailbox}/state`) downloadsReady.resolve();
        return files.get(name) ?? (dataRoot && fs.readFileSync(name, "utf8"));
      },
      delete(p) {
        const name = resolvePath(p);
        if (files.delete(name)) return;
        if (Object.hasOwn(media, name)) delete media[name];
        else if (dataRoot) fs.rmSync(name, { force: true });
      },
      write(p, contents) {
        const name = resolvePath(p);
        if (windowProcess && name.startsWith(windowProcess.dir + "/in-")) {
          const message = JSON.parse(contents);
          if (message.kind === "message") deliver(message.name, message.data).catch(() => {});
          else if (message.kind === "close") {
            const process = windowProcess;
            windowProcess = null;
            process.stdout("closed\n");
          }
        } else if (name.startsWith(mailbox + "/in-")) {
          const command = JSON.parse(contents);
          observed.engineCommands.push(command);
          if (runProcess) {
            fs.writeFileSync(name, contents);
            return;
          }
          const standardReply = command.op === "open" ? { base: playbackBase } : {};
          const reply = replyToEngine?.(command) ?? standardReply;
          const respond = value => files.set(name.replace("/in-", "/out-"), JSON.stringify(value));
          if (typeof reply.then === "function") reply.then(respond);
          else respond(reply);
        } else if (dataRoot) fs.writeFileSync(name, contents);
        else files.set(name, contents);
      },
    },
    utils: {
      resolvePath,
      async exec(binary, args, cwd, stdout) {
        const name = path.basename(binary);
        if (replyFromShelfPicker(binary, args, stdout, collectionPick)) {
          observed.pickerRuns++;
          return { status: 0 };
        }
        if (name === "TorrentStream") {
          if (args[0] === "manage") mailbox = args[4];
          if (["import", "import-magnet"].includes(args[0])) observed.torrentImports.push({ binary: name, args: [...args] });
        }
        if (runProcess && name !== "ShelfWindow") {
          if (name === "AudioTracks") observed.reads.push(args[0]);
          return runProcess(binary, args, stdout);
        }
        switch (name) {
          case "ShelfWindow":
            if (!nativeChrome) throw new Error("В этой копии доступно резервное окно");
            windowProcess = { dir: args[0], stdout };
            stdout("up\n");
            mounted.resolve();
            return new Promise(() => {});
          case "TorrentStream":
            if (args[0] === "serve" && serveAudio) return serveAudio(args, stdout);
            if (["import", "import-magnet"].includes(args[0]) && importCatalog) {
              const catalog = await importCatalog(args[3]);
              files.set(`${args[1]}/${catalog.hash}.json`, JSON.stringify(catalog));
              return { status: 0, stdout: JSON.stringify({ hash: catalog.hash }) + "\n" };
            }
            if (args[0] !== "manage") throw new Error(`Неожиданная команда: ${args}`);
            files.set(mailbox + "/state", JSON.stringify({ jobs }));
            return new Promise(() => {});
          case "AudioTracks": {
            observed.reads.push(args[0]);
            if (audioGate) await audioGate.hold(args[0]);
            const tracks = readAudio ? await readAudio(args[0]) : media[args[0]];
            const line = JSON.stringify(tracks ? { tracks } : { error: "Файл недоступен" }) + "\n";
            stdout?.(line);
            return { status: tracks ? 0 : 1, stdout: line, stderr: "" };
          }
          default: throw new Error(`Неожиданный процесс: ${binary}`);
        }
      },
    },
    standaloneWindow: {
      loadFile() {}, setProperty() {}, setFrame() {},
      open() { fallbackOpen = true; mounted.resolve(); },
      close() { fallbackOpen = false; },
      isOpen: () => fallbackOpen,
      onMessage: (name, fn) => receivers.set(name, fn),
      postMessage: deliver,
    },
  };
  const timer = make => (fn, ms) => { const id = make(fn, ms); timers.push(id); return id; };
  page.once("close", () => timers.forEach(clearTimeout));
  const context = vm.createContext({ iina, setInterval: timer(setInterval), setTimeout: timer(setTimeout), clearInterval, clearTimeout });
  if (now) context.Date = class extends Date { static now() { return now(); } };
  const modules = new Map();
  function load(filename) {
    if (!modules.has(filename)) {
      const module = { exports: {} };
      modules.set(filename, module);
      const locate = id => path.resolve(path.dirname(filename), id);
      vm.compileFunction(fs.readFileSync(filename, "utf8"), ["module", "require", "__require__"], { filename, parsingContext: context })(
        module, id => load(locate(id)), id => ({ path: locate(id), module: load(locate(id)) }));
    }
    return modules.get(filename).exports;
  }

  const sendNativeMessage = (name, data = {}) => {
    const entry = `out-${++windowMessage}`;
    files.set(`${windowProcess.dir}/${entry}`, JSON.stringify({ name, data }));
    windowProcess.stdout(`${entry}\n`);
  };
  await page.exposeFunction("sendToPlugin", (name, data) => {
    const send = () => nativeChrome ? sendNativeMessage(name, data) : receivers.get(name)?.(data);
    return routeWindowMessage ? routeWindowMessage(name, data, send) : send();
  });
  await page.addInitScript(nativeChrome => {
    const listeners = new Map();
    window.deliver = (name, data) => listeners.get(name)?.(data);
    window.iina = { nativeChrome, onMessage: (name, fn) => listeners.set(name, fn), postMessage: window.sendToPlugin };
  }, nativeChrome);
  load(path.join(root, "global.js"));
  // Drain the simulated manager's initial snapshot before opening the window.
  if (!runProcess) await downloadsReady.promise;
  observed.open = menuItems.get("Открыть полку");
  observed.closeFallback = iina.standaloneWindow.close;
  observed.isWindowOpen = () => nativeChrome ? Boolean(windowProcess) : fallbackOpen;
  observed.closeNative = () => {
    const process = windowProcess;
    windowProcess = null;
    for (const key of files.keys()) if (key.startsWith(process.dir + "/out-")) files.delete(key);
    process.stdout("closing\nclosed\n");
  };
  observed.deliverFromNative = deliver;
  observed.open();
  await mounted.promise;
  await page.goto(pathToFileURL(path.join(root, "ui/index.html")).href);
  observed.reopen = async () => {
    observed.open();
    await page.reload();
  };
  return observed;
}

module.exports = { openPluginWindow };
