function normalizeBtih(hash) {
  if (hash.length === 40) return hash.toLowerCase();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let hex = "";
  let buffer = 0;
  let bits = 0;
  for (const digit of hash) {
    buffer = (buffer << 5) | alphabet.indexOf(digit);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      hex += (buffer >> bits).toString(16).padStart(2, "0");
      buffer &= (1 << bits) - 1;
    }
  }
  return hex;
}

// Match the xt forms accepted by TorrentSpecFromMagnetUri in the importer.
function magnetInfoHashes(magnet) {
  if (typeof magnet !== "string" || !/^magnet:\?/i.test(magnet)) return null;
  const fragmentStart = magnet.indexOf("#");
  const uri = fragmentStart === -1 ? magnet : magnet.slice(0, fragmentStart);
  const badEscape = /%(?![0-9a-f]{2})/i;
  if (/[\x00-\x1f\x7f]/.test(uri) || (fragmentStart !== -1 && badEscape.test(magnet.slice(fragmentStart + 1)))) {
    return null;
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
      if (btih !== null || !/^urn:btih:(?:[0-9a-fA-F]{40}|[A-Z2-7]{32})$/.test(topic)) return null;
      btih = topic.slice("urn:btih:".length);
    } else if (topic.startsWith("urn:btmh:")) {
      if (btmh !== null || !/^urn:btmh:1220[0-9a-fA-F]{64}$/.test(topic)) return null;
      btmh = topic.slice("urn:btmh:".length).toLowerCase();
    }
  }
  if (btih !== null) btih = normalizeBtih(btih);
  // The importer treats a zero v1 hash as absent.
  if (/^0{40}$/.test(btih ?? "")) btih = null;
  return btih === null && btmh === null ? null : { v1: btih, v2: btmh };
}

function recordAlias(aliases, hash, counterpart) {
  if (!aliases.has(hash)) aliases.set(hash, counterpart);
  else if (aliases.get(hash) !== counterpart) aliases.set(hash, null);
}

function torrentSearchResults(data) {
  const parsed = [];
  const v1ByV2 = new Map();
  const v2ByV1 = new Map();
  for (const row of data) {
    const hashes = magnetInfoHashes(row?.magnet);
    if (!hashes) continue;
    const { v1, v2 } = hashes;
    parsed.push({ row, v1, v2 });
    if (v1 && v2) {
      recordAlias(v1ByV2, v2, v1);
      recordAlias(v2ByV1, v1, v2);
    }
  }

  const representatives = new Map();
  for (const { row, v1, v2 } of parsed) {
    // Merge only mutual, unambiguous aliases. Keep conflicting hybrid pairs separate.
    const alias = v1ByV2.get(v2);
    const linkedV1 = alias && v2ByV1.get(alias) === v2 ? alias : null;
    const key = v1 && v2 && !linkedV1 ? `${v1}/${v2}` : v1 ?? linkedV1 ?? v2;
    const { title, magnet, tracker, size, sid, createTime, updateTime } = row;
    const seeds = Number.isFinite(sid) && sid >= 0 ? sid : null;
    const previous = representatives.get(key);
    if (previous && (previous.sid ?? -1) >= (seeds ?? -1)) continue;

    representatives.set(key, {
      title: typeof title === "string" && title.trim() ? title : "Раздача без названия",
      magnet,
      tracker: typeof tracker === "string" && tracker.trim() ? tracker : null,
      size: Number.isFinite(size) && size >= 0 ? size : null,
      sid: seeds,
      createTime: typeof createTime === "string" ? createTime : null,
      updateTime: typeof updateTime === "string" ? updateTime : null,
    });
  }
  return [...representatives.values()];
}

module.exports = { torrentSearchResults };
