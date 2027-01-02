import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, flush, JAMES, at, H, D } from "../helpers.mjs";

const ALONE = { ...JAMES, partner: null };

test("without a session the page offers sign in and hides the tabs", async (t) => {
  const page = await boot({ me: null });
  t.after(page.stop);
  assert.ok(page.$("signin-form"));
  assert.equal(page.$("tabs").hidden, true);
  assert.equal(page.$("household-form"), null);
});

test("signing in posts an address or a username, and the password, then shows home", async (t) => {
  const page = await boot({ me: null, routes: { "POST /nod/api/login": () => {
    page.route("GET /nod/api/me", [200, JAMES]);
    return [200, { ok: true }];
  } } });
  t.after(page.stop);
  assert.match(page.text("#signin-form"), /Email or username Password sign in/);
  const who = page.q("#signin-form [name=username]");
  // an address as long as any fits, on a keyboard with an @
  assert.equal(who.maxLength, 254);
  assert.equal(who.getAttribute("inputmode"), "email");
  who.value = "james";
  page.q("#signin-form [name=password]").value = "correct horse";
  await page.submit("#signin-form");
  assert.deepEqual(page.last("POST /nod/api/login").body, { username: "james", password: "correct horse" });
  assert.equal(page.last("POST /nod/api/login").headers["Content-Type"], "application/json");
  assert.equal(page.$("tabs").hidden, false);
  assert.equal(page.q("#tabs [aria-current=page]").dataset.tab, "mine");
});

test("a wrong password says why and stays on sign in", async (t) => {
  const page = await boot({ me: null, routes: { "POST /nod/api/login": [401, { code: "wrong_login", message: "wrong username or password" }] } });
  t.after(page.stop);
  page.$("signin-form").elements.username.value = "james";
  await page.submit("#signin-form");
  assert.equal(page.toast(), "wrong username or password");
  // the same form, with what was typed
  assert.equal(page.$("signin-form").elements.username.value, "james");
});

test("the tag nods to let someone in and shakes its head at a wrong password", async (t) => {
  const page = await boot({ me: null, reducedMotion: false, routes: { "POST /nod/api/login": [401, { code: "wrong_login", message: "wrong username or password" }] } });
  t.after(page.stop);
  const door = page.q(".door");
  await page.submit("#signin-form");
  assert.ok(door.classList.contains("shaking"));
  await new Promise((res) => setTimeout(res, 550));
  assert.ok(!door.classList.contains("shaking"), "ready to do it again");

  page.route("POST /nod/api/login", () => {
    page.route("GET /nod/api/me", [200, JAMES]);
    return [200, { ok: true }];
  });
  await page.submit("#signin-form");
  assert.ok(door.classList.contains("nodding"));
  assert.ok(page.$("signin-form").querySelector("button").disabled);
  await new Promise((res) => setTimeout(res, 950));
  assert.match(page.text(), /Nothing open/);
});

test("a locked account shows the server's message", async (t) => {
  const page = await boot({ me: null, routes: { "POST /nod/api/login": [429, { code: "locked", message: "too many wrong passwords, try again in a few minutes" }] } });
  t.after(page.stop);
  await page.submit("#signin-form");
  assert.equal(page.toast(), "too many wrong passwords, try again in a few minutes");
});

const CODE = "abcde-fghjk-mnpqr-stvwx-yz012";
const WRONG_CODE = [401, { code: "wrong_login", message: "wrong email, username, or recovery code" }];

/** Fill the form that starts a household, and send it. */
async function startHousehold(page) {
  const f = page.$("household-form");
  f.elements.name.value = "James";
  if (f.elements.username) f.elements.username.value = "james";
  f.elements.password.value = "correct horse";
  await page.submit("#household-form");
}

