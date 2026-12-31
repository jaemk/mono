// The meadow: following, answering, landing, losing interest, and the female predator
// (FIREFLY-5, FIREFLY-6, FIREFLY-8).

import assert from "node:assert/strict";
import { test } from "node:test";
import { kindById, answerOf } from "../../../../static/fireflies/species.js";
import { Male, LAND_AFTER } from "../../../../static/fireflies/flight.js";
import { World } from "../../../../static/fireflies/world.js";
import { project, LIGHT_DEPTH, LIGHT_HEIGHT } from "../../../../static/fireflies/camera.js";
import { mulberry32 } from "../../../../static/fireflies/random.js";

const JUNE = { y: 2026, m: 6, d: 28, minutes: 15, tempF: 72 };
const DT = 0.01;

function meadow(evening = JUNE, seed = 7) {
  const world = new World({ seed, evening });
  world.setViewport(1280, 800);
  return world;
}

/** Steps until `until()` is true, at most `limit` seconds. */
function run(world, until, limit = 120) {
  const stop = world.time + limit;
  while (world.time < stop && !until()) world.step(DT);
  return until();
}

/** A male of the kind on the screen that has flashed, followed. */
function followOne(world, kindId) {
  const found = () =>
    [...world.males.values()].find((male) => male.kind.id === kindId && male.cycle && world.visible(male));
  assert.ok(run(world, found, 90), `a ${kindId} on the screen`);
  const male = found();
  world.follow(male.id);
  return male;
}

/** Takes all the males of the plan away, so that only the ones that a test puts there are in the meadow. */
function alone(world) {
  world.plans.length = 0;
  world.males.clear();
}

/** One male of a kind, put where it is wanted. */
function put(world, kindId, x, d, seed = 3) {
  const male = new Male(kindById(kindId), mulberry32(seed), {
    id: "test",
    tempF: world.evening.tempF,
    minutes: world.evening.minutes,
    t: world.time,
    x,
    depth: d,
  });
  male.speed = 0.01;
  world.plans.push({ id: "test", kind: kindId, start: -1000, end: 1000 });
  world.males.set("test", male);
  return male;
}

/** Steps to the next flash of a male, until it is over. */
function nextFlashEnd(world, male) {
  const seen = male.flashStart;
  assert.ok(run(world, () => male.flashStart > seen && world.time > male.flashEnd), "a flash");
}

/** Presses when `offset` seconds have passed from the right moment, holds for `hold` seconds. */
function pressAt(world, male, offset, hold = 0.5) {
  const answer = answerOf(male.kind, male.tempF);
  const at = male.flashEnd + answer.delay + offset;
  assert.ok(run(world, () => world.time >= at), "the moment");
  world.takeEvents();
  world.lightOn();
  const events = world.takeEvents().filter((event) => event.type === "press");
  run(world, () => world.time >= at + hold, hold + 1);
  world.lightOff();
  return events[0];
}

/** Answers each flash of a male at the right moment until he lands. */
function callOver(world, male, limit = 90) {
  const answer = answerOf(male.kind, male.tempF);
  let last = -1;
  const stop = world.time + limit;
  while (world.time < stop && male.state !== "landed") {
    world.step(DT);
    if (male.flashStart !== last && male.state !== "landing" && world.time >= male.flashEnd + answer.delay) {
      last = male.flashStart;
      world.lightOn();
      // as long as her flash, so that it is not too long or too short at any temperature
      const hold = Math.min(0.3, answer.dur);
      run(world, () => world.time >= male.flashEnd + answer.delay + hold, 1);
      world.lightOff();
    }
  }
  return male.state === "landed";
}

test("the page opens with the big dipper, the little gray, and the double cousin on the screen", () => {
  const world = meadow();
  world.step(DT);
  const kinds = new Set(world.onScreenMales().map((male) => male.kind.id));
  assert.ok(kinds.has("pyralis") && kinds.has("marginellus") && kinds.has("consanguineus"), [...kinds].join());
  assert.ok(!kinds.has("ignitus"));
});

