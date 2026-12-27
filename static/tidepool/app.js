import { drawAnimals, reachOf } from "./draw.js";
import { HEIGHT, WIDTH, load } from "./sim.js";
import { createWater } from "./water.js";

const $ = (id) => document.getElementById(id);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (lo, hi, x) => {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

const zone = { timeZone: "America/New_York" };
const format = (options) => {
  const made = new Intl.DateTimeFormat("en-US", { ...zone, ...options });
  return (time) => made.format(time * 1000);
};
const hourAndMinute = format({ hour: "numeric", minute: "2-digit" });
/** "2:58 PM", kept on one line. */
const clockTime = (time) => hourAndMinute(time).replace(/\s/g, "\u00a0");
const longDate = format({ month: "long", day: "numeric" });
const shortDate = format({ month: "short", day: "numeric" });
const hourOf = format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const now = () => Date.now() / 1000;

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const canvas = $("pool");
const picture = document.createElement("canvas");
const brush = picture.getContext("2d");

/** Seconds that the first run through the pool's life takes. */
const OPENING = 4.5;
/** The most pixels to draw, so that a large screen stays smooth. */
const PIXELS = 2_600_000;
const CLOSEST = 3.5;

let sim;
let water;
let pool;
/** All that has happened up to now, also while looking at an earlier time. */
let events = [];
let animals = [];
/** What is shown: the time, how fast it goes, and whether it is the present. */
const show = { time: 0, speed: 1, live: true, minute: -1, opening: true, skip: false };
/** The middle of what is on the screen, in millimeters. */
const view = { x: WIDTH / 2, y: HEIGHT / 2, zoom: 1, goal: 0 };
const lamp = { x: WIDTH / 2, y: HEIGHT / 2, toX: WIDTH / 2, toY: HEIGHT / 2 };
const opened = new Map();
let chosen = 0;
/** The ids that Next goes through, until the view is moved. */
let tour = [];
/** Whether an animal was ever chosen, which is what the hint is for. */
let met = false;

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
  view.x = 2 * w >= WIDTH ? WIDTH / 2 : clamp(view.x, w, WIDTH - w);
  // As far as it takes to see both edges between what covers the screen there.
  const [top, bottom] = free();
  const [lo, hi] = [h - top / s, HEIGHT - h + (innerHeight - bottom) / s];
  view.y = lo >= hi ? (lo + hi) / 2 : clamp(view.y, lo, hi);
  for (const button of $("zoom").children) {
    const closer = Number(button.dataset.zoom) > 1;
    button.disabled = closer ? view.zoom >= CLOSEST - 0.01 : view.zoom <= farthest() + 0.005;
  }
}

/** From where to where down the screen the pool is not covered. */
function free() {
  // The title and the card are beside the pool on a wide screen, over and under it on a phone.
  const box = (node) => node.getBoundingClientRect();
  const foot = box(document.querySelector("footer")).top;
  if (innerWidth >= 640) return [0, foot];
  return [box(document.querySelector("header")).bottom, chosen ? box($("card")).top : foot];
}

/** Puts a height of the pool in the middle of what can be seen. */
function lookAt(y) {
  const [top, bottom] = free();
  view.y = y + (innerHeight / 2 - (top + bottom) / 2) / scale();
  keepInside();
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
  const direct = smooth(-1, 14, sun);
  const warm = smooth(2, 22, sun);
  const moon = sim.moonLit(time) * smooth(0, 25, sim.moon(time)) * (1 - smooth(-10, -3, sun));
  // The top of the screen is south, as in the view of the sky, so east is left.
  const from = (azimuth) => [
    -0.8 * Math.sin((azimuth * Math.PI) / 180),
    0.8 * Math.cos((azimuth * Math.PI) / 180),
  ];
  const [day_, night_] = [from(sim.sunAzimuth(time)), from(moon > 0 ? sim.moonAzimuth(time) : 150)];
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
    skylight: [mix(0.1, 0.42, day), mix(0.135, 0.5, day), mix(0.19, 0.58, day)],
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
  const present = now();
  if (show.live && !show.opening && present >= pool.end) begin(present);

  if (show.opening) {
    // The pool's life so far, in the light of noon: days and nights at this
    // speed would flicker.
    const steps = Math.ceil((((present - pool.start) / 60) * passed) / OPENING);
    const goal = minuteOf(present);
    // In parts also when nothing moves, so that the page can say how far it is.
    const quick = calm.matches || show.skip;
    show.minute = sim.go(goal, quick ? Math.max(steps, 2000) : Math.max(steps, 40));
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
      show.time += passed * show.speed;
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
  if (!show.opening) settled = Math.min(1, settled + passed / 1.8);
  const real = smooth(0, 1, settled);
  const tide = show.opening ? 0 : sim.sea(show.time);
  const sea = Math.max(0, tide) * real;
  const swell = sim.swell(show.time);
  const flood = smooth(0, 120, sea);
  const lights = light(show.time);
  if (real < 1) {
    lights.lamp *= real;
    for (const name of ["sun", "sunlight", "skylight"])
      lights[name] = lights[name].map((value, i) => mix(NOON[name][i], value, real));
  }
  const s = scale();
  const [left, top] = toPool(0, 0);
  const span = [innerWidth / s, innerHeight / s];

  const scene = {
    time: seconds,
    surge: 0.07 + flood * (0.45 + 0.55 * swell),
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
    calm: 0.16 + flood * (0.5 + 0.7 * swell),
    sun: lights.sun,
    sunlight: lights.sunlight,
    skylight: lights.skylight,
    lamp: [lamp.x, lamp.y, 185, lights.lamp * 1.5],
    gull,
    zoomed: view.zoom < 1 ? 1 : 0,
  });
}

