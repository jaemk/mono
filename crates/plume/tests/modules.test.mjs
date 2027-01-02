// What plume's modules work out without a page: addresses, spans of letters, lengths, and places.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { codeOf } from "../assets/static/api.js";
import { arrival, length } from "../assets/static/compose.js";
import { device } from "../assets/static/pages/account.js";
import { countries, place, STATES } from "../assets/static/places.js";
import { match, safeNext } from "../assets/static/routes.js";
import { fresh, zones } from "../assets/static/settings.js";
import { count, find, overlaps, pieces, selected, trim, unbroken } from "../assets/static/spans.js";
import * as words from "../assets/static/words.js";

before(() => {
  const catalog = readFileSync(new URL("../assets/static/words/en.json", import.meta.url), "utf8");
  words.set("en", JSON.parse(catalog));
});

test("an address leads to a page", () => {
  const routes = { "/": "home", "/letters": "letters", "/thread/:id": "thread" };
  assert.deepEqual(match(routes, "/plume"), { name: "home", params: {} });
  assert.deepEqual(match(routes, "/plume/"), { name: "home", params: {} });
  assert.deepEqual(match(routes, "/plume/thread/12"), { name: "thread", params: { id: "12" } });
  assert.deepEqual(match(routes, "/plume/thread/%E0%A4%A"), { name: "thread", params: { id: "%E0%A4%A" } });
  for (const path of ["/plume/thread", "/plume/letters/1", "/plumes", "/", "/plume/static/app.js"]) {
    assert.equal(match(routes, path), null, path);
  }
});

test("signing in leads only to plume's own pages", () => {
  assert.equal(safeNext("/plume/thread/1?a=b", "/plume/letters"), "/plume/thread/1?a=b");
  const others = [
    null,
    "",
    "/nod",
    "/plumes",
    "https://evil.test/plume",
    "//evil.test/plume",
    "/\\evil.test/plume",
    "javascript:alert(1)",
    "/plume/../nod",
    "http://[",
  ];
  for (const next of others) assert.equal(safeNext(next, "/plume/letters"), "/plume/letters", String(next));
});

test("an answer that isn't from plume has words too", () => {
  assert.equal(codeOf(413), "too_long");
  assert.equal(codeOf(503), "away");
  assert.equal(codeOf(500), "failed");
});

test("a letter is in pieces around its corrections", () => {
  const body = "Un \u{1F600} deux trois";
  assert.equal(count(body), 15);
  const [late, early] = [{ from: 5, to: 9 }, { from: 3, to: 4 }];
  assert.deepEqual(pieces(body, [late, early]), [
    { text: "Un " },
    { text: "\u{1F600}", correction: early },
    { text: " " },
    { text: "deux", correction: late },
    { text: " trois" },
  ]);
  assert.deepEqual(pieces(body, []), [{ text: body }]);
  assert.deepEqual(pieces("deux", [{ from: 0, to: 4 }]).length, 1);
});

test("spans are trimmed, and don't overlap", () => {
  assert.deepEqual(trim("a  bc \n", 1, 7), { from: 3, to: 5 });
  assert.equal(trim("a  b", 1, 3), null);
  assert.ok(overlaps(0, 3, [{ from: 2, to: 5 }]));
  assert.ok(!overlaps(0, 2, [{ from: 2, to: 5 }]));
});

test("words that are typed in are found where nothing is corrected yet", () => {
  const body = "le chat et le chien";
  assert.deepEqual(find(body, " le ", []), { from: 0, to: 2 });
  assert.deepEqual(find(body, "le", [{ from: 0, to: 7 }]), { from: 11, to: 13 });
  assert.equal(find(body, "le", [{ from: 0, to: 19 }]), null);
  assert.equal(find(body, "la", []), null);
  assert.equal(find(body, "  ", []), null);
  // copied from the page, where the space before the mark doesn't break
  assert.deepEqual(find("Tu viens ? Oui", "viens\u00a0?", []), { from: 3, to: 10 });
  assert.deepEqual(find("Tu viens\u00a0? Oui", "viens ?", []), { from: 3, to: 10 });
});

test("a line doesn't end before a mark that has a space in French", () => {
  assert.equal(unbroken("« Ici ? » Oui : non !").replaceAll("\u00a0", "~"), "«~Ici~?~» Oui~: non~!");
  assert.equal(unbroken("Un, deux\n? a;b"), "Un, deux\n? a;b");
  const body = "Tu viens ? \u{1F600} « Oui »";
  assert.equal(count(unbroken(body)), count(body));
});

