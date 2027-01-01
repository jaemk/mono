import { conditions, inShort, nextAsk, rain, snow, wavesFrom, windFrom } from "./conditions.js";
import { drawAnimals, reachOf } from "./draw.js";
import { aboutOf, sizeOf } from "./kinds.js";
import { PLACES } from "./places.js";
import { HEIGHT, KINDS, WIDTH, load } from "./sim.js";
import { CannotDraw, createWater } from "./water.js";

const $ = (id) => document.getElementById(id);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (lo, hi, x) => {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Which pool this is the page of. */
const key = document.body.dataset.place;
const place = PLACES[key];

const zone = { timeZone: place.zone };
const format = (options) => {
  const made = new Intl.DateTimeFormat("en-US", { ...zone, ...options });
  return (time) => made.format(time * 1000);
};
const hourAndMinute = format({ hour: "numeric", minute: "2-digit" });
/** "2:58 PM", kept on one line. */
const clockTime = (time) => hourAndMinute(time).replace(/\s/g, "\u00a0");
const longDate = format({ month: "long", day: "numeric" });
const shortDate = format({ month: "short", day: "numeric" });
const yearOf = format({ year: "numeric" });
const hourOf = format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const now = () => Date.now() / 1000;

const localTime = new Intl.DateTimeFormat("en-US", { day: "numeric", hour: "numeric", minute: "2-digit" });
const placeTime = format({ day: "numeric", hour: "numeric", minute: "2-digit" });
const named = new Intl.DateTimeFormat(place.speaks ?? "en-US", { ...zone, timeZoneName: "short" });
/** "3:19 AM HST", or without the zone when the visitor's clock shows the same. */
function clockWithZone(time) {
  if (localTime.format(time * 1000) === placeTime(time)) return clockTime(time);
  const { value } = named.formatToParts(time * 1000).find((part) => part.type === "timeZoneName");
  // Newer versions of Chrome call the winter time in England "GMT+0".
  return `${clockTime(time)}\u00a0${value === "GMT+0" ? "GMT" : value}`;
}

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const canvas = $("pool");
const picture = document.createElement("canvas");
const brush = picture.getContext("2d");

/** Seconds that the first run through the chapter takes. */
const OPENING = 4.5;
/** The most pixels to draw, so that a large screen stays smooth. */
const PIXELS = 2_600_000;
const CLOSEST = 3.5;
/** The same as in style.css: a phone upright, and on its side. */
const narrow = matchMedia(
  "(max-width: 40rem) and (orientation: portrait), (max-width: 40rem) and (min-height: 34.01rem)",
);
const low = matchMedia("(max-height: 34rem) and (orientation: landscape)");
/** Whether there is no room for the card and a panel at once. */
const small = () => narrow.matches || low.matches;

let sim;
let water;
let pool;
/** All that has happened up to now, also while looking at an earlier time. */
let events = [];
/** How many there were before those that repeat were left out. */
let heard = 0;
let animals = [];
/** What was measured, an hour at a time, and whether all there is of it is here. */
let readings = [];
/** The answer that `readings` is from. */
let inputs = "";
/** Whether the pool goes on from a checkpoint of the server, or from its first chapter. */
let based = false;
/** The times of the later checkpoints that the simulation has. */
const planned = new Set();
/** From when on this page is too old for the pool. */
let ends = Infinity;
let ready = false;
let behind = false;
let stopped = false;
let asking = 0;
/** What is shown: the time, how fast it goes, and whether it is the present. */
const show = { time: 0, speed: 1, live: true, paused: false, minute: -1, opening: true, skip: false };
/** The middle of what is on the screen, in millimeters. */
const view = { x: WIDTH / 2, y: HEIGHT / 2, zoom: 1, goal: 0 };
const lamp = { x: WIDTH / 2, y: HEIGHT / 2, toX: WIDTH / 2, toY: HEIGHT / 2 };
const opened = new Map();
let chosen = 0;
/** Whether the view goes after the chosen animal, until it is moved by hand. */
let follow = false;
/** Whether it is on its way there, and seconds since that was last looked at. */
let catching = false;
let looked = 0;
/** The ids that Next goes through, until the view is moved. */
let tour = [];
/** Whether an animal was ever chosen, which is what the hint is for. */
let met = false;
/** Whether to show the pool in the light of noon at any hour, and how far that has come, from 0 to 1. */
let daylight = false;
let brightened = 0;

// ---- the view

const scale = () => Math.max(innerWidth / WIDTH, innerHeight / HEIGHT) * view.zoom;
const toPool = (px, py) => [
  view.x + (px - innerWidth / 2) / scale(),
  view.y + (py - innerHeight / 2) / scale(),
];
const toScreen = (x, y) => [
  innerWidth / 2 + (x - view.x) * scale(),
  innerHeight / 2 + (y - view.y) * scale(),
];

/** The zoom at which the whole pool can be seen. At 1 it fills the screen. */
function farthest() {
  const [top, bottom] = free();
  const whole = Math.min(innerWidth / WIDTH, (bottom - top) / HEIGHT);
  return Math.min(1, whole / Math.max(innerWidth / WIDTH, innerHeight / HEIGHT));
}

function keepInside() {
  view.zoom = clamp(view.zoom, farthest(), CLOSEST);
  const s = scale();
  const [w, h] = [innerWidth / s / 2, innerHeight / s / 2];
  // As far as it takes to see each edge between what covers the screen there.
  const within = (at, lo, hi) => (lo >= hi ? (lo + hi) / 2 : clamp(at, lo, hi));
  const [left, right] = sides();
  view.x = within(view.x, w - left / s, WIDTH - w + (innerWidth - right) / s);
  const [top, bottom] = free();
  view.y = within(view.y, h - top / s, HEIGHT - h + (innerHeight - bottom) / s);
  for (const button of $("zoom").querySelectorAll("[data-zoom]")) {
    const closer = Number(button.dataset.zoom) > 1;
    button.disabled = closer ? view.zoom >= CLOSEST - 0.01 : view.zoom <= farthest() + 0.005;
  }
}

/** From where to where down the screen the pool is not covered. */
function free() {
  // The title and the card are beside the pool on a wide screen, over and under it on a phone.
  const box = (node) => node.getBoundingClientRect();
  const foot = box(document.querySelector("footer")).top;
  if (!narrow.matches) return [0, foot];
  return [box(document.querySelector("header")).bottom, chosen ? box($("card")).top : foot];
}

/** From where to where across the screen the pool is not covered while an animal is chosen. */
function sides() {
  if (narrow.matches || !chosen) return [0, innerWidth];
  const card = $("card").getBoundingClientRect();
  if (low.matches) return [document.querySelector("header").getBoundingClientRect().right, card.left];
  return [card.right, innerWidth];
}

/** Puts a height of the pool, and a place across it, in the middle of what can be seen. */
function lookAt(y, x = null) {
  const [left, right] = sides();
  if (x !== null) view.x = x + (innerWidth / 2 - (left + right) / 2) / scale();
  const [top, bottom] = free();
  view.y = y + (innerHeight / 2 - (top + bottom) / 2) / scale();
  keepInside();
}

/** Brings the chosen animal back when it went off the screen or under a box. */
function keepInSight(passed) {
  const animal = follow && chosen && !view.goal && animals.find((a) => a.id === chosen);
  if (!animal) return void (catching = false);
  const [left, right] = sides();
  const [x, y] = toScreen(animal.x, animal.y);
  if (!catching) {
    looked += passed;
    if (looked < 0.5) return;
    looked = 0;
    // Beside the zoom buttons there is a strip where it could be seen, but only just.
    catching = isCovered(animal) || x < left + 24 || x > right - 24;
    if (!catching) return;
  }
  const [top, bottom] = free();
  const off = (at, lo, hi) => {
    const edge = Math.min(80, (hi - lo) / 4);
    return at - clamp(at, lo + edge, hi - edge);
  };
  const ease = calm.matches ? 1 : 1 - Math.exp(-passed * 4);
  const before = [view.x, view.y];
  view.x += (off(x, left, right) * ease) / scale();
  view.y += (off(y, top, bottom) * ease) / scale();
  keepInside();
  // There, or as near as the edge of the pool lets it.
  if (Math.hypot(view.x - before[0], view.y - before[1]) * scale() < 0.2) catching = false;
}

/** What the buttons and keys do: gets there within a moment. */
function zoomBy(by) {
  view.goal = clamp((view.goal || view.zoom) * by, farthest(), CLOSEST);
}

function zoomOn(passed) {
  if (!view.goal) return;
  const rest = view.goal / view.zoom;
  const by = calm.matches || Math.abs(rest - 1) < 0.004 ? rest : rest ** (1 - Math.exp(-passed * 11));
  const goal = by === rest ? 0 : view.goal;
  // Around the chosen animal, or else the middle.
  const animal = chosen && animals.find((a) => a.id === chosen);
  const [top, bottom] = free();
  zoomAt(...(animal ? toScreen(animal.x, animal.y) : [innerWidth / 2, (top + bottom) / 2]), by);
  view.goal = goal;
}

function zoomAt(px, py, by) {
  view.goal = 0;
  tour = [];
  const [x, y] = toPool(px, py);
  view.zoom = clamp(view.zoom * by, farthest(), CLOSEST);
  view.x = x - (px - innerWidth / 2) / scale();
  view.y = y - (py - innerHeight / 2) / scale();
  keepInside();
}

function resize() {
  const ratio = Math.min(
    devicePixelRatio,
    2,
    Math.sqrt(PIXELS / Math.max(1, innerWidth * innerHeight)),
  );
  for (const c of [canvas, picture]) {
    c.width = Math.round(innerWidth * ratio);
    c.height = Math.round(innerHeight * ratio);
  }
  keepInside();
}

// ---- light

function light(time) {
  const sun = sim.sun(time);
  const day = smooth(-9, 10, sun);
  const cloud = sim.cloud(time);
  const direct = smooth(-1, 14, sun) * (1 - 0.88 * cloud);
  const warm = smooth(2, 22, sun);
  const moon = sim.moonLit(time) * smooth(0, 25, sim.moon(time)) * (1 - smooth(-10, -3, sun)) * (1 - 0.8 * cloud);
  // The top of the screen is south, as in the view of the sky, so east is left. From nearly
  // overhead there is less and less of a side it comes from, or shadows would swing around.
  const from = (azimuth, altitude) => {
    const [turn, up] = [azimuth, altitude].map((degrees) => (degrees * Math.PI) / 180);
    const aside = 0.8 * Math.min(1, Math.cos(up) / 0.2);
    return [-aside * Math.sin(turn), aside * Math.cos(turn)];
  };
  const day_ = from(sim.sunAzimuth(time), sun);
  const night_ = moon > 0 ? from(sim.moonAzimuth(time), sim.moon(time)) : from(150, 0);
  return {
    sun: [
      mix(night_[0], day_[0], direct),
      mix(night_[1], day_[1], direct),
      0.3 + Math.max(0, Math.sin((sun * Math.PI) / 180)),
    ],
    sunlight: [
      mix(1.15, 1.18, warm) * direct + 0.15 * moon,
      mix(0.62, 1.08, warm) * direct + 0.19 * moon,
      mix(0.34, 0.94, warm) * direct + 0.27 * moon,
    ],
    // Real nights are darker, but then only what is under the lamp could be seen.
    skylight: [mix(0.1, 0.42 + 0.06 * cloud, day), mix(0.135, 0.5, day), mix(0.19, 0.58 - 0.04 * cloud, day)],
    lamp: 1 - smooth(-8, -2, sun),
  };
}

const NOON = {
  sun: [-0.35, -0.6, 0.75],
  sunlight: [1.18, 1.08, 0.94],
  skylight: [0.42, 0.5, 0.58],
};

// ---- a frame

let last = 0;
/** The minute whose algae are on the rock. */
let painted = -1;
/** From 0 to 1 while the light and the tide of the opening become the real ones. */
let settled = 0;
const loaded = performance.now();

function frame(at) {
  requestAnimationFrame(frame);
  const passed = Math.min(0.1, (at - last) / 1000);
  last = at;
  if (!ready || stopped) return;
  const present = now();
  if (show.live && !show.opening && present >= pool.end) begin(present);

  if (show.opening) {
    // The chapter so far, in the light of noon: days and nights at this speed would flicker.
    const steps = Math.ceil((((present - pool.start) / 60) * passed) / OPENING);
    const goal = minuteOf(present);
    // In parts also when nothing moves, so that the page can say how far it is.
    const quick = calm.matches || show.skip;
    const most = show.minute < 0 ? Math.min(2000, -show.minute) : Math.max(steps, quick ? 2000 : 40);
    show.minute = sim.go(goal, most);
    // Still on the way there from a checkpoint before the chapter.
    if (show.minute < 0) return;
    show.time = pool.start + show.minute * 60;
    showStory(show.minute / goal);
    if (show.minute >= goal) {
      show.opening = false;
      endStory();
      refreshLog();
    } else if (quick) return;
  } else {
    if (show.live) show.time = present;
    else {
      if (!show.paused) show.time += passed * show.speed;
      if (show.time >= present) goLive();
    }
    const goal = minuteOf(show.time);
    if (goal !== show.minute) {
      show.minute = sim.go(goal);
      refreshLog();
    }
  }
  if (show.minute !== painted) {
    painted = show.minute;
    water.setFilm(sim.film());
  }

  zoomOn(passed);
  const live = show.speed === 1 && !show.opening;
  const part = show.opening ? 1 : clamp((show.time - pool.start) / 60 - (show.minute - 1), 0, 1);
  animals = sim.animals(part, live);
  keepInSight(passed);
  paint(at, passed, part, live);
  showTime();
  showMark();
}

/** Where a time is on the way from one minute to the next, it shows the next. */
function minuteOf(time) {
  return clamp(Math.floor((time - pool.start) / 60) + 1, 1, (pool.end - pool.start) / 60);
}

function paint(at, passed, part, live) {
  const seconds = calm.matches ? 0 : ((at - loaded) / 1000) % 3600;
  const [rains, snows] = [rain, snow].map((of) =>
    show.opening ? 0 : of(readings, show.time) * smooth(0, 1, settled),
  );
  // The top of the screen is south, so east is left.
  const from = (wavesFrom(readings, show.time, place) * Math.PI) / 180;
  const way = [Math.sin(from), -Math.cos(from)];
  if (!show.opening) settled = Math.min(1, settled + passed / 1.8);
  const real = smooth(0, 1, settled);
  const tide = show.opening ? 0 : sim.sea(show.time);
  const sea = Math.max(0, tide) * real;
  const swell = sim.swell(show.time);
  const flood = smooth(0, 120, sea);
  const lights = light(show.time);
  const change = calm.matches ? 1 : passed / 0.6;
  brightened = clamp(brightened + (daylight ? change : -change), 0, 1);
  /** How much of the light is that of the time shown. */
  const own = real * (1 - smooth(0, 1, brightened));
  if (own < 1) {
    lights.lamp *= own;
    for (const name of ["sun", "sunlight", "skylight"])
      lights[name] = lights[name].map((value, i) => mix(NOON[name][i], value, own));
  }
  const s = scale();
  const [left, top] = toPool(0, 0);
  const span = [innerWidth / s, innerHeight / s];

  const scene = {
    place: key,
    time: seconds,
    surge: 0.07 + flood * (0.45 + 0.55 * swell),
    level: sea,
    waves: flood * swell,
    way,
    lamp: lights.lamp,
    inView: (x, y, r) =>
      x > left - r && y > top - r && x < left + span[0] + r && y < top + span[1] + r,
    openness(id, to) {
      const was = opened.get(id) ?? to;
      const is = live ? was + clamp(to - was, -passed * 0.5, passed * 0.3) : to;
      opened.set(id, is);
      return is;
    },
  };
  const k = (s * picture.width) / innerWidth;
  brush.setTransform(1, 0, 0, 1, 0, 0);
  brush.clearRect(0, 0, picture.width, picture.height);
  brush.setTransform(k, 0, 0, k, -left * k, -top * k);
  drawAnimals(brush, animals, scene);

  const ease = 1 - Math.exp(-passed * 9);
  lamp.x += (lamp.toX - lamp.x) * ease;
  lamp.y += (lamp.toY - lamp.y) * ease;

  // A gull goes over in five seconds, or in the minute it takes when sped up.
  let gull = [0, 0, 0, 0];
  if (!show.opening && sim.gull() === show.minute) {
    const way = live ? (part * 60) / 5 : part;
    if (way < 1) gull = [mix(-700, 1900, way), mix(150, 700, way), 0.21, 1];
  }
  let wetline = sea;
  if (!show.opening)
    for (let ago = 1800; ago <= 7200; ago += 1800)
      wetline = Math.max(wetline, Math.min(200, sim.sea(show.time - ago)));

  water.draw(picture, {
    corner: [left, top],
    span,
    time: seconds,
    level: sea,
    wetline,
    swell,
    waves: flood * swell,
    way,
    rain: rains,
    // Drops in the air that do not move would only be in the way.
    falling: calm.matches ? 0 : rains,
    snowing: calm.matches ? 0 : snows,
    calm: 0.16 + 0.2 * swell * (1 - flood) + flood * (0.5 + 0.5 * swell),
    sun: lights.sun,
    sunlight: lights.sunlight,
    skylight: lights.skylight,
    lamp: [lamp.x, lamp.y, 185, lights.lamp * 1.5],
    gull,
    clear: place.clear,
    zoomed: view.zoom < 1 || left < -1 || left + span[0] > WIDTH + 1 ? 1 : 0,
  });
}

// ---- the chapter so far, on opening the page

function showStory(done) {
  $("story-date").textContent = longDate(show.time);
  $("story").querySelector("progress").value = done;
}

function endStory() {
  $("story").hidden = true;
  $("sky").hidden = $("zoom").hidden = $("meet").hidden = false;
  if (document.activeElement === $("skip")) canvas.focus();
  keepInside();
}

// ---- the sky

const HORIZON = -0.83;

/** Where something is in the picture of the sky, which looks south. */
function inSky(azimuth, altitude) {
  if (!place.overhead) return [((azimuth - 45) / 270) * 300, 52 - (altitude / 75) * 46];
  // There it can go by in the north too, so across is how far it is on its way over the top.
  const [turn, up] = [azimuth, altitude].map((degrees) => (degrees * Math.PI) / 180);
  const over = (Math.atan2(Math.sin(up), Math.cos(up) * Math.sin(turn)) * 180) / Math.PI;
  return [(((over < -90 ? over + 360 : over) + 45) / 270) * 300, 52 - (altitude / 90) * 46];
}

/** When the sun next rises or sets. */
function sunCrossing(time) {
  const up = sim.sun(time) > HORIZON;
  let t = time;
  while (sim.sun(t) > HORIZON === up) t += 60;
  return t;
}

function showSky(time) {
  const [hours, minutes] = hourOf(time).split(":").map(Number);
  const midnight = time - (hours * 60 + minutes) * 60;
  const way = [];
  for (let t = midnight; t < midnight + 86_400; t += 900)
    if (sim.sun(t) > -4) way.push(inSky(sim.sunAzimuth(t), sim.sun(t)).map((n) => n.toFixed(1)).join());
  const sky = $("sky");
  sky.querySelector(".way").setAttribute("d", `M${way.join("L")}`);

  const put = (node, azimuth, altitude) => {
    const [x, y] = inSky(azimuth, altitude);
    node.style.display = altitude > -9 && x > -6 && x < 306 ? "" : "none";
    node.setAttribute("transform", `translate(${x},${y})`);
  };
  const sun = sim.sun(time);
  put(sky.querySelector(".sun"), sim.sunAzimuth(time), sun);
  const moon = sky.querySelector(".moon");
  put(moon, sim.moonAzimuth(time), sim.moon(time));
  // The lit side of the moon: the right one while it grows.
  const lit = sim.moonLit(time);
  const side = sim.moonLit(time + 3600) > lit ? 1 : 0;
  const bulge = 6 * Math.abs(1 - 2 * lit);
  moon
    .querySelector("path")
    .setAttribute("d", `M0,-6A6,6 0 0 ${side} 0,6A${bulge},6 0 0 ${lit > 0.5 ? side : 1 - side} 0,-6Z`);

  const share = smooth(-10, 8, sun) * 100;
  const cloud = sim.cloud(time);
  sky.querySelector(".air").style.fill = `color-mix(in oklab, #8f999c ${cloud * mix(35, 80, share / 100)}%, color-mix(in oklab, var(--shoal) ${share}%, #1d3040))`;
  for (const node of sky.querySelectorAll(".sun, .moon")) node.style.opacity = 1 - 0.65 * cloud;
  $("sun").textContent = `The sun ${sun > HORIZON ? "sets" : "rises"} at ${clockTime(sunCrossing(time))}.`;
}

// ---- words

let statusMinute = -1;
/** Whether the slider of the time is being dragged. */
let held = false;

function showTime() {
  const minutes = (show.time - pool.start) / 60;
  const share = (minutes / ((pool.end - pool.start) / 60)) * 100;
  $("head").style.left = `${share}%`;
  const label = `${narrow.matches ? shortDate(show.time) : longDate(show.time)}, ${clockWithZone(show.time)}`;
  if ($("when").textContent !== label) $("when").textContent = label;
  if (show.minute === statusMinute || show.opening) return;
  statusMinute = show.minute;
  if (!held) $("time").value = minutes;
  $("time").setAttribute("aria-valuetext", label);
  $("status").textContent = status(show.time);
  showConditions();
  $("hint").textContent = hint(show.time);
  showSky(show.time);
  $("later").style.left = `${((now() - pool.start) / (pool.end - pool.start)) * 100}%`;
  if (chosen) showCard();
}

/** When the sea next crosses the rim. In a storm it can stay on one side of it for days. */
function crossing(time) {
  const over = sim.sea(time) > 0;
  for (let t = time; t < time + 2 * 86_400; t += 60) if (sim.sea(t) > 0 !== over) return t;
  return 0;
}

function status(time) {
  const sea = sim.sea(time);
  const rising = sim.sea(time + 60) > sea;
  const turns = crossing(time);
  if (!turns) return sea > 0 ? "The pool is staying underwater for now." : "The tide is staying out for now.";
  const when = turns - time > 20 * 3600 ? `${clockTime(turns)} on ${longDate(turns)}` : clockTime(turns);
  if (sea <= 0) return `The tide is out until ${when}.`;
  if (rising)
    return `The tide is coming in. High tide is at ${clockTime(sim.nextTide(time, true))}.`;
  return `The tide is going out. The pool will be cut off at ${when}.`;
}

function showConditions() {
  const short = inShort(readings, show.time, place);
  $("weather").textContent = short;
  $("weather").hidden = !readings.length;
  if (!short && readings.length) $("weather").textContent = "No readings yet";
  if ($("conditions").hidden) return;
  $("conditions-when").textContent = show.live ? "Now" : `${longDate(show.time)}, ${clockTime(show.time)}`;
  const items = conditions(readings, show.time, place).flatMap(({ name, words, at, source: who }) => {
    const [term, value, source] = ["dt", "dd", "dd"].map((tag) => document.createElement(tag));
    term.textContent = name;
    value.textContent = words;
    const from = { Wind: windFrom, Waves: wavesFrom }[name];
    if (from && words.includes(" from ")) term.append(arrow(from(readings, show.time, place)));
    source.className = "source";
    source.textContent = `${who}, ${at < show.time - 43_200 ? `${shortDate(at)}, ` : ""}${clockTime(at)}`;
    return [term, value, source];
  });
  $("conditions").querySelector("dl").replaceChildren(...items);
  $("conditions-none").hidden = items.length > 0;
  $("conditions-none").textContent = readings.length
    ? `The readings start on ${longDate(readings[0].from)} at ${clockTime(readings[0].from)}. The weather before that is made up, but the tide, sun, and moon are accurate.`
    : "";
}

/** Points the way the wind blows over the pool, or the waves run. North is down, so one from the north points up. */
function arrow(from) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 18 18");
  svg.setAttribute("class", "way");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = `<path d="M9,16V2M4,7L9,2L14,7" transform="rotate(${Math.round(from)} 9 9)" />`;
  return svg;
}

