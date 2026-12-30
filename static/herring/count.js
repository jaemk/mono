// "Count them yourself" (HERRING-15): the fish cross the white board at the top of the ladder for a
// minute, as they do where people count them. The visitor presses for each one.

import { fishOfHour, hourAt } from "./fish.js";

export const MINUTE = 60_000;
/** How long a fish takes to cross the board. */
export const CROSSING = 1900;

/** The fish that cross the board between `from` and `to` (moments in ms), in order. */
export function boardFish(spring, from, to) {
  const i = hourAt(spring, from);
  if (i < 0) return [];
  const out = [];
  for (const h of [i - 1, i, i + 1]) {
    if (h < 0 || h >= spring.hours) continue;
    for (const fish of fishOfHour(spring, h)) {
      const at = fish.at + fish.duration * 0.93;
      if (at >= from && at < to) out.push({ at, lane: fish.lane, size: fish.size, id: fish.id });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** What a count of `counted` fish in one minute comes to for the hour, and how far off it is. */
export function perHour(counted) {
  return counted * 60;
}

/** The text of the result. */
export function result({ counted, there, hour }) {
  const comes = perHour(counted);
  return (
    `You counted ${counted}. There were ${there} in that minute. ` +
    `${counted} in a minute comes to ${comes.toLocaleString("en-US")} for the hour; ` +
    `the calculated number for that hour is ${hour.toLocaleString("en-US")}.`
  );
}

/**
 * The board, seen from above, drawn on `canvas`. `fish` are those that cross it (from boardFish),
 * `from` the moment of the scene where the minute starts. `now` is the page's clock in ms.
 */
export function createCounter({ canvas, fish, from, now = () => Date.now(), onChange, onDone }) {
  const ctx = canvas.getContext("2d");
  let t0 = null;
  let pressed = 0;
  let done = false;
  let frame = 0;

  const elapsed = () => (t0 === null ? 0 : Math.min(now() - t0, MINUTE));

  function draw(ratio) {
    const w = canvas.width / ratio;
    const h = canvas.height / ratio;
    const clock = now() / 1000;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#14363b";
    ctx.fillRect(0, 0, w, h);
    // the number pressed, large, above the ladder
    const size = Math.min(72, Math.max(26, h * 0.17));
    ctx.fillStyle = "#eef2ea";
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.font = `700 ${size}px 'Public Sans', sans-serif`;
    ctx.fillText(String(pressed), 16, size + 8);
    const numberWidth = ctx.measureText(String(pressed)).width;
    ctx.fillStyle = "#c9dcd8";
    ctx.font = `600 ${Math.max(13, size * 0.28)}px 'Public Sans', sans-serif`;
    ctx.fillText("counted", 16 + numberWidth + 10, size + 8);
    // the ladder seen from above: a wall above and below, and the board between them across the whole width
    const wall = Math.max(10, Math.min(18, h * 0.05));
    const top = size + 20;
    const bh = Math.max(40, Math.min(h - top - 2 * wall - 6, w * 0.3));
    const by = top + wall + (h - top - 2 * wall - bh) / 2;
    ctx.fillStyle = "#4e5654";
    ctx.fillRect(0, by - wall, w, wall);
    ctx.fillRect(0, by + bh, w, wall);
    ctx.fillStyle = "#8a948f";
    ctx.fillRect(0, by - wall, w, 3);
    ctx.fillRect(0, by + bh, w, 3);
    // the board
    ctx.fillStyle = "#e4ece8";
    ctx.fillRect(0, by, w, bh);
    // the fish: about a fifth of the board's width, several side by side
    const len = w * 0.2;
    const lanes = Math.max(2, Math.min(4, Math.floor(bh / (len * 0.3))));
    const t = t0 === null ? -1 : from + elapsed();
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, by, w, bh);
    ctx.clip();
    if (t0 !== null) {
      for (const f of fish) {
        const p = (t - (f.at - CROSSING / 2)) / CROSSING;
        if (p < -0.2 || p > 1.2) continue;
        const l = len * (0.85 + 0.3 * f.size * 0.5);
        const slot = Math.min(lanes - 1, Math.floor(f.lane * lanes));
        const x = -l * 0.6 + p * (w + l * 1.2);
        // half a fish with its fins and shadow fits between the outer lanes and the walls
        const room = len * 0.24;
        const y = by + room + ((bh - 2 * room) * slot) / (lanes - 1);
        drawTop(ctx, x, y, l, clock * 9 + f.id * 1.7);
      }
    }
    ctx.restore();
    // the water over the board: a tint and a few lighter lines that move
    ctx.fillStyle = "rgba(47,111,115,0.16)";
    ctx.fillRect(0, by, w, bh);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, by, w, bh);
    ctx.clip();
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = 2;
    for (let i = 0; i < 9; i++) {
      const y0 = by + (bh * (i + 0.5)) / 9;
      ctx.beginPath();
      for (let x = -20; x <= w + 20; x += 20) {
        const y = y0 + Math.sin(x * 0.03 - clock * 1.5 + i * 2) * 3;
        if (x === -20) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.setLineDash([30 + (i % 3) * 20, 70 + (i % 4) * 25]);
      ctx.lineDashOffset = clock * (50 + (i % 3) * 20);
      ctx.globalAlpha = 0.3 + 0.2 * (i % 3);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /** A herring seen from above and swimming to the right: dark back, broad at the shoulders, a tail that moves; with a soft shadow on the board. */
  function drawTop(c, x, y, len, phase) {
    const sway = Math.sin(phase) * len * 0.05;
    const tail = Math.sin(phase + 1.2) * len * 0.07;
    const body = new Path2D();
    body.moveTo(len * 0.5, 0);
    body.bezierCurveTo(len * 0.42, -len * 0.1, len * 0.28, -len * 0.14, len * 0.1, -len * 0.13);
    body.bezierCurveTo(-len * 0.1, -len * 0.11, -len * 0.25, -len * 0.05 + sway * 0.3, -len * 0.36, -len * 0.025 + sway);
    body.lineTo(-len * 0.5, -len * 0.1 + tail);
    body.lineTo(-len * 0.45, sway * 1.2 + tail * 0.6);
    body.lineTo(-len * 0.5, len * 0.1 + tail);
    body.lineTo(-len * 0.36, len * 0.025 + sway);
    body.bezierCurveTo(-len * 0.25, len * 0.05 + sway * 0.3, -len * 0.1, len * 0.11, len * 0.1, len * 0.13);
    body.bezierCurveTo(len * 0.28, len * 0.14, len * 0.42, len * 0.1, len * 0.5, 0);
    c.save();
    c.translate(x, y);
    // the soft shadow, below and behind
    c.save();
    c.translate(len * 0.03, len * 0.12);
    c.shadowColor = "rgba(15,40,45,0.4)";
    c.shadowBlur = len * 0.08;
    c.fillStyle = "rgba(15,40,45,0.22)";
    c.fill(body);
    c.restore();
    c.fillStyle = "#6f8d92";
    c.fill(body);
    // the dark back
    c.save();
    c.clip(body);
    c.fillStyle = "#1d3a40";
    c.beginPath();
    c.ellipse(len * 0.02, sway * 0.2, len * 0.46, len * 0.085, 0, 0, 6.3);
    c.fill();
    c.fillStyle = "#2f666d";
    c.beginPath();
    c.ellipse(len * 0.1, 0, len * 0.3, len * 0.045, 0, 0, 6.3);
    c.fill();
    c.restore();
    // pectoral fins
    c.fillStyle = "#4f7378";
    for (const side of [-1, 1]) {
      c.beginPath();
      c.moveTo(len * 0.2, side * len * 0.11);
      c.lineTo(len * 0.1, side * len * 0.2);
      c.lineTo(len * 0.06, side * len * 0.11);
      c.fill();
    }
    c.fillStyle = "#0f1f22";
    for (const side of [-1, 1]) {
      c.beginPath();
      c.arc(len * 0.4, side * len * 0.045, len * 0.014, 0, 6.3);
      c.fill();
    }
    c.restore();
  }

  const state = () => ({ pressed, done, elapsed: elapsed(), there: fish.length });

  function tick() {
    const ratio = canvas.width / Math.max(canvas.clientWidth, 1);
    draw(ratio);
    onChange?.(state());
    if (t0 !== null && !done && now() - t0 >= MINUTE) {
      done = true;
      onDone?.({ counted: pressed, there: fish.length });
    }
    if (!done) frame = requestAnimationFrame(tick);
  }

  return {
    start() {
      t0 = now();
      pressed = 0;
      done = false;
      cancelAnimationFrame(frame);
      tick();
    },
    /** Draw the empty board once, before the minute starts. */
    show() {
      cancelAnimationFrame(frame);
      tick();
    },
    press() {
      if (t0 === null || done) return false;
      pressed++;
      return true;
    },
    stop() {
      done = true;
      cancelAnimationFrame(frame);
    },
    state,
  };
}
