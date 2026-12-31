// Dropping a bottle: the panel that asks for a place, the form that follows a press on the sea, the bottle
// and the arrow of the current on the chart, and the fall into the water. Only the card of the new bottle,
// which the page opens, comes after it.

import { app } from "./app.js";
import { bottleHeight, drawBottleAt, unit } from "./bottles.js";
import { arrowLength, findDropped, fourDecimals, pickName } from "./choices.js";
import { bottleIcon, el, glue } from "./dom.js";
import { DEGREES_HELP, GROUPS, parseDegrees } from "./places.js";
import { copiesFor, sizeAt, worldX, worldY } from "./projection.js";
import { STILL_MS, bearingOfCurrent, refusedSentence, waterSentence } from "./words.js";

const { chart, panels, units, bottles, api } = app;
const chartNode = document.getElementById("chart");

const GLASSES = [
  ["green", "Green"],
  ["amber", "Amber"],
  ["blue", "Blue"],
  ["clear", "Clear"],
];
const MAGENTA = "#B01F6E";
const INK = "#23303B";
/** The bottle falls from this high (px) in this long (ms), and then one ring grows on the water. */
const FALL_PX = 46;
const FALL_MS = 450;
const RING_MS = 700;
const RING_PX = 40;
/** How close (px) a press has to be to the ring of the suggested place to be a press on it. */
const SUGGEST_REACH = 24;
/** The zoom that a place from the list or from coordinates is shown at, at least. */
const PLACE_ZOOM = 4;
/** A place that does not work and the one that does are at least this far apart (px), up to a zoom. */
const APART = 70;
const APART_ZOOM = 10;

/** The glass that was chosen last: the next bottle has it too. */
let glass = "green";
/** The open panel: what is chosen and what is on its way. Null while it is closed. */
let s = null;
/** A bottle that has just been dropped, drawn while it falls and until the sea has it: { lat, lon, glass, id, t0 }. */
let landing = null;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---- the chart ----

/** Where a place is in the window, in each copy of the world that shows it. */
function spots(c, lat, lon, pad = 120) {
  const size = sizeAt(c.view.zoom);
  const wx = worldX(lon);
  const y = c.height / 2 + (worldY(lat) - c.view.cy) * size;
  return copiesFor(c.view, c.width, wx, wx, pad).map((k) => [c.width / 2 + (wx + k - c.view.cx) * size, y]);
}

function drawArrow(ctx, x, y, { bearing, length }, from) {
  const a = (bearing * Math.PI) / 180;
  const [dx, dy] = [Math.sin(a), -Math.cos(a)];
  const [px, py] = [-dy, dx];
  const head = 11;
  const [x0, y0] = [x + dx * from, y + dy * from];
  const [x1, y1] = [x + dx * (from + length), y + dy * (from + length)];
  const [bx, by] = [x1 - dx * head, y1 - dy * head];
  const line = new Path2D();
  line.moveTo(x0, y0);
  line.lineTo(bx + dx * 2, by + dy * 2);
  const tip = new Path2D();
  tip.moveTo(x1, y1);
  tip.lineTo(bx + px * 5.5, by + py * 5.5);
  tip.lineTo(bx - px * 5.5, by - py * 5.5);
  tip.closePath();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.lineWidth = 6;
  ctx.stroke(line);
  ctx.lineWidth = 3.5;
  ctx.stroke(tip);
  ctx.strokeStyle = MAGENTA;
  ctx.lineWidth = 2.5;
  ctx.stroke(line);
  ctx.fillStyle = MAGENTA;
  ctx.fill(tip);
}

/** A small cross where the place does not work. */
function drawCross(ctx, x, y) {
  const path = new Path2D();
  path.moveTo(x - 5, y - 5);
  path.lineTo(x + 5, y + 5);
  path.moveTo(x + 5, y - 5);
  path.lineTo(x - 5, y + 5);
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.lineWidth = 5;
  ctx.stroke(path);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.stroke(path);
}

/** The dashed ring of the place that works. */
function drawSuggestion(ctx, x, y) {
  ctx.beginPath();
  ctx.arc(x, y, 15, 0, 6.2832);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = MAGENTA;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.setLineDash([]);
}

/** The ring that spreads on the water where a bottle fell in. */
function drawRipple(ctx, x, y, radius, alpha) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 6.2832);
  ctx.strokeStyle = `rgba(255, 255, 255, ${0.8 * alpha})`;
  ctx.lineWidth = 3.5;
  ctx.stroke();
  ctx.strokeStyle = `rgba(35, 48, 59, ${0.75 * alpha})`;
  ctx.lineWidth = 1.25;
  ctx.stroke();
}

const easeOut = (t) => 1 - (1 - t) ** 3;

