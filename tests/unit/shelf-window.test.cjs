const test = require("node:test");
const assert = require("node:assert/strict");
const { createShelfWindow } = require("../../Polka.iinaplugin/shelf-window.js");

for (const [failure, description] of [
  ["missing", "исчезнувший файл"],
  ["read", "ошибка чтения существующего файла"],
  ["write", "ошибка записи ответа при обработке прочитанного сообщения"],
]) {
  test(`${description} в нативном mailbox не прерывает обработку следующих сообщений и закрытие`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const launches = [];
    const messages = [];
    const errors = [];
    const files = new Map();
    const writes = [];
    const previousHost = globalThis.iina;
    t.after(() => { globalThis.iina = previousHost; });
    globalThis.iina = {
      standaloneWindow: {},
      console: { error: (message) => errors.push(message) },
      utils: {
        resolvePath: (path) => path,
        exec(_binary, [directory], _cwd, stdout) {
          const { promise, resolve } = Promise.withResolvers();
          launches.push({ directory, stdout, finish: resolve });
          return promise;
        },
      },
      file: {
        exists: (path) => files.has(path),
        read(path) {
          if (failure !== "write" && path === `${launches[0].directory}/out-2`) {
            if (failure === "missing") files.delete(path);
            throw new Error(description);
          }
          return files.get(path);
        },
        delete: (path) => files.delete(path),
        write(path, payload) {
          if (path.startsWith(`${launches[0].directory}/`)) throw new Error(description);
          writes.push({ path, message: JSON.parse(payload) });
        },
      },
    };
    const shelf = createShelfWindow((name) => {
      messages.push(name);
      if (name === "save-torrent-search-source") shelf.postMessage("state", {});
    }, () => {}, __filename, (task) => task());
    shelf.open();
    const { directory, stdout, finish } = launches[0];
    files.set(`${directory}/out-1`, JSON.stringify({ name: "ready" }));
    stdout("up\nout-1\n");
    assert.ok(shelf.isReady());
    const action = failure === "write" ? "save-torrent-search-source" : "paste-magnet";
    files.set(`${directory}/out-2`, JSON.stringify({ name: action }));
    files.set(`${directory}/out-3`, JSON.stringify({ name: "refresh" }));

    stdout("out-2\nout-3\nclosing\nclosed\n");

    assert.deepEqual(messages, [
      "ready", ...(failure === "write" ? [action] : []), "refresh", "window-closing",
    ]);
    assert.equal(shelf.isOpen(), false);
    if (failure === "missing") assert.deepEqual(errors, []);
    else {
      assert.equal(errors.length, 1);
      assert.ok(errors[0].includes(description));
    }
    shelf.open();
    assert.equal(launches.length, 2);
    const reopened = launches[1];
    files.set(`${reopened.directory}/out-1`, JSON.stringify({ name: "ready" }));
    reopened.stdout("up\nout-1\n");
    assert.ok(shelf.isReady());

    finish({ status: 0 });
    await Promise.resolve();
    assert.ok(shelf.isReady());
    shelf.postMessage("state", {});
    assert.deepEqual(writes, [{
      path: `${reopened.directory}/in-1`, message: { kind: "message", name: "state", data: {} },
    }]);
  });
}
