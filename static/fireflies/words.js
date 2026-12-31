// The words of the page. Seconds are worked out for the temperature that is set, and rounded to
// whole or half ones.

import { answerOf, flashLength, meanInterval } from "./species.js";
import { MAX_HOLD } from "./answer.js";

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const dateText = (m, d) => `${MONTHS[m - 1]} ${d}`;

/** `15 minutes after sunset`, `sunset`, `12 minutes before sunset`. */
export function minutesText(minutes) {
  const n = Math.round(Math.abs(minutes));
  if (n === 0) return "sunset";
  return `${n} ${n === 1 ? "minute" : "minutes"} ${minutes < 0 ? "before" : "after"} sunset`;
}

export const eveningLine = (e) => `${dateText(e.m, e.d)}, ${minutesText(e.minutes)}, ${Math.round(e.tempF)} F`;

export const wholeOrHalf = (x) => Math.max(0.5, Math.round(x * 2) / 2);

/** `3 seconds`, `2.5 seconds`, `1 second`. */
export function secondsText(x) {
  const n = wholeOrHalf(x);
  return `${n} ${n === 1 ? "second" : "seconds"}`;
}

/** A difference in tenths of a second: `1.2 seconds`, `1 second`. */
export function byText(x) {
  const n = Math.round(x * 10) / 10;
  return `${n} ${n === 1 ? "second" : "seconds"}`;
}

/** A time under or around a second: `half a second`, `a third of a second`. */
export function shortText(x) {
  if (x >= 0.95) return secondsText(x);
  const steps = [
    [0.2, "a fifth of a second"],
    [0.25, "a quarter of a second"],
    [1 / 3, "a third of a second"],
    [0.5, "half a second"],
    [2 / 3, "two thirds of a second"],
    [0.75, "three quarters of a second"],
  ];
  return steps.reduce((best, step) => (Math.abs(step[0] - x) < Math.abs(best[0] - x) ? step : best))[1];
}

const startsWithVowel = (name) => /^[aeiou]/i.test(name);
export const withArticle = (name) => `${startsWithVowel(name) ? "an" : "a"} ${name}`;
const capital = (text) => text[0].toUpperCase() + text.slice(1);
export const plural = (kind) => (kind.name.endsWith("fly") ? `${kind.name.slice(0, -1)}ies` : `${kind.name}s`);

/** Seconds of dark after a cycle of flashes, to the whole second. */
function darkSeconds(kind, tempF) {
  const k = kind.flash.count;
  const flashes = (Array.isArray(k) ? 4 : k) * flashLength(kind, tempF) + (Array.isArray(k) ? 3 : k - 1) * (kind.flash.gap || 0);
  return Math.max(1, Math.round(meanInterval(kind, tempF) - flashes));
}

/** What a kind looks like, for the choices. */
export function describe(kind, tempF) {
  const every = Math.round(wholeOrHalf(meanInterval(kind, tempF)) * 2) / 2;
  switch (kind.id) {
    case "pyralis":
      return `One long flash while he dips and rises, like a letter J. Then about ${darkSeconds(kind, tempF)} seconds of dark.`;
    case "marginellus":
      return `One short flash every ${every} seconds, low in the grass.`;
    case "consanguineus":
      return `Two quick flashes, then about ${darkSeconds(kind, tempF)} seconds of dark.`;
    case "ignitus":
      return `One very short flash every ${every} seconds, at the height of your head, when it is almost dark.`;
    case "angulata":
      return "An orange flicker, like a candle, up near the trees.";
    default:
      return "Three to six green flashes in a row, each one brighter. He is fast.";
  }
}

export const titleOf = (kind) => capital(kind.name);

const COUNT_WORDS = { 1: "once", 2: "twice" };
const countWord = (kind) => (Array.isArray(kind.flash.count) ? "three to six times in a row" : COUNT_WORDS[kind.flash.count]);

const PATH = {
  J: "dips and rises in a J while it flashes",
  hop: "makes short hops low in the grass",
  level: "flies straight and level",
  drift: "drifts slowly, high up",
  fast: "flies fast",
};

/**
 * What is most different between the kind that is followed and the one that was chosen, in the
 * order: how many flashes, flicker or not, color, the time between them, how long one is, the path.
 */
