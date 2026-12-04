const { execFile, execFileSync } = require("node:child_process");
const { on, once } = require("node:events");
const { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { basename, join, resolve } = require("node:path");
const { promisify } = require("node:util");
const { expect, test: base } = require("@playwright/test");
const { createAudioReadGate } = require("../fixtures/audio-read-gate.cjs");
const { openPluginWindow } = require("../ui/plugin-window.cjs");
const { openPlayer } = require("./player.cjs");
const { connectShelf } = require("./shelf.cjs");

const test = base.extend({
  label: ["video-shelf", { option: true }],
  savedAudio: [null, { option: true }],
  folder: async ({}, use) => {
    const folder = mkdtempSync(join(tmpdir(), "polka-mpv-"));
    try { await use(folder); } finally { rmSync(folder, { recursive: true, force: true }); }
  },
  player: async ({ folder, label, savedAudio }, use) => {
    const player = await openPlayer(folder, label, savedAudio);
    try { await use(player); } finally { await player.close(); }
  },
});

function episode(folder, name, ...tracks) {
  const file = join(folder, name);
  execFileSync("sh", ["tests/fixtures/audio-episode.sh", file, ...tracks]);
  return file;
}

function audioEpisode(folder, name, tracks, { duration = 3, defaultAudio = 0, format = "mkv" } = {}) {
  const file = join(folder, `${name}.${format}`);
  const args = ["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=64x64:rate=5"];
  for (const [index] of tracks.entries()) {
    args.push("-f", "lavfi", "-i", `sine=frequency=${330 + index * 110}:sample_rate=8000`);
  }
  args.push("-map", "0:v");
  for (const [index, { title = "", lang = "" }] of tracks.entries()) {
    args.push("-map", `${index + 1}:a`, `-metadata:s:a:${index}`, `title=${title}`,
      `-metadata:s:a:${index}`, `language=${lang}`,
      `-disposition:a:${index}`, index === defaultAudio ? "default" : "0");
  }
  execFileSync("ffmpeg", [...args, "-t", String(duration), "-c:v", "mpeg4", "-c:a", format === "mp4" ? "aac" : "pcm_s16le", file]);
  return file;
}

const execFileAsync = promisify(execFile);

async function switchAudio(player, aid) {
  const changes = on(player.events, "mpv.aid.changed", { signal: AbortSignal.timeout(5000) });
  try {
    player.command("set_property", "aid", aid);
    const selected = player.get("aid");
    for await (const [value] of changes) {
      if ((value ?? null) === selected) return;
    }
  } finally {
    await changes.return();
  }
}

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
  await page.getByRole("main").getByRole("button", { name: "Добавить на полку", exact: true }).click();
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

test("ручная смена первой озвучки с Полки сохраняется и применяется при автопереходе", async ({ page, folder, player }) => {
  const original = { title: "Оригинал", lang: "eng" };
  const lostFilm = { title: "LostFilm", lang: "rus" };
  const kubik = { title: "Кубик в Кубе", lang: "rus" };
  const first = audioEpisode(folder, "Берег", [lostFilm, kubik, original], { duration: 1, defaultAudio: 2 });
  const next = audioEpisode(folder, "Маяк", [original, lostFilm, kubik]);
  const shelf = await connectShelf(page, player);
  const picked = [];
  player.sent.on("shelf-audio-picked", value => picked.push(value));
  await shelf.open();
  const tracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
  const row = page.getByRole("button", { name: /^Воспроизвести: Берег/ });
  expect(await player.load(() => row.click())).toBe(first);
  await tracks;
  await shelf.open();
  const button = page.getByRole("button", { name: "Озвучка: Кубик в Кубе" });
  await expect(page.getByRole("button", { name: "Озвучка: по умолчанию" })).toBeVisible();
  expect(player.get("current-tracks/audio/title")).toBe("LostFilm");

  await switchAudio(player, 2);
  expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
  expect(picked).toEqual([{ collection: folder, path: first, generation: null, track: kubik, revision: 1 }]);
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.getByRole("menuitemradio", { checked: true })).toHaveText(["Кубик в Кубе"]);

  const nextTracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
  player.command("loadfile", next, "append");
  expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
  await nextTracks;
  expect(player.get("current-tracks/audio/id")).toBe(3);
  expect(picked).toHaveLength(1); // Applying the choice to the next episode is not another manual selection.
});

test("запоздалый end-file не мешает сохранить ручной выбор в следующей серии", async ({ folder, label, savedAudio }) => {
  const player = await openPlayer(folder, label, savedAudio, { deferEndFile: true });
  try {
    const first = episode(folder, "1.mkv", "LostFilm", "Оригинал", "1");
    const next = episode(folder, "2.mkv");
    const firstFrame = once(player.events, "mpv.playback-restart", { signal: AbortSignal.timeout(5000) });
    expect(await player.playFromShelf(first)).toBe(first);
    await firstFrame;
    const secondFrame = once(player.events, "mpv.playback-restart", { signal: AbortSignal.timeout(5000) });
    player.command("loadfile", next, "append");
    expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
    await secondFrame;

    const picked = [];
    player.sent.on("shelf-audio-picked", value => picked.push(value));
    await switchAudio(player, 2);
    expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    expect(picked).toEqual([{
      collection: folder, path: next, generation: null, track: { title: "Кубик в Кубе", lang: "" }, revision: 1,
    }]);
  } finally { await player.close(); }
});

