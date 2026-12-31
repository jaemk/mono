// The chart: a Web Mercator view of the world that goes round without an edge, moved by dragging
// and zoomed by wheel, pinch, double press, buttons, and keys. It owns the canvases, in this order
// from below: the band along the coasts (`sea`), the streaks of the water (`water`), the land
// (`land`), the names of seas (`names`), the tails and plots (`trail`), the bottles (`top`), and the
// scale of degrees (`scale`). `sea`, `land`, and `names` are drawn again only when the view has
// settled, and are moved with CSS until then. `trail` is drawn when the view moves, on `invalidate`,
// once a second, and while a function of it answers true (a plot that is drawing itself). While
// nothing is moved, there are 30 frames a second, which is enough for bottles that rock.
//
// Events (`chart.on`): "move" (the view changed), "moveend" (it has been still for a moment),
// "resize", "water" ({ lat, lon, x, y }: a press where no bottle is, told a moment later, as a second
// press zooms in), and "bottle" ({ hits, x, y }: a press on one or more bottles, from the function
// given to `setPicker`, nearest first).

import { LandStore, boxOfView, drawLand, usesTiles } from "./land.js";
import {
  MAX_ZOOM,
  boxOf,
  centerView,
  clamp,
  clampView,
  clearView,
  fitView,
  fromScreen,
  kmPerPixel,
  latOfY,
  minZoomFor,
  niceScale,
  panPixels,
  sizeAt,
  toScreen,
  zoomAbout,
} from "./projection.js";
import { drawDegreeScale } from "./scale.js";

const SETTLE_MS = 160;
/** The longest the trail layer goes without being drawn again, in ms (bottles move on slowly). */
const TRAIL_MS = 1000;
const DOUBLE_MS = 300;
/** The shortest time between two frames while nothing is moved, in ms (a little under two of 60 a second). */
const CALM_MS = 28;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t) => 1 - (1 - t) ** 3;

