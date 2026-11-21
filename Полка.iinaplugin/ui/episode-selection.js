function createEpisodeSelection() {
  let visible = [];
  let picked = new Set();
  let anchor = null;

  function clear() {
    picked.clear();
    anchor = null;
  }

  function setVisible(ids) {
    visible = ids;
    const available = new Set(ids);
    for (const id of picked) if (!available.has(id)) picked.delete(id);
    anchor = null;
  }

  function include(id, value) {
    if (value) picked.add(id);
    else picked.delete(id);
  }

  function setGroup(ids, value) {
    for (const id of ids) include(id, value);
    anchor = null;
  }

  function toggle(id, range = false) {
    const end = visible.indexOf(id);
    if (end < 0) return;
    if (range && anchor) {
      // A second Shift-click can shrink the range, keeping disjoint picks from before it.
      picked = new Set(anchor.before);
      const from = Math.min(anchor.index, end);
      const to = Math.max(anchor.index, end);
      for (let i = from; i <= to; i += 1) include(visible[i], anchor.value);
    } else {
      const value = !picked.has(id);
      anchor = { index: end, value, before: new Set(picked) };
      include(id, value);
    }
  }

  function extend(from, to) {
    if (!anchor) {
      const index = visible.indexOf(from);
      if (index < 0) return;
      anchor = { index, value: true, before: new Set(picked) };
    }
    toggle(to, true);
  }

  return {
    get ids() { return [...picked]; },
    get size() { return picked.size; },
    has: (id) => picked.has(id),
    clear, setVisible, setGroup, toggle, extend,
  };
}

function makeEpisodeChoice(row, title, index) {
  const play = row.querySelector(".episode-button");
  const label = document.createElement("label");
  label.className = "episode-button episode-choice";
  const check = document.createElement("input");
  check.type = "checkbox";
  check.className = "episode-check";
  check.setAttribute("aria-label", `Выбрать: ${title}`);
  check.setAttribute("aria-describedby", `episode-status-${index}`);
  label.append(check, ...play.childNodes);
  label.querySelector(".episode-status").id = `episode-status-${index}`;
  label.querySelector(".visually-hidden").remove();
  label.querySelector(".episode-file").remove();
  row.querySelector(".episode-actions").hidden = true;
  play.replaceWith(label);
  return label;
}

