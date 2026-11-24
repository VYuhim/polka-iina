const { expect, test } = require("@playwright/test");
const { openPluginWindow } = require("./plugin-window.cjs");

const hash = "1234567890abcdef1234567890abcdef12345678";
const collection = `polka-torrent://${hash}`;
const base = `http://127.0.0.1:12345/${"a".repeat(32)}/`;
const playbackBase = `http://127.0.0.1:12346/${"b".repeat(32)}/`;

test("Полка передаёт сохранённую озвучку при подготовке плеера, до запуска торрент-потока", async ({ page }) => {
  const host = await openPluginWindow(page, {
    saved: {
      torrents: [hash], selectedFolder: collection,
      collectionAudio: [[collection, {
        tracks: [{ title: "Оригинал", lang: "eng" }, { title: "LostFilm", lang: "rus" }], selectedIndex: 1,
      }]],
    },
    catalogs: { [`/data/torrents/${hash}.json`]: { hash, name: "Тихий океан", videos: [
      { index: 5, title: "Маяк", section: "" },
    ] } },
    playbackBase,
  });

  await page.getByRole("button", { name: /^Воспроизвести: Маяк/ }).click();

  await expect.poll(() => host.playerMessages.map(({ name, data }) => [name, data])).toEqual([
    ["shelf-prepare", expect.objectContaining({ path: `${collection}/5`, audioSelection: {
      title: "LostFilm", lang: "rus", label: "LostFilm",
    } })],
    ["shelf-stream", expect.objectContaining({ base: playbackBase })],
  ]);
});

for (const playFirst of [true, false]) {
  test(`поиск озвучки не занимает сеанс просмотра (${playFirst ? "серия уже играет" : "серию открыли во время поиска"})`, async ({ page }) => {
    const streams = [];
    const response = Promise.withResolvers();
    const host = await openPluginWindow(page, {
      saved: { torrents: [hash], selectedFolder: collection },
      catalogs: { [`/data/torrents/${hash}.json`]: { hash, name: "Тихий океан", videos: [
        { index: 1, title: "02 Берег", section: "" }, { index: 5, title: "01 Маяк", section: "" },
      ] } },
      jobs: { [`${collection}/1`]: { order: 3, state: "queued" } },
      playbackBase,
      async serveAudio(args, stdout) {
        streams.push(args);
        // Ignore telemetry and wait for the complete listening line, even if split.
        stdout('{"kind":"status"}\n{"kind":"listen');
        stdout(`ing","base":"${base}"}\n`);
        return new Promise(() => {});
      },
      readAudio: () => response.promise,
    });
    const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
    const audio = page.getByRole("button", { name: "Озвучка: по умолчанию" });
    async function play() {
      await page.getByRole("button", { name: /^Воспроизвести: 02 Берег/ }).click();
      await expect.poll(() => host.playerMessages.find(m => m.name === "shelf-stream")?.data.base).toBe(playbackBase);
      await host.reopen();
    }

    if (playFirst) await play();
    await audio.click();
    await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
    await expect.poll(() => host.reads).toEqual([`${base}5`]);
    if (!playFirst) {
      await audio.click();
      await play();
      await audio.click();
    }
    expect(streams).toHaveLength(1);
    const [, , , sourceHash, index, lease] = streams[0];
    expect([sourceHash, index]).toEqual([hash, "5"]);
    expect(host.files.has(lease)).toBe(true);
    response.resolve([{ title: "LostFilm", lang: "rus" }]);
    await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "LostFilm"]);

    expect(host.files.has(lease)).toBe(false);
    expect(host.engineCommands.filter(c => c.op !== "refresh")).toEqual([
      expect.objectContaining({ op: "open", hash, index: 1 }),
    ]);
    expect(host.playerMessages.map(m => m.name)).toEqual(["shelf-prepare", "shelf-stream"]);
    await expect(page.getByText(/В очереди/)).toBeVisible();
    expect(host.prefs.has("progress")).toBe(false);
  });
}

test("повтор получает новый lease; неверный loopback-адрес не запускает AudioTracks", async ({ page }) => {
  const leases = [];
  const host = await openPluginWindow(page, {
    saved: { torrents: [hash] },
    catalogs: { [`/data/torrents/${hash}.json`]: { hash, name: "Тихий океан", videos: [
      { index: 5, title: "01 Маяк", section: "" },
    ] } },
    async serveAudio(args, stdout) {
      leases.push(args[5]);
      const listening = JSON.stringify({
        kind: "listening", base: leases.length === 1 ? `http://127.0.0.1:65536/${"a".repeat(32)}/` : base,
      }) + "\n";
      stdout(listening);
      return new Promise(() => {});
    },
    readAudio: () => [{ title: "LostFilm", lang: "rus" }],
  });
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  await page.getByRole("button", { name: "Озвучка: по умолчанию" }).click();
  await expect(menu.getByText("Не удалось получить список")).toBeVisible();
  expect(host.reads).toEqual([]);
  expect(host.files.has(leases[0])).toBe(false);

  await menu.getByRole("menuitem", { name: "Повторить" }).click();
  await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "LostFilm"]);

  expect(new Set(leases).size).toBe(2);
  expect(leases.every(lease => !host.files.has(lease))).toBe(true);
  expect(host.reads).toEqual([`${base}5`]);
  expect(host.engineCommands.filter(({ op }) => op !== "refresh")).toEqual([]);
  expect(host.players).toEqual([]);
});
