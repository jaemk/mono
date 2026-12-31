// The words of the page: the text of the brief, with the numbers worked out for the temperature.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KINDS, answerOf, flashLength, kindById } from "../../../../static/fireflies/species.js";
import { laterStart, nextStart, whoFlies } from "../../../../static/fireflies/evening.js";
import {
  byText,
  describe,
  eveningLine,
  hintText,
  landedText,
  laterText,
  lengthText,
  listText,
  noneText,
  plural,
  pressText,
  rightText,
  secondsText,
  shortText,
  thenText,
  tonightText,
  winterText,
  wrongLine,
  wrongText,
} from "../../../../static/fireflies/words.js";

const kind = (id) => kindById(id);

test("the line at the top says where and when this is", () => {
  assert.equal(eveningLine({ y: 2026, m: 6, d: 28, minutes: 15, tempF: 72 }), "June 28, 15 minutes after sunset, 72 F");
  assert.equal(eveningLine({ y: 2026, m: 7, d: 4, minutes: -20, tempF: 60 }), "July 4, 20 minutes before sunset, 60 F");
  assert.equal(eveningLine({ y: 2026, m: 7, d: 4, minutes: 1, tempF: 60 }), "July 4, 1 minute after sunset, 60 F");
});

test("seconds are whole or half", () => {
  assert.equal(secondsText(2.37), "2.5 seconds");
  assert.equal(secondsText(3.09), "3 seconds");
  assert.equal(secondsText(1.0), "1 second");
  assert.equal(byText(1.24), "1.2 seconds");
  assert.equal(byText(1.0), "1 second");
  assert.equal(shortText(0.5), "half a second");
  assert.equal(shortText(0.36), "a third of a second");
});

test("the choices say what each kind looks like at 72 F", () => {
  assert.equal(describe(kind("pyralis"), 72), "One long flash while he dips and rises, like a letter J. Then about 6 seconds of dark.");
  assert.equal(describe(kind("marginellus"), 72), "One short flash every 3 seconds, low in the grass.");
  assert.equal(describe(kind("consanguineus"), 72), "Two quick flashes, then about 6 seconds of dark.");
  assert.equal(describe(kind("ignitus"), 72), "One very short flash every 3 seconds, at the height of your head, when it is almost dark.");
  assert.equal(describe(kind("angulata"), 72), "An orange flicker, like a candle, up near the trees.");
  assert.equal(describe(kind("photuris"), 72), "Three to six green flashes in a row, each one brighter. He is fast.");
});

test("the seconds in the choices follow the temperature", () => {
  assert.match(describe(kind("marginellus"), 55), /every 5 seconds|every 4\.5 seconds|every 5\.5 seconds/);
  assert.match(describe(kind("pyralis"), 55), /about 1\d seconds of dark/);
});

test("a wrong choice says what is different, with numbers", () => {
  assert.equal(wrongText(kind("pyralis"), kind("consanguineus"), 72), "A double cousin flashes twice. This one flashes once.");
  assert.equal(wrongText(kind("consanguineus"), kind("pyralis"), 72), "A big dipper flashes once. This one flashes twice.");
  assert.equal(wrongText(kind("pyralis"), kind("marginellus"), 72), "The little gray flashes every 3 seconds. This one waits 6.");
  assert.equal(wrongText(kind("marginellus"), kind("angulata"), 72), "The candle firefly flickers. This one doesn't.");
  assert.equal(wrongText(kind("angulata"), kind("pyralis"), 72), "The big dipper doesn't flicker. This one does.");
  assert.equal(wrongText(kind("ignitus"), kind("angulata"), 72), "The candle firefly flickers. This one doesn't.");
  assert.equal(wrongText(kind("photuris"), kind("pyralis"), 72), "A big dipper flashes once. This one flashes three to six times in a row.");
  assert.equal(wrongText(kind("marginellus"), kind("ignitus"), 72), "The ignited firefly's flash lasts 0.1 seconds. This one's lasts 0.3 seconds.");
  assert.equal(wrongText(kind("pyralis"), kind("ignitus"), 72), "The ignited firefly flashes every 3 seconds. This one waits 6.");
});