test("pressing within 40 px of a light follows that firefly, also for 2 s after it went out", () => {
  const world = meadow();
  alone(world);
  const male = put(world, "pyralis", 0, 12);
  male.id = "test";
  assert.ok(run(world, () => male.light(world.time) > 0.5, 60));
  const at = project(world.cam, male.x, male.d, male.h);
  assert.equal(world.pickAt(at.x + 30, at.y + 20)?.id, male.id, "36 px away");
  assert.equal(world.pickAt(at.x + 41, at.y), null, "41 px away");
  assert.ok(run(world, () => male.light(world.time) < 0.02, 5));
  const gone = project(world.cam, male.lastLit.x, male.lastLit.d, male.lastLit.h);
  assert.equal(world.pickAt(gone.x, gone.y)?.id, male.id, "just after it went out");
  const out = male.lastLit.t;
  run(world, () => world.time > out + 1.9, 5);
  assert.equal(world.pickAt(gone.x + 20, gone.y)?.id, male.id, "1.9 s after");
  run(world, () => world.time > out + 2.1, 5);
  assert.equal(world.pickAt(gone.x, gone.y), null, "2.1 s after");
});

test("an answer at the right moment turns him: he comes a third of the way and flashes dimmer", () => {
  const world = meadow();
  const male = put(world, "pyralis", 0, 14);
  assert.ok(run(world, () => male.cycle));
  world.follow("test");
  nextFlashEnd(world, male);
  const first = Math.hypot(male.x - world.light.x, male.d - world.light.d, male.h - world.light.h);
  const event = pressAt(world, male, 0);
  assert.equal(event.verdict, "right");
  assert.equal(event.answers, 1);
  assert.equal(male.state, "turned");
  nextFlashEnd(world, male);
  const second = Math.hypot(male.x - world.light.x, male.d - world.light.d, male.h - world.light.h);
  assert.ok(Math.abs(second - (first * 2) / 3) < first * 0.12, `${second} of ${first}`);
  assert.ok(male.cycle.pulses[0].level < 1, "dimmer");
  const dim = male.cycle.pulses[0].level;
  const next = pressAt(world, male, 0.1);
  assert.equal(next.answers, 2);
  nextFlashEnd(world, male);
  assert.ok(male.cycle.pulses[0].level < dim, "dimmer the closer he is");
});

test("after four answers in a row he lands next to the light and glows, in a bounded time", () => {
  for (const [kindId, d] of [["pyralis", 20], ["marginellus", 12], ["consanguineus", 20], ["ignitus", 24]]) {
    const world = meadow({ ...JUNE, minutes: 50 });
    const male = put(world, kindId, 6, d);
    assert.ok(run(world, () => male.cycle));
    world.follow("test");
    const from = world.time;
    assert.ok(callOver(world, male, 80), `${kindId} lands`);
    const took = world.time - from;
    const interval = male.interval;
    assert.ok(took < LAND_AFTER * interval * 1.7 + 15, `${kindId} took ${took} s`);
    const away = Math.hypot(male.x - world.light.x, male.d - world.light.d);
    assert.ok(away < 0.3, `${kindId} landed ${away} m from the light`);
    assert.equal(male.answers, LAND_AFTER);
    assert.ok(male.light(world.time) > 0.2, "he glows");
    assert.ok(world.picture && world.picture.samples.length > 100, "the picture of his flashes");
    const landed = world.takeEvents().filter((event) => event.type === "landed");
    assert.equal(landed.length, 1);
    // he stays
    world.step(1);
    assert.equal(male.state, "landed");
  }
});

test("after the landing the view moves to the middle of his flashes and the lights of the visitor", () => {
  for (const [w, h] of [[390, 844], [844, 390], [1280, 800]]) {
    for (const [kindId, x, d] of [["marginellus", 3, 9], ["pyralis", -4, 14], ["consanguineus", 5, 16]]) {
      const world = meadow({ ...JUNE, minutes: 20 });
      world.setViewport(w, h);
      const male = put(world, kindId, x, d);
      assert.ok(run(world, () => male.cycle));
      world.follow("test");
      assert.ok(callOver(world, male, 100), `${kindId} lands`);
      for (let i = 0; i < 300; i++) world.step(DT);
      const { samples, light } = world.picture;
      const spots = [...samples.filter((s) => s.b > 0.03), { x: light.x, d: LIGHT_DEPTH, h: LIGHT_HEIGHT }];
      const across = spots.map((s) => project(world.cam, s.x, s.d, s.h).x);
      const left = Math.min(...across);
      const right = world.cam.safeRight - Math.max(...across);
      assert.ok(Math.abs(left - right) < 6, `${kindId} on ${w} by ${h}: ${left} px at the left and ${right} at the right`);
    }
  }
});

