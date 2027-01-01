// The page of drift: the chart with the water and the bottles on it, and the panels over it.

import { bottleIcon, el, glue } from "./dom.js";
import { createBottles } from "./bottles.js";
import { cardContent, crowdContent, stateWord, titleIcon } from "./card.js";
import { createChart } from "./chart.js";
import { LandStore } from "./land.js";
import { listContent } from "./list.js";
import { notesContent } from "./notes.js";
import { createPanels } from "./panels.js";
import { createPing, PING_MS } from "./ping.js";
import { createPlot, DRAW_MS } from "./plot.js";
import { boxOf, centerView, fitView, kmPerPixel, latOfY } from "./projection.js";
import { FIVE_MINUTES, api, bestTraveled, nextRefresh, openingFor } from "./sea.js";
import { createUnits } from "./units.js";
import { createWater, parseFlow } from "./water.js";
import { headSentences, weekSentence, yoursLine } from "./words.js";
import { createYours } from "./yours.js";

const $ = (id) => document.getElementById(id);

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const storage = (() => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
})();
const units = createUnits({ language: navigator.language, storage });
const yours = createYours(storage);
const store = new LandStore();
const chart = createChart($("chart"), { store, reduced });
const water = createWater({ reduced });
const bottles = createBottles({ reduced });
const plot = createPlot({ reduced });
const ping = createPing({ reduced });

chart.onDraw("water", (ctx, c, ms) => water.draw(ctx, c, ms));
chart.onDraw("frame", (ctx, c, ms) => bottles.layout(c, ms));
chart.onDraw("trail", (ctx, c) => bottles.drawTails(ctx, c));
chart.onDraw("trail", (ctx, c, ms) => plot.draw(ctx, c, ms));
chart.onDraw("trail", (ctx, c, ms) => ping.draw(ctx, c, ms));
chart.onDraw("top", (ctx, c, ms) => bottles.draw(ctx, c, ms));
const pickBottles = (x, y) => bottles.pickAt(x, y);
chart.setPicker(pickBottles);

/** What the rest of the page works with. */
export const app = {
  reduced,
  pickBottles,
  chart,
  bottles,
  plot,
  water,
  store,
  api,
  units,
  yours,
  ping,
  flowDate: null,
  openBottle: (id, options) => showCard(id, options),
  openList: () => openList(),
  openAbout: () => openAbout(),
  freeInsets: () => freeInsets(),
  keepClear: (lat, lon, options) => keepClear(lat, lon, options),
  isClear: (lat, lon) => isClear(lat, lon),
  fitPlaces: (places, maxZoom) => fitPlaces(places, maxZoom),
  nowSeconds: () => nowSeconds(),
  clearAddress: () => clearAddress(),
  leaveFirst: () => endCard(),
  loadSea: () => loadSea(),
  addYours: (id, km = 0) => addYours(id, km),
  provide: (hooks) => provide(hooks),
  say: (text) => say(text),
  layout: () => layout(),
  fitTrip: (bottle, maxZoom) => fitTrip(bottle, maxZoom),
  /** Whether the page says nothing about the chart by itself, while a trip is played. */
  quiet: false,
};
// the browser tests reach the page through this
window.drift = app;

/** Seconds since 1970 by the server's clock. */
let skew = 0;
const nowSeconds = () => Date.now() / 1000 + skew;

// ---- the panels over the chart ----

const NARROW = matchMedia("(max-width: 719px)");
let refreshTimer = 0;

const panels = createPanels({ root: $("panel"), onLayout: layout, focusOnClose: () => $("chart") });
app.panels = panels;

const visible = (node) => {
  const r = node.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? r : null;
};

/** The parts of the window that panels cover, with a little room around them. */
function covered() {
  const out = [];
  for (const panel of document.querySelectorAll("#head, #actions, #problem, #panel, #play-bar, #zoom, #km, #credit")) {
    const r = visible(panel);
    if (r) out.push({ x0: r.left - 6, y0: r.top - 6, x1: r.right + 6, y1: r.bottom + 6 });
  }
  return out;
}

