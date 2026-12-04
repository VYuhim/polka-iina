const { expect, test } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { openShelf } = require("./open-shelf.cjs");
const { openPluginWindow } = require("./plugin-window.cjs");

const actions = page => page.getByRole("button", { name: "Действия с коллекцией" });
const confirmation = page => page.getByRole("alertdialog");
async function requestRemoval(page) {
  await actions(page).click();
  await page.getByRole("menuitem", { name: "Убрать с Полки…" }).click();
}
const audioButton = (page, title = "по умолчанию") => page.getByRole("button", { name: `Озвучка: ${title}`, exact: true });
const audioMenu = page => page.getByRole("menu", { name: "Озвучка коллекции" });
const lostFilm = [{ title: "LostFilm", lang: "rus" }];
const original = [{ title: "Оригинал", lang: "eng" }];
const addFromWelcome = page => page.getByRole("main").getByRole("button", { name: "Добавить на полку", exact: true });

test("подтверждение предупреждает о сбросе только при удалении коллекции; отмена ничего не отправляет", async ({ page }) => {
  const folder = "/Медиатека/Северный маршрут", torrent = "polka-torrent://route";
  const collections = [{ path: folder, name: "Северный маршрут" }, { path: torrent, name: "Берег", torrent: true }];
  const episodes = [{ id: "1", title: "Маяк", section: "" }];
  await openShelf(page, { selected: folder, collections, episodes, continuation: 0 });

  const dialog = confirmation(page);
  await requestRemoval(page);
  await expect(dialog).toHaveAccessibleDescription(/Настройки озвучки и прогресс просмотра будут удалены.*файлы.*останутся/);
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.commands)).toEqual([]);

  await requestRemoval(page);
  await dialog.getByRole("button", { name: "Убрать папку" }).click();
  await page.evaluate(next => window.deliverState(next), { selected: torrent, collections, episodes, continuation: 0 });
  await requestRemoval(page);
  await expect(dialog).toHaveAccessibleDescription(/Настройки озвучки и прогресс просмотра будут удалены.*Загрузки.*очереди.*удалены.*\.torrent.*останется/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.commands)).toEqual([{ name: "remove", data: { path: folder } }]);

  await actions(page).click();
  await page.getByRole("menuitem", { name: "Удалить загрузки этой раздачи…" }).click();
  await expect(dialog).toHaveAccessibleDescription(/Видео в списке и таймкоды останутся/);
  await dialog.getByRole("button", { name: "Удалить", exact: true }).click();
  expect(await page.evaluate(() => window.commands)).toEqual([
    { name: "remove", data: { path: folder } }, { name: "clear-cache", data: { path: torrent } },
  ]);
});

test("после удаления папки её файлы остаются, а повторное добавление читает свежий список озвучек", async ({ page }, testInfo) => {
  const dataRoot = testInfo.outputPath("plugin-data");
  const folder = testInfo.outputPath("Северный маршрут"), episode = path.join(folder, "Маяк.mkv");
  const notes = path.join(folder, "Заметки.txt");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(episode, JSON.stringify(lostFilm));
  fs.writeFileSync(notes, "Краткое описание");
  const host = await openPluginWindow(page, {
    dataRoot, saved: { folders: [folder] }, collectionPick: { kind: "folder", path: folder },
    readAudio: source => JSON.parse(fs.readFileSync(source, "utf8")),
  });
  await audioButton(page).click();
  await audioMenu(page).getByRole("menuitemradio", { name: "LostFilm" }).click();
  await expect(audioButton(page, "LostFilm")).toBeVisible();

  await requestRemoval(page);
  await confirmation(page).getByRole("button", { name: "Убрать папку" }).click();
  await expect(audioButton(page, "LostFilm")).toBeHidden();
  const addFolder = addFromWelcome(page);
  await expect(addFolder).toBeVisible();
  expect(fs.readFileSync(episode, "utf8")).toBe(JSON.stringify(lostFilm));
  expect(fs.readFileSync(notes, "utf8")).toBe("Краткое описание");
  fs.writeFileSync(episode, JSON.stringify(original));
  await addFolder.click();
  await expect(audioButton(page)).toBeVisible();
  expect(host.reads).toEqual([episode]);
  await audioButton(page).click();

  await expect(audioMenu(page).getByRole("menuitemradio")).toHaveText(["По умолчанию", "Оригинал"]);
  await expect(audioMenu(page).getByRole("menuitemradio", { checked: true })).toHaveText(["По умолчанию"]);
  expect(host.reads).toEqual([episode, episode]);
});

