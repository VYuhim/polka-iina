// Stand in for the system panel; let the real fallback bridge process its reply.
function replyFromShelfPicker(binary, args, stdout, selection) {
  if (binary !== "/bin/sh" || args[2] !== "shelf-picker") return false;
  const picked = typeof selection === "function" ? selection() : selection;
  const result = picked
    ? JSON.stringify({ ...picked, path: encodeURIComponent(picked.path) })
    : "cancel";
  stdout(`ready\n${result}\n`);
  return true;
}

module.exports = { replyFromShelfPicker };
