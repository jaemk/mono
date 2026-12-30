import assert from "node:assert/strict";
import { test } from "node:test";
import { LATE, Ringing } from "../../../../static/bells/player.js";
import { find, prepare } from "../../../../static/bells/methods.js";
import { Pacer, build } from "../../../../static/bells/touch.js";

globalThis.document ??= {};

function fake(now) {
  const struck = [];
  return {
    struck,
    now: () => now,
    strike(bell, n, t) {
      struck.push({ bell, t });
      return { t };
    },
    takeBack() {},
  };
}

test("blows that are handed over after their time stay silent", () => {
  const touch = build([{ rounds: 4 }, { method: prepare(find("plain-bob-minor")) }], {});
  const sounder = fake(100);
  // the first pulls began ten seconds ago
  const source = new Pacer(touch, { start: 90, pull: 2.5 });
  const ringing = new Ringing(sounder, source, touch, { shown: () => true });
  ringing.start();
  ringing.stop();
  assert.ok(ringing.blows.length > 0);
  assert.ok(sounder.struck.every((blow) => blow.t >= 100 - LATE));
  assert.ok(sounder.struck.length < ringing.blows.length);
});

test("blows that are on time are struck", () => {
  const touch = build([{ rounds: 4 }, { method: prepare(find("plain-bob-minor")) }], {});
  const sounder = fake(100);
  const source = new Pacer(touch, { start: 100.5, pull: 2.5 });
  const ringing = new Ringing(sounder, source, touch, { shown: () => true });
  ringing.start();
  ringing.stop();
  assert.equal(sounder.struck.length, ringing.blows.length);
  assert.ok(sounder.struck.length > 0);
});
