import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, flush } from "../helpers.mjs";

test("the lobby shows on /komino with the player's name", async (t) => {
  const page = await boot({ path: "/komino" });
  t.after(page.stop);
  assert.equal(page.$("lobby").hidden, false);
  assert.equal(page.$("room").hidden, true);
  assert.equal(page.$("name").value, "ada");
  assert.equal(page.sockets.length, 0);
  assert.equal(page.doc.title, "komino");
  // a dealt hand, two of its cards face up (UI-47)
  assert.equal(page.$("lobby-hand").children.length, 4);
  assert.deepEqual([...page.$("lobby-hand").querySelectorAll(".corner")].map((c) => c.textContent), ["-1", "-1", "13", "13"]);
});

test("the settings line says what a new room will play with (UI-47)", async (t) => {
  const page = await boot({ path: "/komino" });
  t.after(page.stop);
  assert.equal(page.$("set-summary").textContent, "4 cards, no turn limit, 30s away grace, 15s peeks, misses shown");
  page.$("set-hand").value = "6";
  page.$("set-target").value = "100";
  page.$("set-hand").dispatchEvent(new page.w.Event("change", { bubbles: true }));
  assert.equal(page.$("set-summary").textContent, "6 cards, no turn limit, 30s away grace, 15s peeks, misses shown, play to 100");
});

test("create a room goes to its page", async (t) => {
  const page = await boot({
    path: "/komino",
    routes: { "POST /komino/api/rooms": [200, { room: { code: "QWERTY" } }] },
  });
  t.after(page.stop);
  page.$("create").click();
  await flush();
  assert.equal(page.location.href, "/komino/r/QWERTY");
});

test("pressing create twice makes one room", async (t) => {
  const page = await boot({ path: "/komino", routes: { "POST /komino/api/rooms": [200, { room: { code: "QWERTY" } }] } });
  t.after(page.stop);
  page.$("create").click();
  page.$("create").click();
  await flush();
  assert.equal(page.calls.filter((c) => c.key === "POST /komino/api/rooms").length, 1);
  // the browser's back button can bring this page up as it was
  page.w.dispatchEvent(new page.w.Event("pageshow"));
  assert.equal(page.$("create").disabled, false);
});

test("a failed create shows why", async (t) => {
  const page = await boot({
    path: "/komino",
    routes: { "POST /komino/api/rooms": [503, { code: "error", message: "could not allocate a room code" }] },
  });
  t.after(page.stop);
  page.$("create").click();
  await flush();
  assert.equal(page.toast(), "could not allocate a room code");
  assert.equal(page.$("create").disabled, false);
  assert.equal(page.location.href, "https://kominick.com/komino");
});

test("joining by code uppercases it, and a blank code does nothing", async (t) => {
  const page = await boot({ path: "/komino" });
  t.after(page.stop);
  const submit = () => page.$("join-form").dispatchEvent(new page.w.Event("submit", { cancelable: true }));
  page.$("join-code").value = "   ";
  submit();
  assert.equal(page.location.href, "https://kominick.com/komino");
  page.$("join-code").value = " abcdef ";
  submit();
  assert.equal(page.location.href, "/komino/r/ABCDEF");
});

test("renaming saves the trimmed name, and shows a rejection", async (t) => {
  let reply = [200, { id: "p0", name: "grace" }];
  const page = await boot({ path: "/komino", routes: { "POST /komino/api/me": () => reply } });
  t.after(page.stop);
  const rename = async (value) => {
    page.$("name").value = value;
    page.$("name").dispatchEvent(new page.w.Event("change"));
    await flush();
  };
  await rename("  grace ");
  assert.deepEqual(page.calls.at(-1), { key: "POST /komino/api/me", body: { name: "  grace " } });
  assert.equal(page.$("name").value, "grace");
  reply = [400, { code: "invalid", message: "name must not be blank" }];
  await rename("  ");
  assert.equal(page.toast(), "name must not be blank");
});

test("a failed identity load says so and offers another try", async (t) => {
  const page = await boot({ routes: { "GET /komino/api/me": [500, {}] } });
  t.after(page.stop);
  assert.equal(page.$("gone").hidden, false);
  assert.equal(page.$("gone-title").textContent, "komino didn't load");
  assert.equal(page.$("gone-text").textContent, "request failed");
  assert.equal(page.$("room").hidden, true);
  assert.equal(page.sockets.length, 0);
  page.$("gone-retry").click();
  assert.equal(page.location.href, "/komino/r/ABCDEF");
});

test("a request that never reaches the server says to check the connection", async (t) => {
  const offline = () => {
    throw new TypeError("Failed to fetch");
  };
  const page = await boot({ path: "/komino", routes: { "POST /komino/api/rooms": offline } });
  t.after(page.stop);
  page.$("create").click();
  await flush();
  assert.equal(page.toast(), "can't reach komino, check your connection");
});

test("toasts clear themselves", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = await boot({ path: "/komino", routes: { "POST /komino/api/rooms": [500, { message: "down" }] } });
  t.after(page.stop);
  page.$("create").click();
  await flush();
  assert.equal(page.toast(), "down");
  t.mock.timers.tick(3000);
  assert.equal(page.toast(), null);
});
