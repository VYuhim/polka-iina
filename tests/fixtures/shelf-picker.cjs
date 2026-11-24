// Stand in for the system panel; let the real fallback bridge process its reply.
function replyFromShelfPicker(binary, args, stdout, selection) {
  if (binary !== "/bin/sh" || args[2] !== "shelf-picker") return false;
  const result = selection
    ? JSON.stringify({ ...selection, path: encodeURIComponent(selection.path) })
    : "cancel";
  stdout(`ready\n${result}\n`);
  return true;
}

module.exports = { replyFromShelfPicker };
