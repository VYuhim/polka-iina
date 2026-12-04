const { expect, test } = require("@playwright/test");
const { openPluginWindow } = require("./plugin-window.cjs");

const gib = 1024 ** 3;
const hashA = "1234567890abcdef1234567890abcdef12345678";
const releaseA = {
  title: "Бак — первое издание",
  magnet: `magnet:?xt=urn:btih:${hashA}&dn=First+edition&tr=https%3A%2F%2Ffirst.example%2Fannounce`,
  tracker: "first",
  sid: 12,
  size: gib,
  createTime: "2026-03-01T12:00:00",
  updateTime: "2026-03-06T12:00:00.2173171Z",
};
const releaseB = {
  title: "Бак",
  magnet: `magnet:?xt=urn:btih:${"b".repeat(40)}`,
  tracker: "tracker-b",
  sid: 9,
  size: 3 * gib,
  createTime: "2026-03-02T12:00:00",
  updateTime: "2026-03-04T12:00:00Z",
};
const releaseC = {
  title: "Бак",
  magnet: `magnet:?xt=urn:btih:${"c".repeat(40)}`,
  tracker: "tracker-c",
  sid: 3,
  size: 2 * gib,
  createTime: "2026-03-03T12:00:00",
  updateTime: "2026-03-05T12:00:00Z",
};
const releases = [
  releaseA,
  {
    ...releaseA,
    title: "Бак — другое издание",
    magnet: `magnet:?xt=urn:btih:${hashA.toUpperCase()}&tr=https%3A%2F%2Fsecond.example%2Fannounce`,
    tracker: "second",
    size: 5 * gib,
  },
  {
    ...releaseA,
    title: "Бак — Base32",
    magnet: "magnet:?%78t=urn%3Abtih%3ACI2FM6EQVPG66ERUKZ4JBK6N54JDIVTY&tr=https%3A%2F%2Fthird.example%2Fannounce",
    tracker: "third",
    sid: 8,
    createTime: "2026-03-07T12:00:00",
  },
  releaseB,
  releaseC,
];

class TorrentSearchResults {
  constructor(page) {
    this.add = page.getByRole("banner").getByRole("button", { name: "Добавить на полку" });
    this.find = page.getByRole("menuitem", { name: "Найти торрент…" });
    this.dialog = page.getByRole("dialog", { name: "Поиск торрентов" });
    this.heading = this.dialog.getByRole("heading", { name: "Поиск торрентов" });
    this.query = this.dialog.getByRole("searchbox");
    this.status = this.dialog.getByRole("status");
    this.results = this.dialog.getByRole("list", { name: "Результаты поиска" });
    this.rows = this.results.getByRole("listitem");
    this.sortMenu = this.dialog.getByRole("menu", { name: "Сортировка раздач" });
    this.sortOptions = this.sortMenu.getByRole("menuitemradio");
    this.close = this.dialog.getByRole("button", { name: "Закрыть" });
  }

  sortButton(name) {
    return this.dialog.getByRole("button", { name, exact: true });
  }

  sortOption(name) {
    return this.sortMenu.getByRole("menuitemradio", { name, exact: true });
  }

  async search(page) {
    await this.add.click();
    await this.find.click();
    await expect(this.query).toBeFocused();
    await this.query.fill("Бак");
    await page.clock.runFor(500);
  }
}

async function openResults(page, data, options) {
  const search = new TorrentSearchResults(page);
  const start = new Date("2026-03-01T12:00:00Z");
  const pausedAt = start.getTime() + 60_000;
  await page.setViewportSize({ width: 420, height: 568 });
  await page.clock.install({ time: start });
  const requests = [];
  const host = await openPluginWindow(page, {
    ...options,
    now: () => pausedAt,
    async httpGet(url, { params }) {
      requests.push({ url, ...params });
      return { statusCode: 200, data };
    },
  });
  await page.clock.pauseAt(pausedAt);
  await search.search(page);
  return { search, requests, host };
}

const rowA = /Бак — первое издание.*1 ГиБ · Раздающих: 12 · first/;
const rowB = /Бак.*3 ГиБ · Раздающих: 9 · tracker-b/;
const rowC = /Бак.*2 ГиБ · Раздающих: 3 · tracker-c/;

