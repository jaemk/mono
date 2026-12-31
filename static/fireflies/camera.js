// How the meadow is seen: a standing visitor looking across it, from a height of 1 m.

export const EYE = 1.0;
/** Where the visitor's light is: this far in front, this high. */
export const LIGHT_DEPTH = 2.6;
export const LIGHT_HEIGHT = 0.06;
/** The view moves this far to each side, in meters. */
export const PAN_LIMIT = 8;

export function createCamera(w = 1280, h = 800) {
  // The free part of the screen, between the header and the tray, is from `safeTop` to `safeBottom`
  // and, with a tray at the side, from 0 to `safeRight`.
  // `covered`: the tray covers the width of the screen below `safeBottom`, so nothing is drawn there.
  return { w, h, x: 0, lift: 0, safeTop: 0, safeBottom: h, safeRight: w, covered: false };
}

/** Pixels for one meter at one meter away: more of the meadow on a narrow screen. */
export const focal = (cam) => Math.min(1.05 * cam.h, 1.2 * cam.w);
export const horizonOf = (cam) => 0.34 * cam.h;

/** Where a point of the meadow is on the screen, and how many pixels a meter is there. */
export function project(cam, x, d, h) {
  const f = focal(cam);
  return {
    x: cam.w / 2 + ((x - cam.x) * f) / d,
    y: horizonOf(cam) + ((EYE - h) * f) / d - cam.lift,
    s: f / d,
  };
}

/** Whether a point is on the screen. */
export function onScreen(cam, x, d, h) {
  const p = project(cam, x, d, h);
  return p.x >= -10 && p.x <= cam.w + 10 && p.y >= -10 && p.y <= cam.h + 10;
}

export const clampPan = (x) => Math.max(-PAN_LIMIT, Math.min(PAN_LIMIT, x));
