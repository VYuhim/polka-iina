const { expect, test } = require("@playwright/test");
const { openShelf } = require("./open-shelf.cjs");
const { openPluginWindow } = require("./plugin-window.cjs");

const add = { name: "Добавить на полку", exact: true };
const command = { name: "add-to-shelf", data: {} };
const folder = { path: "/Медиатека/Северный маршрут", name: "Северный маршрут" };
const otherFolder = { path: "/Медиатека/Дальний берег", name: "Дальний берег" };
const savedWithSecondSelected = { folders: [otherFolder.path, folder.path], selectedFolder: folder.path };
const torrent = { path: "polka-torrent://ocean", name: "Тихий океан", torrent: true };
const magnetHash = "1234567890abcdef1234567890abcdef12345678";
const magnet = `magnet:?xt=urn:btih:${magnetHash}`;
const catalog = { hash: magnetHash, name: torrent.name, videos: [{ index: 0, title: "Маяк", section: "" }] };

function torrentImport(action, ...sources) {
  return { binary: "TorrentStream", args: [action, expect.any(String), expect.any(String), ...sources] };
}

const plusButton = page => page.getByRole("banner").getByRole("button", add);
const addMenu = page => page.getByRole("menu", { name: add.name });
const searchDialog = page => page.getByRole("dialog", { name: "Поиск торрентов" });

async function chooseAddAction(page, name) {
  await plusButton(page).click();
  await addMenu(page).getByRole("menuitem", { name, exact: true }).click();
}