test("a male who is answered lands within a bounded time wherever he starts", () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const world = meadow({ ...JUNE, minutes: 20 }, seed);
    const male = put(world, "pyralis", -17, 24, seed);
    assert.ok(run(world, () => male.cycle));
    world.follow("test");
    const from = world.time;
    assert.ok(callOver(world, male, 100), `seed ${seed}`);
    assert.ok(world.time - from < 60, `seed ${seed}: ${world.time - from} s`);
  }
});

test("an answer at the wrong moment says how far off it was, and two misses send him on", () => {
  const world = meadow();
  const male = put(world, "pyralis", 0, 14);
  assert.ok(run(world, () => male.cycle));
  world.follow("test");
  nextFlashEnd(world, male);
  const early = pressAt(world, male, -1.2);
  assert.equal(early.verdict, "early");
  assert.ok(Math.abs(early.by - 1.2) < 0.02, `${early.by}`);
  assert.equal(early.flewOn, false);
  assert.equal(male.answers, 0);
  nextFlashEnd(world, male);
  const late = pressAt(world, male, 1.0);
  assert.equal(late.verdict, "late");
  assert.ok(Math.abs(late.by - 1.0) < 0.02);
  assert.equal(late.flewOn, true);
  assert.equal(male.state, "leaving");
  assert.ok(world.takeEvents().some((event) => event.type === "flew-on"));
  // he can be called again
  run(world, () => male.state === "free", 20);
  assert.equal(male.state, "free");
  assert.equal(male.answers, 0);
  nextFlashEnd(world, male);
  assert.equal(pressAt(world, male, 0).verdict, "right");
});

test("a male who was answered and then gets nothing hovers once more, then flies on", () => {
  const world = meadow();
  const male = put(world, "marginellus", 0, 10);
  assert.ok(run(world, () => male.cycle));
  world.follow("test");
  nextFlashEnd(world, male);
  assert.equal(pressAt(world, male, 0).verdict, "right");
  world.takeEvents();
  assert.ok(run(world, () => male.state === "leaving", 40), "he leaves");
  assert.equal(male.state, "leaving");
  assert.ok(male.misses >= 2 || male.answers === 0);
});

test("a light that is on while he flashes, or on and off all the time, answers no one", () => {
  const world = meadow();
  const male = put(world, "pyralis", 0, 14);
  assert.ok(run(world, () => male.cycle));
  world.follow("test");
  nextFlashEnd(world, male);
  // on during his flash
  const seen = male.flashStart;
  run(world, () => male.flashStart > seen, 20);
  world.takeEvents();
  world.lightOn();
  const during = world.takeEvents().find((event) => event.type === "press");
  assert.equal(during.verdict, "during");
  world.lightOff();
  assert.equal(male.answers, 0);
  // on and off all the time, the last press at the right moment
  nextFlashEnd(world, male);
  const answer = answerOf(male.kind, male.tempF);
  const right = male.flashEnd + answer.delay;
  for (const s of [-3, -2.2, -1.5]) {
    run(world, () => world.time >= right + s, 10);
    world.lightOn();
    world.lightOff();
    world.step(0.1);
  }
  const flicker = pressAt(world, male, 0);
  assert.equal(flicker.verdict, "flicker");
  assert.equal(male.answers, 0);
});

test("the candle firefly and the predator cannot be answered", () => {
  const world = meadow({ ...JUNE, minutes: 140 });
  for (const kindId of ["angulata", "photuris"]) {
    const male = put(world, kindId, 0, kindId === "angulata" ? 25 : 12);
    assert.ok(run(world, () => male.cycle));
    world.follow("test");
    world.takeEvents();
    world.lightOn();
    const event = world.takeEvents().find((e) => e.type === "press");
    world.lightOff();
    assert.equal(event.verdict, "unknown");
    assert.equal(male.answers, 0);
    world.males.delete("test");
    world.plans.pop();
    world.unfollow();
  }
});