test("anyone can start a household, which sends this device's time zone", async (t) => {
  const page = await boot({ me: null, routes: { "POST /nod/api/household": () => {
    page.route("GET /nod/api/me", [200, ALONE]);
    return [200, { ok: true, recovery_code: CODE }];
  } } });
  t.after(page.stop);
  await page.click("create your account");
  assert.equal(page.path(), "/nod/start");
  assert.equal(page.$("signin-form"), null);
  assert.match(page.text(), /^Create your account. nod is for two people who check with each other before buying something for themselves. You get a link to send your partner, and can start asking once they've joined./);
  assert.match(page.text(), /If your partner sent you a link, open that instead. Have an account already\? sign in$/);
  assert.equal(page.button("create your account").type, "submit");
  await startHousehold(page);
  const { tz, ...body } = page.last("POST /nod/api/household").body;
  assert.deepEqual(body, { name: "James", username: "james", password: "correct horse" });
  assert.ok(tz.length > 0);
  // the code is shown until they say it's saved
  assert.match(page.text(), /^Save your recovery code. If you forget your password, this sets a new one./);
  assert.doesNotMatch(page.text(), /The one you had/);
  assert.equal(page.text("#recovery-code"), CODE);
  await page.app.refresh();
  assert.ok(page.$("recovery-code"));
  await page.click("copy");
  assert.deepEqual(page.clipboard, [CODE]);
  assert.equal(page.toast(), "Copied.");
  // with nobody to ask yet, the page is the invite
  await page.click("I saved it");
  assert.equal(page.path(), "/nod");
  assert.ok(page.$("invite-btn"));
  assert.equal(page.$("tabs").hidden, true);
  assert.match(page.text(), /If nobody joins, nod deletes your household after 30 days without you./);
});

test("signing up takes the code sent to an address, where the server can", async (t) => {
  const page = await boot({ path: "/nod/start", me: null, routes: {
    "GET /nod/api/recover": [200, { email: true, username: false }],
    "POST /nod/api/household": [200, { ok: true, code_sent: true, minutes: 15 }],
  } });
  t.after(page.stop);
  // the address is what they sign in with, and a password manager keeps
  assert.match(page.text("#household-form"), /Your name what your partner sees Email You sign in with it. nod sends a code there to check it. Your partner doesn't see it. Password /);
  assert.equal(page.$("household-form").elements.username, undefined);
  assert.equal(page.$("household-form").elements.email.getAttribute("autocomplete"), "username");
  page.$("household-form").elements.email.value = "me@mail.test ";
  await startHousehold(page);
  const { tz, ...first } = page.last("POST /nod/api/household").body;
  const typed = { name: "James", email: "me@mail.test", password: "correct horse" };
  assert.deepEqual(first, typed);
  assert.match(page.text(), /^Check your email. nod sent a code to me@mail.test. It works once, for 15 minutes./);
  assert.equal(page.$("household-form"), null);
  assert.equal(page.doc.activeElement, page.$("sign-up-code-form").elements.code);

  // the form is as they left it, to put something right
  await page.click("go back");
  assert.equal(page.$("household-form").elements.name.value, "James");
  page.$("household-form").elements.email.value = "you@mail.test";
  await page.submit("#household-form");
  assert.match(page.text(), /nod sent a code to you@mail.test./);

  // another takes its place
  const f = page.$("sign-up-code-form");
  f.elements.code.value = "old";
  await page.click("send another code");
  assert.deepEqual(page.last("POST /nod/api/household").body, { ...typed, email: "you@mail.test", tz });
  assert.equal(page.toast(), "Code sent. The one before it doesn't work anymore.");
  assert.equal(f.elements.code.value, "");

  page.route("POST /nod/api/household", [400, { code: "invalid", message: "that code is wrong or has ended" }]);
  f.elements.code.value = "abcd-efgh";
  await page.submit("#sign-up-code-form");
  assert.equal(page.toast(), "that code is wrong or has ended");
  assert.equal(page.$("sign-up-code-form").elements.code.value, "abcd-efgh");
  await page.app.refresh();
  assert.ok(page.$("sign-up-code-form"));

  page.route("POST /nod/api/household", () => {
    page.route("GET /nod/api/me", [200, ALONE]);
    return [200, { ok: true, recovery_code: CODE }];
  });
  await page.submit("#sign-up-code-form");
  assert.deepEqual(page.last("POST /nod/api/household").body, { ...typed, email: "you@mail.test", tz, code: "abcd-efgh" });
  assert.equal(page.text("#recovery-code"), CODE);
  await page.click("I saved it");
  assert.ok(page.$("invite-btn"));
});

test("joining as someone new takes the code sent to an address", async (t) => {
  const page = await boot({ path: "/nod/join/tok", me: null, routes: {
    "GET /nod/api/invite/tok": [200, { from: "Alex" }],
    "GET /nod/api/recover": [200, { email: true, username: false }],
    "POST /nod/api/join": [200, { ok: true, code_sent: true, minutes: 15 }],
  } });
  t.after(page.stop);
  const f = page.$("join-form");
  assert.equal(f.elements.username, undefined);
  for (const [k, v] of Object.entries({ name: "James", email: "me@mail.test", password: "correct horse" })) f.elements[k].value = v;
  await page.submit("#join-form");
  await page.click("go back");
  assert.match(page.text(), /^Alex would like your nod./);
  await page.submit("#join-form");
  page.$("sign-up-code-form").elements.code.value = "abcd-efgh";
  page.route("POST /nod/api/join", () => {
    page.route("GET /nod/api/me", [200, JAMES]);
    return [200, { ok: true }];
  });
  await page.submit("#sign-up-code-form");
  assert.deepEqual(page.last("POST /nod/api/join").body,
    { token: "tok", name: "James", email: "me@mail.test", password: "correct horse", code: "abcd-efgh" });
  assert.equal(page.path(), "/nod");
  assert.match(page.text(), /Nothing open/);
});

// a phone may drop the page while they look for the email
test("a sign up that waits for its code is still there when the page is loaded again", async (t) => {
  const sent = (minutes) => ({
    "GET /nod/api/recover": [200, { email: true, username: false }],
    "POST /nod/api/household": [200, { ok: true, code_sent: true, minutes }],
  });
  const first = await boot({ path: "/nod/start", me: null, routes: sent(15) });
  t.after(first.stop);
  first.$("household-form").elements.email.value = "me@mail.test";
  await startHousehold(first);
  const { session } = first;
  assert.doesNotMatch([...session.items.values()].join(), /correct horse/);

  const page = await boot({ path: "/nod/start", me: null, session, routes: sent(15) });
  t.after(page.stop);
  assert.match(page.text(), /^Check your email. nod sent a code to me@mail.test. It works once, for 15 minutes./);
  assert.match(page.text(), /Your password wasn't kept, so type it again./);
  const f = page.$("sign-up-code-form");
  // another is sent once the password is there, as the first was
  await page.click("send another code");
  assert.equal(page.callsTo("POST /nod/api/household").length, 0);
  f.elements.password.value = "correct horse";
  await page.click("send another code");
  const { tz, ...body } = page.last("POST /nod/api/household").body;
  assert.deepEqual(body, { name: "James", email: "me@mail.test", password: "correct horse" });
  assert.ok(tz);
  f.elements.code.value = "abcd-efgh";
  page.route("POST /nod/api/household", () => {
    page.route("GET /nod/api/me", [200, ALONE]);
    return [200, { ok: true, recovery_code: CODE }];
  });
  await page.submit("#sign-up-code-form");
  assert.deepEqual(page.last("POST /nod/api/household").body, { ...body, tz, code: "abcd-efgh" });
  await page.click("I saved it");
  assert.ok(page.$("invite-btn"));
  // it isn't kept for who signs up here next
  assert.doesNotMatch([...session.items.values()].join(), /mail.test/);
});

test("the form has what was typed once the code it waited for has ended, or to go back to", async (t) => {
  const routes = {
    "GET /nod/api/recover": [200, { email: true, username: false }],
    "POST /nod/api/household": [200, { ok: true, code_sent: true, minutes: 0 }],
  };
  const first = await boot({ path: "/nod/start", me: null, routes });
  t.after(first.stop);
  first.$("household-form").elements.email.value = "me@mail.test";
  await startHousehold(first);
  const ended = await boot({ path: "/nod/start", me: null, session: first.session, routes });
  t.after(ended.stop);
  const typed = (page) => ["name", "email", "password"].map((n) => page.$("household-form").elements[n].value);
  assert.deepEqual(typed(ended), ["James", "me@mail.test", ""]);

  ended.route("POST /nod/api/household", [200, { ok: true, code_sent: true, minutes: 15 }]);
  ended.$("household-form").elements.password.value = "correct horse";
  await ended.submit("#household-form");
  const page = await boot({ path: "/nod/start", me: null, session: first.session, routes });
  t.after(page.stop);
  await page.click("go back");
  assert.deepEqual(typed(page), ["James", "me@mail.test", ""]);
  // which starts over
  const again = await boot({ path: "/nod/start", me: null, session: first.session, routes });
  t.after(again.stop);
  assert.deepEqual(typed(again), ["", "", ""]);
});

test("joining goes on after the page is loaded again, with the same invite", async (t) => {
  const routes = {
    "GET /nod/api/invite/tok": [200, { from: "Alex" }],
    "GET /nod/api/invite/other": [200, { from: "Sam" }],
    "GET /nod/api/recover": [200, { email: true, username: false }],
    "POST /nod/api/join": [200, { ok: true, code_sent: true, minutes: 15 }],
  };
  const first = await boot({ path: "/nod/join/tok", me: null, routes });
  t.after(first.stop);
  for (const [k, v] of Object.entries({ name: "James", email: "me@mail.test", password: "correct horse" })) first.$("join-form").elements[k].value = v;
  await first.submit("#join-form");
  for (const path of ["/nod/join/other", "/nod/start"]) {
    const page = await boot({ path, me: null, session: first.session, routes });
    t.after(page.stop);
    assert.equal(page.$("sign-up-code-form"), null, path);
  }
  const page = await boot({ path: "/nod/join/tok", me: null, session: first.session, routes });
  t.after(page.stop);
  const f = page.$("sign-up-code-form");
  f.elements.password.value = "correct horse";
  f.elements.code.value = "abcd-efgh";
  page.route("POST /nod/api/join", () => {
    page.route("GET /nod/api/me", [200, JAMES]);
    return [200, { ok: true }];
  });
  await page.submit("#sign-up-code-form");
  assert.deepEqual(page.last("POST /nod/api/join").body,
    { token: "tok", name: "James", email: "me@mail.test", password: "correct horse", code: "abcd-efgh" });
  assert.match(page.text(), /Nothing open/);
});

test("a code to set a password is still waited for when the page is loaded again", async (t) => {
  const routes = {
    "GET /nod/api/recover": [200, { email: true, username: false }],
    "POST /nod/api/recover/email": [200, { ok: true, minutes: 15 }],
  };
  const first = await boot({ path: "/nod/recover", me: null, routes });
  t.after(first.stop);
  first.$("email-reset-form").elements.who.value = "me@mail.test";
  await first.submit("#email-reset-form");
  const page = await boot({ path: "/nod/recover", me: null, session: first.session, routes });
  t.after(page.stop);
  assert.match(page.text(), /^Check your email. If the account has an email address, a code is on its way there. It works once, for 15 minutes./);
  assert.equal(page.$("recover-form").elements.username.value, "me@mail.test");
  // another can be asked for, for someone else too
  await page.click("ask for another code");
  assert.equal(page.$("email-reset-form").elements.who.value, "me@mail.test");
  const again = await boot({ path: "/nod/recover", me: null, session: first.session, routes });
  t.after(again.stop);
  assert.equal(again.$("email-reset-form").elements.who.value, "");
});

test("signing up works where the browser keeps nothing", async (t) => {
  const broken = () => { throw new Error("denied"); };
  const page = await boot({ path: "/nod/start", me: null, session: { getItem: broken, setItem: broken, removeItem: broken }, routes: {
    "GET /nod/api/recover": [200, { email: true, username: false }],
    "POST /nod/api/household": [200, { ok: true, code_sent: true, minutes: 15 }],
  } });
  t.after(page.stop);
  page.$("household-form").elements.email.value = "me@mail.test";
  await startHousehold(page);
  assert.ok(page.$("sign-up-code-form"));
  await page.click("go back");
  assert.equal(page.$("household-form").elements.name.value, "James");
});

test("a server that doesn't say so still takes a username", async (t) => {
  const page = await boot({ path: "/nod/start", me: null, routes: {
    "GET /nod/api/recover": [200, { email: true }],
    "POST /nod/api/household": () => {
      page.route("GET /nod/api/me", [200, ALONE]);
      return [200, { ok: true, recovery_code: CODE }];
    },
  } });
  t.after(page.stop);
  assert.match(page.text("#household-form"), /Email nod sends a code there to check it. Your partner doesn't see it. Username to sign in with, no spaces/);
  assert.equal(page.$("household-form").elements.email.getAttribute("autocomplete"), "email");
  page.$("household-form").elements.email.value = "me@mail.test";
  await startHousehold(page);
  assert.equal(page.last("POST /nod/api/household").body.username, "james");
  assert.equal(page.text("#recovery-code"), CODE);
});

test("a taken username keeps the form as it was", async (t) => {
  const page = await boot({ path: "/nod/start", me: null, routes: { "POST /nod/api/household": [409, { code: "taken", message: "that username is taken" }] } });
  t.after(page.stop);
  await startHousehold(page);
  assert.equal(page.toast(), "that username is taken");
  assert.equal(page.$("household-form").elements.name.value, "James");
  await page.click("sign in");
  assert.equal(page.path(), "/nod/sign-in");
  assert.equal(page.doc.title, "sign in - nod");
  assert.ok(page.$("signin-form"));
});

test("a server that gives no recovery code goes straight on", async (t) => {
  const page = await boot({ path: "/nod/start", me: null, routes: { "POST /nod/api/household": () => {
    page.route("GET /nod/api/me", [200, ALONE]);
    return [200, { ok: true }];
  } } });
  t.after(page.stop);
  await startHousehold(page);
  assert.ok(page.$("invite-btn"));
});

test("the ways in lead home for someone who is in", async (t) => {
  for (const path of ["/nod/sign-in", "/nod/start", "/nod/recover"]) {
    const page = await boot({ path });
    t.after(page.stop);
    assert.equal(page.path(), "/nod");
    assert.match(page.text(), /Nothing open/);
  }
  const alone = await boot({ path: "/nod/start", me: ALONE });
  t.after(alone.stop);
  assert.equal(alone.path(), "/nod");
  assert.ok(alone.$("invite-btn"));
});

test("what nod is can be read before signing in, starting, or joining", async (t) => {
  const invite = { "GET /nod/api/invite/tok": [200, { from: "Alex" }] };
  // each is the server's page, not one of the app's
  const toAbout = (page) => page.qa('a[href^="/nod/about"]').filter((a) => !a.hasAttribute("data-nav")).map((a) => a.textContent);
  // someone who signs up has just come from it
  for (const [path, ...links] of [["/nod", "See how it works"], ["/nod/sign-in", "See how it works"], ["/nod/start"],
    ["/nod/join/tok", "See how it works and what it keeps"], ["/nod/agents", "what nod is"]]) {
    const page = await boot({ path, me: null, routes: invite });
    t.after(page.stop);
    assert.deepEqual(toAbout(page), links, path);
    // and so does the app's name, as the server has a page for them there
    assert.equal(page.q(".brand").hasAttribute("data-nav"), false, path);
  }
  const inside = await boot();
  t.after(inside.stop);
  assert.deepEqual(toAbout(inside), []);
  assert.equal(inside.q(".brand").hasAttribute("data-nav"), true);
  // an app that sent them here is answered first
  const app = await boot({ path: "/nod/connect?client_id=x", me: null });
  t.after(app.stop);
  assert.deepEqual(toAbout(app), []);
});

test("leaving a code that isn't saved asks first", async (t) => {
  const page = await boot({ path: "/nod/start", me: null, confirmAnswer: false,
    routes: { "POST /nod/api/household": [200, { ok: true, recovery_code: CODE }] } });
  t.after(page.stop);
  await startHousehold(page);
  await page.click(page.q(".brand"));
  assert.deepEqual(page.confirms, ["Leave without saving your code?"]);
  assert.ok(page.$("recovery-code"));
});

test("a code that can't be copied is picked out to copy by hand", async (t) => {
  const page = await boot({ path: "/nod/start", me: null, clipboardFails: true, routes: { "POST /nod/api/household": [200, { ok: true, recovery_code: CODE }] } });
  t.after(page.stop);
  await startHousehold(page);
  await page.click("copy");
  assert.equal(page.toast(), "Copy the code by hand.");
  assert.equal(String(page.doc.getSelection()), CODE);
});

test("a recovery code sets a new password and comes with another", async (t) => {
  const page = await boot({ me: null, routes: { "POST /nod/api/recover": WRONG_CODE } });
  t.after(page.stop);
  // a server a deploy hasn't reached yet doesn't say if it emails codes
  await page.click("set a new password");
  assert.equal(page.path(), "/nod/recover");
  assert.equal(page.$("email-reset-form"), null);
  const f = page.$("recover-form");
  f.elements.username.value = "james";
  f.elements.code.value = CODE;
  f.elements.password.value = "new horse battery";
  await page.submit("#recover-form");
  assert.equal(page.toast(), "wrong email, username, or recovery code");
  assert.equal(page.$("recover-form").elements.code.value, CODE);

  page.route("POST /nod/api/recover", () => {
    page.route("GET /nod/api/me", [200, JAMES]);
    return [200, { ok: true, recovery_code: "zzzzz-fghjk-mnpqr-stvwx-yz012" }];
  });
  await page.submit("#recover-form");
  assert.deepEqual(page.last("POST /nod/api/recover").body, { username: "james", code: CODE, password: "new horse battery" });
  assert.equal(page.toast(), "Password set.");
  assert.equal(page.text("#recovery-code"), "zzzzz-fghjk-mnpqr-stvwx-yz012");
  assert.match(page.text(), /The one you had doesn't work anymore./);
  await page.click("I saved it");
  assert.equal(page.path(), "/nod");
  assert.match(page.text(), /Nothing open/);
});

test("a code to set a new password is emailed where the server can", async (t) => {
  const page = await boot({ path: "/nod/recover", me: null, routes: {
    "GET /nod/api/recover": [200, { email: true }],
    "POST /nod/api/recover/email": [429, { code: "slow_down", message: "too many tries, wait a little" }],
  } });
  t.after(page.stop);
  assert.equal(page.$("recover-form"), null);
  page.$("email-reset-form").elements.who.value = " me@mail.test ";
  await page.submit("#email-reset-form");
  assert.equal(page.toast(), "too many tries, wait a little");
  page.route("POST /nod/api/recover/email", [200, { ok: true, minutes: 15 }]);
  await page.submit("#email-reset-form");
  assert.deepEqual(page.last("POST /nod/api/recover/email").body, { who: " me@mail.test " });
  // it doesn't say that there is such an account
  assert.match(page.text(), /^Check your email. If the account has an email address, a code is on its way there. It works once, for 15 minutes./);
  const f = page.$("recover-form");
  assert.equal(f.elements.username.value, "me@mail.test");
  assert.equal(page.doc.activeElement, f.elements.code);
  f.elements.code.value = "abcd-efgh";
  f.elements.password.value = "new horse battery";
  page.route("POST /nod/api/recover", () => {
    page.route("GET /nod/api/me", [200, JAMES]);
    return [200, { ok: true }];
  });
  await page.submit("#recover-form");
  assert.deepEqual(page.last("POST /nod/api/recover").body, { username: "me@mail.test", code: "abcd-efgh", password: "new horse battery" });
  assert.equal(page.toast(), "Password set.");
  assert.match(page.text(), /Nothing open/);
});

test("a recovery code works where codes are emailed too", async (t) => {
  const page = await boot({ path: "/nod/recover", me: null, routes: { "GET /nod/api/recover": [200, { email: true }] } });
  t.after(page.stop);
  await page.click("use your recovery code");
  assert.match(page.text(), /^Use your recovery code./);
  assert.match(page.text("#recover-form"), /Email or username Recovery code/);
  assert.equal(page.$("recover-form").elements.username.value, "");
  assert.equal(page.$("recover-form").elements.username.maxLength, 254);
  assert.equal(page.$("recover-form").elements.code.hasAttribute("autocomplete"), false);
});

test("an invite makes a link to share or copy", async (t) => {
  const page = await boot({ me: ALONE, routes: { "POST /nod/api/invite": [200, { url: "https://kominick.com/nod/join/tok", days: 7 }] } });
  t.after(page.stop);
  assert.match(page.text(), /Invite your partner/);
  await page.click(page.$("invite-btn"));
  assert.equal(page.q(".link-out").value, "https://kominick.com/nod/join/tok");
  assert.match(page.text(), /works once, for 7 days/);
  assert.equal(page.$("invite-btn").textContent, "make a new link");
  await page.click("copy");
  assert.deepEqual(page.clipboard, ["https://kominick.com/nod/join/tok"]);
  assert.equal(page.toast(), "Copied.");
});

test("an invite takes the password a while after signing in", async (t) => {
  const page = await boot({ me: ALONE, routes: { "POST /nod/api/invite": [403, { code: "password", message: "enter your nod password to allow this" }] } });
  t.after(page.stop);
  assert.equal(page.$("invite-form").elements.password, undefined);
  // the page was opened before it took one
  page.route("GET /nod/api/invite", [200, { expires: null, password: true }]);
  await page.click(page.$("invite-btn"));
  assert.equal(page.toast(), "enter your nod password to allow this");
  const field = () => page.$("invite-form").elements.password;
  field().value = "nope";
  page.route("POST /nod/api/invite", [401, { code: "wrong_password", message: "that isn't your current password" }]);
  await page.submit("#invite-form");
  assert.equal(page.toast(), "that isn't your current password");
  assert.equal(page.q(".link-out"), null);
  assert.equal(field().value, "nope");
  field().value = "correct horse";
  page.route("POST /nod/api/invite", [200, { url: "https://x/nod/join/t", days: 7 }]);
  await page.submit("#invite-form");
  assert.deepEqual(page.last("POST /nod/api/invite").body, { password: "correct horse" });
  assert.equal(page.q(".link-out").value, "https://x/nod/join/t");
  assert.equal(field().value, "");
});

test("the invite page says when a link is already out", async (t) => {
  const page = await boot({ me: ALONE, routes: { "GET /nod/api/invite": [200, { expires: "2026-12-23T18:00:00Z" }] } });
  t.after(page.stop);
  assert.match(page.text(), /The link you made works until Dec 23. It can't be shown again, and a new one replaces it./);
  assert.equal(page.$("invite-btn").textContent, "make a new link");
});

test("the invite page moves on once the partner joins, keeping its link until then", async (t) => {
  const page = await boot({ me: ALONE, routes: { "POST /nod/api/invite": [200, { url: "https://x/nod/join/t", days: 7 }] } });
  t.after(page.stop);
  await page.click(page.$("invite-btn"));
  await page.app.refresh();
  assert.equal(page.q(".link-out").value, "https://x/nod/join/t");
  page.route("GET /nod/api/me", "offline");
  await page.app.refresh();
  assert.ok(page.q(".link-out"));
  page.route("GET /nod/api/me", [200, JAMES]);
  await page.app.refresh();
  assert.equal(page.toast(), "Alex joined.");
  assert.equal(page.$("tabs").hidden, false);
  assert.match(page.text(), /Nothing open/);
});

test("an invite opened by the one who made it offers no sign up", async (t) => {
  const page = await boot({ path: "/nod/join/tok", me: ALONE, routes: { "GET /nod/api/invite/tok": [200, { from: "James" }] } });
  t.after(page.stop);
  assert.match(page.text(), /You're signed in as James. This invite is for your partner./);
  assert.equal(page.$("join-form"), null);
});

test("a wrong current password says so and keeps the page", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/account/password": [401, { code: "wrong_password", message: "that isn't your current password" }],
  } });
  t.after(page.stop);
  page.$("password-form").elements.new.value = "new one!!";
  await page.submit("#password-form");
  assert.equal(page.toast(), "that isn't your current password");
  assert.equal(page.$("password-form").elements.new.value, "new one!!");
});

test("a failed copy points at the box", async (t) => {
  const page = await boot({ me: ALONE, clipboardFails: true, routes: { "POST /nod/api/invite": [200, { url: "https://x/nod/join/t", days: 7 }] } });
  t.after(page.stop);
  await page.click(page.$("invite-btn"));
  await page.click("copy");
  assert.equal(page.toast(), "Copy the link from the box.");
});

test("phones share the link instead, and a closed share sheet is quiet", async (t) => {
  const page = await boot({ me: ALONE, share: "cancel", routes: { "POST /nod/api/invite": [200, { url: "https://x/nod/join/t", days: 7 }] } });
  t.after(page.stop);
  await page.click(page.$("invite-btn"));
  await page.click("share");
  assert.deepEqual(page.shared, [{ url: "https://x/nod/join/t",
    text: "I'd like to check with you before I buy things. Would you be my second opinion?" }]);
  assert.equal(page.toast(), null);
});

test("an invite link shows who sent it and joins", async (t) => {
  const page = await boot({
    path: "/nod/join/tok",
    me: null,
    routes: {
      "GET /nod/api/invite/tok": [200, { from: "Alex" }],
      "POST /nod/api/join": () => {
        page.route("GET /nod/api/me", [200, JAMES]);
        return [200, { ok: true }];
      },
    },
  });
  t.after(page.stop);
  // an ask for help, not a claim on their spending
  assert.match(page.text(), /^Alex would like your nod. Before buying something for themselves, Alex wants to check with you first./);
  const f = page.$("join-form");
  f.elements.name.value = "James";
  f.elements.username.value = "james";
  f.elements.password.value = "correct horse";
  await page.submit("#join-form");
  assert.deepEqual(page.last("POST /nod/api/join").body, { token: "tok", name: "James", username: "james", password: "correct horse" });
  assert.equal(page.path(), "/nod");
  assert.equal(page.$("tabs").hidden, false);
});

const ENDED = [404, { code: "not_found", message: "this link has expired or was already used; ask for a new one" }];

test("an invite link that has ended says so and leads to nod", async (t) => {
  const page = await boot({ path: "/nod/join/old", me: null, routes: { "GET /nod/api/invite/old": ENDED } });
  t.after(page.stop);
  assert.equal(page.text(), "This link has ended. An invite works once, for 7 days. If you joined with it, open nod and sign in. If you didn't, ask for a new one. open nod");
  await page.click("open nod");
  assert.equal(page.path(), "/nod/sign-in");
  assert.ok(page.$("signin-form"));
});

test("the invite link goes on to nod for the one who joined with it", async (t) => {
  const page = await boot({ path: "/nod/join/old", routes: { "GET /nod/api/invite/old": ENDED } });
  t.after(page.stop);
  assert.equal(page.path(), "/nod");
  assert.match(page.text(), /Nothing open/);
  assert.equal(page.toast(), "That link has ended. You're signed in as James.");
});

test("a link that can't be looked up can be tried again", async (t) => {
  for (const [path, key] of [["/nod/join/tok", "GET /nod/api/invite/tok"], ["/nod/reset/tok", "GET /nod/api/reset/tok"]]) {
    const page = await boot({ path, me: null, routes: { [key]: "offline" } });
    t.after(page.stop);
    assert.equal(page.text(), "can't reach nod, check the connection try again");
    page.route(key, [200, { from: "Alex", name: "James", username: "james" }]);
    await page.click("try again");
    assert.ok(page.q(".door form"));
  }
});

test("a link page left while it loads is not drawn", async (t) => {
  for (const [path, key, answer] of [["/nod/join/tok", "GET /nod/api/invite/tok", [200, { from: "Alex" }]], ["/nod/join/tok", "GET /nod/api/invite/tok", ENDED],
    ["/nod/reset/tok", "GET /nod/api/reset/tok", [200, { from: "Alex", name: "James", username: "james" }]]]) {
    let answerMe;
    const page = await boot({ me: null, routes: { [key]: answer } });
    t.after(page.stop);
    page.route("GET /nod/api/me", () => new Promise((ok) => {
      answerMe = ok;
    }));
    page.app.go(path);
    await flush();
    page.route("GET /nod/api/me", [200, JAMES]);
    page.app.go("/nod");
    await flush();
    answerMe([401, { code: "unauthorized", message: "sign in first" }]);
    await flush();
    assert.match(page.text(), /Nothing open/);
  }
});

test("a reset link sets a new password and signs in", async (t) => {
  const page = await boot({
    path: "/nod/reset/tok",
    me: null,
    routes: {
      "GET /nod/api/reset/tok": [200, { name: "James", username: "james", from: "Alex" }],
      "POST /nod/api/reset/use": () => {
        page.route("GET /nod/api/me", [200, JAMES]);
        return [200, { ok: true }];
      },
    },
  });
  t.after(page.stop);
  assert.match(page.text(), /New password for James/);
  assert.match(page.text(), /Alex made this link for james/);
  page.$("reset-form").elements.password.value = "new horse battery";
  await page.submit("#reset-form");
  assert.deepEqual(page.last("POST /nod/api/reset/use").body, { token: "tok", password: "new horse battery" });
  assert.equal(page.path(), "/nod");
  assert.equal(page.toast(), "Password set.");
});

test("a reset link gives whoever had a recovery code a new one", async (t) => {
  const page = await boot({
    path: "/nod/reset/tok",
    me: null,
    routes: {
      "GET /nod/api/reset/tok": [200, { name: "James", username: "james", from: "Alex" }],
      "POST /nod/api/reset/use": () => {
        page.route("GET /nod/api/me", [200, JAMES]);
        return [200, { ok: true, recovery_code: CODE }];
      },
    },
  });
  t.after(page.stop);
  page.$("reset-form").elements.password.value = "new horse battery";
  await page.submit("#reset-form");
  assert.equal(page.text("#recovery-code"), CODE);
  await page.click("I saved it");
  assert.equal(page.path(), "/nod");
  assert.match(page.text(), /Nothing open/);
});

test("a reset link that has ended says so", async (t) => {
  const page = await boot({ path: "/nod/reset/old", me: null, routes: { "GET /nod/api/reset/old": ENDED } });
  t.after(page.stop);
  assert.match(page.text(), /^This link has ended. A link to set a new password works once, for 24 hours./);
});

test("a reset link opened by the one who made it is not theirs to use", async (t) => {
  const page = await boot({ path: "/nod/reset/tok", routes: { "GET /nod/api/reset/tok": [200, { name: "Alex", username: "alex", from: "James" }] } });
  t.after(page.stop);
  assert.match(page.text(), /You're signed in as James. This link sets a new password for Alex. Send it to them/);
  assert.equal(page.$("reset-form"), null);
});

test("a reset link works where they are still signed in", async (t) => {
  const page = await boot({ path: "/nod/reset/tok", routes: { "GET /nod/api/reset/tok": [200, { name: "James", username: "james", from: "Alex" }] } });
  t.after(page.stop);
  assert.ok(page.$("reset-form"));
});

test("the way in says what nod is, and what to do about a forgotten password", async (t) => {
  const page = await boot({ me: null });
  t.after(page.stop);
  assert.match(page.text("#signin-form"), /^nod is for two people who check with each other before buying something for themselves./);
  assert.match(page.text(".forgot"), /Your partner can make you a link that sets a new one. In their nod, it's under more, then account. If you saved a recovery code or your account has an email address, you can set one yourself. set a new password$/);
});

function account(extra = {}) {
  return {
    ...JAMES,
    devices: [
      { id: 1, agent: "Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36", created: at(-D), last_used: at(-5 * 60000), current: true },
      { id: 2, agent: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Firefox/133.0", created: at(-9 * D), last_used: at(-3 * H), current: false },
    ],
    ...extra,
  };
}

test("the account page renames", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/account/name": [200, { name: "Jim" }],
  } });
  t.after(page.stop);
  assert.match(page.text(), /^back Account Signed in as james sign out Name save/);
  page.q("#name-form input").value = "Jim";
  await page.submit("#name-form");
  assert.deepEqual(page.last("POST /nod/api/account/name").body, { name: "Jim" });
  assert.equal(page.toast(), "You're Jim.");
  // who is signed in is asked again
  assert.equal(page.callsTo("GET /nod/api/me").length, 2);
});

test("the account page changes the password", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/account/password": [200, { ok: true }],
  } });
  t.after(page.stop);
  assert.equal(page.$("password-form").hidden, true);
  await page.click("change password");
  assert.equal(page.$("password-form").hidden, false);
  assert.equal(page.doc.activeElement.name, "current");
  assert.equal(page.$("password-form").checkValidity(), false);
  page.$("password-form").elements.current.value = "old one!";
  page.$("password-form").elements.new.value = "new one!!";
  await page.submit("#password-form");
  assert.deepEqual(page.last("POST /nod/api/account/password").body, { current: "old one!", new: "new one!!" });
  assert.equal(page.toast(), "Password changed. Other devices are signed out.");
  assert.ok(page.$("password-form"));

  // whoever has a recovery code gets a new one with it
  page.route("POST /nod/api/account/password", [200, { ok: true, recovery_code: CODE }]);
  await page.submit("#password-form");
  assert.equal(page.text("#recovery-code"), CODE);
  assert.match(page.text(), /The one you had doesn't work anymore./);
  await page.click("I saved it");
  assert.ok(page.$("password-form"));
});

