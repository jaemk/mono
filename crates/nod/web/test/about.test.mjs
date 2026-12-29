// the public page (NOD-77), which has no script: what it leads to is there, and
// each answer to try has its outcome
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { nod } from "../helpers.mjs";

const assets = new URL("../../assets/", import.meta.url);
const read = (name) => readFileSync(new URL(name, assets), "utf8");
const { document: doc } = new JSDOM(read("about.html")).window;

test("it leads to pages of the app, and to files that are there", () => {
  assert.equal(doc.querySelector("script"), null);
  const pages = [...doc.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  const names = pages.map((href) => nod.parseRoute(href, "").name);
  // the name leads to the first page, which is this one to someone signed out
  assert.deepEqual(names, ["mine", "signin", "start", "agents", "start"]);
  const files = [...doc.querySelectorAll('[href^="/nod/static/"], [content^="{nod}/static/"]')]
    .map((n) => (n.getAttribute("href") || n.content).replace(/^(\/|\{)nod\}?\//, ""));
  assert.ok(files.includes("static/card.png") && files.includes("static/about.css"));
  for (const file of files) assert.ok(existsSync(new URL(file, assets)), file);
  const keeps = doc.getElementById("keeps");
  assert.ok(keeps, "the account page leads there");
  // the technical part is there for whoever opens it
  assert.equal(keeps.querySelector("details:not([open]) > summary").textContent, "The technical details");
});

test("the request to try looks like a card of the app", () => {
  const css = read("static/app.css");
  for (const part of ["big", "name", "sub", "answers"]) {
    assert.ok(doc.querySelector(`.card .${part}`), `${part} is on the tag`);
    assert.match(css, new RegExp(`\\.card \\.${part}\\b|^\\.${part}\\b`, "m"), `${part} has the app's look`);
  }
});

test("each answer to the request to try has a name and an outcome", () => {
  const picks = [...doc.querySelectorAll(".answer input")];
  assert.deepEqual(picks.map((i) => i.closest("label").textContent), ["yes", "not now", "no"]);
  assert.equal(new Set(picks.map((i) => i.name)).size, 1);
  const css = read("static/about.css");
  for (const { value } of picks) {
    assert.ok(doc.querySelector(`.then [data-for="${value}"]`), value);
    assert.ok(css.includes(`.card:has([value="${value}"]:checked) [data-for="${value}"]`), `${value} is shown once picked`);
  }
});