export function wrongText(actual, guess, tempF) {
  const a = actual.flash;
  const g = guess.flash;
  const name = guess.name;
  if (countWord(actual) !== countWord(guess)) {
    return `${capital(withArticle(name))} flashes ${countWord(guess)}. This one flashes ${countWord(actual)}.`;
  }
  if (Boolean(a.flicker) !== Boolean(g.flicker)) {
    return g.flicker ? `The ${name} flickers. This one doesn't.` : `The ${name} doesn't flicker. This one does.`;
  }
  if (actual.colorName !== guess.colorName) return `The ${name} is ${guess.colorName}. This one is ${actual.colorName}.`;
  const ai = wholeOrHalf(meanInterval(actual, tempF));
  const gi = wholeOrHalf(meanInterval(guess, tempF));
  const ratio = Math.max(ai, gi) / Math.min(ai, gi);
  if (ratio >= 1.4) {
    return gi < ai
      ? `The ${name} flashes every ${gi} seconds. This one waits ${ai}.`
      : `The ${name} waits ${gi} seconds between flashes. This one flashes every ${ai}.`;
  }
  const al = flashLength(actual, tempF);
  const gl = flashLength(guess, tempF);
  if (Math.max(al, gl) / Math.min(al, gl) >= 1.4) {
    return `The ${name}'s flash lasts ${byText(gl)}. This one's lasts ${byText(al)}.`;
  }
  return `The ${name} ${PATH[guess.flight.style]}. This one ${PATH[actual.flight.style]}.`;
}

/** Why the kind is the one it is, true for the kinds that fly now. */
export function rightText(kind, flying, tempF) {
  const others = flying.filter((other) => other.id !== kind.id);
  const name = kind.name;
  let why;
  switch (kind.id) {
    case "pyralis":
      why = "The J gives him away.";
      break;
    case "marginellus": {
      const often = others.some((other) => meanInterval(other, tempF) <= meanInterval(kind, tempF) * 1.5);
      why = often
        ? `He flashes every ${wholeOrHalf(meanInterval(kind, tempF))} seconds, low in the grass.`
        : "No other kind here flashes that often.";
      break;
    }
    case "consanguineus":
      why = "He is the only one here with two flashes.";
      break;
    case "ignitus":
      // shorter than every other kind at any temperature, as the page's numbers go
      why = "His flash is the shortest, and he starts late.";
      break;
    case "angulata":
      why = "No other flickers.";
      break;
    default:
      return "Yes, one of the predators. Green, fast, and several flashes in a row.";
  }
  return `Yes, ${withArticle(name)}. ${why}`;
}

const LOOK = {
  pyralis: "Look for the J: he dips and rises while he flashes.",
  marginellus: "Look at the time between his flashes, and at how low he flies.",
  consanguineus: "Look for the two quick flashes.",
  ignitus: "Look at how short his flash is, and that he starts late.",
  angulata: "Look at the orange color and the flicker.",
  photuris: "Look at the green, the several flashes in a row, and how fast he is.",
};

/** For `I don't know`: names him and says what to look at. */
export function hintText(kind) {
  const start = kind.id === "photuris" ? "He is one of the predators." : `He is ${withArticle(kind.name)}.`;
  return `${start} ${LOOK[kind.id]}`;
}

export const FOLLOW_QUESTION = "Which kind is he?";
export const FOLLOW_LINE = `Watch a few of his flashes. ${FOLLOW_QUESTION}`;
export const FIRST_LINE = "Each kind of firefly has its own flash. Press a light to follow that firefly.";
export const ANSWER_LINE = "Now answer him.";
export const NO_ANSWER =
  "This page doesn't know when the females of this kind answer. Follow a yellow one to try it.";

/** What to do, once the kind is named. */
export function thenText(kind, tempF) {
  const answer = answerOf(kind, tempF);
  if (!answer) return NO_ANSWER;
  const hold = Math.min(answer.dur, MAX_HOLD);
  return `${ANSWER_LINE} A female in the grass would flash about ${shortText(answer.delay)} after he does. Hold "Answer" for ${shortText(hold)} when the mark gets to "now".`;
}

/** The top line after a wrong choice: what is different, and the question again. */
export const wrongLine = (actual, guess, tempF) => `${wrongText(actual, guess, tempF)} ${FOLLOW_QUESTION}`;

