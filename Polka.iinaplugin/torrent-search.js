// Match the xt forms accepted by TorrentSpecFromMagnetUri in the importer.
function magnetIsImportable(magnet) {
  if (typeof magnet !== "string" || !/^magnet:\?/i.test(magnet)) return false;
  const fragmentStart = magnet.indexOf("#");
  const uri = fragmentStart === -1 ? magnet : magnet.slice(0, fragmentStart);
  const badEscape = /%(?![0-9a-f]{2})/i;
  if (/[\x00-\x1f\x7f]/.test(uri) || (fragmentStart !== -1 && badEscape.test(magnet.slice(fragmentStart + 1)))) {
    return false;
  }

  // Go's query parser decodes percent escapes as bytes and skips malformed pairs.
  const unescape = (text) => text.replace(/\+/g, " ").replace(/%([0-9a-f]{2})/gi,
    (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  let btih = null;
  let btmh = null;
  for (const pair of uri.slice("magnet:?".length).split("&")) {
    if (badEscape.test(pair) || pair.includes(";")) continue;
    const equals = pair.indexOf("=");
    if (equals < 0 || unescape(pair.slice(0, equals)) !== "xt") continue;
    const topic = unescape(pair.slice(equals + 1));
    if (topic.startsWith("urn:btih:")) {
      if (btih !== null || !/^urn:btih:(?:[0-9a-fA-F]{40}|[A-Z2-7]{32})$/.test(topic)) return false;
      btih = topic.slice("urn:btih:".length);
    } else if (topic.startsWith("urn:btmh:")) {
      if (btmh !== null || !/^urn:btmh:1220[0-9a-fA-F]{64}$/.test(topic)) return false;
      btmh = topic;
    }
  }
  // A v1-only magnet with a zero hash is rejected by importMagnet.
  return btmh !== null || (btih !== null && !/^(?:0{40}|A{32})$/.test(btih));
}

function torrentSearchResults(data) {
  return data.filter((row) => magnetIsImportable(row?.magnet))
    .map(({ title, magnet, tracker, size, sid, createTime, updateTime }) => ({
      title: typeof title === "string" && title.trim() ? title : "Раздача без названия",
      magnet,
      tracker: typeof tracker === "string" && tracker.trim() ? tracker : null,
      size: Number.isFinite(size) && size >= 0 ? size : null,
      sid: Number.isFinite(sid) && sid >= 0 ? sid : null,
      createTime: typeof createTime === "string" ? createTime : null,
      updateTime: typeof updateTime === "string" ? updateTime : null,
    }));
}

module.exports = { torrentSearchResults };
