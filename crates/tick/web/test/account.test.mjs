// Tick accounts in the page under jsdom (spec/tick-accounts.md TACCT-24 and
// TACCT-27): the header, the sign in and recovery code dialogs, and the
// account page, against an in-memory api.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, bootAccountPage, fakeApi, fakeAudio, settle, A } from "../helpers.mjs";

const isOpen = (d) => d.hasAttribute("open");

test("device names, times ago, and plurals", () => {
  assert.equal(A.deviceName("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537 Edg/120"), "Edge on Windows");
  assert.equal(A.deviceName("Mozilla/5.0 (Macintosh; Mac OS X) Safari/605"), "Safari on macOS");
  assert.equal(A.deviceName("Mozilla/5.0 (Linux; Android 14) Chrome/120"), "Chrome on Android");
  assert.equal(A.deviceName("Mozilla/5.0 (X11; CrOS) OPR/100"), "Opera on ChromeOS");
  assert.equal(A.deviceName("Mozilla/5.0 (iPad) FxiOS/120"), "Firefox on iOS");
  assert.equal(A.deviceName("Firefox/120"), "Firefox");
  assert.equal(A.deviceName("X11; Linux"), "Linux");
  assert.equal(A.deviceName("curl/8.0"), "curl/8.0");
  assert.equal(A.deviceName(""), "unknown device");
  assert.equal(A.deviceName(undefined), "unknown device");
  const now = Date.parse("2026-10-13T12:00:00Z");
  assert.equal(A.ago(now - 60e3, now), "within the hour");
  assert.equal(A.ago(now + 60e3, now), "within the hour");
  assert.equal(A.ago(now - 3600e3, now), "1 hour ago");
  assert.equal(A.ago(now - 5 * 3600e3, now), "5 hours ago");
  assert.equal(A.ago(now - 24 * 3600e3, now), "1 day ago");
  assert.equal(A.ago(now - 72 * 3600e3, now), "3 days ago");
  assert.equal(A.plural(1, "watch"), "1 watch");
  assert.equal(A.plural(2, "device"), "2 devices");
});

test("with accounts off the page shows no account controls (TACCT-1)", async () => {
  const api = fakeApi({ enabled: false });
  const p = boot({ api });
  assert.equal(await p.ready, null);
  assert.equal(p.$("account-bar").hidden, true);
  assert.equal(p.$("watches-panel").hidden, true);
  assert.equal(p.$("recordings-panel").hidden, true);
  assert.deepEqual(api.calls.map((c) => c.path), ["/tick/api/me"]);
  assert.equal(p.account.enabled(), false);

  // an unreachable api reads the same
  const down = boot({ api: { fetch: () => Promise.reject(new Error("offline")) } });
  assert.equal(await down.ready, null);
  assert.equal(down.$("account-bar").hidden, true);
});

test("signed out, sign in opens a dialog that switches to sign up and recovery (TACCT-24)", async () => {
  const api = fakeApi();
  const p = boot({ api });
  await p.ready;
  assert.equal(p.$("account-bar").hidden, false);
  assert.equal(p.$("account-user").hidden, true);
  assert.equal(p.$("account-btn").textContent, "sign in");
  assert.equal(p.$("watches-panel").hidden, true, "nothing kept without an account");
  const dialog = p.$("account");
  assert.equal(isOpen(dialog), false);
  p.click("account-btn");
  assert.equal(isOpen(dialog), true);
  assert.equal(p.$("account-title").textContent, "sign in");
  assert.equal(p.$("account-forgot").hidden, false);
  assert.equal(p.$("account-code-row").hidden, true);
  assert.equal(p.$("account-password").getAttribute("autocomplete"), "current-password");
  assert.equal(p.win.document.activeElement, p.$("account-username"));

  p.click("account-switch");
  assert.equal(p.$("account-title").textContent, "create an account");
  assert.equal(p.$("account-submit").textContent, "create account");
  assert.equal(p.$("account-switch").textContent, "have an account? sign in");
  assert.equal(p.$("account-forgot").hidden, true);
  assert.equal(p.$("account-password").getAttribute("autocomplete"), "new-password");
  assert.match(p.$("account-about").textContent, /watches and timings/);
  p.click("account-switch");
  assert.equal(p.$("account-title").textContent, "sign in");
  assert.equal(p.$("account-about").textContent, "");

  p.click("account-forgot");
  assert.equal(p.$("account-title").textContent, "use a recovery code");
  assert.equal(p.$("account-code-row").hidden, false);
  assert.equal(p.$("account-code").required, true);
  assert.equal(p.$("account-password-label").textContent, "new password");

  // the cookie it sets is named in the dialog
  assert.match(dialog.textContent, /sets one cookie/);

  // close clears what was typed in secret, backdrop clicks close too
  p.$("account-password").value = "secret";
  p.$("account-code").value = "abcde";
  p.click("account-close");
  assert.equal(isOpen(dialog), false);
  assert.equal(p.$("account-password").value, "");
  assert.equal(p.$("account-code").value, "");
  p.click("account-btn");
  p.$("account-password").value = "secret";
  p.$("account-title").dispatchEvent(new p.win.MouseEvent("click", { bubbles: true }));
  assert.equal(isOpen(dialog), true, "a click inside the dialog keeps it open");
  dialog.dispatchEvent(new p.win.MouseEvent("click"));
  assert.equal(isOpen(dialog), false);
  // a native dialog closed by escape fires close
  p.$("account-password").value = "secret";
  dialog.dispatchEvent(new p.win.Event("close"));
  assert.equal(p.$("account-password").value, "");
});