function paintLanding(ctx, c, ms, height) {
  const t = ms - landing.t0;
  const rest = (unit(landing.id, 2) - 0.5) * 0.9;
  const there = bottles.items.some((i) => i.bottle.id === landing.id);
  for (const [x, y] of spots(c, landing.lat, landing.lon)) {
    if (t < FALL_MS) {
      const k = t / FALL_MS;
      drawBottleAt(ctx, x, y - FALL_PX * (1 - k * k), landing.glass, { height, dpr: c.dpr, angle: rest + 0.5 * (1 - k) });
    } else if (!there) {
      drawBottleAt(ctx, x, y, landing.glass, { height, dpr: c.dpr, angle: rest });
    }
    const u = (t - FALL_MS) / RING_MS;
    if (u >= 0 && u < 1) drawRipple(ctx, x, y, height * 0.4 + (RING_PX - height * 0.4) * easeOut(u), 1 - u);
  }
  if (t > FALL_MS + RING_MS && (there || t > 5000)) {
    landing = null;
    c.invalidate();
  }
}

chart.onDraw("top", (ctx, c, ms) => {
  if (!s && !landing) return;
  const height = bottleHeight(c.view.zoom);
  if (s?.suggest) for (const [x, y] of spots(c, s.suggest.lat, s.suggest.lon)) drawSuggestion(ctx, x, y);
  if (s?.pick) {
    for (const [x, y] of spots(c, s.pick.lat, s.pick.lon)) {
      if (s.bad) {
        drawCross(ctx, x, y);
        continue;
      }
      if (s.arrow) drawArrow(ctx, x, y, s.arrow, height * 0.82 + 3);
      drawBottleAt(ctx, x, y, glass, { height, dpr: c.dpr, ring: true });
    }
  }
  if (landing) paintLanding(ctx, c, ms, height);
});

/** Keeps the chart moving through the fall, and a moment after it. */
function animate() {
  if (!landing) return;
  chart.invalidate();
  requestAnimationFrame(animate);
}

// ---- the panel ----

export function openDrop() {
  if (panels.name === "drop") return panels.title.focus();
  app.clearAddress();
  app.leaveFirst();
  const me = {
    words: null,
    wordsReady: null,
    failed: false,
    name: "",
    pick: null,
    suggest: null,
    bad: false,
    arrow: null,
    seq: 0,
    controller: null,
    sending: false,
    lost: false,
    mode: "drop",
    statement: null,
    nodes: null,
    timer: 0,
    stop: [],
  };
  s = me;
  panels.open("drop", { title: "Drop a bottle", content: promptNode(), onClose: () => end(me) });
  chartNode.classList.add("picking");
  chart.setPicker(() => []);
  me.stop.push(chart.on("water", onWater));
  const watch = new ResizeObserver(() => settle(me));
  watch.observe(document.getElementById("panel"));
  me.stop.push(() => watch.disconnect());
  loadWords(me);
  chart.invalidate();
}

function end(me) {
  if (s !== me) return;
  me.seq++;
  me.controller?.abort();
  clearTimeout(me.timer);
  for (const stop of me.stop) stop();
  s = null;
  chartNode.classList.remove("picking");
  chart.setPicker(app.pickBottles);
  chart.quietNames(false);
  chart.invalidate();
}

async function loadWords(me) {
  me.wordsReady = (async () => {
    try {
      me.words = await (await api("words")).json();
      me.name = pickName(me.words, new Set(bottles.list.map((b) => b.name)));
    } catch {
      me.failed = true;
    }
  })();
  await me.wordsReady;
  if (s === me && me.failed) showFailure(me);
}

function showFailure(me) {
  me.pick = me.suggest = me.arrow = null;
  me.nodes = null;
  chart.invalidate();
  panels.setContent(
    el(
      "div",
      { class: "drop" },
      el("p", { class: "ask", role: "alert" }, "Bottles can't be dropped right now. Try again in a few minutes."),
      el(
        "button",
        {
          type: "button",
          onclick: () => {
            me.failed = false;
            panels.setContent(promptNode());
            loadWords(me);
          },
        },
        "Try again",
      ),
    ),
  );
}

// ---- before there is a place ----

function promptNode() {
  const list = el(
    "select",
    {
      id: "drop-list",
      onchange: (e) => {
        const [lat, lon] = e.target.value.split(",").map(Number);
        choose(lat, lon);
      },
    },
    el("option", { value: "", disabled: true, selected: true }, "Choose one"),
    GROUPS.map((g) => el("optgroup", { label: g.group }, g.places.map((p) => el("option", { value: `${p.lat},${p.lon}` }, p.name)))),
  );
  return el(
    "div",
    { class: "drop" },
    el("p", { class: "ask" }, "Press the sea where you want to drop it."),
    el("p", { class: "near" }, "Near a coast a bottle often washes ashore within weeks. Far out it can travel for years."),
    el("div", { class: "pick-list" }, el("label", { for: "drop-list" }, "Or choose a place"), list),
    coordinates(),
  );
}