test("после сортировки «Добавить» передаёт исходный magnet выбранной одноимённой строки", async ({ page }) => {
  const uri = `${releaseC.magnet}&dn=Same+name&tr=https%3a%2f%2ftracker.example%2fannounce`;
  const hash = "c".repeat(40);
  const duplicate = { ...releaseC, size: 4 * gib, magnet: `${releaseC.magnet}&tr=https%3A%2F%2Fduplicate.example%2Fannounce` };
  const { search, host } = await openResults(page, [releaseB, { ...releaseC, magnet: uri }, duplicate, releaseA], {
    importCatalog: () => ({ hash, name: "Выбранная раздача", videos: [{ index: 0, title: "01", section: "" }] }),
  });
  await expect(search.rows).toHaveText([rowA, rowB, rowC]);
  await search.sortButton("По раздающим").click();
  await search.sortOption("По размеру").click();
  await expect(search.rows).toHaveText([rowB, rowC, rowA]);
  const add = search.dialog.getByRole("button", { name: "Добавить: Бак · 2 ГиБ · Раздающих: 3 · tracker-c", exact: true });
  await expect(search.dialog.getByRole("button", { name: "Добавить: Бак · 3 ГиБ · Раздающих: 9 · tracker-b", exact: true })).toBeVisible();
  await expect(add).toBeVisible();
  await expect(add).toHaveText("Добавить");
  await add.click();

  await expect.poll(() => host.torrentImports.map(({ args }) => [args[0], args[3]])).toEqual([["import-magnet", uri]]);
  await expect(search.dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Выбрать коллекцию: Выбранная раздача" })).toBeFocused();
  await expect.poll(() => host.savedPreferences().selectedFolder).toBe(`polka-torrent://${hash}`);
});

test("разные записи v1 info hash оставляют первого из лидеров и две одноимённые раздачи", async ({ page }) => {
  const [firstLeader, secondLeader, fewerSeeds] = releases;
  const { search, host } = await openResults(page, [fewerSeeds, firstLeader, secondLeader, releaseB, releaseC]);
  await expect(search.rows).toHaveCount(3);
  await expect(search.rows).toHaveText([rowA, rowB, rowC]);
  await expect(search.status).toHaveText("Найдено раздач: 3");

  // The UI's import action will use the original magnet delivered with this row.
  const message = () => host.windowMessages.find(({ name }) => name === "torrent-search-result");
  await expect.poll(message).toBeDefined();
  const { torrents } = JSON.parse(decodeURIComponent(message().data.encoded));
  expect(torrents.find(({ tracker }) => tracker === "first").magnet).toBe(releaseA.magnet);
});

test("гибрид в конце ответа объединяет v1 и v2 и оставляет первого из лидеров", async ({ page }) => {
  const hashV2 = "a".repeat(64);
  const v2Magnet = `magnet:?xt=urn:btmh:1220${hashV2}&tr=https%3A%2F%2Fv2.example%2Fannounce`;
  const { search, host } = await openResults(page, [
    { ...releaseA, sid: 2 },
    { ...releaseA, title: "Только v2", magnet: v2Magnet, sid: 7, tracker: "v2" },
    {
      ...releaseA,
      title: "Гибрид",
      magnet: `magnet:?xt=urn:btmh:1220${hashV2.toUpperCase()}&xt=urn:btih:${hashA.toUpperCase()}`,
      sid: 7,
      tracker: "hybrid",
    },
  ]);
  await expect(search.rows).toHaveText([/Только v2.*Раздающих: 7 · v2/]);
  await expect(search.status).toHaveText("Найдено раздач: 1");
  const message = () => host.windowMessages.find(({ name }) => name === "torrent-search-result");
  await expect.poll(message).toBeDefined();
  const { torrents } = JSON.parse(decodeURIComponent(message().data.encoded));
  expect(torrents.map(({ magnet }) => magnet)).toEqual([v2Magnet]);
});

test("цепочка противоречивых гибридов не объединяет разные v1 и v2 раздачи", async ({ page }) => {
  const v1a = `xt=urn:btih:${hashA}`;
  const v1b = `xt=urn:btih:${"b".repeat(40)}`;
  const v2a = `xt=urn:btmh:1220${"a".repeat(64)}`;
  const v2b = `xt=urn:btmh:1220${"b".repeat(64)}`;
  const { search } = await openResults(page, [
    { ...releaseA, title: "Первая v1", magnet: `magnet:?${v1a}` },
    { ...releaseA, title: "Вторая v1", magnet: `magnet:?${v1b}` },
    { ...releaseA, title: "Первая v2", magnet: `magnet:?${v2a}` },
    { ...releaseA, title: "Вторая v2", magnet: `magnet:?${v2b}` },
    { ...releaseA, title: "Первый гибрид", magnet: `magnet:?${v1a}&${v2a}` },
    { ...releaseA, title: "Противоречивый гибрид", magnet: `magnet:?${v1b}&${v2a}` },
    { ...releaseA, title: "Второй гибрид", magnet: `magnet:?${v1b}&${v2b}` },
  ]);
  await expect(search.rows).toHaveCount(7);
  await expect(search.rows.filter({ hasText: "Первая v1" })).toBeVisible();
  await expect(search.rows.filter({ hasText: "Вторая v2" })).toBeVisible();
});

test.describe("даты JacRed", () => {
  test.use({ timezoneId: "America/New_York" });

  test("сортировка учитывает семь дробных знаков и не сдвигает время без зоны на летний час", async ({ page }) => {
    const { search } = await openResults(page, [
      { ...releaseA, createTime: "2026-03-08T02:45:00", updateTime: "2026-03-06T12:00:00.2173171Z" },
      { ...releaseB, createTime: "2026-03-08T03:15:00", updateTime: "2026-03-06T13:00:00.2173172+01:00" },
      { ...releaseC, createTime: "2026-03-08T04:30:00+02:00", updateTime: "2026-03-06T12:00:00.2173170Z" },
    ]);

    await search.sortButton("По раздающим").click();
    await search.sortOption("По дате добавления").click();
    await expect.soft(search.rows).toHaveText([rowB, rowA, rowC]);

    await search.sortButton("По дате добавления").click();
    await search.sortOption("По дате обновления").click();
    await expect(search.rows).toHaveText([rowB, rowA, rowC]);
  });
});

test("четыре порядка меняют только расположение раздач, а меню удерживает фокус в поиске", async ({ page }) => {
  const { search, requests, host } = await openResults(page, [releaseC, ...releases.slice(0, -1)]);
  const seeds = "По раздающим";
  const size = "По размеру";
  const added = "По дате добавления";
  const updated = "По дате обновления";
  await expect(search.sortButton(seeds)).toBeVisible();
  await expect(search.rows).toHaveText([rowA, rowB, rowC]);

  await search.sortButton(seeds).press("ArrowDown");
  await expect(search.sortOptions).toHaveText([seeds, size, added, updated]);
  await expect(search.sortOption(seeds)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(search.sortOption(updated)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(search.sortOption(seeds)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search.sortMenu).toBeHidden();
  await expect(search.results).toBeFocused();

  await search.sortButton(seeds).press("ArrowDown");
  await page.keyboard.press("Shift+Tab");
  await expect(search.sortMenu).toBeHidden();
  await expect(search.dialog.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(search.sortButton(seeds)).toBeFocused();

  await search.sortButton(seeds).press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(search.sortMenu).toBeHidden();
  await expect(search.sortButton(seeds)).toBeFocused();

  let current = seeds;
  for (const [next, expectedRows] of [
    [size, [rowB, rowC, rowA]],
    [added, [rowC, rowB, rowA]],
    [updated, [rowA, rowC, rowB]],
    [seeds, [rowA, rowB, rowC]],
  ]) {
    await search.sortButton(current).click();
    await expect(search.sortMenu.getByRole("menuitemradio", { checked: true })).toHaveText(current);
    await search.sortOption(next).click();
    await expect(search.sortButton(next)).toBeFocused();
    await expect(search.rows).toHaveText(expectedRows);
    await expect(search.status).toHaveText("Найдено раздач: 3");
    current = next;
  }

  await search.close.press("Tab");
  await expect(search.query).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(search.close).toBeFocused();

  // Allow a debounced request to fire if sorting accidentally schedules one.
  await page.clock.runFor(500);
  const snapshots = host.windowMessages.filter(({ name }) => name === "state").length;
  await page.evaluate(() => window.iina.postMessage("refresh"));
  await expect.poll(() => host.windowMessages.filter(({ name }) => name === "state").length).toBeGreaterThan(snapshots);
  expect(requests).toEqual([{ url: "https://jac.red/api/v1.0/torrents", search: "Бак", sort: "sid" }]);

  await search.sortButton(seeds).press("ArrowDown");
  await search.query.click();
  await expect(search.sortMenu).toBeHidden();
  await expect(search.query).toBeFocused();

  await search.sortButton(seeds).press("ArrowDown");
  await search.heading.click();
  await expect(search.sortMenu).toBeHidden();
  await expect.soft(search.sortButton(seeds)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search.dialog).toBeHidden();
});
