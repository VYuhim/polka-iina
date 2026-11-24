// Control the subprocess response without delaying the WebView or the player.
function createAudioReadGate() {
  const pending = [];
  let connected = true;
  return {
    get pendingPaths() { return pending.map(({ path }) => path); },
    hold(path) {
      if (!connected) throw new Error("Источник метаданных отключён");
      const { promise, resolve } = Promise.withResolvers();
      pending.push({ path, resolve });
      return promise;
    },
    release() {
      if (!pending.length) throw new Error("Нет ожидающего чтения озвучек");
      pending.shift().resolve();
    },
    disconnect() { connected = false; },
  };
}

module.exports = { createAudioReadGate };