/** What to do here, until it has been done. */
function hint(time) {
  if (met) return "";
  const mouse = matchMedia("(hover: hover)").matches;
  const meet = `${mouse ? "Click" : "Tap"} an animal to see what it's doing.`;
  if (daylight || sim.sun(time) > -4) return meet;
  return `${meet} It's dark ${place.at}, so a lamp follows your ${mouse ? "pointer" : "finger"}. Press the sun button for daylight.`;
}

function refreshLog() {
  if (show.minute >= minuteOf(now())) {
    // What happens in the minute under way is not over yet.
    const past = sim.log().filter(happened);
    if (past.length !== heard) {
      heard = past.length;
      events = past
        .filter((event, i) => !isRepeat(event, past.slice(Math.max(0, i - 8), i)))
        .map((event) => ({ ...event, time: pool.start + event.minute * 60 }));
      listEvents();
    }
  }
  const news = events.findLast((event) => event.weight > 0 && happened(event));
  $("news").hidden = !news;
  if (news) {
    $("news").querySelector("time").textContent = ago(news.time);
    $("news").querySelector("span").textContent = news.text;
  }
  latestNews = news;
  for (const item of document.querySelectorAll("#log li[data-minute]"))
    item.classList.toggle("ahead", Number(item.dataset.minute) >= show.minute);
}

