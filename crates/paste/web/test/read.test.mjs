// Reading a paste: copying from it, unlocking it, and starting a copy.
// Test names cite the ids in spec/paste.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, json } from "../helpers.mjs";

const PASTE = { paste_key: "ptzyx", content: "fn main() {}", content_type: "rust" };
const LOCKED = { paste_key: "ptzyx", content_type: "text", locked: true };
const opens = () => json({ paste: { key: "ptzyx", content: "the secret", content_type: "markdown" } });

test("a paste opens read only, with its type and without the token (PASTE-6)", async () => {
  const p = await boot(PASTE);
  assert.equal(p.editor.value, "fn main() {}");
  assert.equal(p.editor.readOnly, true);
  assert.equal(p.editor.mode, "ace/mode/rust");
  assert.ok(!p.$("token-dialog").open);
  assert.ok(p.shown("view-actions") && !p.shown("save-form"));
  assert.equal(p.$("raw").getAttribute("href"), "/paste/raw/ptzyx");
  assert.equal(p.$("expires"), null);
  // there is nothing to save
  p.editor.saveKey();
  assert.equal(p.calls.length, 0);
});

test("a paste shows as it was saved, first newline included (PASTE-6)", async () => {
  assert.equal((await boot({ ...PASTE, content: "\n\n  <b>\n" })).editor.value, "\n\n  <b>\n");
  assert.equal((await boot({ ...PASTE, content: "" })).editor.readOnly, true, "an empty one is still a paste");
});

test("a type the editor doesn't know shows as text (PASTE-6)", async () => {
  const p = await boot({ ...PASTE, content_type: "auto" });
  assert.equal(p.editor.mode, "ace/mode/text");
});

test("when it expires shows in local time (PASTE-4)", async () => {
  const p = await boot({ ...PASTE, expires: "2026-12-25T02:30:00Z" });
  assert.match(p.$("expires").textContent, /Dec 24.*9:30\sPM/);
});

test("the link, the code, and the text can be copied (PASTE-6)", async () => {
  const p = await boot(PASTE);
  await p.click("copy-link");
  assert.equal(p.message(), "Link copied");
  p.later();
  assert.equal(p.message(), "");
  await p.click("paste-id");
  assert.equal(p.message(), "Code copied");
  await p.click("copy-text");
  assert.equal(p.message(), "Text copied");
  assert.deepEqual(p.copied, ["https://example.test:8443/paste/ptzyx", "ptzyx", "fn main() {}"]);

  p.clipboard.writeText = async () => {
    throw new Error("denied");
  };
  await p.click("copy-text");
  p.later();
  assert.equal(p.message(), "The browser didn't allow copying.", "a problem stays");
});

test("a copy asks for the token, then saves as a new paste (PASTE-7)", async () => {
  const p = await boot(PASTE);
  await p.click("edit-paste");
  assert.ok(p.$("token-dialog").open);
  assert.equal(p.editor.readOnly, true);
  await p.token();
  assert.equal(p.editor.readOnly, false);
  assert.ok(p.shown("save-form") && !p.shown("view-actions") && !p.shown("about"));
  assert.equal(p.$("type-selector").value, "rust");
  assert.equal(p.$("encryption-key").value, "");
  await p.click("save-paste");
  assert.equal(p.calls.at(-1).body, "fn main() {}");
  assert.deepEqual(p.went, ["/paste/qwert"]);
});

test("a locked paste opens with its key, and a copy keeps it (PASTE-5, PASTE-7)", async () => {
  const p = await boot(LOCKED, { json: opens });
  assert.equal(p.editor.value, "");
  assert.ok(!p.shown("view-actions") && !p.shown("save-form") && !p.shown("raw"));
  assert.ok(!p.$("token-dialog").open);
  p.$("decryption-key").value = "open sesame";
  await p.click("decrypt-paste");
  assert.equal(p.calls[0].path, "json/ptzyx");
  assert.deepEqual(p.calls[0].headers, { "x-paste-encryption-key": "open sesame" });
  assert.equal(p.editor.value, "the secret");
  assert.equal(p.editor.cursor, -1, "nothing is left selected");
  assert.equal(p.editor.mode, "ace/mode/markdown");
  assert.ok(p.shown("view-actions") && !p.shown("unlock-form"));

  await p.click("edit-paste");
  await p.token();
  await p.click("save-paste");
  const sent = p.calls.at(-1);
  assert.equal(sent.headers["x-paste-encryption-key"], "open sesame");
  assert.equal(sent.query.type, "markdown");
});

test("a locked paste that doesn't open says why, and can be tried again (PASTE-5)", async () => {
  const p = await boot(LOCKED);
  for (const [reply, words] of [
    [() => json({}, 404), /doesn't open this paste/],
    [() => json({}, 429), /Too many keys were tried/],
    [() => json({}, 500), /didn't load/],
    [() => new Error("offline"), /Check your connection/],
  ]) {
    p.replies.json = reply;
    p.$("decryption-key").value = "open sesame";
    await p.click("decrypt-paste");
    assert.match(p.message(), words);
    assert.ok(p.shown("unlock-form"));
  }
  const asked = p.calls.length;
  for (const typed of ["  ", "caf\u00e9"]) {
    p.$("decryption-key").value = typed;
    await p.click("decrypt-paste");
  }
  assert.equal(p.calls.length, asked, "a key that can't be right isn't sent");

  p.replies.json = opens;
  p.$("decryption-key").value = "open sesame";
  p.$("decrypt-paste").click();
  p.$("unlock-form").dispatchEvent(new p.win.Event("submit", { cancelable: true }));
  await p.settle();
  assert.equal(p.calls.length, asked + 1, "once at a time");
  assert.equal(p.editor.value, "the secret");
});

test("a wrong key given to the server shows on the page (PASTE-5)", async () => {
  const p = await boot({ ...LOCKED, wrong_key: true });
  assert.equal(p.message(), "That key doesn't open this paste.");
});
