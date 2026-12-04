const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { createServer: createTracker } = require("node:http");
const { createServer: createPeer } = require("node:net");

const pieceLength = 64 * 1024;
const sha1 = bytes => createHash("sha1").update(bytes).digest();

function bencode(value) {
  if (typeof value === "number") return Buffer.from(`i${value}e`);
  if (typeof value === "string") return bencode(Buffer.from(value));
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${value.length}:`), value]);
  if (Array.isArray(value)) return Buffer.concat([Buffer.from("l"), ...value.map(bencode), Buffer.from("e")]);
  return Buffer.concat([Buffer.from("d"), ...Object.keys(value).sort().flatMap(key => [bencode(key), bencode(value[key])]), Buffer.from("e")]);
}

function message(id, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(5);
  header.writeUInt32BE(1 + payload.length);
  header[4] = id;
  return Buffer.concat([header, payload]);
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

// Private v1 fixture: the only source is a local BEP 3 tracker and TCP seeder.
// A fresh bitfield and HAVE messages let a test release data on its own signal.
async function startSeeder(files, available, { holdTracker = false } = {}) {
  const data = Buffer.concat(files.map(({ bytes }) => bytes));
  const pieces = [];
  for (let start = 0; start < data.length; start += pieceLength) {
    pieces.push(sha1(data.subarray(start, start + pieceLength)));
  }
  const info = {
    name: "Северный маршрут", private: 1, "piece length": pieceLength, pieces: Buffer.concat(pieces),
    files: files.map(({ name, bytes }) => ({ path: [name], length: bytes.length })),
  };
  const metadata = bencode(info);
  const hash = sha1(metadata);
  const sockets = new Map();
  const delivered = new Set();
  const stats = { announces: 0, connections: 0, handshakes: 0, metadataRequests: 0, interested: 0, requests: 0 };
  const peer = createPeer(socket => {
    stats.connections++;
    sockets.set(socket, null);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buffered = Buffer.alloc(0);
    let advertised, metadataExtension;
    socket.on("data", chunk => {
      buffered = Buffer.concat([buffered, chunk]);
      if (!advertised) {
        if (buffered.length < 68) return;
        if (!buffered.subarray(28, 48).equals(hash)) return socket.destroy();
        stats.handshakes++;
        const extensions = Buffer.alloc(8);
        const supportsExtensions = buffered[25] & 0x10;
        if (supportsExtensions) extensions[5] = 0x10;
        socket.write(Buffer.concat([buffered.subarray(0, 20), extensions, hash, Buffer.from("-PL0001-000000000001")]));
        buffered = buffered.subarray(68);
        advertised = Buffer.alloc(Math.ceil(pieces.length / 8));
        for (let index = 0; index < pieces.length; index++) {
          if (available(index)) advertised[index >> 3] |= 0x80 >> (index % 8);
        }
        sockets.set(socket, advertised);
        socket.write(message(5, advertised));
        if (supportsExtensions) {
          socket.write(message(20, Buffer.concat([
            Buffer.from([0]), bencode({ m: { ut_metadata: 1 }, metadata_size: metadata.length }),
          ])));
        }
      }
      while (buffered.length >= 4) {
        const length = buffered.readUInt32BE();
        if (buffered.length < 4 + length) return;
        const packet = buffered.subarray(4, 4 + length);
        buffered = buffered.subarray(4 + length);
        if (packet[0] === 2) {
          stats.interested++;
          socket.write(message(1)); // unchoke
        }
        if (packet[0] === 20 && packet[1] === 0) {
          metadataExtension = Number(/11:ut_metadatai(\d+)e/.exec(packet.subarray(2).toString("ascii"))?.[1]);
        }
        if (packet[0] === 20 && packet[1] === 1 && metadataExtension > 0 && metadataExtension <= 255) {
          // BEP 9: use our extension ID for requests, the client's ID for replies.
          const request = /^d8:msg_typei0e5:piecei(\d+)e(?:10:total_sizei0e)?e$/.exec(packet.subarray(2).toString("ascii"));
          const piece = Number(request?.[1]);
          const start = piece * 16 * 1024;
          if (!request || start >= metadata.length) continue;
          stats.metadataRequests++;
          const header = bencode({ msg_type: 1, piece, total_size: metadata.length });
          socket.write(message(20, Buffer.concat([Buffer.from([metadataExtension]), header,
            metadata.subarray(start, start + 16 * 1024)])));
        }
        if (packet[0] !== 6 || length !== 13) continue;
        stats.requests++;
        const index = packet.readUInt32BE(1), offset = packet.readUInt32BE(5), size = packet.readUInt32BE(9);
        if (!(advertised[index >> 3] & (0x80 >> (index % 8)))) continue;
        const start = index * pieceLength + offset;
        socket.write(message(7, Buffer.concat([packet.subarray(1, 9), data.subarray(start, start + size)])));
        delivered.add(index);
      }
    });
  });
  const port = await listen(peer);
  const compact = Buffer.from([127, 0, 0, 1, port >> 8, port & 255]);
  const { promise: trackerReady, resolve: releaseTracker } = Promise.withResolvers();
  if (!holdTracker) releaseTracker();
  const tracker = createTracker(async (_, response) => {
    stats.announces++;
    await trackerReady;
    response.end(bencode({ interval: 60, peers: compact }));
  });
  const trackerPort = await listen(tracker);
  const announce = `http://127.0.0.1:${trackerPort}/announce`;
  return {
    hash: hash.toString("hex"), torrent: bencode({ announce, info }), magnet: `magnet:?xt=urn:btih:${hash.toString("hex")}&tr=${encodeURIComponent(announce)}`,
    delivered, stats, releaseTracker,
    releaseAvailablePieces() {
      for (const [socket, advertised] of sockets) {
        if (!advertised) continue;
        for (let index = 0; index < pieces.length; index++) {
          const bit = 0x80 >> (index % 8);
          if (!available(index) || (advertised[index >> 3] & bit)) continue;
          advertised[index >> 3] |= bit;
          const payload = Buffer.alloc(4);
          payload.writeUInt32BE(index);
          socket.write(message(4, payload)); // have
        }
      }
    },
    close() {
      for (const socket of sockets.keys()) socket.destroy();
      peer.close();
      tracker.closeAllConnections();
      tracker.close();
      releaseTracker();
    },
  };
}

module.exports = { pieceLength, startSeeder };
