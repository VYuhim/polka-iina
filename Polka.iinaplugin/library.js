const PLAYER_LABEL = "video-shelf";
const VIDEO_FORMATS = "3gp asf avi dv f4v flv m2ts m4v mkv mov mp4 mpeg mpg mts mxf ogm ogv qt rm rmvb ts vob webm wmv";
const MEDIA_EXTENSIONS = new RegExp(`\\.(?:${VIDEO_FORMATS.split(" ").join("|")})$`, "iu");
const order = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
const videoOrder = (a, b) => order.compare(a.section, b.section) || order.compare(a.title, b.title);
const MAX_DIRECTORIES = 256;
const MAX_VIDEOS = 3000;
const MAX_DEPTH = 6;

function readPreference(preferences, key, fallback) {
  try {
    return JSON.parse(preferences.get(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePreference(preferences, key, value) {
  preferences.set(key, JSON.stringify(value));
  preferences.sync();
}

function pathKey(path) {
  return path.normalize("NFC");
}

function canAddFolder(path) {
  if (typeof path !== "string" || !path.startsWith("/")) return false;
  const parts = path.slice(1).split("/");
  if (parts.length < 2 || parts.some((part) => !part || part === "." || part === "..")) return false;
  return parts.length > 2 || !["Users", "Volumes"].includes(parts[0]);
}

function readFolders(preferences) {
  const folders = readPreference(preferences, "folders", []);
  return Array.isArray(folders) ? folders.filter(canAddFolder) : [];
}

function fileURLPath(url) {
  if (typeof url !== "string") return null;
  const match = /^file:\/\/(?:localhost)?(\/[^?#]*)$/i.exec(url);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

function isInLibrary(path, folders) {
  if (typeof path !== "string" || !MEDIA_EXTENSIONS.test(path)) return false;
  const key = pathKey(path);
  return folders.some((folder) => key.startsWith(`${pathKey(folder)}/`));
}

function folderName(path) {
  return path.split("/").pop();
}

function scanFolder(file, root) {
  const pending = [{ path: root, section: "", depth: 0 }];
  const videos = [];
  let limited = false;

  for (let index = 0; index < pending.length; index += 1) {
    const { path, section, depth } = pending[index];
    const entries = file.list(path, { includeSubDir: false });
    if (!Array.isArray(entries)) {
      if (depth === 0) return { videos, error: "Не удалось открыть папку. Проверьте путь и доступ IINA к файлам." };
      limited = true;
      continue;
    }

    const visible = entries.filter(({ filename }) =>
      typeof filename === "string" && filename.length > 0 && !filename.startsWith(".") && !filename.includes("/")
    );
    visible.sort((a, b) => order.compare(a.filename, b.filename));
    for (const { filename, isDir } of visible) {
      const absolute = `${path}/${filename}`;
      if (isDir) {
        if (/\.(?:app|bundle|photoslibrary)$/iu.test(filename)) continue;
        if (depth < MAX_DEPTH && pending.length < MAX_DIRECTORIES) {
          const name = section ? `${section}/${filename}` : filename;
          pending.push({ path: absolute, section: name, depth: depth + 1 });
        } else {
          limited = true;
        }
      } else if (MEDIA_EXTENSIONS.test(filename)) {
        if (videos.length === MAX_VIDEOS) {
          limited = true;
          break;
        }
        const id = section ? `${section}/${filename}` : filename;
        videos.push({ id, path: absolute, section, title: filename.replace(MEDIA_EXTENSIONS, "") });
      }
    }
    if (videos.length === MAX_VIDEOS) {
      limited ||= index + 1 < pending.length;
      break;
    }
  }

  videos.sort(videoOrder);
  return { videos, limited };
}

function watchedToEnd(position, duration) {
  return duration > 0 && duration - position <= Math.min(10, Math.max(1, duration * 0.04), duration * 0.2);
}

function continuationIndex(episodes) {
  if (!episodes.length) return -1;
  let latest = -1;
  for (const [index, episode] of episodes.entries()) {
    // Manually marking an unopened video does not make it the last played one.
    const openedAt = episode.progress?.openedAt;
    if (Number.isFinite(openedAt) && (latest === -1 || openedAt > episodes[latest].progress.openedAt)) {
      latest = index;
    }
  }
  if (latest !== -1 && !episodes[latest].progress.watched) return latest;
  const next = episodes.findIndex((episode, index) => index > latest && !episode.progress?.watched);
  if (next !== -1) return next;
  const unfinished = episodes.findIndex((episode) => !episode.progress?.watched);
  return unfinished === -1 ? 0 : unfinished;
}

module.exports = {
  PLAYER_LABEL, VIDEO_FORMATS, canAddFolder, continuationIndex, fileURLPath, folderName, isInLibrary, pathKey,
  readFolders, readPreference, scanFolder, videoOrder, watchedToEnd, writePreference,
};