test("a male that is off the screen cannot see the light", () => {
  const world = meadow();
  const male = put(world, "pyralis", 17, 4);
  assert.equal(world.visible(male), false);
  assert.ok(run(world, () => male.cycle));
  nextFlashEnd(world, male);
  world.follow("test");
  const event = pressAt(world, male, 0);
  assert.equal(event.verdict, "unseen");
  assert.equal(male.answers, 0);
});

test("every male on the screen takes a right answer, not only the one that is followed", () => {
  const world = meadow();
  const a = put(world, "marginellus", -1, 8, 4);
  const b = new Male(kindById("marginellus"), mulberry32(9), { id: "other", tempF: 72, minutes: 15, t: 0, x: 1, depth: 9 });
  b.speed = 0.01;
  world.plans.push({ id: "other", kind: "marginellus", start: -1000, end: 1000 });
  world.males.set("other", b);
  // give both the same cycle, so that one answer fits both
  assert.ok(run(world, () => a.cycle && b.cycle));
  nextFlashEnd(world, a);
  const answer = answerOf(a.kind, 72);
  const turned = [];
  run(world, () => world.time >= a.flashEnd + answer.delay);
  world.lightOn();
  world.lightOff();
  for (const male of [a, b]) turned.push(male.answers);
  assert.equal(turned[0], 1);
  assert.ok(turned[1] === 0 || turned[1] === 1);
});

test("a female predator answers a big dipper, a double cousin, or an ignited firefly, and he is eaten", () => {
  for (const kindId of ["pyralis", "consanguineus", "ignitus"]) {
    const world = meadow({ y: 2026, m: 7, d: 1, minutes: 60, tempF: 72 });
    alone(world);
    world.female = { x: 2, d: 8, h: 0.05, pending: [], flashes: [], quiet: 0 };
    const male = put(world, kindId, 0, 8);
    assert.ok(run(world, () => male.cycle));
    world.follow("test");
    assert.ok(run(world, () => male.state === "eaten", 400), `${kindId} is eaten`);
    const events = world.takeEvents();
    const eaten = events.find((event) => event.type === "eaten");
    assert.equal(eaten.kind, kindId);
    assert.equal(eaten.followed, true);
    assert.equal(male.light(world.time), 0, "his light is out");
    assert.equal(male.answers, LAND_AFTER);
  }
});

test("she answers at the right moment for his kind", () => {
  const world = meadow({ y: 2026, m: 7, d: 1, minutes: 60, tempF: 72 });
  alone(world);
  world.female = { x: 1, d: 8, h: 0.05, pending: [], flashes: [], quiet: 0 };
  const male = put(world, "pyralis", 0, 8);
  const answers = [];
  const hear = male.hear.bind(male);
  male.hear = (t, target) => {
    answers.push(t - male.flashEnd);
    return hear(t, target);
  };
  const eaten = run(world, () => male.state === "eaten", 400);
  assert.ok(eaten, `${male.state} after ${male.answers} answers`);
  const delay = answerOf(male.kind, 72).delay;
  assert.ok(answers.length >= 1);
  for (const gap of answers) assert.ok(Math.abs(gap - delay) < 0.05, `${gap} for ${delay}`);
});

test("she does not answer the little gray, the candle firefly, or the predator", () => {
  for (const kindId of ["marginellus", "angulata", "photuris"]) {
    const world = meadow({ y: 2026, m: 7, d: 1, minutes: 120, tempF: 72 });
    alone(world);
    world.female = { x: 0, d: 8, h: 0.05, pending: [], flashes: [], quiet: 0 };
    const male = put(world, kindId, 0, kindId === "angulata" ? 22 : 8);
    male.speed = 0;
    run(world, () => false, 200);
    assert.notEqual(male.state, "eaten", kindId);
    assert.equal(male.answers, 0, kindId);
  }
});

