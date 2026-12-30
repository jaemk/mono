// The swing of a bell rung full circle and the rope that is on it (BELLS-14). Pure: the times of
// the blows of one bell go in, and the angle of the bell and the height of its rope come out.

const TURN = Math.PI * 2;
/** A pendulum that falls from its balance: its angle is 4 atan(e^u) as u goes from -inf to +inf. */
const swing = (u) => 4 * Math.atan(Math.exp(u));
/** Where a pull takes the swing up, already moving, and where it is cut, almost at rest. */
export const PULLED = -2;
export const REST = 3;
const LOW = swing(PULLED);
const HIGH = swing(REST);

/** The angle of a stroke at `u` in PULLED..REST, stretched to go from 0 to a whole turn. */
export function stretched(u) {
  return ((swing(u) - LOW) / (HIGH - LOW)) * TURN;
}

/** The blow comes three quarters round. */
export const BLOW_ANGLE = TURN * 0.75;

/** `u` where the stroke is at the blow. */
export const U_BLOW = Math.log(Math.tan((LOW + 0.75 * (HIGH - LOW)) / 4));

/** The seconds from the pull to the blow, and from the blow until the bell stands at its balance. */
export const TO_BLOW = 0.7;
export const TO_REST = (TO_BLOW * (REST - U_BLOW)) / (U_BLOW - PULLED);

/** How far a bell is through its stroke (0 to 1), `s` seconds after the pull. */
export function through(s) {
  if (s <= 0) return 0;
  if (s >= TO_BLOW + TO_REST) return 1;
  return stretched(PULLED + (s / TO_BLOW) * (U_BLOW - PULLED)) / TURN;
}

/** The curve of the sally: its scale in metres, where the dip is lowest (radians), and its softness. */
const R = 0.4;
const X0 = 0.7;
const SOFT = 0.15;

/** The height of the sally, in metres, when the bell is `x` radians round from its handstroke balance. */
const height = (x) => R * (Math.sqrt((x - X0) ** 2 + SOFT ** 2) - Math.sqrt(X0 ** 2 + SOFT ** 2));

/** How far the sally is above its place at the handstroke balance when the bell is at the other balance. */
export const LIFT = height(TURN);

/**
 * The height of the sally, in metres above where it is at the handstroke balance, `a` of the way
 * (0 to 1) through a stroke. The rope comes off the wheel at a point that moves as the bell turns,
 * so at the handstroke the sally dips by about 0.2 while the bell starts to turn and then rises by
 * about 2; the backstroke is the same curve run back.
 */
export function ropeHeight(a, hand) {
  return height(TURN * (hand ? a : 1 - a));
}

/**
 * The state of a bell at `t`, given its blows `{ t, hand }` in order: `a` is how far it is
 * through its stroke (0 to 1), `hand` which stroke, `angle` the angle in radians, and `y` the rope.
 * Before the first pull the bell stands, ready to start its stroke, and after each stroke it stands
 * at the other balance until the next pull.
 */
export function bellAt(blows, t) {
  // the last stroke that has started
  let lo = 0;
  let hi = blows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (blows[mid].t - TO_BLOW <= t) lo = mid + 1;
    else hi = mid;
  }
  if (!lo) return state(0, blows[0]?.hand ?? true);
  const blow = blows[lo - 1];
  const s = t - (blow.t - TO_BLOW);
  let a = through(s);
  const before = blows[lo - 2];
  if (before && s < TO_BLOW) {
    // pulled before the last stroke was over: it goes on from where the bell was
    const left = 1 - through(blow.t - before.t);
    a += left * (1 - s / TO_BLOW) ** 2;
  }
  return state(a, blow.hand);
}

const state = (a, hand) => ({ a, hand, angle: a * TURN, y: ropeHeight(a, hand) });
