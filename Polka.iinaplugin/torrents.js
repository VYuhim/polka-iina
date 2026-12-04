const { VIDEO_FORMATS, readPreference, videoOrder } = require("./library.js");
const { createDownloads } = require("./downloads.js");

const dir = "@data/torrents";
const MAGNET_IMPORT_TIMEOUT = 100_000;
const validHash = (value) => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
function validBase(value) {
  const match = typeof value === "string" && /^http:\/\/127\.0\.0\.1:(\d{1,5})\/[0-9a-f]{32}\/$/.exec(value);
  return Boolean(match && match[0] === value && Number(match[1]) > 0 && Number(match[1]) <= 65535);
}
const keyFor = (hash) => `polka-torrent://${hash}`;
const invalid = () => new Error("Не удалось прочитать список видео. Добавьте раздачу заново.");

function readCatalog(file, hash) {
  if (!validHash(hash)) throw invalid();
  const c = JSON.parse(file.read(`${dir}/${hash}.json`));
  if (c?.hash !== hash || typeof c.name !== "string" || !Array.isArray(c.videos) || !c.videos.length) throw invalid();
  const key = keyFor(hash);
  const byPath = new Map();
  const videos = c.videos.map(({ index, title, section }) => {
    if (!Number.isSafeInteger(index) || index < 0 || typeof title !== "string" || typeof section !== "string") throw invalid();
    const video = { index, title, section, id: String(index), path: `${key}/${index}` };
    if (byPath.has(video.path)) throw invalid();
    byPath.set(video.path, video);
    return video;
  }).sort(videoOrder);
  return { hash, key, name: c.name, videos, byPath };
}

function readTorrents(preferences, file) {
  const items = new Map();
  const saved = readPreference(preferences, "torrents", []);
  if (Array.isArray(saved)) for (const hash of saved) {
    if (!validHash(hash)) continue;
    try {
      const item = readCatalog(file, hash);
      items.set(item.key, item);
    } catch {
      // Keep the entry removable, and repair it when the user reimports the file.
      const key = keyFor(hash);
      items.set(key, { key, hash, name: `Раздача ${hash.slice(0, 8)}`, videos: [], byPath: new Map(), error: invalid().message });
    }
  }
  return items;
}

function removeMetadata(file, hash) {
  if (!validHash(hash)) return;
  for (const ext of ["json", "torrent"]) {
    const path = `${dir}/${hash}.${ext}`;
    if (file.exists(path)) file.delete(path);
  }
}

function playlistText(item, except) {
  const clean = (s) => s.replace(/[\r\n\u2028\u2029]/g, " ");
  return "#EXTM3U\n" + item.videos.filter(({ path }) => path !== except).map(({ title, path }) =>
    `#EXTINF:-1,${clean(item.name)} · ${clean(title)}\n${path}\n`).join("");
}

function startupDetails(s) {
  const number = (value) => value.toLocaleString("ru", { maximumFractionDigits: 1 });
  const time = `${s.elapsed} с`;
  const rate = s.rate >= 1048576 ? `${number(s.rate / 1048576)} МиБ/с`
    : s.rate >= 1024 ? `${number(s.rate / 1024)} КиБ/с` : `${s.rate} Б/с`;
  const peers = `Подключено пиров: ${s.peers}${s.rate > 0 ? ` · ${rate}` : ""}`;
  const text = s.phase === "open" ? `IINA читает видео · ${time}`
    : s.phase === "verify" ? `Проверяю первый фрагмент · ${time}`
    : s.phase === "discovery" ? `Ищу пиры · пока нет адресов · ${time}`
    : s.phase === "connect" ? `Устанавливаю соединение · адресов: ${s.known} · ${time}` : peers;
  if (!(s.goal > 0 && Number.isFinite(s.received))) return { text, fraction: null, fragment: "" };
  const received = Math.max(0, Math.min(s.received, s.goal));
  const unit = s.goal >= 1048576 ? 1048576 : 1024;
  return { text, fraction: received / s.goal,
    fragment: `${number(received / unit)} из ${number(s.goal / unit)} ${unit === 1024 ? "КиБ" : "МиБ"}` };
}

function makeTorrentEngine(modulePath, utils, file, onMain) {
  const binary = `${modulePath.slice(0, modulePath.lastIndexOf("/"))}/ShelfWindow.app/Contents/MacOS/TorrentStream`;
  const metadata = utils.resolvePath(dir);
  // IINA can queue process exit behind another long-running helper. Dispatch
  // complete lines as they arrive, and drain any final bytes on exit.
  function run(args, message, exit) {
    let buffer = "", consumed = 0;
    function chunk(text) {
      consumed += text.length;
      const lines = (buffer + text).split("\n");
      buffer = lines.pop();
      for (const line of lines) if (line) {
        let data;
        try { data = JSON.parse(line); } catch { exit("Не удалось прочитать ответ торрент-движка."); return; }
        message(data);
      }
    }
    utils.exec(binary, args, null, (text) => onMain(() => chunk(text))).then(({ stdout }) => onMain(() => {
      chunk(stdout.slice(consumed) + "\n");
      exit("Торрент-движок завершил работу.");
    })).catch(() => onMain(() => exit("Не удалось запустить торрент-движок.")));
  }
  function result(args, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Торрент-движок не отвечает.")), timeoutMs);
      run(args, (data) => {
        clearTimeout(timeout);
        if (data?.error) reject(new Error(data.error));
        else resolve(data);
      }, (reason) => { clearTimeout(timeout); reject(new Error(reason)); });
    });
  }
  // The download manager has only one playback view. A metadata probe instead
  // owns a separate serve process, stopped by revoking its unique lease.
  async function withAudioStream(item, index, read) {
    const lease = `@tmp/audio-read-${Date.now()}-${Math.random().toString(36).slice(2)}.lease`;
    let deadline;
    try {
      file.write(lease, "");
      const base = await new Promise((resolve, reject) => {
        const fail = (reason) => reject(new Error(reason));
        deadline = setTimeout(() => fail("Не удалось вовремя открыть поток озвучек."), 8000);
        run(["serve", metadata, VIDEO_FORMATS, item.hash, String(index), utils.resolvePath(lease), "--audio"], (data) => {
          if (data?.error) fail(data.error);
          else if (data?.kind === "listening") {
            if (validBase(data.base)) resolve(data.base);
            else fail("Некорректный адрес потока озвучек.");
          }
        }, fail);
      });
      clearTimeout(deadline);
      return await read(`${base}${index}`);
    } finally {
      clearTimeout(deadline);
      try {
        if (file.exists(lease)) file.delete(lease);
      } catch {
        // It may have disappeared between the check and deletion: the helper
        // also removes this lease on exit, including on its own deadline.
      }
    }
  }
  const downloads = createDownloads(binary, metadata, VIDEO_FORMATS, utils, file, onMain);
  return {
    downloads,
    async importTorrent(source, kind) {
      const magnet = kind === "magnet";
      const args = [magnet ? "import-magnet" : "import", metadata, VIDEO_FORMATS];
      if (source !== undefined) args.push(source);
      const { hash } = await result(args, magnet ? MAGNET_IMPORT_TIMEOUT : 20000);
      return readCatalog(file, hash);
    },
    clearCache() { return result(["clear-cache", utils.resolvePath("@tmp/")], 10000); },
    start: downloads.start,
    withAudioStream,
  };
}

module.exports = { MAGNET_IMPORT_TIMEOUT, keyFor, makeTorrentEngine, playlistText, readCatalog, readTorrents, removeMetadata, startupDetails, validBase };
