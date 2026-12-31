// The page of drift: the chart with the water and the bottles on it.

import { createBottles } from "./bottles.js";
import { createChart } from "./chart.js";
import { LandStore } from "./land.js";
import { createPlot } from "./plot.js";
import { fitView } from "./projection.js";
import { FIVE_MINUTES, api, bestTraveled, nextRefresh, openingFor, seaSentence } from "./sea.js";
import { createWater, parseFlow } from "./water.js";

const $ = (id) => document.getElementById(id);

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const store = new LandStore();
const chart = createChart($("chart"), { store, reduced });
const water = createWater({ reduced });
const bottles = createBottles({ reduced });
const plot = createPlot({ reduced });

chart.onDraw("water", (ctx, c, ms) => water.draw(ctx, c, ms));
chart.onDraw("frame", (ctx, c, ms) => bottles.layout(c, ms));
chart.onDraw("trail", (ctx, c) => bottles.drawTails(ctx, c));
chart.onDraw("trail", (ctx, c, ms) => plot.draw(ctx, c, ms));
chart.onDraw("top", (ctx, c, ms) => bottles.draw(ctx, c, ms));
chart.setPicker((x, y) => bottles.pickAt(x, y));

/** What the second half of the page works with. */
export const app = { chart, bottles, plot, water, store, api, flowDate: null, openBottle };
// the browser tests reach the page through this
window.drift = app;

// ---- the sea ----

let sea = null;
let refresh = 0;

function showProblem(on) {
  $("problem").hidden = !on;
}

async function loadSea() {
  try {
    sea = await (await api("sea")).json();
    bottles.update(sea);
    $("sentence").textContent = `${seaSentence(sea.bottles.filter((b) => b.state === "sea").length)} The real currents move them once an hour.`;
    showProblem(false);
    chart.invalidate();
  } catch {
    showProblem(true);
  }
  clearTimeout(refresh);
  refresh = setTimeout(loadSea, nextRefresh(Date.now()) - Date.now());
}

async function loadFlow() {
  try {
    const answer = await api("flow");
    app.flowDate = answer.headers.get("x-flow-date");
    water.setFlow(parseFlow(await answer.arrayBuffer()));
    chart.invalidate();
  } catch {
    // without the currents of the day the chart has no streaks
  }
}

// ---- the panels over the chart ----

/** The parts of the window that panels cover, with a little room around them. */
function panels() {
  const out = [];
  for (const panel of document.querySelectorAll("#head, #problem, #zoom, #km, #credit")) {
    const r = panel.getBoundingClientRect();
    if (r.width && r.height) out.push({ x0: r.left - 6, y0: r.top - 6, x1: r.right + 6, y1: r.bottom + 6 });
  }
  return out;
}

/** The insets of the part of the window that is free, for showing something on the chart. */
function freeInsets() {
  return { top: $("top").getBoundingClientRect().bottom };
}

chart.setCovered(panels);

// ---- one bottle ----

let asked = 0;

/** Draws the plot of a bottle and shows it on the chart. */
async function openBottle(id, { thin = false, fit = true } = {}) {
  const mine = ++asked;
  const answer = await api(`bottles/${id}`).catch(() => null);
  if (!answer || mine !== asked) return null;
  const bottle = await answer.json();
  if (thin) bottles.mark(id, bottle.name);
  else bottles.select(id);
  plot.set(bottle);
  plot.setThin(thin);
  plot.start();
  chart.quietNames(!thin);
  if (fit && plot.box()) chart.fitBox(plot.box(), { insets: freeInsets(), padding: 48 });
  chart.invalidate();
  say(`${bottle.name}: ${Math.round(bottle.km).toLocaleString("en-US")} km traveled.`);
  return bottle;
}

chart.on("bottle", ({ hits }) => openBottle(hits[0].bottle.id));

// ---- the page ----

function say(text) {
  $("status").textContent = text;
}

let announced = "";
let announce = 0;
let seeded = 0;
chart.on("move", () => {
  const km = chart.kmScale();
  $("km-text").textContent = km.text;
  $("km-bar").style.width = `${Math.round(km.px)}px`;
  $("zoom-in").disabled = chart.view.zoom >= chart.maxZoom - 0.01;
  $("zoom-out").disabled = chart.view.zoom <= chart.minZoom() + 0.01;
});
chart.on("moveend", () => {
  // the streaks are spread over the window again when they have come close together or far apart
  if (reduced || Math.abs(chart.view.zoom - seeded) > 0.6) {
    water.reseed();
    seeded = chart.view.zoom;
  }
  clearTimeout(announce);
  announce = setTimeout(() => {
    const seen = new Set(bottles.items.filter((i) => i.x > 0 && i.y > 0 && i.x < chart.width && i.y < chart.height).map((i) => i.bottle.id));
    const where = chart.names[0]?.text;
    const text = `${where ? `Showing the ${where}. ` : ""}${seen.size === 1 ? "1 bottle" : `${seen.size} bottles`} in view.`;
    if (text !== announced) say((announced = text));
  }, 900);
});

$("zoom-in").addEventListener("click", () => chart.zoomBy(1));
$("zoom-out").addEventListener("click", () => chart.zoomBy(-1));
$("retry").addEventListener("click", () => {
  loadSea();
  loadFlow();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && sea && Date.now() - sea.now * 1000 > FIVE_MINUTES) loadSea();
});

const opening = openingFor(chart.width, chart.height);
chart.setView(fitView(opening, chart.width, chart.height, {}, { padding: 24 }));

Promise.all([store.start(), loadSea(), loadFlow()]).then(() => {
  const check = setInterval(() => {
    if (!chart.drawn) return;
    clearInterval(check);
    document.documentElement.dataset.ready = "1";
  }, 40);
  chart.invalidate();
  // After a moment, the plot of a bottle that has gone far draws itself, with its name.
  setTimeout(async () => {
    const best = bestTraveled(bottles.list, opening);
    // not when a visitor has opened a bottle in the meantime
    if (best && !plot.active && asked === 0) await openBottle(best.id, { thin: true, fit: false });
  }, 1000);
});