/** The event under the title. */
let latestNews;

/** Whether the same was said a few minutes before: two crabs can chase each other for a while. */
const isRepeat = (event, before) =>
  before.some((e) => e.text === event.text && event.minute - e.minute <= 10);

/** Whether an event is over at the time shown. */
const happened = (event) => event.minute < show.minute;

function ago(time) {
  return shortDate(time) === shortDate(show.time) ? clockTime(time) : shortDate(time);
}

/** What an animal did, under a heading that already says who it is. */
function withoutName(text, name) {
  if (!text.startsWith(`${name} `)) return text;
  const rest = text.slice(name.length + 1);
  return rest[0].toUpperCase() + rest.slice(1);
}

function eventItem(event, label, name = "") {
  const item = document.createElement("li");
  item.dataset.minute = event.minute;
  item.classList.toggle("big", event.weight === 2);
  const button = document.createElement("button");
  const when = document.createElement("time");
  when.dateTime = new Date(event.time * 1000).toISOString();
  when.textContent = label;
  const text = document.createElement("span");
  text.textContent = name ? withoutName(event.text, name) : event.text;
  button.append(when, text);
  button.addEventListener("click", () => watch(event));
  item.append(button);
  return item;
}

function listEvents() {
  const list = $("log").querySelector("ol");
  list.replaceChildren();
  let day = "";
  for (const event of events.filter((e) => e.weight > 0).reverse()) {
    if (longDate(event.time) !== day) {
      day = longDate(event.time);
      const heading = document.createElement("h3");
      heading.textContent = day;
      const item = document.createElement("li");
      item.append(heading);
      list.append(item);
    }
    list.append(eventItem(event, clockTime(event.time)));
  }
  const whole = (pool.end - pool.start) / 60;
  $("marks").replaceChildren(
    ...events
      .filter((event) => event.weight === 2)
      .map((event) => {
        const dot = document.createElement("i");
        dot.style.left = `${(event.minute / whole) * 100}%`;
        return dot;
      }),
  );
}

