const { expect, test } = require("@playwright/test");
const { execFileSync, spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startSeeder } = require("../fixtures/audio-seeder.cjs");
const { openPluginWindow } = require("./plugin-window.cjs");

const waiting = "Получаем метаданные раздачи…";
const sending = "Отправляем запрос на добавление…";
const transportError = "Не удалось передать запрос на добавление в IINA. Попробуйте ещё раз.";
const unknownResult = "Результат добавления неизвестен. Проверьте коллекции на Полке.";
const timedOut = "За 90 секунд не удалось получить метаданные раздачи. Попробуйте позже или добавьте файл .torrent.";
const importError = "Не удалось запустить торрент-движок.";
const testHash = "b".repeat(40);
const testMagnet = `magnet:?xt=urn:btih:${testHash}`;
const alternate = {
  title: "Бак", tracker: "Другой трекер", size: 1024, sid: 9,
  magnet: `magnet:?xt=urn:btih:${"a".repeat(40)}`,
};
const release = magnet => ({ title: "Бак", tracker: "Тестовый трекер", size: 4096, sid: 1, magnet });

class TorrentImport {
  constructor(page) {
    this.page = page;
    this.add = page.getByRole("banner").getByRole("button", { name: "Добавить на полку" });
    this.find = page.getByRole("menuitem", { name: "Найти торрент…" });
    this.dialog = page.getByRole("dialog", { name: "Поиск торрентов" });
    this.query = this.dialog.getByRole("searchbox");
    this.clear = this.dialog.getByRole("button", { name: "Очистить поиск" });
    this.close = this.dialog.getByRole("button", { name: "Закрыть" });
    this.status = this.dialog.getByRole("status");
    this.rows = this.dialog.getByRole("listitem");
    this.selectedAdd = this.dialog.getByRole("button", { name: "Добавить: Бак · 4 КиБ · Раздающих: 1 · Тестовый трекер", exact: true });
    this.alternateAdd = this.dialog.getByRole("button", { name: "Добавить: Бак · 1 КиБ · Раздающих: 9 · Другой трекер", exact: true });
    this.bySeeds = this.dialog.getByRole("button", { name: "По раздающим", exact: true });
    this.bySize = this.dialog.getByRole("button", { name: "По размеру", exact: true });
  }

  async open(nativeMenu) {
    if (nativeMenu) await nativeMenu("open-torrent-search", {});
    else {
      await this.add.click();
      await this.find.click();
    }
    await expect(this.query).toBeFocused();
  }

  async searchAndSort() {
    await this.query.fill("Бак");
    await expect(this.rows).toHaveText([/Другой трекер/, /Тестовый трекер/]);
    await this.bySeeds.click();
    await this.dialog.getByRole("menuitemradio", { name: "По размеру", exact: true }).click();
    await expect(this.rows).toHaveText([/Тестовый трекер/, /Другой трекер/]);
  }

  async expectPending(button = this.selectedAdd) {
    await expect(this.status).toHaveText(waiting);
    await expect(this.status).toBeVisible();
    const transform = () => this.status.evaluate(element => getComputedStyle(element, "::before").transform);
    await expect.poll(transform).toMatch(/^matrix/);
    const initial = await transform();
    await expect.poll(transform).not.toBe(initial);
    await expect(this.query).toBeDisabled();
    await expect(this.clear).toBeDisabled();
    await expect(this.bySize).toBeDisabled();
    await expect(this.close).toBeDisabled();
    await expect(button).toBeDisabled();
  }

  async expectFailure(reason, timeout) {
    await expect(this.status).toHaveText(reason, { timeout });
    await expect(this.query).toHaveValue("Бак");
    await expect(this.rows).toHaveText([/Тестовый трекер/, /Другой трекер/]);
    await expect(this.bySize).toBeEnabled();
    await expect(this.close).toBeEnabled();
    await expect(this.query).toBeEditable();
    await expect(this.selectedAdd).toBeFocused();
  }
}

const searchResults = magnet => async () => ({ statusCode: 200, data: [alternate, release(magnet)] });