test("a recovery code is made on the account page, given the password", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account({ recovery: false })],
    "POST /nod/api/account/recovery": [401, { code: "wrong_password", message: "that isn't your current password" }],
  } });
  t.after(page.stop);
  assert.match(page.text("#recovery"), /It sets a new password if you forget yours, without needing Alex./);
  assert.equal(page.$("recovery-form").hidden, true);
  await page.click("make a recovery code");
  assert.equal(page.$("recovery-form").hidden, false);
  page.$("recovery-form").elements.password.value = "nope";
  await page.submit("#recovery-form");
  assert.equal(page.toast(), "that isn't your current password");
  assert.ok(page.$("recovery-form"));

  page.route("POST /nod/api/account/recovery", [200, { recovery_code: CODE }]);
  page.route("GET /nod/api/account", [200, account({ recovery: true })]);
  page.$("recovery-form").elements.password.value = "correct horse";
  await page.submit("#recovery-form");
  assert.deepEqual(page.last("POST /nod/api/account/recovery").body, { password: "correct horse" });
  assert.equal(page.text("#recovery-code"), CODE);
  assert.doesNotMatch(page.text(), /The one you had/);
  await page.click("I saved it");
  assert.match(page.text("#recovery"), /You have one. It sets a new password if you forget yours. Making another replaces it./);
});