/** The insets { top, right, bottom, left, sheet } of the part of the window that no panel covers. */
function freeInsets() {
  const [w, h] = [chart.width, chart.height];
  const gap = 8;
  const out = { top: 0, right: 0, bottom: 0, left: 0 };
  const panel = visible($("panel"));
  const head = visible($("head"));
  // the bar of a trip that plays stands at the bottom, over the middle of a wide window
  const bar = visible($("play-bar"));
  if (bar) {
    out.bottom = h - bar.top + gap;
    // on a narrow window it is a sheet, with the chart at its round corners
    out.sheet = Math.max(h - bar.top - (NARROW.matches ? 12 : 0), 0);
    return out;
  }
  if (NARROW.matches) {
    if (panel) {
      out.bottom = h - panel.top + gap;
      // the chart shows at the round corners of the sheet
      out.sheet = Math.max(h - panel.top - 12, 0);
    } else {
      const stack = visible($("actions"));
      if (stack) out.bottom = h - stack.top + gap;
    }
    const sentence = head && visible($("sentence"));
    if (sentence) out.top = sentence.bottom + gap;
    return out;
  }
  if (panel) out.right = w - panel.left + gap;
  if (head) {
    // the panel at the left costs less of the chart as a strip along the top or along the left side
    if (head.bottom * w < head.right * h) out.top = head.bottom + gap;
    else out.left = head.right + gap;
  }
  return out;
}

/** The buttons and the scale, which stand on the chart. */
const controls = () =>
  [visible($("zoom")), visible($("corner"))].filter(Boolean).map((r) => ({ x0: r.left, y0: r.top, x1: r.right, y1: r.bottom }));

/** Shows the whole trip that is plotted, with the bottle and the place where it was dropped clear of everything. */
function fitTrip(bottle, maxZoom = 9) {
  const box = plot.box();
  if (box) chart.fitClear(box, [[bottle.lat, bottle.lon], bottle.from], controls(), { insets: freeInsets(), padding: 48, maxZoom });
}

/** Whether a place is in the part that nothing covers, 28 px from every panel, button, and the scale, and `margin` px from the edge. */
function isClear(lat, lon, margin = 40) {
  const [x, y] = chart.toScreen(lat, lon);
  // `covered` has 6 px around each part already
  const under = covered().some((r) => x > r.x0 - 22 && x < r.x1 + 22 && y > r.y0 - 22 && y < r.y1 + 22);
  return !under && x >= margin && x <= chart.width - margin && y >= margin && y <= chart.height - margin;
}

/** Fits some places [[lat, lon], ...] in the free part of the window, no closer than `maxZoom`. */
function fitPlaces(places, maxZoom) {
  chart.fitClear(boxOf(places), places, controls(), { insets: freeInsets(), padding: 56, maxZoom });
}

/**
 * Moves the chart, when it has to, so that a place is in the part that nothing covers: 28 px from panels,
 * buttons, and the scale, and `margin` px from the edge. Answers whether it moved.
 */
function keepClear(lat, lon, { margin = 40, zoom = chart.view.zoom } = {}) {
  if (isClear(lat, lon, margin) && zoom === chart.view.zoom) return false;
  const insets = freeInsets();
  if (NARROW.matches) insets.bottom = Math.max(insets.bottom, ...controls().map((c) => chart.height - c.y0 + 8));
  chart.show(lat, lon, { insets, zoom });
  return true;
}

/** On a narrow window, moves the bottle that has the ring out from under a sheet that has opened. */
function keepRing() {
  const at = NARROW.matches && bottles.marked !== null ? bottles.placeOf(bottles.marked) : null;
  if (!at) return;
  const insets = freeInsets();
  insets.bottom = Math.max(insets.bottom, ...controls().map((c) => chart.height - c.y0 + 8));
  const [x, y] = chart.toScreen(...at);
  if (x < 30 || x > chart.width - 30 || y < insets.top + 30 || y > chart.height - insets.bottom - 30) chart.show(...at, { insets });
}

/** Sets what depends on the panels, and has the chart draw its names again once they have settled. */
function layout() {
  const root = document.documentElement;
  let lift = 0;
  const bar = visible($("play-bar"));
  if (bar) {
    // on a wide window the zoom buttons and the scale stay where they are when there is room beside the bar, or stand 14 px above it
    const [zoom, corner] = [visible($("zoom")), visible($("corner"))];
    const beside = !NARROW.matches && zoom && corner && zoom.right + 14 <= bar.left && corner.left - 14 >= bar.right;
    if (!beside) lift = innerHeight - bar.top - (NARROW.matches ? 0 : 16);
  } else if (NARROW.matches) {
    const panel = visible($("panel"));
    const stack = visible($("actions"));
    lift = panel ? innerHeight - panel.top : stack ? innerHeight - stack.top : 0;
  }
  root.style.setProperty("--lift", `${Math.round(lift)}px`);
  // above a sheet that has been pulled up there is no room for the zoom buttons
  root.toggleAttribute("data-tall", NARROW.matches && lift > innerHeight - 160);
  chart.setInsets(freeInsets());
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => chart.refresh(), 120);
}

