const test = require("node:test");
const assert = require("node:assert/strict");
const { createProgressStore } = require("../../Polka.iinaplugin/progress.js");

function preferences() {
  const values = new Map();
  return { get: key => values.get(key), set: (key, value) => values.set(key, value), sync() {} };
}

const firstEpisode = { path: "/Сезон/1.mp4", position: 20, duration: 100, openedAt: 1 };
const secondEpisode = { ...firstEpisode, path: "/Сезон/2.mp4" };

test("сброс перекрывает историю IINA и после повторного открытия Полки", () => {
  const prefs = preferences();
  const first = createProgressStore(prefs);
  first.importHistory([firstEpisode]);

  first.edit("reset-progress", [firstEpisode]);
  const reopened = createProgressStore(prefs);
  reopened.importHistory([firstEpisode]);

  assert.equal(reopened.get(firstEpisode.path), null);
  assert.equal(reopened.startPosition(firstEpisode.path, false), 0);
});

test("сообщение ранее открытого плеера не отменяет ручную отметку", () => {
  const store = createProgressStore(preferences());
  store.edit("mark-watched", [firstEpisode]);

  store.recordPlayback(firstEpisode);

  assert.equal(store.get(firstEpisode.path).watched, true);
});

test("отмена сброса восстанавливает локальный таймкод, сохраняя более новый просмотр", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const store = createProgressStore(preferences());
  store.importHistory([firstEpisode, secondEpisode]);
  store.recordPlayback({ ...secondEpisode, position: 37 });
  const changes = store.edit("reset-progress", [firstEpisode, secondEpisode]);
  t.mock.timers.tick(1000);
  store.recordPlayback({ ...firstEpisode, position: 50, openedAt: Date.now() });

  const restored = store.undo(changes);

  assert.equal(restored, 1);
  assert.equal(store.startPosition(firstEpisode.path, false), 50);
  assert.equal(store.startPosition(secondEpisode.path, false), 37);
});

test("повреждённые настройки сброса не блокируют историю или новый сброс коллекции", () => {
  const folder = "/Сезон";
  for (const invalid of [null, 9, true, "bad", [100]]) {
    const prefs = preferences();
    prefs.set("collectionProgressResets", JSON.stringify(invalid));
    const store = createProgressStore(prefs);
    store.importHistory([firstEpisode]);
    assert.equal(store.startPosition(firstEpisode.path, false), 20);

    store.removeCollection(folder);
    const reopened = createProgressStore(prefs);
    reopened.importHistory([firstEpisode]);

    assert.equal(reopened.startPosition(firstEpisode.path, false), 0);
  }
});
