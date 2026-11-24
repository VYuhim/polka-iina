// The helper owns the queue, disk files and playback priorities. All commands
// share one ordered mailbox; replies and snapshots are atomically replaced.
function createDownloads(binary, metadata, formats, utils, file, onMain) {
  const root = "@data/downloads";
  const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let service, receive, failed, session;
  let snapshot = { jobs: {} };
  function start() {
    if (service) return service;
    const box = `@tmp/downloads-${uid()}`;
    const s = service = { box, next: 1, pending: new Map(), sent: 0, last: "" };
    function ended(message) {
      if (service !== s) return;
      clearInterval(s.timer);
      service = null;
      for (const req of s.pending.values()) req.reject(new Error(message));
      s.pending.clear();
      const old = session; session = null;
      if (old) old.fail(message);
      failed?.(message);
    }
    utils.exec(binary, ["manage", metadata, formats, utils.resolvePath(root), utils.resolvePath(box)])
      .then(({ stdout }) => onMain(() => {
        let reason;
        try { reason = JSON.parse(stdout.trim()).error; } catch {}
        ended(reason || "Движок загрузок завершил работу.");
      })).catch(() => onMain(() => ended("Не удалось запустить движок загрузок.")));
    s.timer = setInterval(() => {
      if (!file.exists(`${box}/state`)) return;
      for (const [n, req] of s.pending) {
        if (n > s.sent) {
          file.write(`${box}/in-${n}`, JSON.stringify(req.command));
          s.sent = n;
        }
        const path = `${box}/out-${n}`;
        if (!file.exists(path)) continue;
        const r = JSON.parse(file.read(path));
        file.delete(path); s.pending.delete(n);
        if (r.error) req.reject(new Error(r.error)); else req.resolve(r);
      }
      const raw = file.read(`${box}/state`);
      if (raw === s.last) return;
      const next = JSON.parse(raw);
      s.last = raw; snapshot = next;
      receive?.(next);
      if (session?.id === next.session) {
        if (next.issue) session.fail(next.issue);
        else if (next.startup) session.status(next.startup);
      }
    }, 250);
    return s;
  }
  function command(op, data = {}) {
    const s = start();
    return new Promise((resolve, reject) => s.pending.set(s.next++, { command: { op, ...data }, resolve, reject }));
  }
  function completedPath(job) {
    if (job?.state !== "complete") return null;
    const path = `${root}/${job.hash}/${job.index}/video/${job.name}`;
    return file.exists(path) ? utils.resolvePath(path) : null;
  }
  return {
    init(onChange, onError) { receive = onChange; failed = onError; start(); },
    command,
    get state() { return snapshot; },
    async firstCompletedPath(item) {
      // A click can arrive before the manager has published its first snapshot.
      // refresh checks disk files; unlike open/enqueue, it never starts a transfer.
      await command("refresh", { hash: item.hash });
      for (const video of item.videos) {
        const path = completedPath(snapshot.jobs[video.path]);
        if (path) return path;
      }
      return null;
    },
    reveal(job) {
      const path = completedPath(job);
      if (!path) return false;
      file.showInFinder(path); return true;
    },
    start(item, index, status, fail) {
      const id = uid();
      const active = session = { id, status, fail };
      const ready = command("open", { session: id, hash: item.hash, index }).then(({ base }) => base);
      return { id, key: item.key, ready, displayed() {
        command("displayed", { session: id, index }).catch((e) => fail(e.message));
      }, close() {
        if (session === active) session = null;
        if (service) command("close", { session: id }).catch((e) => failed?.(e.message));
      } };
    },
  };
}
module.exports = { createDownloads };
