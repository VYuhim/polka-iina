const { expect, test } = require("@playwright/test");
const { spawn, execFileSync } = require("node:child_process");
const { createServer } = require("node:http");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pieceLength, startSeeder } = require("../fixtures/audio-seeder.cjs");
const { openPluginWindow } = require("./plugin-window.cjs");

test.skip(process.platform !== "darwin" || process.env.POLKA_NATIVE_AUDIO !== "1",
  "локальный прогон: собрать native/build.sh и задать POLKA_NATIVE_AUDIO=1");

const binaries = path.resolve("Polka.iinaplugin/ShelfWindow.app/Contents/MacOS");
const frameworks = "/Applications/IINA.app/Contents/Frameworks";
const tracks = [{ title: "LostFilm", lang: "rus" }];

function episode(root, name, title, duration) {
  const filename = path.join(root, name);
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=64x64:r=5",
    "-f", "lavfi", "-i", "sine=sample_rate=44100", "-t", String(duration), "-c:v", "mpeg4", "-c:a", "pcm_s16le",
    "-metadata:s:a:0", `title=${title}`, "-metadata:s:a:0", "language=rus", filename]);
  return fs.readFileSync(filename);
}

function processHost() {
  const launches = [];
  const runProcess = (binary, args, onStdout) => {
    const child = spawn(binary, args);
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; onStdout?.(chunk); });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    const closed = once(child, "close").then(([status]) => ({ status, stdout, stderr }));
    launches.push({ binary: path.basename(binary), args, child, closed, get stderr() { return stderr; } });
    return closed;
  };
  return {
    launches, runProcess,
    async close() {
      for (const { child } of launches) child.kill("SIGTERM");
      await Promise.allSettled(launches.map(({ closed }) => closed));
    },
  };
}

