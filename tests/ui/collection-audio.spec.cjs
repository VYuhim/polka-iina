const { expect, test } = require("@playwright/test");
const { openShelf } = require("./open-shelf.cjs");

test("до запуска серии кнопка в шапке открывает список озвучек текущей коллекции", async ({ page }) => {
  const selected = "/Полка/Северный маршрут";
  const state = {
    selected, collections: [{ path: "/Кино", name: "Кино" }, { path: selected, name: "Северный маршрут" }],
    episodes: [{ id: "1.mkv", title: "Маяк", section: "" }], continuation: 0,
  };
  await page.setViewportSize({ width: 840, height: 568 });
  await openShelf(page, state);
  const button = page.getByRole("button", { name: "Озвучка: по умолчанию", exact: true });
  const actions = page.getByRole("button", { name: "Действия с коллекцией", exact: true });
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  await expect(button).toBeVisible();
  await expect(menu).toBeHidden();
  const anchor = await button.boundingBox();
  expect(anchor.x + anchor.width).toBeLessThanOrEqual((await actions.boundingBox()).x);
  expect(await page.evaluate(() => window.commands)).toEqual([]);

  await button.click();
  await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
  expect(await page.evaluate(() => window.commands)).toEqual([{ name: "open-audio-menu", data: { collection: selected } }]);
  await page.evaluate(next => window.deliverState(next), {
    ...state, audio: { status: "ready", tracks: [
      { title: "LostFilm", lang: "rus" }, { title: "Кубик в Кубе", lang: "rus" }, { title: "Оригинал", lang: "eng" },
    ] },
  });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "LostFilm", "Кубик в Кубе", "Оригинал"]);
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["По умолчанию"]);
  expect((await menu.boundingBox()).y).toBeGreaterThanOrEqual(anchor.y + anchor.height);
  await expect(button).toBeVisible();
});

test("встроенная озвучка без названия подписана своим местом в серии и языком", async ({ page }) => {
  await openShelf(page, {
    selected: "/Видео/Маяк", collections: [{ path: "/Видео/Маяк", name: "Маяк" }],
    episodes: [{ id: "1.mkv", title: "Маяк", section: "" }], continuation: 0,
    audio: { status: "ready", tracks: [{ title: "Оригинал", lang: "eng" }, { title: "", lang: "rus" }] },
  });
  await page.getByRole("button", { name: "Озвучка: по умолчанию" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Озвучка №2 · Русский" })).toBeVisible();
});

test("ошибка озвучки в торренте даёт кнопку «Повторить» в том же открытом меню", async ({ page }) => {
  const selected = "/Полка/Северный маршрут";
  const state = {
    selected, collections: [{ path: selected, name: "Северный маршрут" }],
    episodes: [{ id: "1.mkv", title: "Маяк", section: "" }], continuation: 0,
  };
  await openShelf(page, state);
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  await page.getByRole("button", { name: "Озвучка: по умолчанию" }).click();
  await expect(menu).toBeVisible();
  await page.evaluate(next => window.deliverState(next), { ...state, audio: { status: "error" } });
  const retry = menu.getByRole("menuitem", { name: "Повторить" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(menu).toBeVisible();
  await page.evaluate(next => window.deliverState(next), { ...state, audio: { status: "loading" } });
  await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
  expect(await page.evaluate(() => window.commands)).toEqual([
    { name: "open-audio-menu", data: { collection: selected } },
    { name: "audio-retry", data: { collection: selected } },
  ]);
});

test("длинный список, пришедший после открытия меню, прокручивается под кнопкой до последней озвучки", async ({ page }) => {
  const state = { selected: "/Видео/Маяк", collections: [{ path: "/Видео/Маяк", name: "Маяк" }],
    episodes: [{ id: "1.mkv", title: "Маяк", section: "" }], continuation: 0 };
  await page.setViewportSize({ width: 840, height: 568 });
  await openShelf(page, state);
  const button = page.getByRole("button", { name: "Озвучка: по умолчанию" });
  await button.click();
  const tracks = Array.from({ length: 20 }, (_, i) => ({ title: `Студия ${i + 1}`, lang: "rus" }));
  await page.evaluate(next => window.deliverState(next), { ...state, audio: { status: "ready", tracks } });
  const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
  await expect(menu).toBeInViewport({ ratio: 1 });
  const last = menu.getByRole("menuitemradio", { name: "Студия 20" });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(button).toBeInViewport({ ratio: 1 });
});

test("пополнение открытого меню сохраняет фокус на дорожке и обработку стрелок и Esc", async ({ page }) => {
  const selected = "/Видео/Маяк";
  const tracks = [{ title: "Дубляж", lang: "rus" }, { title: "Оригинал", lang: "eng" }];
  const state = {
    selected, collections: [{ path: selected, name: "Маяк" }],
    episodes: [{ id: "1.mkv", title: "Маяк", section: "" }], continuation: 0,
    audio: { status: "ready", tracks },
  };
  await openShelf(page, state);
  const trigger = page.getByRole("button", { name: "Озвучка: по умолчанию" });
  const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
  await trigger.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "Дубляж", exact: true })).toBeFocused();

  await page.evaluate(next => window.deliverState(next), {
    ...state, audio: { ...state.audio, tracks: [...tracks, { title: "Дубляж", lang: "eng" }] },
  });

  await expect(menu.getByRole("menuitemradio", { name: "Дубляж · Русский" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "Оригинал" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "Дубляж · Английский" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("нажатие пункта меню передаёт выбор открытой коллекции", async ({ page }) => {
  const selected = "/Видео/Маяк";
  const state = {
    selected, collections: [{ path: selected, name: "Маяк" }],
    episodes: [{ id: "1.mkv", title: "Маяк", section: "" }], continuation: 0,
  };
  const tracks = [{ title: "Оригинал", lang: "eng" }, { title: "LostFilm", lang: "rus" }];
  await openShelf(page, { ...state, audio: { status: "ready", tracks } });
  const trigger = page.getByRole("button", { name: "Озвучка: по умолчанию", exact: true });
  const menu = page.getByRole("menu", { name: "Озвучка коллекции" });

  await trigger.click();
  await menu.getByRole("menuitemradio", { name: "LostFilm" }).click();

  await expect(menu).toBeHidden();
  expect(await page.evaluate(() => window.commands)).toEqual([
    { name: "open-audio-menu", data: { collection: selected } },
    { name: "select-audio", data: { collection: selected, index: 1 } },
  ]);
});
