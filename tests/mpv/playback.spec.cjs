const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { expect, test: base } = require("@playwright/test");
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
  test("после внешнего просмотра таймкод серии виден в строке на Полке", async ({ page, folder, player }) => {
    const file = episode(folder, "Маяк.mkv");
    const shelf = await connectShelf(page, player);
    await player.load(() => player.command("loadfile", file, "replace"));
    player.command("seek", 17.2, "absolute+exact");
    await expect.poll(() => player.get("time-pos")).toBeCloseTo(17.2);
    player.events.emit("iina.window-will-close");
    player.command("stop");
    await shelf.open();
    const episodeRow = page.getByRole("button", { name: /Маяк/ }).filter({ hasText: "Маяк" });
    await expect(episodeRow.getByText("00:17", { exact: true })).toBeVisible();
  });
});