test("история IINA остаётся, но после удаления и перезапуска на Полке виден только новый просмотр из Finder", async ({ page, context }) => {
  const folder = "/Медиатека/Северный маршрут";
  const lighthouse = `${folder}/01 Маяк.mkv`, shore = `${folder}/02 Берег.mkv`;
  const neighbor = `${folder} 2/01 Маяк.mkv`;
  const media = { [lighthouse]: lostFilm, [shore]: lostFilm, [neighbor]: original };
  const openedAt = Date.now() - 60_000;
  const history = [{ path: shore, position: 750, duration: 2700, openedAt }];
  const first = await openPluginWindow(page, {
    nativeChrome: true, media, saved: { folders: [folder, `${folder} 2`], progress: {
      [lighthouse]: { watched: true, duration: 2700, position: 2700, openedAt },
      [neighbor]: { position: 66, duration: 2700, openedAt },
    } },
  });
  first.sendPlayerMessage("shelf-context", { entries: history });
  await expect(page.getByRole("button", { name: /Возобновить: .*Берег, с 12:30/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Воспроизвести: .*Маяк.*Просмотрено/ })).toBeVisible();

  await requestRemoval(page);
  await confirmation(page).getByRole("button", { name: "Убрать папку" }).click();
  await expect(page.getByRole("heading", { name: "Северный маршрут 2", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Возобновить: .*Маяк, с 01:06/ })).toBeVisible();
  expect(first.playerMessages).toEqual([]);
  await page.close();

  const reopened = await context.newPage();
  const host = await openPluginWindow(reopened, {
    media, collectionPick: { kind: "folder", path: folder }, saved: first.savedPreferences(),
  });
  await reopened.getByRole("banner").getByRole("button", { name: "Добавить на полку", exact: true }).click();
  await reopened.getByRole("menuitem", { name: "Папка или файл .torrent…", exact: true }).click();
  const shoreRow = reopened.getByRole("button", { name: /Воспроизвести: .*Берег/ });
  await expect(shoreRow).toBeVisible();
  host.sendPlayerMessage("shelf-context", { entries: history });
  await expect(shoreRow).toHaveAccessibleName(/Не начато/);
  await expect(reopened.getByRole("button", { name: /Воспроизвести: .*Маяк.*Не начато/ })).toBeVisible();
  await shoreRow.click();
  await expect.poll(() => host.playerMessages.find(m => m.name === "shelf-play")?.data)
    .toMatchObject({ collection: folder, generation: expect.any(Number), path: shore, position: 0 });
  await host.reopen();

  const finderProgress = { path: shore, position: 300, duration: 2700, openedAt: Date.now(), watched: false };
  // A late report from a player that was open before removal must not restore its timecode.
  host.sendPlayerMessage("shelf-progress", { ...finderProgress, path: lighthouse, position: 2700, openedAt, watched: true });
  // Even a report timestamped on a new file load belongs to the old Shelf playlist.
  host.sendPlayerMessage("shelf-progress", { ...finderProgress, path: lighthouse, position: 2700, watched: true,
    collection: folder, generation: null });
  host.sendPlayerMessage("shelf-progress", finderProgress);
  host.sendPlayerMessage("shelf-external-closed", { path: shore, openedAt: finderProgress.openedAt });
  await expect(shoreRow).toHaveAccessibleName(/На отметке 05:00 из 45:00/);
  await expect(reopened.getByRole("button", { name: /Воспроизвести: .*Маяк.*Не начато/ })).toBeVisible();
});

test("после повторного добавления список принимает только отчёт плеера текущего поколения", async ({ page }) => {
  const folder = "/Медиатека/Северный маршрут";
  const episode = `${folder}/Маяк.mkv`;
  const host = await openPluginWindow(page, {
    saved: { folders: [folder] }, collectionPick: { kind: "folder", path: folder }, media: { [episode]: original },
  });
  const row = page.getByRole("button", { name: /^Воспроизвести: Маяк/ });
  const launches = () => host.playerMessages.filter(({ name }) => name === "shelf-play").map(({ data }) => data);
  await row.click();
  await expect.poll(() => launches()[0]?.generation).toBeNull();
  await host.reopen();

  await requestRemoval(page);
  await confirmation(page).getByRole("button", { name: "Убрать папку" }).click();
  await expect.poll(() => host.state?.selected).toBeNull();
  const add = addFromWelcome(page);
  await expect(add).toBeVisible();
  await add.click();
  await row.click();
  await expect.poll(() => launches()[1]?.generation).toEqual(expect.any(Number));
  await host.reopen();

  const report = { collection: folder, path: episode };
  host.sendPlayerMessage("shelf-audio-tracks", { ...report, generation: launches()[0].generation, tracks: lostFilm });
  host.sendPlayerMessage("shelf-audio-tracks", { ...report, tracks: [{ title: "Без поколения", lang: "rus" }] });
  host.sendPlayerMessage("shelf-audio-tracks", { ...report, generation: launches()[1].generation, tracks: original });
  await expect.poll(() => host.state?.audio).toMatchObject({ status: "ready" });
  await audioButton(page).click();

  await expect(audioMenu(page).getByRole("menuitemradio")).toHaveText(["По умолчанию", "Оригинал"]);
  expect(host.reads).toEqual([]);
});

