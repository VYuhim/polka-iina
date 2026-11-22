const { pathKey, readPreference, watchedToEnd, writePreference } = require("./library.js");

function createProgressStore(preferences) {
  const saved = readPreference(preferences, "progress", {});
  let local = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  let history = new Map();

  function commit(next) {
    writePreference(preferences, "progress", next);
    local = next;
  }

  function get(path) {
    const key = pathKey(path);
    const entry = local[key];
    return entry?.reset ? null : entry ?? history.get(key) ?? null;
  }

  function startPosition(path, fromStart) {
    const entry = get(path);
    return fromStart || entry?.watched || local[pathKey(path)]?.reset ? 0 : entry?.position ?? null;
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
    if (previous?.openedAt > openedAt || previous?.editedAt >= openedAt) return;
    commit({ ...local, [key]: { position, duration, openedAt, watched: watched === true } });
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

  return { get, startPosition, importHistory, recordPlayback, edit, undo };
}

module.exports = { createProgressStore };
