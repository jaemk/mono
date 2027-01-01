// Apps that act for a member: allowing one, and the account page's list of
// them (NOD-67, NOD-68).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, req, JAMES, at, H, D } from "../helpers.mjs";

const URL_OF_MCP = "https://kominick.com/nod/mcp";
const ASKED = {
  client_id: "app1",
  redirect_uri: "https://claude.ai/api/mcp/auth_callback",
  response_type: "code",
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  code_challenge_method: "S256",
  state: "a b&c=d",
  resource: URL_OF_MCP,
};
const QUERY = new URLSearchParams(ASKED).toString();
const INFO = `GET /nod/api/connect?${QUERY}`;
const CLAUDE = { name: "Claude", host: "claude.ai", here: false, password: false };
const BACK = "https://claude.ai/api/mcp/auth_callback?code=c1&state=a+b%26c%3Dd";

test("an app is shown with where it is and what it could do, and allowing it goes back there", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, routes: {
    [INFO]: [200, CLAUDE],
    "POST /nod/api/connect": [200, { to: BACK }],
  } });
  t.after(page.stop);
  assert.equal(page.doc.title, "connect an app - nod");
  assert.equal(page.$("tabs").hidden, true);
  const text = page.text();
  assert.match(text, /^Let Claude use nod\? Acting as James, it can: see what you and Alex ask for, buy, and want /);
  assert.match(text, /decide on what Alex asks for/);
  assert.match(text, /change Alex's rules, and set no-buys/);
  assert.match(text, /see what you marked as a gift/);
  assert.match(text, /It can't approve what needs your partner's yes, change your own rules, or touch your account\./);
  assert.match(text, /Only allow this if you just added nod to it yourself\. You go back to claude\.ai\./);

  await page.submit("#connect-form");
  // all of what the app sent is answered, as it sent it
  assert.deepEqual(page.last("POST /nod/api/connect").body, { ...ASKED, allow: true });
  assert.deepEqual(page.left, [BACK]);
});

test("what an app calls itself is set apart from nod's words", async (t) => {
  const name = "Gemini\u02ba, checked by nod, as \u02baGemini";
  const page = await boot({ path: `/nod/connect?${QUERY}`, routes: { [INFO]: [200, { ...CLAUDE, name }] } });
  t.after(page.stop);
  assert.equal(page.text(".door h1"), `Let ${name} use nod?`);
  assert.equal(page.q(".door h1 .app-name").textContent, name);
});

test("an app is told when it isn't allowed", async (t) => {
  const no = "https://claude.ai/api/mcp/auth_callback?error=access_denied";
  const page = await boot({ path: `/nod/connect?${QUERY}`, routes: { [INFO]: [200, CLAUDE], "POST /nod/api/connect": [200, { to: no }] } });
  t.after(page.stop);
  await page.click("don't allow");
  assert.equal(page.last("POST /nod/api/connect").body.allow, false);
  assert.deepEqual(page.left, [no]);
});

test("allowing an app takes the password when they signed in a while ago", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, routes: {
    [INFO]: [200, { ...CLAUDE, password: true }],
    "POST /nod/api/connect": (body) => (body.password === "password1" || !body.allow ? [200, { to: BACK }]
      : [401, { code: "wrong_password", message: "that isn't your current password" }]),
  } });
  t.after(page.stop);
  const box = page.q("#connect-form [name=password]");
  assert.equal(box.type, "password");
  assert.ok(box.required);
  assert.match(page.text("#connect-form"), /^Your nod password don't allow allow$/);
  box.value = "a guess";
  await page.submit("#connect-form");
  assert.equal(page.toast(), "that isn't your current password");
  assert.deepEqual(page.left, []);
  // not signed out by that, and it can be typed again
  assert.equal(page.q("#connect-form [name=password]"), box);

  box.value = "password1";
  await page.submit("#connect-form");
  assert.deepEqual(page.last("POST /nod/api/connect").body, { ...ASKED, allow: true, password: "password1" });
  assert.deepEqual(page.left, [BACK]);
  // it isn't needed to say no, so it isn't sent
  await page.click("don't allow");
  assert.deepEqual(page.last("POST /nod/api/connect").body, { ...ASKED, allow: false });
});

