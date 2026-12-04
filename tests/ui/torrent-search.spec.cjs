const { expect, test } = require("@playwright/test");
const { openPluginWindow } = require("./plugin-window.cjs");

const endpoint = "https://jac.red/api/v1.0/torrents";
const rateLimit = "Сервер ограничил число запросов. Попробуйте позже.";
const searching = "Ищем раздачи…";
const release = {
  title: 'Big Buck Bunny: "Бак" <HD> `${Бак}`',
  magnet: "magnet:?xt=urn:btih:1234567890abcdef1234567890abcdef12345678",
  tracker: "rutracker",
  size: 1073741824,
  sid: 9,
  createTime: "2012-04-04T18:06:00",
  updateTime: "2026-02-04T12:04:01.2173171Z",
};

class TorrentSearch {
  constructor(page) {
    this.emptyShelf = page.getByRole("heading", { name: "Полка пока пуста" });
    this.add = page.getByRole("banner").getByRole("button", { name: "Добавить на полку" });
    this.find = page.getByRole("menuitem", { name: "Найти торрент…" });
    this.dialog = page.getByRole("dialog", { name: "Поиск торрентов" });
    this.query = this.dialog.getByRole("searchbox");
    this.clear = this.dialog.getByRole("button", { name: "Очистить поиск" });
    this.close = this.dialog.getByRole("button", { name: "Закрыть" });
    this.status = this.dialog.getByRole("status");
    this.results = this.dialog.getByRole("list", { name: "Результаты поиска" });
    this.rows = this.results.getByRole("listitem");
  }

  async open(showNativeMenuSelection) {
    if (showNativeMenuSelection) await showNativeMenuSelection();
    else {
      await this.add.click();
      await this.find.click();
    }
    await expect(this.query).toBeFocused();
  }
}

async function holdReadyOnReload(page) {
  await page.addInitScript(() => {
    function holdReady(bridge) {
      const postMessage = bridge.postMessage.bind(bridge);
      bridge.postMessage = (name, data) => {
        if (name === "ready") {
          window.releaseReady = () => postMessage(name, data);
          return;
        }
        return postMessage(name, data);
      };
      return bridge;
    }

    let bridge = window.iina;
    if (bridge) bridge = holdReady(bridge);
    Object.defineProperty(window, "iina", {
      get: () => bridge,
      set: (value) => { bridge = holdReady(value); },
    });
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => typeof window.releaseReady)).toBe("function");
}

async function openSearch(page, { nativeChrome = false } = {}) {
  const search = new TorrentSearch(page);
  const start = new Date("2026-02-04T12:00:00Z");
  await page.clock.install({ time: start });
  const requests = [];
  const host = await openPluginWindow(page, {
    nativeChrome,
    httpGet(url, options) {
      const response = Promise.withResolvers();
      requests.push({ call: structuredClone({ url, options }), response });
      return response.promise;
    },
  });
  const openDialog = () => search.open(nativeChrome ? () => host.deliverFromNative("open-torrent-search", {}) : null);
  await expect(search.emptyShelf).toBeVisible();
  await openDialog();
  await page.clock.pauseAt(new Date(start.getTime() + 60_000));
  return { openDialog, search, requests, host };
}

function reply(response, ...data) {
  response.resolve({ statusCode: 200, data });
}

function windowMessages(host, name) {
  return host.windowMessages.filter((message) => message.name === name);
}

async function refreshWindowState(page, host) {
  const snapshots = windowMessages(host, "state").length;
  await page.evaluate(() => window.iina.postMessage("refresh"));
  await expect.poll(() => windowMessages(host, "state").length).toBeGreaterThan(snapshots);
}

