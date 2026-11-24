const { core, event, global: players, mpv, preferences } = iina;
const { PLAYER_LABEL, fileURLPath, isInLibrary, pathKey, readFolders, watchedToEnd } = require("./library.js");
const { keyFor, playlistText, readCatalog, validBase } = require("./torrents.js");
const { path: viewPath, module: { createOpeningView } } = __require__("./opening-view.js");
const { audioFallbackNotice, matchingTrack } = require("./audio.js");
let current = null;
let pending = null;
let loading = null;
let queue = null;
let shelfPlayback = null;
let episodeAudio = null;
let fileStartedAt = null;
let lastSent = null;
let timerStarted = false;
let openingView = null;

const invalidatedCollections = new Map();
function isCurrentShelfPlayback({ collection, generation }) {
  const key = pathKey(collection);
  return !invalidatedCollections.has(key) || invalidatedCollections.get(key) === generation;
}

function playbackIdentity({ collection, generation }) {
  return { collection, generation };
}

function playingEntryId() {
  return (mpv.getNative("playlist") ?? []).find(entry => entry.playing)?.id;
}

function loadForMedia(media) {
  const path = fileURLPath(media) ?? media;
  return loading?.entryId != null && typeof path === "string" &&
    pathKey(path) === pathKey(loading.path) && loading.entryId === playingEntryId() ? loading : null;
}

function save({ force = false, sample = true } = {}) {
  if (!current) return;
  if (sample) {
    const media = mpv.getString("path");
    const path = fileURLPath(media) ?? media;
    if (typeof path === "string" && pathKey(path) === pathKey(current.path)) {
      const duration = mpv.getNative("duration") ?? current.duration;
      const reachedEnd = mpv.getFlag("eof-reached");
      const position = reachedEnd ? duration : mpv.getNative("time-pos");
      if (Number.isFinite(duration) && duration > 0 && Number.isFinite(position) && position >= 0) {
        current.duration = duration;
        current.position = Math.min(position, duration);
        current.watched ||= reachedEnd || watchedToEnd(current.position, duration);
      }
    }
  }

  if (!current.duration) return;
  if (lastSent && lastSent.openedAt === current.openedAt && lastSent.watched === current.watched) {
    const delta = Math.abs(lastSent.position - current.position);
    if (delta < (force ? 0.25 : 3)) return;
  }
  players.postMessage("shelf-progress", current);
  lastSent = { ...current };
}

function libraryHistory() {
  const folders = readFolders(preferences);
  const history = core.getHistory();
  if (!Array.isArray(history)) return [];
  return history.flatMap(({ url, date, progress, duration }, index) => {
    const path = fileURLPath(url);
    if (!isInLibrary(path, folders) || !Number.isFinite(progress) || progress <= 0 ||
        !Number.isFinite(duration) || duration <= 0) return [];
    const timestamp = Number(date);
    return [{ path, position: progress, duration, openedAt: timestamp > 0 ? timestamp : -index }];
  });
}

function embeddedAudioTracks() {
  return (mpv.getNative("track-list") ?? []).filter(track => track.type === "audio" && !track.external)
    .map(({ id, title, lang, metadata }) => ({
      id,
      title: title?.trim() || metadata?.name?.trim() || "",
      lang: lang?.trim() ?? "",
    }));
}

function applyEmbeddedAudio(episode, choice) {
  const { tracks } = episode;
  const first = tracks[0];
  const match = matchingTrack(tracks, choice);
  episode.appliedSelection = choice;
  episode.temporary = Boolean(first && choice && !match);
  // Record the programmatic choice before mpv notifies aid observers.
  episode.aid = first ? String((match ?? first).id) : null;
  if (!first) return null;
  // IINA saves watch-later on close. Keep the timecode, but don't export the
  // automatic track choice into the next external open of this file.
  const options = mpv.getNative("watch-later-options");
  if (Array.isArray(options) && options.includes("aid")) {
    mpv.set("file-local-options/watch-later-options", options.filter(option => option !== "aid").join(","));
  }
  mpv.set("file-local-options/aid", episode.aid);
  return episode.temporary ? audioFallbackNotice(choice, first) : null;
}

