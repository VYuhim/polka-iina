(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const ui = {
    app: byId("app"),
    addToShelfHeader: byId("add-to-shelf-header"),
    folderCount: byId("folder-count"),
    folderList: byId("folder-list"),
    folderSidebar: byId("folder-sidebar"),
    folderPicker: byId("folder-picker"),
    collectionMenu: byId("collection-menu"),
    pickerIcon: byId("picker-icon"),
    pickerName: byId("picker-name"),
    folderTemplate: byId("folder-template"),
    workspace: byId("workspace-scroll"),
    collectionHeader: byId("collection-header"),
    collectionTitle: byId("collection-title"),
    collectionKind: byId("collection-kind"),
    compactSource: byId("compact-source"),
    collectionSummary: byId("collection-summary"),
    folderActions: byId("folder-actions"),
    retryFolder: byId("retry-folder"),
    error: byId("state-error"),
    errorText: byId("state-error-text"),
    limited: byId("state-limited"),
    notice: byId("notice"),
    noticeText: byId("notice-text"),
    undoBatch: byId("undo-batch"),
    dismissNotice: byId("dismiss-notice"),
    feedbackStatus: byId("feedback-status"),
    startup: byId("torrent-startup"),
    startupTitle: byId("startup-title"),
    startupText: byId("startup-text"),
    cancelStart: byId("cancel-start"),
    diskPause: byId("disk-pause"),
    diskPauseText: byId("disk-pause-text"),
    welcome: byId("welcome"),
    welcomeTitle: byId("welcome-title"),
    welcomeCopy: byId("welcome-copy"),
    welcomeAction: byId("welcome-action"),
    welcomeActionLabel: byId("welcome-action-label"),
    continueTitle: byId("continue-title"),
    continueSection: byId("continue-section"),
    continueTime: byId("continue-time"),
    continueRow: byId("continue-row"),
    continuePlay: byId("continue-play"),
    continuePlayLabel: byId("continue-play-label"),
    episodes: byId("episodes"),
    episodesHeading: byId("episodes-heading"),
    episodeCount: byId("episode-count"),
    episodeList: byId("episode-list"),
    episodeMenu: byId("episode-menu"),
    episodeTemplate: byId("episode-template"),
    search: byId("search"),
    searchStatus: byId("search-status"),
    clearSearch: byId("clear-search"),
    resetSearch: byId("reset-search"),
    noResults: byId("no-results"),
    noVideos: byId("no-videos"),
    noVideosTitle: byId("no-videos-title"),
    noVideosCopy: byId("no-videos-copy"),
    torrentSearchOverlay: byId("torrent-search-overlay"),
    torrentSearchDialog: byId("torrent-search-dialog"),
    torrentQuery: byId("torrent-query"),
    clearTorrentQuery: byId("clear-torrent-query"),
    torrentSearchSource: byId("torrent-search-source"),
    editTorrentSearchSource: byId("edit-torrent-search-source"),
    torrentSearchSourceOverlay: byId("torrent-search-source-overlay"),
    torrentSearchSourceForm: byId("torrent-search-source-form"),
    torrentSearchAddress: byId("torrent-search-address"),
    torrentSearchSourceSaving: byId("torrent-search-source-saving"),
    torrentSearchSourceError: byId("torrent-search-source-error"),
    resetTorrentSearchSource: byId("reset-torrent-search-source"),
    cancelTorrentSearchSource: byId("cancel-torrent-search-source"),
    saveTorrentSearchSource: byId("save-torrent-search-source"),
    torrentSearchStatus: byId("torrent-search-status"),
    torrentSort: byId("torrent-sort"),
    torrentSortTrigger: byId("torrent-sort-trigger"),
    torrentSortLabel: byId("torrent-sort-label"),
    torrentSortMenu: byId("torrent-sort-menu"),
    torrentSearchResults: byId("torrent-search-results"),
    closeTorrentSearch: byId("close-torrent-search"),
    removeOverlay: byId("remove-overlay"),
    removeName: byId("remove-name"),
    removePath: byId("remove-path"),
    cancelRemove: byId("cancel-remove"),
    confirmRemove: byId("confirm-remove"),
  };

  const formatCount = new Intl.NumberFormat("ru-RU");
  const TORRENT_SEARCH_SOURCE_SAVE_TIMEOUT = 5000;
  // The magnet helper can take 100 s; leave another 10 s for bridge delivery.
  const torrentImportWait = 110_000;
  const folderButtons = new Map();
  const addMenu = createPopupMenu(byId("add-menu"), addToShelfAction);
  addMenu.bindTrigger(ui.addToShelfHeader);
  const torrentSortMenu = createPopupMenu(ui.torrentSortMenu, (sort) => {
    setTorrentSearchSort(sort);
    renderTorrentSearchResults();
  }, { restoreFocusOnOutsideClick: true });
  torrentSortMenu.bindTrigger(ui.torrentSortTrigger);
  const collectionMenu = createPopupMenu(ui.collectionMenu, chooseFolder, { alignStart: true });
  collectionMenu.bindTrigger(ui.folderPicker);
  const episodeRows = new Map();
  const episodeMenu = createEpisodeMenu(ui.episodeMenu, (command) => {
    if (command.action === "mark-watched" || command.action === "reset-progress") {
      requestBatch(command.action, { ids: [command.id] });
    } else if (command.action === "delete") {
      openRemove("delete", command.id);
    } else {
      send("episode-action", { ...command, query: ui.search.value });
    }
  });
  const folderMenu = createPopupMenu(byId("folder-menu"), (action) => {
    if (action === "remove") openRemove();
    else if (action === "clear-cache") openRemove("clear-cache");
    else if (action === "refresh") send("refresh");
  });
  folderMenu.bindTrigger(ui.folderActions);
  const audioMenu = createCollectionAudioMenu(byId("collection-audio"), byId("audio-menu"), {
    onOpen: () => {
      if (collection) send("open-audio-menu", { collection: collection.path });
    },
    onSelect: index => {
      if (collection) send("select-audio", { collection: collection.path, index });
    },
    onRetry: () => {
      if (collection) send("audio-retry", { collection: collection.path });
    },
  });
  let bridge;
  let state = null;
  let collection = null;
  let removeTarget = null;
  let torrentSearchReturnFocus = null;
  let pendingTorrentSearchOpen = null;
  const torrentSearchDocumentId = crypto.getRandomValues(new Uint32Array(4)).join("-");
  let torrentSearchContext = null;
  let pendingTorrentSearchSourceSave = null;
  let torrentSearchSourceSaveTimer;
  let torrentSearchTimer;
  let torrentSearchResize;
  let torrentSearchRequest = null;
  let torrentSearchRows = [];
  let torrentSearchSort;
  let pendingTorrentImport = null;
  let welcomeCommand = null;
  let noticeUndo = null;
  let nextRequest = 0;
  let pendingBatch = null;
  let restoredSearchToken = null;
  const picker = createSelectionControls({
    list: ui.episodeList,
    rows: episodeRows,
    focusRow: focusEpisode,
    episodes: () => state?.episodes ?? [],
    redraw: renderEpisodes,
    apply: (action, ids) => requestBatch(action, { ids }),
    busy: () => pendingBatch !== null,
  });

  function send(name, data = {}) {
    try {
      bridge.postMessage(name, data);
      return true;
    } catch {
      showNotice("Не удалось отправить команду в IINA. Попробуйте ещё раз.");
      return false;
    }
  }

  function decode(message) {
    if (!message || typeof message.encoded !== "string") {
      throw new TypeError("Missing encoded payload");
    }
    return decodeURIComponent(message.encoded);
  }

  function showNotice(text, undo = null) {
    if (!text.trim()) return;
    const undoFocused = document.activeElement === ui.undoBatch;
    noticeUndo = undo;
    ui.undoBatch.hidden = !undo;
    if (undo) ui.undoBatch.textContent = undo.action === "reset-progress" ? "Отменить сброс" : "Отменить отметку";
    ui.noticeText.textContent = text;
    ui.notice.hidden = false;
    ui.feedbackStatus.textContent = text;
    if (undoFocused && ui.undoBatch.hidden) ui.dismissNotice.focus({ preventScroll: true });
  }

  function renderStartup(value) {
    const active = typeof value?.title === "string" && typeof value?.text === "string";
    if (active) {
      if (ui.startup.hidden) {
        ui.notice.hidden = true;
        ui.feedbackStatus.textContent = `Открываю ${value.title}`;
      }
      ui.startupTitle.textContent = value.title;
      ui.startupText.textContent = value.fragment ? `${value.text} · Первый фрагмент: ${value.fragment}` : value.text;
    }
    ui.startup.hidden = !active;
  }

  function batchSummary(result) {
    const n = (count) => formatCount.format(count);
    if (result.action === "enqueue") {
      return `Добавлено в очередь: ${n(result.changed)}.`
        + (result.unchanged ? ` Уже скачано или в очереди: ${n(result.unchanged)}.` : "")
        + (result.missing ? ` Больше нет в списке: ${n(result.missing)}.` : "");
    }
    if (result.action === "undo") {
      return result.newer
        ? `Восстановлено: ${n(result.changed)} из ${n(result.changed + result.newer)}. Более новый прогресс сохранён у ${n(result.newer)} видео.`
        : `Восстановлен прежний прогресс у ${n(result.changed)} видео.`;
    }
    const mark = result.action === "mark-watched";
    const summary = mark ? `Отмечено просмотренными: ${n(result.changed)}.` : `Прогресс сброшен у ${n(result.changed)} видео.`;
    const unchanged = mark ? "Уже просмотрено" : "Уже без прогресса";
    return summary + (result.unchanged ? ` ${unchanged}: ${n(result.unchanged)}.` : "")
      + (result.missing ? ` Больше нет в списке: ${n(result.missing)}.` : "");
  }

  function requestBatch(action, data) {
    if (!collection || pendingBatch) return false;
    const command = { ...data, action, request: ++nextRequest, collection: collection.path };
    pendingBatch = command;
    picker.sync();
    if (send("batch-action", command)) return true;
    pendingBatch = null;
    picker.sync();
    return false;
  }

  function focusContent() {
    if (collection) {
      (ui.folderPicker.getClientRects().length ? ui.folderPicker : ui.collectionTitle).focus();
    } else {
      (ui.welcomeAction.hidden ? ui.welcomeTitle : ui.welcomeAction).focus();
    }
  }

  function showWelcome(title, copy, command = null, label = "") {
    welcomeCommand = command;
    ui.welcomeTitle.textContent = title;
    ui.welcomeCopy.textContent = copy;
    ui.welcomeActionLabel.textContent = label;
    ui.welcomeAction.hidden = command === null;
    if (command === "choose-collection") {
      ui.welcomeAction.setAttribute("aria-haspopup", "menu");
      ui.welcomeAction.setAttribute("aria-controls", ui.collectionMenu.id);
      if (!ui.welcomeAction.hasAttribute("aria-expanded")) ui.welcomeAction.setAttribute("aria-expanded", "false");
    } else {
      ui.welcomeAction.removeAttribute("aria-haspopup");
      ui.welcomeAction.removeAttribute("aria-controls");
      ui.welcomeAction.removeAttribute("aria-expanded");
    }
  }

  function showLoadError() {
    showWelcome(
      "Не удалось загрузить Полку",
      "Попробуйте обновить список папок.",
      "refresh",
      "Обновить список",
    );
  }

  function folderName(folder) {
    return folder.name.trim() ? folder.name : "Папка без названия";
  }

  function episodeTitle(episode) {
    return episode.title.trim() ? episode.title : "Видео без названия";
  }

  function displaySection(section) {
    return section.split("/").join(" / ");
  }

  function renderFolders(previous) {
    const folders = state.collections;
    const unchanged = previous && previous.collections.length === folders.length
      && previous.collections.every((folder, index) =>
        folder.path === folders[index].path && folder.name === folders[index].name && folder.torrent === folders[index].torrent);

    if (!unchanged) {
      collectionMenu.close(true);
      const names = new Map();
      for (const folder of folders) {
        const name = folderName(folder);
        names.set(name, (names.get(name) || 0) + 1);
      }

      const { scrollLeft, scrollTop } = ui.folderList;
      const fragment = document.createDocumentFragment();
      const options = document.createDocumentFragment();
      folderButtons.clear();
      for (const folder of folders) {
        const row = ui.folderTemplate.content.firstElementChild.cloneNode(true);
        const button = row.querySelector("button");
        const name = folderName(folder);
        button.dataset.path = folder.path;
        button.title = `${name}\n${folder.path}`;
        row.querySelector(".folder-name").textContent = name;
        if (folder.torrent) {
          button.title = `${name} · Торрент`;
          row.querySelector(".folder-icon use").setAttribute("href", "#icon-torrent");
        }
        if (names.get(name) > 1) {
          const parent = folder.path.split("/").filter(Boolean).slice(0, -1);
          const prefix = parent.length > 2 ? "…/" : "/";
          const pathLabel = row.querySelector(".folder-path");
          pathLabel.textContent = folder.torrent ? `Торрент · ${folder.path.split("/").pop().slice(0, 8)}` : prefix + parent.slice(-2).join("/");
          pathLabel.hidden = false;
        }
        const option = row.cloneNode(true);
        option.setAttribute("role", "none");
        const menuItem = option.querySelector("button");
        menuItem.setAttribute("role", "menuitemradio");
        menuItem.setAttribute("aria-checked", "false");
        menuItem.tabIndex = -1;
        menuItem.dataset.action = folder.path;
        folderButtons.set(folder.path, { button, menuItem });
        fragment.append(row);
        options.append(option);
      }
      ui.folderList.replaceChildren(fragment);
      ui.collectionMenu.replaceChildren(options);
      ui.folderList.hidden = folders.length === 0;
      ui.folderList.scrollLeft = scrollLeft;
      ui.folderList.scrollTop = scrollTop;
      ui.folderCount.textContent = String(folders.length).padStart(2, "0");
      ui.folderCount.hidden = folders.length === 0;
      ui.folderSidebar.hidden = folders.length === 0;
    }

    if (previous && previous.selected !== state.selected) {
      const old = folderButtons.get(previous.selected);
      old?.button.removeAttribute("aria-current");
      old?.menuItem.setAttribute("aria-checked", "false");
    }
    const current = folderButtons.get(state.selected);
    current?.button.setAttribute("aria-current", "true");
    current?.menuItem.setAttribute("aria-checked", "true");
  }

  function formatTime(seconds) {
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = String(Math.floor(whole / 60) % 60).padStart(2, "0");
    const secs = String(whole % 60).padStart(2, "0");
    return `${hours ? `${hours}:` : ""}${minutes}:${secs}`;
  }

  function renderContinuation() {
    const episode = state.episodes[state.continuation];
    ui.continueRow.hidden = !episode;
    if (!episode) return;

    const title = episodeTitle(episode);
    ui.continueTitle.textContent = title;
    ui.continuePlay.title = episode.section ? `${displaySection(episode.section)} / ${title}` : title;
    ui.continueSection.textContent = displaySection(episode.section);
    ui.continueSection.hidden = !episode.section;
    const progress = episode.progress;
    const resume = !progress?.watched && Number.isFinite(progress?.position) && progress.position > 0;
    const action = resume ? "Возобновить" : progress?.watched ? "Смотреть снова"
      : state.episodes.some((item) => item.progress?.watched) ? "Смотреть дальше" : "Смотреть";
    ui.continuePlayLabel.textContent = action;
    ui.continueTime.hidden = !resume;
    ui.continueTime.textContent = resume ? formatTime(progress.position) : "";
    ui.continuePlay.setAttribute("aria-label", `${action}: ${ui.continuePlay.title}${resume ? `, с ${ui.continueTime.textContent}` : ", с начала"}`);
  }

  function renderEpisodeStatus(button, progress) {
    const label = button.querySelector(".episode-status-label");
    const marker = button.querySelector(".watched-icon");
    const bar = button.querySelector(".episode-progress");
    const positionHint = button.querySelector(".episode-position");
    const watched = Boolean(progress?.watched);
    const position = progress?.position;
    const duration = progress?.duration;
    const hasPosition = !watched && Number.isFinite(position) && position > 0;
    const hasDuration = Number.isFinite(duration) && duration > 0;

    button.dataset.status = watched ? "watched" : hasPosition ? "in-progress" : "new";
    label.textContent = hasPosition ? formatTime(position) : watched ? "Просмотрено" : "Не начато";
    label.classList.toggle("visually-hidden", !hasPosition);
    button.querySelector(".episode-status").title = hasPosition
      ? `На отметке ${formatTime(position)}${hasDuration ? ` из ${formatTime(duration)}` : ""}`
      : label.textContent;
    if (hasPosition) label.setAttribute("aria-hidden", "true");
    else label.removeAttribute("aria-hidden");
    marker.toggleAttribute("hidden", !watched);
    bar.hidden = !hasPosition || !hasDuration;
    if (!bar.hidden) bar.value = Math.min(100, position / duration * 100);

    positionHint.hidden = !hasPosition;
    if (hasPosition) {
      positionHint.textContent = `На отметке ${formatTime(position)}${hasDuration ? ` из ${formatTime(duration)}` : ""}`;
    }
  }

  function appendEpisodeGroup(fragment, section, index, showHeading) {
    const group = document.createElement("div");
    group.className = "episode-group";
    const list = document.createElement("ol");
    list.className = "episode-list";
    list.setAttribute("role", "list");
    if (showHeading) {
      const heading = document.createElement("h3");
      heading.className = "group-title";
      heading.id = `section-${index}`;
      heading.dir = "auto";
      heading.textContent = section ? displaySection(section) : "В корне папки";
      picker.prepareHeading(heading, section);
      list.setAttribute("aria-labelledby", heading.id);
      group.append(heading);
    }
    group.append(list);
    fragment.append(group);
    return list;
  }

  function searchText(text) {
    return text.normalize("NFC").toLocaleLowerCase("ru").replace(/ё/g, "е");
  }

  function renderEpisodes() {
    episodeMenu.close(true);
    const value = ui.search.value.trim();
    const query = searchText(value);
    const words = query ? query.split(/\s+/) : [];
    const episodes = state.episodes;
    // A season's name should not also match the same episode number in other seasons.
    const matchingSections = new Set();
    if (query) {
      for (const section of new Set(episodes.map((episode) => episode.section))) {
        const path = searchText(section);
        if (path === query || path.split("/").includes(query)) matchingSections.add(section);
      }
    }
    const hasSections = episodes.some((episode) => episode.section);
    const fragment = document.createDocumentFragment();
    episodeRows.clear();
    let lastSection;
    let list;
    let shown = 0;

    episodes.forEach((episode, index) => {
      const title = episodeTitle(episode);
      if (matchingSections.size) {
        if (!matchingSections.has(episode.section)) return;
      } else if (words.length) {
        const text = searchText(`${title} ${episode.section}`);
        if (!words.every((word) => text.includes(word))) return;
      }
      if (lastSection !== episode.section) {
        list = appendEpisodeGroup(fragment, episode.section, index, hasSections);
        lastSection = episode.section;
      }
      const row = ui.episodeTemplate.content.firstElementChild.cloneNode(true);
      const button = picker.active ? makeEpisodeChoice(row, title, index) : row.querySelector(".episode-button");
      row.dataset.index = String(index);
      row.dataset.id = episode.id;
      button.title = title;
      row.querySelector(".episode-number").textContent = String(index + 1).padStart(2, "0");
      row.querySelector(".episode-title").textContent = title;
      row.querySelector(".episode-actions").setAttribute("aria-label", `Действия с видео: ${title}`);
      renderEpisodeStatus(button, episode.progress);
      downloadStatus(row, episode.download);
      episodeRows.set(episode.id, row);
      list.append(row);
      shown += 1;
    });

    const total = formatCount.format(episodes.length);
    const visible = formatCount.format(shown);
    ui.episodeList.replaceChildren(fragment);
    ui.noResults.hidden = shown !== 0;
    ui.clearSearch.hidden = !ui.search.value;
    ui.app.classList.toggle("filtering", words.length > 0);
    ui.episodesHeading.textContent = words.length ? "Найдено" : "Все видео";
    ui.episodeCount.textContent = words.length ? `${visible} из ${total}` : total;
    ui.episodeCount.hidden = false;
    ui.searchStatus.textContent = words.length ? `Найдено: ${visible} из ${total}.` : "";
    picker.listChanged(words.length > 0, state.limited);
  }

  const speedNumber = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
  function transferDetails(d) {
    if (!(d.rate > 0)) return ["", d.timed ? "жду данные" : "считаю…"];
    const speed = d.rate >= 1048576 ? `${speedNumber.format(d.rate / 1048576)} МиБ/с`
      : d.rate >= 1024 ? `${speedNumber.format(d.rate / 1024)} КиБ/с` : `${d.rate} Б/с`;
    if (!d.timed) return [speed, "считаю…"];
    const seconds = Math.max(1, Math.ceil((d.size - d.have) / d.rate));
    const minutes = Math.ceil(seconds / 60);
    const eta = seconds < 60 ? `${seconds} с` : minutes < 60 ? `${minutes} мин`
      : minutes < 1440 ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин` : `${Math.ceil(minutes / 1440)} дн.`;
    return [speed, `≈ ${eta}`];
  }
  function downloadStatus(row, d) {
    const el = row.querySelector(".download-state");
    if (!d && el.hidden) return;
    const pct = d?.size ? Math.min(99, Math.floor(d.have * 100 / d.size)) : 0;
    let label = "", rate = "", eta = "";
    if (d?.state === "complete") label = "Скачано";
    else if (d?.state === "missing") label = "Файл перемещён";
    else if (d?.state === "error") label = "Ошибка загрузки";
    else if (state.diskPaused && (d?.order || d?.state === "playing")) label = `Мало места · ${pct}%`;
    else if (d?.state === "waiting") label = `Жду раздающих · ${pct}%`;
    else if (d?.state === "loading" || d?.state === "playing") {
      label = `↓ ${pct}%`;
      [rate, eta] = transferDetails(d);
    } else if (d?.order) label = `В очереди · ${pct}%`;
    else if (d?.have) label = `На диске: ${pct}%`;
    el.querySelector(".download-label").textContent = label;
    el.querySelector(".download-rate").textContent = rate ? ` · ${rate}` : "";
    el.querySelector(".download-eta").textContent = eta ? ` · ${eta}` : "";
    el.dataset.state = d?.state ?? "";
    el.title = [el.textContent, d?.reason || (d?.need ? `Для полной загрузки освободите ещё ${spaceAmount(d.need)} ГиБ` : "")].filter(Boolean).join("\n");
    el.hidden = !label;
  }

  function spaceAmount(bytes) {
    return (bytes / 1073741824).toLocaleString("ru", { maximumFractionDigits: 2 });
  }

  const transferFields = ["state", "order", "size", "have", "rate", "timed", "need", "reason"];

  function updateEpisodes(previous) {
    const episodes = state.episodes;
    const oldEpisodes = previous?.episodes;
    const sameList = previous?.selected === state.selected && oldEpisodes?.length === episodes.length
      && oldEpisodes.every((episode, index) =>
        episode.id === episodes[index].id && episode.title === episodes[index].title
        && episode.section === episodes[index].section);

    if (!sameList) {
      renderEpisodes();
      return;
    }
    episodeMenu.update(episodes);
    for (const row of episodeRows.values()) {
      const index = Number(row.dataset.index);
      const before = oldEpisodes[index].progress;
      const after = episodes[index].progress;
      // A live snapshot can arrive every second; only touch the few active transfers.
      const download = episodes[index].download;
      const oldDownload = oldEpisodes[index].download;
      if (download !== oldDownload && (previous.diskPaused !== state.diskPaused ||
          transferFields.some((key) => oldDownload?.[key] !== download?.[key]))) {
        downloadStatus(row, download);
      }
      if (Boolean(before) !== Boolean(after) || before?.watched !== after?.watched
        || before?.position !== after?.position || before?.duration !== after?.duration) {
        renderEpisodeStatus(row.querySelector(".episode-button"), after);
      }
    }
    picker.sync();
  }

  function renderWorkspace(previous) {
    const error = typeof state.error === "string" ? state.error : "";
    ui.errorText.textContent = error;
    ui.error.hidden = !error || !state.episodes.length;
    ui.limited.hidden = !state.limited;
    if (error && error !== previous?.error) ui.feedbackStatus.textContent = error;
    if (state.limited && !previous?.limited && !error) {
      ui.feedbackStatus.textContent = ui.limited.textContent.trim();
    }

    ui.collectionHeader.hidden = !collection;
    const pauseWasHidden = ui.diskPause.hidden;
    ui.diskPause.hidden = !(collection?.torrent && state.diskPaused);
    if (!ui.diskPause.hidden) {
      const need = state.episodes.reduce((max, e) => Math.max(max, e.download?.need || 0), 0);
      const detail = (need ? `Освободите ещё ${spaceAmount(need)} ГиБ.` : "Проверьте свободное место.") + " Резерв на диске — 2 ГиБ.";
      if (ui.diskPauseText.textContent !== detail) ui.diskPauseText.textContent = detail;
      if (pauseWasHidden) ui.feedbackStatus.textContent = `Загрузка на паузе. ${detail} Затем нажмите «Продолжить загрузки».`;
    }
    byId("find-shortcut").disabled = !state.episodes.length;
    ui.welcome.hidden = Boolean(collection);
    if (!collection) {
      ui.continueRow.hidden = true;
      ui.episodes.hidden = true;
      ui.noVideos.hidden = true;
      episodeRows.clear();
      ui.episodeList.replaceChildren();
      if (state.collections.length) {
        showWelcome("Выберите коллекцию", "Откройте коллекцию на Полке, чтобы увидеть видео и прогресс.",
          "choose-collection", "Выбрать коллекцию");
      } else {
        showWelcome(
          "Полка пока пуста",
          "Добавьте папку с видео, файл .torrent или magnet-ссылку.",
          "add-to-shelf",
          "Добавить на полку",
        );
      }
      return;
    }

    const title = folderName(collection);
    ui.collectionTitle.textContent = title;
    ui.collectionTitle.title = title;
    ui.collectionKind.textContent = collection.torrent ? "Торрент" : "Папка с видео";
    ui.compactSource.hidden = !collection.torrent;
    ui.pickerIcon.setAttribute("href", collection.torrent ? "#icon-torrent" : "#icon-folder");
    ui.pickerName.textContent = title;
    ui.folderPicker.setAttribute("aria-label", `Выбрать коллекцию: ${title}`);
    const episodes = state.episodes;
    const watched = episodes.filter((episode) => episode.progress?.watched).length;
    ui.collectionSummary.textContent = `${formatCount.format(episodes.length)} видео`
      + (watched ? ` · просмотрено: ${formatCount.format(watched)}` : "");

    renderContinuation();
    ui.episodes.hidden = episodes.length === 0;
    ui.noVideos.hidden = episodes.length !== 0;
    if (episodes.length) {
      updateEpisodes(previous);
    } else {
      episodeRows.clear();
      ui.episodeList.replaceChildren();
      ui.searchStatus.textContent = "";
      ui.noVideosTitle.textContent = error ? "Список видео недоступен" : "В этой папке нет видео";
      ui.noVideosCopy.textContent = error
        ? error
        : "После добавления файлов в папку обновите список.";
    }
  }

  function receiveState(message) {
    let next;
    try {
      next = JSON.parse(decode(message));
      if (!next || !Array.isArray(next.collections) || !Array.isArray(next.episodes)
        || !(next.selected === null || typeof next.selected === "string")
        || !Number.isInteger(next.continuation)
        || next.collections.some((folder) =>
          !folder || typeof folder.path !== "string" || typeof folder.name !== "string")
        || next.episodes.some((episode) =>
          !episode || typeof episode.id !== "string" || typeof episode.title !== "string"
          || typeof episode.section !== "string")) {
        throw new TypeError("Invalid shelf state");
      }
    } catch {
      showNotice("Не удалось прочитать данные Полки.");
      if (!state) showLoadError();
      return;
    }

    const previous = state;
    const active = document.activeElement;
    const activeEpisode = active?.closest(".episode-row")?.dataset.id;
    const oldPath = collection?.path;
    state = next;
    updateTorrentSearchSource(next.torrentSearch);
    if (next.appearance === "light" || next.appearance === "dark") {
      document.documentElement.dataset.appearance = next.appearance;
    }
    collection = state.collections.find((folder) => folder.path === state.selected) || null;
    renderStartup(state.startup);
    byId("folder-menu").querySelector("[data-action='clear-cache']").hidden = !collection?.torrent;
    const selectionChanged = oldPath !== collection?.path;
    if (selectionChanged) {
      audioMenu.close(true);
      collectionMenu.close(true);
      folderMenu.close(true);
      episodeMenu.close(true);
      ui.search.value = "";
      ui.app.classList.remove("filtering");
      pendingBatch = null;
      noticeUndo = null;
      ui.notice.hidden = true;
    }
    if (selectionChanged || !state.episodes.length) picker.clear();

    // The stock window may recreate its WebView after a snapshot was already sent.
    // Apply the returned view once per document, without overwriting subsequent typing.
    const search = state.restoreSearch;
    const restoring = collection && Number.isSafeInteger(search?.token) && search.token !== restoredSearchToken
      && typeof search.query === "string";
    if (restoring) {
      ui.search.value = search.query;
      restoredSearchToken = search.token;
    }
    renderFolders(previous);
    audioMenu.update(next.audio);
    renderWorkspace(selectionChanged || restoring ? null : previous);
    if (restoring && !ui.episodes.hidden) ui.search.focus({ preventScroll: true });

    if (selectionChanged) {
      ui.workspace.scrollTop = 0;
      folderButtons.get(state.selected)?.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    if (pendingTorrentImport?.collection && pendingTorrentImport.collection === state.selected
      && isPendingTorrentImport(pendingTorrentImport.attempt)) {
      closeTorrentSearch({ focusCollection: true });
    } else if (removeTarget && !folderButtons.has(removeTarget.path)) {
      closeRemove();
    } else if (selectionChanged && active === ui.folderActions) {
      focusContent();
    } else if (active && active !== document.body && (!active.isConnected || active.closest("[hidden]"))) {
      if (active.classList.contains("folder-button")) {
        const button = folderButtons.get(active.dataset.path)?.button || folderButtons.get(state.selected)?.button;
        if (button) button.focus();
        else focusContent();
      } else if (!selectionChanged && episodeRows.has(activeEpisode)) {
        const selector = picker.active ? ".episode-check"
          : active.classList.contains("episode-actions") ? ".episode-actions" : ".episode-button";
        episodeRows.get(activeEpisode).querySelector(selector).focus({ preventScroll: true });
      } else {
        focusContent();
      }
    }

    const result = state.batchResult;
    if (pendingBatch && result?.collection === collection?.path && result?.request === pendingBatch.request) {
      pendingBatch = null;
      if (!result.error && result.action !== "undo") picker.leave();
      else picker.sync();
      showNotice(result.error || batchSummary(result), result.undo ?? null);
    }
  }

  function play(index) {
    if (picker.active) return;
    const episode = state?.episodes[index];
    if (collection && episode) send("episode-action", { collection: collection.path, id: episode.id, action: "play", query: ui.search.value });
  }

  function focusEpisode(row) {
    row.querySelector(picker.active ? ".episode-check" : ".episode-button").focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  }

  function openEpisodeMenu(row, { point, fromTrigger = false, toggle = false } = {}) {
    const episode = state?.episodes[Number(row?.dataset.index)];
    if (!collection || !episode) return;
    const anchor = row.querySelector(".episode-actions");
    ui.episodeMenu.querySelector("[data-action='enqueue']").textContent=state.episodes.length===1?"Загрузить фильм":"Загрузить серию";
    ui.episodeMenu.querySelector("[data-action='resume']").hidden=!collection.torrent || !state.diskPaused;
    episodeMenu.open({
      anchor,
      focusTarget: fromTrigger ? anchor : row.querySelector(".episode-button"),
      collection: collection.path,
      episode,
      title: episodeTitle(episode),
      point,
      toggle,
    });
  }

  function clearSearch() {
    ui.search.focus();
    ui.search.value = "";
    renderEpisodes();
  }

  function addToShelfAction(action) {
    if (!canAddCollection()) return;
    if (action !== "open-torrent-search") {
      send(action);
      return;
    }

    // The bridge may answer during postMessage; reserve the request first.
    const request = ++nextRequest;
    pendingTorrentSearchOpen = request;
    if (!send(action, { request }) && pendingTorrentSearchOpen === request) {
      pendingTorrentSearchOpen = null;
    }
  }

  function openTorrentSearch(message) {
    if (!bridge.nativeChrome && (pendingTorrentSearchOpen === null || pendingTorrentSearchOpen !== message?.request)) return;
    pendingTorrentSearchOpen = null;
    if (!removeTarget && ui.torrentSearchOverlay.hidden) {
      addMenu.close(true);
      torrentSearchReturnFocus = document.activeElement;
      ui.torrentQuery.value = "";
      ui.torrentSearchOverlay.hidden = false;
      setTorrentSearchSort("sid");
      updateTorrentSearch();
      ui.torrentQuery.focus();
      ui.app.setAttribute("inert", "");
      ui.app.setAttribute("aria-hidden", "true");
    }
    reportTorrentSearchVisibility();
  }

  function closeTorrentSearch({ focusCollection = false } = {}) {
    pendingTorrentSearchOpen = null;
    if (ui.torrentSearchOverlay.hidden) return;
    setPendingTorrentImport(null);
    ui.app.removeAttribute("inert");
    ui.app.removeAttribute("aria-hidden");
    ui.torrentSearchOverlay.hidden = true;
    closeTorrentSearchSourceEditor();
    ui.torrentQuery.value = "";
    updateTorrentSearch();
    if (!focusCollection && torrentSearchReturnFocus !== document.body && torrentSearchReturnFocus?.getClientRects().length) {
      torrentSearchReturnFocus.focus({ preventScroll: true });
    } else focusContent();
    torrentSearchReturnFocus = null;
    reportTorrentSearchVisibility();
  }

  function dismissTorrentSearch() {
    if (!pendingTorrentImport) closeTorrentSearch();
  }

  function reportTorrentSearchVisibility() {
    if (bridge.nativeChrome) send("torrent-search-visibility", { visible: !ui.torrentSearchOverlay.hidden });
  }

  function updateTorrentSearchSource(context) {
    // A snapshot queued before this document's ready can still reach this WebView.
    if (context?.documentId !== torrentSearchDocumentId) return;
    const { source, windowSession, generation } = context;
    if (!Number.isSafeInteger(windowSession) || !Number.isSafeInteger(generation)) return;
    const previous = torrentSearchContext;
    // A snapshot can arrive after a newer confirmation, even when the address has been restored.
    if (previous && (windowSession < previous.windowSession
      || (windowSession === previous.windowSession && generation <= previous.generation))) return;
    torrentSearchContext = { ...context, defaultSource: context.defaultSource ?? previous?.defaultSource };
    ui.torrentSearchSource.textContent = source ? `Источник: ${source}` : "";
    ui.editTorrentSearchSource.disabled = !source;
    if (!ui.torrentSearchOverlay.hidden) updateTorrentSearch();
  }

  function showTorrentSearchSourceError(error) {
    ui.torrentSearchAddress.setAttribute("aria-invalid", String(error === "invalid-address"));
    const messages = {
      "invalid-address": "Введите HTTPS-адрес сервера, например https://jac.red.",
      "save-failed": "Не удалось сохранить адрес. Попробуйте ещё раз.",
      "timeout": "Подтверждение сохранения не пришло. Сверьте источник или попробуйте ещё раз.",
    };
    ui.torrentSearchSourceError.textContent = messages[error] ?? "";
  }

  function setTorrentSearchSourceSave(request) {
    clearTimeout(torrentSearchSourceSaveTimer);
    pendingTorrentSearchSourceSave = request;
    const saving = request !== null;
    ui.torrentSearchAddress.readOnly = saving;
    ui.resetTorrentSearchSource.disabled = saving;
    ui.cancelTorrentSearchSource.disabled = saving;
    ui.saveTorrentSearchSource.disabled = saving;
    ui.torrentSearchSourceSaving.textContent = saving ? "Сохраняем адрес…" : "";
  }

  function showTorrentSearchSourceSaveFailure(error) {
    setTorrentSearchSourceSave(null);
    showTorrentSearchSourceError(error);
    ui.torrentSearchAddress.focus();
  }

  function openTorrentSearchSourceEditor() {
    ui.torrentSearchAddress.value = torrentSearchContext.source;
    showTorrentSearchSourceError();
    ui.torrentSearchSourceOverlay.hidden = false;
    ui.torrentSearchAddress.focus();
    ui.torrentSearchOverlay.setAttribute("inert", "");
    ui.torrentSearchOverlay.setAttribute("aria-hidden", "true");
  }

  function closeTorrentSearchSourceEditor() {
    if (ui.torrentSearchSourceOverlay.hidden) return;
    setTorrentSearchSourceSave(null);
    ui.torrentSearchSourceOverlay.hidden = true;
    ui.torrentSearchOverlay.removeAttribute("inert");
    ui.torrentSearchOverlay.removeAttribute("aria-hidden");
    if (!ui.torrentSearchOverlay.hidden) ui.editTorrentSearchSource.focus();
  }

  function cancelTorrentSearchSourceEdit() {
    if (pendingTorrentSearchSourceSave === null) closeTorrentSearchSourceEditor();
  }

  function saveTorrentSearchSource(event) {
    event.preventDefault();
    if (pendingTorrentSearchSourceSave !== null) return;
    const { windowSession, documentId } = torrentSearchContext;
    const request = ++nextRequest;
    showTorrentSearchSourceError();
    ui.torrentSearchAddress.focus();
    setTorrentSearchSourceSave(request);
    // A reply can be lost even after the global module has written the setting.
    torrentSearchSourceSaveTimer = setTimeout(() => {
      showTorrentSearchSourceSaveFailure("timeout");
      send("request-torrent-search-state");
    }, TORRENT_SEARCH_SOURCE_SAVE_TIMEOUT);
    if (!send("save-torrent-search-source", { request, windowSession, documentId, address: ui.torrentSearchAddress.value })) {
      showTorrentSearchSourceSaveFailure("save-failed");
    }
  }

  function receiveTorrentSearchSourceSaved(message) {
    const { request, windowSession, source, generation, error } = JSON.parse(decode(message));
    if (request !== pendingTorrentSearchSourceSave || windowSession !== torrentSearchContext?.windowSession) return;
    if (error) {
      showTorrentSearchSourceSaveFailure(error);
      return;
    }
    if (typeof source !== "string" || !source || !Number.isSafeInteger(generation)) return;
    updateTorrentSearchSource({ ...torrentSearchContext, source, generation });
    closeTorrentSearchSourceEditor();
  }

  function showTorrentSearchStatus(text, kind) {
    ui.torrentSearchStatus.classList.toggle("visually-hidden", kind === "announcement");
    ui.torrentSearchStatus.toggleAttribute("data-error", kind === "error");
    ui.torrentSearchStatus.toggleAttribute("data-importing", kind === "importing");
    ui.torrentSearchStatus.textContent = text;
  }

  function resizeTorrentSearch(update) {
    const dialog = ui.torrentSearchDialog;
    const from = dialog.offsetHeight;
    torrentSearchResize?.cancel();
    update();
    const to = dialog.offsetHeight;
    if (from && to && from !== to && matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      torrentSearchResize = dialog.animate(
        [{ height: `${from}px` }, { height: `${to}px` }],
        { duration: 200, easing: "cubic-bezier(.2,.7,.25,1)" },
      );
    }
  }

  function updateTorrentSearch() {
    if (pendingTorrentImport) return;
    clearTimeout(torrentSearchTimer);
    torrentSearchRequest = null;
    ui.clearTorrentQuery.hidden = !ui.torrentQuery.value;

    const query = ui.torrentQuery.value.trim();
    const { source, windowSession } = torrentSearchContext ?? {};
    const canSearch = !ui.torrentSearchOverlay.hidden && query && source && Number.isSafeInteger(windowSession);
    // Hide stale actions immediately, but keep the field in place while the next query is pending.
    const previousHeight = ui.torrentSearchDialog.offsetHeight;
    resizeTorrentSearch(() => {
      if (!canSearch) ui.torrentSearchDialog.style.removeProperty("--pending-height");
      else if (torrentSearchRows.length) ui.torrentSearchDialog.style.setProperty("--pending-height", `${previousHeight}px`);
      torrentSearchRows = [];
      renderTorrentSearchResults();
      showTorrentSearchStatus("");
    });
    if (!canSearch) return;
    const request = ++nextRequest;
    torrentSearchRequest = request;
    torrentSearchTimer = setTimeout(() => {
      resizeTorrentSearch(() => showTorrentSearchStatus("Ищем раздачи…"));
      if (!send("search-torrents", { request, windowSession, query, source })) {
        resizeTorrentSearch(() => {
          ui.torrentSearchDialog.style.removeProperty("--pending-height");
          showTorrentSearchStatus("Не удалось выполнить поиск.", "error");
        });
      }
    }, 500);
  }

  function receiveTorrentSearchResult(message) {
    const { request, windowSession, source, torrents, error } = JSON.parse(decode(message));
    if (pendingTorrentImport || ui.torrentSearchOverlay.hidden || request !== torrentSearchRequest
      || windowSession !== torrentSearchContext?.windowSession || source !== torrentSearchContext?.source) return;
    torrentSearchRequest = null;

    resizeTorrentSearch(() => {
      ui.torrentSearchDialog.style.removeProperty("--pending-height");
      if (error) {
        showTorrentSearchStatus(error === "rate-limit"
          ? "Сервер ограничил число запросов. Попробуйте позже."
          : "Не удалось выполнить поиск. Попробуйте позже.", "error");
        return;
      }
      torrentSearchRows = torrents;
      renderTorrentSearchResults();
      if (torrentSearchRows.length) {
        showTorrentSearchStatus(`Найдено раздач: ${formatCount.format(torrentSearchRows.length)}`, "announcement");
      } else {
        showTorrentSearchStatus("Раздачи не найдены.");
      }
    });
  }

  function setPendingTorrentImport(attempt) {
    clearTimeout(pendingTorrentImport?.timer);
    pendingTorrentImport = attempt;
    ui.torrentSearchDialog.disabled = attempt !== null;
    if (attempt) ui.torrentSearchStatus.tabIndex = -1;
    else ui.torrentSearchStatus.removeAttribute("tabindex");
  }

  async function importSearchTorrent(uri, button) {
    const { windowSession, documentId } = torrentSearchContext ?? {};
    if (pendingTorrentImport || ui.torrentSearchOverlay.hidden || !Number.isSafeInteger(windowSession)) return;
    const request = ++nextRequest;
    const deadline = Date.now() + torrentImportWait;
    const attempt = { request, windowSession, documentId, deadline };
    torrentSortMenu.close();
    const timer = setTimeout(() => {
      failTorrentSearchImport(pendingTorrentImport.collection
        ? "Раздача добавлена, но подтверждение выбора коллекции не пришло."
        : "Результат добавления неизвестен. Проверьте коллекции на Полке.");
    }, torrentImportWait);
    setPendingTorrentImport({ attempt, button, timer, accepted: false });
    showTorrentSearchStatus("Отправляем запрос на добавление…");
    ui.torrentSearchStatus.focus({ preventScroll: true });
    try {
      await bridge.postMessage("import-search-torrent", { ...attempt, uri });
    } catch {
      failTorrentSearchImportTransport(attempt);
    }
  }

  function isPendingTorrentImport({ request, windowSession, documentId }) {
    const attempt = pendingTorrentImport?.attempt;
    return attempt && request === attempt.request && windowSession === attempt.windowSession
      && windowSession === torrentSearchContext?.windowSession && documentId === torrentSearchDocumentId
      && Date.now() < attempt.deadline;
  }

  function failTorrentSearchImportTransport(attempt) {
    if (isPendingTorrentImport(attempt) && !pendingTorrentImport.accepted) {
      failTorrentSearchImport("Не удалось передать запрос на добавление в IINA. Попробуйте ещё раз.");
    }
  }

  function acceptTorrentSearchImport(message) {
    if (!isPendingTorrentImport(JSON.parse(decode(message)))) return;
    pendingTorrentImport.accepted = true;
    showTorrentSearchStatus("Получаем метаданные раздачи…", "importing");
  }

  function failTorrentSearchImport(error) {
    const { button } = pendingTorrentImport;
    setPendingTorrentImport(null);
    showTorrentSearchStatus(error, "error");
    button.focus({ preventScroll: true });
  }

  function receiveTorrentSearchImportResult(message) {
    const result = JSON.parse(decode(message));
    if (!isPendingTorrentImport(result)) return;
    const { collection, error } = result;
    if (error) {
      failTorrentSearchImport(error);
    } else if (collection && !pendingTorrentImport.collection) {
      if (state?.selected === collection) {
        closeTorrentSearch({ focusCollection: true });
        return;
      }
      pendingTorrentImport.collection = collection;
      if (!send("select", { path: collection, searchAttempt: pendingTorrentImport.attempt })) {
        failTorrentSearchImport("Раздача добавлена, но не удалось открыть коллекцию.");
      }
    }
  }

  function formatTorrentSize(bytes) {
    if (bytes === null) return "Размер неизвестен";
    const units = ["Б", "КиБ", "МиБ", "ГиБ", "ТиБ"];
    let unit = 0;
    while (bytes >= 1024 && unit < units.length - 1) {
      bytes /= 1024;
      unit++;
    }
    return `${bytes.toLocaleString("ru", { maximumFractionDigits: 2 })} ${units[unit]}`;
  }

  function setTorrentSearchSort(sort) {
    torrentSearchSort = sort;
    for (const option of ui.torrentSortMenu.querySelectorAll("[data-action]")) {
      const selected = option.dataset.action === sort;
      option.setAttribute("aria-checked", String(selected));
      if (selected) ui.torrentSortLabel.textContent = option.textContent;
    }
  }

  function torrentSortValue(torrent) {
    const value = torrent[torrentSearchSort];
    if (typeof value !== "string") return value ?? -Infinity;

    // JacRed sends ISO timestamps with up to seven fractional digits.
    const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,7}))?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
    if (!parts) return -Infinity;
    const [, wholeSecond, fraction = "", zone = "Z"] = parts;
    const milliseconds = Date.parse(`${wholeSecond}${zone}`);
    if (Number.isNaN(milliseconds)) return -Infinity;
    // Compare integer 100 ns ticks without rounding at current epoch values.
    return BigInt(milliseconds) * 10_000n + BigInt(fraction.padEnd(7, "0"));
  }

  function renderTorrentSearchResults() {
    const hasRows = torrentSearchRows.length > 0;
    if (!hasRows) {
      if (!ui.torrentSearchOverlay.hidden && ui.torrentSort.contains(document.activeElement)) ui.torrentQuery.focus();
      torrentSortMenu.close();
    }
    ui.torrentSort.hidden = !hasRows;

    const rows = document.createDocumentFragment();
    const sorted = torrentSearchRows.map((torrent) => ({ torrent, order: torrentSortValue(torrent) }));
    sorted.sort((a, b) => {
      if (a.order === b.order) return 0;
      return a.order > b.order ? -1 : 1;
    });
    for (const { torrent } of sorted) {
      const { title, size, sid, tracker } = torrent;
      const row = document.createElement("li");
      row.className = "torrent-search-result";
      const name = document.createElement("strong");
      name.dir = "auto";
      name.textContent = title;
      const details = document.createElement("p");
      const seeds = sid === null ? "—" : formatCount.format(sid);
      details.textContent = `${formatTorrentSize(size)} · Раздающих: ${seeds} · ${tracker ?? "Трекер не указан"}`;
      const description = document.createElement("div");
      description.append(name, details);
      const add = document.createElement("button");
      add.type = "button";
      add.className = "button tool-button";
      add.textContent = "Добавить";
      add.setAttribute("aria-label", `Добавить: ${title} · ${details.textContent}`);
      add.addEventListener("click", () => importSearchTorrent(torrent.magnet, add));
      row.append(description, add);
      rows.append(row);
    }
    ui.torrentSearchResults.replaceChildren(rows);
    ui.torrentSearchResults.scrollTop = 0;
    ui.torrentSearchResults.hidden = !hasRows;
  }

  function openRemove(op="remove", id) {
    if (!collection || removeTarget) return;
    removeTarget = { ...collection, op, id };
    byId("remove-title").textContent = collection.torrent ? "Убрать торрент с Полки?" : "Убрать папку с Полки?";
    const resetWarning = "Настройки озвучки и прогресс просмотра будут удалены.";
    byId("remove-description").textContent = collection.torrent
      ? `${resetWarning} Загрузки раздачи и задания очереди тоже будут удалены. Исходный .torrent останется.`
      : `${resetWarning} Видео и другие файлы останутся на диске.`;
    ui.confirmRemove.textContent = collection.torrent ? "Убрать торрент" : "Убрать папку";
    ui.removeName.textContent = folderName(removeTarget);
    if (op!=="remove") {
      byId("remove-title").textContent=op==="delete"?"Удалить загрузку видео?":"Удалить загрузки этой раздачи?";
      byId("remove-description").textContent="Будут удалены скачанные данные и задания очереди. Видео в списке и таймкоды останутся.";
      if(id!==undefined) ui.removeName.textContent=episodeTitle(state.episodes.find(e=>e.id===id));
      ui.confirmRemove.textContent="Удалить";
    }
    if (state.playing && (id===undefined?state.playing.startsWith(collection.path+"/"):state.playing===`${collection.path}/${id}`)) {
      ui.confirmRemove.textContent="Остановить просмотр и удалить";
      byId("remove-description").textContent+=" Сейчас идёт просмотр. При подтверждении он остановится.";
    }
    ui.removePath.textContent = collection.torrent ? "" : removeTarget.path.split("/").filter(Boolean).join(" / ");
    ui.removePath.hidden = Boolean(collection.torrent);
    ui.removePath.title = removeTarget.path;
    ui.removeOverlay.hidden = false;
    ui.cancelRemove.focus();
    ui.app.setAttribute("inert", "");
    ui.app.setAttribute("aria-hidden", "true");
  }

  function closeRemove() {
    if (!removeTarget) return;
    removeTarget = null;
    ui.app.removeAttribute("inert");
    ui.app.removeAttribute("aria-hidden");
    ui.removeOverlay.hidden = true;
    if (collection) ui.folderActions.focus();
    else focusContent();
  }

  ui.cancelStart.addEventListener("click", () => send("cancel-start"));
  byId("resume-downloads").addEventListener("click", () => send("resume-downloads"));
  byId("find-shortcut").addEventListener("click", focusSearch);
  const addToShelf = () => addToShelfAction("add-to-shelf");
  byId("add-to-shelf").addEventListener("click", addToShelf);
  ui.retryFolder.addEventListener("click", () => send("refresh"));
  ui.welcomeAction.addEventListener("click", () => {
    if (welcomeCommand === "add-to-shelf") addToShelf();
    else if (welcomeCommand === "choose-collection") collectionMenu.open({ anchor: ui.welcomeAction, toggle: true });
    else if (welcomeCommand) send(welcomeCommand);
  });

  function chooseFolder(path) {
    if (path && path !== state?.selected) send("select", { path });
  }
  ui.folderList.addEventListener("click", (event) => chooseFolder(event.target.closest(".folder-button")?.dataset.path));
  ui.episodeList.addEventListener("click", (event) => {
    const row = event.target.closest(".episode-row");
    if (!row || picker.active || event.ctrlKey || event.metaKey) return;
    if (event.target.closest(".episode-actions")) {
      openEpisodeMenu(row, { fromTrigger: true, toggle: true });
    } else if (event.target.closest(".episode-button")) {
      play(Number(row.dataset.index));
    }
  });
  ui.episodeList.addEventListener("contextmenu", (event) => {
    const row = event.target.closest(".episode-row");
    if (!row) return;
    event.preventDefault();
    if (picker.active) return;
    const point = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined;
    openEpisodeMenu(row, { point, fromTrigger: Boolean(event.target.closest(".episode-actions")) });
  });
  ui.episodeList.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (!picker.active && !event.metaKey && !event.altKey && !event.shiftKey && event.target.matches(".episode-button")
        && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const rows = [...episodeRows.values()];
      const index = rows.indexOf(event.target.closest(".episode-row"));
      if (event.key === "ArrowUp" && index === 0) ui.search.focus();
      else {
        const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
          : event.key === "ArrowUp" ? index - 1 : Math.min(index + 1, rows.length - 1);
        focusEpisode(rows[next]);
      }
      return;
    }
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    const row = event.target.closest(".episode-row");
    if (!row) return;
    event.preventDefault();
    if (picker.active) return;
    openEpisodeMenu(row, { fromTrigger: event.target.classList.contains("episode-actions") });
  });
  ui.workspace.addEventListener("scroll", () => { episodeMenu.close(true); folderMenu.close(true); collectionMenu.close(true); audioMenu.close(true); });
  ui.continuePlay.addEventListener("click", () => play(state.continuation));
  ui.undoBatch.addEventListener("click", () => {
    if (noticeUndo) requestBatch("undo", { undoToken: noticeUndo.token });
  });
  ui.dismissNotice.addEventListener("click", () => {
    noticeUndo = null;
    ui.notice.hidden = true;
    ui.feedbackStatus.textContent = "";
    focusContent();
  });

  ui.search.addEventListener("input", renderEpisodes);
  ui.search.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape" && ui.search.value) {
      event.preventDefault();
      clearSearch();
    } else if (event.key === "ArrowDown" || (event.key === "Enter" && !picker.active)) {
      const row = episodeRows.values().next().value;
      if (!row) return;
      event.preventDefault();
      if (event.key === "Enter") play(Number(row.dataset.index));
      else focusEpisode(row);
    }
  });
  ui.clearSearch.addEventListener("click", clearSearch);
  ui.resetSearch.addEventListener("click", clearSearch);

  ui.torrentQuery.addEventListener("input", updateTorrentSearch);
  ui.clearTorrentQuery.addEventListener("click", () => {
    ui.torrentQuery.focus();
    ui.torrentQuery.value = "";
    updateTorrentSearch();
  });
  ui.closeTorrentSearch.addEventListener("click", dismissTorrentSearch);
  ui.torrentSearchOverlay.addEventListener("click", (event) => {
    if (event.target === ui.torrentSearchOverlay) dismissTorrentSearch();
  });
  ui.editTorrentSearchSource.addEventListener("click", openTorrentSearchSourceEditor);
  ui.torrentSearchAddress.addEventListener("input", () => showTorrentSearchSourceError());
  ui.resetTorrentSearchSource.addEventListener("click", () => {
    ui.torrentSearchAddress.value = torrentSearchContext.defaultSource;
    showTorrentSearchSourceError();
    ui.torrentSearchAddress.focus();
  });
  ui.cancelTorrentSearchSource.addEventListener("click", cancelTorrentSearchSourceEdit);
  ui.torrentSearchSourceForm.addEventListener("submit", saveTorrentSearchSource);
  ui.torrentSearchSourceOverlay.addEventListener("click", (event) => {
    if (event.target === ui.torrentSearchSourceOverlay) cancelTorrentSearchSourceEdit();
  });
  ui.torrentSearchSourceOverlay.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancelTorrentSearchSourceEdit();
    } else if (event.key === "Tab") trapDialogTab(event);
  });
  ui.torrentSearchOverlay.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      dismissTorrentSearch();
    } else if (event.key === "Tab") {
      if (pendingTorrentImport) event.preventDefault();
      else trapDialogTab(event);
    }
  });
  function trapDialogTab(event) {
    // WebKit can skip buttons in its default tab order.
    const focusable = [...event.currentTarget.querySelectorAll("input, button, [tabindex='0']")]
      .filter((element) => !element.disabled && element.getClientRects().length);
    if (event.shiftKey) focusable.reverse();
    const index = focusable.indexOf(document.activeElement);
    event.preventDefault();
    focusable[(index + 1) % focusable.length]?.focus();
  }
  ui.cancelRemove.addEventListener("click", closeRemove);
  ui.confirmRemove.addEventListener("click", () => {
    if (!removeTarget) return;
    const { path, op, id } = removeTarget;
    closeRemove();
    if (op==="delete") send("episode-action",{collection:path,id,action:op});
    else send(op,{path});
  });
  ui.removeOverlay.addEventListener("click", (event) => {
    if (event.target === ui.removeOverlay) closeRemove();
  });
  function focusSearch() {
    if (removeTarget || !ui.torrentSearchOverlay.hidden || ui.episodes.hidden) return;
    addMenu.close();
    audioMenu.close();
    folderMenu.close();
    collectionMenu.close();
    episodeMenu.close();
    ui.search.focus();
    ui.search.select();
  }
  function canAddCollection() {
    return !removeTarget && pendingTorrentSearchOpen === null && ui.torrentSearchOverlay.hidden;
  }
  function canPasteCollection(event) {
    return bridge && canAddCollection() && !event.target.isContentEditable && !event.target.closest?.("input, textarea");
  }
  // Let WebKit enable Edit → Paste even when the focused element isn't a text field.
  document.addEventListener("beforepaste", (event) => {
    if (canPasteCollection(event)) event.preventDefault();
  });
  document.addEventListener("paste", (event) => {
    if (event.defaultPrevented || !canPasteCollection(event)) return;
    const uri = event.clipboardData?.getData("text/plain").trim();
    if (!/^magnet:\?/i.test(uri)) return;
    event.preventDefault();
    send("paste-magnet", { uri });
  });
  document.addEventListener("keydown", (event) => {
    if (!removeTarget && bridge && !bridge.nativeChrome && event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.code === "KeyO") {
      event.preventDefault();
      if (!event.repeat && !event.isComposing) addToShelf();
      return;
    }
    if (!removeTarget && !ui.episodes.hidden && !event.isComposing && !event.altKey && !event.shiftKey
        && event.metaKey && !event.ctrlKey && event.code === "KeyF") {
      event.preventDefault();
      focusSearch();
      return;
    }
    if (!removeTarget) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeRemove();
    } else if (event.key === "Tab") {
      event.preventDefault();
      (document.activeElement === ui.cancelRemove ? ui.confirmRemove : ui.cancelRemove).focus();
    }
  });

  function connect() {
    bridge = window.iina;
    if (!bridge || typeof bridge.onMessage !== "function" || typeof bridge.postMessage !== "function") {
      showWelcome("Полка открывается в IINA", "Откройте окно Полки из меню плагинов IINA.");
      return;
    }
    try {
      document.documentElement.classList.toggle("native-chrome", bridge.nativeChrome === true);
      bridge.onMessage("focus-search", focusSearch);
      bridge.onMessage("open-torrent-search", openTorrentSearch);
      bridge.onMessage("close-torrent-search", () => closeTorrentSearch());
      bridge.onMessage("torrent-search-result", receiveTorrentSearchResult);
      bridge.onMessage("torrent-search-source-saved", receiveTorrentSearchSourceSaved);
      bridge.onMessage("torrent-search-state", (message) => updateTorrentSearchSource(JSON.parse(decode(message))));
      bridge.onMessage("torrent-search-import-accepted", acceptTorrentSearchImport);
      bridge.onMessage("torrent-search-import-transport-error", failTorrentSearchImportTransport);
      bridge.onMessage("torrent-search-import-result", receiveTorrentSearchImportResult);
      bridge.onMessage("state", receiveState);
      bridge.onMessage("torrent-startup", (message) => renderStartup(JSON.parse(decode(message))));
      bridge.onMessage("notice", (message) => {
        try {
          showNotice(decode(message));
        } catch {
          showNotice("Не удалось прочитать уведомление от IINA.");
        }
      });
    } catch {
      showWelcome("Нет связи с IINA", "Закройте окно Полки и откройте его снова.");
      return;
    }
    ui.addToShelfHeader.disabled = false;
    if (!send("ready", { documentId: torrentSearchDocumentId })) showLoadError();
  }

  if (window.iina || document.readyState === "complete") connect();
  else window.addEventListener("load", connect, { once: true });
})();