/** As much of a document as `selected` looks at: pieces of text, each with where it starts, or a correction. */
function letter(...texts) {
  let at = 0;
  const root = { nodeType: 1, childNodes: [] };
  for (const text of texts) {
    const corrected = Array.isArray(text);
    const words = corrected ? text[0] : text;
    const element = { nodeType: 1, textContent: words, dataset: corrected ? {} : { from: String(at) } };
    element.childNodes = [{ nodeType: 3, data: words, parentElement: element }];
    root.childNodes.push(element);
    at += count(words);
  }
  const all = new Set([root, ...root.childNodes, ...root.childNodes.map((e) => e.childNodes[0])]);
  root.contains = (node) => all.has(node);
  return root;
}

const selection = (startContainer, startOffset, endContainer, endOffset) => ({
  isCollapsed: startContainer === endContainer && startOffset === endOffset,
  rangeCount: 1,
  getRangeAt: () => ({ startContainer, startOffset, endContainer, endOffset }),
});

test("a selection is counted in characters of the whole letter", () => {
  const root = letter("Un \u{1F600} ", ["deux"], " trois");
  const [first, corrected, last] = root.childNodes.map((e) => e.childNodes[0]);
  // the smiley takes two places in a string and is one character
  assert.deepEqual(selected(root, selection(first, 0, first, 5)), { from: 0, to: 4 });
  assert.deepEqual(selected(root, selection(last, 1, last, 6)), { from: 10, to: 15 });
  // from the piece after the correction up to what comes after the letter
  assert.deepEqual(selected(root, selection(last, 1, { nodeType: 1 }, 0)), { from: 10, to: 15 });
  assert.deepEqual(selected(root, selection(root, 2, root, 3)), { from: 9, to: 15 });
  assert.equal(selected(root, selection(corrected, 0, last, 2)), null);
  assert.equal(selected(root, selection({ nodeType: 1 }, 0, last, 2)), null);
  assert.equal(selected(root, selection(last, 2, last, 2)), null);
  assert.equal(selected(root, null), null);
});

test("a letter's length is said in characters", () => {
  assert.deepEqual(length("  a\n"), { ok: false, words: "199 characters to go. A letter has at least 200." });
  assert.equal(length("a".repeat(199)).words, "1 character to go. A letter has at least 200.");
  assert.deepEqual(length("\u{1F600}".repeat(200)), { ok: true, words: "200 of 10,000 characters" });
  assert.ok(length("a".repeat(10_000)).ok);
  assert.equal(length("a".repeat(10_001)).words, "1 character too many. A letter has at most 10,000.");
});

test("when a letter arrives goes by the group's delay", () => {
  assert.equal(arrival(0), "It arrives as soon as you send it.");
  const now = Date.now();
  const then = words.moment(now + 24 * 3_600_000);
  assert.equal(arrival(24, now), `If you send it now, it arrives ${then}.`);
});

test("the lengths are the server's", () => {
  const rust = readFileSync(new URL("../src/letters.rs", import.meta.url), "utf8");
  const limit = (name) => Number(new RegExp(`${name}: usize = ([\\d_]+)`).exec(rust)[1].replaceAll("_", ""));
  assert.ok(!length("a".repeat(limit("MIN_LETTER_CHARS") - 1)).ok && length("a".repeat(limit("MIN_LETTER_CHARS"))).ok);
  assert.ok(length("a".repeat(limit("MAX_LETTER_CHARS"))).ok && !length("a".repeat(limit("MAX_LETTER_CHARS") + 1)).ok);
});

test("the time zones of the US come first, and the group's own is among them", () => {
  const all = zones("Europe/Paris", "Mars/Olympus");
  assert.equal(all[0], "America/New_York");
  assert.ok(all.includes("Mars/Olympus"));
  assert.equal(new Set(all).size, all.length);
  assert.ok(zones(fresh().tz).includes(fresh().tz));
});

test("a place is as coarse as the profile", () => {
  assert.equal(place({ country: null, region: "" }), "");
  assert.equal(place({ country: "US", region: "Rhode Island" }), "Rhode Island");
  assert.equal(place({ country: "US", region: "" }), "United States");
  assert.equal(place({ country: "FR", region: "Bretagne" }), "Bretagne, France");
  const all = countries();
  assert.deepEqual(all.slice(0, 3).map(([code]) => code), ["US", "CA", "FR"]);
  assert.equal(new Set(all.map(([code]) => code)).size, all.length);
  // each code has a name
  assert.deepEqual(all.filter(([code, name]) => code === name), []);
  assert.equal(new Set(STATES).size, 56);
});

test("a browser is told by what it says of itself", () => {
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
  const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  assert.equal(device(safari), "Safari, iPhone");
  assert.equal(device(chrome), "Chrome, Windows");
  assert.equal(device(`${chrome} Edg/159.0.0.0`), "Edge, Windows");
  assert.equal(device("curl/8.0"), "");
});