test("an email address is added with the code sent to it", async (t) => {
  const email = (address, pending, on = true) => [200, account({ email: { address, pending, on } })];
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": email(null, null),
    "POST /nod/api/account/email": [401, { code: "wrong_password", message: "that isn't your current password" }],
    "POST /nod/api/account/email/confirm": [400, { code: "invalid", message: "that code is wrong or has ended" }],
    "POST /nod/api/account/email/remove": [200, { ok: true }],
  } });
  t.after(page.stop);
  assert.match(page.text("#email"), /^Email Optional. You can sign in with it, and nod can send a code there if you forget your password./);
  assert.doesNotMatch(page.text(), /Resend/);
  assert.equal(page.$("email-form").hidden, true);
  await page.click("add an address");
  assert.equal(page.$("email-remove-form"), null);
  const f = page.$("email-form");
  f.elements.address.value = "me@mail.test";
  f.elements.password.value = "correct horse";
  await page.submit("#email-form");
  assert.equal(page.toast(), "that isn't your current password");
  assert.equal(page.$("email-form").elements.address.value, "me@mail.test");

  page.route("POST /nod/api/account/email", [200, { ok: true }]);
  page.route("GET /nod/api/account", email(null, "me@mail.test"));
  await page.submit("#email-form");
  assert.deepEqual(page.last("POST /nod/api/account/email").body, { address: "me@mail.test", password: "correct horse" });
  assert.equal(page.toast(), "Code sent.");
  assert.match(page.text("#email-confirm-form"), /^nod sent a code to me@mail.test..* Code .*two groups of four letters and digits/);
  // for when it was typed wrong
  assert.equal(page.$("email-form").hidden, true);
  await page.click("use another address");
  assert.equal(page.$("email-form").hidden, false);

  page.$("email-confirm-form").elements.code.value = "abcd-efgh";
  await page.submit("#email-confirm-form");
  assert.equal(page.toast(), "that code is wrong or has ended");
  page.route("POST /nod/api/account/email/confirm", [200, { ok: true }]);
  page.route("GET /nod/api/account", email("me@mail.test", null));
  await page.submit("#email-confirm-form");
  assert.deepEqual(page.last("POST /nod/api/account/email/confirm").body, { code: "abcd-efgh" });
  assert.equal(page.toast(), "Address confirmed.");
  assert.match(page.text("#email"), /You can sign in with me@mail.test, and nod can send a code there if you forget your password./);
  assert.equal(page.$("email-confirm-form"), null);

  // all that is left to do where the server stopped sending
  page.route("GET /nod/api/account", email("me@mail.test", "other@mail.test", false));
  await page.app.render();
  assert.equal(page.$("email-form"), null);
  assert.equal(page.$("email-confirm-form"), null);
  page.route("GET /nod/api/account", [200, account({ email: null })]);
  await page.click("remove it", "#email");
  // they may never have seen the username nod made for them
  assert.match(page.text("#email-remove-form"), /^After this, you sign in with your username, james. Your password/);
  page.$("email-remove-form").elements.password.value = "correct horse";
  await page.submit("#email-remove-form");
  assert.deepEqual(page.last("POST /nod/api/account/email/remove").body, { password: "correct horse" });
  assert.equal(page.toast(), "Address removed.");
  assert.equal(page.$("email"), null);
});

