// Observe the real demuxer, independently of Полка's saved progress.
if (iina.global.getLabel() === "video-shelf") {
  let probe;
  iina.event.on("mpv.end-file", () => clearInterval(probe));
  iina.event.on("iina.file-loaded", () => {
    clearInterval(probe);
    let previous;
    let published;
    probe = setInterval(() => {
      const sample = {
        path: iina.mpv.getString("path"),
        audio: iina.mpv.getString("current-tracks/audio/title"),
        position: iina.mpv.getNative("time-pos"),
        paused: iina.mpv.getFlag("pause"),
        seeking: iina.mpv.getFlag("seeking"),
      };
      const snapshot = JSON.stringify(sample);
      const stable = snapshot === previous && sample.paused && !sample.seeking && Number.isFinite(sample.position);
      const result = JSON.stringify({ ...sample, stable });
      if (result !== published) {
        iina.file.write("@data/resume-result.json", result);
        published = result;
      }
      previous = snapshot;
    }, 100);
  });
}
