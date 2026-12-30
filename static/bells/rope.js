// The swing of a bell rung full circle and the rope that is on it (BELLS-14). Pure: the times of
// the blows of one bell go in, and the angle of the bell and the height of its rope come out.

const TURN = Math.PI * 2;
/** The pendulum falls from its balance: its angle is 4 atan(e^u) as u goes from -inf to +inf. */
const swing = (u) => 4 * Math.atan(Math.exp(u));
/** The swing is cut where it is almost at rest, and stretched to rest exactly at 0 and one turn. */
export const REACH = 3;
const LOW = swing(-REACH);
const HIGH = swing(REACH);

/** The angle of a stroke at `u` in -REACH..REACH, from 0 at its balance to a whole turn. */
export function stretched(u) {
  return ((swing(u) - LOW) / (HIGH - LOW)) * TURN;
}

/** The blow comes three quarters round. */
export const BLOW_ANGLE = TURN * 0.75;

/** `u` where the stroke is at the blow. */
export const U_BLOW = (() => {
  const target = LOW + 0.75 * (HIGH - LOW);
  return Math.log(Math.tan(target / 4));
})();

/** The part of a stroke's time that comes before the blow. */
export const BLOW_FRACTION = (U_BLOW + REACH) / (2 * REACH);

/** The curve of the sally: its scale in metres, where the dip is lowest (radians), and its softness. */
const R = 0.45;
const X0 = 1.0;
const SOFT = 0.15;

/** The height of the sally, in metres, when the bell is `x` radians round from its handstroke balance. */
const height = (x) => R * (Math.sqrt((x - X0) ** 2 + SOFT ** 2) - Math.sqrt(X0 ** 2 + SOFT ** 2));

/** How far the sally is above its place at the handstroke balance when the bell is at the other balance. */
export const LIFT = height(TURN);

/**
 * The height of the sally, in metres above where it is at the handstroke balance, `a` of the way
 * (0 to 1) through a stroke. The rope comes off the wheel at a point that moves as the bell turns,
 * so at the handstroke the sally dips by about 0.4 while the bell starts to turn and then rises by
 * about 1.9; the backstroke is the same curve run back, past where it started and up to it again.
 */
export function ropeHeight(a, hand) {
  return height(TURN * (hand ? a : 1 - a));
}

/**
 * The state of a bell at `t`, given its blows `{ t, hand }` in order: `a` is how far it is
 * through its stroke (0 to 1), `hand` which stroke, `angle` the angle in radians, and `y` the rope.
 * Before the first blow the bell is at rest, ready to start its stroke; after the last it comes to
 * rest.
 */
export function bellAt(blows, t) {
  const first = blows[0];
  const last = blows[blows.length - 1];
  const rest = (hand, a) => ({ a, hand, angle: a * TURN, y: ropeHeight(a, hand) });
  if (!first) return rest(true, 0);
  const lead = (blows[1] ? blows[1].t - first.t : 2) * BLOW_FRACTION;
  if (t <= first.t - lead) return rest(first.hand, 0);
  if (t <= first.t) return along(first.hand, 1 - (first.t - t) / lead, true);
  const trail = (blows.length > 1 ? last.t - blows[blows.length - 2].t : 2) * (1 - BLOW_FRACTION);
  if (t >= last.t + trail) return rest(last.hand, 1);
  if (t >= last.t) return along(last.hand, (t - last.t) / trail, false);
  // between two blows
  let lo = 0;
  let hi = blows.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (blows[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const gap = blows[hi].t - blows[lo].t;
  const phase = (t - blows[lo].t) / gap;
  const tail = 1 - BLOW_FRACTION;
  if (phase < tail) return along(blows[lo].hand, phase / tail, false);
  return along(blows[hi].hand, (phase - tail) / BLOW_FRACTION, true);
}

/**
 * `x` of the way through the head (the part up to the blow) or the tail (the part after it) of a
 * stroke.
 */
function along(hand, x, head) {
  const u = head ? -REACH + x * (U_BLOW + REACH) : U_BLOW + x * (REACH - U_BLOW);
  const angle = stretched(u);
  const a = angle / TURN;
  return { a, hand, angle, y: ropeHeight(a, hand) };
}
