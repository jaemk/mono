import { test } from "node:test";
import assert from "node:assert/strict";
import { nod, H, D, MIN, RULES } from "../helpers.mjs";

const { dollars, parseDollars, priceInput, zoneName, waitText, waitHours, left, ago, deviceName, linkHost, parseRoute } = nod;

test("dollars group thousands and drop zero cents, as money.rs", () => {
  assert.equal(dollars(0), "$0");
  assert.equal(dollars(5), "$0.05");
  assert.equal(dollars(3200), "$32");
  assert.equal(dollars(123450), "$1,234.50");
  assert.equal(dollars(10000000), "$100,000");
  assert.equal(dollars(-1050), "-$10.50");
});

test("typed prices become cents within range", () => {
  assert.equal(parseDollars("12"), 1200);
  assert.equal(parseDollars("12.5"), 1250);
  assert.equal(parseDollars(" $1,200.05 "), 120005);
  assert.equal(parseDollars(".99"), 99);
  assert.equal(parseDollars("12."), 1200);
  assert.equal(parseDollars("12,345"), 1234500);
  assert.equal(parseDollars("100000"), 10000000);
  for (const bad of ["", "0", "0.00", "abc", "1.234", "-5", "100000.01", "1e3", "12,50", "1,2,3", "1234,567", "1,200,5", ",500"]) {
    assert.equal(parseDollars(bad), null, bad);
  }
});

test("price fields show whole dollars bare and cents to two places", () => {
  assert.equal(priceInput(3200), "32");
  assert.equal(priceInput(3250), "32.50");
});

test("a time zone goes by its city", () => {
  assert.equal(zoneName("America/New_York"), "New York");
  assert.equal(zoneName("America/Argentina/Buenos_Aires"), "Buenos Aires");
  assert.equal(zoneName("UTC"), "UTC");
});

test("waits read in days when whole, as money.rs", () => {
  assert.equal(waitText(0), "no wait");
  assert.equal(waitText(24), "1 day");
  assert.equal(waitText(72), "3 days");
  assert.equal(waitText(12), "12 h");
});

test("the wait is the highest tier reached", () => {
  assert.equal(waitHours(RULES, 4999), 0);
  assert.equal(waitHours(RULES, 5000), 24);
  assert.equal(waitHours(RULES, 25000), 72);
  assert.equal(waitHours(RULES, 100000), 168);
});

test("time left rounds up to the minute and the hour", () => {
  assert.equal(left(-5), "a minute");
  assert.equal(left(MIN), "a minute");
  assert.equal(left(20 * MIN), "20 min");
  assert.equal(left(59 * MIN), "59 min");
  assert.equal(left(59 * MIN + 1), "1 h");
  assert.equal(left(3 * H), "3 h");
  assert.equal(left(D), "1 day");
  assert.equal(left(D + 4 * H - 1), "1 day 4 h");
  assert.equal(left(3 * D - 2 * H), "2 days 22 h");
  // from there on the nearest day says enough
  assert.equal(left(3 * D), "3 days");
  assert.equal(left(13 * D + 23 * H), "14 days");
  assert.equal(left(5 * D + 3 * H), "5 days");
});

test("time since reads like speech", () => {
  assert.equal(ago(10000), "just now");
  assert.equal(ago(5 * MIN), "5 min ago");
  assert.equal(ago(H), "an hour ago");
  assert.equal(ago(5 * H), "5 hours ago");
  assert.equal(ago(D + H), "yesterday");
  assert.equal(ago(4 * D), "4 days ago");
});

test("devices are named by browser and system", () => {
  assert.equal(deviceName("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36"), "Chrome on Android");
  assert.equal(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1"), "Safari on iPhone");
  assert.equal(deviceName("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0"), "Edge on Windows");
  assert.equal(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:133.0) Gecko/20100101 Firefox/133.0"), "Firefox on Mac");
  assert.equal(deviceName("Mozilla/5.0 (X11; Linux x86_64)"), "Linux");
  // others are Chrome or Safari underneath, and say that too
  const ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  assert.equal(deviceName(ios + " CriOS/131.0 Mobile/15E148 Safari/604.1"), "Chrome on iPhone");
  assert.equal(deviceName(ios + " FxiOS/133.0 Mobile/15E148 Safari/605.1.15"), "Firefox on iPhone");
  assert.equal(deviceName(ios + " Version/17.0 EdgiOS/131.0 Mobile/15E148 Safari/604.1"), "Edge on iPhone");
  assert.equal(deviceName(ios.replace("iPhone;", "iPad;") + " Version/18.1 Mobile/15E148 Safari/604.1"), "Safari on iPad");
  const android = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)";
  assert.equal(deviceName(android + " SamsungBrowser/27.0 Chrome/125.0 Mobile Safari/537.36"), "Samsung Internet on Android");
  assert.equal(deviceName(android + " Chrome/131.0 Mobile Safari/537.36 EdgA/131.0"), "Edge on Android");
  assert.equal(deviceName(android + " Chrome/131.0 Mobile Safari/537.36 OPR/86.0"), "Opera on Android");
  assert.equal(deviceName("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"), "Chrome on Chromebook");
  assert.equal(deviceName("curl/8.0"), "a browser");
  assert.equal(deviceName(null), "a browser");
});

