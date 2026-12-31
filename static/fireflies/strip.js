// The strips: the flashes of the last 12 seconds, as they happen, with the place where an answer
// belongs; the same for each kind; and the line of light of one male for the field notes.

import { pulseLight, Male } from "./flight.js";
import { mulberry32 } from "./random.js";

export const PAST = 12;
/** A little of the strip is right of `now`, where the mark of the answer comes from. */
export const FUTURE = 3.5;
const TEXT = "#EFE9D8";
const SECOND = "#B3B8CC";
const LINES = "#3A4768";
const VISITOR = "#FFF1B8";

function setup(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const c = canvas.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return { c, w, h };
}

/** A flash as a filled shape: as high as it is bright, as long as it lasts. */
function shape(c, pulse, top, height, toX, from, to) {
  const a = Math.max(from, pulse.at - 0.15);
  const b = Math.min(to, pulse.at + pulse.dur + 0.3);
  if (b <= a) return;
  c.beginPath();
  const base = top + height;
  c.moveTo(toX(a), base);
  const step = Math.max(0.01, (b - a) / 80);
  for (let t = a; t <= b; t += step) c.lineTo(toX(t), base - height * pulseLight(pulse, t));
  c.lineTo(toX(b), base);
  c.closePath();
  c.fill();
}

/**
 * The strip of a male: `{ now, pulses, color, presses, mark }`. `mark` is `{ from, to }`, the
 * time at which a female's answer would come, or null. Flashes are in the lane `Him`, the presses
 * of the visitor's light in `You`.
 */
export function drawStrip(canvas, { now, pulses, color, presses, mark, named = true }) {
  const { c, w, h } = setup(canvas);
  const left = 38;
  const right = 6;
  // before he is named there is no lane for the visitor, and the strip ends at `now`
  const span = named ? PAST + FUTURE : PAST;
  const toX = (t) => left + ((t - (now - PAST)) / span) * (w - left - right);
  const axis = h - 21;
  const him = named ? { top: 4, height: Math.round((axis - 10) * 0.62) } : { top: 4, height: axis - 10 };
  const you = { top: him.top + him.height + 6, height: axis - him.top - him.height - 8 };
  c.font = '13px Rosario, serif';
  c.textBaseline = "middle";
  c.fillStyle = SECOND;
  c.fillText("Him", 2, him.top + him.height / 2);
  if (named) c.fillText("You", 2, you.top + you.height / 2);
  // the lanes and the ticks
  c.strokeStyle = LINES;
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(left, axis + 0.5);
  c.lineTo(w - right, axis + 0.5);
  for (let s = 0; s <= PAST; s++) {
    const x = Math.round(toX(now - s)) + 0.5;
    c.moveTo(x, axis);
    c.lineTo(x, axis + (s % 3 === 0 ? 6 : 3));
  }
  c.stroke();
  c.fillStyle = SECOND;
  c.textAlign = "center";
  for (let s = 3; s < PAST; s += 3) c.fillText(String(s), toX(now - s), axis + 12);
  const nowX = toX(now);
  // the now line
  c.strokeStyle = TEXT;
  c.beginPath();
  c.moveTo(Math.round(nowX) + 0.5, 2);
  c.lineTo(Math.round(nowX) + 0.5, axis + 4);
  c.stroke();
  c.fillStyle = TEXT;
  c.fillText("now", Math.min(nowX, w - 2 - c.measureText("now").width / 2), axis + 12);
  c.textAlign = "left";
  c.fillStyle = SECOND;
  c.fillText(`${PAST} s ago`, left, axis + 12);
  // his flashes
  c.save();
  c.beginPath();
  c.rect(left, 0, nowX - left + 0.5, h);
  c.clip();
  c.fillStyle = color;
  for (const pulse of pulses) shape(c, pulse, him.top, him.height, toX, now - PAST - 1, now + 1);
  c.fillStyle = VISITOR;
  if (named) {
    for (const press of presses) {
      const x0 = toX(Math.max(press.start, now - PAST - 1));
      const x1 = toX(Math.min(press.end, now));
      if (x1 > x0) c.fillRect(x0, you.top, Math.max(1.5, x1 - x0), you.height);
    }
  }
  c.restore();
  if (mark && named) {
    const x0 = toX(mark.from);
    const x1 = toX(mark.to);
    c.strokeStyle = VISITOR;
    c.lineWidth = 1.5;
    c.setLineDash([4, 3]);
    c.strokeRect(x0 + 0.75, you.top + 0.75, Math.max(3, x1 - x0) - 1.5, you.height - 1.5);
    c.beginPath();
    c.moveTo(x0 + 0.5, him.top);
    c.lineTo(x0 + 0.5, you.top);
    c.moveTo(x1 + 0.5, him.top);
    c.lineTo(x1 + 0.5, you.top);
    c.stroke();
    c.setLineDash([]);
    c.lineWidth = 1;
    if (mark.label) {
      // to the right of the mark, or to the left of it when the strip ends first
      c.font = '13px Rosario, serif';
      c.fillStyle = VISITOR;
      c.textBaseline = "middle";
      const width = c.measureText(mark.label).width;
      const room = x1 + 8 + width <= w - 2;
      c.textAlign = room ? "left" : "right";
      c.fillText(mark.label, room ? x1 + 8 : x0 - 6, you.top + you.height / 2);
      c.textAlign = "left";
    }
  }
}