chart.setCovered(covered);
NARROW.addEventListener("change", layout);
new ResizeObserver(layout).observe($("actions"));
new ResizeObserver(layout).observe($("head"));
new ResizeObserver(layout).observe($("play-bar"));
addEventListener("resize", layout);

// ---- the sea ----

let sea = null;
let refresh = 0;
/** Whether the sea was due while the page was hidden. */
let due = false;
const extra = new Map();

function showProblem(on) {
  $("problem").hidden = !on;
  layout();
}

/** Every bottle that is known: those of the sea, and the visitor's own that are not in it any more. */
function everyBottle() {
  const list = bottles.list;
  for (const b of extra.values()) if (!bottles.get(b.id)) list.push(b);
  return list;
}

const known = (id) => bottles.get(id) ?? extra.get(id) ?? null;

async function loadSea() {
  due = false;
  try {
    sea = await (await api("sea")).json();
    skew = sea.now - Date.now() / 1000;
    bottles.update(sea);
    for (const id of extra.keys()) if (bottles.get(id)) extra.delete(id);
    renderHead();
    showProblem(false);
    if (panels.name === "list" && !$("panel-body").contains(document.activeElement)) refreshList();
    chart.invalidate();
  } catch {
    showProblem(true);
  }
  clearTimeout(refresh);
  refresh = setTimeout(loadDue, nextRefresh(Date.now()) - Date.now());
  return sea;
}

