const { expect, test } = require("@playwright/test");
const { openShelf } = require("./open-shelf.cjs");

const add = { name: "Добавить на полку", exact: true };
const command = { name: "add-to-shelf", data: {} };
const folder = { path: "/Медиатека/Северный маршрут", name: "Северный маршрут" };
const torrent = { path: "polka-torrent://ocean", name: "Тихий океан", torrent: true };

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
    await page.keyboard.press("Meta+o");
    expect(await page.evaluate(() => window.commands)).toEqual([command, command]);
  });
}

test("в широком окне плюс и строка в боковой панели вызывают ту же команду", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 568 });
  await openShelf(page, { selected: folder.path, collections: [folder, torrent], episodes: [], continuation: 0 });
  const header = page.getByRole("banner");
  await expect(header.getByRole("button")).toHaveCount(1);
  await header.getByRole("button", add).click();
  await page.getByRole("complementary", { name: "Коллекции на Полке" }).getByRole("button", add).click();
  expect(await page.evaluate(() => window.commands)).toEqual([command, command]);
});
