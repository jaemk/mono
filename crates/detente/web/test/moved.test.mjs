// The page and the worker at a host the site was on before (DWEB-151).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const asset = (name) => readFileSync(new URL(`../../assets/${name}`, import.meta.url), "utf8");
const TO = "https://detente.example/pr/o/r/7";

/** The page, in a browser that keeps `kept`: where it went, and its window. */
function moved(kept, hash = "") {
  const html = asset("moved.html").replaceAll("{{to}}", TO).replaceAll("{{host}}", "detente.example");
  const { window } = new JSDOM(html, { url: "https://before.example/pr/o/r/7" });
  for (const [key, value] of Object.entries(kept)) window.localStorage.setItem(key, value);
  const went = [];
  const { document, localStorage } = window;
  vm.runInNewContext(asset("moved.js"), { window: { document, localStorage, location: { hash, replace: (to) => went.push(to) } } });
  return { went, document, localStorage };
}

test("with nothing unsent it goes on at once, to the same place of the page", () => {
  assert.deepEqual(moved({}, "#discussion_r5").went, [`${TO}#discussion_r5`]);
  // Nor is it held up by what is kept that is not something written, or is empty.
  const kept = { "ann/recent": "[1]", "detente:theme": "dark", "ann/pending:o/r/7": "[]", "writing:o/r/7": "{}", "ann/writing:o/r/8": JSON.stringify({ review: "", reply: { text: " " } }) };
  assert.deepEqual(moved(kept).went, [TO]);
});

test("a browser that keeps nothing goes on", () => {
  const { document } = new JSDOM(asset("moved.html").replaceAll("{{to}}", TO)).window;
  const went = [];
  const window = { document, location: { hash: "", replace: (to) => went.push(to) }, get localStorage() { throw new Error("denied"); } };
  vm.runInNewContext(asset("moved.js"), { window });
  assert.deepEqual(went, [TO]);
});

test("what was not sent is shown first, and stays until it is dropped", () => {
  const kept = {
    "ann/pending:o/r/7": JSON.stringify([{ path: "a.rs", side: "RIGHT", line: 3, body: "Is <b>this</b> right?" }]),
    "writing:issue/o/r/9": JSON.stringify({ comment: "one\ntwo", edit: { text: "three", code: "x" } }),
    "ann/writing:o/r/8": "{ broken",
    "ann/recent": "[1]",
  };
  const { went, document, localStorage } = moved(kept);
  assert.deepEqual(went, []);
  assert.equal(document.getElementById("kept").hidden, false);
  const shown = [...document.querySelectorAll("#texts label")].map((label) => [label.firstChild.textContent, label.querySelector("textarea").value]);
  assert.deepEqual(shown.sort(), [
    ["issue/o/r/9", "one\ntwo"], ["issue/o/r/9", "three"], ["o/r/7, a.rs", "Is <b>this</b> right?"], ["o/r/8", "{ broken"],
  ]);
  assert.equal(document.getElementById("go").href, TO);
  assert.equal(localStorage.length, 4);

  document.getElementById("drop").click();
  assert.deepEqual(went, [TO]);
  assert.deepEqual(Object.keys(localStorage), ["ann/recent"]);
});

test("the worker drops the kept app, loads the open pages again, and is gone", async () => {
  const did = [];
  const listeners = {};
  const open = (url, fails) => ({ url, navigate: async (to) => { did.push(`loads ${to}`); if (fails) throw new Error("closed"); } });
  const self = {
    addEventListener: (name, f) => { listeners[name] = f; },
    skipWaiting: () => did.push("skips"),
    caches: { keys: async () => ["detente-shell-3"], delete: async (name) => did.push(`drops ${name}`) },
    clients: { claim: async () => did.push("claims"), matchAll: async () => [open("/closed", true), open("/pr/o/r/7")] },
    registration: { unregister: async () => did.push("leaves") },
  };
  vm.runInNewContext(asset("moved-sw.js"), { self });
  listeners.install();
  let done;
  listeners.activate({ waitUntil: (p) => { done = p; } });
  await done;
  assert.deepEqual(did, ["skips", "drops detente-shell-3", "claims", "leaves", "loads /closed", "loads /pr/o/r/7"]);
});
