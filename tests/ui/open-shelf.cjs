const { resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

async function openShelf(page, state) {
  await page.addInitScript(initial => {
    const receivers = new Map();
    window.commands = [];
    window.deliverState = next => receivers.get("state")({ encoded: encodeURIComponent(JSON.stringify(next)) });
    window.iina = {
      onMessage: (name, receive) => receivers.set(name, receive),
      postMessage(name, data) {
        if (name === "ready") window.deliverState(initial);
        else window.commands.push({ name, data });
      },
    };
  }, state);
  await page.goto(pathToFileURL(resolve("Polka.iinaplugin/ui/index.html")).href);
}

module.exports = { openShelf };
