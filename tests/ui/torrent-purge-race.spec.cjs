const { expect, test } = require("@playwright/test");
const { openPluginWindow } = require("./plugin-window.cjs");

for (const error of [null, "Нет доступа к загрузкам."]) {
  test(`подтверждённый purge блокирует команды раздачи ${error ? "до ошибки" : "до удаления"}`, async ({ page }) => {
    const hash = "1234567890abcdef1234567890abcdef12345678";
    const collection = `polka-torrent://${hash}`;
    const purging = Promise.withResolvers(), purgeReply = Promise.withResolvers();
    const host = await openPluginWindow(page, {
      saved: { torrents: [hash], progress: { [`${collection}/0`]: { position: 120, duration: 2700, openedAt: 5 } } },
      catalogs: { [`/data/torrents/${hash}.json`]: { hash, name: "Северный маршрут",
        videos: [{ index: 0, title: "Маяк", section: "" }] } },
      replyToEngine(command) {
        if (command.op !== "purge") return;
        purging.resolve();
        return purgeReply.promise;
      },
    });
    const row = page.getByRole("button", { name: /^Воспроизвести: Маяк/ });
    await expect(row).toHaveAccessibleName(/02:00/);
    await page.getByRole("button", { name: "Действия с коллекцией" }).click();
    await page.getByRole("menuitem", { name: "Убрать с Полки…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Убрать торрент" }).click();
    await purging.promise;

    // WebView messages may already be queued when the destructive action starts.
    await page.evaluate(async ({ collection }) => {
      for (const action of ["enqueue", "play", "delete"]) {
        await window.iina.postMessage("episode-action", { collection, id: "0", action });
      }
      await window.iina.postMessage("batch-action", { collection, request: 42, action: "enqueue", ids: ["0"] });
      await window.iina.postMessage("clear-cache", { path: collection });
    }, { collection });
    expect(host.playerMessages).toEqual([]);
    await expect.poll(() => host.state?.batchResult).toMatchObject({ request: 42, error: expect.stringMatching(/удалени/) });

    purgeReply.resolve(error ? { error } : {});
    if (error) {
      await expect(page.getByRole("status").filter({ hasText: error })).toHaveText(/Не удалось удалить загрузки/);
      await expect(row).toHaveAccessibleName(/02:00/);
      await page.evaluate(collection => window.iina.postMessage("episode-action", { collection, id: "0", action: "enqueue" }), collection);
      await expect.poll(() => host.engineCommands.filter(({ op }) => op !== "refresh").map(({ op }) => op))
        .toEqual(["purge", "enqueue"]);
    } else {
      await expect(row).toBeHidden();
      expect(host.engineCommands.filter(({ op }) => op !== "refresh").map(({ op }) => op)).toEqual(["purge"]);
    }
  });
}