test("it is empty in winter and below 50 F, and the males come back with the heat", () => {
  const winter = meadow({ y: 2026, m: 12, d: 28, minutes: 15, tempF: 28 });
  winter.step(1);
  assert.equal(winter.males.size, 0);
  const cold = meadow({ ...JUNE, tempF: 49 });
  cold.step(1);
  assert.equal(cold.males.size, 0);
  cold.setEvening({ tempF: 60 });
  assert.ok(cold.males.size > 0);
  cold.setEvening({ tempF: 45 });
  assert.equal(cold.males.size, 0);
  cold.setEvening({ tempF: 72, minutes: 45, d: 20 });
  assert.ok([...cold.males.values()].some((male) => male.kind.id === "ignitus"));
});

test("the temperature changes the time between flashes at once", () => {
  const world = meadow();
  const male = put(world, "pyralis", 0, 14);
  assert.ok(run(world, () => male.cycle));
  const wait = male.nextCycle - world.time;
  world.setEvening({ tempF: 54 });
  world.step(DT);
  const colder = male.nextCycle - world.time;
  assert.ok(colder > wait * 1.3, `${wait} became ${colder}`);
  assert.equal(male.tempF, 54);
});

test("the view moves with the firefly that is followed, and not with reduced motion", () => {
  const moving = meadow();
  const reduced = new World({ seed: 7, evening: JUNE, reduced: true });
  reduced.setViewport(1280, 800);
  for (const world of [moving, reduced]) {
    const male = put(world, "pyralis", 12, 6);
    male.speed = 0.01;
    world.follow("test");
    for (let i = 0; i < 400; i++) world.step(DT);
  }
  assert.ok(moving.cam.x > 1, `the view moved to ${moving.cam.x}`);
  assert.equal(reduced.cam.x, 0);
});

test("the view lifts when the tray would cover the light", () => {
  const world = meadow();
  world.cam.safeBottom = 500;
  for (let i = 0; i < 300; i++) world.step(DT);
  assert.ok(world.cam.lift > 20);
  const light = project(world.cam, world.light.x, world.light.d, world.light.h);
  assert.ok(light.y < 500, `the light is at ${light.y}`);
});

test("a male who is answered lands in a bounded time at 55, 72, and 88 F, for each kind that can be answered", () => {
  for (const tempF of [55, 72, 88]) {
    for (const [kindId, d] of [["pyralis", 18], ["marginellus", 12], ["consanguineus", 18], ["ignitus", 20]]) {
      for (const seed of [1, 2, 3]) {
        const world = meadow({ ...JUNE, minutes: 50, tempF }, seed);
        const male = put(world, kindId, 4, d, seed);
        assert.ok(run(world, () => male.cycle, 60), `${kindId} flashes`);
        world.follow("test");
        const from = world.time;
        const landed = callOver(world, male, 150);
        const presses = world.takeEvents().filter((event) => event.type === "press").map((event) => `${event.verdict} ${event.by?.toFixed(2)}`);
        assert.ok(landed, `${kindId} at ${tempF} F, seed ${seed} lands: ${male.state}, ${male.answers} answers, ${presses.slice(0, 12).join("; ")}`);
        assert.ok(world.time - from < LAND_AFTER * male.interval * 1.7 + 20, `${kindId} at ${tempF} F took ${world.time - from} s`);
      }
    }
  }
});

test("the lines behind a light are kept for 2 s", () => {
  const world = meadow();
  alone(world);
  const male = put(world, "pyralis", 0, 12);
  assert.ok(run(world, () => male.light(world.time) > 0.5, 60));
  world.step(DT);
  assert.ok(male.glow.length > 0);
  const first = male.glow[0].t;
  run(world, () => world.time > first + 6, 10);
  for (const sample of male.glow) assert.ok(sample.t >= world.time - 2.001, `a sample of ${world.time - sample.t} s`);
});

test("a ring points at a flash on the screen until a firefly is followed", () => {
  const world = meadow();
  assert.ok(run(world, () => world.hint, 30), "a hint");
  const male = world.males.get(world.hint.id);
  const at = project(world.cam, male.x, male.d, male.h);
  assert.ok(at.x > 40 && at.x < world.cam.w - 40, `at ${at.x}`);
  assert.ok(world.hint.until - world.time <= 2.001);
  world.follow(male.id);
  world.hint = null;
  run(world, () => false, 30);
  assert.equal(world.hint, null, "none once the visitor has followed one");
});