/** The flashes of one kind, running at the same speed as his, for the choices. */
export function drawChoice(canvas, { now, pulses, color }) {
  const { c, w, h } = setup(canvas);
  const toX = (t) => ((t - (now - PAST)) / PAST) * (w - 2) + 1;
  c.strokeStyle = LINES;
  c.beginPath();
  c.moveTo(0, h - 0.5);
  c.lineTo(w, h - 0.5);
  for (let s = 0; s <= PAST; s++) {
    const x = Math.round(toX(now - s)) + 0.5;
    c.moveTo(x, h - 3);
    c.lineTo(x, h - 0.5);
  }
  c.stroke();
  c.fillStyle = color;
  for (const pulse of pulses) shape(c, pulse, 2, h - 6, toX, now - PAST - 1, now + 1);
}

/**
 * The line of light of one male of a kind over about 20 seconds, from the same code that flies
 * him: side on, the heights drawn larger than the distances.
 */
export function drawLine(canvas, kind, tempF = 72) {
  const { c, w, h } = setup(canvas);
  c.fillStyle = "#0D1524";
  c.fillRect(0, 0, w, h);
  const rng = mulberry32(5);
  const male = new Male(kind, rng, { id: "drawing", tempF, minutes: 30, t: 0, x: 0 });
  male.nextCycle = 0.3;
  const points = [];
  let along = 0;
  for (let t = 0; t <= 20; t += 0.02) {
    male.step(0.02, { t, tempF });
    male.takeEvents();
    along += male.moved ?? 0;
    points.push({ s: along, h: male.h, b: male.light(t) });
  }
  // the ground is at the same height in every drawing, with room above it for the highest line
  const margin = 14;
  const room = 20;
  const length = Math.max(1, along);
  const height = Math.max(0.8, ...points.map((p) => p.h));
  const sx = (w - 2 * margin) / length;
  const ground = h - 14;
  const sy = Math.min((ground - room) / height, sx * 6);
  c.strokeStyle = "#22314A";
  c.beginPath();
  c.moveTo(0, ground + 0.5);
  c.lineTo(w, ground + 0.5);
  c.stroke();
  c.strokeStyle = kind.color;
  c.lineCap = "round";
  c.lineJoin = "round";
  let before = null;
  for (const p of points) {
    const x = margin + p.s * sx;
    const y = ground - p.h * sy;
    if (before && p.b > 0.05 && before.b > 0.05) {
      c.globalAlpha = 0.95;
      c.lineWidth = 1 + 3.2 * Math.min(1, (p.b + before.b) / 2);
      c.beginPath();
      c.moveTo(before.x, before.y);
      c.lineTo(x, y);
      c.stroke();
    }
    before = { x, y, b: p.b };
  }
  c.globalAlpha = 1;
}