// ---- the pool's life so far, on opening the page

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
const inSky = (azimuth, altitude) => [((azimuth - 45) / 270) * 300, 52 - (altitude / 75) * 46];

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

  const place = (node, azimuth, altitude) => {
    node.style.display = altitude > -9 && azimuth > 40 && azimuth < 320 ? "" : "none";
    node.setAttribute("transform", `translate(${inSky(azimuth, altitude)})`);
  };
  const sun = sim.sun(time);
  place(sky.querySelector(".sun"), sim.sunAzimuth(time), sun);
  const moon = sky.querySelector(".moon");
  place(moon, sim.moonAzimuth(time), sim.moon(time));
  // The lit side of the moon: the right one while it grows.
  const lit = sim.moonLit(time);
  const side = sim.moonLit(time + 3600) > lit ? 1 : 0;
  const bulge = 6 * Math.abs(1 - 2 * lit);
  moon
    .querySelector("path")
    .setAttribute("d", `M0,-6A6,6 0 0 ${side} 0,6A${bulge},6 0 0 ${lit > 0.5 ? side : 1 - side} 0,-6Z`);

  const share = smooth(-10, 8, sun) * 100;
  sky.querySelector(".air").style.fill = `color-mix(in oklab, var(--shoal) ${share}%, #1d3040)`;
  $("sun").textContent = `The sun ${sun > HORIZON ? "sets" : "rises"} at ${clockTime(sunCrossing(time))}.`;
}

// ---- words

let statusMinute = -1;

function showTime() {
  const minutes = (show.time - pool.start) / 60;
  const share = (minutes / ((pool.end - pool.start) / 60)) * 100;
  $("head").style.left = `${share}%`;
  const label = `${longDate(show.time)}, ${clockTime(show.time)}`;
  if ($("when").textContent !== label) $("when").textContent = label;
  if (show.minute === statusMinute || show.opening) return;
  statusMinute = show.minute;
  if (document.activeElement !== $("time") || show.live) $("time").value = minutes;
  $("time").setAttribute("aria-valuetext", label);
  $("status").textContent = status(show.time);
  $("hint").textContent = hint(show.time);
  showSky(show.time);
  $("later").style.left = `${((now() - pool.start) / (pool.end - pool.start)) * 100}%`;
  if (chosen) showCard();
}

/** When the sea next crosses the rim. */
function crossing(time) {
  const over = sim.sea(time) > 0;
  let t = time;
  while (sim.sea(t) > 0 === over) t += 60;
  return t;
}

function status(time) {
  const sea = sim.sea(time);
  const rising = sim.sea(time + 60) > sea;
  if (sea <= 0) return `The tide is out until ${clockTime(crossing(time))}.`;
  if (rising)
    return `The tide is coming in. High tide is at ${clockTime(sim.nextTide(time, true))}.`;
  return `The tide is going out, and leaves the pool at ${clockTime(crossing(time))}.`;
}

