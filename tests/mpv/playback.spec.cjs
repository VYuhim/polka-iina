const { execFile, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { promisify } = require("node:util");
const { expect, test: base } = require("@playwright/test");
const { createAudioReadGate } = require("../fixtures/audio-read-gate.cjs");
const { openPlayer } = require("./player.cjs");
const { connectShelf } = require("./shelf.cjs");

const test = base.extend({
  label: ["video-shelf", { option: true }],
  folder: async ({}, use) => {
    const folder = mkdtempSync(join(tmpdir(), "polka-mpv-"));
    try { await use(folder); } finally { rmSync(folder, { recursive: true, force: true }); }
  },
  player: async ({ folder, label }, use) => {
    const player = await openPlayer(folder, label);
    try { await use(player); } finally { await player.close(); }
  },
});

function episode(folder, name, ...tracks) {
  const file = join(folder, name);
  execFileSync("sh", ["tests/fixtures/audio-episode.sh", file, ...tracks]);
  return file;
}

const execFileAsync = promisify(execFile);

for (const [name, paused] of [
  ["поиск озвучек не снимает паузу и не меняет таймкод 12:30", true],
  ["серия продолжает играть во время фонового поиска озвучек без перемотки", false],
]) {
  test(name, async ({ page, folder, player }) => {
    const first = episode(folder, "1 — Берег.mkv", "LostFilm", "Оригинал", "2");
    const playing = episode(folder, "2 — Маяк.mkv", "Оригинал", "Дубляж", paused ? "760" : "90");
    const audioGate = createAudioReadGate();
    const shelf = await connectShelf(page, player, {
      async runAudioReader(path, stdout) {
        // Use a separate Linux process instead of the macOS AudioTracks helper.
        const held = audioGate.hold(path);
        const [{ stdout: metadata }] = await Promise.all([execFileAsync("ffprobe", [
          "-v", "error", "-select_streams", "a", "-show_entries", "stream_tags=title,language",
          "-of", "json", path,
        ]), held]);
        const tracks = JSON.parse(metadata).streams.map(({ tags }) => ({
          title: tags?.title ?? "", lang: tags?.language ?? "",
        }));
        const line = JSON.stringify({ tracks }) + "\n";
        stdout(line);
        return { status: 0, stdout: line, stderr: "" };
      },
    });
    await player.load(() => player.command("loadfile", playing, "replace"));
    const start = paused ? 750 : 25;
    player.command("seek", start, "absolute+exact");
    await expect.poll(() => player.get("seeking")).toBe(false);
    await expect.poll(() => player.get("time-pos")).toBeCloseTo(start, 1);
    await shelf.open();
    if (!paused) {
      player.command("set_property", "pause", false);
      await expect.poll(() => player.get("time-pos")).toBeGreaterThan(start);
    }
    expect(player.get("pause")).toBe(paused);
    const playbackEvents = [];
    for (const event of ["seek", "start-file", "end-file"]) {
      player.events.on(`mpv.${event}`, () => playbackEvents.push(event));
    }

    await page.getByRole("button", { name: /^Озвучка:/ }).click();
    const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
    await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
    await expect.poll(() => audioGate.pendingPaths).toEqual([first]);
    const atReadStart = player.get("time-pos");
    if (paused) expect(atReadStart).toBeCloseTo(start, 1);
    else await expect.poll(() => player.get("time-pos")).toBeGreaterThan(atReadStart + 0.4);
    const during = player.get("time-pos");
    expect(player.get("pause")).toBe(paused);
    expect(player.get("path")).toBe(playing);
    audioGate.release();

    await expect(menu.getByRole("menuitemradio", { name: "LostFilm" })).toBeVisible();
    if (paused) expect(player.get("time-pos")).toBeCloseTo(start, 1);
    else await expect.poll(() => player.get("time-pos")).toBeGreaterThan(during + 0.4);
    expect(player.get("pause")).toBe(paused);
    expect(player.get("path")).toBe(playing);
    expect(playbackEvents).toEqual([]);
  });
}

test("с Полки звучит первая встроенная озвучка, даже если основной отмечена третья", async ({ page, folder, player }) => {
  const file = episode(folder, "Маяк.mkv");
  const shelf = await connectShelf(page, player);
  await shelf.open();
  const row = page.getByRole("button", { name: /Маяк/ }).filter({ hasText: "Маяк" });
  expect(await player.load(() => row.click())).toBe(file);
  expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
});

test("комментарий режиссёра звучит, если он записан первым", async ({ folder, player }) => {
  const file = episode(folder, "1.mkv", "Комментарий режиссёра", "Дубляж", "2", "comment");
  await player.playFromShelf(file);
  expect(player.get("current-tracks/audio/title")).toBe("Комментарий режиссёра");
});

test("серия без звуковых дорожек открывается с Полки", async ({ folder, player }) => {
  const file = join(folder, "Тишина.mp4");
  execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=64x64:rate=5",
    "-t", "2", "-c:v", "mpeg4", file]);
  expect(await player.playFromShelf(file)).toBe(file);
  expect(player.get("current-tracks/audio")).toBeNull();
});

