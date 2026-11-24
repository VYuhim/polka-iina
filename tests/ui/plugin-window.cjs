// Host for the public IINA plugin APIs. The global entry and WebView run the
// shipped JS; IINA and its subprocesses are simulated at their boundaries.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

async function openPluginWindow(page, { media = {}, chooseFolder, saved = {}, catalogs = {}, jobs = {}, native = false }) {
  const root = path.resolve("Polka.iinaplugin");
  const receivers = new Map(), menuItems = new Map(), timers = [];
  const prefs = new Map(Object.entries({ libraryVersion: 2, ...saved }).map(([k, v]) => [k, JSON.stringify(v)]));
  const files = new Map(Object.entries(catalogs).map(([k, v]) => [k, JSON.stringify(v)]));
  let synced = new Map(prefs);
  const observed = {
    reads: [], engineCommands: [], players: [], prefs,
    savedPreferences: () => Object.fromEntries(Array.from(synced, ([key, value]) => [key, JSON.parse(value)])),
  };
  const mounted = Promise.withResolvers();
  const resolvePath = p => p.replace(/^@data\//, "/data/").replace(/^@tmp\//, "/tmp/");
  let mailbox;
  let windowProcess;
  const deliver = (name, data) => page.evaluate(([n, d]) => window.deliver(n, d), [name, data]).catch(error => {
    // A queued native reply can reach the fake transport as Playwright tears down the page.
    if (!page.isClosed() && error.message !== "page.evaluate: Test ended.") throw error;
  });
  const iina = {
    console,
    preferences: { get: k => prefs.get(k), set: (k, v) => prefs.set(k, v), sync() { synced = new Map(prefs); } },
    global: { onMessage() {}, createPlayerInstance(options) { observed.players.push(options); return 1; }, postMessage() {} },
    menu: { item: (name, action) => ({ name, action }), addItem: item => menuItems.set(item.name, item.action) },
    file: {
      list: dir => Object.keys(media).filter(p => path.dirname(p) === dir).map(p => ({ filename: path.basename(p), isDir: false })),
      exists: p => files.has(resolvePath(p)) || Object.hasOwn(media, resolvePath(p)),
      read: p => files.get(resolvePath(p)),
      delete: p => files.delete(resolvePath(p)),
      write(p, contents) {
        const name = resolvePath(p);
        if (windowProcess && name.startsWith(windowProcess.dir + "/in-")) {
          const message = JSON.parse(contents);
          if (message.kind === "message") return deliver(message.name, message.data);
        } else if (name.startsWith(mailbox + "/in-")) {
          observed.engineCommands.push(JSON.parse(contents));
          files.set(name.replace("/in-", "/out-"), "{}");
        } else files.set(name, contents);
      },
    },
    utils: {
      resolvePath, chooseFile: async () => chooseFolder,
      async exec(binary, args, cwd, stdout) {
        switch (path.basename(binary)) {
          case "ShelfWindow":
            if (!native) throw new Error("В этой копии доступно резервное окно");
            windowProcess = { dir: args[0], signal: stdout, next: 1 };
            stdout("up\n");
            mounted.resolve();
            return new Promise(() => {});
          case "TorrentStream":
            if (args[0] !== "manage") throw new Error(`Неожиданная команда: ${args}`);
            mailbox = args[4];
            files.set(mailbox + "/state", JSON.stringify({ jobs }));
            return new Promise(() => {});
          case "AudioTracks": {
            observed.reads.push(args[0]);
            const tracks = media[args[0]];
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
      open() {
        if (native) mounted.reject(new Error("Ожидался нативный мост, а не резервное окно"));
        else mounted.resolve();
      },
      isOpen: () => true,
      onMessage: (name, fn) => receivers.set(name, fn),
      postMessage: deliver,
    },
  };
  const timer = make => (fn, ms) => { const id = make(fn, ms); timers.push(id); return id; };
  page.once("close", () => timers.forEach(clearTimeout));
  const context = vm.createContext({ iina, setInterval: timer(setInterval), setTimeout: timer(setTimeout), clearInterval, clearTimeout });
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

  await page.exposeFunction("sendToPlugin", (name, data) => {
    if (!native) return receivers.get(name)?.(data);
    const { dir, signal } = windowProcess;
    const entry = `out-${windowProcess.next++}`;
    files.set(`${dir}/${entry}`, JSON.stringify({ name, data }));
    signal(`${entry}\n`);
  });
  await page.addInitScript(nativeChrome => {
    const listeners = new Map();
    window.deliver = (name, data) => listeners.get(name)?.(data);
    window.iina = { nativeChrome, onMessage: (name, fn) => listeners.set(name, fn), postMessage: window.sendToPlugin };
  }, native);
  load(path.join(root, "global.js"));
  menuItems.get("Открыть полку")();
  await mounted.promise;
  await page.goto(pathToFileURL(path.join(root, "ui/index.html")).href);
  return observed;
}

module.exports = { openPluginWindow };