for (const hasCollection of [true, false]) {
  const screen = hasCollection ? folder.name : "Полка пока пуста";
  test(`поиск из меню «+» закрывается с возвратом на экран «${screen}»`, async ({ page }) => {
    await page.setViewportSize({ width: hasCollection ? 840 : 420, height: 568 });
    await openPluginWindow(page, hasCollection ? {
      saved: savedWithSecondSelected,
      media: { [`${folder.path}/Маяк.mkv`]: [] },
    } : {});
    const heading = page.getByRole("heading", { name: screen });
    const plus = plusButton(page);
    const menu = addMenu(page);
    const dialog = searchDialog(page);
    await expect(heading).toBeVisible();
    await expect(page.getByRole("button", { name: /Вставить ссылку/ })).toHaveCount(0);

    await plus.click();
    await expect(menu.getByRole("menuitem")).toHaveText(["Папка или файл .torrent…", "Magnet ссылка", "Найти торрент…"]);
    await menu.getByRole("menuitem", { name: "Найти торрент…" }).click();
    await expect(dialog).toBeInViewport({ ratio: 1 });
    const query = dialog.getByRole("searchbox");
    await expect(query).toBeFocused();
    await query.fill("Маяк");
    await dialog.getByRole("button", { name: "Закрыть" }).click();

    await expect(dialog).toBeHidden();
    await expect(heading).toBeVisible();
    await expect(plus).toBeFocused();
    await chooseAddAction(page, "Найти торрент…");
    await expect(query).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
}

test("резервная Полка сбрасывает поиск при повторном открытии даже в той же странице", async ({ page }) => {
  const host = await openPluginWindow(page, {});
  const dialog = searchDialog(page);
  const query = dialog.getByRole("searchbox");
  await chooseAddAction(page, "Найти торрент…");
  await query.fill("Маяк");

  host.closeFallback();
  host.open();

  await expect(dialog).toBeHidden();
  await chooseAddAction(page, "Найти торрент…");
  await expect(query).toHaveValue("");
});

function pasteFromClipboard(uri) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", uri);
  return document.activeElement.dispatchEvent(new ClipboardEvent("paste", {
    bubbles: true, cancelable: true, clipboardData,
  }));
}

async function holdTorrentSearchReplies(page) {
  await page.evaluate(() => {
    const deliver = window.deliver;
    window.torrentSearchReplies = [];
    window.deliver = (name, data) => {
      if (name === "open-torrent-search") window.torrentSearchReplies.push(() => deliver(name, data));
      else deliver(name, data);
    };
  });
}

test("резервная Полка блокирует ⌘O и magnet, пока мост открывает поиск", async ({ page }) => {
  const host = await openPluginWindow(page, {
    saved: savedWithSecondSelected,
    collectionPick: { kind: "folder", path: otherFolder.path },
    media: { [`${otherFolder.path}/Берег.mkv`]: [] },
    importCatalog: () => catalog,
  });
  const heading = page.getByRole("heading", { name: folder.name });
  const dialog = searchDialog(page);
  await expect(heading).toBeVisible();
  await holdTorrentSearchReplies(page);
  await chooseAddAction(page, "Найти торрент…");
  await expect.poll(() => page.evaluate(() => window.torrentSearchReplies.length)).toBe(1);
  await expect(dialog).toBeHidden();

  await page.keyboard.press("Meta+o");
  const pasteWasIgnored = await page.evaluate(pasteFromClipboard, magnet);
  expect(host.pickerRuns).toBe(0);
  expect(pasteWasIgnored).toBe(true);

  await page.evaluate(() => window.torrentSearchReplies.shift()());
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await expect(heading).toBeVisible();
  expect(host.torrentImports).toEqual([]);
  await page.keyboard.press("Meta+o");
  await expect(page.getByRole("heading", { name: otherFolder.name })).toBeVisible();
  expect(host.pickerRuns).toBe(1);
  expect(await page.evaluate(pasteFromClipboard, magnet)).toBe(false);
  await expect(page.getByRole("heading", { name: torrent.name })).toBeVisible();
  expect(host.torrentImports).toEqual([torrentImport("import-magnet", magnet)]);
});

test("после повторного открытия резервная Полка принимает только новый ответ об открытии поиска", async ({ page }) => {
  const host = await openPluginWindow(page, {});
  const dialog = searchDialog(page);
  await holdTorrentSearchReplies(page);
  await chooseAddAction(page, "Найти торрент…");
  await expect.poll(() => page.evaluate(() => window.torrentSearchReplies.length)).toBe(1);

  host.closeFallback();
  host.open();
  await chooseAddAction(page, "Найти торрент…");
  await expect.poll(() => page.evaluate(() => window.torrentSearchReplies.length)).toBe(2);
  await page.evaluate(() => window.torrentSearchReplies.shift()());
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.torrentSearchReplies.shift()());
  await expect(dialog).toBeVisible();
});

test("после ошибки отправки Полка снова принимает ⌘O и может открыть поиск с синхронным ответом", async ({ page }) => {
  const host = await openPluginWindow(page, {
    collectionPick: { kind: "folder", path: folder.path },
    media: { [`${folder.path}/Маяк.mkv`]: [] },
  });
  await page.evaluate(() => {
    const postMessage = window.iina.postMessage;
    let first = true;
    window.iina.postMessage = (name, data) => {
      if (name !== "open-torrent-search") return postMessage(name, data);
      if (!first) return window.deliver(name, data);
      first = false;
      throw new Error("Bridge unavailable");
    };
  });
  await chooseAddAction(page, "Найти торрент…");
  await expect(page.getByRole("button", { name: "Закрыть уведомление" })).toBeVisible();
  await page.keyboard.press("Meta+o");
  await expect(page.getByRole("heading", { name: folder.name })).toBeVisible();
  expect(host.pickerRuns).toBe(1);

  await chooseAddAction(page, "Найти торрент…");
  await expect(searchDialog(page)).toBeVisible();
});