test("запоздалый aid предыдущей серии не обрабатывается как выбор в следующей", async ({ folder, player }) => {
  const first = audioEpisode(folder, "Берег", [{ title: "LostFilm" }, { title: "Старый дубляж" }], { duration: 1.5 });
  const next = audioEpisode(folder, "Маяк", [{ title: "Оригинал" }, { title: "Другой дубляж" }, { title: "Кубик в Кубе" }]);
  const firstTracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
  await player.playFromShelf(first);
  await firstTracks;

  const picked = [];
  player.sent.on("shelf-audio-picked", value => picked.push(value));
  const oldAid = player.holdNextAidChange(2);
  player.command("set_property", "aid", 2);
  const deliverOldAid = await oldAid;

  player.command("loadfile", next, "append");
  const nextTracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(7000) });
  expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
  expect((await nextTracks)[0].path).toBe(next);
  player.command("set_property", "pause", true);
  expect(player.get("current-tracks/audio/title")).toBe("Оригинал");

  const newAid = player.holdNextAidChange(3);
  player.command("set_property", "aid", 3);
  const deliverNewAid = await newAid;
  deliverOldAid();
  expect(picked).toEqual([]);
  deliverNewAid();
  expect(picked).toEqual([{
    collection: folder, path: next, generation: null, track: { title: "Кубик в Кубе", lang: "" }, revision: 1,
  }]);
});