for (const nativeChrome of [true, false]) {
  const bridge = nativeChrome ? "нативный мост" : "резервный мост";
  test(`${bridge}: сразу после появления индикатора окно можно закрыть без потери импорта`, async ({ page }) => {
    const pending = Promise.withResolvers();
    let forward;
    const host = await openPluginWindow(page, {
      nativeChrome, httpGet: searchResults(testMagnet), importCatalog: () => pending.promise,
      routeWindowMessage(name, data, send) {
        if (name === "import-search-torrent") forward = send;
        else send();
      },
    });
    const search = new TorrentImport(page);
    await search.open(nativeChrome ? host.deliverFromNative : null);
    await search.searchAndSort();
    await search.selectedAdd.click();
    await expect(search.status).toHaveText(sending);
    expect(await search.status.evaluate(element => getComputedStyle(element, "::before").transform)).toBe("none");
    await expect(search.query).toBeDisabled();
    await expect(search.selectedAdd).toBeDisabled();
    expect(host.torrentImports).toEqual([]);
    await expect.poll(() => typeof forward).toBe("function");

    forward();
    await expect(search.status).toHaveText(waiting);
    if (nativeChrome) host.closeNative();
    else host.closeFallback();
    pending.resolve({ hash: testHash, name: "Сохранённая раздача", videos: [{ index: 0, title: "01", section: "" }] });
    await expect.poll(() => host.savedPreferences().torrents).toEqual([testHash]);
    expect(host.isWindowOpen()).toBe(false);
  });
}

test("явный отказ записи в нативный мост возвращает поиск без ожидания подтверждения", async ({ page }) => {
  await page.clock.install();
  let host;
  host = await openPluginWindow(page, {
    nativeChrome: true, httpGet: searchResults(testMagnet),
    routeWindowMessage(name, data, send) {
      if (name === "import-search-torrent") return host.deliverFromNative("torrent-search-import-transport-error", data);
      return send();
    },
  });
  const search = new TorrentImport(page);
  await search.open(host.deliverFromNative);
  await search.searchAndSort();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await search.selectedAdd.click();
  await search.expectFailure(transportError);
  expect(host.torrentImports).toEqual([]);
});

test("резервный мост не запускает просроченную команду, доставленную после следующего импорта", async ({ page }) => {
  let now = Date.now();
  await page.clock.install({ time: now });
  let delayed;
  const secondHash = "a".repeat(40);
  const host = await openPluginWindow(page, {
    httpGet: searchResults(testMagnet),
    now: () => now,
    importCatalog: () => ({ hash: secondHash, name: "Другая раздача", videos: [{ index: 0, title: "01", section: "" }] }),
    routeWindowMessage(name, data, send) {
      if (name === "import-search-torrent" && data.uri === testMagnet) delayed = { data, send };
      else send();
    },
  });
  const search = new TorrentImport(page);
  await search.open();
  await search.searchAndSort();
  await search.selectedAdd.click();
  await expect(search.status).toHaveText(sending);
  await expect.poll(() => delayed).toBeDefined();
  await page.clock.runFor(3000);
  await expect(search.status).toHaveText(sending);
  expect(Number.isSafeInteger(delayed.data.deadline)).toBe(true);

  await page.clock.runFor(110_000);
  now = await page.evaluate(() => Date.now());
  expect(now).toBeGreaterThan(delayed.data.deadline);
  await search.expectFailure(unknownResult);
  await search.alternateAdd.click();
  await expect(search.dialog).toBeHidden();

  delayed.send();
  await page.evaluate(() => window.iina.postMessage("refresh"));
  await expect.poll(() => host.windowMessages.some(({ name }) => name === "notice")).toBe(true);
  expect(host.torrentImports.map(({ args }) => args[3])).toEqual([alternate.magnet]);
  expect(host.savedPreferences()).toMatchObject({ torrents: [secondHash], selectedFolder: `polka-torrent://${secondHash}` });
});

test("потерянный результат возвращает управление и сохраняет выбор прежней папки", async ({ page }) => {
  await page.clock.install();
  const pending = Promise.withResolvers();
  const folder = "/Медиатека/Папка";
  const host = await openPluginWindow(page, {
    httpGet: searchResults(testMagnet), importCatalog: () => pending.promise,
    saved: { folders: [folder], selectedFolder: folder },
  });
  const search = new TorrentImport(page);
  await search.open();
  await search.searchAndSort();
  await page.evaluate(() => {
    const deliver = window.deliver;
    window.deliver = (name, data) => {
      if (name !== "torrent-search-import-result") deliver(name, data);
    };
  });
  await search.selectedAdd.click();
  await search.expectPending();
  pending.resolve({ hash: testHash, name: "Сохранённая раздача", videos: [{ index: 0, title: "01", section: "" }] });
  await expect.poll(() => host.windowMessages.some(({ name }) => name === "torrent-search-import-result")).toBe(true);
  await expect(search.status).toHaveText(waiting);
  await page.clock.runFor(110_000);
  await search.expectFailure(unknownResult);
  expect(host.savedPreferences()).toMatchObject({ torrents: [testHash], selectedFolder: folder });
  expect(host.state.collections.map(({ path }) => path)).toEqual([folder, `polka-torrent://${testHash}`]);
  await search.close.click();
  await expect(page.getByRole("heading", { name: "Папка", exact: true })).toBeVisible();
});