function coordinates() {
  const fields = ["lat", "lon"].map((axis) => {
    const id = `drop-${axis}`;
    const error = el("p", { class: "field-error", id: `${id}-error`, hidden: true }, DEGREES_HELP[axis]);
    const input = el("input", {
      id,
      type: "text",
      autocomplete: "off",
      autocapitalize: "off",
      spellcheck: "false",
      placeholder: axis === "lat" ? "41.3 N" : "71.6 W",
    });
    const mark = (bad) => {
      error.hidden = !bad;
      if (bad) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", error.id);
      } else {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
      }
    };
    return { axis, input, mark, node: el("div", { class: "field" }, el("label", { for: id }, axis === "lat" ? "Latitude" : "Longitude"), input, error) };
  });
  const form = el(
    "form",
    {
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        const values = fields.map((f) => parseDegrees(f.input.value, f.axis));
        fields.forEach((f, i) => f.mark(values[i] === null));
        const bad = fields.find((f, i) => values[i] === null);
        if (bad) return bad.input.focus();
        choose(values[0], values[1]);
      },
    },
    fields.map((f) => f.node),
    el("button", { type: "submit" }, "Show this place"),
  );
  return el("details", { class: "coords" }, el("summary", {}, "Enter coordinates"), form);
}

// ---- after a press ----

/** A place from the list or from coordinates: the chart goes there, and it is the same as a press. */
function choose(lat, lon) {
  if (!s) return;
  app.keepClear(lat, lon, { zoom: Math.max(chart.view.zoom, PLACE_ZOOM) });
  place(lat, lon, { focus: true });
}

function onWater({ lat, lon, x, y }) {
  const me = s;
  if (!me || me.failed || me.sending) return;
  if (me.suggest) {
    const near = spots(chart, me.suggest.lat, me.suggest.lon).some(([sx, sy]) => Math.hypot(sx - x, sy - y) <= SUGGEST_REACH);
    if (near) return place(me.suggest.lat, me.suggest.lon);
  }
  place(lat, lon);
}

/** Makes the whole form, once a place has been pressed. The words have to be there. */
async function ensureForm(me) {
  await me.wordsReady;
  if (s !== me || me.failed || me.nodes) return;
  me.nodes = buildForm(me);
  panels.setContent(me.nodes.root);
  panels.body.scrollTop = 0;
}

function buildForm(me) {
  const what = el("span", { class: "what" });
  const water = el("p", { class: "water", role: "status" }, what, " ", el("span", { class: "again" }, "Press another place to try that one."));
  const tiles = GLASSES.map(([value, label]) =>
    el(
      "label",
      { class: "tile" },
      el("input", {
        type: "radio",
        name: "drop-glass",
        value,
        checked: value === glass,
        onchange: () => {
          glass = value;
          chart.invalidate();
        },
      }),
      el("span", { class: "tile-body" }, bottleIcon(value, { scale: 0.75 }), el("span", {}, label)),
    ),
  );
  const chosen = el("strong", { class: "chosen", "aria-live": "polite" }, me.name);
  const another = el(
    "button",
    {
      type: "button",
      class: "another",
      onclick: () => {
        me.name = pickName(me.words, new Set(bottles.list.map((b) => b.name)), Math.random, me.name);
        chosen.textContent = me.name;
      },
    },
    "Another name",
  );
  const alert = el("p", { class: "refusal", role: "alert", hidden: true });
  const go = el("button", { type: "button", class: "primary go", onclick: () => (me.mode === "use" ? place(me.suggest.lat, me.suggest.lon) : drop(me)) }, "Drop it here");
  const root = el(
    "div",
    { class: "drop form" },
    water,
    el("fieldset", { class: "glass" }, el("legend", {}, "Glass"), el("div", { class: "tiles" }, tiles)),
    el("div", { class: "name" }, el("span", { class: "label" }, "Name"), chosen, another),
    el("div", { class: "foot" }, alert, go),
  );
  return { root, what, alert, go, tiles: root.querySelectorAll("input[name=drop-glass]"), another };
}

function say(me, statement) {
  me.statement = statement;
  if (me.nodes) me.nodes.what.textContent = glue(statement(units));
}

