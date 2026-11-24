const { expect, test } = require("@playwright/test");
const { createAudioReadGate } = require("../fixtures/audio-read-gate.cjs");
const { openPluginWindow } = require("./plugin-window.cjs");

test("добавление папки не запускает читатель; меню показывает озвучки только первой серии по порядку Полки", async ({ page }) => {
  const folder = "/Медиатека/Северный маршрут";
  const host = await openPluginWindow(page, { collectionPick: { kind: "folder", path: folder }, media: {
    [`${folder}/10.mkv`]: [{ title: "Другая студия", lang: "rus" }],
    [`${folder}/2.mkv`]: [{ title: "LostFilm", lang: "rus" }, { title: "Оригинал", lang: "eng" }],
  } });
  await page.getByRole("main").getByRole("button", { name: "Добавить на полку", exact: true }).click();
  const audio = page.getByRole("button", { name: "Озвучка: по умолчанию" });
  await expect(audio).toBeVisible();
  expect(host.reads).toEqual([]);
  await audio.click();
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "LostFilm", "Оригинал"]);
  expect(host.reads).toEqual([`${folder}/2.mkv`]);
  expect(host.players).toEqual([]);
  expect(host.prefs.has("progress")).toBe(false);
  expect(host.engineCommands).toEqual([]);
});

test("офлайн-торрент показывает озвучки первой полностью скачанной серии, не открывая поток", async ({ page }) => {
  const hash = "1234567890abcdef1234567890abcdef12345678";
  const key = `polka-torrent://${hash}`;
  const second = `/data/downloads/${hash}/7/video/2.mkv`;
  const host = await openPluginWindow(page, {
    saved: { torrents: [hash], selectedFolder: key },
    catalogs: { [`/data/torrents/${hash}.json`]: { hash, name: "Тихий океан", videos: [
      { index: 0, title: "10", section: "" }, { index: 5, title: "1", section: "" }, { index: 7, title: "2", section: "" },
    ] } },
    jobs: {
      [`${key}/0`]: { hash, index: 0, name: "10.mkv", state: "complete" },
      [`${key}/5`]: { hash, index: 5, name: "1.mkv", state: "partial" },
      [`${key}/7`]: { hash, index: 7, name: "2.mkv", state: "complete" },
    },
    media: {
      [`/data/downloads/${hash}/0/video/10.mkv`]: [{ title: "Дубляж", lang: "rus" }],
      [`/data/downloads/${hash}/5/video/1.mkv`]: [{ title: "LostFilm", lang: "rus" }],
      [second]: [{ title: "Оригинал", lang: "eng" }],
    },
  });
  await page.getByRole("button", { name: "Озвучка: по умолчанию" }).click();
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "Оригинал"]);
  expect(host.reads).toEqual([second]);
  expect(host.engineCommands.filter(c => ["open", "enqueue", "enqueue-batch"].includes(c.op))).toEqual([]);
  expect(host.players).toEqual([]);
  expect(host.prefs.has("progress")).toBe(false);
});

test("серия без звука открывает готовое меню только с отмеченным пунктом «По умолчанию»", async ({ page }) => {
  const folder = "/Медиатека/Немое кино";
  const host = await openPluginWindow(page, {
    saved: { folders: [folder] }, media: { [`${folder}/Маяк.mkv`]: [] },
  });
  await page.getByRole("button", { name: "Озвучка: по умолчанию" }).click();
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию"]);
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["По умолчанию"]);
  await expect(menu.getByText(/Ищем озвучки|Не удалось получить список|Повторить/).filter({ visible: true })).toHaveCount(0);
  expect(host.reads).toEqual([`${folder}/Маяк.mkv`]);
});

test("ответ на первое чтение обновляет уже повторно открытое меню озвучек", async ({ page }) => {
  const folder = "/Медиатека/Северный маршрут";
  const episode = `${folder}/Маяк.mkv`;
  const audioGate = createAudioReadGate();
  const host = await openPluginWindow(page, {
    saved: { folders: [folder] }, audioGate, media: { [episode]: [{ title: "LostFilm", lang: "rus" }] },
  });
  const audio = page.getByRole("button", { name: /^Озвучка:/ });
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  const loading = menu.getByText("Ищем озвучки…");
  await audio.click();
  await expect(loading).toBeVisible();
  await expect.poll(() => audioGate.pendingPaths).toEqual([episode]);

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await audio.click();
  await expect(loading).toBeVisible();
  audioGate.release();

  await expect(menu.getByRole("menuitemradio", { name: "LostFilm" })).toBeVisible();
  await expect(loading).toBeHidden();
  expect(host.reads).toEqual([episode]);
});

test("ответ, доставленный при закрытом меню, доступен после отключения источника", async ({ page }) => {
  const folder = "/Медиатека/Северный маршрут";
  const episode = `${folder}/Маяк.mkv`;
  const audioGate = createAudioReadGate();
  const host = await openPluginWindow(page, {
    saved: { folders: [folder] }, audioGate, media: { [episode]: [{ title: "LostFilm", lang: "rus" }] },
  });
  const audio = page.getByRole("button", { name: /^Озвучка:/ });
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  const loading = menu.getByText("Ищем озвучки…");
  await audio.click();
  await expect(loading).toBeVisible();
  await expect.poll(() => audioGate.pendingPaths).toEqual([episode]);

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  audioGate.release();
  await expect.poll(() => host.state?.audio).toMatchObject({
    status: "ready", tracks: [{ title: "LostFilm", lang: "rus" }],
  });
  await expect(menu).toBeHidden();
  audioGate.disconnect();

  await audio.click();
  await expect(menu.getByRole("menuitemradio", { name: "LostFilm" })).toBeVisible();
  await expect(loading).toBeHidden();
  expect(host.reads).toEqual([episode]);
});

test("после Esc можно отфильтровать видео, пока читатель озвучек ещё не ответил", async ({ page }) => {
  const folder = "/Медиатека/Северный маршрут";
  const first = `${folder}/Берег.mkv`;
  const audioGate = createAudioReadGate();
  await openPluginWindow(page, {
    saved: { folders: [folder] }, audioGate,
    media: { [first]: [{ title: "LostFilm", lang: "rus" }], [`${folder}/Маяк.mkv`]: [] },
  });
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  const episodes = page.getByRole("button", { name: /^Воспроизвести:/ });
  await expect(episodes).toHaveCount(2);
  await page.getByRole("button", { name: /^Озвучка:/ }).click();
  await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
  await expect.poll(() => audioGate.pendingPaths).toEqual([first]);

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.getByRole("searchbox").fill("Маяк");

  await expect(episodes).toHaveCount(1);
  await expect(episodes).toHaveAccessibleName(/Маяк/);
  expect(audioGate.pendingPaths).toEqual([first]);
});
