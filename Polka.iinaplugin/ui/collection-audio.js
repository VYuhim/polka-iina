function createCollectionAudioMenu(button, menu, { onOpen, onSelect, onRetry }) {
  const caption = button.querySelector("span");
  const defaultCaption = caption.textContent;
  const status = menu.querySelector(".audio-status");
  const items = menu.querySelector(".audio-items");
  const retry = menu.querySelector("[data-action='audio-retry']");
  const popup = createPopupMenu(menu, action => {
    if (action === "audio-retry") {
      menu.focus({ preventScroll: true });
      onRetry();
    } else onSelect(action === "default" ? null : Number(action));
  }, { fitBelow: true, onOpen });
  const languages = new Intl.DisplayNames("ru", { type: "language" });
  popup.bindTrigger(button);

  function languageLabel(lang) {
    if (!lang || lang === "und") return "";
    let label = lang;
    try { label = languages.of(lang); } catch { /* Keep an unrecognised file tag. */ }
    return label.charAt(0).toLocaleUpperCase("ru") + label.slice(1);
  }

  function trackLabels(tracks) {
    const languagesByTitle = new Map();
    const described = tracks.map(({ title, lang }) => {
      const language = languageLabel(lang);
      if (title) {
        if (!languagesByTitle.has(title)) languagesByTitle.set(title, new Set());
        languagesByTitle.get(title).add(language);
      }
      return { title, language };
    });
    return described.map(({ title, language }, index) => {
      if (!title) return `Озвучка №${index + 1}${language ? ` · ${language}` : ""}`;
      return languagesByTitle.get(title).size > 1 ? `${title} · ${language || "Язык не указан"}` : title;
    });
  }

  function update(audio) {
    const ready = audio?.status === "ready";
    status.hidden = ready;
    const message = audio?.status === "error" ? "Не удалось получить список" : "Ищем озвучки…";
    if (status.textContent !== message) status.textContent = message;
    retry.hidden = audio?.status !== "error";
    if (!retry.hidden && document.activeElement === menu) retry.focus({ preventScroll: true });
    const labels = ready ? ["По умолчанию", ...trackLabels(audio.tracks)] : [];
    const checkedRow = (audio?.selectedIndex ?? -1) + 1;
    const text = checkedRow && labels[checkedRow] ? `Озвучка: ${labels[checkedRow]}` : defaultCaption;
    if (caption.textContent !== text) caption.textContent = text;
    if (items.children.length !== labels.length || labels.some((label, index) => items.children[index].textContent !== label)) {
      items.replaceChildren(...labels.map((label, index) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "episode-menu-item";
        item.setAttribute("role", "menuitemradio");
        item.tabIndex = -1;
        item.dataset.action = index === 0 ? "default" : String(index - 1);
        item.textContent = label;
        return item;
      }));
    }
    for (const [index, item] of Array.from(items.children).entries()) {
      const checked = String(index === checkedRow);
      if (item.getAttribute("aria-checked") !== checked) item.setAttribute("aria-checked", checked);
    }
  }

  return { update, close: popup.close };
}
