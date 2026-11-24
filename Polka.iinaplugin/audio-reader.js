// The long-lived window/download helpers can hold up exec's exit callback in
// IINA 1.5.1. Consume the reader's single JSON line as soon as it is available.
function createAudioReader(modulePath, utils, onMain) {
  const binary = `${modulePath.slice(0, modulePath.lastIndexOf("/"))}/ShelfWindow.app/Contents/MacOS/AudioTracks`;
  return path => new Promise((resolve, reject) => {
    let buffer = "", finished = false;
    function finish(line) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      try {
        const reply = JSON.parse(line);
        if (!Array.isArray(reply.tracks) || !reply.tracks.every(t => typeof t?.title === "string" && typeof t.lang === "string")) {
          throw new Error(reply.error || "Некорректный ответ читателя озвучек.");
        }
        resolve(reply.tracks);
      } catch (error) { reject(error); }
    }
    const deadline = setTimeout(() => finish(""), 20000);
    utils.exec(binary, [path], null, text => onMain(() => {
      if (finished) return;
      buffer += text;
      if (buffer.includes("\n")) finish(buffer);
    })).then(({ stdout }) => onMain(() => finish(stdout || buffer)))
      .catch(() => onMain(() => finish("")));
  });
}

module.exports = { createAudioReader };