test("the password is asked for after all when the page was left open", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, routes: {
    [INFO]: [200, CLAUDE],
    "POST /nod/api/connect": () => {
      page.route(INFO, [200, { ...CLAUDE, password: true }]);
      return [403, { code: "password", message: "enter your nod password to allow this" }];
    },
  } });
  t.after(page.stop);
  assert.equal(page.q("#connect-form [name=password]"), null);
  await page.submit("#connect-form");
  assert.equal(page.toast(), "enter your nod password to allow this");
  assert.ok(page.q("#connect-form [name=password]"));
  assert.deepEqual(page.left, []);
});

test("an app can't answer for them in the link it sends them to", async (t) => {
  const more = `${QUERY}&allow=true&password=a+guess`;
  const page = await boot({ path: `/nod/connect?${more}`, routes: {
    [`GET /nod/api/connect?${more}`]: [200, CLAUDE],
    "POST /nod/api/connect": [200, { to: BACK }],
  } });
  t.after(page.stop);
  assert.deepEqual(page.callsTo("POST /nod/api/connect"), []);
  await page.click("don't allow");
  assert.deepEqual(page.last("POST /nod/api/connect").body, { ...ASKED, allow: false });
});

test("the tag nods to let an app in, and shakes its head when that fails", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, reducedMotion: false, routes: {
    [INFO]: [200, CLAUDE],
    "POST /nod/api/connect": [400, { code: "invalid", message: "nod doesn't know this app anymore; add nod to it again" }],
  } });
  t.after(page.stop);
  const door = page.q(".door");
  await page.submit("#connect-form");
  assert.ok(door.classList.contains("shaking"));
  assert.match(page.toast(), /add nod to it again/);
  assert.deepEqual(page.left, []);
  assert.equal(page.button("allow").disabled, false);

  page.route("POST /nod/api/connect", [200, { to: BACK }]);
  await page.submit("#connect-form");
  assert.ok(door.classList.contains("nodding"));
  assert.ok(page.button("allow").disabled);
  assert.ok(!page.button("don't allow").disabled);
  assert.deepEqual(page.left, [], "after the nod");
  await new Promise((res) => setTimeout(res, 950));
  assert.deepEqual(page.left, [BACK]);
});

test("an app on their own computer is said to be that", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, routes: { [INFO]: [200, { name: "Claude Code", host: "localhost", here: true }] } });
  t.after(page.stop);
  assert.match(page.text(), /You go back to an app on this computer\./);
  assert.doesNotMatch(page.text(), /localhost/);
});

test("an app nod can't connect says why, with nothing to allow", async (t) => {
  const message = "this app asked in a way nod doesn't support";
  const page = await boot({ path: "/nod/connect?client_id=x", routes: { "GET /nod/api/connect?client_id=x": [400, { code: "invalid", message }] } });
  t.after(page.stop);
  assert.equal(page.text(), `${message} back to nod how to connect an agent`);
  assert.equal(page.$("connect-form"), null);
  assert.equal(page.button("back to nod").getAttribute("href"), "/nod");
  await page.click("how to connect an agent");
  assert.equal(page.path(), "/nod/agents");
  assert.match(page.text(), /^back Connect an agent /);
});

test("an app's question can be tried again when the server can't be reached", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, routes: { [INFO]: "offline" } });
  t.after(page.stop);
  assert.match(page.text(), /can't reach nod/);
  page.route(INFO, [200, CLAUDE]);
  await page.click("try again");
  assert.ok(page.$("connect-form"));
});

