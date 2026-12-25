// Writing a paste: the write token, what is sent, and what can go wrong.
// Test names cite the ids in spec/paste.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, json } from "../helpers.mjs";

/** A new paste with some text in it and the token already given. */
async function writing(answers) {
  const p = await boot({}, answers);
  await p.token();
  p.editor.value = "fn main() {}";
  return p;
}
const saves = (p) => p.calls.filter((c) => c.path === "new");

test("a new paste asks for the token, and saves once it is right (PASTE-3)", async () => {
  const p = await boot();
  assert.ok(p.$("token-dialog").open);
  assert.equal(p.editor.readOnly, false);
  await p.token();
  assert.ok(!p.$("token-dialog").open);
  assert.deepEqual(p.calls[0].headers, { "x-paste-token": "the phrase" });

  p.editor.value = "hello";
  await p.click("save-paste");
  const [sent] = saves(p);
  assert.equal(sent.method, "POST");
  assert.equal(sent.body, "hello");
  assert.deepEqual(sent.query, { type: "text" });
  assert.deepEqual(sent.headers, { "content-type": "text/plain", "x-paste-token": "the phrase" });
  assert.deepEqual(p.went, ["/paste/qwert"]);
});

test("the page goes to the paste it saved", async () => {
  const p = await boot({}, {}, { leaves: true });
  await p.token();
  p.editor.value = "hello";
  await p.click("save-paste");
  assert.equal(p.complaints.length, 1);
  assert.match(p.complaints[0], /navigation/i);
});

test("a wrong token, or one that can't be checked, asks again (PASTE-3)", async () => {
  const p = await boot({}, { token: () => json({}, 401) });
  await p.token("   ");
  assert.equal(p.calls.length, 0, "a blank one is not sent");
  await p.token("nope");
  assert.equal(p.$("token-error").textContent, "That isn't the write token.");
  assert.equal(p.$("token-input").value, "");
  p.replies.token = () => json({}, 500);
  await p.token();
  assert.match(p.$("token-error").textContent, /Try again in a minute/);
  p.replies.token = () => new Error("offline");
  await p.token();
  assert.match(p.$("token-error").textContent, /Check your connection/);
  assert.ok(p.$("token-dialog").open);
});

test("saving without a token asks for it, and goes on once it is given (PASTE-3)", async () => {
  const p = await boot();
  await p.click("token-cancel");
  p.editor.value = "hello";
  await p.click("save-paste");
  assert.ok(p.$("token-dialog").open);
  assert.equal(saves(p).length, 0);
  await p.click("token-cancel");
  await p.token();
  assert.equal(saves(p).length, 0, "canceling forgets the save");
  await p.click("save-paste");
  assert.equal(saves(p).length, 1);
});

test("a paste goes with its type, how long to keep it, and its key (PASTE-4, PASTE-5)", async () => {
  const p = await writing();
  p.$("type-selector").value = "rust";
  p.$("type-selector").dispatchEvent(new p.win.Event("change"));
  assert.equal(p.editor.mode, "ace/mode/rust");
  p.$("keep").value = "3600";
  p.$("encryption-key").value = " open sesame ";
  await p.click("save-paste");
  const [sent] = saves(p);
  assert.deepEqual(sent.query, { type: "rust", ttl_seconds: "3600" });
  assert.equal(sent.headers["x-paste-encryption-key"], "open sesame");
});

test("a key that a header can't carry is refused before anything is sent (PASTE-5)", async () => {
  const p = await writing();
  p.$("encryption-key").value = "caf\u00e9";
  await p.click("save-paste");
  assert.equal(saves(p).length, 0);
  assert.match(p.message(), /English keyboard/);
});

test("an empty paste isn't saved", async () => {
  const p = await writing();
  p.editor.value = " \n";
  await p.click("save-paste");
  assert.equal(saves(p).length, 0);
  assert.equal(p.message(), "There is nothing to save yet.");
});

test("a paste that isn't saved says why, and can be saved again", async () => {
  const p = await writing();
  for (const [reply, words] of [
    [() => json({}, 413), /too big/],
    [() => json({}, 500), /wasn't saved/],
    [() => new Error("offline"), /Check your connection/],
  ]) {
    p.replies.new = reply;
    await p.click("save-paste");
    assert.match(p.message(), words);
    assert.ok(p.$("message").classList.contains("bad"));
    assert.ok(!p.$("save-paste").disabled);
  }
  p.replies.new = () => json({ key: "qwert" });
  await p.click("save-paste");
  assert.equal(p.message(), "");
  assert.deepEqual(p.went, ["/paste/qwert"]);
});

test("a token that stopped working is asked for again, then the paste is saved (PASTE-3)", async () => {
  const p = await writing({ new: () => json({}, 401) });
  await p.click("save-paste");
  assert.equal(p.$("token-error").textContent, "The write token was rejected.");
  p.replies.new = () => json({ key: "qwert" });
  await p.token("the new phrase");
  assert.equal(saves(p).at(-1).headers["x-paste-token"], "the new phrase");
  assert.deepEqual(p.went, ["/paste/qwert"]);
});

test("saving twice at once saves one, and coming back allows another", async () => {
  const p = await writing();
  p.editor.saveKey();
  p.editor.saveKey();
  await p.settle();
  assert.equal(saves(p).length, 1);
  assert.ok(p.$("save-paste").disabled, "until the page is left");
  p.win.dispatchEvent(new p.win.Event("pageshow"));
  await p.click("save-paste");
  assert.equal(saves(p).length, 2);
});