// ---- one animal

/** What Next goes through, the liveliest first. */
const TOUR = [
  "oystercatcher",
  "turnstone",
  "octopus",
  "moray",
  "lobster",
  "horseshoe",
  "sandpiper",
  "crab",
  "shorecrab",
  "striped",
  "aama",
  "hermit",
  "fish",
  "lumpfish",
  "sculpin",
  "blenny",
  "tang",
  "gunnel",
  "shanny",
  "goby",
  "sucker",
  "star",
  "bloodstar",
  "cushion",
  "ochre",
  "brittle",
  "cucumber",
  "slug",
  "opal",
  "rose",
  "green",
  "dahlia",
  "snakelocks",
  "beadlet",
  "urchin",
  "greenurchin",
  "helmet",
  "borer",
  "coral",
  "whelk",
  "dogwhelk",
  "drupe",
  "cowrie",
  "limpet",
  "opihi",
  "chiton",
  "periwinkle",
  "smooth",
  "topshell",
  "turban",
  "nerite",
  "anemone",
  "cluster",
  "shrimp",
  "crumb",
  "mussel",
  "barnacle",
  "kelp",
  "coralweed",
  "fork",
  "moss",
  "weed",
  "grass",
  "limu",
  "husk",
  "shell",
];
/** Of these there are many, and one is as good as another. */
const ALIKE = [
  "mussel",
  "barnacle",
  "cluster",
  "crumb",
  "kelp",
  "coralweed",
  "fork",
  "moss",
  "weed",
  "grass",
  "limu",
  "coral",
  "borer",
  "nerite",
  "shell",
  "husk",
  "shrimp",
];