test("keys don't reach the page while the sign in dialog is open", async () => {
  const p = boot({ api: fakeApi() });
  fakeAudio(p.win);
  await p.ready;
  p.click("account-btn");
  const key = (k) => p.win.document.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  key(" ");
  key("f");
  await settle();
  assert.equal(p.app.state().running, false);
  assert.equal(p.$("focus-view").hidden, true);
  // closed, the same key starts the mic
  p.click("account-close");
  key(" ");
  await settle();
  assert.equal(p.app.state().running, true);
});

test("signing in loads the page again; a failure says why (TACCT-24)", async () => {
  const api = fakeApi();
  api.db.settings = null;
  const p = boot({ api });
  await p.ready;
  p.click("account-btn");
  p.$("account-username").value = "ada";
  p.$("account-password").value = "wrong horse";
  api.fail["POST /tick/api/login"] = { status: 401, json: { code: "unauthorized", message: "wrong username or password" } };
  p.$("account-form").dispatchEvent(new p.win.Event("submit", { cancelable: true }));
  await settle();
  assert.equal(p.$("account-error").textContent, "wrong username or password");
  assert.equal(p.$("account-submit").disabled, false);
  assert.deepEqual(p.nav.went, []);
  // a failure without a message still says something
  api.fail["POST /tick/api/login"] = { status: 502 };
  p.$("account-form").dispatchEvent(new p.win.Event("submit", { cancelable: true }));
  await settle();
  assert.equal(p.$("account-error").textContent, "request failed (502)");

  delete api.fail["POST /tick/api/login"];
  p.$("account-password").value = "correct horse";
  p.$("account-form").dispatchEvent(new p.win.Event("submit", { cancelable: true }));
  await settle();
  const sent = api.calls.find((c) => c.path === "/tick/api/login" && c.body.password === "correct horse");
  assert.deepEqual(sent.body, { username: "ada", password: "correct horse" });
  assert.equal(isOpen(p.$("account")), false);
  assert.equal(p.$("account-password").value, "");
  assert.deepEqual(p.nav.went, ["/tick"]);
});

test("a new recovery code is shown until it is saved, then the page loads again (TACCT-13)", async () => {
  const api = fakeApi();
  const p = boot({ api });
  await p.ready;
  p.click("account-btn");
  p.click("account-forgot");
  p.$("account-username").value = "ada";
  p.$("account-code").value = "abcde fghjk";
  p.$("account-password").value = "battery staple";
  p.$("account-form").dispatchEvent(new p.win.Event("submit", { cancelable: true }));
  await settle();
  const sent = api.calls.find((c) => c.path === "/tick/api/account/recover");
  assert.equal(sent.body.code, "abcde fghjk");
  const shown = p.$("recovery");
  assert.equal(isOpen(shown), true);
  assert.equal(p.$("recovery-code").textContent, "abcde-fghjk-mnpqr-stvwx-yz012");
  assert.deepEqual(p.nav.went, [], "not before the code is saved");
  // escape doesn't dismiss it
  const cancel = new p.win.Event("cancel", { cancelable: true });
  shown.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);

  let copied = null;
  Object.defineProperty(p.win.navigator, "clipboard", {
    configurable: true,
    value: { writeText: (t) => Promise.resolve((copied = t)) },
  });
  p.click("recovery-copy");
  await settle();
  assert.equal(copied, "abcde-fghjk-mnpqr-stvwx-yz012");
  assert.equal(p.$("recovery-copied").textContent, "copied");
  Object.defineProperty(p.win.navigator, "clipboard", { configurable: true, value: undefined });
  p.click("recovery-copy");
  await settle();
  assert.match(p.$("recovery-copied").textContent, /^copy failed/);

  p.click("recovery-done");
  assert.equal(isOpen(shown), false);
  assert.equal(p.$("recovery-code").textContent, "");
  assert.deepEqual(p.nav.went, ["/tick"]);
  // saying it is saved again does nothing more
  p.click("recovery-done");
  assert.deepEqual(p.nav.went, ["/tick"]);

  // sign up shows its code the same way
  const q = boot({ api: fakeApi() });
  await q.ready;
  q.click("account-btn");
  q.click("account-switch");
  q.$("account-username").value = "grace";
  q.$("account-password").value = "hunter222";
  q.$("account-form").dispatchEvent(new q.win.Event("submit", { cancelable: true }));
  await settle();
  assert.equal(isOpen(q.$("recovery")), true);
});