test("after a wrong choice the top line is the explanation and the question", () => {
  assert.equal(
    wrongLine(kind("pyralis"), kind("consanguineus"), 72),
    "A double cousin flashes twice. This one flashes once. Which kind is he?",
  );
});

test("the kinds that fly on a date are listed with commas and an and", () => {
  assert.equal(listText([kind("pyralis")]), "big dippers");
  assert.equal(listText([kind("pyralis"), kind("marginellus")]), "big dippers and little grays");
  assert.equal(
    listText(KINDS.filter((k) => ["pyralis", "marginellus", "consanguineus", "ignitus", "photuris"].includes(k.id))),
    "big dippers, little grays, double cousins, ignited fireflies, and predators",
  );
});

test("the number of flashes is told before the flicker and the color", () => {
  assert.equal(wrongText(kind("angulata"), kind("photuris"), 72), "A predator flashes three to six times in a row. This one flashes once.");
});

test("a right choice names him and says what gives him away", () => {
  const all = KINDS;
  assert.equal(rightText(kind("pyralis"), all, 72), "Yes, a big dipper. The J gives him away.");
  assert.equal(rightText(kind("consanguineus"), all, 72), "Yes, a double cousin. He is the only one here with two flashes.");
  assert.equal(rightText(kind("angulata"), all, 72), "Yes, a candle firefly. No other flickers.");
  assert.equal(rightText(kind("photuris"), all, 72), "Yes, one of the predators. Green, fast, and several flashes in a row.");
});

test("the reason for a right choice is true for the kinds that fly then", () => {
  const june = { y: 2026, m: 6, d: 28, tempF: 72 };
  // at 15 minutes the little gray flies with the big dipper and the double cousin: nothing else flashes as often
  const early = whoFlies({ ...june, minutes: 15 });
  assert.equal(rightText(kind("marginellus"), early, 72), "Yes, a little gray. No other kind here flashes that often.");
  // an hour later the ignited firefly flashes as often at 72 F, and the sentence must not say that no other does
  const late = whoFlies({ ...june, minutes: 60 });
  assert.ok(late.some((k) => k.id === "ignitus"));
  assert.ok(late.some((k) => k.id === "marginellus"));
  assert.doesNotMatch(rightText(kind("marginellus"), late, 72), /No other kind/);
  // the ignited firefly: the shortest flash among those that fly at 72 F
  assert.equal(rightText(kind("ignitus"), late, 72), "Yes, an ignited firefly. His flash is the shortest, and he starts late.");
  // his flash is shorter than the predator's at any temperature
  for (const tempF of [50, 72, 90]) {
    assert.ok(flashLength(kind("ignitus"), tempF) < flashLength(kind("photuris"), tempF));
    for (const other of KINDS.filter((k) => k.id !== "ignitus")) {
      assert.ok(flashLength(kind("ignitus"), tempF) < flashLength(other, tempF), `${other.id} at ${tempF}`);
    }
  }
});

test("I don't know names him and says what to look at", () => {
  assert.equal(hintText(kind("pyralis")), "He is a big dipper. Look for the J: he dips and rises while he flashes.");
  assert.equal(hintText(kind("ignitus")).startsWith("He is an ignited firefly."), true);
  assert.equal(hintText(kind("photuris")).startsWith("He is one of the predators."), true);
});

test("what to do next, and the kinds whose answer is not known", () => {
  assert.equal(
    thenText(kind("pyralis"), 72),
    'Now answer him. A female in the grass would flash about 2.5 seconds after he does. Hold "Answer" for half a second when the mark gets to "now".',
  );
  // times under a second are said in words
  assert.match(thenText(kind("marginellus"), 72), /^Now answer him\. A female in the grass would flash about (half a second|a third of a second|a quarter of a second|a fifth of a second|two thirds of a second) after he does\./);
  for (const id of ["angulata", "photuris"]) {
    assert.equal(thenText(kind(id), 72), "This page doesn't know when the females of this kind answer. Follow a yellow one to try it.");
  }
});

