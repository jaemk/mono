// The paste page: writing one, reading one, and unlocking one saved with a key.
//
// `createPaste(win, go)` takes the window (document, fetch, ace) and how to
// leave the page, so tests can run it under jsdom.
(function (root) {
  "use strict";

  const BASE = "/paste/";
  /** How long a word like "Copied" stays. */
  const BRIEF_MS = 2000;

  function createPaste(win, go = (url) => win.location.assign(url)) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);
    const page = doc.body.dataset;
    // the paste on the page, and none once a copy of it is being written
    let key = $("paste-id") ? $("paste-id").textContent.trim() : "";
    const locked = Boolean($("unlock-form"));
    // what the paste was unlocked with
    let opened = "";
    let saving = false;
    let unlocking = false;

    const editor = win.ace.edit("editor");

    // ---------------------------------------------------------------- words

    let clearing = null;
    function say(text, bad) {
      win.clearTimeout(clearing);
      $("message").textContent = text;
      $("message").classList.toggle("bad", Boolean(bad));
      if (text && !bad) clearing = win.setTimeout(() => say(""), BRIEF_MS);
    }
    const complain = (text) => say(text, true);
    const OFFLINE = "Couldn't reach the server. Check your connection and try again.";

    /** The types on offer, and `text` for a paste with any other. */
    function setType(type) {
      const known = [...$("type-selector").options].some((o) => o.value === type);
      $("type-selector").value = known ? type : "text";
      editor.session.setMode(`ace/mode/${$("type-selector").value}`);
    }

    /** The typed key. Headers carry only plain ascii, and drop outer spaces. */
    function readKey(input) {
      const given = input.value.trim();
      if (/^[\x20-\x7e]*$/.test(given)) return given;
      complain("A key can only have the letters, digits, and symbols of an English keyboard.");
      input.focus();
      return null;
    }

    // ---------------------------------------------------------------- write token

    // creating a paste needs the token (x-paste-token), reading doesn't; it is
    // asked for once per page load and kept only in this variable
    let token = null;
    let afterToken = null;

    function askToken(error, then) {
      afterToken = then || null;
      $("token-error").textContent = error;
      $("token-error").hidden = !error;
      $("token-input").value = "";
      if (!$("token-dialog").open) $("token-dialog").showModal();
      $("token-input").focus();
    }

    async function checkToken(e) {
      e.preventDefault();
      const given = $("token-input").value.trim();
      if (!given) return;
      $("token-submit").disabled = true;
      let error = "";
      try {
        const resp = await win.fetch(`${BASE}token`, { headers: { "x-paste-token": given } });
        if (resp.status === 401) error = "That isn't the write token.";
        else if (!resp.ok) error = "Couldn't check the token. Try again in a minute.";
      } catch (_) {
        error = "Couldn't check the token. Check your connection and try again.";
      }
      $("token-submit").disabled = false;
      if (error) return askToken(error, afterToken);
      token = given;
      $("token-dialog").close();
      const then = afterToken;
      afterToken = null;
      if (then) then();
      else editor.focus();
    }

    // ---------------------------------------------------------------- saving

    function doneSaving() {
      saving = false;
      $("save-paste").disabled = false;
    }

    async function save() {
      if (saving) return;
      const content = editor.getValue();
      if (!content.trim()) {
        editor.focus();
        return complain("There is nothing to save yet.");
      }
      const encryptionKey = readKey($("encryption-key"));
      if (encryptionKey === null) return;
      if (!token) return askToken("", save);

      const headers = { "content-type": "text/plain", "x-paste-token": token };
      if (encryptionKey) headers["x-paste-encryption-key"] = encryptionKey;
      const params = new win.URLSearchParams({ type: $("type-selector").value });
      if ($("keep").value) params.set("ttl_seconds", $("keep").value);

      saving = true;
      $("save-paste").disabled = true;
      say("");
      try {
        const resp = await win.fetch(`${BASE}new?${params}`, { method: "POST", headers, body: content });
        if (resp.ok) return go(BASE + (await resp.json()).key);
        if (resp.status === 401) {
          // the token changed on the server since it was checked
          token = null;
          askToken("The write token was rejected.", save);
        } else if (resp.status === 413) {
          complain("This paste is too big to save. Trim it or split it up.");
        } else {
          complain("The paste wasn't saved. Try again in a minute.");
        }
      } catch (_) {
        complain(OFFLINE);
      }
      doneSaving();
    }

    // ---------------------------------------------------------------- reading

    async function unlock() {
      if (unlocking) return;
      const given = readKey($("decryption-key"));
      if (!given) return;
      unlocking = true;
      $("decrypt-paste").disabled = true;
      say("");
      try {
        const resp = await win.fetch(`${BASE}json/${key}`, { headers: { "x-paste-encryption-key": given } });
        if (resp.ok) {
          const { paste } = await resp.json();
          opened = given;
          // -1 puts the cursor at the start and selects nothing
          editor.setValue(paste.content, -1);
          setType(paste.content_type);
          $("unlock-form").hidden = true;
          $("view-actions").hidden = false;
        } else if (resp.status === 404) {
          complain("That key doesn't open this paste.");
          $("decryption-key").select();
        } else if (resp.status === 429) {
          complain("Too many keys were tried. Wait a minute and try again.");
        } else {
          complain("The paste didn't load. Try again in a minute.");
        }
      } catch (_) {
        complain(OFFLINE);
      }
      unlocking = false;
      $("decrypt-paste").disabled = false;
    }

    function startEdit() {
      key = "";
      doc.title = "New paste - \u00b5Paste";
      $("about").hidden = true;
      $("view-actions").hidden = true;
      $("save-form").hidden = false;
      // a copy of a locked paste stays locked unless the key is cleared
      $("encryption-key").value = opened;
      writable(true);
      editor.focus();
    }

    async function copy(text, done) {
      try {
        await win.navigator.clipboard.writeText(text);
        say(done);
      } catch (_) {
        complain("The browser didn't allow copying.");
      }
    }

    function writable(on) {
      editor.setReadOnly(!on);
      editor.setHighlightActiveLine(on);
      editor.setHighlightGutterLine(on);
    }

    // ---------------------------------------------------------------- wiring

    function start() {
      editor.setTheme("ace/theme/tomorrow_night_eighties");
      editor.setOptions({
        fontFamily: "'Ubuntu Mono', monospace",
        fontSize: 15,
        showPrintMargin: false,
        wrap: win.matchMedia("(max-width: 760px)").matches,
      });
      editor.commands.addCommand({
        name: "save",
        bindKey: { win: "Ctrl-S", mac: "Command-S" },
        exec: () => $("save-form").hidden || save(),
        readOnly: true,
      });
      writable(!key);
      setType(page.type);

      $("type-selector").addEventListener("change", () => setType($("type-selector").value));
      $("save-form").addEventListener("submit", (e) => {
        e.preventDefault();
        save();
      });
      // the back button can bring the page back as it was left, while saving
      win.addEventListener("pageshow", doneSaving);
      $("token-form").addEventListener("submit", checkToken);
      $("token-cancel").addEventListener("click", () => $("token-dialog").close());
      $("token-dialog").addEventListener("close", () => {
        if (!token) afterToken = null;
      });

      if (key) {
        const link = () => win.location.origin + BASE + key;
        $("paste-id").addEventListener("click", () => copy(key, "Code copied"));
        $("copy-link").addEventListener("click", () => copy(link(), "Link copied"));
        $("copy-text").addEventListener("click", () => copy(editor.getValue(), "Text copied"));
        $("edit-paste").addEventListener("click", () => (token ? startEdit() : askToken("", startEdit)));
      }
      if ($("expires")) {
        const at = new Date($("expires").dateTime);
        $("expires").textContent = at.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      }
      if (locked) {
        $("unlock-form").addEventListener("submit", (e) => {
          e.preventDefault();
          unlock();
        });
        if ("wrongKey" in page) complain("That key doesn't open this paste.");
      }
      if ("openOnLoad" in $("token-dialog").dataset) askToken("");
    }

    return { start };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createPaste };
  } else {
    createPaste(root).start();
  }
})(typeof self !== "undefined" ? self : this);
