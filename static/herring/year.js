// The charts under the scene: the year that is shown (temperature, flow, and the herring that went
// up each day, on one axis of days), and the count of each year (HERRING-13, HERRING-14).

import { yearCount } from "./run.js";
import { MONTHS } from "./season.js";
import { fahrenheit, number } from "./words.js";

const SVG = "http://www.w3.org/2000/svg";
const TEMP = "#f2b36b";
const FLOW = "#9fd6e0";
const FISH = "#eef2ea";
const GRID = "rgba(238,242,234,0.28)";
const TEXT = "#c9dcd8";

const el = (name, attrs = {}, text) => {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
};


/** A path through the points, which starts again after each gap (null). */
export function segments(points) {
  const out = [];
  let run = [];
  for (const p of points) {
    if (p === null) {
      if (run.length) out.push(run);
      run = [];
    } else run.push(p);
  }
  if (run.length) out.push(run);
  return out.map((r) => (r.length === 1 ? `M${r[0][0].toFixed(1)},${r[0][1].toFixed(1)}h0.01` : "M" + r.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")));
}

/**
 * The chart of the year shown. `update` takes `days` (the number of days in the year), `temp` (C,
 * null where it was not measured), `flow` (cubic feet a second of this stream, null likewise), `up` (the herring
 * that went up each day, calculated), `shown` (the index of the day), `last` (the last day with
 * data), and `label(i)` (the text for a day).
 */
export function createYearChart(root, { onPick }) {
  let state = null;
  const slider = document.createElement("div");
  slider.tabIndex = 0;
  slider.setAttribute("role", "slider");
  slider.setAttribute("aria-label", "Day of the year shown");
  root.append(slider);
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  tip.setAttribute("aria-hidden", "true");
  root.append(tip);

  let geometry = null;
  const dayAt = (clientX) => {
    const rect = slider.getBoundingClientRect();
    const x = clientX - rect.left;
    const i = Math.floor(((x - geometry.left) / (geometry.width - geometry.left - geometry.right)) * state.days);
    return Math.min(Math.max(i, 0), Math.min(state.last, state.days - 1));
  };

  const showTip = (i, x) => {
    tip.textContent = state.label(i);
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(x - half, 0), geometry.width - tip.offsetWidth)}px`;
  };

  let dragging = false;
  slider.addEventListener("pointerdown", (e) => {
    if (!state) return;
    dragging = true;
    slider.setPointerCapture?.(e.pointerId);
    const i = dayAt(e.clientX);
    onPick(i);
    showTip(i, e.clientX - slider.getBoundingClientRect().left);
  });
  slider.addEventListener("pointermove", (e) => {
    if (!state) return;
    const i = dayAt(e.clientX);
    if (dragging) onPick(i);
    showTip(i, e.clientX - slider.getBoundingClientRect().left);
  });
  const stop = () => {
    dragging = false;
  };
  slider.addEventListener("pointerup", stop);
  slider.addEventListener("pointercancel", stop);
  slider.addEventListener("pointerleave", () => {
    if (!dragging) tip.hidden = true;
  });
  slider.addEventListener("keydown", (e) => {
    if (!state) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageDown: -7, PageUp: 7 }[e.key];
    let next = null;
    if (step !== undefined) next = state.shown + step;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = state.last;
    if (next === null) return;
    e.preventDefault();
    onPick(Math.min(Math.max(next, 0), Math.min(state.last, state.days - 1)));
  });
  slider.addEventListener("focus", () => {
    if (state && geometry) showTip(state.shown, geometry.xOf(state.shown));
  });
  slider.addEventListener("blur", () => {
    tip.hidden = true;
  });

  function draw() {
    if (!state) return;
    const width = Math.max(root.clientWidth, 280);
    const small = width < 560;
    const left = small ? 40 : 54;
    const right = 8;
    const panel = small ? 74 : 86;
    const gap = 26;
    const axis = 22;
    const height = 3 * (panel + gap) + axis;
    const step = (width - left - right) / state.days;
    const xOf = (i) => left + (i + 0.5) * step;
    geometry = { width, left, right, xOf };
    const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, width, height, "aria-hidden": "true", focusable: "false" });
    svg.style.height = `${height}px`;

    // spring: March 1 to May 31
    const first = (m) => Math.round((Date.UTC(state.year, m, 1) - Date.UTC(state.year, 0, 1)) / 86_400_000);
    svg.append(el("rect", { x: left + first(2) * step, y: 0, width: (first(5) - first(2)) * step, height: height - axis, fill: "#fff", opacity: 0.05 }));

    const panels = [
      { title: "Water temperature, measured", color: TEMP },
      { title: "Flow of the stream in cubic feet a second, measured elsewhere", color: FLOW },
      { title: "Herring that went up each day, calculated", color: FISH },
    ];
    panels.forEach((p, k) => {
      p.top = k * (panel + gap) + gap;
      svg.append(el("text", { x: left, y: p.top - 8, fill: p.color, "font-size": 13, "font-weight": 600 }, p.title));
    });
    const [pt, pf, pu] = panels;
    const line = (y, p, label) => {
      svg.append(el("line", { x1: left, x2: width - right, y1: y, y2: y, stroke: GRID, "stroke-dasharray": "2 4" }));
      svg.append(el("text", { x: left - 6, y: y + 4, fill: TEXT, "font-size": 12, "text-anchor": "end" }, label));
    };

    // temperature, 20 F to 85 F
    const ty = (c) => pt.top + panel - ((fahrenheit(c) - 20) / 65) * panel;
    line(ty((32 - 32) * (5 / 9)), pt, "32 F");
    line(ty((68 - 32) * (5 / 9)), pt, "68 F");
    // flow, 0.3 to 300, on a log scale
    const fy = (q) => pf.top + panel - ((Math.log10(Math.max(q, 0.3)) - Math.log10(0.3)) / (Math.log10(300) - Math.log10(0.3))) * panel;
    line(fy(1), pf, "1");
    line(fy(10), pf, "10");
    line(fy(100), pf, "100");

    const draws = (values, y, color) => {
      const pts = Array.from({ length: state.days }, (_, i) => (i <= state.last && values[i] !== null && values[i] !== undefined ? [xOf(i), y(values[i])] : null));
      for (const d of segments(pts)) svg.append(el("path", { d, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    };
    draws(state.temp, ty, TEMP);
    draws(state.flow, fy, FLOW);

    // herring
    const most = Math.max(10, ...Array.from(state.up));
    const nice = niceMax(most);
    const bar = Math.max(0.8, step * 0.82);
    for (let i = 0; i <= Math.min(state.last, state.days - 1); i++) {
      const n = state.up[i];
      if (!n) continue;
      const h = Math.max(1, (n / nice) * panel);
      svg.append(el("rect", { x: xOf(i) - bar / 2, y: pu.top + panel - h, width: bar, height: h, fill: FISH, opacity: 0.85 }));
    }
    line(pu.top, pu, number(nice));
    svg.append(el("line", { x1: left, x2: width - right, y1: pu.top + panel, y2: pu.top + panel, stroke: TEXT, "stroke-width": 1 }));
    svg.append(el("text", { x: left - 6, y: pu.top + panel + 4, fill: TEXT, "font-size": 12, "text-anchor": "end" }, "0"));

    // months
    for (let m = 0; m < 12; m++) {
      const x = left + first(m) * step;
      svg.append(el("line", { x1: x, x2: x, y1: height - axis - 6, y2: height - axis, stroke: TEXT }));
      svg.append(el("text", { x: x + 3, y: height - 6, fill: TEXT, "font-size": 12 }, small ? MONTHS[m][0] : MONTHS[m].slice(0, 3)));
    }

    // the day shown
    const sx = xOf(state.shown);
    svg.append(el("line", { x1: sx, x2: sx, y1: 4, y2: height - axis, stroke: "#f6d38f", "stroke-width": 2 }));

    slider.replaceChildren(svg);
    slider.setAttribute("aria-valuemin", "0");
    slider.setAttribute("aria-valuemax", String(Math.min(state.last, state.days - 1)));
    slider.setAttribute("aria-valuenow", String(state.shown));
    slider.setAttribute("aria-valuetext", state.label(state.shown));
    if (!tip.hidden) showTip(state.shown, sx);
  }

  new ResizeObserver(() => draw()).observe(root);
  return {
    update(next) {
      state = next;
      draw();
    },
  };
}

/** A round number above `n`: 10, 20, 50, 100, 200, 500, 1,000 ... */
export function niceMax(n) {
  const p = 10 ** Math.floor(Math.log10(n));
  for (const m of [1, 2, 5, 10]) if (m * p >= n) return m * p;
  return 10 * p;
}

/** The count of each year, with the year shown marked. `onPick` gets the year of a bar from 2018 on. */
export function createCountChart(root, { first = 1998, last, onPick }) {
  const years = [];
  let shown = last;
  const wrap = document.createElement("div");
  const table = document.createElement("table");
  table.className = "sr";
  table.innerHTML = "<caption>Herring counted each year</caption><thead><tr><th>Year</th><th>Herring</th><th>Source</th></tr></thead>";
  const body = document.createElement("tbody");
  const extend = (to) => {
    for (let y = first + years.length; y <= to; y++) {
      const { n, kind } = yearCount(y);
      const row = document.createElement("tr");
      const how = kind === "counted" ? "counted" : kind === "under" ? "assumed, the count was under 5,000" : "assumed, no count published";
      row.innerHTML = `<td>${y}</td><td>${number(n)}</td><td>${how}</td>`;
      body.append(row);
      years.push(y);
    }
  };
  extend(last);
  table.append(body);
  root.append(wrap, table);
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  tip.setAttribute("aria-hidden", "true");
  root.style.position = "relative";
  root.append(tip);

  function draw() {
    const width = Math.max(root.clientWidth, 280);
    const small = width < 560;
    const left = small ? 44 : 56;
    const height = small ? 200 : 230;
    const top = 14;
    const bottom = 26;
    const slot = (width - left - 6) / years.length;
    const ph = height - top - bottom;
    const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, width, height, "aria-hidden": "true", focusable: "false" });
    svg.style.height = `${height}px`;
    // On the foam of the page: dark teal for text (more than 4.5:1) and for bars and outlines (more than 3:1).
    const ink = "#1f5257";
    const mark = "#a64a1b";
    for (const v of [100_000, 200_000, 300_000]) {
      const y = top + ph - (v / 300_000) * ph;
      svg.append(el("line", { x1: left, x2: width - 6, y1: y, y2: y, stroke: "rgba(31,82,87,0.35)", "stroke-dasharray": "2 4" }));
      svg.append(el("text", { x: left - 6, y: y + 4, fill: ink, "font-size": 12, "text-anchor": "end" }, small ? `${v / 1000}k` : number(v)));
    }
    svg.append(el("line", { x1: left, x2: width - 6, y1: top + ph, y2: top + ph, stroke: ink }));
    years.forEach((y, i) => {
      const { n, kind } = yearCount(y);
      const x = left + i * slot + slot * 0.1;
      const w = slot * 0.8;
      const h = Math.max(2, (n / 300_000) * ph);
      const current = y === shown;
      const counted = kind === "counted";
      const rect = el("rect", {
        x,
        y: top + ph - h,
        width: w,
        height: h,
        fill: counted ? (current ? mark : ink) : current ? "rgba(166,74,27,0.3)" : "none",
        stroke: current ? mark : ink,
        "stroke-width": counted ? 0 : 1.5,
        "stroke-dasharray": counted ? "" : "3 2",
      });
      rect.dataset.year = String(y);
      svg.append(rect);
      if (current || y % 5 === 0 || (!small && y % 1 === 0 && slot > 22)) {
        svg.append(el("text", { x: x + w / 2, y: height - 8, fill: current ? mark : ink, "font-size": 12, "font-weight": current ? 700 : 400, "text-anchor": "middle" }, small && !current ? String(y).slice(2) : String(y)));
      }
      if (current) svg.append(el("path", { d: `M${x + w / 2 - 5},${top + ph - h - 9}l5,7l5,-7z`, fill: mark }));
    });
    wrap.replaceChildren(svg);
    svg.addEventListener("pointermove", (e) => {
      const rect = svg.getBoundingClientRect();
      const i = Math.floor((e.clientX - rect.left - left) / slot);
      if (i < 0 || i >= years.length) {
        tip.hidden = true;
        return;
      }
      const y = years[i];
      const { n, kind } = yearCount(y);
      tip.textContent = `${y}: ${kind === "counted" ? "" : "about "}${number(n)} herring${kind === "counted" ? " counted" : kind === "under" ? " (the count was under 5,000)" : " (no count published)"}`;
      tip.hidden = false;
      tip.style.left = `${Math.min(Math.max(e.clientX - rect.left - tip.offsetWidth / 2, 0), width - tip.offsetWidth)}px`;
      tip.style.top = "0px";
    });
    svg.addEventListener("pointerleave", () => {
      tip.hidden = true;
    });
    svg.addEventListener("click", (e) => {
      const rect = svg.getBoundingClientRect();
      const y = years[Math.floor((e.clientX - rect.left - left) / slot)];
      if (y >= 2018) onPick?.(y);
    });
  }

  new ResizeObserver(() => draw()).observe(root);
  return {
    /** Shows a year, with bars up to `newest`. */
    update(year, newest) {
      shown = year;
      extend(newest);
      draw();
    },
  };
}
