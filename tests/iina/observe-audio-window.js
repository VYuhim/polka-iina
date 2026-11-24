// Decorate the public window transport in the guest copy. Only test reports
// are consumed here; the actual open-audio-menu action goes to the plugin.
{
  const create = module.exports.createShelfWindow;
  module.exports.createShelfWindow = (receive, ...args) => create((name, data) => {
    if (name !== "ready" || !data?.audioProbe) return receive(name, data);
    const sample = data.audioProbe;
    const readLog = "@data/audio-reads";
    if (sample.phase === "before" && sample.name === "Северный маршрут" && iina.file.exists(readLog)) {
      iina.file.write("@data/audio-read-before-click", iina.file.read(readLog));
    }
    iina.file.write("@data/audio-window.json", JSON.stringify(sample));
  }, ...args);
}
