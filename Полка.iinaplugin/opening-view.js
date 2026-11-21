// IINA 1.5 shows its URL dialog, not the player, until a video surface exists.
// Open a local one-entry playlist to keep the stable ID, render one inexpensive
// local black surface, then replace the input in that same player window.
function createOpeningView({ core, event, file, mpv, overlay, utils }, modulePath, onCancel, onResume) {
  const frame = `${modulePath.slice(0, modulePath.lastIndexOf("/"))}/ui/opening.mp4`;
  let state = null, mounted = false;
  function render() {
    if (!mounted) return;
    if (!state) { overlay.setClickable(false); overlay.hide(); return; }
    overlay.postMessage("state", { encoded: encodeURIComponent(JSON.stringify(state)) });
    overlay.setClickable(!state.compact || Boolean(state.paused));
    overlay.show();
  }
  function mount() {
    if (!state || !core.window.loaded) return;
    if (!mounted) {
      mounted = true;
      overlay.loadFile("ui/opening.html");
      // loadFile attaches its initially hidden WKWebView on the next main-loop
      // turn. Show it without waiting for a paint from that hidden view.
      setTimeout(() => {
        overlay.onMessage("ready", render);
        overlay.onMessage("cancel", () => { if (state) onCancel(state.session); });
        overlay.onMessage("resume", () => { if (state?.paused) onResume(state.session); });
        render();
      }, 0);
      return;
    }
    render();
  }
  event.on("iina.window-loaded", mount);
  event.on("iina.plugin-overlay-loaded", render);
  function removePlaylist() {
    if (state?.playlist && file.exists(state.playlist)) file.delete(state.playlist);
  }
  return {
    present({ session, path, title, text }) {
      removePlaylist();
      const playlist = `@tmp/${session}.pls`;
      state = { session, playlist, title, text };
      file.write(playlist, `[playlist]\nNumberOfEntries=1\nFile1=${path}\nVersion=2\n`);
      mount();
      core.open(utils.resolvePath(playlist));
    },
    surface() {
      removePlaylist();
      mpv.set("stream-open-filename", frame);
      mpv.set("file-local-options/keep-open", "always");
      mpv.set("file-local-options/force-media-title", state.title);
      mpv.set("file-local-options/resume-playback", "no");
      mpv.set("file-local-options/ytdl", "no");
    },
    update(text, fraction) { if (state && !state.compact) { Object.assign(state,{text,fraction}); mount(); } },
    metrics(values) { if (state) { Object.assign(state,values); mount(); } },
    buffer(values) { state = { ...values, compact:true }; mount(); },
    hideBuffer() { if (state?.compact) {state=null;render();} },
    clear() { removePlaylist(); state = null; render(); },
  };
}
module.exports = { createOpeningView };