test("при автопереходе в папке звучит первая озвучка уже следующей серии", async ({ folder, player }) => {
  const first = episode(folder, "1.mkv", "LostFilm", "Оригинал", "1");
  const next = episode(folder, "2.mkv");
  await player.playFromShelf(first);
  expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
  player.command("loadfile", next, "append"); // IINA auto-adds siblings to this playlist.
  expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
  expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
});

async function removeAndReadd(page) {
  await page.getByRole("button", { name: "Действия с коллекцией" }).click();
  await page.getByRole("menuitem", { name: "Убрать с Полки…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Убрать папку" }).click();
  await expect(page.getByRole("button", { name: "Действия с коллекцией" })).toBeHidden();
  await page.getByRole("button", { name: "Добавить папку", exact: true }).click();
}

test("сброшенная папка начинает первую серию и автопереход с начала, несмотря на watch-later", async ({ page, folder, player }) => {
  const first = episode(folder, "1.mkv", "LostFilm", "Оригинал", "24");
  const next = episode(folder, "2.mkv", "Оригинал", "Дубляж", "24");
  const shelf = await connectShelf(page, player, { chooseFolder: folder });
  const watchLaterDir = join(folder, "watch-later");
  const watchLater = () => Object.fromEntries(readdirSync(watchLaterDir).map(name =>
    [name, readFileSync(join(watchLaterDir, name), "utf8")]));
  for (const [file, position] of [[first, 10], [next, 12]]) {
    const open = () => player.command("loadfile", file, "replace");
    await player.load(open);
    player.command("seek", position, "absolute+exact");
    await expect.poll(() => player.get("time-pos")).toBeCloseTo(position, 1);
    player.command("write-watch-later-config");
    await player.load(open);
    await expect.poll(() => player.get("time-pos")).toBeCloseTo(position, 1);
    player.command("write-watch-later-config"); // mpv consumes the entry when it resumes.
  }
  player.command("stop");
  const oldPositions = watchLater();
  expect(Object.values(oldPositions)).toEqual(expect.arrayContaining([
    expect.stringMatching(/^start=10/m), expect.stringMatching(/^start=12/m),
  ]));
  await shelf.open();
  await removeAndReadd(page);
  const row = page.getByRole("button", { name: /^Воспроизвести: 1 / });
  await expect(row).toHaveAccessibleName(/Не начато/);
  expect(watchLater()).toEqual(oldPositions);

  expect(await player.load(() => row.click())).toBe(first);
  await expect.poll(() => player.get("time-pos")).toBeCloseTo(0, 1);
  expect(player.get("resume-playback")).toBe(false);
  player.command("loadfile", next, "append");
  player.command("seek", 23.4, "absolute+exact");
  await expect.poll(() => player.get("time-pos")).toBeCloseTo(23.4, 1);
  expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
  player.command("set_property", "pause", true);

  await expect.poll(() => player.get("time-pos")).toBeLessThan(1);
  expect(player.get("resume-playback")).toBe(false);

  await player.load(() => player.command("loadfile", next, "replace"));
  expect(player.get("resume-playback")).toBe(true);
});