test("после переименования снятой папки и повторного добавления того же пути ручной выбор принимает только текущее поколение", async ({ page }, testInfo) => {
  const folder = testInfo.outputPath("Северный маршрут");
  const episode = path.join(folder, "Маяк.mkv");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(episode, "");
  const host = await openPluginWindow(page, {
    dataRoot: testInfo.outputPath("plugin-data"), collectionPick: { kind: "folder", path: folder },
    saved: { folders: [folder], collectionProgressResets: { [folder]: 42 } },
  });
  const row = page.getByRole("button", { name: /^Воспроизвести: Маяк/ });
  const launches = () => host.playerMessages.filter(({ name }) => name === "shelf-play").map(({ data }) => data);
  await row.click();
  await expect.poll(() => launches()[0]?.generation).toBe(42);
  await host.reopen();

  await requestRemoval(page);
  await confirmation(page).getByRole("button", { name: "Убрать папку" }).click();
  await expect.poll(() => host.state?.selected).toBeNull();
  const add = addFromWelcome(page);
  await expect(add).toBeVisible();
  fs.renameSync(folder, testInfo.outputPath("Архив"));
  fs.mkdirSync(folder);
  fs.writeFileSync(episode, "");
  await add.click();
  await row.click();
  await expect.poll(() => launches()[1]?.generation).toEqual(expect.any(Number));
  expect(launches()[1].generation).not.toBe(launches()[0].generation);
  await host.reopen();

  const report = { collection: folder, path: episode };
  host.sendPlayerMessage("shelf-audio-picked", { ...report, generation: launches()[0].generation, track: lostFilm[0], revision: 1 });
  host.sendPlayerMessage("shelf-audio-picked", { ...report, generation: launches()[1].generation, track: original[0], revision: 2 });
  await audioButton(page, "Оригинал").click();
  await expect(audioMenu(page).getByRole("menuitemradio")).toHaveText(["По умолчанию", "Оригинал"]);
  await expect(audioMenu(page).getByRole("menuitemradio", { checked: true })).toHaveText(["Оригинал"]);
  expect(host.playerMessages.filter(({ name }) => name === "shelf-audio-selection")).toEqual([]);
});

for (const torrent of [false, true]) {
  for (const readd of [false, true]) {
    test(`поздний ответ не восстанавливает озвучки ${torrent ? "торрента" : "папки"} (${readd ? "добавили снова" : "сняли с Полки"})`, async ({ page }) => {
      const folder = "/Медиатека/Северный маршрут", episode = `${folder}/Маяк.mkv`;
      const neighbor = "/Медиатека/Дальний берег";
      const hash = "1234567890abcdef1234567890abcdef12345678";
      const key = torrent ? `polka-torrent://${hash}` : folder;
      const catalog = { hash, name: "Северный маршрут", videos: [{ index: 0, title: "Маяк", section: "" }] };
      const oldResponse = Promise.withResolvers();
      const pending = Promise.withResolvers();
      const host = await openPluginWindow(page, {
        nativeChrome: true,
        saved: { folders: torrent ? [neighbor] : [folder, neighbor], torrents: torrent ? [hash] : [], selectedFolder: key },
        media: { [episode]: original, [`${neighbor}/Берег.mkv`]: original },
        ...(torrent && {
          catalogs: { [`/data/torrents/${hash}.json`]: catalog },
          importCatalog: () => catalog,
          async serveAudio(_, stdout) {
            stdout(JSON.stringify({ kind: "listening", base: `http://127.0.0.1:12345/${"a".repeat(32)}/` }) + "\n");
            return new Promise(() => {});
          },
        }),
        readAudio() {
          if (host.reads.length > 1) return original;
          pending.resolve();
          return oldResponse.promise;
        },
      });
      const title = page.getByRole("heading", { name: catalog.name, exact: true });
      const menu = audioMenu(page);
      await audioButton(page).click();
      await pending.promise;
      await page.keyboard.press("Escape");
      await requestRemoval(page);
      await confirmation(page).getByRole("button", { name: torrent ? "Убрать торрент" : "Убрать папку" }).click();
      await expect(page.getByRole("heading", { name: "Дальний берег", exact: true })).toBeVisible();
      await expect(title).toBeHidden();

      if (readd) {
        // The native toolbar sends the dialog's chosen path outside the WebView.
        await page.evaluate(pick => window.iina.postMessage("collection-picked", pick), {
          kind: torrent ? "torrent" : "folder", path: torrent ? "/Медиатека/route.torrent" : folder,
        });
        await expect(title).toBeVisible();
        await audioButton(page).click();
        await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "Оригинал"]);
        await page.keyboard.press("Escape");
      }

      oldResponse.resolve(lostFilm);
      // Refresh travels through the same main queue as the released reader.
      await actions(page).click();
      await page.getByRole("menuitem", { name: "Обновить список" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Список обновлён. Видео: 1." })).toHaveText("Список обновлён. Видео: 1.");
      if (readd) {
        await audioButton(page).click();
        await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "Оригинал"]);
        expect(host.reads).toHaveLength(2);
      } else {
        await expect(title).toBeHidden();
        expect(host.savedPreferences().collectionAudio).toBeUndefined();
      }
    });
  }
}