test("the landing says the delay in words for times under a second", () => {
  assert.equal(
    landedText(kind("pyralis"), 72),
    "He landed next to your light. You answered at the right time for his kind, 2.5 seconds after his flash.",
  );
  assert.match(landedText(kind("marginellus"), 72), /for his kind, (half a second|a third of a second|a quarter of a second|a fifth of a second|two thirds of a second) after his flash\.$/);
});

test("the words after a press", () => {
  const right = (answers) => ({ verdict: "right", answers });
  assert.equal(pressText(right(1)), "He saw it and is coming closer. Again after his next flash.");
  assert.equal(pressText(right(2)), "Closer. Once more.");
  assert.equal(pressText(right(3)), "Closer. Once more.");
  assert.equal(pressText({ verdict: "early", by: 1.2 }), "Too early, by 1.2 seconds. Wait for the mark.");
  assert.equal(pressText({ verdict: "late", by: 1.0 }), "Too late, by 1 second.");
  assert.equal(
    pressText({ verdict: "late", by: 1.0, flewOn: true }),
    "Too late, by 1 second. He is flying on. Follow him and answer again, or press another light.",
  );
  assert.equal(pressText({ verdict: "during" }), "Your light was on during his flash, so he didn't take it for an answer.");
  assert.equal(lengthText("short", kind("pyralis"), 72), "Too short. Hers lasts half a second.");
  assert.equal(lengthText("ok", kind("pyralis"), 72), "");
});

test("what nothing flying, and none flying yet, looks like", () => {
  const e = { y: 2026, m: 6, d: 28, minutes: -32, tempF: 72 };
  assert.equal(noneText(nextStart(e), e.minutes), "None fly at this hour. The big dippers start in 12 minutes.");
  assert.equal(noneText(null, 0), "None fly at this hour.");
  const later = laterStart({ ...e, minutes: 15 });
  assert.equal(laterText(later), "Go to 45 minutes after sunset, when the ignited fireflies start");
  assert.equal(plural(kind("marginellus")), "little grays");
  assert.equal(plural(kind("photuris")), "predators");
});

test("tonight in winter, and in the season", () => {
  assert.equal(
    winterText({ place: "Westerly", tempF: 28, usual: false, month: 12, tonight: true }),
    "Tonight there are none. It is 28 F in Westerly, and the fireflies are larvae now, in the soil and under bark. The first ones fly in June. This is what a night in June looks like:",
  );
  assert.match(winterText({ place: "Westerly", tempF: 30, usual: true, month: 12, tonight: true }), /It is usually about 30 F in Westerly in December,/);
  assert.equal(tonightText({ place: "Westerly", tempF: 66, sky: "Mostly Clear", usual: false, month: 7 }), "Tonight: 66 F and mostly clear at Westerly airport, from tidepool.");
  assert.match(tonightText({ place: "Westerly", tempF: 70, usual: true, month: 7 }), /^No answer from tidepool/);
});

test("the text has no characters but ASCII, no dashes, no exclamation marks", () => {
  const e = { y: 2026, m: 6, d: 28, minutes: 15, tempF: 72 };
  const all = [];
  for (const k of KINDS) {
    all.push(describe(k, 72), thenText(k, 72), hintText(k), rightText(k, KINDS, 72), k.notes, k.measured, k.status);
    if (answerOf(k, 72)) all.push(landedText(k, 72));
    for (const other of KINDS) if (other !== k) all.push(wrongText(k, other, 72));
  }
  all.push(eveningLine(e));
  for (const text of all) {
    assert.match(text, /^[\x20-\x7e]+$/, text);
    assert.doesNotMatch(text, /!| - /, text);
  }
});
