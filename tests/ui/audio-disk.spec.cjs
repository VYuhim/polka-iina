const { expect, test } = require("@playwright/test");
const { openPluginWindow } = require("./plugin-window.cjs");

test("добавление папки не запускает читатель; меню показывает озвучки только первой серии по порядку Полки", async ({ page }) => {
  const folder = "/Медиатека/Северный маршрут";
  const host = await openPluginWindow(page, { chooseFolder: folder, media: {
    [`${folder}/10.mkv`]: [{ title: "Другая студия", lang: "rus" }],
    [`${folder}/2.mkv`]: [{ title: "LostFilm", lang: "rus" }, { title: "Оригинал", lang: "eng" }],
  } });
  await page.getByRole("button", { name: "Добавить папку", exact: true }).click();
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
