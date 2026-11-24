const { expect, test } = require("@playwright/test");
const { openPluginWindow } = require("./plugin-window.cjs");

const defaultTrack = "По умолчанию";
const defaultButton = "Озвучка: по умолчанию";
const tracks = [
  { title: "LostFilm", lang: "rus" },
  { title: "Кубик в Кубе", lang: "rus" },
  { title: "Оригинал", lang: "eng" },
];
const labels = [defaultTrack, "LostFilm", "Кубик в Кубе", "Оригинал"];
const audioButton = (page, name) => page.getByRole("button", { name, exact: true });
const audioMenu = page => page.getByRole("menu", { name: "Озвучка коллекции" });

for (const native of [false, true]) {
  test(`выбор и сброс не перечитывают список (${native ? "нативный" : "резервный"} мост)`, async ({ page }) => {
    const folder = "/Медиатека/Северный маршрут";
    const episode = `${folder}/1.mkv`;
    await page.setViewportSize({ width: 840, height: native ? 515 : 568 });
    const host = await openPluginWindow(page, { nativeChrome: native, saved: { folders: [folder] }, media: { [episode]: tracks } });
    const menu = audioMenu(page);
    const checked = menu.getByRole("menuitemradio", { checked: true });

    await audioButton(page, defaultButton).click();
    await expect(menu.getByRole("menuitemradio")).toHaveText(labels);
    await expect(checked).toHaveText([defaultTrack]);
    await menu.getByRole("menuitemradio", { name: "LostFilm" }).click();
    await expect(menu).toBeHidden();

    const chosen = audioButton(page, "Озвучка: LostFilm");
    await expect(chosen).toBeVisible();
    await chosen.click();
    await expect(checked).toHaveText(["LostFilm"]);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(chosen).toBeVisible();
    await chosen.click();
    await expect(checked).toHaveText(["LostFilm"]);
    await chosen.click();
    await expect(menu).toBeHidden();
    await expect(chosen).toBeVisible();

    await chosen.click();
    await expect(menu.getByRole("menuitemradio")).toHaveText(labels);
    await menu.getByRole("menuitemradio", { name: defaultTrack }).click();
    await expect(menu).toBeHidden();
    await audioButton(page, defaultButton).click();
    await expect(menu.getByRole("menuitemradio")).toHaveText(labels);
    await expect(checked).toHaveText([defaultTrack]);
    expect(host.reads).toEqual([episode]);
    expect(host.players).toEqual([]);
    expect(host.prefs.has("progress")).toBe(false);
  });
}

test("одноимённые озвучки можно различить и выбрать по языку", async ({ page }) => {
  const folder = "/Медиатека/Северный маршрут";
  await openPluginWindow(page, { saved: { folders: [folder] }, media: {
    [`${folder}/1.mkv`]: [
      { title: "Дубляж", lang: "rus" }, { title: "Дубляж", lang: "eng" }, { title: "LostFilm", lang: "rus" },
    ],
  } });

  const menu = audioMenu(page);
  await audioButton(page, defaultButton).click();
  const russian = menu.getByRole("menuitemradio", { name: "Дубляж · Русский", exact: true });
  const english = menu.getByRole("menuitemradio", { name: "Дубляж · Английский", exact: true });
  await expect(russian).toBeVisible();
  await expect(english).toBeVisible();
  await expect(menu.getByRole("menuitemradio", { name: "LostFilm", exact: true })).toBeVisible();
  await english.click();

  await audioButton(page, "Озвучка: Дубляж · Английский").click();
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["Дубляж · Английский"]);
});

test("после добавления другой папки запоздалый клик сохраняет выбор для коллекции из меню", async ({ page }) => {
  const route = "/Медиатека/Северный маршрут";
  const shore = "/Медиатека/Дальний берег";
  await openPluginWindow(page, {
    saved: { folders: [route] }, collectionPick: { kind: "folder", path: shore },
    media: { [`${route}/1.mkv`]: tracks, [`${shore}/1.mkv`]: [{ title: "Другая студия", lang: "rus" }] },
  });
  await audioButton(page, defaultButton).click();
  const lostFilm = audioMenu(page).getByRole("menuitemradio", { name: "LostFilm" });
  await expect(lostFilm).toBeVisible();

  await page.evaluate(() => {
    // Hold snapshots at the window boundary, leaving the old menu clickable.
    const deliver = window.deliver;
    let latest;
    window.deliver = (name, data) => {
      if (name === "state") latest = data;
      else deliver(name, data);
    };
    window.heldSelection = () => latest && JSON.parse(decodeURIComponent(latest.encoded)).selected;
    window.resumeSnapshots = () => {
      window.deliver = deliver;
      deliver("state", latest);
    };
    return window.iina.postMessage("add-to-shelf", {});
  });
  await expect.poll(() => page.evaluate(() => window.heldSelection())).toBe(shore);
  await lostFilm.click();
  await expect(audioMenu(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: "Северный маршрут" })).toBeVisible();
  await page.evaluate(() => window.resumeSnapshots());

  await expect(page.getByRole("heading", { name: "Дальний берег" })).toBeVisible();
  await expect(audioButton(page, defaultButton)).toBeVisible();
  await page.getByRole("complementary", { name: "Коллекции на Полке" })
    .getByRole("button", { name: "Северный маршрут" }).click();
  await expect(audioButton(page, "Озвучка: LostFilm")).toBeVisible();
});

