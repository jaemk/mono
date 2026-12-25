import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, flush, JAMES, at, H, D } from "../helpers.mjs";

const ALONE = { ...JAMES, partner: null };

test("without a session the page offers sign in and hides the tabs", async (t) => {
  const page = await boot({ me: null });
  t.after(page.stop);
  assert.ok(page.$("signin-form"));
  assert.equal(page.$("tabs").hidden, true);
  assert.equal(page.$("household-form").hidden, true);
});

test("signing in posts the username and password, then shows home", async (t) => {
  const page = await boot({ me: null, routes: { "POST /nod/api/login": () => {
    page.route("GET /nod/api/me", [200, JAMES]);
    return [200, { ok: true }];
  } } });
  t.after(page.stop);
  page.q("#signin-form [name=username]").value = "james";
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

test("starting a household sends the code and this device's time zone", async (t) => {
  const page = await boot({ me: null, routes: { "POST /nod/api/household": () => {
    page.route("GET /nod/api/me", [200, ALONE]);
    return [200, { ok: true }];
  } } });
  t.after(page.stop);
  await page.click(page.$("household-toggle"));
  assert.equal(page.$("household-form").hidden, false);
  assert.equal(page.$("signin-form").hidden, true);
  assert.equal(page.$("household-toggle").textContent, "sign in instead");
  const f = page.$("household-form");
  f.elements.code.value = "letmein";
  f.elements.name.value = "James";
  f.elements.username.value = "james";
  f.elements.password.value = "correct horse";
  await page.submit("#household-form");
  const body = page.last("POST /nod/api/household").body;
  assert.equal(body.code, "letmein");
  assert.equal(body.name, "James");
  assert.equal(typeof body.tz, "string");
  assert.ok(body.tz.length > 0);
  // with nobody to ask yet, the page is the invite
  assert.ok(page.$("invite-btn"));
  assert.equal(page.$("tabs").hidden, true);
});

test("the toggle goes back to sign in", async (t) => {
  const page = await boot({ me: null });
  t.after(page.stop);
  await page.click(page.$("household-toggle"));
  await page.click(page.$("household-toggle"));
  assert.equal(page.$("signin-form").hidden, false);
  assert.equal(page.$("household-toggle").textContent, "start a household");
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
  assert.equal(page.path(), "/nod");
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

test("an invite opened by someone who has a partner says it isn't for them", async (t) => {
  const page = await boot({ path: "/nod/join/tok", routes: { "GET /nod/api/invite/tok": [200, { from: "Sam" }] } });
  t.after(page.stop);
  assert.match(page.text(), /You're signed in as James. You share nod with Alex already, and an invite is for someone who isn't in it yet./);
  assert.equal(page.$("join-form"), null);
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
  assert.equal(page.text(".forgot p"), "Your partner can make you a link that sets a new one. In their nod, it's under more, then account.");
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
  assert.match(page.text(), /signed in as james/);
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
  page.$("password-form").elements.current.value = "old one!";
  page.$("password-form").elements.new.value = "new one!!";
  await page.submit("#password-form");
  assert.deepEqual(page.last("POST /nod/api/account/password").body, { current: "old one!", new: "new one!!" });
  assert.equal(page.toast(), "Password changed. Other devices are signed out.");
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
  assert.match(page.text(), /new password for Alex and works once, for 24 hours/);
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
