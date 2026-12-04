const DEFAULT_TORRENT_SEARCH_SOURCE = "https://jac.red";
const TORRENT_SEARCH_SOURCE_PREF = "torrentSearchSource";

function isIPv4(host) {
  const octets = host.split(".");
  return octets.length === 4 && octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255);
}

function isIPv6(host) {
  const lastColon = host.lastIndexOf(":");
  const tail = host.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (lastColon < 0 || !isIPv4(tail)) return false;
    host = `${host.slice(0, lastColon + 1)}0:0`;
  }
  const halves = host.split("::");
  const groups = halves.flatMap((half) => half ? half.split(":") : []);
  return groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))
    && (halves.length === 1 ? groups.length === 8 : halves.length === 2 && groups.length < 8);
}

function isHostname(host) {
  const labels = host.replace(/\.$/, "").split(".");
  // Avoid ambiguous numeric hosts such as abbreviated or octal IPv4.
  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(labels[labels.length - 1])) return isIPv4(host);
  return host.length <= 253 && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function normalizeTorrentSearchSource(value) {
  if (typeof value !== "string") return null;
  // IINA's global JS context has no URL. Accept only an HTTPS origin: the
  // plugin supplies the endpoint, so paths, userinfo, queries and fragments are not settings.
  const match = /^https:\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?\/?$/i.exec(value.trim());
  if (!match) return null;
  const [, host, port] = match;
  if (!(host.startsWith("[") ? isIPv6(host.slice(1, -1)) : isHostname(host))) return null;
  const portNumber = port === undefined ? 443 : Number(port);
  if (portNumber < 1 || portNumber > 65535) return null;
  return `https://${host.toLowerCase()}${portNumber === 443 ? "" : `:${portNumber}`}`;
}

module.exports = { DEFAULT_TORRENT_SEARCH_SOURCE, TORRENT_SEARCH_SOURCE_PREF, normalizeTorrentSearchSource };