/** What is large, and lies over or under the rest. */
const COVER = ["weed", "grass", "limu", "coral", "kelp", "moss", "crumb", "coralweed", "fork"];

/** Whether an animal is off the screen or under a box. */
const isCovered = (animal) =>
  document.elementFromPoint(...toScreen(animal.x, animal.y)) !== canvas;

/** All that is on the screen and not under a box. */
function onScreen() {
  const seen = animals.filter((a) => !isCovered(a));
  return TOUR.flatMap((kind) => {
    const all = seen.filter((a) => a.kind === kind).sort((a, b) => a.x - b.x);
    return ALIKE.includes(kind) ? all.slice(0, 1) : all;
  }).map((a) => a.id);
}

function step(by) {
  if (!tour.length) tour = onScreen();
  // Those that left or got eaten meanwhile are passed over.
  const here = new Set(animals.map((a) => a.id));
  tour = tour.filter((id) => here.has(id) || id === chosen);
  if (!tour.length) return;
  const at = tour.indexOf(chosen);
  const list = tour;
  choose(list[at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length]);
  tour = list;
  showPlace();
  const animal = animals.find((a) => a.id === chosen);
  if (!animal) return;
  [lamp.toX, lamp.toY] = [animal.x, animal.y];
  if (isCovered(animal)) {
    // The card came up over it, or it walked off.
    lookAt(animal.y, animal.x);
  }
}

function showPlace() {
  const at = tour.indexOf(chosen);
  $("tour-place").textContent = at < 0 ? "" : `${at + 1} of ${tour.length}`;
}

function choose(id) {
  if (!id && $("card").contains(document.activeElement)) focusOn($("meet"));
  if (id && small()) closePanels();
  chosen = id;
  follow = Boolean(id);
  catching = false;
  tour = [];
  showPlace();
  $("card").hidden = !id;
  $("mark").hidden = !id;
  if (!id) return keepInside();
  met = true;
  $("hint").textContent = "";
  showCard();
  // On a phone the card can come up over the very animal it is about.
  const animal = animals.find((a) => a.id === chosen);
  if (animal && toScreen(animal.x, animal.y + reachOf(animal))[1] > free()[1]) lookAt(animal.y);
}

/** Which story the card has. */
let cardStory = "";

function showCard() {
  const about = sim.about(chosen);
  // One that is not there at this time is still in the log.
  const its = about ? [] : events.filter((e) => e.who === chosen || e.other === chosen);
  if (!about && !its.length) return choose(0);
  const { name: called, kind, is } = about ?? (its[0].who === chosen ? its[0].whoIs : its[0].otherIs);
  const name = called ? `${called} the ${kind}` : kind[0].toUpperCase() + kind.slice(1);
  $("card").querySelector("h2").textContent = name;
  $("mark").querySelector("span").textContent = called || kind;
  $("card-kind").textContent = aboutOf(KINDS[is], key);
  if (about) {
    $("card-now").textContent = about.doing;
    $("card-facts").textContent = `${sizeOf(about.size)}. Here since ${since(about.came)}. ${about.shell}`;
  } else {
    $("card-now").textContent = its.some(happened) ? "No longer in the pool" : "Not here yet";
    $("card-facts").textContent = "";
  }
  const story = events.filter((e) => (e.who === chosen || e.other === chosen) && happened(e));
  // Only when there is something new, as a button that is replaced under a finger does nothing.
  const told = `${chosen} ${name} ${story.length} ${story.at(-1)?.minute}`;
  if (told === cardStory) return;
  cardStory = told;
  $("card")
    .querySelector("ol")
    .replaceChildren(
      ...story
        .slice(-12)
        .reverse()
        .map((e) => eventItem(e, `${shortDate(e.time)}, ${clockTime(e.time)}`, name)),
    );
}

/** When an animal came. It can have been there for years. */
function since(came) {
  if (!came) return "the pool began";
  const year = yearOf(came);
  return year === yearOf(show.time) ? shortDate(came) : `${shortDate(came)}, ${year}`;
}

function showMark() {
  if (!chosen) return;
  const animal = animals.find((a) => a.id === chosen);
  $("mark").style.visibility = animal ? "" : "hidden";
  if (!animal) return;
  const r = (reachOf(animal) + 7) * scale();
  const [x, y] = toScreen(animal.x, animal.y);
  $("mark").style.width = $("mark").style.height = `${2 * r}px`;
  $("mark").style.transform = `translate(${x - r}px, ${y - r}px)`;
}

