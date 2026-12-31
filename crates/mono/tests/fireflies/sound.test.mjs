// The crickets (FIREFLY-12): quiet and slower when it is colder.

import assert from "node:assert/strict";
import { test } from "node:test";
import { chirpRate, loudness } from "../../../../static/fireflies/sound.js";

test("crickets chirp more slowly when it is colder", () => {
  assert.ok(chirpRate(55) < chirpRate(65));
  assert.ok(chirpRate(65) < chirpRate(75));
  assert.ok(chirpRate(75) < chirpRate(90));
  assert.ok(chirpRate(46) > 0, "never stops while it is on");
});

test("they are quieter when it is colder, and silent below 45 F", () => {
  assert.equal(loudness(44), 0);
  assert.ok(loudness(50) < loudness(70));
  assert.ok(loudness(70) < loudness(90));
  assert.ok(loudness(90) <= 1);
});
