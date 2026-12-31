// the public page (NOD-77), which has no script: what it leads to is there, and
// each answer to try has its outcome
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { boot, nod } from "../helpers.mjs";

const assets = new URL("../../assets/", import.meta.url);
const read = (name) => readFileSync(new URL(name, assets), "utf8");
const { document: doc } = new JSDOM(read("about.html")).window;

test("it leads to pages of the app, and to files that are there", () => {
  assert.equal(doc.querySelector("script"), null);
  const pages = [...doc.querySelectorAll('a[href^="/nod"]')].map((a) => a.getAttribute("href"));
  const names = pages.map((href) => nod.parseRoute(href, "").name);
  // the name leads to the first page, which is this one to someone signed out
  assert.deepEqual(names, ["mine", "signin", "start", "agents", "start", "agents", "signin"]);
  const files = [...doc.querySelectorAll('[href^="/nod/static/"], [src], [srcset], [content^="{nod}/static/"]')]
    .map((n) => (n.getAttribute("href") || n.getAttribute("src") || n.getAttribute("srcset") || n.content).replace(/^(\/|\{)nod\}?\//, ""));
  for (const name of ["card.png", "about.css", "phone.webp", "phone-dark.webp"]) assert.ok(files.includes(`static/${name}`), name);
  for (const file of files) assert.ok(existsSync(new URL(file, assets)), file);
  const keeps = doc.getElementById("keeps");
  assert.ok(keeps, "the account page leads there");
  // who runs it, and where to write
  assert.deepEqual([...doc.querySelectorAll(".foot a")].map((a) => [a.textContent, a.getAttribute("href")]).slice(0, 3),
    [["James", "https://kominick.com"], ["help@needanod.com", "mailto:help@needanod.com"], ["privacy", "#keeps"]]);
  assert.equal(keeps.querySelector('a[href^="mailto:"]').textContent, "help@needanod.com");
  // the technical part is there for whoever opens it
  assert.equal(keeps.querySelector("details:not([open]) > summary").textContent, "The technical details");
});

test("it and the app load nothing from other sites, the font included", () => {
  const css = read("static/app.css");
  for (const html of [read("about.html"), read("index.html")]) {
    for (const [, attrs] of html.matchAll(/<(?:link|script|img|source)\b([^>]*)>/g)) {
      assert.doesNotMatch(attrs.replace(/data:[^"]*|rel="canonical"/g, ""), /="(https?:)?\/\//);
    }
    // the part with the letters of most pages is asked for before the styles
    assert.match(html, /<link rel="preload" href="\/nod\/static\/fonts\/recursive-latin\.woff2" as="font" type="font\/woff2" crossorigin>/);
  }
  const urls = [...css.matchAll(/url\("([^"]*)"\)/g)].map(([, url]) => url);
  assert.equal(urls.filter((url) => url.startsWith("fonts/")).length, 4);
  for (const url of urls) assert.ok(existsSync(new URL(`static/${url}`, assets)), url);
  assert.ok(existsSync(new URL("static/fonts/OFL.txt", assets)), "the font's license goes with it");
});

test("the invite on it says what an invite says", async (t) => {
  const page = await boot({ path: "/nod/join/tok", me: null, routes: { "GET /nod/api/invite/tok": [200, { from: "Sam" }] } });
  t.after(page.stop);
  const lines = [...doc.querySelectorAll(".invite h3, .invite p")].map((n) => n.textContent);
  assert.equal(lines.length, 3);
  for (const line of lines) assert.ok(page.text().includes(line), line);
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
  assert.equal(doc.querySelector(".answer [checked]"), null, "none is picked at the start");
  assert.match(css, /^\.answer \.yes:not\(:has\(:checked\)\) \{ background: transparent;/m, "nor does yes look it");
  for (const { value } of picks) {
    assert.ok(doc.querySelector(`.then [data-for="${value}"]`), value);
    assert.ok(css.includes(`.card:has([value="${value}"]:checked) [data-for="${value}"]`), `${value} is shown once picked`);
  }
});
