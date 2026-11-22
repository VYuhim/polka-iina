const { resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const { expect, test } = require("@playwright/test");

async function openShelf(page, state) {
  await page.addInitScript(state => {
    const receivers = new Map();
    window.commands = [];
    window.iina = {
      onMessage: (name, receive) => receivers.set(name, receive),
      postMessage(name, data) {
        if (name === "ready") receivers.get("state")({ encoded: encodeURIComponent(JSON.stringify(state)) });
        else window.commands.push({ name, data });
      },
    };
  }, state);
  await page.goto(pathToFileURL(resolve("Polka.iinaplugin/ui/index.html")).href);
}

test("групповая отметка исключает ранее выбранную серию, скрытую поиском", async ({ page }) => {
  const folder = "/Полка/Сериал";
  await openShelf(page, {
    selected: folder, collections: [{ path: folder, name: "Сериал" }], continuation: 0,
    episodes: [
      { id: "1/1", section: "Сезон 1", title: "Пилот" },
      { id: "2/1", section: "Сезон 2", title: "Возвращение" },
      { id: "2/2", section: "Сезон 2", title: "Финал" },
    ],
  });
  await page.getByRole("button", { name: "Выбрать", exact: true }).click();
  await page.getByRole("checkbox", { name: "Выбрать: Пилот" }).check();

  await page.getByRole("searchbox").fill("Сезон 2");
  await expect(page.getByText("Выбрано: 0", { exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Выбрать найденные" }).check();
  await page.getByRole("button", { name: "Отметить просмотренными (2)" }).click();

  const commands = await page.evaluate(() => window.commands);
  expect(commands).toEqual([{
    name: "batch-action",
    data: { collection: folder, request: expect.any(Number), action: "mark-watched", ids: ["2/1", "2/2"] },
  }]);
  expect(Number.isSafeInteger(commands[0].data.request)).toBe(true);
});