/** What to do here, until it has been done. */
function hint(time) {
  if (met) return "";
  const mouse = matchMedia("(hover: hover)").matches;
  const meet = `${mouse ? "Click" : "Tap"} an animal to see what it's doing.`;
  if (sim.sun(time) > -4) return meet;
  return `${meet} It's dark at the pond, so a lamp follows your ${mouse ? "pointer" : "finger"}.`;
}

function refreshLog() {
  if (show.minute >= minuteOf(now())) {
    // What happens in the minute under way is not over yet.
    const past = sim.log().filter(happened);
    if (past.length !== events.length) {
      events = past.map((event) => ({ ...event, time: pool.start + event.minute * 60 }));
      listEvents();
    }
  }
  const news = events.findLast((event) => event.weight > 0 && happened(event));
  $("news").textContent = news ? `${ago(news.time)}: ${news.text}` : "";
  for (const item of document.querySelectorAll("#log li[data-minute]"))
    item.classList.toggle("ahead", Number(item.dataset.minute) >= show.minute);
}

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
  "horseshoe",
  "sandpiper",
  "crab",
  "shorecrab",
  "hermit",
  "fish",
  "lumpfish",
  "star",
  "slug",
  "urchin",
  "whelk",
  "limpet",
  "periwinkle",
  "anemone",
  "shrimp",
  "mussel",
  "barnacle",
  "weed",
  "husk",
  "shell",
];
/** Of these there are many, and one is as good as another. */
const ALIKE = ["mussel", "barnacle", "weed", "shell", "husk", "shrimp"];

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
    view.x = animal.x;
    lookAt(animal.y);
  }
}

function showPlace() {
  const at = tour.indexOf(chosen);
  $("tour-place").textContent = at < 0 ? "" : `${at + 1} of ${tour.length}`;
}

function choose(id) {
  chosen = id;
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

function showCard() {
  const about = sim.about(chosen);
  if (!about) {
    // Gone at this time. Its story is still in the log.
    if (!events.some((e) => e.who === chosen || e.other === chosen)) return choose(0);
    $("card-now").textContent = "Not in the pool at this time";
    $("card-facts").textContent = "";
  } else {
    const kind = about.kind;
    $("card").querySelector("h2").textContent = about.name
      ? `${about.name} the ${kind}`
      : kind[0].toUpperCase() + kind.slice(1);
    $("mark").querySelector("span").textContent = about.name || kind;
    $("card-now").textContent = about.doing;
    const since =
      about.came === 0 ? "Here from the start" : `Here since ${shortDate(pool.start + about.came * 60)}`;
    $("card-facts").textContent = `${about.size} mm. ${since}. ${about.shell}`;
  }
  const name = $("card").querySelector("h2").textContent;
  const story = events.filter((e) => (e.who === chosen || e.other === chosen) && happened(e));
  $("card")
    .querySelector("ol")
    .replaceChildren(
      ...story
        .slice(-12)
        .reverse()
        .map((e) => eventItem(e, `${shortDate(e.time)}, ${clockTime(e.time)}`, name)),
    );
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
    const score = far / reach + reach / 100 + (animal.kind === "weed" ? 5 : 0);
    if (!best || score < best.score) best = { animal, score };
  }
  return best?.animal;
}

// ---- time

function goTo(time, speed) {
  show.time = clamp(time, pool.start, now());
  show.live = false;
  show.speed = speed;
  showReplay();
}

function goLive() {
  show.live = true;
  show.speed = 1;
  show.time = now();
  showReplay();
}

function showReplay() {
  $("replay").hidden = show.live;
  $("play").hidden = !show.live;
  for (const button of $("replay").querySelectorAll("[data-speed]"))
    button.setAttribute("aria-pressed", String(Number(button.dataset.speed) === show.speed));
}

/** Goes back to just before something happened, and looks at it. */
function watch(event) {
  goTo(event.time - 5 * 60, 60);
  if (innerWidth < 640) toggleLog(false);
  choose(event.who || event.other);
  view.goal = 0;
  view.zoom = Math.max(view.zoom, innerWidth < 640 ? 2 : 1.6);
  view.x = event.x;
  lookAt(event.y);
  lamp.toX = event.x;
  lamp.toY = event.y;
}

