// The rows, running down the page as numbers (BELLS-15).

import { PLACE_NAMES } from "./notation.js";

const INK = "#1d2a2b";
const RED = "#b3262e";
const BLUE = "#24478f";
/** The columns are the order that the bells strike in. */
const HEADS = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th"];
/** The height of the heads of the columns. */
const HEAD = 24;
/** The ground of the rows, and the ground under the row that is being struck. */
const PAPER = "#eef2f1";
const STRUCK = "#d4dbda";

/** The name of the place that a bell strikes in next (BELLS-20): `Lead`, `2nds`, `3rds` ... */
export function placeName(place) {
  return ["Lead", "2nds", "3rds", "4ths", "5ths", "6ths", "7ths", "8ths"][place];
}

/** How the page says it: `3rds place`, and `Lead`. */
export function placeText(place) {
  return place === 0 ? "Lead" : `${placeName(place)} place`;
}

export class Lines {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.width = 0;
    this.height = 0;
  }

  resize() {
    const ratio = window.devicePixelRatio || 1;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (!width || !height) return false;
    if (width !== this.width || height !== this.height || ratio !== this.ratio) {
      this.width = width;
      this.height = height;
      this.ratio = ratio;
      this.canvas.width = Math.round(width * ratio);
      this.canvas.height = Math.round(height * ratio);
    }
    return true;
  }

  /**
   * `state`: `rows` and `marks` of the touch, `n`, `pos` (the row being struck, with the part
   * of the way to the next), `place` (the place that sounds, or -1), `follow`, `reduced`, and
   * `press` (a map from a row to how early or late the press of the followed bell was in
   * milliseconds, or null for a miss).
   */
  draw(state) {
    if (!this.resize()) return;
    const { ctx, width, height } = this;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const { rows, marks, n, follow } = state;
    if (!rows.length) return;
    const rowHeight = Math.max(20, Math.min(28, height / 20));
    const left = 34;
    const dx = Math.min(36, (width - left - 14) / n);
    const x0 = left + dx / 2 + Math.max(0, (width - left - 14 - dx * n) / 2);
    const pos = state.reduced ? Math.floor(state.pos) : state.pos;
    const here = Math.floor(pos);
    const center = HEAD + rowHeight * 2;
    const yOf = (r) => center + (r - pos) * rowHeight;
    const first = Math.max(0, here - 5);
    const last = Math.min(rows.length - 1, here + Math.ceil(height / rowHeight));
    const xOf = (row, bell) => x0 + row.indexOf(bell) * dx;

    // the row that is being struck
    ctx.fillStyle = "rgba(185,196,195,0.5)";
    ctx.fillRect(0, yOf(here) - rowHeight / 2, width, rowHeight);

    // the lines of the treble and of the bell that is followed, if that is not the treble
    for (const [bell, color] of [
      [1, RED],
      [follow, BLUE],
    ]) {
      if (!bell || (bell === 1 && color === BLUE)) continue;
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 2.6;
      ctx.lineJoin = "round";
      ctx.beginPath();
      for (let r = first; r <= last; r++) {
        const x = xOf(rows[r], bell);
        const y = yOf(r);
        if (r === first) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // lead ends, ruled off
    ctx.strokeStyle = "rgba(29,42,43,0.55)";
    ctx.lineWidth = 1;
    for (let r = first; r <= last; r++) {
      if (!marks[r]?.leadEnd) continue;
      const y = Math.round(yOf(r) + rowHeight / 2) + 0.5;
      ctx.beginPath();
      ctx.moveTo(left - 6, y);
      ctx.lineTo(width - 8, y);
      ctx.stroke();
    }

    // the numbers
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let r = first; r <= last; r++) {
      const y = yOf(r);
      const ahead = r - here;
      const alpha = ahead < 0 ? 0.42 : Math.max(0.55, 1 - ahead * 0.035);
      const row = rows[r];
      for (let p = 0; p < n; p++) {
        const bell = row[p];
        const cover = state.cover && bell === n;
        const mine = bell === follow;
        const treble = bell === 1;
        ctx.globalAlpha = cover ? alpha * 0.45 : alpha;
        ctx.fillStyle = treble ? RED : mine ? BLUE : INK;
        ctx.font = `${treble || mine ? 700 : 500} ${Math.round(rowHeight * 0.66)}px Cabin, sans-serif`;
        if (treble || mine) {
          // the line runs through the digit: a halo of the ground keeps it readable
          ctx.globalAlpha = 1;
          ctx.strokeStyle = r === here ? STRUCK : PAPER;
          ctx.lineWidth = 5;
          ctx.lineJoin = "round";
          ctx.strokeText(PLACE_NAMES[bell - 1], x0 + p * dx, y + 1);
          ctx.globalAlpha = cover ? alpha * 0.45 : alpha;
        }
        ctx.fillText(PLACE_NAMES[bell - 1], x0 + p * dx, y + 1);
      }
      ctx.globalAlpha = 1;
      const mark = marks[r];
      if (mark?.change && (mark.leadEnd || r === here)) {
        ctx.fillStyle = "rgba(29,42,43,0.55)";
        ctx.font = `500 ${Math.round(rowHeight * 0.46)}px Cabin, sans-serif`;
        ctx.textAlign = "right";
        ctx.fillText(String(mark.change), left - 10, y + 1);
        ctx.textAlign = "center";
      }
      // how early or late the presses of the followed bell were
      if (state.press?.has(r)) {
        const offset = state.press.get(r);
        const x = xOf(row, follow);
        if (offset === null) {
          ctx.strokeStyle = "rgba(29,42,43,0.6)";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x - 5, y - 5);
          ctx.lineTo(x + 5, y + 5);
          ctx.moveTo(x + 5, y - 5);
          ctx.lineTo(x - 5, y + 5);
          ctx.stroke();
        } else {
          const shift = Math.max(-dx * 0.7, Math.min(dx * 0.7, offset * 0.3));
          ctx.fillStyle = Math.abs(offset) < 50 ? "#2f7d4f" : "#a8641a";
          ctx.fillRect(x + shift - 1.5, y - rowHeight * 0.36, 3, rowHeight * 0.72);
        }
      }
    }

    // the bell that strikes
    if (state.place >= 0 && here >= 0 && here < rows.length) {
      const y = yOf(here);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x0 + state.place * dx, y + 1, rowHeight * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // the heads of the columns, which the rows run under
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, width, HEAD);
    ctx.fillStyle = "#4d6062";
    ctx.font = "500 13px Cabin, sans-serif";
    for (let p = 0; p < n; p++) ctx.fillText(HEADS[p], x0 + p * dx, HEAD / 2 + 1);
  }
}
