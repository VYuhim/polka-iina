function createCollectionAudioMenu(button, menu, request, onRetry) {
  const status = menu.querySelector(".audio-status");
  const items = menu.querySelector(".audio-items");
  const retry = menu.querySelector("[data-action='audio-retry']");
  const popup = createPopupMenu(menu, (action) => {
    if (action !== "audio-retry") return;
    menu.focus({ preventScroll: true });
    onRetry();
  }, { fitBelow: true, onOpen: request });
  const languages = new Intl.DisplayNames("ru", { type: "language" });
  popup.bindTrigger(button);

  function trackLabel({ title, lang }, index) {
    if (title) return title;
    let language = lang === "und" ? "" : lang;
    if (language) {
      try { language = languages.of(language); } catch { /* Keep an unrecognised file tag. */ }
      language = language.charAt(0).toLocaleUpperCase("ru") + language.slice(1);
    }
    return `Озвучка №${index + 1}${language ? ` · ${language}` : ""}`;
  }

  function update(audio) {
    const ready = audio?.status === "ready";
    status.hidden = ready;
    const message = audio?.status === "error" ? "Не удалось получить список" : "Ищем озвучки…";
    if (status.textContent !== message) status.textContent = message;
    retry.hidden = audio?.status !== "error";
    if (!retry.hidden && document.activeElement === menu) retry.focus({ preventScroll: true });
    const labels = ready ? ["По умолчанию", ...audio.tracks.map(trackLabel)] : [];
    if (items.children.length === labels.length && labels.every((label, i) => items.children[i].textContent === label)) return;
    items.replaceChildren(...labels.map((label, index) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "episode-menu-item";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(index === 0));
      item.tabIndex = -1;
      item.dataset.action = String(index);
      item.textContent = label;
      return item;
    }));
  }

  return { update, close: popup.close };
}