if (players.getLabel() === null) {
  players.onMessage("shelf-context-request", ({ withHistory }) => {
    const context = { theme: core.getTheme().appearance };
    if (withHistory) context.entries = libraryHistory();
    // Reply on the next main-loop turn: re-entering the sending JSContext
    // synchronously from a second player context loses its global bindings in 1.5.1.
    setTimeout(() => players.postMessage("shelf-context", context), 0);
  });
  players.onMessage("shelf-probe-launch", () => {
    setTimeout(() => players.postMessage("shelf-launch-status", !core.status.idle || Boolean(core.status.url)), 0);
  });
  // window-loaded precedes mpv loading even for slow files and remote URLs.
  const reportOpen = () => players.postMessage("shelf-launch-status", true);
  event.on("iina.window-loaded", reportOpen);
  event.on("iina.file-started", reportOpen);
  players.postMessage("shelf-player-ready", {});
}

if (players.getLabel() === PLAYER_LABEL) {
  let manualRevision = 0;
  openingView = createOpeningView(iina, viewPath, (session) => players.postMessage("shelf-user-cancel", { session }),
    (session) => players.postMessage("shelf-resume-downloads", { session }));

  function playbackScope(collection, generation, audioSelection, positions, contains = path => isInLibrary(path, [collection])) {
    return { collection, generation, audioSelection, positions: new Map(positions), entryIds: new Set(), contains };
  }

  function isCurrentAudioEpisode(episode) {
    return episode.playback === shelfPlayback && isCurrentShelfPlayback(episode.playback) &&
      !mpv.getFlag("idle-active") && episode.media === mpv.getString("path") && episode.entryId === playingEntryId();
  }

  function rememberPlaylist(playback, startedHere = false) {
    const ids = (mpv.getNative("playlist") ?? [])
      .filter(({ filename }) => playback.contains(fileURLPath(filename) ?? filename))
      .map(entry => entry.id);
    // An edit keeps the IDs of surviving collection entries. An unrelated
    // entry cannot carry the scope forward on its own.
    if (!startedHere && !ids.some(id => playback.entryIds.has(id))) return false;
    playback.entryIds = new Set(ids);
    return true;
  }
  event.on("mpv.playlist-count.changed", () => {
    if (shelfPlayback) rememberPlaylist(shelfPlayback);
  });

  function openStream(active) {
    if (active !== queue || active.stage !== "surface-shown" || !active.base || !isCurrentShelfPlayback(active.playback)) return;
    active.stage = "media";
    // core.open would close this window and open IINA's separate URL dialog.
    mpv.command("loadfile", [active.first.path, "replace"]);
  }
  players.onMessage("shelf-prepare", ({ session, hash, path, title, text, generation = null, audioSelection = null, positions = [] }) => {
    const collection = keyFor(hash);
    if (!isCurrentShelfPlayback({ collection, generation })) return;
    const item = readCatalog(iina.file, hash);
    if (!item.byPath.has(path)) return;
    const playback = playbackScope(collection, generation, audioSelection, positions, path => item.byPath.has(path));
    save({ force: true });
    current = pending = loading = null;
    queue = { session, item, playback, first: { path }, stage: "surface", needsPlaylist: true };
    openingView.present({ session, path, title, text });
  });
  players.onMessage("shelf-opening-status", ({ session, text, fragment, fraction }) => {
    if (queue?.session === session && queue.stage) openingView.metrics({ text, fragment, fraction });
  });
  players.onMessage("shelf-disk-error", ({session,text}) => {
    if(queue?.session===session) core.osd(text);
  });
  players.onMessage("shelf-download-state", (data) => {
    if (queue?.session !== data.session) return;
    queue.download = data;
    if (!queue.stage && data.need > 0 && !queue.warnedSpace) {
      queue.warnedSpace=true;
      core.osd(`Для полной загрузки освободите ещё ${(data.need/1073741824).toFixed(2)} ГиБ`);
    }
    if (queue.stage) openingView.metrics({ percent:percent(data), paused:data.paused, need:data.need });
  });
  function percent(d) { return d.complete ? 100 : d.size > 0 ? Math.min(99, Math.floor(100*d.have/d.size)) : null; }
  function clock(s) { return `${String(Math.floor(s/60)).padStart(2,"0")}:${String(Math.floor(s%60)).padStart(2,"0")}`; }
  function bufferSample() {
    if (!queue || queue.stage || !current || current.path !== mpv.getString("path")) return;
    const video = queue.item.byPath.get(current.path);
    if (!video) return;
    const stalled = mpv.getFlag("paused-for-cache");
    const d = queue.download?.path === current.path ? queue.download : null;
    const at = mpv.getNumber("time-pos");
    const left = Math.max(0,current.duration-at);
    const secs = Math.min(left, Math.max(0, mpv.getNumber("demuxer-cache-duration") || 0));
    const pos = mpv.getNative("stream-pos");
    players.postMessage("shelf-buffer", {session:queue.session,index:video.index,
      pos:Number.isSafeInteger(pos) ? pos : -1, healthy:!stalled && (secs>=5 || secs>=left-0.2 || d?.complete)});
    if (!stalled && !mpv.getFlag("pause") && !d?.paused) {openingView.hideBuffer();return;}
    const disk = d?.pos >= 0 && Number.isFinite(pos) && Math.abs(pos-d.pos)<1048576 ? d.ahead : 0;
    const estimated = d?.size && disk>0 ? Math.min(left,secs+disk/d.size*current.duration) : secs;
    const available = d?.complete ? left : estimated;
    openingView.buffer({session:queue.session,title:video.title,
      text:d?.complete ? "Доступно до конца" : `Можно смотреть ещё ${estimated>secs+1?"≈ ":""}${clock(available)}`,
      fraction:left>0 ? available/left : 1, percent:d ? percent(d) : null, paused:d?.paused, need:d?.need});
  }
  setInterval(bufferSample, 1000);
  players.onMessage("shelf-stream", ({ session, base, position }) => {
    if (queue?.session !== session || !validBase(base)) return;
    queue.base = base;
    queue.first.position = position;
    openStream(queue);
  });
  event.on("mpv.playback-restart", () => {
    const active = queue;
    if (active?.stage === "surface-loaded") {
      active.stage = "surface-shown";
      setTimeout(() => openStream(active), 0);
    } else if (active?.stage === "frame" && mpv.getString("path") === current?.path) {
      active.stage = null;
      openingView.clear();
      setTimeout(() => players.postMessage("shelf-stream-displayed", { session: active.session }), 0);
    } else if (!active?.stage && current && active?.item.byPath.has(current.path)) {
      const index = active.item.byPath.get(current.path).index;
      setTimeout(() => players.postMessage("shelf-frame", {session:active.session,index}),0);
    }
    // Wait for the real frame, not the torrent's loading surface.
    const episode = episodeAudio;
    if (episode?.loaded && !episode.ready && isCurrentAudioEpisode(episode)) {
      const { audioSelection } = episode.playback;
      // A choice made after preload but before the first frame still belongs
      // to this episode; report only the result of the latest selection.
      let notice = episode.preloadNotice;
      if (episode.appliedSelection !== audioSelection) notice = applyEmbeddedAudio(episode, audioSelection);
      else episode.aid = mpv.getString("aid"); // Initial decoder setup is not a manual choice.
      episode.preloadNotice = null;
      episode.ready = true;
      if (notice) core.osd(notice);
      if (!episode.tracks.length) return;
      const identity = playbackIdentity(episode.playback);
      const tracks = episode.tracks.map(({ title, lang }) => ({ title, lang }));
      setTimeout(() => {
        if (isCurrentShelfPlayback(identity)) players.postMessage("shelf-audio-tracks", { ...identity, path: episode.path, tracks });
      }, 0);
    }
  });
  event.on("mpv.aid.changed", observedAid => {
    const episode = episodeAudio;
    if (!episode?.ready || episode.temporary || !isCurrentAudioEpisode(episode)) return;
    // IINA's property event has no file identity. Do not apply a queued
    // notification if it disagrees with the live selection in this episode.
    const aid = mpv.getString("aid");
    if (Number(observedAid) > 0 ? String(observedAid) !== aid : Number(aid) > 0) return;
    if (aid === episode.aid) return;
    episode.aid = aid;
    const track = episode.tracks.find(({ id }) => String(id) === aid);
    if (!track || matchingTrack(episode.tracks, track) !== track) return;
    const selection = { title: track.title, lang: track.lang };
    // The next hook may run before the global context has persisted the choice.
    episode.playback.audioSelection = selection;
    const revision = episode.playback.manualRevision = ++manualRevision;
    players.postMessage("shelf-audio-picked", {
      ...playbackIdentity(episode.playback), path: episode.path, track: selection, revision,
    });
  });
  players.onMessage("shelf-cancel-open", ({ session }) => {
    if (queue?.session !== session) return;
    openingView.clear();
    queue = null;
    pending = loading = null;
    shelfPlayback = null;
    episodeAudio = null;
    core.stop();
  });
  players.onMessage("shelf-play", ({ collection, generation = null, path, position, audioSelection = null, positions = [] } = {}) => {
    if (!readFolders(preferences).includes(collection) || !isInLibrary(path, [collection])) return;
    const playback = playbackScope(collection, generation, audioSelection, positions);
    if (!isCurrentShelfPlayback(playback)) return;
    save({ force: true });
    openingView.clear();
    queue = null;
    pending = { playback, path, position };
    core.open(path);
  });
  function updatePlaybackScopes(identity, update) {
    if (!isCurrentShelfPlayback(identity)) return;
    for (const scope of new Set([shelfPlayback, pending?.playback, queue?.playback])) {
      if (scope?.collection === identity.collection && scope.generation === identity.generation) update(scope);
    }
  }
  players.onMessage("shelf-audio-selection", ({ collection, generation, audioSelection, afterRevision = 0, applyNow = false }) => {
    updatePlaybackScopes({ collection, generation }, scope => {
      if ((scope.manualRevision ?? 0) > afterRevision) return;
      scope.audioSelection = audioSelection;
      const episode = episodeAudio;
      if (applyNow && episode?.ready && episode.playback === scope && isCurrentAudioEpisode(episode)) {
        const notice = applyEmbeddedAudio(episode, audioSelection);
        if (notice) core.osd(notice);
      }
    });
  });
  players.onMessage("shelf-resume-positions", ({ collection, generation, positions }) => {
    updatePlaybackScopes({ collection, generation }, scope => {
      for (const [path, position] of positions) {
        if (position > 0) scope.positions.set(path, position);
        else scope.positions.delete(path);
      }
    });
  });
  players.onMessage("shelf-collection-invalidated", ({ collection, generation }) => {
    const key = pathKey(collection);
    if (generation > (invalidatedCollections.get(key) ?? -Infinity)) invalidatedCollections.set(key, generation);
    // Keep pending, loading and playlist identities: delayed callbacks must
    // recognise the obsolete Shelf request rather than treating it as Finder.
  });

  function prepareLocalLoad(media) {
    const path = fileURLPath(media) ?? media;
    const request = typeof path === "string" && pending && pathKey(path) === pathKey(pending.path) ? pending : null;
    // The next load claims this request or supersedes it. Do not wait for
    // file-loaded: a failed or interrupted load may never reach that event.
    pending = null;
    if (request) {
      shelfPlayback = request.playback;
      rememberPlaylist(shelfPlayback, true);
    } else if (shelfPlayback && !rememberPlaylist(shelfPlayback)) {
      shelfPlayback = null;
    }
    const entryId = playingEntryId();
    if (!shelfPlayback?.entryIds.has(entryId)) return;

    loading = { playback: shelfPlayback, path, entryId, position: request?.position };
    if (!isCurrentShelfPlayback(shelfPlayback)) {
      // Keep the old context so file-loaded cannot mistake this for a Finder open.
      mpv.set("file-local-options/resume-playback", "no");
      return;
    }
    if (!request && shelfPlayback.generation !== null) {
      loading.position = shelfPlayback.positions.get(pathKey(path)) ?? 0;
    }
    // Decide before mpv loads watch-later; seeking at file-loaded is too late.
    if (Number.isFinite(loading.position)) mpv.set("file-local-options/resume-playback", "no");
  }

  mpv.addHook("on_load", 5, () => {
    // IINA can deliver the previous file's end-file after this hook and on_preloaded.
    episodeAudio = null;
    loading = null;
    const active = queue;
    const path = mpv.getString("path");
    const video = active?.item.byPath.get(path);
    if (!video) {
      prepareLocalLoad(path);
      return;
    }
    if (active.stage === "surface") {
      openingView.surface();
      return;
    }
    if (!active.base || !isCurrentShelfPlayback(active.playback)) return;
    const first = active.first?.path === path ? active.first : null;
    if (first) shelfPlayback = active.playback;
    if (shelfPlayback !== active.playback || !rememberPlaylist(active.playback, Boolean(first))) return;
    const entryId = playingEntryId();
    if (!active.playback.entryIds.has(entryId)) return;
    openingView.hideBuffer();
    setTimeout(() => players.postMessage("shelf-select-media", {session:active.session,index:video.index}),0);
    active.first = null;
    const position = first ? first.position : active.playback.positions.get(pathKey(path));
    mpv.set("stream-open-filename", active.base + video.index);
    mpv.set("file-local-options/force-media-title", active.item.videos.length === 1 ? video.title : `${active.item.name} · ${video.title}`);
    mpv.set("file-local-options/resume-playback", "no");
    // The engine fills the complete file on disk independently of the demuxer.
    // Bound RAM, not how much can be downloaded during pause.
    mpv.set("file-local-options/cache-pause-wait", "1");
    mpv.set("file-local-options/demuxer-max-bytes", "64MiB");
    // Let the helper report a 90s no-progress timeout, including while opening.
    mpv.set("file-local-options/network-timeout", "150");
    mpv.set("file-local-options/ytdl", "no");
    // Begin at the saved time in the demuxer; avoid a second seek/buffer
    // cycle just after the first real frame.
    if (Number.isFinite(position) && position > 0) mpv.set("file-local-options/start", position.toFixed(3));
    loading = { playback: active.playback, path, entryId, online: true, position: position ?? 0 };
  });
  mpv.addHook("on_preloaded", 5, () => {
    const media = mpv.getString("path");
    const request = loadForMedia(media);
    if (!request || !isCurrentShelfPlayback(request.playback)) return;
    const { playback, path, entryId } = request;
    const episode = { playback, entryId, media, path, tracks: embeddedAudioTracks(), loaded: false, ready: false };
    episodeAudio = episode;
    episode.preloadNotice = applyEmbeddedAudio(episode, playback.audioSelection);
  });
  mpv.addHook("on_load_fail", 5, () => {
    if (queue && (loading?.online || queue.stage === "surface") && queue.item.byPath.has(mpv.getString("path"))) {
      const session = queue.session;
      setTimeout(() => players.postMessage("shelf-stream-error", { session }), 0);
    }
    loading = null;
  });
}