for (const nativeChrome of [false, true]) {
  const windowKind = nativeChrome ? "нативном" : "резервном";
  test(`в ${windowKind} окне запрос ждёт 500 мс после последней правки и показывает пригодные раздачи`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 568 });
    const { search, host, requests } = await openSearch(page, { nativeChrome });
    await expect(search.dialog.getByText("Источник: https://jac.red")).toBeVisible();
    await search.query.fill("Б");
    await page.clock.runFor(250);
    await search.query.fill("  Бак & кот  ");
    await page.clock.runFor(499);
    await expect(search.status).toHaveText("");
    expect(requests).toEqual([]);
    await page.clock.runFor(1);
    await expect.poll(() => requests.map(({ call }) => call)).toEqual([{
      url: endpoint,
      options: { params: { search: "Бак & кот", sort: "sid" } },
    }]);
    await expect(search.status).toHaveText(searching);
    const snapshots = windowMessages(host, "state").length;
    host.open();
    await expect.poll(() => windowMessages(host, "state").length).toBeGreaterThan(snapshots);
    await expect(search.status).toHaveText(searching);

    const v2 = `magnet:?xt=urn:btmh:1220${"1".repeat(64)}`;
    const hybrid = `magnet:?xt=urn:btmh:1220${"2".repeat(64)}&xt=urn:btih:${"3".repeat(40)}`;
    reply(requests[0].response,
      release,
      { ...release, title: "Base32", magnet: "magnet:?%78t=urn%3Abtih%3ABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
      { ...release, title: "BitTorrent v2", magnet: v2, size: 416599244 },
      { ...release, title: "Гибрид", magnet: hybrid },
      { ...release, title: "Повтор xt", magnet: `${release.magnet}&${release.magnet.slice(8)}` },
      { ...release, title: "Короткий хеш", magnet: "magnet:?xt=urn:btih:broken" },
      { ...release, title: "Нулевой хеш", magnet: `magnet:?xt=urn:btih:${"0".repeat(40)}` },
      { ...release, title: "Нет magnet-ссылки", magnet: null },
    );
    await expect(search.rows).toHaveCount(4);
    const row = search.rows.filter({ hasText: release.title });
    await expect(row).toBeVisible();
    await expect(row).toContainText("1 ГиБ");
    await expect(row).toContainText("Раздающих: 9");
    await expect(row).toContainText("rutracker");
    await expect(search.rows.filter({ hasText: "Base32" })).toBeVisible();
    await expect(search.rows.filter({ hasText: "BitTorrent v2" })).toContainText("397,3 МиБ");
    await expect(search.rows.filter({ hasText: "Гибрид" })).toBeVisible();
    if (!nativeChrome) {
      await expect.poll(() => windowMessages(host, "torrent-search-result").length).toBe(1);
      const { data } = windowMessages(host, "torrent-search-result")[0];
      expect(data).toEqual({ encoded: expect.any(String) });
      expect(data.encoded).not.toMatch(/[`$]/);
      expect(JSON.parse(decodeURIComponent(data.encoded)).torrents[0].title).toBe(release.title);
    }
    expect(host.torrentImports).toEqual([]);
    await expect(search.status).toHaveText("Найдено раздач: 4");
    await expect(search.status).toHaveCSS("clip-path", "inset(50%)");
    await expect(search.query).toBeFocused();
  });
}

async function sendPendingQuery(page, requests, query) {
  const index = requests.length;
  await page.clock.runFor(500);
  await expect.poll(() => requests[index]?.call.options.params.search).toBe(query);
  return requests[index].response;
}

async function startQuery(page, search, requests, query) {
  await search.query.fill(query);
  return sendPendingQuery(page, requests, query);
}

test("после непустой выдачи Полка различает пустой ответ, ограничение частоты и сетевой сбой", async ({ page }) => {
  const { search, requests } = await openSearch(page);
  for (const { query, respond, status } of [
    { query: "Пусто", respond: (response) => reply(response), status: "Раздачи не найдены." },
    { query: "Лимит", respond: (response) => response.reject({ statusCode: 429 }), status: rateLimit },
    {
      query: "Обрыв",
      respond: (response) => response.reject(new Error("network disconnected")),
      status: "Не удалось выполнить поиск. Попробуйте позже.",
    },
  ]) {
    reply(await startQuery(page, search, requests, "Б"), release);
    await expect(search.rows).toContainText(release.title);
    await search.query.fill(query);
    await expect(search.results).toBeHidden();
    respond(await sendPendingQuery(page, requests, query));
    await expect(search.status).toHaveText(status);
    await expect(search.results).toBeHidden();
  }
});

for (const statusCode of [200, 429]) {
  const lateRelease = { ...release, title: "Устаревшая выдача" };
  const respondLate = (response) => {
    if (statusCode === 429) response.reject({ statusCode });
    else reply(response, lateRelease);
  };

  test(`запоздавший ${statusCode} не меняет поиск после правки, очистки и повторного открытия диалога`, async ({ page }) => {
    const { openDialog, search, host, requests } = await openSearch(page);
    const replies = () => windowMessages(host, "torrent-search-result").length;
    async function deliverLate(response) {
      const delivered = replies();
      respondLate(response);
      // Wait until the bridge has handed the old reply to the WebView, then inspect the dialog.
      await expect.poll(replies).toBe(delivered + 1);
    }

    const firstInDialog = await startQuery(page, search, requests, "Бак");
    await search.close.click();
    await openDialog();
    await expect(search.query).toHaveValue("");
    await expect(search.status).toHaveText("");
    await expect(search.results).toBeHidden();
    const reopened = await startQuery(page, search, requests, "Бак");
    await deliverLate(firstInDialog);
    await expect(search.status).toHaveText(searching);
    await expect(search.results).toBeHidden();
    reply(reopened, release);
    await expect(search.rows).toContainText(release.title);

    const beforeDebounce = await startQuery(page, search, requests, "Первый");
    await search.query.fill("Бак");
    await deliverLate(beforeDebounce);
    await expect(search.status).toHaveText("");
    await expect(search.results).toBeHidden();
    reply(await sendPendingQuery(page, requests, "Бак"), release);
    await expect(search.rows).toContainText(release.title);

    const duringCurrent = await startQuery(page, search, requests, "Первый");
    const current = await startQuery(page, search, requests, "Бак");
    await deliverLate(duringCurrent);
    await expect(search.results).toBeHidden();
    await expect(search.status).toHaveText(searching);
    reply(current, release);
    await expect(search.rows).toContainText(release.title);

    const afterCurrent = await startQuery(page, search, requests, "Первый");
    reply(await startQuery(page, search, requests, "Бак"), release);
    await expect(search.rows).toContainText(release.title);
    await deliverLate(afterCurrent);
    await expect(search.rows).toHaveCount(1);
    await expect(search.rows).toContainText(release.title);
    await expect(search.status).toHaveText("Найдено раздач: 1");

    const afterClear = await startQuery(page, search, requests, "Первый");
    const sentBeforeClear = requests.length;
    await search.clear.click();
    await deliverLate(afterClear);
    await expect(search.query).toHaveValue("");
    await expect(search.status).toHaveText("");
    await expect(search.results).toBeHidden();
    await page.clock.runFor(500);
    await refreshWindowState(page, host);
    await expect(search.status).toHaveText("");
    expect(requests).toHaveLength(sentBeforeClear);
    await search.query.fill("   ");
    await page.clock.runFor(500);
    await refreshWindowState(page, host);
    await expect(search.status).toHaveText("");
    expect(requests).toHaveLength(sentBeforeClear);
  });

  test(`запоздавший ${statusCode} не использует старый снимок до ready нового документа`, async ({ page }) => {
    const { openDialog, search, host, requests } = await openSearch(page, { nativeChrome: true });
    const beforeReload = await startQuery(page, search, requests, "Первый");
    const oldSnapshot = windowMessages(host, "state").at(-1).data;
    await holdReadyOnReload(page);
    await host.deliverFromNative("state", oldSnapshot);
    await openDialog();
    await search.query.fill("Бак");

    respondLate(beforeReload);
    await expect.poll(() => windowMessages(host, "torrent-search-result").length).toBe(1);
    await expect(search.results).toBeHidden();
    await expect(search.status).toHaveText("");

    await page.clock.runFor(500);
    // Let the host process anything already posted by the document while ready is held.
    await refreshWindowState(page, host);
    expect(requests).toHaveLength(1);

    const snapshots = windowMessages(host, "state").length;
    await page.evaluate(() => window.releaseReady());
    await expect.poll(() => windowMessages(host, "state").length).toBeGreaterThan(snapshots);
    const current = await sendPendingQuery(page, requests, "Бак");
    await host.deliverFromNative("state", oldSnapshot);
    reply(current, release);
    await expect(search.rows).toHaveCount(1);
    await expect(search.rows).toContainText(release.title);
  });

  test(`запоздавший ${statusCode} не попадает в повторно открытую резервную Полку`, async ({ page }) => {
    const { search, host, requests } = await openSearch(page);
    const fromClosedWindow = await startQuery(page, search, requests, "Бак");
    host.closeFallback();
    host.open();
    await expect(search.dialog).toBeHidden();
    await search.open();
    await expect(search.query).toHaveValue("");
    const fromNewWindow = await startQuery(page, search, requests, "Бак");

    respondLate(fromClosedWindow);
    reply(fromNewWindow, release);
    await expect(search.rows).toHaveCount(1);
    await expect(search.rows).toContainText(release.title);
    expect(windowMessages(host, "torrent-search-result")).toHaveLength(1);
  });

  for (const nativeChrome of [true, false]) {
    const windowKind = nativeChrome ? "нативном" : "резервном";
    test(`запоздавший ${statusCode} не попадает в новый документ в том же ${windowKind} окне`, async ({ page }) => {
      const { openDialog, search, host, requests } = await openSearch(page, { nativeChrome });
      const beforeReload = await startQuery(page, search, requests, "Первый");
      await page.reload();
      await expect(search.emptyShelf).toBeVisible();
      await openDialog();
      const afterReload = await startQuery(page, search, requests, "Бак");

      respondLate(beforeReload);
      // The refresh travels through the same queue, after the obsolete HTTP reply has settled.
      await refreshWindowState(page, host);
      await expect(search.results).toBeHidden();
      await expect(search.status).toHaveText(searching);
      expect(windowMessages(host, "torrent-search-result")).toHaveLength(0);

      reply(afterReload, release);
      await expect(search.rows).toContainText(release.title);
    });
  }
}