test("команда, доставленная на 105-й секунде, возвращает явный отказ без запуска импортёра", async ({ page }) => {
  let now = Date.now();
  await page.clock.install({ time: now });
  let delayed;
  const host = await openPluginWindow(page, {
    httpGet: searchResults(testMagnet),
    now: () => now,
    importCatalog: () => new Promise(() => {}),
    routeWindowMessage(name, data, send) {
      if (name === "import-search-torrent" && data.uri === testMagnet) delayed = send;
      else send();
    },
  });
  const search = new TorrentImport(page);
  await search.open();
  await search.searchAndSort();
  await search.selectedAdd.click();
  await expect.poll(() => typeof delayed).toBe("function");
  await page.clock.runFor(105_000);
  now = await page.evaluate(() => Date.now());
  delayed();
  await search.expectFailure("Запрос на добавление пришёл слишком поздно. Попробуйте ещё раз.");
  expect(host.torrentImports).toEqual([]);
  expect(host.windowMessages.some(({ name }) => name === "torrent-search-import-accepted")).toBe(false);
});

test("успех у конца срока ждёт подтверждения выбора, а просроченный select не меняет папку", async ({ page }) => {
  let now = Date.now();
  await page.clock.install({ time: now });
  const pending = Promise.withResolvers();
  const folder = "/Медиатека/Папка";
  let delayedSelect;
  const host = await openPluginWindow(page, {
    httpGet: searchResults(testMagnet), importCatalog: () => pending.promise, now: () => now,
    saved: { folders: [folder], selectedFolder: folder },
    routeWindowMessage(name, data, send) {
      if (name === "select") delayedSelect = { data, send };
      else send();
    },
  });
  const search = new TorrentImport(page);
  await search.open();
  await search.searchAndSort();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  now = await page.evaluate(() => Date.now());
  await search.selectedAdd.click();
  await expect(search.status).toHaveText(waiting);
  await page.clock.runFor(109_000);
  now = await page.evaluate(() => Date.now());
  pending.resolve({ hash: testHash, name: "Сохранённая раздача", videos: [{ index: 0, title: "01", section: "" }] });
  await expect.poll(() => delayedSelect?.data.path).toBe(`polka-torrent://${testHash}`);
  await expect(search.dialog).toBeVisible();
  expect(host.state.selected).toBe(folder);

  await page.clock.runFor(2000);
  now = await page.evaluate(() => Date.now());
  await search.expectFailure("Раздача добавлена, но подтверждение выбора коллекции не пришло.");
  delayedSelect.send();
  await page.evaluate(() => window.iina.postMessage("refresh"));
  await expect.poll(() => host.windowMessages.some(({ name }) => name === "notice")).toBe(true);
  expect(host.savedPreferences()).toMatchObject({ torrents: [testHash], selectedFolder: folder });
});

test("немедленный отказ возвращает поиск к прежнему порядку и позволяет закрыть диалог", async ({ page }) => {
  const host = await openPluginWindow(page, {
    httpGet: searchResults(testMagnet),
    importCatalog: () => { throw new Error("exec unavailable"); },
  });
  const search = new TorrentImport(page);
  await search.open();
  await search.searchAndSort();
  await search.selectedAdd.click();
  await search.expectFailure(importError);
  expect(host.savedPreferences().torrents).toBeUndefined();
  expect(host.windowMessages.filter(({ name }) => name === "notice")).toEqual([]);
  await search.close.click();
  await expect(search.dialog).toBeHidden();
});