test("devices are listed and signed out one at a time or all at once", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/account/sign-out-device": [200, { ok: true }],
    "POST /nod/api/account/sign-out-others": [200, { ended: 1 }],
  } });
  t.after(page.stop);
  const text = page.text("#devices");
  assert.match(text, /Chrome on Android used 5 min ago this device/);
  assert.match(text, /Firefox on Linux used 3 hours ago/);
  await page.click("sign out", "#devices");
  assert.deepEqual(page.last("POST /nod/api/account/sign-out-device").body, { id: 2 });
  assert.equal(page.toast(), "Signed out.");
  await page.click("sign out everywhere else");
  assert.equal(page.toast(), "Signed out 1 device.");
  page.route("POST /nod/api/account/sign-out-others", [200, { ended: 3 }]);
  await page.click("sign out everywhere else");
  assert.equal(page.toast(), "Signed out 3 devices.");
});

test("one device hides sign out everywhere else", async (t) => {
  const page = await boot({ path: "/nod/account", routes: { "GET /nod/api/account": [200, account({ devices: account().devices.slice(0, 1) })] } });
  t.after(page.stop);
  assert.equal(page.button("sign out everywhere else").hidden, true);
});

test("a partner reset link is made from the account page", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/reset": [200, { url: "https://kominick.com/nod/reset/r1", hours: 24 }],
  } });
  t.after(page.stop);
  await page.click(page.$("reset-btn"));
  assert.equal(page.q(".link-out").value, "https://kominick.com/nod/reset/r1");
  assert.match(page.text(), /new password for Alex and works once, for 24 hours. Alex is told that you made it./);
});