test("AudioTracks читает HTTP с libmpv из IINA, пока середина видео недоступна", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "polka-audio-http-"));
  const host = processHost();
  let connection;
  try {
    const bytes = episode(root, "01.mkv", "LostFilm", 180);
    const hole = Math.floor(bytes.length / 2 / pieceLength) * pieceLength;
    let partial = 0, sent = 0;
    connection = createServer((request, response) => {
      const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
      const start = Number(match?.[1] || 0);
      const end = Math.min(Number(match?.[2] || bytes.length - 1), bytes.length - 1);
      response.writeHead(match ? 206 : 200, {
        "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Content-Type": "video/x-matroska",
        ...(match && { "Content-Range": `bytes ${start}-${end}/${bytes.length}` }),
      });
      if (request.method === "HEAD") return response.end();
      if (start < hole + pieceLength && end >= hole) {
        partial++;
        response.flushHeaders();
        if (start < hole) {
          response.write(bytes.subarray(start, hole));
          sent += hole - start;
        }
        return; // Keep the response open, never send the withheld piece.
      }
      response.end(bytes.subarray(start, end + 1));
      sent += end + 1 - start;
    });
    connection.listen(0, "127.0.0.1");
    await once(connection, "listening");

    const { status, stdout, stderr } = await host.runProcess(path.join(binaries, "AudioTracks"),
      [`http://127.0.0.1:${connection.address().port}/episode`]);

    expect(status, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ tracks });
    expect(partial).toBeGreaterThan(0);
    expect(sent).toBeLessThan(bytes.length);
  } finally {
    connection?.closeAllConnections();
    connection?.close();
    await host.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("при недоступном сидере поиск ошибается; повтор читает до полной загрузки, не закрывая просмотр и очередь", async ({ page, request }) => {
  test.setTimeout(60000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "polka-audio-swarm-"));
  const host = processHost();
  let seeder;
  try {
    const observer = path.join(root, "PausedPlayer");
    execFileSync("xcrun", ["clang", "tests/fixtures/paused-player.c", `-L${frameworks}`,
      "-lmpv.2", `-Wl,-rpath,${frameworks}`, "-o", observer]);
    const playingVideo = episode(root, "02.mkv", "Оригинал", 75);
    const playing = Buffer.concat([playingVideo, Buffer.alloc(pieceLength - playingVideo.length % pieceLength)]);
    const first = episode(root, "01.mkv", "LostFilm", 180);
    const firstPiece = playing.length / pieceLength;
    // The playing episode must also remain incomplete: otherwise the on-disk
    // episode has priority by design and the menu would not use a probe.
    const playingHole = Math.floor(firstPiece / 2);
    const heldPiece = firstPiece + Math.floor(first.length / 2 / pieceLength);
    const queuePiece = firstPiece + Math.ceil(first.length / pieceLength);
    let online = false;
    seeder = await startSeeder([
      { name: "02.mkv", bytes: playing }, { name: "01.mkv", bytes: first },
      { name: "03.mkv", bytes: Buffer.alloc(512 * 1024) },
    ], index => index < firstPiece ? index !== playingHole : online && index < queuePiece && index !== heldPiece);
    const hash = seeder.hash;
    const collection = `polka-torrent://${hash}`;
    const source = path.join(root, "fixture.torrent");
    const metadata = path.join(root, "data/torrents");
    const downloads = path.join(root, "data/downloads");
    const tmp = path.join(root, "tmp");
    fs.writeFileSync(source, seeder.torrent);
    const imported = JSON.parse(await host.runProcess(path.join(binaries, "TorrentStream"),
      ["import", metadata, "mkv", source]).then(({ stdout }) => stdout));
    expect(imported).toEqual({ hash });
    fs.mkdirSync(downloads, { recursive: true });
    fs.mkdirSync(tmp);
    const queue = `${collection}/2`;
    fs.writeFileSync(path.join(downloads, "library.json"), JSON.stringify({
      jobs: { [queue]: { hash, index: 2, name: "03.mkv", size: 512 * 1024, state: "queued", order: 3 } },
      next: 3,
    }));
    const window = await openPluginWindow(page, {
      saved: { torrents: [hash], selectedFolder: collection }, nativeChrome: true,
      dataRoot: root, runProcess: host.runProcess,
    });
    const manager = host.launches.find(({ args }) => args[0] === "manage");
    const managerState = () => JSON.parse(fs.readFileSync(path.join(manager.args[4], "state"), "utf8"));
    const audio = page.getByRole("button", { name: "Озвучка: по умолчанию" });
    const menu = page.getByRole("menu", { name: /озвучка коллекции/i });
    await expect(audio).toBeVisible();
    await expect.poll(() => managerState().jobs[queue]?.order).toBe(3);
    expect(host.launches.map(({ args }) => args[0])).toEqual(["import", "manage"]);

    await page.getByRole("button", { name: /^Воспроизвести: 02/ }).click();
    await expect.poll(() => window.playerMessages.find(m => m.name === "shelf-stream")).toBeTruthy();
    const { base, session } = window.playerMessages.find(m => m.name === "shelf-stream").data;
    const playbackURL = `${base}0`;
    const sampleRange = async () => {
      const response = await request.get(playbackURL, { timeout: 5000, headers: { Range: "bytes=0-1023" } });
      expect(response.status()).toBe(206);
      expect(await response.body()).toEqual(playing.subarray(0, 1024));
    };
    const samples = [];
    let pending = "";
    host.runProcess(observer, [playbackURL], chunk => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop();
      for (const line of lines) samples.push(line.split("\t"));
    });
    const player = host.launches.at(-1);
    await expect.poll(() => samples[0], { timeout: 12000 }).toEqual([playbackURL, "yes", expect.any(String)]);
    expect(Number(samples[0][2])).toBeCloseTo(2, 1);
    await sampleRange();
    await window.reopen();
    await audio.click();
    await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
    await expect(menu.getByText("Не удалось получить список")).toBeVisible({ timeout: 23000 });
    expect(host.launches.filter(p => p.binary === "AudioTracks")).toHaveLength(1);
    expect(seeder.delivered.has(firstPiece)).toBe(false);
    await menu.getByRole("menuitem", { name: "Повторить" }).click();
    await expect(menu.getByText("Ищем озвучки…")).toBeVisible();
    online = true;
    seeder.releaseAvailablePieces();
    await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "LostFilm"], { timeout: 22000 });

    const probes = host.launches.filter(p => p.args[0] === "serve");
    expect(probes).toHaveLength(2);
    for (const probe of probes) {
      expect((await probe.closed).status).toBe(0);
      expect(fs.existsSync(probe.args[5])).toBe(false);
    }
    const readers = host.launches.filter(p => p.binary === "AudioTracks");
    expect(await Promise.all(readers.map(p => p.closed.then(({ status }) => status)))).toEqual([1, 0]);
    expect(fs.readdirSync(tmp).filter(name => /^(audio-cache-|torrent-cache)/.test(name))).toEqual([]);
    expect(seeder.delivered.has(firstPiece)).toBe(true);
    expect(seeder.delivered.has(heldPiece)).toBe(false);
    expect(managerState()).toMatchObject({ session, jobs: { [queue]: { order: 3 } } });
    expect(managerState().jobs[`${collection}/1`]).toBeUndefined();
    expect(window.playerMessages.filter(({ name }) => ["shelf-prepare", "shelf-stream", "shelf-cancel-open"].includes(name))
      .map(m => m.name)).toEqual(["shelf-prepare", "shelf-stream"]);
    expect(window.prefs.has("progress")).toBe(false);
    player.child.stdin.write("\n");
    await expect.poll(() => samples[1]).toEqual(samples[0]);
    await sampleRange();
  } catch (error) {
    console.error("Сидер:", seeder?.stats, "передано фрагментов:", seeder?.delivered.size);
    for (const { binary, stderr } of host.launches) if (stderr) console.error(`${binary}: ${stderr.slice(-6000)}`);
    throw error;
  } finally {
    await page.close();
    await host.close();
    seeder?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
