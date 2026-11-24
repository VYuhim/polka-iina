const { expect, test } = require("@playwright/test");
const { openPluginWindow } = require("./plugin-window.cjs");

for (const nativeChrome of [true, false]) {
  test(`повтор озвучки только после ошибки, через ${nativeChrome ? "нативный мост" : "резервное окно"}`, async ({ page }) => {
    const series = "/Медиатека/Северный маршрут/1.mkv";
    const collection = "/Медиатека/Северный маршрут";
    const failed = Promise.withResolvers();
    const recovered = Promise.withResolvers();
    const host = await openPluginWindow(page, {
      saved: { folders: [collection] },
      media: { [series]: [] },
      nativeChrome,
      readAudio: () => host.reads.length === 1 ? failed.promise : recovered.promise,
    });
    const button = page.getByRole("button", { name: "Озвучка: по умолчанию" });
    const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
    const retry = menu.getByRole("menuitem", { name: "Повторить" });

    await button.click();
    await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
    await expect.poll(() => host.reads.length).toBe(1);
    failed.resolve(null);
    await expect(menu.getByText("Не удалось получить список")).toBeVisible();
    await button.click();
    await button.click();
    await expect(retry).toBeVisible();
    expect(host.reads).toEqual([series]);

    await retry.click();
    await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
    await expect.poll(() => host.reads.length).toBe(2);
    await page.evaluate(async collection => {
      await window.iina.postMessage("audio-retry", { collection });
    }, collection);
    expect(host.reads).toEqual([series, series]);

    recovered.resolve([{ title: "LostFilm", lang: "rus" }]);
    await expect(menu.getByRole("menuitemradio", { name: "LostFilm" })).toBeVisible();
    await page.evaluate(async collection => {
      await window.iina.postMessage("audio-retry", { collection });
      await window.iina.postMessage("refresh", {});
    }, collection);
    await expect(page.getByText("Список обновлён. Видео: 1.", { exact: true }).first()).toBeVisible();
    await expect(retry).toBeHidden();
    expect(host.reads).toEqual([series, series]);
  });
}
