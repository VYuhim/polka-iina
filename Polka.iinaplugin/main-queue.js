// utils.exec calls stdout hooks from a file-handle thread. Opening a player
// there holds the JS lock while waiting for AppKit, which in turn calls back
// into JS on window-loaded. Drain pipe events in order on IINA's main loop.
const tasks = [];
let scheduled = false;
function onMain(task) {
  tasks.push(task);
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    for (const next of tasks.splice(0)) {
      try { next(); } catch (error) { iina.console.error(String(error)); }
    }
  }, 0);
}
module.exports = { onMain };
