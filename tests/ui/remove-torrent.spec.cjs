const { expect, test } = require("@playwright/test");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { startSeeder } = require("../fixtures/audio-seeder.cjs");
const { openPluginWindow } = require("./plugin-window.cjs");

const binary = process.env.POLKA_TORRENT_TEST_BINARY;
test.skip(!binary, "укажите путь к собранному TorrentStream в POLKA_TORRENT_TEST_BINARY");

for (const remove of [false, true]) {
  test(`настоящий менеджер: ${remove ? "убрать торрент с Полки" : "удалить только загрузки"}`, async ({ page }, testInfo) => {
    const dataRoot = testInfo.outputPath("plugin-data");
    fs.mkdirSync(path.join(dataRoot, "tmp"), { recursive: true });
    const metadata = path.join(dataRoot, "data/torrents");
    const downloads = path.join(dataRoot, "data/downloads");
    const source = path.join(dataRoot, "source.torrent");
    const video = Buffer.from("Содержимое скачанного файла");
    const fixture = await startSeeder([{ name: "01 Маяк.mkv", bytes: video }, { name: "02 Берег.mkv", bytes: video }], () => false);
    fixture.close();
    const { hash } = fixture;
    const key = `polka-torrent://${hash}`, lighthouse = `${key}/0`, shore = `${key}/1`;
    fs.writeFileSync(source, fixture.torrent);
    const videoDir = path.join(downloads, hash, "0/video");
    fs.mkdirSync(videoDir, { recursive: true });
    fs.writeFileSync(path.join(videoDir, "01 Маяк.mkv"), video);
    const library = path.join(downloads, "library.json");
    fs.writeFileSync(library, JSON.stringify({
      paused: true, next: 1, jobs: {
        [lighthouse]: { hash, index: 0, name: "01 Маяк.mkv", size: video.length, state: "complete", have: video.length },
        [shore]: { hash, index: 1, name: "02 Берег.mkv", size: video.length, state: "queued", order: 1 },
      },
    }));

    let manager, closed, mailbox;
    try {
      const host = await openPluginWindow(page, {
        dataRoot, nativeChrome: true,
        saved: { collectionAudio: [[key, { tracks: [{ title: "LostFilm", lang: "rus" }], selectedIndex: 0 }]],
          progress: { [shore]: { position: 750, duration: 2700, openedAt: 5 }, [lighthouse]: { watched: true } } },
        runProcess(_, args, stdout) {
          expect(["import", "manage"]).toContain(args[0]);
          const child = spawn(binary, args);
          let output = "", stderr = "";
          child.stdout.on("data", chunk => { output += chunk; stdout?.(String(chunk)); });
          child.stderr.on("data", chunk => { stderr += chunk; });
          const done = once(child, "close").then(([status]) => ({ status, stdout: output, stderr }));
          if (args[0] === "manage") { manager = child; closed = done; mailbox = args[4]; }
          return done;
        },
      });
      await page.evaluate(path => window.iina.postMessage("collection-picked", { kind: "torrent", path }), source);
      const lighthouseRow = page.getByRole("button", { name: /Воспроизвести: .*Маяк/ });
      const shoreRow = page.getByRole("button", { name: /Воспроизвести: .*Берег/ });
      await expect(lighthouseRow).toHaveAccessibleName(/Скачано.*Просмотрено/);
      await expect(shoreRow).toHaveAccessibleName(/12:30/);
      expect(JSON.parse(fs.readFileSync(library)).jobs[shore].order).toBe(1);
      const audio = page.getByRole("button", { name: "Озвучка: LostFilm" });
      await expect(audio).toBeVisible();

      await page.getByRole("button", { name: "Действия с коллекцией" }).click();
      await page.getByRole("menuitem", { name: remove ? "Убрать с Полки…" : "Удалить загрузки этой раздачи…" }).click();
      // Hold the real manager before it consumes purge, so an enqueue can race
      // against the command without depending on process timing or disk speed.
      if (remove) manager.kill("SIGSTOP");
      try {
        await page.getByRole("alertdialog").getByRole("button", { name: remove ? "Убрать торрент" : "Удалить", exact: true }).click();
        if (remove) {
          await expect.poll(() => fs.readdirSync(mailbox).some(name => /^in-\d+$/.test(name) &&
            fs.readFileSync(path.join(mailbox, name), "utf8").includes('"op":"purge"'))).toBe(true);
          await page.evaluate(collection => window.iina.postMessage("batch-action", {
            collection, request: 42, action: "enqueue", ids: ["1"],
          }), key);
          await expect.poll(() => host.state?.batchResult).toMatchObject({ request: 42, error: expect.stringMatching(/удалени/) });
        }
      } finally {
        if (remove) manager.kill("SIGCONT");
      }

      await expect.poll(() => JSON.parse(fs.readFileSync(library)).jobs).toEqual({});
      expect(fs.existsSync(path.join(downloads, hash))).toBe(false);
      if (remove) {
        await expect(lighthouseRow).toBeHidden();
        expect(host.savedPreferences()).toMatchObject({ torrents: [], collectionAudio: [], progress: {} });
      } else {
        await expect(lighthouseRow).toHaveAccessibleName("Воспроизвести: 01 Маяк Просмотрено");
        await expect(shoreRow).toHaveAccessibleName(/12:30/);
        await expect(audio).toBeVisible();
      }
      for (const extension of ["json", "torrent"]) {
        expect(fs.existsSync(path.join(metadata, `${hash}.${extension}`))).toBe(!remove);
      }
      expect(fs.readFileSync(source)).toEqual(fixture.torrent);
    } finally {
      await page.close();
      manager?.kill("SIGTERM");
      await closed;
    }
  });
}