/** A hidden page asks for nothing until it is looked at again. */
function loadDue() {
  due = true;
  if (!document.hidden) loadSea();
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

// ---- the first panel ----

function renderHead() {
  const list = sea?.bottles ?? [];
  const fleet = list.filter((b) => b.id <= 100);
  const at = (set) => set.filter((b) => b.state === "sea").length;
  const text = headSentences(sea ? at(fleet) : null, fleet.length || 100, at(list) - at(fleet));
  const spans = $("sentence").children;
  spans[0].textContent = text.long;
  spans[1].textContent = text.short;
  renderYours();
}

function renderYours() {
  const rows = yours.list
    .map((e) => ({ e, b: known(e.id) }))
    .filter((x) => x.b)
    .map(({ e, b }) =>
      el(
        "a",
        { class: "mine", href: `#b/${b.id}` },
        bottleIcon(b.glass, { ashore: b.state !== "sea", scale: 0.8 }),
        el("span", { class: "words" }, el("strong", {}, b.name), el("span", {}, yoursLine(b, yours.since(b.id), units))),
      ),
    );
  $("yours").hidden = rows.length === 0;
  $("yours-rows").replaceChildren(...rows.slice(0, 3));
  $("yours-all").hidden = rows.length <= 3;
}

/** Adds a bottle that the visitor has just dropped, and shows it among theirs. */
async function addYours(id, km = 0) {
  yours.add(id, nowSeconds(), km);
  await loadSea();
  if (!known(id)) await fetchExtra(id);
  renderYours();
}

async function fetchExtra(id) {
  try {
    const detail = await (await api(`bottles/${id}`)).json();
    extra.set(id, detail);
    return detail;
  } catch {
    return null;
  }
}

/** Notes how far each of the visitor's bottles has gone, and fetches those that are not in the sea. */
async function startYours() {
  await Promise.all(yours.ids.filter((id) => !bottles.get(id)).map(fetchExtra));
  yours.visit(nowSeconds(), (id) => known(id)?.km ?? null);
  renderYours();
}

// ---- the panel ----

let asked = 0;
let cardId = null;
let cardDetail = null;
/** The number of a bottle that has just been dropped, while its card is open: the card has its own first paragraphs. */
let freshId = null;
/** The bottle of the first moment, { id, name }, which has a thin plot and a ring while no card has been opened. */
let first = null;

/** The ring goes back to the bottle of the first moment, or away. */
const unmark = () => bottles.mark(first?.id ?? null, first?.name);

/** Puts back what a card put on the chart. */
function endCard() {
  asked++;
  cardId = null;
  cardDetail = null;
  freshId = null;
  bottles.select(null);
  bottles.mark(null);
  first = null;
  plot.clear();
  ping.clear();
  chart.quietNames(false);
  chart.invalidate();
}

/** The address of a card, `#b/1042`. */
const bottleAddress = () => /^#b\/([^/]*)$/.exec(location.hash);
/** The address of playing: `#play` for all trips, `#b/1042/play` for one. Answers { id } or null. */
function playAddress() {
  const m = /^#(?:b\/(\d+)\/)?play$/.exec(location.hash);
  return m ? { id: m[1] ? Number(m[1]) : null } : null;
}

/** Sets the address of a card. One card does not stack on another: Back leaves the cards, not goes through them. */
function setAddress(id) {
  if (location.hash === `#b/${id}`) return;
  if (bottleAddress()) history.replaceState(history.state, "", `#b/${id}`);
  else history.pushState(null, "", `#b/${id}`);
}

/** Takes the address of a bottle away, so that Back is not left on it. */
function clearAddress() {
  if (!bottleAddress()) return;
  if (history.state?.base) history.replaceState({ base: true }, "", location.pathname + location.search);
  else history.back();
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The closest the chart goes to a bottle that has just been dropped, with its week ahead. */
const FRESH_ZOOM = 8;

const hooks = { openDrop: null, playAll: null, playTrip: null, routePlay: null, playHit: null };
let started = false;

/**
 * The other pages put their functions in: `{ openDrop, playAll, playTrip, routePlay, playHit }`. A button that has its function is
 * shown. `routePlay({ id })` plays what an address names (`id` null for all trips) and `routePlay(null)` stops playing, both
 * without touching the address; `playHit(hits)` takes a press on a bottle while it plays and answers whether it did.
 */
function provide(next) {
  Object.assign(hooks, next);
  $("drop").hidden = !hooks.openDrop;
  $("play-all").hidden = !hooks.playAll;
  layout();
  // the page was opened with an address that plays, before the page that plays was there
  if (started && next.routePlay && playAddress()) route();
}

function wait(text) {
  return el("p", { class: "wait", role: "status" }, text);
}

/** Opens the card of a bottle, draws its plot, and asks for its week ahead if it has none. Answers the bottle. */
async function showCard(id, { address = true, fit = true, fresh = false, quick = id === null ? null : known(id) } = {}) {
  panels.open("card", {
    title: quick?.name ?? "One bottle",
    icon: quick ? titleIcon(quick) : null,
    content: wait("Reading its trip"),
    onClose: (why) => {
      endCard();
      if (why === "closed") clearAddress();
    },
  });
  // the card that was open has been put away by now, and with it what was asked for
  const mine = ++asked;
  cardId = id;
  cardDetail = null;
  freshId = fresh ? id : null;
  if (address && id !== null) setAddress(id);
  let detail;
  try {
    if (id === null) throw Object.assign(new Error("There is no bottle with that number."), { status: 404 });
    detail = await (await api(`bottles/${id}`)).json();
  } catch (error) {
    if (mine !== asked) return null;
    cardProblem(id, error);
    return null;
  }
  if (mine !== asked) return null;
  cardDetail = detail;
  bottles.mark(null);
  first = null;
  bottles.select(id);
  panels.setTitle(detail.name, titleIcon(detail));
  fillCard(detail, mine);
  plot.set(detail);
  plot.setThin(false);
  plot.start();
  chart.quietNames(true);
  if (fit) fitTrip(detail, fresh ? FRESH_ZOOM : 9);
  chart.invalidate();
  say(fresh ? `${detail.name} is at sea.` : `${detail.name}: ${units.distance(detail.km)} traveled.`);
  return detail;
}

/** Writes the card of the bottle (again, when the units change). */
function fillCard(detail, mine = asked) {
  const { node, week } = cardContent(detail, {
    units,
    seas: store.seas,
    now: nowSeconds,
    mine: yours.has(detail.id),
    fresh: freshId === detail.id,
    playTrip: hooks.playTrip,
    onEntry: showEntry,
    copy,
  });
  panels.setContent(node);
  askWeek(detail, week, mine);
}

/** The week ahead of a bottle at sea: asks for a new one when there is none or it is more than a day old. */
async function askWeek(detail, week, mine) {
  const old = detail.forecast;
  if (detail.state !== "sea" || (old && old.made > nowSeconds() - 86_400)) return;
  const had = week.textContent;
  week.hidden = false;
  week.textContent = "Working out the week ahead";
  week.classList.add("working");
  const restore = () => {
    week.classList.remove("working");
    week.textContent = had;
    week.hidden = !had;
  };
  try {
    const { forecast } = await (await api(`bottles/${detail.id}/forecast`)).json();
    if (mine !== asked) return;
    if (!forecast) return restore();
    detail.forecast = forecast;
    const text = weekSentence(detail, units);
    week.classList.remove("working");
    week.textContent = glue(text ?? "");
    week.hidden = !text;
    plot.set(detail);
    // the line is not drawn again from its start
    plot.start(Date.now() - DRAW_MS);
    if (freshId === detail.id) fitTrip(detail, FRESH_ZOOM);
    chart.invalidate();
  } catch {
    if (mine === asked) restore();
  }
}

function cardProblem(id, error) {
  const missing = error.status === 404;
  panels.setTitle(missing ? "Bottle not found" : known(id)?.name ?? "One bottle", null);
  const parts = [el("p", {}, error.message)];
  if (missing) parts.push(el("button", { type: "button", onclick: () => openList() }, "All bottles"));
  else parts.push(el("button", { type: "button", onclick: () => showCard(id, { address: false }) }, "Try again"));
  panels.setContent(el("div", { class: "card" }, parts));
}

/** A press on an entry of a log: the chart goes to its place, and a ring is drawn there for a moment. */
function showEntry(entry) {
  chart.show(entry.lat, entry.lon, { zoom: Math.max(chart.view.zoom, 5), insets: freeInsets() });
  ping.at(entry.lat, entry.lon);
  chart.invalidate();
  setTimeout(() => chart.invalidate(), PING_MS + 60);
  say(`${entry.text}`);
}

/** Where several bottles are under a press: a short list that asks which one. */
function showCrowd(group, x, y) {
  panels.open("which", {
    title: "Which one?",
    content: crowdContent(group, {
      describe: stateWord,
      pick: (id) => showCard(id),
      zoomIn: () => {
        chart.zoomBy(2, x, y);
        panels.close();
      },
    }),
    onClose: () => {},
  });
  clearAddress();
}

chart.on("bottle", ({ hits, x, y }) => {
  if (hooks.playHit?.(hits)) return;
  // the name beside a ring is that of one bottle, whatever is near it
  if (hits[0].tag) return showCard(hits[0].bottle.id);
  const seen = new Set();
  const group = bottles.crowdAt(x, y).filter((h) => !seen.has(h.bottle.id) && seen.add(h.bottle.id));
  if (group.length >= 2) showCrowd(group, x, y);
  else showCard(hits[0].bottle.id);
});

/** A press on the first panel's `All bottles`, or anything else that opens the list. */
function openList() {
  clearAddress();
  panels.open("list", {
    title: "All bottles",
    content: buildList(),
    onClose: unmark,
  });
  keepRing();
}

let order = "far";

function buildList() {
  return listContent(everyBottle(), {
    units,
    now: nowSeconds,
    middle: () => {
      const m = chart.fromScreen(chart.width / 2, chart.height / 2);
      return [m.lat, m.lon];
    },
    yours: yours.ids,
    order,
    onOrder: (value) => {
      order = value;
      refreshList();
      $("list-order")?.focus();
    },
    mark: (b) => {
      const inView = b && bottles.items.some((i) => i.bottle.id === b.id && i.x > 0 && i.y > 0 && i.x < chart.width && i.y < chart.height);
      if (inView) bottles.mark(b.id, b.name);
      else unmark();
      chart.invalidate();
    },
  });
}

function refreshList() {
  const top = $("panel-body").scrollTop;
  panels.setContent(buildList());
  $("panel-body").scrollTop = top;
}

function openAbout() {
  clearAddress();
  panels.open("about", {
    title: "About this",
    content: notesContent({ units, water, flowDate: app.flowDate, onLines: () => chart.invalidate() }),
  });
  keepRing();
}

// ---- the page ----

function say(text) {
  // what the chart shows, which is told a moment after a move, must not take the place of this
  clearTimeout(announce);
  $("status").textContent = text;
}

function updateScale() {
  const km = units.scale(kmPerPixel(chart.view.zoom, latOfY(chart.view.cy)));
  $("km-text").textContent = km.text;
  $("km-bar").style.width = `${Math.round(km.px)}px`;
}

let announced = "";
let announce = 0;
let seeded = 0;
chart.on("move", () => {
  updateScale();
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
    if (app.quiet) return;
    const seen = new Set(bottles.items.filter((i) => i.x > 0 && i.y > 0 && i.x < chart.width && i.y < chart.height).map((i) => i.bottle.id));
    const where = chart.names[0]?.text;
    const text = `${where ? `Showing the ${where}. ` : ""}${seen.size === 1 ? "1 bottle" : `${seen.size} bottles`} in view.`;
    if (text !== announced) say((announced = text));
  }, 900);
});

