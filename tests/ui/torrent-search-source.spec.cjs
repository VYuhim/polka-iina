const { expect, test } = require("@playwright/test");
const { openPluginWindow } = require("./plugin-window.cjs");

const defaultSource = "https://jac.red";
const secondSource = "https://jacred.example.test:8443";
const query = "Бак & кот";
const release = {
  title: 'Второй сервер: "<b>Бак</b>" `${кот}`',
  magnet: "magnet:?xt=urn:btih:1234567890abcdef1234567890abcdef12345678",
  tracker: "rutracker",
  size: 416599244,
  sid: 9,
};

class Search {
  constructor(page) {
    this.add = page.getByRole("banner").getByRole("button", { name: "Добавить на полку" });
    this.find = page.getByRole("menuitem", { name: "Найти торрент…" });
    this.dialog = page.getByRole("dialog", { name: "Поиск торрентов" });
    this.query = this.dialog.getByRole("searchbox");
    this.source = page.getByText(/^Источник: https:\/\//);
    this.status = this.dialog.getByRole("status");
    this.results = this.dialog.getByRole("list", { name: "Результаты поиска" });
    this.rows = this.results.getByRole("listitem");
    this.edit = this.dialog.getByRole("button", { name: "Изменить…" });
    this.editor = page.getByRole("dialog", { name: "Адрес поисковика" });
    this.address = this.editor.getByRole("textbox", { name: "HTTPS-адрес" });
    this.reset = this.editor.getByRole("button", { name: "Вернуть jac.red" });
    this.cancel = this.editor.getByRole("button", { name: "Отмена" });
    this.save = this.editor.getByRole("button", { name: "Сохранить" });
  }

  async open(host, nativeChrome) {
    if (nativeChrome) await host.deliverFromNative("open-torrent-search", {});
    else {
      await this.add.click();
      await this.find.click();
    }
    await expect(this.query).toBeFocused();
  }

  async expectSource(source) {
    await expect(this.dialog.getByText(`Источник: ${source}`, { exact: true })).toBeVisible();
  }

  async saveSource(source) {
    await this.edit.click();
    await this.address.fill(source);
    await this.save.click();
    await expect(this.editor).toBeHidden();
  }
}

async function openSearch(page, { saved, media, nativeChrome = false, beforeSearch } = {}) {
  const search = new Search(page);
  const time = new Date("2026-02-04T12:00:00Z");
  await page.setViewportSize({ width: 420, height: 568 });
  await page.clock.install({ time });
  const requests = [];
  const host = await openPluginWindow(page, {
    saved,
    media,
    nativeChrome,
    httpGet(url, options) {
      const response = Promise.withResolvers();
      requests.push({ call: structuredClone({ url, options }), response });
      return response.promise;
    },
  });
  if (beforeSearch) await beforeSearch();
  else await expect(page.getByRole("heading", { name: "Полка пока пуста" })).toBeVisible();
  await search.open(host, nativeChrome);
  await page.clock.pauseAt(new Date(time.getTime() + 60_000));
  return { search, requests, host };
}

async function nextRequest(page, requests, source, text, delay = 500) {
  const index = requests.length;
  await page.clock.runFor(delay);
  await expect.poll(() => requests[index]?.call).toEqual({
    url: `${source}/api/v1.0/torrents`,
    options: { params: { search: text, sort: "sid" } },
  });
  return requests[index].response;
}

function reply(response, ...data) {
  response.resolve({ statusCode: 200, data });
}

function resultMessages(host) {
  return host.windowMessages.filter(({ name }) => name === "torrent-search-result");
}

function reconciliationMessages(host) {
  return host.windowMessages.filter(({ name }) => name === "torrent-search-state");
}

async function refreshSnapshot(page, host) {
  const snapshots = host.windowMessages.filter(({ name }) => name === "state").length;
  await page.evaluate(() => window.iina.postMessage("refresh"));
  await expect.poll(() => host.windowMessages.filter(({ name }) => name === "state").length).toBeGreaterThan(snapshots);
}

test("подтверждённый HTTPS-адрес с портом виден и используется после открытия Полки с новым глобальным модулем", async ({ page, context }) => {
  const { search, host, requests } = await openSearch(page);
  await search.expectSource(defaultSource);
  await search.saveSource(`  ${secondSource}/  `);
  await search.expectSource(secondSource);
  expect(requests).toEqual([]);

  host.closeFallback();
  host.open();
  await expect(search.dialog).toBeHidden();
  await search.open(host);
  await search.expectSource(secondSource);

  const saved = host.savedPreferences();
  await page.close();
  const reopened = await context.newPage();
  const next = await openSearch(reopened, { saved });
  await next.search.expectSource(secondSource);
  await next.search.query.fill(`  ${query}  `);
  reply(await nextRequest(reopened, next.requests, secondSource, query), release);
  await expect(next.search.rows).toHaveCount(1);
  await expect(next.search.rows).toContainText(release.title);
});

for (const nativeChrome of [false, true]) {
  const windowKind = nativeChrome ? "нативном" : "резервном";
  test(`в ${windowKind} окне подтверждение применяет новый адрес без снимка состояния`, async ({ page }) => {
    const { search, requests, host } = await openSearch(page, { nativeChrome });
    await search.expectSource(defaultSource);
    await search.query.fill(query);
    await search.edit.click();
    await search.address.fill(`${secondSource}/`);
    const snapshots = host.windowMessages.filter(({ name }) => name === "state").length;
    await page.evaluate(() => {
      const deliver = window.deliver;
      window.deliver = (name, data) => {
        if (name !== "state") deliver(name, data);
      };
    });

    await search.save.click();
    await expect(search.editor).toBeHidden();
    expect(host.savedPreferences()).toMatchObject({ torrentSearchSource: secondSource });
    await search.expectSource(secondSource);
    await expect(search.edit).toHaveAccessibleDescription(`Источник: ${secondSource}`);
    await expect(search.query).toHaveValue(query);
    reply(await nextRequest(page, requests, secondSource, query), release);
    await expect(search.rows).toContainText(release.title);
    expect(host.windowMessages.filter(({ name }) => name === "state")).toHaveLength(snapshots);
  });
}

test("повторное сохранение применяет уже действующий адрес, если окно не получило его при сверке", async ({ page }) => {
  const { search, requests, host } = await openSearch(page);
  await search.edit.click();
  await search.address.fill(secondSource);
  await page.evaluate(() => {
    const deliver = window.deliver;
    let dropFirstConfirmation = true;
    window.deliver = (name, data) => {
      if (name === "torrent-search-state") return;
      if (name === "torrent-search-source-saved" && dropFirstConfirmation) {
        dropFirstConfirmation = false;
        return;
      }
      deliver(name, data);
    };
  });
  await search.save.click();
  await expect.poll(() => host.savedPreferences().torrentSearchSource).toBe(secondSource);
  await page.clock.runFor(5000);
  await expect(search.editor.getByRole("alert")).toContainText("Подтверждение сохранения не пришло");
  await expect.poll(() => reconciliationMessages(host).length).toBe(1);
  await expect(search.source).toHaveText(`Источник: ${defaultSource}`);

  await search.save.click();
  await expect(search.editor).toBeHidden();
  await search.expectSource(secondSource);
  await search.query.fill(query);
  reply(await nextRequest(page, requests, secondSource, query), release);
  await expect(search.rows).toContainText(release.title);
});

for (const finalSource of ["https://third.example.test", defaultSource]) {
  const action = finalSource === defaultSource ? "возврата к исходному адресу" : "подтверждения третьего адреса";
  test(`запоздавшая сверка не откатывает источник после ${action}`, async ({ page }) => {
    const { search, requests, host } = await openSearch(page);
    await search.query.fill(query);
    const first = await nextRequest(page, requests, defaultSource, query);
    await search.edit.click();
    await search.address.fill(secondSource);
    await page.evaluate(() => {
      const deliver = window.deliver;
      let dropFirstConfirmation = true;
      window.deliver = (name, data) => {
        if (name === "torrent-search-source-saved" && dropFirstConfirmation) {
          dropFirstConfirmation = false;
          return;
        }
        if (name === "torrent-search-state" && !window.releaseReconciliation) {
          window.releaseReconciliation = () => deliver(name, data);
          return;
        }
        if (name === "torrent-search-result" && !window.releaseObsoleteResult) {
          window.releaseObsoleteResult = () => deliver(name, data);
          return;
        }
        deliver(name, data);
      };
    });
    reply(first, { ...release, title: "Устаревший ответ" });
    await expect.poll(() => page.evaluate(() => typeof window.releaseObsoleteResult)).toBe("function");

    await search.save.click();
    await expect.poll(() => host.savedPreferences().torrentSearchSource).toBe(secondSource);
    await page.clock.runFor(5000);
    await expect(search.editor.getByRole("alert")).toContainText("Подтверждение сохранения не пришло");
    await expect.poll(() => page.evaluate(() => typeof window.releaseReconciliation)).toBe("function");
    await expect(search.source).toHaveText(`Источник: ${defaultSource}`);

    await search.address.fill(finalSource);
    await search.save.click();
    await expect(search.editor).toBeHidden();
    await search.expectSource(finalSource);
    await page.evaluate(() => {
      window.releaseReconciliation();
      window.releaseObsoleteResult();
    });
    await search.expectSource(finalSource);
    await expect(search.query).toHaveValue(query);
    await expect(search.status).toHaveText("");
    await expect(search.results).toBeHidden();

    reply(await nextRequest(page, requests, finalSource, query), release);
    await expect(search.rows).toHaveCount(1);
    await expect(search.rows).toContainText(release.title);
  });
}

test("запоздавший снимок прежнего сеанса не меняет поиск в повторно открытой Полке", async ({ page }) => {
  const { search, requests, host } = await openSearch(page);
  await search.expectSource(defaultSource);
  const oldSnapshot = host.windowMessages.filter(({ name }) => name === "state").at(-1).data;
  const oldSession = host.state.torrentSearch.windowSession;
  host.closeFallback();
  host.open();
  await expect(search.dialog).toBeHidden();
  await expect.poll(() => host.state.torrentSearch.windowSession).toBeGreaterThan(oldSession);
  await search.open(host);

  await page.evaluate((snapshot) => window.deliver("state", snapshot), oldSnapshot);
  await search.query.fill(query);
  reply(await nextRequest(page, requests, defaultSource, query), release);
  await expect(search.rows).toContainText(release.title);
});

test("после потери подтверждения Полка сверяет источник, сохраняя возможность отменить сброс прогресса", async ({ page }) => {
  const folder = "/Полка/Фильмы";
  const otherFolder = "/Полка/Сериалы";
  const video = `${folder}/Маяк.mkv`;
  const priorProgress = { position: 120, duration: 2700, openedAt: 5 };
  const undo = page.getByRole("button", { name: "Отменить сброс" });
  const resume = page.getByRole("button", { name: "Возобновить: Маяк, с 02:00", exact: true });
  const selectedFolder = page.getByRole("button", { name: "Выбрать коллекцию: Фильмы", exact: true });
  const selectedOtherFolder = page.getByRole("button", { name: "Выбрать коллекцию: Сериалы", exact: true });
  const { search, requests, host } = await openSearch(page, {
    saved: { folders: [folder, otherFolder], selectedFolder: folder, progress: { [video]: priorProgress } },
    media: { [video]: [], [`${otherFolder}/Берег.mkv`]: [] },
    beforeSearch: async () => {
      await page.getByRole("button", { name: "Действия с видео: Маяк" }).click();
      await page.getByRole("menuitem", { name: "Сбросить прогресс" }).click();
      await expect(undo).toBeVisible();
    },
  });
  const saved = host.savedPreferences();
  await page.evaluate(() => {
    const deliver = window.deliver;
    window.sourceReplies = [];
    window.deliver = (name, data) => {
      if (name === "torrent-search-source-saved") window.sourceReplies.push(() => deliver(name, data));
      else if (name === "torrent-search-state") window.releaseReconciliation = () => deliver(name, data);
      else deliver(name, data);
    };
  });
  const queuedReplies = () => page.evaluate(() => window.sourceReplies.length);
  const releaseReply = () => page.evaluate(() => window.sourceReplies.shift()());
  const snapshots = () => host.windowMessages.filter(({ name }) => name === "state").length;
  const draft = `${secondSource}/`;
  await search.edit.click();
  await search.address.fill(draft);
  await search.save.click();
  await expect.poll(queuedReplies).toBe(1);
  expect(host.savedPreferences()).toMatchObject({ torrentSearchSource: secondSource });
  expect(saved.torrentSearchSource).toBeUndefined();
  await expect(search.source).toHaveText(`Источник: ${defaultSource}`);

  const beforeTimeout = snapshots();
  await page.clock.runFor(4999);
  await expect(search.editor.getByRole("status")).toHaveText("Сохраняем адрес…");
  await expect(search.address).toBeFocused();
  await expect(search.address).not.toBeEditable();
  await expect(search.save).toBeDisabled();
  expect(snapshots()).toBe(beforeTimeout);
  expect(reconciliationMessages(host)).toHaveLength(0);

  await page.clock.runFor(1);
  await expect(search.editor.getByRole("alert")).toContainText("Подтверждение сохранения не пришло");
  await expect(search.address).toHaveValue(draft);
  await expect(search.address).toBeFocused();
  await expect(search.address).toBeEditable();
  await expect(search.reset).toBeEnabled();
  await expect(search.cancel).toBeEnabled();
  await expect(search.save).toBeEnabled();
  await expect.poll(() => reconciliationMessages(host).length).toBe(1);
  expect(snapshots()).toBe(beforeTimeout);
  const [{ data }] = reconciliationMessages(host);
  expect(data).toEqual({ encoded: expect.any(String) });
  expect(JSON.parse(decodeURIComponent(data.encoded))).toEqual({
    source: secondSource,
    windowSession: host.state.torrentSearch.windowSession,
    documentId: host.state.torrentSearch.documentId,
    generation: expect.any(Number),
  });
  await expect.poll(() => page.evaluate(() => typeof window.releaseReconciliation)).toBe("function");
  await expect(search.source).toHaveText(`Источник: ${defaultSource}`);
  expect(await queuedReplies()).toBe(1);

  await search.cancel.click();
  await search.dialog.getByRole("button", { name: "Закрыть" }).click();
  await expect(undo).toBeVisible();
  await expect(resume).toBeHidden();
  await undo.click();
  await expect(resume).toBeVisible();
  await expect.poll(() => host.savedPreferences().progress[video]).toMatchObject(priorProgress);

  await page.evaluate(() => window.releaseReconciliation());
  await expect(selectedFolder).toBeVisible();
  await expect(resume).toBeVisible();

  await selectedFolder.click();
  await page.getByRole("menuitemradio", { name: "Сериалы", exact: true }).click();
  await expect(selectedOtherFolder).toBeVisible();
  await page.evaluate(() => window.releaseReconciliation());
  await expect(selectedOtherFolder).toBeVisible();

  await search.open(host);
  await search.expectSource(secondSource);
  await search.query.fill(query);
  reply(await nextRequest(page, requests, secondSource, query), release);
  await expect(search.rows).toContainText(release.title);

  await search.edit.click();
  await search.reset.click();
  await expect(search.address).toHaveValue(defaultSource);
  await search.address.fill(secondSource);
  await search.save.click();
  await expect.poll(queuedReplies).toBe(2);
  await releaseReply();
  await expect(search.editor.getByRole("status")).toHaveText("Сохраняем адрес…");
  await expect(search.save).toBeDisabled();

  await releaseReply();
  await expect(search.editor).toBeHidden();
  await expect(search.edit).toBeFocused();
  await expect(search.edit).toHaveAccessibleDescription(`Источник: ${secondSource}`);
  await search.expectSource(secondSource);
  await search.edit.click();
  await expect(search.address).toHaveValue(secondSource);
  await page.clock.runFor(60_000);
  await expect(search.editor.getByRole("alert")).toBeEmpty();
  expect(reconciliationMessages(host)).toHaveLength(1);
  await page.keyboard.press("Escape");
  await expect(search.editor).toBeHidden();
});

test("если потеряна команда сохранения, после дедлайна Esc закрывает форму и источник остаётся прежним", async ({ page }) => {
  const { search, host } = await openSearch(page);
  const saved = host.savedPreferences();
  await page.evaluate(() => {
    const postMessage = window.iina.postMessage;
    window.sourceSaveAttempts = 0;
    window.iina.postMessage = (name, data) => {
      if (name === "save-torrent-search-source") window.sourceSaveAttempts++;
      else return postMessage(name, data);
    };
  });
  const snapshots = () => host.windowMessages.filter(({ name }) => name === "state").length;
  const beforeSave = snapshots();
  await search.edit.click();
  await search.address.fill(secondSource);
  await search.save.click();
  await page.clock.runFor(60_000);
  await expect(search.editor.getByRole("alert")).toContainText("Подтверждение сохранения не пришло");
  await expect.poll(() => reconciliationMessages(host).length).toBe(1);
  expect(snapshots()).toBe(beforeSave);
  expect(await page.evaluate(() => window.sourceSaveAttempts)).toBe(1);
  await page.keyboard.press("Escape");
  await expect(search.editor).toBeHidden();
  await expect(search.edit).toBeFocused();
  await expect(search.edit).toHaveAccessibleDescription(`Источник: ${defaultSource}`);
  expect(host.savedPreferences()).toEqual(saved);

  await search.edit.click();
  await search.address.fill(secondSource);
  await search.save.click();
  await expect(search.save).toBeDisabled();
  const beforeReopen = snapshots();
  host.closeFallback();
  host.open();
  await expect(page.getByRole("heading", { name: "Полка пока пуста" })).toBeVisible();
  await expect.poll(snapshots).toBe(beforeReopen + 1);
  await search.open(host);
  await search.edit.click();
  await expect(search.address).toHaveValue(defaultSource);
  await page.clock.runFor(60_000);
  await expect(search.editor.getByRole("alert")).toBeEmpty();
  expect(snapshots()).toBe(beforeReopen + 1);
  expect(reconciliationMessages(host)).toHaveLength(1);
});

const obsoleteReplyTimes = [
  ["before-request", "до отправки нового запроса"],
  ["before-reply", "до нового ответа"],
  ["after-reply", "после нового ответа"],
];
for (const status of [200, 429]) {
  for (const [time, order] of obsoleteReplyTimes) {
    test(`старый ${status} не проходит через мост после смены адреса ${order}`, async ({ page }) => {
      const { search, requests, host } = await openSearch(page);
      await search.query.fill(query);
      const obsolete = await nextRequest(page, requests, defaultSource, query);

      await search.saveSource(secondSource);
      await search.expectSource(secondSource);
      await expect(search.query).toHaveValue(query);
      await expect(search.results).toBeHidden();
      async function settleObsolete() {
        const published = resultMessages(host).length;
        if (status === 429) obsolete.reject({ statusCode: 429 });
        else reply(obsolete, { ...release, title: "Устаревшая выдача" });
        // The refresh goes through the host queue after the promise settles.
        await refreshSnapshot(page, host);
        expect(resultMessages(host)).toHaveLength(published);
      }

      await page.clock.runFor(499);
      if (time === "before-request") {
        await settleObsolete();
        await expect(search.status).toHaveText("");
        await expect(search.results).toBeHidden();
      }
      expect(requests).toHaveLength(1);
      const current = await nextRequest(page, requests, secondSource, query, 1);
      await expect(search.status).toHaveText("Ищем раздачи…");
      if (time === "before-reply") {
        await settleObsolete();
        await expect(search.status).toHaveText("Ищем раздачи…");
        await expect(search.results).toBeHidden();
      }
      reply(current, release);
      await expect(search.rows).toContainText(release.title);
      if (time === "after-reply") await settleObsolete();
      await expect(search.rows).toHaveCount(1);
      await expect(search.rows).toContainText(release.title);
      await expect(search.status).toHaveText("Найдено раздач: 1");
    });
  }
}

test("возврат к jac.red не подтверждает ответы от его прежнего поколения", async ({ page }) => {
  const { search, requests, host } = await openSearch(page);
  await search.query.fill(query);
  const first = await nextRequest(page, requests, defaultSource, query);
  await search.saveSource(secondSource);
  const second = await nextRequest(page, requests, secondSource, query);
  await search.edit.click();
  await search.reset.click();
  await search.save.click();
  await expect(search.editor).toBeHidden();
  await search.expectSource(defaultSource);
  const third = await nextRequest(page, requests, defaultSource, query);

  reply(first, { ...release, title: "Устаревший ответ jac.red" });
  second.reject({ statusCode: 429 });
  await refreshSnapshot(page, host);
  expect(resultMessages(host)).toHaveLength(0);
  await expect(search.status).toHaveText("Ищем раздачи…");
  await expect(search.results).toBeHidden();

  const latest = "Свежий ответ jac.red";
  reply(third, { ...release, title: latest });
  await expect(search.rows).toHaveCount(1);
  await expect(search.rows).toContainText(latest);
});

test("из выдачи, пустого ответа и 429 можно изменить адрес; сброс черновика и HTTP ничего не сохраняют", async ({ page, context }) => {
  const { search, requests, host } = await openSearch(page, { nativeChrome: true });
  await search.saveSource(secondSource);
  const saved = host.savedPreferences();
  await search.query.fill(query);
  reply(await nextRequest(page, requests, secondSource, query), release);
  await expect(search.rows).toContainText(release.title);

  await search.edit.click();
  await expect(search.address).toHaveValue(secondSource);
  await expect(search.address).toBeFocused();
  await search.reset.click();
  await expect(search.address).toHaveValue(defaultSource);
  await search.cancel.click();
  await expect(search.edit).toBeFocused();
  await search.expectSource(secondSource);
  await expect(search.query).toHaveValue(query);
  await expect(search.rows).toContainText(release.title);

  await search.edit.click();
  await expect(search.address).toHaveValue(secondSource);
  await search.address.fill("http://example.test");
  await search.save.click();
  await expect(search.editor.getByRole("alert")).toContainText("Введите HTTPS-адрес");
  await expect(search.address).toBeFocused();
  expect(host.savedPreferences()).toEqual(saved);
  await search.address.fill("https://third.example.test");
  await search.cancel.click();
  await search.expectSource(secondSource);
  await expect(search.rows).toContainText(release.title);
  await search.saveSource(`${secondSource}/`);
  await expect(search.rows).toContainText(release.title);
  await page.clock.runFor(500);
  expect(requests).toHaveLength(1);
  expect(host.savedPreferences()).toEqual(saved);

  await search.query.fill("Пусто");
  reply(await nextRequest(page, requests, secondSource, "Пусто"));
  await expect(search.status).toHaveText("Раздачи не найдены.");
  await search.edit.click();
  await expect(search.address).toHaveValue(secondSource);
  await search.cancel.click();
  await expect(search.status).toHaveText("Раздачи не найдены.");

  await search.query.fill("Лимит");
  const limited = await nextRequest(page, requests, secondSource, "Лимит");
  limited.reject({ statusCode: 429 });
  await expect(search.status).toHaveText("Сервер ограничил число запросов. Попробуйте позже.");
  await search.edit.click();
  await expect(search.address).toHaveValue(secondSource);
  await search.reset.click();
  await search.save.click();
  await expect(search.editor).toBeHidden();
  await search.expectSource(defaultSource);
  await expect(search.query).toHaveValue("Лимит");
  reply(await nextRequest(page, requests, defaultSource, "Лимит"), release);
  await expect(search.rows).toContainText(release.title);
  const preferencesAfterReset = host.savedPreferences();
  await page.close();
  const reopened = await context.newPage();
  const next = await openSearch(reopened, { saved: preferencesAfterReset });
  await next.search.expectSource(defaultSource);
  await next.search.query.fill(query);
  reply(await nextRequest(reopened, next.requests, defaultSource, query), release);
  await expect(next.search.rows).toContainText(release.title);
});

test("глобальный модуль не принимает адрес для поиска из сообщения окна и не сохраняет черновик другого документа", async ({ page }) => {
  const { search, requests, host } = await openSearch(page);
  await search.expectSource(defaultSource);
  const { windowSession, documentId } = host.state.torrentSearch;
  const saved = host.savedPreferences();
  await page.evaluate(async ({ windowSession, documentId, source }) => {
    await window.iina.postMessage("search-torrents", { request: 101, windowSession, query: "Бак", source });
    await window.iina.postMessage("save-torrent-search-source", {
      request: 102, windowSession, documentId: `${documentId}-old`, address: source,
    });
    await window.iina.postMessage("save-torrent-search-source", {
      request: 103, windowSession, documentId, address: "https://jacred.example.test:65536",
    });
  }, { windowSession, documentId, source: secondSource });
  await refreshSnapshot(page, host);
  await search.expectSource(defaultSource);
  expect(requests).toEqual([]);
  expect(host.savedPreferences()).toEqual(saved);

  await search.query.fill(query);
  reply(await nextRequest(page, requests, defaultSource, query), release);
  await expect(search.rows).toContainText(release.title);
});
