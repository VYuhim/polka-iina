// Appended only to the shared WebView in a disposable IINA installation.
// Reports travel back over the already established window bridge.
(() => {
  const report = audioProbe => window.iina.postMessage("ready", { audioProbe });
  function until(get) {
    return new Promise(resolve => {
      const check = () => {
        const result = get();
        if (result) { observer.disconnect(); resolve(result); }
      };
      const observer = new MutationObserver(check);
      observer.observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
      check();
    });
  }
  function click(button) {
    const { x, y, width, height } = button.getBoundingClientRect();
    if (button.disabled || !button.contains(document.elementFromPoint(x + width / 2, y + height / 2))) {
      throw new Error(`Кнопка недоступна: ${button.textContent.trim()}`);
    }
    button.click();
  }
  const seen = [];
  async function run() {
    const button = document.getElementById("collection-audio");
    const menu = document.getElementById("audio-menu");
    for (const name of ["Северный маршрут", "Тихий океан", "Немое кино"]) {
      if (seen.length) {
        click(button);
        const folder = [...document.querySelectorAll(".sidebar .folder-button")]
          .find(b => b.querySelector(".folder-name").textContent === name);
        click(folder);
      }
      await until(() => document.getElementById("collection-title").textContent === name && button.getClientRects().length);
      const resume = () => document.getElementById("continue-play").getAttribute("aria-label");
      const before = resume();
      report({ phase: "before", name });
      click(button);
      const searching = menu.innerText.includes("Ищем озвучки…");
      const options = await until(() => {
        const rows = [...menu.querySelectorAll('[role="menuitemradio"]')].filter(b => b.getClientRects().length);
        return rows.length && rows;
      });
      seen.push({ name, searching, rows: options.map(b => b.textContent.trim()),
        checked: options.filter(b => b.getAttribute("aria-checked") === "true").map(b => b.textContent.trim()),
        button: button.textContent.trim(), before, after: resume() });
    }
    report({ phase: "done", native: window.iina.nativeChrome === true, seen });
  }
  run().catch(e => report({ phase: "error", error: String(e), seen }));
})();