units.onChange(() => {
  updateScale();
  renderYours();
  if (panels.name === "card" && cardDetail) fillCard(cardDetail);
  else if (panels.name === "list") refreshList();
  if (cardDetail) say(`${cardDetail.name}: ${units.distance(cardDetail.km)} traveled.`);
});

$("zoom-in").addEventListener("click", () => chart.zoomBy(1));
$("zoom-out").addEventListener("click", () => chart.zoomBy(-1));
$("retry").addEventListener("click", () => {
  loadSea();
  loadFlow();
});
$("open-list").addEventListener("click", openList);
$("yours-all").addEventListener("click", openList);
$("open-about").addEventListener("click", openAbout);
$("drop").addEventListener("click", () => hooks.openDrop?.());
$("play-all").addEventListener("click", () => hooks.playAll?.());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && (due || (sea && Date.now() - sea.now * 1000 > FIVE_MINUTES))) loadSea();
});

// the address of a bottle opens its card, and Back closes it
history.replaceState({ base: true }, "");
function route() {
  const play = playAddress();
  hooks.routePlay?.(play);
  if (play) return;
  const m = bottleAddress();
  if (!m) {
    if (panels.name === "card") panels.close("route");
    return;
  }
  const id = /^\d+$/.test(m[1]) ? Number(m[1]) : null;
  if (id !== null && id === cardId && panels.name === "card") return;
  showCard(id, { address: false });
}
// a link to a bottle is no step of its own, so that closing its card doesn't lead back to the one before
document.addEventListener("click", (e) => {
  const link = e.target instanceof Element ? e.target.closest('a[href^="#b/"]') : null;
  if (!link || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  showCard(Number(link.getAttribute("href").slice(3)));
});
addEventListener("hashchange", route);
addEventListener("popstate", route);

const opening = openingFor(chart.width, chart.height);
chart.setView(fitView(opening, chart.width, chart.height, {}, { padding: 24 }));
updateScale();
renderHead();
layout();

Promise.all([store.start(), loadSea(), loadFlow()]).then(async () => {
  await startYours();
  const mineFirst = yours.ids.map(known).find(Boolean);
  if (mineFirst && !bottleAddress()) {
    // the chart opens with the newest of the visitor's bottles in view
    const [x, y] = chart.toScreen(mineFirst.lat, mineFirst.lon);
    const free = freeInsets();
    if (x < free.left + 30 || x > chart.width - free.right - 30 || y < free.top + 30 || y > chart.height - free.bottom - 30) {
      chart.setView(centerView(mineFirst.lat, mineFirst.lon, chart.view.zoom, chart.width, chart.height, free));
    }
  }
  started = true;
  if (bottleAddress() || playAddress()) route();
  const check = setInterval(() => {
    if (!chart.drawn) return;
    clearInterval(check);
    document.documentElement.dataset.ready = "1";
  }, 40);
  chart.invalidate();
  // After a moment, the plot of the visitor's newest bottle, or else of one that has gone far, draws itself, with its name.
  setTimeout(async () => {
    const best = mineFirst ?? bestTraveled(bottles.list, opening);
    // not when a visitor has opened a bottle in the meantime
    if (best && !plot.active && asked === 0) await openThin(best.id);
  }, 1000);
});

/** The thin plot and the name of a bottle, without a card. */
async function openThin(id) {
  const mine = ++asked;
  const answer = await api(`bottles/${id}`).catch(() => null);
  if (!answer || mine !== asked) return;
  const bottle = await answer.json();
  first = { id, name: bottle.name };
  unmark();
  plot.set(bottle);
  plot.setThin(true);
  plot.start();
  chart.quietNames(false);
  if (panels.open) keepRing();
  chart.invalidate();
}