event.on("iina.file-started", () => { fileStartedAt = Date.now(); });
event.on("iina.file-loaded", (url) => {
  const openedAt = fileStartedAt ?? Date.now();
  fileStartedAt = null;
  save({ force: true, sample: false });
  current = null;
  lastSent = null;
  const media = mpv.getString("path");
  if (queue?.stage === "surface" && media === queue.first?.path) {
    queue.stage = "surface-loaded";
    return; // A loading surface is never a watch event or an episode in the playlist.
  }
  const request = loadForMedia(media);
  loading = null;
  if (request && episodeAudio?.entryId === request.entryId && episodeAudio.playback === request.playback) {
    episodeAudio.loaded = true;
  }
  const online = Boolean(queue && request?.online);
  const path = online ? media : fileURLPath(url);
  if (!online && !isInLibrary(path, readFolders(preferences))) return;
  const playback = request?.playback;
  if (playback && !isCurrentShelfPlayback(playback)) {
    if (!online) core.seekTo(0);
    return;
  }
  if (online && queue.needsPlaylist) {
    queue.needsPlaylist = false;
    const index = queue.item.videos.findIndex((v) => v.path === path);
    if (queue.item.videos.length > 1) {
      const local = "@tmp/torrent-playlist.m3u";
      iina.file.write(local, playlistText(queue.item, path));
      mpv.command("loadlist", [iina.utils.resolvePath(local), "append"]);
      if (index > 0) mpv.command("playlist-move", ["0", String(index + 1)]);
    }
    queue.stage = "frame";
  }

  if (!timerStarted) {
    setInterval(save, 750);
    timerStarted = true;
  }
  const duration = mpv.getNumber("duration");
  current = {
    ...(playback && playbackIdentity(playback)),
    path,
    position: 0,
    duration: duration > 0 && Number.isFinite(duration) ? duration : 0,
    watched: false,
    openedAt,
  };
  if (request && Number.isFinite(request.position) && current.duration > 0) {
    current.position = Math.max(0, Math.min(request.position, current.duration - 0.1));
    if (!online) core.seekTo(current.position);
    save({ force: true, sample: false });
  } else {
    save({ force: true });
  }
});

event.on("mpv.playback-restart", () => save({ force: true }));
event.on("iina.window-will-close", () => {
  save({ force: true });
  const playback = pending?.playback ?? loading?.playback ?? queue?.playback ?? shelfPlayback;
  const session = queue?.session;
  const external = current ?? lastSent;
  openingView?.clear();
  queue = null;
  pending = loading = null;
  shelfPlayback = null;
  episodeAudio = null;
  fileStartedAt = null;
  if (playback) players.postMessage("shelf-playback-closed", { ...playbackIdentity(playback), session });
  else if (external) players.postMessage("shelf-external-closed", { path: external.path, openedAt: external.openedAt });
});
event.on("mpv.end-file", () => {
  openingView?.hideBuffer();
  save({ force: true });
  current = null;
});
event.on("mpv.shutdown", () => {
  save({ force: true, sample: false });
  current = null;
  pending = loading = null;
  queue = null;
  shelfPlayback = null;
  episodeAudio = null;
  fileStartedAt = null;
});
