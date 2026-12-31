// The numbers the page goes by, for each kind, at the temperatures they were measured at. Nothing
// else in the page has a number of its own about a kind. Times are in seconds, lengths in meters,
// minutes are minutes after sunset, and temperatures are in degrees Fahrenheit.

/** All times get this much longer for each 10 C that it is colder (FIREFLY-3). */
export const Q = 1.8;
/** None fly below this temperature. */
export const MIN_FLIGHT_F = 50;
/** Each male's own rate is within this fraction of the mean. */
export const RATE_SPREAD = 0.08;
export const LATITUDE = 41.4;
export const LONGITUDE = -71.6;

/** The factor for a time measured at `refF` when it is `tempF`. */
export function timeScale(refF, tempF) {
  const colderC = ((refF - tempF) * 5) / 9;
  return Q ** (colderC / 10);
}

export const SOURCES = [
  "J. E. Lloyd, Studies on the Flash Communication System in Photinus Fireflies, 1966: all measurements of the four Photinus.",
  "R. Joyce, Firefly Species of Connecticut, 2026: the seasons, and the pattern of the predator (Photuris fairchildi).",
  "Xerces Society, State of the Fireflies, 2021: what has been recorded in Rhode Island (the big dipper, double cousin, ignited firefly, and candle firefly have, the little gray is likely).",
  "NatureServe, after Faust 2017: the candle firefly.",
  "J. E. Lloyd, Aggressive mimicry in Photuris: firefly femmes fatales, Science 187, 1975: a female predator seldom needs more than ten answers for a catch.",
  "Q = 1.8 per 10 C comes from the kinds that Lloyd measured at two temperatures: P. macdermotti, 2.8 s at 62 F and 2.0 s at 73 F, and P. australis, 1.37 s at 62 F and 0.84 s at 77 F.",
];

export const ESTIMATES =
  "How many there are of each kind, the height of the candle firefly, and all of the predator's times and heights are estimates.";