test("вставка magnet при фокусе на «Закрыть» сохраняет коллекцию, а после закрытия импортирует раздачу", async ({ page }) => {
  const host = await openPluginWindow(page, {
    saved: savedWithSecondSelected,
    importCatalog: () => catalog,
  });
  const heading = page.getByRole("heading", { name: folder.name });
  await expect(heading).toBeVisible();
  await chooseAddAction(page, "Найти торрент…");
  const dialog = searchDialog(page);
  const close = dialog.getByRole("button", { name: "Закрыть" });
  await expect(dialog.getByRole("searchbox")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  expect(await page.evaluate(pasteFromClipboard, magnet)).toBe(true);

  await close.click();
  await expect(heading).toBeVisible();
  expect(host.torrentImports).toEqual([]);
  expect(await page.evaluate(pasteFromClipboard, magnet)).toBe(false);
  await expect(page.getByRole("heading", { name: torrent.name })).toBeVisible();
  expect(host.torrentImports).toEqual([torrentImport("import-magnet", magnet)]);
});

test("⌘O ждёт закрытия поиска, прежде чем открыть системный выбор", async ({ page }) => {
  const host = await openPluginWindow(page, {
    saved: savedWithSecondSelected,
    collectionPick: { kind: "folder", path: otherFolder.path },
    media: { [`${otherFolder.path}/Берег.mkv`]: [] },
  });
  const heading = page.getByRole("heading", { name: folder.name });
  await expect(heading).toBeVisible();
  await chooseAddAction(page, "Найти торрент…");
  const dialog = searchDialog(page);
  await expect(dialog.getByRole("searchbox")).toBeFocused();
  await page.keyboard.press("Meta+o");
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await expect(heading).toBeVisible();
  expect(host.pickerRuns).toBe(0);

  await page.keyboard.press("Meta+o");
  await expect(page.getByRole("heading", { name: otherFolder.name })).toBeVisible();
  expect(host.pickerRuns).toBe(1);
});

for (const nativeChrome of [true, false]) {
  const chrome = nativeChrome ? "нативной" : "резервной";
  test(`в WebKit с ${chrome} шапкой вставка в поле поиска не запускает импорт, а вне поля открывает раздачу`, async ({ page }) => {
    const host = await openPluginWindow(page, {
      nativeChrome,
      importCatalog: () => catalog,
    });
    const empty = page.getByRole("heading", { name: "Полка пока пуста" });
    await expect(empty).toBeVisible();
    if (nativeChrome) {
      await expect(plusButton(page)).toBeHidden();
      await host.deliverFromNative("open-torrent-search", {});
    } else {
      await chooseAddAction(page, "Найти торрент…");
    }

    const dialog = searchDialog(page);
    await expect(dialog.getByRole("searchbox")).toBeFocused();
    // Untrusted paste events cannot insert text, but reveal if Полка cancels the default action.
    expect(await page.evaluate(pasteFromClipboard, magnet)).toBe(true);
    expect(host.torrentImports).toEqual([]);
    await dialog.getByRole("button", { name: "Закрыть" }).click();
    await expect(empty).toBeVisible();
    expect(await page.evaluate(pasteFromClipboard, magnet)).toBe(false);
    await expect(page.getByRole("heading", { name: torrent.name })).toBeVisible();
    expect(host.torrentImports).toEqual([torrentImport("import-magnet", magnet)]);
    await page.keyboard.press("Meta+f");
    await expect(page.getByRole("searchbox", { name: "Поиск видео и разделов в коллекции" })).toBeFocused();
  });
}

test("пункт «Папка или файл .torrent…» открывает папку, подтверждённую в резервном диалоге", async ({ page }) => {
  await openPluginWindow(page, {
    collectionPick: { kind: "folder", path: folder.path },
    media: { [`${folder.path}/Маяк.mkv`]: [] },
  });
  await chooseAddAction(page, "Папка или файл .torrent…");
  await expect(page.getByRole("heading", { name: folder.name })).toBeVisible();
});

test("отмена резервного диалога сохраняет вторую коллекцию и позволяет открыть диалог снова", async ({ page }) => {
  const picks = [null, { kind: "folder", path: otherFolder.path }];
  const host = await openPluginWindow(page, {
    saved: savedWithSecondSelected,
    collectionPick: () => picks.shift(),
    media: { [`${otherFolder.path}/Берег.mkv`]: [] },
  });
  const heading = page.getByRole("heading", { name: folder.name });
  await expect(heading).toBeVisible();
  await chooseAddAction(page, "Папка или файл .torrent…");
  await expect.poll(() => host.pickerRuns).toBe(1);
  await expect(heading).toBeVisible();
  expect(host.savedPreferences().selectedFolder).toBe(folder.path);
  await chooseAddAction(page, "Папка или файл .torrent…");
  await expect(page.getByRole("heading", { name: otherFolder.name })).toBeVisible();
  expect(host.pickerRuns).toBe(2);
});

test("⌘O передаёт подтверждённый .torrent импортёру", async ({ page }) => {
  const path = "/Медиатека/Тихий океан.torrent";
  const host = await openPluginWindow(page, {
    collectionPick: { kind: "torrent", path },
    importCatalog: () => catalog,
  });
  await expect(page.getByRole("heading", { name: "Полка пока пуста" })).toBeVisible();
  await page.keyboard.press("Meta+o");
  await expect(page.getByRole("heading", { name: torrent.name })).toBeVisible();
  expect(host.torrentImports).toEqual([torrentImport("import", path)]);
});

test("пункт «Magnet ссылка» просит импортёр прочитать буфер обмена", async ({ page }) => {
  const host = await openPluginWindow(page, { importCatalog: () => catalog });
  await chooseAddAction(page, "Magnet ссылка");
  await expect(page.getByRole("heading", { name: torrent.name })).toBeVisible();
  expect(host.torrentImports).toEqual([torrentImport("import-magnet")]);
});

test("на пустой Полке одна кнопка в центре, а в шапке остаётся плюс", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 568 });
  await openShelf(page, { selected: null, collections: [], episodes: [], continuation: 0 });

  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Полка пока пуста" })).toBeVisible();
  await expect(main.getByRole("button")).toHaveCount(1);
  await expect(main.getByText("Добавьте папку с видео, файл .torrent или magnet-ссылку.", { exact: true })).toBeVisible();
  await expect(page.getByRole("banner").getByRole("button", add)).toBeVisible();
  await main.getByRole("button", add).click();
  expect(await page.evaluate(() => window.commands)).toEqual([command]);
});