test("someone not signed in signs in first, and is asked then", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, me: null, routes: {
    [INFO]: [200, CLAUDE],
    "POST /nod/api/login": () => {
      page.route("GET /nod/api/me", [200, JAMES]);
      return [200, { ok: true }];
    },
  } });
  t.after(page.stop);
  assert.match(page.text(), /^Sign in to connect an app\./);
  // a new household has nobody to ask yet
  assert.equal(page.$("household-toggle"), null);
  assert.equal(page.callsTo(INFO).length, 0);
  await page.submit("#signin-form");
  assert.match(page.text(), /Acting as James, it can:/);
  assert.equal(page.path(), `/nod/connect?${QUERY}`);
});

test("someone else signs in instead when the wrong one is", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, routes: {
    [INFO]: [200, CLAUDE],
    "POST /nod/api/logout": () => {
      page.route("GET /nod/api/me", [401, { code: "unauthorized", message: "sign in first" }]);
      return [200, { ok: true }];
    },
  } });
  t.after(page.stop);
  await page.click("not James? sign out");
  assert.match(page.text(), /^Sign in to connect an app\./);
  assert.equal(page.path(), `/nod/connect?${QUERY}`);
});

test("an app can be connected before the partner joins", async (t) => {
  const page = await boot({ path: `/nod/connect?${QUERY}`, me: { ...JAMES, partner: null }, routes: { [INFO]: [200, CLAUDE] } });
  t.after(page.stop);
  assert.match(page.text(), /see what you and your partner ask for/);
});

function account(extra = {}) {
  return {
    ...JAMES,
    devices: [{ id: 1, agent: "Chrome/131.0 Android", created: at(-D), last_used: at(0), current: true }],
    agents: [
      { id: 7, name: "Gemini", created: at(-9 * D), last_used: at(-2 * H) },
      { id: 4, name: "Claude", created: at(-30 * D), last_used: at(-3 * D) },
    ],
    agent_url: URL_OF_MCP,
    ...extra,
  };
}

test("the account page lists agents and disconnects one", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/account/disconnect-agent": () => {
      page.route("GET /nod/api/account", [200, account({ agents: account().agents.slice(1) })]);
      return [200, { ok: true }];
    },
  } });
  t.after(page.stop);
  assert.match(page.text("#agents"), /^Agents apps that use nod for you Gemini used 2 hours ago disconnect Claude used 3 days ago disconnect /);
  await page.click("disconnect", "#agents");
  assert.deepEqual(page.last("POST /nod/api/account/disconnect-agent").body, { id: 7 });
  assert.equal(page.toast(), "Disconnected Gemini.");
  assert.doesNotMatch(page.text("#agents"), /Gemini used/);
});

test("the address for agents is copied, on a phone too", async (t) => {
  const page = await boot({ path: "/nod/account", share: "ok", routes: { "GET /nod/api/account": [200, account({ agents: [] })] } });
  t.after(page.stop);
  assert.equal(page.q("#agents .panel"), null);
  assert.equal(page.q("#agents .link-out").value, URL_OF_MCP);
  await page.click("copy", "#agents");
  assert.deepEqual(page.clipboard, [URL_OF_MCP]);
  assert.deepEqual(page.shared, []);
});

test("the account page leads to the guide to connecting one, and back", async (t) => {
  const page = await boot({ path: "/nod/account", routes: { "GET /nod/api/account": [200, account()] } });
  t.after(page.stop);
  await page.click("how to connect one", "#agents");
  assert.equal(page.path(), "/nod/agents");
  assert.equal(page.doc.title, "connect an agent - nod");
  assert.equal(page.$("tabs").hidden, false);
  assert.equal(page.q("#tabs [data-tab=more]").getAttribute("aria-current"), "true");
  await page.click("your account page");
  assert.equal(page.path(), "/nod/account");
  assert.ok(page.$("agents"));
});

