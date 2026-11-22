// IINA 1.5.1 can deliver exec callbacks after it has destroyed the plugin's
// timer polyfill. Only the global entry starts the timer; late callbacks must
// touch JS state only. IINA invalidates the timer when unloading the plugin.
function createMainQueue() {
  const tasks = [];
  setInterval(() => {
    if (!tasks.length) return;
    for (const next of tasks.splice(0)) {
      try { next(); } catch (error) { iina.console.error(String(error)); }
    }
  }, 50);
  return (task) => { tasks.push(task); };
}
module.exports = { createMainQueue };
