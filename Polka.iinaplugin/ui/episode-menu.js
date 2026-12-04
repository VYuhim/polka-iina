const createPopupMenu = (menu, onAction, {
  preferAbove = false, alignStart = false, fitBelow = false, onOpen, restoreFocusOnOutsideClick = false,
} = {}) => {
  let target = null;

  function close(restoreFocus = false) {
    if (!target) return;
    const { anchor, focusTarget } = target;
    target = null;
    menu.hidden = true;
    anchor.setAttribute("aria-expanded", "false");
    if (restoreFocus && focusTarget.isConnected) focusTarget.focus({ preventScroll: true });
  }

  function position(anchor, point) {
    const margin = 8;
    const gap = point ? 0 : fitBelow ? 8 : 4;
    const rect = anchor.getBoundingClientRect();
    const below = (point?.y ?? rect.bottom) + gap;
    if (fitBelow) menu.style.maxHeight = `${Math.max(0, Math.floor(window.innerHeight - margin - below))}px`;
    const { offsetWidth: width, offsetHeight: height } = menu;
    const x = point?.x ?? (alignStart ? rect.left : rect.right - width);
    const above = (point?.y ?? rect.top) - gap - height;
    const fitsBelow = below + height <= window.innerHeight - margin;
    const y = fitsBelow && (!preferAbove || above < margin) ? below : above;
    menu.style.left = `${Math.max(margin, Math.min(x, window.innerWidth - width - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(y, window.innerHeight - height - margin))}px`;
  }

  function available() {
    return [...menu.querySelectorAll("[data-action]:not([disabled]):not([hidden])")];
  }

  function bindTrigger(anchor) {
    anchor.addEventListener("click", () => open({ anchor, toggle: true }));
    anchor.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      open({ anchor });
    });
  }

  function open({ anchor, focusTarget = anchor, context, point, toggle = false }) {
    if (toggle && target?.anchor === anchor) {
      close(true);
      return;
    }
    close();
    target = { anchor, focusTarget, context };
    anchor.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    position(anchor, point);
    const items = available();
    (items.find((item) => item.getAttribute("aria-checked") === "true") ?? items[0] ?? menu).focus();
    onOpen?.();
  }

  menu.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!target || !button || button.disabled) return;
    const { context } = target;
    // A keep-open action, such as the audio-menu retry, leaves the menu in place.
    if (!button.dataset.keepOpen) close(true);
    onAction(button.dataset.action, context);
  });

  menu.addEventListener("keydown", (event) => {
    if (!target) return;
    if (event.key === "Tab" || event.key === "Escape") {
      if (event.key === "Escape") event.preventDefault();
      close(true);
      return;
    }
    const items = available();
    if (!items.length) return;
    const current = items.indexOf(document.activeElement);
    let next;
    switch (event.key) {
      case "ArrowDown": next = (current + 1) % items.length; break;
      case "ArrowUp": next = current > 0 ? current - 1 : items.length - 1; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next]?.focus();
  });

  // Modal menus can wait until the browser has given the click target focus.
  document.addEventListener(restoreFocusOnOutsideClick ? "click" : "pointerdown", (event) => {
    if (!target || menu.contains(event.target) || target.anchor.contains(event.target)) return;
    const focused = document.activeElement;
    close(restoreFocusOnOutsideClick && (focused === document.body || menu.contains(focused)));
  });
  window.addEventListener("resize", () => close(true));
  window.addEventListener("blur", () => close(true));

  return { open, close, bindTrigger, get context() { return target?.context; } };
};

const createEpisodeMenu = (menu, onAction) => {
  const popup = createPopupMenu(menu, (action, context) => onAction({ ...context, action }));
  const mark = menu.querySelector("[data-action='mark-watched']");
  const reset = menu.querySelector("[data-action='reset-progress']");
  function sync(episode) {
    const d = episode.download;
    const item = (action) => menu.querySelector(`[data-action='${action}']`);
    item("reveal").hidden = Boolean(d && d.state!=="complete");
    item("enqueue").hidden = !d || Boolean(d.order) || d.state==="complete";
    item("dequeue").hidden = !d?.order;
    item("delete").hidden = !d?.size;
    item("delete").textContent = `Удалить загрузку${d?.have ? ` · ${(d.have/1073741824).toLocaleString("ru",{maximumFractionDigits:2})} ГиБ` : ""}…`;
    mark.disabled = Boolean(episode.progress?.watched);
    reset.disabled = !episode.progress;
    if (menu.contains(document.activeElement) && document.activeElement.disabled) {
      menu.querySelector("[data-action]:not(:disabled)").focus({ preventScroll: true });
    }
  }
  return {
    close: popup.close,
    update(episodes) {
      if (!popup.context) return;
      const episode = episodes.find(({ id }) => id === popup.context.id);
      if (episode) sync(episode);
      else popup.close(true);
    },
    open({ collection, episode, title, ...placement }) {
      sync(episode);
      menu.setAttribute("aria-label", `Действия с видео: ${title}`);
      popup.open({ ...placement, context: { collection, id: episode.id } });
    },
  };
};
