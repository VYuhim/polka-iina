// Appended only to the UI in the disposable test installation.
(() => {
  const play = document.getElementById("continue-play");
  function resume() {
    if (!window.iina?.nativeChrome || play.disabled || play.getAttribute("aria-label") !== "Возобновить: 2, с 00:30") return;
    const { x, y, width, height } = play.getBoundingClientRect();
    if (!play.contains(document.elementFromPoint(x + width / 2, y + height / 2))) return;
    observer.disconnect();
    play.click();
  }
  const observer = new MutationObserver(resume);
  observer.observe(play, { attributes: true, attributeFilter: ["aria-label"] });
  resume();
})();