test("signed in, the header names the account and signs out (TACCT-24)", async () => {
  const api = fakeApi({ me: "ada" });
  const p = boot({ api });
  await p.ready;
  assert.equal(p.$("account-user").hidden, false);
  assert.equal(p.$("account-user").textContent, "signed in as ada");
  assert.equal(p.$("account-user").getAttribute("href"), "/tick/account");
  assert.equal(p.$("account-btn").textContent, "sign out");
  assert.equal(p.account.me().username, "ada");
  api.fail["POST /tick/api/logout"] = { status: 500, json: { message: "database error" } };
  p.click("account-btn");
  await settle();
  assert.equal(p.$("account-user").textContent, "sign out failed: database error");
  assert.deepEqual(p.nav.went, []);
  delete api.fail["POST /tick/api/logout"];
  p.click("account-btn");
  await settle();
  assert.deepEqual(p.nav.went, ["/tick"]);
  assert.equal(api.db.me, null);
});

// ---------------------------------------------------------------------------
// the account page (TACCT-27)
// ---------------------------------------------------------------------------

test("the account page offers sign in to a signed out browser", async () => {
  const p = bootAccountPage({ api: fakeApi() });
  await p.ready;
  assert.equal(p.$("acct-anon").hidden, false);
  assert.equal(p.$("acct-body").hidden, true);
  p.click("acct-signin");
  assert.equal(isOpen(p.$("account")), true);
});

test("the account page lists devices to sign out one at a time or all at once", async () => {
  const api = fakeApi({ me: "ada" });
  api.db.watches.push({ id: 3, name: "seiko" });
  const p = bootAccountPage({ api });
  await p.ready;
  assert.equal(p.$("acct-anon").hidden, true);
  assert.equal(p.$("acct-body").hidden, false);
  assert.equal(p.$("acct-username").textContent, "ada");
  assert.equal(p.$("pw-username").value, "ada");
  assert.equal(p.$("acct-summary").textContent, "(1 watch, 0 timings, 0 recordings)");
  assert.equal(p.$("sessions-text").textContent, "Signed in on 2 devices, including this one.");
  assert.match(p.$("recovery-status").textContent, /^You have a recovery code/);
  const items = [...p.$("acct-devices").children];
  assert.equal(items[0].textContent, "Firefox on Linux this device");
  assert.equal(items[0].querySelector("button"), null, "this device signs out from the header");
  assert.match(items[1].textContent, /^Safari on iOS last used 3 days ago/);
  assert.equal(items[1].title, api.db.devices[1].agent);

  api.fail["POST /tick/api/account/sign-out-device"] = { status: 404, json: { message: "no such device" } };
  items[1].querySelector("button").dispatchEvent(new p.win.MouseEvent("click"));
  await settle();
  assert.equal(p.$("sessions-error").textContent, "no such device");
  delete api.fail["POST /tick/api/account/sign-out-device"];
  items[1].querySelector("button").dispatchEvent(new p.win.MouseEvent("click"));
  await settle();
  assert.equal(p.$("acct-devices").children.length, 1);
  assert.equal(p.$("sessions-submit").disabled, true);

  api.db.devices.push({ id: 4, agent: "", last_used: new Date().toISOString(), current: false });
  await p.page.refresh();
  assert.equal(p.$("sessions-submit").disabled, false);
  api.fail["POST /tick/api/account/sign-out-others"] = { status: 500, json: { message: "database error" } };
  p.click("sessions-submit");
  await settle();
  assert.equal(p.$("sessions-error").textContent, "database error");
  delete api.fail["POST /tick/api/account/sign-out-others"];
  p.click("sessions-submit");
  await settle();
  assert.equal(p.$("sessions-error").textContent, "signed out 1 other device");
  assert.equal(p.$("acct-devices").children.length, 1);

  // without a recovery code, it says to make one
  api.db.recovery = false;
  await p.page.refresh();
  assert.match(p.$("recovery-status").textContent, /^You have no recovery code/);
  // a failed load says why
  api.fail["GET /tick/api/account"] = { status: 500, json: { message: "database error" } };
  await p.page.refresh();
  assert.equal(p.$("acct-error").textContent, "database error");
  delete api.fail["GET /tick/api/account"];
  await p.page.refresh();
  assert.equal(p.$("acct-error").textContent, "");
});