test("перезапуск Полки без скачанной серии восстанавливает выбор торрента, а после сброса — только список", async ({ page, context }) => {
  const hash = "1234567890abcdef1234567890abcdef12345678";
  const key = `polka-torrent://${hash}`;
  const episode = `/data/downloads/${hash}/0/video/1.mkv`;
  const catalogs = { [`/data/torrents/${hash}.json`]: {
    hash, name: "Северный маршрут", videos: [{ index: 0, title: "Маяк", section: "" }],
  } };
  const first = await openPluginWindow(page, {
    saved: { torrents: [hash] }, catalogs, media: { [episode]: tracks },
    jobs: { [`${key}/0`]: { hash, index: 0, name: "1.mkv", state: "complete" } },
  });
  await audioButton(page, defaultButton).click();
  await audioMenu(page).getByRole("menuitemradio", { name: "LostFilm" }).click();
  await expect(audioButton(page, "Озвучка: LostFilm")).toBeVisible();
  expect(first.reads).toEqual([episode]);
  await page.close();
  await context.setOffline(true);

  const reopened = await context.newPage();
  const offline = await openPluginWindow(reopened, { saved: first.savedPreferences(), catalogs });
  await audioButton(reopened, "Озвучка: LostFilm").click();
  const menu = audioMenu(reopened);
  await expect(menu.getByRole("menuitemradio")).toHaveText(labels);
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["LostFilm"]);
  await menu.getByRole("menuitemradio", { name: defaultTrack }).click();
  await expect(audioButton(reopened, defaultButton)).toBeVisible();
  expect(offline.reads).toEqual([]);
  await reopened.close();

  const afterReset = await context.newPage();
  const reset = await openPluginWindow(afterReset, { saved: offline.savedPreferences(), catalogs });
  await audioButton(afterReset, defaultButton).click();
  await expect(audioMenu(afterReset).getByRole("menuitemradio")).toHaveText(labels);
  await expect(audioMenu(afterReset).getByRole("menuitemradio", { checked: true })).toHaveText([defaultTrack]);
  expect(reset.reads).toEqual([]);
});

test("прочитанный список без явного выбора переживает перезапуск Полки", async ({ page, context }) => {
  const folder = "/Медиатека/Северный маршрут";
  const episode = `${folder}/1.mkv`;
  const first = await openPluginWindow(page, { saved: { folders: [folder] }, media: { [episode]: tracks } });
  await audioButton(page, defaultButton).click();
  await expect(audioMenu(page).getByRole("menuitemradio")).toHaveText(labels);
  expect(first.reads).toEqual([episode]);
  await page.close();

  const reopened = await context.newPage();
  const offline = await openPluginWindow(reopened, { saved: first.savedPreferences() });
  await audioButton(reopened, defaultButton).click();
  await expect(audioMenu(reopened).getByRole("menuitemradio")).toHaveText(labels);
  await expect(audioMenu(reopened).getByRole("menuitemradio", { checked: true })).toHaveText([defaultTrack]);
  expect(offline.reads).toEqual([]);
});

test("после обновления списка файлов у каждой коллекции остаются свои озвучки и галочка", async ({ page }) => {
  const route = "/Медиатека/Северный маршрут";
  const shore = "/Медиатека/Дальний берег";
  const host = await openPluginWindow(page, { saved: { folders: [route, shore] }, media: {
    [`${route}/1.mkv`]: tracks,
    [`${shore}/1.mkv`]: [{ title: "Другая студия", lang: "rus" }],
  } });
  const collections = page.getByRole("complementary", { name: "Коллекции на Полке" });
  const menu = audioMenu(page);
  const actions = page.getByRole("button", { name: "Действия с коллекцией" });
  const dismissNotice = page.getByRole("button", { name: "Закрыть уведомление" });
  const checked = menu.getByRole("menuitemradio", { checked: true });

  for (const [collection, choice] of [["Северный маршрут", "LostFilm"], ["Дальний берег", "Другая студия"]]) {
    await collections.getByRole("button", { name: collection }).click();
    await expect(page.getByRole("heading", { name: collection, exact: true })).toBeVisible();
    await audioButton(page, defaultButton).click();
    await menu.getByRole("menuitemradio", { name: choice }).click();
    await expect(audioButton(page, `Озвучка: ${choice}`)).toBeVisible();
    await expect(dismissNotice).toBeHidden();
    await actions.click();
    await page.getByRole("menuitem", { name: "Обновить список" }).click();
    await expect(dismissNotice).toBeVisible();
    await expect(page.locator("#notice-text")).toHaveText("Список обновлён. Видео: 1.");
    await dismissNotice.click();
  }

  for (const [collection, choice, expected] of [
    ["Северный маршрут", "LostFilm", labels],
    ["Дальний берег", "Другая студия", [defaultTrack, "Другая студия"]],
  ]) {
    await collections.getByRole("button", { name: collection }).click();
    await audioButton(page, `Озвучка: ${choice}`).click();
    await expect(menu.getByRole("menuitemradio")).toHaveText(expected);
    await expect(checked).toHaveText([choice]);
  }
  expect(host.reads).toEqual([`${route}/1.mkv`, `${shore}/1.mkv`]);
});
