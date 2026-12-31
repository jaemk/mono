// What the page of the places API asks, and how it takes the answers.

import assert from "node:assert/strict";
import { test } from "node:test";
import { addressOf, ask, distanceOf, nameOf, pathOf, spotText } from "../../../../static/places/ask.js";

test("a latitude and longitude ask for a town, and anything else is a search", () => {
  assert.equal(pathOf("Newport, RI"), "/places?q=Newport,+RI");
  assert.equal(pathOf("  02813 "), "/places?q=02813");
  assert.equal(pathOf("a&b#c%+"), "/places?q=a%26b%23c%25%2B");
  assert.equal(pathOf(""), "/places?q=");
  assert.equal(pathOf("39.74, -104.99"), "/places?at=39.74,-104.99");
  assert.equal(pathOf(" -14.28,-170.7 "), "/places?at=-14.28,-170.7");
  assert.equal(pathOf("0,0"), "/places?at=0,0");
  // out of range, or unfinished
  assert.equal(pathOf("91, 0"), "/places?q=91,+0");
  assert.equal(pathOf("0, 181"), "/places?q=0,+181");
  assert.equal(pathOf("39.74,"), "/places?q=39.74,");
  assert.equal(pathOf("39.74, -104."), "/places?q=39.74,+-104.");
  assert.equal(addressOf(pathOf("02813")), "https://kominick.com/places?q=02813");
});

test("a spot that was clicked reads as a spot again", () => {
  assert.equal(spotText(39.95412, -107.7), "39.954, -107.700");
  assert.equal(pathOf(spotText(52.9, 173.2)), "/places?at=52.900,173.200");
});

test("a place has its ZIP code in its name when it was found by it", () => {
  assert.equal(nameOf({ name: "Newport", state: "RI", zip: null }), "Newport, RI");
  assert.equal(nameOf({ name: "Charlestown", state: "RI", zip: "02813" }), "Charlestown, RI 02813");
});

test("the distance is said when there is one", () => {
  assert.equal(distanceOf({ distance_miles: null }), "");
  assert.equal(distanceOf({ distance_miles: 0 }), "0 miles from these coordinates");
  assert.equal(distanceOf({ distance_miles: 1 }), "1 mile from these coordinates");
  assert.equal(distanceOf({ distance_miles: 22.9 }), "22.9 miles from these coordinates");
});

test("an answer, a refusal, and no answer are told apart", async () => {
  const places = [{ name: "Newport" }];
  const good = await ask("/places?q=x", async () => Response.json({ places, credit: "GeoNames" }));
  assert.deepEqual([good.places, good.trouble], [places, null]);
  assert.deepEqual(JSON.parse(good.answer), { places, credit: "GeoNames" });

  const refused = await ask("/places", async () => Response.json({ error: "Too many searches." }, { status: 429 }));
  assert.deepEqual([refused.places, refused.trouble], [[], "Too many searches."]);
  assert.match(refused.answer, /Too many/);

  const broken = await ask("/places", async () => Response.json({}, { status: 500 }));
  assert.equal(broken.trouble, "The server answered 500.");

  const offline = () => Promise.reject(new TypeError("offline"));
  const page = async () => new Response("<html>");
  for (const get of [offline, page]) {
    const none = await ask("/places", get);
    assert.deepEqual([none.places, none.answer], [[], ""]);
    assert.match(none.trouble, /try again/);
  }
});
