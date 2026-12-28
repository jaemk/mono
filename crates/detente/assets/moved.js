// On a host the site was on before: goes on to the page at the one it is on now, at once unless
// this browser keeps something here that was not sent, which is shown first (DWEB-151).
(function (window) {
  "use strict";

  const { document } = window;
  const by = (id) => document.getElementById(id);
  const go = by("go");
  // The server is not told of what is after the #.
  go.href += window.location.hash;

  /** What was not sent: the key it is kept by, where it was written, and its text. */
  const unsent = [];
  const add = (key, where, text) => { if (typeof text === "string" && text.trim()) unsent.push({ key, where, text }); };
  try {
    for (const [key, value] of Object.entries(window.localStorage)) {
      // The login of who wrote it is before it, when that was known.
      const [, kind, page] = /^(?:[^/]+\/)?(pending|writing):(.+)$/.exec(key) || [];
      if (!kind) continue;
      try {
        const kept = JSON.parse(value) || {};
        if (kind === "pending") for (const { path, body } of kept) add(key, `${page}, ${path}`, body);
        else for (const of of Object.values(kept)) add(key, page, of?.text ?? of);
      } catch { add(key, page, value); }
    }
  } catch { /* the browser keeps nothing */ }

  if (!unsent.length) {
    window.location.replace(go.href);
    return;
  }
  for (const { where, text } of unsent) {
    const label = document.createElement("label");
    const box = document.createElement("textarea");
    label.append(where, box);
    box.readOnly = true;
    box.rows = Math.min(text.split("\n").length + 1, 12);
    box.value = text;
    by("texts").append(label);
  }
  by("kept").hidden = false;
  const drop = by("drop");
  drop.hidden = false;
  drop.addEventListener("click", () => {
    for (const { key } of unsent) window.localStorage.removeItem(key);
    window.location.replace(go.href);
  });
})(window);