test.describe("сохранённая озвучка LostFilm", () => {
  const original = { title: "Оригинал", lang: "eng" };
  const lostFilm = { title: "LostFilm", lang: "rus" };
  test.use({ savedAudio: { tracks: [original, lostFilm], selectedIndex: 1 } });

  for (const windowFirst of [false, true]) {
    test(`последний выбор побеждает: ${windowFirst ? "Полка → плеер" : "плеер → Полка"}`, async ({ page, folder, player }) => {
      const kubik = { title: "Кубик в Кубе", lang: "rus" };
      const first = audioEpisode(folder, "Берег", [original, lostFilm, kubik], { duration: 1 });
      const next = audioEpisode(folder, "Маяк", [lostFilm, original, kubik]);
      const shown = [], sentToPlayer = [];
      const shelf = await connectShelf(page, player, { onState({ audio }) {
        const title = audio?.tracks?.[audio.selectedIndex]?.title;
        if (title && title !== shown.at(-1)) shown.push(title);
      } });
      player.messages.on("shelf-audio-selection", message => sentToPlayer.push(message));
      await shelf.open();
      const tracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
      expect(await player.load(() => page.getByRole("button", { name: /^Воспроизвести: Берег/ }).click())).toBe(first);
      await tracks;
      await shelf.open();
      await expect(page.getByRole("button", { name: "Озвучка: LostFilm" })).toBeVisible();

      // Both inputs arrive before the global queue can drain.
      const selectOriginal = () => shelf.sendWindowMessage("select-audio", { collection: folder, index: 0 });
      if (windowFirst) player.sent.prependOnceListener("shelf-audio-picked", selectOriginal);
      else player.sent.once("shelf-audio-picked", selectOriginal);
      await switchAudio(player, 3);
      const ordered = windowFirst ? ["Оригинал", "Кубик в Кубе"] : ["Кубик в Кубе", "Оригинал"];
      await expect.poll(() => shown).toEqual(["LostFilm", ...ordered]);
      const winner = ordered.at(-1);
      await expect(page.getByRole("button", { name: `Озвучка: ${winner}` })).toBeVisible();
      expect(sentToPlayer.map(({ audioSelection, afterRevision }) => [audioSelection.title, afterRevision]))
        .toEqual([["Оригинал", windowFirst ? 0 : 1]]);
      await expect.poll(() => player.get("current-tracks/audio/title")).toBe(winner);

      player.command("loadfile", next, "append");
      expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
      expect(player.get("current-tracks/audio/title")).toBe(winner);
    });
  }

  test("немедленный запуск с Полки получает только что выбранную в плеере озвучку", async ({ page, folder, player }) => {
    const kubik = { title: "Кубик в Кубе", lang: "rus" };
    const first = audioEpisode(folder, "Берег", [original, lostFilm, kubik]);
    const next = audioEpisode(folder, "Маяк", [kubik, original, lostFilm]);
    const shelf = await connectShelf(page, player);
    const sentToPlayer = [];
    player.messages.on("shelf-audio-selection", message => sentToPlayer.push(message));
    await shelf.open();
    const tracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
    expect(await player.load(() => page.getByRole("button", { name: /^Воспроизвести: Берег/ }).click())).toBe(first);
    await tracks;
    await shelf.open();
    await expect(page.getByRole("button", { name: /^Воспроизвести: Маяк/ })).toBeVisible();

    expect(await player.load(() => {
      player.sent.once("shelf-audio-picked", () => shelf.sendWindowMessage("episode-action", {
        collection: folder, id: basename(next), action: "play",
      }));
      return switchAudio(player, 3);
    })).toBe(next);
    expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    expect(sentToPlayer).toEqual([]);
    await shelf.open();
    await expect(page.getByRole("button", { name: "Озвучка: Кубик в Кубе" })).toBeVisible();
  });

  test("ручная смена сохранённой озвучки обновляет только коллекцию запущенной серии", async ({ page, folder, label, savedAudio }) => {
    const another = mkdtempSync(join(tmpdir(), "polka-other-"));
    try {
      const player = await openPlayer(folder, label, savedAudio, { otherCollections: [[another, savedAudio]] });
      try {
        const kubik = { title: "Кубик в Кубе", lang: "rus" };
        const file = audioEpisode(folder, "Маяк", [original, lostFilm, { ...kubik, lang: "eng" }, kubik]);
        const shelf = await connectShelf(page, player);
        const reported = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
        expect(await player.playFromShelf(file)).toBe(file);
        await reported;
        await shelf.open();
        const collections = page.getByRole("complementary", { name: "Коллекции на Полке" });
        await collections.getByRole("button", { name: basename(another) }).click();
        await expect(page.getByRole("heading", { name: basename(another) })).toBeVisible();

        expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
        await switchAudio(player, 4);
        expect(player.get("current-tracks/audio/lang")).toBe("rus");
        const lostFilmButton = page.getByRole("button", { name: "Озвучка: LostFilm" });
        await expect(lostFilmButton).toBeVisible();

        await collections.getByRole("button", { name: basename(folder) }).click();
        await page.getByRole("button", { name: "Озвучка: Кубик в Кубе · Русский" }).click();
        await expect(page.getByRole("menuitemradio", { checked: true })).toHaveText(["Кубик в Кубе · Русский"]);
        await page.keyboard.press("Escape");
        await collections.getByRole("button", { name: basename(another) }).click();
        await lostFilmButton.click();
        await expect(page.getByRole("menuitemradio", { checked: true })).toHaveText(["LostFilm"]);
      } finally { await player.close(); }
    } finally { rmSync(another, { recursive: true, force: true }); }
  });

  test("Полка находит LostFilm на пятой дорожке, а внешнее открытие того же файла отделяет выбор в обе стороны",
    async ({ page, folder, player }) => {
      const file = audioEpisode(folder, "Маяк", [
        { title: "Кубик в Кубе" }, { title: "Комментарий" }, original, { title: "Дубляж" }, { ...lostFilm, title: " LOSTFILM " },
      ], { defaultAudio: 2 });
      const external = () => player.command("loadfile", file, "replace");
      await player.load(external);
      expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
      const shelf = await connectShelf(page, player);
      await shelf.open();
      await expect(page.getByRole("button", { name: "Озвучка: LostFilm" })).toBeVisible();
      await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
      const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
      await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "Оригинал", "LostFilm"]);
      await page.keyboard.press("Escape");

      const row = page.getByRole("button", { name: /Маяк/ }).filter({ hasText: "Маяк" });
      expect(await player.load(() => row.click())).toBe(file);
      expect(player.get("current-tracks/audio/id")).toBe(5);
      player.command("write-watch-later-config");

      expect(await player.load(external)).toBe(file);
      expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
      const picked = [];
      player.sent.on("shelf-audio-picked", value => picked.push(value));
      await switchAudio(player, 2);
      expect(player.get("current-tracks/audio/title")).toBe("Комментарий");
      expect(picked).toEqual([]);
      await shelf.open();
      await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
      await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["LostFilm"]);
      await menu.getByRole("menuitemradio", { name: "По умолчанию" }).click();
      await expect(page.getByRole("button", { name: "Озвучка: по умолчанию" })).toBeVisible();
      expect(player.get("current-tracks/audio/title")).toBe("Комментарий"); // First is «Кубик в Кубе».
      expect(picked).toEqual([]);
    });

  test("ручная смена после временной замены звучит разово, а при автопереходе возвращается LostFilm", async ({ page, folder, player }) => {
    const kubik = { title: "Кубик в Кубе", lang: "rus" };
    const missing = audioEpisode(folder, "Берег", [original, { title: "LostFilm Extended" }, kubik], { duration: 1, defaultAudio: 1 });
    const next = audioEpisode(folder, "Маяк", [original, lostFilm, kubik]);
    const shelf = await connectShelf(page, player);
    await shelf.open();
    const notices = [], picked = [];
    player.events.on("osd", text => notices.push(text));
    player.sent.on("shelf-audio-picked", value => picked.push(value));

    expect(await player.playFromShelf(missing)).toBe(missing);
    expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
    await expect.poll(() => notices).toEqual(["LostFilm недоступна в этой серии. Включена озвучка «Оригинал»."]);
    await switchAudio(player, 3);
    expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    expect(picked).toEqual([]);
    player.command("loadfile", next, "append");
    expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    expect(notices).toHaveLength(1);
    await shelf.open();
    await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
    const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
    await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["LostFilm"]);
  });

  for (const [scenario, aid] of [["без названия", 2], ["с одинаковыми названием и языком", 4], ["«Без аудио»", 0]]) {
    test(`непереносимый выбор ${scenario} действует только в плеере`, async ({ page, folder, player }) => {
      const dub = { title: "Дубляж", lang: "rus" };
      const file = audioEpisode(folder, "Маяк", [lostFilm, { lang: "rus" }, dub, { ...dub, title: " ДУБЛЯЖ " }]);
      const shelf = await connectShelf(page, player);
      const tracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
      const picked = [];
      player.sent.on("shelf-audio-picked", value => picked.push(value));

      expect(await player.playFromShelf(file)).toBe(file);
      await tracks;
      expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
      await switchAudio(player, aid);
      expect(player.get("current-tracks/audio/id")).toBe(aid || null);
      expect(picked).toEqual([]);

      await shelf.open();
      await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
      await expect(page.getByRole("menuitemradio", { checked: true })).toHaveText(["LostFilm"]);
    });
  }

  test("после сброса на Полке звучит первая озвучка, а не основная в файле", async ({ page, folder, player }) => {
    const file = audioEpisode(folder, "Маяк", [original, lostFilm], { defaultAudio: 1 });
    const shelf = await connectShelf(page, player);
    await shelf.open();
    await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
    const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
    await menu.getByRole("menuitemradio", { name: "По умолчанию" }).click();
    await expect(page.getByRole("button", { name: "Озвучка: по умолчанию" })).toBeVisible();

    const row = page.getByRole("button", { name: /^Воспроизвести: Маяк/ });
    expect(await player.load(() => row.click())).toBe(file);
    expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
    await shelf.open();
    await expect(page.getByRole("button", { name: "Озвучка: по умолчанию" })).toBeVisible();
  });

  test("выбор на Полке меняет озвучку на паузе в 12:30 и действует в следующей серии", async ({ page, folder, player }) => {
    const dub = { title: "Кубик в Кубе", lang: "rus" };
    const first = audioEpisode(folder, "Берег", [original, lostFilm, dub], { duration: 760 });
    const next = audioEpisode(folder, "Маяк", [original, dub, lostFilm], { defaultAudio: 2 });
    const shelf = await connectShelf(page, player);
    await shelf.open();
    const row = page.getByRole("button", { name: /^Воспроизвести: Берег/ });
    expect(await player.load(() => row.click())).toBe(first);
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    player.command("loadfile", next, "append");
    await shelf.open();
    player.command("seek", 750, "absolute+exact");
    await expect.poll(() => player.get("seeking")).toBe(false);
    await expect.poll(() => player.get("time-pos")).toBeCloseTo(750, 1);
    const starts = [];
    player.events.on("mpv.start-file", event => starts.push(event));

    await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
    const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
    await menu.getByRole("menuitemradio", { name: "Кубик в Кубе" }).click();
    await expect(page.getByRole("button", { name: "Озвучка: Кубик в Кубе" })).toBeVisible();
    await expect.poll(() => player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    await expect.poll(() => player.get("seeking")).toBe(false);
    expect(player.get("path")).toBe(first);
    expect(player.get("pause")).toBe(true);
    expect(player.get("time-pos")).toBeCloseTo(750, 1);
    expect(starts).toEqual([]);

    expect(await player.load(() => player.command("playlist-next", "force"))).toBe(next);
    expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
  });

  test("сброс на Полке включает первую дорожку, пока серия продолжает играть", async ({ page, folder, player }) => {
    const file = audioEpisode(folder, "Берег", [original, lostFilm], { duration: 60, defaultAudio: 1 });
    const shelf = await connectShelf(page, player);
    await shelf.open();
    expect(await player.load(() => page.getByRole("button", { name: /^Воспроизвести: Берег/ }).click())).toBe(file);
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    await shelf.open();
    player.command("seek", 25, "absolute+exact");
    await expect.poll(() => player.get("time-pos")).toBeCloseTo(25, 1);
    player.command("set_property", "pause", false);
    await expect.poll(() => player.get("time-pos")).toBeGreaterThan(25);
    const before = player.get("time-pos");
    const startedAt = performance.now();
    const starts = [];
    player.events.on("mpv.start-file", event => starts.push(event));

    await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
    const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
    await menu.getByRole("menuitemradio", { name: "По умолчанию" }).click();
    await expect(page.getByRole("button", { name: "Озвучка: по умолчанию" })).toBeVisible();
    await expect.poll(() => player.get("current-tracks/audio/title")).toBe("Оригинал");
    expect(player.get("path")).toBe(file);
    expect(player.get("pause")).toBe(false);
    const after = player.get("time-pos");
    expect(after).toBeGreaterThanOrEqual(before - 0.2);
    expect(after).toBeLessThan(before + (performance.now() - startedAt) / 1000 + 0.4);
    await expect.poll(() => player.get("time-pos")).toBeGreaterThan(after);
    expect(starts).toEqual([]);
  });

  test("выбор для другой коллекции сохраняется, не меняя звук текущей серии", async ({ page, folder, player }) => {
    audioEpisode(folder, "Берег", [original, lostFilm]);
    const other = join(folder, "Северный маршрут");
    mkdirSync(other);
    const playing = audioEpisode(other, "Маяк", [{ title: "Кубик в Кубе" }, original]);
    const shelf = await connectShelf(page, player, { chooseFolder: other });
    await shelf.open();
    await page.getByRole("banner").getByRole("button", { name: "Добавить на полку", exact: true }).click();
    await page.getByRole("menuitem", { name: "Папка или файл .torrent…", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Северный маршрут", exact: true })).toBeVisible();
    expect(await player.load(() => page.getByRole("button", { name: /^Воспроизвести: Маяк/ }).click())).toBe(playing);
    expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    await shelf.open();

    const collections = page.getByRole("complementary", { name: "Коллекции на Полке" });
    await collections.getByRole("button", { name: basename(folder) }).click();
    await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
    await page.getByRole("menuitemradio", { name: "Оригинал" }).click();
    await expect(page.getByRole("button", { name: "Озвучка: Оригинал" })).toBeVisible();
    expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    expect(player.get("path")).toBe(playing);

    await collections.getByRole("button", { name: "Северный маршрут" }).click();
    await expect(page.getByRole("button", { name: "Озвучка: по умолчанию" })).toBeVisible();
  });

  test("после чужой записи исходная серия сохраняет связь с коллекцией по ID", async ({ page, folder, player }) => {
    const dub = { title: "Кубик в Кубе", lang: "rus" };
    const first = audioEpisode(folder, "Берег", [original, lostFilm, dub], { defaultAudio: 1 });
    const outside = mkdtempSync(join(tmpdir(), "polka-foreign-"));
    try {
      const foreign = audioEpisode(outside, "Гость", [dub, original, lostFilm], { defaultAudio: 1 });
      const shelf = await connectShelf(page, player);
      await shelf.open();
      const reported = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
      expect(await player.load(() => page.getByRole("button", { name: /^Воспроизвести: Берег/ }).click())).toBe(first);
      await reported;
      expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
      const originalId = player.get("playlist")[0].id;

      player.command("loadfile", foreign, "append");
      expect(await player.load(() => player.command("playlist-next", "force"))).toBe(foreign);
      expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
      await shelf.open();
      await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
      await page.getByRole("menuitemradio", { name: dub.title }).click();
      await expect(page.getByRole("button", { name: `Озвучка: ${dub.title}` })).toBeVisible();
      expect(player.get("current-tracks/audio/title")).toBe("Оригинал");

      expect(await player.load(() => player.command("playlist-prev", "force"))).toBe(first);
      expect(player.get("playlist").find(entry => entry.playing).id).toBe(originalId);
      expect(player.get("current-tracks/audio/title")).toBe(dub.title);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  for (const [name, finderReplaced] of [
    ["ошибка запуска с Полки не привязывает следующее открытие того же файла из Finder", false],
    ["неудачная замена из Finder не оставляет отложенную привязку к Полке", true],
  ]) {
    test(name, async ({ page, folder, player }) => {
      const file = audioEpisode(folder, "Берег", [original, lostFilm]);
      const contents = readFileSync(file);
      const shelf = await connectShelf(page, player);
      await shelf.open();
      const held = player.holdNextShelfOpen();
      await page.getByRole("button", { name: /^Воспроизвести: Берег/ }).click();
      const open = await held;
      const failed = once(player.events, "mpv.end-file", { signal: AbortSignal.timeout(5000) });
      if (finderReplaced) {
        player.command("loadfile", join(folder, "нет такого файла.mkv"), "replace");
      } else {
        writeFileSync(file, "not a video");
        open();
      }
      expect((await failed)[0].reason).toBe("error");

      if (!finderReplaced) writeFileSync(file, contents);
      expect(await player.load(() => player.command("loadfile", file, "replace"))).toBe(file);
      expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
    });
  }

  test("после повторного добавления live-выбор действует только на новое поколение коллекции", async ({ page, folder, player }) => {
    const tracks = [original, lostFilm, { title: "Кубик в Кубе", lang: "rus" }];
    const file = audioEpisode(folder, "Берег", tracks);
    const shelf = await connectShelf(page, player, {
      chooseFolder: folder,
      async runAudioReader(_path, stdout) {
        const metadata = JSON.stringify({ tracks }) + "\n";
        stdout(metadata);
        return { status: 0, stdout: metadata, stderr: "" };
      },
    });
    await shelf.open();
    const row = page.getByRole("button", { name: /^Воспроизвести: Берег/ });
    expect(await player.load(() => row.click())).toBe(file);
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    await shelf.open();
    await removeAndReadd(page);

    const defaultButton = page.getByRole("button", { name: "Озвучка: по умолчанию" });
    const dub = tracks[2].title;
    await defaultButton.click();
    await page.getByRole("menuitemradio", { name: dub }).click();
    await expect(page.getByRole("button", { name: `Озвучка: ${dub}` })).toBeVisible();
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");

    expect(await player.load(() => row.click())).toBe(file);
    expect(player.get("current-tracks/audio/title")).toBe(dub);
    await shelf.open();
    await page.getByRole("button", { name: `Озвучка: ${dub}` }).click();
    await page.getByRole("menuitemradio", { name: "По умолчанию" }).click();
    await expect(defaultButton).toBeVisible();
    await expect.poll(() => player.get("current-tracks/audio/title")).toBe("Оригинал");
  });

  test("повторный явный выбор недоступной озвучки снова включает и называет замену", async ({ page, folder, player }) => {
    const file = audioEpisode(folder, "Берег", [original, { title: "Кубик в Кубе", lang: "rus" }], { duration: 60 });
    const shelf = await connectShelf(page, player);
    const notices = [];
    const fallback = "LostFilm недоступна в этой серии. Включена озвучка «Оригинал».";
    player.events.on("osd", text => notices.push(text));
    await shelf.open();
    expect(await player.load(() => page.getByRole("button", { name: /^Воспроизвести: Берег/ }).click())).toBe(file);
    await expect.poll(() => notices).toEqual([fallback]);
    await shelf.open();
    const button = page.getByRole("button", { name: "Озвучка: LostFilm" });
    const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
    const dub = menu.getByRole("menuitemradio", { name: "Кубик в Кубе" });
    const lostFilmItem = menu.getByRole("menuitemradio", { name: "LostFilm" });

    await button.click();
    await dub.click();
    await expect.poll(() => player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    await page.getByRole("button", { name: "Озвучка: Кубик в Кубе" }).click();
    await lostFilmItem.click();
    await expect(button).toBeVisible();
    await expect.poll(() => notices).toEqual([fallback, fallback]);
    expect(player.get("current-tracks/audio/title")).toBe("Оригинал");

    player.command("set_property", "aid", 2); // A one-episode replacement in IINA.
    await expect.poll(() => player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    await button.click();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    expect(notices).toHaveLength(2);

    await button.click();
    await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["LostFilm"]);
    await lostFilmItem.click();
    await expect(menu).toBeHidden();
    await expect.poll(() => player.get("current-tracks/audio/title")).toBe("Оригинал");
    await expect.poll(() => notices).toEqual([fallback, fallback, fallback]);
    await expect(button).toBeVisible();
    expect(player.get("path")).toBe(file);
  });

  test("до доставки первого кадра явный выбор отменяет устаревшую замену и её OSD", async ({ folder, player }) => {
    const dub = { title: "Кубик в Кубе", lang: "rus" };
    const file = audioEpisode(folder, "Берег", [original, dub]);
    const notices = [], picked = [];
    player.events.on("osd", text => notices.push(text));
    player.sent.on("shelf-audio-picked", value => picked.push(value));
    player.events.prependOnceListener("mpv.playback-restart", () => {
      player.messages.emit("shelf-audio-selection", {
        collection: folder, generation: null, audioSelection: dub, afterRevision: 0, applyNow: true,
      });
    });
    const reported = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
    await player.playFromShelf(file);
    await reported;

    expect(player.get("current-tracks/audio/title")).toBe(dub.title);
    expect(notices).toEqual([]);
    await switchAudio(player, 1);
    expect(picked.map(({ track }) => track.title)).toEqual([original.title]);
  });

  test("Полка и IINA переключают звук в обе стороны; ручной выбор сохраняется после выхода из временной замены",
    async ({ page, folder, player }) => {
      const dub = { title: "Кубик в Кубе", lang: "rus" };
      const other = { title: "Другая студия", lang: "rus" };
      const first = audioEpisode(folder, "Берег", [original, dub, other], { duration: 1.5 });
      const next = audioEpisode(folder, "Маяк", [other, lostFilm, dub, original], { defaultAudio: 1 });
      const shelf = await connectShelf(page, player);
      const picked = [], notices = [];
      player.sent.on("shelf-audio-picked", value => picked.push(value));
      player.events.on("osd", text => notices.push(text));
      await shelf.open();
      const tracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
      expect(await player.load(() => page.getByRole("button", { name: /^Воспроизвести: Берег/ }).click())).toBe(first);
      await tracks;
      await shelf.open();
      const button = title => page.getByRole("button", { name: `Озвучка: ${title}`, exact: true });
      const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
      const fallback = "LostFilm недоступна в этой серии. Включена озвучка «Оригинал».";
      expect(notices).toEqual([fallback]);
      expect(player.get("current-tracks/audio/title")).toBe(original.title);

      await button(lostFilm.title).click();
      await menu.getByRole("menuitemradio", { name: dub.title }).click();
      await expect(button(dub.title)).toBeVisible();
      await expect.poll(() => player.get("current-tracks/audio/title")).toBe(dub.title);
      await switchAudio(player, 3);
      await expect(button(other.title)).toBeVisible();

      await switchAudio(player, 0);
      expect(player.get("current-tracks/audio/id")).toBeNull();
      await button(other.title).click();
      const checked = menu.getByRole("menuitemradio", { checked: true });
      await expect(checked).toHaveText([other.title]);
      await checked.click();
      await expect.poll(() => player.get("current-tracks/audio/title")).toBe(other.title);

      await button(other.title).click();
      await menu.getByRole("menuitemradio", { name: lostFilm.title }).click();
      await expect.poll(() => notices).toEqual([fallback, fallback]);
      expect(player.get("current-tracks/audio/title")).toBe(original.title);
      await switchAudio(player, 3);
      expect(player.get("current-tracks/audio/title")).toBe(other.title);
      await expect(button(lostFilm.title)).toBeVisible();
      expect(picked.map(({ track }) => track.title)).toEqual([other.title]);

      await button(lostFilm.title).click();
      await menu.getByRole("menuitemradio", { name: other.title }).click();
      await expect(button(other.title)).toBeVisible();
      await switchAudio(player, 2);
      await button(dub.title).click();
      await expect(checked).toHaveText([dub.title]);
      expect(player.get("pause")).toBe(true);
      expect(player.get("path")).toBe(first);

      const nextTracks = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(8000) });
      player.command("loadfile", next, "append");
      expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
      await nextTracks;
      expect(player.get("current-tracks/audio/id")).toBe(3);
      expect(picked.map(({ track }) => track.title)).toEqual([other.title, dub.title]);
      expect(notices).toEqual([fallback, fallback]);
    });

  test("удаление текущей записи сохраняет озвучку очереди, а внешняя замена этой же серии — нет", async ({ folder, player }) => {
    const first = audioEpisode(folder, "Берег", [original, lostFilm]);
    const next = audioEpisode(folder, "Маяк", [original, lostFilm]);
    await player.playFromShelf(first);
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    const counts = [];
    player.events.on("mpv.playlist-count.changed", count => counts.push(count));
    player.command("loadfile", next, "append");
    await expect.poll(() => counts).toContain(2);
    const [, remaining] = player.get("playlist");

    expect(await player.load(() => player.command("playlist-remove", "current"))).toBe(next);
    expect(player.get("playlist").map(entry => entry.id)).toEqual([remaining.id]);
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");

    expect(await player.load(() => player.command("loadfile", next, "replace"))).toBe(next);
    expect(player.get("playlist")[0].id).not.toBe(remaining.id);
    expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
  });

  test("в серии без звука смены и OSD нет, а в следующей возвращается выбранная озвучка", async ({ folder, player }) => {
    const silent = audioEpisode(folder, "Тишина", [], { duration: 1 });
    const next = audioEpisode(folder, "Маяк", [original, lostFilm]);
    const notices = [];
    player.events.on("osd", text => notices.push(text));

    expect(await player.playFromShelf(silent)).toBe(silent);
    expect(player.get("current-tracks/audio")).toBeNull();
    player.command("loadfile", next, "append");
    expect(await player.load(() => player.command("set_property", "pause", false))).toBe(next);
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    expect(notices).toEqual([]);
  });

  test("новая серия добавляет озвучку в меню, не меняя известный список и галочку", async ({ page, folder, player }) => {
    const file = audioEpisode(folder, "Берег", [
      { ...lostFilm, title: " LOSTFILM " }, { title: "Кубик в Кубе", lang: "rus" },
    ]);
    const shelf = await connectShelf(page, player);
    await shelf.open();
    const row = page.getByRole("button", { name: /Берег/ }).filter({ hasText: "Берег" });
    expect(await player.load(() => row.click())).toBe(file);

    await shelf.open();
    await page.getByRole("button", { name: "Озвучка: LostFilm" }).click();
    const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
    await expect(menu.getByRole("menuitemradio")).toHaveText(["По умолчанию", "Оригинал", "LostFilm", "Кубик в Кубе"]);
    await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["LostFilm"]);
  });
});

test.describe("совпадающие названия озвучек", () => {
  const original = { title: "Оригинал", lang: "jpn" };
  const dub = { title: "Дубляж", lang: "rus" };
  test.use({ savedAudio: { tracks: [dub], selectedIndex: 0 } });

  test("из двух одноимённых озвучек звучит та, у которой совпадает язык", async ({ folder, player }) => {
    const file = audioEpisode(folder, "Маяк", [original, { ...dub, lang: "eng" }, dub]);

    await player.playFromShelf(file);
    expect(player.get("current-tracks/audio/title")).toBe("Дубляж");
    expect(player.get("current-tracks/audio/lang")).toBe("rus");
  });

  test("две озвучки с одинаковыми названием и языком не заменяют выбранную настройку", async ({ page, folder, player }) => {
    const file = audioEpisode(folder, "Маяк", [original, dub, { ...dub, title: " ДУБЛЯЖ " }], { defaultAudio: 1 });
    const shelf = await connectShelf(page, player);
    const osd = once(player.events, "osd", { signal: AbortSignal.timeout(5000) });

    await player.playFromShelf(file);
    expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
    expect((await osd)[0]).toBe("Дубляж недоступна в этой серии. Включена озвучка «Оригинал».");
    await shelf.open();
    await page.getByRole("button", { name: "Озвучка: Дубляж" }).click();
    const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
    await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["Дубляж"]);
  });

  test("дорожка без названия не совпадает с выбором по одному лишь языку", async ({ folder, player }) => {
    const file = audioEpisode(folder, "Маяк", [original, { lang: "rus" }], { defaultAudio: 1 });
    const osd = once(player.events, "osd", { signal: AbortSignal.timeout(5000) });

    await player.playFromShelf(file);
    expect(player.get("current-tracks/audio/title")).toBe("Оригинал");
    expect((await osd)[0]).toBe("Дубляж недоступна в этой серии. Включена озвучка «Оригинал».");
  });

  test("OSD различает недоступную и заменяющую одноимённые озвучки по языку", async ({ page, folder, player }) => {
    const english = { ...dub, lang: "eng" };
    const file = audioEpisode(folder, "Маяк", [english, { ...english, title: " ДУБЛЯЖ " }, original]);
    const shelf = await connectShelf(page, player);
    await shelf.open();
    const row = page.getByRole("button", { name: /^Воспроизвести: Маяк/ });
    expect(await player.load(() => row.click())).toBe(file);
    await shelf.open();
    const russian = page.getByRole("button", { name: "Озвучка: Дубляж · Русский" });
    await russian.click();
    await page.getByRole("menuitemradio", { name: original.title }).click();
    await expect.poll(() => player.get("current-tracks/audio/title")).toBe(original.title);
    await page.getByRole("button", { name: `Озвучка: ${original.title}` }).click();

    const [[notice]] = await Promise.all([
      once(player.events, "osd", { signal: AbortSignal.timeout(5000) }),
      page.getByRole("menuitemradio", { name: "Дубляж · Русский" }).click(),
    ]);
    expect(notice).toBe("Дубляж · Русский недоступна в этой серии. Включена озвучка «Дубляж · Английский».");
    expect(player.get("current-tracks/audio/lang")).toBe("eng");
    await expect(russian).toBeVisible();
  });
});

test.describe("эквивалентные коды языка", () => {
  test.use({ savedAudio: { tracks: [{ title: "Дубляж", lang: "ru" }, { title: "Оригинал", lang: "en" }], selectedIndex: 0 } });

  test("ru и rus совпадают при выборе и не дублируются в меню, а английский дубляж остаётся отдельным",
    async ({ page, folder, player }) => {
      const file = audioEpisode(folder, "Маяк", [
        { title: "Оригинал", lang: "eng" }, { title: "Дубляж", lang: "eng" }, { title: " ДУБЛЯЖ ", lang: "rus" },
      ]);
      const shelf = await connectShelf(page, player);
      await shelf.open();
      const row = page.getByRole("button", { name: /^Воспроизвести: Маяк/ });
      expect(await player.load(() => row.click())).toBe(file);
      expect(player.get("current-tracks/audio/lang")).toBe("rus");

      await shelf.open();
      await page.getByRole("button", { name: /^Озвучка: Дубляж/ }).click();
      const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
      await expect(menu.getByRole("menuitemradio")).toHaveText([
        "По умолчанию", "Дубляж · Русский", "Оригинал", "Дубляж · Английский",
      ]);
      await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(["Дубляж · Русский"]);
    });
});

test("читатель и плеер используют metadata.name, когда mpv не отдаёт title", async ({ page, folder, player }) => {
  test.skip(!process.env.POLKA_LIBMPV_RUNNER, "Нужны libmpv IINA и собранный AudioTracks: в mpv 0.37 нет метаданных дорожки.");
  // FFmpeg writes an MP4 track title to its name tag, unlike with MKV.
  const file = audioEpisode(folder, "Маяк", [{ title: "Оригинал" }, { title: "LostFilm" }], { format: "mp4" });
  const shelf = await connectShelf(page, player, {
    runAudioReader: path => execFileAsync(resolve("Polka.iinaplugin/ShelfWindow.app/Contents/MacOS/AudioTracks"), [path]),
  });
  await shelf.open();
  await page.getByRole("button", { name: "Озвучка: по умолчанию" }).click();
  const menu = page.getByRole("menu", { name: "Озвучка коллекции" });
  await menu.getByRole("menuitemradio", { name: "LostFilm" }).click();
  await expect(page.getByRole("button", { name: "Озвучка: LostFilm" })).toBeVisible();

  const reported = once(player.sent, "shelf-audio-tracks", { signal: AbortSignal.timeout(5000) });
  const row = page.getByRole("button", { name: /Маяк/ }).filter({ hasText: "Маяк" });
  expect(await player.load(() => row.click())).toBe(file);
  await reported;
  expect(player.get("current-tracks/audio/title")).toBeNull();
  expect(player.get("current-tracks/audio/metadata/name")).toBe("LostFilm");

  await switchAudio(player, 1);
  expect(player.get("current-tracks/audio/metadata/name")).toBe("Оригинал");
  await shelf.open();
  await expect(page.getByRole("button", { name: "Озвучка: Оригинал" })).toBeVisible();
});

const hash = "a".repeat(40);
const torrentCollection = `polka-torrent://${hash}`;
async function withTorrentStreams(folder, check) {
  const token = "b".repeat(32);
  const files = [
    episode(folder, "1.mkv", "LostFilm", "Оригинал", "2"),
    audioEpisode(folder, "2", [{ title: "Оригинал" }, { title: "LostFilm" }, { title: "Кубик в Кубе" }], { defaultAudio: 1 }),
  ];
  const metadata = join(folder, "data/torrents");
  mkdirSync(metadata, { recursive: true });
  writeFileSync(join(metadata, `${hash}.json`), JSON.stringify({
    hash, name: "Сериал", videos: files.map((_, index) => ({ index, title: String(index + 1), section: "" })),
  }));
  const media = files.map(file => readFileSync(file));
  // TorrentStream supports byte ranges, including when mpv seeks after changing aid.
  const server = createServer((req, res) => {
    const index = [0, 1].find(index => req.url === `/${token}/${index}`);
    if (index === undefined) { res.writeHead(404).end(); return; }
    const bytes = media[index];
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    const start = Number(range?.[1] ?? 0);
    const end = Math.min(Number(range?.[2] || bytes.length - 1), bytes.length - 1);
    if (start > end) { res.writeHead(416, { "Content-Range": `bytes */${bytes.length}` }).end(); return; }
    res.writeHead(range ? 206 : 200, {
      "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Content-Type": "video/x-matroska",
      ...(range && { "Content-Range": `bytes ${start}-${end}/${bytes.length}` }),
    });
    res.end(req.method === "HEAD" ? undefined : bytes.subarray(start, end + 1));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await check(`http://127.0.0.1:${server.address().port}/${token}/`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function withTorrentPlaylist(folder, player, { audioSelection = null, generation = null, beforeNext = () => {} }, check) {
  await withTorrentStreams(folder, async base => {
    const session = "episode-test";
    const displayed = once(player.sent, "shelf-stream-displayed", { signal: AbortSignal.timeout(10000) });
    player.messages.emit("shelf-prepare", { session, hash, path: `${torrentCollection}/0`, title: "1", audioSelection, generation });
    player.messages.emit("shelf-stream", { session, base, position: 0 });
    await displayed;
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    await beforeNext();
    const next = await player.load(() => player.command("set_property", "pause", false)).catch(error => {
      throw new Error(`Торрент не перешёл к следующей серии: ${JSON.stringify({
        path: player.get("path"), position: player.get("time-pos"), paused: player.get("pause"),
        buffering: player.get("paused-for-cache"), playlist: player.get("playlist"),
      })}`, { cause: error });
    });
    expect(next).toBe(`${torrentCollection}/1`);
    await check();
  });
}

test("автопереход плейлиста торрента включает первую озвучку следующей серии", async ({ folder, player }) => {
  await withTorrentPlaylist(folder, player, {}, () => expect(player.get("current-tracks/audio/title")).toBe("Оригинал"));
});

test("при автопереходе с Полки LostFilm звучит и в следующем торрент-потоке", async ({ folder, player }) => {
  await withTorrentPlaylist(folder, player, { audioSelection: { title: "LostFilm", lang: "" } }, () =>
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm"));
});

test("ручной выбор в торрент-потоке передаёт поколение коллекции и переносится при автопереходе", async ({ folder, player }) => {
  const picked = [];
  player.sent.on("shelf-audio-picked", value => picked.push(value));
  await withTorrentPlaylist(folder, player, { generation: 7, async beforeNext() {
    await switchAudio(player, 2);
    expect(player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    expect(picked).toEqual([{
      collection: torrentCollection, path: `${torrentCollection}/0`, generation: 7, track: { title: "Кубик в Кубе", lang: "" }, revision: 1,
    }]);
  } }, () => expect(player.get("current-tracks/audio/id")).toBe(3));
});

test("выбор из окна Полки переключает звук открытого торрент-потока", async ({ page, folder, player }) => {
  await withTorrentStreams(folder, async playbackBase => {
    const shelf = await openPluginWindow(page, {
      nativeChrome: true, dataRoot: folder, playbackBase, player,
      saved: { torrents: [hash], selectedFolder: torrentCollection },
    });
    const row = page.getByRole("button", { name: /^Воспроизвести: 1\b/ });
    await expect(row).toBeVisible();
    await Promise.all([
      once(player.sent, "shelf-stream-displayed", { signal: AbortSignal.timeout(10000) }), row.click(),
    ]);
    const path = `${torrentCollection}/0`;
    expect(player.get("path")).toBe(path);
    expect(player.get("current-tracks/audio/title")).toBe("LostFilm");
    await shelf.reopen();

    const starts = [];
    player.events.on("mpv.start-file", event => starts.push(event));
    await page.getByRole("button", { name: "Озвучка: по умолчанию" }).click();
    await page.getByRole("menuitemradio", { name: "Кубик в Кубе" }).click();
    await expect(page.getByRole("button", { name: "Озвучка: Кубик в Кубе" })).toBeVisible();
    await expect.poll(() => player.get("current-tracks/audio/title")).toBe("Кубик в Кубе");
    expect(player.get("path")).toBe(path);
    expect(player.get("pause")).toBe(true);
    expect(starts).toEqual([]);
  });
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