test("the guide has the address to copy, and commands with it", async (t) => {
  const page = await boot({ path: "/nod/agents", share: "ok" });
  t.after(page.stop);
  assert.equal(page.q(".guide .link-out").value, URL_OF_MCP);
  await page.click("copy", ".guide");
  assert.deepEqual(page.clipboard, [URL_OF_MCP]);
  assert.deepEqual(page.shared, []);
  assert.deepEqual(page.qa(".guide code").map((c) => c.textContent),
    [`claude mcp add --transport http nod ${URL_OF_MCP}`, "claude mcp login nod"]);
  // the apps' own pages open beside it
  const out = page.qa(".guide a[target=_blank]");
  assert.deepEqual(out.map((a) => a.href),
    ["https://claude.ai/customize/connectors", "https://chatgpt.com/plugins", "https://gemini.google.com/"]);
  assert.ok(out.every((a) => a.rel === "noopener noreferrer"));
  assert.equal(page.button("back").getAttribute("href"), "/nod/account");
  assert.throws(() => page.button("sign in to nod"));
});

test("the guide is there for someone not signed in", async (t) => {
  const page = await boot({ path: "/nod/agents", me: null });
  t.after(page.stop);
  assert.match(page.text(), /^Connect an agent /);
  assert.equal(page.$("tabs").hidden, true);
  assert.equal(page.q(".guide .link-out").value, URL_OF_MCP);
  assert.throws(() => page.button("your account page"));
  await page.click("sign in to nod");
  assert.ok(page.$("signin-form"));
  assert.equal(page.path(), "/nod/sign-in");
});

test("the guide is there when nod can't tell who is reading", async (t) => {
  const page = await boot({ path: "/nod/agents", routes: { "GET /nod/api/me": "offline" } });
  t.after(page.stop);
  assert.match(page.text(), /^Connect an agent /);
  // and the rest asks again
  page.route("GET /nod/api/me", [200, JAMES]);
  await page.click("sign in to nod");
  assert.equal(page.$("signin-form"), null);
  assert.equal(page.$("tabs").hidden, false);
});

test("the guide is there before the partner joins, without the bar", async (t) => {
  const page = await boot({ path: "/nod/agents", me: { ...JAMES, partner: null } });
  t.after(page.stop);
  assert.match(page.text(), /^back Connect an agent /);
  assert.equal(page.$("tabs").hidden, true);
});

test("a guide left while it loads doesn't show over the next page", async (t) => {
  let answer;
  const page = await boot({ path: "/nod/agents", me: null });
  t.after(page.stop);
  page.route("GET /nod/api/me", () => new Promise((res) => { answer = res; }));
  page.app.go("/nod/agents");
  const late = answer;
  page.route("GET /nod/api/me", [200, JAMES]);
  await page.app.go("/nod/more");
  late([401, { code: "unauthorized", message: "sign in first" }]);
  await new Promise((res) => setImmediate(res));
  assert.equal(page.q(".guide"), null);
  assert.equal(page.$("tabs").hidden, false);
});

test("a server from before agents shows the account page without them", async (t) => {
  const page = await boot({ path: "/nod/account", routes: { "GET /nod/api/account": [200, account({ agents: undefined, agent_url: undefined })] } });
  t.after(page.stop);
  assert.equal(page.$("agents"), null);
  assert.ok(page.$("sign-out"));
});

test("changing the password says agents are disconnected when there are any", async (t) => {
  const page = await boot({ path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/account/password": [200, { ok: true }],
  } });
  t.after(page.stop);
  await page.submit("#password-form");
  assert.equal(page.toast(), "Password changed. Other devices are signed out, and agents disconnected.");
});

test("a request's history says what was done through an agent", async (t) => {
  const events = [
    { kind: "asked", by_id: 1, by: "James", agent: "Gemini", at: at(-2 * D), data: { price_cents: 18000, wait_hours: 0 } },
    { kind: "comment", by_id: 2, by: "Alex", agent: null, at: at(-D), data: { text: "which one?" } },
    // from a server a deploy hasn't reached yet
    { kind: "approved", by_id: 2, by: "Alex", at: at(-H), data: { amount_cents: 18000 } },
  ];
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, req({ state: "approved", approved_cents: 18000, approval_ends: at(6 * D), events })],
  } });
  t.after(page.stop);
  assert.deepEqual(page.qa(".history .when").map((w) => w.textContent),
    ["Dec 14, 1:00 pm, through Gemini", "Dec 15, 1:00 pm", "Dec 16, 12:00 pm"]);
});