// start: the minutes at which males begin to fly, evenly from `from` to `to`. Each flies for
// `stay[0]` to `stay[1]` minutes, one in seven for up to `stay[2]`.
// season: [month, day] for the first, the peak, and the last day.
export const KINDS = [
  {
    id: "pyralis",
    name: "big dipper",
    sci: "Photinus pyralis",
    color: "#FFD75E",
    colorName: "yellow",
    flash: { count: 1, dur: 0.5, gap: 0, refF: 70 },
    interval: { mean: 5.9, sd: 0.07, refF: 73 },
    flight: { style: "J", speed: [0.5, 0.8], height: [0.3, 1.0], depth: [4, 24] },
    start: { from: -20, to: 11, stay: [30, 45, 90], count: 32 },
    season: { first: [6, 1], peak: [7, 15], last: [8, 31] },
    answer: { dur: 0.5, delay: 2.8, refF: 67 },
    status: "Recorded in Rhode Island, at the eastern edge of where it is common.",
    notes:
      "The male flashes once while he dips and rises, which draws a J in the air, and then flies on in the dark for about 6 seconds. The female sits in the grass and answers with one flash of her own, about 2.5 seconds after his.",
    measured:
      "Lloyd measured the flash at 70 F, the time between flashes at 73 F, and the female's answer at 67 F.",
  },
  {
    id: "marginellus",
    name: "little gray",
    sci: "Photinus marginellus",
    color: "#FFE68A",
    colorName: "yellow",
    flash: { count: 1, dur: 0.3, gap: 0, refF: 72 },
    interval: { mean: 2.9, sd: 0.08, refF: 74 },
    flight: { style: "hop", speed: [0.1, 0.25], height: [0.15, 0.5], depth: [4, 20] },
    start: { from: 1, to: 23, stay: [20, 36, 60], count: 36 },
    season: { first: [6, 1], peak: [7, 1], last: [8, 31] },
    answer: { dur: 0.21, delay: 0.38, refF: 70 },
    status: "Not recorded in Rhode Island yet, but likely here.",
    notes:
      "The male makes short hops in the grass and at the edges of the meadow, and flashes once about every 3 seconds. He flies a little higher after the first quarter of an hour. The female answers with a very short flash, less than half a second after his.",
    measured:
      "Lloyd measured the flash at 72 F, the time between flashes at 74 F, and the female's answer at 70 F.",
  },
  {
    id: "consanguineus",
    name: "double cousin",
    sci: "Photinus consanguineus",
    color: "#FFC845",
    colorName: "yellow",
    flash: { count: 2, dur: 0.2, gap: 0.5, refF: 74 },
    interval: { mean: 5.5, sd: 0.08, refF: 78 },
    flight: { style: "level", speed: [0.4, 0.6], height: [0.5, 1.5], depth: [4, 24] },
    start: { from: -10, to: 8, stay: [20, 30, 50], count: 18 },
    season: { first: [6, 1], peak: [6, 25], last: [7, 31] },
    answer: { dur: 0.38, delay: 1.31, refF: 70 },
    status: "Recorded in Rhode Island.",
    notes:
      "The male flies straight, level, and slowly, and flashes twice in quick succession, rising a little on the second. Then he is dark for about 6 seconds. The female answers his second flash, about a second and a quarter later.",
    measured:
      "Lloyd measured the flashes at 74 F, the time between them at 78 F, and the female's answer at 70 F.",
  },
  {
    id: "ignitus",
    name: "ignited firefly",
    sci: "Photinus ignitus",
    color: "#F5E9A0",
    colorName: "yellow",
    flash: { count: 1, dur: 0.16, gap: 0, refF: 52 },
    interval: { mean: 5.1, sd: 0.08, refF: 54 },
    flight: { style: "level", speed: [0.4, 0.6], height: [1.0, 2.0], depth: [5, 24] },
    start: { from: 35, to: 45, stay: [60, 90, 150], count: 40 },
    season: { first: [6, 1], peak: [6, 15], last: [7, 15] },
    answer: { dur: 0.24, delay: 3.06, refF: 57 },
    status: "Recorded in Rhode Island.",
    notes:
      "The male flies straight, level, and slowly at about the height of your head, and starts when it is almost dark. His flash is the shortest of the yellow ones. The female answers about 3 seconds after it.",
    measured:
      "Lloyd measured the flash at 52 F, the time between flashes at 54 F, and the female's answer at 57 F. These are the lowest temperatures of the four.",
  },
  {
    id: "angulata",
    name: "candle firefly",
    sci: "Pyractomena angulata",
    color: "#FF9A3D",
    colorName: "orange",
    flash: { count: 1, dur: [0.5, 1.0], gap: 0, refF: 68, flicker: true },
    interval: { mean: [2, 4], sd: 0, refF: 68 },
    flight: { style: "drift", speed: [0.3, 0.5], height: [2, 5], depth: [22, 29] },
    start: { from: 100, to: 180, stay: [60, 120, 150], count: 16 },
    season: { first: [6, 1], peak: [6, 15], last: [6, 30] },
    answer: null,
    status: "Recorded in Rhode Island.",
    notes:
      "The male flies slowly at the edge of the woods, well above the grass, and gives an orange flicker like a candle. Fireflies like this one are out one to three hours after dark. The page does not know when the females answer.",
    measured:
      "The flash and the time between flashes are as NatureServe gives them, after Faust 2017. No temperature goes with them, so the page takes 68 F. The height and the hours are estimates.",
  },
  {
    id: "photuris",
    name: "predator",
    sci: "Photuris",
    color: "#B9F27A",
    colorName: "green",
    flash: { count: [3, 6], dur: 0.14, gap: 0.32, refF: 70, rising: true },
    interval: { mean: 3.5, sd: 0.1, refF: 70 },
    flight: { style: "fast", speed: [2, 3], height: [1, 4], depth: [5, 24] },
    start: { from: 45, to: 110, stay: [60, 100, 150], count: 18 },
    season: { first: [6, 1], peak: [7, 1], last: [7, 31] },
    answer: null,
    status: "Photuris fairchildi is in Connecticut; the page takes it for the kind that flies here.",
    notes:
      "The male flashes three to six times in a row, each flash brighter than the last, then pauses. He is fast. The females sit in the grass, copy the answers of other kinds, and eat the males that come.",
    measured:
      "The pattern is from Joyce's list for Connecticut. All of the times and heights are estimates.",
  },
];

export const kindById = (id) => KINDS.find((kind) => kind.id === id);

/** Kinds that a female predator can imitate (FIREFLY-6). */
export const IMITATED = ["pyralis", "consanguineus", "ignitus"];

/** What a female of the kind answers with, or null when the page does not know. */
export function answerOf(kind, tempF) {
  if (!kind.answer) return null;
  return {
    dur: kind.answer.dur * timeScale(kind.answer.refF, tempF),
    delay: kind.answer.delay * timeScale(kind.answer.refF, tempF),
  };
}

/** The mean time from the start of one flash to the start of the next, at `tempF`. */
export function meanInterval(kind, tempF) {
  const { mean, refF } = kind.interval;
  const value = Array.isArray(mean) ? (mean[0] + mean[1]) / 2 : mean;
  return value * timeScale(refF, tempF);
}

/** The length of one flash at `tempF`. */
export function flashLength(kind, tempF) {
  const { dur, refF } = kind.flash;
  const value = Array.isArray(dur) ? (dur[0] + dur[1]) / 2 : dur;
  return value * timeScale(refF, tempF);
}
