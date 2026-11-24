const { pathKey, readPreference, watchedToEnd, writePreference } = require("./library.js");

function createProgressStore(preferences) {
  const saved = readPreference(preferences, "progress", {});
  let local = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  const savedResets = readPreference(preferences, "collectionProgressResets", {});
  const collectionResets = new Map(savedResets && typeof savedResets === "object" && !Array.isArray(savedResets)
    ? Object.entries(savedResets).filter(([, time]) => Number.isFinite(time) && time >= 0)
    : []);
  let history = new Map();

  function commit(next) {
    writePreference(preferences, "progress", next);
    local = next;
  }

  function collectionResetAt(key) {
    let resetAt = -Infinity;
    for (let slash = key.lastIndexOf("/"); slash > 0; slash = key.lastIndexOf("/", slash - 1)) {
      resetAt = Math.max(resetAt, collectionResets.get(key.slice(0, slash)) ?? -Infinity);
    }
    return resetAt;
  }

  function collectionGeneration(collection) {
    return collectionResets.get(pathKey(collection)) ?? null;
  }

  function getByKey(key) {
    const entry = local[key];
    if (entry?.reset) return null;
    // IINA keeps its own resume data. After removal, only new playback reports
    // on the Shelf (including Finder opens) should establish progress again.
    return entry ?? (Number.isFinite(collectionResetAt(key)) ? null : history.get(key)) ?? null;
  }

  function get(path) {
    return getByKey(pathKey(path));
  }

  function startPosition(path, fromStart) {
    const key = pathKey(path);
    const entry = getByKey(key);
    if (fromStart || entry?.watched || local[key]?.reset) return 0;
    // Passing null would let IINA resume from its own watch-later data.
    return entry?.position ?? (Number.isFinite(collectionResetAt(key)) ? 0 : null);
  }

  function importHistory(entries) {
    history = new Map(entries.map(({ path, position, duration, openedAt }) => [
      pathKey(path), { position, duration, openedAt, watched: watchedToEnd(position, duration) },
    ]));
  }

  function recordPlayback({ path, position, duration, openedAt, watched }) {
    const key = pathKey(path);
    const previous = local[key];
    // A player opened before a manual edit must not overwrite it with its next tick.
    if (openedAt <= collectionResetAt(key) || previous?.openedAt > openedAt || previous?.editedAt >= openedAt) return false;
    if (previous?.openedAt === openedAt && previous.position === position &&
        previous.duration === duration && previous.watched === (watched === true)) return false;
    commit({ ...local, [key]: { position, duration, openedAt, watched: watched === true } });
    return true;
  }

  function removeCollection(collection) {
    const key = pathKey(collection);
    const prefix = `${key}/`;
    // Include unavailable and unlisted files, not just the current episode rows.
    commit(Object.fromEntries(Object.entries(local).filter(([path]) => !path.startsWith(prefix))));
    collectionResets.set(key, Date.now());
    writePreference(preferences, "collectionProgressResets", Object.fromEntries(collectionResets));
  }

  function edit(action, videos) {
    const changes = new Map();
    const editedAt = Date.now();
    for (const { path } of videos) {
      const key = pathKey(path);
      if (changes.has(key)) continue;
      const entry = get(path);
      let after;
      if (action === "mark-watched" && !entry?.watched) {
        const duration = entry?.duration ?? 0;
        after = { position: duration, duration, watched: true, openedAt: entry?.openedAt ?? null, editedAt };
      } else if (action === "reset-progress" && entry) {
        // A reset must also override any position imported from IINA.
        after = { reset: true, editedAt };
      } else {
        continue;
      }
      changes.set(key, { before: local[key], after });
    }
    if (changes.size) {
      const next = { ...local };
      for (const [key, { after }] of changes) next[key] = after;
      commit(next);
    }
    return changes;
  }

  function undo(changes) {
    const next = { ...local };
    let count = 0;
    for (const [key, { before, after }] of changes) {
      // Keep newer playback and any individual edits made since the batch.
      if (local[key] !== after) continue;
      if (before === undefined) delete next[key];
      else next[key] = before;
      count += 1;
    }
    if (count) commit(next);
    return count;
  }

  return { get, startPosition, collectionGeneration, importHistory, recordPlayback, removeCollection, edit, undo };
}

module.exports = { createProgressStore };
