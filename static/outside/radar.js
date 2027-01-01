// The weather page's radar: the frames that /outside/radar lists, over a map
// that is drawn here, so no map service is told where a visitor is.
//
// Places are in web Mercator, where the world is a square from 0 to 1 and a
// tile is 256 pixels.

(() => {
  const TILE = 256;
  const ZOOMS = { least: 5, most: 8 };
  // degrees, the same for what was seen and for the forecast
  const COVERED = { west: -126, south: 23, east: -65, north: 50 };
  // milliseconds that a frame shows for, and the last one before it starts over
  const FRAME = 220;
  const LAST_FRAME = 1500;
  // frames kept on either side of the one that shows
  const BEHIND = 3;
  const AHEAD = 8;
  const STALE = 5 * 60 * 1000;
  // how long a frame with missing tiles is kept, so that they are asked for again
  const PATCHY = 10 * 1000;
  // how faded the map is where nothing is known of the rain
  const FADED = 0.65;

  const section = document.getElementById("radar");
  const find = (selector) => section.querySelector(selector);
  const [title, map, canvas, slider, ticks, play, trouble] = [
    "h2", ".map", "canvas", "input", ".ticks", ".play", ".trouble",
  ].map(find);
  const [zoomIn, zoomOut] = section.querySelectorAll(".zoom button");
  const { zone } = section.dataset;

  const across = (long) => (Number(long) + 180) / 360;
  const down = (lat) => {
    const r = (Number(lat) * Math.PI) / 180;
    return (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2;
  };
  const spot = { x: across(section.dataset.long), y: down(section.dataset.lat) };

  const format = (options) => {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, ...options });
    return (frame) => f.format(new Date(frame.time)).replace(",", "");
  };
  const fullTime = format({ weekday: "short", hour: "numeric", minute: "2-digit" });
  const hour = format({ hour: "numeric" });
  const clock = format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let shapes;
  let frames = [];
  let at = 0;
  let listed = 0;
  let zoom = 6;
  // what the map shows, and its parts that stay the same from frame to frame
  let view;
  let ground;
  let marks;
  // the tiles that show, and those of the frames around them by address
  let shown = [];
  const kept = new Map();
  let turn = 0;
  let playing = 0;

  // ---- the map ----

  /** A shape from map.json as a flat list of places. */
  function unpack(packed, { unit, west, south }) {
    const places = new Float64Array(packed.length);
    let [x, y] = [0, 0];
    for (let i = 0; i < packed.length; i += 2) {
      x += packed[i];
      y += packed[i + 1];
      places[i] = across(west + x * unit);
      places[i + 1] = down(south + y * unit);
    }
    return places;
  }

  async function getShapes() {
    const found = await getJson("/static/outside/map.json");
    const all = (name) => found[name].map((packed) => unpack(packed, found));
    return {
      land: all("land"),
      lakes: all("lakes"),
      lines: all("lines"),
      towns: found.towns.map(([name, ...at]) => [name, ...unpack(at, found)]),
    };
  }

  function look() {
    const { clientWidth: width, clientHeight: height } = map;
    const world = TILE * 2 ** zoom;
    const left = spot.x * world - width / 2;
    const top = spot.y * world - height / 2;
    const tiles = [];
    for (let y = Math.floor(top / TILE); y * TILE < top + height; y++) {
      for (let x = Math.floor(left / TILE); x * TILE < left + width; x++) tiles.push([x, y]);
    }
    view = { width, height, world, left, top, tiles, scale: devicePixelRatio || 1 };
  }

  /** A canvas the size of the map, to be drawn on in the page's pixels. */
  function layer(draw) {
    const made = document.createElement("canvas");
    size(made);
    const context = made.getContext("2d");
    context.scale(view.scale, view.scale);
    draw(context);
    return made;
  }

  function size(target) {
    target.width = Math.round(view.width * view.scale);
    target.height = Math.round(view.height * view.scale);
  }

  const onMap = (x, y) => [x * view.world - view.left, y * view.world - view.top];

  function trace(all) {
    const path = new Path2D();
    for (const places of all) {
      for (let i = 0; i < places.length; i += 2) {
        const [x, y] = onMap(places[i], places[i + 1]);
        if (i) path.lineTo(x, y);
        else path.moveTo(x, y);
      }
    }
    return path;
  }

  function drawMap() {
    const style = getComputedStyle(section);
    const color = (name) => style.getPropertyValue(`--${name}`);
    ground = layer((c) => {
      c.fillStyle = color("water");
      c.fillRect(0, 0, view.width, view.height);
      c.fillStyle = color("land");
      c.fill(trace(shapes.land), "evenodd");
      c.fillStyle = color("water");
      c.fill(trace(shapes.lakes), "evenodd");
      // faded where the radar doesn't reach, or it would look dry there
      const [left, top] = onMap(across(COVERED.west), down(COVERED.north));
      const [right, bottom] = onMap(across(COVERED.east), down(COVERED.south));
      const beyond = new Path2D();
      beyond.rect(0, 0, view.width, view.height);
      beyond.rect(left, top, right - left, bottom - top);
      c.globalAlpha = FADED;
      c.fillStyle = color("sky");
      c.fill(beyond, "evenodd");
    });
    marks = layer((c) => {
      c.strokeStyle = color("border");
      c.lineWidth = 1;
      c.stroke(trace(shapes.lines));
      drawTowns(c, color);
      const [x, y] = onMap(spot.x, spot.y);
      c.beginPath();
      c.arc(x, y, 6, 0, 2 * Math.PI);
      c.fillStyle = color("ink");
      c.strokeStyle = color("land");
      c.lineWidth = 2.5;
      c.fill();
      c.stroke();
    });
  }

  /** The most important towns that have room for their names. */
  function drawTowns(c, color) {
    c.font = '500 15px "Barlow Condensed", "Arial Narrow", sans-serif';
    c.textBaseline = "middle";
    c.lineJoin = "round";
    c.fillStyle = color("ink");
    c.strokeStyle = color("land");
    const { width, height } = view;
    const zoomButtons = [width - 56, 0, width, 100];
    const [x, y] = onMap(spot.x, spot.y);
    const taken = [zoomButtons, [x - 12, y - 12, x + 12, y + 12]];
    for (const [name, ...place] of shapes.towns) {
      const [x, y] = onMap(...place);
      const box = [x - 8, y - 12, x + 14 + c.measureText(name).width, y + 12];
      if (box[0] < 0 || box[1] < 0 || box[2] > width || box[3] > height) continue;
      if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box);
      c.lineWidth = 3;
      c.strokeText(name, x + 6, y);
      c.fillText(name, x + 6, y);
      c.beginPath();
      c.arc(x, y, 2, 0, 2 * Math.PI);
      c.fill();
    }
  }

  function draw() {
    if (!ground) return;
    const c = canvas.getContext("2d");
    c.drawImage(ground, 0, 0);
    // on whole pixels, so there are no seams between tiles
    const edge = (n, from) => Math.round((n * TILE - from) * view.scale);
    for (const { image, x, y } of shown) {
      const [left, top] = [edge(x, view.left), edge(y, view.top)];
      const [width, height] = [edge(x + 1, view.left) - left, edge(y + 1, view.top) - top];
      if (image) c.drawImage(image, left, top, width, height);
      else {
        c.globalAlpha = FADED;
        c.fillStyle = getComputedStyle(section).getPropertyValue("--sky");
        c.fillRect(left, top, width, height);
        c.globalAlpha = 1;
      }
    }
    c.drawImage(marks, 0, 0);
  }

  function redraw() {
    look();
    size(canvas);
    drawMap();
    shown = [];
    kept.clear();
    draw();
    show(at);
  }

  // ---- the frames ----

  async function getJson(url) {
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
    return answer.json();
  }

  /** The tiles of a frame. One that couldn't be loaded has no image. */
  function load({ tiles }) {
    if (!kept.has(tiles)) {
      const level = zoom;
      const all = view.tiles.map(async ([x, y]) => {
        const image = new Image();
        image.src = `${tiles}/${level}/${x}/${y}.png`;
        return image.decode().then(() => ({ image, x, y }), () => ({ x, y }));
      });
      const loading = Promise.all(all);
      kept.set(tiles, loading);
      loading.then(async (found) => {
        if (found.every((tile) => tile.image)) return;
        await pause(PATCHY);
        if (kept.get(tiles) === loading) kept.delete(tiles);
      });
    }
    return kept.get(tiles);
  }

  /** Say what is missing of the frame that shows, but not of each while they play. */
  function tell() {
    const there = shown.filter((tile) => tile.image).length;
    if (there === shown.length || (there && playing)) trouble.textContent = "";
    else if (there) trouble.textContent = "Part of this picture is missing. Try another time, or this one again in a minute.";
    else trouble.textContent = "This one couldn't be loaded. Try another time, or this one again in a minute.";
  }

  /** Show a frame and get those around it. False when nothing of it came. */
  async function show(index) {
    const mine = ++turn;
    at = index;
    const frame = frames[at];
    title.textContent = `${frame.forecast ? "Forecast for" : "Radar at"} ${fullTime(frame)}`;
    slider.value = at;
    slider.setAttribute("aria-valuetext", title.textContent);
    if (!kept.has(frame.tiles)) {
      map.classList.add("busy");
      // the slider passes many on its way
      await pause(60);
      if (mine !== turn) return true;
    }
    const tiles = await load(frame);
    if (mine !== turn) return true;
    map.classList.remove("busy");
    shown = tiles;
    tell();
    draw();
    if (!tiles.some((tile) => tile.image)) return false;
    const near = frames.slice(Math.max(0, at - BEHIND), at + AHEAD + 1);
    for (const known of kept.keys()) {
      if (!near.some((f) => f.tiles === known)) kept.delete(known);
    }
    if (playing) near.slice(near.indexOf(frame)).forEach(load);
    return true;
  }

  function stop() {
    playing = 0;
    play.classList.remove("on");
    play.lastElementChild.textContent = "Play";
    tell();
  }

  async function start() {
    const mine = Date.now();
    playing = mine;
    play.classList.add("on");
    play.lastElementChild.textContent = "Pause";
    let rest = 0;
    while (playing === mine) {
      const next = (at + 1) % frames.length;
      await Promise.all([load(frames[next]), pause(rest)]);
      if (playing === mine && !(await show(next))) stop();
      rest = at === frames.length - 1 ? LAST_FRAME : FRAME;
    }
  }

  const newest = () => Math.max(0, frames.findLastIndex((f) => !f.forecast));

  /** The slider's marks: where the forecast starts, then every three or six hours. */
  function drawTicks() {
    const last = frames.length - 1;
    const now = newest();
    section.style.setProperty("--now", now / last);
    const room = ticks.clientWidth / last;
    const every = frames.findIndex((f) => new Date(f.time) - new Date(frames[now].time) >= 3 * 3600 * 1000);
    const step = (every - now) * room > 44 ? 3 : 6;
    const marked = frames.flatMap((f, i) => {
      const [h, m] = clock(f).split(":").map(Number);
      const clear = (i - now) * room > 40 && (last - i) * room > 10;
      return f.forecast && h % step === 0 && m === 0 && clear ? [[i, hour(f)]] : [];
    });
    ticks.replaceChildren(
      ...[[now, "Now"], ...marked].map(([i, text]) => {
        const tick = document.createElement("span");
        tick.textContent = text;
        tick.style.left = `${(100 * i) / last}%`;
        return tick;
      }),
    );
  }

  /** Get the newest frames, and stay at the time that shows. */
  async function refresh() {
    const { frames: found } = await getJson("/outside/radar");
    if (found.length < 2) throw new Error("too few frames");
    const [was, wasNewest] = [frames[at], at === newest()];
    frames = found;
    listed = Date.now();
    slider.max = frames.length - 1;
    at = newest();
    if (was && !wasNewest) {
      const off = (f) => Math.abs(new Date(f.time) - new Date(was.time));
      at = frames.reduce((best, f, i) => (off(f) < off(frames[best]) ? i : best), 0);
    }
  }

  let begun = false;
  let asking = false;
  async function update() {
    if (!begun || asking || playing || document.hidden || Date.now() - listed < STALE) return;
    asking = true;
    try {
      shapes ??= await getShapes();
      await refresh();
      section.classList.remove("none");
      drawTicks();
      if (view) show(at);
      else redraw();
    } catch {
      // the frames that show already say when they are from
      if (!view) {
        section.classList.add("none");
        title.textContent = "No radar right now";
      }
    } finally {
      asking = false;
    }
  }

  // ---- what a visitor does ----

  function setZoom(to) {
    zoom = to;
    zoomIn.disabled = zoom === ZOOMS.most;
    zoomOut.disabled = zoom === ZOOMS.least;
    if (view) redraw();
  }
  zoomIn.addEventListener("click", () => setZoom(Math.min(ZOOMS.most, zoom + 1)));
  zoomOut.addEventListener("click", () => setZoom(Math.max(ZOOMS.least, zoom - 1)));

  play.addEventListener("click", () => {
    if (playing) stop();
    else if (view) start();
  });
  slider.addEventListener("input", () => {
    stop();
    if (view) show(Number(slider.value));
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else update();
  });
  setInterval(update, 60 * 1000);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => view && redraw());
  document.fonts?.load('500 15px "Barlow Condensed"').then(() => view && redraw(), () => {});

  new ResizeObserver(() => {
    if (!view || (view.width === map.clientWidth && view.height === map.clientHeight)) return;
    drawTicks();
    redraw();
  }).observe(map);
  // the map is below the fold on a phone, and not everyone scrolls to it
  new IntersectionObserver((seen, observer) => {
    if (!seen.some((s) => s.isIntersecting)) return;
    observer.disconnect();
    begun = true;
    update();
  }, { rootMargin: "300px" }).observe(section);
})();