for (const appearance of ["dark", "light"]) {
  test(`единый плюс остаётся доступным при ширине 420 в теме ${appearance}`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 568 });
    await openShelf(page, { appearance, selected: torrent.path, collections: [folder, torrent], episodes: [], continuation: 0 });

    await expect(page.getByRole("complementary", { name: "Коллекции на Полке" })).toBeHidden();
    const header = page.getByRole("banner");
    await expect(header.getByRole("button")).toHaveCount(1);
    const plus = header.getByRole("button", add);
    await expect(plus).toHaveAttribute("title", add.name);
    await plus.click();
    const menu = addMenu(page);
    await expect(menu).toBeInViewport({ ratio: 1 });
    await menu.getByRole("menuitem", { name: "Папка или файл .torrent…" }).click();
    await page.keyboard.press("Meta+o");
    expect(await page.evaluate(() => window.commands)).toEqual([command, command]);
  });
}

test("в широком окне папка из меню и строка в боковой панели вызывают ту же команду", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 568 });
  await openShelf(page, { selected: folder.path, collections: [folder, torrent], episodes: [], continuation: 0 });
  const header = page.getByRole("banner");
  await expect(header.getByRole("button")).toHaveCount(1);
  await header.getByRole("button", add).click();
  await addMenu(page).getByRole("menuitem", { name: "Папка или файл .torrent…" }).click();
  await page.getByRole("complementary", { name: "Коллекции на Полке" }).getByRole("button", add).click();
  expect(await page.evaluate(() => window.commands)).toEqual([command, command]);
});