function toggleLog(open) {
  $("log").hidden = !open;
  $("open-log").setAttribute("aria-expanded", String(open));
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
  const place = (minute, node) => {
    node.style.left = `${(minute / minutes) * 100}%`;
    labels.push(node);
  };
  const every = innerWidth < 640 ? 5 : 3;
  for (let day = 2; day < minutes / 1440 - 1; day += every) {
    const span = document.createElement("span");
    span.textContent = shortDate(pool.start + day * 86_400);
    place(day * 1440, span);
  }
  const lit = (hour) => sim.moonLit(pool.start + hour * 3600);
  for (let hour = 24; hour < minutes / 60 - 24; hour++) {
    const [a, b, c] = [lit(hour - 1), lit(hour), lit(hour + 1)];
    const phase =
      b > 0.9 && b >= a && b > c ? "full" : a < 0.5 && b >= 0.5 ? "waxing" : a > 0.5 && b <= 0.5 ? "waning" : "";
    if (!phase) continue;
    const span = document.createElement("span");
    span.className = `moon ${phase}`;
    place(hour * 60, span);
  }
  // A moon goes before a date it would cover.
  const moons = labels.filter((label) => label.className);
  const near = (a, b) =>
    (Math.abs(parseFloat(a.style.left) - parseFloat(b.style.left)) / 100) * innerWidth < 34;
  $("dates").replaceChildren(
    ...labels.filter((label) => label.className || !moons.some((moon) => near(moon, label))),
  );
}

function begin(time) {
  pool = sim.open(time);
  Object.assign(show, { opening: true, skip: false, live: true, speed: 1, minute: -1, time: pool.start });
  $("story-text").textContent =
    `This pool began on ${longDate(pool.start)}. Here is its life up to now, sped up.`;
  $("story").hidden = $("skip").hidden = false;
  $("sky").hidden = $("zoom").hidden = $("meet").hidden = true;
  $("status").textContent = $("hint").textContent = "";
  showStory(0);
  events = [];
  statusMinute = painted = -1;
  settled = calm.matches ? 1 : 0;
  opened.clear();
  choose(0);
  water.setRock(sim.rock(), (pool.number % 50) * 3.7);
  drawTide();
  showReplay();
  lookAt(HEIGHT / 2);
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
        if (before > 0) zoomAt((x + ox) / 2, (y + oy) / 2, after / before);
      } else if (was[2]) {
        tour = [];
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
      zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.0015));
    },
    { passive: false },
  );
  addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") zoomBy(1.6);
    else if (event.key === "-") zoomBy(1 / 1.6);
    else if (event.key === "Escape") {
      if (chosen) choose(0);
      else toggleLog(false);
    }
  });
  // The arrow keys move the view while the pool has the focus.
  canvas.addEventListener("keydown", (event) => {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!way) return;
    event.preventDefault();
    view.x += (way[0] * 80) / scale();
    view.y += (way[1] * 80) / scale();
    keepInside();
  });
  for (const button of $("zoom").children)
    button.addEventListener("click", () => zoomBy(Number(button.dataset.zoom)));
  for (const button of document.querySelectorAll("[data-step]"))
    button.addEventListener("click", () => step(Number(button.dataset.step)));
  $("meet").addEventListener("click", () => step(1));
  $("skip").addEventListener("click", () => (show.skip = true));
  $("time").addEventListener("input", () => {
    const time = pool.start + Number($("time").value) * 60;
    if (time >= now() - 60) goLive();
    else goTo(time, show.live ? 60 : show.speed);
  });
  $("play").addEventListener("click", () => goTo(now() - 86_400, 600));
  $("now").addEventListener("click", goLive);
  for (const button of $("replay").querySelectorAll("[data-speed]"))
    button.addEventListener("click", () => {
      show.speed = Number(button.dataset.speed);
      showReplay();
    });
  $("open-log").addEventListener("click", () => toggleLog($("log").hidden));
  $("log").querySelector(".close").addEventListener("click", () => toggleLog(false));
  $("card").querySelector(".close").addEventListener("click", () => choose(0));
  addEventListener("resize", () => {
    resize();
    drawTide();
  });
  // The log and the card stand on the footer, which grows with the replay's buttons.
  const footer = document.querySelector("footer");
  new ResizeObserver(() =>
    document.body.style.setProperty("--foot", `${footer.offsetHeight}px`),
  ).observe(footer);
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
  sim = await load(await response.arrayBuffer());
  water = createWater(canvas);
  if (water) {
    resize();
    begin(now());
    bind();
    requestAnimationFrame((at) => {
      last = at;
      frame(at);
    });
  } else fail("This browser cannot draw the pool: it has no WebGL 2.");
} catch (error) {
  console.error(error);
  fail("The pool did not load. Reload the page to try again.");
}
