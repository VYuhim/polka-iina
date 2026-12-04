const { file, global: players, menu, preferences, utils } = iina;
const {
  PLAYER_LABEL, canAddFolder, continuationIndex, folderName, isInLibrary, pathKey, readFolders, readPreference,
  scanFolder, writePreference,
} = require("./library.js");
const { createProgressStore } = require("./progress.js");
const { createMainQueue } = require("./main-queue.js");
const { createAudioReader } = require("./audio-reader.js");
const { AUDIO_CHOICES_PREF, appendAudioTracks, audioTrackIndex, isAudioTrackList, isTrackIndex, readAudioChoices } = require("./audio.js");
const { MAGNET_IMPORT_TIMEOUT, makeTorrentEngine, readTorrents, removeMetadata, startupDetails } = require("./torrents.js");
const { torrentSearchResults } = require("./torrent-search.js");
const { DEFAULT_TORRENT_SEARCH_SOURCE, TORRENT_SEARCH_SOURCE_PREF, normalizeTorrentSearchSource } = require("./torrent-search-source.js");
// The host's module loader resolves the installed (or development-linked)
// bundle; relative paths in utils.exec are not relative to the plugin.
const { path: windowModulePath, module: { createShelfWindow } } = __require__("./shelf-window.js");
const onMain = createMainQueue();
const shelf = createShelfWindow(handleWindowMessage, refreshOpenedShelf, windowModulePath, onMain);
const engine = makeTorrentEngine(windowModulePath, utils, file, onMain);
const readAudioTracks = createAudioReader(windowModulePath, utils, onMain);
const audioChoices = readAudioChoices(preferences);
const manualAudioRevisions = new Map();
const audioReads = new Map();
const purgingTorrents = new Set();
const PURGE_IN_PROGRESS = "Дождитесь удаления загрузок этой раздачи.";
let importingTorrents = 0;
let torrentSearchSource = normalizeTorrentSearchSource(readPreference(preferences, TORRENT_SEARCH_SOURCE_PREF, null))
  ?? DEFAULT_TORRENT_SEARCH_SOURCE;
let torrentSearchSourceGeneration = 0;
let torrentSearchDocumentId = null;

function saveAudioChoice(key, choice) {
  // selectedIndex identifies a row in the saved list, never a track number in IINA.
  audioChoices.set(key, choice);
  saveAudioChoices();
}

function saveAudioChoices() {
  writePreference(preferences, AUDIO_CHOICES_PREF, [...audioChoices]);
}

function rememberAudioTracks(key, found) {
  const choice = audioChoices.get(key) ?? { tracks: [], selectedIndex: null };
  const tracks = appendAudioTracks(choice.tracks, found);
  if (tracks === choice.tracks) return false;
  saveAudioChoice(key, { ...choice, tracks });
  return true;
}

function selectedAudio(key) {
  // null means the collection default. The label is for OSD only; the player
  // matches title/lang and never receives a saved row index or an mpv track ID.
  const choice = audioChoices.get(key);
  const track = choice?.tracks[choice.selectedIndex];
  return track ? { ...track, label: track.title || `Озвучка №${choice.selectedIndex + 1}` } : null;
}