export function createChart(root, { store = new LandStore(), reduced = false, waterScale = 1 } = {}) {
  const layers = {};
  for (const name of ["sea", "water", "land", "names", "trail", "top", "scale"]) {
    const canvas = document.createElement("canvas");
    canvas.className = `layer ${name}`;
    canvas.setAttribute("aria-hidden", "true");
    root.append(canvas);
    layers[name] = canvas;
  }
  const mask = document.createElement("canvas");
  const ctx = {
    water: layers.water.getContext("2d"),
    trail: layers.trail.getContext("2d"),
    top: layers.top.getContext("2d"),
    scale: layers.scale.getContext("2d"),
  };

  let [w, h, dpr, mx, my] = [0, 0, 1, 0, 0];
  let view = { cx: 0.37, cy: 0.35, zoom: 2 };
  let insets = { top: 0, right: 0, bottom: 0, left: 0, sheet: 0 };
  let picker = null;
  let drawn = null;
  let names = [];
  let covered = () => [];
  let panels = [];
  let lastFrame = 0;
  let landDirty = true;
  let dirty = true;
  let lastMove = 0;
  let settled = true;
  let frozen = false;
  /** What the next frame draws again although the view is still: 1 the layer on top, 2 the trail as well. */
  let ticked = 0;
  let shown = null;
  let raf = 0;
  const hooks = { frame: [], water: [], trail: [], top: [] };
  let lastTrail = 0;
  let trailBusy = false;
  const listeners = new Map();

  // motion that the chart makes by itself
  let glide = null;
  let zoomAnim = null;
  let inertia = null;
  let stepAt = 0;

  // fingers
  const pointers = new Map();
  let drag = null;
  let lastPress = null;
  let waterPress = 0;

  const emit = (type, detail) => {
    for (const fn of listeners.get(type) ?? []) fn(detail);
  };

  const chart = {
    layers,
    get width() {
      return w;
    },
    get height() {
      return h;
    },
    get dpr() {
      return dpr;
    },
    get view() {
      return view;
    },
    get reduced() {
      return reduced;
    },
    get insets() {
      return insets;
    },
    /** Whether the land is drawn in full for the view as it is, with all that has been loaded. */
    get drawn() {
      return Boolean(drawn && !drawn.fast && !landDirty && same(drawn.view, view) && drawn.tiles === store.tiles.size);
    },
    /** The names of seas that are written in the window now: [{ text, x, y, w }], x and y their middle. */
    get names() {
      return names.map((n) => ({ text: n.text, w: n.w, ...n.at })).filter((n) => n.x > 0 && n.y > 0 && n.x < w && n.y < h);
    },
    store,
    toScreen: (lat, lon) => toScreen(view, w, h, lat, lon),
    fromScreen: (x, y) => fromScreen(view, w, h, x, y),
    minZoom: () => minZoomFor(h - insets.sheet),
    maxZoom: MAX_ZOOM,
    /**
     * Calls `fn(ctx, chart, ms)` in each frame on the layer "water" (under the land), "trail"
     * (tails and plots, not drawn in every frame, see above), or "top"; "frame" is called first in
     * every frame as `fn(null, chart, ms)`.
     */
    onDraw(layer, fn) {
      hooks[layer].push(fn);
      chart.invalidate();
    },
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type).delete(fn);
    },
    /** `fn(x, y)` gives the bottles at a press, nearest first; with none, the press is on the water. */
    setPicker(fn) {
      picker = fn;
    },
    /** Asks for another frame; a chart with reduced motion draws only when asked. */
    invalidate() {
      dirty = true;
      wake();
    },
    /**
     * The part of the window that panels cover: where the chart does not put what it shows. `sheet` is
     * the height of a panel that covers the bottom from side to side, which the chart may go on under.
     */
    setInsets(next) {
      const before = insets;
      insets = { top: 0, right: 0, bottom: 0, left: 0, sheet: 0, ...next };
      if (glide || pointers.size > 0) return;
      const kept = clampView(view, w, h, insets.sheet);
      if (Math.abs(kept.cy - view.cy) + Math.abs(kept.zoom - view.zoom) < 1e-9) return;
      // a sheet has gone that the chart went on under: what was in the middle above it stays in the middle
      const place = fromScreen(view, w, h, (before.left + w - before.right) / 2, (before.top + h - before.bottom) / 2);
      chart.glideTo(centerView(place.lat, place.lon, kept.zoom, w, h, insets), 260);
    },
    /** The parts of the window that panels cover, as they were when the land was last drawn. */
    get covered() {
      return panels;
    },
    /** Whether the view is being moved, or was a moment ago. */
    get moving() {
      return !settled;
    },
    /** `fn()` gives the parts of the window that panels cover, [{ x0, y0, x1, y1 }, ...]: no name is put there. */
    setCovered(fn) {
      covered = fn;
      landDirty = true;
      wake();
    },
    /** Draws the land and the names again, after a panel has come or gone. */
    refresh() {
      landDirty = true;
      wake();
    },
    /**
     * While frozen the chart draws only when something has changed or been asked for, as with reduced motion: no
     * frames at all go by while nothing moves.
     */
    freeze(on) {
      frozen = Boolean(on);
      wake();
    },
    /** Asks for the next frame of something that moves: only the layer on top is drawn again, and the trail with `trail`. */
    tick({ trail = false } = {}) {
      ticked = Math.max(ticked, trail ? 2 : 1);
      wake();
    },
    /** Makes the names of seas fainter, while something else on the chart is to be read. */
    quietNames(on) {
      layers.names.classList.toggle("quiet", Boolean(on));
    },
    setView(next) {
      glide = zoomAnim = inertia = null;
      view = clampView(next, w, h, insets.sheet);
      wake();
    },
    /** Moves to a view, with a glide of `ms` (none when the motion is reduced). */
    glideTo(next, ms = 800) {
      const to = clampView(next, w, h, insets.sheet);
      zoomAnim = inertia = null;
      if (reduced || ms <= 0) return chart.setView(to);
      const from = { ...view };
      let dx = to.cx - from.cx;
      dx -= Math.round(dx);
      const dist = Math.hypot(dx * sizeAt(Math.min(from.zoom, to.zoom)), (to.cy - from.cy) * sizeAt(Math.min(from.zoom, to.zoom)));
      const arc = clamp(Math.log2(1 + dist / Math.max(w, h)), 0, 2.5) * 0.6;
      glide = { from, to: { ...to, cx: from.cx + dx }, t0: Date.now(), ms, arc };
      wake();
    },
    /** Shows a box { south, west, north, east } (west <= east, not wrapped) in the part that no panel covers. */
    fitBox(box, { insets: use = insets, padding = 32, maxZoom = 9, ms = 800 } = {}) {
      chart.glideTo(fitView(box, w, h, use, { padding, maxZoom }), ms);
    },
    /** Shows places [[lat, lon], ...], going the short way round the date line. */
    fitPoints(points, options = {}) {
      if (points.length) chart.fitBox(boxOf(points), options);
    },
    /** Puts a place in the middle of the part that no panel covers, at a zoom (the one it has by default). */
    show(lat, lon, { zoom = view.zoom, insets: use = insets, ms = 700 } = {}) {
      chart.glideTo(centerView(lat, lon, zoom, w, h, use), ms);
    },
    /** Shows a box like `fitBox`, with some places in it clear of the buttons that stand on the chart (see `clearView`). */
    fitClear(box, places, controls, { insets: use = insets, padding = 32, maxZoom = 9, ms = 800 } = {}) {
      chart.glideTo(clearView(box, places, controls, w, h, use, { padding, maxZoom }), ms);
    },
    zoomBy(dz, x = w / 2, y = h / 2) {
      const from = zoomAnim ? zoomAnim.to : view.zoom;
      const to = clamp(from + dz, chart.minZoom(), MAX_ZOOM);
      glide = inertia = null;
      if (reduced) return chart.setView(zoomAbout(view, w, h, x, y, to, insets.sheet));
      zoomAnim = { from: view.zoom, to, t0: Date.now(), ms: 240, x, y };
      wake();
    },
    /** Moves the view by pixels: positive dx looks further east, positive dy further south. */
    panBy(dx, dy) {
      const to = panPixels(view, w, h, -dx, -dy, insets.sheet);
      chart.glideTo(to, 220);
    },
    /** The scale of kilometers at the middle of the window: { km, px, text }. */
    kmScale: (maxPx = 110) => niceScale(kmPerPixel(view.zoom, latOfY(view.cy)), maxPx),
    resize,
    destroy() {
      cancelAnimationFrame(raf);
      observer.disconnect();
    },
  };

  // ---- size ----

  function resize() {
    const rect = root.getBoundingClientRect();
    const next = [Math.max(Math.round(rect.width), 1), Math.max(Math.round(rect.height), 1), Math.min(window.devicePixelRatio || 1, 2)];
    if (next[0] === w && next[1] === h && next[2] === dpr) return;
    [w, h, dpr] = next;
    mx = Math.round(clamp(w * 0.3, 60, 260));
    my = Math.round(clamp(h * 0.3, 60, 260));
    const set = (canvas, cssW, cssH, scale) => {
      canvas.width = Math.round(cssW * scale);
      canvas.height = Math.round(cssH * scale);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
    };
    set(layers.water, w, h, waterScale);
    set(layers.trail, w, h, dpr);
    set(layers.top, w, h, dpr);
    set(layers.scale, w, h, dpr);
    // the picture for `sea` is a small one that `drawLand` makes
    for (const name of ["land", "names"]) set(layers[name], w + 2 * mx, h + 2 * my, dpr);
    for (const name of ["sea", "land", "names"]) {
      layers[name].style.left = `${-mx}px`;
      layers[name].style.top = `${-my}px`;
      layers[name].style.transformOrigin = `${w / 2 + mx}px ${h / 2 + my}px`;
    }
    ctx.water.setTransform(waterScale, 0, 0, waterScale, 0, 0);
    ctx.trail.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.top.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.scale.setTransform(dpr, 0, 0, dpr, 0, 0);
    view = clampView(view, w, h, insets.sheet);
    drawn = null;
    landDirty = true;
    shown = null;
    dirty = true;
    emit("resize", { width: w, height: h });
    wake();
  }

  // ---- the frame ----

  function wake() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function stepMotion(ms) {
    const dt = stepAt ? Math.min(ms - stepAt, 60) : 16;
    stepAt = ms;
    let busy = false;
    if (glide) {
      const t = clamp((ms - glide.t0) / glide.ms, 0, 1);
      const e = ease(t);
      const { from, to } = glide;
      view = clampView(
        { cx: from.cx + (to.cx - from.cx) * e, cy: from.cy + (to.cy - from.cy) * e, zoom: from.zoom + (to.zoom - from.zoom) * e - glide.arc * 4 * t * (1 - t) },
        w,
        h,
        insets.sheet,
      );
      if (t >= 1) glide = null;
      busy = true;
    }
    if (zoomAnim) {
      const t = clamp((ms - zoomAnim.t0) / zoomAnim.ms, 0, 1);
      view = zoomAbout(view, w, h, zoomAnim.x, zoomAnim.y, zoomAnim.from + (zoomAnim.to - zoomAnim.from) * easeOut(t), insets.sheet);
      if (t >= 1) zoomAnim = null;
      busy = true;
    }
    if (inertia) {
      view = panPixels(view, w, h, inertia.vx * dt, inertia.vy * dt, insets.sheet);
      const keep = Math.exp(-dt / 320);
      inertia.vx *= keep;
      inertia.vy *= keep;
      if (Math.hypot(inertia.vx, inertia.vy) < 0.02) inertia = null;
      busy = true;
    }
    return busy;
  }

  const same = (a, b) => a && b && a.cx === b.cx && a.cy === b.cy && a.zoom === b.zoom;

  /** Whether the canvases of land, as drawn, still cover the window with some to spare. */
  function covers() {
    if (!drawn) return false;
    const k = sizeAt(view.zoom) / sizeAt(drawn.view.zoom);
    if (k > 2.4 || k < 0.45) return false;
    const [tx, ty] = landShift();
    return (w / 2 + mx) * k - Math.abs(tx) >= w / 2 + 2 && (h / 2 + my) * k - Math.abs(ty) >= h / 2 + 2;
  }

  /** How far the drawn canvases are from where they belong, in pixels. */
  function landShift() {
    const size = sizeAt(view.zoom);
    let dx = view.cx - drawn.view.cx;
    dx -= Math.round(dx);
    return [-dx * size, -(view.cy - drawn.view.cy) * size];
  }

  function paintLand(fast) {
    if (usesTiles(view.zoom)) {
      const box = boxOfView(view, w + 2 * mx, h + 2 * my);
      const c = view;
      const wanted = store.tilesFor(box);
      const [lat, lon] = [latOfY(c.cy), c.cx * 360 - 180];
      const away = (name) => {
        const m = /^([ns])(\d{2})([ew])(\d{3})$/.exec(name);
        const [la, lo] = [(m[1] === "s" ? -1 : 1) * Number(m[2]) + 5, (m[3] === "w" ? -1 : 1) * Number(m[4]) + 5];
        let d = Math.abs(lo - lon);
        d = Math.min(d, 360 - d);
        return Math.hypot(d, la - lat);
      };
      store.want(wanted.sort((a, b) => away(a) - away(b)));
    }
    if (!fast) panels = covered();
    names = drawLand({ ...layers, maskCanvas: mask, store, view, w, h, mx, my, dpr, covered: panels, fast, last: names });
    drawn = { view: { ...view }, fast, tiles: store.tiles.size };
    landDirty = false;
    moveLand("");
    if (!fast) emit("paint", view);
  }

  function moveLand(css) {
    for (const name of ["sea", "land", "names"]) layers[name].style.transform = css;
  }

  function frame() {
    raf = 0;
    if (!w) return resize();
    if (Math.min(window.devicePixelRatio || 1, 2) !== dpr) resize();
    const ms = Date.now();
    const busy = stepMotion(ms);
    const moved = !same(view, shown);
    if (moved) {
      shown = { ...view };
      lastMove = ms;
      settled = false;
      emit("move", view);
    }
    const live = ticked;
    ticked = 0;
    if (!moved && !busy && !dirty && !live && !trailBusy && settled && !landDirty && ms - lastFrame < CALM_MS && ms >= lastFrame) return wake();
    lastFrame = ms;
    const holding = pointers.size > 0 || busy;
    const quiet = !holding && ms - lastMove > SETTLE_MS;

    // land and sea: the old picture moves with CSS, and is drawn again when it no longer fits or the view is still
    const tilesNow = store.tiles.size;
    const stale = !drawn || landDirty || drawn.fast || drawn.tiles !== tilesNow || !same(drawn.view, view);
    if (!drawn) paintLand(false);
    else if (!covers()) paintLand(true);
    else if (stale && quiet) paintLand(false);
    if (drawn) {
      const k = sizeAt(view.zoom) / sizeAt(drawn.view.zoom);
      const [tx, ty] = landShift();
      const css = k === 1 && tx === 0 && ty === 0 ? "" : `translate3d(${tx}px, ${ty}px, 0) scale(${k})`;
      if (layers.land.style.transform !== css) moveLand(css);
    }

    if (moved || dirty) {
      ctx.scale.clearRect(0, 0, w, h);
      drawDegreeScale(ctx.scale, view, w, h);
    }
    for (const fn of hooks.frame) fn(null, chart, ms);
    const idle = reduced || frozen;
    if (!idle || moved || dirty) {
      ctx.water.clearRect(0, 0, w, h);
      for (const fn of hooks.water) fn(ctx.water, chart, ms);
    }
    // the trail (tails, plot) is drawn again only when something in it can have changed
    if (moved || dirty || trailBusy || live > 1 || (!frozen && ms - lastTrail > TRAIL_MS)) {
      lastTrail = ms;
      ctx.trail.clearRect(0, 0, w, h);
      trailBusy = false;
      for (const fn of hooks.trail) trailBusy = fn(ctx.trail, chart, ms) === true || trailBusy;
    }
    if (!idle || moved || dirty || live) {
      ctx.top.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.top.clearRect(0, 0, w, h);
      for (const fn of hooks.top) fn(ctx.top, chart, ms);
    }
    dirty = false;

    if (!settled && quiet && same(drawn?.view, view) && !drawn?.fast) {
      settled = true;
      dirty = true;
      emit("moveend", view);
    }
    const waiting = !settled || landDirty || (drawn && (drawn.fast || !same(drawn.view, view)));
    if (!idle || dirty || busy || moved || waiting || pointers.size) wake();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(root);
  store.onChange = () => {
    landDirty = true;
    wake();
  };
  resize();
  if (!w) wake();

  // ---- fingers, wheel, keys ----

  const local = (e) => {
    const r = root.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  function press(x, y) {
    const now = Date.now();
    if (lastPress && now - lastPress.t < DOUBLE_MS && Math.hypot(x - lastPress.x, y - lastPress.y) < 30) {
      lastPress = null;
      clearTimeout(waterPress);
      chart.zoomBy(1, x, y);
      return;
    }
    clearTimeout(waterPress);
    const hits = picker ? picker(x, y) : [];
    if (hits.length) {
      lastPress = null;
      emit("bottle", { hits, x, y });
      return;
    }
    lastPress = { t: now, x, y };
    const place = { ...fromScreen(view, w, h, x, y), x, y };
    waterPress = setTimeout(() => emit("water", place), DOUBLE_MS);
  }

  root.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const [x, y] = local(e);
    pointers.set(e.pointerId, { x, y, x0: x, y0: y, t0: e.timeStamp, type: e.pointerType });
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is gone already
    }
    glide = zoomAnim = inertia = null;
    drag = { moved: false, samples: [{ x, y, t: e.timeStamp }], pinched: pointers.size > 1 };
    if (pointers.size === 1) root.focus({ preventScroll: true });
    wake();
  });

  root.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const [x, y] = local(e);
    if (pointers.size === 1) {
      const slop = p.type === "mouse" ? 4 : 8;
      if (!drag.moved && Math.hypot(x - p.x0, y - p.y0) < slop) return;
      drag.moved = true;
      view = panPixels(view, w, h, x - p.x, y - p.y, insets.sheet);
      drag.samples.push({ x, y, t: e.timeStamp });
      if (drag.samples.length > 8) drag.samples.shift();
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const before = { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      p.x = x;
      p.y = y;
      const after = { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      drag.moved = drag.pinched = true;
      view = panPixels(view, w, h, after.x - before.x, after.y - before.y, insets.sheet);
      if (before.d > 10) view = zoomAbout(view, w, h, after.x, after.y, view.zoom + Math.log2(after.d / before.d), insets.sheet);
    }
    p.x = x;
    p.y = y;
    wake();
  });

  const release = (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    const [x, y] = local(e);
    if (e.type === "pointerup" && drag && !drag.moved && !drag.pinched && e.timeStamp - p.t0 < 700) {
      press(x, y);
    } else if (drag?.moved && pointers.size === 0 && !drag.pinched && e.type === "pointerup" && !reduced) {
      const s = drag.samples.filter((q) => e.timeStamp - q.t < 100);
      if (s.length >= 2) {
        const [a, b] = [s[0], s[s.length - 1]];
        const dt = Math.max(b.t - a.t, 1);
        const [vx, vy] = [(b.x - a.x) / dt, (b.y - a.y) / dt];
        if (Math.hypot(vx, vy) > 0.15 && e.timeStamp - b.t < 60) inertia = { vx: clamp(vx, -4, 4), vy: clamp(vy, -4, 4) };
      }
    }
    for (const q of pointers.values()) {
      [q.x0, q.y0] = [q.x, q.y];
    }
    if (pointers.size === 0) drag = null;
    wake();
  };
  root.addEventListener("pointerup", release);
  root.addEventListener("pointercancel", release);

  root.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const dz = clamp(-e.deltaY * unit * (e.ctrlKey ? 0.012 : 0.005), -1.5, 1.5);
      const [x, y] = local(e);
      chart.zoomBy(dz, x, y);
    },
    { passive: false },
  );

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t instanceof Element && t.closest("input, textarea, select, [contenteditable], button, a, [role=dialog]")) return;
    const step = e.shiftKey ? 320 : 120;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) chart.panBy(...moves[e.key]);
    else if (e.key === "+" || e.key === "=") chart.zoomBy(1);
    else if (e.key === "-" || e.key === "_") chart.zoomBy(-1);
    else return;
    e.preventDefault();
  });

  return chart;
}
