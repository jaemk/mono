// A ring drawn on the chart for a moment, to show a place: where a press on an entry of the log went.

import { copiesFor, sizeAt, worldX, worldY } from "./projection.js";

export const PING_MS = 2600;
const MAGENTA = "#B01F6E";

export function createPing({ reduced = false } = {}) {
  let spot = null;
  return {
    get active() {
      return spot !== null;
    },
    /** Shows a ring at a place from `ms` on. */
    at(lat, lon, ms = Date.now()) {
      spot = { x: worldX(lon), y: worldY(lat), t0: ms };
    },
    clear() {
      spot = null;
    },
    /** Draws it on the trail layer. Answers true while it is shown, so that the chart keeps drawing. */
    draw(ctx, chart, ms = Date.now()) {
      if (!spot) return false;
      const age = ms - spot.t0;
      if (age > PING_MS) {
        spot = null;
        return false;
      }
      const { width: w, height: h, view } = chart;
      const size = sizeAt(view.zoom);
      const y = h / 2 + (spot.y - view.cy) * size;
      // the ring grows twice and then holds, and fades out at the end (with reduced motion it only holds)
      const grow = reduced ? 1 : (age % 900) / 900;
      const radius = reduced ? 16 : 10 + 14 * grow;
      const alpha = age > PING_MS - 500 ? (PING_MS - age) / 500 : 1;
      for (const k of copiesFor(view, w, spot.x, spot.x, 30)) {
        const x = w / 2 + (spot.x + k - view.cx) * size;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, 6.2832);
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.85 * alpha})`;
        ctx.stroke();
        ctx.lineWidth = 2;
        ctx.strokeStyle = MAGENTA;
        ctx.globalAlpha = (reduced ? 1 : 1 - grow * 0.5) * alpha;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      return true;
    },
  };
}