/** The kinds that fly on a date, as `big dippers, little grays, and predators`. */
export function listText(kinds) {
  const names = kinds.map(plural);
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")}${names.length > 2 ? "," : ""} and ${names[names.length - 1]}`;
}

/** What the field notes say of a kind: `{ seen, named, called }` in one short text. */
export function notesState({ seen, named, called }) {
  if (called) return "Seen, named, and called over";
  if (named) return "Seen and named";
  return seen ? "Seen" : "Not seen yet";
}

export const NONE_ON_DATE = "None fly on this date.";
export const TONIGHT_NOTE = "Today's date, with the weather in Westerly";

export const FLY_ON =
  "He is flying on. Follow him and answer again, or press another light.";

/** What a press did, from the `press` event of the world. */
export function pressText(event, kind, tempF) {
  switch (event.verdict) {
    case "right":
      if (event.answers === 1) return "He saw it and is coming closer. Again after his next flash.";
      if (event.answers >= 4) return "He is coming down next to your light.";
      return "Closer. Once more.";
    case "early":
      return `Too early, by ${byText(event.by)}. Wait for the mark.${event.flewOn ? ` ${FLY_ON}` : ""}`;
    case "late":
      return `Too late, by ${byText(event.by)}.${event.flewOn ? ` ${FLY_ON}` : ""}`;
    case "during":
      return "Your light was on during his flash, so he didn't take it for an answer.";
    case "flicker":
      return "Your light was on and off all the time, so he didn't take it for an answer.";
    case "unseen":
      return "He is off the screen, so he can't see your light.";
    case "unknown":
      return NO_ANSWER;
    case "landed":
      return "He is already coming down to your light.";
    case "leaving":
      return FLY_ON;
    case "repeat":
      return "He already turned to your light. Wait for his next flash.";
    default:
      return "";
  }
}

/** The sentence about the length of a press, or an empty one. */
export function lengthText(length, kind, tempF) {
  const answer = answerOf(kind, tempF);
  if (!answer || length === "ok") return "";
  return `${length === "short" ? "Too short" : "Too long"}. Hers lasts ${shortText(answer.dur)}.`;
}

export function landedText(kind, tempF) {
  const answer = answerOf(kind, tempF);
  return `He landed next to your light. You answered at the right time for his kind, ${shortText(answer.delay)} after his flash.`;
}

export const FIRST_EATEN =
  "He flew to an answer that came from a predator's female. She copies the answers of other kinds and eats the males that come. Lloyd, who found this out in the 1960s and 70s, saw that she seldom needs more than ten answers to catch one.";
export const EATEN = "A predator got him.";

export const COLD_LINE = "Fireflies stay in the grass below 50 F.";

/** `None fly at this hour. The big dippers start in 12 minutes.` */
export function noneText(next, minutes) {
  if (!next) return "None fly at this hour.";
  const n = Math.max(1, Math.round(next.from - minutes));
  return `None fly at this hour. The ${plural(next.kind)} start in ${n} ${n === 1 ? "minute" : "minutes"}.`;
}

export const laterText = (later) =>
  `Go to ${Math.round(later.to)} minutes after sunset, when the ${plural(later.kind)} start`;

/** Out of the season. `place` and `tempF` say what it is like out; `usual` says that tempF is the usual one. */
export function winterText({ place, tempF, usual, month, tonight }) {
  const air = usual
    ? `It is usually about ${Math.round(tempF)} F in ${place} in ${MONTHS[month - 1]}`
    : `It is ${Math.round(tempF)} F in ${place}`;
  const start = tonight ? "Tonight there are none." : "None fly on this date.";
  return `${start} ${air}, and the fireflies are larvae now, in the soil and under bark. The first ones fly in June. This is what a night in June looks like:`;
}

/** Said when Tonight sets the date, in the season. */
export function tonightText({ place, tempF, sky, usual, month }) {
  if (usual) return `No answer from tidepool, so this is the usual ${Math.round(tempF)} F for ${MONTHS[month - 1]}.`;
  const said = sky ? ` and ${sky.toLowerCase()}` : "";
  return `Tonight: ${Math.round(tempF)} F${said} at ${place} airport, from tidepool.`;
}

/** What the screen reader hears when a firefly is followed. */
export function followedText(interval) {
  const every = interval > 0 ? ` His flashes come about every ${secondsText(interval)}.` : "";
  return `Following a firefly.${every}`;
}