test("links show their host", () => {
  assert.equal(linkHost("https://www.keychron.com/k2?x=1"), "keychron.com");
  assert.equal(linkHost("not a url"), "not a url");
});

test("a typed link is cleaned, and what isn't one is caught", () => {
  const { cleanLink } = nod;
  assert.equal(cleanLink("  "), "");
  assert.equal(cleanLink(" https://a.example/x "), "https://a.example/x");
  // as it was pasted, whatever it ends with
  assert.equal(cleanLink("https://a.example/what?"), "https://a.example/what?");
  assert.equal(cleanLink("Desk lamp https://a.example/x."), "https://a.example/x");
  assert.equal(cleanLink("www.a.example"), "https://www.a.example");
  assert.equal(cleanLink("a.example/lamp?c=1"), "https://a.example/lamp?c=1");
  for (const bad of ["the shop in town", "ftp://x.example", "lamp", "a.example lamp", "javascript:alert(1)"]) assert.equal(cleanLink(bad), null, bad);
});

test("a share becomes a title and a link, however the app sent it", () => {
  const share = (o) => nod.sharedAsk(new URLSearchParams(o));
  assert.deepEqual(share({ text: "Look: https://a.example/lamp!" }), { title: "Look:", link: "https://a.example/lamp" });
  // chrome on android: the page's title, and the link as text
  assert.deepEqual(share({ title: "Desk lamp", text: "https://a.example/lamp" }), { title: "Desk lamp", link: "https://a.example/lamp" });
  // a shop's app: all in the text
  assert.deepEqual(share({ text: "Check this out:\nDesk lamp https://a.example/x" }), { title: "Check this out: Desk lamp", link: "https://a.example/x" });
  assert.deepEqual(share({ title: "Lamp", url: "https://a.example/u", text: "https://a.example/t" }), { title: "Lamp", link: "https://a.example/u" });
  assert.deepEqual(share({ text: "just words" }), { title: "just words", link: "" });
  assert.equal(share({ title: "x".repeat(300) }).title.length, 120);
  assert.equal(share({}), null);
  assert.equal(share({ title: " ", text: "" }), null);
});

test("the same thing is noticed by its words, whichever title says more", () => {
  const had = [{ title: "Desk lamp" }, { title: "Trail shoes, size 11" }, { title: "TV" }, { title: "Bücherregal" }];
  const found = (title) => (nod.sameThing(had, title) || {}).title;
  assert.equal(found("lamps"), "Desk lamp");
  assert.equal(found("a brass desk lamp for the hall"), "Desk lamp");
  assert.equal(found("Trail shoe"), "Trail shoes, size 11");
  assert.equal(found("bücherregal"), "Bücherregal");
  // some words in common isn't the same thing, and short ones say nothing
  assert.equal(found("desk chair"), undefined);
  assert.equal(found("tv"), undefined);
  assert.equal(found(""), undefined);
  assert.equal(nod.sameThing([], "lamp"), null);
});

test("paths name their page", () => {
  assert.equal(parseRoute("/nod", "").name, "mine");
  assert.equal(parseRoute("/nod/", "").name, "mine");
  assert.equal(parseRoute("/nod/decide", "").name, "decide");
  assert.equal(parseRoute("/nod/more", "").name, "more");
  assert.equal(parseRoute("/nod/agents", "").name, "agents");
  assert.equal(parseRoute("/nod/start", "").name, "start");
  assert.equal(parseRoute("/nod/recover", "").name, "recover");
  assert.equal(parseRoute("/nod/r/42", "").id, 42);
  assert.deepEqual([parseRoute("/nod/join/abc", "").name, parseRoute("/nod/join/abc", "").token], ["join", "abc"]);
  assert.equal(parseRoute("/nod/reset/xyz", "").name, "reset");
  assert.equal(parseRoute("/nod/history", "?who=partner").params.get("who"), "partner");
  assert.equal(parseRoute("/nod/nowhere", "").name, "mine");
  // with nothing before them, on nod's own host
  assert.equal(parseRoute("/", "", "").name, "mine");
  assert.equal(parseRoute("/decide/", "", "").name, "decide");
  assert.equal(parseRoute("/r/42", "", "").id, 42);
  assert.equal(parseRoute("/join/abc", "", "").token, "abc");
});