test("a partner reset link takes the password a while after signing in", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account({ password: true })],
    "POST /nod/api/reset": [200, { url: "https://kominick.com/nod/reset/r1", hours: 24 }],
  } });
  t.after(page.stop);
  assert.equal(page.$("reset-form").hidden, true);
  await page.click("make a reset link for Alex");
  page.$("reset-form").elements.password.value = "correct horse";
  await page.submit("#reset-form");
  assert.deepEqual(page.last("POST /nod/api/reset").body, { password: "correct horse" });
  assert.equal(page.q(".link-out").value, "https://kominick.com/nod/reset/r1");
});

test("the account page works before the partner joins", async (t) => {
  const page = await boot({ path: "/nod/account", me: ALONE, routes: { "GET /nod/api/account": [200, account({ partner: null })] } });
  t.after(page.stop);
  assert.equal(page.$("reset-btn"), null);
  assert.equal(page.q(".back").getAttribute("href"), "/nod");
});

test("signing out ends the session and shows sign in", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/logout": () => {
      page.route("GET /nod/api/me", [401, { code: "unauthorized", message: "sign in first" }]);
      return [200, { ok: true }];
    },
  } });
  t.after(page.stop);
  await page.click(page.$("sign-out"));
  assert.equal(page.callsTo("POST /nod/api/logout").length, 1);
  assert.deepEqual(page.last("POST /nod/api/logout").body, {});
  assert.equal(page.path(), "/nod");
  assert.ok(page.$("signin-form"));
});

test("a session that ends mid action goes back to sign in", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/account/name": () => {
      page.route("GET /nod/api/me", [401, { code: "unauthorized", message: "sign in first" }]);
      return [401, { code: "unauthorized", message: "sign in first" }];
    },
  } });
  t.after(page.stop);
  await page.submit("#name-form");
  assert.ok(page.$("signin-form"));
});

test("a session that ends between pages goes back to sign in", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [401, { code: "unauthorized", message: "sign in first" }] } });
  t.after(page.stop);
  assert.ok(page.$("signin-form"));
});