test("the account page changes the username and password", async () => {
  const api = fakeApi({ me: "ada" });
  const p = bootAccountPage({ api });
  await p.ready;
  p.$("un-new").value = "lovelace";
  p.$("un-password").value = "correct horse";
  api.fail["POST /tick/api/account/username"] = { status: 409, json: { message: "that username is taken" } };
  p.submit("username-form");
  await settle();
  assert.equal(p.$("un-error").textContent, "that username is taken");
  assert.equal(p.$("un-submit").disabled, false);
  delete api.fail["POST /tick/api/account/username"];
  p.submit("username-form");
  await settle();
  assert.equal(p.$("un-error").textContent, "username is now lovelace");
  assert.equal(p.$("un-new").value, "");
  assert.equal(p.$("un-password").value, "");
  assert.equal(p.$("account-user").textContent, "signed in as lovelace");
  await settle();
  assert.equal(p.$("acct-username").textContent, "lovelace");

  p.$("pw-current").value = "correct horse";
  p.$("pw-new").value = "battery staple";
  api.fail["POST /tick/api/account/password"] = { status: 401, json: { message: "wrong password" } };
  p.submit("password-form");
  await settle();
  assert.equal(p.$("pw-error").textContent, "wrong password");
  assert.equal(p.$("pw-current").value, "correct horse", "kept to fix and send again");
  delete api.fail["POST /tick/api/account/password"];
  p.submit("password-form");
  await settle();
  const sent = api.calls.filter((c) => c.path === "/tick/api/account/password").pop();
  assert.deepEqual(sent.body, { current: "correct horse", new: "battery staple" });
  assert.equal(p.$("pw-error").textContent, "password changed; other devices are signed out");
  assert.equal(p.$("pw-current").value, "");
  assert.equal(p.$("pw-new").value, "");
});

test("the account page makes a new recovery code and deletes the account", async () => {
  const api = fakeApi({ me: "ada" });
  const p = bootAccountPage({ api });
  await p.ready;
  p.$("recovery-password").value = "correct horse";
  p.submit("recovery-form");
  await settle();
  assert.equal(p.$("recovery-password").value, "");
  assert.equal(isOpen(p.$("recovery")), true);
  assert.equal(p.$("recovery-code").textContent, "zzzzz-zzzzz-zzzzz-zzzzz-zzzzz");
  const loads = api.calls.filter((c) => c.path === "/tick/api/account").length;
  p.click("recovery-done");
  await settle();
  assert.equal(api.calls.filter((c) => c.path === "/tick/api/account").length, loads + 1, "the page reloads its details");
  api.fail["POST /tick/api/account/recovery"] = { status: 401, json: { message: "wrong password" } };
  p.submit("recovery-form");
  await settle();
  assert.equal(p.$("recovery-error").textContent, "wrong password");

  // deleting asks first
  p.$("delete-password").value = "correct horse";
  p.nav.confirms.push(false);
  p.submit("delete-form");
  await settle();
  assert.equal(api.calls.some((c) => c.path === "/tick/api/account/delete"), false);
  api.fail["POST /tick/api/account/delete"] = { status: 401, json: { message: "wrong password" } };
  p.submit("delete-form");
  await settle();
  assert.equal(p.$("delete-error").textContent, "wrong password");
  delete api.fail["POST /tick/api/account/delete"];
  p.submit("delete-form");
  await settle();
  assert.deepEqual(p.nav.went, ["/tick"]);
});