test("ответ прежней попытки не завершает новый импорт в том же окне", async ({ page }) => {
  const attempts = [];
  const host = await openPluginWindow(page, {
    httpGet: searchResults(testMagnet),
    importCatalog() {
      const attempt = Promise.withResolvers();
      attempts.push(attempt);
      return attempt.promise;
    },
  });
  const search = new TorrentImport(page);
  await search.open();
  await search.searchAndSort();
  await search.selectedAdd.click();
  await expect.poll(() => attempts.length).toBe(1);
  attempts[0].reject(new Error("exec unavailable"));
  await search.expectFailure(importError);
  const first = host.windowMessages.find(({ name }) => name === "torrent-search-import-result");

  await search.alternateAdd.click();
  await expect.poll(() => attempts.length).toBe(2);
  await host.deliverFromNative(first.name, first.data);
  await search.expectPending(search.alternateAdd);
  const secondHash = "a".repeat(40);
  attempts[1].resolve({ hash: secondHash, name: "Другая раздача", videos: [{ index: 0, title: "01", section: "" }] });
  await expect(search.dialog).toBeHidden();
  expect(host.torrentImports.map(({ args }) => [args[0], args[3]])).toEqual([
    ["import-magnet", testMagnet], ["import-magnet", alternate.magnet],
  ]);
  expect(host.savedPreferences().selectedFolder).toBe(`polka-torrent://${secondHash}`);
});

test("успех из закрытой резервной Полки сохраняет коллекцию без выбора в новом пустом окне", async ({ page }) => {
  const attempts = new Map([
    [testMagnet, Promise.withResolvers()], [alternate.magnet, Promise.withResolvers()],
  ]);
  const host = await openPluginWindow(page, {
    httpGet: searchResults(testMagnet),
    importCatalog: uri => attempts.get(uri).promise,
  });
  const search = new TorrentImport(page);
  await search.open();
  await search.searchAndSort();
  await search.selectedAdd.click();
  await search.expectPending();
  const accepted = () => host.windowMessages.filter(({ name }) => name === "torrent-search-import-accepted");
  await expect.poll(() => accepted().length).toBe(1);
  const first = JSON.parse(decodeURIComponent(accepted()[0].data.encoded));
  host.closeFallback();
  host.open();
  await expect(search.dialog).toBeHidden();
  await search.open();
  await search.searchAndSort();
  await search.alternateAdd.click();
  await search.expectPending(search.alternateAdd);
  await expect.poll(() => accepted().length).toBe(2);

  const collection = `polka-torrent://${testHash}`;
  attempts.get(testMagnet).resolve({ hash: testHash, name: "Сохранённая раздача", videos: [{ index: 0, title: "01", section: "" }] });
  await expect.poll(() => host.state.collections.map(({ path }) => path)).toEqual([collection]);
  expect(host.savedPreferences().torrents).toEqual([testHash]);
  expect(host.state.selected).toBeNull();
  expect(host.savedPreferences().selectedFolder).toBeUndefined();
  expect(host.windowMessages.filter(({ name }) => name === "torrent-search-import-result")).toEqual([]);
  // Replay the old success as if it were already in transit when the first window closed.
  await host.deliverFromNative("torrent-search-import-result", { encoded: encodeURIComponent(JSON.stringify({ ...first, collection })) });
  await search.expectPending(search.alternateAdd);
  const secondHash = "a".repeat(40);
  attempts.get(alternate.magnet).resolve({ hash: secondHash, name: "Другая раздача", videos: [{ index: 0, title: "01", section: "" }] });
  await expect(search.dialog).toBeHidden();
  expect(host.savedPreferences()).toMatchObject({ torrents: [testHash, secondHash], selectedFolder: `polka-torrent://${secondHash}` });
});

test("в переоткрытой Полке шириной 420 px фоновую коллекцию можно открыть после закрытия нового поиска", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 568 });
  const pending = Promise.withResolvers();
  const host = await openPluginWindow(page, { httpGet: searchResults(testMagnet), importCatalog: () => pending.promise });
  const search = new TorrentImport(page);
  await search.open();
  await search.searchAndSort();
  await search.selectedAdd.click();
  await search.expectPending();
  host.closeFallback();
  host.open();
  await expect(search.dialog).toBeHidden();
  await search.open();

  const path = `polka-torrent://${testHash}`;
  pending.resolve({ hash: testHash, name: "Сохранённая раздача", videos: [{ index: 0, title: "01", section: "" }] });
  await expect.poll(() => host.state.collections.map(({ path }) => path)).toEqual([path]);
  expect(host.state.selected).toBeNull();
  await search.close.click();
  await page.getByRole("main").getByRole("button", { name: "Выбрать коллекцию", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Выбрать коллекцию" });
  await menu.getByRole("menuitemradio", { name: "Сохранённая раздача" }).click();
  await expect(page.getByRole("button", { name: "Выбрать коллекцию: Сохранённая раздача" })).toBeVisible();
  expect(host.savedPreferences().selectedFolder).toBe(path);
});