function animalAt(px, py) {
  const [x, y] = toPool(px, py);
  // At least the size of a fingertip.
  const least = 16 / scale();
  let best = null;
  for (const animal of animals) {
    const reach = Math.max(least, reachOf(animal));
    const far = Math.hypot(animal.x - x, animal.y - y);
    if (far > reach) continue;
    // Something small on top of something large is what was meant.
    const score = far / reach + reach / 100 + (COVER.includes(animal.kind) ? 5 : 0);
    if (!best || score < best.score) best = { animal, score };
  }
  return best?.animal;
}

// ---- time

function goTo(time, speed, paused = false) {
  show.time = clamp(time, pool.start, now());
  show.live = false;
  show.paused = paused;
  show.speed = speed;
  showReplay();
}

function goLive() {
  show.live = true;
  show.paused = false;
  show.speed = 1;
  show.time = now();
  // Puts the slider back too, when it was dragged past now.
  statusMinute = -1;
  showReplay();
}

/** What the slider does. It goes on from there as fast as before. */
function seek(time) {
  if (time >= now() - 60) goLive();
  else goTo(time, show.live ? 60 : show.speed, show.paused);
}

function pause() {
  show.paused = !show.paused;
  showReplay();
}

function showReplay() {
  $("replay").hidden = show.live;
  $("play").hidden = !show.live;
  $("pause").textContent = show.paused ? "Resume" : "Pause";
  for (const button of $("replay").querySelectorAll("[data-speed]"))
    button.setAttribute("aria-pressed", String(Number(button.dataset.speed) === show.speed));
}

/** Goes back to just before something happened, and looks at it. */
function watch(event) {
  goTo(event.time - 5 * 60, 60);
  // Also for what happened to no animal in particular.
  if (small()) closePanels();
  choose(event.who || event.other);
  view.goal = 0;
  view.zoom = Math.max(view.zoom, narrow.matches ? 2 : 1.6);
  lookAt(event.y, event.x);
  lamp.toX = event.x;
  lamp.toY = event.y;
}

/** The panels, of which one is open at a time, and the button of each. */
const PANELS = { log: "open-log", conditions: "weather", about: "open-about" };

/** Opens or closes a panel, and takes the focus along, so that the keyboard is not lost. */
function toggle(name, open) {
  const [panel, opener] = [$(name), $(PANELS[name])];
  if (open) {
    closePanels();
    if (chosen && small()) choose(0);
  }
  const inside = panel.contains(document.activeElement);
  panel.hidden = !open;
  opener.setAttribute("aria-expanded", String(open));
  if (open) {
    panel.querySelector(".close").focus();
    panel.scrollTop = 0;
    if (name === "conditions") showConditions();
  } else if (inside) focusOn(opener);
}

/** Gives a button the focus, or when its box is collapsed, the one that brings it back. */
function focusOn(button) {
  const shown = button.getClientRects().length > 0;
  (shown ? button : button.closest("header, footer").querySelector(".fold")).focus();
}

/** The boxes that can be collapsed, and what the button of each says. */
const FOLDS = { header: ["Weather and news", "M5,15L12,8L19,15"], footer: ["Timeline", "M5,9L12,16L19,9"] };

/** Gives a box the button that collapses it, and leaves it the way it was on the last visit. */
function foldable(name, [label, arrow]) {
  const box = document.querySelector(name);
  const button = document.createElement("button");
  button.className = "fold";
  button.setAttribute("aria-label", label);
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${arrow}" /></svg>`;
  const fold = (folded) => {
    box.classList.toggle("folded", folded);
    button.setAttribute("aria-expanded", String(!folded));
    button.title = folded ? "Expand" : "Collapse";
  };
  fold(remembered(name) === "folded");
  button.addEventListener("click", () => {
    const folded = !box.classList.contains("folded");
    fold(folded);
    remembered(name, folded ? "folded" : "whole");
  });
  box.append(button);
}

function closePanels() {
  for (const name in PANELS) if (!$(name).hidden) toggle(name, false);
}

/** Shows the pool in the light of noon, or in its own. */
function setDaylight(on) {
  daylight = on;
  $("daylight").setAttribute("aria-pressed", String(on));
  // The hint is about it.
  statusMinute = -1;
}

/** What the browser remembers of the last visit, or only in this tab, if it lets a page do that. */
function remembered(name, value, where = "localStorage") {
  try {
    if (value !== undefined) window[where].setItem(`tidepool-${name}`, value);
    return window[where].getItem(`tidepool-${name}`);
  } catch {
    return null;
  }
}

/** The event whose dot is at a place on the slider. */
function dotAt(px) {
  const box = $("tide").getBoundingClientRect();
  const whole = (pool.end - pool.start) / 60;
  const far = (event) => Math.abs(box.left + (event.minute / whole) * box.width - px);
  const near = events.filter((event) => event.weight === 2 && far(event) <= 5);
  return near.sort((a, b) => far(a) - far(b))[0];
}

/** Says what the pointer is at on the slider. */
function peek(px) {
  const box = $("tide").getBoundingClientRect();
  const event = dotAt(px);
  const time = event?.time ?? pool.start + ((px - box.left) / box.width) * (pool.end - pool.start);
  const node = $("peek");
  node.textContent = `${longDate(time)}, ${clockTime(time)}${event ? `. ${event.text}` : ""}`;
  node.hidden = false;
  const wide = node.offsetWidth;
  node.style.left = `${clamp(px - box.left - wide / 2, 0, box.width - wide)}px`;
}

function drawTide() {
  const svg = $("tide").querySelector("svg");
  const minutes = (pool.end - pool.start) / 60;
  const points = [];
  let [low, high] = [Infinity, -Infinity];
  for (let minute = 0; minute <= minutes; minute += 15) {
    const sea = sim.sea(pool.start + minute * 60);
    points.push([minute, sea]);
    low = Math.min(low, sea);
    high = Math.max(high, sea);
  }
  const y = (sea) => ((high + 60 - sea) / (high - low + 100)) * 100;
  const line = points.map(([minute, sea]) => `${minute},${y(sea).toFixed(2)}`).join("L");
  svg.setAttribute("viewBox", `0 0 ${minutes} 100`);
  svg.querySelector(".line").setAttribute("d", `M${line}`);
  svg.querySelector(".water").setAttribute("d", `M0,100L${line}L${minutes},100Z`);
  const rim = svg.querySelector(".rim");
  for (const [name, value] of Object.entries({ x1: 0, x2: minutes, y1: y(0), y2: y(0) }))
    rim.setAttribute(name, value);
  $("time").max = Math.floor(minutes);

  // Dates, and the moon that makes the tides large and small.
  const labels = [];
  const put = (minute, node) => {
    node.style.left = `${(minute / minutes) * 100}%`;
    labels.push(node);
  };
  const every = innerWidth < 640 ? 5 : 3;
  for (let day = 2; day < minutes / 1440 - 1; day += every) {
    const span = document.createElement("span");
    span.textContent = shortDate(pool.start + day * 86_400);
    put(day * 1440, span);
  }
  const lit = (hour) => sim.moonLit(pool.start + hour * 3600);
  for (let hour = 24; hour < minutes / 60 - 24; hour++) {
    const [a, b, c] = [lit(hour - 1), lit(hour), lit(hour + 1)];
    const phase =
      b > 0.9 && b >= a && b > c ? "full" : a < 0.5 && b >= 0.5 ? "waxing" : a > 0.5 && b <= 0.5 ? "waning" : "";
    if (!phase) continue;
    const span = document.createElement("span");
    span.className = `moon ${phase}`;
    put(hour * 60, span);
  }
  // A moon goes before a date it would cover.
  const moons = labels.filter((label) => label.className);
  const near = (a, b) =>
    (Math.abs(parseFloat(a.style.left) - parseFloat(b.style.left)) / 100) * innerWidth < 34;
  $("dates").replaceChildren(
    ...labels.filter((label) => label.className || !moons.some((moon) => near(moon, label))),
  );
}

