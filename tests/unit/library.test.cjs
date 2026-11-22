const test = require("node:test");
const assert = require("node:assert/strict");
const { scanFolder, continuationIndex } = require("../../Polka.iinaplugin/library.js");

test("сканирование пропускает скрытые и немедийные файлы и сортирует серии по номеру", () => {
  const names = ["Серия 10.mp4", ".тизер.mp4", "Серия 2.mp4", "описание.txt"];
  const file = { list: () => names.map(filename => ({ filename })) };

  const { videos } = scanFolder(file, "/Коллекции/Сезон");

  assert.deepEqual(videos.map(v => v.title), ["Серия 2", "Серия 10"]);
});

test("после досмотра предлагается следующая серия, даже если раннюю пропустили", () => {
  const episodes = [{}, { progress: { watched: true, openedAt: 1 } }, {}];

  const next = continuationIndex(episodes);

  assert.equal(next, 2);
});

test("последняя недосмотренная серия имеет приоритет перед следующей", () => {
  const episodes = [{}, { progress: { position: 30, watched: false, openedAt: 2 } }, {}];

  const next = continuationIndex(episodes);

  assert.equal(next, 1);
});