test("задержанный запуск после удаления и повторного добавления не возвращает прежний таймкод", async ({ page, folder, player }) => {
  const file = episode(folder, "Маяк.mkv");
  const shelf = await connectShelf(page, player, { chooseFolder: folder });
  const row = page.getByRole("button", { name: /^Воспроизвести: Маяк/ });
  await shelf.open();
  await player.load(() => player.command("loadfile", file, "replace"));
  player.command("seek", 10, "absolute+exact");
  await expect.poll(() => player.get("time-pos")).toBeCloseTo(10, 1);
  player.events.emit("iina.window-will-close");
  player.command("stop");
  await expect(row).toHaveAccessibleName(/На отметке 00:10/);
  const delayed = player.holdNextShelfOpen();
  await row.click();
  const resume = await delayed;
  await shelf.open();
  await removeAndReadd(page);
  await expect(row).toHaveAccessibleName(/Не начато/);

  expect(await player.load(resume)).toBe(file);
  await expect.poll(() => player.get("time-pos")).toBeCloseTo(0, 1);
  player.command("seek", 5, "absolute+exact");
  await expect.poll(() => player.get("time-pos")).toBeCloseTo(5, 1);
  player.events.emit("iina.window-will-close");
  player.command("stop");
  await shelf.open();
  await expect(row).toHaveAccessibleName(/Не начато/);
});

test("внешнее открытие того же файла в том же плеере сохраняет обычную озвучку", async ({ folder, player }) => {
  const file = episode(folder, "2.mkv");
  const external = () => player.command("loadfile", file, "replace");
  await player.load(external);
  expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
  await player.playFromShelf(file);
  expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
  player.command("write-watch-later-config"); // As when closing a player in IINA.
  expect(await player.load(external)).toBe(file);
  expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
});

test("автопереход плейлиста торрента включает первую озвучку следующей серии", async ({ folder, player }) => {
  const hash = "a".repeat(40), token = "b".repeat(32);
  const files = [episode(folder, "1.mkv", "LostFilm", "Оригинал", "2"), episode(folder, "2.mkv")];
  const metadata = join(folder, "data/torrents");
  mkdirSync(metadata, { recursive: true });
  writeFileSync(join(metadata, `${hash}.json`), JSON.stringify({
    hash, name: "Сериал", videos: files.map((_, index) => ({ index, title: String(index + 1), section: "" })),
  }));
  // Serve the TorrentStream loopback protocol without requiring public seeders.
  const server = createServer((req, res) => {
    const index = [0, 1].find(index => req.url === `/${token}/${index}`);
    if (index === undefined) { res.writeHead(404).end(); return; }
    res.end(readFileSync(files[index]));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const collection = `polka-torrent://${hash}`, session = "episode-test";
    const displayed = once(player.sent, "shelf-stream-displayed", { signal: AbortSignal.timeout(10000) });
    player.messages.emit("shelf-prepare", { session, hash, path: `${collection}/0`, title: "1" });
    player.messages.emit("shelf-stream", { session, base: `http://127.0.0.1:${server.address().port}/${token}/`, position: 0 });
    await displayed;
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    expect(await player.load(() => player.command("set_property", "pause", false))).toBe(`${collection}/1`);
    expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test.describe("обычный плеер IINA", () => {
  test.use({ label: null });
  test("закрытие внешнего просмотра обновляет таймкод в уже открытой Полке", async ({ page, folder, player }) => {
    const file = episode(folder, "Маяк.mkv");
    const shelf = await connectShelf(page, player);
    await shelf.open();
    const episodeRow = page.getByRole("button", { name: /^Воспроизвести: Маяк/ });
    await expect(episodeRow).toHaveAccessibleName(/Не начато/);
    await player.load(() => player.command("loadfile", file, "replace"));
    player.command("seek", 17.2, "absolute+exact");
    await expect.poll(() => player.get("time-pos")).toBeCloseTo(17.2);
    await expect(episodeRow).toHaveAccessibleName(/Не начато/);
    player.events.emit("iina.window-will-close");
    player.command("stop");

    await expect(episodeRow.getByText("00:17", { exact: true })).toBeVisible();
  });
});