// ---- what the pool goes by: its checkpoints, the rules for the animals, and what was measured

/** Asks the api. Null when there is none, as the page also works on its own. */
async function get(path) {
  // Something that was broken is not taken from the browser's cache again.
  const cache = behind ? "reload" : "default";
  const response = await fetch(`api/${path}`, { cache, signal: AbortSignal.timeout(8000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`api/${path}: ${response.status}`);
  return response;
}

/** Gets what is not here yet. Returns whether there was an answer, and throws when it is no good. */
async function fetchPool() {
  const of = pool;
  const response = await get(`pool?place=${key}&from=${of.start}&to=${Math.ceil(now()) + 7200}`);
  if (!response) return false;
  const text = await response.text();
  if (pool !== of || text === inputs) return true;
  const told = known(JSON.parse(text));
  if (!told) return true;
  const without = told.checkpoints.filter(({ how, from }) => how === "given" && !planned.has(from));
  if (!based && told.base && told.base.how !== "fresh") without.push(told.base);
  for (const checkpoint of without) {
    const saved = await get(`checkpoints/${key}/${checkpoint.from}`);
    if (!saved) throw new Error(`there is no state at ${checkpoint.from}`);
    checkpoint.state = new Uint8Array(await saved.arrayBuffer());
  }
  if (pool !== of) return true;
  takeIn(told);
  inputs = text;
  return true;
}

/** What this page is new enough for. Null when the pool goes by something else already. */
function known({ base, checkpoints, rules, readings: rows }) {
  const strange = [
    ...[base, ...checkpoints, ...rows].filter((row) => row && !sim.follows(row)),
    ...rules.filter((set) => !sim.knows(set)),
  ];
  ends = Math.min(...strange.map((row) => row.from));
  if (strange.length) outgrown();
  if (stopped) return null;
  return {
    base,
    checkpoints: checkpoints.filter(sim.follows),
    rules: rules.filter(sim.knows),
    readings: rows.filter(sim.follows),
  };
}

function takeIn({ base, checkpoints, rules, readings: rows }) {
  if (!based) {
    sim.open(pool.start, base ?? "first");
    based = true;
    // What was shown until now was another pool.
    if (ready) {
      choose(0);
      forget();
    }
  }
  readings = rows;
  // All of them, as each says whether the pool went back for it.
  const back = [
    ...checkpoints.filter(({ from }) => !planned.has(from)).map((checkpoint) => sim.plan(checkpoint)),
    ...rules.map((set) => sim.rule(set)),
    ...readings.map((row) => sim.read(row)),
  ];
  for (const { from } of checkpoints) planned.add(from);
  if (back.includes(true)) forget();
  statusMinute = -1;
  drawTide();
}

/** Something in the past was not known here, so what followed is worked out again. */
function forget() {
  events = [];
  heard = 0;
  show.minute = painted = -1;
}

/** The pool has something in it that this page is too old for, from `ends` on. */
function outgrown() {
  // A newer page is one reload away, but when there is none yet, do not go on reloading. A browser that
  // does not remember it would, so there it is up to the visitor.
  const hour = String(Math.floor(now() / 3600));
  const reloaded = (value) => remembered("reloaded", value, "sessionStorage");
  if (reloaded() !== hour && reloaded(hour) === hour) {
    location.reload();
    throw new Error("the page is older than the pool");
  }
  if (ends > now()) return;
  stopped = true;
  fail("The pool was updated and this page is out of date. Try reloading it in a few minutes.");
}

async function ask() {
  clearTimeout(asking);
  let answered = false;
  try {
    answered = await fetchPool();
    behind = false;
  } catch (error) {
    console.warn(error);
    behind = true;
  }
  $("behind").textContent = based
    ? "The latest readings didn't load, so your pool may look a little different from what other people see. Trying again."
    : "The pool that everyone else sees didn't load, so this is a different one for now. Trying again.";
  $("behind").hidden = !behind;
  // Without an answer the server may be one from before a deploy.
  let next = behind ? now() + 30 + Math.random() * 30 : answered ? nextAsk(now()) : now() + 300;
  if (ends > now()) next = Math.min(next, ends + 1);
  asking = setTimeout(ask, (next - now()) * 1000);
}

/** Before the pool's first minute, so that it does not have to go back. */
async function askFirst() {
  const of = pool;
  await ask();
  if (behind && pool === of) await ask();
  if (pool === of) ready = true;
}

function begin(time) {
  // Only until the server has said what it goes on from.
  pool = sim.open(time);
  based = ready = false;
  planned.clear();
  readings = [];
  inputs = "";
  Object.assign(show, { opening: true, skip: false, live: true, paused: false, speed: 1, minute: -1, time: pool.start });
  const day = longDate(pool.start);
  $("story-text").textContent =
    pool.number === 1
      ? `This pool began on ${day}. Here's everything that has happened since, sped up.`
      : `Here's everything that has happened since ${day}, sped up.`;
  $("story").hidden = $("skip").hidden = false;
  $("sky").hidden = $("zoom").hidden = $("meet").hidden = true;
  $("status").textContent = $("hint").textContent = "";
  showStory(0);
  forget();
  statusMinute = -1;
  settled = calm.matches ? 1 : 0;
  opened.clear();
  cardStory = "";
  choose(0);
  water.setRock(sim.rock(), place);
  drawTide();
  showReplay();
  lookAt(HEIGHT / 2);
  askFirst();
}

function bind() {
  const fingers = new Map();
  let moved = 0;
  // One finger of a pinch may be on a box, so all of them count.
  document.addEventListener("pointerdown", (event) => {
    const onPool = event.target === canvas;
    if (!onPool && event.pointerType !== "touch") return;
    if (onPool) canvas.setPointerCapture(event.pointerId);
    fingers.set(event.pointerId, [event.clientX, event.clientY, onPool]);
    moved = fingers.size > 1 ? 100 : 0;
    if (!onPool) return;
    [lamp.toX, lamp.toY] = toPool(event.clientX, event.clientY);
  });
  document.addEventListener("pointermove", (event) => {
    const { clientX: x, clientY: y } = event;
    const was = fingers.get(event.pointerId);
    if (!was && event.target !== canvas) return;
    if (!was) canvas.classList.toggle("over", Boolean(animalAt(x, y)));
    if (was) {
      const others = [...fingers].filter(([id]) => id !== event.pointerId);
      if (others.length && (was[2] || others[0][1][2])) {
        const [ox, oy] = others[0][1];
        const [before, after] = [Math.hypot(was[0] - ox, was[1] - oy), Math.hypot(x - ox, y - oy)];
        follow = false;
        if (before > 0) zoomAt((x + ox) / 2, (y + oy) / 2, after / before);
      } else if (was[2]) {
        tour = [];
        // A tap is never quite still.
        if (moved > 8) follow = false;
        view.x -= (x - was[0]) / scale();
        view.y -= (y - was[1]) / scale();
        keepInside();
      }
      moved += Math.hypot(x - was[0], y - was[1]);
      fingers.set(event.pointerId, [x, y, was[2]]);
      if (!was[2]) return;
    }
    [lamp.toX, lamp.toY] = toPool(x, y);
  });
  const lift = (event) => {
    const onPool = fingers.get(event.pointerId)?.[2];
    fingers.delete(event.pointerId);
    const tapped = onPool && moved < 8 && event.type === "pointerup";
    if (tapped) choose(animalAt(event.clientX, event.clientY)?.id ?? 0);
  };
  document.addEventListener("pointerup", lift);
  document.addEventListener("pointercancel", lift);
  // Safari on a phone zooms the page itself when only one of the fingers is on the pool.
  for (const type of ["gesturestart", "gesturechange"])
    document.addEventListener(type, (event) => event.preventDefault());
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      follow = false;
      zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.0015));
    },
    { passive: false },
  );
  addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") zoomBy(1.6);
    else if (event.key === "-") zoomBy(1 / 1.6);
    else if (event.key === " " && !show.live && !event.target.closest("button")) {
      event.preventDefault();
      pause();
    }
    else if (event.key === "Escape") {
      if (chosen) choose(0);
      else closePanels();
    }
  });
  // The arrow keys move the view while the pool has the focus.
  canvas.addEventListener("keydown", (event) => {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!way) return;
    event.preventDefault();
    follow = false;
    view.x += (way[0] * 80) / scale();
    view.y += (way[1] * 80) / scale();
    keepInside();
  });
  for (const button of $("zoom").querySelectorAll("[data-zoom]"))
    button.addEventListener("click", () => zoomBy(Number(button.dataset.zoom)));
  setDaylight(remembered("daylight") === "on");
  $("daylight").addEventListener("click", () => {
    setDaylight(!daylight);
    remembered("daylight", daylight ? "on" : "off");
  });
  for (const button of document.querySelectorAll("[data-step]"))
    button.addEventListener("click", () => step(Number(button.dataset.step)));
  $("meet").addEventListener("click", () => step(1));
  $("skip").addEventListener("click", () => (show.skip = true));
  const slider = $("time");
  /** Where a mouse went down. */
  let pressed = null;
  slider.addEventListener("input", () => seek(pool.start + Number(slider.value) * 60));
  slider.addEventListener("pointerdown", (event) => {
    held = true;
    pressed = event.pointerType === "mouse" ? event.clientX : null;
  });
  for (const type of ["pointerup", "pointercancel"])
    slider.addEventListener(type, () => {
      held = false;
      statusMinute = -1;
    });
  // A dot leads to what it stands for, not to near it.
  slider.addEventListener("click", (event) => {
    const dot = pressed !== null && Math.abs(event.clientX - pressed) < 4 && dotAt(event.clientX);
    if (dot) watch(dot);
  });
  slider.addEventListener("pointermove", (event) => event.pointerType === "mouse" && peek(event.clientX));
  slider.addEventListener("pointerleave", () => ($("peek").hidden = true));
  // By the hour and the day. A minute, the slider's step, can hardly be seen.
  slider.addEventListener("keydown", (event) => {
    const HOUR = 3600;
    const by = {
      ArrowLeft: -HOUR,
      ArrowDown: -HOUR,
      ArrowRight: HOUR,
      ArrowUp: HOUR,
      PageDown: -24 * HOUR,
      PageUp: 24 * HOUR,
      Home: -Infinity,
      End: Infinity,
    }[event.key];
    if (!by) return;
    event.preventDefault();
    seek(show.time + by);
  });
  $("news").addEventListener("click", () => latestNews && watch(latestNews));
  $("pause").addEventListener("click", pause);
  $("play").addEventListener("click", () => goTo(now() - 86_400, 600));
  $("now").addEventListener("click", goLive);
  for (const button of $("replay").querySelectorAll("[data-speed]"))
    button.addEventListener("click", () => {
      show.speed = Number(button.dataset.speed);
      show.paused = false;
      showReplay();
    });
  for (const [name, opener] of Object.entries(PANELS)) {
    $(opener).addEventListener("click", () => toggle(name, $(name).hidden));
    $(name).querySelector(".close").addEventListener("click", () => toggle(name, false));
  }
  for (const [name, its] of Object.entries(FOLDS)) foldable(name, its);
  // Timers sleep with the page.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && ready) ask();
  });
  $("card").querySelector(".close").addEventListener("click", () => choose(0));
  addEventListener("resize", () => {
    resize();
    drawTide();
  });
  // The log and the card stand on the footer, which grows with the replay's buttons.
  // The card also stays under the title, which is as tall as the news.
  for (const [name, node] of [
    ["--foot", document.querySelector("footer")],
    ["--head", document.querySelector("header")],
    ["--card", $("card")],
  ])
    new ResizeObserver(() =>
      document.body.style.setProperty(name, `${node.offsetHeight}px`),
    ).observe(node);
  canvas.addEventListener("webglcontextlost", () => location.reload());
}

function fail(text) {
  $("story").hidden = true;
  $("trouble").textContent = text;
  $("trouble").hidden = false;
}

try {
  const response = await fetch("tidepool.wasm");
  if (!response.ok) throw new Error(`tidepool.wasm: ${response.status}`);
  sim = await load(await response.arrayBuffer(), key);
  water = createWater(canvas);
  if (water) {
    resize();
    begin(now());
    bind();
    requestAnimationFrame((at) => {
      last = at;
      frame(at);
    });
  } else fail("This browser can't draw the pool because it doesn't support WebGL 2.");
} catch (error) {
  console.error(error);
  fail(
    error instanceof CannotDraw
      ? "This device can't draw the pool. It may work in another browser."
      : "The pool didn't load. Try reloading the page.",
  );
}
