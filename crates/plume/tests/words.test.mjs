// The words of plume's pages: that there are some for each thing a page says, in both languages (PLUME-6).
// That the two catalogs have the same keys and placeholders is tested in src/words.rs.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { INTERESTS, LANGUAGES, LEVELS } from "../assets/static/pages/profile.js";
import { REASONS } from "../assets/static/report.js";
import { CADENCES, DELAYS } from "../assets/static/settings.js";
import * as words from "../assets/static/words.js";

const STATIC = new URL("../assets/static/", import.meta.url);
const SOURCE = new URL("../src/", import.meta.url);
const read = (url) => readFileSync(url, "utf8");
const catalogs = Object.fromEntries(words.LOCALES.map((l) => [l, JSON.parse(read(new URL(`words/${l}.json`, STATIC)))]));

const modules = ["./", "pages/"].flatMap((folder) =>
  readdirSync(new URL(folder, STATIC))
    .filter((name) => name.endsWith(".js"))
    .map((name) => read(new URL(`${folder}${name}`, STATIC))),
);
const server = readdirSync(SOURCE)
  .filter((name) => name.endsWith(".rs"))
  .map((name) => read(new URL(name, SOURCE)));

/** A key without what tells one from several, which there is a pair of. */
const plain = (key) => {
  const both = key.replace(/\.(one|other)$/, "");
  return `${both}.one` in catalogs.en && `${both}.other` in catalogs.en ? both : key;
};
const keys = new Set(Object.keys(catalogs.en).map(plain));

afterEach(() => words.set("en", {}));

test("each thing that a page says has words", () => {
  const said = modules.flatMap((text) => [...text.matchAll(/\bt\("([^"]+)"/g)].map((m) => m[1]));
  assert.ok(said.length > 100, `only ${said.length} found`);
  assert.deepEqual(said.filter((key) => !keys.has(key)), []);
  const lists = {
    interest: INTERESTS,
    level: LEVELS,
    reason: REASONS,
    language: LANGUAGES,
    cadence: CADENCES,
    delay: DELAYS,
    sitting_out: ["no", "next", "always"],
    sits_out: ["next", "always"],
    role: ["manager", "owner"],
  };
  for (const [name, values] of Object.entries(lists)) {
    assert.deepEqual(values.filter((v) => !keys.has(`${name}.${v}`)), [], name);
  }
});

test("there are no words that nothing says", () => {
  const code = [...modules, ...server].join("\n");
  const literals = new Set([...code.matchAll(/"([a-z_]+(?:\.[a-zA-Z0-9_]+)*)"/g)].map((m) => m[1]));
  // `interest.${i}` in a module, and "mail.{kind}.text" on the server
  const starts = [...code.matchAll(/[`"]([a-z_]+\.[a-z_]*)(?:\$\{|\{)/g)].map((m) => m[1]);
  const idle = [...keys].filter((key) => !literals.has(key) && !starts.some((s) => key.startsWith(s)));
  assert.deepEqual(idle, []);
  // an error that the server never answers with, and no module throws
  const codes = [...keys].filter((key) => key.startsWith("error.")).map((key) => key.slice("error.".length));
  assert.deepEqual(codes.filter((c) => !literals.has(c)), []);
});

test("no page says something that isn't in the catalogs", () => {
  // text in an element, rather than a key
  const loose = modules.flatMap((text) =>
    [...text.matchAll(/\bh\(\s*"[a-z0-9]+",\s*(?:\{[^}]*\}|null),\s*"([^"]+)"/g)].map((m) => m[1]),
  );
  // the name, and what shows when the catalog itself doesn't load
  const known = ["Plume", "Plume couldn't load. / Plume n'a pas pu se charger."];
  assert.deepEqual(loose.filter((text) => !known.includes(text)), []);
});

test("French has a space that doesn't break before its double signs", () => {
  for (const [key, text] of Object.entries(catalogs.fr)) {
    // addresses and placeholders have a colon too
    assert.ok(!/ [?!:;»]|« /.test(text), `${key}: ${text}`);
    assert.ok(!/[\p{L}\d}][?!;]|[\p{L}}]:(?!\/)/u.test(text), `${key} has no space: ${text}`);
  }
});

test("French has no name after a word that a vowel would shorten", () => {
  // "de Ana" has to be "d'Ana", which a catalog can't know
  for (const [key, text] of Object.entries(catalogs.fr)) {
    assert.ok(!/\b(de|que|le|la|se|ne|je|me|te|ce) \{(name|names|group|username)\}/.test(text), `${key}: ${text}`);
  }
});

test("the words keep to ascii signs", () => {
  for (const [locale, catalog] of Object.entries(catalogs)) {
    for (const [key, text] of Object.entries(catalog)) {
      assert.ok(!/[\u2013\u2014\u2018\u2019\u201c\u201d\u2026]/.test(text), `${locale} ${key}: ${text}`);
    }
  }
});

test("the lists are those of the server", () => {
  const rust = server.join("\n");
  const list = (name) => {
    const body = new RegExp(`pub const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\]`).exec(rust)[1];
    return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  };
  assert.deepEqual(INTERESTS, list("INTERESTS"));
  assert.deepEqual(LEVELS, list("LEVELS"));
  assert.deepEqual(REASONS, list("REASONS"));
  assert.deepEqual(words.LOCALES, list("LOCALES"));
});

test("words have their fields put in, and go with the number", () => {
  words.set("en", { a: "{name} and {name}, {other}", "b.one": "{n} letter", "b.other": "{n} letters" });
  assert.equal(words.t("a", { name: "{other}", other: "Ben" }), "{other} and {other}, Ben");
  assert.equal(words.t("a", {}), "{name} and {name}, {other}");
  assert.equal(words.t("b", { n: 1 }), "1 letter");
  assert.equal(words.t("b", { n: 1200 }), "1,200 letters");
  assert.equal(words.t("missing"), "missing");
  words.set("fr", { "b.one": "{n} lettre", "b.other": "{n} lettres" });
  // in French none is singular
  assert.equal(words.t("b", { n: 0 }), "0 lettre");
});

test("the language is the first of the browser's that there is", () => {
  assert.equal(words.pick(["de-DE", "fr-CA", "en"]), "fr");
  assert.equal(words.pick(["en-GB", "fr"]), "en");
  assert.equal(words.pick(["de"]), "en");
  assert.equal(words.pick(undefined), "en");
});

test("dates read well at the end of a sentence", () => {
  const today = new Date(2027, 0, 2);
  const then = new Date(2027, 0, 9, 18, 5);
  words.set("en", {});
  assert.equal(words.day(then, today), "Sat, Jan 9");
  assert.match(words.moment(then, today), /^Jan 9(,| at) 6:05\sPM$/);
  assert.equal(words.day(then, new Date(2026, 11, 30)), "Sat, Jan 9, 2027");
  words.set("fr", {});
  assert.equal(words.day(then, today), "samedi 9 janvier");
  assert.match(words.moment(then, today), /^9 janvier(,| à) 18:05$/);
  assert.equal(words.weekday(1), "lundi");
  assert.equal(words.weekday(7), "dimanche");
  assert.equal(words.hour(18), "18:00");
});
