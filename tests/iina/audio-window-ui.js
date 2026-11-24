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
  function visibleOptions(menu) {
    return [...menu.querySelectorAll('[role="menuitemradio"]')].filter(b => b.getClientRects().length);
  }
  function waitForOptions(menu) {
    return until(() => {
      const options = visibleOptions(menu);
      return options.length && options;
    });
  }
  function menuSnapshot(options) {
    return {
      rows: options.map(b => b.textContent.trim()),
      checked: options.filter(b => b.getAttribute("aria-checked") === "true").map(b => b.textContent.trim()),
    };
  }
  async function pick(button, menu, name, expectedCaption) {
    const option = visibleOptions(menu).find(b => b.textContent.trim() === name);
    if (!option) throw new Error(`Нет пункта озвучки: ${name}`);
    click(option);
    const caption = await until(() => {
      const text = button.textContent.trim();
      return menu.hidden && text === expectedCaption && text;
    });
    click(button);
    return { button: caption, ...menuSnapshot(await waitForOptions(menu)) };
  }
  const seen = [];
  async function run() {
    const button = document.getElementById("collection-audio");
    const menu = document.getElementById("audio-menu");
    for (const [name, choice] of [["Северный маршрут", "LostFilm"], ["Тихий океан", "Оригинал"], ["Немое кино", null]]) {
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
      const options = await waitForOptions(menu);
      const sample = { name, searching, ...menuSnapshot(options), button: button.textContent.trim(), before };
      seen.push(sample);
      if (choice) {
        report({ phase: "choosing", name, seen });
        sample.chosen = await pick(button, menu, choice, `Озвучка: ${choice}`);
        report({ phase: "resetting", name, seen });
        sample.reset = await pick(button, menu, "По умолчанию", "Озвучка: по умолчанию");
      }
      sample.after = resume();
    }
    report({ phase: "done", native: window.iina.nativeChrome === true, seen });
  }
  run().catch(e => report({ phase: "error", error: String(e), seen }));
})();