function createSelectionControls({ list, rows, episodes, redraw, apply, busy }) {
  const byId = (id) => document.getElementById(id);
  const root = byId("app");
  const toggle = byId("choose-episodes");
  const scope = byId("selection-scope");
  const all = byId("choose-all");
  const allLabel = byId("choose-all-label");
  const bar = byId("selection-bar");
  const count = byId("selection-count");
  const mark = byId("mark-selection");
  const more = byId("selection-more");
  const reset = byId("reset-selection");
  const resetLabel = byId("reset-selection-label");
  const download = byId("download-selection");
  const downloadLabel = byId("download-selection-label");
  const model = createEpisodeSelection();
  const moreMenu = createPopupMenu(byId("selection-menu"), (action) => apply(action, model.ids), true);
  const items = new Map();
  const groups = new Map();
  const number = new Intl.NumberFormat("ru-RU");
  let active = false;
  let lastId = null;

  function setMode(value) {
    active = value;
    root.classList.toggle("selecting", value);
    bar.hidden = scope.hidden = !value;
    toggle.textContent = value ? "Готово" : "Выбрать";
    toggle.title = value ? "Закончить выбор (Esc)" : "Выбрать несколько видео";
    toggle.setAttribute("aria-expanded", String(value));
  }

  function clear() {
    moreMenu.close();
    model.clear();
    items.clear();
    groups.clear();
    lastId = null;
    setMode(false);
  }

  function leave() {
    if (!active) return;
    const focusId = lastId;
    clear();
    redraw();
    const target = rows.get(focusId)?.querySelector(".episode-button") ?? (toggle.disabled ? byId("search") : toggle);
    target.focus({ preventScroll: true });
  }

  function enter(id = null) {
    if (busy() || active || !episodes().length) return;
    setMode(true);
    redraw();
    if (items.has(id)) {
      model.toggle(id);
      lastId = id;
      sync();
    }
    const target = items.get(id)?.check ?? (all.disabled ? toggle : all);
    target.focus({ preventScroll: true });
    if (id !== null) target.scrollIntoView({ block: "nearest" });
  }

  function setScope(check, selected, total) {
    check.checked = total > 0 && selected === total;
    check.indeterminate = selected > 0 && selected < total;
    check.disabled = !total || busy();
  }

  function sync() {
    if (!active) return;
    const data = episodes();
    const groupCounts = new Map();
    let toMark = 0;
    let toReset = 0;
    let toDownload = 0;
    for (const [id, { row, check, index, section }] of items) {
      const picked = model.has(id);
      if (check.checked !== picked) check.checked = picked;
      row.classList.toggle("is-selected", picked);
      if (!picked) continue;
      groupCounts.set(section, (groupCounts.get(section) ?? 0) + 1);
      if (!data[index].progress?.watched) toMark += 1;
      if (data[index].progress) toReset += 1;
      const job = data[index].download;
      if (job && job.state !== "complete" && !job.order) toDownload += 1;
    }
    for (const [section, group] of groups) {
      for (const check of group.checks) setScope(check, groupCounts.get(section) ?? 0, group.ids.length);
    }
    setScope(all, model.size, items.size);
    const text = busy() ? "Сохраняем…" : `Выбрано: ${number.format(model.size)}`;
    if (count.textContent !== text) count.textContent = text;
    mark.textContent = `Отметить просмотренными (${number.format(toMark)})`;
    resetLabel.textContent = `Сбросить прогресс у ${number.format(toReset)} видео`;
    mark.disabled = busy() || !toMark;
    reset.disabled = busy() || !toReset;
    download.hidden = !data[0]?.download;
    downloadLabel.textContent = `Загрузить серии (${number.format(toDownload)})`;
    download.disabled = busy() || !toDownload;
    more.disabled = reset.disabled && download.disabled;
    if (more.disabled) moreMenu.close();
    toggle.disabled = busy();
  }

  function listChanged(filtered, limited) {
    toggle.disabled = !active && !rows.size;
    if (!active) return;
    items.clear();
    groups.clear();
    const data = episodes();
    for (const [id, row] of rows) {
      const index = Number(row.dataset.index);
      const section = data[index].section;
      items.set(id, { row, index, section, check: row.querySelector(".episode-check") });
      if (!groups.has(section)) groups.set(section, { ids: [], checks: [] });
      groups.get(section).ids.push(id);
    }
    for (const check of list.querySelectorAll(".section-check")) groups.get(check.dataset.section)?.checks.push(check);
    model.setVisible([...items.keys()]);
    const label = filtered ? "Выбрать найденные" : limited ? "Выбрать показанные" : "Выбрать все";
    allLabel.textContent = `${label} (${number.format(items.size)})`;
    sync();
  }

  function prepareHeading(heading, section) {
    if (!active) return;
    const label = document.createElement("label");
    label.className = "check-label";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "section-check";
    check.dataset.section = section;
    check.setAttribute("aria-label", `Выбрать показанные видео раздела: ${heading.textContent}`);
    label.append(check, ...heading.childNodes);
    heading.append(label);
  }

  toggle.addEventListener("click", () => active ? leave() : enter());
  all.addEventListener("change", () => { model.setGroup(items.keys(), all.checked); sync(); });
  list.addEventListener("change", (event) => {
    const check = event.target;
    if (!active || !check.matches(".section-check")) return;
    const { ids } = groups.get(check.dataset.section);
    model.setGroup(ids, check.checked);
    lastId = ids[0];
    sync();
  });
  list.addEventListener("click", (event) => {
    const row = event.target.closest(".episode-row");
    if (!row || event.ctrlKey) return;
    const id = row.dataset.id;
    if (!active) {
      if (event.metaKey && event.target.closest(".episode-button")) {
        event.preventDefault();
        enter(id);
      }
      return;
    }
    const item = items.get(id);
    if (!item) return;
    // A label normally forwards another click to its input. Handle row clicks once, retaining Shift.
    if (event.target !== item.check || busy()) event.preventDefault();
    if (busy()) return;
    item.check.focus({ preventScroll: true });
    model.toggle(id, event.shiftKey);
    lastId = id;
    sync();
  });
  list.addEventListener("keydown", (event) => {
    if (!active || busy() || !event.target.matches(".episode-check")) return;
    const id = event.target.closest(".episode-row").dataset.id;
    if (event.key === "Enter" || (event.shiftKey && event.key === " ")) {
      event.preventDefault();
      model.toggle(id, event.shiftKey);
      lastId = id;
      sync();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const visible = [...items.keys()];
      const next = visible[visible.indexOf(id) + (event.key === "ArrowDown" ? 1 : -1)];
      if (next === undefined) return;
      if (event.shiftKey) model.extend(id, next);
      lastId = next;
      sync();
      items.get(next).check.focus();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (!active || busy() || event.defaultPrevented || event.isComposing || root.hasAttribute("inert")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      leave();
    } else if (event.metaKey && (event.code === "KeyA" || event.key.toLowerCase() === "a")
      && !event.target.closest?.("input:not([type=checkbox]), textarea, [contenteditable=true], .sidebar")) {
      event.preventDefault();
      model.setGroup(items.keys(), true);
      sync();
    }
  });
  mark.addEventListener("click", () => apply("mark-watched", model.ids));
  moreMenu.bindTrigger(more);

  return { get active() { return active; }, enter, leave, clear, prepareHeading, listChanged, sync };
}