test.describe("WebKit и настоящий TorrentStream", () => {
  test.skip(process.env.POLKA_NATIVE_TORRENT_SEARCH !== "1", "соберите native/build.sh и задайте POLKA_NATIVE_TORRENT_SEARCH=1");

  let root, processes, seeder;
  test.beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "polka-torrent-search-"));
    processes = [];
    seeder = null;
  });
  test.afterEach(async ({ page }) => {
    await page.close();
    for (const { child } of processes) child.kill("SIGTERM");
    await Promise.allSettled(processes.map(({ result }) => result));
    seeder?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function runProcess(binary, args, onStdout) {
    const child = spawn(binary, args);
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; onStdout?.(chunk); });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    const result = once(child, "close").then(([status]) => ({ status, stdout, stderr }));
    processes.push({ child, result });
    return result;
  }

  async function seedVideo() {
    const filename = path.join(root, "01.mkv");
    execFileSync("sh", ["tests/fixtures/audio-episode.sh", filename, "Первая", "Вторая", "1"]);
    const bytes = fs.readFileSync(filename);
    const name = `01-${randomBytes(8).toString("hex")}.mkv`;
    seeder = await startSeeder([{ name, bytes }], () => true, { holdTracker: true });
    return { name, bytes };
  }

  for (const closeWindow of [false, true]) {
    const outcome = closeWindow ? "закрытого окна сохраняет коллекцию без повторного открытия" : "открытого окна ждёт метаданные и выбирает коллекцию";
    test(`импорт из ${outcome}`, async ({ page }) => {
      await seedVideo();
      const { hash, magnet, stats } = seeder;
      const key = `polka-torrent://${hash}`;
      if (!closeWindow) {
        const metadata = path.join(root, "data/torrents");
        fs.mkdirSync(metadata, { recursive: true });
        fs.writeFileSync(path.join(metadata, `${hash}.torrent`), "повреждённые метаданные");
      }
      const host = await openPluginWindow(page, { nativeChrome: true, dataRoot: root, runProcess, httpGet: searchResults(magnet) });
      const search = new TorrentImport(page);
      await search.open(host.deliverFromNative);
      await search.searchAndSort();
      await search.selectedAdd.click();

      if (closeWindow) {
        await expect(search.status).toHaveText(waiting);
        host.closeNative();
        expect(host.isWindowOpen()).toBe(false);
      } else {
        await search.expectPending();
        await page.keyboard.press("Escape");
        await page.mouse.click(1, 1);
        await search.close.click({ force: true });
        await search.selectedAdd.click({ force: true });
        await search.expectPending();
        await expect(search.query).toHaveValue("Бак");
      }

      await expect.poll(() => stats.announces).toBeGreaterThan(0);
      expect(stats.connections).toBe(0);
      expect(host.savedPreferences().torrents).toBeUndefined();
      seeder.releaseTracker();
      await expect.poll(() => host.savedPreferences().torrents).toEqual([hash]);
      if (closeWindow) {
        expect(host.isWindowOpen()).toBe(false);
        expect(host.savedPreferences().selectedFolder).toBeUndefined();
        expect(host.windowMessages.filter(({ name }) => name === "torrent-search-import-result")).toEqual([]);
        await page.setViewportSize({ width: 420, height: 568 });
        await host.reopen();
        await expect(page.getByRole("button", { name: "Выбрать коллекцию: Северный маршрут" })).toBeVisible();
      } else {
        await expect(search.dialog).toBeHidden();
        await expect(page.getByRole("heading", { name: "Северный маршрут" })).toBeVisible();
        expect(host.savedPreferences().selectedFolder).toBe(key);
        await expect.poll(() => host.engineCommands).toEqual([{ op: "refresh", hash }]);
        expect(host.state.episodes[0].download).toEqual({});
      }
      expect(host.torrentImports.map(({ args }) => [args[0], args[3]])).toEqual([["import-magnet", magnet]]);
      expect(host.players).toEqual([]);
      expect(host.playerMessages).toEqual([]);
      expect(host.engineCommands.every(({ op }) => op === "refresh")).toBe(true);
      expect(stats.metadataRequests).toBeGreaterThan(0);
      expect(stats.requests).toBe(0);
    });
  }

  test("повторный импорт без пиров выбирает существующую коллекцию с таймкодом и скачанным файлом", async ({ page }) => {
    const { name, bytes } = await seedVideo();
    const { hash, magnet, stats, torrent } = seeder;
    const key = `polka-torrent://${hash}`;
    const episode = `${key}/0`;
    const source = path.join(root, "fixture.torrent");
    const metadata = path.join(root, "data/torrents");
    fs.writeFileSync(source, torrent);
    const binary = path.resolve("Polka.iinaplugin/ShelfWindow.app/Contents/MacOS/TorrentStream");
    const imported = await runProcess(binary, ["import", metadata, "mkv", source]);
    expect(imported.status, imported.stderr).toBe(0);

    const downloads = path.join(root, "data/downloads");
    const complete = path.join(downloads, hash, "0/video", name);
    fs.mkdirSync(path.dirname(complete), { recursive: true });
    fs.writeFileSync(complete, bytes);
    fs.writeFileSync(path.join(downloads, "library.json"), JSON.stringify({
      jobs: { [episode]: { hash, index: 0, name, size: bytes.length, have: bytes.length, state: "complete" } },
    }));
    const folder = "/Медиатека/Папка";
    const progress = { [episode]: { position: 30, duration: 90, watched: false, openedAt: 1 } };
    const host = await openPluginWindow(page, {
      nativeChrome: true, dataRoot: root, runProcess, httpGet: searchResults(magnet),
      saved: { torrents: [hash], folders: [folder], selectedFolder: folder, progress },
    });
    const search = new TorrentImport(page);
    await search.open(host.deliverFromNative);
    await search.searchAndSort();
    await search.selectedAdd.click();

    // The tracker never releases its peer address. The local import must finish well before 90 s.
    await expect(search.dialog).toBeHidden({ timeout: 5000 });
    await expect(page.getByText("Скачано", { exact: true })).toBeVisible();
    expect(host.savedPreferences()).toMatchObject({ torrents: [hash], selectedFolder: key, progress });
    expect(host.state.collections.filter(({ torrent }) => torrent)).toHaveLength(1);
    expect(host.state.episodes[0].progress).toMatchObject({ position: 30 });
    expect(fs.readFileSync(complete)).toEqual(bytes);
    expect(host.torrentImports.map(({ args }) => [args[0], args[3]])).toEqual([["import-magnet", magnet]]);
    expect(stats.announces).toBe(0);
    expect(stats.requests).toBe(0);
    expect(host.players).toEqual([]);
  });

  test("после 90 секунд без пиров можно добавить другую раздачу из прежней отсортированной выдачи", async ({ page }) => {
    test.setTimeout(110_000);
    const magnet = `magnet:?xt=urn:btih:${randomBytes(20).toString("hex")}`;
    await seedVideo();
    const { hash, magnet: otherMagnet, stats } = seeder;
    const host = await openPluginWindow(page, {
      nativeChrome: true, dataRoot: root, runProcess,
      httpGet: async () => ({ statusCode: 200, data: [{ ...alternate, magnet: otherMagnet }, release(magnet)] }),
    });
    const search = new TorrentImport(page);
    await search.open(host.deliverFromNative);
    await search.searchAndSort();
    const start = performance.now();
    await search.selectedAdd.click();
    await search.expectPending();
    await search.expectFailure(timedOut, 100_000);
    expect(performance.now() - start).toBeGreaterThanOrEqual(90_000);
    expect(host.savedPreferences().torrents).toBeUndefined();

    await search.alternateAdd.click();
    await search.expectPending(search.alternateAdd);
    seeder.releaseTracker();
    await expect(search.dialog).toBeHidden();
    await expect(page.getByRole("heading", { name: "Северный маршрут" })).toBeVisible();
    expect(host.torrentImports.map(({ args }) => [args[0], args[3]])).toEqual([
      ["import-magnet", magnet], ["import-magnet", otherMagnet],
    ]);
    expect(host.savedPreferences()).toMatchObject({ torrents: [hash], selectedFolder: `polka-torrent://${hash}` });
    expect(stats.metadataRequests).toBeGreaterThan(0);
    expect(stats.requests).toBe(0);
    expect(host.players).toEqual([]);
  });
});
