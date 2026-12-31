// The scale of degrees around the edge of the chart: black and white segments, as on a printed
// chart, with the degrees written at the round ones. It is at the top and at the left, and on a wide
// window at the bottom and at the right too.

import { chooseSteps, formatDegrees, latOfY, lonOfX, sizeAt, stepRange, worldY } from "./projection.js";

export const STRIP = 6;
const FONT = '500 13px "Alegreya Sans", sans-serif';
const INK = "#23303B";
const TEXT = "#46535E";
const HALO = "rgba(255, 255, 255, 0.88)";
const CORNER = 44;

const odd = (i) => ((i % 2) + 2) % 2 === 1;

/** Whether a window of this width has the scale on all four sides. */
export const allSides = (w) => w >= 600;

/** Draws the scale on a context that is scaled to css pixels. */
export function drawDegreeScale(ctx, view, w, h) {
  const size = sizeAt(view.zoom);
  const wide = allSides(w);
  ctx.clearRect(0, 0, w, h);
  ctx.font = FONT;
  ctx.lineJoin = "miter";

  // longitudes along the top and bottom
  const west = lonOfX(view.cx - w / 2 / size);
  const east = lonOfX(view.cx + w / 2 / size);
  const lonSteps = chooseSteps(size / 360);
  const xOf = (lon) => w / 2 + ((lon + 180) / 360 - view.cx) * size;
  const sides = wide ? [0, 1] : [0];
  for (const side of sides) {
    const y0 = side === 0 ? 0 : h - STRIP;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, y0, w, STRIP);
    ctx.fillStyle = INK;
    const [i0, i1] = stepRange(west, east, lonSteps.segment);
    for (let i = i0; i <= i1; i++) {
      if (!odd(i)) continue;
      const [xa, xb] = [xOf(i * lonSteps.segment), xOf((i + 1) * lonSteps.segment)];
      ctx.fillRect(xa, y0 + 1, xb - xa, STRIP - 2);
    }
    ctx.fillRect(0, side === 0 ? STRIP - 1 : h - STRIP, w, 1);
    ctx.fillRect(0, side === 0 ? 0 : h - 1, w, 1);
  }
  ctx.textAlign = "center";
  ctx.lineWidth = 3.5;
  ctx.lineJoin = "round";
  const [j0, j1] = stepRange(west, east, lonSteps.label);
  for (let j = j0; j <= j1; j++) {
    const x = xOf(j * lonSteps.label);
    if (x < CORNER || x > w - CORNER) continue;
    const text = formatDegrees(j * lonSteps.label, "lon");
    for (const side of sides) {
      ctx.textBaseline = side === 0 ? "top" : "bottom";
      const y = side === 0 ? STRIP + 2 : h - STRIP - 2;
      ctx.strokeStyle = HALO;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = TEXT;
      ctx.fillText(text, x, y);
      ctx.fillStyle = INK;
      ctx.fillRect(x - 0.5, side === 0 ? STRIP : h - STRIP - 3, 1, 3);
    }
  }

  // latitudes along the left and right
  const north = latOfY(Math.max(view.cy - h / 2 / size, 0));
  const south = latOfY(Math.min(view.cy + h / 2 / size, 1));
  const centerLat = latOfY(view.cy);
  const pxPerLat = size / 360 / Math.max(Math.cos((centerLat * Math.PI) / 180), 0.05);
  const latSteps = chooseSteps(pxPerLat);
  const yOf = (lat) => h / 2 + (worldY(lat) - view.cy) * size;
  const edges = wide ? [0, 1] : [0];
  for (const side of edges) {
    const x0 = side === 0 ? 0 : w - STRIP;
    ctx.fillStyle = "#fff";
    ctx.fillRect(x0, 0, STRIP, h);
    ctx.fillStyle = INK;
    const [i0, i1] = stepRange(south, north, latSteps.segment);
    for (let i = i0; i <= i1; i++) {
      if (!odd(i)) continue;
      const [ya, yb] = [yOf((i + 1) * latSteps.segment), yOf(i * latSteps.segment)];
      ctx.fillRect(x0 + 1, ya, STRIP - 2, yb - ya);
    }
    ctx.fillRect(side === 0 ? STRIP - 1 : w - STRIP, 0, 1, h);
    ctx.fillRect(side === 0 ? 0 : w - 1, 0, 1, h);
  }
  // the corners are kept clean
  ctx.fillStyle = INK;
  const [k0, k1] = stepRange(south, north, latSteps.label);
  for (let k = k0; k <= k1; k++) {
    const lat = k * latSteps.label;
    if (lat > 85 || lat < -85) continue;
    const y = yOf(lat);
    if (y < CORNER || y > h - CORNER) continue;
    const text = formatDegrees(lat, "lat");
    for (const side of edges) {
      ctx.save();
      ctx.translate(side === 0 ? STRIP + 2 : w - STRIP - 2, y);
      ctx.rotate(side === 0 ? -Math.PI / 2 : Math.PI / 2);
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = HALO;
      ctx.strokeText(text, 0, 0);
      ctx.fillStyle = TEXT;
      ctx.fillText(text, 0, 0);
      ctx.restore();
      ctx.fillRect(side === 0 ? STRIP : w - STRIP - 3, y - 0.5, 3, 1);
    }
  }
}