/** The label and state of the button, from the mode: "drop", "use" (the place that works), "none" (nothing works), or while it is sent. */
function showButton(me) {
  const { go, tiles, another } = me.nodes;
  go.textContent = me.sending ? "Dropping it" : me.mode === "use" ? "Use that place" : "Drop it here";
  go.disabled = me.sending || me.mode === "none";
  for (const input of tiles) input.disabled = me.sending;
  another.disabled = me.sending;
}

function refuse(me, text) {
  me.nodes.alert.textContent = text ?? "";
  me.nodes.alert.hidden = !text;
}

async function place(lat, lon, { focus = false } = {}) {
  const me = s;
  if (!me || me.failed || me.sending) return;
  [lat, lon] = [fourDecimals(lat), fourDecimals(lon)];
  me.pick = { lat, lon };
  me.suggest = null;
  me.bad = false;
  me.arrow = null;
  me.mode = "drop";
  const seq = ++me.seq;
  me.controller?.abort();
  const controller = (me.controller = new AbortController());
  chart.quietNames(true);
  chart.invalidate();
  await ensureForm(me);
  if (s !== me || seq !== me.seq || !me.nodes) return;
  say(me, () => "Looking at the water there.");
  refuse(me, null);
  showButton(me);
  settle(me);
  if (focus) me.nodes.go.focus({ preventScroll: true });
  try {
    const answer = await (await api(`preview?lat=${lat}&lon=${lon}`, { signal: controller.signal })).json();
    if (s !== me || seq !== me.seq) return;
    const current = answer.current ?? null;
    const speed = current ? Math.hypot(current.u, current.v) : 0;
    me.arrow = speed >= STILL_MS ? { bearing: bearingOfCurrent(current.u, current.v), length: arrowLength(speed) } : null;
    say(me, (u) => waterSentence(current, u));
  } catch (error) {
    if (s !== me || seq !== me.seq) return;
    if (error.status === 422) {
      const suggest = error.body?.suggest ?? null;
      me.bad = true;
      me.suggest = suggest;
      me.mode = suggest ? "use" : "none";
      say(me, (u) => refusedSentence(error.message, [lat, lon], suggest, u));
      // the sentence is at the top of the form
      panels.body.scrollTop = 0;
      showButton(me);
      settle(me);
    } else say(me, (u) => waterSentence(null, u));
  }
  chart.invalidate();
}

/**
 * Moves the chart, when the panel has changed its size or the place is near an edge, so that the place is in the free
 * part, and closer when the place that works would be on top of the one that does not.
 */
function settle(me) {
  clearTimeout(me.timer);
  me.timer = setTimeout(() => {
    if (s !== me || !me.pick) return;
    const { pick, suggest } = me;
    if (!suggest) return app.keepClear(pick.lat, pick.lon);
    const [a, b] = [pick, suggest].map((p) => chart.toScreen(p.lat, p.lon));
    const closer = Math.log2(APART / Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), 0.1));
    const zoom = Math.max(chart.view.zoom, Math.min(chart.view.zoom + Math.max(closer, 0), APART_ZOOM));
    const clear = app.isClear(pick.lat, pick.lon) && app.isClear(suggest.lat, suggest.lon);
    if (!clear || zoom > chart.view.zoom + 0.05) app.fitPlaces([[pick.lat, pick.lon], [suggest.lat, suggest.lon]], zoom);
  }, 120);
}

units.onChange(() => {
  if (s?.statement) say(s, s.statement);
});

// ---- dropping ----

async function drop(me) {
  if (s !== me || !me.pick || me.sending) return;
  me.sending = true;
  refuse(me, null);
  showButton(me);
  const body = { lat: me.pick.lat, lon: me.pick.lon, glass, name: me.name };
  try {
    let id = null;
    // an answer that was lost may have come after a bottle that is in the sea now
    if (me.lost) id = findDropped((await app.loadSea())?.bottles ?? [], body);
    if (id === null) {
      const answer = await api("bottles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      id = (await answer.json()).id;
    }
    landed(body, id, s === me);
  } catch (error) {
    if (s !== me) return;
    me.sending = false;
    const silent = error.status === 0 || (error.status >= 500 && !error.body?.error);
    if (silent) me.lost = true;
    showButton(me);
    refuse(me, silent ? "That didn't work. Try again in a moment." : units.place(error.message));
  }
}

/** The bottle is in the sea: it falls in, the page remembers it, and its card opens. */
function landed(at, id, show) {
  app.yours.add(id, app.nowSeconds());
  if (show && !app.reduced) {
    landing = { lat: at.lat, lon: at.lon, glass: at.glass, id, t0: Date.now() };
    animate();
    sleep(FALL_MS).then(() => app.addYours(id));
  } else app.addYours(id);
  app.openBottle(id, { fresh: true, quick: { name: at.name, glass: at.glass, state: "sea" } });
}

app.provide({ openDrop });
