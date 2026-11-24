const { execFileSync, spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const { createInterface } = require("node:readline");
const { pathToFileURL } = require("node:url");
const { createContext, runInContext } = require("node:vm");
const { permissions } = require("../../Polka.iinaplugin/Info.json");

function loadPlugin(entry, iina, timers) {
  const context = createContext({
    iina, setTimeout, clearTimeout, clearInterval,
    setInterval(fn, ms) { const id = setInterval(fn, ms); timers.push(id); return id; },
  });
  const cache = new Map();
  function load(path) {
    if (!cache.has(path)) {
      const module = { exports: {} };
      cache.set(path, module);
      const include = name => load(resolve(dirname(path), name));
      runInContext(`(function(module, require, __require__) {${readFileSync(path, "utf8")}\n})`,
        context, { filename: path })(module, include, name => ({ path: resolve(dirname(path), name), module: include(name) }));
    }
    return cache.get(path).exports;
  }
  return load(resolve("Polka.iinaplugin", entry));
}

// Only IINA is adapted. Load the shipped player and its own modules; hooks,
// tracks, decoding, playback position and playlist events all belong to mpv.
async function openPlayer(folder, label, savedAudio, { otherCollections = [], deferEndFile = false } = {}) {
  const socket = join(folder, "mpv.sock");
  const args = ["--no-config", "--no-terminal", "--idle", "--pause", "--vo=null", "--ao=null",
    `--watch-later-dir=${join(folder, "watch-later")}`,
    `--script=${join(__dirname, "hooks.lua")}`, `--input-ipc-server=${socket}`, "--input-ipc-client=fd://3"];
  const child = spawn(process.env.POLKA_LIBMPV_RUNNER || "mpv", args,
    { stdio: ["ignore", "ignore", "inherit", "pipe"] });
  const ipc = child.stdio[3];
  const events = new EventEmitter();
  const messages = new EventEmitter();
  const sent = new EventEmitter();
  const hooks = new EventEmitter();
  const prefs = new Map([["folders", JSON.stringify([folder, ...otherCollections.map(([path]) => path)])]]);
  const audio = [...(savedAudio ? [[folder, savedAudio]] : []), ...otherCollections];
  if (audio.length) prefs.set("collectionAudio", JSON.stringify(audio));
  const timers = [];
  let interceptOpen;
  let interceptAid;
  let runningHook = false;
  function command(...args) {
    const reply = JSON.parse(execFileSync("python3", [join(__dirname, "ipc.py"), socket, JSON.stringify(args)]));
    if (reply.error === "success") return reply.data;
    if (args[0].startsWith("get_property") && reply.error === "property unavailable") return null;
    throw new Error(`${JSON.stringify(args)}: ${reply.error}`);
  }
  const get = (property) => command("get_property", property);
  const resolvePath = path => path.startsWith("@") ? join(folder, path.slice(1)) : path;
  const iina = {
    utils: { resolvePath },
    file: {
      read: path => readFileSync(resolvePath(path), "utf8"),
      list: path => readdirSync(resolvePath(path), { withFileTypes: true })
        .map(entry => ({ filename: entry.name, isDir: entry.isDirectory() })),
      write(path, text) {
        mkdirSync(dirname(resolvePath(path)), { recursive: true });
        writeFileSync(resolvePath(path), text);
      },
      exists: path => existsSync(resolvePath(path)), delete: path => unlinkSync(resolvePath(path)),
    },
    mpv: {
      getString: (property) => command("get_property_string", property),
      getNative: get, getNumber: get, getFlag: get,
      set: (property, value) => command("set_property", property, value),
      command: (name, args) => command(name, ...args),
      addHook: (name, priority, fn) => hooks.on(name, fn),
    },
    event: events,
    core: {
      open(path) {
        const open = () => command("loadfile", path, "replace");
        const intercept = interceptOpen;
        interceptOpen = null;
        if (intercept) intercept(open);
        else open();
      },
      osd: text => { if (permissions.includes("show-osd")) events.emit("osd", text); },
      seekTo: at => command("seek", at, "absolute+exact"),
      window: { loaded: false },
    },
    global: {
      getLabel: () => label, onMessage: (name, fn) => messages.on(name, fn),
      postMessage: (name, value) => sent.emit(name, value),
    },
    preferences: { get: key => prefs.get(key), set: (key, value) => prefs.set(key, value), sync() {} },
  };
  // mpv hooks only use data already delivered by the global bridge.
  loadPlugin("player.js", { ...iina, preferences: {
    ...iina.preferences,
    get(key) {
      if (runningHook) throw new Error(`mpv hook read shared preference: ${key}`);
      return key === "collectionAudio" ? undefined : prefs.get(key);
    },
  } }, timers);

  let deferredEnd;
  const lines = createInterface({ input: ipc });
  lines.on("line", line => {
    const message = JSON.parse(line);
    if (message.request_id === 1) events.emit("ready");
    if (message.event === "client-message" && message.args[0] === "iina-hook") {
      runningHook = true;
      try { hooks.emit(message.args[1]); }
      finally {
        runningHook = false;
        command("script-message-to", "hooks", "continue");
      }
    } else if (message.event === "file-loaded") {
      if (deferredEnd) {
        events.emit("mpv.end-file", deferredEnd);
        deferredEnd = null;
      }
      const path = get("path");
      events.emit("iina.file-loaded", path.startsWith("/") ? pathToFileURL(path).href : path);
      events.emit("loaded", path);
    } else if (message.event === "property-change") {
      const deliver = () => events.emit(`mpv.${message.name}.changed`, message.data);
      if (message.name === "aid" && interceptAid && message.data === interceptAid.aid) {
        const { resolve } = interceptAid;
        interceptAid = null;
        resolve(deliver);
      } else deliver();
    } else if (message.event === "end-file" && message.reason === "eof" && deferEndFile) {
      // Hooks run in IINA's mpv queue. Main-queue events can arrive after the next preload.
      deferredEnd = message;
    } else if (message.event) {
      if (message.event === "start-file") events.emit("iina.file-started");
      events.emit(`mpv.${message.event}`, message);
    }
  });
  const ready = once(events, "ready", { signal: AbortSignal.timeout(5000) });
  ipc.write('{"command":["observe_property",2,"playlist-count"]}\n{"command":["observe_property",3,"aid"]}\n{"command":["get_property","mpv-version"],"request_id":1}\n');
  await ready;
  async function load(action) {
    const [[path]] = await Promise.all([
      once(events, "loaded", { signal: AbortSignal.timeout(10000) }), Promise.resolve().then(action),
    ]);
    return path;
  }
  return {
    command, get, sent, messages, events, load,
    holdNextShelfOpen() {
      const { promise, resolve } = Promise.withResolvers();
      interceptOpen = resolve;
      return promise;
    },
    holdNextAidChange(aid) {
      const signal = AbortSignal.timeout(5000);
      const { promise, resolve, reject } = Promise.withResolvers();
      const abort = () => {
        if (interceptAid === gate) interceptAid = null;
        reject(signal.reason);
      };
      const gate = { aid, resolve(deliver) {
        signal.removeEventListener("abort", abort);
        resolve(deliver);
      } };
      interceptAid = gate;
      signal.addEventListener("abort", abort, { once: true });
      return promise;
    },
    playFromShelf: path => load(() => messages.emit("shelf-play", {
      collection: folder, generation: null, path, audioSelection: savedAudio?.tracks[savedAudio.selectedIndex] ?? null,
    })),
    startGlobal: api => loadPlugin("global.js", { ...iina, ...api, utils: { ...iina.utils, ...api.utils } }, timers),
    async close() {
      timers.forEach(clearInterval);
      lines.close();
      const exited = once(child, "exit");
      ipc.destroy();
      child.kill("SIGKILL");
      await exited;
    },
  };
}

module.exports = { openPlayer };