let folders = readFolders(preferences);
const torrents = readTorrents(preferences, file);
// Retire the old web catalog and only its progress. Local folder progress uses
// absolute paths and torrent progress has its own stable collection/file key.
if (readPreference(preferences, "libraryVersion", 1) < 2) {
  const saved = readPreference(preferences, "progress", {});
  for (const path of Object.keys(saved)) {
    if (/^https:\/\/[^#]+#polka-s\d+-e\d+$/.test(path)) delete saved[path];
  }
  preferences.set("progress", JSON.stringify(saved));
  preferences.set("series", "[]");
  writePreference(preferences, "libraryVersion", 2);
}
let pendingNotice = null;
const progress = createProgressStore(preferences);
const previousSelection = readPreference(preferences, "selectedFolder", null);
// Existing libraries keep their previous ordering. New sources join the same list, in import order.
function readCollectionOrder() {
  const sources = new Set([...folders, ...torrents.keys()]);
  const saved = readPreference(preferences, "collectionOrder", []);
  return new Set([...(Array.isArray(saved) ? saved.filter((key) => sources.has(key)) : []), ...sources]);
}
const collectionOrder = readCollectionOrder();
function saveOrder() { writePreference(preferences, "collectionOrder", [...collectionOrder]); }
function isCurrentCollection({ collection, generation }) {
  return collectionOrder.has(collection) && generation === progress.collectionGeneration(collection);
}
function isCollectionVideo(collection, path) {
  const item = torrents.get(collection);
  return item ? item.byPath.has(path) : isInLibrary(path, [collection]);
}
let selected = collectionOrder.has(previousSelection) ? previousSelection : collectionOrder.values().next().value ?? null;
if (selected !== previousSelection) writePreference(preferences, "selectedFolder", selected);
let listing = { videos: [] };
const undisplayedProgress = new Set();
let lastBatch = null;
let nextUndoToken = 0;
let playerId = null;
let activePlayback = null;
let appearance = null;
let contextPlayer = null;
let starting = null;
let playing = null;
let playbackSearch = null;
let restoreSearch = null;
let nextSearchToken = 0;

function startupView() {
  return starting ? { title: starting.title, ...starting.status } : null;
}

function showStartup(status) {
  if (starting && status) starting.status = status;
  if (starting?.handedOff && status) {
    players.postMessage(playerId, "shelf-opening-status", { session: starting.id, ...status });
  }
  if (shelf.isReady()) shelf.postMessage("torrent-startup", { encoded: encodeURIComponent(JSON.stringify(startupView())) });
}

function cancelStart(replacing = false) {
  const session = starting;
  starting = null;
  if (session) {
    if (playing === session) playing = null;
    if (session.handedOff && !replacing) players.postMessage(playerId, "shelf-cancel-open", { session: session.id });
    session.close();
    showStartup();
  }
}

function streamFailed(session, reason) {
  if (!session || playing !== session) return;
  starting = null;
  playing = null;
  if (session.handedOff) players.postMessage(playerId, "shelf-cancel-open", { session: session.id });
  session.close();
  showStartup();
  returnToShelf(session.key);
  notify(reason);
}

function player() {
  if (playerId === null) {
    const id = players.createPlayerInstance({ label: PLAYER_LABEL, enablePlugins: true });
    if (!Number.isInteger(id)) throw new Error("IINA не смогла создать окно плеера.");
    playerId = id;
  }
  return playerId;
}

function playbackSnapshot(collection) {
  const generation = progress.collectionGeneration(collection);
  const positions = new Map();
  const useShelfPositions = torrents.has(collection) || generation !== null;
  if (useShelfPositions) {
    for (const { path } of listing.videos) {
      const position = progress.startPosition(path, false);
      if (position > 0) positions.set(pathKey(path), position);
    }
  }
  activePlayback = { collection, generation, positions, useShelfPositions };
  return { collection, generation, audioSelection: selectedAudio(collection), positions: [...positions] };
}

function publishResumePositions(paths) {
  if (!activePlayback?.useShelfPositions || !isCurrentCollection(activePlayback)) return;
  const { collection, generation, positions } = activePlayback;
  const updated = [];
  for (const path of paths) {
    if (!isCollectionVideo(collection, path)) continue;
    const key = pathKey(path);
    const position = progress.startPosition(path, false) ?? 0;
    if (position === (positions.get(key) ?? 0)) continue;
    if (position > 0) positions.set(key, position);
    else positions.delete(key);
    updated.push([key, position]);
  }
  if (updated.length) players.postMessage(playerId, "shelf-resume-positions", { collection, generation, positions: updated });
}

function selectFolder(path) {
  if (selected === path) return;
  cancelStart();
  selected = path;
  restoreSearch = null;
  lastBatch = null;
  writePreference(preferences, "selectedFolder", selected);
}

function getTorrentSearchContext() {
  return {
    source: torrentSearchSource,
    windowSession: shelf.readySession(),
    documentId: torrentSearchDocumentId,
    generation: torrentSearchSourceGeneration,
  };
}

function sendState(batchResult) {
  const episodes = listing.videos.map(({ id, title, section, path }) => ({
    id, title, section, progress: progress.get(path),
    download: torrents.has(selected) ? (engine.downloads.state.jobs[path] ?? {}) : null,
  }));
  const choice = audioChoices.get(selected);
  const state = {
    collections: Array.from(collectionOrder, (path) => torrents.has(path)
      ? { path, name: torrents.get(path).name, torrent: true } : { path, name: folderName(path) }),
    selected,
    audio: choice ? { status: "ready", ...choice } : audioReads.get(selected),
    startup: startupView(),
    playing: playing?.path,
    diskPaused: engine.downloads.state.paused,
    appearance,
    episodes,
    continuation: continuationIndex(episodes),
    error: listing.error,
    limited: listing.limited,
    batchResult,
    restoreSearch,
    torrentSearch: { ...getTorrentSearchContext(), defaultSource: DEFAULT_TORRENT_SEARCH_SOURCE },
  };

  // Transport file-derived strings as data, not as part of the host's WebView script.
  shelf.postMessage("state", { encoded: encodeURIComponent(JSON.stringify(state)) }, { appearance });
  if (shelf.isReady()) undisplayedProgress.clear();
  if (pendingNotice && shelf.isReady()) {
    shelf.postMessage("notice", { encoded: encodeURIComponent(pendingNotice) });
    pendingNotice = null;
  }
}

function refreshOpenedShelf() {
  if (selected === null && collectionOrder.size) selectFolder(collectionOrder.values().next().value);
  refresh();
}

function refresh() {
  if (torrents.has(selected) && !purgingTorrents.has(selected)) {
    engine.downloads.command("refresh",{hash:torrents.get(selected).hash}).catch((e)=>notify(e.message));
  }
  try {
    listing = torrents.get(selected) ?? (selected ? scanFolder(file, selected) : { videos: [] });
  } catch (error) {
    iina.console.warn(`Не удалось прочитать папку: ${error}`);
    listing = { videos: [], error: "Не удалось прочитать папку. Проверьте доступ IINA к файлам." };
  }
  sendState();
  try {
    // The ordinary player supplies IINA's theme and history even before a video is opened.
    if (contextPlayer !== null) {
      players.postMessage(contextPlayer, "shelf-context-request", { withHistory: folders.length > 0 });
    }
  } catch (error) {
    iina.console.warn(`Не удалось прочитать оформление и историю IINA: ${error}`);
  }
}

function notify(text) {
  if (shelf.isReady()) shelf.postMessage("notice", { encoded: encodeURIComponent(text) });
  else pendingNotice = text;
}

function saveTorrentSearchSource(data) {
  const { request, windowSession, documentId, address } = data ?? {};
  if (!Number.isSafeInteger(request) || !Number.isSafeInteger(windowSession) || windowSession !== shelf.readySession()
    || typeof documentId !== "string" || documentId !== torrentSearchDocumentId) return;

  const source = normalizeTorrentSearchSource(address);
  let error;
  if (!source) error = "invalid-address";
  else if (source !== torrentSearchSource) {
    try {
      writePreference(preferences, TORRENT_SEARCH_SOURCE_PREF, source);
      torrentSearchSource = source;
      torrentSearchSourceGeneration++;
    } catch (reason) {
      iina.console.warn(`Не удалось сохранить адрес JacRed: ${reason}`);
      error = "save-failed";
    }
  }
  const result = error ? { error } : { source: torrentSearchSource, generation: torrentSearchSourceGeneration };
  const encoded = encodeURIComponent(JSON.stringify({ request, windowSession, ...result }));
  shelf.postMessage("torrent-search-source-saved", { encoded });
}

async function searchTorrents(data) {
  const { request, windowSession, query, source } = data ?? {};
  const confirmedSource = torrentSearchSource;
  const search = typeof query === "string" ? query.trim() : "";
  if (!Number.isSafeInteger(request) || !Number.isSafeInteger(windowSession) || windowSession !== shelf.readySession()
    || source !== confirmedSource || !search) return;

  const generation = torrentSearchSourceGeneration;
  let result;
  try {
    const response = await iina.http.get(`${confirmedSource}/api/v1.0/torrents`, {
      params: { search, sort: "sid" },
    });
    result = Array.isArray(response?.data) && response.statusCode === 200
      ? { torrents: torrentSearchResults(response.data) }
      : { error: "failed" };
  } catch (error) {
    result = { error: error?.statusCode === 429 ? "rate-limit" : "failed" };
  }
  onMain(() => {
    // The address can be switched away and back while this request is in flight.
    if (generation !== torrentSearchSourceGeneration || windowSession !== shelf.readySession()) return;
    const encoded = encodeURIComponent(JSON.stringify({ request, windowSession, source: confirmedSource, ...result }));
    shelf.postMessage("torrent-search-result", { encoded });
  });
}

async function openAudioMenu(key, { retry = false } = {}) {
  if (key !== selected || !collectionOrder.has(key)) return;
  if (purgingTorrents.has(key)) {
    // If no read exists, leave a retry affordance instead of an endless spinner.
    if (!audioChoices.has(key) && !audioReads.has(key)) audioReads.set(key, { status: "error" });
    sendState();
    notify(PURGE_IN_PROGRESS);
    return;
  }
  const previous = audioReads.get(key);
  if (audioChoices.has(key) || (retry ? previous?.status !== "error" : previous)) return;
  const pending = { status: "loading" };
  audioReads.set(key, pending);
  sendState();
  let tracks;
  try {
    const item = torrents.get(key);
    const path = item ? await engine.downloads.firstCompletedPath(item) : listing.videos[0]?.path;
    if (audioReads.get(key) !== pending) return;
    if (purgingTorrents.has(key)) {
      audioReads.set(key, { status: "error" });
      if (selected === key && shelf.isReady()) sendState();
      return;
    }
    const first = item?.videos[0];
    if (!path && !first) throw new Error("Нет доступной серии.");
    tracks = path ? await readAudioTracks(path) : await engine.withAudioStream(item, first.index, readAudioTracks);
  } catch (error) {
    iina.console.warn(`Не удалось прочитать озвучки: ${error}`);
  }
  // Removing a collection invalidates this request even if the key is reused.
  if (audioReads.get(key) !== pending) return;
  if (tracks !== undefined) {
    audioReads.delete(key);
    if (audioChoices.has(key)) rememberAudioTracks(key, tracks);
    else saveAudioChoice(key, { tracks, selectedIndex: null });
  } else if (!audioChoices.has(key)) {
    audioReads.set(key, { status: "error" });
  } else {
    audioReads.delete(key);
  }
  if (selected === key && shelf.isReady()) sendState();
}

function selectAudio(collection, index) {
  // An import may change selected before its snapshot reaches the open menu.
  if (!collectionOrder.has(collection)) return;
  const choice = audioChoices.get(collection);
  if (!choice || (index !== null && !isTrackIndex(choice.tracks, index))) return;
  // Even the checked item can be reapplied after a one-episode substitution.
  publishAudioSelection(collection, index === choice.selectedIndex ? choice : { ...choice, selectedIndex: index });
}

function publishAudioSelection(collection, choice, { fromPlayer = false } = {}) {
  const changed = audioChoices.get(collection) !== choice;
  if (changed) saveAudioChoice(collection, choice);
  // The player already knows its choice. Echoing it could overwrite a newer
  // choice in the same player while the global context is processing messages.
  if (!fromPlayer && playerId !== null) players.postMessage(playerId, "shelf-audio-selection", {
    collection, generation: progress.collectionGeneration(collection), audioSelection: selectedAudio(collection), applyNow: true,
    // An older window choice must not replace a newer pick already applied
    // locally by the player but not yet processed by this queue.
    afterRevision: manualAudioRevisions.get(collection) ?? 0,
  });
  if (changed && collection === selected && shelf.isReady()) sendState();
}

function saveTorrents() {
  writePreference(preferences, "torrents", Array.from(torrents.values(), ({ hash }) => hash));
}

function canPresentSearchImport(attempt) {
  if (!attempt) return false;
  const { request, windowSession, documentId, deadline } = attempt;
  return Number.isSafeInteger(request)
    && Number.isSafeInteger(windowSession) && windowSession === shelf.readySession()
    && typeof documentId === "string" && documentId === torrentSearchDocumentId
    && Number.isSafeInteger(deadline) && Date.now() < deadline;
}

function postTorrentSearchImport(name, attempt, result = {}) {
  if (!canPresentSearchImport(attempt)) return;
  const encoded = encodeURIComponent(JSON.stringify({ ...attempt, ...result }));
  shelf.postMessage(name, { encoded });
}

async function importTorrent(source, kind = "torrent", searchAttempt) {
  const fail = (error) => {
    if (searchAttempt) postTorrentSearchImport("torrent-search-import-result", searchAttempt, { error });
    else notify(error);
  };
  if (kind === "magnet") {
    // The menu item requests the system clipboard; ⌘V supplies its own URI.
    if (source !== undefined && (typeof source !== "string" || !/^magnet:\?/i.test(source))) {
      fail("Скопируйте полную magnet-ссылку на раздачу.");
      return;
    }
  } else if (typeof source !== "string" || !source.startsWith("/") || !/\.torrent$/i.test(source)) {
    fail("Выберите файл с расширением .torrent.");
    return;
  }
  // The importer writes by hash before reporting it, so its target is not yet known.
  if (purgingTorrents.size) {
    fail("Дождитесь удаления загрузок, затем добавьте торрент заново.");
    return;
  }
  if (kind === "torrent") notify("Читаю список файлов раздачи…");
  importingTorrents += 1;
  try {
    const item = await engine.importTorrent(source, kind);
    const existing = torrents.get(item.key);
    torrents.set(item.key, item);
    if (!existing) { collectionOrder.add(item.key); saveOrder(); }
    saveTorrents();
    if (searchAttempt) {
      // Publish changes to the library even if the initiating window never receives the result.
      if (selected === item.key) {
        if (shelf.isReady()) refresh();
        else listing = item;
      } else if (shelf.isReady() && existing?.name !== item.name) {
        sendState();
      }
      postTorrentSearchImport("torrent-search-import-result", searchAttempt, { collection: item.key });
      return;
    }
    selectFolder(item.key);
    refresh();
    if (existing && kind === "torrent") notify("Эта раздача уже на Полке. Метаданные обновлены.");
  } catch (error) {
    fail(error.message || "Не удалось добавить раздачу.");
  } finally {
    importingTorrents -= 1;
  }
}

async function chooseTorrent() {
  const chosen = await utils.chooseFile("Добавить торрент с фильмом или сериалом", { allowedFileTypes: ["torrent"] });
  if (typeof chosen === "string") { openShelf(); await importTorrent(chosen); }
}

function addChosenFolder(chosen) {
  if (typeof chosen !== "string") return;
  const path = chosen.replace(/\/+$/u, "");
  if (!canAddFolder(path)) {
    notify("Выберите отдельную папку с видео, а не домашнюю папку или весь диск.");
    return;
  }
  const existing = folders.find((entry) => pathKey(entry) === pathKey(path));
  if (!existing) {
    folders = [...folders, path];
    collectionOrder.add(path);
    saveOrder();
    writePreference(preferences, "folders", folders);
  }
  selectFolder(existing ?? path);
  refresh();
}

function stopDownloadPlayback(path, id) {
  if (playing?.key !== path || (id !== undefined && playing.path !== `${path}/${id}`)) return;
  const s = playing;
  players.postMessage(playerId, "shelf-cancel-open", { session: s.id });
  if (starting === s) starting = null;
  playing = null;
  s.close();
  showStartup();
}

async function purgeTorrent(item, complete) {
  if (purgingTorrents.has(item.key)) {
    notify(PURGE_IN_PROGRESS);
    return;
  }
  if (importingTorrents) {
    notify("Дождитесь добавления раздачи и повторите удаление.");
    return;
  }
  purgingTorrents.add(item.key);
  try {
    stopDownloadPlayback(item.key);
    await engine.downloads.command("purge", { hash: item.hash });
    complete();
  } finally {
    purgingTorrents.delete(item.key);
  }
}

function finishRemoval(path) {
  const index = [...collectionOrder].indexOf(path);
  if (index === -1) return;
  const item = torrents.get(path);
  if (item) {
    torrents.delete(path);
    saveTorrents();
    try { removeMetadata(file, item.hash); }
    catch (error) { iina.console.warn(`Не удалось убрать копию метаданных: ${error}`); }
  } else {
    folders = folders.filter((entry) => entry !== path);
    writePreference(preferences, "folders", folders);
  }
  collectionOrder.delete(path);
  audioReads.delete(path);
  manualAudioRevisions.delete(path);
  if (audioChoices.delete(path)) saveAudioChoices();
  progress.removeCollection(path);
  if (activePlayback?.collection === path) activePlayback = null;
  if (playerId !== null) players.postMessage(playerId, "shelf-collection-invalidated", {
    collection: path, generation: progress.collectionGeneration(path),
  });
  saveOrder();
  const keys = [...collectionOrder];
  if (selected === path) selectFolder(keys[Math.min(index, keys.length - 1)] ?? null);
  refresh();
}

async function removeFolder(path) {
  const item = torrents.get(path);
  if (item) await purgeTorrent(item, () => finishRemoval(path));
  else finishRemoval(path);
}

async function play(video, fromStart) {
  if (starting?.path === video.path) {
    starting.fromStart = fromStart;
    showStartup();
    return;
  }
  cancelStart(true);
  const collection = selected;
  const item = torrents.get(collection);
  let session = null;
  try {
    if (item) {
      session = engine.start(item, video.index, (status) => {
        if (session && starting === session) showStartup(startupDetails(status));
      }, (reason) => streamFailed(session, reason));
      playing?.close();
      starting = playing = Object.assign(session, { path: video.path, title: video.title, fromStart, status: { text: "Ищу раздающих…" } });
      const id = player();
      session.handedOff = true;
      players.postMessage(id, "shelf-prepare", {
        ...playbackSnapshot(collection), session: session.id, hash: item.hash, path: video.path,
        title: video.title, ...session.status,
      });
      shelf.close();
      const base = await session.ready;
      if (starting !== session) return;
      players.postMessage(id, "shelf-stream", { session: session.id, base, position: progress.startPosition(video.path, session.fromStart) });
    } else {
      playing?.close();
      playing = null;
      players.postMessage(player(), "shelf-play", { ...playbackSnapshot(collection), path: video.path,
        position: progress.startPosition(video.path, fromStart) });
      shelf.close();
    }
  } catch (error) {
    const reason = error.message || "IINA не смогла открыть видео.";
    if (session) streamFailed(session, reason);
    else notify(reason);
  }
}

function episodeAction({ collection, id, action, query } = {}) {
  if (selected !== collection || typeof id !== "string") return;
  if (purgingTorrents.has(collection)) {
    notify(PURGE_IN_PROGRESS);
    return;
  }
  const video = listing.videos.find((item) => item.id === id);
  if (!video) {
    notify("Это видео больше не в списке.");
    return;
  }
  if (!torrents.has(collection) && !file.exists(video.path)) {
    refresh();
    notify("Файл больше не найден. Список обновлён.");
    return;
  }
  switch (action) {
    case "play":
    case "play-from-start":
      playbackSearch = typeof query === "string" && query.trim() ? { collection, query } : null;
      play(video, action === "play-from-start");
      break;
    case "reveal":
      if (!torrents.has(collection)) file.showInFinder(video.path);
      else if (!engine.downloads.reveal(engine.downloads.state.jobs[video.path])) {
        refresh(); notify("Локальный файл не найден. Его можно скачать снова.");
      }
      break;
    case "enqueue": case "dequeue": case "delete": case "resume": {
      const item = torrents.get(collection);
      if (!item) return;
      if (action === "delete") stopDownloadPlayback(collection, id);
      engine.downloads.command(action, { hash: item.hash, index: video.index })
        .catch((e) => notify(e.message));
      break;
    }
  }
}

async function batchAction({ collection, request, action, ids, undoToken } = {}) {
  if (!Number.isSafeInteger(request) || typeof collection !== "string") return;
  const result = { collection, request, action };
  try {
    if (selected !== collection) {
      result.error = "Папка изменилась. Выберите видео заново.";
    } else if (action === "enqueue" && purgingTorrents.has(collection)) {
      result.error = PURGE_IN_PROGRESS;
    } else if (action === "undo") {
      if (!lastBatch || lastBatch.token !== undoToken) {
        result.error = "Это действие уже нельзя отменить.";
      } else {
        result.changed = progress.undo(lastBatch.changes);
        result.newer = lastBatch.changes.size - result.changed;
        if (result.changed) publishResumePositions(lastBatch.changes.keys());
        lastBatch = null;
      }
    } else if (["enqueue", "mark-watched", "reset-progress"].includes(action) && Array.isArray(ids) &&
               ids.length && ids.every((id) => typeof id === "string")) {
      // Resolve only IDs from the current listing; the WebView never supplies file paths to edit.
      const remaining = new Set(ids);
      const videos = listing.videos.filter(({ id }) => remaining.delete(id));
      result.missing = remaining.size;
      if (action === "enqueue") {
        const item = torrents.get(collection);
        if (!item) throw new Error("Групповая загрузка доступна только для торрента.");
        const { added = 0 } = videos.length ? await engine.downloads.command("enqueue-batch", {
          hash: item.hash, indices: videos.map((v) => v.index),
        }) : {};
        result.changed = added;
        result.unchanged = videos.length - added;
      } else {
        const changes = progress.edit(action, videos);
        publishResumePositions(changes.keys());
        result.changed = changes.size;
        result.unchanged = videos.length - changes.size;
        if (changes.size) lastBatch = { changes, action, token: ++nextUndoToken };
      }
    } else {
      result.error = "Не удалось распознать групповое действие.";
    }
  } catch (error) {
    iina.console.error(`Не удалось сохранить групповые изменения: ${error}`);
    result.error = action === "enqueue" ? `Не удалось добавить серии в очередь: ${error.message}` : "Не удалось сохранить изменения на Полке.";
  }
  if (action !== "enqueue" && lastBatch && selected === collection) {
    result.undo = { token: lastBatch.token, action: lastBatch.action };
  }
  sendState(result);
}

players.onMessage("shelf-context", ({ entries, theme } = {}) => {
  if (theme === "light" || theme === "dark") appearance = theme;
  if (Array.isArray(entries)) progress.importHistory(entries.filter(({ path }) => isInLibrary(path, folders)));
  if (shelf.isOpen()) sendState();
});

// IINA also closes player windows synchronously while destroying this global
// instance. Only a live instance should persist progress or reopen the shelf.
players.onMessage("shelf-progress", ({ collection, generation, path, position, duration, watched, openedAt } = {}) => onMain(() => {
  if (collection !== undefined && !isCurrentCollection({ collection, generation })) return;
  if (typeof path !== "string" || (!isInLibrary(path, folders) && !torrents.get(path.slice(0, path.lastIndexOf("/")))?.byPath.has(path)) ||
      !Number.isFinite(position) || position < 0 ||
      !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(openedAt)) return;
  if (progress.recordPlayback({ path, position, duration, watched, openedAt })) {
    if (shelf.isReady()) undisplayedProgress.add(pathKey(path));
    publishResumePositions([path]);
  }
}));

players.onMessage("shelf-external-closed", ({ path, openedAt } = {}) => onMain(() => {
  if (typeof path !== "string" || !shelf.isReady()) return;
  const key = pathKey(path);
  if (progress.get(path)?.openedAt === openedAt && undisplayedProgress.delete(key) &&
      listing.videos.some(video => pathKey(video.path) === key)) sendState();
}));

players.onMessage("shelf-audio-tracks", ({ collection, generation, path, tracks } = {}) => onMain(() => {
  if (!isCurrentCollection({ collection, generation }) || !isCollectionVideo(collection, path) || !isAudioTrackList(tracks)) return;
  if (rememberAudioTracks(collection, tracks) && collection === selected && shelf.isReady()) sendState();
}));

players.onMessage("shelf-audio-picked", ({ collection, path, generation, track, revision } = {}) => onMain(() => {
  if (!isCurrentCollection({ collection, generation }) || !isCollectionVideo(collection, path) ||
      !isAudioTrackList([track]) || !Number.isSafeInteger(revision) ||
      revision <= (manualAudioRevisions.get(collection) ?? 0)) return;
  const choice = audioChoices.get(collection) ?? { tracks: [], selectedIndex: null };
  const tracks = appendAudioTracks(choice.tracks, [track]);
  const selectedIndex = audioTrackIndex(tracks, track);
  if (selectedIndex < 0) return;
  manualAudioRevisions.set(collection, revision);
  if (tracks === choice.tracks && selectedIndex === choice.selectedIndex) return;
  publishAudioSelection(collection, { tracks, selectedIndex }, { fromPlayer: true });
}));

players.onMessage("shelf-stream-displayed", ({ session } = {}) => {
  if (!session || starting?.id !== session) return;
  starting.displayed();
  starting = null;
  showStartup();
});

players.onMessage("shelf-playback-closed", ({ collection, generation, session } = {}) => onMain(() => {
  if (!isCurrentCollection({ collection, generation })) return;
  if (session && session !== playing?.id) return;
  if (session && session === starting?.id) {
    starting = null;
    showStartup();
  }
  if (session && session === playing?.id) { playing.close(); playing = null; }
  returnToShelf(collection);
}));

players.onMessage("shelf-stream-error", ({ session } = {}) => {
  if (playing?.id === session) streamFailed(playing, "IINA не смогла прочитать видео из раздачи.");
});

players.onMessage("shelf-user-cancel", ({ session } = {}) => {
  if (!starting || session !== starting.id) return;
  const collection = starting.key;
  cancelStart();
  returnToShelf(collection);
});

players.onMessage("shelf-select-media", ({ session, index } = {}) => {
  const s = playing;
  const item = torrents.get(s?.key);
  const video = item?.videos.find((v) => v.index === index);
  if (!video || s.id !== session || s.path === video.path) return;
  s.path = video.path;
  engine.downloads.command("select", { hash: item.hash, session, index }).catch((e) => streamFailed(s, e.message));
});
players.onMessage("shelf-buffer", (sample) => {
  if (!playing || playing.id !== sample?.session) return;
  engine.downloads.command("buffer", sample).catch((e) => notify(e.message));
});
players.onMessage("shelf-frame", ({session, index}) => {
  if (playing?.id === session) engine.downloads.command("displayed", {session,index}).catch((e) => notify(e.message));
});
players.onMessage("shelf-resume-downloads", ({session}) => {
  if (playing?.id === session) engine.downloads.command("resume").catch((e) => {
    players.postMessage(playerId, "shelf-disk-error", {session, text:e.message});
  });
});

function handleWindowMessage(name, data = {}) {
  switch (name) {
    case "ready":
      torrentSearchDocumentId = typeof data?.documentId === "string" ? data.documentId : null;
      refreshOpenedShelf();
      break;
    case "refresh":
      refresh();
      if (selected && !listing.error) notify(`Список обновлён. Видео: ${listing.videos.length}.`);
      break;
    case "collection-picked":
      if (data.kind === "folder") addChosenFolder(data.path);
      else if (data.kind === "torrent") importTorrent(data.path);
      break;
    case "paste-magnet": importTorrent(data.uri, "magnet"); break;
    case "open-torrent-search": shelf.postMessage("open-torrent-search", { request: data.request }); break;
    case "save-torrent-search-source": saveTorrentSearchSource(data); break;
    case "request-torrent-search-state": {
      const encoded = encodeURIComponent(JSON.stringify(getTorrentSearchContext()));
      shelf.postMessage("torrent-search-state", { encoded });
      break;
    }
    case "search-torrents": searchTorrents(data); break;
    case "import-search-torrent": {
      const { request, windowSession, documentId, deadline, uri } = data;
      const attempt = { request, windowSession, documentId, deadline };
      if (!canPresentSearchImport(attempt)) break;
      if (deadline - Date.now() < MAGNET_IMPORT_TIMEOUT) {
        postTorrentSearchImport("torrent-search-import-result", attempt, {
          error: "Запрос на добавление пришёл слишком поздно. Попробуйте ещё раз.",
        });
      } else {
        // The window can close once this acknowledgement is visible.
        try {
          postTorrentSearchImport("torrent-search-import-accepted", attempt);
        } finally {
          importTorrent(uri ?? "", "magnet", attempt);
        }
      }
      break;
    }
    case "collection-picker-error": notify("Не удалось выбрать папку или торрент-файл."); break;
    case "cancel-start": cancelStart(); break;
    case "resume-downloads":
      if (engine.downloads.state.paused) engine.downloads.command("resume").catch((e) => notify(e.message));
      break;
    case "clear-cache":
      if (data.path===selected && torrents.has(selected)) {
        purgeTorrent(torrents.get(selected), () => notify("Загрузки раздачи удалены. Таймкоды сохранены."))
          .catch((e) => notify(e.message));
      }
      break;
    case "window-closing": if (!starting?.handedOff) cancelStart(); break;
    case "select":
      if (!collectionOrder.has(data.path)) return;
      if (data.searchAttempt !== undefined && !canPresentSearchImport(data.searchAttempt)) return;
      selectFolder(data.path);
      refresh();
      break;
    case "remove": removeFolder(data.path).catch((e) => notify(`Не удалось удалить загрузки: ${e.message}`)); break;
    case "episode-action": episodeAction(data); break;
    case "open-audio-menu": openAudioMenu(data.collection); break;
    case "select-audio": selectAudio(data?.collection, data?.index); break;
    case "audio-retry": openAudioMenu(data.collection, { retry: true }); break;
    case "batch-action": batchAction(data); break;
  }
}

// 1.5.1 has no plugin event for a bare app launch. Its global entry runs before
// the ordinary players, and Finder batches open-file requests for 200 ms.
// Let that batch run, then ask actual players (not our idle playback helper).
const launchPlayers = new Set();
let startupPending = true;
let openedAtLaunch = false;
let awaitingLaunchReplies = false;

function openShelf(search) {
  restoreSearch = search && search.collection === selected && typeof search.query === "string"
    ? { query: search.query, token: ++nextSearchToken } : null;
  startupPending = false;
  openedAtLaunch = false;
  shelf.open();
}

function returnToShelf(collection) {
  const search = playbackSearch;
  playbackSearch = null;
  if (shelf.isOpen()) {
    sendState();
    return;
  }
  if (collectionOrder.has(collection)) selectFolder(collection);
  openShelf(search);
}

players.onMessage("shelf-player-ready", (_, label) => {
  if (typeof label !== "string") return;
  contextPlayer ??= label;
  if (startupPending) launchPlayers.add(label);
});

players.onMessage("shelf-launch-status", (busy, label) => {
  if (busy === true) {
    startupPending = false;
    // A late external open wins over the automatically opened window. A shelf
    // opened explicitly from the menu or after playback is never closed here.
    if (openedAtLaunch) {
      openedAtLaunch = false;
      if (shelf.isOpen()) shelf.close();
    }
  } else if (busy === false && awaitingLaunchReplies && launchPlayers.delete(label) && !launchPlayers.size) {
    awaitingLaunchReplies = false;
    if (startupPending) {
      startupPending = false;
      openedAtLaunch = true;
      shelf.open();
    }
  }
});

menu.addItem(menu.item("Открыть полку", openShelf));
menu.addItem(menu.item("Добавить торрент…", () => {
  chooseTorrent().catch(() => notify("Не удалось открыть выбор торрент-файла."));
}));

engine.downloads.init((state) => {
  if (shelf.isReady()) sendState();
  if (!playing || state.session !== playing.id || !state.key) return;
  const job = state.jobs[state.key];
  players.postMessage(playerId, "shelf-download-state", { session: playing.id, path: state.key,
    size: job.size, have: job.have, complete: job.state === "complete", ahead: state.ahead,
    pos: state.pos, paused: state.paused && job.state !== "complete", need: job.need ?? 0 });
}, notify);

setTimeout(() => {
  if (!startupPending || !launchPlayers.size) {
    startupPending = false;
    return;
  }
  awaitingLaunchReplies = true;
  for (const label of launchPlayers) players.postMessage(label, "shelf-probe-launch", {});
}, 550);
